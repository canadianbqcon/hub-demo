-- +migrate up
-- A planned start (mark 2026-12-06-223241 #3, "set it to be started the moment i finish my last cwl attack"):
-- a queued item never starts before start_at (UTC ISO), even with its lane free. NULL = as soon as a lane frees.
ALTER TABLE queue_item ADD COLUMN start_at TEXT;

-- +migrate down
ALTER TABLE queue_item DROP COLUMN start_at;
