-- +migrate up
-- holds (005) is replaced by pending (006, amendment h of docs/specs/2026-12-07-workbench-drawer-design.md);
-- no code reads it since the swap. Dropped once it held no live hold (plan Task 10 Step 1): the live db
-- had 30 rows, all applied, none pending or sending, on 2026-12-10.

DROP INDEX IF EXISTS idx_holds_state;
DROP TABLE IF EXISTS holds;

-- +migrate down
CREATE TABLE IF NOT EXISTS holds (
    id       TEXT PRIMARY KEY,
    label    TEXT NOT NULL,
    steps    TEXT NOT NULL,
    until    INTEGER NOT NULL,
    state    TEXT NOT NULL DEFAULT 'pending'
             CHECK (state IN ('pending', 'sending', 'applied', 'refused', 'undone')),
    why      TEXT,
    answers  TEXT,
    meta     TEXT,
    created  INTEGER NOT NULL,
    settled  INTEGER
) STRICT;

CREATE INDEX IF NOT EXISTS idx_holds_state ON holds(state, created);
