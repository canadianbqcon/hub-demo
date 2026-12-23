-- +migrate up
-- A jam comes back every year under the same name, and UNIQUE(name) dropped the second one: its discounts never
-- applied. One row per name and start.
CREATE TABLE event_new (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    starts_at  TEXT NOT NULL,
    ends_at    TEXT NOT NULL,
    time_cut   REAL NOT NULL DEFAULT 0 CHECK (time_cut >= 0 AND time_cut <= 100),
    cost_cut   REAL NOT NULL DEFAULT 0 CHECK (cost_cut >= 0 AND cost_cut <= 100),
    resources  TEXT NOT NULL DEFAULT '[]',
    excludes   TEXT NOT NULL DEFAULT '[]',
    th_min     INTEGER NOT NULL DEFAULT 0,
    source     TEXT NOT NULL DEFAULT '',
    UNIQUE (name, starts_at)
) STRICT;
INSERT INTO event_new (id, name, starts_at, ends_at, time_cut, cost_cut, resources, excludes, th_min, source)
    SELECT id, name, starts_at, ends_at, time_cut, cost_cut, resources, excludes, th_min, source FROM event;
DROP TABLE event;
ALTER TABLE event_new RENAME TO event;
-- The blog reader refused "Sept", so every September post in the archive is missing: read it again from page 1
-- (posts already stored are skipped).
UPDATE patch_fetch SET backfill_page = 1 WHERE source = 'blog';

-- +migrate down
CREATE TABLE event_old (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    starts_at  TEXT NOT NULL,
    ends_at    TEXT NOT NULL,
    time_cut   REAL NOT NULL DEFAULT 0 CHECK (time_cut >= 0 AND time_cut <= 100),
    cost_cut   REAL NOT NULL DEFAULT 0 CHECK (cost_cut >= 0 AND cost_cut <= 100),
    resources  TEXT NOT NULL DEFAULT '[]',
    excludes   TEXT NOT NULL DEFAULT '[]',
    th_min     INTEGER NOT NULL DEFAULT 0,
    source     TEXT NOT NULL DEFAULT ''
) STRICT;
INSERT OR IGNORE INTO event_old (id, name, starts_at, ends_at, time_cut, cost_cut, resources, excludes, th_min, source)
    SELECT id, name, starts_at, ends_at, time_cut, cost_cut, resources, excludes, th_min, source FROM event ORDER BY starts_at;
DROP TABLE event;
ALTER TABLE event_old RENAME TO event;
