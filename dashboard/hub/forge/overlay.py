"""League overlay: three glass cards over a Borderless game (spec 2026-11-10, plan Task 5).

Pure Win32 through ctypes plus Pillow, no Tk. One DWM acrylic window per card and one
per-pixel-alpha layered window on top, all click-through. The main thread owns the
windows, the hotkeys and the message loop; a worker thread does every network read and
hands results over through a queue plus PostThreadMessageW.

    pythonw.exe overlay.py              run (scheduled task, Task 8)
    python.exe  overlay.py --demo       paint the f2 state on DISPLAY2 (X=-2560) for 10 s
    python.exe  overlay.py --move       nudge the cards with the arrow keys, Enter saves
    python.exe  overlay.py --refresh-rules

`ctypes.windll` is touched only inside functions that run on Windows, so the module
imports (and `paint` runs) in WSL for the tests.
"""
from __future__ import annotations

import argparse
import ctypes
import colorsys
import contextlib
import json
import logging
import logging.handlers
import math
import os
import queue
import re
import sys
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from PIL import Image, ImageChops, ImageDraw, ImageFont

# ctypes' Windows-only names; pyright checks as Linux and cannot see them
_win: Any = ctypes

try:
    from . import overlay_rules as R
    from .lcu_poller import _LCU_TLS
except ImportError:                       # run as a script: python.exe forge\overlay.py
    import overlay_rules as R
    from lcu_poller import _LCU_TLS

log = logging.getLogger("forge-overlay")

HERE = Path(__file__).parent
FONT_DIR = HERE / "overlay-fonts"
RULES_PATH = HERE / "overlay-rules.json"
HOME = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "forge-poller"
LIVE_CLIENT = "https://127.0.0.1:2999/liveclientdata/allgamedata"
HUB_OVERLAY = "http://127.0.0.1:5002/forge/api/overlay"
DDRAGON = "https://ddragon.leagueoflegends.com"
DDRAGON_FALLBACK = "16.22.1"
CDRAGON_MINIMAP = "https://raw.communitydragon.org/latest/game/assets/ux/minimap/icons"   # the game's own minimap symbols
OBJ_ICON = {"Dragon": "dragon", "Elder": "dragon_elder", "Grubs": "grub", "Herald": "riftherald", "Baron": "baron"}
TIMEOUT = 2.0
POLL_IDLE, POLL_LIVE, HUB_EVERY = 3.0, 1.0, 3.0
FAILS_TO_END = 3
CANCEL_WINDOW = 3.0        # a second press of the same key inside this cancels the timer
UNKNOWN_SHOWN = 30.0       # a spell with no rules entry shows "?" this long
TAGS_SHOWN = 90.0          # per-player tag rows, then folded to one row
RIFT = 11

# ---------- look (plan Global Constraints; boxes are at 2560x1440 and scaled) ----------
W0, H0 = 2560, 1440
BOXES = {"enemy": (2186, 44, 370), "obj": (1984, 44, 190), "items": (1672, 1425, 280)}  # x, top|bottom, width
ROW, PAD_TOP, PAD_BOT = 28, 6, 8
INK, DIM = (255, 255, 255, 242), (255, 255, 255, 150)
AMBER, GREEN, RED = (244, 183, 64, 255), (98, 210, 162, 255), (255, 120, 110, 255)
FALLBACK_TINT = (0x20, 0x20, 0x20, 0x59)
SPELL_FILE = {"Flash": "SummonerFlash", "Teleport": "SummonerTeleport", "Cleanse": "SummonerBoost",
              "Exhaust": "SummonerExhaust", "Ghost": "SummonerHaste", "Heal": "SummonerHeal",
              "Barrier": "SummonerBarrier", "Ignite": "SummonerDot", "Smite": "SummonerSmite"}

ICONS: dict[str, Image.Image] = {}       # key ("CViego", "SFlash", "I3153") -> RGBA, filled by load_icons
_fonts: dict = {}
_icon_cache: dict = {}


def _font(weight, px):
    if (weight, px) not in _fonts:
        _fonts[(weight, px)] = ImageFont.truetype(str(FONT_DIR / f"Geist-{weight}.ttf"), px)
    return _fonts[(weight, px)]


def _a(c, f):
    """Colour with its alpha scaled by f."""
    return c[:3] + (round(c[3] * f),)


def fmt_time(s):
    return s if isinstance(s, str) else f"{s // 60}:{s % 60:02d}"


# ---------- layout and paint (pure) ----------
def _item_rows(state):
    """(label, value, value colour, icon key, dim) for the items card."""
    rows = []
    lead = state.get("lead")
    if lead is None:
        rows.append(("Gold lead", "?", DIM, None, False))
    else:
        v, complete = lead
        rows.append(("Gold lead" + ("" if complete else " ~"), f"{v:+,}", GREEN if v >= 0 else RED, None, False))
    nxt = state.get("next")
    if nxt:
        to_go = nxt["to_go"]
        rows.append((nxt["name"], "ready" if to_go <= 0 else f"{to_go:,} to go",
                     GREEN if to_go <= 0 else INK, nxt.get("icon"), bool(state.get("build_dim"))))
    if state.get("map") == RIFT:
        rows += [(label, None, INK, icon, False) for label, icon in state.get("reminders", [])]
    return rows


def _obj_rows(state):
    return [r for r in state.get("objectives", []) if r["state"] != "gone"] if state.get("map") == RIFT else []


def layout(state, boxes=BOXES):
    """Card name -> (x1, y1, x2, y2) at 2560x1440 for the cards this state draws."""
    out = {}
    x, y, w = boxes["enemy"]
    n = len(state.get("tag_rows", ()))
    out["enemy"] = (x, y, x + w, y + 116 + (4 + ROW * n if n else 0))
    rows = _obj_rows(state)
    if rows:
        x, y, w = boxes["obj"]
        out["obj"] = (x, y, x + w, y + PAD_TOP + ROW * len(rows) + PAD_BOT)
    x, bottom, w = boxes["items"]
    h = PAD_TOP + ROW * len(_item_rows(state)) + PAD_BOT
    out["items"] = (x, bottom - h, x + w, bottom)
    return out


def card_rects(state, boxes=BOXES, scale=1.0):
    return {k: tuple(round(v * scale) for v in r) for k, r in layout(state, boxes).items()}


def _icon(im, d, key, size, x, y):
    src = ICONS.get(key)
    if src is None:
        d.rounded_rectangle((x, y, x + size - 1, y + size - 1), size // 6, fill=(255, 255, 255, 28))
        return
    if (key, size) not in _icon_cache:
        ic = src.resize((size, size), Image.Resampling.LANCZOS)
        m = Image.new("L", (size, size), 0)
        ImageDraw.Draw(m).rounded_rectangle((0, 0, size - 1, size - 1), max(3, size // 6), fill=255)
        ic.putalpha(ImageChops.multiply(ic.getchannel("A"), m))
        _icon_cache[(key, size)] = ic
    im.alpha_composite(_icon_cache[(key, size)], (int(x), int(y)))


def _row(im, d, x, y, w, label, value, vcol, icon=None, f=1.0, icon_after=False):
    tx = x + 14
    if icon and not icon_after:
        _icon(im, d, icon, 22, tx, y + 3)
        tx += 28
    d.text((tx, y + 14), label, font=_font("Regular", 15), fill=_a(INK, f), anchor="lm")
    if icon and icon_after:
        _icon(im, d, icon, 22, tx + d.textlength(label, font=_font("Regular", 15)) + 6, y + 3)
    if value:
        d.text((x + w - 12, y + 14), value, font=_font("SemiBold", 17), fill=_a(vcol, f), anchor="rm")


def _enemy_card(im, d, rect, state):
    x, y, x2, _ = rect
    cell = (x2 - x - 20) / 5
    yy = y + PAD_TOP
    for n, e in enumerate(state.get("enemies", [])[:5]):
        cx = x + 10 + n * cell
        if e["champ"] is None:
            d.text((cx + cell / 2, yy + 24), "?", font=_font("SemiBold", 17), fill=DIM, anchor="mm")
        else:
            _icon(im, d, e["icon"], 34, cx + cell / 2 - 17, yy + 6)
        for m, (spell, left) in enumerate(e["spells"]):
            sx, sy = cx + cell / 2 - 33 + m * 34, yy + 46
            _icon(im, d, "S" + spell, 32, sx, sy)
            if left is not None:
                d.rounded_rectangle((sx, sy + 10, sx + 32, sy + 32), 3, fill=(0, 0, 0, 170))
                soon = isinstance(left, int) and left < 60
                d.text((sx + 16, sy + 21), fmt_time(left), font=_font("SemiBold", 13),
                       fill=AMBER if soon else INK, anchor="mm")
        d.text((cx + cell / 2, yy + 92), e["key"], font=_font("Medium", 13), fill=DIM, anchor="mm")
    for i, row in enumerate(state.get("tag_rows", ())):
        d.text((x + 14, yy + 114 + ROW * i + 14), row, font=_font("Regular", 15), fill=INK, anchor="lm")


def paint(state, boxes=BOXES, scale=1.0):
    """The layered window's picture: RGBA, 2560x1440 times scale, text and icons only
    inside the card boxes (the acrylic windows under it supply the glass)."""
    rects = layout(state, boxes)
    im = Image.new("RGBA", (W0, H0), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    _enemy_card(im, d, rects["enemy"], state)
    if "obj" in rects:
        x, y, x2, _ = rects["obj"]
        yy = y + PAD_TOP
        for r in _obj_rows(state):
            up = r["state"] == "up"
            soon = up or r["seconds"] <= 60
            _row(im, d, x, yy, x2 - x, r["name"].removeprefix("Inhib "), "up" if up else fmt_time(r["seconds"]),
                 AMBER if soon else INK, r.get("icon"), icon_after=True)
            yy += ROW
    x, y, x2, _ = rects["items"]
    yy = y + PAD_TOP
    for label, value, vcol, icon, dim in _item_rows(state):
        _row(im, d, x, yy, x2 - x, label, value, vcol, icon, 0.5 if dim else 1.0)
        yy += ROW
    mask = Image.new("L", im.size, 0)          # clip to the small-rounded card shapes
    md = ImageDraw.Draw(mask)
    for x1, y1, x2, y2 in rects.values():
        md.rounded_rectangle((x1, y1, x2 - 1, y2 - 1), 5, fill=255)
    out = Image.new("RGBA", im.size, (0, 0, 0, 0))
    out.paste(im, (0, 0), mask)
    if state.get("stale"):                      # last values, dimmed
        out.putalpha(out.getchannel("A").point([v // 2 for v in range(256)]))
    if scale != 1:
        out = out.resize((round(W0 * scale), round(H0 * scale)), Image.Resampling.LANCZOS)
    return out


def shade(rgb, lightness=0.12, max_sat=0.5, alpha=0x59):
    """Desk Fences Wallpaper.Shade: same hue, capped saturation, fixed lightness."""
    h, light, s = colorsys.rgb_to_hls(*(c / 255 for c in rgb))
    r, g, b = colorsys.hls_to_rgb(h, lightness, min(s, max_sat))
    return (round(r * 255), round(g * 255), round(b * 255), alpha)


# The approved f2 state (his picks, league-overlay-card-2); --demo and the golden test paint it.
DEMO_STATE = {
    "map": RIFT, "stale": False, "tag_rows": [],
    "objectives": [{"name": "Herald", "state": "pending", "seconds": 28, "icon": "Oriftherald"},
                   {"name": "Dragon", "state": "pending", "seconds": 101, "icon": "Odragon"},
                   {"name": "Baron", "state": "pending", "seconds": 328, "icon": "Obaron"}],
    "lead": (1850, True),
    "next": {"name": "BotRK", "to_go": 960, "icon": "I3153"},
    "reminders": [("Control ward", "I2055")],
    "enemies": [
        {"key": "1", "champ": "KSante", "icon": "CKSante", "spells": [("Flash", None), ("Teleport", None)]},
        {"key": "2", "champ": "Viktor", "icon": "CViktor", "spells": [("Flash", 134), ("Teleport", None)]},
        {"key": "3", "champ": "Kayn", "icon": "CKayn", "spells": [("Flash", None), ("Smite", None)]},
        {"key": "0", "champ": "MissFortune", "icon": "CMissFortune", "spells": [("Flash", 47), ("Heal", None)]},
        {"key": ".", "champ": "Milio", "icon": "CMilio", "spells": [("Flash", None), ("Heal", None)]},
    ],
}


# ---------- game state machine (pure) ----------
def new_game():
    return {"mode": "idle", "fails": 0, "time": 0.0, "roster": None, "done": None}


def advance(g, data):
    """Fold one allgamedata read (a dict, or None for a failed read) into `g`.

    Returns "start", "tick", "stale", "ended" or None. Live goes stale on a failed read;
    three in a row, a roster change, a clock rewind or a GameEnd event ends the game.
    """
    if data is None:
        if g["mode"] == "idle":
            g["done"] = None                  # the client stopped answering: forget a finished game
            return None
        g["fails"] += 1
        if g["fails"] >= FAILS_TO_END:
            g.update(mode="idle", fails=0, roster=None, done=None)
            return "ended"
        g["mode"] = "stale"
        return "stale"
    t = data["gameData"]["gameTime"]
    roster = frozenset(p.get("riotId") or p.get("summonerName") for p in data["allPlayers"])
    over = any(e.get("EventName") == "GameEnd" for e in data.get("events", {}).get("Events", []))
    if g["mode"] == "idle":
        if over or roster == g["done"]:       # a finished game's client may keep answering
            return None
        g.update(mode="live", fails=0, time=t, roster=roster)
        return "start"
    if roster != g["roster"] or t < g["time"] or over:
        g.update(mode="idle", fails=0, roster=None, done=roster if over else None)
        return "ended"
    g.update(mode="live", fails=0, time=t)
    return "tick"


def timer_left(rec, now):
    """Seconds left on a hotkey timer (start, duration), "?" for a spell with no rule, None when over."""
    el = now - rec[0]
    if rec[1] is None:
        return "?" if el < UNKNOWN_SHOWN else None
    left = math.ceil(rec[1] - el)
    return left if left > 0 else None


def _me(game):
    ap = game["activePlayer"]
    for p in game["allPlayers"]:
        if p.get("riotId") and p.get("riotId") == ap.get("riotId"):
            return p
    return next((p for p in game["allPlayers"] if p.get("summonerName") == ap.get("summonerName")), None)


def _item_ids(player):
    return [int(i["itemID"]) for i in player.get("items", []) for _ in range(int(i.get("count", 1)))]


def snapshot(game, payload, costs, rules, hub_dim=False):
    """Everything the main thread needs from one good read, as plain data."""
    me, gd = _me(game), game["gameData"]
    if me is None:
        raise ValueError("active player not in the player list")
    players = game["allPlayers"]
    rift = gd.get("mapNumber") == RIFT
    snap = {"map": gd.get("mapNumber"), "stale": False, "game_time": gd["gameTime"], "build_dim": hub_dim,
            "players": players, "targets": R.hotkey_targets(players, me["team"])}
    names = {n: p["team"] for p in players
             for n in (p.get("riotId"), p.get("riotIdGameName"), p.get("summonerName")) if n}
    snap["objectives"] = R.objectives(game["events"]["Events"], gd["gameTime"], rules, names) if rift else []
    for r in snap["objectives"]:
        r["icon"] = "O" + OBJ_ICON.get(r["name"], "inhibitor")
    snap["lead"] = R.item_lead(players, me["team"], costs) if costs else None
    snap["next"] = None
    nxt = (payload or {}).get("next")
    if nxt:
        name = next((b["name"] for b in payload.get("build") or [] if b["id"] == nxt["id"]), str(nxt["id"]))
        snap["next"] = {"name": name, "to_go": nxt["remaining"] - int(game["activePlayer"].get("currentGold", 0)),
                        "icon": f"I{nxt['id']}"}
    ids = rules["items"]
    snap["reminders"] = []
    if rift:
        icon = {"Sweeper": ids["oracle_lens"], "Farsight": ids["farsight"], "Control Ward": ids["control_ward"]}
        snap["reminders"] = [(r, f"I{icon[r]}") for r in
                             R.reminders(R.role_of(me), me["level"], me["items"], rules)]
    snap["champ_icon"] = {p["championName"]: "C" + _dd_champ_id(p) for p in players}
    tags = (payload or {}).get("tags", {})
    snap["tags"] = {p["championName"]: tags[p["riotId"]] for p in players
                    if p["team"] != me["team"] and tags.get(p.get("riotId"))}
    keys = {i for _, i in snap["reminders"]} | {r["icon"] for r in snap["objectives"]}
    keys |= {snap["next"]["icon"]} if snap["next"] else set()
    for t in snap["targets"].values():
        if t:
            keys |= {snap["champ_icon"][t[0]], "S" + t[1], "S" + t[2]}
    snap["icon_keys"] = sorted(keys)
    return snap


def _dd_champ_id(p):
    """Data Dragon file id: the tail of rawChampionName, else the display name stripped."""
    raw = p.get("rawChampionName", "")
    tail = raw.rsplit("_", 1)[-1] if raw else ""
    return tail or "".join(c for c in p["championName"] if c.isalnum())


def enemies_state(snap, timers, now):
    out = []
    for key, label in zip(R.KEY_FOR_POSITION.values(), ("1", "2", "3", "0", "."), strict=False):
        t = snap["targets"][key]
        if t is None:
            out.append({"key": label, "champ": None, "icon": None, "spells": []})
            continue
        spells = []
        for slot in (0, 1):
            rec = timers.get((key, slot))
            left = timer_left(rec, now) if rec else None
            if rec and left is None:
                del timers[(key, slot)]
            spells.append((t[1 + slot], left))
        out.append({"key": label, "champ": t[0], "icon": snap["champ_icon"][t[0]], "spells": spells})
    return out


def tag_rows(snap):
    rows = [f"{c}  {', '.join(t)}" for c, t in snap["tags"].items()]
    if snap["game_time"] < TAGS_SHOWN:
        return rows[:5]
    return [f"Tags: {len(rows)}"] if rows else []


def paint_state(snap, timers, stale, now):
    keep = {k: snap[k] for k in ("map", "objectives", "lead", "next", "reminders", "build_dim")}
    return {**keep, "stale": stale, "enemies": enemies_state(snap, timers, now), "tag_rows": tag_rows(snap)}


# ---------- network (worker thread) ----------
def _get_json(url, tls=False):
    ctx = _LCU_TLS if tls else None       # certificate checks off for the client's own loopback host only
    with urllib.request.urlopen(url, context=ctx, timeout=TIMEOUT) as r:
        return json.loads(r.read() or b"null")


def read_game():
    try:
        d = _get_json(LIVE_CLIENT, tls=True)
        if isinstance(d, dict) and all(k in d for k in ("activePlayer", "allPlayers", "events", "gameData")) \
                and d["allPlayers"] and "gameTime" in d["gameData"]:
            return d
    except Exception:                         # OSError, bad JSON, http.client errors: a failed read
        log.debug("live client read failed", exc_info=True)
    return None


def hub_read(game):
    me = _me(game)
    if me is None:
        raise ValueError("active player not in the player list")
    q = {"champion": me["championName"], "items": ",".join(map(str, _item_ids(me))),
         "roster": ",".join(p["riotId"] for p in game["allPlayers"] if "#" in (p.get("riotId") or ""))}
    return _get_json(HUB_OVERLAY + "?" + urllib.parse.urlencode(q))


def _check_ver(ver):
    """A Data Dragon version goes into file paths and URLs: digits and dots only."""
    if not re.fullmatch(r"\d+(\.\d+)*", str(ver)):
        raise ValueError(f"bad Data Dragon version {ver!r}")
    return ver


def load_costs(ver):
    """Data Dragon item id -> total gold, cached per version."""
    _check_ver(ver)
    f = HOME / f"items-{ver}.json"
    if f.exists():
        return {int(k): v for k, v in json.loads(f.read_text()).items()}
    data = _get_json(f"{DDRAGON}/cdn/{ver}/data/en_US/item.json")["data"]
    costs = {int(k): v["gold"]["total"] for k, v in data.items()}
    HOME.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps(costs))
    return costs


def _latest_version():
    return _check_ver(_get_json(f"{DDRAGON}/api/versions.json")[0])


_tried: set = set()


def icon_path(key, ver):
    return HOME / "icons" / ver / f"{key}.png"


def ensure_icons(keys, ver):
    """Download each missing icon once per process (a failure is not retried every tick)."""
    for key in keys:
        p = icon_path(key, ver)
        if p.exists() or (key, ver) in _tried:
            continue
        _tried.add((key, ver))
        kind, name = key[0], key[1:]
        url = {"C": f"champion/{name}", "S": f"spell/{SPELL_FILE.get(name, name)}", "I": f"item/{name}"}.get(kind)
        url = f"{CDRAGON_MINIMAP}/{name}.png" if kind == "O" else f"{DDRAGON}/cdn/{ver}/img/{url}.png"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "forge-overlay"})   # CDragon 403s urllib's default
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                data = r.read()
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(data)
        except (OSError, ValueError) as e:
            log.warning("icon %s: %s", key, e)


def load_icons(keys, ver):
    for key in keys:
        if key not in ICONS and icon_path(key, ver).exists():
            try:
                ICONS[key] = Image.open(icon_path(key, ver)).convert("RGBA")
            except (OSError, ValueError) as e:
                log.warning("icon %s unreadable: %s", key, e)


def worker(out, stop, rules):
    """Reads Live Client every 3 s idle, 1 s live; Hub every HUB_EVERY s while live."""
    g, hub = new_game(), {}
    while not stop.is_set():
        ev = None
        try:
            data = read_game()
            ev = advance(g, data)
            if ev == "start":
                hub = {"payload": None, "at": 0.0, "dim": False, "costs": None, "ver": None}
            if ev in ("start", "tick"):
                if time.monotonic() - hub["at"] >= HUB_EVERY:
                    hub["at"] = time.monotonic()
                    try:
                        hub["payload"], hub["dim"] = hub_read(data), False
                    except (OSError, ValueError, KeyError) as e:
                        hub["dim"] = hub["payload"] is not None
                        log.info("hub read: %s", e)
                p = hub["payload"] or {}
                if not hub["ver"] and p.get("ddragon"):
                    try:
                        hub["ver"] = _check_ver(p["ddragon"])
                    except ValueError as e:
                        log.warning("%s", e)
                if hub["costs"] is None:
                    try:
                        hub["ver"] = hub["ver"] or _latest_version()
                        hub["costs"] = load_costs(hub["ver"])
                    except (OSError, ValueError, KeyError) as e:
                        log.warning("item costs: %s", e)
                snap = snapshot(data, p, hub["costs"], rules, hub["dim"])
                if hub["ver"]:
                    ensure_icons(snap["icon_keys"], hub["ver"])
                snap["ver"] = hub["ver"]
                out.put((ev, snap))
            elif ev:
                out.put((ev, None))
        except Exception:
            log.exception("worker step failed")
        if ev:
            _post_wake()
        stop.wait(POLL_LIVE if g["mode"] != "idle" else POLL_IDLE)


# ---------- Win32 (main thread; every function below runs on Windows only) ----------
WM_HOTKEY, WM_TIMER, WM_APP = 0x0312, 0x0113, 0x8000
EX_CLICKTHROUGH = 0x08 | 0x20 | 0x80 | 0x08000000     # topmost, transparent, toolwindow, noactivate
WS_POPUP = 0x80000000
EX_LAYERED = 0x80000
SW_HIDE, SW_SHOWNOACTIVATE = 0, 4
SWP_TOPMOST_FLAGS = 0x1 | 0x2 | 0x10                   # nosize, nomove, noactivate
MOD_SHIFT, MOD_NOREPEAT = 0x4, 0x4000
VK = {"NUMPAD0": 0x60, "NUMPAD1": 0x61, "NUMPAD2": 0x62, "NUMPAD3": 0x63, "DECIMAL": 0x6E,
      "END": 0x23, "DOWN": 0x28, "NEXT": 0x22, "INSERT": 0x2D, "DELETE": 0x2E,
      "LEFT": 0x25, "UP": 0x26, "RIGHT": 0x27, "RETURN": 0x0D, "ESCAPE": 0x1B}
E_ACCESSDENIED = 0x80070005
CLASS_NAME = "ForgeOverlay"


class ACCENT(ctypes.Structure):
    _fields_ = [("state", ctypes.c_int), ("flags", ctypes.c_int), ("color", ctypes.c_uint), ("anim", ctypes.c_int)]


class WCAD(ctypes.Structure):
    _fields_ = [("attr", ctypes.c_int), ("data", ctypes.c_void_p), ("size", ctypes.c_size_t)]


class BLEND(ctypes.Structure):
    _fields_ = [("op", ctypes.c_byte), ("flags", ctypes.c_byte), ("alpha", ctypes.c_ubyte), ("fmt", ctypes.c_byte)]


class BMIH(ctypes.Structure):
    _fields_ = [("size", ctypes.c_uint32), ("w", ctypes.c_long), ("h", ctypes.c_long), ("planes", ctypes.c_uint16),
                ("bits", ctypes.c_uint16), ("comp", ctypes.c_uint32), ("img", ctypes.c_uint32),
                ("xp", ctypes.c_long), ("yp", ctypes.c_long), ("used", ctypes.c_uint32), ("imp", ctypes.c_uint32)]


class POINT(ctypes.Structure):
    _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]


class SIZE(ctypes.Structure):
    _fields_ = [("cx", ctypes.c_long), ("cy", ctypes.c_long)]


class RECT(ctypes.Structure):
    _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]


class MSG(ctypes.Structure):
    _fields_ = [("hwnd", ctypes.c_void_p), ("message", ctypes.c_uint), ("wParam", ctypes.c_size_t),
                ("lParam", ctypes.c_ssize_t), ("time", ctypes.c_uint32), ("pt", POINT)]


class WNDCLASSW(ctypes.Structure):
    _fields_ = [("style", ctypes.c_uint), ("proc", ctypes.c_void_p), ("cls", ctypes.c_int), ("wnd", ctypes.c_int),
                ("inst", ctypes.c_void_p), ("icon", ctypes.c_void_p), ("cur", ctypes.c_void_p),
                ("bg", ctypes.c_void_p), ("menu", ctypes.c_wchar_p), ("name", ctypes.c_wchar_p)]


u: Any = None
dwm: Any = None
gdi: Any = None
k32: Any = None
_inst = None
_main_tid = 0


def _init_win32():
    """Load the DLLs with pointer-width-safe signatures and register the window class."""
    global u, dwm, gdi, k32, _inst, _main_tid
    V, INT, U, S = ctypes.c_void_p, ctypes.c_int, ctypes.c_uint, ctypes.c_ssize_t
    u = _win.WinDLL("user32", use_last_error=True)
    gdi = _win.WinDLL("gdi32", use_last_error=True)
    k32 = _win.WinDLL("kernel32", use_last_error=True)
    dwm = _win.WinDLL("dwmapi", use_last_error=True)

    def sig(dll, name, res, *args):
        f = getattr(dll, name)
        f.restype, f.argtypes = res, list(args)

    P = ctypes.POINTER
    sig(u, "CreateWindowExW", V, ctypes.c_uint32, ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_uint32,
        INT, INT, INT, INT, V, V, V, V)
    sig(u, "RegisterClassW", ctypes.c_uint16, P(WNDCLASSW))
    sig(u, "SetWindowCompositionAttribute", INT, V, V)
    sig(u, "ShowWindow", INT, V, INT)
    sig(u, "SetWindowPos", INT, V, V, INT, INT, INT, INT, U)
    sig(u, "DestroyWindow", INT, V)
    sig(u, "GetDC", V, V)
    sig(u, "ReleaseDC", INT, V, V)
    sig(u, "UpdateLayeredWindow", INT, V, V, P(POINT), P(SIZE), V, P(POINT), U, P(BLEND), U)
    sig(u, "SetLayeredWindowAttributes", INT, V, U, ctypes.c_ubyte, U)
    sig(u, "RegisterHotKey", INT, V, INT, U, U)
    sig(u, "UnregisterHotKey", INT, V, INT)
    sig(u, "GetMessageW", INT, P(MSG), V, U, U)
    sig(u, "PeekMessageW", INT, P(MSG), V, U, U, U)
    sig(u, "TranslateMessage", INT, P(MSG))
    sig(u, "DispatchMessageW", S, P(MSG))
    sig(u, "PostThreadMessageW", INT, ctypes.c_uint32, U, ctypes.c_size_t, S)
    sig(u, "SetTimer", ctypes.c_size_t, V, ctypes.c_size_t, U, V)
    sig(u, "KillTimer", INT, V, ctypes.c_size_t)
    sig(u, "GetSystemMetrics", INT, INT)
    sig(gdi, "CreateCompatibleDC", V, V)
    sig(gdi, "DeleteDC", INT, V)
    sig(gdi, "CreateDIBSection", V, V, P(BMIH), U, P(V), V, ctypes.c_uint32)
    sig(gdi, "SelectObject", V, V, V)
    sig(gdi, "DeleteObject", INT, V)
    sig(gdi, "BitBlt", INT, V, INT, INT, INT, INT, V, INT, INT, ctypes.c_uint32)
    sig(k32, "GetModuleHandleW", V, ctypes.c_wchar_p)
    sig(k32, "GetCurrentThreadId", ctypes.c_uint32)
    sig(dwm, "DwmSetWindowAttribute", INT, V, U, V, U)
    shcore = _win.WinDLL("shcore")
    shcore.SetProcessDpiAwareness.argtypes = [INT]
    r = shcore.SetProcessDpiAwareness(2) & 0xFFFFFFFF   # per-monitor; E_ACCESSDENIED = already set
    if r not in (0, E_ACCESSDENIED):
        raise OSError(f"SetProcessDpiAwareness failed: {r:#x}")
    _inst = k32.GetModuleHandleW(None)
    wc = WNDCLASSW(0, ctypes.cast(u.DefWindowProcW, V), 0, 0, _inst, None, None, None, None, CLASS_NAME)
    if not u.RegisterClassW(ctypes.byref(wc)) and _win.get_last_error() != 1410:   # 1410 = already registered
        raise OSError(f"RegisterClassW failed: {_win.get_last_error()}")
    _main_tid = k32.GetCurrentThreadId()


def _chk(ok, what):
    if not ok:
        raise OSError(f"{what} failed, error {_win.get_last_error()}")
    return ok


def _post_wake():
    """Worker to main thread: a queue item is waiting. Failure only costs latency (the 250 ms tick drains it)."""
    if _main_tid and not u.PostThreadMessageW(_main_tid, WM_APP, 0, 0):
        log.warning("PostThreadMessageW failed: %s", _win.get_last_error())


def _topmost(hw):
    _chk(u.SetWindowPos(hw, -1, 0, 0, 0, 0, SWP_TOPMOST_FLAGS), "SetWindowPos topmost")


def _make_window(x, y, w, h, extra=0):
    """A hidden, click-through, never-activating popup."""
    hw = u.CreateWindowExW(EX_CLICKTHROUGH | extra, CLASS_NAME, None, WS_POPUP, x, y, w, h, None, None, _inst, None)
    return _chk(hw, "CreateWindowExW")


def _acrylic(hw, tint):
    r, g, b, a = tint
    acc = ACCENT(4, 2, (a << 24) | (b << 16) | (g << 8) | r, 0)   # ACCENT_ENABLE_ACRYLICBLURBEHIND
    d = WCAD(19, ctypes.cast(ctypes.pointer(acc), ctypes.c_void_p), ctypes.sizeof(acc))
    _chk(u.SetWindowCompositionAttribute(hw, ctypes.byref(d)), "SetWindowCompositionAttribute")
    pref = ctypes.c_int(2)                                          # Win11 rounded corners; cosmetic
    if dwm.DwmSetWindowAttribute(hw, 33, ctypes.byref(pref), 4) != 0:
        log.info("rounded corners not applied")


@contextlib.contextmanager
def _dib(w, h):
    """(screen DC, memory DC with a w x h 32-bit DIB selected, bits pointer); all released on exit."""
    sdc = mdc = bmp = old = None
    try:
        sdc = _chk(u.GetDC(None), "GetDC")
        mdc = _chk(gdi.CreateCompatibleDC(sdc), "CreateCompatibleDC")
        bits = ctypes.c_void_p()
        bmi = BMIH(ctypes.sizeof(BMIH), w, -h, 1, 32, 0, 0, 0, 0, 0, 0)
        bmp = _chk(gdi.CreateDIBSection(sdc, ctypes.byref(bmi), 0, ctypes.byref(bits), None, 0), "CreateDIBSection")
        old = gdi.SelectObject(mdc, bmp)
        yield sdc, mdc, bits
    finally:
        if old:
            gdi.SelectObject(mdc, old)
        if bmp:
            gdi.DeleteObject(bmp)
        if mdc:
            gdi.DeleteDC(mdc)
        if sdc:
            u.ReleaseDC(None, sdc)


def sample_tint(rect):
    """Shade of the average screen pixel under `rect` (screen coords), once per game before show."""
    x1, y1, x2, y2 = rect
    w, h = x2 - x1, y2 - y1
    try:
        with _dib(w, h) as (sdc, mdc, bits):
            _chk(gdi.BitBlt(mdc, 0, 0, w, h, sdc, x1, y1, 0x00CC0020), "BitBlt")
            px = Image.frombuffer("RGBA", (w, h), ctypes.string_at(bits, w * h * 4), "raw", "BGRA", 0, 1)
        return shade(px.convert("RGB").resize((1, 1), Image.Resampling.BOX).getpixel((0, 0)))
    except OSError as e:
        log.warning("tint sample failed (%s), using fallback", e)
        return FALLBACK_TINT


def push(hw, im, origin):
    """Per-pixel alpha onto the layered window (premultiplied BGRA)."""
    w, h = im.size
    r, g, b, a = im.split()
    r, g, b = (ImageChops.multiply(c, a) for c in (r, g, b))
    data = Image.merge("RGBA", (b, g, r, a)).tobytes()
    with _dib(w, h) as (sdc, mdc, bits):
        ctypes.memmove(bits, data, len(data))
        _chk(u.UpdateLayeredWindow(hw, sdc, ctypes.byref(POINT(*origin)), ctypes.byref(SIZE(w, h)), mdc,
                                   ctypes.byref(POINT(0, 0)), 0, ctypes.byref(BLEND(0, 0, 255, 1)), 2),
             "UpdateLayeredWindow")


def find_display2():
    """Origin (x, y) of the 2560x1440 monitor at X=-2560, or None. --demo never falls back to the primary."""
    found = []
    cb_t = _win.WINFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(RECT), ctypes.c_ssize_t)

    def cb(_m, _dc, r, _p):
        r = r.contents
        if (r.left, r.right - r.left, r.bottom - r.top) == (-2560, 2560, 1440):
            found.append((r.left, r.top))
        return 1
    u.EnumDisplayMonitors.argtypes = [ctypes.c_void_p, ctypes.c_void_p, cb_t, ctypes.c_ssize_t]
    u.EnumDisplayMonitors.restype = ctypes.c_int
    _chk(u.EnumDisplayMonitors(None, None, cb_t(cb), 0), "EnumDisplayMonitors")
    return found[0] if found else None


# ---------- the live overlay (main thread) ----------
S: dict = {}      # windows, tints, timers, hotkeys, last snapshot; one game's worth, cleared on ended
HOT: dict = {}    # hotkey id -> (key name, slot) in a game; id -> (dx, dy) / "save" / "cancel" in --move


def _reset():
    S.clear()
    S.update(win={}, lay=None, tints={}, timers={}, snap=None, stale=False, painted=None, ids=[],
             broken=False, live=False, origin=(0, 0), scale=1.0, offset=(0, 0), ver=DDRAGON_FALLBACK)
    HOT.clear()


def _register(hid, key, mods=0):
    if u.RegisterHotKey(None, hid, mods | MOD_NOREPEAT, VK[key]):
        S["ids"].append(hid)
        return True
    log.warning("RegisterHotKey %s (id %s) failed: %s", key, hid, _win.get_last_error())
    return False


def register_game_keys():
    for i, key in enumerate(R.KEY_FOR_POSITION.values()):
        if _register(2 * i + 1, key):
            HOT[2 * i + 1] = (key, 0)
        if _register(2 * i + 2, R.SHIFT_KEYS[key]):     # Shift+numpad arrives as the navigation key
            HOT[2 * i + 2] = (key, 1)
    log.info("game keys registered: %s", sorted(HOT))


def unregister_keys():
    for hid in S["ids"]:
        if not u.UnregisterHotKey(None, hid):
            log.warning("UnregisterHotKey %s failed: %s", hid, _win.get_last_error())
    S["ids"] = []
    HOT.clear()


def on_press(hid, now):
    key, slot = HOT[hid]
    snap = S["snap"]
    t = snap["targets"].get(key) if snap else None
    # ponytail: one line per press; 2026-12-03 he pressed and nothing showed, with no trace of why
    log.info("press %s slot %s: %s", key, slot, t or ("no snapshot" if not snap else f"no target, targets={snap['targets']}"))
    if not t:
        return                                   # missing or doubled position: the key does nothing
    rec = S["timers"].get((key, slot))
    if rec and now - rec[0] < CANCEL_WINDOW:
        del S["timers"][(key, slot)]
        return
    enemy = [p for p in snap["players"] if p["championName"] == t[0]]
    haste = R.haste_for(enemy[0].get("items", []) if enemy else [], S["rules"])
    S["timers"][(key, slot)] = (now, R.cooldown(t[1 + slot], haste, S["rules"]))


def boxes_now():
    dx, dy = S["offset"]
    return {k: (x + dx, y + dy, w) for k, (x, y, w) in BOXES.items()}


def show_or_update(state):
    """Create the windows on first call (all hidden, every style call checked, shown last),
    then move or resize them and repaint only when the painted state changed."""
    if S["broken"]:
        return
    key = repr(state)
    rects = card_rects(state, boxes_now(), S["scale"])
    try:
        first = S["lay"] is None
        if first:
            ox, oy = S["origin"]
            for name, (x1, y1, x2, y2) in rects.items():      # tint once per game, before any window shows
                S["tints"].setdefault(name, sample_tint((ox + x1, oy + y1, ox + x2, oy + y2)))
            size = (round(W0 * S["scale"]), round(H0 * S["scale"]))
            S["lay"] = _make_window(ox, oy, *size, extra=EX_LAYERED)
            for name, (x1, y1, x2, y2) in rects.items():
                # transparent only passes clicks through when the window is layered too
                hw = _make_window(ox + x1, oy + y1, x2 - x1, y2 - y1, extra=EX_LAYERED)
                _chk(u.SetLayeredWindowAttributes(hw, 0, 255, 2), "SetLayeredWindowAttributes")   # LWA_ALPHA, opaque
                S["win"][name] = hw
                _acrylic(hw, S["tints"][name])
        else:
            ox, oy = S["origin"]
            for name, (x1, y1, x2, y2) in rects.items():
                if name in S["win"] and S["rects"].get(name) != rects[name]:
                    _chk(u.SetWindowPos(S["win"][name], None, ox + x1, oy + y1, x2 - x1, y2 - y1, 0x4 | 0x10),
                         "SetWindowPos move")                  # nozorder, noactivate
        S["rects"] = rects
        if first or S["painted"] != key:
            push(S["lay"], paint(state, boxes_now(), S["scale"]), S["origin"])
            S["painted"] = key
        if first:
            for hw in (*S["win"].values(), S["lay"]):
                u.ShowWindow(hw, SW_SHOWNOACTIVATE)           # return value is the prior visibility, not an error
                _topmost(hw)
    except OSError as e:
        log.error("overlay windows failed, staying hidden this game: %s", e)
        destroy_windows()
        S["broken"] = True


def destroy_windows():
    for hw in (*S["win"].values(), S["lay"]):
        if hw and not u.DestroyWindow(hw):
            log.warning("DestroyWindow failed: %s", _win.get_last_error())
    S.update(win={}, lay=None, painted=None, rects={})


def repaint():
    if S["snap"] is None:
        return
    load_icons(S["snap"]["icon_keys"], S["ver"])
    show_or_update(paint_state(S["snap"], S["timers"], S["stale"], time.monotonic()))


def handle(ev, snap):
    if ev in ("start", "tick") and snap:
        if not S["live"]:
            S["live"] = True
            register_game_keys()
            S["timer"] = _chk(u.SetTimer(None, 0, 250, None), "SetTimer")   # countdowns tick between reads
        S["snap"], S["stale"], S["ver"] = snap, False, snap.get("ver") or S["ver"]
        repaint()
    elif ev == "stale":
        S["stale"] = True
        repaint()
    elif ev == "ended":
        end_game()


def end_game():
    if S["live"]:
        if not u.KillTimer(None, S["timer"]):
            log.warning("KillTimer failed: %s", _win.get_last_error())
        unregister_keys()
    destroy_windows()
    keep = {k: S[k] for k in ("rules", "offset", "scale")}
    _reset()
    S.update(keep)


def load_offset():
    try:
        d = json.loads((HOME / "overlay.json").read_text())
        return int(d["dx"]), int(d["dy"])
    except (OSError, ValueError, KeyError, TypeError):
        return 0, 0


def pump(on_message):
    """The message loop; `on_message(msg)` returns True to stop."""
    msg = MSG()
    while True:
        r = u.GetMessageW(ctypes.byref(msg), None, 0, 0)
        if r == 0:
            return
        if r == -1:
            raise OSError(f"GetMessageW failed: {_win.get_last_error()}")
        try:
            if on_message(msg):
                return
        except Exception:                     # one bad message must not end the overlay mid-game
            log.exception("message %#x failed", msg.message)
        u.TranslateMessage(ctypes.byref(msg))
        u.DispatchMessageW(ctypes.byref(msg))


def run_live():
    rules = R.load_rules(RULES_PATH)
    _reset()
    S["rules"], S["offset"] = rules, load_offset()
    S["scale"] = min(u.GetSystemMetrics(0) / W0, u.GetSystemMetrics(1) / H0)
    out, stop = queue.Queue(), threading.Event()
    u.PeekMessageW(ctypes.byref(MSG()), None, 0, 0, 0)   # creates this thread's queue before the worker posts to it
    threading.Thread(target=worker, args=(out, stop, rules), daemon=True).start()

    def on_message(m):
        if m.message == WM_HOTKEY and m.wParam in HOT:
            on_press(m.wParam, time.monotonic())
            repaint()
        elif m.message == WM_HOTKEY:
            log.info("hotkey id %s arrived with no binding (bound: %s)", m.wParam, sorted(HOT))
        elif m.message in (WM_APP, WM_TIMER):
            while True:
                try:
                    ev, snap = out.get_nowait()
                except queue.Empty:
                    break
                handle(ev, snap)
            if m.message == WM_TIMER and S["live"]:
                repaint()
        return False
    try:
        pump(on_message)
    finally:
        stop.set()
        end_game()


def run_demo():
    origin = find_display2()
    if origin is None:
        sys.exit("DISPLAY2 (2560x1440 at X=-2560) not found; --demo never uses the primary monitor")
    _reset()
    S.update(origin=origin, rules=R.load_rules(RULES_PATH))
    keys = sorted({k for e in DEMO_STATE["enemies"] for k in [e["icon"], *("S" + s for s, _ in e["spells"])]}
                  | {DEMO_STATE["next"]["icon"], *(i for _, i in DEMO_STATE["reminders"])}
                  | {r["icon"] for r in DEMO_STATE["objectives"]})
    ensure_icons(keys, DDRAGON_FALLBACK)
    load_icons(keys, DDRAGON_FALLBACK)
    show_or_update(DEMO_STATE)
    if S["broken"]:
        sys.exit("window setup failed, see overlay.log")
    _chk(u.SetTimer(None, 0, 10000, None), "SetTimer")
    try:
        pump(lambda m: m.message == WM_TIMER)
    finally:
        destroy_windows()


def run_move():
    """Cards over the primary monitor, nudged with the arrow keys (Shift = 1 px), Enter saves, Esc quits."""
    _reset()
    S.update(scale=min(u.GetSystemMetrics(0) / W0, u.GetSystemMetrics(1) / H0), offset=load_offset())
    for i, (name, step) in enumerate((("LEFT", (-1, 0)), ("RIGHT", (1, 0)), ("UP", (0, -1)), ("DOWN", (0, 1)))):
        for j, (mods, mult) in enumerate(((0, 10), (MOD_SHIFT, 1))):
            hid = 100 + 2 * i + j
            if _register(hid, name, mods):
                HOT[hid] = (step[0] * mult, step[1] * mult)
    for hid, name in ((120, "RETURN"), (121, "ESCAPE")):
        if _register(hid, name):
            HOT[hid] = "save" if name == "RETURN" else "cancel"
    keys = sorted({e["icon"] for e in DEMO_STATE["enemies"]})
    load_icons(keys, DDRAGON_FALLBACK)
    show_or_update(DEMO_STATE)
    if S["broken"]:
        sys.exit("window setup failed, see overlay.log")
    result = {}

    def on_message(m):
        if m.message != WM_HOTKEY or m.wParam not in HOT:
            return False
        act = HOT[m.wParam]
        if act in ("save", "cancel"):
            result["save"] = act == "save"
            return True
        S["offset"] = (S["offset"][0] + act[0], S["offset"][1] + act[1])
        S["painted"] = None
        show_or_update(DEMO_STATE)
        return False
    try:
        pump(on_message)
    finally:
        unregister_keys()
        destroy_windows()
    if result.get("save"):
        HOME.mkdir(parents=True, exist_ok=True)
        (HOME / "overlay.json").write_text(json.dumps({"dx": S["offset"][0], "dy": S["offset"][1]}))
        print("saved", S["offset"])


def refresh_rules():
    ver = _latest_version()
    R.refresh_rules(RULES_PATH, _get_json(f"{DDRAGON}/cdn/{ver}/data/en_US/summoner.json"))
    print("rules refreshed from Data Dragon", ver)


def _single_instance():
    import msvcrt
    HOME.mkdir(parents=True, exist_ok=True)
    fh = open(HOME / "overlay.lock", "a+")
    try:
        msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)  # pyright: ignore[reportAttributeAccessIssue]  (msvcrt locking is Windows only)
    except OSError:
        sys.exit("another overlay is running")
    return fh


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--demo", action="store_true", help="paint the f2 state on DISPLAY2 for 10 s, then exit")
    ap.add_argument("--move", action="store_true", help="nudge the cards with the arrow keys; Enter saves")
    ap.add_argument("--refresh-rules", action="store_true", help="refresh summoner cooldowns from Data Dragon")
    a = ap.parse_args(argv)
    if a.refresh_rules:
        refresh_rules()
        return 0
    if os.name != "nt":
        sys.exit("the overlay runs on Windows")
    HOME.mkdir(parents=True, exist_ok=True)
    handler = logging.handlers.RotatingFileHandler(HOME / "overlay.log", maxBytes=1_000_000,
                                                   backupCount=1, encoding="utf-8")
    logging.basicConfig(level=logging.INFO, handlers=[handler], format="%(asctime)s %(levelname)s %(message)s")
    _init_win32()
    if a.demo:
        run_demo()
    elif a.move:
        run_move()
    else:
        _lock = _single_instance()  # noqa: F841 -- held for the process lifetime
        log.info("overlay started")
        run_live()
    return 0


if __name__ == "__main__":
    sys.exit(main())
