-- +migrate up
-- When a message lost its Inbox label (UTC ISO seconds), set by mail/db.mark_left;
-- the Brief sweeps stamped mail. Rows that left before this stay NULL.
ALTER TABLE message ADD COLUMN left_inbox_at TEXT;
CREATE INDEX IF NOT EXISTS idx_message_left_inbox ON message(left_inbox_at) WHERE left_inbox_at IS NOT NULL;

-- +migrate down
DROP INDEX IF EXISTS idx_message_left_inbox;
ALTER TABLE message DROP COLUMN left_inbox_at;
