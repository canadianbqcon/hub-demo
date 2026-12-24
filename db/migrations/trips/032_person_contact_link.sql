-- Migration 032_person_contact_link for trips.db
-- Generated: 2026-12-23
-- Purpose: one ID, one contact. person_id (031) is per person, but contact_slug
-- is per trip row, so someone could be linked on one trip and not on another:
-- twice in the roster, and a login that opened only some of their trips. Linking
-- one row now links all rows of that person, and a row added under an ID that is
-- linked already takes the link.

-- +migrate up

UPDATE members SET contact_slug = (SELECT m.contact_slug FROM members m
                                    WHERE m.person_id = members.person_id AND m.contact_slug <> '' LIMIT 1)
 WHERE COALESCE(contact_slug, '') = '' AND person_id <> ''
   AND EXISTS (SELECT 1 FROM members m WHERE m.person_id = members.person_id AND m.contact_slug <> '');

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

-- +migrate down

DROP TRIGGER IF EXISTS members_person_contact;
DROP TRIGGER IF EXISTS members_person_link;
