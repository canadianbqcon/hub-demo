-- +migrate up
-- Game-file generations (clash/cdn.py, spec 2026-11-16 TH19 coverage) tag their change rows source 'cdn'.
-- SQLite cannot alter a CHECK, so the table is rebuilt with rows and index kept.
CREATE TABLE gamedata_change_new (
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
    source        TEXT NOT NULL CHECK (source IN ('package', 'release-notes', 'cdn')),
    confirmed     INTEGER NOT NULL CHECK (confirmed IN (0, 1)),
    created_at    TEXT NOT NULL
) STRICT;
INSERT INTO gamedata_change_new SELECT * FROM gamedata_change;
DROP TABLE gamedata_change;
ALTER TABLE gamedata_change_new RENAME TO gamedata_change;
CREATE INDEX gamedata_change_name_level ON gamedata_change (name, level);

-- +migrate down
DELETE FROM gamedata_change WHERE source = 'cdn';
CREATE TABLE gamedata_change_old (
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
INSERT INTO gamedata_change_old SELECT * FROM gamedata_change;
DROP TABLE gamedata_change;
ALTER TABLE gamedata_change_old RENAME TO gamedata_change;
CREATE INDEX gamedata_change_name_level ON gamedata_change (name, level);
