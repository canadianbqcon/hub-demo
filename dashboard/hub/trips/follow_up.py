"""The work a trip save calls for outside its own row, written once: calendar events, "Leave home
base" rows, the briefing's failed tries, and what hangs on a crew member's name.

`follow_up(table, before, after)` is given the row as it was and as it is now. The page routes call
it right after a save. A save made on the machine without the wheel does none of it there; the
holder calls the same function once the change is merged (wheel/offline.py run_after), with the
holder's own row from before the merge.

A new kind of follow-up work goes here, and its table in wheel/changes.py EFFECTS, never in a route.
"""
from __future__ import annotations

from wheel import offline

from . import api as _api
from . import db

_POINT = {"lat", "lng"}   # not on the calendar event


def _trip(before, after, edited):
    if not after:
        if before.get("cal_event_id"):
            _api.push_trip_effects(before["id"], deleted_event_id=before["cal_event_id"], name=before.get("name") or "")
        return
    if before and (before.get("destination") or "") != (after.get("destination") or ""):
        try:
            db.briefing_retry(after["id"])
        except Exception:   # the destination is saved: a locked file here must not stop the calendar
            _api.logger.exception("briefing retry reset failed for trip %s", after["id"])
    if before or not after.get("cal_event_id"):
        pushed = _api.push_trip_effects(after["id"], create=not before)   # an edit never makes the first event
        if pushed:
            after["cal_event_id"] = pushed.get("cal_event_id")


def _activity(before, after, edited):
    if not after:
        if before.get("cal_event_id"):
            _api.push_activity_effects(before["trip_id"], before["id"], deleted_event_id=before["cal_event_id"],
                                       name=before.get("name") or "")
        return
    if day := db.day_gained(before, after):
        _api._seed_departures(after["trip_id"], day)
    if before:
        changed = {k for k in after if after[k] != before.get(k)}
        edited = bool(changed - _POINT) or (edited and not changed)
    if edited:   # a plain add makes no event, an edit does; so does Save pressed with nothing changed
        after["cal_event_id"] = _api.push_activity_effects(after["trip_id"], after["id"])


def _stay(before, after, edited):
    if db.stay_settled(after) and not db.stay_settled(before):
        _api._seed_departures(after["trip_id"])


def _member(before, after, edited):
    if before and after:
        db.carry_name(before, after)


_WORK = {"trips": _trip, "activities": _activity, "housing": _stay, "members": _member}


def follow_up(table: str, before: dict | None, after: dict | None, edited: bool = False) -> None:
    """before is None for a new row, after is None for a deleted one. edited: he saved an edit, so a
    row that looks unchanged is still sent; on a new row, that it was changed after it was added.
    Sets after["cal_event_id"] to what the calendar work left."""
    if (before or after) and not offline.writing():
        _WORK[table](before, after, edited)


def rows_of(trip_id: int) -> dict:
    """{(table, id): row} for a trip and its rows that have follow-up work, for a save that touches several."""
    with db._conn() as conn:
        return {(t, r["id"]): r for t in _WORK for r in db._rows(conn.execute(
            f"SELECT * FROM {t} WHERE {'id' if t == 'trips' else 'trip_id'}=?", (trip_id,)).fetchall())}  # noqa: S608  fixed names


def follow_all(trip_id: int, was: dict) -> None:
    """Follow up every row that differs from `was`, a rows_of() taken before the save."""
    now = rows_of(trip_id)
    for key in {**was, **now}:
        if was.get(key) != now.get(key):
            follow_up(key[0], was.get(key), now.get(key))
