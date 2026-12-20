-- vault-code/db/migrations/earnings/009_ui_claim_stopped.sql
-- Record the day he stopped certifying, so the forecast stops paying.
--
-- The claim only ended on its money ceiling or the benefit year, so when Sam
-- stopped claiming in November 2026 (last payment for the week ending 11/01) the
-- Hub kept forecasting the 9 unspent days into his December paychecks.
-- stopped_on is the first benefit week (Sunday week_end) he did not certify;
-- NULL means still claiming. Unspent days stay on the claim until the benefit year
-- ends, so restarting is clearing this back to NULL.

-- +migrate up
ALTER TABLE earnings_ui_claim ADD COLUMN stopped_on TEXT;
UPDATE earnings_ui_claim SET stopped_on = '2026-11-08' WHERE source = 'nys-unemployment';

-- +migrate down
ALTER TABLE earnings_ui_claim DROP COLUMN stopped_on;
