"""Permission requests the Claude hook posts, held in memory under one lock.

States: open (card showing) -> answered (his click) -> delivered (the hook's next poll read it).
gone: he answered in the terminal first (Claude Code's record of the tab stops waiting: a Yes there leaves the
hook running), or the hook's process died, turned zombie or has a new start time. Delivered and gone requests are dropped after KEEP seconds. A restart of
the Console program drops them all; each waiting hook then gets a 404 and falls back to the terminal prompt.
"""

from __future__ import annotations

import json
import re
import threading
import time
import uuid

from console import procs

KEEP = 30  # seconds a delivered or gone request stays readable
MAX_OPEN = 50  # open plus answered requests at once
LATE = 1000  # ms after a request came in that the terminal's own prompt for it may still start
MAX_INPUT = 65536  # tool input text kept, then cut with a mark
SHOW = 4096  # tool input text the card shows

_lock = threading.Lock()
_reqs: dict[str, dict] = {}


class Refused(Exception):
    def __init__(self, status: int, error: str):
        super().__init__(error)
        self.status, self.error = status, error


def _now() -> float:
    return time.monotonic()


def _wall() -> float:
    """ms, the clock Claude Code's records use."""
    return time.time() * 1000


def _alive(r: dict) -> bool:
    """A reading that failed counts as alive: only a process seen gone, or a new one under its number, clears a card."""
    state, start = procs.look(r["pid"])
    return not procs.ended(state) and (start is None or r["start"] is None or start == r["start"])


def _sweep(now: float) -> None:  # the caller holds the lock
    for i, r in list(_reqs.items()):
        if r["state"] in ("open", "answered") and not _alive(r):
            r["state"], r["t_end"] = "gone", now
        if r["t_end"] is not None and now - r["t_end"] > KEEP:
            del _reqs[i]


# letters and marks that Python calls printable and a browser draws as nothing
_BLANK = re.compile("[\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\uffa0\ufe00-\ufe0f\U000e0100-\U000e01ef]")


def spelled(text: str) -> str:
    """The text with every character a browser hides, or lets move other text, written as its code: what the card draws is
    what Allow runs. The one maker of card text; right-to-left letters are held in order by the page's own style."""
    return "".join(c if (c.isprintable() or c in "\n\t") and not _BLANK.match(c) else f"[U+{ord(c):04X}]" for c in text)


def _shown(tool_input) -> str:
    """Bash leads with its command, a file tool with its path, then every other field but a description in words
    (an Edit's old and new text, a Bash's sandbox or background flag), so Allow never approves a hidden field."""
    return spelled(_all_of(tool_input))


def _all_of(tool_input) -> str:
    if isinstance(tool_input, dict):
        lead = next((k for k in ("command", "file_path") if isinstance(tool_input.get(k), str)), None)
        if lead:
            rest = [f"{k}:\n{v}" if isinstance(v, str) else f"{k}: {json.dumps(v, ensure_ascii=False, default=str)}"
                    for k, v in tool_input.items() if k != lead and not (k == "description" and isinstance(v, str))]
            return "\n\n".join([tool_input[lead], *rest])
    return tool_input if isinstance(tool_input, str) else json.dumps(tool_input, ensure_ascii=False, default=str)


def add(row: dict, body: dict) -> str | None:
    """Store a request from the hook; row is the live tab it belongs to. None when the hook is already gone."""
    pid = body["hook_pid"]
    state, start = procs.look(pid)
    if procs.ended(state):
        return None
    text = _shown(body.get("tool_input"))
    cut = body.get("cut") is True or len(text) > MAX_INPUT  # the hook says so when it shortened anything itself
    desc = body["tool_input"].get("description") if isinstance(body.get("tool_input"), dict) else ""
    rid = str(uuid.uuid4())
    with _lock:
        now = _now()
        _sweep(now)
        if sum(r["state"] in ("open", "answered") for r in _reqs.values()) >= MAX_OPEN:
            raise Refused(429, "too many open permission requests")
        _reqs[rid] = {"id": rid, "session_id": row["session_id"], "pane": row["pane"], "tool": spelled(str(body["tool_name"])),
                      "desc": spelled(desc) if isinstance(desc, str) else "", "input": text[:MAX_INPUT] + ("\n[cut]" if len(text) > MAX_INPUT else ""),
                      "cut": cut, "pid": pid, "start": start, "state": "open", "answer": None, "t_end": None,
                      "came": _wall()}
    return rid


def waiting() -> set[str]:
    """The sessions with an open request."""
    with _lock:
        return {r["session_id"] for r in _reqs.values() if r["state"] == "open"}


def told(session_id: str, status: str, changed: float) -> None:
    """Claude Code's record of the tab: its status and since when (ms). Its open requests from before are answered once it
    stopped waiting, or waits anew. Two prompts at once are one wait, so there the first card stays until both are done."""
    with _lock:
        for r in _reqs.values():
            if r["session_id"] == session_id and r["state"] == "open" and changed > r["came"] + (LATE if status == "waiting" else 0):
                r["state"], r["t_end"] = "gone", _now()


def by_session() -> dict[str, list[dict]]:
    """What the page draws, for every tab at once: open, answered (sending) and delivered requests."""
    out: dict[str, list[dict]] = {}
    with _lock:
        _sweep(_now())
        for r in _reqs.values():
            if r["state"] in ("open", "answered", "delivered"):
                out.setdefault(r["session_id"], []).append(
                    {"id": r["id"], "tool": r["tool"], "desc": r["desc"], "input": r["input"][:SHOW],
                     "cut": r["cut"] or len(r["input"]) > SHOW, "state": r["state"], "answer": r["answer"]})
    return out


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


def settle(timeout: float = 2.0) -> None:
    """Before the program restarts: waits until every click has been read by its hook, or the time is up."""
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        with _lock:
            _sweep(_now())
            if not any(r["state"] == "answered" for r in _reqs.values()):
                return
        time.sleep(0.05)
