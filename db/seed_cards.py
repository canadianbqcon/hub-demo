#!/usr/bin/env python3
"""Seed/refresh card payment-due rows in data/cards.db.

Idempotent: INSERT OR REPLACE keyed on card name, so re-running updates due days
without duplicating rows. Run after `python data/migrate.py up cards`.

    python data/seed_cards.py

Add a card by appending to CARDS, or update a due day in place, then re-run.
"""

import pathlib
import sqlite3
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "dashboard"))
from vault_path import vault_root

DB = vault_root() / "data" / "cards.db"

PRAGMA_SCRIPT = """
PRAGMA journal_mode = WAL;
PRAGMA synchronous  = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
PRAGMA temp_store   = MEMORY;
"""

# Names must match the YNAB account name exactly (the merge in
# dashboard/hub/cards.py matches case-insensitively by name). Verified against
# the live YNAB accounts 2026-06-06 — note "Discover It Chrome", not "Discover Chrome".
#
# Balances are NOT seeded for cards: YNAB is the live source and the debt tab reads
# it directly. Everything here is the terms YNAB's API does not expose — due day,
# APR, promo window, credit limit — sourced from wiki/facts/financial-snapshot-2026.md.
# Re-run after any rate change, limit increase, or new promo.
# close_day is the statement closing day, read off the day each card's interest
# charge posts in the book (CFU 05-17/06-17/07-17, CSP 07-16/08-16/09-16/10-16,
# Discover 05-25 to 09-25). Citi has run at 0% since June, so its days come from
# its own statement email (2026-11-05: "statement ending on Nov 3", due Nov 28,
# minimum $41). A NULL close_day makes cards.py assume 21 days before the due date.
CARDS = [
    dict(name="Chase Freedom Unlimited", due_day=14, close_day=17, apr=26.24, credit_limit=10400),
    dict(name="Chase Sapphire Preferred", due_day=13, close_day=16, apr=27.49, credit_limit=12500),
    # 0% promo expires 2026-12-25 ("the December cliff"), then reverts to ~27%.
    dict(name="Discover It Chrome", due_day=22, close_day=25, apr=27.00,
         promo_apr=0.0, promo_end="2026-12-25"),
    # Maxed at its $2,000 limit; 0% for 21 months from the 2026-06-18 transfer.
    # min_payment: the Nov 3 statement's printed minimum, and every payment since
    # August was exactly $41; the 1%-or-$25 estimate would say $25.
    dict(name="CitiBank Diamond Preferred", due_day=28, close_day=3, apr=29.24, credit_limit=2000,
         promo_apr=0.0, promo_end="2028-03-18", min_payment=41.0),
    # My Chase Loan (taken 2026-06-15, $4,261 at 10.99%) was paid off early in
    # Oct-Nov 2026: the last interest charge was $1.36 on 10/16, none on 11/16, and the
    # 11/17 statement's minimum was $40 with no installment. The engine amortizes a
    # loan on its contract schedule only, so a paid-off loan must leave this list or
    # it swallows the parent card's purchases. A new loan goes back in as kind="loan"
    # with parent, balance (original principal), fixed_payment, term_months, start_date.
]

_COLS = ("due_day", "close_day", "kind", "apr", "promo_apr", "promo_end", "credit_limit",
         "min_payment", "fixed_payment", "term_months", "parent", "balance",
         "start_date")


def main():
    conn = sqlite3.connect(DB)
    conn.executescript(PRAGMA_SCRIPT)
    for card in CARDS:
        row = {c: card.get(c) for c in _COLS}
        row["kind"] = row["kind"] or "card"  # NOT NULL; explicit bind skips the DEFAULT
        row["name"] = card["name"]
        cols = ", ".join(("name",) + _COLS)
        ph = ", ".join(f":{c}" for c in ("name",) + _COLS)
        sets = ", ".join(f"{c} = excluded.{c}" for c in _COLS)
        conn.execute(
            f"INSERT INTO card ({cols}) VALUES ({ph}) "
            f"ON CONFLICT(name) DO UPDATE SET {sets}, updated = datetime('now')",
            row,
        )
    # Drop any row no longer in CARDS (e.g. a renamed card) so the table mirrors the list.
    placeholders = ",".join("?" for _ in CARDS)
    conn.execute(
        f"DELETE FROM card WHERE name NOT IN ({placeholders})",
        [c["name"] for c in CARDS],
    )
    conn.commit()
    rows = conn.execute(
        "SELECT name, due_day, kind, apr, promo_apr, promo_end FROM card ORDER BY kind, due_day"
    ).fetchall()
    conn.close()
    print(f"Seeded {len(rows)} card(s):")
    for name, due_day, kind, apr, promo_apr, promo_end in rows:
        rate = f"{promo_apr:.2f}% until {promo_end}" if promo_end else f"{apr:.2f}%"
        print(f"  {name} [{kind}]: due day {due_day}, {rate}")


if __name__ == "__main__":
    main()
