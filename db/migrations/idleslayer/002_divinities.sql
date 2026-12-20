-- +migrate up
-- Divinities: the DP bank, the base Divinity list (from idleslayer/divinities.json via seed.py --divinities),
-- what he owns and a DP history. Additive: the tree tables and their history are untouched.

ALTER TABLE state ADD COLUMN dp_banked INTEGER NOT NULL DEFAULT 0 CHECK (dp_banked >= 0);

CREATE TABLE IF NOT EXISTS divinity (
    id        TEXT PRIMARY KEY,
    name      TEXT NOT NULL,
    cost      INTEGER NOT NULL CHECK (cost >= 0),
    effect    TEXT NOT NULL DEFAULT '',
    tier      INTEGER CHECK (tier IS NULL OR tier BETWEEN 1 AND 6),  -- 6 = the Tier List's "Require extra consideration"
    tier_rank INTEGER CHECK (tier_rank IS NULL OR tier_rank >= 1),
    note      TEXT NOT NULL DEFAULT '',
    sprite    TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS div_owned (
    divinity_id TEXT PRIMARY KEY REFERENCES divinity(id),  -- no cascade: a reseed never drops ownership
    bought_at   TEXT NOT NULL,
    dp_cost     INTEGER NOT NULL CHECK (dp_cost >= 0)
) STRICT;

CREATE TABLE IF NOT EXISTS div_event (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    at          TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('dp_set', 'prestige', 'div_buy', 'div_undo', 'div_reset')),
    detail_json TEXT NOT NULL DEFAULT '{}'
) STRICT;

-- +migrate down
DROP TABLE IF EXISTS div_event;
DROP TABLE IF EXISTS div_owned;
DROP TABLE IF EXISTS divinity;
ALTER TABLE state DROP COLUMN dp_banked;
