-- +migrate up
-- Tab cap 5 -> 8 (his 2026-11-23 call). Only the seeded default moves; a cap set by hand stays.
UPDATE settings SET value = '8' WHERE key = 'cap' AND value = '5';

-- +migrate down
UPDATE settings SET value = '5' WHERE key = 'cap' AND value = '8';
