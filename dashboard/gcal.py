from __future__ import annotations

import html
import logging
import re
import threading
import time
import unicodedata
from contextvars import ContextVar
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import google_auth
from config import CONFIG_DIR
from google_auth import CREDENTIALS_FILE  # noqa: F401  (module surface)

logger = logging.getLogger(__name__)

TOKEN_FILE = CONFIG_DIR / "token.json"
SCOPES = ["https://www.googleapis.com/auth/calendar"]


_auth = google_auth.GoogleAuth(TOKEN_FILE, SCOPES)

has_credentials = _auth.has_credentials
is_authenticated = _auth.is_authenticated
needs_reauth = _auth.needs_reauth
get_auth_url = _auth.get_auth_url
handle_callback = _auth.handle_callback
_load_creds = _auth.load_creds


_swallowed = threading.local()


def last_error() -> Exception | None:
    """Why the last delete, mark or unmark on this thread answered False."""
    return getattr(_swallowed, "error", None)


wrote: ContextVar[bool] = ContextVar("wrote", default=False)   # a request that changes something was sent to Google


def _get_service():
    from googleapiclient.http import HttpRequest

    class Request(HttpRequest):
        def execute(self, *a, **kw):
            if self.method != "GET":
                wrote.set(True)
            return super().execute(*a, **kw)

    return _auth.service("calendar", "v3", requestBuilder=Request)


# Every read path here starts by listing the calendars, and that list is four rows
# that only change when Sam adds or removes a Google calendar. It was costing
# 500-600 ms per call — more than the batched event fetch it exists to set up, and
# over half of the home page's ~1 s hydrate. Ten minutes is orders of magnitude
# shorter than the thing ever changes and still collapses a session's worth of
# panels down to one call.
# ponytail: a module-level tuple, no eviction — there is exactly one entry.
_CAL_TTL = 600
_cal_cache: tuple[float, list] | None = None
_CAL_SKIP = ("holiday", "@import.calendar.google.com")


def _calendars(force: bool = False) -> list:
    """The calendars worth reading — holiday and import-only feeds dropped."""
    global _cal_cache
    if not force and _cal_cache and time.monotonic() - _cal_cache[0] < _CAL_TTL:
        return _cal_cache[1]
    # SpotOn's calendar is mirrored onto Personal as "Barback Shift" (hub/finances/shift_calendar.py
    # SPOTON_CAL); reading both showed every shift twice (mark 2026-11-11-003157 #2)
    items = [c for c in _get_service().calendarList().list().execute().get("items", [])
             if not any(k in c["id"] for k in _CAL_SKIP)
             and c.get("summary") != "Juniper & Co's Work Schedule"]
    _cal_cache = (time.monotonic(), items)
    return items


def _next_day(date: str) -> str:
    """An all-day event's end.date is EXCLUSIVE, so a trip through the 21st ends
    on the 22nd. The vault stores end_date inclusive (it is a day you are there),
    which is why every push has to add the day back."""
    from datetime import datetime, timedelta

    try:
        return (datetime.strptime(date, "%Y-%m-%d") + timedelta(days=1)).strftime("%Y-%m-%d")
    except Exception:
        return date


# ── "Is this already on the calendar?" ────────────────────────────────────────
# Both pushes below used to insert BLIND whenever their row carried no
# cal_event_id, and a row loses its id for ordinary reasons: it was typed into the
# board after the event was made by hand, it was imported, the id was cleared. So
# the board answered "I have no id" with "then it does not exist", which is a
# different claim, and made a second copy of an event already sitting there. The
# El Salvador trip carried both halves of the damage at once — the Atami day party
# on the calendar twice, and the wedding unlinked and one PATCH away from a third.
#
# Matching on the summary alone does not close it: the board's row is named
# "Wedding ceremony + reception" and the event is "Josh & Amanda's Wedding", which
# share no words. What they do share is the place. So a match is the same DAY plus
# either the same name or the same place, each normalised — accents folded, case
# dropped, punctuation collapsed — because the pair that motivated this differed
# by exactly an accent and a trailing country ("Fôret Bodas y Eventos, ... 1506"
# against "Foret Bodas y Eventos, ... 1506, El Salvador").
#
# ponytail: same-day-and-same-place is deliberately loose, and two genuinely
# different events at one venue on one day read as a match. That is the safe
# direction to be wrong in: the cost is a missing sync on a row nothing was
# syncing anyway, against a duplicate on his real calendar. Tighten it with an
# extended-property stamp on events the board itself writes if it ever bites.


def _norm(s: str) -> str:
    """Fold a name or an address to the part worth comparing."""
    s = unicodedata.normalize("NFKD", s or "")
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def _existing_event(service, date: str, summary: str, location: str,
                    all_day: bool = False) -> dict | None:
    """An event already on `date` that is plainly this same thing, else None.
    `all_day` looks at all-day events only.

    Returns it WITHOUT touching the event. A hand-made event carries a real
    start time and a description the board cannot reproduce (the board writes a
    timed body only when the activity has a time and the trip's arrival airport
    has a zone, and never a description as full as a hand-made one), so
    adopting one and then pushing over it would flatten exactly what makes it
    worth keeping. The caller's job here is only to not insert a second copy.
    """
    if not date:
        return None
    n_sum, n_loc = _norm(summary), _norm(location)
    if not n_sum and not n_loc:
        return None
    try:
        items = (
            service.events()
            .list(calendarId="primary", timeMin=f"{date}T00:00:00Z",
                  timeMax=f"{_next_day(date)}T23:59:59Z", singleEvents=True,
                  maxResults=50)
            .execute()
            .get("items", [])
        )
    except Exception:
        logger.exception("_existing_event lookup failed for %s", date)
        return None  # a failed lookup must not block the push
    for e in items:
        if all_day and not e["start"].get("date"):
            continue
        start = e["start"].get("date") or e["start"].get("dateTime", "")[:10]
        if start != date:
            continue
        e_sum, e_loc = _norm(e.get("summary", "")), _norm(e.get("location", ""))
        if n_sum and e_sum == n_sum:
            return e
        if n_loc and e_loc and (n_loc.startswith(e_loc) or e_loc.startswith(n_loc)):
            return e
    return None


# ── Titles arrive pre-escaped from other people's calendars ───────────────────
# The Juniper & Co work-schedule calendar is written by the employer's rota tool,
# and it stores the title with the entity already in it: the event summary really
# is the eleven characters "Juniper &amp; Co Barback". Nothing here escaped it
# twice — we rendered faithfully what the feed said. So the fix belongs at the
# read boundary, once, rather than on the home page that happened to show it.
#
# Only the entities that CANNOT become markup are decoded. &lt; and &gt; are left
# alone on purpose: an event title is other people's text arriving over the wire,
# and turning "&lt;script&gt;" back into a tag would hand a calendar invite a way
# into any consumer that ever renders a title as HTML. An ampersand cannot open a
# tag, so decoding it costs nothing.
_ENTITIES = {"&amp;": "&", "&#38;": "&", "&quot;": '"', "&#34;": '"',
             "&#39;": "'", "&apos;": "'", "&nbsp;": " "}


# The same rota tool writes the venue as a bare name ("Juniper and Co"), which no
# geocoder places, so the Home "getting there" card had no pin, ride links or route
# for those shifts (2026-11-03 mark). Bare venue names are swapped for the address
# of record (wiki/notes/calendar-event-conventions) at this read boundary.
_VENUES = {"juniper and co": "Juniper & Co, 200 Example Ave, New York, NY 10002",
           "juniper & co": "Juniper & Co, 200 Example Ave, New York, NY 10002"}


def _relocate(loc: str) -> str:
    """A bare known-venue name becomes its full address; anything else is kept."""
    loc = _detitle(loc or "").strip()
    return _VENUES.get(loc.lower(), loc)


def _detitle(s: str) -> str:
    """Undo the safe HTML entities an upstream calendar baked into a title."""
    s = s or ""
    for ent, ch in _ENTITIES.items():
        s = s.replace(ent, ch)
    return s


class EventGone(Exception):
    """A change went to an event he deleted: Google keeps those as cancelled, and a patch lands on one
    without bringing it back. Reads as Google's own 410."""
    resp = SimpleNamespace(status=410)


def _patch_event(service, event_id: str, body: dict) -> str:
    """Write only the fields the board owns, so the label colour, guests and notes he set in
    Google stay. Start and end name every key: a patch merges, and an event that changes between
    all-day and timed would otherwise carry both."""
    body = dict(body)
    for k in ("start", "end"):
        body[k] = {"date": None, "dateTime": None, "timeZone": None, **body[k]}
    ev = service.events().patch(calendarId="primary", eventId=event_id, body=body).execute()
    if ev.get("status") == "cancelled":
        raise EventGone(event_id)
    return ev["id"]


def push_trip(trip: dict) -> str:
    """Create or update the trip's Google Calendar all-day event. Returns its id, or "" when his
    own event already covers the trip and nothing was made.

    Only an all-day event with the trip's own name is taken over. A timed event that day (a
    hotel check-in, the flight out) is a different thing, whatever its place.
    """
    service = _get_service()
    body = {
        "summary": trip["name"],
        "location": trip.get("destination", ""),
        "start": {"date": trip.get("start_date", "")},
        "end": {"date": _next_day(trip.get("end_date", ""))},
    }
    if trip.get("cal_event_id"):
        return _patch_event(service, trip["cal_event_id"], body)
    day = body["start"]["date"]
    own = _existing_event(service, day, body["summary"], "", all_day=True)
    if own:
        return own["id"]
    his = _existing_event(service, day, "", body["location"], all_day=True)
    if his and his.get("end", {}).get("date") == body["end"]["date"]:
        logger.info("push_trip: %r already on the calendar as %s, not inserting",
                    body["summary"], his["id"])
        return ""
    result = service.events().insert(calendarId="primary", body=body).execute()
    return result["id"]


def _clock(s: str) -> str:
    """'17:00', '5 PM' or '11:00 AM' as 'HH:MM'; "" when it is not a time."""
    s = (s or "").strip().upper().replace(".", "")
    for fmt in ("%H:%M", "%I:%M %p", "%I:%M%p", "%I %p", "%I%p"):
        try:
            return datetime.strptime(s, fmt).strftime("%H:%M")
        except ValueError:
            pass
    return ""


def _when(activity: dict, date: str, tz: str) -> tuple[dict, dict]:
    """Start and end bodies. Timed in the destination zone when the activity has a
    start time and the trip has a zone; all-day otherwise."""
    start = _clock(activity.get("scheduled_time", ""))
    if not (tz and start):
        return {"date": date}, {"date": _next_day(date)}
    t0 = datetime.strptime(f"{date} {start}", "%Y-%m-%d %H:%M")
    end = _clock(activity.get("scheduled_time_end", ""))
    t1 = datetime.strptime(f"{date} {end}", "%Y-%m-%d %H:%M") if end else t0
    if t1 <= t0:
        t1 = t0 + timedelta(hours=1)  # ponytail: no end time means a one-hour block
    fmt = "%Y-%m-%dT%H:%M:00"
    return ({"dateTime": t0.strftime(fmt), "timeZone": tz},
            {"dateTime": t1.strftime(fmt), "timeZone": tz})


def push_activity(activity: dict, trip: dict) -> str:
    """Push a scheduled activity to Google Calendar: timed in the trip's zone
    (`trip["tz"]`) when it has a start time, all-day otherwise. Returns event_id."""
    service = _get_service()
    date = activity.get("scheduled_date", "")
    if not date:
        raise ValueError("activity has no scheduled_date")
    start, end = _when(activity, date, trip.get("tz", ""))
    desc_parts = []
    if activity.get("scheduled_time") and "date" in start:
        desc_parts.append(f"Time: {activity['scheduled_time']}")
    if activity.get("description"):
        desc_parts.append(activity["description"])
    if activity.get("url"):
        desc_parts.append(activity["url"])
    if trip.get("name"):
        desc_parts.append(f"Trip: {trip['name']}")
    body = {
        "summary": activity["name"],
        "location": activity.get("location", ""),
        "description": "\n".join(desc_parts),
        "start": start,
        "end": end,
    }
    if activity.get("cal_event_id"):
        return _patch_event(service, activity["cal_event_id"], body)
    hit = _existing_event(service, date, body["summary"], body.get("location", ""))
    if hit:
        # Deliberately NOT stored on the row: the caller only writes back an id that
        # differs from the one it passed in, and an unowned event should stay unowned.
        logger.info("push_activity: %r already on the calendar as %s, not inserting",
                    body["summary"], hit["id"])
        return ""
    result = service.events().insert(calendarId="primary", body=body).execute()
    return result["id"]


def _gone(e: Exception) -> bool:
    """Google says the event no longer exists."""
    return getattr(getattr(e, "resp", None), "status", None) in (404, 410)


def delete_event(event_id: str, calendar_id: str = "primary") -> bool:
    """Delete an event (primary calendar by default). True once it is gone, False when Google refused."""
    try:
        _get_service().events().delete(calendarId=calendar_id, eventId=event_id).execute()
        return True
    except Exception as e:
        if _gone(e):
            return True  # already gone, which is what was asked for
        _swallowed.error = e
        logger.exception("delete_event failed for event %s", event_id)
        return False


def event_is_gone(event_id: str) -> bool | None:
    """Has this primary-calendar event been deleted/cancelled outside our control?

    Returns True if the event no longer exists (404/410) or is marked cancelled,
    False if it's still live, and None when we genuinely can't tell (auth error,
    network hiccup, transient API failure). Callers MUST treat None as "leave the
    row alone" — never flag a trip as deleted off an uncertain read.
    """
    try:
        from googleapiclient.errors import HttpError
    except Exception:
        HttpError = None  # type: ignore
    try:
        ev = (
            _get_service()
            .events()
            .get(calendarId="primary", eventId=event_id)
            .execute()
        )
        return ev.get("status") == "cancelled"
    except Exception as e:  # noqa: BLE001
        status = getattr(getattr(e, "resp", None), "status", None)
        if HttpError is not None and isinstance(e, HttpError) and status in (404, 410):
            return True
        return None


def _list_calendar_events(service, cal_id: str, time_min: str, time_max: str,
                          max_results: int = 2500) -> list[dict]:
    """Every event on `cal_id` in the window, paginated. A page-fetch failure
    stops pagination early and returns whatever pages already succeeded, same
    as the caller's old inline try/except-continue."""
    out: list[dict] = []
    page_token = None
    try:
        while True:
            result = (
                service.events()
                .list(
                    calendarId=cal_id, timeMin=time_min, timeMax=time_max,
                    maxResults=max_results, singleEvents=True,
                    orderBy="startTime", pageToken=page_token,
                )
                .execute()
            )
            out.extend(result.get("items", []))
            page_token = result.get("nextPageToken")
            if not page_token:
                break
    except Exception:
        logger.exception("_list_calendar_events: failed listing events for calendar %s", cal_id)
    return out


def _extract_url(description: str) -> str:
    """Pull the first meaningful URL from an HTML or plain-text event description."""
    skip = ("g.co/calendar", "google.com/calendar")
    # Only entities closed with ";": a plain link's own "&copy=1" must stay as typed.
    description = re.sub(r"&#?\w+;", lambda m: html.unescape(m.group()), description)
    for m in re.finditer(r'href=["\']([^"\']+)["\']', description):
        url = m.group(1)
        if url.startswith("http") and not any(s in url for s in skip):
            return url
    for m in re.finditer(r"https?://[^\s<>\"']+", description):
        url = m.group(0).rstrip(".,;)")
        if not any(s in url for s in skip):
            return url
    return ""


# --- Event labels (Google's 2026-06-17 expanded colors) -----------------------
#
# Google went from 11 event colors to 24. The 13 new ones are *labels* on the
# calendar resource and have no `colorId` at all, so `colorId` can no longer
# file an event into most of Sam's categories. A label is set with
# `eventLabelId` plus `eventLabelVersion=1`, and the installed client's static
# discovery doc predates that parameter, so the generated `.patch()` rejects it.
# The category -> label id map is mirrored in
# wiki/notes/calendar-event-conventions.md, which is read before every write.
#
# ponytail: one extra HTTP call per labelled event rather than rebuilding the
# service off a network-fetched discovery doc, which would add a fetch and a
# failure mode to every connector call. Revisit when the client ships the param.

EVENT_LABELS = {
    "Deadlines": "e0763ed9-3d16-4142-b416-b92542879bb8",
    "Admin + Money": "171357f9-8d22-4e1b-b33b-f5adc78e8d13",
    "Appointments + Interviews": "ea44ceb7-e64e-4d42-a6f7-15a08b933833",
    "Food": "bf78f509-21ce-4e03-8c86-977e1695b00c",
    "Trips": "6e985e84-7a25-4e5d-b085-6614a92cf5f0",
    "Errands": "4a7b123f-d2ca-4e23-8000-5a201df0f7ab",
    "Events": "67429cfe-6f83-408c-926d-7b4de5ae32dd",
    "Exercise": "4290f2ed-dc72-435a-96d6-36dbc70a8430",
    "Social": "a16f4cd5-4025-4a9b-8649-54b78c47052a",
    "Logistics": "0a05ab10-70d6-4d6c-b492-46c4c135b563",
    "Work Shifts": "3ee19e7d-e954-439f-9a30-1ed22cb03bbd",
    "Birthdays": "64fc3ad5-b3aa-4c49-a47b-82c4bc7d5bf0",
    "Flights + Transit": "d0347d5a-3a95-4376-8586-06c7ca613959",
    "Stays": "5cd9106d-7d85-4642-88b8-46077f4fe451",
}

_EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/{cal}/events/{eid}"


def set_event_label(event_id: str, label: str, calendar_id: str = "primary") -> dict:
    """Put an existing event on one of Sam's named colors.

    `label` is a category name from EVENT_LABELS (e.g. "Work Shifts") or a raw
    label id. Google-generated events — contact birthdays, and events Gmail
    created from a confirmation — reject this with a 400 and always will; that
    is a permanent exception, not something to retry.
    """
    import urllib.parse

    import requests

    label_id = EVENT_LABELS.get(label, label)
    creds = _load_creds()
    r = requests.patch(
        _EVENTS_URL.format(cal=urllib.parse.quote(calendar_id, safe=""),
                           eid=urllib.parse.quote(event_id, safe="")),
        params={"eventLabelVersion": 1},
        json={"eventLabelId": label_id},
        headers={"Authorization": "Bearer " + creds.token},
        timeout=20,
    )
    r.raise_for_status()
    return r.json()


def create_event(event_body: dict, calendar_id: str = "primary",
                 label: str | None = None) -> dict:
    """Create a new Google Calendar event. Returns the created event resource.

    `label` files the event on one of Sam's 24 named colors (see
    EVENT_LABELS). Pass it instead of a `colorId` for any category that lives on
    one of the 13 colors Google added in 2026 — those have no colorId at all.
    A failed colour never hides that the event exists: it comes back with
    `label_error` set.
    """
    result = (
        _get_service()
        .events()
        .insert(calendarId=calendar_id, body=event_body)
        .execute()
    )
    if label:
        try:
            result = set_event_label(result["id"], label, calendar_id)
        except Exception as e:  # noqa: BLE001
            logger.exception("create_event: %s was made but its label %r failed", result["id"], label)
            result = {**result, "label_error": str(e)}
    return result


def update_event(event_id: str, event_body: dict, calendar_id: str = "primary") -> dict:
    """Update an existing Google Calendar event. Returns the updated event resource."""
    result = (
        _get_service()
        .events()
        .update(calendarId=calendar_id, eventId=event_id, body=event_body)
        .execute()
    )
    return result


def snap_iso_to_5min(iso: str) -> str:
    """Round an ISO-8601 datetime to the nearest 5 minutes, zero the seconds, and
    keep the original UTC offset. Date-only strings (all-day events) pass through
    untouched. Two back-to-back events whose shared boundary was equal stay equal
    after snapping (same input → same output), so Google Calendar keeps rendering
    them as touching instead of overlapping — and the result matches the phone's
    5-minute time picker. See wiki/notes/calendar-event-conventions.md.
    """
    if "T" not in iso:  # all-day date — nothing to snap
        return iso
    dt = datetime.fromisoformat(iso)
    r = round(dt.minute / 5) * 5
    if r == 60:
        dt = dt.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    else:
        dt = dt.replace(minute=r, second=0, microsecond=0)
    return dt.isoformat()


def snap_event_body(body: dict) -> dict:
    """Snap an event body's start/end dateTime onto the 5-minute grid, in place
    (timed events only — all-day `date` fields and absent keys are left alone).
    Returns the same dict for chaining.

    Apply this at human/UI write points — the Hub create + schedule-edit
    endpoints and the voice-memo pipeline. Do NOT bake it into create_event /
    patch_event: flight and trip pushes go through those carrying real-world
    times (a 11:26 arrival must not become 11:25).
    """
    for key in ("start", "end"):
        slot = body.get(key)
        if isinstance(slot, dict) and slot.get("dateTime"):
            slot["dateTime"] = snap_iso_to_5min(slot["dateTime"])
    return body


def patch_event(event_id: str, fields: dict, calendar_id: str = "primary") -> dict:
    """Partially update an event — only the keys in `fields` change, the rest of
    the event is untouched. Use this to extend an event's end time without
    clobbering its summary/start/color (which a full update_event would wipe)."""
    result = (
        _get_service()
        .events()
        .patch(calendarId=calendar_id, eventId=event_id, body=fields)
        .execute()
    )
    return result


def fetch_events_window(days_back: int = 2, days_forward: int = 2) -> list[dict]:
    """Fetch events in a window spanning recent past → near future across all
    calendars. Unlike fetch_week_events (future-only), this includes already-
    finished events, so a placeholder created earlier today is still visible.
    Returns [{id, calendar_id, summary, color_id, location, start_dt, end_dt}].
    """
    try:
        service = _get_service()
        now = datetime.utcnow()
        time_min = (now - timedelta(days=days_back)).isoformat() + "Z"
        time_max = (now + timedelta(days=days_forward)).isoformat() + "Z"
        cal_list = _calendars()
        out, seen = [], set()
        for cal in cal_list:
            try:
                result = (
                    service.events()
                    .list(
                        calendarId=cal["id"],
                        timeMin=time_min,
                        timeMax=time_max,
                        maxResults=250,
                        singleEvents=True,
                        orderBy="startTime",
                    )
                    .execute()
                )
            except Exception:
                logger.exception("fetch_events_window: failed listing events for calendar %s", cal.get("id"))
                continue
            for ev in result.get("items", []):
                if ev["id"] in seen:
                    continue
                seen.add(ev["id"])
                start, end = ev.get("start", {}), ev.get("end", {})
                out.append(
                    {
                        "id": ev.get("id", ""),
                        "calendar_id": cal["id"],
                        "summary": _detitle(ev.get("summary", "")),
                        "color_id": ev.get("colorId", ""),
                        "location": ev.get("location", ""),
                        "start_dt": start.get("dateTime", "") or start.get("date", ""),
                        "end_dt": end.get("dateTime", "") or end.get("date", ""),
                    }
                )
        return out
    except Exception:
        logger.exception(
            "fetch_events_window failed (days_back=%s, days_forward=%s)", days_back, days_forward
        )
        return []


def _batch_fetch_events(service, cal_list: list[dict], time_min: str, time_max: str) -> list[dict]:
    """Every calendar's events in the window, one batch HTTP request instead of
    one sequential events().list() per calendar (the old serial loop was the
    home page's dominant cost, ~1.2s; batching collapses it to one round-trip).
    request_id is the calendar's index (a plain string) to keep the batch
    Content-ID free of '@'/'.' from cal ids. Dedup keeps the first calendar's
    copy of a shared event, iterating cal_list in order (matches the old serial
    behavior)."""
    results: dict[str, list] = {}

    def _collect(request_id: str, response: dict, exception) -> None:
        if exception is None and response is not None:
            results[request_id] = response.get("items", [])

    def _req(cal):
        return _with_labels(service.events().list(
            calendarId=cal["id"], timeMin=time_min, timeMax=time_max,
            maxResults=2500, singleEvents=True, orderBy="startTime"))

    batch = service.new_batch_http_request(callback=_collect)
    for idx, cal in enumerate(cal_list):
        batch.add(_req(cal), request_id=str(idx))
    batch.execute()

    events, seen_ids = [], set()
    for idx, cal in enumerate(cal_list):
        if str(idx) not in results:
            # Refused inside the batch (rate limit, 5xx): asked again on its own, so
            # one busy moment does not empty that calendar's days on Home.
            try:
                results[str(idx)] = _req(cal).execute(num_retries=2).get("items", [])
            except Exception:
                logger.exception("calendar %s could not be read; its events are missing", cal["id"])
        labels = _label_colors(service, cal["id"])
        for ev in results.get(str(idx), []):
            if ev["id"] not in seen_ids:
                seen_ids.add(ev["id"])
                ev["_cal_id"] = cal["id"]
                # The color Google draws it in: its label, else its calendar's.
                cal_bg = cal.get("backgroundColor", "")
                ev["_color"] = labels.get(ev.get("eventLabelId", ""), _MODERN.get(cal_bg.lower(), cal_bg))
                events.append(ev)
    return events


_NY = ZoneInfo("America/New_York")
HOME_TZ = "America/New_York"


def current_tz_name(now: datetime | None = None, db_path: Path | None = None) -> str:
    """The zone he is in now: the arrival airport's zone of his own latest booked flight that has
    landed (a named passenger is a friend's flight), else home. Flight times are local wall clocks without a year, so the year comes
    from the trip's start date. Any read problem falls back to home, never breaks a page."""
    import sqlite3

    from config import DB_PATH
    now = now or datetime.now(ZoneInfo("UTC"))
    try:
        con = sqlite3.connect(f"file:{db_path or DB_PATH}?mode=ro", uri=True)
        rows = con.execute(
            "select t.start_date, f.arrival_time, a.tz from flights f join trips t on t.id = f.trip_id "
            "join airports a on a.iata = f.to_airport where f.status = 'booked' and a.tz != '' "
            "and coalesce(f.passenger, '') = ''").fetchall()
        con.close()
    except Exception:  # noqa: BLE001
        logger.exception("current_tz_name: trips.db unreadable, using home zone")
        return HOME_TZ
    best, best_at = HOME_TZ, None
    for start, arrival, tz in rows:
        try:
            try:  # newer rows are "2026-09-17 11:26", older ones "Dec 16, 9:55 AM" with no year
                at = datetime.strptime(arrival, "%Y-%m-%d %H:%M")
            except ValueError:
                y = int(start[:4])
                at = datetime.strptime(f"{y} {arrival}", "%Y %b %d, %I:%M %p")
                if at.month < int(start[5:7]):
                    at = at.replace(year=y + 1)
            at = at.replace(tzinfo=ZoneInfo(tz))
        except (ValueError, TypeError, KeyError):
            continue
        if at <= now and (best_at is None or at > best_at):
            best, best_at = tz, at
    return best


def ny_range_bounds(start_date: str, end_date: str, tz: str | None = None) -> tuple[str, str]:
    """RFC 3339 bounds of [midnight of start_date, midnight after end_date) in tz (default New York)."""
    z = ZoneInfo(tz) if tz else _NY
    lo = datetime.fromisoformat(start_date).replace(tzinfo=z)
    hi = (datetime.fromisoformat(end_date) + timedelta(days=1)).replace(tzinfo=z)
    return lo.isoformat(), hi.isoformat()


class RangeReadError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


def _err(e) -> RangeReadError:
    return RangeReadError(getattr(getattr(e, "resp", None), "status", None) or 502, str(e))


def _ny_wall(d: dict, tz: str | None = None) -> str:
    """The event boundary as a wall clock in tz (default New York); the row keys keep their ny_ names."""
    if d.get("date"):
        return d["date"]
    z = ZoneInfo(tz) if tz else _NY
    return datetime.fromisoformat(d.get("dateTime", "").replace("Z", "+00:00")).astimezone(z).strftime("%Y-%m-%dT%H:%M:%S")


def _range_row(ev: dict, cal: dict, tz: str | None = None) -> dict:
    row = _week_event_row(ev)
    role = cal.get("accessRole", "")
    etype = ev.get("eventType", "") or ""
    live = role in ("owner", "writer") and ev.get("status") != "cancelled"
    special = etype in ("birthday", "fromGmail")
    ny_start, ny_end = _ny_wall(ev.get("start", {}), tz), _ny_wall(ev.get("end", {}), tz)
    row.update(
        raw_summary=ev.get("summary", ""), recurring_event_id=ev.get("recurringEventId", ""),
        ny_start=ny_start, ny_end=ny_end, busy_only=role == "freeBusyReader",
        # ponytail: Task 4's live probe may flip can_edit for birthday/fromGmail text edits.
        can_edit=live and not special, can_time=live and not special,
        can_color=live and not special, can_calendar=live and not special,
    )
    return row


def event_row(ev: dict, cal: dict, labels: dict, tz: str | None = None) -> dict:
    """A raw event of one calendar as the row the calendar page draws; labels is that calendar's _label_colors."""
    ev["_cal_id"] = cal["id"]
    cal_bg = cal.get("backgroundColor", "")
    ev["_color"] = labels.get(ev.get("eventLabelId", ""), _MODERN.get(cal_bg.lower(), cal_bg))
    return _range_row(ev, cal, tz)


def range_events(start_date: str, end_date: str, tz: str | None = None) -> list[dict]:
    """Every event on every calendar in [start_date, end_date] (days in tz, default New York). Any failed
    calendar or page raises RangeReadError; never returns a partial list."""
    span = (datetime.fromisoformat(end_date) - datetime.fromisoformat(start_date)).days + 1
    if span < 1 or span > 62:
        raise ValueError("range must be 1 to 62 days")
    time_min, time_max = ny_range_bounds(start_date, end_date, tz)
    service = _get_service()
    cal_list = _calendars()
    got: dict[str, tuple] = {}

    def _collect(request_id, response, exception):
        got[request_id] = (response, exception)

    def _req(cal_id, page_token=None):
        kw = dict(calendarId=cal_id, timeMin=time_min, timeMax=time_max, maxResults=2500,
                  singleEvents=True, orderBy="startTime")
        if page_token:
            kw["pageToken"] = page_token
        return _with_labels(service.events().list(**kw))

    batch = service.new_batch_http_request(callback=_collect)
    for idx, cal in enumerate(cal_list):
        batch.add(_req(cal["id"]), request_id=str(idx))
    try:
        batch.execute()
    except Exception as e:  # noqa: BLE001
        raise _err(e) from e

    rows = []
    for idx, cal in enumerate(cal_list):
        response, exc = got.get(str(idx), (None, None))
        if exc is not None:
            raise _err(exc)
        if response is None:
            raise RangeReadError(502, "no response for calendar " + cal["id"])
        items = list(response.get("items", []))
        token = response.get("nextPageToken")
        while token:
            try:
                page = _req(cal["id"], token).execute()
            except Exception as e:  # noqa: BLE001
                raise _err(e) from e
            items.extend(page.get("items", []))
            token = page.get("nextPageToken")
        labels = _label_colors(service, cal["id"])
        rows += [event_row(ev, cal, labels, tz) for ev in items]
    return rows


def _with_labels(req):
    # eventLabelVersion is not in the static discovery doc, so it rides on the request URI.
    req.uri += ("&" if "?" in req.uri else "?") + "eventLabelVersion=1"
    return req


def get_event(event_id: str, calendar_id: str) -> dict:
    return _with_labels(_get_service().events().get(calendarId=calendar_id, eventId=event_id)).execute()


def find_events(saved: dict[str, str], tz: str | None = None) -> tuple[dict, dict]:
    """Where events are now, given {event id: the calendar each was last seen on}. Returns (found, failed): found
    holds the raw event with _row, the calendar page's row for it, or None when it is on none of his calendars
    (Google keeps the id when he moves one); failed holds the error for each id Google gave no answer on, so an
    outage never reads as a deleted event."""
    cals = _readable()
    if not cals:
        raise RangeReadError(502, "Google listed no calendars")
    found, failed = _look(saved, cals, tz)
    lost = {i: at for i, at in saved.items() if i not in found and i not in failed}
    if lost:  # the saved list may be older than a calendar he moved one to
        had = {c["id"] for c in cals}
        more, bad = _look(lost, [c for c in _readable(force=True) if c["id"] not in had], tz)
        found.update(more)
        failed.update(bad)
    return {i: found.get(i) for i in saved if i not in failed}, failed


def _readable(force: bool = False) -> list:
    return [c for c in _calendars(force=force) if c.get("accessRole") != "freeBusyReader"]


def _look(saved: dict[str, str], cals: list, tz: str | None) -> tuple[dict, dict]:
    """find_events on these calendars: the events found, and the error for each one Google gave no answer on."""
    service = _get_service()
    order = {i: sorted(cals, key=lambda c: not (c["id"] == at or (at == "primary" and c.get("primary"))))
             for i, at in saved.items()}  # its last calendar first
    found, failed = {}, {}
    for turn in range(len(cals)):
        ask, got = [i for i in order if i not in found and i not in failed], {}
        for cal_id in {order[i][turn]["id"] for i in ask}:  # Google takes 50 in one batch, of one calendar only
            mine = [n for n, i in enumerate(ask) if order[i][turn]["id"] == cal_id]
            for k in range(0, len(mine), 50):
                batch = service.new_batch_http_request(callback=lambda rid, ev, err: got.update({rid: (ev, err)}))
                for n in mine[k:k + 50]:
                    batch.add(_with_labels(service.events().get(calendarId=cal_id, eventId=ask[n])), request_id=str(n))
                batch.execute()
        for n, i in enumerate(ask):
            ev, err = got.get(str(n), (None, RangeReadError(502, "no response for event " + i)))
            if err and not _gone(err):
                failed[i] = err
            elif not err and ev.get("status") != "cancelled":
                cal = order[i][turn]
                found[i] = {**ev, "_row": event_row(ev, cal, _label_colors(service, cal["id"]), tz)}
    return found, failed


def move_event(event_id: str, src: str, dest: str) -> dict:
    return _get_service().events().move(calendarId=src, eventId=event_id, destination=dest).execute()


# calendarList still reports a calendar's color in the classic pastel palette;
# Google's UI draws the modern equivalent (the same 24 hexes the labels use).
# A custom color has no entry and passes through as-is.
_MODERN = {
    "#ac725e": "#795548", "#d06b64": "#e67c73", "#f83a22": "#d50000", "#fa573c": "#f4511e",
    "#ff7537": "#ef6c00", "#ffad46": "#f09300", "#42d692": "#009688", "#16a765": "#0b8043",
    "#7bd148": "#7cb342", "#b3dc6c": "#c0ca33", "#fbe983": "#e4c441", "#fad165": "#f6bf26",
    "#92e1c0": "#33b679", "#9fe1e7": "#039be5", "#9fc6e7": "#4285f4", "#4986e7": "#3f51b5",
    "#9a9cff": "#7986cb", "#b99aff": "#b39ddb", "#c2c2c2": "#616161", "#cabdbf": "#a79b8e",
    "#cca6ac": "#ad1457", "#f691b2": "#d81b60", "#cd74e6": "#8e24aa", "#a47ae2": "#9e69af",
}

_label_cache: dict[str, tuple[float, dict]] = {}


def _label_colors(service, cal_id: str = "primary") -> dict:
    """label id -> hex, from one calendar's labelProperties (label sets differ per
    calendar). Same TTL as the calendar list; an empty map on failure so events
    fall back to their calendar color."""
    hit = _label_cache.get(cal_id)
    if hit and time.monotonic() - hit[0] < _CAL_TTL:
        return hit[1]
    try:
        req = _with_labels(service.calendars().get(calendarId=cal_id))
        labels = {lb["id"]: lb.get("backgroundColor", "")
                  for lb in (req.execute().get("labelProperties") or {}).get("eventLabels", [])}
    except Exception:
        logger.exception("_label_colors: calendars.get failed for %s", cal_id)
        return {}
    _label_cache[cal_id] = (time.monotonic(), labels)
    return labels


def _fmt_clock(dt_str: str) -> str:
    """Lowercase a/p, no space: the hub's one clock shape. Every reader of this
    string parses "([ap])?m?" so a payload cached in the old "9:00am" spelling
    still plots correctly."""
    try:
        dt = datetime.fromisoformat(dt_str.replace("Z", "+00:00"))
        hr = dt.hour % 12 or 12
        ampm = "a" if dt.hour < 12 else "p"
        return f"{hr}:{dt.minute:02d}{ampm}"
    except Exception:
        return dt_str[11:16]


def _week_event_link(ev: dict, description: str) -> str:
    """"Smart" website link: prefer a URL the event actually carries — a
    Meet/conference video link, else the first http(s) URL in the description
    — and fall back to the event's own Google Calendar page (htmlLink always
    exists). location stays separate: it drives the maps deep-link, not the
    website click."""
    link = ev.get("hangoutLink", "") or ""
    if link:
        return link
    for ep in (ev.get("conferenceData", {}) or {}).get("entryPoints", []) or []:
        if ep.get("entryPointType") == "video" and ep.get("uri"):
            return ep["uri"]
    return _extract_url(description) or ev.get("htmlLink", "") or ""


def _week_event_row(ev: dict) -> dict:
    title = _detitle(ev.get("summary", ""))
    start = ev.get("start", {})
    start_date = start.get("date") or start.get("dateTime", "")[:10]
    start_dt = start.get("dateTime", "")
    all_day = bool(start.get("date"))
    time_str = _fmt_clock(start_dt) if start_dt else "all day"

    end = ev.get("end", {})
    # End time, formatted to match time_str. Timed events only — all-day
    # events have no clock end, and Google's all-day "end" is the
    # exclusive next-day date, which is meaningless to show here.
    end_dt_raw = end.get("dateTime", "")
    time_end_str = _fmt_clock(end_dt_raw) if (end_dt_raw and not all_day) else ""

    description = ev.get("description", "") or ""
    link = _week_event_link(ev, description)

    return {
        "date": start_date,
        "time": time_str,
        "time_end": time_end_str,
        # Proper case preserved in the data; the dashboard lowercases
        # for display via CSS only (never saved back to Google Calendar).
        "summary": title,
        "all_day": all_day,
        "color_id": ev.get("colorId", ""),
        "color": ev.get("_color", ""),
        "id": ev.get("id", ""),
        "calendar_id": ev.get("_cal_id", "primary"),
        "description": description,
        "location": _relocate(ev.get("location", "")),
        "link": link,
        "start_dt": start_dt or start.get("date", ""),
        "end_dt": end.get("dateTime", "") or end.get("date", ""),
    }


def fetch_week_events(days: int = 7, days_back: int = 0) -> list[dict]:
    """Fetch all calendar events in the window for the Hub schedule panel.

    Spans `days_back` days into the past through `days` days forward. days_back
    defaults to 0 (future-only, the original behavior); pass 1 to include
    yesterday so the schedule can render a past day.
    Returns [{date, time, summary, all_day, id, calendar_id, description, start_dt, end_dt}].
    Skips holidays and recurring noise (birthdays, anniversaries). Deduplicates across calendars.
    """
    try:
        service = _get_service()
        # Whole days: a window opened at the current hour lost the oldest day's morning.
        today = datetime.now(_NY).date()
        time_min, time_max = ny_range_bounds((today - timedelta(days=days_back)).isoformat(),
                                             (today + timedelta(days=days)).isoformat())
        cal_list = _calendars()

        events = _batch_fetch_events(service, cal_list, time_min, time_max)
        out = [_week_event_row(ev) for ev in events]

        # Sort by ISO start: an all-day start_dt ("2026-05-31") sorts ahead of
        # any timed start_dt ("2026-05-31T09:00…") on the same date, and timed
        # events fall into true chronological order (the old key compared the
        # display time string lexically, so "10:00am" sorted before "9:00am").
        out.sort(key=lambda e: (e["date"], e["start_dt"]))
        return out
    except Exception:
        logger.exception("fetch_week_events failed (days=%s, days_back=%s)", days, days_back)
        return []


# --- task completion marker (edit-in-place, never delete/recreate) ---

_DONE_PREFIX = "✓ "  # "✓ "
_COMPLETED_RE = re.compile(r"^Completed \d{4}-\d{2}-\d{2}\s*$", re.MULTILINE)


def mark_event_complete(event_id: str, calendar_id: str, done_date: str) -> bool:
    """Mark a calendar event done in place: prepend a checkmark to the title and
    ensure a 'Completed YYYY-MM-DD' line sits at the top of the description.
    Never deletes or recreates the event. True on success or when the event is gone
    (nothing left to mark), False when Google refused."""
    try:
        service = _get_service()
        cal = calendar_id or "primary"
        ev = service.events().get(calendarId=cal, eventId=event_id).execute()

        # Raw, NOT _detitle'd: this branch writes the title back to the calendar, and
        # decoding here would silently rewrite someone else's event text as a side
        # effect of ticking it off. Decoding is for display only.
        title = ev.get("summary", "") or ""
        if not title.startswith(_DONE_PREFIX):
            ev["summary"] = _DONE_PREFIX + title

        desc = ev.get("description", "") or ""
        desc = _COMPLETED_RE.sub("", desc).lstrip("\n")
        ev["description"] = f"Completed {done_date}" + (
            f"\n\n{desc}" if desc.strip() else ""
        )

        service.events().update(calendarId=cal, eventId=event_id, body=ev).execute()
        return True
    except Exception as e:
        if _gone(e):
            return True
        _swallowed.error = e
        logger.exception(
            "mark_event_complete failed for event %s on calendar %s", event_id, calendar_id
        )
        return False


def unmark_event_complete(event_id: str, calendar_id: str) -> bool:
    """Reverse mark_event_complete: strip the checkmark prefix and remove the
    'Completed YYYY-MM-DD' line. Returns as mark_event_complete does."""
    try:
        service = _get_service()
        cal = calendar_id or "primary"
        ev = service.events().get(calendarId=cal, eventId=event_id).execute()

        title = ev.get("summary", "") or ""   # raw: written back, see mark_event_complete
        if title.startswith(_DONE_PREFIX):
            ev["summary"] = title[len(_DONE_PREFIX) :]

        desc = ev.get("description", "") or ""
        ev["description"] = _COMPLETED_RE.sub("", desc).lstrip("\n")

        service.events().update(calendarId=cal, eventId=event_id, body=ev).execute()
        return True
    except Exception as e:
        if _gone(e):
            return True
        _swallowed.error = e
        logger.exception(
            "unmark_event_complete failed for event %s on calendar %s", event_id, calendar_id
        )
        return False
