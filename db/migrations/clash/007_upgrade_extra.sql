-- +migrate up
-- Goblin Builder / Goblin Researcher timers (mark 2026-11-11-043219 #4): the export flags them `extra: true`.
-- They run beside the permanent builders and lab, so they never fill a builder slot or a queue lane.
ALTER TABLE upgrade ADD COLUMN extra INTEGER NOT NULL DEFAULT 0 CHECK (extra IN (0, 1));

-- +migrate down
ALTER TABLE upgrade DROP COLUMN extra;
