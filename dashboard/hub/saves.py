"""A save sent twice is written once.

The browser gives each save an id (X-Hub-Save). The id is written as started before the save runs, and
its answer is written when it ends (speed.db, table saves), so a repeat gets the first answer. An id that
started and never ended is ambiguous: the change may or may not be in its database. That one is refused
with 409 {"unclear": true} instead of run, unless the browser marks it as safe to repeat (X-Hub-Again: 1,
a save that sets a value). X-Hub-Retry: 1 says an earlier send of this id got no answer.

A save whose id cannot be written still runs. Its id goes to data/speed-unrecorded.txt, where its retry
is found and refused as unclear.
"""
import json
import logging
import re
import threading
import time
from datetime import datetime, timedelta, timezone

from flask import Response, g, jsonify, request

from speed import db
from wheel import offline

log = logging.getLogger(__name__)

BODY_MAX = 256 * 1024
KEEP_DAYS = 7
_ID = re.compile(r"[A-Za-z0-9_-]{8,64}")

_lock = threading.Lock()        # guards everything below
_conn = None                    # one kept-open connection: opening a file on the Windows disk costs 13 to 57 ms
_running: set[str] = set()      # ids this process is running right now
_purged = 0.0


def _now(days_ago: int = 0) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")


def _unrecorded():
    return db.default_path().with_name("speed-unrecorded.txt")


def reset() -> None:
    """Forget the connection and what is running, as a restart does."""
    global _purged
    with _lock:
        _drop()
        _running.clear()
        _purged = 0.0


def _drop() -> None:
    global _conn
    if _conn is not None:
        try:
            _conn.close()
        except Exception:
            pass
    _conn = None


def _db():
    global _conn
    if _conn is None:
        _conn = db.connect(check_same_thread=False)
        _conn.execute("PRAGMA busy_timeout = 2000")     # every save waits behind this one
    return _conn


def _purge(c) -> None:
    global _purged
    if _purged and time.monotonic() - _purged < 3600:
        return
    with c:
        c.execute("DELETE FROM saves WHERE started_at < ?", (_now(KEEP_DAYS),))
    _purged = time.monotonic()
    p = _unrecorded()
    if p.exists() and time.time() - p.stat().st_mtime > KEEP_DAYS * 86400:
        p.unlink()


def _claim(sid: str, retry: bool, again: bool):
    """None to run the save, else the answer to give instead."""
    try:
        c = _db()
        _purge(c)
        row = c.execute("SELECT * FROM saves WHERE id=?", (sid,)).fetchone()
        if row is not None and row["done_at"]:
            return _replay(row)
        if (row is not None or (retry and _noted(sid))) and not again:
            return _unclear()
        with c:
            c.execute("INSERT INTO saves (id, started_at) VALUES (?, ?)"
                      " ON CONFLICT DO UPDATE SET started_at=excluded.started_at", (sid, _now()))
        return None
    except Exception:
        log.exception("save id %s not recorded", sid)
        _drop()
    if retry and not again:
        return _unclear()       # its first send may have run, and there is nowhere to look
    try:
        with open(_unrecorded(), "a") as f:
            f.write(f"{_now()} {sid}\n")
    except OSError:
        log.exception("save id %s not noted either", sid)
    return None


def _noted(sid: str) -> bool:
    try:
        return any(line.split()[-1:] == [sid] for line in _unrecorded().read_text().splitlines())
    except FileNotFoundError:
        return False


def _unclear():
    return jsonify(unclear=True, error="The Hub stopped while this was being saved. Check it before saving it again."), 409


def _replay(row):
    if row["body"] is None:
        return jsonify(saved=True, reread=True), row["status"]
    resp = Response(row["body"], status=row["status"])
    if row["content_type"]:
        resp.headers["Content-Type"] = row["content_type"]
    if row["waiting"]:
        resp.headers["X-Hub-Waiting"] = row["waiting"]
    return resp


def _finish(sid: str, resp, waiting: str | None) -> None:
    c = _db()
    if 300 <= resp.status_code < 400:
        with c:         # the browser sends the same id on to the new address, where the save runs
            c.execute("DELETE FROM saves WHERE id=?", (sid,))
        return
    body = None if resp.is_streamed or resp.direct_passthrough else resp.get_data()
    if body is not None and len(body) > BODY_MAX:
        body = None
    with c:
        c.execute("UPDATE saves SET done_at=?, status=?, content_type=?, waiting=?, body=? WHERE id=?",
                  (_now(), resp.status_code, resp.headers.get("Content-Type"), waiting, body, sid))


def _before():
    sid = request.headers.get("X-Hub-Save")
    if not sid or request.method in ("GET", "HEAD", "OPTIONS") or request.url_rule is None:
        return None
    if not _ID.fullmatch(sid):
        return jsonify(error="This save carries a broken id."), 400
    with _lock:
        if sid in _running:
            return jsonify(running=True, error="This save is still running."), 409
        answer = _claim(sid, request.headers.get("X-Hub-Retry") == "1", request.headers.get("X-Hub-Again") == "1")
        if answer is None:
            _running.add(sid)
            g.save_id = sid
    return answer


def _after(resp):
    sid = g.get("save_id")
    if sid is None:
        return resp
    try:
        # app.py writes X-Hub-Waiting in a later hook, so the count is taken here too
        waiting = str(offline.waiting_count()) if offline.writing() else None
        with _lock:
            _finish(sid, resp, waiting)
    except Exception:
        log.exception("answer of save %s not stored; a retry will read as unclear", sid)
        with _lock:
            _drop()
    return resp


def _teardown(_exc):
    sid = g.pop("save_id", None)
    if sid is not None:
        with _lock:
            _running.discard(sid)


def _said(body) -> dict:
    """The stored answer, {} when it is not a JSON object."""
    try:
        v = json.loads(body or "null")
    except ValueError:
        return {}
    return v if isinstance(v, dict) else {}


def _state(sid: str):
    """GET /saves/<id>: what became of a save, without sending it again. For the Check button, for saves a closed
    tab left behind, and for a save that names a row by the id of its add (static/js/hub-save.js)."""
    if not _ID.fullmatch(sid):
        return jsonify(error="This save carries a broken id."), 400
    with _lock:
        try:
            row = _db().execute("SELECT done_at, status, body FROM saves WHERE id=?", (sid,)).fetchone()
        except Exception:
            log.exception("save id %s not looked up", sid)
            _drop()
            return jsonify(error="The list of saves cannot be read."), 503
        if sid in _running:
            out = {"state": "running"}
        elif row is None:
            out = {"state": "unclear" if _noted(sid) else "unknown"}
        else:
            said, failed = _said(row["body"]), (row["status"] or 0) >= 400
            if not row["done_at"] or (failed and said.get("unclear") is True):
                out = {"state": "unclear"}      # it never ended, or ended without knowing if Google took it
            else:
                out = {"state": "done", "status": row["status"]}
                if not failed and said.get("id") is not None:
                    out["made"] = said["id"]    # the number of the row a finished add made
    resp = jsonify(out)
    resp.headers["Cache-Control"] = "no-store"
    return resp


def register(app) -> None:
    """Call after the wheel guard and the password check are registered: a save they refuse leaves no id, and a
    stored answer never reaches someone who is not signed in."""
    app.before_request(_before)
    app.after_request(_after)
    app.teardown_request(_teardown)
    app.add_url_rule("/saves/<sid>", "save_state", _state)
