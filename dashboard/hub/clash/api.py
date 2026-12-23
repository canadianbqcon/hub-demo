"""Clash Hub blueprint, routes under /clash: the tracker page and its JSON API."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, TypeGuard

import wheel
from flask import Blueprint, g, has_app_context, jsonify, render_template, request

from . import coc_api, db, export, gamedata, modifiers, notify_glue, unlock

bp = Blueprint(
    "clash",
    __name__,
    template_folder="frontend",
    static_folder="frontend/static",
    url_prefix="/clash",
)


_MAX_BODY = 12 * 1024 * 1024  # layout images cap at 10 MB; an export is well under 1 MB


@bp.before_request
def _same_origin_writes():
    """Another site's page can post a text/plain or multipart body here with no
    CORS preflight (a forged paste would overwrite the village), so writes take
    same-origin callers only, and an oversized body is refused before it is read."""
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return None
    if request.headers.get("Sec-Fetch-Site", "none") not in ("same-origin", "none"):
        return jsonify({"error": "Cross-site writes are refused"}), 403
    if (request.content_length or 0) > _MAX_BODY:
        return jsonify({"error": "Body too large"}), 413
    return None


# page -> (title suffix, stylesheets, scripts); one shell template serves all five
_PAGES = {
    "clash": ("", ["clash.css"], ["wp-common.jsx", "clash.jsx", "drag.jsx"]),
    "profile": ("Profile", ["war.css"], ["wp-common.jsx", "profile.jsx"]),
    "war": ("War", ["war.css", "war-page.css"], ["wp-common.jsx", "war.jsx"]),
    "layouts": ("", ["clash.css", "plan.css"], ["wp-common.jsx", "layouts.jsx"]),
    "patch": ("Patch", ["war.css", "patch.css"], ["wp-common.jsx", "patch.jsx"]),
    "ores": ("Ores", ["war.css", "tools.css"], ["wp-common.jsx", "ores.jsx"]),
    "zapquake": ("ZapQuake", ["war.css", "tools.css"], ["wp-common.jsx", "zq-engine.js", "zapquake.jsx"]),
    "compare": ("Compare", ["war.css", "tools.css"], ["wp-common.jsx", "compare.jsx"]),
    "guide": ("Guide", ["war.css", "tools.css"], ["wp-common.jsx", "guide.jsx"]),
    "meta": ("Meta", ["war.css", "tools.css"], ["wp-common.jsx", "meta.jsx"]),
}


def _shell(page: str):
    # Same shell context as the gaming page (topbar menu and status dots).
    modules, connectors = [], {}
    try:
        from gaming.api import _connectors
        from hub_modules import MODULES as modules
        connectors = _connectors()
    except Exception:  # shell context is cosmetic; the page still works without it
        pass
    title, css, js = _PAGES[page]
    return render_template("clash.html", modules=modules, connectors=connectors, title=title, css=css, js=js)


@bp.route("/")
def index():
    return _shell("clash")


_FACILITY = {"troop": "lab", "spell": "lab", "siege-machine": "lab", "pet": "pet_house"}
_NO_TIMER = {"hero-equipment", "crafted-defense", "wall"}  # forge, crafting, wall work: not tracked here


def _facility(cat):
    return None if cat in _NO_TIMER else _FACILITY.get(cat, "builder")


def _err(msg: str, code: int):
    return jsonify({"error": msg}), code


def _tag(c, tag):
    """Requested tag if it exists, else the first account in the picker's order (db.accounts), else None."""
    if tag:
        r = c.execute("SELECT * FROM account WHERE tag=?", (tag,)).fetchone()
        if r:
            return r
    return c.execute("SELECT * FROM account ORDER BY position, name COLLATE NOCASE, tag LIMIT 1").fetchone()


def _acct(c, tag):
    """Exact account for a write: an unknown tag must never land on another account."""
    return c.execute("SELECT * FROM account WHERE tag=?", (tag,)).fetchone() if tag else None


def _iso(v):
    """Client ISO time -> normalized UTC string, or None when unparseable."""
    try:
        d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except ValueError:
        return None
    return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).astimezone(timezone.utc).strftime(db.FMT)


def _step(data_id, from_level):
    """Level row that the upgrade from from_level builds, or None."""
    for lv in gamedata.entity(data_id)["levels"]:
        if lv["level"] == from_level + 1:
            return lv
    return None


def _next(data_id, level):
    """Next level's cost, resource, time and the Town Hall that unlocks it; None when none exists."""
    s = _step(data_id, level)
    return s and {"cost": s["buildCost"], "resource": s["buildCostResource"], "secs": s["buildTime"],
                  "th": gamedata.unlock_th(data_id, level + 1)}


_HELPER_FAC = {"builders-apprentice": "builder", "lab-assistant": "lab"}
# The package tags Prospector 93000002 and Alchemist with no id, but his export has 93000002 at level 5
# and Prospector has 1 level: 93000002 is the Alchemist (release order), so ids map by hand.
_HELPER_IDS, _helper_data, _rate = gamedata.HELPER_IDS, gamedata.helper_data, gamedata.helper_rate  # the paste needs them too


def _wins(c, uid, now):
    return [(db.parse(r["starts_at"]).timestamp(), db.parse(r["until"]).timestamp(), r["extra"])
            for r in c.execute("SELECT * FROM speedup WHERE upgrade_id=? AND until > ?", (uid, now))]


def _tiso(t):
    return datetime.fromtimestamp(round(t), timezone.utc).strftime(db.FMT)


def _plan(c, h, uid, now):
    """Recurring plan for helper row h on upgrade uid (mark 2026-11-11-043645 #1), or None."""
    u = c.execute("SELECT * FROM upgrade WHERE id=?", (uid,)).fetchone()
    rate = _rate(h["data_id"], h["level"])
    if not u or not rate:
        return None
    t = db.parse(now).timestamp()
    ready = db.parse(h["ready_at"]).timestamp() if h["ready_at"] else t
    p = db.helper_plan(_wins(c, uid, now), t, db.parse(u["finishes_at"]).timestamp(), ready, rate)
    return {"upgrade_id": uid, "name": gamedata.entity(u["data_id"])["name"], "uses": len(p["uses"]),
            "finish": _tiso(p["finish"]), "waste_secs": p["waste"],
            "second_last_at": p["second_last"] and _tiso(p["second_last"]),
            "first_at": _tiso(p["uses"][0]) if p["uses"] else None,
            "last_at": _tiso(p["uses"][-1]) if p["uses"] else None}


def _helpers(c, tag):
    out, gold = [], None
    for r in c.execute("SELECT * FROM helper WHERE tag=? ORDER BY data_id", (tag,)):
        slug = _HELPER_IDS.get(r["data_id"])
        d = _helper_data(slug, gamedata.root()) if slug else None
        if not d:
            continue
        lv = next((x for x in d.get("levels", []) if x["level"] == r["level"]), {})
        nx = next((x for x in d.get("levels", []) if x["level"] == r["level"] + 1), {})
        fac = _HELPER_FAC.get(d["id"])
        if gold is None:
            gold = any(_pass(c, tag).values())
        # mark 062119 #3: the helper's hour on a timer shows on its card ("working on X, Nm left")
        w = fac and c.execute("SELECT s.until, u.id, u.data_id, u.from_level FROM speedup s JOIN upgrade u ON u.id = s.upgrade_id "
                              "WHERE u.tag=? AND u.facility=? AND s.kind='helper' AND s.until > ? ORDER BY s.until DESC LIMIT 1",
                              (tag, fac, db.now())).fetchone()
        out.append({"data_id": r["data_id"], "name": d["name"], "level": r["level"], "ready_at": r["ready_at"],
                    "icon": gamedata.icon_file(f"i-{slug}.png"), "facility": fac,
                    # mark 021108 #1: the Prospector comes with the Gold Pass; no tier set on the village means no pass
                    "locked": slug == "prospector" and not gold,
                    "work_rate": lv.get("workRate"), "max": len(d.get("levels", [])),
                    # mark 2026-11-13-020703 #2: gem price of the next level, from the game data's per-level upgradeCost
                    "next_gems": nx.get("upgradeCost"), "next_th": nx.get("townHallRequired"),
                    "working": {"upgrade_id": w["id"], "name": gamedata.entity(w["data_id"])["name"], "until": w["until"]} if w else None,
                    "recur": _plan(c, r, r["recur_upgrade_id"], db.now()) if r["recur_upgrade_id"] else None})
    return out


def _new_windows(c, since):
    return [r[0] for r in c.execute("SELECT id FROM speedup WHERE id > ?", (since,))]


def _last_window(c):
    return c.execute("SELECT COALESCE(MAX(id), 0) FROM speedup").fetchone()[0]


# kind -> (facility, speed multiplier) for one hour; sources in the clash CLAUDE.md
BOOSTS = {"builder_potion": ("builder", 10), "builder_bite": ("builder", 2), "research_potion": ("lab", 24),
          "study_soup": ("lab", 4), "pet_potion": ("pet_house", 24)}


@bp.route("/api/boost", methods=["POST"])
def boost():
    b = request.get_json(silent=True)
    if not isinstance(b, dict) or not isinstance(b.get("tag"), str) or not isinstance(b.get("kind"), str) \
            or b["kind"] not in BOOSTS:
        return _err("kind must be one of " + ", ".join(BOOSTS), 400)
    fac, rate = BOOSTS[b["kind"]]  # always a fresh hour: the paste carries a potion already running (2026-11-23)
    with db.conn() as c:
        acct = _acct(c, b.get("tag"))
        if not acct:
            return _err("Unknown account", 404)
        db._begin(c)
        last = _last_window(c)
        n = db.boost(c, acct["tag"], fac, rate, db.now(), kind=b["kind"])
        win = c.execute("SELECT last_insert_rowid()").fetchone()[0]  # the facility's hour, inserted last
        ids = _new_windows(c, last)
    return jsonify({"moved": n, "undo": {"ids": ids, "win": win}})


@bp.route("/api/boost/undo", methods=["POST"])
def boost_undo():
    """Take back one boost or helper use (mark 062119 #2): its windows come off and a helper's rest goes back."""
    b = request.get_json(silent=True)
    ok_id = lambda x: isinstance(x, int) and not isinstance(x, bool) and 0 < x < 2**62  # noqa: E731
    h = b.get("helper") if isinstance(b, dict) else None
    if not isinstance(b, dict) or not isinstance(b.get("tag"), str) or not isinstance(b.get("ids"), list) \
            or not all(ok_id(x) for x in b["ids"]) or (h is not None and not (
                isinstance(h, dict) and ok_id(h.get("data_id")) and (h.get("ready_at") is None or _iso(h["ready_at"])))):
        return _err("tag and ids are required", 400)
    now = db.now()
    with db.conn() as c:
        db._begin(c)
        acct = _acct(c, b["tag"])
        if not acct:
            return _err("Unknown account", 404)
        mine = {r[0] for r in c.execute("SELECT s.id FROM speedup s JOIN upgrade u ON u.id = s.upgrade_id WHERE u.tag=?", (acct["tag"],))}
        n = sum(db.unboost(c, i, now) for i in b["ids"] if i in mine)
        if ok_id(b.get("win")):  # the potion's runtime on the facility goes too, so later starts stop inheriting it
            c.execute("DELETE FROM boost_window WHERE id=? AND tag=?", (b["win"], acct["tag"]))
        if h:
            prev = h.get("recur") if ok_id(h.get("recur")) else None  # a recurring use undone stops the recurrence it started
            c.execute("UPDATE helper SET ready_at=?, recur_upgrade_id=(SELECT id FROM upgrade WHERE id=?) WHERE tag=? AND data_id=?",
                      (h["ready_at"] and _iso(h["ready_at"]), prev, acct["tag"], h["data_id"]))
    return jsonify({"undone": n})


@bp.route("/api/helper/ready", methods=["POST"])
def helper_ready():
    """Type in when a helper is ready again (mark 062119 #3); null means ready now."""
    b = request.get_json(silent=True)
    if not isinstance(b, dict) or not isinstance(b.get("tag"), str) or not isinstance(b.get("data_id"), int) \
            or isinstance(b.get("data_id"), bool) or not (b.get("ready_at") is None or _iso(b["ready_at"])):
        return _err("tag, data_id and ready_at (ISO time or null) are required", 400)
    with db.conn() as c:
        acct = _acct(c, b["tag"])
        if not acct:
            return _err("Unknown account", 404)
        ready = b["ready_at"] and _iso(b["ready_at"])
        if not c.execute("UPDATE helper SET ready_at=? WHERE tag=? AND data_id=?", (ready, acct["tag"], b["data_id"])).rowcount:
            return _err("No such helper", 404)
    return jsonify({"ready_at": ready})


@bp.route("/api/helper/working", methods=["POST"])
def helper_working():
    """Type in when a working helper's hour ends (2026-11-17, his yes): a paste knows only the day's first helper use,
    so one used later reads short. The live helper window keeps its start and takes the new end (at most an hour
    after its start, a later end is cut to that); an end at or before now takes the window off. The timer is re-run either way."""
    b = request.get_json(silent=True)
    if not isinstance(b, dict) or not isinstance(b.get("tag"), str) or not isinstance(b.get("data_id"), int) \
            or isinstance(b.get("data_id"), bool) or not _iso(b.get("until")):
        return _err("tag, data_id and until (ISO time) are required", 400)
    now, until = db.now(), _iso(b["until"])
    assert until is not None  # the check above made sure it parses
    with db.conn() as c:
        db._begin(c)
        acct = _acct(c, b["tag"])
        if not acct:
            return _err("Unknown account", 404)
        h = next((x for x in _helpers(c, acct["tag"]) if x["data_id"] == b["data_id"]), None)
        if not h or not h["facility"] or not h["work_rate"]:
            return _err("No such helper", 404)
        w = c.execute("SELECT s.id AS rid, s.upgrade_id, s.starts_at FROM speedup s JOIN upgrade u ON u.id = s.upgrade_id "
                      "WHERE u.tag=? AND u.facility=? AND s.kind='helper' AND s.until > ? ORDER BY s.until DESC LIMIT 1",
                      (acct["tag"], h["facility"], now)).fetchone()
        if not w:
            return _err(h["name"] + " is not working", 409)
        cap = (db.parse(w["starts_at"]) + timedelta(hours=1)).strftime(db.FMT)
        until = min(until, cap)  # Workbench pick 2026-11-17 "Type the minutes the game shows": past its hour stops at the hour
        db.unboost(c, w["rid"], now)
        fin = None
        if until > now:
            secs = int((db.parse(until) - db.parse(w["starts_at"])).total_seconds())
            fin = db.speed_up(c, w["upgrade_id"], h["work_rate"] + 1, w["starts_at"], secs=secs, kind="helper")
        c.commit()
    return jsonify({"until": until if until > now else None, "finishes_at": fin})


def _workday(c, tag, data_id, now):
    """When a helper used now is ready again. mark 062119 #3: the helpers share one 23-hour workday that starts at
    the first use (his exports give every helper the same cooldown to the second); a use inside it ends with it."""
    day = c.execute("SELECT MAX(ready_at) FROM helper WHERE tag=? AND data_id<>? AND ready_at>?", (tag, data_id, now)).fetchone()[0]
    return day or (db.parse(now) + timedelta(seconds=db.COOLDOWN)).strftime(db.FMT)


@bp.route("/api/helper", methods=["POST"])
def helper_use():
    """Put the Builder's Apprentice or Lab Assistant on one running upgrade for its hour. preview: true writes
    nothing and returns the new finish; recur: true keeps putting it back on that upgrade each time it is ready
    (mark 2026-11-11-043645 #1), with the plan (uses, projected finish, last use's waste)."""
    b: Any = request.get_json(silent=True)  # Any: the lambda below only runs after the dict check
    ok = lambda k: isinstance(b.get(k), int) and not isinstance(b.get(k), bool) and 0 < b[k] < 2**62  # noqa: E731
    if not isinstance(b, dict) or not isinstance(b.get("tag"), str) or not ok("data_id") \
            or (b.get("upgrade_id") is not None and not ok("upgrade_id")) \
            or any(not isinstance(b.get(k, False), bool) for k in ("preview", "recur")):
        return _err("tag, data_id and upgrade_id are required", 400)
    now, recur, preview = db.now(), b.get("recur", False), b.get("preview", False)
    with db.conn() as c:
        db._begin(c)  # the ready check and the ready_at write are one unit: a double click cannot apply it twice
        if not preview:  # a recurring use that came due since the last poll opens the workday this use snaps to
            db.helper_due(c, now, _rate)
        acct = _acct(c, b.get("tag"))
        if not acct:
            return _err("Unknown account", 404)
        h = next((x for x in _helpers(c, acct["tag"]) if x["data_id"] == b["data_id"]), None)
        if not h:
            return _err("No such helper", 404)
        resting = bool(h["ready_at"] and h["ready_at"] > now)
        if not h["facility"]:  # mark 021108 #1: Alchemist and Prospector convert at once (no runtime), then rest
            if resting:
                return _err("Helper is resting until " + h["ready_at"], 409)
            if h["locked"]:
                return _err(h["name"] + " needs the Gold Pass", 409)
            if preview:
                return jsonify({"ready_at": None})
            ready = _workday(c, acct["tag"], h["data_id"], now)
            c.execute("UPDATE helper SET ready_at=? WHERE tag=? AND data_id=?", (ready, acct["tag"], h["data_id"]))
            return jsonify({"ready_at": ready, "undo": {"ids": [], "helper": {"data_id": h["data_id"], "ready_at": h["ready_at"], "recur": None}}})
        if not h["work_rate"] or not b.get("upgrade_id"):
            return _err("tag, data_id and upgrade_id are required", 400)
        if resting and not recur:
            return _err("Helper is resting until " + h["ready_at"], 409)
        u = c.execute("SELECT * FROM upgrade WHERE id=? AND tag=?", (b["upgrade_id"], acct["tag"])).fetchone()
        if not u or u["facility"] != h["facility"] or u["finishes_at"] <= now:
            return _err("That upgrade is not running in the helper's building", 409)
        row = c.execute("SELECT * FROM helper WHERE tag=? AND data_id=?", (acct["tag"], h["data_id"])).fetchone()
        if preview:
            if recur:
                p = _plan(c, row, u["id"], now)
                assert p is not None  # the helper has a work rate (checked above) and the upgrade row exists
                return jsonify({"finishes_at": p["finish"], "plan": p})
            t, wins = db.parse(now).timestamp(), _wins(c, u["id"], now)
            work = db._work(wins, t, db.parse(u["finishes_at"]).timestamp())
            return jsonify({"finishes_at": _tiso(db._finish(wins + [(t, t + 3600, h["work_rate"])], t, work))})
        plan = recur and _plan(c, row, u["id"], now)  # before it applies, so it counts today's use too
        undo = {"ids": [], "helper": {"data_id": h["data_id"], "ready_at": h["ready_at"], "recur": row["recur_upgrade_id"]}}
        fin, ready = u["finishes_at"], h["ready_at"]
        if not resting:
            last = _last_window(c)
            fin = db.speed_up(c, u["id"], h["work_rate"] + 1, now, kind="helper")
            # mark 062119 #3: the helpers share one 23-hour workday that starts at the first assignment (his exports
            # give all three helpers the same cooldown to the second); a use inside a running workday ends with it
            ready = _workday(c, acct["tag"], h["data_id"], now)
            undo["ids"] = _new_windows(c, last)
        c.execute("UPDATE helper SET ready_at=?, recur_upgrade_id=? WHERE tag=? AND data_id=?",
                  (ready, u["id"] if recur else row["recur_upgrade_id"], acct["tag"], h["data_id"]))
        out = {"finishes_at": fin, "ready_at": ready, "undo": undo}
        if recur:
            assert plan  # recur is truthy here, so plan is _plan()'s result, which is set under the same checks as the preview
            out.update(plan=plan, finishes_at=plan["finish"])
    return jsonify(out)


@bp.route("/api/helper/level", methods=["POST"])
def helper_level():
    """Set a helper's level (mark 2026-11-13-020703 #2): type it in, or upgrade by one. Returns the gems the
    levels crossed cost, so the card can say what an upgrade spent."""
    b = request.get_json(silent=True)
    if not isinstance(b, dict) or not isinstance(b.get("tag"), str) or not all(
            isinstance(b.get(k), int) and not isinstance(b.get(k), bool) for k in ("data_id", "level")):
        return _err("tag, data_id and level are required", 400)
    d = _helper_data(_HELPER_IDS.get(b["data_id"], ""), gamedata.root())
    if not d or not 1 <= b["level"] <= len(d.get("levels", [])):
        return _err("Level out of range", 400)
    with db.conn() as c:
        db._begin(c)
        acct = _acct(c, b["tag"])
        if not acct:
            return _err("Unknown account", 404)
        row = c.execute("SELECT level FROM helper WHERE tag=? AND data_id=?", (acct["tag"], b["data_id"])).fetchone()
        if not row:
            return _err("No such helper", 404)
        gems = sum(x.get("upgradeCost") or 0 for x in d["levels"] if row["level"] < x["level"] <= b["level"])
        c.execute("UPDATE helper SET level=? WHERE tag=? AND data_id=?", (b["level"], acct["tag"], b["data_id"]))
    return jsonify({"level": b["level"], "from": row["level"], "gems": gems if b["level"] > row["level"] else 0})


@bp.route("/api/helper/recur", methods=["POST"])
def helper_recur_stop():
    """Stop a recurring helper: {tag, data_id}."""
    b = request.get_json(silent=True)
    if not _body_ints(b, "data_id") or not isinstance(b.get("tag"), str):
        return _err("tag and data_id are required", 400)
    with db.conn() as c:
        acct = _acct(c, b["tag"])
        if not acct or not c.execute("SELECT recur_upgrade_id FROM helper WHERE tag=? AND data_id=?", (acct["tag"], b["data_id"])).fetchone():
            return _err("No such helper", 404)
        c.execute("UPDATE helper SET recur_upgrade_id=NULL WHERE tag=? AND data_id=?", (acct["tag"], b["data_id"]))
    notify_glue.helper_unrecur(acct["tag"], b["data_id"])
    return jsonify({"recur": None})


@bp.route("/api/village")
def village():
    with db.conn() as c:
        if wheel.holds():  # both write clash.db; without the wheel the page shows the stored state
            db.helper_due(c, db.now(), _rate)  # recurring helper hours that came due, before finished timers are applied
            db.apply_due(c, db.now())
        # release the write lock before the 1-3 s read: holding it made overlapping polls fail with
        # "database is locked" past the 5 s busy timeout (34 times on 2026-11-10)
        c.commit()
        acct = _tag(c, request.args.get("tag"))
        accounts = db.accounts(c)
        # village switcher cards (2026-11-11 Workbench pick): each village's own builders, so idle ones show without switching
        # busy counts builders only; next is the soonest timer of any kind, lab, goblins and pets too (mark 063542 #1)
        run = {r["tag"]: r for r in c.execute(
            "SELECT a.tag, a.builders, COUNT(CASE WHEN u.facility = 'builder' AND u.extra = 0 THEN 1 END) AS busy, "
            "MIN(u.finishes_at) AS next_at FROM account a LEFT JOIN upgrade u ON u.tag = a.tag GROUP BY a.tag")}
        for a in accounts:
            r = run[a["tag"]]
            a.update(builders=r["builders"], busy=r["busy"], next_at=r["next_at"])
        out ={"account": dict(acct) if acct else None, "accounts": accounts, "structures": [], "upgrades": [],
               "builders": acct["builders"] if acct else 0, "notify_on": notify_glue.available(),
               "data_version": gamedata.version(), "now": db.now()}
        if not acct:
            return jsonify(out)
        th = acct["th_level"]
        g.mod_tab = (acct["tag"], modifiers.table(c, acct["tag"]))  # one read for every price below (_eff)
        for r in c.execute("SELECT data_id, level, cnt, predicted FROM structure WHERE tag=? ORDER BY data_id, level DESC", (acct["tag"],)):
            try:
                e = gamedata.entity(r["data_id"])
            except KeyError:
                continue  # unknown id kept in the store, not drawn
            out["structures"].append(_struct(r["data_id"], r["level"], r["cnt"], r["predicted"], th))
        for r in c.execute("SELECT * FROM upgrade WHERE tag=? ORDER BY finishes_at", (acct["tag"],)):
            try:
                e = gamedata.entity(r["data_id"])
                step = _step(r["data_id"], r["from_level"])
            except KeyError:
                continue
            out["upgrades"].append({**dict(r), "name": e["name"], "category": e["category"], "icon": gamedata.icon(r["data_id"], r["from_level"] + 1),
                                    "total_secs": step["buildTime"] if step else 0,
                                    "resource": step["buildCostResource"] if step else None})
        out["helpers"] = _helpers(c, acct["tag"])
        # each potion or snack still running: its runtime clock on the Boosts card (latest end per kind)
        out["boosts"] = {r[0]: r[1] for r in c.execute("SELECT kind, MAX(until) FROM boost_window WHERE tag=? AND until > ? "
                                                         "GROUP BY kind", (acct["tag"], out["now"]))}
        # a recurring helper's projected finish draws the bar and moves what is queued behind it
        proj = {h["recur"]["upgrade_id"]: h["recur"]["finish"] for h in out["helpers"] if h["recur"]}
        for u in out["upgrades"]:
            u["proj"] = proj.get(u["id"])
        proj_up = [{**u, "finishes_at": u["proj"] or u["finishes_at"]} for u in out["upgrades"]]
        out["queue"] = _queue(c, acct, proj_up)
        # builder lock (2026-11-16, "start locking upgrades to a specific builder"): an item is placed on the builder
        # that frees first once, then pinned to the row it is drawn on, so later finishes and pastes never move it
        _freeze(c, acct, out["queue"])
        c.commit()
        tl = proj_up + out["queue"]  # the projected timeline: a lock's due time matches its bar under a recurring helper
        out["cap"] = cap(th, tl)
        recs = _virtual(c, acct, out["cap"])
        out["wall"] = _wall(out["structures"], tl, th, _effective(c, acct, tl, True, recs), out["cap"], recs)
        _cut_wall(c, acct["tag"], th, out["wall"], out["now"])
        for x in out["structures"] + out["upgrades"] + out["queue"] + out["wall"]:
            x["sc_base"] = gamedata.sc_base(x["data_id"])  # supercharge split for the level label
            x["group"] = gamedata.group(x["data_id"])  # crafted-defense modules: one at a time
    _remind(out["queue"])
    with db.conn() as c:
        out["pass"] = _pass(c, acct["tag"])
    for h in out["helpers"]:
        if h["recur"]:
            notify_glue.helper_recur(acct["tag"], h["data_id"], h["recur"])
        else:
            notify_glue.helper_unrecur(acct["tag"], h["data_id"])
    return jsonify(out)


def _no_copy(acct, data_id, frm):
    """Why a level with no stored copy cannot start or queue: say the Town Hall it waits on when that is the reason."""
    need = gamedata.unlock_th(data_id, frm + 1)
    return f"Needs Town Hall {need} first" if need and need > acct["th_level"] else "No copy at that level"


def _unreleased(data_id, frm):
    """The release time of a Town Hall level not yet in the game, else None (mark 2026-11-16-022122 #1)."""
    rel = data_id == db.TOWN_HALL and gamedata.release_at(frm + 1)
    return rel if rel and rel > db.now() else None


def cap(th, timeline):
    """The highest Town Hall the village can reach on the timeline: th plus the consecutive hall upgrades, running or queued."""
    froms = {t["from_level"] for t in timeline if t["data_id"] == db.TOWN_HALL}
    while th in froms:
        th += 1
    return th


def _th_gate(data_id, frm, cap_):
    """Why level frm + 1 cannot queue under Town Hall `cap_` (the hall the timeline reaches; the real hall to start), or None."""
    need = gamedata.unlock_th(data_id, frm + 1)
    return f"Needs Town Hall {need} first" if need and need > cap_ else None


def _struct(d, level, cnt, predicted, th):
    e = gamedata.entity(d)
    return {"data_id": d, "name": e["name"], "icon": gamedata.icon(d, level), "category": e["category"],
            "level": level, "cnt": cnt, "max": max(gamedata.max_level(d, th), level), "predicted": predicted,
            "facility": _facility(e["category"]), "next": _next(d, level), "order": unlock.order(e["name"])}


def _nge(stored, b, lv):
    """Copies of building b at level lv or higher."""
    return sum(n for (d, lrow), n in stored.items() if d == b and lrow >= lv)


def _smax(stored):
    """data_id -> highest level holding a copy (a building with no row is absent)."""
    out: dict = {}
    for (d, lv), n in stored.items():
        if n > 0:
            out[d] = max(out.get(d, -1), lv)
    return out


def _stored(c, tag):
    """(data_id, level) -> copies stored; an id the game data does not know is kept in the store but never counted."""
    ix = gamedata._index()
    return {(r[0], r[1]): r[2] for r in c.execute("SELECT data_id, level, cnt FROM structure WHERE tag=?", (tag,)) if r[0] in ix}


def _virtual(c, acct, cap_):
    """Copies the village should have but does not store (gamedata.expected), nothing written."""
    copies: dict = {}
    for (d, lv), n in _stored(c, acct["tag"]).items():
        copies.setdefault(d, {})[lv] = n
    return gamedata.expected(copies, acct["th_level"], cap_)


def _effective(c, acct, timeline, all_units=False, recs=None):
    """(data_id, level) -> copies: stored plus virtual. A virtual unit counts once the building that unlocks it is
    real or made by a timeline row (all_units: every unit, for the wall's locked tiles)."""
    have = _stored(c, acct["tag"])
    smax = _smax(have)
    if recs is None:
        recs = _virtual(c, acct, cap(acct["th_level"], timeline))
    for r in recs:
        u = gamedata.unlocked_by(r["data_id"]) if r["kind"] == "unit" else None
        if u and not all_units and smax.get(u[0], 0) < u[1] and not any(
                t["data_id"] == u[0] and t["from_level"] + 1 >= u[1] for t in timeline):
            continue
        have[(r["data_id"], r["level"])] = have.get((r["data_id"], r["level"]), 0) + r["cnt"]
    return have


def _hall_rules(stored, th, recs):
    """HALL_RULES unmet out of hall th, as gates (data_id, level, count): rule 1 one gate per building with a copy not
    yet built (placed or not), the rest a building at a level. An untracked rule is no gate (the wall lists it)."""
    out = []
    for r in gamedata.HALL_RULES:
        if not r["tracked"] or th < r["from_th"] or (r["at"] and th != r["at"]):
            continue
        if r["kind"] == "placed":
            miss: dict = {}
            for x in recs:  # the Crafting Station counts by its modules (a missing one means the station is not placed)
                if x["kind"] in ("building", "module") and x["hall"] <= th:
                    miss[x["data_id"]] = miss.get(x["data_id"], 0) + x["cnt"]
            for b, m in miss.items():  # count = copies built (level 1 up) + a level 0 one under way + the missing ones
                out.append((b, 1, _nge(stored, b, 1) + sum(n for (d, lrow), n in stored.items() if d == b and lrow == 0) + m))
        else:
            b = gamedata._slug(r["slug"])["dataId"]
            lv = r["level"] or gamedata.max_level(b, th)
            if _nge(stored, b, lv) < 1:
                out.append((b, lv, 1))
    return out


def _prereqs(stored, th, recs):
    """(need, halls): need(d, frm, k, resv) lists what level frm + 1 of d still waits on at t0 as
    [(data_id, level, count)]: the Town Hall (k-th missing copy's own hall for a building at level 0), another
    building's level (requires; a missing row fails open), the unit's unlocking building (a unit with no stored
    copy; a missing row is level 0), and a merge's source copies (resv reserves them across copies)."""
    smax = _smax(stored)
    vh: dict = {}
    for r in recs:
        if r["kind"] == "building":
            vh.setdefault(r["data_id"], []).extend([r["hall"]] * r["cnt"])
    halls = lambda d: [0] * sum(n for (i, lrow), n in stored.items() if i == d and lrow == 0) + sorted(vh.get(d, []))  # noqa: E731

    def need(d, frm, k=0, resv=None):
        out = []
        if d == db.TOWN_HALL and frm == th:  # ponytail: a second queued hall (frm > th) is gated by cap and its items only, not the rules
            out += _hall_rules(stored, th, recs)
        if frm == 0:
            hs = halls(d)
            hall = hs[k] if k < len(hs) else 0
        else:
            hall = gamedata.unlock_th(d, frm + 1)
        if hall and hall > th:
            out.append((db.TOWN_HALL, hall, 1))
        if frm >= 1 and not any(i == d for i, _ in stored):
            if gamedata._index().get(d, {}).get("category") == "crafted-module":  # no Hub row makes a module: _gate_lock reads it as the station lock
                out.append((d, 1, 1))
            elif (u := gamedata.unlocked_by(d)) and smax.get(u[0], 0) < u[1]:
                out.append((u[0], u[1], 1))
        if g := gamedata.requires(d, frm + 1):
            if g[0] in smax and smax[g[0]] < g[1]:  # ponytail: no row for the building at all is incomplete data, not a lock
                out.append((g[0], g[1], 1))
        slug = gamedata._index().get(d, {}).get("id")
        if frm == 0 and slug in gamedata.MERGES:
            for base, lvl, n in gamedata.MERGES[slug]:
                b = gamedata._slug(base)["dataId"]
                if resv is not None:
                    resv[(b, lvl)] = resv.get((b, lvl), 0) + n
                    if _nge(stored, b, lvl) < resv[(b, lvl)]:
                        out.append((b, lvl, resv[(b, lvl)]))
        return out
    return need, halls


def _ends(timeline, d, lv):
    """Sorted times the timeline makes level lv of building d (a running timer's finish, a queued item's end)."""
    return sorted(t["finishes_at"] if "finishes_at" in t else t["end"]
                  for t in timeline if t["data_id"] == d and t["from_level"] + 1 == lv)


def _gate_lock(stored, timeline, g):
    """One gate (data_id, level, count) as {name, level, count, at}: at is when the timeline makes the count-th copy, None when it does not."""
    b, lv, n = g
    more = n - sum(c for (d, lrow), c in stored.items() if d == b and lrow >= lv)
    ends = _ends(timeline, b, lv)
    if gamedata.entity(b)["category"] == "crafted-module":  # no Hub row makes a module: the station is placed in game
        return {"name": "Crafting Station", "level": None, "count": 1, "at": None,
                "text": "Place the Crafting Station in game, then paste an export"}
    return {"name": gamedata.entity(b)["name"], "level": lv, "count": n, "at": ends[more - 1] if 0 < more <= len(ends) else None}


def _wall(structures, timeline, th, eff=None, cap_=None, virt=()):
    """The upgrade wall (mark 2026-11-11-043219 #5): every copy on the timeline (running or queued) counts at
    the level it reaches there, so a tile is only what is left to do and can queue the next level. A copy
    that exists only on the timeline is `ahead`: it can be queued, never started, until that level is real.
    `eff` is the effective-copy map (stored plus virtual), `virt` the virtual records; a tile whose next level cannot
    start now carries `locks` [{name, level, count, at}] and `lock` (an unqueued gate if any, else the latest)."""
    stored = {(s["data_id"], s["level"]): s["cnt"] for s in structures}
    have = dict(eff) if eff is not None else dict(stored)
    cap_ = cap_ or cap(th, timeline)
    ahead: dict = {}
    for t in sorted(timeline, key=lambda t: t["from_level"]):  # a chain moves one copy up level by level
        frm, to = (t["data_id"], t["from_level"]), (t["data_id"], t["from_level"] + 1)
        # a running timer is a real copy; a queued level takes the timeline's copy first, so real ones stay startable
        src = have if "finishes_at" in t or not ahead.get(frm) else ahead
        if not src.get(frm):
            continue  # nothing at that level any more (a stale row): leave the wall as stored
        src[frm] -= 1
        ahead[to] = ahead.get(to, 0) + 1
    # mark 2026-11-16-095312 #1: a timeline copy that lands on a level real copies already hold is one more of the
    # same tile (four Air Defenses at 16 plus the new fifth queued up to 16 read x5), startable since real ones exist
    for k in [k for k in ahead if have.get(k, 0) > 0]:
        have[k] += ahead.pop(k)
    base = {s["data_id"]: s for s in structures}
    for r in virt:
        if r["data_id"] not in base:
            base[r["data_id"]] = _struct(r["data_id"], r["level"], 0, 0, th)
    vkeys = {(r["data_id"], r["level"]) for r in virt}
    smax = _smax(stored)
    need, halls = _prereqs(stored, th, virt)
    resv: dict = {}  # source copies the queued merges already hold
    for t in timeline:
        if "finishes_at" not in t and t["from_level"] == 0:
            need(t["data_id"], 0, 0, resv)
    lock = lambda g: _gate_lock(stored, timeline, g)  # noqa: E731
    out = []
    for flag, src in ((False, have), (True, ahead)):
        for (d, lv), n in src.items():
            if n > 0:
                s = base[d]
                virtual = not flag and (d, lv) in vkeys
                nxt = None if virtual and lv >= gamedata.max_level(d, cap_) else _next(d, lv)  # a max-1 unit buys nothing
                # a card shows the level it buys, the same art its timeline bar draws once queued; a maxed card keeps its own
                # (2026-11-16, his picks: TH19 art before queueing, then every building to match the timeline)
                t = {**s, "level": lv, "cnt": n, "ahead": flag, "icon": gamedata.icon(d, lv + 1 if nxt else lv),
                     "predicted": s["predicted"] and not flag,
                     "max": max(gamedata.max_level(d, cap_), lv), "next": nxt, "peek": gamedata.peeked(d, lv + 1)}
                if virtual:
                    t["virtual"] = True
                # what makes level 1 of an item the village does not own: an event or Trader buy, else the building
                # that unlocks it (a unit) or its Blacksmith level (equipment), also when level 1 is its max
                own = []
                if virtual and lv == 1:
                    if s["category"] == "hero-equipment" and gamedata.event_piece(d):
                        own.append({"name": "Event or Trader", "level": None, "count": 1, "at": "untracked",
                                    "text": "Buy in an event or from the Trader"})
                    elif (u := gamedata.unlocked_by(d) or gamedata.requires(d, 1)) and smax.get(u[0], 0) < u[1]:
                        own.append(lock((u[0], u[1], 1)))
                ls, unt = list(own), []
                if nxt and lv < t["max"] and (s["category"] != "town-hall" or (lv == th and not flag)):
                    # the tile's first remaining copy: a level-0 tile is the missing copies after the timeline took the front ones
                    k = max(len(halls(d)) - n if lv == 0 and not flag else 0, 0)
                    if lv == 0 and not flag and k < len(halls(d)) and halls(d)[k] > th:
                        t["hall"] = halls(d)[k]  # that copy's own hall: the page tiers it there, not at the first copy's
                    ls += [x for x in (lock(g) for g in need(d, lv, k, dict(resv))) if x not in ls]
                    unt = [{"name": f"{r['slug'].replace('-', ' ').title()} at max (not tracked)", "at": "untracked"}
                           for r in gamedata.HALL_RULES if s["category"] == "town-hall" and not r["tracked"] and th == r["at"]]
                if ls or unt:
                    t["locks"] = ls + unt
                    t["lock"] = next((x for x in ls if x["at"] is None), None) or (max(ls, key=lambda x: x["at"]) if ls else unt[0])
                if rel := _unreleased(d, lv):
                    t["release"] = rel  # a hall not out yet queues to its release instead of starting
                out.append(t)
    return out


def _cut_wall(c, tag, th, wall, at):
    """Mark 071223 #3: a tile's next cost and time with the Gold Pass and live events taken off, the undiscounted
    figures kept as base_cost / base_secs (only when something was cut). Priced at `at`, not the item's queued start."""
    for t in wall:
        if t["next"] and t["facility"]:
            cut = _eff(c, tag, th, t["data_id"], t["level"], t["facility"], _step(t["data_id"], t["level"]), at)
            if (cut["cost"], cut["secs"]) != (t["next"]["cost"], t["next"]["secs"]):
                t["next"] = {**t["next"], "base_cost": t["next"]["cost"], "base_secs": t["next"]["secs"], **cut}


def _eff(c, tag, th, data_id, from_level, facility, step, at):
    """Duration and cost of one upgrade step if it starts at `at` (Gold Pass and event cuts, before any potion)."""
    cat, scb = gamedata.entity(data_id)["category"], gamedata.sc_base(data_id)
    tab = g.get("mod_tab") if has_app_context() else None  # set by village() only, so no route reads a stale copy
    cls = "crafted" if cat == "crafted-module" else "supercharge" if scb and from_level + 1 > scb else cat
    return modifiers.effective(c, {"facility": facility, "resource": step["buildCostResource"], "cls": cls,
                                   "secs": step["buildTime"], "cost": step["buildCost"], "th": th}, at, tag,
                               tab[1] if tab and tab[0] == tag else None)


def _queue(c, acct, upgrades=None):
    """The village's queue placed on lanes, reminders re-posted at each item's planned start.
    An item whose level no longer has a copy (a paste or a finished timer moved it) is dropped. One whose level the
    loaded game data does not know (old data, a level lost from the wiki overlay) is only left out, never deleted: it
    comes back with the data. So is everything, on the machine that may not write the store."""
    if upgrades is None:
        upgrades = _projected(c, acct["tag"])
    for u in upgrades:
        u["group"] = gamedata.group(u["data_id"])
    items = []
    stored = _stored(c, acct["tag"])
    rows = c.execute("SELECT q.* FROM queue_item q WHERE q.tag=? ORDER BY q.position, q.id", (acct["tag"],)).fetchall()
    def made_by(rs):  # a level's copy exists now, or a running or queued upgrade from the level below will make it
        return {(u["data_id"], u["from_level"] + 1) for u in upgrades} | {(r["data_id"], r["from_level"] + 1) for r in rs}
    while True:  # dropping a row can strand the rows chained on it, so repeat until every survivor is vouched for
        made = made_by(rows)
        tl = [{"data_id": u["data_id"], "from_level": u["from_level"]} for u in upgrades] + \
             [{"data_id": r["data_id"], "from_level": r["from_level"]} for r in rows]
        cap_ = cap(acct["th_level"], tl)
        recs = _virtual(c, acct, cap_)
        have = _effective(c, acct, tl, False, recs)  # stored plus virtual copies vouch for a level
        steps = {}
        for r in rows:
            try:
                steps[r["id"]] = (gamedata.entity(r["data_id"]), _step(r["data_id"], r["from_level"]))
            except KeyError:
                steps[r["id"]] = (None, None)
        bad = [r for r in rows if steps[r["id"]][1] and not (
            ((r["data_id"], r["from_level"]) in have or (r["data_id"], r["from_level"]) in made)
            and _th_gate(r["data_id"], r["from_level"], cap_) is None)]
        if not bad:
            break
        for r in bad if wheel.holds() else ():  # fresh read inside _unpin, so a successor already rewired onto a row dropped later is rewired again
            _unpin(c, acct["tag"], r["id"])
            c.execute("DELETE FROM queue_item WHERE id=?", (r["id"],))
            notify_glue.unqueued(r["id"])
        gone = {r["id"] for r in bad}
        rows = [r for r in rows if r["id"] not in gone]
    rows = [r for r in rows if steps[r["id"]][1]]
    while True:  # a level only an unknown row would make goes undrawn with it
        made = made_by(rows)
        kept = [r for r in rows if (r["data_id"], r["from_level"]) in have or (r["data_id"], r["from_level"]) in made]
        if len(kept) == len(rows):
            break
        rows = kept
    need, _ = _prereqs(stored, acct["th_level"], recs)
    run0 = {}
    for u in upgrades:
        if u["from_level"] == 0:
            run0[u["data_id"]] = run0.get(u["data_id"], 0) + 1
    resv, seen = {}, {}  # merge sources reserved so far; level-0 items met per building (the k-th takes the k-th missing copy)
    for r in rows:
        e, step = steps[r["id"]]
        k = run0.get(r["data_id"], 0) + seen.get(r["data_id"], 0) if r["from_level"] == 0 else 0
        seen[r["data_id"]] = seen.get(r["data_id"], 0) + (r["from_level"] == 0)
        items.append({**dict(r), "name": e["name"], "category": e["category"], "icon": gamedata.icon(r["data_id"], r["from_level"] + 1), "secs": step["buildTime"],
                      "resource": step["buildCostResource"], "cost": step["buildCost"],
                      "group": gamedata.group(r["data_id"]),
                      "gates": need(r["data_id"], r["from_level"], k, resv),
                      # an unreleased hall waits for its release; a planned start (mark 223241 #3) waits for its time
                      "not_before": max(filter(None, (_unreleased(r["data_id"], r["from_level"]), r["start_at"])), default=None,
                                        key=lambda t: db.parse(t).timestamp())})
    def eff(q, at):
        return _eff(c, acct["tag"], acct["th_level"], q["data_id"], q["from_level"], q["facility"],
                    {"buildTime": q["secs"], "buildCost": q["cost"], "buildCostResource": q["resource"]}, at)

    now = db.now()  # potions still running carry onto queued items that start inside them
    boosts = {f: [(a, b, x) for _, a, b, x in db.live_boosts(c, acct["tag"], f, now)] for f in db.FACILITIES}
    out = db.schedule(items, upgrades, acct["builders"], now, have, lambda q, at: eff(q, at)["secs"], boosts)
    for x in out:  # keep the undiscounted figures for the page; secs and cost are what it really takes
        e = eff(x, x["start"])
        x.update(base_secs=x["secs"], base_cost=x["cost"], secs=e["secs"], cost=e["cost"])
        if x.get("instant"):  # a Hammer or Book plan: the bar takes no time, plan_secs is what it would have taken
            x.update(plan_secs=x["secs"], secs=0)
    return out


def _unpin(c, tag, qid, row=None):
    """Items chained right after `qid` take its place in the chain (it is moving, starting or leaving)."""
    row = row or c.execute("SELECT after_q, after_u, pin_lane FROM queue_item WHERE id=? AND tag=?", (qid, tag)).fetchone()
    if row:
        c.execute("UPDATE queue_item SET after_q=?, after_u=?, pin_lane=? WHERE after_q=? AND tag=? AND id<>?",
                  (row["after_q"], row["after_u"], row["pin_lane"], qid, tag, qid))


def _projected(c, tag):
    """The village's running upgrades with a recurring helper's projected finish as finishes_at: the order
    /api/village draws lanes in, so every queue placement and pin agrees with the page."""
    proj = {h["recur"]["upgrade_id"]: h["recur"]["finish"] for h in _helpers(c, tag) if h["recur"]}
    return [{**dict(r), "finishes_at": proj.get(r["id"]) or r["finishes_at"]}
            for r in c.execute("SELECT * FROM upgrade WHERE tag=?", (tag,))]


def _row_start(c, tag, fac, lane):
    """The pin for "first on row `lane`" (after_q, after_u, pin_lane). Rows are stable builder slots since
    migration 019, so it pins the row itself, never the timer on it: a timer finishing no longer frees the chain."""
    return (None, None, lane)


def _freeze(c, acct, q=None):
    """Pin every unpinned queued item to the row it is drawn on, so one drop never reflows the rest onto other
    builders (the dropped item would follow its target there, landing on a row he didn't drop it on).
    `q`: the queue the caller already placed in this transaction."""
    q = q if q is not None else _queue(c, acct)
    qids = {x["id"] for x in q}
    uids = {r[0] for r in c.execute("SELECT id FROM upgrade WHERE tag=?", (acct["tag"],))}
    for x in q:
        if x.get("goblin") or x.get("after_q") in qids or x.get("after_u") in uids or x.get("pin_lane") is not None:
            continue  # a goblin item has no row to pin; the rest are already pinned to something that still exists
        # by seq, not start: instant items share a start with their neighbours
        prev = [y for y in q if y["facility"] == x["facility"] and y["lane"] == x["lane"] and y["seq"] < x["seq"]]
        pin = (max(prev, key=lambda y: y["seq"])["id"], None, None) if prev else _row_start(c, acct["tag"], x["facility"], x["lane"])
        c.execute("UPDATE queue_item SET after_q=?, after_u=?, pin_lane=? WHERE id=?", (*pin, x["id"]))


def _pin(c, acct, ids, pin, real=None):
    """A drop (mark 2026-11-11-045146 #1): pin {id, after: <queued id>} chains it right after that item on its
    lane; {id, lane: n} puts it first on builder row n. Whatever was in that spot now follows it, so a lane's
    chain can grow without limit. Returns the new order, or an error string."""
    real = real or {}
    if not isinstance(pin, dict) or not isinstance(pin.get("id"), int) or pin["id"] not in ids:
        return "pin.id must be a queued id"
    tag, me = acct["tag"], real.get(pin["id"], pin["id"])
    row = c.execute("SELECT facility, goblin, data_id, from_level FROM queue_item WHERE id=? AND tag=?", (me, tag)).fetchone()
    if not row:
        return "pin.id must be a queued id"
    if row["goblin"]:
        return "a goblin item has no row to pin"
    ids = [i for i in ids if i != pin["id"]]
    after, lane = pin.get("after"), pin.get("lane")
    if after is not None:
        x = real.get(after, after) if isinstance(after, int) and not isinstance(after, bool) else None
        xr = x is not None and c.execute("SELECT facility, goblin FROM queue_item WHERE id=? AND tag=?", (x, tag)).fetchone()
        if not xr or after not in ids or xr["facility"] != row["facility"]:
            return "pin.after must be another queued item of the same kind"
        if xr["goblin"]:
            return "a goblin item has no row to pin"
        bad = lambda r, lo: r["data_id"] == row["data_id"] and (r["from_level"] > row["from_level"] if lo else  # noqa: E731
                                                                  r["from_level"] < row["from_level"])
        msg = lambda hi, lo: f"Level {hi + 1} comes after level {lo + 1} of the same item"  # noqa: E731
        # ponytail: O(chain length) walks, chains are tens of items; seen guards a stored cycle
        seen, y = set(), x
        while y is not None and y not in seen:  # the chain the drop lands in, back to its head
            seen.add(y)
            r = c.execute("SELECT data_id, from_level, after_q FROM queue_item WHERE id=? AND tag=?", (y, tag)).fetchone()
            if not r:
                break
            if bad(r, True):
                return msg(r["from_level"], row["from_level"])
            y = r["after_q"]
        seen, todo = {me}, [me]
        while todo:  # what follows the dropped item stays behind it
            for r in c.execute("SELECT id, data_id, from_level FROM queue_item WHERE after_q=? AND tag=?", (todo.pop(), tag)):
                if r["id"] not in seen:
                    seen.add(r["id"])
                    todo.append(r["id"])
                    if bad(r, False):
                        return msg(row["from_level"], r["from_level"])
        new, spot = (x, None, None), ids.index(after) + 1
        same = ("after_q=?", (x,))
    elif isinstance(lane, int) and not isinstance(lane, bool) and 0 <= lane < 16:
        new = _row_start(c, tag, row["facility"], lane)
        same = ("after_u=?", (new[1],)) if new[1] is not None else ("pin_lane=? AND facility=?", (lane, row["facility"]))
        spot = 0  # first in line, so nothing unpinned takes that lane ahead of it
    else:
        return "pin needs after or lane"
    _unpin(c, tag, me)
    c.execute("UPDATE queue_item SET after_q=?, after_u=?, pin_lane=? WHERE " + same[0] + " AND tag=? AND id<>?",  # noqa: S608  # WHERE fragment is one of two literals above
              (me, None, None, *same[1], tag, me))
    c.execute("UPDATE queue_item SET after_q=?, after_u=?, pin_lane=? WHERE id=?", (*new, me))
    ids.insert(spot, pin["id"])
    return ids


def _remind(queue):
    """Post reminders after the clash transaction commits: notify.db writes are slow on /mnt/c, and holding
    clash.db's write lock through them made concurrent page polls fail with "database is locked" (2026-11-10)."""
    notify_glue.queued_all(queue)


def _body_ints(b: Any, *keys: str) -> TypeGuard[dict[str, Any]]:
    return isinstance(b, dict) and all(isinstance(b.get(k), int) and not isinstance(b.get(k), bool)
                                       and 0 <= b[k] < 2**62 for k in keys)


def _idle(c, tag, data_id, frm):
    """(stored copies at the level, running upgrades from it)."""
    have = c.execute("SELECT cnt FROM structure WHERE tag=? AND data_id=? AND level=?", (tag, data_id, frm)).fetchone()
    running = c.execute("SELECT COUNT(*) FROM upgrade WHERE tag=? AND data_id=? AND from_level=?", (tag, data_id, frm)).fetchone()[0]
    return (have[0] if have else 0), running


def _virtual_at(c, acct, data_id, frm):
    """The virtual record (gamedata.expected at the real hall) for this level, or None: what bounds a materialized copy."""
    return next((r for r in _virtual(c, acct, acct["th_level"]) if (r["data_id"], r["level"]) == (data_id, frm) and r["cnt"] > 0), None)


def _materialize(c, tag, data_id, frm):
    """Write one virtual copy as a stored row (cnt + 1, predicted 1) inside the caller's transaction. A merged building
    also takes its MERGES source copies out of the store (lowest level that qualifies), as the game does."""
    c.execute("INSERT INTO structure (tag, data_id, level, cnt, predicted) VALUES (?,?,?,1,1) "
              "ON CONFLICT(tag, data_id, level) DO UPDATE SET cnt = cnt + 1, predicted = 1, "
              "observed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')", (tag, data_id, frm))
    for base, lvl, n in gamedata.MERGES.get(gamedata._index().get(data_id, {}).get("id"), ()):
        b = gamedata._slug(base)["dataId"]
        for _ in range(n):
            # an idle copy first: one with a running timer keeps it (its finish moves that copy); then any, as before
            r = c.execute("SELECT s.level FROM structure s WHERE s.tag=? AND s.data_id=? AND s.level>=? AND s.cnt>0 "
                          "ORDER BY s.cnt <= (SELECT COUNT(*) FROM upgrade u WHERE u.tag=s.tag AND u.data_id=s.data_id "
                          "AND u.from_level=s.level), s.level LIMIT 1", (tag, b, lvl)).fetchone()
            if r:  # ponytail: a source already gone (a paste moved it) is skipped, not an error
                c.execute("DELETE FROM structure WHERE tag=? AND data_id=? AND level=? AND cnt=1", (tag, b, r[0]))
                c.execute("UPDATE structure SET cnt = cnt - 1 WHERE tag=? AND data_id=? AND level=?", (tag, b, r[0]))


def _unmerge(c, tag, data_id):
    """Undo of a merged building's first level: the copy Start wrote goes and its MERGES sources come back. A copy read
    off a paste (predicted 0) stays: the game made that merge."""
    parts = gamedata.MERGES.get(gamedata._index().get(data_id, {}).get("id"))
    if not parts:
        return
    at0 = (tag, data_id)
    if not c.execute("UPDATE structure SET cnt = cnt - 1 WHERE tag=? AND data_id=? AND level=0 AND predicted=1 AND cnt>1", at0).rowcount \
            and not c.execute("DELETE FROM structure WHERE tag=? AND data_id=? AND level=0 AND predicted=1", at0).rowcount:
        return
    for base, lvl, n in parts:  # ponytail: they return at the level the merge asks for, a higher one needs the next paste
        c.execute("INSERT INTO structure (tag, data_id, level, cnt, predicted) VALUES (?,?,?,?,1) "
                  "ON CONFLICT(tag, data_id, level) DO UPDATE SET cnt = cnt + excluded.cnt, predicted = 1, "
                  "observed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')", (tag, gamedata._slug(base)["dataId"], lvl, n))


class Refused(Exception):
    """A queue add the rules turn down: msg for the page, status 400 (never valid) or 409 (a conflict)."""
    def __init__(self, msg, status):
        super().__init__(msg)
        self.msg, self.status = msg, status


def _add(c, acct, data_id, from_level, goblin=False):
    """Queue one upgrade inside the caller's transaction and return the new queue id; raises Refused."""
    try:
        e, step = gamedata.entity(data_id), _step(data_id, from_level)
    except KeyError:
        raise Refused("data_id and from_level must name a known structure", 400) from None
    if step is None or e["category"] in _NO_TIMER:
        raise Refused("No next level to queue", 400)
    fac = _FACILITY.get(e["category"], "builder")
    if goblin and fac == "pet_house":
        raise Refused("The pet house has no goblin", 400)
    key = (acct["tag"], data_id, from_level)
    tl = [{"data_id": r[0], "from_level": r[1], "end": ""} for r in c.execute(
        "SELECT data_id, from_level FROM upgrade WHERE tag=? UNION ALL SELECT data_id, from_level FROM queue_item WHERE tag=?",
        (acct["tag"],) * 2)]
    cap_ = cap(acct["th_level"], tl)
    recs = _virtual(c, acct, cap_)
    eff = _effective(c, acct, tl, True, recs)  # stored plus virtual copies; a locked unit is a copy too, its lock is checked below
    # copies at the level now, plus the ones running or queued upgrades from the level below will make,
    # less the ones already upgrading or queued from it: level N+1 can queue behind level N
    n = lambda sql, lv: c.execute(sql, (acct["tag"], data_id, lv)).fetchone()[0]  # noqa: E731
    ups = lambda lv: n("SELECT COUNT(*) FROM upgrade WHERE tag=? AND data_id=? AND from_level=?", lv) \
        + n("SELECT COUNT(*) FROM queue_item WHERE tag=? AND data_id=? AND from_level=?", lv)  # noqa: E731
    free = eff.get((data_id, from_level), 0) + ups(from_level - 1) - ups(from_level)
    if free <= 0 and not any(d == data_id and k > 0 for (d, _), k in eff.items()):
        raise Refused(_no_copy(acct, data_id, from_level), 400)  # a catalog item the village does not own
    if free <= 0:
        raise Refused("Every copy at that level is already upgrading or queued", 409)
    if why := _th_gate(data_id, from_level, cap_):
        raise Refused(why, 400)
    stored = _stored(c, acct["tag"])
    need, _ = _prereqs(stored, acct["th_level"], recs)
    resv: dict = {}  # merge sources the queued merges already hold
    for (qd,) in c.execute("SELECT data_id FROM queue_item WHERE tag=? AND from_level=0 ORDER BY position, id", (acct["tag"],)):
        need(qd, 0, 0, resv)
    for gate in need(data_id, from_level, ups(0) if from_level == 0 else 0, resv):
        if (lk := _gate_lock(stored, tl, gate))["at"] is None:  # no running or queued upgrade makes it
            raise Refused(lk.get("text") or f"Queue {lk['name']} {lk['level']} first", 400)
    return c.execute("INSERT INTO queue_item (tag, data_id, from_level, facility, goblin, position) VALUES "
                     "(?,?,?,?,?,(SELECT COALESCE(MAX(position), 0) + 1 FROM queue_item WHERE tag=?))",
                     (*key, fac, int(goblin), acct["tag"])).lastrowid


@bp.route("/api/queue", methods=["POST"])
def queue_add():
    """Queue an upgrade for when its facility frees: {tag, data_id, from_level, goblin?}."""
    b = request.get_json(silent=True)
    if not _body_ints(b, "data_id", "from_level") or not isinstance(b.get("tag"), str):
        return _err("tag, data_id and from_level are required", 400)
    with db.conn() as c:
        db._begin(c)
        acct = _acct(c, b["tag"])
        if acct is None:
            return _err("Unknown account", 404)
        try:  # _add refuses an unknown structure or one with no next level
            qid = _add(c, acct, b["data_id"], b["from_level"], b.get("goblin") is True)
        except Refused as r:
            return _err(r.msg, r.status)
        q = _queue(c, acct)
    _remind(q)
    return jsonify({"id": qid, "queue": q})


@bp.route("/api/queue/instant", methods=["POST"])
def queue_instant():
    """Plan a Hammer or Book onto a queued item (it then takes no time), or clear it: {tag, id, kind: "hammer"|"book"|null}."""
    b = request.get_json(silent=True)
    if not _body_ints(b, "id") or not isinstance(b.get("tag"), str) or "kind" not in b or b["kind"] not in (None, "hammer", "book"):
        return _err("tag, id and kind (hammer, book or null) are required", 400)
    with db.conn() as c:
        db._begin(c)
        r = c.execute("SELECT tag, data_id, goblin FROM queue_item WHERE id=? AND tag=?", (b["id"], b["tag"])).fetchone()
        if r is None:
            return _err("No such queue item", 404)
        if r["goblin"] or gamedata.entity(r["data_id"])["category"] in _NO_TIMER:
            return _err("A goblin item or a wall takes no Hammer or Book", 400)
        c.execute("UPDATE queue_item SET instant=? WHERE id=?", (b["kind"], b["id"]))
        q = _queue(c, _acct(c, r["tag"]))
    _remind(q)
    return jsonify({"queue": q})


@bp.route("/api/queue/multi", methods=["POST"])
def queue_multi():
    """Queue levels from_level+1 .. to_level of one item on one column, each chained after the last:
    {tag, data_id, from_level, to_level, lane: int | "g"}. All or nothing: one refused level saves none."""
    b = request.get_json(silent=True)
    if not _body_ints(b, "data_id", "from_level", "to_level") or not isinstance(b.get("tag"), str):
        return _err("tag, data_id, from_level and to_level are required", 400)
    lane = b.get("lane")
    if lane != "g" and (not isinstance(lane, int) or isinstance(lane, bool) or lane < 0):
        return _err("lane must be a column number or \"g\"", 400)
    # ponytail: 20 levels per run caps the one transaction; raise it if a longer run is ever wanted
    if not 1 <= b["to_level"] - b["from_level"] <= 20:
        return _err("to_level must be 1 to 20 levels above from_level", 400)
    try:
        fac = _FACILITY.get(gamedata.entity(b["data_id"])["category"], "builder")
    except KeyError:
        return _err("data_id must name a known structure", 400)
    try:
        with db.conn() as c:
            db._begin(c)
            acct = _acct(c, b["tag"])
            if acct is None:
                return _err("Unknown account", 404)
            q = _queue(c, acct)
            goblin = lane == "g"
            # the columns the page draws: builders, running builder timers (db.schedule's lanes), queued lanes
            run = c.execute("SELECT MAX(COUNT(*), COALESCE(MAX(slot) + 1, 0)) FROM upgrade WHERE tag=? AND facility='builder' AND extra=0",
                            (acct["tag"],)).fetchone()[0]
            drawn = max([acct["builders"], run] + [x["lane"] + 1 for x in q if x["facility"] == "builder" and not x.get("goblin")])
            if not goblin and lane >= (drawn if fac == "builder" else 1):
                return _err("No such column for that item", 400)
            _freeze(c, acct, q)  # the column's tail is what is drawn, so nothing reflows under the new chain
            col = [x for x in q if x["facility"] == fac and x["lane"] == lane]
            pin = (max(col, key=lambda x: x["seq"])["id"], None, None) if col \
                else (None, None, None) if goblin else _row_start(c, acct["tag"], fac, lane)
            ids = []
            for lv in range(b["from_level"], b["to_level"]):
                try:
                    qid = _add(c, acct, b["data_id"], lv, goblin)
                except Refused as r:
                    raise Refused(f"Level {lv + 1}: {r.msg}", r.status) from r
                c.execute("UPDATE queue_item SET after_q=?, after_u=?, pin_lane=? WHERE id=?", (*pin, qid))
                ids.append(qid)
                pin = (qid, None, None)
            q = _queue(c, acct)
    except Refused as r:  # db.conn rolled the whole run back
        return _err(r.msg, r.status)
    _remind(q)
    return jsonify({"id": ids[0], "ids": ids, "queue": q})  # id: the page names a row it queues one level at a time by it


@bp.route("/api/queue/remove", methods=["POST"])
def queue_remove():
    b = request.get_json(silent=True)
    if not _body_ints(b, "id"):
        return _err("id is required", 400)
    with db.conn() as c:
        db._begin(c)
        r = c.execute("SELECT tag FROM queue_item WHERE id=?", (b["id"],)).fetchone()
        if r:
            _unpin(c, r["tag"], b["id"])
        c.execute("DELETE FROM queue_item WHERE id=?", (b["id"],))
    notify_glue.unqueued(b["id"])
    return jsonify({"id": b["id"]})


@bp.route("/api/queue/start_at", methods=["POST"])
def queue_start_at():
    """Plan when a queued item starts (mark 2026-12-06-223241 #3): {tag, id, at: ISO time | null}. It never starts
    before `at`, even with its lane free; null clears it (as soon as a lane frees)."""
    b = request.get_json(silent=True)
    if not _body_ints(b, "id") or not isinstance(b.get("tag"), str) or "at" not in b:
        return _err("tag, id and at (an ISO time or null) are required", 400)
    at = b["at"]
    if at is not None:
        try:
            t = datetime.fromisoformat(at)
        except (TypeError, ValueError):
            t = None
        if t is None or t.tzinfo is None:  # a time with no zone could be anyone's clock
            return _err("at must be an ISO time with a zone, or null", 400)
        at = t.astimezone(timezone.utc).strftime(db.FMT)
    with db.conn() as c:
        db._begin(c)
        if c.execute("UPDATE queue_item SET start_at=? WHERE id=? AND tag=?", (at, b["id"], b["tag"])).rowcount == 0:
            return _err("No such queue item", 404)
        q = _queue(c, _acct(c, b["tag"]))
    _remind(q)
    return jsonify({"queue": q})


@bp.route("/api/queue/complete", methods=["POST"])
def queue_complete():
    """A queued upgrade that is already done in game: the copy levels up now and the item leaves the queue (mark 082806 #1)."""
    b = request.get_json(silent=True)
    if not _body_ints(b, "id"):
        return _err("id is required", 400)
    with db.conn() as c:
        db._begin(c)
        r = c.execute("SELECT * FROM queue_item WHERE id=?", (b["id"],)).fetchone()
        if r is None:
            return _err("No such queue item", 404)
        have, running = _idle(c, r["tag"], r["data_id"], r["from_level"])
        if have <= running and (acct := _acct(c, r["tag"])) and _virtual_at(c, acct, r["data_id"], r["from_level"]):
            _materialize(c, r["tag"], r["data_id"], r["from_level"])  # every stored copy is busy: the missing one is the one done
        elif have <= running:
            return _err("No copy at that level yet: an earlier level is still upgrading", 409)
        _unpin(c, r["tag"], b["id"], r)
        db._move_count(c, r["tag"], r["data_id"], r["from_level"], r["from_level"] + 1, 1)
        c.execute("DELETE FROM queue_item WHERE id=?", (b["id"],))
    notify_glue.unqueued(b["id"])
    return jsonify({"id": b["id"]})


@bp.route("/api/queue/order", methods=["PUT"])
def queue_order():
    """Reorder one village's queue: {tag, ids: [every queued id, in the new order], pin? | pins?: [pin]: see _pin}.
    `pins` replays several drops in one write: a selected group dragged together (mark 110228 #1)."""
    b = request.get_json(silent=True)
    ids = b.get("ids") if isinstance(b, dict) else None
    if not isinstance(b, dict) or not isinstance(b.get("tag"), str) or not isinstance(ids, list) \
            or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids) or len(set(ids)) != len(ids):
        return _err("tag and ids (distinct queued ids) are required", 400)
    with db.conn() as c:
        db._begin(c)
        acct = _acct(c, b["tag"])
        if acct is None:
            return _err("Unknown account", 404)
        every = [r["id"] for r in c.execute("SELECT id FROM queue_item WHERE tag=? ORDER BY position, id", (acct["tag"],))]
        left = [i for i in every if i not in ids]
        shown = {x["id"] for x in _queue(c, acct)} if left else set()
        if not set(ids) <= set(every) or shown & set(left):
            return _err("ids must list every queued item exactly once", 409)
        ids = ids + left  # rows _queue leaves out (level unknown to the loaded data) keep their place at the end
        pins = p if isinstance(p := b.get("pins"), list) else [b["pin"]] if b.get("pin") is not None else []
        if pins:
            _freeze(c, acct)
        for pin in pins:
            ids = _pin(c, acct, ids, pin)
            if isinstance(ids, str):
                c.rollback()  # a refused drop leaves the freeze and every earlier pin unwritten too
                return _err(ids, 400)
        c.executemany("UPDATE queue_item SET position=? WHERE id=?", [(i + 1, q) for i, q in enumerate(ids)])
        q = _queue(c, acct)
    _remind(q)
    return jsonify({"queue": q})


@bp.route("/api/queue/plan", methods=["POST"])
def queue_plan():
    """Dry run for a drag: {tag, ids, adds?: [{id: <negative>, data_id, from_level}], pin? | pins?: [pin]} -> {queue} as it would
    land, nothing saved. `ids` is the full new order; a negative id stands for the card added under it."""
    b = request.get_json(silent=True)
    ids = b.get("ids") if isinstance(b, dict) else None
    adds = (b.get("adds") or []) if isinstance(b, dict) else None
    ok_add = lambda a: _body_ints(a, "data_id", "from_level") and isinstance(a.get("id"), int) and a["id"] < 0  # noqa: E731
    if not isinstance(b, dict) or not isinstance(b.get("tag"), str) or not isinstance(ids, list) \
            or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids) or len(set(ids)) != len(ids) \
            or not isinstance(adds, list) or not all(ok_add(a) for a in adds):
        return _err("tag and ids are required", 400)
    with db.conn() as c:
        db._begin(c)
        acct = _acct(c, b["tag"])
        if acct is None:
            return _err("Unknown account", 404)
        pins = p if isinstance(p := b.get("pins"), list) else [b["pin"]] if b.get("pin") is not None else []
        if pins:
            _freeze(c, acct)  # the layout as drawn, before the cards a preview added
        fake = {}  # real row id -> the placeholder the page knows it by
        for a in adds:
            try:
                e = gamedata.entity(a["data_id"])
            except KeyError:
                return _err("Unknown structure", 400)
            rid = c.execute("INSERT INTO queue_item (tag, data_id, from_level, facility, position) VALUES (?,?,?,?,0)",
                            (acct["tag"], a["data_id"], a["from_level"], _FACILITY.get(e["category"], "builder"))).lastrowid
            fake[rid] = a["id"]
        real = {v: k for k, v in fake.items()}
        for pin in pins:  # a preview replays every drop it made so far, since nothing it planned was saved
            ids = _pin(c, acct, ids, pin, real)
            if isinstance(ids, str):
                c.rollback()
                return _err(ids, 400)
        c.executemany("UPDATE queue_item SET position=? WHERE id=? AND tag=?",
                      [(i + 1, real.get(q, q), acct["tag"]) for i, q in enumerate(ids)])
        q = _queue(c, acct)
        c.rollback()  # a plan, never a write
    return jsonify({"queue": [{**x, "id": fake.get(x["id"], x["id"])} for x in q]})


@bp.route("/api/start", methods=["POST"])
def start():
    b = request.get_json(silent=True) or {}
    try:
        data_id, frm = int(b["data_id"]), int(b["from_level"])
        e = gamedata.entity(data_id)
        step = _step(data_id, frm)
    except (KeyError, TypeError, ValueError, OverflowError):
        return _err("data_id and from_level must name a known structure", 400)
    if step is None or e["category"] in _NO_TIMER:
        return _err("No next level to start", 400)
    fin = _iso(b["finishes_at"]) if b.get("finishes_at") else None
    if b.get("finishes_at") and fin is None:
        return _err("finishes_at is not a time", 400)
    qid = b.get("queue_id")
    if qid is not None and not _body_ints(b, "queue_id"):  # bounded: a huge id is an OverflowError (500) in sqlite
        return _err("queue_id must be a queue item id", 400)
    with db.conn() as c:
        db._begin(c)  # the copy and running counts below and the insert are one unit, so a double Start runs once
        acct = _acct(c, b.get("tag"))
        if acct is None:
            return _err("Unknown account", 404)
        qrow = None
        if qid is not None:  # the row he started must be this village's and match what the body says
            qrow = c.execute("SELECT data_id, from_level, goblin, instant FROM queue_item WHERE id=? AND tag=?",
                             (qid, acct["tag"])).fetchone()
            if qrow is None or (qrow["data_id"], qrow["from_level"]) != (data_id, frm):
                return _err("That queue item is gone or does not match", 409)
            if qrow["instant"] == "book":  # a Book ends the upgrade on use (2026-11-17: a Duke Book ran its full 6 days)
                fin = db.now()
        if fin is None:  # discounts at this instant are frozen into the finish; potions act on it below
            secs = _eff(c, acct["tag"], acct["th_level"], data_id, frm, _FACILITY.get(e["category"], "builder"),
                        step, db.now())["secs"]
            fin = (datetime.now(timezone.utc) + timedelta(seconds=secs)).strftime(db.FMT)
        have, running = _idle(c, acct["tag"], data_id, frm)
        recs = _virtual(c, acct, acct["th_level"])
        virt = have <= running and any((r["data_id"], r["level"]) == (data_id, frm) and r["cnt"] > 0 for r in recs)  # a missing copy this Start would write
        if not have and not virt:
            return _err(_no_copy(acct, data_id, frm), 400)
        if why := _th_gate(data_id, frm, acct["th_level"]):
            return _err(why, 400)
        stored = _stored(c, acct["tag"])
        need, _ = _prereqs(stored, acct["th_level"], recs)
        if g := need(data_id, frm, have if virt else 0, {}):  # any unmet prerequisite is a lock: no Start
            lk = _gate_lock(stored, (), g[0])
            return _err(lk.get("text") or f"Needs {lk['name']} {lk['level']} first", 400)
        if rel := _unreleased(data_id, frm):
            return _err(f"Town Hall {frm + 1} is not out until {rel}; queue it and it starts then", 400)
        if running >= have and not virt:
            return _err("Every copy at that level is already upgrading", 409)
        g = gamedata.group(data_id)
        if g and any(gamedata.group(r[0]) == g for r in c.execute(
                "SELECT data_id FROM upgrade WHERE tag=? AND data_id<>?", (acct["tag"], data_id))):
            return _err("Another module of this crafted defense is upgrading; queue this one after it", 409)
        if virt:
            _materialize(c, acct["tag"], data_id, frm)  # same transaction as the timer: a refused Start below rolls it back
        try:
            uid = db.start_upgrade(c, acct["tag"], data_id, frm, _FACILITY.get(e["category"], "builder"), fin,
                                 extra=qrow["goblin"] if qrow else 0)
        except ValueError as ex:
            c.rollback()
            return _err(str(ex), 400)
        except db.FacilityFull as ex:
            c.rollback()
            return _err(str(ex), 409)
        except sqlite3.IntegrityError:
            c.rollback()
            return _err("That upgrade is already running", 409)
        if not b.get("finishes_at") and not (qrow and qrow["instant"] == "book"):  # a typed-in time is read off the game, boost already in it
            fin = db.inherit_boosts(c, uid, db.now()) or fin
        if qid is not None:  # a queued item he started: it leaves the queue
            # it runs on the row it was locked to, and what was chained after it follows on that row
            assert qrow is not None  # set and checked above whenever qid is
            export.hand_over(c, acct["tag"], uid, {"id": qid, "goblin": qrow["goblin"]})
            notify_glue.unqueued(qid)
        else:  # Start on a card: a queued copy of the same level leaves the queue too, as a paste does
            for q in export.take_started(c, acct["tag"], uid, data_id, frm):
                notify_glue.unqueued(q)
    return jsonify({"id": uid, "finishes_at": fin})


@bp.route("/api/finish", methods=["POST"])
def finish():
    b = request.get_json(silent=True) or {}
    if not _body_ints(b, "id") or (fin := _iso(b.get("finishes_at"))) is None:
        return _err("id and finishes_at are required", 400)
    with db.conn() as c:
        try:
            fin = db.edit_finish(c, b["id"], fin)
        except LookupError:
            return _err("No such upgrade", 404)
    return jsonify({"id": b["id"], "finishes_at": fin})


@bp.route("/api/undo", methods=["POST"])
def undo():
    b = request.get_json(silent=True) or {}
    if not _body_ints(b, "id"):
        return _err("id is required", 400)
    with db.conn() as c:
        db._begin(c)
        u = c.execute("SELECT tag, data_id, from_level FROM upgrade WHERE id=?", (b["id"],)).fetchone()
        db.undo_upgrade(c, b["id"])
        if u and u["from_level"] == 0:
            _unmerge(c, u["tag"], u["data_id"])
    return jsonify({"id": b["id"]})


def _pass(c, tag):
    got = modifiers.tiers(c, tag)
    return {f: got.get(f) for f in _FACILITIES}  # null = blank tier (counts as 0)


_FACILITIES = ("builder", "lab", "pet_house")


@bp.route("/api/modifiers")
def modifiers_get():
    with db.conn() as c:
        if not _acct(c, request.args.get("tag")):
            return _err("Unknown account", 404)
        return jsonify(_pass(c, request.args["tag"]))


@bp.route("/api/modifiers", methods=["PUT"])
def modifiers_put():
    b = request.get_json(silent=True)
    b = b if isinstance(b, dict) else {}
    if b.get("facility") not in _FACILITIES:
        return _err("Facility must be builder, lab or pet_house", 400)
    try:
        t = modifiers.tier(b.get("tier"))
        if t is not None and t > 20:  # Gold Pass tops out at 20 percent
            raise ValueError("Tier must be a number from 0 to 20")
    except ValueError as e:
        return _err(str(e), 400)
    with db.conn() as c:
        if not _acct(c, b.get("tag")):
            return _err("Unknown account", 404)
        c.execute("INSERT OR REPLACE INTO modifier (tag, facility, tier) VALUES (?,?,?)", (b["tag"], b["facility"], t))
    return jsonify({"facility": b["facility"], "tier": t})


@bp.route("/api/events")
def events():
    """Discount events, then CWL / Clan Games / jams from Supercell's month calendar (patch.fetch_calendar).
    A month with no calendar row for CWL or Clan Games (this month and next) gets the fixed monthly window."""
    with db.conn() as c:
        if wheel.holds():  # these two write clash.db; without the wheel the page reads what is there
            modifiers.seed_hammer_jam(c)  # idempotent; puts the known jam in the real DB on first read
            modifiers.sync_release_notes(c)
        out = [{"name": r["name"], "starts_at": r["starts_at"], "ends_at": r["ends_at"], "time_cut": r["time_cut"],
                "cost_cut": r["cost_cut"], "resources": json.loads(r["resources"]), "excludes": json.loads(r["excludes"]),
                "th_min": r["th_min"], "source": r["source"], "kind": "event"}
               for r in c.execute("SELECT * FROM event ORDER BY starts_at, name")]
        cal = [dict(r) | {"source": "Supercell month calendar"} for r in
               c.execute("SELECT name, kind, starts_at, ends_at FROM calendar_event ORDER BY starts_at, name")]
        # a calendar jam is drawn only when no discount row already covers it (the discount row carries the cuts)
        cal = [e for e in cal if e["kind"] != "jam" or not any(
            x["name"].lower() in e["name"].lower() and x["starts_at"] < e["ends_at"] and e["starts_at"] < x["ends_at"] for x in out)]
        today = datetime.now(timezone.utc)
        for y, m in ((today.year, today.month), (today.year + (today.month == 12), today.month % 12 + 1)):
            month = f"{y:04d}-{m:02d}"
            cal += [w | {"source": "usual monthly schedule"} for w in modifiers.usual_windows(y, m)
                    if not any(e["kind"] == w["kind"] and e["starts_at"][:7] == month for e in cal)]
        out += [{"time_cut": None, "cost_cut": None, "resources": [], "excludes": [], "th_min": None,
                 **e, "kind": "event" if e["kind"] == "jam" else e["kind"]} for e in cal]
    return jsonify(out)


@bp.route("/api/builders", methods=["PUT"])
def builders():
    b = request.get_json(silent=True) or {}
    n = b.get("builders")
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= 8:
        return _err("builders must be a whole number from 1 to 8", 400)
    with db.conn() as c:
        cur = c.execute("UPDATE account SET builders=? WHERE tag=?", (n, b.get("tag")))
        if cur.rowcount == 0:
            return _err("Unknown account", 404)
    return jsonify({"builders": n})


@bp.route("/api/paste", methods=["POST"])
def paste():
    body = request.get_json(silent=True)
    text = body.get("text") if isinstance(body, dict) else request.get_data(as_text=True)
    with db.conn() as c:
        res = export.apply(c, text if isinstance(text, str) else "", datetime.now(timezone.utc))
        # An export carries the tag but not the player name, so a village added by paste showed as
        # its tag until a war page happened to refresh it (2026-11-10, samrivera). Fetch it now.
        row = c.execute("SELECT name FROM account WHERE tag=?", (res["tag"],)).fetchone() if res["status"] != "rejected" else None
        if row is not None and not row["name"]:
            try:
                coc_api.refresh(c, res["tag"])
            except Exception:  # the name is cosmetic; the paste already landed
                pass
        acct = c.execute("SELECT * FROM account WHERE tag=?", (res["tag"],)).fetchone() if row is not None else None
        queue = []
        if acct:  # the same starts /api/village plans, recurring-helper projection included
            queue = _queue(c, acct)
    if acct:  # after the commit, as _remind is: notify.db writes are slow on /mnt/c
        res["notify_cleared"] = notify_glue.pasted(res["tag"], queue, db.now())
        _remind(queue)
    return jsonify(res), (400 if res["status"] == "rejected" else 200)


from . import patch_pages, plan_pages, tools_pages, war_pages  # noqa: E402,F401  routes for /plan, /layouts, /profile, /war, /patch, /ores, /zapquake, /compare, /guide
