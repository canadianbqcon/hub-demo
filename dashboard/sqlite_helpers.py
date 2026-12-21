"""Shared SQLite connection helpers for the dashboard.

The canonical PRAGMA block lives here as a single source of truth.
See data/CLAUDE.md → SQLite operational discipline.
"""

from __future__ import annotations

import logging
import os
import signal
import sqlite3
import subprocess
import tempfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path

logger = logging.getLogger(__name__)


# One idle connection per database, held for the life of the process.
#
# Not a pool, never queried: its whole job is to stop the file from going fully
# closed. On /mnt/c (WSL -> the Windows drive over 9p) the last connection
# closing releases the file handle and the WAL index, so the NEXT open re-pays
# all of it. Measured against data/trips.db, opening + 4 pragmas + one SELECT:
#
#     nothing pinned   21.3 ms per open
#     pinned            6.1 ms per open
#     pin closed again 22.4 ms per open
#
# Hub opens a connection per db call and a dozen or more per request, so this
# was the largest single component of page latency — the trips guest-codes
# endpoint spent 315 ms of its 312 ms wall clock inside connection setup.
#
# The pin also owns the one-time `PRAGMA journal_mode = WAL`. That is a
# file-level setting which persists across connections once written, and it is
# by far the most expensive statement in the contract block (~13 ms, since it
# takes an exclusive lock and touches the -wal file), so every later connection
# to the same database skips it. Reading the mode instead of setting it saves
# nothing: whichever statement runs first on a cold connection pays the file
# open, so the check costs the same as the write.
#
# ponytail: one idle handle per path, no pooling and no locking, because it is
# never executed against after _pin() returns — an autocommit connection with no
# statement in flight holds no lock and blocks no WAL checkpoint. Give it a
# query to run and it needs a lock first.
_pinned: dict[str, sqlite3.Connection] = {}


def _pin(db_key: str) -> None:
    """Open this database's keep-alive connection, once per process."""
    if db_key in _pinned:
        return
    conn = sqlite3.connect(db_key, check_same_thread=False)
    try:
        apply_pragmas(conn)          # includes the one journal_mode = WAL write
    except Exception:
        conn.close()                 # a pin that failed to configure is not a pin
        raise
    _pinned[db_key] = conn


def apply_pragmas(conn: sqlite3.Connection, db_key: str | None = None) -> None:
    """Apply the warehouse contract's mandatory PRAGMA block to a connection.

    Call this on every new connection opened against any dashboard SQLite
    database, before any query. Per-connection settings (synchronous,
    busy_timeout, foreign_keys, temp_store) take effect immediately and must be
    re-applied on every connect; journal_mode is file-level and persists, so
    passing `db_key` (the database path) skips it once that database has a pin
    holding it — see `_pinned` above. Omit `db_key` and it is applied in full,
    which is right for a caller opening its own long-lived connection.
    """
    if db_key is None or db_key not in _pinned:
        conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")
    conn.execute("PRAGMA busy_timeout = 5000")
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA temp_store = MEMORY")


# One live connection per database PER THREAD, reused for as long as that thread
# runs. The pin above stopped the file handle from going cold between opens; this
# stops the opens themselves.
#
# Every Hub module calls connect() once per db function, so a single request opens
# a dozen or more — trips' crew tab (/api/trips/<id>/preferences) opened 14, six of
# them card_look() and seven prefs_for_refs(), once per crew member. Even pinned,
# an open on /mnt/c costs ~2.5 ms plus ~3.2 ms for the four contract PRAGMAs, so
# that endpoint spent ~93 ms of its 103 ms wall clock opening and configuring
# connections it already had. Sharing one collapses that to a single open.
#
# Werkzeug's threaded=True gives each request its own thread, so thread-local IS
# request-local here: the sharing lasts exactly one request and cannot leak state
# between two of them. close_scoped() is the explicit release, wired to Flask's
# teardown_request; a caller that never calls it (a CLI script, a test, the skill
# scheduler thread) just keeps one handle per database for its own lifetime, which
# is what the pin was already doing.
#
# Freshness is unaffected. Python's sqlite3 opens an implicit transaction only
# before DML, so a connection that has just committed sits in autocommit and every
# SELECT re-reads the latest WAL snapshot rather than an old one.
#
# ponytail: depth counter, not a nesting ban. No `with connect()` nests on the same
# database today, but a helper called inside one could start doing so at any time,
# and only the outermost exit committing is the difference between that being fine
# and it silently committing half a write.
_scoped = threading.local()


class _Scoped(sqlite3.Connection):
    """A scoped connection, whose close() is a no-op.

    The connection outlives every individual `with connect()` block, so a caller
    that closes it by hand would pull it out from under the rest of the request.
    tasks.py is the live example: it hands out a raw connection and its ten call
    sites each close it, which is correct for a connection they own and wrong for
    a shared one. Swallowing close() lets that stay written the way it is.

    close_scoped() is the real release and calls _release() instead.
    """

    def close(self) -> None:
        pass

    def _release(self) -> None:
        super().close()


def _scoped_conns() -> dict:
    conns = getattr(_scoped, "conns", None)
    if conns is None:
        conns = _scoped.conns = {}
    return conns


def close_scoped() -> None:
    """Release this thread's connections. Wired to Flask's teardown_request.

    Never raises: it runs in teardown, where an exception would mask whatever the
    request was already failing on. A connection still inside a `with connect()`
    block is left alone — closing it under a live caller is the one way this could
    turn a slow request into a broken one.
    """
    conns = getattr(_scoped, "conns", None)
    if not conns:
        return
    for key, entry in list(conns.items()):
        if entry["depth"]:
            continue
        try:
            entry["conn"]._release()
        except Exception:
            logger.exception("scoped connection for %s failed to close", key)
        conns.pop(key, None)


def _unpin(db_key: str) -> None:
    """Drop this database's keep-alive connection so the next open starts clean."""
    conn = _pinned.pop(db_key, None)
    if conn is None:
        return
    try:
        conn.close()
    except Exception:                        # noqa: BLE001
        logger.exception("pinned connection for %s failed to close", db_key)


def _open(db_key: str, pin: bool = True) -> dict:
    """One fresh scoped connection, pragmas applied.

    `pin=False` is the recovery path: the pin is the thing being blamed, so it is
    not re-taken until the real connection has proved the file opens again.
    """
    if pin:
        _pin(db_key)   # keeps the file open between connections — see _pinned above
    fresh = sqlite3.connect(db_key, factory=_Scoped)
    # apply_pragmas() can raise (a WAL file the filesystem refuses to create,
    # say), and a leaked fd there is what turns one bad open into a permanently
    # unopenable database. No closing() — this connection outlives the caller.
    try:
        fresh.row_factory = sqlite3.Row
        apply_pragmas(fresh, db_key)
    except Exception:
        fresh._release()
        raise
    return {"conn": fresh, "depth": 0}


# Restart the service when a database stays unopenable (2026-11-22, after Bug 7).
#
# The in-process recovery in _open_recovering() cannot fix every break. SQLite
# keeps one shared file and WAL-index state per database for the whole process,
# so while any handle in it still holds the unlinked -wal/-shm, no new
# connection opens. On 2026-11-20 that retry fired 187 times over 9 hours and
# never recovered; a restart fixed it at once. Only a serving process that calls
# restart_when_stuck() acts on it, so tests and CLI scripts just raise as before.
#
# ponytail: per-process counters with a marker file for the cooldown. A break a
# restart cannot fix gets one restart per RESTART_COOLDOWN, not a loop.
STUCK_AFTER = 120            # seconds of nothing but failed opens on one database
STUCK_MIN_FAILURES = 3
RESTART_COOLDOWN = 1800
_BROKEN = ("disk I/O error", "unable to open database file")
_failing: dict[str, tuple[float, int]] = {}   # key -> (first failure, count)
_on_stuck = None


def note_failure(key: str, exc: Exception) -> None:
    """Count one failed open of `key`; past the limit, hand it to the restart hook."""
    if not any(s in str(exc) for s in _BROKEN):
        return
    now = time.monotonic()
    first, n = _failing.get(key, (now, 0))
    _failing[key] = (first, n + 1)
    if _on_stuck and n + 1 >= STUCK_MIN_FAILURES and now - first >= STUCK_AFTER:
        try:
            if _on_stuck(key, now - first):
                _failing.pop(key, None)
        except Exception:                    # noqa: BLE001 -- never fail the request over it
            logger.exception("restart for stuck database %s failed", key)


def note_ok(key: str) -> None:
    _failing.pop(key, None)


def restart_when_stuck(units: tuple[str, ...], busy=lambda: False) -> None:
    """Opt this process in: restart these systemd user units once a database is stuck.

    Every process that holds the database has to let go before its sidecars can
    come back, so the Hub names trips-public too. `busy()` true (a scheduled job
    running) puts it off to the next failure, since a restart kills the unit's
    child processes. If systemctl cannot queue it, the process ends itself and
    systemd's Restart=always brings it back.
    """
    global _on_stuck
    marker = Path(os.environ.get("XDG_RUNTIME_DIR") or tempfile.gettempdir()) / f"stuck-db-restart-{units[0]}"

    def restart(key: str, secs: float) -> bool:
        if busy():
            return False
        try:
            if time.time() - marker.stat().st_mtime < RESTART_COOLDOWN:
                logger.error("%s has failed to open for %.0fs, but a restart already ran in "
                             "the last %ds; not restarting again", key, secs, RESTART_COOLDOWN)
                return True
        except FileNotFoundError:
            pass
        marker.touch()
        logger.error("%s has failed to open for %.0fs; restarting %s", key, secs, " ".join(units))
        try:
            if subprocess.run(["systemctl", "--user", "--no-block", "restart", *units],  # noqa: S607  # fixed argv; tool resolved from PATH
                              timeout=15).returncode == 0:
                return True
        except (OSError, subprocess.SubprocessError):
            pass
        os.kill(os.getpid(), signal.SIGTERM)
        return True

    _on_stuck = restart


# The one switch point for offline saves (wheel/offline.py, spec point 3). On the machine without the
# wheel, while a live copy of the three offline-capable files exists, resolve() hands back the live
# copy's file instead. Default: the path itself. `read_only(key)` says whether a connection to a
# redirected file must refuse writes (PRAGMA query_only); _entry re-checks it on every call, so a
# connection opened earlier in a request follows the save guard's switch.
_resolver = None
_read_only = None


def set_resolver(fn, read_only=None) -> None:
    global _resolver, _read_only
    _resolver, _read_only = fn, read_only


def resolve(path):
    """The file a read or write of `path` goes to: `path` unless a resolver redirects it."""
    if _resolver is None or path is None:
        return path
    return _resolver(path)


def _entry(db_path: Path | str | None, module: str) -> dict:
    """This thread's cache entry for one database, opening it on first use."""
    if db_path is None:
        raise RuntimeError(f"{module}.init() must be called before any query")
    key = str(resolve(db_path))
    conns = _scoped_conns()
    entry = conns.get(key)
    if entry is None:
        try:
            entry = conns[key] = _open_recovering(key)
        except sqlite3.OperationalError as exc:
            note_failure(key, exc)
            raise
        note_ok(key)
    if key != str(db_path) and _read_only is not None:
        ro = bool(_read_only(key))
        if entry.get("ro") is not ro and not entry["conn"].in_transaction:
            entry["conn"].execute(f"PRAGMA query_only = {int(ro)}")
            entry["ro"] = ro
    return entry


def _open_recovering(key: str) -> dict:
    """_open(), plus the one in-process recovery for an unopenable file."""
    try:
        return _open(key)
    except sqlite3.OperationalError as exc:
        # On 2026-08-26 every Hub module 500'd because the -wal and -shm
        # sidecars were unlinked on the Windows side while both services held
        # the file open. Over 9p the name cannot then be recreated, so every
        # new connection fails — and the pin, which exists to hold the file
        # open for the life of the process, is what keeps it hostage. Recovery
        # was stopping both services by hand. Dropping the pin and opening
        # again is the same recovery, done once, in process. When it is not
        # enough, restart_when_stuck() above is the next step.
        if "unable to open database file" not in str(exc):
            raise
        logger.warning("%s could not be opened (%s) — dropping the pinned "
                       "handle and retrying once", key, exc)
        _unpin(key)
        entry = _open(key, pin=False)
    try:                    # only now that the file provably opens again
        _pin(key)
    except sqlite3.OperationalError:
        # No pin means slower opens, not a broken database. The next call
        # tries again; failing the request here would undo the recovery.
        logger.warning("%s reopened but could not be re-pinned", key)
    return entry


def scoped(db_path: Path | str | None, module: str = "this module"):
    """This thread's connection, handed over raw — no commit, no close.

    For a caller that owns its own transaction boundaries and cannot be a `with`
    block: tasks.py hands one connection to ten functions that each commit for
    themselves. Prefer connect() everywhere else, which commits for you.
    """
    return _entry(db_path, module)["conn"]


@contextmanager
def connect(db_path: Path | str | None, module: str = "this module"):
    """The dashboard's one SQLite connection context manager.

    Yields a Row-factory connection with the contract PRAGMAs applied, and commits
    on a clean exit / rolls back and re-raises on an exception. The connection is
    this thread's, reused across every call until close_scoped() releases it —
    see `_scoped` above. Every Hub module's `_conn()` is a two-line wrapper around
    this that supplies its own module-global path — see data/CLAUDE.md → SQLite
    operational discipline.

    `db_path` of None means `init()` was never called; connecting anyway would
    create a database file literally named "None", so it raises instead. `module`
    only names the offender in that message.
    """
    entry = _entry(db_path, module)
    conn = entry["conn"]
    entry["depth"] += 1
    try:
        yield conn
        if entry["depth"] == 1:
            conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        entry["depth"] -= 1


def row(r: sqlite3.Row | None) -> dict | None:
    """One Row as a plain dict; None passes through so a missed lookup stays None."""
    return dict(r) if r else None


def row_strict(r: sqlite3.Row | None) -> dict:
    """One Row as a dict, for lookups that cannot miss (SELECT on our own lastrowid).

    `row()` returns None on a miss, which is right for real lookups but makes an
    insert-then-read function's `-> dict` signature a lie. This is the narrowing
    version: a None here means the row we just wrote vanished, which is a bug, not
    an empty result.
    """
    if r is None:
        raise RuntimeError("expected a row that was just written, got none")
    return dict(r)


def rows(rs) -> list[dict]:
    return [dict(r) for r in rs]


def db_stamp(path) -> tuple | None:
    """A version key for a SQLite file: (mtime_ns, size, inode) of the db, plus the
    same three of its -wal plus the first 48 bytes of its -shm (the wal-index header,
    whose change counter moves on every commit) when the -wal is over 0 bytes (absent
    and empty read the same). Read it before the query it guards, so a write between
    the two is a miss next time. The header matters because a commit lands in the
    -wal before SQLite publishes it in the -shm: a stamp read in that gap has the new
    -wal but the old header, so its reader's old snapshot is never served once the
    header moves. The header is read through a handle that is never closed (see
    _shm_fds below): closing one drops this process's SQLite locks on the -shm. None when the db cannot be stat'ed or the header cannot be read:
    the caller then skips its memo and runs the uncached path, errors included.
    Measured on /mnt/c: the stat part moved on 450 of 450 commits
    (.pending/hub-load-speed-tools/stamp9p.py) and a plain read of the header on 300
    of 300 commits from another process, across a checkpoint reset (shm9p.py).

    Shared memo rule (every Hub memo that cites it): the key is this stamp of each
    file the result reads and nothing else; the stamp is read before the read it
    guards; a None stamp skips the memo; a hit hands out a copy wherever a caller
    could mutate it; no age ceiling.
    """
    path = resolve(path)
    try:
        s = os.stat(path)
    except OSError:
        return None
    key = (s.st_mtime_ns, s.st_size, s.st_ino)
    try:
        w = os.stat(f"{path}-wal")
    except OSError:
        return key
    if not w.st_size:
        return key
    hdr = _shm_header(f"{path}-shm")
    if hdr is None:
        return None
    return key + (w.st_mtime_ns, w.st_size, w.st_ino, hdr)


# Read-only handles on -shm files, opened once and NEVER closed.
#
# POSIX drops every fcntl lock a process holds on a file the moment the process
# closes ANY descriptor to it. SQLite's shared-memory locks (the "still in use"
# DMS byte, the read marks, the write lock) are fcntl locks on the -shm, so the
# old `with open(-shm) as f: f.read(48)` here released all of the Hub's locks on
# every stamp. The next outside opener (the autosave checkpoint, a Claude script)
# then saw the file as abandoned and truncated it under the Hub's mapping: SIGBUS,
# 26 times from 2026-12-10 (the day this read shipped) to 2026-12-15. Measured:
# the DMS byte reads held before one plain open/close and free right after
# (scratchpad lockprobe.py, ext4 and /mnt/c alike).
#
# ponytail: a handle whose file was replaced (new inode) is left open, not
# closed, since closing is the bug; one leaked fd per replacement, and a
# replacement only happens with the Hub stopped (vault-autosync pull).
_shm_fds: dict[str, int] = {}
_shm_lock = threading.Lock()


def forget(path: str) -> None:
    """A database file about to be deleted (a retired offline copy): drop its keep-alive connection
    and close its -shm descriptor. Only for a file nothing will open again."""
    _unpin(path)
    with _shm_lock:
        fd = _shm_fds.pop(f"{path}-shm", None)
    if fd is not None:
        os.close(fd)


def _shm_header(shm: str) -> bytes | None:
    """The first 48 bytes of a -shm (the wal-index header), read without ever closing a descriptor."""
    try:
        ino = os.stat(shm).st_ino
        with _shm_lock:
            fd = _shm_fds.get(shm)
            if fd is None or os.fstat(fd).st_ino != ino:
                fd = _shm_fds[shm] = os.open(shm, os.O_RDONLY)
        return os.pread(fd, 48, 0)
    except OSError:
        return None
