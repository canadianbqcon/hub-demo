"""Trip members, the cross-trip roster, and the identity key a guest code
links to.

Split out of trips/db.py (Task 2). `_MEMBER_FIELDS` and `ID_KEY` stay on the
facade (Rule 1) and are reached here as `db.<name>`. `member_key`
moved here from db_guests.py (2026-09-24) to keep that file under the
500-line bar — it resolves a person's identity against `members`, which fits
this file's domain as well as the gate's.
"""

from __future__ import annotations

import secrets

from wheel import offline

from . import db


def member_key(member: dict) -> str:
    """The identity a guest code, a form answer or a packing list is filed under: their `person_id`,
    which never changes. A name or a contact can, and then nothing has to move. "" opens nothing."""
    return member.get("person_id") or ""


def contact_of(key: str) -> str:
    """The contact page of the person with this key, "" when they have none."""
    with db._conn() as conn:
        got = conn.execute("SELECT contact_slug FROM people WHERE person_id=?", (key,)).fetchone()
    return got[0] if got else ""


# Everything stored under a member key (member_key above).
_KEYED = (("guest_codes", "contact_slug"), ("member_prefs", "ref"), ("crew_form_history", "ref"),
          ("crew_read", "ref"), ("crew_packing_list", "member_key"), ("crew_packing_seeded", "member_key"),
          ("reader_ticks", "member_key"), ("trip_intake", "guest_key"))


def _with_contact(conn, row):
    if row:
        got = conn.execute("SELECT contact_slug FROM people WHERE person_id=?", (row["person_id"],)).fetchone()
        row["contact_slug"] = got[0] if got else ""
    return row


def _filed(conn, key: str, *more) -> bool:
    """Whether anything is stored under a key. `more`: other (table, column) pairs to look in."""
    return any(conn.execute(f"SELECT 1 FROM {t} WHERE {c}=? LIMIT 1", (key,)).fetchone()  # noqa: S608  fixed names
               for t, c in (*more, *_KEYED))


def _in_use(conn, key: str) -> bool:
    return _filed(conn, key, ("members", "person_id"), ("people", "person_id"))


def _clean_slug(slug) -> str:
    """A bare page name: a new person's ID is their contact, `id:`, `viewer:` and `@host` are taken, and the
    ID is a part of an address. The form's label shows the folder, so a typed path is cut to the name."""
    slug = str(slug or "").strip().removeprefix("wiki/contacts/").removesuffix(".md")
    if ":" in slug or "/" in slug or slug.startswith("@"):
        raise ValueError("a contact is a page name like juniper-lee, with no colon, slash or @")
    return slug


def set_contact(person_id: str, slug: str) -> dict:
    """Give a person's profile a contact, change it, or take it away (""). Every trip follows, and
    nothing filed under the person moves. The machine with the wheel only."""
    slug = _clean_slug(slug)
    with db._conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if not conn.execute("SELECT 1 FROM members WHERE person_id=? AND person_id<>'' LIMIT 1", (person_id,)).fetchone():
            raise ValueError("that person is on no trip")
        for (held,) in conn.execute("SELECT person_id FROM people WHERE contact_slug=? AND contact_slug<>'' AND person_id<>?",
                                    (slug, person_id)).fetchall():
            if _filed(conn, held, ("members", "person_id")):
                name = conn.execute("SELECT name FROM members WHERE person_id=? ORDER BY id DESC LIMIT 1", (held,)).fetchone()
                raise ValueError(f"The contact {slug} belongs to {name[0] if name else 'someone on no trip'}. If that is the"
                                 " same person, take them off this trip and add them from the roster")
            conn.execute("DELETE FROM people WHERE person_id=?", (held,))   # on no trip, with nothing to lose
        conn.execute("DELETE FROM people WHERE person_id=?", (person_id,))
        if slug:
            conn.execute("INSERT INTO people(person_id, contact_slug) VALUES(?, ?)", (person_id, slug))
    return {"person_id": person_id, "contact_slug": slug}


def add_member(trip_id, data):
    """A new person, unless data names a `person_id` in use (someone picked from the roster, who may be
    on no trip now and only have a login, answers or lists) or a contact that has a profile."""
    fields, pid, slug = db._MEMBER_FIELDS, data.get("person_id"), _clean_slug(data.get("contact_slug"))
    with db._conn() as conn:
        known = isinstance(pid, str) and pid != "" and not pid.startswith((db.VIEWER_KEY, "@")) and _in_use(conn, pid)
        if not known and slug:
            got = conn.execute("SELECT person_id FROM people WHERE contact_slug=? ORDER BY person_id", (slug,)).fetchone()
            if not got and offline.writing():
                raise ValueError(f"{slug} is a new contact, which needs the machine with the wheel."
                                 " Add them without it and connect it later")
            # The contact is their ID when nobody has had it as one, which is what makes Sam ME_SLUG in a new file.
            pid = got[0] if got else slug if not _in_use(conn, slug) else db.ID_KEY + secrets.token_hex(4)
            known = True
            if not got:
                conn.execute("INSERT INTO people(person_id, contact_slug) VALUES(?, ?)", (pid, slug))
        row = db._add("members", trip_id, {**data, "person_id": pid}, fields | {"person_id"} if known else fields)
        return _with_contact(conn, row)


def update_member(trip_id, mid, data):
    """One trip row. The contact is not on it: set_contact."""
    with db._conn() as conn:
        return _with_contact(conn, db._update("members", mid, trip_id, data, db._MEMBER_FIELDS))


def delete_member(trip_id, mid):
    return db._delete("members", mid, trip_id)


def trip_members(trip_id: int) -> list[dict] | None:
    """Just the crew. None means the trip itself doesn't exist.

    /preferences used get_full_trip for this and threw away six other tables'
    worth of rows: 79ms against 22ms, nearly all of which is opening a
    connection to a database that lives on /mnt/c. One connection, two queries.
    """
    with db._conn() as conn:
        if not conn.execute("SELECT 1 FROM trips WHERE id=?", (trip_id,)).fetchone():
            return None
        return db._rows(
            conn.execute(
                f"SELECT * FROM {db.MEMBERS} WHERE trip_id=? ORDER BY id", (trip_id,)
            ).fetchall()
        )


def roster(exclude_trip_id: int | None = None) -> list[dict]:
    """Every distinct person who has ever been on a trip, newest trip first.

    `people` holds only those with a contact, so the roster is a DISTINCT over
    `members`, which has one row per person per trip.

    One person is one member_key: two people typed in with the same name are two
    entries, and someone picked from here keeps their ID on the next trip. Someone who was taken off
    their last trip is offered too, with no trips, while they have a contact, a login or form answers.

    ponytail: grouping in Python rather than a window function — the members
    table is a few dozen rows. Push it into SQL if it ever isn't.
    """
    with db._conn() as conn:
        rows = db._rows(conn.execute(
            f"""SELECT m.name, m.email, m.contact_slug, m.person_id, m.trip_id,
                      t.name AS trip_name, t.start_date
                 FROM {db.MEMBERS} m JOIN trips t ON t.id = m.trip_id
                ORDER BY t.start_date DESC, m.name"""
        ))
        off = conn.execute(
            """SELECT k.key, k.name, COALESCE(p.contact_slug, ''), k.src FROM (
                   SELECT contact_slug AS key, name, 0 AS src, '' AS at FROM guest_codes
                   UNION ALL SELECT ref, name, 1, submitted_at FROM member_prefs
                   UNION ALL SELECT person_id, contact_slug, 2, '' FROM people) k
                LEFT JOIN people p ON p.person_id = k.key
                WHERE k.key <> '' AND k.name <> '' AND k.key NOT LIKE ?
                  AND k.key NOT IN (SELECT COALESCE(person_id, '') FROM members)
                ORDER BY k.src, k.at DESC""", (db.VIEWER_KEY + "%",)).fetchall()

    excluded = {member_key(r) for r in rows if r["trip_id"] == exclude_trip_id} if exclude_trip_id is not None else set()

    out: dict[str, dict] = {}
    for r in rows:
        key = member_key(r)
        if key in excluded:
            continue
        entry = out.get(key)
        if entry is None:
            entry = out[key] = {
                "name": r["name"],
                "email": r["email"] or "",
                "contact_slug": r["contact_slug"] or "",
                "person_id": r["person_id"] or "",
                "trips": [],
            }
        # newest trip first, so the newest name; the first email found
        if not entry["email"] and r["email"]:
            entry["email"] = r["email"]
        entry["trips"].append({"id": r["trip_id"], "name": r["trip_name"], "start_date": r["start_date"] or ""})
    for key, name, slug, src in off:
        if src == 2:   # only their contact is left, and the page's name is saved as theirs when picked
            name = name.replace("-", " ").title()
        out.setdefault(key, {"name": name, "email": "", "contact_slug": slug, "person_id": key, "trips": []})
    return list(out.values())
