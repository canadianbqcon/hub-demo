-- +migrate up
-- One row per HTTP request the leaks fetch makes, per source lane (reddit, arctic), so the real rate limits are
-- measured from live runs instead of guessed (2026-11-26, "find a way to figure out what the limit is ... use both").
-- rate holds the response's x-ratelimit-* and retry-after headers as JSON, '{}' when the server sent none.
CREATE TABLE leak_fetch_log (
    at      TEXT NOT NULL,
    lane    TEXT NOT NULL CHECK (lane IN ('reddit', 'arctic')),
    url     TEXT NOT NULL,
    status  INTEGER,
    rate    TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE INDEX leak_fetch_log_at ON leak_fetch_log (at);

-- +migrate down
DROP TABLE IF EXISTS leak_fetch_log;
