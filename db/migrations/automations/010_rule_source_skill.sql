-- +migrate up
-- rule.source gains 'skill' (Claude suggested rules, written by the email skill). SQLite cannot
-- alter a CHECK, so the table is rebuilt with every row and id kept; nothing references it by FK.
CREATE TABLE rule_new (
    id            INTEGER PRIMARY KEY,
    lane          TEXT NOT NULL CHECK (lane IN ('gmail', 'finance-category')),
    rule_key      TEXT NOT NULL,
    state         TEXT NOT NULL CHECK (state IN ('proposed', 'confirmed', 'off', 'rejected')),
    rev           INTEGER NOT NULL DEFAULT 1,
    kind_of_rule  TEXT NOT NULL CHECK (kind_of_rule IN
        ('fixed_action', 'files_without_asking', 'instruction')),
    action        TEXT,
    target        TEXT,
    note          TEXT,
    op            TEXT,
    source        TEXT NOT NULL CHECK (source IN ('note', 'streak', 'approved_sender', 'payee_history', 'skill')),
    source_ref    TEXT NOT NULL,
    evidence_json TEXT,
    replaces      INTEGER,
    reason        TEXT,
    created_at    TEXT NOT NULL,
    decided_at    TEXT,
    updated_at    TEXT NOT NULL
) STRICT;
INSERT INTO rule_new (id, lane, rule_key, state, rev, kind_of_rule, action, target, note, op, source, source_ref, evidence_json, replaces, reason, created_at, decided_at, updated_at)
    SELECT id, lane, rule_key, state, rev, kind_of_rule, action, target, note, op, source, source_ref, evidence_json, replaces, reason, created_at, decided_at, updated_at FROM rule;
DROP TABLE rule;
ALTER TABLE rule_new RENAME TO rule;
CREATE UNIQUE INDEX ux_rule_confirmed ON rule(lane, rule_key, source)
    WHERE state = 'confirmed' AND source != 'note';
CREATE UNIQUE INDEX ux_rule_proposed ON rule(lane, rule_key, source)
    WHERE state = 'proposed' AND source != 'note';
CREATE INDEX idx_rule_ref ON rule(lane, source, source_ref);
CREATE INDEX idx_rule_state ON rule(state);

-- +migrate down
UPDATE gmail_note SET rule_id = NULL WHERE rule_id IN (SELECT id FROM rule WHERE source = 'skill');
UPDATE decision SET rule_id = NULL WHERE rule_id IN (SELECT id FROM rule WHERE source = 'skill');
UPDATE rule SET replaces = NULL WHERE replaces IN (SELECT id FROM rule WHERE source = 'skill');
DELETE FROM rule WHERE source = 'skill';
CREATE TABLE rule_new (
    id            INTEGER PRIMARY KEY,
    lane          TEXT NOT NULL CHECK (lane IN ('gmail', 'finance-category')),
    rule_key      TEXT NOT NULL,
    state         TEXT NOT NULL CHECK (state IN ('proposed', 'confirmed', 'off', 'rejected')),
    rev           INTEGER NOT NULL DEFAULT 1,
    kind_of_rule  TEXT NOT NULL CHECK (kind_of_rule IN
        ('fixed_action', 'files_without_asking', 'instruction')),
    action        TEXT,
    target        TEXT,
    note          TEXT,
    op            TEXT,
    source        TEXT NOT NULL CHECK (source IN ('note', 'streak', 'approved_sender', 'payee_history')),
    source_ref    TEXT NOT NULL,
    evidence_json TEXT,
    replaces      INTEGER,
    reason        TEXT,
    created_at    TEXT NOT NULL,
    decided_at    TEXT,
    updated_at    TEXT NOT NULL
) STRICT;
INSERT INTO rule_new (id, lane, rule_key, state, rev, kind_of_rule, action, target, note, op, source, source_ref, evidence_json, replaces, reason, created_at, decided_at, updated_at)
    SELECT id, lane, rule_key, state, rev, kind_of_rule, action, target, note, op, source, source_ref, evidence_json, replaces, reason, created_at, decided_at, updated_at FROM rule;
DROP TABLE rule;
ALTER TABLE rule_new RENAME TO rule;
CREATE UNIQUE INDEX ux_rule_confirmed ON rule(lane, rule_key, source)
    WHERE state = 'confirmed' AND source != 'note';
CREATE UNIQUE INDEX ux_rule_proposed ON rule(lane, rule_key, source)
    WHERE state = 'proposed' AND source != 'note';
CREATE INDEX idx_rule_ref ON rule(lane, source, source_ref);
CREATE INDEX idx_rule_state ON rule(state);
