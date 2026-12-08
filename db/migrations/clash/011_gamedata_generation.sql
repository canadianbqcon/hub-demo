-- +migrate up
-- Game data generations (spec 2026-11-13). The newest row is the current pointer; with no rows the bundled
-- clash/gamedata/ is current. path is a folder name beside it (gamedata.<version>). Rows are history and stay.
CREATE TABLE gamedata_generation (
    id            INTEGER PRIMARY KEY,
    version       TEXT NOT NULL,
    path          TEXT NOT NULL,
    activated_at  TEXT NOT NULL
) STRICT;

-- One row per package the tracker refused, so the Patch tab can show the last error.
CREATE TABLE gamedata_rejection (
    id           INTEGER PRIMARY KEY,
    version      TEXT NOT NULL,
    reason       TEXT NOT NULL,
    rejected_at  TEXT NOT NULL
) STRICT;

-- +migrate down
DROP TABLE IF EXISTS gamedata_rejection;
DROP TABLE IF EXISTS gamedata_generation;
