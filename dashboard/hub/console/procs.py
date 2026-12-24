"""What the process list says: whether a process still runs, and the commands a Claude tab is running.

Linux reads /proc, the Mac asks ps and lsof. A reading that fails is None, "not known", and never "gone":
a slow ps must not clear a permission card or a tab.
"""

from __future__ import annotations

import os
import re
import shlex
import subprocess
import sys
import time
from functools import lru_cache
from pathlib import Path

PROC = Path("/proc")
MAC = sys.platform == "darwin"
RUN = subprocess.run  # tests replace it
LIMIT = 2  # seconds for one ps or lsof
TAIL = 4096  # bytes of output kept
SHELLS = ("bash", "zsh", "sh")
LSTART = "%a %b %d %H:%M:%S %Y"  # ps -o lstart in the C locale
_OUTPUT = re.compile(r"/tasks/[^/]+\.output$")
_EVAL = re.compile(r"(?:^|&& )eval (?=['\"])")
_PS = re.compile(r"\s*(\d+)\s+(\d+)\s+(\S+)\s+(\w{3} \w{3} +\d+ [\d:]{8} \d{4})\s+(.*)")


def _tool(*args: str) -> tuple[int, str] | None:
    """(exit code, output), or None when it failed to run, took too long or only complained."""
    try:
        r = RUN(list(args), capture_output=True, text=True, errors="replace", timeout=LIMIT, env={**os.environ, "LC_ALL": "C"})
    except (OSError, subprocess.TimeoutExpired):
        return None
    return None if r.returncode and r.stderr and not r.stdout else (r.returncode, r.stdout)


def look(pid: int) -> tuple[str | None, str | None]:
    """(state letter, start time); ("gone", None) with no such process, (None, None) when not known."""
    if MAC:
        got = _tool("ps", "-p", str(pid), "-o", "stat=,lstart=")
        if got is None:
            return None, None
        if got[0] and not got[1].strip():
            return "gone", None
        state, _, start = got[1].strip().partition(" ")
        try:
            time.strptime(start.strip(), LSTART)
        except ValueError:
            return None, None
        return state[:1], start.strip()
    try:
        rest = (PROC / str(pid) / "stat").read_text(errors="replace").rsplit(")", 1)[1].split()
        return rest[0], rest[19]
    except (FileNotFoundError, ProcessLookupError):
        return "gone", None
    except (OSError, IndexError):
        return None, None


def running(text: str, pane: str) -> bool | None:
    """Whether a process of this herdr pane has this in its command line; None when not known. The Mac's ps does not show
    which pane a process belongs to, so there any process counts."""
    got = _tool("ps", "axeww", "-o", "args=")  # e: the environment behind the command line
    if got is None or not got[1]:
        return None
    return any(text in line and (MAC or f"HERDR_PANE_ID={pane}" in line.split()) for line in got[1].splitlines())


def ended(st: str | None) -> bool:
    return st in ("gone", "Z", "X")


def commands(pid: int, unread: bool = False) -> list[dict] | None:
    """The shells a Claude process runs whose output goes to a tasks/*.output file, oldest first:
    {pid, since (epoch ms), command, out (its last 4 KB)}. None when not known.
    unread: also those whose output cannot be read."""
    rows = _mac_shells(pid) if MAC else _linux_shells(pid)
    if rows is None:
        return None
    out = []
    for child, began, since, path in rows:
        text = _tail(path)
        if text is not None or unread:
            out.append({"pid": child, "since": since, "command": _command(child, began), "out": text or ""})
    return sorted(out, key=lambda c: c["since"])


def _linux_shells(pid):
    kids = []
    try:
        for f in (PROC / str(pid) / "task").glob("*/children"):  # a child hangs under the thread that started it
            try:
                kids += [int(k) for k in f.read_text().split()]
            except OSError:
                continue
    except OSError:
        return None
    rows = []
    for k in kids:
        d = PROC / str(k)
        try:
            path = os.readlink(d / "fd" / "1")
            if (d / "comm").read_text().strip() not in SHELLS or not _OUTPUT.search(path):
                continue
        except OSError:  # ended meanwhile, or not ours
            continue
        st, began = look(k)
        if began and not ended(st):
            rows.append((k, began, _began(k, began), path))
    return rows


@lru_cache(maxsize=512)
def _began(pid: int, ticks: str) -> int:
    """Epoch ms, worked out once per process so the time on the page never shifts between two looks."""
    up = float((PROC / "uptime").read_text().split()[0])
    return round((time.time() - up + int(ticks) / os.sysconf("SC_CLK_TCK")) * 1000)


def _mac_shells(pid):
    got = _tool("ps", "-A", "-o", "pid=,ppid=,stat=,lstart=,comm=")
    if got is None:
        return None
    kids = {}
    for m in map(_PS.match, got[1].splitlines()):
        if m and int(m[2]) == pid and not ended(m[3][:1]) and m[5].strip().rsplit("/", 1)[-1].lstrip("-") in SHELLS:
            kids[int(m[1])] = m[4]
    if not kids:
        return []
    got = _tool("lsof", "-n", "-P", "-a", "-d", "1", "-p", ",".join(map(str, kids)), "-F", "n")
    if got is None:
        return None
    rows, at = [], None
    for line in got[1].splitlines():
        if line[:1] == "p":
            at = int(line[1:])
        elif line[:1] == "n" and at in kids and _OUTPUT.search(line):
            rows.append((at, kids[at], int(time.mktime(time.strptime(kids[at], LSTART)) * 1000), line[1:]))
    return rows


@lru_cache(maxsize=512)
def _command(pid: int, began: str) -> str:
    """What Claude was asked to run. Its shell gets a long line with the command quoted after `eval`."""
    if MAC:
        got = _tool("ps", "-ww", "-p", str(pid), "-o", "command=")
        line = got[1].rstrip("\n") if got else ""
    else:
        try:
            env = (PROC / str(pid) / "environ").read_bytes().split(b"\0")
            said = next((e for e in env if e.startswith(b"__CLAUDE_CC_COMMAND_TEXT=")), None)
            if said:
                return said.split(b"=", 1)[1].decode(errors="replace")
            argv = (PROC / str(pid) / "cmdline").read_bytes().rstrip(b"\0").split(b"\0")
        except OSError:
            return ""
        line = argv[-1].decode(errors="replace")
    m = _EVAL.search(line)
    if m:
        words = shlex.shlex(line[m.end():], posix=True)
        words.whitespace_split, words.commenters = True, ""
        try:
            return words.get_token() or line
        except ValueError:  # an open quote: not the form we know
            pass
    return line


def _tail(path: str) -> str | None:
    try:
        with open(path, "rb") as f:
            size = f.seek(0, os.SEEK_END)
            f.seek(max(0, size - TAIL))
            data = f.read(TAIL)
    except OSError:
        return None
    if size > TAIL:  # do not begin inside a character
        data = data[next((i for i, b in enumerate(data[:4]) if b & 0xC0 != 0x80), 0):]
    return data.decode(errors="replace")
