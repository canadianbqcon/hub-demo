"""The trip Briefing tab's one read route.

Read-only: the writer is the `trips/briefing.py` CLI, run by the /trip-briefing
skill. The mirror serves this to a guest on the trip through public_gate's trip
scope, the same as every other /api/trips/<id>/... route.
Spec: docs/specs/2026-12-01-trip-briefing-design.md, "Route".

Reaches trips.api and trips.db by attribute at call time, so a test's
monkeypatch on either facade still lands (see tests/test_trips_facades.py).
"""

from __future__ import annotations

from datetime import date

from flask import jsonify

from . import api as _api
from . import briefing, db


@_api.bp.route("/api/trips/<int:trip_id>/briefing", methods=["GET"])
def api_trip_briefing(trip_id):
    with db._conn() as conn:
        r = briefing.load(conn, trip_id) or {}
        t = conn.execute("SELECT destination, start_date FROM trips WHERE id=?", (trip_id,)).fetchone()
    dest, start = (t[0], t[1]) if t else (None, None)
    doc = r.get("doc") if briefing.current(r.get("doc"), dest) else None  # old destination: hidden, rebuilt
    if doc:
        state = "ready"  # a doc shows whatever the job is doing
    elif r.get("gave_up_at"):
        state = "unavailable"
    elif r.get("job"):
        state = "building"
    elif not start or start <= date.today().isoformat():
        state = "skipped"  # same rule as briefing._due's skip: no dates or already started (no backfill)
    else:
        state = "none"
    return jsonify({"state": state, "doc": doc, "built_at": r.get("built_at"),
                    "rechecked_at": r.get("rechecked_at"), "job": r.get("job") or ""})
