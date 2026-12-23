-- Migration 007_txn_context for book.db
--
-- Which calendar event and which place a charge belongs to, one row per charge that has either
-- or that he cleared. *_by says who decided: NULL never looked at, 'auto' the matcher
-- (finances/charge_events.py), 'sam' him. An empty side with *_by = 'sam' is a side he
-- cleared, and the matcher leaves it alone. The event's title, start, colour and place are kept so
-- a deleted event still reads by name and date; event_gone = 1 once Google reports it gone.
-- event_place_* is where the event was and comes and goes with it. place_* holds only a place he
-- typed or cleared himself, and is shown instead of the event's.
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
    event_place_name    TEXT,
    event_place_address TEXT,
    event_place_reason  TEXT,
    event_by      TEXT CHECK (event_by IN ('auto', 'sam')),
    place_name    TEXT,
    place_address TEXT,
    place_reason  TEXT,
    place_by      TEXT CHECK (place_by IN ('auto', 'sam')),
    updated_at    TEXT NOT NULL
) STRICT;

-- +migrate down

DROP TABLE txn_context;
