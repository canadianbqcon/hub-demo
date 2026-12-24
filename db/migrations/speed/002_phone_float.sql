-- +migrate up
-- What his phone measured when its bottom bar floated (kind fault), and one row a day as proof the
-- recorder runs there (kind sample). Written by speed/phone_float.py, which keeps the newest 2,000 rows.
-- ts is UTC, YYYY-MM-DDTHH:MM:SSZ, set by the server. before and after are the numbers as JSON text. STRICT.
CREATE TABLE IF NOT EXISTS phone_float (
    id           INTEGER PRIMARY KEY,
    ts           TEXT NOT NULL,
    v            INTEGER NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('sample', 'fault')),
    event        TEXT NOT NULL,
    path         TEXT NOT NULL,
    framed       INTEGER NOT NULL,
    focus        TEXT NOT NULL DEFAULT '',
    ua           TEXT NOT NULL DEFAULT '',
    attempted    INTEGER NOT NULL DEFAULT 0,
    before       TEXT NOT NULL,
    after        TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS idx_phone_float_kind_ts ON phone_float(kind, ts);

-- +migrate down
DROP INDEX IF EXISTS idx_phone_float_kind_ts;
DROP TABLE IF EXISTS phone_float;
