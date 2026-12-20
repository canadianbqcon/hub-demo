-- +migrate up
-- win_model: one row per calibrate run (spec Pipeline 3). The newest row is the active win% model;
-- k (the lichess curve fitted to his games) is always stored because the board uses it for games outside the db.

CREATE TABLE IF NOT EXISTS win_model (
    id         INTEGER PRIMARY KEY,
    fitted_at  TEXT NOT NULL,
    active     TEXT NOT NULL,                 -- 'v0', 'lichess-fit' or 'maia3-5m+<offset>'
    k          REAL NOT NULL,                 -- fitted lichess curve constant
    params     TEXT NOT NULL DEFAULT '{}',    -- JSON: the active model's parameters
    brier      TEXT NOT NULL DEFAULT '{}',    -- JSON: held-out Brier per candidate, and the split sizes
    note       TEXT NOT NULL DEFAULT ''       -- skipped candidates and why
) STRICT;

-- +migrate down
DROP TABLE IF EXISTS win_model;
