-- Migration 026_flight_research_routes for trips.db
-- Date: 2026-12-02
-- Purpose: the Travel Research page keeps routes, their fare scans and the award
-- prices Sam finds by hand.
--
-- A route is origin + dest + trip length. Each scan of it is one row; the
-- background job writes progress into it and the page polls it. Ordering is by
-- id, never by timestamp.
--
--   research_routes   origin, dest (airport or group code), trip_days 1-60
--   research_scans    status scanning | pricing | done | failed; calls, days,
--                     months, errors are JSON (calls is the per-call log that
--                     decides which repeat calls SerpApi serves free)
--   research_awards   one hand-found award price per route and month; cpp is
--                     cents per point, set only when a comparable cash fare exists
--
-- Deleting a route cascades its scans and awards (foreign keys are on per
-- connection in sqlite_helpers.connect).

-- +migrate up

CREATE TABLE IF NOT EXISTS research_routes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    origin     TEXT NOT NULL,
    dest       TEXT NOT NULL,
    trip_days  INTEGER NOT NULL CHECK (trip_days BETWEEN 1 AND 60),
    cabin      TEXT NOT NULL DEFAULT 'economy',
    adults     INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (origin, dest, trip_days, cabin, adults)
) STRICT;

CREATE TABLE IF NOT EXISTS research_scans (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    route_id    INTEGER NOT NULL REFERENCES research_routes(id) ON DELETE CASCADE,
    started_at  TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'scanning'
                CHECK (status IN ('scanning', 'pricing', 'done', 'failed')),
    searches    INTEGER NOT NULL DEFAULT 0,
    progress    INTEGER NOT NULL DEFAULT 0,
    calls       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(calls)),
    days        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(days)),
    months      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(months)),
    errors      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(errors))
) STRICT;

CREATE INDEX IF NOT EXISTS research_scans_route ON research_scans(route_id);

CREATE TABLE IF NOT EXISTS research_awards (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    route_id    INTEGER NOT NULL REFERENCES research_routes(id) ON DELETE CASCADE,
    month       TEXT NOT NULL
                CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]'
                       AND substr(month, 6, 2) BETWEEN '01' AND '12'),
    program     TEXT NOT NULL,
    points      INTEGER NOT NULL CHECK (points > 0),
    taxes       REAL NOT NULL DEFAULT 0 CHECK (taxes >= 0),
    direction   TEXT NOT NULL CHECK (direction IN ('roundtrip', 'oneway')),
    cash        REAL,
    cpp         REAL,
    note        TEXT NOT NULL DEFAULT '',
    recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
) STRICT;

CREATE INDEX IF NOT EXISTS research_awards_route ON research_awards(route_id);

-- +migrate down

DROP INDEX IF EXISTS research_awards_route;
DROP TABLE IF EXISTS research_awards;
DROP INDEX IF EXISTS research_scans_route;
DROP TABLE IF EXISTS research_scans;
DROP TABLE IF EXISTS research_routes;
