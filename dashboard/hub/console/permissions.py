"""Permission requests the Claude hook posts, held in memory under one lock.

States: open (card showing) -> answered (his click) -> delivered (the hook's next poll read it).
gone: the hook's process died, turned zombie or has a new start time (he answered in the
terminal first). Delivered and gone requests are dropped after KEEP seconds. A Hub restart
drops them all; each waiting hook then gets a 404 and falls back to the terminal prompt.
"""

from __future__ import annotations

import json
import threading
import time
import uuid
from pathlib import Path

PAGE_WINDOW = 20  # seconds a visible page's last poll still counts
KEEP = 30  # seconds a delivered or gone request stays readable
MAX_OPEN = 50  # open plus answered requests at once
MAX_INPUT = 65536  # tool input text kept, then cut with a mark
SHOW = 4096  # tool input text the card shows

_lock = threading.Lock()
_reqs: dict[str, dict] = {}
_seen: float | None = None  # when a visible page last polled api/tabs (it polls only while visible)


class Refused(Exception):
    def __init__(self, status: int, error: str):
        super().__init__(error)
        self.status, self.error = status, error


def _now() -> float:
    return time.monotonic()


def touch() -> None:
    global _seen
    _seen = _now()


def page_open() -> bool:
    return _seen is not None and _now() - _seen <= PAGE_WINDOW


def proc_start(pid: int):
    """(state, start time in clock ticks) from /proc/<pid>/stat, or None when the process is gone."""
    try:
        rest = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
        return rest[0], int(rest[19])
    except (OSError, IndexError, ValueError):
        return None


def _alive(r: dict) -> bool:
    p = proc_start(r["pid"])
    return p is not None and p[0] not in ("Z", "X") and p[1] == r["start"]


def _sweep(now: float) -> None:  # the caller holds the lock
    for i, r in list(_reqs.items()):
        if r["state"] in ("open", "answered") and not _alive(r):
            r["state"], r["t_end"] = "gone", now
        if r["t_end"] is not None and now - r["t_end"] > KEEP:
            del _reqs[i]


def _shown(tool_input) -> str:
    """Bash leads with its command, a file tool with its path, then every other field but the description
    (an Edit's old and new text, a Bash's sandbox or background flag), so Allow never approves a hidden field."""
    if isinstance(tool_input, dict):
        lead = next((k for k in ("command", "file_path") if isinstance(tool_input.get(k), str)), None)
        if lead:
            rest = [f"{k}:\n{v}" if isinstance(v, str) else f"{k}: {json.dumps(v, ensure_ascii=False, default=str)}"
                    for k, v in tool_input.items() if k not in (lead, "description")]
            return "\n\n".join([tool_input[lead], *rest])
    return tool_input if isinstance(tool_input, str) else json.dumps(tool_input, ensure_ascii=False, default=str)


def add(row: dict, body: dict) -> str | None:
    """Store a request from the hook; row is the live tab it belongs to. None when the hook is already gone."""
    pid = body["hook_pid"]
    start = proc_start(pid)
    if start is None or start[0] in ("Z", "X"):
        return None
    text = _shown(body.get("tool_input"))
    cut = len(text) > MAX_INPUT
    desc = body["tool_input"].get("description") if isinstance(body.get("tool_input"), dict) else ""
    rid = str(uuid.uuid4())
    with _lock:
        now = _now()
        _sweep(now)
        if sum(r["state"] in ("open", "answered") for r in _reqs.values()) >= MAX_OPEN:
            raise Refused(429, "too many open permission requests")
        _reqs[rid] = {"id": rid, "session_id": row["session_id"], "pane": row["pane"], "tool": str(body["tool_name"]),
                      "desc": desc if isinstance(desc, str) else "", "input": text[:MAX_INPUT] + ("\n[cut]" if cut else ""),
                      "cut": cut, "pid": pid, "start": start[1], "state": "open", "answer": None, "t_end": None}
    return rid


def rows(session_id: str) -> list[dict]:
    """What the page draws for one tab: open, answered (sending) and delivered requests."""
    with _lock:
        _sweep(_now())
        return [{"id": r["id"], "tool": r["tool"], "desc": r["desc"], "input": r["input"][:SHOW],
                 "cut": r["cut"] or len(r["input"]) > SHOW, "state": r["state"], "answer": r["answer"]}
                for r in _reqs.values() if r["session_id"] == session_id and r["state"] in ("open", "answered", "delivered")]


def poll(rid: str) -> dict | None:
    """The hook's read: an answered request becomes delivered. None for an id the Hub does not know."""
    with _lock:
        now = _now()
        _sweep(now)
        r = _reqs.get(rid)
        if r is None:
            return None
        if r["state"] == "answered":
            r["state"], r["t_end"] = "delivered", now
        return {"state": r["state"], "answer": r["answer"]}


def answer(rid: str, behavior: str) -> None:
    """The page's click. Only an open request takes it, so two pages cannot both answer."""
    with _lock:
        _sweep(_now())
        r = _reqs.get(rid)
        if r is None:
            raise Refused(404, "no such request")
        if r["state"] != "open":
            raise Refused(410, "this request is " + r["state"])
        if behavior == "allow" and (r["cut"] or len(r["input"]) > SHOW):
            raise Refused(409, "the card shows only part of this request: allow it in the terminal")
        r["state"], r["answer"] = "answered", behavior
