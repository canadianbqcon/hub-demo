-- +migrate up
-- Builder lock (2026-11-16, "start locking upgrades to a specific builder"): a running timer keeps the builder row it
-- was drawn on (slot), instead of rows being the timers sorted by finish. Lab and pet house have slot 0; a goblin
-- (extra) timer has none. Backfill: today's finish order, which is how the rows were drawn.
ALTER TABLE upgrade ADD COLUMN slot INTEGER CHECK (slot IS NULL OR slot >= 0);
UPDATE upgrade SET slot = r.k FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY tag, facility ORDER BY finishes_at, id) - 1 AS k
                                    FROM upgrade WHERE extra = 0) r WHERE upgrade.id = r.id;
-- A queue pin after a running timer becomes a pin to that timer's row, so it survives the timer finishing or a paste
-- deleting it (after_u used to dangle and the chain fell back to "the builder that frees first").
UPDATE queue_item SET pin_lane = (SELECT slot FROM upgrade u WHERE u.id = queue_item.after_u), after_u = NULL
 WHERE after_u IS NOT NULL AND (SELECT slot FROM upgrade u WHERE u.id = queue_item.after_u) IS NOT NULL;

-- +migrate down
ALTER TABLE upgrade DROP COLUMN slot;
