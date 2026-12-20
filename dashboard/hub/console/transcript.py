"""Reads a Claude tab's conversation file (~/.claude/projects/*/<session>.jsonl) into cards.

Bytes only: lines are split on b"\n" and each complete line is decoded whole by json.loads,
so a UTF-8 character cut by a block edge is never decoded half. first() reads backwards from
the end in 256 KB blocks until it has the newest 200 cards, has read 2 MB, or reaches the
start. since() reads forward from a cursor (byte after the last complete line, plus the
inode); a partial last line is left for the next call.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

PROJECTS = Path.home() / ".claude" / "projects"  # tests point this at tmp_path
BLOCK = 256 * 1024
MAX_BYTES = 2 * 1024 * 1024
MAX_CARDS = 200
LINE_MAX = 1024 * 1024  # first(): a longer line (a screenshot result, up to 6.2 MB seen) is read whole, off budget
HUGE = 64 * 1024 * 1024  # ponytail: past this a line is one grey card, not decoded; raise it if one ever shows
BIG_NOTE = "An entry too large to show is in the terminal"
RESULT_CAP = 4096
CUT_NOTE = "\n... full output is in the terminal"
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
SKIP = ("<system-reminder>", "<task-notification>", "<command-message>", "<local-command-",
        "Stop hook feedback")  # user-role text that is not his (seen in live transcripts 2026-12-20)


def find(session_id: str, live_ids) -> Path | None:
    """The session's file, only for an id that is a live tab's and a UUID; found by listing, never a glob."""
    if not isinstance(session_id, str) or not UUID.fullmatch(session_id) or session_id not in live_ids:
        return None
    want = session_id + ".jsonl"
    try:
        with os.scandir(PROJECTS) as top:
            for d in top:
                if not d.is_dir():
                    continue
                try:
                    with os.scandir(d.path) as inner:
                        if any(e.name == want for e in inner):
                            return Path(d.path) / want
                except OSError:
                    continue
    except OSError:
        pass
    return None


def _read_at(f, pos: int, n: int) -> bytes:
    f.seek(pos)
    return f.read(n)


def _ev(k, off, at=None, **kw):
    return {"k": k, "at": at, "text": "", "imgs": 0, "id": None, "tool": None, "desc": None,
            "out": None, "err": False, "off": off, **kw}


def _other(off, at, why):
    return _ev("other", off, at, text=why)


COMMAND = re.compile(r"\s*(?:<command-message>.*?</command-message>\s*)?<command-name>(.*?)</command-name>"
                     r"(?:\s*<command-message>.*?</command-message>)?\s*(?:<command-args>(.*?)</command-args>)?\s*\Z", re.S)


INTERRUPTED = re.compile(r"\s*\[Request interrupted by user[^\]]*\]\s*\Z")  # Claude Code's own line on Esc or Stop


def _skipped(text: str) -> bool:
    return text.lstrip().startswith(SKIP)


def _typed(text: str) -> str:
    """A slash command he typed is recorded as <command-name> markup: shown as he typed it (/clear, /relay start x)."""
    m = COMMAND.match(text)
    if not m:
        return text
    name = m.group(1).strip()
    return ((name if name.startswith("/") else "/" + name) + " " + (m.group(2) or "").strip()).strip()


def _result_text(c) -> str:
    if isinstance(c, list):
        c = "\n".join(p.get("text", "") if isinstance(p, dict) and p.get("type") == "text"
                      else "[image]" if isinstance(p, dict) and p.get("type") == "image" else ""
                      for p in c)
    elif not isinstance(c, str):
        c = "" if c is None else str(c)
    raw = c.encode("utf-8")
    if len(raw) > RESULT_CAP:
        c = raw[:RESULT_CAP].decode("utf-8", "ignore") + CUT_NOTE
    return c


def _entry(line: bytes, off: int) -> list[dict]:
    try:
        d = json.loads(line)
    except ValueError:
        return [_other(off, None, "unreadable line")]
    if not isinstance(d, dict):
        return [_other(off, None, "unreadable line")]
    kind, at = d.get("type"), d.get("timestamp")
    if kind == "attachment":
        return _queued(d.get("attachment"), off, at)
    if kind not in ("user", "assistant"):
        return []  # bookkeeping kinds (summary, file-history-snapshot, ...) are not conversation
    if kind == "user" and d.get("isMeta"):
        return []  # text Claude Code injects as the user (a loaded skill's body), not his message
    if kind == "user" and d.get("isCompactSummary"):
        return [_other(off, at, "Conversation compacted")]  # the summary /compact writes as a user entry, not his
    msg = d.get("message")
    content = msg.get("content") if isinstance(msg, dict) else None
    if isinstance(content, str):
        content = [{"type": "text", "text": content}]
    if not isinstance(content, list):
        return [_other(off, at, f"{kind}: entry shape not known")]
    out, texts, imgs = [], [], 0
    for p in content:
        t = p.get("type") if isinstance(p, dict) else None
        if kind == "user" and t == "text" and isinstance(p.get("text"), str) and INTERRUPTED.match(p["text"]):
            out.append(_other(off, at, "Stopped by you"))
        elif kind == "user" and t == "text" and isinstance(p.get("text"), str):
            typed = _typed(p["text"])
            if not _skipped(typed) and typed.strip():
                texts.append(typed)
        elif kind == "user" and t == "image":
            imgs += 1
        elif kind == "user" and t == "tool_result":
            out.append(_ev("result", off, at, id=p.get("tool_use_id"), out=_result_text(p.get("content")),
                           err=bool(p.get("is_error"))))
        elif kind == "assistant" and t == "text" and isinstance(p.get("text"), str):
            if p["text"].strip():
                out.append(_ev("claude", off, at, text=p["text"]))
        elif kind == "assistant" and t == "tool_use":
            inp = p.get("input")
            desc = inp.get("description") if isinstance(inp, dict) else None
            if not isinstance(desc, str) or not desc:
                desc = json.dumps(inp, ensure_ascii=False)[:80]
            out.append(_ev("step", off, at, id=p.get("id"), tool=p.get("name"), desc=desc))
        elif kind == "assistant" and t == "thinking":
            continue
        else:
            out.append(_other(off, at, f"{kind}: {t} part not known"))
    if texts or imgs:
        out.append(_ev("you", off, at, text="\n".join(texts), imgs=imgs))
    return out


def _queued(a, off, at) -> list[dict]:
    """A message sent while the tab was working: Claude Code records it as a queued_command attachment, not a
    user entry (seen live 2026-12-20). Only a human prompt; task notifications queue the same way."""
    if not isinstance(a, dict) or a.get("type") != "queued_command" or a.get("commandMode", "prompt") != "prompt":
        return []
    origin = a.get("origin")
    if isinstance(origin, dict) and origin.get("kind") != "human":
        return []
    p = a.get("prompt")
    parts = [{"type": "text", "text": p}] if isinstance(p, str) else p if isinstance(p, list) else []
    texts = [t for t in (_typed(x["text"]) for x in parts if isinstance(x, dict) and x.get("type") == "text"
                         and isinstance(x.get("text"), str)) if t.strip() and not _skipped(t)]
    imgs = sum(1 for x in parts if isinstance(x, dict) and x.get("type") == "image")
    return [_ev("you", off, at or a.get("timestamp"), text="\n".join(texts), imgs=imgs)] if texts or imgs else []


def _line_start(f, pos: int) -> int:
    """Offset where the line holding byte pos-1 starts, found by scanning back without keeping the bytes."""
    while pos > 0:
        n = min(BLOCK, pos)
        i = _read_at(f, pos - n, n).rfind(b"\n")
        if i >= 0:
            return pos - n + i + 1
        pos -= n
    return 0


def _cards(events) -> int:
    return sum(1 for e in events if e["k"] != "result")


def _first(f) -> dict:
    st = os.fstat(f.fileno())
    pos = st.st_size
    buf, cut, read, chunks, cards = b"", None, 0, [], 0
    while pos > 0 and read < MAX_BYTES and cards < MAX_CARDS:
        n = min(BLOCK, pos, MAX_BYTES - read)
        pos -= n
        read += n
        buf = _read_at(f, pos, n) + buf
        if cut is None:  # the unterminated tail (a partial last line) is not part of this read
            i = buf.rfind(b"\n")
            if i < 0:
                continue
            cut, buf = pos + i + 1, buf[:i + 1]
        lines = buf.split(b"\n")
        offs, o = [], pos
        for ln in lines:
            offs.append(o)
            o += len(ln) + 1
        lo = 1 if pos > 0 else 0  # the first piece may be the end of a line that started earlier
        for ln, off in zip(reversed(lines[lo:]), reversed(offs[lo:])):
            if ln.strip():
                evs = _entry(ln, off)
                chunks.append(evs)
                cards += _cards(evs)
        buf = lines[0] if pos > 0 else b""
        if len(buf) > LINE_MAX:  # an oversize line: read it whole from its start; its bytes do not spend the budget
            read -= len(buf)
            end = pos + len(buf)
            pos = _line_start(f, pos)
            evs = _entry(_read_at(f, pos, end - pos), pos) if end - pos <= HUGE else [_other(pos, None, BIG_NOTE)]
            chunks.append(evs)
            cards += _cards(evs)
            buf = b""
    if cut is None:  # no newline in what was read: nothing complete yet
        cut = 0 if pos == 0 else pos  # ponytail: a 2 MB unterminated tail puts the cursor mid-line, rare
    events = [e for evs in reversed(chunks) for e in evs]
    trimmed = cards > MAX_CARDS
    if trimmed:
        seen = 0
        for i in range(len(events) - 1, -1, -1):
            seen += events[i]["k"] != "result"
            if seen == MAX_CARDS:
                events = events[i:]
                break
    return {"events": events, "cursor": {"pos": cut, "ino": st.st_ino}, "truncated": pos > 0 or trimmed}


def first(path) -> dict:
    with open(path, "rb") as f:
        return _first(f)


def since(path, cursor) -> dict:
    with open(path, "rb") as f:
        st = os.fstat(f.fileno())
        pos = cursor.get("pos", 0)
        # a different inode, a shorter file, or a gap too big to read forward starts a fresh read
        if st.st_ino != cursor.get("ino") or st.st_size < pos or st.st_size - pos > MAX_BYTES:
            return {**_first(f), "reset": True}
        data = _read_at(f, pos, st.st_size - pos)
    i = data.rfind(b"\n")
    events, o = [], pos
    for ln in data[:i + 1].split(b"\n") if i >= 0 else []:
        if ln.strip():
            events += _entry(ln, o)
        o += len(ln) + 1
    return {"events": events, "cursor": {"pos": pos + i + 1, "ino": st.st_ino}, "truncated": False,
            "reset": False}
