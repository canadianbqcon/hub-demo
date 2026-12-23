from __future__ import annotations
import copy
import json
import logging
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from flask import Blueprint, jsonify, render_template

if str(Path(__file__).resolve().parents[2]) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from vault_path import vault_root  # noqa: E402
from sqlite_helpers import db_stamp  # noqa: E402
from hub_modules import MODULES as _MODULES

logger = logging.getLogger(__name__)

# Gaming hub: one brand band per game over that game's Hub pages, with live numbers.
bp = Blueprint(
    "gaming", __name__,
    template_folder="frontend",
    static_folder="frontend/static",
    url_prefix="/gaming",
)

# id, name, sub, launch, modules. Order is the page order. A module is a Hub page
# for that game; its `stat` is filled from live data in summary().
_GAMES = [
    ("league", "League of Legends", "Item sets, patch notes and champion stats", ["Open Forge", "/forge/"], [
        ("Item Set Forge", "Build and save item sets per champion and role", "/forge/"),
        ("Patch notes", "What changed this patch, item by item", "/forge/patch"),
        ("Champion stats", "Your rank, match history and champion record", "/forge/stats"),
        ("Draft", "Champion select helper with bans and matchups", "/forge/draft"),
        ("Build editor", "Edit a set's items, runes and order", "/forge/edit"),
    ]),
    ("tft", "Teamfight Tactics", "Comp list, mid-game lookup and your games", ["Open TFT", "/tft/"], [
        ("TFT Hub", "Comps by tier and top-4 rate, a holding-tray lookup and your last 50 games", "/tft/"),
    ]),
    ("cs2", "Counter-Strike 2", "Inventory book", ["Open Armory", "/armory/"], [
        ("Armory", "Marked value of the inventory, sell routes and per-item price history", "/armory/"),
    ]),
    # the Village row names every tab in wp-common.jsx CX_TABS (tests/test_gaming_clash_tabs.py keeps them in step)
    ("clash", "Clash of Clans", "Village builders, war, ores, attack tools, guides and layouts", ["Open Village", "/clash/"], [
        ("Village", "Tabs: village, profile, war, ores, ZapQuake, compare, guide, meta, layouts, patch", "/clash/"),
    ]),
    ("idleslayer", "Idle Slayer", "Ascension tree, buy-next by value and history", ["Open Tree", "/idleslayer/"], [
        ("Ascension tree", "What you own, what to buy next and every buy by ascension", "/idleslayer/"),
    ]),
    ("chess", "Chess", "Weak spots from every chess.com game and a move-by-move board", ["Open Chess", "/chess/"], [
        ("Weak spots", "What decided your losses and where you lose more than usual", "/chess/"),
        ("Board", "Step through any game move by move with Stockfish", "/chess/board/"),
    ]),
]

_DATA = vault_root() / "data"


def _connectors() -> dict:
    """Live connector dots for the shared Hub status strip (same as work)."""
    try:
        import gcal
        import gmail
        from finances import book

        return {
            "gcal": gcal.is_authenticated(),
            "gmail": gmail.is_authenticated(),
            "ynab": book.is_configured(),
        }
    except Exception as e:
        logger.warning("connector ctx unavailable: %s", e)
        return {}


@bp.route("/")
def index():
    return render_template("gaming.html", modules=_MODULES, connectors=_connectors())


def _league_stats() -> dict:
    stats = json.loads((_DATA / "forge-stats.json").read_text(encoding="utf-8"))
    sets = json.loads((_DATA / "forge-sets.json").read_text(encoding="utf-8"))
    # Riot's label (26.22) lives in the baked notes; the stats file carries Data Dragon's (16.22).
    notes = json.loads((_DATA / "forge-patch-notes.json").read_text(encoding="utf-8"))
    return {"patch": notes.get("patch") or stats.get("patch"), "champions": len(stats.get("champions") or {}),
            "sets": len(sets.get("sets") or []), **_safe(_solo_rank)}


def _solo_rank() -> dict:
    """Solo / Duo rank and record from Forge's cached OP.GG profile; the gaming page never calls OP.GG."""
    me = json.loads((_DATA / "forge-me.json").read_text(encoding="utf-8"))
    r = next((r for r in me.get("ranks") or [] if r.get("queue") == "SOLORANKED"), None)
    if not r or not r.get("tier"):
        return {}
    div = f" {r['division']}" if r.get("division") else ""
    return {"rank": f"{r['tier'].title()}{div} {r.get('lp', 0)} LP", "record": f"{r['win']}W {r['lose']}L",
            **({"emblem": r["emblem"]} if r.get("emblem") else {})}


def _tft_stats() -> dict:
    """Rank and the mean of the newest 20 placements from the cached tft-me.json; never fetches."""
    import time
    me = json.loads((_DATA / "tft-me.json").read_text(encoding="utf-8"))
    if time.time() - (me.get("last_success_at") or 0) > 2 * 86400:  # a stale cache blanks, never misleads
        return {}
    d = me.get("data") or {}
    r = d.get("rank") or {}
    out = {}
    if r.get("tier"):
        out["rank"] = f"{r['tier']} {r.get('lp') or 0} LP"  # tft/sources.py _rank formats the tier
    places = [g["place"] for g in (d.get("games") or [])[:20] if g.get("place")]
    if places:
        out["avg20"] = f"{sum(places) / len(places):.2f}"
    return out


def _cs2_stats() -> dict:
    from datetime import datetime
    from armory import db, value
    from armory.api import _usd
    with db._conn() as conn:
        b = value.book(conn)
    mark, taken = _usd(b["mark_cents"]), b["taken_at"]
    if taken:  # a price older than a few days carries its date
        at = datetime.fromisoformat(taken.replace("Z", "+00:00"))
        if (datetime.now(at.tzinfo) - at).days > 3:
            mark += f" on {at:%b} {at.day}"
    return {"mark": mark, "items": len(b["rows"])}


def _clash_stats() -> dict:
    """Builders busy of total and the next finish, read-only, for the account updated most recently."""
    import sqlite3
    from datetime import datetime, timezone
    path = _DATA / "clash.db"
    if not path.exists():  # sqlite would create an empty file on connect
        raise FileNotFoundError(path)
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    c = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        acct = c.execute("SELECT tag, builders FROM account ORDER BY updated_at DESC LIMIT 1").fetchone()
        if not acct:
            return {}
        tag, total = acct
        busy, nxt = c.execute("SELECT COUNT(*), MIN(finishes_at) FROM upgrade WHERE tag=? AND facility='builder' "
                              "AND extra = 0 AND finishes_at > ?", (tag, now)).fetchone()
    finally:
        c.close()
    return {"busy": busy, "total": total, "next": nxt}


def _idleslayer_stats() -> dict:
    """Upgrades owned and the page's own next buy, read-only."""
    import sqlite3
    from idleslayer.api import _state
    path = _DATA / "idleslayer.db"
    if not path.exists():  # sqlite would create an empty file on connect
        raise FileNotFoundError(path)
    c = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    c.row_factory = sqlite3.Row
    try:
        s = _state(c)
    finally:
        c.close()
    return {} if s.get("empty") else {"owned": s["state"]["owned_count"], "total": s["state"]["total"], "target": s["headline"]["target"]}


_chess_memo = None  # (key, stats dict)


def _chess_stats() -> dict:
    """Top weak spot (first ranked row with enough games) and games analysed, read-only."""
    import sqlite3
    from chess_review import rank
    global _chess_memo
    path = _DATA / "chess.db"
    if not path.exists():  # sqlite would create an empty file on connect
        raise FileNotFoundError(path)
    # Reads only chess.db, so its stamp (read before the connection opens) is an exact key.
    key = (str(path), db_stamp(path))
    m = _chess_memo
    if key[1] is not None and m and m[0] == key:
        return copy.deepcopy(m[1])
    c = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    c.row_factory = sqlite3.Row
    try:
        n, done = c.execute("SELECT count(*), sum(status = 'analyzed') FROM game").fetchone()
        top = next((r for r in rank.lists(c)["decided"] if not r["fold"]), None)
    finally:
        c.close()
    out = {"games": n, "analyzed": done or 0}
    if top:
        out["top"] = top["name"]
    if key[1] is not None:
        _chess_memo = (key, copy.deepcopy(out))
    return out


def _until(iso: str) -> str:
    from datetime import datetime, timezone
    secs = int((datetime.strptime(iso, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
                - datetime.now(timezone.utc)).total_seconds())
    d, r = divmod(max(secs, 0), 86400)
    h, r = divmod(r, 3600)
    return f"{d}d {h}h" if d else (f"{h}h {r // 60}m" if h else f"{r // 60}m")


def _safe(fn) -> dict:
    try:
        return fn() or {}
    except Exception as e:  # a missing or half-written source blanks its numbers, never the page
        logger.warning("gaming stats %s: %s", fn.__name__, e)
        return {}


def _stat(url: str, league: dict, cs2: dict, clash: dict | None = None, idle: dict | None = None,
          tft: dict | None = None, chess: dict | None = None) -> str:
    if url == "/chess/" and chess:
        return f"{chess['analyzed']} of {chess['games']} games analysed"
    if url == "/tft/" and tft and tft.get("avg20"):
        return f"Last 20: {tft['avg20']} avg"
    if url == "/idleslayer/" and idle:
        return f"{idle['owned']} of {idle['total']} owned"
    if url == "/forge/" and "sets" in league:
        return f"{league['sets']} saved sets"
    if url == "/forge/patch" and league.get("patch"):
        return f"Patch {league['patch']}"
    if url == "/forge/stats" and league.get("record"):
        return league["record"]
    if url == "/armory/" and cs2:
        return f"{cs2['mark']} across {cs2['items']} items"
    if url == "/clash/" and clash:
        # the band headline already says busy of total; the row adds only the next finish (UI rules sweep, no stacked repeat)
        return f"next free in {_until(clash['next'])}" if clash.get("next") else ""
    return ""


def _headline(gid: str, league: dict, cs2: dict, clash: dict | None = None, idle: dict | None = None,
              tft: dict | None = None, chess: dict | None = None) -> dict | None:
    if gid == "chess" and chess and chess.get("top"):
        return {"label": "Top weak spot", "value": chess["top"]}
    if gid == "tft" and tft and tft.get("rank"):
        return {"label": "Rank", "value": tft["rank"]}
    if gid == "idleslayer" and idle and idle.get("target"):
        return {"label": "Next buy", "value": idle["target"]}
    if gid == "league" and league.get("rank"):
        return {"label": "Solo / Duo", "value": league["rank"], **({"img": league["emblem"]} if league.get("emblem") else {})}
    if gid == "league" and league.get("patch"):
        return {"label": "Patch", "value": str(league["patch"])}
    if gid == "cs2" and cs2:
        return {"label": "Inventory", "value": cs2["mark"]}
    if gid == "clash" and clash:
        return {"label": "Builders busy", "value": f"{clash['busy']} of {clash['total']}"}
    return None


def summary() -> dict:
    # each source is wrapped by _safe on its own thread, so every exception is still caught where it is today.
    # _cs2_stats stays on the request thread: it uses sqlite_helpers' per-thread connection, which only
    # this thread's teardown (close_scoped) releases.
    with ThreadPoolExecutor(5) as ex:
        fs = [ex.submit(_safe, fn) for fn in
              (_league_stats, _clash_stats, _idleslayer_stats, _tft_stats, _chess_stats)]
        cs2 = _safe(_cs2_stats)
        league, clash, idle, tft, chess = [f.result() for f in fs]
    games = []
    for gid, name, sub, launch, mods in _GAMES:
        modules = [{"title": t, "desc": d, "url": u, "stat": _stat(u, league, cs2, clash, idle, tft, chess)} for t, d, u in mods]
        games.append({"id": gid, "name": name, "sub": sub, "launch": launch, "modules": modules,
                      "count": len(modules), "headline": _headline(gid, league, cs2, clash, idle, tft, chess)})
    return {"games": games}


@bp.route("/api/summary")
def api_summary():
    return jsonify(summary())
