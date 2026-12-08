-- +migrate up
-- decisions.kind gains 'interview' and 'topic' (Workbench interview item).
-- SQLite cannot alter a CHECK, so the table is rebuilt: same pattern as
-- 002_mark_kind.sql, with 003's origin_host column kept. Own transaction:
-- db/migrate.py runs executescript() non-atomically, so a failure after the
-- DROP TABLE would otherwise leave the append-only ledger half rebuilt.

BEGIN IMMEDIATE;

DROP TRIGGER IF EXISTS decisions_no_delete;
DROP TRIGGER IF EXISTS decisions_no_update;

CREATE TABLE decisions_new (
    id          TEXT PRIMARY KEY,   -- uuid4, so rows merge across machines by key
    seq         INTEGER NOT NULL,   -- 1.. per build_slug, server-assigned
    build_slug  TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('spec', 'design', 'plan', 'mark', 'interview', 'topic')),
    doc_path    TEXT,               -- NULL for not_applicable/abandoned and mark rows
    doc_sha256  TEXT,               -- file hash, or option-folder manifest hash
    verdict     TEXT NOT NULL CHECK (verdict IN ('approved', 'sent_back', 'not_applicable', 'abandoned')),
    choice      TEXT,               -- picked option letter (design), or the mark number (mark)
    comment     TEXT,               -- required by the API layer for sent_back
    snapshot    TEXT,               -- approved text, option-folder manifest JSON, or mark entry JSON
    decided_at  TEXT NOT NULL DEFAULT (datetime('now')),
    origin_host TEXT                -- machine whose Hub took the click (003)
) STRICT;

INSERT INTO decisions_new (id, seq, build_slug, kind, doc_path, doc_sha256,
                           verdict, choice, comment, snapshot, decided_at, origin_host)
    SELECT id, seq, build_slug, kind, doc_path, doc_sha256,
           verdict, choice, comment, snapshot, decided_at, origin_host
    FROM decisions ORDER BY rowid;

DROP TABLE decisions;
ALTER TABLE decisions_new RENAME TO decisions;

CREATE INDEX IF NOT EXISTS idx_decisions_build ON decisions(build_slug, kind, seq DESC);

-- Append-only: no row is ever changed or removed once written.
CREATE TRIGGER IF NOT EXISTS decisions_no_update
BEFORE UPDATE ON decisions
BEGIN
    SELECT RAISE(ABORT, 'decisions is append-only: no UPDATE');
END;

CREATE TRIGGER IF NOT EXISTS decisions_no_delete
BEFORE DELETE ON decisions
BEGIN
    SELECT RAISE(ABORT, 'decisions is append-only: no DELETE');
END;

COMMIT;

-- +migrate down
-- Never run: the same rebuild without the new kinds fails once an interview or
-- topic row exists, and the ledger is append-only.
