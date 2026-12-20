"""Python port of the report-decisions mod's parse.ts (parseReport and friends).

Source: ~/.claude-dotfiles/mods/report-decisions/hooks/parse.ts. Every case in its parse.test.ts is
carried over to tests/test_console_report.py. liftOut is terminal drawing and is not ported.

An item is a dict: {"section": "Option" | "Required", "title", "text", "context": [str], "picks": [str]}.
A message is a dict: {"role", "text", "toolResults"}; a choice is {"verdict", "pick", "note"}.
"""
import re

LABEL = re.compile(r"^\*\*(Changes|Notes|Options|Required):\*\*\s*(.*)$")
BULLET = re.compile(r"^\s*[-*]\s+(.*)$")
HEADLINE = re.compile(r"^\*\*(.+?)\*\*\s*(.*)$")
NUMBERED = re.compile(r"^\s+[0-9]+[.)]\s+(.*)$")
WORKBENCH_WAIT = re.compile(r"^Waiting on you on Workbench\b", re.I)
PLANNER = re.compile(r"^add to planner\?", re.I)
PLANNER_PICKS = ("Do now", "Add to planner", "Deny")


def _headline(text, mx=None):
    """A row title wraps, so it is kept whole; only a pick button (mx=80) is capped."""
    m = HEADLINE.match(text.strip())
    head = (m.group(1) if m else text.strip())
    head = re.sub(r"[.:]$", "", head)
    return head[:mx] if mx else head


def _push(items, section, body):
    text = body.strip()
    if not text or re.fullmatch(r"none\.?", text, re.I):
        return
    # a Workbench wait is answered only on Workbench: it stays in Required as text, never a row
    if WORKBENCH_WAIT.match(_headline(text)):
        return
    # "Add to planner?" offers three answers, not yes/no; a bare headline takes the first sentence
    if section == "Option" and PLANNER.match(_headline(text)):
        rest = re.sub(r"\*\*", "", re.sub(r"^\*\*.+?\*\*\s*", "", text, count=1))
        title = _headline(text)
        if re.fullmatch(r"add to planner\??", title, re.I) and rest:
            m = re.match(r".+?[.!?](?=\s|$)", rest)
            title = f"Add to planner? {(m.group(0) if m else rest).strip()}"
        items.append({"section": section, "title": title, "text": text, "context": [], "picks": list(PLANNER_PICKS)})
        return
    items.append({"section": section, "title": _headline(text), "text": text, "context": [], "picks": []})


def parse_report(answer):
    """Options and Required items of the report that ends a turn. See parse.ts for the rules."""
    items = []
    section = None
    ctx_indent = float("inf")
    dropped = False
    for raw in answer.split("\n"):
        line = raw.rstrip()
        label = LABEL.match(line.strip())
        if label:
            section = {"Options": "Option", "Required": "Required"}.get(label.group(1))
            if section:
                _push(items, section, label.group(2) or "")
            dropped = bool(section) and bool(WORKBENCH_WAIT.match(_headline(label.group(2) or "")))
            ctx_indent = float("inf")
            continue
        if not section:
            continue
        if re.match(r"^(---|#)", line.strip()):
            section = None
            continue
        # any other unindented line that is not a bullet ends the report ("Sources:" after Required)
        if line and not re.match(r"^\s", line) and not BULLET.match(line):
            section = None
            continue
        # lines under a dropped Workbench wait belong to it
        if dropped and re.match(r"^\s", line):
            continue
        last = items[-1] if items else None
        indent = len(line) - len(line.lstrip())
        numbered = NUMBERED.match(line)
        # a planner ask's three answers are fixed; numbered lines under it are context
        fixed = bool(last) and bool(PLANNER.match(last["title"])) and last["section"] == "Option"
        same = bool(last) and last["section"] == section
        if numbered and same and (indent > ctx_indent or fixed):
            last["context"].append(line.strip().replace("**", ""))
            continue
        if numbered and same:
            body = numbered.group(1)
            last["picks"].append(_headline(body, 80))
            last["context"].append(f"{len(last['picks'])}. {body.replace('**', '').strip()}")
            continue
        bullet = BULLET.match(line)
        if not bullet:
            continue
        # an indented bullet is context for the item above it, not a decision of its own
        if re.match(r"^\s", line) and same:
            last["context"].append(bullet.group(1).strip())
            ctx_indent = min(ctx_indent, indent)
        else:
            dropped = bool(WORKBENCH_WAIT.match(_headline(bullet.group(1))))
            _push(items, section, bullet.group(1))
            ctx_indent = float("inf")
    return items


def split_report(answer):
    """The page's cut of a reply, by parse_report's own rules for where a label starts and where the asks end:
    body above the first label, the Changes and Notes text, the Workbench waits (a link, never buttons) and the
    lines after the report. The asks themselves are parse_report's items. None when the reply has no label."""
    if not _has_report(answer):
        return None
    out = {"body": [], "changes": [], "notes": [], "wb": [], "tail": []}
    where, dropped = "body", False
    for raw in answer.split("\n"):
        line = raw.rstrip()
        label = LABEL.match(line.strip())
        if label:
            kind, rest = label.group(1), (label.group(2) or "").strip()
            where = {"Changes": "changes", "Notes": "notes"}.get(kind, "ask")
            dropped = where == "ask" and bool(WORKBENCH_WAIT.match(_headline(rest)))
            if where != "ask":
                out[where].append(rest)
            elif dropped:
                out["wb"].append(rest)
            continue
        if where != "ask":
            out[where].append(raw)
            continue
        if re.match(r"^(---|#)", line.strip()) or (line and not re.match(r"^\s", line) and not BULLET.match(line)):
            where = "tail"  # parse_report's end of the asks
            out["tail"].append(raw)
            continue
        bullet = BULLET.match(line)
        if bullet and not re.match(r"^\s", line):
            dropped = bool(WORKBENCH_WAIT.match(_headline(bullet.group(1))))
            if dropped:
                out["wb"].append(bullet.group(1).strip())
        elif dropped and line.strip():
            out["wb"][-1] += " " + line.strip()  # lines under a Workbench wait belong to it
    return {k: v if k == "wb" else "\n".join(v).strip() for k, v in out.items()}


def _has_report(text):
    return any(LABEL.match(line.strip()) for line in text.split("\n"))


def report_for_turn(answer, messages):
    """The report of this turn: the answer's own if it asks something, else the newest reply this
    turn that does (a Stop-hook retry ends on a reply with no questions), until he types."""
    if _has_report(answer) and parse_report(answer):
        return answer
    quiet = answer if _has_report(answer) else ""
    for m in reversed(messages):
        text = m.get("text") or ""
        if m.get("role") == "user":
            if m.get("toolResults") or text.startswith("Stop hook feedback"):
                continue
            break
        if m.get("role") == "assistant" and _has_report(text):
            if parse_report(text):
                return text
            quiet = quiet or text
    return quiet


def is_full_report(text):
    """A report with a Changes line ends a finished process; a Workbench wait means parked, not finished."""
    return not workbench_wait(text) and any(re.match(r"^\*\*Changes:\*\*", l.strip()) for l in text.split("\n"))


def workbench_wait(text):
    """True when a Required line or bullet headline starts "Waiting on you on Workbench" (parse_report drops these)."""
    in_required = False
    for raw in text.split("\n"):
        line = raw.rstrip()
        label = LABEL.match(line.strip())
        if label:
            in_required = label.group(1) == "Required"
            if in_required and WORKBENCH_WAIT.match(_headline(label.group(2) or "")):
                return True
            continue
        if re.match(r"^(---|#)", line.strip()) or (line and not re.match(r"^\s", line) and not BULLET.match(line)):
            in_required = False
            continue
        bullet = BULLET.match(line)
        if in_required and bullet and WORKBENCH_WAIT.match(_headline(bullet.group(1))):
            return True
    return False


def compose_decisions(items, choices):
    """The prompt the strip's Send button submits, one line per item in report order."""
    out = []
    for i, item in enumerate(items):
        c = choices[i] if i < len(choices) and choices[i] else {}
        pick, verdict_in, note_in = c.get("pick"), c.get("verdict"), (c.get("note") or "")
        picked = item["picks"][pick] if pick is not None and 0 <= pick < len(item["picks"]) else None
        yes_no = not item["picks"]
        if picked:
            verdict = f'PICKED "{picked}"'
        elif yes_no and verdict_in == "approve":
            verdict = "APPROVED"
        elif yes_no and verdict_in == "deny":
            verdict = "DENIED"
        elif verdict_in == "other" or note_in.strip():
            verdict = "OTHER"
        else:
            verdict = "NO DECISION"
        note = f" Note: {note_in.strip()}" if note_in.strip() else ""
        stop = "" if re.search(r"[?.!]$", item["title"]) else "."
        out.append(f"- {verdict} ({item['section']}) {item['title']}{stop}{note}")
    return "Report decisions (from the decision strip, act on these without asking again; OTHER = answer the note, then ask again):\n" + "\n".join(out)
