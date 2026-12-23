"""The conversation a tab was handed from: a new tab starts with "Resume from `.handoff/<file>`", and the tab that named
that file last before then is the one it goes on from. Read only; the page shows its messages above the new tab's own."""

from __future__ import annotations

import json
import mmap
import re
from pathlib import Path

from console import transcript

RESUME = re.compile(r"resume from\W{1,4}(\.handoff/[\w.-]+\.md)", re.I)
HEAD = 1024 * 1024  # bytes in which the first message must stand
WEEK = 7 * 86400  # seconds: a file untouched for longer before the new tab began is not opened
# By the new conversation's file. Only what can never change is kept: "nothing yet" and "not found" are looked for again.
_known: dict[Path, tuple[str, str] | None] = {}
_came: dict[Path, Path] = {}


def handoff(path: Path) -> tuple[str, str] | None:
    """(the handoff file its first message resumes from, when it was sent), else None."""
    if path not in _known:
        first = _first_message(path)
        if first is None:
            return None  # nothing said yet: asked again
        found = RESUME.search(first["text"][:400])
        _known[path] = (found[1], first["at"]) if found and first["at"] else None
    return _known[path]


def early(path: Path) -> bool:
    """Nothing said in it yet that tells whether it goes on from another."""
    handoff(path)
    return path not in _known


def _first_message(path: Path) -> dict | None:
    try:
        with open(path, "rb") as f:
            off = 0
            for line in f:
                for e in transcript._entry(line, off):
                    if e["k"] == "you" and not e["slash"]:
                        return e
                off += len(line)
                if off > HEAD:
                    break
    except OSError:
        pass
    return None


def previous(path: Path) -> Path | None:
    """The file of the conversation this one goes on from. The first look takes about half a second."""
    resumed = handoff(path)
    if not resumed:
        return None
    if path not in _came:
        name, start = resumed
        since, best = transcript._stamp(start) - WEEK, ("", None)
        for other in path.parent.glob("*.jsonl"):
            try:
                if other != path and other.stat().st_mtime >= since:
                    best = max(best, (_named(other, name.encode(), start), other), key=lambda b: b[0])
            except OSError:
                continue
        if not best[0]:
            return None
        _came[path] = best[1]
    return _came[path]


def mine(path: Path, until: int) -> list[dict]:
    """What he typed in the lines before that offset, for a conversation whose start is not in the cards."""
    out, off = [], 0
    with open(path, "rb") as f:
        for line in f:
            if off >= until:
                break
            # cheap test before a line is decoded: most of the file is tool results; quotes inside a text are escaped
            if (b'"user"' in line and b'"tool_result"' not in line) or b'"queued_command"' in line:
                out += [e for e in transcript._entry(line, off) if e["k"] == "you"]
            off += len(line)
    return out


def _named(path: Path, name: bytes, before: str) -> str:
    """When Claude last named the file in this conversation, before that time; "" for never."""
    with open(path, "rb") as f:
        try:
            m = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
        except ValueError:  # an empty file
            return ""
        with m:
            i = len(m)
            while (i := m.rfind(name, 0, i)) >= 0:
                end = m.find(b"\n", i)
                i = m.rfind(b"\n", 0, i) + 1
                try:
                    d = json.loads(m[i:end if end >= 0 else len(m)])
                except ValueError:
                    continue
                if isinstance(d, dict) and d.get("type") == "assistant" and "" < str(d.get("timestamp") or "") < before:
                    return d["timestamp"]
    return ""
