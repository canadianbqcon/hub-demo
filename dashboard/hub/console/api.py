"""The Console program's routes (console/server.py serves them and decides who may call).

/console/api/ is the page's: sending, report answers, Stop, model and effort, tabs, permission answers.
/console/feed/ is the add-on's and the permission hook's. Reading and parsing live in console/transcript.py, report.py and
checklist.py; the herdr calls in conductor/herdr.py.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from collections import Counter
from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from flask import Blueprint, Response, g, jsonify, request

from conductor import herdr, store
from console import checklist, hsock, live, past, permissions, procs, record, report, said, skills, transcript
from vault_path import vault_root
import workload

VAULT = vault_root()

bp = Blueprint("console", __name__, url_prefix="/console")


# The page's stream and the add-on's two routes. Both long answers are text/event-stream: serve.py does not wait for that type.
BEAT = 10.0  # seconds
WRITE_WAIT = 15.0  # seconds one write may take: a phone that stopped reading is let go


def _long(parts):
    if "werkzeug.socket" in request.environ:
        request.environ["werkzeug.socket"].settimeout(WRITE_WAIT)
    return Response(parts, mimetype="text/event-stream", headers={"Cache-Control": "no-store"})


@bp.get("/api/stream")
def api_stream():
    return _long(_stream(request.args.get("pane")))


def _stream(pane):
    """The whole state, then what changed since the last thing said. A slow page gets fewer, larger differences."""
    with live.watch(pane):
        version = live.wait(-1, 0)
        state, said = live.state(pane), time.monotonic()
        yield f"event: state\ndata: {json.dumps(state)}\n\n"
        while True:
            version = live.wait(version, max(0.0, said + BEAT - time.monotonic()))
            before, state = state, live.state(pane)
            changed = live.diff(before, state)
            if changed:
                yield f"event: diff\ndata: {json.dumps(changed)}\n\n"
            elif time.monotonic() - said >= BEAT:
                yield ":\n\n"
            else:
                continue
            said = time.monotonic()


def _int(v):
    return isinstance(v, int) and not isinstance(v, bool) and v >= 0


def _str(v):
    return isinstance(v, str)


FIELDS = {"hello": {"id": _str}, "turn-start": {"turn": _str}, "turn-end": {"turn": _str}, "taken": {"client_id": _str},
          "step-end": {"turn": _str, "step": _int, "blocks": lambda v: isinstance(v, list) and all(map(_int, v)), "tool": lambda v: isinstance(v, bool)},
          "outcome": {"client_id": _str, "ok": lambda v: isinstance(v, bool)}}
BLOCK = {"turn": _str, "step": _int, "block": _int, "at": _int, "text": _str}


def _has(d, fields):
    return (isinstance(d, dict) and all(k in d and ok(d[k]) for k, ok in fields.items())
            and all(d.get(k) is None or _str(d[k]) for k in ("agent", "name", "error")))


def _event_ok(e):
    return _has(e, {"k": _str, "at": _int}) and _has(e, FIELDS.get(e["k"], {}))  # a kind of a newer add-on is passed over


@bp.post("/feed/events")
def feed_events():
    """One post of the add-on (live.feed). A post of another form is refused whole, so nothing half of it stays."""
    body = request.get_json(silent=True)
    if (not _has(body, {"load": _str, "session_id": _str}) or not body["load"] or not isinstance(body.get("events"), list)
            or not isinstance(body.get("blocks"), list) or not all(map(_event_ok, body["events"]))
            or not all(_has(b, BLOCK) for b in body["blocks"])):
        return jsonify({"error": "not a post of the add-on"}), 400
    got = live.feed(body)
    return ("", 204) if got is None else jsonify(got)


@bp.get("/feed/commands")
def feed_commands():
    """The add-on's command connection: one JSON object a line, an empty line now and then."""
    load, sid = request.args.get("load"), request.args.get("session_id")
    if not load or not sid:
        return jsonify({"error": "need load and session_id"}), 400
    lines = live.link(load, sid)
    if lines is None:  # 204 sends the add-on away for a minute: not while herdr's tabs are still to be read
        return "", 503 if live._stale else 204
    return _long(lines)


# Sending. One message at a time per pane: the live check, the box check and the submit run under the pane's lock.
MAX_SEND = 100_000  # one argv string; Linux caps a single argument at 128 KiB
_locks: dict[str, threading.Lock] = {}


# Every press on a tab is written down here, whichever route takes it: send, report, box, stop, switch, close.
@bp.before_request
def _pressed():
    if request.method == "POST" and "pane" in (request.view_args or {}) and request.endpoint != "console.api_unsent":  # no press
        g.began = time.monotonic()
        record.press(request.view_args["pane"], request.path.rsplit("/", 1)[-1])


@bp.after_request
def _recorded(answer):
    if "began" in g:
        small = (request.content_length or 0) <= MAX_SEND + 4096
        asked, said = small and request.get_json(silent=True), answer.get_json(silent=True)
        asked, said = (x if isinstance(x, dict) else {} for x in (asked, said))
        more = {k: str(asked[k])[:100] for k in ("session_id", "client_id", "command", "value") if k in asked}
        more |= {k: said[k] for k in ("state", "error") if k in said}
        if "why" in g:
            more["error"] = g.why
        record.write(request.path.rsplit("/", 1)[-1], request.view_args["pane"], **more, code=answer.status_code,
                     took=round(time.monotonic() - g.began, 2))
    return answer


def pane_lock(pane):
    return _locks.setdefault(pane, threading.Lock())


def _here(pane, session_id):
    """again in a refusal, here and in _refused: nothing was handed over, so the same message may be tried again.
    (row, None) while the pane's Claude process lives and still has session_id, else (None, error response).
    row: herdr's own row, asked in this request, plus the live tab, its pid and Claude Code's word on it (said)."""
    try:
        row = next((a for a in hsock.agents() if a["pane"] == pane), None)
    except (hsock.Error, LookupError, TypeError, AttributeError):
        return None, ({"error": "herdr unavailable"}, 502)
    tab = live.tab(pane)
    if row and tab and live._lives(tab, {}):
        own = hsock.session(tab.pid) or {"session_id": tab.sid, "status": tab.said}
        if own["session_id"] == session_id:
            return {**row, "session_id": session_id, "tab": tab, "pid": tab.pid, "said": own["status"]}, None
    return None, ({"error": "this tab changed", "again": True}, 409)


# Conversations as their files hold them, open or closed, and the jobs no tab has open.

def _saved(session_id):
    """The file of a conversation the lists know. The id is looked up among them, never made into a path."""
    if not transcript.UUID.fullmatch(session_id):
        return None
    if not past.ready():
        live.read_jobs()
    path = past.find(session_id)
    if not path:  # /clear just made it
        tab = live.shows(session_id)
        path = tab and tab.path
    return path


def _gone():
    return jsonify({"error": "this conversation is no longer on this PC"}), 404


def _byte(name):
    """A place in a file from the address: plain digits, else ValueError."""
    n = request.args.get(name, "")
    if not re.fullmatch(r"[0-9]{1,15}", n):
        raise ValueError(f"{name} must be a number")
    return int(n)


@bp.get("/api/conversation/<session_id>")
def api_conversation(session_id):
    """One page, the newest without before; start is the next older page's before."""
    path = _saved(session_id)
    if not path:
        return _gone()
    try:
        got = transcript.page(path, _byte("before") if "before" in request.args else None)
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except OSError:
        return _gone()
    return jsonify({**got, "cards": report.carry(got["cards"])})


@bp.get("/api/conversation/<session_id>/output")
def api_output(session_id):
    """All of a step's output: at is its result card's own place (off)."""
    path = _saved(session_id)
    if not path:
        return _gone()
    try:
        text = transcript.output(path, _byte("at"), request.args.get("id"))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except OSError:
        return _gone()
    return jsonify({"text": text}) if text is not None else (jsonify({"error": "no such output there"}), 400)


@bp.get("/api/skills")
def api_skills():
    return jsonify({"skills": skills.listing()})


@bp.get("/api/past")
def api_past():
    live.read_jobs()
    if live._stale:
        return jsonify({"error": "herdr has not said yet which tabs are open"}), 503
    said.read()
    return jsonify({"jobs": past.listing(live.open_ids())})


@bp.get("/api/search")
def api_search():
    """Jobs by name and by what was said in them, open or not. job: all the matches of that one."""
    q, job = request.args.get("q", ""), request.args.get("job")
    if len(q) > 200:
        return jsonify({"error": "q is too long"}), 400
    if not past.ready():
        live.read_jobs()
    said.wait(said.read())
    got = said.search(q, job, live.open_ids())
    return jsonify(got) if got else _gone()


@bp.get("/api/past/<session_id>")
def api_past_one(session_id):
    """One conversation's name, times and folder, its job's earlier parts, and the tab it is open in."""
    job = past.job(session_id) if _saved(session_id) else None
    if not job:
        return _gone()
    tab = live.shows(session_id)
    return jsonify({"name": job["name"], "parts": live.earlier(job), "at": job["parts"][0]["at"], "end": job["parts"][0]["end"],
                    "cwd": past.folder(session_id), "open": tab.pane if tab else None})


OPENING = 60.0  # seconds a new tab may take until its Claude is in the process list; from then on that list says whether it still starts
_opening: dict[str, tuple[str, float]] = {}  # session id -> (pane, since)
_open_lock = threading.Lock()


@bp.post("/api/past/<session_id>/open")
def api_past_open(session_id):
    """A closed conversation in a tab of its own again. opened: false when it was open, or on its way, already."""
    with _open_lock:
        live.read_jobs()
        path = _saved(session_id)
        if not path:
            return _gone()
        if live._stale:
            return jsonify({"error": "herdr has not said yet which tabs are open"}), 503
        tab = live.shows(session_id)
        pane, since = (tab.pane, 0) if tab else _opening.get(session_id, (None, 0))
        starting = pane and live.shown.get(session_id, 0) < since and (  # else it came up and went on
            time.monotonic() - since < OPENING or procs.running(f"--resume {session_id}", pane) is not False)
        if tab or (starting and herdr.pane(pane)):
            return jsonify({"ok": True, "pane": pane, "opened": False})
        if any(s["session_id"] == session_id for s in hsock.sessions().values()):
            return jsonify({"error": "it is open in a terminal outside this page"}), 409
        if all(j["session_id"] != session_id for j in past.listing(live.open_ids())):
            return jsonify({"error": "this work went on in a later conversation: open that one"}), 409
        folder = past.folder(session_id)
        if not folder or not os.path.isdir(folder):
            return jsonify({"error": f"its folder is gone: {folder}"}), 409
        got = herdr.tab_create(folder, {"HERDR_TAB_RESUME": session_id})
        pane = (got.get("root_pane") or {}).get("pane_id") if got else None
        if not pane:
            return jsonify({"error": "herdr could not open a tab"}), 502
        _opening[session_id] = (pane, time.monotonic())
    return jsonify({"ok": True, "pane": pane, "opened": True})


def _post_body():
    """(body, None) for a JSON object with a string session_id, else (None, error response)."""
    if (request.content_length or 0) > MAX_SEND + 4096:
        return None, (jsonify({"error": "message too large"}), 413)
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or not isinstance(body.get("session_id"), str):
        return None, (jsonify({"error": "need session_id"}), 400)
    return body, None


def _message():
    """_post_body() for a request that hands over a message: it also names it, with the page's own client_id."""
    body, bad = _post_body()
    if not bad and not (isinstance(body.get("client_id"), str) and 0 < len(body["client_id"]) <= 100):
        return None, (jsonify({"error": "need client_id"}), 400)
    return body, bad


@bp.post("/api/tab/<pane>/send")
def api_send(pane):
    body, bad = _message()
    if bad:
        return bad
    text, items = body.get("text", ""), body.get("items", [])
    if (not isinstance(text, str) or not isinstance(items, list) or not all(isinstance(i, str) for i in items)):
        return jsonify({"error": "text must be a string and items a list of ids"}), 400
    if not text.strip() and not items:
        return jsonify({"error": "nothing to send"}), 400
    if items:
        from viewer import store  # with its image library a tenth of a second or more, and few messages carry a file
        by_id = {i["id"]: i for i in store.feed()}
        if any(i not in by_id for i in items):
            return jsonify({"error": "unknown file"}), 400
        files = [p for i in dict.fromkeys(items) for p in store.paths(by_id[i])]
        text = text.rstrip() + ("\n\n" if text.strip() else "") + "\n".join(files)
    if len(text.encode()) > MAX_SEND:
        return jsonify({"error": "message too large"}), 413
    with pane_lock(pane):
        known = _known(pane, body)
        if known:
            return known
        row, bad = _here(pane, body["session_id"])
        return bad or _hand_over(row, text, body["client_id"])


def _known(pane, body):
    """The answer for a message handed over before, None for a new one. Asked first: the tab may have moved on since."""
    tab = live.tab(pane)
    return _told(tab, body["client_id"]) if tab and body["client_id"] in tab.outcomes else None


def _told(tab, client_id):
    was = tab.outcomes[client_id]
    if was["code"] == 200:
        return jsonify({"ok": True, "state": was["state"]})
    g.why = was["log"]  # the tab's own words can hold some of his
    return jsonify({"error": was["error"]}), was["code"]


def _hand_over(row, text, client_id):
    """Inside pane_lock: to the add-on when it is connected, else typed; never both, and never again under this id."""
    tab, command = row["tab"], transcript.is_command(text)
    typed = text.lstrip().startswith("/") or not live.connected(tab)  # Claude Code refuses a leading / from an add-on, paths too
    bad = _refused(row, typed)
    if bad:
        return bad
    if not typed and tab.unsent:
        _room(row)
    live.sending(tab, client_id, answers=not command, text=text)
    if typed:
        error = _type(row["pane"], text)
        live.became(tab, client_id, *(("failed", error, 502) if error else ("typed",)))
    else:
        live.submit(tab, {"op": "submit", "client_id": client_id, "session_id": row["session_id"], "text": text,
                          "wait": row["status"] != "working" and tab.status != "working"})
    return _told(tab, client_id)


def _refused(row, typed):
    if row["status"] == "blocked" or row["said"] == "waiting":  # a dialog is open: it would take the keys
        return jsonify({"error": "answer the prompt first"}), 409
    if typed and not herdr.box_empty(row["pane"]) and not _room(row):
        return jsonify({"error": "the terminal box has text", "again": True}), 409
    return None


def _room(row):
    """Takes a message of his that never went out from the terminal's box, so it does not hold up what he does now; a page gets
    its words, whatever comes of that. True once the box is empty."""
    got = live.read_box(row["tab"])
    if not got or not got["text"] or not live.superseded(row["tab"], got):
        return False
    words, empty = herdr.clear_box(row["pane"])
    if words:
        live.lifted(row["tab"], got, words, empty)
    return empty


def _type(pane, text):
    """Types the message; what went wrong, or ""."""
    got = herdr.submit(pane, text)
    if got["error"] == "sent_partly":
        return "the text may still be in the terminal's box: look there before sending again"
    return "" if got["ok"] else got["error"] or "send failed"


# Model and effort. /model on a tab with a conversation opens a terminal dialog the page cannot answer, so this
# route submits the command and answers that one dialog itself: the page has already asked him the same question.
CHOICES = {"model": transcript.MODELS, "effort": transcript.EFFORTS}
SWITCH_WAIT = 8.0  # seconds for the terminal to show the switch
_SWITCH_POLL = 0.25


def _landed(text, command, value):
    """How many "Set model to Sonnet ..." or "Set effort level to high ..." lines the terminal text shows."""
    what = "model" if command == "model" else "effort level"
    return len(re.findall(rf"Set {what} to `?(?:claude-)?{value}\b", text, re.I))


def _asks_switch(text, value):
    """True only when the foot of the terminal is the "Switch model?" dialog with its cursor on Yes for this model."""
    foot = "\n".join([ln for ln in text.splitlines() if ln.strip()][-14:])
    return "Switch model?" in foot and bool(re.search(rf"\u276f\s*1\.\s*Yes, switch to {value}\b", foot, re.I))


@bp.post("/api/tab/<pane>/switch")
def api_switch(pane):
    """{session_id, command: model|effort, value}: types the command, then waits until the terminal shows it took."""
    body, bad = _post_body()
    if bad:
        return bad
    command, value = body.get("command"), body.get("value")
    if not isinstance(command, str) or not isinstance(value, str) or value not in CHOICES.get(command, ()):
        return jsonify({"error": "need command model or effort and one of its values"}), 400
    with pane_lock(pane):
        row, bad = _here(pane, body["session_id"])
        bad = bad or _refused(row, typed=True)
        if bad:
            return bad
        before, begun = _landed(herdr.read(pane), command, value), time.time()
        error = _type(pane, f"/{command} {value}")
        if error:
            return jsonify({"error": error}), 502
        start, answered = time.time(), False
        while time.time() - start < SWITCH_WAIT:
            text = herdr.read(pane)
            said = live.said(row["session_id"]).get(command)
            if _landed(text, command, value) > before or (said and said[0] == value and said[1] >= begun - 1):
                since = None if row["said"] == "busy" else time.time()
                live.switched(row["pid"], command, value, since)
                return jsonify({"ok": True})
            if command == "model" and not answered and _asks_switch(text, value):
                answered = herdr.send_keys(pane, "enter")
            time.sleep(_SWITCH_POLL)
    return jsonify({"error": f"the terminal did not confirm the {command} switch: look at the tab"}), 502


def _choice_ok(c):
    return (isinstance(c, dict) and isinstance(c.get("note", ""), str)
            and c.get("verdict") in (None, "approve", "deny", "other")
            and (c.get("pick") is None or (isinstance(c["pick"], int) and not isinstance(c["pick"], bool))))


@bp.post("/api/tab/<pane>/report")
def api_report(pane):
    """Answer the live report: one choice per item, sent as the decision strip's own text."""
    body, bad = _message()
    if bad:
        return bad
    rid, choices = body.get("report_id"), body.get("choices")
    if not isinstance(rid, str) or not isinstance(choices, list) or not all(_choice_ok(c) for c in choices):
        return jsonify({"error": "need report_id and choices"}), 400
    changed = (jsonify({"error": "this report changed"}), 409)
    with pane_lock(pane):
        known = _known(pane, body)
        if known:
            return known
        row, bad = _here(pane, body["session_id"])
        if bad:
            return bad
        tab = row["tab"]
        live._look(tab)  # a reply that landed since the page's last word counts
        if tab.answered and tab.answered[0] == rid:
            return jsonify({"error": "already answered"}), 409
        got = live.turn_report(tab.shown)
        if got is None or got[1] is None or str(got[1]["off"]) != rid:
            return changed
        items = report.parse_report(got[0])
        if not items or len(items) != len(choices) or any(
                c.get("pick") is not None and not 0 <= c["pick"] < len(it["picks"]) for it, c in zip(items, choices)):
            return changed
        return _hand_over(row, report.compose_decisions(items, choices), body["client_id"])


def _page(page):
    return isinstance(page, str) and 0 < len(page) <= 100


@bp.post("/api/tab/<pane>/box")
def api_box(pane):
    """{session_id, text, do: send | take, page}: what stands in the terminal's box is sent, or taken out of it because the page
    puts the words into its own message box; only when it is still the text the page showed. page: as in unsent, may be missing.
    The same for a message that is out of that box already and waits for a page (live.lifted). A take answers with the words that
    really stood there, whether he had changed them (edited), and whether some are in that box still (left)."""
    body, bad = _post_body()
    if bad:
        return bad
    text, take, page = body.get("text"), body.get("do") == "take", body.get("page")
    if not isinstance(text, str) or not text.strip() or body.get("do") not in ("send", "take"):
        return jsonify({"error": "need text, and do: send or take"}), 400
    if page is not None and not _page(page):
        return jsonify({"error": "page is no page id"}), 400
    with pane_lock(pane):
        row, bad = _here(pane, body["session_id"])
        if not bad and row["tab"].loose:
            return _loose(row, text, take, page)
        bad = bad or _refused(row, typed=False)
        if bad:
            return bad
        if "working" in (row["status"], row["tab"].status):
            return jsonify({"error": "the tab is working"}), 409
        now = live.read_box(row["tab"])
        if not now or now["text"] != text:
            return jsonify({"error": "the terminal's box changed"}), 409
        if take and page:  # before the words leave the terminal, so no look finds them in neither place
            live.wrote(pane, page, True)
        words, empty = herdr.clear_box(pane) if take else ("", herdr.send_box(pane, text))
        if words:
            live.lifted(row["tab"], now, words, empty)
            return _loose(row, row["tab"].loose["text"], True, page, left=not empty)
        if not empty:
            return jsonify({"error": "the text is still in the terminal's box: look at the tab"}), 502
    return jsonify({"ok": True})


def _loose(row, text, take, page, left=False):
    """Inside pane_lock: api_box for a message that waits in this program. The terminal is not touched by a take."""
    tab = row["tab"]
    waits = tab.loose
    if text != waits["text"]:
        return jsonify({"error": "the terminal's box changed"}), 409
    if take and page:
        live.wrote(row["pane"], page, True)
    if not take:
        bad = _refused(row, typed=True)
        if bad:
            return bad
        error = _type(row["pane"], text)
        if error:
            return jsonify({"error": error}), 502
    live.dropped(tab)
    return jsonify({"ok": True, "text": text, "edited": "of" in waits, "left": left})


@bp.post("/api/tab/<pane>/stop")
def api_stop(pane):
    body, bad = _post_body()
    if bad:
        return bad
    with pane_lock(pane):
        row, bad = _here(pane, body["session_id"])
        if bad:
            return bad
        works = row["status"] == "working" or (
            row["status"] != "blocked" and row["said"] == "busy" and live.trusted(row["tab"], live._now()))
        if not works:  # an escape at rest opens the rewind menu, in a dialog it is a No
            return jsonify({"error": "nothing is running"}), 409
        row["tab"].halted = live._now()
        try:
            hsock.esc(pane)
        except hsock.Error:
            return jsonify({"error": "the terminal did not confirm the stop: look at the tab"}), 502
    return jsonify({"ok": True})


@bp.post("/api/tabs/new")
def api_new_tab():
    """A vault Claude tab; the body is ignored, so no caller picks the folder or the environment."""
    got = herdr.tab_create(str(VAULT), {})
    if not got:
        return jsonify({"error": "herdr could not open a tab"}), 502
    return jsonify({"ok": True, "pane": (got.get("root_pane") or {}).get("pane_id")})


# Clear closes tabs at rest that have nothing going. The same look answers for the list and again at each close.
LOOK = 3.0  # seconds
WAKES = Path.home() / ".config" / "herdr-tab" / "wakes"  # a file per session with a wake-up set, kept by the end-of-turn hook (tab-done.py)
UNKNOWN = "could not check"


def _wakes(note) -> bool:
    """Whether a wake-up in the note still stands. A one-time one is over after its time: a tab opened again has had no end
    of turn since the note. Not known counts as standing."""
    now = time.time() * 1000 - 60_000
    try:
        crons = json.loads(note.read_text(encoding="utf-8"))
        return not crons or any(c["recurring"] is not False or c["next_fire_at"] > now for c in crons)
    except FileNotFoundError:
        return False
    except (OSError, ValueError, LookupError, TypeError):
        return True


def _stays(tab, panes, steps):
    """Why Clear leaves this tab at rest alone, or None. steps: checklist.unticked()."""
    begun = time.monotonic()
    if not herdr.box_empty(tab.pane, LOOK):
        return UNKNOWN if time.monotonic() - begun >= LOOK else "text in its box"
    running = procs.commands(tab.pid, unread=True)
    if running is None:
        return UNKNOWN
    if running:
        return "a command is running"
    if tab.helpers or (tab.path and transcript.helping(tab.path, time.time())):
        return "a helper is running"
    if steps is None:
        return UNKNOWN
    left = steps.get(tab.pid, 0)
    if left:
        return f"{left} step{'s' if left > 1 else ''} left on its checklist"
    if tab.sid and _wakes(WAKES / tab.sid):
        return "it set itself a wake-up"
    if panes > 1:
        return "it has other panes"
    if tab.view["unsure"]:
        return "your answers may not have arrived"
    return _unsent(tab)


def _unsent(tab):
    """Words of his for this tab that are in no conversation."""
    return live.written(tab.pane) or live.undelivered(tab)


@bp.get("/api/clear")
def api_clear():
    """The tabs at rest, each with why Clear leaves it alone (stays, null when it may close), and how many are not at rest."""
    if live._stale:
        return jsonify({"error": "herdr has not said yet which tabs are open"}), 503
    rows = [(t, t.row) for t in live._all() if t.row]
    count = Counter(r["status"] for _, r in rows)
    rest = [(t, r) for t, r in rows if r["status"] in ("idle", "finished")]
    due = time.monotonic() + LOOK
    pool = ThreadPoolExecutor(6)
    try:
        steps = checklist.unticked(VAULT)
        looks = [pool.submit(_stays, t, t.herdr["panes"], steps) for t, _ in rest]
        tabs = [{"pane": t.pane, "session_id": r["session_id"], "job": r["job"], "topic": r["topic"], "status": r["status"],
                 "stays": _answer(look, due)} for (t, r), look in zip(rest, looks)]
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    return jsonify({"tabs": tabs, "working": count["working"], "waiting": count["waiting on you"]})


def _answer(look, due):
    try:
        return look.result(max(0.0, due - time.monotonic()))
    except TimeoutError:
        return UNKNOWN
    except Exception:  # one tab's broken look must not take the list with it
        logging.exception("clear: a tab could not be checked")
        return UNKNOWN


_wait = time.sleep  # the tests put their own here


def _at_rest(pane, session_id):
    """_here, and refused while the tab works or waits on him."""
    row, bad = _here(pane, session_id)
    if bad:
        return None, bad
    live.look_permissions()
    live._look(row["tab"])
    now = (row["status"], row["tab"].status)
    if "working" in now:
        return None, ({"error": "the tab is working"}, 409)
    if "blocked" in now or "waiting on you" in now:
        return None, ({"error": "the tab is waiting on you"}, 409)
    return row, None


@bp.post("/api/tab/<pane>/close")
def api_close(pane):
    """Close a tab at rest: refused while it works, waits on him or has text in its box. The tab id is herdr's.
    ends: the helpers and background commands the page told him would end; one it did not name refuses the close.
    clear: Clear asks, so everything that keeps a tab off its list refuses here too."""
    body, bad = _post_body()
    if bad:
        return bad
    ends = body.get("ends", [])
    if not _names(ends):
        return jsonify({"error": "ends must be a list of names"}), 400
    clear = body.get("clear", False)
    if not isinstance(clear, bool):
        return jsonify({"error": "clear must be true or false"}), 400
    return _close(pane, body["session_id"], ends, clear) or jsonify({"ok": True})


def _names(got):
    return isinstance(got, list) and all(isinstance(x, str) for x in got)


def _close(pane, session_id, ends, clear, last=None):
    """The one way a tab closes: None once it is closed, else the refusal. last(tab): one more look right before the close,
    why the tab stays or None; Clear looks for words he began since on any device."""
    with pane_lock(pane):
        if not clear:  # a message he stopped would count as waiting on him
            row, bad = _here(pane, session_id)
            if bad:
                return bad
            if not herdr.box_empty(pane):
                _room(row)
        row, bad = _at_rest(pane, session_id)
        if bad:
            return bad
        why = _stays(row["tab"], row["panes"], checklist.unticked(VAULT)) if clear else None
        if why:
            return {"error": why}, 409
        for look in range(2):  # an Enter in the terminal just now leaves the box empty before anything shows its turn
            if look:
                _wait(live.SETTLE / 1000)
            if not herdr.box_empty(pane):
                return {"error": "the terminal box has text"}, 409
        row, bad = _at_rest(pane, session_id)
        if bad:
            return bad
        if row["panes"] > 1:
            return {"error": "this tab has other panes: close it in the terminal"}, 409
        more = Counter(row["tab"].row["bg"]) - Counter(ends)
        if more:
            return {"error": "this would also end " + ", ".join(more)}, 409
        last = last or (_unsent if clear else None)
        why = last(row["tab"]) if last else None
        if why:
            return {"error": why}, 409
        if not herdr.tab_close(row["tab_id"]):
            return {"error": "herdr could not close the tab"}, 502
    return None


@bp.post("/api/tab/<pane>/unsent")
def api_unsent(pane):
    """{session_id, page, text, back}: whether something of his stands in that page's message box for this tab, and the
    client ids of the messages that did not arrive whose words are in it since the last time."""
    body, bad = _post_body()
    if bad:
        return bad
    page, text, back = body.get("page"), body.get("text"), body.get("back", [])
    if not _page(page) or not isinstance(text, bool) or not _names(back):
        return jsonify({"error": "need page, text: true or false, and back: a list of ids"}), 400
    if not live.tab(pane):
        return jsonify({"error": "this tab changed"}), 409
    live.wrote(pane, page, text, back)
    return jsonify({"ok": True})


# While memory is short a finished tab closes by itself: once a minute (live.start) the one that finished longest ago, through
# the same looks as Clear. Any doubt, an error too, keeps the tab.
DONE = 1_800_000  # ms a tab has been finished
UP = 600.0  # seconds this program has run: the open pages have told of their boxes by then
CLOSED = 50  # noted in closed.json, which the Conductor page shows


def _keeps(tab):
    """Why this tab does not close by itself, or None. Asked before the looks of Clear and again right before the close."""
    if tab.pane in hsock.focused():
        return "it is the tab on his screen"
    live.look_permissions()
    live._look(tab)
    if live._stale:
        return "herdr has not said which tabs are open"
    if tab.status != "finished" or live._now() - tab.since < DONE:
        return "it has not been finished for long"
    if live._watched[tab.pane]:
        return "a page shows it"
    if not past.kept(tab.sid):
        return "the past list could not show it"
    return _unsent(tab) or _prompted(tab)


def _prompted(tab):
    """The conductor types into tabs from the Hub's program, so pane_lock does not hold it off: its own note of each prompt,
    written before it types, says whether one waits for this tab, is being typed or landed since the tab finished."""
    since = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(tab.since / 1000))
    with closing(store.connect(VAULT / "data" / "conductor.db")) as conn:
        if conn.execute("SELECT 1 FROM items WHERE pane_id=? AND (state IN ('queued','sending','uncertain') "
                        "OR (state='delivered' AND updated>?))", (tab.pane, since)).fetchone():
            return "the conductor has a prompt for it"
    return None


def make_room():
    if live._stale or time.monotonic() - live._up < UP or not workload.short(workload.reading()):
        return
    old = (t for t in live._all() if t.status == "finished" and live._now() - t.since >= DONE)
    for tab in sorted(old, key=lambda t: t.since):
        try:
            closed = not _keeps(tab) and _close(tab.pane, tab.sid, [], True, _keeps) is None
        except Exception:  # the next one may still close
            logging.exception("room: a tab could not be checked")
            continue
        if closed:
            title = tab.row["job"] or tab.row["topic"]
            record.write("closed by itself", tab.pane, session_id=tab.sid)
            was = workload._read(workload.DIR / "closed.json")
            workload._write(workload.DIR / "closed.json", [
                {"pane": tab.pane, "title": title, "session_id": tab.sid, "at": live._now() // 1000},
                *(was if isinstance(was, list) else [])][:CLOSED])
            return


# Permission cards: the hook posts and polls on the feed, the page answers.
HOOK_BODY = 65536  # the hook trims tool_input to fit


@bp.post("/feed/permission")
def permission_new():
    if request.content_length > HOOK_BODY:
        return jsonify({"error": "body too large"}), 413
    body = request.get_json(silent=True)
    if (not isinstance(body, dict) or not isinstance(body.get("session_id"), str) or not isinstance(body.get("tool_name"), str)
            or not isinstance(body.get("hook_pid"), int) or isinstance(body["hook_pid"], bool) or body["hook_pid"] < 2):
        return jsonify({"error": "need session_id, tool_name and hook_pid"}), 400
    tab = live.shows(body["session_id"])
    if tab is None:  # a session the list cannot show (background agent, -p run, a tab outside herdr): the terminal asks alone
        return "", 204
    try:
        rid = permissions.add(tab.sid, body)
    except permissions.Refused as e:
        return jsonify({"error": e.error}), e.status
    live.look_permissions()
    return ("", 204) if rid is None else jsonify({"id": rid})


@bp.get("/feed/permission/<rid>")
def permission_state(rid):
    got = permissions.poll(rid)
    if got and got["state"] == "delivered":
        live.look_permissions()
    return (jsonify(got), 200) if got else (jsonify({"error": "unknown request"}), 404)


@bp.post("/api/permission/<rid>/answer")
def permission_answer(rid):
    body = request.get_json(silent=True)
    choice = body.get("answer") if isinstance(body, dict) else None
    if choice not in ("allow", "deny"):
        return jsonify({"error": "answer must be allow or deny"}), 400
    try:
        permissions.answer(rid, choice)
    except permissions.Refused as e:
        return jsonify({"error": e.error}), e.status
    live.look_permissions()
    return jsonify({"state": "answered"})
