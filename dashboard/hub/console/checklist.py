"""The checklist strip: the .pending/*.md file a session owns, read as title and plan steps."""
import re
from pathlib import Path

_OWNER = re.compile(r"^\*\*Owner PID:\*\*\s*(\d+)", re.M)
_STEP = re.compile(r"^- \[([ xX])\]\s+(.*)$")
_REASON = re.compile(r"^\s+[-*]\s+(.*)$")


def _read(path):
    text = path.read_text(encoding="utf-8", errors="replace")
    title = ""
    steps = []
    in_plan = False
    for line in text.split("\n"):
        line = line.rstrip()
        if line.startswith("# ") and not title:
            title = re.sub(r"^Pending:\s*", "", line[2:].strip())
        elif line.startswith("## "):
            in_plan = line[3:].strip().lower() == "plan"
        elif in_plan:
            step = _STEP.match(line)
            if step:
                steps.append({"t": step.group(2).strip(), "done": step.group(1) != " ", "why": []})
                continue
            reason = _REASON.match(line)
            if reason and steps:
                steps[-1]["why"].append(reason.group(1).strip())
    return {"title": title, "steps": steps}


def for_pid(pid, vault):
    """Checklist of the pending file whose Owner PID is pid (newest by change time), else None."""
    owned = []
    for path in (Path(vault) / ".pending").glob("*.md"):
        try:
            m = _OWNER.search(path.read_text(encoding="utf-8", errors="replace"))
            if m and int(m.group(1)) == int(pid):
                owned.append((path.stat().st_mtime, path))
        except OSError:
            continue
    return _read(max(owned)[1]) if owned else None
