"""Trip sub-resources: housing, flights, transportation, expenses, activities,
packing ticks, the shared grocery list, and the derived "Leave home base"
departures.

Split out of trips/db.py (Task 2). Field allow-lists and the departure-timing
constants stay on the facade (Rule 1) and are reached here as `db.<name>` at
call time, same as `db._conn`/`db._row*`.
"""

from __future__ import annotations

import re
import sqlite3

from . import db


# ── Housing ───────────────────────────────────────────────────────────────────
# `_HOUSING_FIELDS` lives on the facade (db._HOUSING_FIELDS) — see migration
# notes there for what each column is.


def add_housing(trip_id, data):
    return db._settle("housing", trip_id, db._add("housing", trip_id, data, db._HOUSING_FIELDS))


def update_housing(trip_id, hid, data):
    return db._settle("housing", trip_id, db._update("housing", hid, trip_id, data, db._HOUSING_FIELDS))


def delete_housing(trip_id, hid):
    return db._delete("housing", hid, trip_id)


# ── Flights ───────────────────────────────────────────────────────────────────


def add_flight(trip_id, data):
    return db._settle("flights", trip_id, db._add("flights", trip_id, data, db._FLIGHT_FIELDS))


def update_flight(trip_id, fid, data):
    return db._settle("flights", trip_id, db._update("flights", fid, trip_id, data, db._FLIGHT_FIELDS))


def delete_flight(trip_id, fid):
    return db._delete("flights", fid, trip_id)


# ── Transportation ────────────────────────────────────────────────────────────


def add_transport(trip_id, data):
    return db._add("transportation", trip_id, data, db._TRANSPORT_FIELDS)


def update_transport(trip_id, tid, data):
    return db._update("transportation", tid, trip_id, data, db._TRANSPORT_FIELDS)


def delete_transport(trip_id, tid):
    return db._delete("transportation", tid, trip_id)


# ── Expenses ──────────────────────────────────────────────────────────────────


def add_expense(trip_id, data):
    return db._add("expenses", trip_id, data, db._EXPENSE_FIELDS)


def update_expense(trip_id, eid, data):
    return db._update("expenses", eid, trip_id, data, db._EXPENSE_FIELDS)


def delete_expense(trip_id, eid):
    return db._delete("expenses", eid, trip_id)


# ── Grocery ───────────────────────────────────────────────────────────────────
# The list itself is NOT here. It is one shared list in checklists.db (source
# `base:trip:grocery`, see trips/grocery_base.py), and a trip keeps only its ticks,
# in packing_ticks keyed by that list's id, the same way the packing tab works.
#
# The WHEN is not stored either, and never was a datetime: which side of check-in
# the run falls on is derived on every render from the outbound leg's arrival and
# the booked stay's check-in (trips.js groceryRun). A stored answer goes stale the
# moment either end moves, and nothing on screen would say so.

# ── Packing ticks ─────────────────────────────────────────────────────────────
# Per-trip state over /checklists' contents. See the packing_ticks CREATE in
# db_schema.create().


def packing_ticks(trip_id: int) -> set[tuple[int, int]]:
    """Every (list_id, item_id) this trip has packed."""
    with db._conn() as conn:
        rows = conn.execute(
            "SELECT list_id, item_id FROM packing_ticks WHERE trip_id=?", (trip_id,)
        ).fetchall()
    return {(r["list_id"], r["item_id"]) for r in rows}


def set_packing_tick(trip_id: int, list_id: int, item_id: int, on: bool) -> None:
    """A gone trip raises LookupError (the routes answer 404), like the reader ticks."""
    with db._conn() as conn:
        _write_lock(conn)
        if not _trip_live(conn, trip_id):
            raise LookupError("trip not found")
        if on:
            conn.execute(
                "INSERT OR IGNORE INTO packing_ticks (trip_id, list_id, item_id) VALUES (?,?,?)",
                (trip_id, list_id, item_id))
        else:
            conn.execute(
                "DELETE FROM packing_ticks WHERE trip_id=? AND list_id=? AND item_id=?",
                (trip_id, list_id, item_id))


def clear_packing_ticks(trip_id: int, list_id: int | None = None) -> int:
    """Untick one list for this trip, or the whole board when list_id is None."""
    with db._conn() as conn:
        if list_id is None:
            cur = conn.execute("DELETE FROM packing_ticks WHERE trip_id=?", (trip_id,))
        else:
            cur = conn.execute(
                "DELETE FROM packing_ticks WHERE trip_id=? AND list_id=?", (trip_id, list_id))
    return cur.rowcount


def prune_packing_ticks() -> int:
    """Drop ticks on checklist items that no longer exist. Runs after every /checklists
    delete; a tick left behind makes the machine merge refuse trips.db."""
    from checklists import db as checklists_db
    if db._db_path is None or checklists_db._db_path is None:
        return 0
    with db._conn() as conn:   # ticks first: an item added in between is then in `live`
        ticked = {r[0] for r in conn.execute("SELECT DISTINCT item_id FROM packing_ticks")}
        with checklists_db._conn() as ck:
            live = {r[0] for r in ck.execute("SELECT id FROM checklist_items")}
        gone = [(i,) for i in ticked - live]
        conn.executemany("DELETE FROM packing_ticks WHERE item_id=?", gone)
    return len(gone)


def grocery_list() -> dict | None:
    """The one grocery list every trip shares, or None when checklists.db is not up.

    ponytail: the None is only ever a trips unit test that booted trips.db and
    nothing else. app.py inits checklists before the first request, so a live read
    always has it. Widen this to a hard error if that stops being true.
    """
    if db.checklists_db._db_path is None:
        return None
    return db.checklists_db.ensure_source_list(
        db.grocery_base.BASE_SOURCE, db.grocery_base.NAME,
        category=db.grocery_base.BASE_CATEGORY, description=db.grocery_base.BLURB)


# ── Activities ────────────────────────────────────────────────────────────────


def add_activity(trip_id, data):
    return db._add("activities", trip_id, data, db._ACTIVITY_FIELDS)


def update_activity(trip_id, aid, data):
    return db._update("activities", aid, trip_id, data, db._ACTIVITY_FIELDS)


def delete_activity(trip_id, aid):
    return db._delete("activities", aid, trip_id)


# ── The departure every day needs ─────────────────────────────────────────────
# You are never at the first stop at the moment it starts, and the board held both
# halves of that sum — the house's coordinates and the stop's start time — while
# still leaving the subtraction to whoever read it, every morning. That is the one
# piece of arithmetic you get wrong on the day it costs you the trailhead.
#
# So each qualifying day gets a real activity row named "Leave home base", with a
# real time on it. A row and not a computed overlay, deliberately: it is a normal
# event you can retime, drag, delete or read on your phone, it survives the page
# that drew it, and because it is a scheduled activity the existing Google
# Calendar push carries it out to the phone with everything else. A derived block
# did none of that.
#
# Written once and then left alone. The seeded time is a starting answer, not a
# standing claim — the moment you retime it, that is the time, and nothing here
# recomputes over the top of it.
#
# `DEPARTURE_NAME`, `DEPARTURE_BUFFER_MIN` and the tuning constants
# (`_SAME_PLACE_MI`, `_ROAD_FACTOR`, `_DRIVE_FLOOR`, `_STAY_DECIDED`) all live on
# the facade — Rule 1 — and are reached here as `db.<name>`.


def _haversine_mi(a_lat, a_lng, b_lat, b_lng) -> float | None:
    if None in (a_lat, a_lng, b_lat, b_lng):
        return None
    import math
    to_r = math.pi / 180
    d_lat, d_lng = (b_lat - a_lat) * to_r, (b_lng - a_lng) * to_r
    h = (math.sin(d_lat / 2) ** 2
         + math.cos(a_lat * to_r) * math.cos(b_lat * to_r) * math.sin(d_lng / 2) ** 2)
    return 3958.8 * 2 * math.atan2(math.sqrt(h), math.sqrt(1 - h))


def _drive_min(mi: float) -> int:
    return max(db._DRIVE_FLOOR, round(mi * db._ROAD_FACTOR / 5) * 5)


def parse_clock(s) -> int | None:
    """"6:30 AM" | "22:30" -> minutes since midnight. Mirrors TripTime.parseClock."""
    if s is None:
        return None
    t = str(s).strip()
    m = re.match(r"^(\d{1,2}):(\d{2})\s*([ap])\.?m\.?$", t, re.I)
    if m:
        h, mm = int(m.group(1)), int(m.group(2))
        if not 1 <= h <= 12 or mm > 59:
            return None
        h = 0 if h == 12 else h
        return h * 60 + mm + (720 if m.group(3).lower() == "p" else 0)
    m = re.match(r"^(\d{1,2}):(\d{2})$", t)
    if not m:
        return None
    h, mm = int(m.group(1)), int(m.group(2))
    return None if h > 23 or mm > 59 else h * 60 + mm


def _fmt_clock(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def _stay_window(stay: dict) -> tuple[str, int | None, str, int | None]:
    """(check-in date, check-in clock, check-out date, check-out clock)."""
    def split(stamp):
        parts = str(stamp or "").strip().split(" ", 1)
        date = parts[0] if len(parts[0]) == 10 else ""
        return date, (parse_clock(parts[1]) if len(parts) > 1 else None)
    ci, ci_min = split(stay.get("check_in"))
    co, co_min = split(stay.get("check_out"))
    return ci, ci_min, co, co_min


def _eligible_activities_by_day(acts: list[dict]) -> dict[str, list[dict]]:
    """Scheduled, timed, geolocated non-departure activities, grouped by day."""
    by_day: dict[str, list[dict]] = {}
    for a in acts:
        day = a.get("scheduled_date")
        if (a.get("status") != "scheduled" or not day or a.get("name") == db.DEPARTURE_NAME
                or a.get("lat") is None or a.get("lng") is None):
            continue
        if parse_clock(a.get("scheduled_time")) is None:
            continue                   # no start time, so no time to leave by
        by_day.setdefault(day, []).append(a)
    return by_day


def _clock_of(a: dict) -> int:
    """`parse_clock` on an activity already filtered by `_eligible_activities_by_day`,
    so this can never actually be None — the assert is for pyright, not runtime."""
    c = parse_clock(a["scheduled_time"])
    assert c is not None
    return c


def _departure_payload(stay: dict, day: str, rows: list[dict],
                        ci: str, ci_min: int | None, co: str) -> dict | None:
    """The "Leave home base" activity payload for one day, or None if this day
    doesn't warrant one (outside the stay, too close to walk, or too early)."""
    if ci and day < ci:
        return None
    if co and day > co:
        return None
    first = min(rows, key=_clock_of)
    start = _clock_of(first)
    mi = _haversine_mi(stay["lat"], stay["lng"], first["lat"], first["lng"])
    if mi is None or mi < db._SAME_PLACE_MI:
        return None
    drive = _drive_min(mi)
    dep = start - drive - db.DEPARTURE_BUFFER_MIN
    # A departure before midnight belongs to the day before, and on the
    # morning you check in you have not arrived yet.
    if dep <= 0 or (ci and day == ci and ci_min is not None and dep < ci_min):
        return None
    return {
        "name": db.DEPARTURE_NAME,
        "status": "scheduled",
        "scheduled_date": day,
        "scheduled_time": _fmt_clock(dep),
        "scheduled_time_end": _fmt_clock(dep),     # an instant: end == start
        "location": stay.get("address") or stay.get("name") or "",
        "lat": stay["lat"], "lng": stay["lng"],
        "cost": 0,
        "tags": db._json.dumps(["logistics"]),
        "notes": (f"Seeded from {first.get('name') or 'the first stop'} at "
                  f"{first.get('scheduled_time')}: ~{drive} min drive plus a "
                  f"{db.DEPARTURE_BUFFER_MIN} min buffer. Retime it and it stays "
                  f"where you put it."),
    }


def day_gained(before: dict | None, after: dict) -> str | None:
    """The day this save newly put a timed, placed stop on, else None. Only that
    earns the day a departure, so one he deleted stays deleted through other edits."""
    day = after.get("scheduled_date")
    if day not in _eligible_activities_by_day([after]):
        return None
    return None if before and day in _eligible_activities_by_day([before]) else day


def stay_settled(h: dict | None) -> bool:
    """A decided stay with a point: somewhere to leave from."""
    return bool(h and h.get("status") in db._STAY_DECIDED
                and h.get("lat") is not None and h.get("lng") is not None)


def ensure_departures(trip_id: int, day: str | None = None) -> list[dict]:
    """Give every day that leaves the house (or just `day`) a "Leave home base" event.

    Returns only the rows it created. A day that already has one is left exactly
    as it is — including its time, which is the whole point of storing it.

    ponytail: activities anchor the day, transportation does not. A shuttle
      leaving from the house already IS the departure; one leaving from anywhere
      else would want its own, and can have it the day a trip actually has one.
    """
    # Only these two tables: get_full_trip would also fetch hotel photos over the network.
    with db._conn() as conn:
        stays, acts = (db._rows(conn.execute(
            f"SELECT * FROM {t} WHERE trip_id=? ORDER BY id", (trip_id,)).fetchall())  # noqa: S608  fixed names
            for t in ("housing", "activities"))
    stay = next((h for h in stays if stay_settled(h)), None)
    if not stay:
        return []                      # no settled stay, nothing to leave from
    ci, ci_min, co, _ = _stay_window(stay)

    have = {a.get("scheduled_date") for a in acts if a.get("name") == db.DEPARTURE_NAME}
    by_day = _eligible_activities_by_day(acts)

    made = []
    for d, rows in sorted(by_day.items()):
        if d in have or (day and d != day):
            continue
        payload = _departure_payload(stay, d, rows, ci, ci_min, co)
        if payload is None:
            continue
        made.append(add_activity(trip_id, payload))
    return made


def get_activity(activity_id: int, trip_id: int) -> dict | None:
    with db._conn() as conn:
        row = conn.execute(
            "SELECT * FROM activities WHERE id=? AND trip_id=?", (activity_id, trip_id)
        ).fetchone()
    return db._row(row) if row else None


# ── Crew packing (migration 029) ──────────────────────────────────────────────
# A crew member's lists belong to the person (member_key = contact slug, or
# '@host' for Sam), packed ticks belong to the trip. Every statement below
# names `member_key = ?` itself, items through a join on their list, so an id
# that is not the owner's matches no row and the helper answers None or 0.

_ITEM_CAPS = {"text": 200, "qty": 40, "note": 500, "section": 120}
_NAME_CAP = 120
_KEY_CAP = 120
_VALUE_CAP = 500
_OWNED_ITEM = (
    "list_id IN (SELECT id FROM crew_packing_list WHERE member_key = ?)"
)


def _write_lock(conn) -> None:
    """Take the write lock before a read-then-write, so two threads cannot both
    pass the read. A no-op when a transaction is already open."""
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")


def _clip(value, cap: int) -> str:
    return ("" if value is None else str(value)).strip()[:cap]


def _name(name) -> str:
    out = _clip(name, _NAME_CAP)
    if not out:
        raise ValueError("a list needs a name")
    return out


def crew_lists(member_key: str, trip_id: int) -> list[dict]:
    with db._conn() as conn:
        lists = [
            {"id": r["id"], "name": r["name"], "items": []}
            for r in conn.execute(
                "SELECT id, name FROM crew_packing_list WHERE member_key = ?"
                " ORDER BY position, id", (member_key,))
        ]
        by_id = {l["id"]: l for l in lists}
        for r in conn.execute(
            "SELECT i.id, i.list_id, i.text, i.qty, i.note, i.section,"
            "       t.item_id IS NOT NULL AS checked"
            "  FROM crew_packing_item i"
            "  JOIN crew_packing_list l ON l.id = i.list_id"
            "  LEFT JOIN crew_packing_tick t ON t.item_id = i.id AND t.trip_id = ?"
            " WHERE l.member_key = ? ORDER BY i.position, i.id", (trip_id, member_key)):
            by_id[r["list_id"]]["items"].append({
                "id": r["id"], "text": r["text"], "qty": r["qty"], "note": r["note"],
                "section": r["section"], "checked": bool(r["checked"]),
            })
    return lists


def crew_list_create(member_key: str, name: str) -> dict:
    name = _name(name)
    with db._conn() as conn:
        cur = conn.execute(
            "INSERT INTO crew_packing_list (member_key, name, position)"
            " VALUES (?, ?, (SELECT COALESCE(MAX(position) + 1, 0)"
            "                  FROM crew_packing_list WHERE member_key = ?))",
            (member_key, name, member_key))
    return {"id": cur.lastrowid, "name": name, "items": []}


def crew_import(member_key: str, lists: list[tuple[str, list[dict]]]) -> list[int]:
    """Write imported (name, items) lists in one transaction: all land or none. Returns the new list ids."""
    out = []
    with db._conn() as conn:
        base = conn.execute(
            "SELECT COALESCE(MAX(position) + 1, 0) FROM crew_packing_list WHERE member_key = ?",
            (member_key,)).fetchone()[0]
        for n, (name, items) in enumerate(lists):
            name = _name(name)
            lid = conn.execute(
                "INSERT INTO crew_packing_list (member_key, name, position) VALUES (?, ?, ?)",
                (member_key, name, base + n)).lastrowid
            rows = []
            for pos, i in enumerate(items):
                text = _clip(i.get("text"), _ITEM_CAPS["text"])
                if not text:
                    raise ValueError("an item needs text")
                rows.append((lid, text, _clip(i.get("note"), _ITEM_CAPS["note"]),
                             _clip(i.get("section"), _ITEM_CAPS["section"]), pos))
            conn.executemany(
                "INSERT INTO crew_packing_item (list_id, text, note, section, position)"
                " VALUES (?, ?, ?, ?, ?)", rows)
            out.append(lid)
    return out


def crew_list_rename(member_key: str, lid: int, name: str) -> dict | None:
    name = _name(name)
    with db._conn() as conn:
        cur = conn.execute(
            "UPDATE crew_packing_list SET name = ? WHERE id = ? AND member_key = ?",
            (name, lid, member_key))
    return {"id": lid, "name": name} if cur.rowcount else None


def crew_list_delete(member_key: str, lid: int) -> int:
    with db._conn() as conn:
        cur = conn.execute(
            "DELETE FROM crew_packing_list WHERE id = ? AND member_key = ?",
            (lid, member_key))
    return cur.rowcount


def _item_row(conn, member_key: str, iid: int) -> dict | None:
    r = conn.execute(
        "SELECT id, text, qty, note, section FROM crew_packing_item"
        f" WHERE id = ? AND {_OWNED_ITEM}", (iid, member_key)).fetchone()
    return dict(r) if r else None


def crew_item_add(member_key: str, lid: int, text, qty=None, note=None, section=None) -> dict | None:
    text = _clip(text, _ITEM_CAPS["text"])
    if not text:
        raise ValueError("an item needs text")
    vals = (text, _clip(qty, _ITEM_CAPS["qty"]), _clip(note, _ITEM_CAPS["note"]),
            _clip(section, _ITEM_CAPS["section"]))
    with db._conn() as conn:
        cur = conn.execute(
            "INSERT INTO crew_packing_item (list_id, text, qty, note, section, position)"
            " SELECT l.id, ?, ?, ?, ?,"
            "        (SELECT COALESCE(MAX(position) + 1, 0)"
            "           FROM crew_packing_item WHERE list_id = l.id)"
            "   FROM crew_packing_list l WHERE l.id = ? AND l.member_key = ?",
            (*vals, lid, member_key))
        if not cur.rowcount:
            return None
    return {"id": cur.lastrowid, "text": vals[0], "qty": vals[1], "note": vals[2],
            "section": vals[3], "checked": False}


def crew_item_update(member_key: str, iid: int, **fields) -> dict | None:
    sets = {k: _clip(v, _ITEM_CAPS[k]) for k, v in fields.items() if k in _ITEM_CAPS}
    if "text" in sets and not sets["text"]:
        raise ValueError("an item needs text")
    with db._conn() as conn:
        if sets:
            conn.execute(
                f"UPDATE crew_packing_item SET {', '.join(f'{k} = ?' for k in sets)}"
                f" WHERE id = ? AND {_OWNED_ITEM}", (*sets.values(), iid, member_key))
        return _item_row(conn, member_key, iid)


def crew_item_delete(member_key: str, iid: int) -> int:
    with db._conn() as conn:
        cur = conn.execute(
            f"DELETE FROM crew_packing_item WHERE id = ? AND {_OWNED_ITEM}", (iid, member_key))
    return cur.rowcount


def crew_tick(member_key: str, trip_id: int, iid: int, on: bool) -> bool | None:
    """Tick or untick one item for one trip. None when the item is not the
    owner's, or the trip does not exist."""
    with db._conn() as conn:
        if not _item_row(conn, member_key, iid):
            return None
        if on:
            try:
                conn.execute(
                    "INSERT OR IGNORE INTO crew_packing_tick (trip_id, item_id) VALUES (?, ?)",
                    (trip_id, iid))
            except sqlite3.IntegrityError:
                return None
        else:
            conn.execute(
                "DELETE FROM crew_packing_tick WHERE trip_id = ? AND item_id = ?", (trip_id, iid))
    return bool(on)


def crew_reset(member_key: str, trip_id: int, lid: int) -> int:
    """Clear this trip's ticks on one of the owner's lists; the count cleared."""
    with db._conn() as conn:
        cur = conn.execute(
            "DELETE FROM crew_packing_tick WHERE trip_id = ? AND item_id IN"
            " (SELECT i.id FROM crew_packing_item i"
            "    JOIN crew_packing_list l ON l.id = i.list_id"
            "   WHERE l.id = ? AND l.member_key = ?)", (trip_id, lid, member_key))
    return cur.rowcount


def crew_seed_once(member_key: str, starter: list[dict]) -> bool:
    """Write the starter lists the first time a person is seen, never again.

    The marker insert and the lists share one transaction and the lists are
    written only if the marker insert landed, so two first loads at once write
    one starter between them.
    """
    with db._conn() as conn:
        # Read first: this runs on a GET, which a read-only copy must still answer.
        if conn.execute("SELECT 1 FROM crew_packing_seeded WHERE member_key = ?",
                        (member_key,)).fetchone():
            return False
        if not conn.execute(
            "INSERT OR IGNORE INTO crew_packing_seeded (member_key) VALUES (?)",
            (member_key,)).rowcount:
            return False
        base = conn.execute(
            "SELECT COALESCE(MAX(position) + 1, 0) FROM crew_packing_list WHERE member_key = ?",
            (member_key,)).fetchone()[0]
        for n, lst in enumerate(starter):
            lid = conn.execute(
                "INSERT INTO crew_packing_list (member_key, name, position) VALUES (?, ?, ?)",
                (member_key, lst["name"], base + n)).lastrowid
            conn.executemany(
                "INSERT INTO crew_packing_item (list_id, text, position) VALUES (?, ?, ?)",
                [(lid, t, i) for i, t in enumerate(lst["items"])])
    return True


# Sam's per-trip opt-in of Beach, Snowboarding or Rave (a checklists.db id,
# so no FK on list_id; a row for a deleted list matches nothing).

def optional_on(trip_id: int) -> set[int]:
    with db._conn() as conn:
        return {r[0] for r in conn.execute(
            "SELECT list_id FROM packing_optional_on WHERE trip_id = ?", (trip_id,))}


def set_optional(trip_id: int, lid: int, on: bool) -> None:
    with db._conn() as conn:
        _write_lock(conn)
        if not _trip_live(conn, trip_id):
            raise LookupError("trip not found")
        if on:
            conn.execute(
                "INSERT OR IGNORE INTO packing_optional_on (trip_id, list_id) VALUES (?, ?)",
                (trip_id, lid))
        else:
            conn.execute(
                "DELETE FROM packing_optional_on WHERE trip_id = ? AND list_id = ?",
                (trip_id, lid))


def optional_carry(trip_id: int, ids) -> int:
    """Fill the trip's opt-ins from the browser's old picks, only while the
    trip has none. Returns how many rows were written."""
    ids = {int(i) for i in ids}
    with db._conn() as conn:
        _write_lock(conn)
        if not ids or not _trip_live(conn, trip_id) or conn.execute(
                "SELECT 1 FROM packing_optional_on WHERE trip_id = ?", (trip_id,)).fetchone():
            return 0   # a gone trip writes nothing, so the page's carry never retries into a 500
        conn.executemany(
            "INSERT INTO packing_optional_on (trip_id, list_id) VALUES (?, ?)",
            [(trip_id, i) for i in ids])
    return len(ids)


# Day-of and hallmark ticks per person: scope is 'dayof:<sel>' or 'hallmark'.

def reader_ticks(trip_id: int, member_key: str) -> dict:
    out: dict = {}
    with db._conn() as conn:
        for r in conn.execute(
            "SELECT scope, key, value FROM reader_ticks WHERE trip_id = ? AND member_key = ?",
            (trip_id, member_key)):
            out.setdefault(r["scope"], {})[r["key"]] = r["value"]
    return out


def _tick_args(scope, key, value) -> tuple[str, str, str]:
    if not isinstance(scope, str) or not isinstance(key, str) or not scope or not key:
        raise ValueError("scope and key must be non-empty text")
    if value is True:
        value = "1"
    if not isinstance(value, str):
        raise ValueError("value must be text")
    if len(scope) > _KEY_CAP or len(key) > _KEY_CAP:
        raise ValueError(f"scope and key are capped at {_KEY_CAP} characters")
    if len(value) > _VALUE_CAP:
        raise ValueError(f"value is capped at {_VALUE_CAP} characters")
    return scope, key, value


def _trip_live(conn, trip_id: int) -> bool:
    return conn.execute("SELECT 1 FROM trips WHERE id = ?", (trip_id,)).fetchone() is not None


def set_reader_tick(trip_id: int, member_key: str, scope: str, key: str, value) -> None:
    """Save one tick; a value of None deletes it. A gone trip raises LookupError
    either way (the lock closes the gap between the check and the write)."""
    if value is None:
        _tick_args(scope, key, "")
    else:
        scope, key, value = _tick_args(scope, key, value)
    with db._conn() as conn:
        _write_lock(conn)
        if not _trip_live(conn, trip_id):
            raise LookupError("trip not found")
        if value is None:
            conn.execute(
                "DELETE FROM reader_ticks WHERE trip_id = ? AND member_key = ?"
                " AND scope = ? AND key = ?", (trip_id, member_key, scope, key))
            return
        conn.execute(
            "INSERT INTO reader_ticks (trip_id, member_key, scope, key, value)"
            " VALUES (?, ?, ?, ?, ?)"
            " ON CONFLICT (trip_id, member_key, scope, key)"
            " DO UPDATE SET value = excluded.value, updated_at = datetime('now')",
            (trip_id, member_key, scope, key, value))


def reader_carry(trip_id: int, member_key: str, payload: dict) -> list[str]:
    """Merge a browser's pre-server ticks, `{scope: {key: value}}`, into the server.

    Each key the server lacks for this owner, trip and scope is added; a key it
    already holds keeps the server's value. So a retry is harmless and no live
    PUT can turn the carry into a no-op (2026-12-10, his pick over "first
    device wins", which a tick landing before the carry silently voided). Cost:
    a stale device can bring back a tick undone elsewhere. Returns the scopes
    that gained a row. A bad entry (key or value over its cap, wrong type) is
    skipped, not refused: a refusal would repeat on every load and never land.
    """
    clean = {}
    for scope, ticks in (payload or {}).items():
        if not isinstance(ticks, dict):
            continue
        clean[scope] = []
        for k, v in ticks.items():
            if v is None:
                continue
            try:
                clean[scope].append(_tick_args(scope, k, v))
            except (ValueError, TypeError):
                continue
    written = []
    with db._conn() as conn:
        _write_lock(conn)
        if not _trip_live(conn, trip_id):   # the trip is gone: nothing to carry into, and no retry loop
            return []
        for scope, rows in clean.items():
            before = conn.total_changes
            conn.executemany(
                "INSERT OR IGNORE INTO reader_ticks (trip_id, member_key, scope, key, value)"
                " VALUES (?, ?, ?, ?, ?)",
                [(trip_id, member_key, s, k, v) for s, k, v in rows])
            if conn.total_changes > before:
                written.append(scope)
    return written
