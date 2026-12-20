-- +migrate up
-- An entry can stand without a sorter row (item_id NULL), one entry per email (msg_id UNIQUE), and
-- left_at records that the mail copy saw it leave the Inbox. Rebuilt with every row and id kept;
-- nothing references brief_entry by FK. One transaction, so a duplicate msg_id leaves the old table.
BEGIN;
CREATE TABLE brief_entry_new (
  id INTEGER PRIMARY KEY, item_id INTEGER UNIQUE, msg_id TEXT NOT NULL UNIQUE,
  sender TEXT, domain TEXT, subject TEXT, received_at TEXT,
  state TEXT NOT NULL CHECK (state IN ('captured','ready','purged')),
  body TEXT, links_json TEXT,
  title TEXT, points_json TEXT, picked_json TEXT,
  source TEXT CHECK (source IN ('model','fallback')),
  tries INTEGER NOT NULL DEFAULT 0, cost_usd REAL,
  created_at TEXT NOT NULL, deleted_at TEXT,
  left_at TEXT) STRICT;
INSERT INTO brief_entry_new (id, item_id, msg_id, sender, domain, subject, received_at, state, body, links_json, title, points_json, picked_json, source, tries, cost_usd, created_at, deleted_at)
  SELECT id, item_id, msg_id, sender, domain, subject, received_at, state, body, links_json, title, points_json, picked_json, source, tries, cost_usd, created_at, deleted_at FROM brief_entry;
DROP TABLE brief_entry;
ALTER TABLE brief_entry_new RENAME TO brief_entry;
CREATE INDEX idx_brief_entry_list ON brief_entry(state, deleted_at, received_at);
COMMIT;

-- +migrate down
-- Refuses (CHECK fails) while any entry has no sorter row.
BEGIN;
CREATE TEMP TABLE brief_down_guard (n INTEGER CHECK (n = 0));
INSERT INTO brief_down_guard SELECT COUNT(*) FROM brief_entry WHERE item_id IS NULL;
DROP TABLE brief_down_guard;
CREATE TABLE brief_entry_new (
  id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL UNIQUE, msg_id TEXT NOT NULL,
  sender TEXT, domain TEXT, subject TEXT, received_at TEXT,
  state TEXT NOT NULL CHECK (state IN ('captured','ready','purged')),
  body TEXT, links_json TEXT,
  title TEXT, points_json TEXT, picked_json TEXT,
  source TEXT CHECK (source IN ('model','fallback')),
  tries INTEGER NOT NULL DEFAULT 0, cost_usd REAL,
  created_at TEXT NOT NULL, deleted_at TEXT) STRICT;
INSERT INTO brief_entry_new (id, item_id, msg_id, sender, domain, subject, received_at, state, body, links_json, title, points_json, picked_json, source, tries, cost_usd, created_at, deleted_at)
  SELECT id, item_id, msg_id, sender, domain, subject, received_at, state, body, links_json, title, points_json, picked_json, source, tries, cost_usd, created_at, deleted_at FROM brief_entry;
DROP TABLE brief_entry;
ALTER TABLE brief_entry_new RENAME TO brief_entry;
CREATE INDEX idx_brief_entry_list ON brief_entry(state, deleted_at, received_at);
COMMIT;
