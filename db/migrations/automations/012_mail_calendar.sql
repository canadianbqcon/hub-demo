-- +migrate up
-- One row per filed email the lane's calendar step has looked at (automations/mail_calendar.py),
-- so each email is read once and /email's Phase 5.55 knows the calendar half is done.
-- outcome: created | duplicate | none | skipped: <why>. One row per event found (an email can
-- carry two), or one `none` / `skipped` row when it carried nothing.
CREATE TABLE mail_calendar (
  id        INTEGER PRIMARY KEY,
  msg_id    TEXT NOT NULL,
  outcome   TEXT NOT NULL,
  title     TEXT,
  date      TEXT,
  event_id  TEXT,
  cost_usd  REAL NOT NULL DEFAULT 0,
  at        TEXT NOT NULL
);
CREATE INDEX mail_calendar_msg ON mail_calendar (msg_id);

-- +migrate down
DROP TABLE mail_calendar;
