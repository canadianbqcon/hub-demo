-- +migrate up
-- A potion or snack runs on the facility for its hour, not on the timers it touched: speedup rows cascade away when
-- their build finishes, so a build started later in the hour lost the leftover boost. One row per use; the Boosts
-- card draws its runtime clock from it and a new timer inherits what is left (db.live_boosts).
CREATE TABLE IF NOT EXISTS boost_window (
    tag        TEXT NOT NULL REFERENCES account(tag) ON DELETE CASCADE,
    facility   TEXT NOT NULL,
    kind       TEXT NOT NULL,
    extra      INTEGER NOT NULL CHECK (extra > 0),
    starts_at  TEXT NOT NULL,
    until      TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS boost_window_fac ON boost_window(tag, facility, until);

-- +migrate down
DROP TABLE IF EXISTS boost_window;
