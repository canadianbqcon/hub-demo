"""Console Hub blueprint: routes under /console.

The page, the tab list and a tab's conversation log. Reading and parsing live in
console/transcript.py, report.py and checklist.py; the herdr calls in conductor/herdr.py.
"""

from __future__ import annotations

import os
import re
import sys
import threading
from contextlib import contextmanager
from pathlib import Path

from flask import Blueprint, jsonify, request, send_from_directory

# hub/ and dashboard/ on sys.path so conductor, viewer and vault_path import when this file loads standalone
for _p in (Path(__file__).resolve().parents[1], Path(__file__).resolve().parents[2]):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))
from console import checklist, permissions, report, transcript  # noqa: E402
from conductor import herdr  # noqa: E402
from forge import draft_feed  # noqa: E402
from marks.api import _same_site  # noqa: E402
from vault_path import vault_root  # noqa: E402
from viewer import store, terminals  # noqa: E402

VAULT = vault_root()
RANK = {"waiting on you": 0, "working": 1, "finished": 2, "idle": 3}

bp = Blueprint("console", __name__, static_folder="frontend/static", url_prefix="/console")

_FRONTEND_DIR = os.path.join(os.path.dirname(__file__), "frontend")
_last_good: list[dict] = []  # the tab list of the last herdr answer that worked
_report_cache: dict[str, tuple] = {}  # transcript path -> (size, mtime_ns, (asked, finished))


@bp.route("/")
def index():
    return send_from_directory(_FRONTEND_DIR, "console.html")


def _turn_report(events):
    """(text, event) of the report this turn answers, or None once he has typed since or with no reply.
    event is the claude event the text came from (None when no reply holds a report)."""
    claude = [i for i, e in enumerate(events) if e["k"] == "claude"]
    if not claude or any(e["k"] == "you" for e in events[claude[-1]:]):  # he has typed since: nothing is waiting
        return None
    messages = [{"role": "assistant" if e["k"] == "claude" else "user", "text": e["text"], "toolResults": False}
                for e in events if e["k"] in ("claude", "you")]
    text = report.report_for_turn(events[claude[-1]]["text"], messages)
    return text, next((events[i] for i in reversed(claude) if events[i]["text"] == text), None)


def _newest_report(events):
    """(asked, finished) for the newest report: asked is true with unanswered items or a Workbench wait."""
    got = _turn_report(events)
    if got is None:
        return False, False
    text = got[0]
    asked = bool(report.parse_report(text)) or report.workbench_wait(text)
    return asked, report.is_full_report(text) and not asked


def _reply_state(row, live_ids):
    path = transcript.find(row["session_id"], live_ids)
    if path is None:
        return False, False
    try:
        st = path.stat()
        hit = _report_cache.get(str(path))
        if hit and hit[:2] == (st.st_size, st.st_mtime_ns):
            return hit[2]
        state = _newest_report(transcript.first(path)["events"])
        _report_cache[str(path)] = (st.st_size, st.st_mtime_ns, state)
        return state
    except OSError:
        return False, False


def _status(row, asked, finished, perm=()):
    # claude agents --json status: busy, waiting, idle (seen live 2026-12-20)
    if any(p["state"] == "open" for p in perm):
        return "waiting on you"
    if row["status"] == "busy":
        return "working"
    if row["status"] == "waiting" or asked:
        return "waiting on you"
    return "finished" if row["status"] == "idle" and finished else "idle"


@bp.get("/api/tabs")
def api_tabs():
    global _last_good
    permissions.touch()  # the page polls this only while visible: the hook's "a page is open"
    try:
        rows = terminals.terminals()
        live = {r["session_id"] for r in rows}
        tabs = []
        for r in rows:
            asked, finished = _reply_state(r, live)
            perm = permissions.rows(r["session_id"])
            tabs.append({"pane": r["pane"], "session_id": r["session_id"], "pid": r["pid"], "tab_id": r["tab_id"],
                         "topic": r["title"] or r.get("name") or "", "label": r["label"],
                         "status": _status(r, asked, finished, perm), "perm": perm})
        tabs.sort(key=lambda t: RANK[t["status"]])  # stable: terminals() is newest first
    except Exception:  # herdr or claude agents failed: the last good list, marked stale
        return jsonify({"tabs": _last_good, "stale": True})
    _last_good = tabs
    return jsonify({"tabs": tabs, "stale": False})


@bp.get("/api/tab/<pane>/log")
def api_log(pane):
    try:
        rows = terminals.terminals()
    except Exception:
        return jsonify({"error": "herdr unavailable"}), 502
    row = next((r for r in rows if r["pane"] == pane), None)
    if row is None:
        return jsonify({"error": "not a live Claude tab"}), 404
    since = request.args.get("since")
    cursor = None
    if since is not None:
        try:
            pos, ino = since.split(":")
            cursor = {"pos": int(pos), "ino": int(ino)}
            if cursor["pos"] < 0:
                raise ValueError
        except ValueError:
            return jsonify({"error": "since must be <pos>:<ino>"}), 400
    path = transcript.find(row["session_id"], {r["session_id"] for r in rows})
    if path is None:  # a tab with no conversation file yet
        got = {"events": [], "cursor": {"pos": 0, "ino": 0}, "truncated": False}
    elif cursor is None:
        got = transcript.first(path)
    else:
        got = transcript.since(path, cursor)
    for e in got["events"]:  # the page draws a report's questions from the same parse the answer route checks
        if e["k"] == "claude":
            e["items"], e["report"] = report.parse_report(e["text"]), report.split_report(e["text"])
    return jsonify({"reset": False, **got, "checklist": checklist.for_pid(row["pid"], VAULT)})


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


def _live_tab(pane, session_id):
    """(row, None) for the live tab whose session is still session_id, else (None, error response)."""
    try:
        row = next((r for r in terminals.terminals() if r["pane"] == pane), None)
    except Exception:
        return None, (jsonify({"error": "herdr unavailable"}), 502)
    if row is None or row["session_id"] != session_id:
        return None, (jsonify({"error": "this tab changed"}), 409)
    return row, None


def _post_body():
    """(body, None) for a same-site JSON object with a string session_id, else (None, error response)."""
    if not _same_site():
        return None, (jsonify({"error": "cross-site send refused"}), 403)
    if (request.content_length or 0) > MAX_SEND + 4096:
        return None, (jsonify({"error": "message too large"}), 413)
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or not isinstance(body.get("session_id"), str):
        return None, (jsonify({"error": "need session_id"}), 400)
    return body, None


@bp.post("/api/tab/<pane>/send")
def api_send(pane):
    body, bad = _post_body()
    if bad:
        return bad
    text, items = body.get("text", ""), body.get("items", [])
    if (not isinstance(text, str) or not isinstance(items, list) or not all(isinstance(i, str) for i in items)):
        return jsonify({"error": "text must be a string and items a list of ids"}), 400
    if not text.strip() and not items:
        return jsonify({"error": "nothing to send"}), 400
    if items:
        by_id = {i["id"]: i for i in store.feed()}
        if any(i not in by_id for i in items):
            return jsonify({"error": "unknown file"}), 400
        files = [p for i in dict.fromkeys(items) for p in store.paths(by_id[i])]
        text = text.rstrip() + ("\n\n" if text.strip() else "") + "\n".join(files)
    if len(text.encode()) > MAX_SEND:
        return jsonify({"error": "message too large"}), 413
    with pane_lock(pane):
        row, bad = _live_tab(pane, body["session_id"])
        if bad:
            return bad
        return _submit(pane, row, text)


def _submit(pane, row, text):
    """Inside pane_lock: the blocked and box checks, then the submit; the response for the caller to return."""
    live = herdr.pane(pane)
    if live is None:
        return jsonify({"error": "this tab changed"}), 409
    if row["status"] in ("waiting", "blocked") or live.get("agent_status") == "blocked":  # waiting = a dialog is open
        return jsonify({"error": "answer the prompt first"}), 409
    if not herdr.box_empty(pane):
        return jsonify({"error": "the terminal box has text"}), 409
    got = herdr.submit(pane, text)
    if got["error"] == "sent_partly":
        return jsonify({"error": "the send stopped partway: part of it is in the terminal box, clear it there"}), 502
    if not got["ok"]:
        return jsonify({"error": got["error"] or "send failed"}), 502
    return jsonify({"ok": True})


def _choice_ok(c):
    return (isinstance(c, dict) and isinstance(c.get("note", ""), str)
            and c.get("verdict") in (None, "approve", "deny", "other")
            and (c.get("pick") is None or (isinstance(c["pick"], int) and not isinstance(c["pick"], bool))))


@bp.post("/api/tab/<pane>/report")
def api_report(pane):
    """Answer the live report: one choice per item, sent as the decision strip's own text."""
    body, bad = _post_body()
    if bad:
        return bad
    rid, choices = body.get("report_id"), body.get("choices")
    if not isinstance(rid, str) or not isinstance(choices, list) or not all(_choice_ok(c) for c in choices):
        return jsonify({"error": "need report_id and choices"}), 400
    changed = (jsonify({"error": "this report changed"}), 409)
    with pane_lock(pane):
        row, bad = _live_tab(pane, body["session_id"])
        if bad:
            return bad
        path = transcript.find(row["session_id"], {row["session_id"]})
        try:
            got = _turn_report(transcript.first(path)["events"]) if path else None
        except OSError:
            got = None
        if got is None or got[1] is None or str(got[1]["off"]) != rid:
            return changed
        items = report.parse_report(got[0])
        if not items or len(items) != len(choices) or any(
                c.get("pick") is not None and not 0 <= c["pick"] < len(it["picks"]) for it, c in zip(items, choices)):
            return changed
        return _submit(pane, row, report.compose_decisions(items, choices))


@bp.post("/api/tab/<pane>/stop")
def api_stop(pane):
    body, bad = _post_body()
    if bad:
        return bad
    with pane_lock(pane):
        _row, bad = _live_tab(pane, body["session_id"])
        if bad:
            return bad
        ok = herdr.send_keys(pane, "esc")
    return (jsonify({"ok": True}), 200) if ok else (jsonify({"error": "stop failed"}), 502)


@bp.post("/api/tabs/new")
def api_new_tab():
    """A vault Claude tab; the body is ignored, so no caller picks the folder or the environment."""
    if not _same_site():
        return jsonify({"error": "cross-site request refused"}), 403
    got = herdr.tab_create(str(VAULT), {})
    if not got:
        return jsonify({"error": "herdr could not open a tab"}), 502
    return jsonify({"ok": True, "pane": (got.get("root_pane") or {}).get("pane_id")})


@bp.post("/api/tab/<pane>/close")
def api_close(pane):
    """Close an idle tab: refused while it works, waits on a prompt or has text in its box. The tab id is herdr's."""
    body, bad = _post_body()
    if bad:
        return bad
    with pane_lock(pane):
        row, bad = _live_tab(pane, body["session_id"])
        if bad:
            return bad
        live = herdr.pane(pane)
        if live is None:
            return jsonify({"error": "this tab changed"}), 409
        if row["status"] == "busy" or live.get("agent_status") == "working":
            return jsonify({"error": "the tab is working"}), 409
        if row["status"] in ("waiting", "blocked") or live.get("agent_status") == "blocked" or any(
                p["state"] == "open" for p in permissions.rows(row["session_id"])):
            return jsonify({"error": "the tab is waiting on you"}), 409
        if not herdr.box_empty(pane):
            return jsonify({"error": "the terminal box has text"}), 409
        listed = herdr.panes()
        if listed is None:
            return jsonify({"error": "herdr could not list panes"}), 502
        if any(p.get("tab_id") == live.get("tab_id") and p.get("pane_id") != pane for p in listed):
            return jsonify({"error": "this tab has other panes: close it in the terminal"}), 409
        if not live.get("tab_id") or not herdr.tab_close(live["tab_id"]):
            return jsonify({"error": "herdr could not close the tab"}), 502
    return jsonify({"ok": True})


# Permission cards. The hook has no session cookie, so these three are loopback-only and exempt
# from the sign-in gate (hook_exempt, used by app.py); the answer route is a page route.
HOOK_BODY = 65536  # the hook trims tool_input to fit
_HOOK_GET = re.compile(r"/console/api/permission/(open|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})")


def hook_exempt(method: str, path: str) -> bool:
    return (method == "GET" and bool(_HOOK_GET.fullmatch(path))) or (method == "POST" and path == "/console/api/permission")


def _hook_gate(body: bool):
    """An error response, or None for a loopback caller: forge/api.py _post_gate's rule. The Host check stops a
    DNS-rebound page; the proxy headers stop a tailnet device that `tailscale serve` delivers as 127.0.0.1."""
    host = request.host
    if (host if host.endswith("]") else host.rsplit(":", 1)[0]) not in ("127.0.0.1", "localhost", "[::1]"):
        return jsonify({"error": "loopback host only"}), 403
    proxied = "X-Forwarded-For" in request.headers or "Tailscale-User-Login" in request.headers
    bad = draft_feed.check_post(request.content_length if body else 0, proxied, request.remote_addr)
    if bad:
        return jsonify({"error": bad[1]}), bad[0]
    if body and request.content_length > HOOK_BODY:
        return jsonify({"error": "body too large"}), 413
    return None


@bp.get("/api/permission/open")
def permission_open():
    bad = _hook_gate(False)
    if bad:
        return bad
    return (jsonify({"open": True}), 200) if permissions.page_open() else (jsonify({"open": False}), 404)


@bp.post("/api/permission")
def permission_new():
    bad = _hook_gate(True)
    if bad:
        return bad
    body = request.get_json(silent=True)
    if (not isinstance(body, dict) or not isinstance(body.get("session_id"), str) or not isinstance(body.get("tool_name"), str)
            or not isinstance(body.get("hook_pid"), int) or isinstance(body["hook_pid"], bool) or body["hook_pid"] < 2):
        return jsonify({"error": "need session_id, tool_name and hook_pid"}), 400
    try:
        row = next((r for r in terminals.terminals() if r["session_id"] == body["session_id"]), None)
    except Exception:  # herdr down: no tab to show it on, the terminal asks alone
        row = None
    if row is None:  # a session the rail cannot show: background agent, -p run, a tab outside herdr
        return "", 204
    try:
        rid = permissions.add(row, body)
    except permissions.Refused as e:
        return jsonify({"error": e.error}), e.status
    return ("", 204) if rid is None else jsonify({"id": rid})


@bp.get("/api/permission/<rid>")
def permission_state(rid):
    bad = _hook_gate(False)
    if bad:
        return bad
    got = permissions.poll(rid)
    return (jsonify(got), 200) if got else (jsonify({"error": "unknown request"}), 404)


@bp.post("/api/permission/<rid>/answer")
def permission_answer(rid):
    if not _same_site():
        return jsonify({"error": "cross-site answer refused"}), 403
    body = request.get_json(silent=True)
    choice = body.get("answer") if isinstance(body, dict) else None
    if choice not in ("allow", "deny"):
        return jsonify({"error": "answer must be allow or deny"}), 400
    try:
        permissions.answer(rid, choice)
    except permissions.Refused as e:
        return jsonify({"error": e.error}), e.status
    return jsonify({"state": "answered"})
