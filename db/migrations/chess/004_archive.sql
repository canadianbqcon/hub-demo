-- +migrate up
-- archive: when each chess.com monthly archive was last fetched (spec Pipeline 1). A month is done once
-- fetched on or after the first day of the month after next; before this table, a month with any stored
-- game was never fetched again once it left the current/previous window, so a missed run lost its tail.
-- Seeded from game.pulled_at, the time each stored month was last written.

CREATE TABLE IF NOT EXISTS archive (
    month       TEXT PRIMARY KEY,          -- 'YYYY/MM', as game.archive
    fetched_at  TEXT NOT NULL              -- UTC '%Y-%m-%dT%H:%M:%SZ', taken before the request
) STRICT;

INSERT OR IGNORE INTO archive (month, fetched_at)
    SELECT archive, max(pulled_at) FROM game GROUP BY archive;

-- +migrate down
DROP TABLE IF EXISTS archive;
