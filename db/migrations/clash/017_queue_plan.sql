-- +migrate up
-- Vertical queue plan: instant = a Hammer or Book spent on the item (takes no time); goblin = runs on the Goblin Builder's own lane.
ALTER TABLE queue_item ADD COLUMN instant TEXT CHECK (instant IS NULL OR instant IN ('hammer','book'));
ALTER TABLE queue_item ADD COLUMN goblin INTEGER NOT NULL DEFAULT 0 CHECK (goblin IN (0,1));

-- +migrate down
ALTER TABLE queue_item DROP COLUMN goblin;
ALTER TABLE queue_item DROP COLUMN instant;
