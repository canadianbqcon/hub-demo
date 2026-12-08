-- +migrate up
-- 2026-11-19 (Workbench clash-layout-card, pick "Split card"): each layout carries its defense setup. One Guardian
-- defends at a time (Longshot, Smasher, Logger), one Hero, Clan Castle troops as free text; blank = not set, hidden
-- on the card. Spell Towers stay in tags as "spell:A + B". Allowed values are checked in plan_pages._fields.
ALTER TABLE layout ADD COLUMN guardian TEXT NOT NULL DEFAULT '';
ALTER TABLE layout ADD COLUMN hero TEXT NOT NULL DEFAULT '';
ALTER TABLE layout ADD COLUMN cc TEXT NOT NULL DEFAULT '';

-- +migrate down
ALTER TABLE layout DROP COLUMN cc;
ALTER TABLE layout DROP COLUMN hero;
ALTER TABLE layout DROP COLUMN guardian;
