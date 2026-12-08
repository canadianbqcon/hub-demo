-- +migrate up
-- conductor.db -- gitignored (data/conductor.db), one per machine, PC only. Written by
-- the Hub conductor thread and the send-back hook. Timestamps are UTC,
-- YYYY-MM-DDTHH:MM:SSZ. STRICT.

CREATE TABLE IF NOT EXISTS items (
    id             INTEGER PRIMARY KEY,
    source         TEXT NOT NULL,
    key            TEXT NOT NULL UNIQUE,
    kind           TEXT NOT NULL,
    prompt         TEXT NOT NULL DEFAULT '',
    owner_session  TEXT,
    state          TEXT NOT NULL DEFAULT 'queued' CHECK (state IN
        ('queued', 'sending', 'delivered', 'uncertain', 'parked', 'cancelled', 'done')),
    tries          INTEGER NOT NULL DEFAULT 0,
    attempt_token  TEXT,
    reason         TEXT,
    pane_id        TEXT,
    created        TEXT NOT NULL,
    updated        TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_items_state ON items(state);

CREATE TABLE IF NOT EXISTS slots (
    tab_id               TEXT PRIMARY KEY,
    pane_id              TEXT,
    session              TEXT,
    item_key             TEXT,
    chain                TEXT,
    opened_by_conductor  INTEGER NOT NULL DEFAULT 1,
    since                TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS chains (
    name         TEXT PRIMARY KEY,
    tracker_path TEXT NOT NULL,
    slot_tab_id  TEXT,
    state        TEXT NOT NULL DEFAULT 'active'
) STRICT;

CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
) STRICT;

INSERT OR IGNORE INTO settings (key, value) VALUES ('enabled', '1');
INSERT OR IGNORE INTO settings (key, value) VALUES ('cap', '5');
INSERT OR IGNORE INTO settings (key, value) VALUES ('quota_stop', '80');

-- +migrate down
DROP TABLE IF EXISTS settings;
DROP TABLE IF EXISTS chains;
DROP TABLE IF EXISTS slots;
DROP INDEX IF EXISTS idx_items_state;
DROP TABLE IF EXISTS items;
