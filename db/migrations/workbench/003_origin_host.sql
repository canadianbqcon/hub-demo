-- +migrate up
-- decisions.origin_host: the machine (socket.gethostname()) whose Hub took the click.
-- The conductor routes only rows from its own machine; NULL (rows before this
-- migration) counts as foreign. ADD COLUMN leaves the append-only triggers alone.

ALTER TABLE decisions ADD COLUMN origin_host TEXT;

-- +migrate down
-- Never run: the ledger is append-only and DROP COLUMN would lose the origin.
