"""How full a tab's context is and how much of the plan's two limits is used, as each tab's terminal status line saved it.

Read only. The status line (~/.claude-dotfiles/statusline-pc.py and -mac.py) writes both files on every render:
/tmp/claude-ctx-<session>.json per tab, ~/.claude/.window-reset for the limits every tab shares.
"""

from __future__ import annotations

import json
import re
import time
from pathlib import Path

LIMITS = Path.home() / ".claude" / ".window-reset"
CONTEXT_DIR = Path("/tmp")


def _read(path: Path) -> dict:
    try:
        got = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return got if isinstance(got, dict) else {}


def _num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) and 0 <= v < float("inf") else None


def limits(now: float | None = None) -> dict:
    """{'five_pct', 'five_resets_at', 'week_pct', 'week_resets_at'}; both of a pair are None once that window is over."""
    now, d, out = time.time() if now is None else now, _read(LIMITS), {}
    for ours, theirs in (("five", "five"), ("week", "seven")):
        pct, resets = _num(d.get(f"{theirs}_pct")), _num(d.get(f"{theirs}_resets_at"))
        known = pct is not None and resets is not None and resets > now
        out[f"{ours}_pct"] = min(100, round(pct)) if known else None
        out[f"{ours}_resets_at"] = int(resets) if known else None
    return out


def context(session_id: str) -> dict:
    """{'ctx_pct', 'ctx_tokens', 'ctx_window'}, all None until the tab's status line has a reading (new or just cleared).
    Tokens are rounded to the thousand, so a live page is not sent a new number for every one."""
    d = _read(CONTEXT_DIR / f"claude-ctx-{session_id}.json") if re.fullmatch(r"[A-Za-z0-9-]+", session_id or "") else {}
    pct, tokens, window = _num(d.get("used_pct")), _num(d.get("total_input_tokens")), _num(d.get("window_tokens"))
    if pct is None or tokens is None or not window:
        return dict.fromkeys(("ctx_pct", "ctx_tokens", "ctx_window"))
    return {"ctx_pct": min(100, round(pct)), "ctx_tokens": int(round(tokens, -3)), "ctx_window": int(round(window, -3))}
