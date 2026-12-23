-- +migrate up
-- speed.db -- gitignored (data/speed.db), one per machine, never synced. What the browser reported as
-- slow (speed/db.py) and which saves already ran (saves.py). Timestamps are UTC, YYYY-MM-DDTHH:MM:SSZ. STRICT.

-- One row per page, thing pressed and main cause. Open while closed_at is NULL.
CREATE TABLE IF NOT EXISTS entries (
    id           INTEGER PRIMARY KEY,
    kind         TEXT NOT NULL,
    page         TEXT NOT NULL,
    action       TEXT NOT NULL DEFAULT '',
    main         TEXT NOT NULL CHECK (main IN ('restart', 'server', 'network', 'browser', 'unknown')),
    count        INTEGER NOT NULL DEFAULT 0,
    first_at     TEXT NOT NULL,
    last_at      TEXT NOT NULL,
    closed_at    TEXT,
    cause        TEXT,
    fix          TEXT,
    reopened     INTEGER NOT NULL DEFAULT 0,
    UNIQUE (kind, page, action, main)
) STRICT;

-- The slowest and the last 20 timings behind an entry.
CREATE TABLE IF NOT EXISTS samples (
    id           INTEGER PRIMARY KEY,
    entry_id     INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    at           TEXT NOT NULL,
    device       TEXT NOT NULL,
    total_ms     REAL NOT NULL,
    restart_ms   REAL NOT NULL,
    server_ms    REAL NOT NULL,
    network_ms   REAL NOT NULL,
    browser_ms   REAL NOT NULL,
    unknown_ms   REAL NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_samples_entry ON samples(entry_id, id);

-- Every timing, fast ones included, as counts only.
CREATE TABLE IF NOT EXISTS daily (
    day          TEXT NOT NULL,
    kind         TEXT NOT NULL,
    device       TEXT NOT NULL,
    page         TEXT NOT NULL,
    n            INTEGER NOT NULL DEFAULT 0,
    slow         INTEGER NOT NULL DEFAULT 0,
    sum_ms       REAL NOT NULL DEFAULT 0,
    max_ms       REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (day, kind, device, page)
) STRICT;

-- Saves already run, by the id the browser gave them. done_at NULL: started, never seen to finish.
CREATE TABLE IF NOT EXISTS saves (
    id           TEXT PRIMARY KEY,
    started_at   TEXT NOT NULL,
    done_at      TEXT,
    status       INTEGER,
    content_type TEXT,
    waiting      TEXT,
    body         BLOB
) STRICT;

CREATE INDEX IF NOT EXISTS idx_saves_started ON saves(started_at);

-- +migrate down
DROP TABLE IF EXISTS saves;
DROP TABLE IF EXISTS daily;
DROP TABLE IF EXISTS samples;
DROP TABLE IF EXISTS entries;
