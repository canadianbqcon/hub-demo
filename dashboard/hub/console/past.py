"""Which saved conversations belong together, and the ones whose tab is gone.

A tab that starts with "Resume from `.handoff/<file>`" goes on from the conversation in the same folder where Claude last
named that file before then, one about the same job before any other. A job is a newest conversation plus those it was handed
from. look() reads the folders, only what changed since its last round, on the caller's thread; everything else answers from memory. Read only."""

from __future__ import annotations

import json
import mmap
import os
import re
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from console import transcript

RESUME = re.compile(r"resume from\W{1,4}(\.handoff/[\w.-]+\.md)", re.I)
JOB = re.compile(r"\.(?:handoff|pending)/[\w.-]+\.md")
HANDOFF = re.compile(rb"\.handoff/[\w.-]+\.md")
SETUP = re.compile(r"\s*/(clear|model|effort|fast|login)(\s|$)")  # sets the tab up, begins nothing
HEAD = 1024 * 1024  # bytes in which the first message must stand
TAIL = 1024 * 1024  # bytes read at the end of a file not seen before: a handoff is named near the end
SOON = 600  # seconds from naming a handoff to the new tab's start (380 at most in 439): a longer gap is looked at twice
WEEK = 7 * 86400  # seconds: a file untouched for longer before the new tab began is not searched whole
STEP = 1024 * 1024  # bytes searched at once in a whole file: one search holds up every other thread
REST = 0.002  # seconds after each file read: the first round reads them all, and live text waits its turn between them
WORDS = 60
TESTS = ("/tmp", "/private/tmp", str(Path.home() / ".cache"))  # Claude's own test tabs


@dataclass
class Conv:
    """What one file says. Only look() writes to it."""
    path: Path
    stat: tuple  # (inode, size, mtime) at the last read
    pos: int = 0  # after the last whole line read
    at: str = ""  # his first message; "" while nothing is said
    text: str = ""
    cwd: str | None = None
    auto: bool = False  # an automatic run, never a tab
    began: bool = False  # his first words are in, so whether it resumes is settled
    resumed: tuple | None = None  # (handoff file, when)
    end: str = ""
    named: dict = field(default_factory=dict)  # handoff file -> when Claude named it
    came: Path | None = None  # the one before it
    searched: bool = False  # the one whole-file look is spent


_files: dict[str, Conv] = {}  # by session id; swapped whole
_ready = False
_titles: Path | None = None  # the title hook's folder
_looking = threading.Lock()


def look(titles: Path | None = None) -> None:
    """One round over the folders. titles: the title hook's folder, kept for later rounds."""
    global _files, _ready, _titles
    with _looking:
        _titles = titles or _titles
        old, new = _files, {}
        for sid, path, stat in _listed():
            c = old.get(sid)
            if c is None or c.path != path or c.stat != stat:
                try:
                    c = _more(c, path, stat)
                except (OSError, ValueError, LookupError, TypeError, AttributeError):  # deleted since it was listed, or a form not known
                    continue
                time.sleep(REST)
            new[sid] = c
        _link(new)
        _files, _ready = new, True


def ready() -> bool:
    return _ready


def find(session_id) -> Path | None:
    c = _get(session_id)
    return c.path if c else None


def folder(session_id) -> str | None:
    """Where its tab ran."""
    c = _get(session_id)
    return c.cwd if c else None


def _shown(c) -> bool:
    return bool(c.at and not c.auto and not _test(c.cwd))


def kept(session_id) -> bool:
    """Whether the past list can show it once its tab is gone, and Open again has a folder to open it in."""
    c = _get(session_id)
    return bool(c and _shown(c) and c.cwd and c.path.is_file() and os.path.isdir(c.cwd))


def job(session_id) -> dict | None:
    """{name, parts} from this conversation back to the first; None while it is not known or nothing is said in it."""
    files = _files
    c = _get(session_id, files)
    if not c or not c.at:
        return None
    line = _line(c, files)
    parts = [{"session_id": x.path.stem, "n": len(line) - i, "name": _part_name(x), "file": x.resumed[0] if x.resumed else None,
              "at": x.at, "end": x.end} for i, x in enumerate(line)]
    return {"name": _job_name(c), "parts": parts}


def listing(live_ids) -> list[dict]:
    """One entry per job whose newest conversation no tab has open, newest first."""
    files = _files
    tabs = [c for c in files.values() if _shown(c)]
    older = {c.came for c in tabs}
    gone = [c for c in tabs if c.path not in older and c.path.stem not in live_ids]
    return [{"session_id": c.path.stem, "name": _job_name(c), "end": c.end, "parts": len(_line(c, files))}
            for c in sorted(gone, key=lambda c: c.end, reverse=True)]


def his() -> dict[str, Path]:
    """Every conversation he had in a tab, newest first."""
    return {c.path.stem: c.path for c in sorted(filter(_shown, _files.values()), key=lambda c: c.end, reverse=True)}


def jobs() -> list[dict]:
    """Every job, open or not, the one that ended last first. ids: its conversations; a part shared by several jobs stands
    in the first of them only, though parts counts it in each."""
    files, out, taken = _files, [], set()
    tabs = [c for c in files.values() if _shown(c)]
    older = {c.came for c in tabs}
    for c in sorted((c for c in tabs if c.path not in older), key=lambda c: (c.end, c.path.stem), reverse=True):
        line = _line(c, files)
        ids = [x.path.stem for x in line if x.path.stem not in taken and _shown(x)]
        taken.update(ids)
        out.append({"session_id": c.path.stem, "name": _job_name(c), "end": c.end, "parts": len(line), "ids": ids})
    return out


def _get(session_id, files=None) -> Conv | None:
    return (_files if files is None else files).get(session_id) if isinstance(session_id, str) else None


def _line(c: Conv, files) -> list[Conv]:
    line = []
    while c and c not in line:
        line.append(c)
        c = files.get(c.came.stem) if c.came else None
    return line


def _test(cwd) -> bool:
    return isinstance(cwd, str) and any(cwd == t or cwd.startswith(t + "/") for t in TESTS)


# names

def _title(c: Conv) -> tuple[str, str]:
    try:
        d = json.loads((_titles / f"{c.path.stem}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return "", ""
    got = (d.get("subject"), d.get("title")) if isinstance(d, dict) else ("", "")
    return tuple(x.strip() if isinstance(x, str) else "" for x in got)


def _handoff_name(file: str) -> str:
    """".handoff/2026-12-22-hub-sessions-18.md" -> "Hub sessions"."""
    s = _slug(file).replace("-", " ").strip()
    return s[:1].upper() + s[1:]


def _slug(file: str) -> str:
    """".handoff/2026-12-22-hub-sessions-18.md" -> "hub-sessions"."""
    s = re.sub(r"^\d{4}-\d\d-\d\d-(\d{6}-)?", "", file.rsplit("/", 1)[-1].removesuffix(".md"))
    return re.sub(r"-(leg-?)?\d+$", "", s) or s


def _words(c: Conv) -> str:
    s = " ".join(c.text.split())
    return s if len(s) <= WORDS else s[:WORDS - 1].rsplit(" ", 1)[0] + "…"


def _job_name(c: Conv) -> str:
    return _handoff_name(c.resumed[0]) if c.resumed else ", ".join(filter(None, _title(c))) or _words(c)


def _part_name(c: Conv) -> str:
    return _title(c)[1] or (_handoff_name(c.resumed[0]) if c.resumed else _words(c))


# reading

def _listed():
    """(session id, path, stat) of every saved conversation."""
    try:
        folders = list(os.scandir(transcript.PROJECTS))
    except OSError:
        return
    for d in folders:
        try:
            if not d.is_dir():
                continue
            with os.scandir(d.path) as inner:
                for e in inner:
                    sid, ext = os.path.splitext(e.name)
                    if ext == ".jsonl" and transcript.UUID.fullmatch(sid):
                        try:
                            st = e.stat()
                        except OSError:  # deleted since, or a link to nothing: the others in the folder still count
                            continue
                        yield sid, Path(e.path), (st.st_ino, st.st_size, st.st_mtime_ns)
        except OSError:
            continue


def _read(path: Path, start: int, end: int) -> bytes:
    with open(path, "rb") as f:
        f.seek(start)
        return f.read(end - start)


def _more(c: Conv | None, path: Path, stat: tuple) -> Conv:
    """The conversation with what its file gained since the last round; a file not seen before gives its two ends."""
    size = stat[1]
    if c is None or c.path != path or c.stat[0] != stat[0] or size < c.pos:
        c, start = Conv(path, stat), max(0, size - TAIL)
        if start:
            with open(path, "rb") as f:  # and the line it ends in: a first message with pictures can be longer than the head
                _begin(c, f.read(HEAD) + f.readline(), 0)
            c.began = True  # past the head it is settled either way
    else:
        c, start = Conv(**{**c.__dict__, "stat": stat}), c.pos
    data = _read(path, start, size)
    last = data.rfind(b"\n") + 1
    if not last:
        c.pos, c.end = start, c.end or _mtime(stat)
        return c
    first = data.find(b"\n") + 1 if start and start != c.pos else 0  # the tail starts inside a line
    c.pos = start + last
    if not c.began:
        _begin(c, data[first:last], start + first)
    _names(c, data[first:last])
    c.end = _ended(data[first:last]) or c.end or _mtime(stat)
    return c


def _begin(c: Conv, data: bytes, off: int) -> None:
    """His first message: what it says, where it ran, and whether it goes on from a handoff."""
    for line in data.split(b"\n"):
        if b'"user"' not in line and b'"queued_command"' not in line:
            continue
        for e in transcript._entry(line, off):
            if e["k"] != "you" or SETUP.match(e["text"]):
                continue
            if not c.at:
                d = json.loads(line)
                c.at, c.text = e["at"] or "", e["text"]
                c.cwd = d["cwd"] if isinstance(d.get("cwd"), str) else None
                c.auto = d.get("entrypoint") == "sdk-cli"
            if e["slash"]:
                continue
            found = RESUME.search(e["text"][:400])
            c.resumed = (found[1], e["at"]) if found and e["at"] else None
            c.began = True
            return


def _names(c: Conv, data: bytes) -> None:
    i = 0
    while (i := data.find(b".handoff/", i)) >= 0:
        a, b = data.rfind(b"\n", 0, i) + 1, data.find(b"\n", i)
        line, i = data[a:b], b
        when = _said_by_claude(line)
        if when:
            for name in set(HANDOFF.findall(line)):
                c.named.setdefault(name.decode(), []).append(when)


def _said_by_claude(line: bytes) -> str:
    """When, for a line of Claude's; "" for any other."""
    if b'"assistant"' not in line:
        return ""
    try:
        d = json.loads(line)
    except ValueError:
        return ""
    when = d.get("timestamp") if isinstance(d, dict) and d.get("type") == "assistant" else None
    return when if isinstance(when, str) else ""


def _ended(data: bytes) -> str:
    end = len(data) - 1
    while end > 0:
        a = data.rfind(b"\n", 0, end) + 1
        try:
            d = json.loads(data[a:end])
            if isinstance(d, dict) and isinstance(d.get("timestamp"), str):
                return d["timestamp"]
        except ValueError:
            pass
        end = a - 1
    return ""


def _mtime(stat: tuple) -> str:
    return datetime.fromtimestamp(stat[2] / 1e9, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


# links

def _about(c: Conv, slug: str) -> bool:
    """Whether his first message set it to work on that job."""
    return any(_slug(f) == slug for f in JOB.findall(c.text[:400]))


def _link(files: dict[str, Conv]) -> None:
    """Finds the one before each that resumes and has none yet. A miss is looked for again every round, whole files once."""
    folders: dict[Path, list[Conv]] = {}
    for c in files.values():
        folders.setdefault(c.path.parent, []).append(c)
    for c in files.values():
        if not c.resumed or c.came:
            continue
        name, start = c.resumed
        others = [o for o in folders[c.path.parent] if o is not c]
        own = _slug(name)
        def rank(b):  # a tab of another job may have looked at the handoff last, or opened this one
            return bool(b[0]) and _about(b[1], own), b[0]
        best = max(((max((t for t in o.named.get(name, ()) if t < start), default=""), o) for o in others),
                   key=rank, default=("", None))
        began = transcript._stamp(start)
        late, sure = began - transcript._stamp(best[0]) > SOON, rank(best)[0]
        if not c.searched and (late or not sure):
            c.searched = True
            for o in others:
                if (late and not sure or _about(o, own)) and o.stat[1] > TAIL and o.at < start and o.stat[2] / 1e9 >= began - WEEK:
                    try:
                        best = max(best, (_named(o.path, name.encode(), start), o), key=rank)
                    except OSError:
                        continue
        if best[0]:
            c.came = best[1].path


def _named(path: Path, name: bytes, before: str) -> str:
    """When Claude last named the file in this conversation, before that time; "" for never. Reads the whole file."""
    with open(path, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as m:
        i = len(m)
        while i > 0:
            low = max(0, i - STEP)
            hit = m.rfind(name, low, i)
            if hit < 0:
                i = low and low + len(name) - 1  # the name may stand across the edge
                continue
            end = m.find(b"\n", hit)
            i = m.rfind(b"\n", 0, hit) + 1
            when = _said_by_claude(m[i:end if end >= 0 else len(m)])
            if when and when < before:
                return when
    return ""
