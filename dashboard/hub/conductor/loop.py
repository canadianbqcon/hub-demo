"""The conductor thread: one per host, guarded by a flock held for the process life.

Tick order: herdr.panes() (None skips the tick, fail open), budget.quota(),
sources.scan(), route.tick(park_to=park_to_planner), route.close_finished().
The first tick runs route.reconcile_on_start. Paths, interval, the wheel
check and the tick function are parameters so tests never touch real herdr or data/.
"""
from __future__ import annotations

import fcntl
import logging
import socket
import threading
import time
from pathlib import Path

from . import budget, herdr, route, sources, store

log = logging.getLogger("conductor")
INTERVAL_S = 20
_DELIVERY = ("delivered", "prompt")


def _active():
    import wheel

    return wheel.holds()


def _login_expires_ms():
    """Claude Code's refresh-token expiry (the same file api._auth_status reads), or None."""
    import json
    try:
        return json.loads((Path.home() / ".claude" / ".credentials.json").read_text())[
            "claudeAiOauth"]["refreshTokenExpiresAt"]
    except (OSError, ValueError, KeyError, TypeError):
        return None


def _make_tick(vault):
    first = []

    def tick(conn):
        if not first:
            first.append(1)
            route.reconcile_on_start(conn, herdr)
        panes = herdr.panes()
        if panes is None:
            return []
        now = time.time()
        items = sources.scan(vault, socket.gethostname(), conn)
        events = route.tick(conn, herdr, items, panes, budget.quota(), now, vault=vault,
                            park_to=route.park_to_planner)
        try:  # a successful sign-in clears the login notifications
            import notify
            route.login_renewed(conn, _login_expires_ms(), notify.clear)
        except Exception:
            log.exception("conductor: login check failed")
        try:  # a close failure must not lose this tick's events (F13)
            route.close_finished(conn, herdr, panes, now)
        except Exception:
            log.exception("conductor: close_finished failed")
        return events

    return tick


def _run(conn_path, interval, active, tick_fn, stop):
    conn = store.connect(conn_path)
    try:
        while not stop.is_set():
            try:
                if active():
                    events = tick_fn(conn) or []
                    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
                    store.set_setting(conn, "last_tick", now)
                    if any(e.get("event") in _DELIVERY for e in events):
                        store.set_setting(conn, "last_delivery", now)
                    log.info("conductor tick ok events=%d", len(events))
            except Exception:
                log.exception("conductor tick failed")
            stop.wait(interval)
    finally:
        conn.close()


def start(vault=None, *, lock_path=None, interval: float = INTERVAL_S, active=None, tick_fn=None):
    """Start the daemon thread `conductor`. Returns the thread, or None when another
    conductor in this host already holds the lock. thread.stop (Event) ends it and
    thread.lock releases the lock (tests only; the Hub holds it until exit)."""
    from vault_path import is_sandbox, vault_root

    if tick_fn is None and is_sandbox():  # the real tick drives the host's one herdr
        log.info("conductor: sandbox vault, not starting")
        return None
    vault = Path(vault) if vault else vault_root()
    lock_path = Path(lock_path) if lock_path else vault / "data" / "conductor.lock"
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    fd = open(lock_path, "a+")
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        fd.close()
        log.info("conductor lock held elsewhere, not starting")
        return None
    stop = threading.Event()
    (vault / "data").mkdir(parents=True, exist_ok=True)
    t = threading.Thread(target=_run, name="conductor", daemon=True,
                         args=(vault / "data" / "conductor.db", interval, active or _active,
                               tick_fn or _make_tick(vault), stop))
    # the owner reads these two off the thread it started
    setattr(t, "stop", stop)  # noqa: B010  # setattr: pyright rejects assigning a new attribute here
    setattr(t, "lock", fd)  # noqa: B010  # setattr: pyright rejects assigning a new attribute here
    t.start()
    return t
