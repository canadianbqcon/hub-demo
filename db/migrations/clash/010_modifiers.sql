-- +migrate up
-- Time and cost discounts (spec 2026-11-13). Gold Pass is per village and facility; events are global.
-- tier is the Gold Pass time cut in percent (NULL = 0). Event cuts are percents; resources and excludes are JSON lists.
CREATE TABLE modifier (
    tag       TEXT NOT NULL REFERENCES account(tag) ON DELETE CASCADE,
    facility  TEXT NOT NULL CHECK (facility IN ('builder', 'lab', 'pet_house')),
    tier      REAL CHECK (tier IS NULL OR (tier >= 0 AND tier <= 100)),
    PRIMARY KEY (tag, facility)
) STRICT;

CREATE TABLE event (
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

-- +migrate down
DROP TABLE IF EXISTS event;
DROP TABLE IF EXISTS modifier;
