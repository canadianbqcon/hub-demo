-- +migrate up
-- Recurring helper (mark 2026-11-11-043645 #1): the helper goes back on this upgrade each time it is ready.
-- The upgrade row is deleted when it finishes, which clears this and ends the recurrence by itself.
ALTER TABLE helper ADD COLUMN recur_upgrade_id INTEGER REFERENCES upgrade(id) ON DELETE SET NULL;

-- +migrate down
ALTER TABLE helper DROP COLUMN recur_upgrade_id;
