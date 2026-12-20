-- +migrate up
-- pending: a Workbench answer checked at the click and kept 5 s behind its Undo toast, one row per
-- operation; at `until` the serving Hub writes it in one step (workbench/holds.py). Replaces the
-- replayed requests in `holds` (005), which Task 10 drops once empty.
-- pending_target: what a waiting operation reserves (set:, doc:, topic:, mark:), so one item never has
-- two waiting answers; inserted with its row and deleted when it settles.
-- pending_gen: one counter row, bumped in every transaction that changes the two tables above; gen is
-- random per database, so a restored or copied db reads as a new series.
-- Machine-local working state (host column; another machine's rows are never applied). Settled rows
-- are pruned after a day. Design: docs/specs/2026-12-07-workbench-drawer-design.md section 6.

CREATE TABLE IF NOT EXISTS pending (
    id       TEXT PRIMARY KEY,   -- the page's own id, 32 hex, so a retried push answers this row
    kind     TEXT NOT NULL CHECK (kind IN ('decide', 'fork', 'delete', 'topic', 'points', 'mark')),
    label    TEXT NOT NULL,      -- toast text, e.g. "send back"
    url      TEXT NOT NULL,      -- the write route the answer belongs to
    answer   TEXT NOT NULL,      -- JSON, the checked answer apply() writes
    meta     TEXT,               -- JSON the page keeps with it
    host     TEXT NOT NULL,      -- socket.gethostname() of the Hub that took the click
    until    INTEGER NOT NULL,   -- epoch ms: created + 5 s (a joined delete resets it)
    state    TEXT NOT NULL DEFAULT 'waiting'
             CHECK (state IN ('waiting', 'sent', 'refused', 'undone')),
    why      TEXT,               -- refusal reason
    created  INTEGER NOT NULL,   -- epoch ms
    settled  INTEGER             -- epoch ms, when it left waiting
) STRICT;

CREATE INDEX IF NOT EXISTS idx_pending_state ON pending(state, until);

CREATE TABLE IF NOT EXISTS pending_target (
    target TEXT PRIMARY KEY,
    op     TEXT NOT NULL REFERENCES pending(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS pending_gen (
    one  INTEGER PRIMARY KEY CHECK (one = 1),
    gen  TEXT NOT NULL,
    seq  INTEGER NOT NULL
) STRICT;

INSERT OR IGNORE INTO pending_gen (one, gen, seq) VALUES (1, lower(hex(randomblob(8))), 0);

-- +migrate down
DROP TABLE IF EXISTS pending_gen;
DROP TABLE IF EXISTS pending_target;
DROP INDEX IF EXISTS idx_pending_state;
DROP TABLE IF EXISTS pending;
