-- +migrate up
-- idleslayer.db: Idle Slayer ascension tree, owned nodes and history for the /idleslayer Hub module.
-- Times are UTC ISO strings. node rows come from idleslayer/tree.json via seed.py; the other tables are his.

CREATE TABLE IF NOT EXISTS node (
    id            TEXT PRIMARY KEY,
    phase         TEXT NOT NULL CHECK (phase IN ('base', 'ua')),
    section       TEXT NOT NULL,
    name          TEXT NOT NULL,
    wiki_cost     REAL NOT NULL CHECK (wiki_cost >= 0),  -- REAL: late UA costs reach 1e23, past INTEGER
    cost_override INTEGER CHECK (cost_override IS NULL OR cost_override >= 0),
    effect        TEXT NOT NULL DEFAULT '',
    requires_raw  TEXT NOT NULL DEFAULT '',
    requires_json TEXT NOT NULL DEFAULT '[]',
    requires_all  INTEGER NOT NULL DEFAULT 1 CHECK (requires_all IN (0, 1)),
    requires_flag INTEGER NOT NULL DEFAULT 0 CHECK (requires_flag IN (0, 1)),
    reset         TEXT NOT NULL CHECK (reset IN ('ua', 'astral')),
    astral_locked INTEGER NOT NULL DEFAULT 0 CHECK (astral_locked IN (0, 1)),
    gate          TEXT,
    grade         TEXT NOT NULL CHECK (grade IN ('S', 'A', 'B', 'C', 'D')),
    why           TEXT NOT NULL DEFAULT '',
    grade_edited  INTEGER NOT NULL DEFAULT 0 CHECK (grade_edited IN (0, 1)),
    gx            REAL,
    gy            REAL,
    sprite        TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS state (
    id           INTEGER PRIMARY KEY CHECK (id = 1),
    sp_banked    INTEGER NOT NULL DEFAULT 0 CHECK (sp_banked >= 0),
    ascension_no INTEGER NOT NULL DEFAULT 0 CHECK (ascension_no >= 0),
    ua_no        INTEGER NOT NULL DEFAULT 0 CHECK (ua_no >= 0),
    gates_json   TEXT NOT NULL DEFAULT '[]',
    sp_as_of     TEXT
) STRICT;

INSERT OR IGNORE INTO state (id) VALUES (1);

CREATE TABLE IF NOT EXISTS owned (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id      TEXT NOT NULL REFERENCES node(id) ON DELETE CASCADE,
    ua_no        INTEGER NOT NULL CHECK (ua_no >= 0),
    bought_at    TEXT NOT NULL,
    ascension_no INTEGER CHECK (ascension_no IS NULL OR ascension_no >= 0),
    sp_cost      INTEGER CHECK (sp_cost IS NULL OR sp_cost >= 0),
    source       TEXT NOT NULL CHECK (source IN ('page', 'note-import')),
    UNIQUE (node_id, ua_no)
) STRICT;

CREATE TABLE IF NOT EXISTS event (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    at          TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('buy', 'unbuy', 'ascend', 'ultra', 'ultra_undo', 'sp_set', 'node_edit', 'gate_set', 'note_import')),
    detail_json TEXT NOT NULL DEFAULT '{}'
) STRICT;

-- +migrate down
DROP TABLE IF EXISTS event;
DROP TABLE IF EXISTS owned;
DROP TABLE IF EXISTS state;
DROP TABLE IF EXISTS node;
