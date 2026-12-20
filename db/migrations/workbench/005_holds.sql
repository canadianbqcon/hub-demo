-- +migrate up
-- holds: a Workbench write held 5 s behind its Undo chip, kept by the server so leaving
-- the page (close, reload, Back, a link) can no longer lose, strand or double it.
-- workbench/holds.py pushes, undoes, lists and applies them; one runner thread in the
-- serving Hub sends each through the app's own routes when `until` passes.
-- Machine-local working state: merge-keys.json skips it. Settled rows are pruned after a day.
-- Design: docs/plans/2026-12-07-workbench-drawer-gates.md "Reframe (e)".

CREATE TABLE IF NOT EXISTS holds (
    id       TEXT PRIMARY KEY,   -- uuid4 hex
    label    TEXT NOT NULL,      -- chip text, e.g. "send back"
    steps    TEXT NOT NULL,      -- JSON [{url, body, key}], url one of holds.ROUTES
    until    INTEGER NOT NULL,   -- epoch ms, set by the server: created + 5 s
    state    TEXT NOT NULL DEFAULT 'pending'
             CHECK (state IN ('pending', 'sending', 'applied', 'refused', 'undone')),
    why      TEXT,               -- refusal reason
    answers  TEXT,               -- JSON [{status, body}], one per step sent
    meta     TEXT,               -- JSON the client keeps with it (drawer item, mark key and verdict)
    created  INTEGER NOT NULL,   -- epoch ms
    settled  INTEGER             -- epoch ms, when it left pending/sending
) STRICT;

CREATE INDEX IF NOT EXISTS idx_holds_state ON holds(state, created);

-- +migrate down
DROP INDEX IF EXISTS idx_holds_state;
DROP TABLE IF EXISTS holds;
