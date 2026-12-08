-- +migrate up
-- Queue lane pins (mark 2026-11-11-045146 #1): a dropped item stays on the builder row he dropped it on.
-- after_q: runs right after that queued item, on its lane. after_u: first on the lane that running upgrade frees.
-- pin_lane: first on that idle lane (idle lanes are alike, so an index shift there is harmless). All NULL: the lane that frees first.
ALTER TABLE queue_item ADD COLUMN after_q INTEGER;
ALTER TABLE queue_item ADD COLUMN after_u INTEGER;
ALTER TABLE queue_item ADD COLUMN pin_lane INTEGER CHECK (pin_lane IS NULL OR pin_lane >= 0);

-- +migrate down
ALTER TABLE queue_item DROP COLUMN pin_lane;
ALTER TABLE queue_item DROP COLUMN after_u;
ALTER TABLE queue_item DROP COLUMN after_q;
