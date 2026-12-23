"""Store for data/speed.db (gitignored, per machine): slow moments and the ids of saves already run.

The browser times each page open and press (static/js/hub-timing.js) and sends the figures here.
Anything over LIMITS joins one entry per page, thing pressed and main cause; the entry stays open until
a cause and a fix are written on it, and opens again by itself if it happens after that. Everything else
is only counted, per day. Schema: db/migrations/speed/.
"""

from __future__ import annotations

import math
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from news.db import _ensure_schema
from sqlite_helpers import apply_pragmas

LIMITS = {"press": {"pc": 100, "phone": 100}, "open": {"pc": 333, "phone": 1000}}  # ms, his three limits
# first: a page never opened in that browser. money: when live figures landed. download: the phone's line speed.
# fallback: the shell gave up and showed the plain page, always worth an entry. empty: a press that did nothing.
KINDS = ("press", "open", "first", "money", "download", "fallback", "empty")
PARTS = ("restart", "server", "network", "browser")  # charged in this order when they add up to too much
MAX_MS = 3_600_000
KEEP_SAMPLES = 20
BATCH_MAX = 200


def default_path() -> Path:
    from vault_path import vault_root

    return vault_root() / "data" / "speed.db"


def connect(path: Path | str | None = None, **kw) -> sqlite3.Connection:
    """Open speed.db, creating it if absent. Caller closes. Tests pass a tmp path."""
    path = Path(path) if path else default_path()
    _ensure_schema(path, "speed")
    conn = sqlite3.connect(str(path), timeout=10, **kw)
    conn.row_factory = sqlite3.Row
    apply_pragmas(conn)
    return conn


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _ms(value, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a number")
    if not math.isfinite(value) or not 0 <= value <= MAX_MS:
        raise ValueError(f"{name} is out of range")
    return round(float(value), 1)


def _text(value, name: str, most: int) -> str:
    if not isinstance(value, str) or len(value) > most:
        raise ValueError(f"{name} must be text of at most {most} characters")
    return " ".join(value.split())


def check(rec) -> dict:
    """The record as stored, or ValueError. Time nobody accounted for becomes "unknown"."""
    if not isinstance(rec, dict):
        raise ValueError("a record must be an object")
    out = {"kind": rec.get("kind"), "device": rec.get("device"),
           "page": _text(rec.get("page"), "page", 200), "action": _text(rec.get("action", ""), "action", 120)}
    if out["kind"] not in KINDS:
        raise ValueError("unknown kind")
    if out["device"] not in ("pc", "phone"):
        raise ValueError("device must be pc or phone")
    if not out["page"].startswith("/"):
        raise ValueError("page must be a Hub path")
    left = out["total"] = _ms(rec.get("total"), "total")
    parts = rec.get("parts", {})
    if not isinstance(parts, dict) or set(parts) - set(PARTS):
        raise ValueError("unknown parts")
    for p in PARTS:
        out[p] = min(_ms(parts.get(p, 0), p), left)
        left = round(left - out[p], 1)
    out["unknown"] = left
    return out


def is_slow(r: dict) -> bool:
    if r["kind"] == "fallback":
        return True
    limit = LIMITS.get(r["kind"], {}).get(r["device"])
    return limit is not None and r["total"] > limit


def record_all(conn: sqlite3.Connection, recs: list) -> int:
    """Store a batch, all or nothing. Returns how many were slow. ValueError on a bad record."""
    if not isinstance(recs, list) or not 1 <= len(recs) <= BATCH_MAX:
        raise ValueError(f"send 1 to {BATCH_MAX} records")
    rows = [check(r) for r in recs]
    now, slow = _now(), 0
    conn.execute("BEGIN IMMEDIATE")
    try:
        for r in rows:
            over = is_slow(r)
            slow += over
            conn.execute(
                "INSERT INTO daily VALUES (?,?,?,?,1,?,?,?) ON CONFLICT DO UPDATE SET n=n+1, slow=slow+excluded.slow,"
                " sum_ms=sum_ms+excluded.sum_ms, max_ms=max(max_ms, excluded.max_ms)",
                (now[:10], r["kind"], r["device"], r["page"], int(over), r["total"], r["total"]))
            if over:
                _enter(conn, r, now)
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    return slow


def _enter(conn, r: dict, now: str) -> None:
    main = max((*PARTS, "unknown"), key=lambda p: r[p])
    eid = conn.execute(
        "INSERT INTO entries (kind, page, action, main, count, first_at, last_at) VALUES (?,?,?,?,1,?,?)"
        " ON CONFLICT DO UPDATE SET count=count+1, last_at=excluded.last_at,"
        " reopened=reopened+(closed_at IS NOT NULL), closed_at=NULL RETURNING id",
        (r["kind"], r["page"], r["action"], main, now, now)).fetchone()[0]
    conn.execute(
        "INSERT INTO samples (entry_id, at, device, total_ms, restart_ms, server_ms, network_ms, browser_ms, unknown_ms)"
        " VALUES (?,?,?,?,?,?,?,?,?)",
        (eid, now, r["device"], r["total"], r["restart"], r["server"], r["network"], r["browser"], r["unknown"]))
    conn.execute(
        "DELETE FROM samples WHERE entry_id=:e"
        " AND id NOT IN (SELECT id FROM samples WHERE entry_id=:e ORDER BY id DESC LIMIT :n)"
        " AND id != (SELECT id FROM samples WHERE entry_id=:e ORDER BY total_ms DESC, id LIMIT 1)",
        {"e": eid, "n": KEEP_SAMPLES})


def record(conn: sqlite3.Connection, rec: dict) -> int:
    return record_all(conn, [rec])


def _sample(s: sqlite3.Row) -> dict:
    return {"at": s["at"], "device": s["device"], "total": s["total_ms"],
            "parts": {p: s[f"{p}_ms"] for p in (*PARTS, "unknown")}}


def entries(conn: sqlite3.Connection, open_only: bool = True) -> list[dict]:
    """Open entries, or all of them, each with its slowest and its latest timing. Slowest first."""
    out = []
    for e in conn.execute("SELECT * FROM entries" + (" WHERE closed_at IS NULL" if open_only else "")):
        rows = [_sample(s) for s in conn.execute("SELECT * FROM samples WHERE entry_id=? ORDER BY id", (e["id"],))]
        out.append({**dict(e), "slowest": max(rows, key=lambda s: s["total"]), "latest": rows[-1]})
    return sorted(out, key=lambda e: -e["slowest"]["total"])


def samples(conn: sqlite3.Connection, entry_id: int) -> list[dict]:
    return [_sample(s) for s in conn.execute("SELECT * FROM samples WHERE entry_id=? ORDER BY id DESC", (entry_id,))]


def close(conn: sqlite3.Connection, entry_id: int, cause: str, fix: str) -> bool:
    """Close an entry with what caused it and what was changed. False when there is no open entry with that id."""
    cause, fix = _text(cause, "cause", 2000), _text(fix, "fix", 2000)
    if not cause or not fix:
        raise ValueError("closing needs both a cause and a fix")
    with conn:
        return conn.execute("UPDATE entries SET closed_at=?, cause=?, fix=? WHERE id=? AND closed_at IS NULL",
                            (_now(), cause, fix, entry_id)).rowcount == 1
