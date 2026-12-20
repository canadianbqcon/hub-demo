-- Migration 029_crew_packing for trips.db
-- Generated: 2026-12-09
-- Purpose: crew members get their own packing lists (owned by the person's
-- contact slug, not tied to a trip), with packed ticks per trip; Sam's
-- optional-list picks and every per-person day-of / hallmark tick move off
-- the browser into the database. Sam's own key in these tables is '@host'.

-- +migrate up

CREATE TABLE IF NOT EXISTS crew_packing_list (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    member_key TEXT NOT NULL,
    name       TEXT NOT NULL,
    position   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
) STRICT;

CREATE INDEX IF NOT EXISTS crew_packing_list_member ON crew_packing_list(member_key);

CREATE TABLE IF NOT EXISTS crew_packing_item (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    list_id  INTEGER NOT NULL REFERENCES crew_packing_list(id) ON DELETE CASCADE,
    text     TEXT NOT NULL,
    qty      TEXT NOT NULL DEFAULT '',
    note     TEXT NOT NULL DEFAULT '',
    section  TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE INDEX IF NOT EXISTS crew_packing_item_list ON crew_packing_item(list_id);

CREATE TABLE IF NOT EXISTS crew_packing_tick (
    trip_id   INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    item_id   INTEGER NOT NULL REFERENCES crew_packing_item(id) ON DELETE CASCADE,
    ticked_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (trip_id, item_id)
) STRICT;

CREATE TABLE IF NOT EXISTS crew_packing_seeded (
    member_key TEXT NOT NULL PRIMARY KEY,
    seeded_at  TEXT NOT NULL DEFAULT (datetime('now'))
) STRICT;

CREATE TABLE IF NOT EXISTS packing_optional_on (
    trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    list_id INTEGER NOT NULL,
    PRIMARY KEY (trip_id, list_id)
) STRICT;

CREATE TABLE IF NOT EXISTS reader_ticks (
    trip_id    INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    member_key TEXT NOT NULL,
    scope      TEXT NOT NULL,
    key        TEXT NOT NULL,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (trip_id, member_key, scope, key)
) STRICT;

-- +migrate down

DROP TABLE IF EXISTS reader_ticks;
DROP TABLE IF EXISTS packing_optional_on;
DROP TABLE IF EXISTS crew_packing_seeded;
DROP TABLE IF EXISTS crew_packing_tick;
DROP TABLE IF EXISTS crew_packing_item;
DROP TABLE IF EXISTS crew_packing_list;
