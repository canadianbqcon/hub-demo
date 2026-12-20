"""Read helper for data/cards.db — per-card payment-due metadata.

YNAB's API does not expose payment due dates (dashboard/ynab.py::fetch_credit_cards
returns due="" for every card). This module holds the manually-curated due days and
merges them over the live YNAB fetch so the Hub home shows "due jun 14" style
strings. Stored value is a recurring day-of-month; enrich() computes the next
occurrence relative to today.

Read-only from the app's perspective — rows are managed by data/seed_cards.py.
"""

import sqlite3
import sys
from datetime import date, timedelta
from pathlib import Path

if str(Path(__file__).resolve().parent.parent) not in sys.path:
    sys.path.insert(
        0, str(Path(__file__).resolve().parent.parent)
    )  # dashboard/, for vault_path
from finances import debt
from vault_path import vault_root

_DB = vault_root() / "data" / "cards.db"

_PRAGMA = """
PRAGMA journal_mode = WAL;
PRAGMA synchronous  = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
PRAGMA temp_store   = MEMORY;
"""


def _connect():
    conn = sqlite3.connect(_DB)
    conn.executescript(_PRAGMA)
    conn.row_factory = sqlite3.Row
    return conn


def _rows() -> dict[str, dict]:
    """Return {lowercased card name: row}. Empty if the DB is missing."""
    if not _DB.exists():
        return {}
    conn = _connect()
    try:
        rows = conn.execute("SELECT * FROM card").fetchall()
    finally:
        conn.close()
    return {r["name"].lower(): dict(r) for r in rows}


# CARD Act floor: a statement closes at least 21 days before its due date. Used
# when cards.db has no close_day, so a cycle is never marked paid too early.
CLOSE_GAP_FLOOR = 21


def _shift_month(d: date, n: int) -> date:
    m = d.month - 1 + n
    return d.replace(year=d.year + m // 12, month=m % 12 + 1)  # days capped at 28


def _close_before(due: date, close_day: int | None) -> date:
    """Statement closing date of the cycle whose payment is due on `due`."""
    if not close_day:
        return due - timedelta(days=CLOSE_GAP_FLOOR)
    close = due.replace(day=close_day)
    return close if close < due else _shift_month(close, -1)


def next_due(row: dict, owed: float, payments: list[dict], today: date) -> tuple[date, float]:
    """(next due date still owed, amount paid toward the current one).

    The current due date counts as met once payments posted after its statement
    closed reach the estimated minimum (finances.debt.minimum_due, the figure the
    Finances page shows); the next due date is then a month later. A payment
    before the close lowers the balance but does not meet that statement's
    minimum. A card owing nothing has no minimum, so it rolls too.
    ponytail: the minimum is estimated from today's balance plus those payments,
    not the statement's printed figure, which the book does not carry. Set
    min_payment in cards.db for a card where the estimate runs low.
    """
    due = _next_occurrence(today, row["due_day"])
    close = _close_before(due, row.get("close_day"))
    name = row["name"].lower()
    paid = round(sum(
        p["amount"] for p in payments
        if p["card"].lower() == name and p["kind"] != "credit"  # refunds are not payments
        and close < date.fromisoformat(p["date"]) <= today
    ), 2)
    acct = debt.Account(row["name"], owed + paid, apr=row.get("apr") or 0.0,
                        promo_apr=row.get("promo_apr"), promo_end=row.get("promo_end"),
                        min_payment=row.get("min_payment"))
    need = debt.minimum_due(acct, acct.balance, acct.balance * debt.monthly_rate(acct, today))
    if paid >= need - 0.005:
        return _shift_month(due, 1), paid
    return due, paid


def _owed(card: dict) -> float | None:
    """Amount owed from a book card dict ('amt' is unsigned, 'status' carries the sign)."""
    try:
        amt = float(str(card["amt"]).lstrip("$").replace(",", ""))
    except (KeyError, ValueError):
        return None
    return amt if card.get("status") == "due" else -amt



def _next_occurrence(today: date, day: int) -> date:
    """Next calendar date landing on `day`-of-month, today included.

    due_day is capped at 28 in the schema, so every month has the day — no
    month-length clamping needed.
    """
    if today.day <= day:
        return today.replace(day=day)
    # roll to next month
    year = today.year + (1 if today.month == 12 else 0)
    month = 1 if today.month == 12 else today.month + 1
    return date(year, month, day)


def enrich(cards: list[dict], today: date | None = None,
           payments: list[dict] | None = None) -> list[dict]:
    """Fill each card's `due` string from the stored due day (matched by name).

    Mutates and returns the list. Cards with no stored due day are left untouched
    (their `due` stays whatever the caller set — "" for live YNAB cards). The
    caller's `status` is preserved; this only sets the human-facing due string.
    `payments` (book.fetch_card_payments rows) lets a met minimum roll the card
    to its next due date; `min_paid` then says how much covered it.
    """
    rows = _rows()
    if not rows:
        return cards
    today = today or date.today()
    for c in cards:
        row = rows.get(str(c.get("name", "")).lower())
        if row is None:
            continue
        if row.get("last4"):
            c["last4"] = row["last4"]
        day = row["due_day"]
        owed = _owed(c)
        if owed is None:
            nxt = _next_occurrence(today, day)
        else:
            nxt, paid = next_due(row, owed, payments or [], today)
            if nxt != _next_occurrence(today, day):
                c["min_paid"] = paid
        c["due"] = f"due {nxt.strftime('%b').lower()} {day}"
        c["due_date"] = nxt.isoformat()
        c["due_in_days"] = (nxt - today).days
    return cards
