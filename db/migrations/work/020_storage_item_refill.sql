-- +migrate up
-- Where a bar lowboy item is refilled from.
--
-- The /jc/ map (reworked 2026-11-12 from Workbench set jc-map-rework, option A
-- "Fridge doors") shows every lowboy chip with the back shelf it is restocked
-- from, and lets Sam change it by hand. That link is one back-stock section
-- per item, so it is a nullable column, not a table. ON DELETE SET NULL: deleting
-- the back shelf leaves the lowboy item in place with its refill spot unset,
-- which the map shows in amber.

ALTER TABLE storage_item
  ADD COLUMN refill_section_id INTEGER REFERENCES storage_section(id) ON DELETE SET NULL;

-- +migrate down

ALTER TABLE storage_item DROP COLUMN refill_section_id;
