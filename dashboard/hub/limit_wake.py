"""Wake the Claude tabs a usage limit stopped, once, right after the five-hour window resets.

A tab that hits "You've hit your limit" sits there until someone types into it, so
overnight work stops at the first limit and stays stopped. This job remembers the
current window boundary on every scheduler tick, and on the first tick past it
runs the /regroup waker limited to those tabs (`wake.py --limit-only`): each one
gets the nudge prompt and carries on. Tabs stopped for any other reason, busy, or
with typed text in their box are left alone by wake.py itself.

The boundary is the same one window_chain fires on (the statusline's real reset,
or the chain's provisional one). It is held until the wake has run: a tab that
reopens the window first moves the boundary five hours on, and without the hold
that move would skip the wake it was owed.

  ~/.claude/.limit-wake   this module only. {"boundary": epoch, "woke": epoch}
"""

import subprocess
import time
from pathlib import Path

import window_chain
from vault_path import vault_root

STATE_PATH = window_chain.CLAUDE_DIR / ".limit-wake"
WAKE = Path(vault_root()) / ".claude/skills/regroup/wake.py"

# window_chain opens the new window 30s past the boundary; wake after it, so the
# first woken tab is not the one racing the reset.
WAKE_AFTER = 60


def decide(state, expiry, now):
    """Pure step: (wake now?, new state)."""
    state = dict(state or {})
    due = state.get("boundary") or 0
    wake = bool(due) and now >= due + WAKE_AFTER and state.get("woke") != due
    if wake:
        state["woke"] = due
    pending = due and now >= due and state.get("woke") != due  # passed, wake not yet run: hold it
    if expiry > due and not pending:
        state["boundary"] = int(expiry)
    return wake, state


def run_wake(timeout=300):
    try:
        p = subprocess.run(["python3", str(WAKE), "--limit-only"], capture_output=True, text=True,  # noqa: S607  # fixed argv; tool resolved from PATH
                           timeout=timeout, stdin=subprocess.DEVNULL)
        lines = (p.stdout or "").strip().splitlines()
        return p.returncode == 0, (lines[-1] if lines else (p.stderr or "").strip()[-200:])
    except Exception as exc:
        return False, f"{type(exc).__name__}: {exc}"


def tick(now=None, _wake=run_wake):
    """One scheduler tick. A run record when it woke tabs, else None (not logged)."""
    now = time.time() if now is None else now
    old = window_chain._read_json(STATE_PATH) or {}
    expiry = window_chain.effective_expiry(window_chain._read_json(window_chain.RESET_PATH),
                                           window_chain._read_json(window_chain.CHAIN_PATH))
    wake, state = decide(old, expiry, now)
    if state != old:
        window_chain._write_json_atomic(STATE_PATH, state)
    if not wake:
        return None
    ok, detail = _wake()
    return {
        "job": "limit-wake",
        "scheduled_time": str(state["woke"]),
        "date": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(now)),
        "status": "ok" if ok else "failed",
        "outcome": detail,
    }
