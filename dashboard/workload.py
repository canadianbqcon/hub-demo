"""Tests and browser checks from several Claude tabs take turns while the PC is full.

Nothing is in charge: each run writes a small file about itself in DIR/runs, looks at the others and decides
for itself whether to wait. His own tab never waits. Any error in here lets the run go on.
Rules and reasons: the vault's docs/specs/2026-12-22-work-limiter-design.md.

    python3 dashboard/workload.py                 who is testing, who waits and why
    python3 dashboard/workload.py <command...>    wait for a place, then become that command

Standard library only: conftest.py loads this before the scratch vault exists.
"""
import atexit
import contextlib
import fcntl
import functools
import hashlib
import itertools
import json
import os
import re
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any
from time import sleep, time  # by name: a test that replaces time.sleep must not touch a wait in here

# % of the last 10 s in which some program waited for a processor. Measured 2026-12-23: at 40 to 47% a quarter of the
# processor was still idle and a small program took its usual 12 ms; at 60% and more up to 115 ms.
CPU_FULL, CPU_ROOM = 55, 45
LEAST = 2       # so many go on a full processor, so one long run does not hold up everybody; 1 when memory is short
MEM_FREE_GB, MEM_STALL = 3, 10  # memory is short under this many GB, or over this % of time waiting for it
STEP_S = 10     # the room changes at most this often (the readings are 10 s averages)
QUIET_S = 60    # nobody waited for this long: no limit
WAIT_S = 1800   # nothing waits longer in one go
HIS_S = 900     # a tab he typed in stays his for this long
AUTO_S = 600    # a sent prompt that has not arrived by then is given up
HANG_S = 2      # the longest a lock or herdr may take
LOOK_S = 1

_HOME = Path.home() / ".cache" / "work-limiter"
DIR = Path(os.environ.get("WORK_LIMIT_DIR") or _HOME)
PRESSURE = Path("/proc/pressure")
# Read once, here: the Hub's tests/conftest.py later puts a stand-in herdr first on PATH, and tests change HOME.
PANE = os.environ.get("HERDR_PANE_ID", "")
HERDR = shutil.which("herdr") or shutil.which(str(Path.home() / ".local" / "bin" / "herdr"))

# ENDS: "<pid>:<moment>", what that process tells of itself and of what is above it: the earliest time limit ends then (inf: none)
RUN, PLACE, ENDS = "WORK_LIMIT_RUN", "WORK_LIMIT_PLACE", "WORK_LIMIT_ENDS"
_numbers = itertools.count()  # an id is used once: the file of a place taken over is gone while its starter still holds it


def _safe(default=None):
    """Any error in the limiter lets the run go on."""
    def wrap(f):
        @functools.wraps(f)
        def g(*a, **k):
            try:
                return f(*a, **k)
            except Exception:
                return default
        return g
    return wrap


# --- small files ----------------------------------------------------------------------------

def _read(path) -> Any:
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None


def _write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}-{threading.get_ident()}.tmp")  # threads of one process write one file too
    tmp.write_text(json.dumps(data))
    tmp.replace(path)


@contextlib.contextmanager
def _lock():
    """True while this process holds the one lock, False when it was not free within HANG_S."""
    DIR.mkdir(parents=True, exist_ok=True)
    with open(DIR / "lock", "a") as f:
        end, got = time() + HANG_S, False
        while not got:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                got = True
            except OSError:
                if time() >= end:
                    break
                sleep(0.02)
        yield got


# --- how full the PC is ---------------------------------------------------------------------

def _stall(name):
    line = (PRESSURE / name).read_text().splitlines()[0]
    return float(line.split("avg10=")[1].split()[0])


@_safe()
def reading():
    """{'cpu', 'stall', 'free_gb', 'total_gb'}, or None where the kernel has no such numbers (the Mac)."""
    forced = DIR / "reading.json"
    if DIR != _HOME and forced.exists():
        got = _read(forced)
        return {k: float(got[k]) for k in ("cpu", "stall", "free_gb", "total_gb")}
    mem = dict(re.findall(r"^(\w+):\s+(\d+)", Path("/proc/meminfo").read_text(), re.M))
    return {"cpu": _stall("cpu"), "stall": _stall("memory"),
            "free_gb": int(mem["MemAvailable"]) / 2**20, "total_gb": int(mem["MemTotal"]) / 2**20}


@_safe(False)
def short(r):
    """Whether memory is short, however busy the processor is."""
    return r["free_gb"] < MEM_FREE_GB or r["stall"] > MEM_STALL


def cpu_level(r):
    """'full' | 'room' | 'between', by the processor alone."""
    return "full" if r["cpu"] >= CPU_FULL else "room" if r["cpu"] < CPU_ROOM else "between"


@_safe(("room", ""))
def level(r):
    """('full' | 'room' | 'between', 'processor' | 'memory' | '')."""
    if r is None:
        return "room", ""
    cpu = cpu_level(r)
    if cpu == "full":
        return "full", "processor"
    if short(r):
        return "full", "memory"
    return cpu, ""


# --- the runs -------------------------------------------------------------------------------

def _stat(pid):
    """The fields after the name in /proc/<pid>/stat: 0 state, 1 parent, 19 start."""
    return Path(f"/proc/{pid}/stat").read_text().rpartition(")")[2].split()


def _started(pid):
    """The moment a process started, in the kernel's own count; None once it ended."""
    try:
        rest = _stat(pid)
        return None if rest[0] in "ZX" else rest[19]
    except (OSError, IndexError):
        return None


def _valid(run):
    try:
        return (isinstance(run["id"], str) and isinstance(run["pane"], str) and isinstance(run["pid"], int)
                and isinstance(run["start"], str) and run["state"] in ("going", "waiting")
                and isinstance(run["began"], (int, float)) and isinstance(run["since"], (int, float)))
    except (KeyError, TypeError):
        return False


def _runs():
    """Every live run, oldest first. Removes the file of an ended process or a reused pid."""
    out = []
    for path in (DIR / "runs").glob("*.json"):
        run = _read(path)
        if not _valid(run):
            continue
        if _started(run["pid"]) == run["start"]:
            out.append(run)
        else:
            path.unlink(missing_ok=True)
    return sorted(out, key=lambda r: (r["began"], r["id"]))


def _file(run_id):
    return DIR / "runs" / f"{run_id}.json"


def _room():
    room = _read(DIR / "room.json")
    try:
        ok = isinstance(room["n"], int) and room["n"] >= 1 and all(
            isinstance(room[k], (int, float)) for k in ("at", "asked"))
    except (KeyError, TypeError):
        ok = False
    return room if ok else None


def decide(runs, room, state, now, least=LEAST):
    """(new room, {run id: goes}). room is {'n', 'at', 'asked'}: how many runs that are not his may go, when
    that changed last, and when somebody last had to wait. None: no limit. least: so many go on a full PC."""
    others = sorted((r for r in runs if not r["his"]), key=lambda r: (r["began"], r["id"]))
    going = sum(r["state"] == "going" for r in others)
    if room is None:
        if state == "full":
            room = {"n": max(least, going // 2), "at": now, "asked": now}
    else:
        room = dict(room)
        due = not 0 <= now - room["at"] < STEP_S  # a clock set back must not freeze it
        waits = len(others) > room["n"]
        if waits:
            room["asked"] = now
        if state == "full" and due:
            room.update(n=max(least, min(room["n"], going) // 2), at=now)
        elif state == "room" and due and waits:
            room.update(n=room["n"] + 1, at=now)
        elif state != "full" and not 0 <= now - room["asked"] < QUIET_S:
            room = None
    his_goes = state == "full" and len(others) < len(runs)
    goes = {r["id"]: True for r in runs}
    for i, r in enumerate(others):
        goes[r["id"]] = room is None or (not his_goes and i < room["n"])
    return room, goes


# --- whose tab ------------------------------------------------------------------------------

def _panes():
    """herdr's list as {pane: {'focused', 'title'}}, at most 2 s old; empty for 30 s after herdr failed."""
    kept = _read(DIR / "panes.json")
    try:
        if 0 <= time() - kept["at"] < (2 if kept["panes"] else 30):
            return kept["panes"]
    except (KeyError, TypeError):
        pass
    panes = {}
    try:
        if not HERDR:
            return panes
        out = subprocess.run([HERDR, "pane", "list"], capture_output=True, text=True, timeout=HANG_S).stdout
        for p in json.loads(out)["result"]["panes"]:
            panes[p["pane_id"]] = {"focused": p.get("focused") is True, "title": p.get("terminal_title_stripped") or ""}
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError):
        panes = {}
    with contextlib.suppress(OSError):
        _write(DIR / "panes.json", {"at": time(), "panes": panes})
    return panes


def _typed(pane):
    return DIR / "typed" / pane.replace("/", "_")


def _his(pane, panes):
    """True for the tab in focus and for one he typed in during the last 15 minutes."""
    if not pane:
        return False
    if (panes.get(pane) or {}).get("focused"):
        return True
    try:
        return time() - _typed(pane).stat().st_mtime < HIS_S
    except OSError:
        return False


def _words(text):
    """The text as its sender and the prompt hook both know it: no spaces, no wrapper Claude Code puts around a paste."""
    return "".join(re.sub(r"</?pasted_content[^>]*>", "", text).split())


def _mark(pane, text):
    return DIR / "auto" / f"{pane.replace('/', '_')}-{hashlib.sha256(_words(text).encode()).hexdigest()[:16]}"


@_safe()
def mark_auto(pane, text):
    """Called just before a program sends a prompt to a tab, so that it does not count as typed by him."""
    path = _mark(pane, text)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.touch()


def _start_words():
    """The start command of the Claude above this process; its first prompt stands in there."""
    pid = os.getppid()
    while pid > 1:
        argv = Path(f"/proc/{pid}/cmdline").read_text().split("\0")[:-1]
        if argv and os.path.basename(argv[0]) == "claude":
            return [_words(a) for a in argv[1:]]
        pid = int(_stat(pid)[1])
    return []


@_safe()
def note_prompt(pane, text, wakes=()):
    """Called by the prompt hook. Stamps the tab as his unless a program sent this. wakes: what the tab scheduled itself."""
    ours = _mark(pane, text)
    sent = False
    for path in ours.parent.glob("*"):
        with contextlib.suppress(OSError):
            old = not 0 <= time() - path.stat().st_mtime < AUTO_S
            if old or path == ours:
                path.unlink()
                sent = sent or not old
    if (sent or text.lstrip().startswith(("<task-notification", "<cross-session-message"))
            or _words(text) in [_words(w) for w in wakes] or _words(text) in _start_words()):
        return
    _typed(pane).parent.mkdir(parents=True, exist_ok=True)
    _typed(pane).touch()


# --- waiting --------------------------------------------------------------------------------

_mine = None    # this process's own run, once it has one


def _enter(what):
    """Write this process's run file, or take over the place kept for it. None: not limited."""
    kept = os.environ.pop(PLACE, None)
    if not PANE or os.environ.get(RUN) or reading() is None:
        return None
    with _lock() as got:
        if not got:
            return None
        runs = _runs()
        old = next((r for r in runs if r["id"] == kept), None)
        pid = os.getpid()
        n = next(n for n in _numbers if not _file(f"{pid}-{n}").exists())
        now = time()
        # after everybody already here: two runs of one moment must not both be the oldest
        began = old["began"] if old else max([now] + [r["began"] + 1e-3 for r in runs])
        run = {"id": f"{pid}-{n}", "pid": pid, "start": _started(pid), "pane": PANE, "what": what, "began": began,
               "state": old["state"] if old else "waiting", "since": now, "part": False, "why": "", "ahead": "",
               "his": False, "went": old.get("went") if old else None}
        end = limit_end()  # until: the moment its wait before the first test must end
        run["until"] = now + (WAIT_S if end is None else min(WAIT_S, max(0, (end - now) / 4)))
        _write(_file(run["id"]), run)
        if old:
            _file(old["id"]).unlink(missing_ok=True)
    return run


def _look(run, go=False):
    """One look at everybody: may this run go now? Keeps its file and the room up to date."""
    r = reading()
    if r is None:
        return True
    state, why = level(r)
    panes = _panes() if state == "full" or (DIR / "room.json").exists() else {}
    with _lock() as got:
        if not got:
            return True
        runs = [x for x in _runs() if x["id"] != run["id"]] + [run]
        for x in runs:
            x["his"] = _his(x["pane"], panes)
        room = _room()
        now = time()
        new, goes = decide(runs, room, state, now, 1 if short(r) else LEAST)
        if new is None:
            (DIR / "room.json").unlink(missing_ok=True)
        elif new != room:
            _write(DIR / "room.json", {**(room or {}), **new, "why": why or (room or {}).get("why", "")})
        go = go or goes[run["id"]]
        before = _read(_file(run["id"]))
        if run["state"] != ("going" if go else "waiting"):
            run.update(state="going" if go else "waiting", since=now)
            if go and not run.get("went"):
                run["went"] = now  # its first test starts here; a later pause does not change it
        run.update(why="", ahead="")
        if not go:
            first = sorted((x for x in runs if x is not run and x["state"] == "going"),
                           key=lambda x: (not x["his"], x["began"]))
            run["ahead"] = first[0]["pane"] if first else ""
            run["why"] = why or (room or {}).get("why", "")
        if run != before:
            _write(_file(run["id"]), run)
    return go


def _line(run):
    """'waiting: the processor is full, <tab> goes first'"""
    ahead = run["ahead"]
    title = (_panes().get(ahead) or {}).get("title") or "another tab"
    who = "another test of this tab" if ahead == run["pane"] else title
    return f"waiting: {'memory is short' if run['why'] == 'memory' else 'the processor is full'}, {who} goes first"


def _hold(run, end, say=None):
    """Wait until this run may go, at the latest at end. Returns the seconds waited."""
    began, told = time(), False
    while not _look(run):
        if time() >= end:
            _look(run, go=True)
            break
        if say and not told:
            told = True
            say(_line(run))
        sleep(min(LOOK_S, max(0.05, end - time())))
    return time() - began


def _hung(waited):
    """About the longest wait: something hangs and keeps its place, so this run does not wait for it again."""
    return waited >= 0.9 * WAIT_S


def _drop(run, pid):
    if os.getpid() == pid:  # not in a child this process forked
        with contextlib.suppress(OSError):
            _file(run["id"]).unlink(missing_ok=True)


def _err(line):
    print(line, file=sys.stderr, flush=True)


@_safe()
def wait_turn(what, say=_err):
    """Wait for a place and keep it until this process ends. For one browser check or one test run."""
    global _mine
    run = _enter(what)
    if not run:
        return
    _mine = run
    os.environ[RUN] = run["id"]  # what this run starts belongs to it and never waits
    atexit.register(_drop, run, os.getpid())
    waited = _hold(run, run["until"], say)
    if _hung(waited):
        _mine = None
    if waited >= LOOK_S and say:
        say(f"waited {waited:.0f} s for a place")


@contextlib.contextmanager
def place(what, limit=None, say=None):
    """Wait for a place, then give the environment for what takes it over. limit: the seconds the child will be given.
    A program that starts tests or browser checks without this and gives them a limit sets ENDS itself."""
    run, env = None, dict(os.environ)
    try:
        run = _enter(what)
        if run:
            hung = _hung(_hold(run, run["until"], say))
            env = {**os.environ, RUN if hung else PLACE: run["id"]}
    except Exception:  # a broken limiter lets the run go on, and the child queues for itself
        if run:
            _drop(run, os.getpid())
    ends = [e for e in (limit_end(), None if limit is None else time() + limit) if e is not None]
    env[ENDS] = f"{os.getpid()}:{min(ends, default=float('inf'))}"
    try:
        yield env
    finally:
        if run:
            _drop(run, os.getpid())


# --- time limits outside ----------------------------------------------------------------------

_UNITS = {"": 1, "s": 1, "m": 60, "h": 3600, "d": 86400}


def _limit(argv):
    """Seconds in a timeout or run-timeout command line; None: it has none. ValueError: not readable."""
    at = next((i for i, a in enumerate(argv[:2]) if os.path.basename(a) in ("timeout", "run-timeout")), None)
    if at is None:
        return None
    rest = iter(argv[at + 1:])
    for a in rest:
        if a in ("-k", "-s", "--kill-after", "--signal"):
            next(rest, None)
        elif not a.startswith("-"):
            m = re.fullmatch(r"(\d+\.?\d*|\.\d+)([smhd]?)", a)
            if not m:
                raise ValueError(a)
            return float(m[1]) * _UNITS[m[2]] or None  # 0 means no limit
    raise ValueError(argv)


def limit_end():
    """The moment the earliest time limit around this process ends, None without one, 0 for one it cannot read.

    subprocess.run(timeout=...) in a Python program above shows nowhere, so such a program counts as one that cannot be
    read, up to the tab's Claude or the process that spoke in ENDS. That one speaks for itself, not for what it starts."""
    ends, known, (who, _, told) = [], False, os.environ.get(ENDS, "").partition(":")
    try:
        up = float(Path("/proc/uptime").read_text().split()[0])
        pid = os.getppid()
        while pid > 1:
            stat = _stat(pid)
            if str(pid) == who:  # its own limit is in what it told, and began after its wait
                ends.append(float(told))
                known = True
            else:
                argv = Path(f"/proc/{pid}/cmdline").read_text().split("\0")[:-1]
                limit, name = _limit(argv), os.path.basename(argv[0]) if argv else ""
                known = known or name == "claude"  # no program above the tab limits what the tab runs
                if not (limit or known) and name.startswith("python"):
                    return 0
                if limit:
                    ends.append(time() - (up - int(stat[19]) / os.sysconf("SC_CLK_TCK")) + limit)
            pid = int(stat[1])
    except (OSError, ValueError, IndexError):
        return 0
    end = min(ends, default=float("inf"))
    return None if end == float("inf") else end


# --- between tests ----------------------------------------------------------------------------

_told = []      # what the wait before the first test had to say; pytest swallows it that early
_pace = {}      # first: tests at the start, began: the first test's moment, waited: seconds held since
_looked = 0.0


@_safe()
def between_tests(left, say=print):
    """Called before each test with the number of tests left. Holds here while this run has no place."""
    global _looked, _mine
    if _told:
        say(_told[-1])
        _told.clear()
    if not _mine or time() - _looked < LOOK_S:
        return
    if not _pace:
        _pace.update(first=left, began=time(), waited=0.0)
    done, now, end = _pace["first"] - left, time(), limit_end()
    _mine["part"] = done > 0
    if not done:
        stop = _mine["until"]
    elif end is None:
        stop = now + WAIT_S
    else:
        each = (now - _pace["began"] - _pace["waited"]) / done
        stop = min(now + WAIT_S, end - left * each * 1.5 - 30)
    waited = _hold(_mine, stop, say)
    _pace["waited"] += waited
    _looked = time()
    if _hung(waited):
        _mine = None


@_safe("Tests")
def tests_name(argv):
    """'Charge events tests' from the file names on a command line."""
    files = list(dict.fromkeys(m[1] for a in argv if (m := re.search(r"(?:^|/)test_(\w+)\.py(?:::|$)", a))))
    if len(files) == 1:
        return files[0].replace("_", " ").strip().capitalize() + " tests"
    return f"{len(files)} test files" if files else "Tests"


def hold_tests(argv):
    """The first line of a test run: wait before anything is loaded. between_tests says how long it took."""
    if not {"--collect-only", "--co", "--fixtures", "--markers", "--version", "-V", "--help", "-h"} & set(argv):
        wait_turn(tests_name(argv), _told.append)


# --- for the page and by hand -----------------------------------------------------------------

def secs(run, now):
    """How long a run has waited, or gone since its first test."""
    return max(0, int(now - (run["since"] if run["state"] == "waiting" else run.get("went") or run["began"])))


@_safe()
def snapshot():
    """How full the PC is and every run: going ones first, waiting ones in the order they go on. None: not known."""
    r = reading()
    if r is None:
        return None
    runs = _runs()
    panes = _panes() if runs else {}
    for x in runs:
        x["his"] = _his(x["pane"], panes)
        x["title"] = (panes.get(x["pane"]) or {}).get("title", "")
    runs.sort(key=lambda x: (x["state"] != "going", not x["his"], x["began"], x["id"]))
    return {"reading": r, "runs": runs}


def _show():
    got = snapshot()
    if not got:
        return "No limit here: this machine does not say how full it is."
    r = got["reading"]
    out = [f"Processor: programs wait {r['cpu']:.0f}% of the time (full from {CPU_FULL}%)",
           f"Memory: {r['free_gb']:.1f} GB free of {r['total_gb']:.0f} (short under {MEM_FREE_GB})"]
    for x in got["runs"]:
        out.append(f"{x['state']:8} {secs(x, time()) / 60:4.0f} min  {x['what']}, {x['title'] or x['pane']}"
                   + (" (his, goes first)" if x["his"] else "") + (f"  {_line(x)}" if x["state"] == "waiting" else ""))
    return "\n".join(out if got["runs"] else [*out, "No test is running."])


def _become(argv):
    what = tests_name(argv) if any("test_" in a or "pytest" in a for a in argv) else os.path.basename(argv[0])
    try:
        limit = _limit(argv)
    except ValueError:
        limit = 0  # not readable: what runs in it does not wait
    with place(what, limit, say=_err) as env:
        if limit is None:  # argv may keep a limit that shows nowhere: nothing is told for it
            env[ENDS] = os.environ.get(ENDS, "")
        os.execvpe(argv[0], argv, env)  # same process, so the place stays with it


if __name__ == "__main__":
    if sys.argv[1:]:
        _become(sys.argv[1:])
    print(_show())
