-- +migrate up
-- What a payment deadline is owed on, so book-sync can mark its event paid when the card's
-- payments since the statement email cover it (automations/mail_calendar.mark_paid).
-- last4: the card; amount_cents: the amount due; received: the email's date (payments count
-- from then); paid_cents: payments seen so far (NULL = never checked); paid_at: when marked paid.
ALTER TABLE mail_calendar ADD COLUMN last4 TEXT;
ALTER TABLE mail_calendar ADD COLUMN amount_cents INTEGER;
ALTER TABLE mail_calendar ADD COLUMN received TEXT;
ALTER TABLE mail_calendar ADD COLUMN paid_cents INTEGER;
ALTER TABLE mail_calendar ADD COLUMN paid_at TEXT;

-- +migrate down
ALTER TABLE mail_calendar DROP COLUMN paid_at;
ALTER TABLE mail_calendar DROP COLUMN paid_cents;
ALTER TABLE mail_calendar DROP COLUMN received;
ALTER TABLE mail_calendar DROP COLUMN amount_cents;
ALTER TABLE mail_calendar DROP COLUMN last4;
