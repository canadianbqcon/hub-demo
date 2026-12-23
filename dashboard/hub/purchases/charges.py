"""Match each order to the book charge that paid for it, and any refund of it.

Read only against data/book.db: the file is checked to exist and then opened
with mode=ro, so a missing book is never created and nothing is ever written.

Rule (spec 2026-11-27 Design 6): an outflow with deleted = 0, no transfer
account, amount_cents == -round(total * 100), dated 3 days before to 30 days
after ordered_on. Posted rows are tried first; a pending hold only counts when
no posted row matches. A uid pinned to another order is never a candidate.
One hit that no other order also hits is `auto`; several, or one shared, is
`possible`. orders.charge_uid overrides the rule: a uid pins, "" is no charge.

Refund: an inflow of exactly the charge's amount on the same account, dated on
or after the charge and within 90 days of it. A partial refund is not shown.
"""

from __future__ import annotations

import logging
import sqlite3
from datetime import date, timedelta
from pathlib import Path

logger = logging.getLogger(__name__)

BEFORE_DAYS = 3
AFTER_DAYS = 30
REFUND_DAYS = 90
HOLD_DAYS = 14  # how far back the bank sync looks for the hold a posted charge settles
CHOICE_SPREAD = 0.10

_SQL = """
SELECT t.uid, t.date, t.amount_cents, t.pending, t.deleted, t.account_id,
       t.transfer_account_id, a.name AS account,
       COALESCE(p.name, NULLIF(t.raw_description, ''), '') AS payee
  FROM txn t
  JOIN account a ON a.id = t.account_id
  LEFT JOIN payee p ON p.id = t.payee_id
"""


def _open(book_path: Path | str) -> sqlite3.Connection:
    p = Path(book_path)
    if not p.is_file():
        raise FileNotFoundError(p)
    conn = sqlite3.connect(f"file:{p}?mode=ro", uri=True, timeout=2)
    conn.row_factory = sqlite3.Row
    return conn


def _load(book_path) -> list[dict]:
    conn = _open(book_path)
    try:
        return [dict(r) for r in conn.execute(_SQL).fetchall()]
    finally:
        conn.close()


def _day(s) -> date | None:
    try:
        return date.fromisoformat(str(s or "").strip()[:10])
    except ValueError:
        return None


def _cents(total) -> int | None:
    try:
        return round(float(total) * 100)
    except (TypeError, ValueError):
        return None


def _usable(t: dict) -> bool:
    return not t["deleted"] and t["transfer_account_id"] is None


def _window(o: dict) -> tuple[date, date] | None:
    d = _day(o.get("ordered_on"))
    if d is None:
        return None
    return d - timedelta(days=BEFORE_DAYS), d + timedelta(days=AFTER_DAYS)


def _eligible(o: dict) -> bool:
    return ((_cents(o.get("total")) or 0) > 0 and _window(o) is not None
            and str(o.get("currency") or "USD").upper() == "USD")


def _rule_hits(o: dict, txns: list[dict], taken: set[str]) -> list[dict]:
    lo, hi = _window(o)  # type: ignore[misc]  # _eligible checked it
    want = -_cents(o.get("total"))  # type: ignore[operator]
    hits = [t for t in txns if _usable(t) and t["amount_cents"] == want
            and t["uid"] not in taken and (d := _day(t["date"])) and lo <= d <= hi]
    posted = [t for t in hits if not t["pending"]]
    return posted or hits


def _refund(t: dict, txns: list[dict], used: set[str]) -> dict | None:
    """Earliest full refund of t not already given to another charge (adds it to used)."""
    d0 = _day(t["date"])
    if d0 is None:
        return None
    hits = [r for r in txns
            if _usable(r) and r["uid"] not in used and r["account_id"] == t["account_id"]
            and r["amount_cents"] == -t["amount_cents"]
            and (d := _day(r["date"])) and d0 <= d <= d0 + timedelta(days=REFUND_DAYS)]
    if not hits:
        return None
    r = min(hits, key=lambda x: x["date"])  # earliest refund; no full-book sort per order
    used.add(r["uid"])
    return {"date": r["date"], "amount_cents": r["amount_cents"]}


def _charge(status: str, t: dict | None = None, candidates: int = 0) -> dict:
    out = {"status": status, "uid": None, "date": None, "amount_cents": None,
           "account": None, "payee": None, "pending": False,
           "candidates": candidates, "refund": None}
    if t:
        out.update(uid=t["uid"], date=t["date"], amount_cents=t["amount_cents"],
                   account=t["account"], payee=t["payee"], pending=bool(t["pending"]))
    return out


def _pins(orders: list[dict]) -> dict[str, int]:
    return {o["charge_uid"]: o["id"] for o in orders if o.get("charge_uid")}


def _follow_holds(orders: list[dict], txns: list[dict]) -> list[dict]:
    """The orders with each pin on a settled hold moved to the charge that replaced it.

    The bank sync deletes a pending hold when its posted charge lands, under a new uid
    (simplefin._supersede). The one posted outflow of the same amount on the same account takes
    the pin over; with none or several the order goes back to the rule."""
    by_uid, taken, out = {t["uid"]: t for t in txns}, set(_pins(orders)), []
    for o in orders:
        h = by_uid.get(o.get("charge_uid"))
        if h and h["deleted"] and h["pending"]:
            d0 = _day(h["date"])
            hits = [t for t in txns if _usable(t) and not t["pending"] and t["uid"] not in taken
                    and t["account_id"] == h["account_id"] and t["amount_cents"] == h["amount_cents"]
                    and d0 and (d := _day(t["date"]))
                    and d0 - timedelta(days=BEFORE_DAYS) <= d <= d0 + timedelta(days=HOLD_DAYS)]
            uid = hits[0]["uid"] if len(hits) == 1 else None
            taken.add(uid)
            o = o | {"charge_uid": uid}
        out.append(o)
    return out


def match_all(orders: list[dict], book_path) -> dict[int, dict]:
    """{order_id: charge} for every order. Fails open: any book problem marks
    every order `unavailable` (never a mix) with one log line."""
    try:
        txns = _load(book_path)
    except Exception as e:
        logger.warning("charge match unavailable: %s", e)
        return {o["id"]: _charge("unavailable") for o in orders}
    by_uid = {t["uid"]: t for t in txns}
    orders = _follow_holds(orders, txns)
    taken = set(_pins(orders))
    out: dict[int, dict] = {}
    hits: dict[int, list[dict]] = {}
    for o in orders:
        pin = o.get("charge_uid")
        if pin == "":
            out[o["id"]] = _charge("none")
        elif pin:
            t = by_uid.get(pin)
            out[o["id"]] = (_charge("pinned", t, 1) if t and not t["deleted"]
                            else _charge("pinned-missing"))
        elif not _eligible(o):
            out[o["id"]] = _charge("nothing-to-match")
        else:
            hits[o["id"]] = _rule_hits(o, txns, taken)
    seen: dict[str, int] = {}
    for hs in hits.values():
        for t in hs:
            seen[t["uid"]] = seen.get(t["uid"], 0) + 1
    for oid, hs in hits.items():
        if not hs:
            out[oid] = _charge("none")
        elif len(hs) == 1 and seen[hs[0]["uid"]] == 1:
            out[oid] = _charge("auto", hs[0], 1)
        else:
            out[oid] = _charge("possible", None, len(hs))
    # one refund backs one charge, newest charge first: a return usually
    # follows the latest same-price buy, so an older kept order never takes it
    used: set[str] = set()
    for c in sorted((c for c in out.values() if c["uid"]), key=lambda c: c["date"], reverse=True):
        c["refund"] = _refund(by_uid[c["uid"]], txns, used)
    return out


def choices(order: dict, orders: list[dict], book_path) -> list[dict]:
    """The Change control's list: outflows in the order's window within 10% of
    its total (every outflow in the window when it has no total, or when none
    is that close: a discount or gift card can take a charge far off the total,
    2026-11-28 Nike $74.23 billed $49.23), newest first. Uids pinned to another
    order are left out. Raises on a book problem; the
    route turns that into a message."""
    txns = _load(book_path)
    pins = {u for u, oid in _pins(_follow_holds(orders, txns)).items() if oid != order["id"]}
    win = _window(order) or _window({"ordered_on": order.get("created")})
    want = _cents(order.get("total"))
    out, rest = [], []
    for t in txns:
        d = _day(t["date"])
        if not (_usable(t) and t["amount_cents"] < 0 and t["uid"] not in pins and d):
            continue
        if win and not (win[0] <= d <= win[1]):
            continue
        near = want is None or abs(-t["amount_cents"] - want) <= abs(want) * CHOICE_SPREAD
        (out if near else rest).append({
            "uid": t["uid"], "date": t["date"], "amount_cents": t["amount_cents"],
            "account": t["account"], "payee": t["payee"], "pending": bool(t["pending"])})
    return sorted(out or rest, key=lambda x: x["date"], reverse=True)
