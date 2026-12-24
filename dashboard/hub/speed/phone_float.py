"""The phone's numbers when its bottom bar floats: the field check, the capped save and the bell note.

The recorder in static/js/theme-switch.js posts one row to POST /speed/api/phone-float (speed/api.py).
Rows live in data/speed.db, table phone_float (db/migrations/speed/002_phone_float.sql): a fault is a
suspected float with the numbers before and after the correction, a sample is the day's proof the
recorder runs. Read them with SQL; before and after are JSON text holding the NUMBERS names. at is the
phone's own clock, in milliseconds, when the numbers were read: ts is only when the Hub got the row.
"""

from __future__ import annotations

import json
import logging
import sqlite3
import sys
from datetime import datetime, timedelta, timezone

from .db import _text

KINDS = ("sample", "fault")
EVENTS = ("load", "return", "blur", "rotate", "viewport")
NUMBERS = ("screen_h", "screen_w", "win_h", "win_w", "vv_h", "vv_top", "top_scroll_y", "probe_h", "bar_bottom",
           "bar_gap", "frame_top", "frame_h", "safe_t", "safe_b", "top_safe_t", "top_safe_b", "top_cover", "at")
BODY_MAX = 4096       # bytes, checked by the route before anything is parsed
CAP_SECONDS = 10      # one row per kind in this long, so a sample never crowds out a fault
KEEP_ROWS = 2000
NOTIFY_KEY = "speed:phone-float"   # tell() adds the day
NOTIFY_TITLE = "The bottom bar floated on your phone; the numbers are saved"
_TS = "%Y-%m-%dT%H:%M:%SZ"
_FINITE = sys.float_info.max


class Capped(Exception):
    """A row of this kind was saved less than CAP_SECONDS ago."""


def _flag(value, name: str) -> int:
    if type(value) is not int or value not in (0, 1):
        raise ValueError(f"{name} must be 0 or 1")
    return value


def _numbers(value, name: str) -> str:
    """The NUMBERS names as JSON text, a missing one null. Other names are dropped."""
    if not isinstance(value, dict):
        raise ValueError(f"{name} must be an object")
    out = {}
    for n in NUMBERS:
        x = out[n] = value.get(n)
        # NaN, an infinity and a whole number too big for a float all fail the range test
        if x is not None and (type(x) not in (int, float) or not -_FINITE <= x <= _FINITE):
            raise ValueError(f"{name}.{n} must be a finite number or null")
    return json.dumps(out)


def check(body) -> dict:
    """The row as stored, or ValueError. Unknown keys are dropped."""
    if not isinstance(body, dict):
        raise ValueError("a row must be an object")
    if type(body.get("v")) is not int or body["v"] != 1:
        raise ValueError("v must be 1")
    if body.get("kind") not in KINDS:
        raise ValueError("unknown kind")
    if body.get("event") not in EVENTS:
        raise ValueError("unknown event")
    path = _text(body.get("path"), "path", 200)
    if not path.startswith("/") or "?" in path or "#" in path:
        raise ValueError("path must be a Hub path with no ? or #")
    return {"v": 1, "kind": body["kind"], "event": body["event"], "path": path,
            "framed": _flag(body.get("framed"), "framed"),
            "focus": _text(body.get("focus", ""), "focus", 16), "ua": _text(body.get("ua", ""), "ua", 300),
            "attempted": _flag(body.get("attempted", 0), "attempted"),
            "before": _numbers(body.get("before"), "before"),
            "after": None if body.get("after") is None else _numbers(body["after"], "after")}


def save(conn: sqlite3.Connection, row: dict, now: datetime | None = None) -> int:
    """Store one checked row and return its id. Capped when its kind has a row under CAP_SECONDS old.
    The cap, the insert and the trim are one transaction. `now` is a UTC datetime, for tests."""
    now = now or datetime.now(timezone.utc)
    with conn:  # commits at the end; anything raised inside, Capped too, rolls back
        conn.execute("BEGIN IMMEDIATE")
        last = conn.execute("SELECT max(ts) FROM phone_float WHERE kind=?", (row["kind"],)).fetchone()[0]
        if last and last > (now - timedelta(seconds=CAP_SECONDS)).strftime(_TS):
            raise Capped(row["kind"])
        rid = conn.execute(
            "INSERT INTO phone_float (ts, v, kind, event, path, framed, focus, ua, attempted, before, after)"
            " VALUES (:ts,:v,:kind,:event,:path,:framed,:focus,:ua,:attempted,:before,:after)",
            {**row, "ts": now.strftime(_TS)}).lastrowid
        assert rid is not None  # just inserted
        conn.execute("DELETE FROM phone_float WHERE id NOT IN (SELECT id FROM phone_float ORDER BY id DESC LIMIT ?)",
                     (KEEP_ROWS,))
    return rid


def tell() -> None:
    """One note a day in the Hub's bell, no push to the phone. The key ends in the PC's local date: a key keeps
    its read and deleted marks when it is posted again, so under one fixed key no fault showed after the first.
    A failure is logged and never raised: the row is already saved."""
    try:
        from notify import db as notify_db
        notify_db.post("speed", NOTIFY_TITLE, key=f"{NOTIFY_KEY}:{datetime.now():%Y-%m-%d}", push=False)
    except Exception:
        logging.getLogger(__name__).exception("phone float note not posted")
