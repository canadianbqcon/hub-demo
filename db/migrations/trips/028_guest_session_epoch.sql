-- Migration 028_guest_session_epoch for trips.db
-- Generated: 2026-12-07
-- Purpose: make Sign out on the public trips mirror end the session on the
-- server. The guest session is Flask's signed cookie, so clearing it only
-- forgot the session in that one browser; a copy of the cookie kept working
-- until it expired or the code was denied. Each code now carries a counter.
-- The cookie stores the counter it was issued with, every request compares
-- the two, and /gate/logout bumps the row's counter, which kills every copy.
--
-- Default 0 matches the counter an existing cookie is read as (it carries
-- none), so applying this signs nobody out.

-- +migrate up

ALTER TABLE guest_codes ADD COLUMN session_epoch INTEGER NOT NULL DEFAULT 0;

-- +migrate down

-- SQLite has no portable DROP COLUMN on older versions.
-- To reverse: recreate guest_codes without this column and migrate data across.
-- Low-risk add (one integer column with a default, no existing column touched).
