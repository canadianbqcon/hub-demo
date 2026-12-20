-- Migration 027_trip_briefing for trips.db
-- Date: 2026-12-02
-- Purpose: one published region briefing per trip, kept apart from the
-- nightly research job's state.
--
--   doc             the published briefing (JSON), replaced only by a document
--                   that passed validation in trips/briefing.py write
--   built_at        when the first doc was stored
--   rechecked_at    when a later doc replaced it (the two-weeks-out re-check)
--   job             '' | build | recheck: what is running now
--   job_started_at  when that job started; reap fails jobs older than 4 h
--   attempts        starts of the current job kind since its last success
--   gave_up_at      set at the third failed attempt; due skips the trip after
--   late_warned_at  set once the "not ready" planner item was added
--
-- Design: docs/specs/2026-12-01-trip-briefing-design.md (Storage).

-- +migrate up

CREATE TABLE IF NOT EXISTS trip_briefing (
    trip_id        INTEGER PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
    doc            TEXT CHECK (doc IS NULL OR json_valid(doc)),
    built_at       TEXT,
    rechecked_at   TEXT,
    job            TEXT NOT NULL DEFAULT '' CHECK (job IN ('', 'build', 'recheck')),
    job_started_at TEXT,
    attempts       INTEGER NOT NULL DEFAULT 0,
    gave_up_at     TEXT,
    late_warned_at TEXT,
    updated_at     TEXT NOT NULL
) STRICT;

-- +migrate down

DROP TABLE IF EXISTS trip_briefing;
