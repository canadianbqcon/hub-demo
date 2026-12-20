"""Store for data/conductor.db (gitignored, per machine, PC only).

Schema comes from db/migrations/conductor/; connect() self-heals a missing file
through news.db._ensure_schema, the way notify/db.py does. Timestamps are UTC,
YYYY-MM-DDTHH:MM:SSZ.

Highwater: ingest() takes `(source, value)` and stores it in settings under
`highwater:<source>`, in the same transaction as the items. A source scanner
reads it with get_setting() to know where its last scan stopped (a decision
`decided_at`, a file mtime); an ingest that fails leaves it unmoved, so the next
scan re-reads the same span. Pass None for a source with nothing to remember.

Items are keyed: re-ingesting a key never touches its row, so a cancelled,
parked or delivered key keeps its state.
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from news.db import _ensure_schema
from sqlite_helpers import apply_pragmas

STATES = ("queued", "sending", "delivered", "uncertain", "parked", "cancelled", "done")
_SETTABLE = {"owner_session", "tries", "attempt_token", "reason", "pane_id", "prompt"}
_CLAIM_BLOCKED = ("delivered", "done", "cancelled")


def default_path() -> Path:
    from vault_path import vault_root

    return vault_root() / "data" / "conductor.db"


def connect(path: Path | str | None = None) -> sqlite3.Connection:
    """Open conductor.db (default: VAULT/data/conductor.db), creating the schema
    if absent. Caller closes. Tests pass a tmp path."""
    path = Path(path) if path else default_path()
    _ensure_schema(path, "conductor")
    conn = sqlite3.connect(str(path), timeout=10)
    conn.row_factory = sqlite3.Row
    apply_pragmas(conn)
    return conn


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def ingest(conn, items, highwater=None) -> int:
    """Insert new items and advance `highwater` ((source, value) or None) in one
    transaction. Items are dicts (or namedtuples) with source, key, kind and
    optional prompt, owner_session. Existing keys are left alone. Returns rows
    inserted; any failure rolls everything back and re-raises."""
    now = _now()
    added = 0
    try:
        conn.execute("BEGIN IMMEDIATE")
        for it in items:
            it = it._asdict() if hasattr(it, "_asdict") else it
            cur = conn.execute(
                "INSERT OR IGNORE INTO items (source, key, kind, prompt, owner_session, created, updated) "
                "VALUES (?,?,?,?,?,?,?)",
                (it["source"], it["key"], it["kind"], it.get("prompt") or "", it.get("owner_session"), now, now),
            )
            added += cur.rowcount
        if highwater is not None:
            conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?,?)",
                         (f"highwater:{highwater[0]}", str(highwater[1])))
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    return added


def set_state(conn, key, state, **fields) -> bool:
    """Set an item's state plus any of tries, reason, pane_id, attempt_token,
    owner_session, prompt. True when the key changed. Unknown fields raise ValueError.
    Only `cancelled` overwrites `cancelled`: a slow herdr call that returns after he cancelled
    from the page must not revive the row."""
    if state not in STATES:
        raise ValueError(f"bad state: {state!r}")
    bad = set(fields) - _SETTABLE
    if bad:
        raise ValueError(f"unknown fields: {sorted(bad)}")
    cols = ["state=?", "updated=?", *[f"{c}=?" for c in fields]]
    guard = "" if state == "cancelled" else " AND state!='cancelled'"
    cur = conn.execute(f"UPDATE items SET {', '.join(cols)} WHERE key=?{guard}",  # noqa: S608  # column names validated by the caller's allowlist, values bound
                       (state, _now(), *fields.values(), key))
    conn.commit()
    return cur.rowcount > 0


def claim_delivered(conn, key, by_hook=False) -> bool:
    """Mark `key` delivered; True only for the first caller. A row already
    delivered, done or cancelled returns False. An absent key is inserted as a
    delivered row (source 'claim'), so the send-back hook can claim before the
    conductor has scanned it. Atomic: one UPDATE with a state guard, then an
    INSERT OR IGNORE, each judged by rowcount. The send-back hook (by_hook) also refuses a row
    the conductor is sending or settling: that prompt may have landed, so telling again doubles it."""
    now = _now()
    blocked = _CLAIM_BLOCKED + (("sending", "uncertain") if by_hook else ())
    cur = conn.execute(
        f"UPDATE items SET state='delivered', updated=? WHERE key=? AND state NOT IN ({','.join('?' * len(blocked))})",  # noqa: S608  # column names validated by the caller's allowlist, values bound
        (now, key, *blocked),
    )
    if cur.rowcount == 0:
        cur = conn.execute(
            "INSERT OR IGNORE INTO items (source, key, kind, state, created, updated) "
            "VALUES ('claim', ?, 'claim', 'delivered', ?, ?)",
            (key, now, now),
        )
    conn.commit()
    return cur.rowcount > 0


def get_setting(conn, key, default=None):
    r = conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return r[0] if r else default


def set_setting(conn, key, value) -> None:
    conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?,?)", (key, str(value)))
    conn.commit()
