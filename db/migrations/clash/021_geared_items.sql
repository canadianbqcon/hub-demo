-- +migrate up
-- A geared-up copy is now its own item (2026-11-16, "geraed up buildings look different, and should be different
-- item"): the paste files it under gamedata.GEARED + its building's id, so the per-building count from 020 goes.
DROP TABLE geared;

-- +migrate down
CREATE TABLE geared (
    tag      TEXT NOT NULL REFERENCES account(tag) ON DELETE CASCADE,
    data_id  INTEGER NOT NULL,
    cnt      INTEGER NOT NULL CHECK (cnt > 0),
    PRIMARY KEY (tag, data_id)
) STRICT;
