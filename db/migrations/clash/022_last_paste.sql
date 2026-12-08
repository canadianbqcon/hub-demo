-- +migrate up
-- The last JSON export he pasted per account, kept whole (2026-11-17, "log the last json paste per account"), so a
-- field the parser misses can be read back later. Only an applied paste lands here; a rejected one changes nothing.
ALTER TABLE account ADD COLUMN last_paste TEXT;

-- +migrate down
ALTER TABLE account DROP COLUMN last_paste;
