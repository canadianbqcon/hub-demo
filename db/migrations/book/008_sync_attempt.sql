-- Migration 008_sync_attempt for book.db
--
-- Which try a bank pull was: 1 is a scheduled or Sync button pull, 2 to 4 are the retries the Hub
-- makes after the bank refuses one. finances/simplefin.py counts them to say whether retrying helps.

-- +migrate up

ALTER TABLE sync_run ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1;

-- +migrate down

ALTER TABLE sync_run DROP COLUMN attempt;
