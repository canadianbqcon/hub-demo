"""Mark mode store: one folder per marking session under data/marks/.

Each session holds marks.json (header plus a marks array), NN-crop.png,
NN-full.png and NN-after.png per mark, and a .lock file. Every
read-modify-write takes an exclusive flock on <session>/.lock and writes
marks.json through a temp file plus os.replace, so the Save API and the
close CLI never tear each other's writes. Mark numbers come from the
header's monotonic next_n, never the array length, so a closed mark's number
is not reused. Design: docs/specs/2026-10-12-hub-mark-mode-design.md §3-5.
"""

from __future__ import annotations

import time
import fcntl
import hashlib
import json
import os
import re
import socket
import sqlite3
import subprocess
import sys
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

# dashboard/ on sys.path → vault_path (same import as workbench/store.py).
if str(Path(__file__).resolve().parents[2]) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from vault_path import vault_root  # noqa: E402
from numbered_choices import choices_of  # noqa: E402

_CODE_REPO = Path(__file__).resolve().parents[3]


def marks_root(root=None) -> Path:
    if root:
        return Path(root)
    env = os.environ.get("MARKS_ROOT")
    return Path(env) if env else vault_root() / "data" / "marks"


# Session names arrive from the browser; anything else could walk out of data/marks.
_SESSION_RE = re.compile(r"\d{4}-\d{2}-\d{2}-\d{6}-[A-Za-z0-9._-]+")


def _folder(session, root=None) -> Path:
    if not isinstance(session, str) or not _SESSION_RE.fullmatch(session):
        raise ValueError(f"bad mark session name: {session!r}")
    return marks_root(root) / session


def _git(*args):
    """Output of a git read in the code repo, or None on any failure."""
    try:
        r = subprocess.run(["git", "-C", str(_CODE_REPO), *args],  # noqa: S607  git on PATH, fixed argv
                           capture_output=True, text=True, timeout=10)
        return r.stdout.strip() if r.returncode == 0 else None
    except Exception:
        return None


def _header(machine, started=None) -> dict:
    status = _git("status", "--porcelain")
    return {
        "started": started or datetime.now().isoformat(timespec="seconds"),
        "machine": machine,
        "next_n": 1,
        "code_commit": _git("rev-parse", "--short", "HEAD"),
        "dirty": None if status is None else bool(status),
        "marks": [],
    }


def _write(folder: Path, data: dict) -> None:
    tmp = folder / "marks.json.tmp"
    tmp.write_text(json.dumps(data, indent=2))
    os.replace(tmp, folder / "marks.json")


@contextmanager
def _locked(folder: Path, create_machine=None):
    """Hold the session lock and yield the folder. With create_machine set, a
    missing folder is recreated with a fresh header; otherwise it raises
    FileNotFoundError. The inode check retries when a close deleted the folder
    between our open() and flock(), so we never lock an orphaned file."""
    while True:
        if create_machine is not None:
            folder.mkdir(parents=True, exist_ok=True)
        elif not folder.is_dir():
            raise FileNotFoundError(f"no such mark session: {folder.name}")
        fd = os.open(folder / ".lock", os.O_CREAT | os.O_RDWR)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            try:
                same = os.fstat(fd).st_ino == os.stat(folder / ".lock").st_ino
            except FileNotFoundError:
                same = False
            if not same:
                continue
            if create_machine is not None and not (folder / "marks.json").exists():
                _write(folder, _header(create_machine))
            yield folder
            return
        finally:
            os.close(fd)


def _read(folder: Path) -> dict:
    return json.loads((folder / "marks.json").read_text())


def session_name(machine=None) -> str:
    machine = re.sub(r"[^A-Za-z0-9._-]", "-", machine or socket.gethostname())
    return f"{datetime.now():%Y-%m-%d-%H%M%S}-{machine}"


def new_session(machine=None, root=None) -> str:
    name = session_name(machine)
    with _locked(_folder(name, root), create_machine=name.split("-", 4)[-1]):
        pass
    return name


class DbBusy(Exception):
    """workbench.db stayed locked past its busy_timeout while a recreated session looked up its
    next mark number; the save is refused rather than numbered from 1 over the ledger's rows."""


def add_mark(session, meta, crop=None, full=None, root=None) -> int:
    folder = _folder(session, root)
    # A closed-out session's folder is gone: recreate it with a fresh header.
    # Its numbers carry on past the ledger's, never restart at 1: the ledger keeps
    # the old marks' rows by number (mark_closed, mark_sendbacks; run 24 finding 176).
    # Machine is recovered from the name.
    machine = session.split("-", 4)[-1]
    with _locked(folder, create_machine=machine):
        data = _read(folder)
        # a retry of a save whose response was lost: same client id, same mark
        cid = meta.get("cid")
        for m in data["marks"] if cid else ():
            if m.get("cid") == cid:
                return m["n"]
        n = data["next_n"]
        if n == 1:   # a new or recreated folder
            from workbench import store as wb_store  # package import: bare "store" is this module
            try:
                # root: a test's marks folder; its ledger sits beside it, never the live one (run 25, 183)
                n = wb_store.mark_max(session, Path(root).parent / "workbench.db" if root else None) + 1
            except sqlite3.Error as e:
                # a ledger with no table has no rows to collide with; any other db error (locked past
                # _conn's 2 s busy_timeout, disk I/O, cannot open) refuses: the cid makes a retry safe (runs 26-27, 189/192)
                if "no such table" not in str(e):
                    raise DbBusy(str(e)) from e
            except (OSError, ValueError):
                pass   # no workbench.db: no rows to collide with
        if crop is not None:
            (folder / f"{n:02d}-crop.png").write_bytes(crop)
        if full is not None:
            (folder / f"{n:02d}-full.png").write_bytes(full)
        data["marks"].append({**meta, "n": n,
                              "created": datetime.now().isoformat(timespec="seconds"),
                              "status": "open"})
        data["next_n"] = n + 1
        _write(folder, data)
        return n


def load(session, root=None) -> dict:
    return _read(_folder(session, root))


def held_choices(m) -> list:
    """A held mark's answer buttons: Claude set it aside with a question (fix_note) that he has not
    answered; [] for any other mark. The walk API sends them, so page and drawer parse nothing."""
    if m.get("status") == "fixing" and m.get("fix_note") and not m.get("reply") and not m.get("options"):
        ch = choices_of(m["fix_note"])
        return ch if len(ch) >= 2 else []   # one numbered line is not a question (cli.py asks for 2+)
    return []


def waiting_on_him(m) -> bool:
    """The one rule for what waits on his Workbench click: a fixed mark (Close / Send back), or a
    held one whose question carries 2+ numbered answers (held_choices, the walk card's buttons). Used by the
    Workbench count, `cli.py waiting` and the Stop gate's Waiting-line check, so they cannot drift."""
    return m.get("status") == "fixed" or bool(held_choices(m))


def session_counts(root=None) -> list:
    """Sessions with marks: `waiting` on his Close / Send back, `open` still on Claude. Workbench's
    Marks group and the drawer's list (workbench/live.py) both read it."""
    out = []
    for s in list_sessions(root=root):
        n = sum(map(waiting_on_him, s["marks"]))
        out.append({"session": s["session"], "waiting": n, "open": len(s["marks"]) - n})
    return [o for o in out if o["waiting"] or o["open"]]


def list_sessions(open_only=False, root=None) -> list:
    base = marks_root(root)
    out = []
    for d in sorted(base.iterdir()) if base.is_dir() else []:
        if not (d / "marks.json").is_file():
            continue
        try:
            data = _read(d)
        except (OSError, ValueError):
            continue
        if open_only:
            data["marks"] = [m for m in data["marks"] if m.get("status") != "fixed"]
            if not data["marks"]:
                continue
        out.append({"session": d.name, **data})
    return out


class NoMark(KeyError):
    """No mark n in the session: callers that say "already closed" catch this, never a bare
    KeyError, so a malformed marks.json surfaces as an error (run 27, 194)."""


def _find(data, n):
    for m in data["marks"]:
        if m["n"] == n:
            return m
    raise NoMark(f"no mark {n}")


# ---- lanes: which Claude session owns a mark --------------------------------
# A mark's `owner` is {pid, start, sid, label} of the claude process working it. Claims
# run under the session flock, so two tabs never both win a mark; a dead owner
# frees its marks. Hub-side verdicts (decide without `me`) are never blocked.
# sid is Claude's session id, which a resumed tab keeps while its pid changes: the PC rebooted
# between a report and his Close, the tab came back as a new pid, and the wake that rewrites the
# report's Waiting line went to nobody (2026-12-15). Lanes resolve through live_pid().

SESSIONS = Path.home() / ".claude" / "sessions"  # Claude Code's <pid>.json: sessionId, procStart


def _sid(pid, start, sessions=None):
    """Claude's session id for a pid, from the file Claude Code keeps per running process.
    procStart must equal `start`, so a reused pid never lends its session to an old lane."""
    try:
        d = json.loads((Path(sessions or SESSIONS) / f"{int(pid)}.json").read_text())
    except (TypeError, ValueError, OSError):
        return None
    return d.get("sessionId") if start is None or str(d.get("procStart")) == str(start) else None


def _start(pid, proc="/proc"):
    try:
        return (Path(proc) / str(int(pid)) / "stat").read_text().rsplit(")", 1)[1].split()[19]
    except (TypeError, ValueError, OSError, IndexError):
        return None


def resumed_pid(sid, proc="/proc", sessions=None):
    """The live claude pid running session `sid` now, else None."""
    if not sid:
        return None
    for comm in Path(proc).glob("[0-9]*/comm"):
        try:
            if comm.read_text().strip() != "claude":
                continue
        except OSError:
            continue
        pid = int(comm.parent.name)
        if _sid(pid, _start(pid, proc), sessions) == sid:
            return pid  # ponytail: first match; two tabs on one session id is a --resume twice, rare
    return None

def _proc(pid):
    """(comm, start) of a live pid, else None. start is /proc's boot-relative
    start time (None off Linux), so a reused pid does not inherit a lane."""
    try:
        r = subprocess.run(["ps", "-o", "ppid=,comm=", "-p", str(int(pid))],  # noqa: S607
                           capture_output=True, text=True, timeout=5)
    except (TypeError, ValueError, OSError, subprocess.SubprocessError):
        return None
    parts = r.stdout.split(None, 1)
    if r.returncode or len(parts) < 2:
        return None
    try:
        start = Path(f"/proc/{int(pid)}/stat").read_text().rsplit(")", 1)[1].split()[19]
    except (OSError, IndexError):
        start = None
    return int(parts[0]), os.path.basename(parts[1].strip()), start


def _lane_sid(owner):
    """The lane's session id: stored on lanes made since 2026-12-15, else read from Claude's file
    for its pid while that file lasts (a crash or reboot leaves it; a clean exit deletes it)."""
    return owner.get("sid") or _sid(owner.get("pid"), owner.get("start"))


def live_pid(owner):
    """The pid of the claude process working this lane now: its own while it lives, else the tab
    that resumed its session. None when neither runs."""
    if not isinstance(owner, dict):
        return None
    p = _proc(owner.get("pid"))
    if p and p[1] == "claude" and owner.get("start") in (None, p[2]):
        return int(owner["pid"])
    return resumed_pid(_lane_sid(owner))


def lane_alive(owner) -> bool:
    return live_pid(owner) is not None


def watching_lanes() -> set:
    """claude pids with a `cli.py watch` running under them right now. A lane that
    owns marks but is not watching (parked on a question, or between wakes) never
    takes new marks: 2026-11-13 two new /clash marks were routed to a tab parked
    on a spec sign-off and sat there unworked."""
    try:
        r = subprocess.run(["ps", "-eo", "pid=,ppid=,comm=,args="],  # noqa: S607
                           capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return set()
    up, comm, watchers = {}, {}, []
    for line in r.stdout.splitlines():
        f = line.split(None, 3)
        if len(f) < 3:
            continue
        pid, ppid = int(f[0]), int(f[1])
        up[pid], comm[pid] = ppid, f[2]
        args = f[3] if len(f) > 3 else ""
        if "marks/cli.py" in args and " watch" in args and f[2] != "timeout":
            watchers.append(pid)
    out = set()
    for pid in watchers:
        while pid > 1 and pid in up:
            if comm.get(pid) == "claude":
                out.add(pid)
                break
            pid = up[pid]
    return out


def lane_of(pid, label=None):
    """The lane for a live claude pid (a hand-over target), else None."""
    p = _proc(pid)
    return {"pid": int(pid), "start": p[2], "sid": _sid(pid, p[2]), "label": label} \
        if p and p[1] == "claude" else None


def my_lane(label=None):
    """Walk up from this process to the claude session running it; None outside Claude."""
    pid = os.getpid()
    while pid > 1:
        p = _proc(pid)
        if not p:
            return None
        if p[1] == "claude":
            return {"pid": pid, "start": p[2], "sid": _sid(pid, p[2]), "label": label}
        pid = p[0]
    return None


def same_lane(a, b) -> bool:
    """One tab: same process, or the same Claude session resumed under a new pid."""
    if not (a and b):
        return False
    if a.get("pid") == b.get("pid") and a.get("start") == b.get("start"):
        return True
    s = _lane_sid(a)
    return bool(s) and s == _lane_sid(b)


_HANDOFF_MARK_RE = re.compile(r"(\d{4}-\d{2}-\d{2}-\d{6}-[A-Za-z0-9._-]+?):(\d+)")


def handoff_held(me=None, handoff_dir=None) -> set:
    """(session, n) pairs an open .handoff/ file still names, so the watch leaves
    them for the tab that resumes it. Open = `unresumed` (no resumer yet), or
    `resumed` by a live claude other than `me`; a resumed file whose owner died
    is stranded and holds nothing."""
    d = Path(handoff_dir) if handoff_dir else vault_root() / ".handoff"
    held = set()
    for f in d.glob("*.md") if d.is_dir() else ():
        text = f.read_text(errors="replace")
        head = dict(re.findall(r"(?m)^(status|owner_pid):[ \t]*(\S*)", text.split("\n---", 1)[0]))
        status, pid = head.get("status"), head.get("owner_pid", "")
        if status == "resumed":
            p = _proc(pid) if pid.isdigit() else None
            if not (p and p[1] == "claude") or (me and int(pid) == me.get("pid")):
                continue
        elif status != "unresumed":
            continue
        held |= {(s, int(n)) for s, n in _HANDOFF_MARK_RE.findall(text)}
    return held


def _free_for(m, me) -> bool:
    o = m.get("owner")
    return not o or same_lane(o, me) or not lane_alive(o)


class Owned(Exception):
    """Another live Claude session owns the mark."""

    def __init__(self, n, owner):
        self.n, self.owner = n, owner
        who = f'pid {owner.get("pid")}' + (f' ({owner["label"]})' if owner.get("label") else "")
        super().__init__(f"mark {n} belongs to another live Claude session, {who}")


def _check(m, me):
    """Under the lock: refuse when another live lane owns m, else take it for me."""
    if me is None:
        return
    if not _free_for(m, me):
        raise Owned(m["n"], m["owner"])
    m["owner"] = me


def claim(session, ns, me, to=None, root=None) -> dict:
    """Take marks `ns` for lane `me`, or hand them to lane `to`. A mark moves only
    when it is free (no owner, owned by me, or its owner is dead). Returns
    {"claimed": [n...], "refused": [{"n", "owner"}...]}; a missing n is refused with owner None."""
    folder = _folder(session, root)
    out = {"claimed": [], "refused": []}
    with _locked(folder):
        data = _read(folder)
        for n in ns:
            try:
                m = _find(data, n)
            except KeyError:
                out["refused"].append({"n": n, "owner": None})
                continue
            if _free_for(m, me):
                m["owner"] = to or me
                out["claimed"].append(n)
            else:
                out["refused"].append({"n": n, "owner": m["owner"]})
        if out["claimed"]:
            _write(folder, data)
    return out


def set_status(session, n, status, root=None, me=None, **fields) -> None:
    """fields ride along on the mark: fix_note (what changed, shown on the
    Workbench walk-through) and reply (his send-back words). With `me`, refuse
    (Owned) a mark another live lane owns, and take it otherwise."""
    folder = _folder(session, root)
    with _locked(folder):
        data = _read(folder)
        m = _find(data, n)
        _check(m, me)
        new = {**m, **fields, "status": status}
        if new["status"] == "fixing" and not new.get("reply") and not new.get("options") \
                and not held_choices(new):
            # a held mark is his to answer by click: without 2+ numbered answers it draws no buttons and
            # never reaches his Waiting list (run 31 finding 212: the rule lived only in cli.py)
            raise NoQuestion(f"mark {n}: a fixing note is a question: give it 2+ numbered answers, one per line")
        m.update(new)
        _write(folder, data)


def save_after(session, n, png, root=None, me=None) -> None:
    folder = _folder(session, root)
    with _locked(folder):
        data = _read(folder)
        m = _find(data, n)
        if me is not None and not _free_for(m, me):
            raise Owned(n, m["owner"])
        (folder / f"{n:02d}-after.png").write_bytes(png)


# his Make options click: the reply a woken /marks session reads, and the ledger comment
OPTIONS_REPLY = "make options"


class NotWaiting(Exception):
    """The mark is not `fixed`: it was already answered, or never fixed."""


class NoQuestion(ValueError):
    """set_status would hold a mark (fixing, no reply) whose note carries fewer than 2 numbered answers."""


class LedgerError(Exception):
    """The ledger write failed; the mark was left as it was."""


def close(session, n, root=None) -> list:
    """Delete the mark's PNGs and entry. A PNG that cannot be deleted is
    returned and the entry kept. The folder goes when its last mark does, or
    stays with an empty header if a leftover file will not delete."""
    folder = _folder(session, root)
    with _locked(folder):
        data = _read(folder)
        _find(data, n)
        return _close_locked(folder, data, n)


def decide(session, n, verdict, reply=None, record=None, root=None, me=None, closed=None) -> list:
    """His answer to a fixed mark, ledger row first. Under the session lock:
    refuse unless the mark is `fixed` (NotWaiting), build the snapshot, call
    `record` (a failure raises LedgerError with the mark untouched), then
    apply the change: close deletes the mark, send_back sets `fixing` with
    `reply`, options sets `fixing` with `options` and reply "make options",
    or "make options: <his note>" when he typed one (a
    sent_back row, so the ledger needs no new verdict and `watch` wakes on it
    unchanged). Returns the files a close could not delete; the row stands and
    the mark stays `fixed`, so a repeat Close finishes; `closed(session, n)` true skips the
    ledger row then, so the repeat adds no second one (amendment h).
    `me` is set only by the terminal's close: another live lane's mark raises
    Owned. His Hub clicks pass no `me` and keep the owner, so a send-back wakes only that lane."""
    if record is None:
        # package import: a bare "import store" would collide with marks' own store
        from workbench import store as wb_store
        record = wb_store.record_mark
        closed = closed or wb_store.mark_closed
    folder = _folder(session, root)
    with _locked(folder):
        data = _read(folder)
        m = _find(data, n)
        if me is not None and not _free_for(m, me):
            raise Owned(n, m["owner"])
        # a held mark (fixing, Claude's question in fix_note, no reply yet) takes his answer as a send-back,
        # so a question set aside for him is answered on Workbench, not in the terminal (2026-11-11)
        held = bool(held_choices(m)) and verdict == "send_back"
        if m.get("status") != "fixed" and not held:
            raise NotWaiting(f"mark {n} is {m.get('status')}, not fixed")
        after = folder / f"{n:02d}-after.png"
        snapshot = {"v": 1, "n": n, **{k: m.get(k) for k in ("url", "comment", "kind", "fix_note")},
                    "status_before": m["status"],
                    "after_sha256": hashlib.sha256(after.read_bytes()).hexdigest() if after.is_file() else None}
        if me is None and m.get("owner"):
            # his Hub click: the conductor wakes this tab so its Waiting line is rewritten (2026-12-07)
            snapshot["wake"] = m["owner"]
        close_it = verdict == "close"
        if verdict == "options":
            reply = f"{OPTIONS_REPLY}: {reply}" if reply else OPTIONS_REPLY
        try:
            if not (close_it and closed and closed(session, n)):
                record(session, n, "approved" if close_it else "sent_back", reply, snapshot)
        except Exception as e:
            raise LedgerError(str(e)) from e
        if close_it:
            return _close_locked(folder, data, n)
        m.update(status="fixing", reply=reply, options=verdict == "options" or None,
                 sent_at=time.time())  # the conductor keys a send-back on this, so equal words twice still wake
        _write(folder, data)
        return []


def _waits(m, n, verdict) -> None:
    """NotWaiting unless the mark takes this answer now: a fixed mark takes any; a held mark (fixing,
    Claude's question in fix_note, no reply yet) takes his answer as a send-back, so a question set
    aside for him is answered on Workbench, not in the terminal (2026-11-11)."""
    if m.get("status") != "fixed" and not (held_choices(m) and verdict == "send_back"):
        raise NotWaiting(f"mark {n} is {m.get('status')}, not fixed")


def check_decide(session, n, verdict, root=None) -> None:
    """decide()'s refusals with nothing written (holds.py checks a click before it waits):
    ValueError for a bad session, NoMark, NotWaiting."""
    _waits(_find(load(session, root), n), n, verdict)


def to_options(session, n, set_dir, words, record, root=None, me=None) -> list:
    """The mark becomes the option set at set_dir: never two items for one build
    (mark 084807 #1). Under the session lock: copy its crop and full shot into
    set_dir/assets/mark-{crop,full}.png, write set_dir/mark.html (his words,
    newest first, and the shots) for the set page, record an approved ledger
    row naming the set, then delete the mark the way a close does. Any status
    goes: his Make options click left it `fixing`. Returns what close could not delete."""
    import html as _html
    import shutil
    folder = _folder(session, root)
    set_dir = Path(set_dir)
    with _locked(folder):
        data = _read(folder)
        m = _find(data, n)
        if me is not None and not _free_for(m, me):
            raise Owned(n, m["owner"])
        # a set already handed over stays handed over: these writes postdate its ready.txt and would
        # drop it off his Waiting list (2026-11-14, clash-queue-complete, mark 095733 #1)
        stamp = set_dir / "ready.txt"
        fresh = stamp.is_file() and stamp.stat().st_mtime >= max(
            (p.stat().st_mtime for p in set_dir.rglob("*") if p.is_file() and p.name not in ("ready.txt", "build.txt")),
            default=0)
        (set_dir / "assets").mkdir(parents=True, exist_ok=True)
        pics = ""
        for kind, label in (("crop", "What you marked"), ("full", "The whole page")):
            p = folder / f"{n:02d}-{kind}.png"
            if p.is_file():
                shutil.copyfile(p, set_dir / "assets" / f"mark-{kind}.png")
                src = f"/workbench/api/option/asset?set={set_dir.name}&path=mark-{kind}.png"
                pics += f'<figure><img src="{src}" alt="{label}" loading="lazy"><figcaption>{label}</figcaption></figure>'
        said = "".join(f"<blockquote>{_html.escape(w)}</blockquote>" for w in reversed(words) if w)
        (set_dir / "mark.html").write_text(
            f'<section class="rig-mark"><h3>From mark {n}</h3>{said}<div class="rig-mark-pics">{pics}</div></section>\n',
            encoding="utf-8")
        if fresh:
            stamp.touch()
        snapshot = {"v": 1, "n": n, **{k: m.get(k) for k in ("url", "comment", "kind", "fix_note", "reply")},
                    "status_before": m["status"], "option_set": set_dir.name}
        try:
            record(session, n, "approved", f"became option set {set_dir.name}", snapshot)
        except Exception as e:
            raise LedgerError(str(e)) from e
        return _close_locked(folder, data, n)


def _close_locked(folder, data, n) -> list:
    stuck = []
    for kind in ("crop", "full", "after"):
        p = folder / f"{n:02d}-{kind}.png"
        try:
            p.unlink()
        except FileNotFoundError:
            pass
        except OSError:
            stuck.append(str(p))
    if stuck:
        return stuck
    data["marks"] = [m for m in data["marks"] if m["n"] != n]
    _write(folder, data)  # the mark is closed from here on
    if data["marks"]:
        return []
    # Last mark: drop the folder while still holding the lock; waiters
    # see a different inode (or none) and retry. A file that will not go
    # (Explorer, a stray subfolder) keeps the folder with its empty header,
    # put back unless an add_mark already started a fresh one.
    order = {"marks.json": 1, ".lock": 2}
    try:
        for f in sorted(folder.iterdir(), key=lambda f: order.get(f.name, 0)):
            f.unlink()
        folder.rmdir()
    except OSError:
        try:
            with open(folder / "marks.json", "x") as fh:
                json.dump(data, fh, indent=2)
        except OSError:
            pass
    return []
