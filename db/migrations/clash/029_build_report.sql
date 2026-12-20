-- +migrate up
-- The stat changes each game build's datamine report lists (Patch tab "In the game data"). kept = rows stored, so 0
-- reads as "no stat changes", never "not read". prev = the report listed just before it. Refetchable from the repo.
CREATE TABLE build_report (
    fp TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    prev TEXT,
    read_at TEXT NOT NULL,
    kept INTEGER NOT NULL
) STRICT;

CREATE TABLE build_change (
    fp TEXT NOT NULL REFERENCES build_report(fp) ON DELETE CASCADE,
    pos INTEGER NOT NULL,
    section TEXT NOT NULL,
    unit TEXT NOT NULL,
    levels TEXT NOT NULL,
    field TEXT NOT NULL,
    old TEXT,
    new TEXT,
    PRIMARY KEY (fp, pos)
) STRICT;

-- +migrate down
DROP TABLE build_change;
DROP TABLE build_report;
