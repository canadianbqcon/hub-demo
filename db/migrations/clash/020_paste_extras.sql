-- +migrate up
-- Geared-up copies from the paste (2026-11-16, his yes to "store the geared-up copies"): the export marks a copy
-- with gear_up: 1 (his Mortar). Kept per building, not per level, so a geared copy finishing an upgrade stays counted.
CREATE TABLE geared (
    tag      TEXT NOT NULL REFERENCES account(tag) ON DELETE CASCADE,
    data_id  INTEGER NOT NULL,
    cnt      INTEGER NOT NULL CHECK (cnt > 0),
    PRIMARY KEY (tag, data_id)
) STRICT;

-- +migrate down
DROP TABLE geared;
