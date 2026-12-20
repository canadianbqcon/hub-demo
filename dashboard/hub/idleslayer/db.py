"""Idle Slayer store over data/idleslayer.db (schema: db/migrations/idleslayer)."""

from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from sqlite_helpers import apply_pragmas

_db_path: Path | None = None

FMT = "%Y-%m-%dT%H:%M:%SZ"  # every stored time: UTC, whole seconds


def now() -> str:
    return datetime.now(timezone.utc).strftime(FMT)


def init(db_path: Path) -> None:
    """Point the module at a db file. Never creates or seeds it: a missing db means 'no data'."""
    global _db_path
    _db_path = Path(db_path)
    _db_path.parent.mkdir(parents=True, exist_ok=True)


@contextmanager
def conn(write: bool = False):
    """One connection, one transaction: commit on exit, rollback on error.
    write=True takes the write lock up front (BEGIN IMMEDIATE) so a mutation's reads and writes are one unit."""
    if _db_path is None:  # str(None) would create a database file named "None"
        raise RuntimeError("idleslayer.db.init() must be called before any query")
    c = sqlite3.connect(str(_db_path), isolation_level=None if write else "DEFERRED")
    c.row_factory = sqlite3.Row
    apply_pragmas(c)
    try:
        if write:
            c.execute("BEGIN IMMEDIATE")
        yield c
        if c.in_transaction:
            c.commit()
    except Exception:
        if c.in_transaction:
            c.rollback()
        raise
    finally:
        c.close()
