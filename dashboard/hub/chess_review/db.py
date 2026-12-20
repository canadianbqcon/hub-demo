"""Chess store over data/chess.db (schema: db/migrations/chess)."""

from __future__ import annotations

import sqlite3
import sys
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

_DASH = str(Path(__file__).resolve().parents[2])  # dashboard/: sqlite_helpers, for every entry point (the scheduler
if _DASH not in sys.path:                          # runs refresh as a subprocess from hub/, where pytest's path is absent)
    sys.path.insert(0, _DASH)

from sqlite_helpers import apply_pragmas  # noqa: E402

_db_path: Path | None = None

FMT = "%Y-%m-%dT%H:%M:%SZ"  # every stored time: UTC, whole seconds


def now() -> str:
    return datetime.now(timezone.utc).strftime(FMT)


def init(db_path: Path) -> None:
    """Point the module at a db file. Never creates or seeds it: a missing db means 'no data'."""
    global _db_path
    _db_path = Path(db_path)
    _db_path.parent.mkdir(parents=True, exist_ok=True)


def path() -> Path | None:
    return _db_path


def connect(db_path: Path | str) -> sqlite3.Connection:
    """A plain connection with the Hub PRAGMA block, for the command-line jobs."""
    c = sqlite3.connect(str(db_path))
    c.row_factory = sqlite3.Row
    apply_pragmas(c)
    return c


def default_db() -> Path:
    """data/chess.db in the vault, for the command-line jobs."""
    from vault_path import vault_root
    return vault_root() / "data" / "chess.db"


@contextmanager
def conn():
    """One connection, one transaction: commit on exit, rollback on error. BEGIN up front so every read
    sees one snapshot (a calibrate commit between two reads cannot mix old model and new labels)."""
    assert _db_path is not None  # init() ran before any conn()
    c = connect(_db_path)
    c.execute("BEGIN")
    try:
        yield c
        if c.in_transaction:
            c.commit()
    except Exception:
        if c.in_transaction:
            c.rollback()
        raise
    finally:
        c.close()
