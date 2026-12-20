-- +migrate up
-- One row per order or shipping email the Haiku order reader has read (automations/mail_orders.py),
-- written by the Gmail lane's order step and by the daily orders-scan backup, so each email is read
-- once. outcome: created | updated | linked | none | skipped: <why>. An API, Gmail or parse error
-- writes no row, so the email is retried on the next pass.
CREATE TABLE mail_orders (
  msg_id    TEXT PRIMARY KEY,
  outcome   TEXT NOT NULL,
  order_id  INTEGER,
  cost_usd  REAL NOT NULL DEFAULT 0,
  at        TEXT NOT NULL
);

-- +migrate down
DROP TABLE mail_orders;
