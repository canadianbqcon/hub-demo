-- Migration 031_member_person_id for trips.db
-- Generated: 2026-12-23
-- Purpose: an ID for every person on a crew. Someone with no contact node used
-- to be filed under their name, so a rename moved their login, form answers and
-- packing lists, and two people with one name were one person. They are filed
-- under person_id now (trips/db_members.py member_key); a contact slug still
-- comes first for anyone who has one. One contact has one ID across trips.

-- +migrate up

ALTER TABLE members ADD COLUMN person_id TEXT DEFAULT '';

UPDATE members SET person_id = 'id:' || lower(hex(randomblob(4)))
 WHERE id IN (SELECT MIN(id) FROM members
               GROUP BY CASE WHEN COALESCE(contact_slug, '') = '' THEN 'row:' || id ELSE contact_slug END);

UPDATE members SET person_id = (SELECT m.person_id FROM members m
                                 WHERE m.contact_slug = members.contact_slug AND m.person_id <> '' LIMIT 1)
 WHERE person_id = '';

CREATE TRIGGER IF NOT EXISTS members_person_id AFTER INSERT ON members
WHEN COALESCE(NEW.person_id, '') = ''
BEGIN
    UPDATE members SET person_id = COALESCE(
        (SELECT m.person_id FROM members m
          WHERE m.contact_slug = NEW.contact_slug AND m.contact_slug <> '' AND m.person_id <> '' LIMIT 1),
        'id:' || lower(hex(randomblob(4))))
     WHERE id = NEW.id;
END;

-- +migrate down

DROP TRIGGER IF EXISTS members_person_id;
ALTER TABLE members DROP COLUMN person_id;
