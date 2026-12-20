-- Migration 004_close_day for cards.db
-- Generated: 2026-11-25
--
-- Purpose: the Hub decides a card's minimum is paid from payments made after the
-- statement closes (an earlier payment lowers the balance but does not satisfy
-- the next statement's minimum). The book has no statement dates, so the close
-- day is stored here. NULL means unknown, and the reader then assumes the legal
-- floor of 21 days before the due date, which never marks a cycle paid too early.

-- +migrate up

ALTER TABLE card ADD COLUMN close_day INTEGER CHECK (close_day BETWEEN 1 AND 28);  -- statement closing day-of-month

-- +migrate down

ALTER TABLE card DROP COLUMN close_day;
