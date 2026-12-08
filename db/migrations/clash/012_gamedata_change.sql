-- +migrate up
-- What a new game data generation changed, one row per item level (spec 2026-11-13). Package rows are confirmed;
-- release-notes rows come from classified patch posts, carry no data_id or to_version, and are replaced by the
-- package row for the same name and level.
CREATE TABLE gamedata_change (
    id            INTEGER PRIMARY KEY,
    data_id       INTEGER,
    level         INTEGER NOT NULL,
    kind          TEXT NOT NULL CHECK (kind IN ('new_item', 'new_level', 'changed', 'retired')),
    name          TEXT NOT NULL,
    category      TEXT,
    old_json      TEXT,
    new_json      TEXT,
    from_version  TEXT NOT NULL,
    to_version    TEXT,
    source        TEXT NOT NULL CHECK (source IN ('package', 'release-notes')),
    confirmed     INTEGER NOT NULL CHECK (confirmed IN (0, 1)),
    created_at    TEXT NOT NULL
) STRICT;
CREATE INDEX gamedata_change_name_level ON gamedata_change (name, level);

-- The tracker's last run, one row: ok_at is the last run that reached the registry, error the last fetch failure.
CREATE TABLE gamedata_check (
    id        INTEGER PRIMARY KEY CHECK (id = 1),
    ok_at     TEXT,
    error     TEXT,
    error_at  TEXT
) STRICT;

-- +migrate down
DROP TABLE IF EXISTS gamedata_check;
DROP TABLE IF EXISTS gamedata_change;
