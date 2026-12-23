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
from datetime import datetime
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
CMD = 200  # characters of a step's command kept, to know its process by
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


_SLASH = re.compile(r"\s*/[A-Za-z0-9_:-]+(\s|$)")  # a command, not a path


def is_command(text: str) -> bool:
    return bool(_SLASH.match(text))


def _you(off, at, texts, imgs, **up) -> dict:
    """His message. slash: only a command, which by itself neither begins a conversation nor answers anything.
    up: the entry it hangs on, for undone()."""
    return _ev("you", off, at, text="\n".join(texts), imgs=imgs, slash=not imgs and all(map(is_command, texts)), **up)


STOPPED = "Stopped by you"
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
    return [{**e, "key": f"{off}.{i}"} for i, e in enumerate(_parts(line, off))]


def _parts(line: bytes, off: int) -> list[dict]:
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
            out.append(_other(off, at, STOPPED))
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
            cmd = inp.get("command") if isinstance(inp, dict) else None
            out.append(_ev("step", off, at, id=p.get("id"), tool=p.get("name"), desc=desc,
                           cmd=cmd.strip()[:CMD] if isinstance(cmd, str) else None))
        elif kind == "assistant" and t == "thinking":
            continue
        else:
            out.append(_other(off, at, f"{kind}: {t} part not known"))
    if texts or imgs:
        out.append(_you(off, at, texts, imgs, up=d.get("parentUuid")))
    return out


_UP = re.compile(rb'\{"parentUuid":\s*(?:null|"([0-9a-f-]{36})"),(?!\s*"isSidechain":\s*true)')


def _hangs(line: bytes, off: int) -> list[tuple]:
    """[(offset, the entry this line hangs on)] for a line of the conversation itself, shown or not."""
    m = _UP.match(line)
    return [(off, m[1].decode() if m[1] else None)] if m else []


def said_after(events, i: int) -> bool:
    """Whether Claude did anything between message i and his next one."""
    for e in events[i + 1:]:
        if e["k"] in ("claude", "step"):
            return True
        if e["k"] == "you":
            break
    return False


def undone(events, hangs) -> list[dict]:
    """Without the messages Claude Code put back into the terminal's box: a turn that ends before Claude's first words
    is taken back, and the next entry hangs where that message did."""
    last = {up: off for off, up in hangs}
    gone = {i for i, e in enumerate(events) if e["k"] == "you" and "up" in e and last.get(e["up"], -1) > e["off"] and not said_after(events, i)}
    return [e for i, e in enumerate(events) if i not in gone] if gone else events


def _queued(a, off, at) -> list[dict]:
    """A message sent while the tab was working: Claude Code records it as a queued_command attachment, not a
    user entry (seen live 2026-12-20). His own, typed or sent for him by an add-on; task notifications and other
    sessions' messages queue the same way."""
    if not isinstance(a, dict) or a.get("type") != "queued_command" or a.get("commandMode", "prompt") != "prompt":
        return []
    origin = a.get("origin")
    if isinstance(origin, dict) and origin.get("kind") != "human" and not (origin.get("kind") == "plugin" and origin.get("asUser") is True):
        return []
    p = a.get("prompt")
    parts = [{"type": "text", "text": p}] if isinstance(p, str) else p if isinstance(p, list) else []
    texts = [t for t in (_typed(x["text"]) for x in parts if isinstance(x, dict) and x.get("type") == "text"
                         and isinstance(x.get("text"), str)) if t.strip() and not _skipped(t)]
    imgs = sum(1 for x in parts if isinstance(x, dict) and x.get("type") == "image")
    return [_you(off, at or a.get("timestamp"), texts, imgs)] if texts or imgs else []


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


def trim(events) -> list[dict]:
    """The newest MAX_CARDS cards, with the results that follow the first of them; the same list when it already fits."""
    seen = 0
    for i in range(len(events) - 1, -1, -1):
        seen += events[i]["k"] != "result"
        if seen == MAX_CARDS:
            return events[i:] if _cards(events[:i]) else events
    return events


def _first(f) -> dict:
    st = os.fstat(f.fileno())
    pos = st.st_size
    buf, cut, read, chunks, cards, hangs = b"", None, 0, [], 0, []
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
                hangs += _hangs(ln, off)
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
    events = undone([e for evs in reversed(chunks) for e in evs], reversed(hangs))
    trimmed = cards > MAX_CARDS
    return {"events": trim(events), "cursor": {"pos": cut, "ino": st.st_ino}, "truncated": pos > 0 or trimmed, "hangs": []}


def first(path) -> dict:
    with open(path, "rb") as f:
        return _first(f)


def since(path, cursor) -> dict:
    with open(path, "rb") as f:
        st = os.fstat(f.fileno())
        pos = cursor.get("pos", 0)
        # a different inode, a shorter file, or a gap too big to read forward starts a fresh read
        if st.st_ino != cursor.get("ino") or st.st_size < pos or st.st_size - pos > MAX_BYTES:
            return {**_first(f), "reset": True, "settings": {}}
        data = _read_at(f, pos, st.st_size - pos)
    i = data.rfind(b"\n")
    events, o, said, hangs = [], pos, {}, []
    for ln in data[:i + 1].split(b"\n") if i >= 0 else []:
        if ln.strip():
            events += _entry(ln, o)
            hangs += _hangs(ln, o)
            said.update(_setting(ln))
        o += len(ln) + 1
    return {"events": events, "cursor": {"pos": pos + i + 1, "ino": st.st_ino}, "truncated": False,
            "reset": False, "settings": said, "hangs": hangs}


# The model and effort a tab runs on. Every main-thread assistant line carries both; a finished /model or /effort
# also writes a "Set ..." line (user string, or system local_command). A switch made while a turn runs writes nothing.
MODELS = ("haiku", "sonnet", "opus", "fable")
EFFORTS = ("low", "medium", "high", "xhigh", "max")
_SET_MODEL = re.compile(r"\s*<local-command-stdout>\s*Set model to ([^\n]{1,60})")
_SET_EFFORT = re.compile(r"\s*<local-command-stdout>\s*Set effort level to (\w+)")
_HINTS = (b'"assistant"', b"Set model to", b"Set effort level to")  # cheap test before a line is decoded


def family(name) -> str | None:
    """'claude-opus-5-6[1m]' or '`Opus 5.6` and saved ...' -> 'opus'; None for a name of no known family."""
    m = re.search("|".join(MODELS), name.lower()) if isinstance(name, str) else None
    return m.group(0) if m else None


def _stamp(at) -> float:
    try:
        return datetime.fromisoformat(at).timestamp()
    except (TypeError, ValueError):
        return 0.0


def _setting(line: bytes) -> dict:
    """{'model': (value, time)} and/or {'effort': ...} said by one line; {} when it says neither."""
    if not any(h in line for h in _HINTS):
        return {}
    try:
        d = json.loads(line)
    except ValueError:
        return {}
    if not isinstance(d, dict) or d.get("isSidechain"):
        return {}
    msg = d["message"] if isinstance(d.get("message"), dict) else {}
    got = {}
    if d.get("type") == "assistant":
        got["model"] = family(msg.get("model"))  # "<synthetic>" lines name no model, and their effort is not one either
        got["effort"] = d.get("effort") if got["model"] else None
    elif d.get("type") == "user" or (d.get("type") == "system" and d.get("subtype") == "local_command"):
        text = msg.get("content") if d["type"] == "user" else d.get("content")
        if isinstance(text, str):
            m, e = _SET_MODEL.match(text), _SET_EFFORT.match(text)
            got = {"model": family(m.group(1)) if m else None, "effort": e.group(1) if e else None}
    at = _stamp(d.get("timestamp"))
    return {k: (v, at) for k, v in got.items() if v in (MODELS if k == "model" else EFFORTS)}


def settings(path) -> dict:
    """{'model': (value, time), 'effort': (value, time)}, each the newest the file's last 2 MB says; a missing key = not said."""
    got = {}
    with open(path, "rb") as f:
        size = os.fstat(f.fileno()).st_size
        for span in (BLOCK, MAX_BYTES):  # the last lines nearly always hold both
            start = max(0, size - span)
            lines = _read_at(f, start, size - start).split(b"\n")
            got = {}
            for ln in reversed(lines[1:] if start else lines):
                for k, v in _setting(ln).items():
                    got.setdefault(k, v)
                if len(got) == 2:
                    return got
            if not start:
                break
    return got


def cleared_from(path) -> str | None:
    """The session a cleared tab's new file was cleared from, else None."""
    with open(path, "rb") as f:
        for ln in _read_at(f, 0, BLOCK).split(b"\n"):
            if b'"derived-from"' not in ln:
                continue
            try:
                d = json.loads(ln)
                src = d["sessions"][0] if d.get("type") == "derived-from" else {}
                if src.get("via") == "clear" and isinstance(src.get("id"), str):
                    return src["id"]
            except (ValueError, LookupError, TypeError, AttributeError):
                continue
    return None
