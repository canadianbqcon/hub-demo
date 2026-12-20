-- Migration 030_crew_read for trips.db
-- Generated: 2026-12-15
-- Purpose: an append-only history of each crew member's form answers, and one
-- stored trip read per person (card trait, one-liner, side-panel paragraph)
-- that records how much of that history it has taken in. Written by
-- dashboard/hub/trips/crew_read.py; contact nodes are never touched.

-- +migrate up

CREATE TABLE IF NOT EXISTS crew_form_history (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    ref          TEXT NOT NULL,
    kind         TEXT NOT NULL,
    response_id  TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    payload      TEXT NOT NULL,
    submitted_at TEXT NOT NULL DEFAULT '',
    recorded_at  TEXT NOT NULL DEFAULT (datetime('now'))
) STRICT;

CREATE INDEX IF NOT EXISTS crew_form_history_resp
    ON crew_form_history(ref, kind, response_id, id);

CREATE TABLE IF NOT EXISTS crew_read (
    ref             TEXT NOT NULL PRIMARY KEY,
    trait           TEXT NOT NULL DEFAULT '',
    line            TEXT NOT NULL DEFAULT '',
    read            TEXT NOT NULL DEFAULT '',
    last_history_id INTEGER NOT NULL DEFAULT 0,
    updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
    source          TEXT NOT NULL DEFAULT 'model'
) STRICT;

-- +migrate down

DROP TABLE IF EXISTS crew_read;
DROP TABLE IF EXISTS crew_form_history;
