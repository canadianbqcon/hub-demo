"""Turn a pasted or dropped checklist into packing lists. Pure, no I/O.

`parse(content, filename)` reads Google Keep Takeout JSON, Todoist CSV, any
other CSV (first column), and text lines as pasted from Apple Notes, Reminders,
To Do, Notion and the like. Anything it does not recognise falls back to one
item per line; a `.json` that does not parse is an error, never JSON fragments.
"""

from __future__ import annotations

import csv
import io
import json
import re
from pathlib import PurePath

MAX_CONTENT = 60 * 1024   # inside the 64 KB request body, leaving room for JSON escaping
MAX_ITEMS = 500
MAX_TEXT = 200

# What a crew member starts with, written once per person.
STARTER = [
    {"name": "Travel", "items": ["ID or passport", "Wallet", "Phone", "Phone charger", "Headphones", "Keys"]},
    {"name": "Clothes", "items": ["Underwear", "Socks", "Shirts", "Pants or shorts", "Sleepwear", "Jacket", "Shoes"]},
    {"name": "Toiletries", "items": ["Toothbrush", "Toothpaste", "Deodorant", "Medications", "Sunscreen"]},
]


class ImportError_(ValueError):
    """The file could not be turned into a list; the message is shown as is."""


_UNREADABLE = "could not read that file"
_EMPTY = "nothing to import"

# One leading marker: a check box, a bullet or a number. '-' and '*' need a
# space after them so "-5C forecast" and "*" inside a word survive.
_MARKER = re.compile(
    r"""^(?:\[(?P<box>[ xX])\]
         |(?P<sym>[☐☑✓✔◦•])
         |[-*](?=\s)
         |\d+[.)](?=\s))\s*""",
    re.X,
)
_DONE = {"x", "X", "☑", "✓", "✔"}
_HEADING = re.compile(r"^#+\s+(.+)$")


def _strip_markers(line: str) -> tuple[str, bool]:
    line, checked = line.strip(), False
    while m := _MARKER.match(line):
        checked = checked or (m.group("box") or m.group("sym") or "") in _DONE
        line = line[m.end():]
    return line.strip(), checked


def _text_items(content: str) -> list[dict]:
    items, section = [], ""
    for raw in content.splitlines():
        if not raw.strip():
            continue
        if m := _HEADING.match(raw.strip()):
            section = m.group(1).strip().rstrip(":").strip()
            continue
        text, checked = _strip_markers(raw)
        if not text:
            continue
        if text.endswith(":") and not checked and len(text) > 1:
            section = text[:-1].strip()
            continue
        items.append({"text": text, "checked": checked, "section": section})
    return items


def _keep(content: str, name: str) -> tuple[str, list[dict]]:
    try:
        note = json.loads(content)
    except ValueError:
        raise ImportError_(_UNREADABLE) from None
    if not isinstance(note, dict):
        raise ImportError_(_UNREADABLE)
    raw_title = note.get("title")
    title = raw_title if isinstance(raw_title, str) else ""
    if isinstance(note.get("listContent"), list):
        items = [
            {"text": str(r["text"]).strip(), "checked": bool(r.get("isChecked")), "section": ""}
            for r in note["listContent"]
            if isinstance(r, dict) and isinstance(r.get("text"), str) and r["text"].strip()
        ]
    elif isinstance(note.get("textContent"), str):
        items = _text_items(note["textContent"])
    else:
        raise ImportError_(_UNREADABLE)
    return title.strip() or name, items


def _csv_items(content: str) -> list[dict]:
    try:
        rows = [r for r in csv.reader(io.StringIO(content)) if any(c.strip() for c in r)]
    except csv.Error:
        raise ImportError_(_UNREADABLE) from None
    if not rows:
        return []
    head = [c.strip().upper() for c in rows[0]]
    if "TYPE" in head and "CONTENT" in head:   # Todoist: indent is flattened on purpose
        col = {h: i for i, h in enumerate(head)}

        def cell(r, h):
            i = col.get(h)
            return r[i].strip() if i is not None and i < len(r) else ""

        items, section = [], ""
        for r in rows[1:]:
            kind, text = cell(r, "TYPE").lower(), cell(r, "CONTENT")
            if kind == "section":
                section = text
            elif kind == "task" and text:
                item = {"text": text, "checked": False, "section": section}
                if note := cell(r, "DESCRIPTION"):
                    item["note"] = note
                items.append(item)
        return items
    if rows[0][0].strip().lower() in ("item", "name", "text", "task"):
        rows = rows[1:]
    return [{"text": r[0].strip(), "checked": False, "section": ""} for r in rows if r[0].strip()]


def parse(content: str, filename: str = "") -> dict:
    """Returns {"lists": [{name, items}], "kept": int, "cut": int}.

    `cut` counts items dropped past the 500 cap plus item texts shortened to
    200 characters. Raises ImportError_ for an unreadable or empty file.
    """
    if not isinstance(content, str):
        raise ImportError_(_UNREADABLE)
    content = content[:MAX_CONTENT]
    stem = PurePath(filename or "").stem.strip()
    ext = PurePath(filename or "").suffix.lower()
    name = stem or "Imported list"
    if ext == ".json":
        name, items = _keep(content, name)
    elif ext == ".csv":
        items = _csv_items(content)
    else:
        items = _text_items(content)
    cut = max(0, len(items) - MAX_ITEMS)
    items = items[:MAX_ITEMS]
    for it in items:
        if len(it["text"]) > MAX_TEXT:
            it["text"] = it["text"][:MAX_TEXT].rstrip()
            cut += 1
    if not items:
        raise ImportError_(_EMPTY)
    return {"lists": [{"name": name, "items": items}], "kept": len(items), "cut": cut}
