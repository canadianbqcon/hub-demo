"""The Console's live state: what every open Claude tab says and does right now, held in this program's memory.

Several threads fill it, so a slow source holds up only itself: the main loop (session, title and conversation files),
the process reader, the herdr listener, the checklist reader, the reader of the terminal's box and the one of all saved
conversations (past.py), which says what job a tab belongs to. The add-on's posts come in through feed().
Each reads outside the lock and applies inside it. A page waits for a new version number, takes the whole state and
is sent what changed since the one it has (diff), so nothing is queued or replayed.
A tab is its Claude process (pid and start time). The session id is a value it has now; /clear changes the value.
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
import uuid
from collections import Counter
from contextlib import contextmanager
from itertools import takewhile
from pathlib import Path

from conductor import herdr
from console import checklist, hsock, past, permissions, procs, record, report, transcript, usage
from vault_path import is_sandbox, vault_root
import workload

VAULT = vault_root()
TITLES = Path.home() / ".claude" / "terminal-title-state"  # written by the title hook about 1 s after he sends
CLAUDE_SETTINGS = Path.home() / ".claude" / "settings.json"
RANK = {"waiting on you": 0, "working": 1, "finished": 2, "idle": 3}
TICK = 0.1  # seconds between two looks at the files of a tab a page shows
REST = 700  # ms between two looks at any other tab's: a new title is on the list within 1 s
PROC_EVERY, LIST_EVERY, BOX_EVERY = 0.5, 3.0, 0.5  # seconds
BOX_FRESH, BOX_REST = 30_000, 10_000  # ms after its newest entry or turn a tab no page shows has its box read every round; between two looks after that
ROOM_EVERY = 60.0  # seconds between two looks for a finished tab to close while memory is short
JOBS_EVERY = 60.0  # seconds; what changes a job asks for a round itself (wake_jobs), so this one only catches what was missed
GRACE = 2000  # ms a finished turn's text waits for the conversation file
REST_WORDS = ("idle", "done")  # herdr's words for a tab at rest
BUSY_LAG = 5000  # ms the session file's "busy" counts against herdr's word that the tab is at rest
SETTLE = 1500  # ms the add-on's word on a turn's start or end outranks herdr and the session file, which come later
TAKE = 3000  # ms the add-on has to take a message, and to come back after it was asked to
HELLO_WAIT = 3.0  # seconds it has to answer a new connection's first line
LINK_SECONDS, LINK_BYTES = 540, 3 * 1024 * 1024  # the mod interface ends any request at 10 minutes or 4 MiB
BEAT = 10.0  # seconds; a write is the only way to notice that the other end is gone
OUT = 4096  # characters of a helper's text behind its line
NAME = 200
LAND_SLACK = 2000  # ms an entry may be dated before its message was handed over
LOST = 2000  # ms after a turn within which its message's entry must be in the file; five times that when no turn was heard of
TEXT_KEPT = 86_400_000  # ms the text a page left in a message box counts, also once that page is gone
KEEP = 600_000  # ms a page can still ask what became of a message
OPEN = ("taken", "typed", "unanswered")  # handed over, and nothing says yet that Claude has it
HELPER_QUIET = 10_000  # ms: a helper not heard of for that long is looked up in its own file
NO_ANSWER = "no answer from the tab, look at it before sending again"
UNRUN = "the prompt was removed from the queue before it ran"  # the add-on interface's own words, the only ones the record may hold

log = logging.getLogger("console")
_cond = threading.Condition()
_version = 0
_stale = True  # until herdr has answered
_up = float("inf")  # when the threads began (monotonic)
_tabs: dict[str, "Tab"] = {}  # pane -> Tab
_watched: Counter = Counter()  # pane -> pages showing it
_known: dict[int, dict] = {}  # pid -> {"model": (value, since), "effort": (value, since)}
_limits = {}  # of his plan, for every tab
_past = None  # jobs no tab has open; None: not known yet
shown: dict[str, float] = {}  # session id -> when a tab last had it (monotonic)
_wake_procs, _wake_lists, _wake_jobs = threading.Event(), threading.Event(), threading.Event()


def _now() -> int:
    return int(time.time() * 1000)


class Tab:
    def __init__(self, pane, pid, start, began):
        self.pane, self.pid, self.start, self.began = pane, pid, start, began
        self.herdr = {}  # hsock.agents() row
        self.rested = 0  # when herdr last saw it come to rest, ms
        self.reading = threading.Lock()  # the main loop and a post may both want a look
        self.next = self.next_box = 0  # when the main loop, and the reader of its box, look again, ms
        self.stamp = None  # Claude Code's own record of the tab, as last looked at
        self.seen = False  # its files were looked at once: only then it shows
        self.sid = self.said = ""  # session id and status, from Claude Code's own record of the process
        self.changed = None  # when that status began, ms
        self.topic = ""
        self.model = self.effort = None
        self.context = {}  # how full it is, as its own status line last said
        self.commands, self.checklist, self.perm = None, None, []
        self.load, self.replaced = None, set()  # the add-on's id for itself, once heard of; the ones before it
        self.link, self.outbox = None, Outbox()
        self.outcomes = {}  # client_id -> {state, error, code, at, text, sent, sid}; /clear is itself a message, so they outlive it
        self.halted = 0  # when a page last pressed Stop, ms
        self.loose = None  # a message of his taken out of the terminal's box that no page has yet: {text, whole, of when he had changed it}; outlives /clear
        self.turns = 0
        self.status, self.word, self.since = None, None, 0
        self.row = self.view = None
        self.helpers, self.helped = {}, set()  # at work; ended. They work on after a /clear
        self.forget()

    def forget(self):
        """A new conversation in the same process."""
        self.path = self.mark = self.cursor = None
        self.job = None  # past.job of this conversation, None while not placed
        self.later, self.earlier, self.parts = None, [], []  # from the jobs of all tabs (_relate)
        self.begin = 0  # the byte its first card held comes from
        self.cards, self.truncated, self.settings = [], False, {}
        self.shown = []  # cards without a message that stands in the terminal's box
        self.box, self.glance = None, None  # what stands in the terminal's box at rest (read_box); as last read
        self.unsent = None  # a message of his that never went out and went back into that box, not a draft; kept until it is seen gone
        self.back = False  # that message is the page's to take: it was stopped from there, or its enter got lost
        self.boxed = self.pulled = None  # the card of the message that stands in the box; the offset of one taken out of the box
        self.open, self.asked, self.last = [], 0, 0  # steps with no result, his newest message, the newest entry (ms)
        self.report, self.report_id = (0, 0, False), None
        self.answered = None  # (report id, client_id) of the message handed over since that report
        self.unsure = False  # the tab never said that it has that message
        self.turn, self.over, self.turn_at = None, None, float("-inf")  # over: (id, number, when its text goes)
        self.blocks, self.gone, self.landed = {}, {}, []  # (turn, step, block) -> block; -> landed text; not matched yet


class Outbox:
    """Messages for a tab's add-on. One nobody took within TAKE is dropped: the page was told it did not arrive."""

    def __init__(self):
        self.waiting = []

    def put(self, message: dict) -> None:
        with _cond:
            self.waiting.append((_now() + TAKE, message))
            _cond.notify_all()

    def take(self) -> list[dict]:
        with _cond:
            waiting, self.waiting = self.waiting, []
            return [m for until, m in waiting if until > _now()]


class Link:
    """One command connection of an add-on."""

    def __init__(self, load, grace):
        self.id, self.load = uuid.uuid4().hex, load
        self.open = False  # its first line was answered
        self.grace = grace  # until when it counts as open anyway: the same add-on is between two connections


def _all() -> list[Tab]:
    with _cond:
        return list(_tabs.values())


def _bump() -> None:  # the caller holds the lock
    global _version
    _version += 1
    _cond.notify_all()


# Drafts. Offsets count UTF-16 units, as the add-on and the page measure text.

def _units(text: str) -> bytes:
    return text.encode("utf-16-le", "surrogatepass")


def _len(text: str) -> int:
    return len(_units(text)) // 2


def _join(a: str, b: str) -> str:
    """A piece can end between the two halves of an emoji: joined, they are one character again."""
    return (_units(a) + _units(b)).decode("utf-16-le", "surrogatepass")


def _put(blocks: dict, key: tuple, at: int, text: str, **new) -> bool:
    have = blocks.get(key)
    if at == 0:
        blocks[key] = {**(have or new), "text": text}  # a first piece, or the step began again
    elif have and _len(have["text"]) == at:
        have["text"] = _join(have["text"], text)
    else:
        return False
    return True


def _key(b: dict) -> str:
    return f"{b['turn']}.{b['step']}.{b['block']}"


def _piece(tab: Tab, b: dict, now: int) -> bool:
    """False asks the add-on for the block again from 0."""
    key, at, text = (b["turn"], b["step"], b["block"]), b["at"], b["text"]
    if b.get("agent") in tab.helped:  # its last words, in the post that says it ended or a later one
        return True
    if b.get("agent"):
        blocks = _helper(tab, b["agent"], now)["blocks"]
        ok = _put(blocks, key, at, text)
        for k in [k for k in blocks if ok and k != key]:  # its line shows the newest words only
            del blocks[k]
        return ok
    if key in tab.gone:
        if _units(tab.gone[key])[2 * at:].startswith(_units(text)):  # a repeat of what already landed
            return True
        if at == 0:
            del tab.gone[key]
    if tab.over and tab.over[0] == b["turn"]:
        return now >= tab.over[2] or _put(tab.blocks, key, at, text, no=tab.over[1], until=tab.over[2])
    if not tab.turn or tab.turn["id"] != b["turn"]:
        _begin(tab, b["turn"], now, now, seen=False)
    if not _put(tab.blocks, key, at, text, no=tab.turn["no"], until=None):
        return False
    if text.strip() and b["step"] > tab.turn["ended"]:
        _word(tab, "writing", now)
    return True


def _word(tab: Tab, word: str, at: int, again=False) -> None:
    if tab.turn and (again or tab.turn["word"] != word):
        tab.turn["word"], tab.turn["since"] = word, at


def _begin(tab: Tab, turn: str, at: int, now: int, seen=True) -> None:
    """seen False: the start itself was missed (this program began later), so what landed may be this turn's."""
    if (tab.turn and tab.turn["id"] == turn) or (tab.over and tab.over[0] == turn):
        return  # the same post again
    _end(tab, now)
    tab.turns += 1
    tab.turn = {"id": turn, "no": tab.turns, "word": "thinking", "since": at, "ended": -1}
    tab.turn_at = now
    if seen:
        tab.landed = []
        tab.gone = {k: v for k, v in tab.gone.items() if tab.over and k[0] == tab.over[0]}


def _end(tab: Tab, now: int) -> None:
    if tab.turn:
        tab.over = (tab.turn["id"], tab.turn["no"], now + GRACE)
        for b in tab.blocks.values():
            b["until"] = b["until"] or now + GRACE
        tab.turn, tab.turn_at = None, now
        tab.next = 0  # its last words are about to land


def _helper(tab: Tab, agent: str, at: int, name=None) -> dict:
    h = tab.helpers.setdefault(agent, {"name": "Helper agent", "since": at, "blocks": {}, "path": tab.path})
    h["name"] = name or h["name"]  # it can come after the first pieces
    h["heard"] = _now()
    return h


def _helped(tab: Tab, agent: str) -> None:
    tab.helpers.pop(agent, None)
    tab.helped.add(agent)


def _event(tab: Tab, e: dict, now: int) -> None:
    k, turn, agent = e["k"], e.get("turn"), e.get("agent")
    if agent:
        if k == "turn-start":
            tab.helped.discard(agent)
            _helper(tab, agent, e["at"], e.get("name"))
        elif k == "turn-end":
            _helped(tab, agent)
        elif agent not in tab.helped:  # this program began after the helper did
            _helper(tab, agent, e["at"])
    elif k == "turn-start":
        _begin(tab, turn, e["at"], now)
    elif k == "turn-end":
        if tab.turn and tab.turn["id"] == turn:
            _end(tab, now)
    elif k == "step-end":
        _begin(tab, turn, e["at"], now, seen=False)
        for key in [b for b in tab.blocks if b[:2] == (turn, e["step"]) and b[2] not in e["blocks"]]:
            del tab.blocks[key]  # an earlier try of the step wrote it
        if tab.turn and tab.turn["id"] == turn and e["step"] > tab.turn["ended"]:
            tab.turn["ended"] = e["step"]
            if e["tool"]:
                _word(tab, "running", e["at"], again=True)


def _match(tab: Tab) -> None:
    """Each text that landed takes away one block with exactly the same words, whichever of two equal ones."""
    for text in list(tab.landed):
        key = next((k for k, b in tab.blocks.items() if b["text"] == text), None)
        if key:
            tab.landed.remove(text)
            tab.gone[key] = text
            del tab.blocks[key]


def _posting(post: dict) -> Tab | None:
    """The tab a post comes from: the one this load of the add-on is known for, else the session's, first one with no add-on."""
    for _ in range(2):
        tabs = _all()
        tabs.sort(key=lambda t: (t.load != post["load"], t.load is not None))
        tab = next((t for t in tabs if t.load == post["load"] or t.sid == post["session_id"]), None)
        if tab:
            if tab.sid != post["session_id"]:  # /clear, heard of here first
                _look(tab)
            return tab
        for t in tabs:
            _look(t)
    return None


def feed(post: dict) -> dict | None:
    """One post of the add-on (plan, Shared shapes), already checked for its form. None: no listed tab has the session, or
    the tab's own record does not name it yet. The add-on then keeps the post and sends it again a little later."""
    tab = _posting(post)
    if tab is None:
        return None
    now = _now()
    with _cond:
        _heard(tab, post["load"])
        if tab.link and any(e["k"] == "hello" and e["id"] == tab.link.id for e in post["events"]):
            tab.link.open = True
            _cond.notify_all()
        for e in post["events"]:
            if e["k"] == "taken":
                _became(tab, e["client_id"], "taken")
            elif e["k"] == "outcome" and not e["ok"]:
                _became(tab, e["client_id"], "refused", *_why(e.get("error")))
        if tab.sid != post["session_id"]:
            _settle(tab, now)
            return None
        for e in post["events"]:
            _event(tab, e, now)
        resend = [_key(b) for b in post["blocks"] if not _piece(tab, b, now)]
        _settle(tab, now)
        return {"resend": resend}


# What became of a message

def _why(said) -> tuple:
    """A refusal in the add-on's own words: (for the page, code, for the record). They can hold some of his message."""
    said = said or "the tab did not accept the message"
    return said, 409, said if said == UNRUN else "refused by the tab"


def _became(tab: Tab, client_id: str, state: str, error="", code=200, log=None) -> None:
    """Inside the lock. A refusal is final, and makes the report it answered live again; so is a landed message. An id
    not known here was handed over before this program restarted. log: the error as the record may hold it."""
    was = tab.outcomes.get(client_id, {})
    if was.get("state") in ("refused", "landed"):
        return
    log = error if log is None else log
    tab.outcomes[client_id] = {"state": state, "error": error, "log": log, "code": code, "at": _now(), "text": was.get("text", ""),
                               "sent": was.get("sent", _now()), "sid": was.get("sid", tab.sid), "card": was.get("card")}
    if state in ("refused", "failed", "landed") and not (state != "landed" and was.get("text", "").startswith(ANSWERS)):  # its picks are free again
        try:
            _note_lost(tab.pane, client_id, state != "landed", tab.outcomes[client_id]["sent"])
        except OSError:
            logging.exception("boxes: what became of a message could not be noted")
    record.write("message", tab.pane, session_id=tab.outcomes[client_id]["sid"], client_id=client_id, state=state,
                 **({"error": log} if log else {}))
    if tab.answered and tab.answered[1] == client_id:
        tab.unsure = state == "unanswered"
        if state in ("refused", "failed"):
            tab.answered = None
    _cond.notify_all()


def became(tab: Tab, client_id: str, state: str, error="", code=200) -> None:
    with _cond:
        _became(tab, client_id, state, error, code)
        _arrived(tab, tab.cards)  # its entry can be there before the tab's word on it
        _settle(tab, _now())


def sending(tab: Tab, client_id: str, answers: bool, text="") -> None:
    """A message is about to be handed over; answers: it is one that replies to the newest report."""
    with _cond:
        if answers and tab.report_id:
            tab.answered = (tab.report_id, client_id)
        tab.outcomes[client_id] = {"text": text, "sent": _now(), "sid": tab.sid}
        became(tab, client_id, "sending")


def submit(tab: Tab, message: dict) -> None:
    """Hands the message to the add-on and waits until it says it has it, or TAKE is over."""
    i = message["client_id"]
    tab.outbox.put(message)
    with _cond:
        if not _cond.wait_for(lambda: tab.outcomes[i]["state"] != "sending", TAKE / 1000):
            became(tab, i, "unanswered", NO_ANSWER, 504)


# The command connection

def _heard(tab: Tab, load: str) -> None:
    if load != tab.load and load not in tab.replaced:
        if tab.load:
            tab.replaced.add(tab.load)
        tab.load = load


def connected(tab: Tab) -> bool:
    return bool(tab.link and (tab.link.open or _now() < tab.link.grace))


def link(load: str, session_id: str):
    """The lines for one connection of the add-on, as they come, or None when no listed tab has the session."""
    t = _posting({"load": load, "session_id": session_id})
    return _told(t, load) if t else None


def _told(tab: Tab, load: str):
    with _cond:
        _heard(tab, load)
        me, old = None, tab.link
        if load not in tab.replaced:
            same = old and old.load == load
            me = tab.link = Link(load, (_now() + TAKE if old.open else old.grace) if same else 0)
            _settle(tab, _now())
            _cond.notify_all()
    if me is None:
        yield '{"op": "replaced"}\n'
        return

    def over():
        return tab.link is not me or _tabs.get(tab.pane) is not tab

    began, renewed = time.monotonic(), False
    try:
        line = json.dumps({"op": "hello", "id": me.id}) + "\n"
        sent = len(line)
        yield line
        with _cond:
            _cond.wait_for(lambda: over() or me.open, HELLO_WAIT)
        beat = time.monotonic()
        while me.open and not over():
            for message in tab.outbox.take():
                line = json.dumps(message) + "\n"
                sent, beat = sent + len(line), time.monotonic()
                yield line
            now = time.monotonic()
            if now >= began + LINK_SECONDS or sent >= LINK_BYTES:
                with _cond:
                    me.open, me.grace, renewed = False, _now() + TAKE, True
                yield '{"op": "reconnect"}\n'
                return
            if now >= beat + BEAT:
                beat = now
                yield "\n"
            with _cond:
                _cond.wait_for(lambda: over() or tab.outbox.waiting, min(beat + BEAT, began + LINK_SECONDS) - time.monotonic())
        if tab.link and tab.link.load != load:
            yield '{"op": "replaced"}\n'
    finally:
        with _cond:
            if tab.link is me and not renewed:
                tab.link = None
                _settle(tab, _now())


# The newest report, and what a tab runs on

def turn_report(events):
    """(text, event) of the report this turn answers, or None once he has typed since or with no reply: the newest reply
    since his last message that asks something, else the newest with a report, else ("", None)."""
    events = list(events)
    while events and events[-1]["k"] != "claude" and not (events[-1]["k"] == "you" and not events[-1].get("slash")):
        events.pop()  # a slash command answers nothing by itself: the report waits until Claude writes something after it
    said = [e for e in takewhile(lambda e: e["k"] != "you", reversed(events)) if e["k"] == "claude"]
    if not said:
        return None
    held = [e for e in said if report.has_report(e["text"])]
    e = next((e for e in held if report.parse_report(e["text"])), held[0] if held else None)
    return (e["text"] if e else ""), e


def _weigh(text):
    """(ask, workbench, finished) for a report: how many unanswered items it holds, how many things it says
    wait on Workbench, and whether it is a full report with neither."""
    ask, workbench = len(report.parse_report(text)), report.workbench_wait(text)
    return ask, workbench, report.is_full_report(text) and not ask and not workbench


# What each tab runs on. The conversation file says it, except after a switch made mid-turn (never written) or a
# /clear (a new file with neither), so the last known value is kept per process: (value, since), where a line
# written after "since" replaces it. since None = switched while a turn ran, whose own lines still name the old one.
# ponytail: in memory, so a restart right after a mid-turn switch shows the old value until the next reply.

def said_in(path) -> dict:
    """What a conversation file says about model and effort; a just-cleared tab's file defers to the one it came from."""
    try:
        got = transcript.settings(path)
        if len(got) < 2:
            old = transcript.cleared_from(path)
            before = transcript.find(old) if old else None
            if before:
                got = {**transcript.settings(before), **got}
        return got
    except OSError:
        return {}


def said(session_id: str) -> dict:
    path = transcript.find(session_id)
    return said_in(path) if path else {}


def _saved(model=None):
    """Claude Code's saved defaults, for a tab that has said nothing yet: {'model', 'effort'}, None when not set."""
    try:
        s = json.loads(CLAUDE_SETTINGS.read_text(encoding="utf-8"))
        model = model or transcript.family(s.get("model"))
        per = {k: v.get("effortLevel") for k, v in (s.get("modelSettings") or {}).items() if model and model in k}
        levels = [per[k] for k in sorted(per, key=lambda k: [int(n) for n in re.findall(r"\d+", k)]) if per[k]]
        effort = levels[-1] if levels else s.get("effortLevel")
    except (OSError, ValueError, AttributeError, TypeError):
        return {"model": model, "effort": None}
    return {"model": model, "effort": effort if effort in transcript.EFFORTS else None}


def running(pid: int, told: dict, busy: bool) -> dict:
    """{'model', 'effort'} the tab runs on now, each None when nothing says. told is said() of its conversation."""
    known = _known.setdefault(pid, {})
    for k in ("model", "effort"):
        have = known.get(k)
        if have and have[1] is None and not busy:
            have = known[k] = (have[0], time.time())  # the turn that ran through the switch is over
        if k in told and (have is None or (have[1] is not None and told[k][1] > have[1])):
            known[k] = told[k]
    if len(known) < 2:
        for k, v in _saved(known["model"][0] if "model" in known else None).items():
            if v and k not in known:
                known[k] = (v, 0.0)  # kept from first sight: a later change of the default is another tab's
    return {k: known[k][0] if k in known else None for k in ("model", "effort")}


def switched(pid: int, what: str, value: str, since: float | None) -> None:
    """The switch route saw the terminal take a new model or effort."""
    _known.setdefault(pid, {})[what] = (value, since)
    for t in _all():
        if t.pid == pid:
            t.next = 0


# The main loop's look at one tab

def _title(sid: str) -> str:
    try:
        d = json.loads((TITLES / f"{sid}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return ""
    ok = isinstance(d, dict) and isinstance(d.get("title"), str) and not d.get("locked") and not d.get("handing_off")
    return d["title"].strip() if ok else ""


def _ms(at) -> int:
    return round(transcript._stamp(at) * 1000)


def _look(tab: Tab) -> None:
    with tab.reading:
        own = hsock.session(tab.pid) or {"session_id": tab.sid or tab.herdr["session_id"], "status": tab.said, "changed": tab.changed}
        sid = own["session_id"]
        fresh = sid != tab.sid
        path, cursor = (None, None) if fresh else (tab.path, tab.cursor)
        path = path or transcript.find(sid)
        got = mark = None
        settings = {} if fresh else tab.settings
        try:
            if path:
                st = path.stat()
                mark = (st.st_ino, st.st_size)
                if fresh or mark != tab.mark:
                    got = transcript.since(path, cursor) if cursor else {**transcript.first(path), "reset": True}
                    settings = said_in(path) if got["reset"] else {**settings, **got["settings"]}
        except OSError:  # moved or not there yet: found again at the next look
            path = got = mark = None
        if got:
            report.carry(got["events"])
        topic, context = _title(sid), usage.context(sid)
        runs = running(tab.pid, settings, own["status"] == "busy")
        with _cond:
            if fresh:
                tab.forget()
            if fresh or topic != tab.topic or (got and got["events"] and not tab.job):
                wake_jobs()  # another conversation, a new name, or its first words
            tab.sid, tab.said, tab.changed = sid, own["status"], own["changed"]
            shown[sid] = time.monotonic()
            tab.path, tab.mark, tab.settings, tab.topic = path, mark, settings, topic
            tab.model, tab.effort = runs["model"], runs["effort"]
            tab.context = context
            if got:
                _land(tab, got)
            tab.seen = True
            if fresh:
                _relate(_now())
            else:
                _settle(tab, _now())


def _land(tab: Tab, got: dict) -> None:
    new = got["events"]
    cards = new if got["reset"] else transcript.undone(tab.cards + new, got["hangs"])
    kept = transcript.trim(cards)
    tab.truncated = got["truncated"] if got["reset"] else tab.truncated or len(kept) < len(cards)
    tab.begin = kept[0]["off"] if len(kept) < len(cards) else got["start"] if got["reset"] else tab.begin
    tab.cards, tab.cursor = kept, got["cursor"]
    if not got["reset"]:  # it went out of the box: what is known of that box is old
        for e in new:
            if e["k"] == "you" and _same(e["text"], tab.unsent):
                tab.unsent = None
            if e["k"] == "you" and _in_box(tab, e["text"]):
                tab.box = tab.glance = None
    _arrived(tab, cards)
    _sum(tab)
    tab.last = max((_ms(e["at"]) for e in kept[-20:]), default=0)
    if got["reset"]:
        i = max((i for i, e in enumerate(new) if e["k"] == "you"), default=-1)
        tab.landed = [e["text"] for e in new[i + 1:] if e["k"] == "claude"]
    else:
        tab.landed += [e["text"] for e in new if e["k"] == "claude"]
        if any(e["k"] == "result" for e in new) and not tab.open and tab.turn and tab.turn["word"] == "running":
            _word(tab, "thinking", _now())


def _arrived(tab: Tab, cards: list[dict]) -> None:
    """The one place that tells which entry is which message; the page goes by it too. One entry is one message.
    Messages Claude went on from have landed, for good. The entry alone proves nothing: a stop before Claude's first
    word takes it out again."""
    went = max((e["off"] for e in cards if e["k"] in ("claude", "step")), default=-1)
    offs = {e["off"] for e in cards}
    mine = {i: o for i, o in tab.outcomes.items() if o["sid"] == tab.sid}
    for o in mine.values():
        if o["state"] != "landed" and o["card"] is not None and o["card"] not in offs and o["card"] >= min(offs, default=0):
            o["card"] = None  # taken out again; one before the first card held only left the window
    used = {o["card"] for o in mine.values()}
    for i, o in mine.items():
        if o["state"] not in ("sending", *OPEN):
            continue
        if o["card"] is None:
            o["card"] = next((e["off"] for e in cards if e["k"] == "you" and e["off"] not in used
                              and _ms(e["at"]) >= o["sent"] - LAND_SLACK and _same(e["text"], o["text"])), None)
            if o["card"] is not None:
                o.pop("gone", None)  # he sent it from the terminal after all
            used.add(o["card"])
        if o["card"] is not None and o["card"] < went and o["state"] in OPEN:
            _became(tab, i, "landed")


def _sum(tab: Tab) -> None:
    """What the cards say, without his newest message when that one stands in the terminal's box or was taken out of it."""
    kept, mine = tab.cards, _unread(tab)
    tab.boxed = mine if mine and mine["off"] != tab.pulled and _in_box(tab, mine["text"]) else None
    if tab.boxed or (mine and mine["off"] == tab.pulled):
        kept = [e for e in kept if e is not mine]
    tab.shown = kept
    newest = turn_report(kept)
    tab.report = _weigh(newest[0]) if newest else (0, 0, False)
    tab.report_id = str(newest[1]["off"]) if newest and newest[1] else None
    tab.open, tab.asked = [], 0
    for e in kept:
        if e["k"] == "step":
            tab.open.append(e)
        elif e["k"] == "result":
            tab.open = [s for s in tab.open if s["id"] != e["id"]]
        elif e["k"] == "other" and e["text"] == transcript.STOPPED:  # what he stopped never gets a result
            tab.open = []
        elif e["k"] == "you":
            tab.asked = _ms(e["at"])


# The terminal's box. A turn that ends before Claude's first words goes back into it, and so does an enter that got
# lost: nothing says so, so a tab at rest is looked at.

_GAPS = re.compile(r"[\s\x00-\x1f\x7f]+")  # the terminal wraps, and drops control characters


def _same(a: str, b: str | None) -> bool:
    return bool(a and b) and _GAPS.sub("", a) == _GAPS.sub("", b)


def _unread(tab: Tab) -> dict | None:
    """The card of his newest message while Claude has done nothing since."""
    i = next((i for i in range(len(tab.cards) - 1, -1, -1) if tab.cards[i]["k"] == "you"), None)
    return None if i is None or transcript.said_after(tab.cards, i) else tab.cards[i]


def _in_box(tab: Tab, text: str) -> bool:
    return bool(tab.box) and _same(text, _of(tab.box))


def _of(box: dict) -> str:
    return box.get("of") or box["text"]


def read_box(tab: Tab) -> dict | None:
    """What stands in the box now, in his own words where they are known: {text, whole}. text "": empty. None: not to be seen.
    A tall text shows only a part: that part is the text, and `of` is the message it belongs to, for telling what became
    of that one. He may have rewritten the lines that do not show."""
    got = herdr.box(tab.pane)
    if not got or not got["text"]:
        return got
    with _cond:
        known = [e["text"] for e in tab.cards if e["k"] == "you"][-1:] + [tab.unsent or ""] + [o["text"] for o in tab.outcomes.values()]
    seen = "".join(got["text"].split())
    for text in known:
        if _same(text, got["text"]):  # the terminal wraps
            return {"text": text, "whole": True}
        if not got["whole"] and not got.get("inside") and len(seen) > 40 and seen in "".join(text.split()):
            return {**got, "of": text}
    return got


def _read_boxes() -> None:
    for t in _all():
        with _cond:
            mine = next((e for e in reversed(t.cards) if e["k"] in ("you", "claude", "step")), None)
            rests = t.seen and t.status != "working" and t.herdr["status"] in REST_WORDS and t.said != "waiting"
            rests = rests and not any(o["state"] == "sending" for o in t.outcomes.values())
            open_ = (mine and mine["k"] == "you") or t.unsent or any(
                o["state"] in ("failed", "unanswered", "typed") and o["sid"] == t.sid for o in t.outcomes.values())
            lost = _lost(t) if rests else []
            look = rests and (_watched[t.pane] or open_ or lost)
            now = _now()
            if look and not lost and not _watched[t.pane] and now - max(t.rested, t.last, t.turn_at) > BOX_FRESH:
                if now < t.next_box:
                    continue  # what is known of its box stays
                t.next_box = now + BOX_REST
        got = read_box(t) if look else None
        with _cond:
            _boxed(t, got)
            if lost and got and not got["text"]:
                for i in _lost(t):
                    _became(t, i, "refused", "Stopped before Claude had it, so it was not sent", 409)
                _settle(t, _now())


def _lost(tab: Tab) -> list[str]:
    """Messages the add-on took that left nothing: a turn stopped before Claude's first words takes such a message out
    of the conversation file, and unlike a typed one it does not come back into the box."""
    now, gone = _now(), []
    for i, o in tab.outcomes.items():
        if o["sid"] != tab.sid:  # its conversation was cleared, and its entries are not among these cards
            continue
        heard = tab.turn_at >= o["sent"]
        if o["state"] != "taken" or now - max(o["at"], tab.turn_at) < (LOST if heard else 5 * LOST):
            continue
        if _nothing(tab, o):
            gone.append(i)
    return gone


def _nothing(tab: Tab, o: dict) -> bool:
    """Whether the conversation has nothing yet that came of this message."""
    after = min((x["sent"] for x in tab.outcomes.values() if x["sent"] > o["sent"]), default=float("inf"))
    since = [e for e in tab.cards if _ms(e["at"]) >= o["sent"]]
    return not any(_ms(e["at"]) < after or (e["k"] == "you" and _same(e["text"], o["text"])) for e in since)


def undelivered(tab: Tab) -> str | None:
    """Why closing this tab could lose a message this program still has to do with. What did not arrive: written()."""
    with _cond:
        if tab.loose:
            return "a stopped message waits for a page"
        if any(o["state"] == "taken" and o["sid"] == tab.sid and _nothing(tab, o) for o in tab.outcomes.values()):
            return "a message is on its way"
    return None


# His words that are in no conversation: what stands in a page's own message box, which only the page knows, and each message
# that did not arrive, until a page has its words back or he went on. In a file, so it outlives a restart of this program.
MISSED = "m:"  # before the id of such a message
ANSWERS = "Report decisions (from"  # how answers to a report begin
ANY = "*"  # in place of a pane: the list could not be read, so any tab may have had words on it
_texts = threading.Lock()


def _texts_file() -> Path:
    return workload.DIR / "boxes.json"  # {pane: {page, or MISSED + message id: when it last said so, ms}}


def _texts_read() -> dict:
    """The list, without what is over a day old. One that is there and does not read counts for every tab until a day after
    it was last written: nothing on it can be younger."""
    try:
        last = int(_texts_file().stat().st_mtime * 1000)
    except FileNotFoundError:
        return {}
    texts = workload._read(_texts_file())
    try:
        return {p: {k: at for k, at in pages.items() if _now() - at < TEXT_KEPT} for p, pages in texts.items()}
    except (AttributeError, TypeError):
        return {ANY: {"unread": last}} if _now() - last < TEXT_KEPT else {}


def _note_lost(pane: str, client_id: str, lost: bool, sent: int) -> None:
    """A message did not arrive; or it landed, so he went on after those lost before it was sent."""
    if lost:
        wrote(pane, MISSED + client_id, True)
        return
    with _texts:
        mine = _texts_read().get(pane, {})
    over = [k for k, at in mine.items() if k.startswith(MISSED) and (at <= sent or k == MISSED + client_id)]
    if over:
        wrote(pane, over[0], False, [k.removeprefix(MISSED) for k in over])


def wrote(pane: str, page: str, text: bool, back=()) -> None:
    """A page says whether something of his stands in its box for this tab. back: messages that did not arrive, whose words
    it has put into that box."""
    with _texts:
        kept = _texts_read()
        for key in (page, *(MISSED + i for i in back)):
            kept.setdefault(pane, {}).pop(key, None)
        if text:
            kept[pane][page] = _now()
        workload._write(_texts_file(), {p: pages for p, pages in kept.items() if pages})


def written(pane: str) -> str | None:
    """Why closing this tab could lose words of his that are in no conversation, on whichever device they are."""
    with _texts:
        texts = _texts_read()
    if texts.get(ANY):
        return "could not check"
    mine = texts.get(pane, {})
    if any(k.startswith(MISSED) for k in mine):
        return "a message did not arrive"
    return "something not sent on one of your devices" if mine else None


def _boxed(tab: Tab, got: dict | None) -> None:
    """Shown only once two looks agree: words on their way through the box, or being typed there, are none of the page's."""
    was, tab.glance = tab.glance, got
    now = got if got is not None and got == was and got["text"] else None
    # seen without it twice, empty or with other words (each time different ones while he types); a box not seen says nothing
    gone = tab.unsent and all(g is not None and not _same(tab.unsent, _of(g)) for g in (was, got))
    if gone:  # the same words in there later are typed anew: his draft
        _pull(tab, tab.unsent)
        for o in _standing(tab, tab.unsent):
            o["gone"] = True
        tab.unsent = None
    if gone or now != tab.box:
        tab.box = now
        _sum(tab)
        _settle(tab, _now())


def _pull(tab: Tab, text: str) -> None:
    """The card of this message left the box: it stands there no more, and was never sent."""
    mine = _unread(tab)
    if mine and _same(text, mine["text"]):
        tab.pulled = mine["off"]


def _standing(tab: Tab, text: str) -> list[dict]:
    """His messages with these words that may stand in the box."""
    return [o for o in tab.outcomes.values() if o["sid"] == tab.sid and o["state"] in ("typed", "unanswered", "failed")
            and not o.get("gone") and _same(text, o["text"])]


def _find_unsent(tab: Tab) -> None:
    """Notes the text in the box when it is a message of his that Claude never had. It stays noted until it is seen gone:
    the conversation file drops a taken-back message at its next entry, whatever that is.
    ponytail: a restart of this program forgets such a dropped one; keep the found ones in a file if that ever bites."""
    if not tab.box or tab.unsent:
        return
    mine = [o for o in tab.outcomes.values() if o["sid"] == tab.sid and _state(tab, o) == "boxed"]
    if tab.boxed or mine:
        tab.unsent = _of(tab.box)
        sent = max([o["sent"] for o in mine] + ([_ms(tab.boxed["at"])] if tab.boxed else []))
        tab.back = tab.halted >= sent or any(o["state"] == "failed" for o in mine)
        record.write("back in the box", tab.pane, session_id=tab.sid, **record.last(tab.pane))


def superseded(tab: Tab, got: dict) -> bool:
    """Whether what the box holds (read_box) is a message of his that never went out: whatever he does next replaces it.
    A draft he types in the terminal is not, nobody else has those words."""
    text = _of(got)
    with _cond:
        if tab.loose:  # one at a time: the first still waits for a page
            return False
        if _same(text, tab.unsent):
            return True
        mine = _unread(tab)
        sent = [o["sent"] for o in _standing(tab, text)]
        sent += [_ms(mine["at"])] if mine and mine["off"] != tab.pulled and _same(text, mine["text"]) else []
        # at work it may stand there on its way out, unless a page's Stop came after it: the status takes a second to follow
        return bool(sent) and (tab.status != "working" or tab.halted >= max(sent))


def lifted(tab: Tab, got: dict, words: str, empty: bool) -> None:
    """The box was emptied of a message that never went out. Its words wait here, and every page is told, until one has them.
    got: what the box showed (read_box); words: what was read while it was emptied, only the end of it when it is not empty.
    ponytail: a restart of this program forgets them; keep them in a file if that ever bites (a visible page takes them within 2 s)."""
    of = _of(got)
    same = _same(words, of) or (not empty and _GAPS.sub("", words) in _GAPS.sub("", of))
    with _cond:
        _pull(tab, of)
        for o in _standing(tab, of):
            o["state"] = "lifted"
        tab.unsent = tab.box = tab.glance = None
        tab.loose = {"text": of if same else words, "whole": True, **({} if same else {"of": of})}
        _sum(tab)
        _settle(tab, _now())


def dropped(tab: Tab) -> None:
    """A page has the words that waited (lifted), so no other page is told to put them back; answers to a report are no words
    for a message box, so those are refused and the picks are free again."""
    with _cond:
        answers = _of(tab.loose).startswith(ANSWERS)
        tab.loose = None
        for i, o in list(tab.outcomes.items()):
            if o["state"] == "lifted" and answers:
                _became(tab, i, "refused", "Stopped before Claude had it, so it was not sent", 409)
            elif o["state"] == "lifted":
                o["state"] = "landed"  # not through _became: the record would say that Claude has it
        _settle(tab, _now())


def _state(tab: Tab, o: dict) -> str:
    boxed = o["state"] == "lifted" or (o["state"] not in ("sending", "landed") and not o.get("gone") and _in_box(tab, o.get("text", "")))
    return "boxed" if boxed else o["state"]


# What a page is told of one tab

def trusted(tab: Tab, now: int) -> bool:
    """Whether the session file's "busy" holds: herdr calls a working tab done for half a second when a slash command
    is typed into it, but a file nobody took back stood on busy for 18 hours."""
    return tab.herdr["status"] not in REST_WORDS or now - max(tab.changed or 0, tab.rested) < BUSY_LAG


def _settle(tab: Tab, now: int) -> None:
    """Works out the tab's status, row and view again, and wakes the pages when one changed. Inside the lock."""
    if not tab.seen or _tabs.get(tab.pane) is not tab:
        return
    slow = tab.herdr["status"] in ("working", "blocked") or tab.said == "waiting" or (tab.said == "busy" and trusted(tab, now))
    if not slow and now - tab.turn_at >= SETTLE:
        _end(tab, now)  # the add-on never said so: it was unloaded, or the tab was killed mid-turn
    _match(tab)
    for key in [k for k, b in tab.blocks.items() if b["until"] and b["until"] <= now]:
        del tab.blocks[key]
    for i in [i for i, o in tab.outcomes.items() if now - o["at"] > KEEP]:
        state = tab.outcomes[i]["state"]  # refused: a page not looking at this tab has not put its words back yet. taken: it may wait for a long step
        if state not in (*OPEN, "refused", "failed") or (state in OPEN and not tab.turn and not slow and now - max(tab.turn_at, tab.rested) > KEEP):
            del tab.outcomes[i]
    _find_unsent(tab)
    busy = bool(tab.turn or tab.blocks) or (slow and now - tab.turn_at >= SETTLE)
    if tab.answered and _state(tab, tab.outcomes.get(tab.answered[1], {"state": ""})) == "boxed":
        tab.answered = None  # the answers never went out
    answered = tab.answered[0] if tab.answered and tab.answered[0] == tab.report_id else None
    ask, workbench, finished = (0, 0, False) if answered else tab.report
    asks = any(p["state"] == "open" for p in tab.perm) or tab.herdr["status"] == "blocked" or tab.said == "waiting"
    if asks:
        status = "waiting on you"
    elif busy:
        status = "working"
    elif ask or workbench or tab.unsent:
        status = "waiting on you"
    else:
        status = "finished" if finished else "idle"
    word, turn = status, status == "working" and tab.turn
    if turn:
        word = turn["word"]
    elif status == "working" and tab.blocks and tab.status == "working":  # its last words have not landed yet
        word = tab.word
    if turn:
        tab.since = turn["since"]
    elif tab.word is None:
        tab.since = (tab.changed if status == "working" else tab.last) or now
    elif word != tab.word:
        tab.since = now
    tab.status, tab.word = status, word
    live = _lines(tab, status == "working")
    row = {"pane": tab.pane, "session_id": tab.sid, "topic": tab.topic or tab.herdr["title"], "label": tab.herdr["label"],
           "status": status, "word": word, "since": tab.since, "perm": tab.perm, "ask": ask, "workbench": workbench, "unsent": bool(tab.unsent) and not busy,
           "bg": [x["name"] for x in live if x["type"] != "turn"], "model": tab.model, "effort": tab.effort,
           "cwd": tab.herdr["cwd"], "job": tab.job["name"] if tab.job else "", "parts": len(tab.job["parts"]) if tab.job else 0,
           "later": tab.later, "earlier": tab.earlier, **tab.context}
    drafts = sorted(tab.blocks.items(), key=lambda b: (b[1]["no"], *b[0][1:]))
    view = {"pane": tab.pane, "session_id": tab.sid, "truncated": tab.truncated, "cards": tab.shown, "box": {**tab.loose, "back": True, "loose": True} if tab.loose else {**tab.box, "back": True} if tab.box and tab.unsent and tab.back else tab.box, "works": busy or asks,
            "start": tab.begin, "parts": tab.parts, "at": tab.job["parts"][0]["at"] if tab.job else None,
            "draft": [{"key": ".".join(map(str, k)), "text": b["text"]} for k, b in drafts if b["text"].strip()],
            "live": live, "checklist": tab.checklist, "live_text": connected(tab), "report_id": tab.report_id, "answered": answered, "unsure": bool(answered) and tab.unsure,
            "outcomes": {i: {"state": _state(tab, o), "error": o["error"], **({} if o["card"] is None else {"card": o["card"]})} for i, o in tab.outcomes.items()}}
    if row != tab.row or view != tab.view:
        tab.row, tab.view = row, view
        _bump()


def _line(i, kind, name, out, since) -> dict:
    last = next((ln.strip() for ln in reversed(out.splitlines()) if ln.strip()), "")
    return {"id": str(i), "type": kind, "name": " ".join(name.split())[:NAME], "last": last[:NAME], "out": out, "since": since}


def _lines(tab: Tab, working: bool) -> list[dict]:
    """The running work, in his order: this turn, helpers, background; oldest first inside each.
    Display only: with two identical commands the output can sit on the other one, and nothing acts on the match."""
    left, turn, code = list(tab.commands or []), [], None
    for s in tab.open:
        if s["tool"] in ("REPL", "Poll"):
            code = s
            continue
        if s["tool"] in ("Agent", "Task") and tab.helpers:  # the helper's own line says more
            continue
        c = next((c for c in left if s["cmd"] and c["command"].strip()[:transcript.CMD] == s["cmd"]), None)
        if c:
            left.remove(c)
        if c or working:
            turn.append(_line(s["id"], "turn", s["desc"] or s["tool"] or "", c["out"] if c else "", c["since"] if c else _ms(s["at"]) or tab.since))
    if code and working:  # Code Mode: the commands a script runs never show as steps while they run
        inner = [c for c in left if c["since"] >= tab.asked]
        left = [c for c in left if c["since"] < tab.asked]
        if len(inner) > 1:
            turn += [_line(c["pid"], "turn", c["command"], c["out"], c["since"]) for c in inner]
        else:
            script = next((e for e in reversed(tab.cards) if e["k"] == "step" and e["tool"] == "REPL"), code)
            c = inner[0] if inner else {"out": "", "since": _ms(script["at"]) or tab.since}
            turn.append(_line(script["id"], "turn", script["desc"] or "Script", c["out"], c["since"]))
    if working and not turn and not tab.helpers:
        turn = [_line("turn", "turn", tab.word.capitalize(), "", tab.since)]
    helpers = [_line(a, "helper", h["name"], next(iter(h["blocks"].values()), {"text": ""})["text"][-OUT:], h["since"])
               for a, h in tab.helpers.items()]
    rest = [_line(c["pid"], "background", c["command"], c["out"], c["since"]) for c in left]
    return [x for part in (turn, helpers, rest) for x in sorted(part, key=lambda x: x["since"])]


# The job a tab belongs to

def _relate(now: int) -> None:
    """Which open tabs are parts of one job: again whenever a tab opens, closes, is cleared or is placed. Inside the lock."""
    tabs = list(_tabs.values())
    for t in tabs:
        t.parts = earlier(t.job)
        t.earlier = [p["pane"] for p in t.parts if p["pane"]]
    for t in tabs:
        later = [o for o in tabs if t.pane in o.earlier]
        t.later = max(later, key=lambda o: (len(o.parts), o.began)).pane if later else None
        _settle(t, now)


def open_ids() -> set[str]:
    return {t.sid or t.herdr["session_id"] for t in _all()}


def earlier(job: dict | None) -> list[dict]:
    """The parts before the newest, each with the pane its conversation is open in, or None."""
    with _cond:
        panes = {t.sid: t.pane for t in _tabs.values() if t.sid}
    return [{**p, "pane": panes.get(p["session_id"])} for p in (job["parts"][1:] if job else [])]


def read_jobs() -> None:
    """One round, now: the jobs' own thread, and the past list when it is asked for."""
    global _past
    past.look(TITLES)
    if _stale:  # which conversations are open is not known
        return
    live = open_ids()
    jobs, gone = {sid: past.job(sid) for sid in live}, len(past.listing(live))
    with _cond:
        for t in _tabs.values():
            t.job = jobs.get(t.sid) or t.job
        _relate(_now())
        if gone != _past:
            _past = gone
            _bump()


def wake_jobs() -> None:
    _wake_jobs.set()


# The other readers

def _read_tabs() -> None:
    global _stale
    try:
        found, rows = hsock.agents(), hsock.sessions()
    except (hsock.Error, LookupError, TypeError, AttributeError):
        found = None
    if found is not None:
        _place(found, rows)
    with _cond:  # after the tabs are in place: "not stale" also says that a session we do not list is none of ours
        if _stale != (found is None):
            _stale = found is None
            _bump()
            wake_jobs()


def _place(found: list[dict], rows: dict[int, dict]) -> None:
    """Gives each pane its process: the one it had while that lives, else the newest free one with herdr's session id."""
    old = {t.pane: t for t in _all()}
    kept = {}
    for a in found:
        t = old.get(a["pane"])
        if t and _lives(t, rows):
            kept[a["pane"]] = t
    taken = {t.pid for t in kept.values()}
    for a in found:
        if a["pane"] not in kept:
            fits = [(r["began"], pid) for pid, r in rows.items() if r["session_id"] == a["session_id"] and pid not in taken]
            if fits:
                began, pid = max(fits)
                kept[a["pane"]] = Tab(a["pane"], pid, rows[pid]["start"], began)
                taken.add(pid)
    now = _now()
    with _cond:
        for pane in [p for p, t in _tabs.items() if kept.get(p) is not t]:
            del _tabs[pane]
            _bump()
            wake_jobs()
        for a in found:
            t = kept.get(a["pane"])
            if t:
                was = t.herdr.get("status")
                if was != a["status"]:
                    t.next = 0
                    if was is not None and was not in REST_WORDS and a["status"] in REST_WORDS:
                        t.rested = now
                t.herdr = a
                _tabs[t.pane] = t
        _relate(now)  # settles each of them
        for pid in _known.keys() - taken:
            del _known[pid]


def _lives(tab: Tab, rows: dict) -> bool:
    row = rows.get(tab.pid)
    state, start = ("S", row["start"]) if row else procs.look(tab.pid)  # no row: gone, or its record was being written
    return not procs.ended(state) and (not start or not tab.start or start == tab.start)


def shows(session_id: str) -> Tab | None:
    """The tab with this session now. After /clear Claude Code's own record names the new session before any look read it."""
    for t in _all():
        if t.sid == session_id:
            return t
    for t in _all():
        own = hsock.session(t.pid)
        if own and own["session_id"] == session_id:
            _look(t)
            return t if t.sid == session_id else None
    return None


def look_permissions() -> None:
    """Also called by the routes that change a request, so a card does not wait for the next round."""
    for sid in permissions.waiting():
        for t in _all():
            own = hsock.session(t.pid) if t.sid == sid else None
            if own and own["session_id"] == sid and own["changed"]:
                permissions.told(sid, own["status"], own["changed"])
    asked = permissions.by_session()
    with _cond:
        for t in _tabs.values():
            t.perm = asked.get(t.sid, [])
            _settle(t, _now())


def _read_processes() -> None:
    look_permissions()
    for t in _all():
        got = procs.commands(t.pid) if _watched[t.pane] else []
        with _cond:
            if got is not None:  # not known: the last reading stays
                t.commands = got
                _settle(t, _now())
            quiet = [(a, h.get("path") or t.path) for a, h in t.helpers.items() if _now() - h["heard"] > HELPER_QUIET]
        done = [a for a, path in quiet if path and transcript.helper_ended(path, a)]  # the add-on was reloaded or went off, and never said so
        with _cond:
            for a in done:
                if a in t.helpers and _now() - t.helpers[a]["heard"] > HELPER_QUIET:
                    del t.helpers[a]  # not in helped: an old file is a guess, and one that works again shows at its next step
                    _settle(t, _now())


def _read_checklists() -> None:
    shown = [t for t in _all() if _watched[t.pane]]
    lists = checklist.newest(VAULT) if shown else {}
    with _cond:
        for t in shown:
            t.checklist = lists.get(t.pid)
            _settle(t, _now())


def _read_limits() -> None:
    global _limits
    now = usage.limits()
    with _cond:
        if now != _limits:
            _limits = now
            _bump()


def _look_round() -> None:
    now = _now()
    for t in _all():
        stamp = hsock.stamp(t.pid)  # a turn that starts or ends in a tab no page shows is on the list at once
        if now >= t.next or stamp != t.stamp:
            t.stamp = stamp
            t.next = now + (0 if _watched[t.pane] else REST)
            _try(_look, t)


_said_wrong: dict[str, str] = {}


def _try(work, *args) -> None:
    """One bad file must not end a thread. The same trouble is logged once, not ten times a second."""
    try:
        work(*args)
    except Exception as e:
        if _said_wrong.get(work.__name__) != repr(e):
            _said_wrong[work.__name__] = repr(e)
            log.exception("console %s", work.__name__)


def _every(seconds: float, work, wake: threading.Event) -> None:
    while True:
        _try(work)
        wake.wait(seconds)
        wake.clear()


def _make_room() -> None:
    from console import api  # it loads this module, and closing is its work
    api.make_room()


_threads: list[threading.Thread] = []


def start() -> None:
    global _up
    if _threads:
        return
    _up = time.monotonic()
    never = threading.Event()
    room = [("room", _every, (ROOM_EVERY, _make_room, never))] if not is_sandbox() and workload.reading() else []
    for name, run, args in (*room, ("files", _every, (TICK, _look_round, never)), ("processes", _every, (PROC_EVERY, _read_processes, _wake_procs)),
                            ("checklists", _every, (LIST_EVERY, _read_checklists, _wake_lists)),
                            ("limits", _every, (LIST_EVERY, _read_limits, never)),
                            ("boxes", _every, (BOX_EVERY, _read_boxes, never)),
                            ("jobs", _every, (JOBS_EVERY, read_jobs, _wake_jobs)),
                            ("herdr", hsock.listen, (lambda: _try(_read_tabs), never))):
        _threads.append(threading.Thread(target=run, args=args, name=f"console-{name}", daemon=True))
        _threads[-1].start()


# What the page's stream uses

@contextmanager
def watch(pane: str | None):
    """While a page shows this tab: its files every TICK, its commands and its checklist."""
    with _cond:
        _watched[pane] += 1
        if pane in _tabs:
            _tabs[pane].next = 0
    _wake_procs.set()
    _wake_lists.set()
    try:
        yield
    finally:
        with _cond:
            _watched[pane] -= 1


def tab(pane: str) -> Tab | None:
    with _cond:
        return _tabs.get(pane)


def wait(version: int, timeout: float) -> int:
    with _cond:
        _cond.wait_for(lambda: _version > version, timeout)
        return _version


def state(pane: str | None) -> dict:
    """What a page showing this tab (None: the list only) should show. Its parts are never changed in place."""
    with _cond:
        shown = sorted((t for t in _tabs.values() if t.row), key=lambda t: (RANK[t.status], -t.began))
        here = _tabs.get(pane)
        return {"rail": {"tabs": [t.row for t in shown], "stale": _stale, "limits": _limits, "past": _past}, "tab": here.view if here else None}


def diff(prev: dict, now: dict) -> dict:
    """{} when nothing changed. rail whole; tab whole when it is another tab or conversation, else part with only the
    changed fields: cards as {add, drop} and a draft that only grew as {grow: [{key, at, text}]}, the rest whole."""
    out = {}
    if prev["rail"] != now["rail"]:
        out["rail"] = now["rail"]
    a, b = prev["tab"], now["tab"]
    if a and b and (a["pane"], a["session_id"]) == (b["pane"], b["session_id"]):
        part = {k: v for k, v in b.items() if a[k] != v}
        if "cards" in part:
            part["cards"] = _cards(a["cards"], b["cards"])
        if "draft" in part:
            part["draft"] = _grown(a["draft"], b["draft"])
        if part:
            out["part"] = part
    elif a != b:
        out["tab"] = b
    return out


def _cards(a: list, b: list) -> dict:
    old, new = {c["key"]: c for c in a}, {c["key"]: c for c in b}
    if [k for k in old if k in new] + [k for k in new if k not in old] != list(new):  # not a matter of dropping and adding
        return {"add": b, "drop": list(old)}
    return {"add": [c for k, c in new.items() if old.get(k) != c], "drop": [k for k in old if k not in new]}


def _grown(a: list, b: list):
    if [x["key"] for x in a] != [x["key"] for x in b] or not all(y["text"].startswith(x["text"]) for x, y in zip(a, b)):
        return b
    return {"grow": [{"key": y["key"], "at": _len(x["text"]), "text": y["text"][len(x["text"]):]} for x, y in zip(a, b) if x != y]}


def apply(prev: dict, d: dict) -> dict:
    """What the page does with a diff; the tests hold the two against each other."""
    out = {"rail": d.get("rail", prev["rail"]), "tab": d["tab"] if "tab" in d else prev["tab"]}
    if "part" in d:
        t = out["tab"] = {**prev["tab"], **d["part"]}
        if "cards" in d["part"]:
            cards = {c["key"]: c for c in prev["tab"]["cards"] if c["key"] not in d["part"]["cards"]["drop"]}
            cards.update((c["key"], c) for c in d["part"]["cards"]["add"])
            t["cards"] = list(cards.values())
        if isinstance(t["draft"], dict):
            more = {g["key"]: g for g in t["draft"]["grow"]}
            t["draft"] = [{**x, "text": x["text"] + more[x["key"]]["text"]} if x["key"] in more else x for x in prev["tab"]["draft"]]
    return out
