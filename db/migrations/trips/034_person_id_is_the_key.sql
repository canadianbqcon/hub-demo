-- Migration 034_person_id_is_the_key for trips.db
-- Generated: 2026-12-24
-- Purpose: logins, form answers, lists and hidden pages are filed under members.person_id,
-- which never changes. They were filed under the contact where there was one, so the ID
-- becomes that contact here and nothing filed has to move. UNIQUE on the contact goes:
-- two machines giving one contact to two people could not be merged (db_members.set_contact
-- keeps the rule).

-- +migrate up

UPDATE members SET person_id = (SELECT p.contact_slug FROM people p WHERE p.person_id = members.person_id)
 WHERE person_id IN (SELECT person_id FROM people);

-- Anything still filed under the old ID goes along; where the contact has its own row, that one stays.
UPDATE OR IGNORE guest_codes SET contact_slug = (SELECT p.contact_slug FROM people p WHERE p.person_id = guest_codes.contact_slug)
 WHERE contact_slug IN (SELECT person_id FROM people);
UPDATE OR IGNORE member_prefs SET ref = (SELECT p.contact_slug FROM people p WHERE p.person_id = member_prefs.ref)
 WHERE ref IN (SELECT person_id FROM people);
UPDATE OR IGNORE crew_form_history SET ref = (SELECT p.contact_slug FROM people p WHERE p.person_id = crew_form_history.ref)
 WHERE ref IN (SELECT person_id FROM people);
UPDATE OR IGNORE crew_read SET ref = (SELECT p.contact_slug FROM people p WHERE p.person_id = crew_read.ref)
 WHERE ref IN (SELECT person_id FROM people);
UPDATE OR IGNORE crew_packing_list SET member_key = (SELECT p.contact_slug FROM people p WHERE p.person_id = crew_packing_list.member_key)
 WHERE member_key IN (SELECT person_id FROM people);
UPDATE OR IGNORE crew_packing_seeded SET member_key = (SELECT p.contact_slug FROM people p WHERE p.person_id = crew_packing_seeded.member_key)
 WHERE member_key IN (SELECT person_id FROM people);
UPDATE OR IGNORE reader_ticks SET member_key = (SELECT p.contact_slug FROM people p WHERE p.person_id = reader_ticks.member_key)
 WHERE member_key IN (SELECT person_id FROM people);
UPDATE OR IGNORE trip_intake SET guest_key = (SELECT p.contact_slug FROM people p WHERE p.person_id = trip_intake.guest_key)
 WHERE guest_key IN (SELECT person_id FROM people);

CREATE TABLE people_new (
    person_id    TEXT NOT NULL PRIMARY KEY,
    contact_slug TEXT NOT NULL CHECK (contact_slug <> '')
) STRICT;
INSERT INTO people_new(person_id, contact_slug) SELECT contact_slug, contact_slug FROM people;
DROP TABLE people;
ALTER TABLE people_new RENAME TO people;

-- +migrate down
-- The IDs stay as they are: the code of 033 works with any ID.

CREATE TABLE people_old (
    person_id    TEXT NOT NULL PRIMARY KEY,
    contact_slug TEXT NOT NULL UNIQUE CHECK (contact_slug <> '')
) STRICT;
INSERT INTO people_old(person_id, contact_slug) SELECT person_id, contact_slug FROM people;
DROP TABLE people;
ALTER TABLE people_old RENAME TO people;
