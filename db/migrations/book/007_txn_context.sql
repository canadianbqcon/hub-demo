-- Migration 007_txn_context for book.db
--
-- Which calendar event a charge belongs to, one row per charge that has one or that he cleared.
-- event_by says who decided: 'auto' the matcher (finances/charge_events.py), 'sam' him. No event
-- with event_by = 'sam' is a charge he cleared, and the matcher leaves it alone. The event's
-- title, start, colour and location are kept so a deleted event still reads by name and date;
-- event_gone = 1 once Google reports it gone. A charge's place is its event's location, never its own.
-- No foreign key on txn_uid: the row outlives a soft-deleted charge, as decisions do.

-- +migrate up

CREATE TABLE txn_context (
    txn_uid       TEXT PRIMARY KEY,
    calendar_id   TEXT,
    event_id      TEXT,
    event_title   TEXT,
    event_start   TEXT,
    event_color   TEXT,
    event_gone    INTEGER NOT NULL DEFAULT 0 CHECK (event_gone IN (0, 1)),
    event_reason  TEXT,
    event_location TEXT,
    event_by      TEXT CHECK (event_by IN ('auto', 'sam')),
    updated_at    TEXT NOT NULL
) STRICT;

-- +migrate down

DROP TABLE txn_context;
