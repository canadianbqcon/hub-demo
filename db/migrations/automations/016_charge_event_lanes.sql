-- +migrate up
-- decision.lane gains 'finance-event', 'finance-place' and 'finance-payee' (a charge's calendar
-- event, its place, and a clean shop name; automations/api.py finance_apply). SQLite cannot alter
-- a CHECK, so the table is rebuilt with every row and id kept; nothing references it by FK.
-- One transaction, so a failure leaves the old table.
BEGIN;
CREATE TABLE decision_new (
    id           INTEGER PRIMARY KEY,
    lane         TEXT NOT NULL CHECK (lane IN ('gmail', 'finance-category', 'finance-memo', 'voice-memo',
        'finance-event', 'finance-place', 'finance-payee')),
    ref          TEXT NOT NULL,
    item_id      INTEGER,
    rule_key     TEXT,
    made_at      TEXT NOT NULL,
    made_by      TEXT NOT NULL CHECK (made_by IN ('auto', 'sam')),
    action       TEXT NOT NULL,
    changed_json TEXT NOT NULL,
    state        TEXT NOT NULL CHECK (state IN
        ('pending', 'applied', 'failed', 'unknown', 'undone', 'fixed')),
    undo         TEXT NOT NULL CHECK (undo IN ('reversible', 'expires', 'none')),
    reason       TEXT,
    fixed_by     INTEGER,
    fix_key      TEXT UNIQUE,
    rule_id      INTEGER,
    rule_rev     INTEGER
) STRICT;
INSERT INTO decision_new (id, lane, ref, item_id, rule_key, made_at, made_by, action, changed_json, state, undo, reason, fixed_by, fix_key, rule_id, rule_rev)
    SELECT id, lane, ref, item_id, rule_key, made_at, made_by, action, changed_json, state, undo, reason, fixed_by, fix_key, rule_id, rule_rev FROM decision;
DROP TABLE decision;
ALTER TABLE decision_new RENAME TO decision;
CREATE INDEX idx_decision_made ON decision(made_at);
CREATE INDEX idx_decision_state ON decision(state);
COMMIT;

-- +migrate down
BEGIN;
DELETE FROM decision WHERE lane IN ('finance-event', 'finance-place', 'finance-payee');
CREATE TABLE decision_old (
    id           INTEGER PRIMARY KEY,
    lane         TEXT NOT NULL CHECK (lane IN ('gmail', 'finance-category', 'finance-memo', 'voice-memo')),
    ref          TEXT NOT NULL,
    item_id      INTEGER,
    rule_key     TEXT,
    made_at      TEXT NOT NULL,
    made_by      TEXT NOT NULL CHECK (made_by IN ('auto', 'sam')),
    action       TEXT NOT NULL,
    changed_json TEXT NOT NULL,
    state        TEXT NOT NULL CHECK (state IN
        ('pending', 'applied', 'failed', 'unknown', 'undone', 'fixed')),
    undo         TEXT NOT NULL CHECK (undo IN ('reversible', 'expires', 'none')),
    reason       TEXT,
    fixed_by     INTEGER,
    fix_key      TEXT UNIQUE,
    rule_id      INTEGER,
    rule_rev     INTEGER
) STRICT;
INSERT INTO decision_old (id, lane, ref, item_id, rule_key, made_at, made_by, action, changed_json, state, undo, reason, fixed_by, fix_key, rule_id, rule_rev)
    SELECT id, lane, ref, item_id, rule_key, made_at, made_by, action, changed_json, state, undo, reason, fixed_by, fix_key, rule_id, rule_rev FROM decision;
DROP TABLE decision;
ALTER TABLE decision_old RENAME TO decision;
CREATE INDEX idx_decision_made ON decision(made_at);
CREATE INDEX idx_decision_state ON decision(state);
COMMIT;
