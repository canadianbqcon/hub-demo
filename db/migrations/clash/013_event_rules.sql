-- +migrate up
-- Recurring schedules whose dates the game does not publish in any source we read (Clan Games, CWL).
-- starts_at and ends_at stay NULL until a named source is entered in `source`; never guessed.
CREATE TABLE event_rule (
    kind       TEXT PRIMARY KEY CHECK (kind IN ('clan-games', 'cwl')),
    name       TEXT NOT NULL,
    starts_at  TEXT,
    ends_at    TEXT,
    source     TEXT
) STRICT;
INSERT INTO event_rule (kind, name) VALUES ('clan-games', 'Clan Games'), ('cwl', 'Clan War Leagues');

-- +migrate down
DROP TABLE IF EXISTS event_rule;
