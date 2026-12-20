-- Migration 006_investment_type for book.db
-- Generated: 2026-11-24
--
-- Lets account.type hold 'investment' so a brokerage or IRA (the Fidelity Roth)
-- can be linked from SimpleFIN. finances/plan.py step 5 reads type ==
-- 'investment'; step 4 finds the Roth by a name containing "Roth".
--
-- SQLite cannot alter a CHECK in place, so the table is rebuilt. payee, txn and
-- account_refresh reference account(id); foreign_keys goes OFF for the rebuild
-- (executescript runs in autocommit, so the PRAGMA takes effect) and their FK
-- text keeps pointing at "account", which the renamed table becomes.

-- +migrate up

PRAGMA foreign_keys = OFF;

CREATE TABLE account_new (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL UNIQUE,
    type          TEXT NOT NULL CHECK (type IN ('checking', 'credit', 'savings', 'investment')),
    simplefin_id  TEXT UNIQUE,
    ynab_id       TEXT UNIQUE,
    balance_sign  INTEGER NOT NULL DEFAULT 1 CHECK (balance_sign IN (1, -1)),
    balance_cents INTEGER,
    balance_at    TEXT,
    closed        INTEGER NOT NULL DEFAULT 0,
    sync_from     TEXT,
    sign_calibrated INTEGER NOT NULL DEFAULT 0 CHECK (sign_calibrated IN (0, 1))
) STRICT;

INSERT INTO account_new SELECT id, name, type, simplefin_id, ynab_id, balance_sign,
    balance_cents, balance_at, closed, sync_from, sign_calibrated FROM account;
DROP TABLE account;
ALTER TABLE account_new RENAME TO account;

PRAGMA foreign_keys = ON;

-- +migrate down
-- Fails on the CHECK if an investment account exists; remove it first.

PRAGMA foreign_keys = OFF;

CREATE TABLE account_old (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL UNIQUE,
    type          TEXT NOT NULL CHECK (type IN ('checking', 'credit', 'savings')),
    simplefin_id  TEXT UNIQUE,
    ynab_id       TEXT UNIQUE,
    balance_sign  INTEGER NOT NULL DEFAULT 1 CHECK (balance_sign IN (1, -1)),
    balance_cents INTEGER,
    balance_at    TEXT,
    closed        INTEGER NOT NULL DEFAULT 0,
    sync_from     TEXT,
    sign_calibrated INTEGER NOT NULL DEFAULT 0 CHECK (sign_calibrated IN (0, 1))
) STRICT;

INSERT INTO account_old SELECT id, name, type, simplefin_id, ynab_id, balance_sign,
    balance_cents, balance_at, closed, sync_from, sign_calibrated FROM account;
DROP TABLE account;
ALTER TABLE account_old RENAME TO account;

PRAGMA foreign_keys = ON;
