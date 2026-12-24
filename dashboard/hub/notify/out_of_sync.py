"""What Google Calendar does not show yet, because the one try to update it failed.

tried() wraps each calendar change a save makes: a failure becomes one row in data/notify.db, the
next success for the same thing clears it, and nothing is retried by itself. listed() is what the
notice shows, retry() its Try again. Only the machine with the wheel writes to the calendar, so
only it lists or retries; a copy of the file left behind by a wheel move answers with nothing.

Keys: trip:<id>, activity:<id>, task:<key>, event:<event id> (an event that should be gone),
bill:<mail_calendar id> (a paid card bill's mark), mail:<Gmail id> (an event from one email) and
mail:* (the mail pass could not sign in at all).
"""

from __future__ import annotations

import logging
from contextlib import closing, contextmanager

import wheel

from . import db

log = logging.getLogger(__name__)

# code -> (why, in his words; what fixes it: "retry" pushes the thing again as it stands now)
WHY = {
    "signed-out": ("The Hub is signed out of Google Calendar.", "sign-in"),
    "gone": ("The event was deleted in Google Calendar.", "put-back"),
    "no-dates": ("The trip has no dates, so the event cannot follow it.", "dates"),
    "refused": ("Google did not accept the change.", "retry"),
    "busy": ("Google was not taking changes at that moment.", "retry"),
    "no-answer": ("Google could not be reached.", "retry"),
    "unreadable": ("The email could not be read for a date.", "retry"),
    "other": ("The update stopped on an error.", "retry"),
}
# A row with this code is his "leave it off" for a trip or activity: never listed, never pushed.
# ponytail: notify.db is per machine, so after a wheel move the next save makes the event again;
# a column in trips.db if the wheel starts moving often.
OFF = "off"


class Failed(Exception):
    """A change known not to have landed, with its reason already sorted."""

    def __init__(self, code: str, detail: str = ""):
        super().__init__(detail or WHY[code][0])
        self.code = code


def accepted(ok, gcal=None) -> None:
    """Raise when a gcal call answered False, with the error gcal swallowed."""
    if ok is False:
        raise getattr(gcal, "last_error", lambda: None)() or Failed("refused")


def service():
    """The Google Calendar service for a scheduled job, signed-out sorted before Google is asked."""
    import gcal
    if not gcal.is_authenticated():
        raise Failed("signed-out")
    return gcal._get_service()


def _code(e: Exception) -> str:
    if isinstance(e, Failed):
        return e.code
    status = getattr(getattr(e, "resp", None), "status", None)
    if status:
        status = int(status)
        if status in (404, 410):
            return "gone"
        if status == 401:
            return "signed-out"
        return "busy" if status in (403, 429) or status >= 500 else "refused"
    name = type(e).__name__   # by name: the Google libraries are optional on a machine
    if name == "RefreshError":
        return "signed-out"
    if isinstance(e, (OSError, TimeoutError)) or name in ("ServerNotFoundError", "TransportError"):
        return "no-answer"
    return "other"


def _run(fn):
    conn = db.connect()
    try:
        out = fn(conn)
        conn.commit()
        return out
    finally:
        conn.close()


def _note(names: dict[str, str], code: str, detail: str) -> None:
    now = db._now()
    _run(lambda c: c.executemany(
        "INSERT INTO out_of_sync (key, name, code, detail, first_at, last_at) VALUES (?,?,?,?,?,?) "
        "ON CONFLICT(key) DO UPDATE SET code=excluded.code, detail=excluded.detail, "
        "last_at=excluded.last_at, name=CASE WHEN excluded.name='' THEN name ELSE excluded.name END",
        [(key, name or "", code, detail, now, now) for key, name in names.items()]))


@contextmanager
def ahead(names: dict[str, str]):
    """List events ({"event:<id>": name}) before the delete that lets go of their ids, so one cut off
    before Google was asked still shows them. The block is the delete: when it fails they come off again."""
    try:
        _note(names, "other", "")
    except Exception:   # the delete goes on: only a cut-off would now go unseen
        log.exception("events of a delete not listed ahead: %s", list(names))
    try:
        yield
    except Exception:
        try:
            for key in names:
                clear(key)
        except Exception:
            log.exception("events of a failed delete still listed: %s", list(names))
        raise


@contextmanager
def tried(key: str, name: str = ""):
    """One calendar change, tried once. Never raises: the save it follows has already landed."""
    failed = None
    try:
        yield
    except Exception as e:
        log.warning("calendar change for %s failed", key, exc_info=True)
        failed = e
    try:
        if failed is None:
            clear(key)
        else:
            _note({key: name}, _code(failed), str(failed)[:500])
    except Exception:   # ponytail: with notify.db itself down the failure is only in the log
        log.exception("out-of-sync record for %s not written", key)


def clear(key: str, code: str = "") -> None:
    """Drop the row; with `code`, only when that is what it says."""
    _run(lambda c: c.execute("DELETE FROM out_of_sync WHERE key=? AND ? IN ('', code)", (key, code)))


def left_off(key: str) -> bool:
    """He chose to leave this trip or activity off the calendar."""
    try:
        return _run(lambda c: c.execute("SELECT 1 FROM out_of_sync WHERE key=? AND code=?",
                                        (key, OFF)).fetchone()) is not None
    except Exception:
        log.exception("left-off mark for %s not read", key)
        return False


def _thing(key: str, code: str = "") -> dict | None:
    """What the row is about as it stands now; None when it is gone or nothing is left to do. An email
    nothing could be read from (`code`) is let go after two weeks: asking again may never work."""
    kind, _, ref = key.partition(":")
    if kind in ("bill", "mail"):
        if ref == "*":
            return {"title": "Events from your email"}
        from automations import db as auto_db
        sql = ("SELECT title, date FROM mail_calendar WHERE id=? AND paid_at IS NULL AND event_id IS NOT NULL"
               if kind == "bill" else
               "SELECT subject AS title, substr(received_at, 1, 10) AS date FROM gmail_item WHERE msg_id=? "
               "AND msg_id NOT IN (SELECT msg_id FROM mail_calendar WHERE outcome <> 'failed')"
               + (" AND received_at >= date('now', '-14 days')" if code == "unreadable" else ""))
        with closing(auto_db.connect()) as conn:
            r = conn.execute(sql, (ref,)).fetchone()
        return {"title": r[0], "date": r[1]} if r else None
    if kind == "task":
        import tasks
        return tasks.get(ref)
    from trips import db as trips_db
    if kind == "trip":
        return trips_db.get_trip(int(ref))
    with trips_db._conn() as conn:
        r = conn.execute("SELECT * FROM activities WHERE id=?", (int(ref),)).fetchone()
    return dict(r) if r else None


def _days(kind: str, row: dict | None) -> tuple[str | None, str | None]:
    """The day the row is about and, for a trip, its last day. None when there is none to show."""
    row = row or {}
    if kind == "trip":
        return row.get("start_date") or None, row.get("end_date") or None
    day = row.get({"activity": "scheduled_date", "task": "due_date"}.get(kind, "date"))
    return (day or "")[:10] or None, None


def _state(kind: str, row: dict | None, code: str = "") -> str:
    if kind == "event":
        return "Still on Google Calendar"
    assert row is not None
    if kind == "bill":
        return "Not marked paid on Google Calendar"
    if kind == "mail":
        return "Not added to Google Calendar"
    if kind == "task":
        return "Not ticked on Google Calendar" if row.get("status") == "done" else "Still ticked on Google Calendar"
    if not row.get("cal_event_id") or code == "gone":
        return "Not on Google Calendar"
    if kind == "activity" and not (row.get("status") == "scheduled" and row.get("scheduled_date")):
        return "Still on Google Calendar"
    return "Google Calendar has the old details"


def listed(off: bool = False) -> list[dict]:
    """Every thing out of sync, newest first (`off` adds the ones he left off). A row whose trip, activity or task is gone is dropped here,
    whichever way it was deleted; an event left behind by a delete has its own row."""
    if not wheel.holds():
        return []
    out = []
    for r in _run(lambda c: c.execute("SELECT * FROM out_of_sync ORDER BY last_at DESC, key").fetchall()):
        kind = r["key"].partition(":")[0]
        row = None if kind == "event" else _thing(r["key"], r["code"])
        if kind != "event" and row is None:
            clear(r["key"])
            continue
        if r["code"] == OFF and not off:
            continue
        why, fix = WHY.get(r["code"], WHY["other"])
        when, until = _days(kind, row)
        out.append({
            "key": r["key"], "kind": kind, "code": r["code"],
            "name": r["name"] or "An event" if row is None else row.get("name") or row.get("title"),
            "when": when, "until": until, "state": _state(kind, row, r["code"]), "why": why, "fix": fix, "detail": r["detail"],
            "trip_id": None if row is None else row.get("trip_id") or (row["id"] if kind == "trip" else None),
        })
    return out


def retry(key: str) -> bool:
    """Push the thing again as it stands now. True once it is in sync. KeyError when it is not listed.
    A trip or activity he left off goes back on."""
    item = next((i for i in listed(off=True) if i["key"] == key), None)
    if item is None:
        raise KeyError(key)
    kind, _, ref = key.partition(":")
    if kind == "task":
        import tasks
        tasks.mark_calendar(ref)
    elif kind in ("bill", "mail"):
        _run_job(kind, ref)
    else:
        from trips import api as trips_api
        from trips import db as trips_db
        put_back = item["code"] in ("gone", OFF)   # the old event is no use: forget it, a new one is made
        if item["code"] == OFF:
            clear(key)
        if kind == "event":
            trips_api.push_trip_effects(0, deleted_event_id=ref)
        elif kind == "trip":
            if put_back:
                trips_db.set_trip_cal_event_id(int(ref), None)
                trips_db.set_trip_cal_status(int(ref), "")
            trips_api.push_trip_effects(int(ref))
        else:
            if put_back:
                trips_db.set_activity_cal_event_id(int(ref), None)
            trips_api.push_activity_effects(item["trip_id"], int(ref))
    return _run(lambda c: c.execute("SELECT 1 FROM out_of_sync WHERE key=?", (key,)).fetchone()) is None


def _run_job(kind: str, ref: str) -> None:
    """The scheduled job's own work, now: the one bill, or the one email (all of them for *).
    An error outside the calendar leaves the row listed."""
    import fcntl

    from automations import db as auto_db
    from automations import gmail_lane, mail_calendar
    try:
        with closing(auto_db.connect()) as conn:
            if kind == "bill":
                from finances import book
                with book._conn() as bc:
                    mail_calendar.mark_paid(conn, bc, only=int(ref))
                return
            import anthropic
            with open(gmail_lane.LOCK, "w") as lock:  # a lane pass running now would add the event twice
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                mail_calendar.run(conn, gmail_lane._service(True), anthropic.Anthropic(api_key=gmail_lane._api_key()),
                                  only=None if ref == "*" else ref)
    except Exception:
        log.exception("try again for %s:%s stopped", kind, ref)


def leave_off(key: str) -> None:
    """Leave a trip or activity whose event he deleted in Google off the calendar: the old event is
    forgotten and later saves make no new one, until retry() puts it back. KeyError when it is not
    listed as deleted."""
    item = next((i for i in listed() if i["key"] == key), None)
    if item is None or item["code"] != "gone" or item["kind"] not in ("trip", "activity"):
        raise KeyError(key)
    from trips import db as trips_db
    ref = int(key.partition(":")[2])
    _run(lambda c: c.execute("UPDATE out_of_sync SET code=? WHERE key=?", (OFF, key)))
    if item["kind"] == "trip":
        trips_db.set_trip_cal_event_id(ref, None)
        trips_db.set_trip_cal_status(ref, "")
    else:
        trips_db.set_activity_cal_event_id(ref, None)
