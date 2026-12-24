"""The report that ends a reply, read for the page: its questions with their answers, and everything else by part.

markdown-it finds the lists, the code and the bold text; what makes a list a question is this file's. The rules are those of the
report-decisions mod's parse.ts (~/.claude-dotfiles/mods/report-decisions/hooks/), and every case of its parse.test.ts is in
tests/test_console_report.py.

An item is a dict: {"section": "Option" | "Required", "title", "text", "rest", "context": [str], "picks": [str]}: text is the
ask's first line, rest what stands behind its headline.
A choice is {"verdict", "pick", "note"}.
"""
import logging
import re
from functools import lru_cache

from markdown_it import MarkdownIt
from markdown_it.rules_block import fence
from markdown_it.rules_inline import emphasis
from markdown_it.tree import SyntaxTreeNode

LABEL = re.compile(r"^\*\*(Changes|Notes|Options|Required):\*\*\s*(.*)$")
WORKBENCH_WAIT = re.compile(r"^Waiting on you on Workbench\b(?::\s*(\d+))?", re.I)
PLANNER = re.compile(r"^add to planner\?", re.I)
PLANNER_PICKS = ("Do now", "Add to planner", "Deny")
LISTS = ("bullet_list", "ordered_list")


def _indent(line):
    return len(line) - len(line.lstrip())


# Where a reply and Markdown's standard differ

def _line(state, n):
    return state.src[state.bMarks[n] + state.tShift[n]:state.eMarks[n]].strip()


def _outdented(state, start, end, silent):
    """A line left of its list item is no part of it: "Sources:" under the last answer, a label under the last question."""
    return silent and state.sCount[start] < state.blkIndent


def _fence(state, start, end, silent):
    """Code lines left of the item that holds the block are still code when the block is closed in its own column, before
    the next question or label. The standard ends the item there, and the closing fence then opens a block over the answers."""
    mark = re.match(r"`{3,}|~{3,}", _line(state, start))
    if mark and not silent:
        for n in range(start + 1, state.lineMax):
            text, out = _line(state, n), state.sCount[n] < state.blkIndent
            if LABEL.match(text) or (out and not state.sCount[n] and re.match(r"[-*+]\s", text)):
                break
            if len(text) >= len(mark[0]) and not text.strip(mark[0][0]) and state.sCount[n] == state.sCount[start]:
                for i in range(start + 1, n):
                    state.sCount[i] = max(state.sCount[i], state.blkIndent)
                break
    return fence(state, start, end, silent)


def _stars(state, silent):
    """Stars right behind a letter or a slash open nothing: a path or a sum keeps them (src/**/a, 2**3)."""
    n, before = len(state.delimiters), state.src[max(0, state.pos - 1):state.pos]
    ok = emphasis.tokenize(state, silent)
    if re.match(r"[\w/\\]", before):
        for d in state.delimiters[n:]:
            d.open = False
    return ok


MD = MarkdownIt("commonmark", {"html": False})
MD.disable(["code", "reference", "lheading", "html_block", "newline", "escape", "entity", "autolink", "link", "image", "html_inline"])
MD.block.ruler.before("fence", "outdented", _outdented, {"alt": ["paragraph"]})
MD.block.ruler.at("fence", _fence, {"alt": ["paragraph", "reference", "blockquote", "list"]})
MD.inline.ruler.at("emphasis", _stars)


# Words

def _write(tokens, bold=False):
    """Tokens as the text they were read from; without `bold`, the ** around bold words are left out."""
    out = []
    for t in tokens:
        if t.type == "code_inline":
            out.append(t.markup + t.content + t.markup)
        elif t.type == "text":
            out.append(t.content)
        elif bold or t.markup != "**":
            out.append(t.markup)
    return "".join(out)


def _cut(text):
    """(headline, rest): the bold words a line opens with and what follows them; the whole line and "" when it has none."""
    tokens = [t for t in MD.parseInline(text.strip())[0].children if t.type != "text" or t.content]
    if tokens and tokens[0].type == "strong_open" and tokens[0].markup == "**":
        end = next(i for i, t in enumerate(tokens) if t.type == "strong_close" and t.level == tokens[0].level)
        head, rest = _write(tokens[1:end]), _write(tokens[end + 1:], True).strip()
    else:
        head, rest = _write(tokens), ""
    return re.sub(r"[.:]$", "", head), rest


def _plain(text):
    return _write(MD.parseInline(text)[0].children)


# Questions

class _Asks:
    """The Options or Required lines of a report, read into its items and parts."""

    def __init__(self, lines, section, items, parts):
        self.lines, self.section, self.items, self.parts = lines, section, items, parts
        self.waits = 0
        owner, col = None, 0  # what an indented line belongs to: an item, "wb", or None
        for node in SyntaxTreeNode(MD.parse("\n".join(lines))).children:
            if node.type == "bullet_list":
                for li in node.children:
                    indent = _indent(lines[li.map[0]])
                    if owner is not None and indent > col:
                        self.under(owner, [li])
                    else:
                        owner, col = self.ask(li), indent
                continue
            for n in range(*node.map):  # a rule, a heading or any other line at the left edge ends the asks
                if lines[n].strip() and not _indent(lines[n]):
                    if n > node.map[0]:
                        self.under(owner, [], lines[node.map[0]:n])
                    parts["tail"] += lines[n:]
                    return
                if node.type == "fence":
                    break
            self.under(owner, [node])

    def raw(self, node):
        """A block's lines; code keeps its shape from the column its block opens at."""
        a, b = node.map
        if node.type != "fence":
            return [line.strip() for line in self.lines[a:b] if line.strip()]
        at = self.lines[a].index(node.markup)
        return [self.lines[a][at:].rstrip()] + [line[min(_indent(line), at):].rstrip() for line in self.lines[a + 1:b]]

    def first(self, li):
        """(the first line of a list item, its other lines, the blocks under it)"""
        kids = li.children
        if kids and kids[0].type == "paragraph":
            line, *more = [x.strip() for x in kids[0].children[0].content.split("\n")]
            return line, more, kids[1:]
        if kids and kids[0].type == "fence":
            line, *more = self.raw(kids[0])
            return line, more, kids[1:]
        return self.behind(li), [], kids

    def behind(self, li):
        return re.sub(r"^\s*(?:[-*+]|\d{1,9}[.)])(?:\s+|$)", "", self.lines[li.map[0]]).strip()

    def name(self, li, line):
        """What an ask or an answer is called: its headline, or the first line of the code it is."""
        kid = li.children[0] if li.children else None
        while kid is not None and kid.type in LISTS:
            kid = kid.children[0].children[0] if kid.children[0].children else None
        code = kid.content.strip().split("\n")[0].strip() if kid is not None and kid.type == "fence" else ""
        return (code, "") if code else _cut(line)

    def ask(self, li):
        line, more, kids = self.first(li)
        title, rest = self.name(li, line)
        wait = WORKBENCH_WAIT.match(title)
        if wait:  # answered only on Workbench: a link, never a question
            self.parts["wb"].append({"title": title, "text": line})
            self.waits += max(1, int(wait[1] or 1)) if self.section == "Required" else 0
            self.under("wb", [], self.lines[li.map[0] + 1:li.map[1]])
            return "wb"
        if not line or re.fullmatch(r"none\.?", line, re.I):
            self.under(None, [], self.lines[li.map[0] + 1:li.map[1]])
            return None
        item = {"section": self.section, "title": title, "text": line, "rest": rest, "context": [], "picks": []}
        self.items.append(item)
        if self.section == "Option" and PLANNER.match(title):  # three fixed answers; a bare headline takes the first sentence
            item["picks"] = list(PLANNER_PICKS)
            said = re.match(r".+?[.!?](?=\s|$)|.+", rest) if re.fullmatch(r"add to planner\??", title, re.I) else None
            if said:
                item["title"], item["rest"] = f"Add to planner? {_plain(said[0]).strip()}", rest[said.end():].strip()
        if kids and kids[0] is li.children[0]:  # a list on the ask's own line: words, not answers
            self.points(item["context"], kids[:1])
            kids = kids[1:]
        elif li.children and li.children[0].type == "fence":
            item["context"].append("\n".join([line, *more]))
            more = []
        self.under(item, kids, more)
        return item

    def under(self, owner, nodes, lines=None):
        """Lines and blocks that stand below something go with it."""
        if not isinstance(owner, dict):
            words = lines if lines is not None else [x for n in nodes for x in self.lines[n.map[0]:n.map[1]]]
            words = [w.strip() for w in words if w.strip()]
            if owner == "wb":
                self.parts["wb"][-1]["text"] = " ".join([self.parts["wb"][-1]["text"], *words])
            else:
                self.parts["loose"] += words
            return
        context = owner["context"]
        if lines:
            self.join(context, lines)
        fixed = owner["section"] == "Option" and PLANNER.match(owner["title"])
        for node in nodes:
            if node.type == "ordered_list" and not fixed:
                for li in node.children:
                    line, _, _ = self.first(li)
                    owner["picks"].append(self.name(li, line)[0][:80])
                    self.point(context, li, f"{len(owner['picks'])}. ")
            elif node.type in LISTS or node.type == "list_item":
                self.points(context, [node])
            else:
                self.join(context, self.raw(node))

    def join(self, context, lines):
        if context:
            context[-1] = "\n".join([context[-1], *lines])
        elif lines:
            context.append("\n".join(lines))

    def points(self, context, nodes):
        for node in nodes:
            for li in [node] if node.type == "list_item" else node.children:
                numbered = node.type == "ordered_list"
                self.point(context, li, f"{li.info}{li.markup} " if numbered else "")

    def point(self, context, li, number):
        line, more, kids = self.first(li)
        if kids and kids[0] is li.children[0]:
            n = len(context)
            self.points(context, kids[:1]) if kids[0].type in LISTS else context.append("\n".join(self.raw(kids[0])))
            context[n:n + 1] = [number + x for x in context[n:n + 1]]
            kids = kids[1:]
        elif line:
            code = li.children[0].type == "fence"
            context.append("\n".join([number + (_plain(line) if number and not code else line), *more]))
        for kid in kids:
            self.points(context, [kid]) if kid.type in LISTS else self.join(context, self.raw(kid))


# Reports

def _labels(lines):
    """The numbers of the lines that are report labels; one inside code is not. A block left open ends at the next label,
    so it never hides the questions."""
    if not any(LABEL.match(line.strip()) for line in lines):
        return []
    code = set()
    for t in MD.parse("\n".join(lines)):
        if t.type != "fence":
            continue
        a, b = t.map
        end = lines[b - 1].strip()
        closed = b - a > 1 and len(end) >= len(t.markup) and not end.strip(t.markup[0])
        cut = None if closed else next((n for n in range(a + 1, len(lines)) if LABEL.match(lines[n].strip())), None)
        if cut is not None and cut < b:
            return [n for n in range(a) if n not in code and LABEL.match(lines[n].strip())] + [cut + n for n in _labels(lines[cut:])]
        code.update(range(a, b))
    return [n for n, line in enumerate(lines) if n not in code and LABEL.match(line.strip())]


@lru_cache(maxsize=256)  # one reply is asked about by the page, the row and the answer route; nobody writes into the result
def _read(answer):
    """(items, parts, labels, waits): the questions, every other line of the reply in the part of the page it belongs to (only
    a bare "none" is dropped), the labels it has, and how many things wait on Workbench.
    parts: body above the first label, the Changes and Notes text, wb (Workbench waits: {title, text}), loose (lines under Options or Required
    that belong to no question) and tail (what follows the report)."""
    lines, items, waits, names = answer.split("\n"), [], 0, []
    parts = {"body": [], "changes": [], "notes": [], "wb": [], "loose": [], "tail": []}
    at = _labels(lines)
    parts["body"] = lines[:at[0]] if at else lines
    for n, end in zip(at, at[1:] + [len(lines)]):
        kind, rest = LABEL.match(lines[n].strip()).groups()
        names.append(kind)
        below = lines[n + 1:end]
        if kind in ("Options", "Required"):  # words beside the label are its first bullet
            waits += _Asks(["- " + rest, *below] if rest.strip() else below, "Option" if kind == "Options" else kind, items, parts).waits
        else:
            parts[kind.lower()] += [rest.strip(), *below]
    return items, {k: v if k == "wb" else "\n".join(v).strip() for k, v in parts.items()}, names, waits


def _walk(answer):
    """_read, for a reply it can read. One it trips over is shown as plain text: it must never stop the tab from updating."""
    try:
        return _read(answer)
    except Exception:
        logging.getLogger(__name__).exception("a report could not be read")
        return [], None, [], 0


def parse_report(answer):
    """Options and Required items of the report that ends a turn."""
    return _walk(answer)[0]


def carry(events):
    """Gives each of Claude's messages its report and its questions: the page draws from the same parse the answer route checks."""
    for e in events:
        if e["k"] == "claude":
            items, parts, names, _ = _walk(e["text"])
            e["items"], e["report"] = items, parts if names else None
    return events


def has_report(text):
    return bool(_walk(text)[2])


def is_full_report(text):
    """A report with a Changes line ends a finished process; a Workbench wait means parked, not finished."""
    _, _, names, waits = _walk(text)
    return "Changes" in names and not waits


def workbench_wait(text):
    """How many things wait on Workbench: the counts of the Required asks headed "Waiting on you on Workbench", one for an ask
    with no count; 0 when there is none."""
    return _walk(text)[3]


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
