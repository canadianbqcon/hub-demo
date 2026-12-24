"""The owner rule, shared by the conductor and the Workbench send-back hook.

Owner = the live claude PID named (`Owner PID:` / `owner_pid:`) by a .pending/ or
.handoff/ file whose `Slug:` / `slug:` field equals the slug exactly, or by the
.pending/ file that slug's build marker names (build_pending), narrowed to the one tab in charge
(_owners). `proc` is injectable so tests use a fake /proc tree.
"""
import json
import os
import re
import time
from pathlib import Path

_VAULT = Path(os.environ.get("CLAUDE_PROJECT_DIR") or "/app/demo-vault")
PID_RE = re.compile(r"^[ \t]*(?:\*\*)?owner[ _]pid:(?:\*\*)?[ \t]*\"?(\d+)", re.I | re.M)
SLUG_RE = re.compile(r"^[ \t]*(?:\*\*)?slug:(?:\*\*)?[ \t]*(.*?)[ \t]*$", re.I | re.M)
SESS_RE = re.compile(r"^[ \t]*(?:\*\*)?session[ _]?id:(?:\*\*)?[ \t]*\"?([0-9a-f-]{8,})", re.I | re.M)


def _is_claude(pid, proc):
    try:
        return (Path(proc) / str(pid) / "comm").read_text().strip() == "claude"
    except OSError:
        return False


def _live(pid, proc):
    """pid itself when it is a live claude, else the claude that resumed its session after a crash
    or reboot (Claude's sessions/<pid>.json outlives a killed process), else None (2026-12-15)."""
    if _is_claude(pid, proc):
        return int(pid)
    from marks import store as marks_store  # lazy: same import sources.py makes
    # a fake /proc tree in tests carries its own sessions dir, never the real one
    sessions = marks_store.SESSIONS if str(proc) == "/proc" else Path(proc) / "sessions"
    return marks_store.resumed_pid(marks_store._sid(pid, None, sessions), proc, sessions)


def _environ(pid, proc):
    try:
        raw = (Path(proc) / str(pid) / "environ").read_bytes()
    except OSError:
        return {}
    return dict(p.split("=", 1) for p in raw.decode(errors="ignore").split("\0") if "=" in p)


def build_pending(slug, vault=None):
    """Name of the .pending/ file the build marker for this slug names, if it still exists.
    The pending file's Slug is set at capture, before the build slug is picked, so the two can
    differ (catchup-skill vs catchup, 2026-11-22: the plan click opened a second tab while the
    owner lived); the marker is the one record joining them."""
    if not re.fullmatch(r"[\w][\w.-]*", slug or ""):
        return None
    vault = Path(vault or _VAULT)
    try:
        name = Path(json.loads((vault / ".claude" / ".build-mode" / f"{slug}.json").read_text())["pending_file"]).name
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return name if (vault / ".pending" / name).is_file() else None


def _head(text, name):
    m = re.search(rf"^{name}:[ \t]*\"?([^\"\n]*)", text, re.M)
    return m.group(1).split("#")[0].strip() if m else ""


def _job(slug, vault):
    """(ready text, [checklist text], [(name, text) of each handoff, oldest first]): every file of this job.
    A file is the job's when its slug field is this slug, the build slug an option set's build.txt names
    (a pick is filed under the set's name), or its build marker's .pending/ file or that file's own slug."""
    slugs, ready = {slug}, ""
    if re.fullmatch(r"[\w][\w.-]*", slug or ""):
        opt = vault / "data" / "workbench" / "options" / slug
        try:
            slugs.add((opt / "build.txt").read_text().strip() or slug)
        except OSError:
            pass
        try:
            # the set's handed-over stamp names the tab that built it (Stop hook vault-workbench-ready-stamp.py);
            # its files are usually closed in that same turn (2026-11-26 fin-tx-look-after)
            ready = (opt / "ready.txt").read_text(errors="ignore")
        except OSError:
            pass
    marked = {build_pending(s, vault) for s in slugs} - {None}

    def read(d):
        for f in sorted((vault / d).glob("*.md")):
            try:
                text = f.read_text(errors="ignore")
            except OSError:
                continue
            m = SLUG_RE.search(text)
            yield f.name, text, m.group(1).strip("\"'`* ") if m else None

    pend = [(t, s) for n, t, s in read(".pending") if n in marked or s in slugs]
    slugs |= {s for _, s in pend if s}
    hands = sorted(((n, t) for n, t, s in read(".handoff") if s in slugs),
                   key=lambda h: (_head(h[1], "created").replace("T", " "), h[0]))
    return ready, [t for t, _ in pend], hands


def _owners(slug, vault, proc):
    """{pid: set(session ids recorded)} of the live claude tabs in charge of this job: one, unless two
    checklists name two live tabs. A tab that handed the job off is out, claimed or not; then a checklist
    beats the newest handoff, which beats the option set's stamp (2026-12-24: an old handoff still naming
    the tab before last held a plan click for 1 h 44 min)."""
    ready, pend, hands = _job(slug, Path(vault or _VAULT))

    def live(texts):
        return {p for t in texts for m in PID_RE.findall(t) if (p := _live(int(m), proc))}

    out = set()  # tabs that handed the job on; walked oldest first, so a tab that got it back is in again
    for i, (_, text) in enumerate(hands):
        now, frm = live([text]), _head(text, "handed_from")
        writer = _live(int(frm), proc) if frm.isdigit() else None
        out -= now
        waiting = i == len(hands) - 1 and _head(text, "status") in ("unresumed", "relay-pending")
        if writer and writer not in now and (now or waiting):
            out.add(writer)
    pids = live(pend) - out
    for _, text in reversed(hands):
        pids = pids or live([text]) - out
    pids = pids or live([ready]) - out
    texts = [ready, *pend, *(t for _, t in hands)]
    return {p: {s for t in texts if p in live([t]) for s in SESS_RE.findall(t)} for p in pids}


def next_handoff(slug, vault=None, proc="/proc"):
    """For a job no live tab owns: ("moving", file) while its next tab is on the way, ("open", file) when a
    new tab should resume that handoff, (None, None) when there is none to resume. Newest handoff only."""
    from . import sources  # lazy: a hook loads this file alone, without its package
    vault = Path(vault or _VAULT)
    hands = _job(slug, vault)[2]
    if not hands:
        return None, None
    name, text = hands[-1]
    status = _head(text, "status")
    if status == "relay-pending":
        return "moving", name
    if status == "unresumed":
        try:
            fresh = time.time() - (vault / ".handoff" / name).stat().st_mtime < sources.WRITER_GRACE_S
        except OSError:
            fresh = True  # it just went away: look again next tick
        if fresh or f"Resume from .handoff/{name}" in sources._launched(proc):
            return "moving", name
        return "open", name
    return ("open", name) if status == "resumed" else (None, None)


def owner_pids(slug, vault=None, proc="/proc"):
    return sorted(_owners(slug, vault, proc))


def pane_of(pid, proc="/proc"):
    return _environ(pid, proc).get("HERDR_PANE_ID") or None


def claude_panes(proc="/proc"):
    """{pane_id: (pid, environ)} for every live claude process that carries a herdr pane."""
    try:
        pids = [p.name for p in Path(proc).iterdir() if p.name.isdigit()]
    except OSError:
        return {}
    out = {}
    for pid in pids:
        if _is_claude(pid, proc):
            env = _environ(pid, proc)
            if env.get("HERDR_PANE_ID"):
                out[env["HERDR_PANE_ID"]] = (int(pid), env)
    return out


def pid_of_pane(pane_id, proc="/proc"):
    """PID of the claude process whose environ carries HERDR_PANE_ID=<pane_id>, or None."""
    return (claude_panes(proc).get(pane_id) or (None,))[0]


def find_by_token(token, proc="/proc"):
    """Pane id of the claude process whose environ carries CONDUCTOR_ITEM=<token>."""
    return next((pane for pane, (_, env) in claude_panes(proc).items() if env.get("CONDUCTOR_ITEM") == token), None)


def owner_files(vault, pid):
    """[(".pending" | ".handoff", path, text)] for every file naming this pid as owner, .pending first."""
    out = []
    for d in (".pending", ".handoff"):
        for f in sorted((Path(vault) / d).glob("*.md")):
            try:
                text = f.read_text(errors="ignore")
            except OSError:
                continue
            if str(pid) in PID_RE.findall(text):
                out.append((d, f, text))
    return out


def resolve(slug, panes, vault=None, proc="/proc"):
    """('owner', pane) | ('none', None) | ('ambiguous', reason)."""
    found = _owners(slug, vault, proc)
    if not found:
        return "none", None
    if len(found) > 1:
        return "ambiguous", f"{len(found)} live owners for {slug}"
    (pid, sessions), = found.items()
    pane_id = pane_of(pid, proc)
    if not pane_id:
        return "ambiguous", f"owner pid {pid} has no herdr pane"
    pane = next((p for p in panes or [] if p.get("pane_id") == pane_id), None)
    if pane is None:
        return "ambiguous", f"pane {pane_id} is not listed by herdr"
    if pane.get("agent") != "claude":
        return "ambiguous", f"pane {pane_id} agent is {pane.get('agent')!r}, not claude"
    if sessions and (pane.get("agent_session") or {}).get("value") not in sessions:
        return "ambiguous", f"pane {pane_id} session does not match the owner file"
    return "owner", pane
