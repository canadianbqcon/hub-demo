-- Migration 033_people for trips.db
-- Generated: 2026-12-24
-- Purpose: a person's contact is kept once, on their profile (people), and trips
-- point at the person by person_id. It was on every trip row, and each edit,
-- insert, merge and copy had to keep those rows equal. Only someone with a
-- contact has a row. The hub_chg_* triggers name the column, so they go too;
-- trips/db.py init() puts them back. A file whose rows disagree is sorted out by
-- trips/db_schema.py _contacts_to_people instead; the live file had 10 IDs and
-- 10 contacts on 19 rows, one to one.

-- +migrate up

CREATE TABLE IF NOT EXISTS people (
    person_id    TEXT NOT NULL PRIMARY KEY,
    contact_slug TEXT NOT NULL UNIQUE CHECK (contact_slug <> '')
) STRICT;

INSERT INTO people(person_id, contact_slug)
SELECT DISTINCT person_id, contact_slug FROM members WHERE contact_slug <> '';

DROP TRIGGER IF EXISTS members_person_id;
DROP TRIGGER IF EXISTS members_person_link;
DROP TRIGGER IF EXISTS members_person_contact;
DROP TRIGGER IF EXISTS hub_chg_members_ins;
DROP TRIGGER IF EXISTS hub_chg_members_upd;
DROP TRIGGER IF EXISTS hub_chg_members_del;
DROP TRIGGER IF EXISTS hub_chg_members_key;

ALTER TABLE members DROP COLUMN contact_slug;

CREATE TRIGGER members_person_id AFTER INSERT ON members
WHEN COALESCE(NEW.person_id, '') = ''
BEGIN
    UPDATE members SET person_id = 'id:' || lower(hex(randomblob(4))) WHERE id = NEW.id;
END;

-- +migrate down

DROP TRIGGER IF EXISTS members_person_id;
DROP TRIGGER IF EXISTS members_person_link;
DROP TRIGGER IF EXISTS members_person_contact;
DROP TRIGGER IF EXISTS hub_chg_members_ins;
DROP TRIGGER IF EXISTS hub_chg_members_upd;
DROP TRIGGER IF EXISTS hub_chg_members_del;
DROP TRIGGER IF EXISTS hub_chg_members_key;

ALTER TABLE members ADD COLUMN contact_slug TEXT DEFAULT '';

UPDATE members SET contact_slug = COALESCE((SELECT p.contact_slug FROM people p WHERE p.person_id = members.person_id), '');

DROP TABLE people;

CREATE TRIGGER IF NOT EXISTS members_person_id AFTER INSERT ON members
WHEN COALESCE(NEW.person_id, '') = ''
BEGIN
    UPDATE members SET person_id = COALESCE(
        (SELECT m.person_id FROM members m
          WHERE m.contact_slug = NEW.contact_slug AND m.contact_slug <> '' AND m.person_id <> '' LIMIT 1),
        'id:' || lower(hex(randomblob(4))))
     WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS members_person_link AFTER UPDATE OF contact_slug ON members
WHEN COALESCE(NEW.contact_slug, '') <> '' AND COALESCE(OLD.contact_slug, '') = '' AND NEW.person_id <> ''
BEGIN
    UPDATE members SET contact_slug = NEW.contact_slug
     WHERE person_id = NEW.person_id AND id <> NEW.id AND COALESCE(contact_slug, '') = '';
END;

CREATE TRIGGER IF NOT EXISTS members_person_contact AFTER INSERT ON members
WHEN COALESCE(NEW.contact_slug, '') = '' AND EXISTS (
    SELECT 1 FROM members WHERE person_id = NEW.person_id AND person_id <> '' AND contact_slug <> '')
BEGIN
    UPDATE members SET contact_slug = (SELECT m.contact_slug FROM members m
                                        WHERE m.person_id = NEW.person_id AND m.contact_slug <> '' LIMIT 1)
     WHERE id = NEW.id;
END;
