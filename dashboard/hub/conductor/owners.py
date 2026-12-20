"""The owner rule, shared by the conductor and the Workbench send-back hook.

Owner = the live claude PID named (`Owner PID:` / `owner_pid:`) by a .pending/ or
.handoff/ file whose `Slug:` / `slug:` field equals the slug exactly, or by the
.pending/ file that slug's build marker names (build_pending). `proc` is
injectable so tests use a fake /proc tree.
"""
import json
import os
import re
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


def _owners(slug, vault, proc):
    """{pid: set(session ids recorded)} for live claude PIDs named by files with this exact slug,
    or by the pending file this slug's build marker names."""
    vault = Path(vault or _VAULT)
    # A design pick is filed under its option-set name; the owning file carries the
    # build slug the set's build.txt names, so both count as this slug.
    slugs = {slug}
    try:
        build = (vault / "data" / "workbench" / "options" / slug / "build.txt").read_text().strip()
        if build:
            slugs.add(build)
    except OSError:
        pass
    marked = {build_pending(s, vault) for s in slugs} - {None}
    found = {}
    # the set's handed-over stamp names the tab that built it (Stop hook vault-workbench-ready-stamp.py);
    # the .pending/.handoff file is usually closed in that same turn, so without this a click on a
    # finished build found no owner and opened a new tab (2026-11-26 fin-tx-look-after)
    if re.fullmatch(r"[\w][\w.-]*", slug or ""):
        try:
            text = (vault / "data" / "workbench" / "options" / slug / "ready.txt").read_text(errors="ignore")
        except OSError:
            text = ""
        for p in PID_RE.findall(text):
            if live := _live(int(p), proc):
                found.setdefault(live, set()).update(SESS_RE.findall(text))
    for d in (".pending", ".handoff"):
        for f in (vault / d).glob("*.md"):
            try:
                text = f.read_text(errors="ignore")
            except OSError:
                continue
            m = SLUG_RE.search(text)
            if not (d == ".pending" and f.name in marked) and (not m or m.group(1).strip("\"'`* ") not in slugs):
                continue
            for p in PID_RE.findall(text):
                if live := _live(int(p), proc):
                    found.setdefault(live, set()).update(SESS_RE.findall(text))
    return found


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
