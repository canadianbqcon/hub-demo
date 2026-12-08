-- +migrate up
-- Supercell's month calendar: on the 1st of each month the blog posts the season as dated lines
-- ("November 1-10: November Clan War League."). Each line is one row; kind sorts it into a lane.
CREATE TABLE calendar_event (
    slug       TEXT NOT NULL,
    name       TEXT NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('cwl', 'clan-games', 'jam')),
    starts_at  TEXT NOT NULL,
    ends_at    TEXT NOT NULL,
    PRIMARY KEY (slug, name)
) STRICT;
-- posts already read for calendar lines, so the daily refresh fetches each season post once
CREATE TABLE calendar_post (
    slug     TEXT PRIMARY KEY,
    read_at  TEXT NOT NULL,
    rows     INTEGER NOT NULL
) STRICT;
-- CWL and Clan Games now come from the calendar (or their fixed monthly schedule), never NULL
DROP TABLE IF EXISTS event_rule;

-- +migrate down
DROP TABLE IF EXISTS calendar_post;
DROP TABLE IF EXISTS calendar_event;
CREATE TABLE event_rule (
    kind       TEXT PRIMARY KEY CHECK (kind IN ('clan-games', 'cwl')),
    name       TEXT NOT NULL,
    starts_at  TEXT,
    ends_at    TEXT,
    source     TEXT
) STRICT;
INSERT INTO event_rule (kind, name) VALUES ('clan-games', 'Clan Games'), ('cwl', 'Clan War Leagues');
