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
WORKBENCH_WAIT = re.compile(r"^Waiting on you on Workbench\b(?::\s*(\d+))?", re.I)
PLANNER = re.compile(r"^add to planner\?", re.I)
BOLD = re.compile(r"(?<![\w/\\*])\*\*(\S(?:.*?\S)?)\*\*")  # never the ** of a path or a sum
PLANNER_PICKS = ("Do now", "Add to planner", "Deny")
FENCE = re.compile(r"(`{3,}(?=[^`]*$)|~{3,})")
MARKER = re.compile(r"\s*(?:[-*+]|[0-9]{1,9}[.)])\s+(?=\S)")


def _code(lines):
    """For each line: None, or the column its code starts at when it stands inside a code block (the closing line too, the
    opening line not: that one is a bullet, an answer or a plain line like any other). Markdown's own fence rule: a block
    opens on a line of its own or right behind a bullet, and ends at a fence of the same kind at least as long, or with the
    list item that holds it. One left open ends at the next report label, so it never hides the questions."""
    out, items, mark, at, opened = [], [], "", 0, 0
    for n, line in enumerate(lines):
        text, indent = line.strip(), len(line) - len(line.lstrip())
        if mark and text and items and indent < items[-1]:
            mark = ""
        if mark:
            out.append(at)
            if len(text) >= len(mark) and not text.strip(mark[0]) and indent < at + 4:
                mark = ""
            continue
        out.append(None)
        if not text:
            continue
        while items and indent < items[-1]:
            items.pop()
        at = indent
        m = MARKER.match(line)
        while m:
            at = m.end()
            items.append(at)
            m = MARKER.match(line, at)
        m = FENCE.match(line, at)
        if m:
            mark, opened = m.group(1), n
    if mark:
        n = next((i for i in range(opened + 1, len(lines)) if LABEL.match(lines[i].strip())), None)
        if n is not None:
            out[n:] = _code(lines[n:])
    return out


def _prose(text):
    """The lines that are no code."""
    lines = text.split("\n")
    return [line for line, at in zip(lines, _code(lines)) if at is None]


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
        rest = BOLD.sub(r"\1", re.sub(r"^\*\*.+?\*\*\s*", "", text, count=1))
        title = _headline(text)
        if re.fullmatch(r"add to planner\??", title, re.I) and rest:
            m = re.match(r".+?[.!?](?=\s|$)", rest)
            title = f"Add to planner? {(m.group(0) if m else rest).strip()}"
        items.append({"section": section, "title": title, "text": text, "context": [], "picks": list(PLANNER_PICKS)})
        return
    items.append({"section": section, "title": _headline(text), "text": text, "context": [], "picks": []})


def _walk(answer):
    """(items, parts): the Options and Required items by parse.ts's rules, and every other line of the reply in the part
    of the page it belongs to. One walk makes both, so a line is never in neither (only a bare "none" is dropped).
    parts: body above the first label, the Changes and Notes text, the Workbench waits (a link, never buttons), loose
    (lines under Options or Required that belong to no item) and tail (what follows the report)."""
    items, parts = [], {"body": [], "changes": [], "notes": [], "wb": [], "loose": [], "tail": []}
    where, section, ctx_indent = "body", None, float("inf")
    owner = None  # what an indented line belongs to: "item", "wb", or None

    def ask(body):
        """One bullet, or the words beside a label."""
        nonlocal owner, ctx_indent
        ctx_indent, n = float("inf"), len(items)
        if WORKBENCH_WAIT.match(_headline(body)):
            parts["wb"].append(body.strip())
            owner = "wb"
            return
        _push(items, section, body)
        owner = "item" if len(items) > n else None
        if owner and FENCE.match(body):  # the ask is a code block: it opens here, and its lines follow
            items[-1]["context"].append(body.strip())

    def code(line):
        """A line of code goes where the line that opened its block went."""
        if owner == "wb":
            parts["wb"][-1] += " " + line.strip()
        elif owner is None:
            parts["loose"].append(line)
        else:
            last = items[-1]
            last["context"][-1] += "\n" + line
            if line.strip():  # an ask or an answer that is code is named by its first line
                if FENCE.match(last["title"]):
                    last["title"] = line.strip()
                elif last["picks"] and FENCE.match(last["picks"][-1]):
                    last["picks"][-1] = line.strip()[:80]

    lines = answer.split("\n")
    for raw, at in zip(lines, _code(lines)):
        line = raw.rstrip()
        indent = len(line) - len(line.lstrip())
        if at is not None and where == "ask":
            code(line[min(indent, at):])
            continue
        if at is not None:
            parts[where].append(raw)
            continue
        label = LABEL.match(line.strip())
        if label:
            kind, rest = label.group(1), label.group(2) or ""
            section = {"Options": "Option", "Required": "Required"}.get(kind)
            where = "ask" if section else kind.lower()
            if section:
                ask(rest)
            else:
                parts[where].append(rest.strip())
            continue
        if where != "ask":
            parts[where].append(raw)
            continue
        bullet, numbered = BULLET.match(line), NUMBERED.match(line)
        # a rule, a heading, or any other unindented line that is no bullet ends the asks ("Sources:" after Required)
        if re.match(r"^(---|#)", line.strip()) or (line and not indent and not bullet):
            where = "tail"
            parts["tail"].append(raw)
            continue
        if not line:
            continue
        if bullet and (not indent or owner is None):
            ask(bullet.group(1))
            continue
        if owner == "wb":  # lines under a Workbench wait belong to it
            parts["wb"][-1] += " " + line.strip()
            continue
        if owner is None:
            parts["loose"].append(line.strip())
            continue
        last = items[-1]
        # a planner ask's three answers are fixed; numbered lines under it are context
        fixed = last["section"] == "Option" and bool(PLANNER.match(last["title"]))
        if numbered and (indent > ctx_indent or fixed):
            last["context"].append(BOLD.sub(r"\1", line.strip()))
        elif numbered:
            body = numbered.group(1)
            last["picks"].append(_headline(body, 80))
            last["context"].append(f"{len(last['picks'])}. {BOLD.sub(r'\1', body).strip()}")
        elif bullet:  # an indented bullet is context for the item above it, not a decision of its own
            last["context"].append(bullet.group(1).strip())
            ctx_indent = min(ctx_indent, indent)
        else:  # a wrapped line or a code block goes on from the line above it
            if last["context"]:
                last["context"][-1] += "\n" + line.strip()
            else:
                last["context"].append(line.strip())
    return items, {k: v if k == "wb" else "\n".join(v).strip() for k, v in parts.items()}


def parse_report(answer):
    """Options and Required items of the report that ends a turn. See parse.ts for the rules."""
    return _walk(answer)[0]


def split_report(answer):
    """The page's cut of a reply: everything in it that is no item (_walk's parts). None when the reply has no label."""
    return _walk(answer)[1] if _has_report(answer) else None


def carry(events):
    """Gives each of Claude's messages its report and its questions: the page draws from the same parse the answer route checks."""
    for e in events:
        if e["k"] == "claude":
            items, parts = _walk(e["text"])
            e["items"], e["report"] = items, parts if _has_report(e["text"]) else None
    return events


def _has_report(text):
    return any(LABEL.match(line.strip()) for line in _prose(text))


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
    return not workbench_wait(text) and any(re.match(r"^\*\*Changes:\*\*", l.strip()) for l in _prose(text))


def workbench_wait(text):
    """How many things wait on Workbench: the counts of the Required lines and bullets whose headline starts "Waiting on
    you on Workbench" (parse_report drops these), one for a line with no count; 0 when there is none."""
    in_required, n = False, 0
    for raw in _prose(text):
        line = raw.rstrip()
        label = LABEL.match(line.strip())
        if label:
            in_required = label.group(1) == "Required"
            hit = in_required and WORKBENCH_WAIT.match(_headline(label.group(2) or ""))
            n += max(1, int(hit.group(1) or 1)) if hit else 0
            continue
        if re.match(r"^(---|#)", line.strip()) or (line and not re.match(r"^\s", line) and not BULLET.match(line)):
            in_required = False
            continue
        bullet = BULLET.match(line)
        hit = in_required and bullet and WORKBENCH_WAIT.match(_headline(bullet.group(1)))
        n += max(1, int(hit.group(1) or 1)) if hit else 0
    return n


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
