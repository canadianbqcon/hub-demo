"""The Console program's routes (console/server.py serves them and decides who may call).

/console/api/ is the page's: sending, report answers, Stop, model and effort, tabs, permission answers.
/console/feed/ is the add-on's and the permission hook's. Reading and parsing live in console/transcript.py, report.py and
checklist.py; the herdr calls in conductor/herdr.py.
"""

from __future__ import annotations

import json
import re
import sys
import threading
import time
from collections import Counter
from contextlib import contextmanager
from pathlib import Path

from flask import Blueprint, Response, jsonify, request

# hub/ and dashboard/ on sys.path so conductor, viewer and vault_path import when this file loads standalone
for _p in (Path(__file__).resolve().parents[1], Path(__file__).resolve().parents[2]):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))
from console import before, hsock, live, permissions, report, transcript  # noqa: E402
from conductor import herdr  # noqa: E402
from vault_path import vault_root  # noqa: E402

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
_guard = threading.Lock()


@contextmanager
def pane_lock(pane):
    with _guard:
        lock = _locks.setdefault(pane, threading.Lock())
    with lock:
        yield


def _here(pane, session_id):
    """again in a refusal, here and in _refused: nothing was handed over, so the same message may be tried again.
    (row, None) while the pane's Claude process lives and still has session_id, else (None, error response).
    row: herdr's own row, asked in this request, plus the live tab, its pid and Claude Code's word on it (said)."""
    try:
        row = next((a for a in hsock.agents() if a["pane"] == pane), None)
    except (hsock.Error, LookupError, TypeError, AttributeError):
        return None, (jsonify({"error": "herdr unavailable"}), 502)
    tab = live.tab(pane)
    if row and tab and live._lives(tab, {}):
        own = hsock.session(tab.pid) or {"session_id": tab.sid, "status": tab.said}
        if own["session_id"] == session_id:
            return {**row, "session_id": session_id, "tab": tab, "pid": tab.pid, "said": own["status"]}, None
    return None, (jsonify({"error": "this tab changed", "again": True}), 409)


@bp.get("/api/tab/<pane>/before")
def api_before(pane):
    """The newest cards of the conversation this tab was handed from, `back` handoffs ago; before null when there is none,
    early when his first message, which would tell, has not come yet: the page asks again."""
    row, err = _here(pane, request.args.get("session_id"))
    if err:
        return err
    back = request.args.get("back", "1")
    if not re.fullmatch(r"[1-9]|[1-4][0-9]|50", back):
        return jsonify({"error": "bad request"}), 400
    path, resumed = row["tab"].path, None
    early = not path or before.early(path)
    for _ in range(int(back)):
        resumed = path and before.handoff(path)
        path = resumed and before.previous(path)
    if not path:
        return jsonify({"before": None, "early": early})
    try:
        got = transcript.first(path)
        cards = got["events"]
        mine = before.mine(path, cards[0]["off"]) if got["truncated"] and cards else []
    except OSError:
        return jsonify({"before": None})
    return jsonify({"before": {"session_id": path.stem, "file": resumed[0], "at": resumed[1], "cards": report.carry(cards), "mine": mine,
                               "truncated": got["truncated"], "more": bool(before.handoff(path))}})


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
    return jsonify({"error": was["error"]}), was["code"]


def _hand_over(row, text, client_id):
    """Inside pane_lock: to the add-on when it is connected, else typed; never both, and never again under this id."""
    tab, command = row["tab"], transcript.is_command(text)
    typed = text.lstrip().startswith("/") or not live.connected(tab)  # Claude Code refuses a leading / from an add-on, paths too
    bad = _refused(row, typed)
    if bad:
        return bad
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
    if typed and not herdr.box_empty(row["pane"]):
        return jsonify({"error": "the terminal box has text", "again": True}), 409
    return None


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


@bp.post("/api/tab/<pane>/box")
def api_box(pane):
    """{session_id, text, do: send|edit}: what stands in the terminal's box is sent, or taken out for the page's own box.
    Only when the box still holds the text the page showed."""
    body, bad = _post_body()
    if bad:
        return bad
    text, do = body.get("text"), body.get("do")
    if not isinstance(text, str) or not text.strip() or do not in ("send", "edit"):
        return jsonify({"error": "need text, and do: send or edit"}), 400
    with pane_lock(pane):
        row, bad = _here(pane, body["session_id"])
        bad = bad or _refused(row, typed=False)
        if bad:
            return bad
        if "working" in (row["status"], row["tab"].status):
            return jsonify({"error": "the tab is working"}), 409
        now = live.read_box(row["tab"])
        if not now or now["text"] != text:
            return jsonify({"error": "the terminal's box changed"}), 409
        if do == "edit" and not now["whole"]:
            return jsonify({"error": "only the terminal shows all of it: edit it there"}), 409
        if not (herdr.send_box(pane, text) if do == "send" else herdr.clear_box(pane)):
            return jsonify({"error": "the text is still in the terminal's box: look at the tab"}), 502
    return jsonify({"ok": True})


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


@bp.post("/api/tab/<pane>/close")
def api_close(pane):
    """Close a tab at rest: refused while it works, waits on him or has text in its box. The tab id is herdr's.
    ends: the helpers and background commands the page told him would end; one it did not name refuses the close."""
    body, bad = _post_body()
    if bad:
        return bad
    ends = body.get("ends", [])
    if not isinstance(ends, list) or not all(isinstance(x, str) for x in ends):
        return jsonify({"error": "ends must be a list of names"}), 400
    with pane_lock(pane):
        row, bad = _here(pane, body["session_id"])
        if bad:
            return bad
        live.look_permissions()
        live._look(row["tab"])
        now = (row["status"], row["tab"].status)
        if "working" in now:
            return jsonify({"error": "the tab is working"}), 409
        if "blocked" in now or "waiting on you" in now:
            return jsonify({"error": "the tab is waiting on you"}), 409
        if not herdr.box_empty(pane):
            return jsonify({"error": "the terminal box has text"}), 409
        if row["panes"] > 1:
            return jsonify({"error": "this tab has other panes: close it in the terminal"}), 409
        more = Counter(row["tab"].row["bg"]) - Counter(ends)
        if more:
            return jsonify({"error": "this would also end " + ", ".join(more)}), 409
        if not herdr.tab_close(row["tab_id"]):
            return jsonify({"error": "herdr could not close the tab"}), 502
    return jsonify({"ok": True})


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
        rid = permissions.add({"session_id": tab.sid, "pane": tab.pane}, body)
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
