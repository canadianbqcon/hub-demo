"""Trip CRUD, summary and guest-redaction routes.

Split from trips/api.py (Task 3 of the 2026-09-24 trips-split plan). Reaches
every trips.api global through the `_api` alias and every trips.db function
through `db`, both by attribute at call time (never `from .api import ...` /
`from .db import ...`), so a test's monkeypatch on either facade still lands
here. See dashboard/hub/tests/test_trips_facades.py.
"""

from __future__ import annotations

from flask import current_app, jsonify, request

from notify import out_of_sync
from wheel import offline

from . import api as _api
from . import db
from .follow_up import follow_up, rows_of


def _scoped(trips: list[dict]) -> list[dict]:
    """Cut a trip list down to what the caller may see.

    The two list routes are the only ones with no trip id in the path, so the
    public mirror's `before_request` guard — which reads `view_args` — cannot
    reach them. They filter here instead, through a callable the gated process
    installs as TRIP_SCOPE. Hub never sets it and its behaviour is unchanged.

    Fails CLOSED. "No callable" means everything, which is right for Hub and a
    silent full disclosure if the public app ever failed to install one, so
    guest mode without a scope yields nothing rather than the whole board: a
    wiring bug then shows an empty page instead of everyone's trips.
    """
    previewing = _api._preview_slug()
    if previewing:
        # Hub has no TRIP_SCOPE of its own — it is the private port and shows
        # everything — so the preview supplies one for as long as it is on.
        return _guest_notes([t for t in trips if t["id"] in db.trips_for_slug(previewing)])
    scope = current_app.config.get("TRIP_SCOPE")
    if scope is None:
        if current_app.config.get("GUEST", False):
            _api.logger.error("GUEST app has no TRIP_SCOPE — serving no trips rather than all")
            return []
        return trips
    allowed = scope()
    return _guest_notes([t for t in trips if t["id"] in allowed])


def _guest_notes(trips: list[dict]) -> list[dict]:
    """The trip's own notes, with account numbers out when a guest is reading."""
    if not _api._guest_mode():
        return trips
    return [{**t, "notes": _redact_notes(t["notes"])} if isinstance(t.get("notes"), str) else t for t in trips]


@_api.bp.route("/api/trips", methods=["GET"])
def api_list_trips():
    _api._reconcile_deleted_trips()  # daily-gated; reflects gcal deletions back to the DB
    return jsonify(_scoped(db.list_trips()))


@_api.bp.route("/api/trips/summary", methods=["GET"])
def api_trips_summary():
    """The landing page's only fetch: every trip plus its planning counts and
    its raw scheduled rows (next-up is picked client-side by triptime.js —
    see db.list_trips_summary for why it can't be done in SQL)."""
    _api._reconcile_deleted_trips()
    return jsonify(_scoped(db.list_trips_summary()))


def _drop_event(event_id: str) -> None:
    """Delete a calendar event, raising when Google refused (gcal only answers False)."""
    out_of_sync.accepted(_api.gcal.delete_event(event_id), _api.gcal)


def _need_calendar() -> None:
    if not _api._cal_ready():
        raise out_of_sync.Failed("signed-out")


def push_trip_effects(trip_id: int, deleted_event_id: str | None = None, create: bool = True,
                      name: str = "") -> dict | None:
    """Google Calendar work for one trip as it stands now, tried once: a failure never raises, it goes
    in the out-of-sync list (notify/out_of_sync.py).

    deleted_event_id: the trip is going or gone (`name` says what it was), remove its event. Otherwise
    the trip's event is updated, or made when it has none and `create` is set. Used right after a save
    on the machine with the wheel, and by the offline worker on the holder for a change that arrived
    from the other machine (gcal._existing_event keeps a repeat from adding a second event). Returns
    the trip row.
    """
    if deleted_event_id:
        with out_of_sync.tried(f"event:{deleted_event_id}", name):
            _need_calendar()
            _drop_event(deleted_event_id)
        return None
    trip = db.get_trip(trip_id)
    dated = trip and trip.get("start_date") and trip.get("end_date")
    if not trip or out_of_sync.left_off(f"trip:{trip_id}"):
        return trip
    if not trip.get("cal_event_id") and not (create and dated):
        if not dated:   # no days and no event: an earlier failed try has nothing left to do
            out_of_sync.clear(f"trip:{trip_id}")
        return trip
    with out_of_sync.tried(f"trip:{trip_id}"):
        if not dated:
            raise out_of_sync.Failed("no-dates")
        _need_calendar()
        cal_event_id = _api.gcal.push_trip(trip)
        if cal_event_id and not trip.get("cal_event_id"):
            db.set_trip_cal_event_id(trip_id, cal_event_id)
            trip["cal_event_id"] = cal_event_id
    return trip


def _create_trip(data) -> dict:
    """Create the trip row and push it to Google Calendar (a push failure is logged, the trip still returns)."""
    trip = db.create_trip(data)
    follow_up("trips", None, trip)
    return trip


@_api.bp.route("/api/trips", methods=["POST"])
def api_create_trip():
    data = request.get_json(force=True, silent=True) or {}
    if not data.get("name"):
        return jsonify({"error": "name required"}), 400
    trip = _create_trip(data)
    return jsonify(trip), 201


def _redact_notes(text: str) -> str:
    """Drop the account-number lines from one free-text field, keep the rest.

    Line-wise rather than a global substitution, because "Ticket: 5262189549262"
    should leave nothing behind — a bare "Ticket:" with the number blanked out
    still tells a reader there is a number to go looking for.
    """
    if not text:
        return text
    kept = [
        _api._LONG_DIGITS.sub("•••", line)
        for line in text.splitlines()
        if not _api._SECRET_LABELS.match(line)
    ]
    return "\n".join(kept).strip()


def _hide_home_addresses(trip: dict) -> None:
    """Drop each member's street text, keep the point it geocodes to.

    `_attach_homes` puts a crew member's home on the payload so the day-of ride
    chain can order the pickups furthest-first — Sam widened `guest_codes.
    address` to co-travellers on 2026-08-28 for exactly that. The chain only ever
    needs the COORDINATES: it sorts by distance and asks OSRM for drive times, and
    neither reads the string. So the string goes and the point stays, which keeps
    the feature working while a guest no longer reads where anyone lives.
    (2026-09-10, reversing the street-text half of that widening.)

    The key STAYS even when there are no coordinates yet, carrying nothing. That
    is load-bearing: `_attach_homes` only attaches `home` at all for a member whose
    account holds an address, so its mere presence is the fact "this person has
    given us one" with the text removed. Dropping it would have made an address
    that is on file but will not geocode look identical to no address at all, and
    the ride card names the second group — so Owen Hale, whose address IS on file
    and does not place, would have been asked again for the thing he already gave.
    That distinction is guarded by tests/test_trips_ride_gaps.py.
    """
    for m in trip.get("members", []):
        home = m.get("home")
        if not isinstance(home, dict):
            continue
        m["home"] = {k: home[k] for k in ("lat", "lng") if home.get(k) is not None}


def _redact_for_guest(trip: dict) -> dict:
    """Strip account numbers from every free-text field a guest can read.

    Applied to the payload on its way out rather than to the row on its way in,
    so `data/trips.db` is untouched and Hub keeps rendering the numbers Sam
    put there. The mirror and Hub run the same code off the same disk; the only
    thing that differs is whether GUEST is set.
    """
    _hide_home_addresses(trip)
    trip.pop("flight_research", None)  # his own fare shopping, not the crew's
    trip.update(_guest_notes([trip])[0])
    for table in _api._GUEST_TEXT_TABLES:
        rows = trip.get(table)
        if not isinstance(rows, list):
            continue
        for row in rows:
            if not isinstance(row, dict):
                continue
            if table == "flights":
                # Sam, 2026-10-13: flight notes are his own record (ticket and
                # loyalty numbers, who moved onto whose flight), never the guest's.
                row["notes"] = ""
                continue
            for field in _api._GUEST_TEXT_FIELDS:
                if isinstance(row.get(field), str):
                    row[field] = _redact_notes(row[field])
    return trip


@_api.bp.route("/api/trips/<int:trip_id>", methods=["GET"])
def api_get_trip(trip_id: int):
    # Homes on both surfaces: the ride chain is for the crew, who read this on the
    # mirror, not only for Sam on Hub. See db.get_full_trip on the scope.
    trip = db.get_full_trip(trip_id, with_home=True)
    if not trip:
        return jsonify({"error": "not found"}), 404
    # The one route that ships full rows, so the one place the numbers can leak.
    # (The list routes ship the trip's own notes too; _scoped redacts those.)
    if _api._guest_mode():
        trip = _redact_for_guest(trip)
    return jsonify(trip)


@_api.bp.route("/api/trips/<int:trip_id>", methods=["PATCH"])
def api_update_trip(trip_id: int):
    data = request.get_json(force=True, silent=True) or {}
    before = db.get_trip(trip_id)
    trip = db.update_trip(trip_id, data)
    if not trip:
        return jsonify({"error": "not found"}), 404
    follow_up("trips", before, trip)
    return jsonify(trip)


@_api.bp.route("/api/trips/<int:trip_id>", methods=["DELETE"])
def api_delete_trip(trip_id: int):
    with db._conn() as conn:
        conn.execute("BEGIN IMMEDIATE")   # nothing joins the trip between reading its rows and the delete
        was = rows_of(trip_id)
        events = {} if offline.writing() else {
            f"event:{r['cal_event_id']}": r.get("name") or "" for r in was.values() if r.get("cal_event_id")}
        with out_of_sync.ahead(events):
            ok = db.delete_trip(trip_id)
            conn.commit()   # inside the block: a refused commit is a failed delete too
    for (table, _), row in was.items():
        follow_up(table, row, None)
    return jsonify({"ok": ok})
