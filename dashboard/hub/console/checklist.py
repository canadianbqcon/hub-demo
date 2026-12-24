"""The checklist strip: the .pending/*.md file a session owns, read as title and plan steps."""
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

_OWNER = re.compile(r"^\*\*Owner PID:\*\*\s*(\d+)", re.M)
_STEP = re.compile(r"^- \[([ xX])\]\s+(.*)$")
_REASON = re.compile(r"^\s+[-*]\s+(.*)$")
_pool = ThreadPoolExecutor(8, "checklist")


def _read(text):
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


def newest(vault):
    """Owner pid -> the checklist of its pending file, the one changed last when it has several."""
    def look(path):
        try:
            return path.stat().st_mtime, path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return 0, ""

    owned = {}
    # side by side: on the Windows drive the waiting is what takes the time
    for at, text in sorted(_pool.map(look, (Path(vault) / ".pending").glob("*.md"))):
        m = _OWNER.search(text)
        if m:
            owned[int(m.group(1))] = text
    return {pid: _read(text) for pid, text in owned.items()}


def unticked(vault):
    """Steps left per owner pid, over all its pending files; None when one of the files cannot be read."""
    left = {}
    for path in (Path(vault) / ".pending").glob("*.md"):
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except FileNotFoundError:  # deleted since the folder was read
            continue
        except OSError:
            return None
        m = _OWNER.search(text)
        if m:
            left[int(m.group(1))] = left.get(int(m.group(1)), 0) + sum(not s["done"] for s in _read(text)["steps"])
    return left
