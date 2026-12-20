"""Cap and quota: may the conductor open a tab now."""
import json
import time
from pathlib import Path

from . import store

CAP = 8  # his 2026-11-23 call, up from 5; the stored `cap` setting overrides
STALE_S = 600
STALE_KEY = "stale_zero_pane"


def quota(path=None, now=None):
    path = Path(path) if path else Path.home() / ".claude" / ".window-reset"
    now = time.time() if now is None else now
    try:
        d = json.loads(path.read_text())
        pct, stamped, resets = float(d["five_pct"]), float(d["stamped_at"]), float(d["five_resets_at"])
    except (OSError, ValueError, KeyError, TypeError):
        return {"pct": None, "age_s": None, "resets_at": None, "state": "missing"}
    age = now - stamped
    state = "expired" if now >= resets else "stale" if age > STALE_S else "fresh"
    return {"pct": pct, "age_s": age, "resets_at": resets, "state": state}


def held(conn, panes):
    """Conductor-opened slots whose pane herdr still lists; gone ones are freed."""
    live = {p["pane_id"] for p in panes}
    rows = conn.execute("SELECT tab_id, pane_id FROM slots WHERE opened_by_conductor=1").fetchall()
    gone = [t for t, p in rows if p is not None and p not in live]
    conn.executemany("DELETE FROM slots WHERE tab_id=?", [(t,) for t in gone])
    conn.commit()
    return len(rows) - len(gone)


def note_stale_open(conn, pane_id):
    """Caller records the zero tab it opened under a stale reading."""
    store.set_setting(conn, STALE_KEY, pane_id)


def may_open(conn, panes, quota, kind, chain=None):
    if store.get_setting(conn, "enabled", "1") != "1":
        return False, "conductor is off"
    if store.get_setting(conn, "new_tabs", "1") != "1":
        return False, "new tabs are off: login needed"
    cap = int(store.get_setting(conn, "cap", CAP))
    stop = int(store.get_setting(conn, "quota_stop", 80))
    n = held(conn, panes)
    live = {p["pane_id"] for p in panes}
    if chain:  # the next leg of a leg that just handed off: replaces that tab, never waits on cap or quota
        return True, "opens a tab next tick"
    if n >= cap + 2:
        return False, "waits for a free slot"
    if kind == "click":
        return True, "opens a tab next tick"
    if quota["state"] in ("expired", "missing") or (quota["pct"] or 0) > stop:
        return False, f"quota past {stop}%"
    if n >= cap:
        return False, "waits for a free slot"
    if quota["state"] == "stale" and store.get_setting(conn, STALE_KEY) in live:
        return False, "waits for a free slot"
    return True, "opens a tab next tick"
