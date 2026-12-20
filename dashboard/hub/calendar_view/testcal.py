"""Live-test helpers: a throwaway Google calendar and a fingerprint of his real events.

Tests import this; tasks.sync_event reads TEST_EVENT_PREFIX so a test event never becomes a task row.
Nothing here writes to a calendar it did not create.
"""

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

import gcal

from . import series

TEST_CAL_PREFIX = "Hub calendar test"
TEST_EVENT_PREFIX = "ZZ hub-calendar test"


def sweep_stale(svc, now=None, max_age=timedelta(hours=1)):
    """Delete test calendars over an hour old. A delete lost to a dropped connection left one in his
    calendar list on 2026-12-07; the next run clears it. Only names this module makes are matched."""
    now = now or datetime.now()
    gone = []
    for c in svc.calendarList().list().execute().get("items", []):
        name = c.get("summary", "")
        if not name.startswith(TEST_CAL_PREFIX + " "):
            continue
        stamp = name[len(TEST_CAL_PREFIX) + 1:]
        try:
            made = datetime.strptime(stamp, "%Y%m%d-%H%M%S")
        except ValueError:
            continue
        if now - made > max_age:
            svc.calendars().delete(calendarId=c["id"]).execute()
            gone.append(c["id"])
    return gone


@contextmanager
def temp_calendar():
    """Insert a secondary calendar, yield its id, always delete it afterwards."""
    svc = gcal._get_service()
    sweep_stale(svc)
    name = f"{TEST_CAL_PREFIX} {datetime.now().strftime('%Y%m%d-%H%M%S')}"
    cal_id = svc.calendars().insert(body={"summary": name, "timeZone": series.NY_NAME}).execute()["id"]
    try:
        gcal._calendars(force=True)
        yield cal_id
    finally:
        try:
            try:
                svc.calendars().delete(calendarId=cal_id).execute()
            except (ConnectionError, OSError):  # one retry on a dropped connection; sweep_stale catches the rest
                svc.calendars().delete(calendarId=cal_id).execute()
        finally:
            gcal._calendars(force=True)


def _all_events(svc, cal_id, time_min, time_max):
    """Fully paginated; a failed page raises (unlike _list_calendar_events, which returns a partial list)."""
    return series._paged(lambda token: svc.events().list(
        calendarId=cal_id, timeMin=time_min, timeMax=time_max, maxResults=2500,
        singleEvents=True, showDeleted=False, pageToken=token))


def his_snapshot(days=30):
    """(calendar_id, id, updated) for his events over +-days, test calendars and ZZ test events left out."""
    svc = gcal._get_service()
    now = datetime.now(timezone.utc)
    lo, hi = (now - timedelta(days=days)).isoformat(), (now + timedelta(days=days)).isoformat()
    return frozenset(
        (c["id"], e["id"], e.get("updated", ""))
        for c in gcal._calendars(force=True) if not c.get("summary", "").startswith(TEST_CAL_PREFIX)
        for e in _all_events(svc, c["id"], lo, hi)
        if not (e.get("summary") or "").startswith(TEST_EVENT_PREFIX)
    )
