"""The one reader of numbered answer lines ("1. **Label (Recommended)** why"), for interview topics
(workbench/store.py) and held marks (marks/store.py). The server sends its result as `choices`, and
the Workbench page and drawer draw from that, so nothing on screen parses answers a second way
(2026-12-08 reframe of drawer findings 14 and 27). tests/test_workbench_live.py covers it.
"""

from __future__ import annotations

import re

_CHOICE = re.compile(r"^(\d+)[.)]\s+(.*)$")
_PICK = re.compile(r"\s*\((?:my pick|recommended)\)\s*", re.I)
_BOLD = re.compile(r"^\*\*(.+?)\*\*\s*(.*)$")
_ANSWER_LINE = re.compile(r"^answer\s+\d", re.I)


def _lines(text) -> list:
    """Each non-empty trimmed line; a list of strings counts as its lines joined."""
    if isinstance(text, (list, tuple)):
        text = "\n".join(str(x) for x in text)
    return [ln.strip() for ln in re.split(r"\n+", str(text or "")) if ln.strip()]


def choices_of(text) -> list:
    """[{n, label, text, full, rec}] for every numbered line; [] when none is numbered."""
    out = []
    for ln in _lines(text):
        m = _CHOICE.match(ln)
        if not m:
            continue
        t = re.sub(r"\s+\*\*", "**", _PICK.sub(" ", m.group(2), count=1), count=1).strip()
        b = _BOLD.match(t)
        label, rest = (b.group(1).strip(), b.group(2)) if b else (None, t)
        out.append({"n": m.group(1), "label": label, "text": rest,
                    "full": f"{label}{': ' + rest if rest else ''}" if label else rest,
                    "rec": bool(_PICK.search(m.group(2)))})
    return out


def other_lines(text, drop_answer_line=False) -> list:
    """The lines that are not choices (a question's facts); drop_answer_line also drops a closing
    "Answer 1, 2 or 3." line, as a held mark's question shows it."""
    return [ln for ln in _lines(text) if not _CHOICE.match(ln) and not (drop_answer_line and _ANSWER_LINE.match(ln))]


if __name__ == "__main__":
    c = choices_of(["Keep it", "1. **Rebuild (Recommended)** removes the cause", "2) Patch"])
    assert [x["n"] for x in c] == ["1", "2"] and c[0]["label"] == "Rebuild" and c[0]["rec"] and not c[1]["rec"]
    assert c[0]["full"] == "Rebuild: removes the cause" and c[1]["full"] == "Patch" and c[1]["label"] is None
    assert choices_of(["intro\n1. a", "b"])[0]["text"] == "a"  # an embedded newline is two lines (finding 27)
    assert choices_of("1.x") == [] and other_lines("q\n1. a\nAnswer 1 or 2.", True) == ["q"]
    print("ok")
