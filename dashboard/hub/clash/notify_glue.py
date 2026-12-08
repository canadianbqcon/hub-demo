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


def queued(item) -> bool:
    """Remind him to start a queued upgrade when its lane frees. Posting the same key again moves
    the reminder while it is not yet due; a fired one keeps its time. Never assumes he started it."""
    if _posted.get(item["id"]) == item["start"]:
        return True  # unchanged since the last post: the page polls every minute, skip the write
    try:
        n = _notify()
        if n is None:
            return False
        due = datetime.fromisoformat(str(item["start"]).replace("Z", "+00:00"))
        n.post("clash", f"{_FREE.get(item['facility'], 'Free')}: start {_name(item['data_id'])} level {item['from_level'] + 1}", _acct(item["tag"]),
               url="/clash/?tag=" + quote(item["tag"], safe=""), push=True, due_at=due, key=queue_key(item["id"]))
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


def _hr_key(tag, data_id) -> str:
    return f"clash:hr:{tag}:{data_id}"


def helper_recur(tag, data_id, plan) -> bool:
    """Mark 2026-11-11-043645 #1: when a recurring helper starts its second-last hour, say so and whether
    the last one will be partly wasted. Re-posting the same key moves it; skipped while unchanged."""
    memo = (plan["upgrade_id"], plan["second_last_at"], plan["waste_secs"] // 600)
    if _posted.get(_hr_key(tag, data_id)) == memo:
        return True
    try:
        n = _notify()
        if n is None:
            return False
        if not plan["second_last_at"]:
            n.cancel(_hr_key(tag, data_id))
        else:
            w = plan["waste_secs"]
            tail = f", the last one wastes {w // 3600}h {w % 3600 // 60}m" if w >= 60 else ", the last one is fully used"
            due = datetime.fromisoformat(plan["second_last_at"].replace("Z", "+00:00"))
            n.post("clash", f"Helper: second-last boost on {plan['name']}{tail}", _acct(tag),
                   url="/clash/?tag=" + quote(tag, safe=""), push=True, due_at=due, key=_hr_key(tag, data_id))
        _posted[_hr_key(tag, data_id)] = memo
        return True
    except Exception:
        return False


def helper_unrecur(tag, data_id) -> bool:
    _posted.pop(_hr_key(tag, data_id), None)
    try:
        n = _notify()
        if n is None:
            return False
        n.cancel(_hr_key(tag, data_id))
        return True
    except Exception:
        return False
