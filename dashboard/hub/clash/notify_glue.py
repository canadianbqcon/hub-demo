"""Post or cancel a Hub notification per upgrade change. Never raises into the caller."""

from __future__ import annotations

from datetime import datetime, timezone
from urllib.parse import quote


def key(row) -> str:
    return f"clash:{row['tag']}:{row['data_id']}:{row['from_level']}:{row['finishes_at']}"


def _notify():
    try:
        import notify  # at call time, so it is picked up without a restart
        return notify
    except Exception:
        return None


def available() -> bool:
    return _notify() is not None


def _name(data_id) -> str:
    try:
        from clash.gamedata import entity
        return entity(data_id)["name"]
    except Exception:
        return "Upgrade"


_names: dict = {}  # ponytail: per-process tag -> village name; a rename shows after a restart


def _acct(tag) -> str | None:
    """The village name a clash row carries as its body, so the bell says which account (045815 #1)."""
    if tag not in _names:
        try:
            from clash import db
            with db.conn() as c:
                r = c.execute("SELECT name FROM account WHERE tag=?", (tag,)).fetchone()
            if r and r["name"]:
                _names[tag] = r["name"]
        except Exception:
            pass
    return _names.get(tag, tag)


def scheduled(row) -> bool:
    """Post the done-notification for an upgrade row. True when posted."""
    try:
        n = _notify()
        if n is None:
            return False
        due = datetime.fromisoformat(str(row["finishes_at"]).replace("Z", "+00:00"))
        if due.tzinfo is None:
            due = due.replace(tzinfo=timezone.utc)
        n.post("clash", f"{_name(row['data_id'])} level {row['from_level'] + 1} done", _acct(row["tag"]),
               url="/clash/?tag=" + quote(row["tag"], safe=""), push=True, due_at=due, key=key(row))
        return True
    except Exception:  # sqlite3.Error, ValueError, anything: the caller re-posts next run
        return False


def dropped(row) -> bool:
    try:
        n = _notify()
        if n is None:
            return False
        n.cancel(key(row))
        return True
    except Exception:
        return False


_FREE = {"builder": "Builder free", "lab": "Lab free", "pet_house": "Pet House free"}
_posted: dict = {}  # ponytail: per-process memo of queue id -> posted start; a restart re-posts each once


def queue_key(qid) -> str:
    return f"clash:q:{qid}"


def _settled(item) -> bool:
    """The posted reminder still fits: moved under 5 minutes (notify/db.py MOVE_SECONDS ignores that), or free then
    and free now. An idle lane's items start at `now`, so an exact match rewrote every one on every page poll."""
    was = _posted.get(item["id"])
    if was is None:
        return False
    a, b = (datetime.fromisoformat(str(t).replace("Z", "+00:00")) for t in (was, item["start"]))
    return abs((b - a).total_seconds()) < 300 or max(a, b) <= datetime.now(timezone.utc)


def queued_all(items) -> None:
    """queued() for a whole queue on one notify.db connection: opening it costs about 21 ms on /mnt/c."""
    todo = [q for q in items if not _settled(q)]
    if not todo:
        return
    try:
        conn = _notify().db.connect()  # type: ignore[union-attr]
    except Exception:  # no notify package, or its store is unavailable: each post tries (and fails quietly) alone
        conn = None
    try:
        for q in todo:
            queued(q, conn)
    finally:
        if conn is not None:
            conn.close()


def queued(item, conn=None) -> bool:
    """Remind him to start a queued upgrade when its lane frees. Posting the same key again moves
    the reminder while it is not yet due; a fired one keeps its time. Never assumes he started it."""
    try:
        if _settled(item):
            return True
        n = _notify()
        if n is None:
            return False
        due = datetime.fromisoformat(str(item["start"]).replace("Z", "+00:00"))
        n.post("clash", f"{_FREE.get(item['facility'], 'Free')}: start {_name(item['data_id'])} level {item['from_level'] + 1}", _acct(item["tag"]),
               url="/clash/?tag=" + quote(item["tag"], safe=""), push=True, due_at=due, key=queue_key(item["id"]), **({"conn": conn} if conn is not None else {}))
        _posted[item["id"]] = item["start"]
        return True
    except Exception:
        return False


def unqueued(qid) -> bool:
    """The item left the queue (started, removed, gone): its reminder is stale even after it fired."""
    _posted.pop(qid, None)
    try:
        n = _notify()
        if n is None:
            return False
        n.clear(queue_key(qid))
        return True
    except Exception:
        return False


def pasted(tag, queue, now) -> int:
    """After a paste (045815 #1): the paste is what the village looks like now, so every fired "done" row for
    it is old news, and a fired "start X" reminder whose lane the paste shows busy again (its start moved
    into the future) is wrong; it is cleared and re-posted at the new start. Returns rows cleared."""
    try:
        n = _notify()
        if n is None:
            return 0
        gone = n.clear(prefix=f"clash:{tag}:")
        for q in queue:
            if q.get("start") and str(q["start"]) > now:
                gone += n.clear(queue_key(q["id"]))
                _posted.pop(q["id"], None)
        return gone
    except Exception:
        return 0


def repost_open(conn) -> int:
    """Re-post every upgrade still running; returns how many posted. Finished ones are left out:
    notify purges read rows after 30 days, and a re-post then would push "done" a second time."""
    try:
        now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        rows = conn.execute("SELECT * FROM upgrade WHERE finishes_at > ?", (now,)).fetchall()
    except Exception:
        return 0
    return sum(scheduled(r) for r in rows)


WARN_AHEAD = 24 * 3600  # 2026-11-24, his ask: the wasted-boost warning lands a day before that boost starts


def _hr_key(tag, data_id, upgrade_id, last_at, wasted) -> str:
    """One key per outcome: plan (helper + upgrade), when the last boost starts, and whether it wastes time. A fired
    row keeps its time (notify/db.py), so a potion that moves the last boost or makes it wasteful after an earlier
    warning fired needs a new key to push again (2026-11-24: the Wall Breaker Squad warning never re-pushed)."""
    return f"clash:hr:{tag}:{data_id}:{upgrade_id}:{last_at}:{'waste' if wasted else 'ok'}"


def _cancel_plans(n, tag, data_id):
    """Cancel every not-yet-due warning for this helper, the pre-2026-11-23 per-helper key too."""
    n.cancel(f"clash:hr:{tag}:{data_id}")
    n.cancel(prefix=f"clash:hr:{tag}:{data_id}:")


def helper_recur(tag, data_id, plan) -> bool:
    """Mark 2026-11-11-043645 #1, retimed 2026-11-24. The game re-assigns a recurring helper by itself the moment
    it is ready, so a warning at the boost's own start comes too late (the Wall Breaker Squad one pushed 3 s after
    the wasted boost began). A last boost that wastes time warns 24 hours before it starts, or at once when that
    is already past (a potion pulled the finish in, or the plan was set inside the day). A fully used last boost
    keeps the plain note at the second-last boost. Re-run each poll, so a potion recomputes it; skipped while unchanged."""
    w, last_at = plan["waste_secs"], plan.get("last_at")
    wasted = bool(last_at) and w >= 60
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    if wasted:
        ahead = datetime.fromisoformat(last_at.replace("Z", "+00:00")).timestamp() - WARN_AHEAD
        at = max(now, datetime.fromtimestamp(ahead, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
    else:
        at = plan["second_last_at"]
    key = at and _hr_key(tag, data_id, plan["upgrade_id"], last_at, wasted)
    # ponytail: a warning time already past is "due" in the memo, else an immediate warning rewrites the row every poll
    memo = (key, at and (at if at > now else "due"), w // 600)
    mk = ("hr", tag, data_id)
    if _posted.get(mk) == memo:
        return True
    try:
        n = _notify()
        if n is None:
            return False
        _cancel_plans(n, tag, data_id)
        if at:
            spent = f"{w // 3600}h {w % 3600 // 60}m"
            title = (f"Helper: last boost on {plan['name']} wastes {spent}, move it to a longer build before it starts"
                     if wasted else f"Helper: second-last boost on {plan['name']}, the last one is fully used")
            due = datetime.fromisoformat(at.replace("Z", "+00:00"))
            n.post("clash", title, _acct(tag), url="/clash/?tag=" + quote(tag, safe=""), push=True, due_at=due, key=key)
        _posted[mk] = memo
        return True
    except Exception:
        return False


def helper_unrecur(tag, data_id) -> bool:
    """The helper repeats on nothing now: cancel its pending warnings. The village page calls it for every such helper,
    which covers each way a repeat ends (stopped, undone, finished, pasted away). A None memo means already cancelled."""
    mk = ("hr", tag, data_id)
    if _posted.get(mk, "unknown") is None:
        return True
    try:
        n = _notify()
        if n is None:
            return False
        _cancel_plans(n, tag, data_id)
        _posted[mk] = None
        return True
    except Exception:
        return False
