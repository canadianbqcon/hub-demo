"""Fold order and shipping email into the `orders` table.

The reading is done by Haiku in automations/mail_orders.py (fetch, ask, facts); this module holds
what happens to the facts it returns. apply() creates or merges the row, and scan() is the daily
backup run (06:00 `orders-scan` job and the "scan email" button) that reads whatever order mail
the Gmail lane's own order step missed. The per-store regex templates that read this mail until
2026-12-09 are gone (mark 2026-12-09-143921-demo-desktop #1, his pick: "not by templates").

Two rules keep a re-read safe:
  * every consumed message is recorded in `order_emails` (and in automations.db `mail_orders`),
    so a second read does not re-add the same parcel;
  * a read only ever fills a BLANK field. Anything already on the row (a name he corrected, a
    tracking code he typed in himself) outranks the email.
"""

from __future__ import annotations

import fcntl
import re
import sys
import time

# ── Carrier fingerprints ──────────────────────────────────────────────────────
# The first three shapes (UPS 1Z, USPS 9x, ..US) can only be that carrier, so they override the
# model's carrier in mail_orders.facts(); a bare 12-digit or 10-digit number is just digits and
# keeps the carrier the model read. ups_track reads the UPS shape from here too.
_TRACK_PATTERNS = [
    ("ups",   re.compile(r"\b1Z[0-9A-Z]{16}\b")),
    ("usps",  re.compile(r"\b(?:9[2345]\d{20}|\d{4}\s?\d{4}\s?\d{4}\s?\d{4}\s?\d{4}\s?\d{2})\b")),
    ("usps",  re.compile(r"\b[A-Z]{2}\d{9}US\b")),
    ("fedex", re.compile(r"\b(?:\d{12}|\d{15}|\d{20})\b")),
    ("dhl",   re.compile(r"\b\d{10}\b")),
    ("ontrac", re.compile(r"\b[CD]\d{14}\b")),
]

# Carrier mail (UPS My Choice, USPS Informed Delivery, FedEx Delivery Manager)
# covers every parcel addressed to him, including ones whose store never sent a
# tracking number. The sender is the carrier, so the vendor is the shipper the model reads
# ("From SKI BARN" in UPS mail, 2025-11) and there is no order number.
_CARRIER_SENDERS = ("ups.com", "usps.com", "fedex.com")

# The notes line on a row made from carrier mail that matched nothing. The bell and the Orders card
# both read it (notify/sources.py unmatched_trouble); Looks right on the card removes it (2026-12-12).
UNMATCHED_LINE = "Check: carrier email matched no order, confirm the item and store"

SCAN_QUERY = (
    'newer_than:{days}d ('
    'subject:("your order" OR "order confirmation" OR "order #" OR "has shipped" '
    'OR "is on its way" OR "out for delivery" OR "was delivered" OR "shipping confirmation") '
    'OR "tracking number" OR from:(ups.com OR usps.com OR fedex.com)) '
    # marketing: Ski The East's "Free Ship Day Any Order" promo became an order (mark 2026-11-30-095430 #5);
    # over 120 days of his mail it was the only parsed order email Gmail filed under Promotions
    '-category:promotions'
)


def _sender(from_header: str) -> tuple[str, str]:
    """(display name, domain) — the vendor guess and the thing to deny on."""
    name = from_header.split("<")[0].strip().strip('"')
    m = re.search(r"<([^>]+)>", from_header) or re.search(r"([\w.+-]+@[\w.-]+)", from_header)
    addr = (m.group(1) if m else "").lower()
    domain = addr.split("@")[-1] if "@" in addr else ""
    # "Amazon.com", "Best Buy Orders", "Monos Team" → the brand
    name = re.sub(r"\s*(?:orders?|team|shipping|store|support|customer care)\s*$", "", name, flags=re.I)
    name = re.sub(r"\.(com|net|co|io|shop)$", "", name, flags=re.I).strip()
    if not name and domain:
        name = domain.split(".")[0]
    return name, domain


# Gap Inc. stores take the same courtesy code (notify/sources.py). Their mail never names a code,
# only the discount dollars in the summary (Banana Republic #1T5W6RM, 2026-11-27).
GAP_FAMILY = re.compile(r"(?:banana republic|gap|old navy|athleta)(?: factory)?", re.I)


def _items_label(names: list[str]) -> str:
    return names[0] if len(names) == 1 else f"{names[0]} + {len(names) - 1} more"


# Forward-only: a scan must never walk an order back from delivered to ordered
# because a stale confirmation email got read after the delivery notice.
# "returned" and "cancelled" outrank delivered because they are exits, not
# steps: a delivery notice arriving after he returned the thing must not undo
# the return. Shared with orders_paste, which merges on the same ladder.
_STATUS_RANK = {"": 0, "ordered": 1, "shipped": 2, "out for delivery": 3,
                "delivered": 4, "returned": 5, "cancelled": 5}


def merge_fields(existing: dict, parsed: dict) -> dict:
    """Only the blanks. Everything already on the row wins — a scan is a source
    of missing facts, never a correction of typed ones."""
    patch = {}
    for field in ("vendor", "order_number", "carrier", "tracking_number", "delivery_address"):
        if parsed.get(field) and not (existing.get(field) or "").strip():
            patch[field] = parsed[field]
    for field in ("total", "return_days", "promo_off"):
        if parsed.get(field) is not None and existing.get(field) is None:
            patch[field] = parsed[field]
    if not (existing.get("ordered_on") or "").strip() and parsed["kind"] == "purchase":
        patch["ordered_on"] = parsed["received"]
    old = _STATUS_RANK.get(existing.get("ship_status") or "", 0)
    new = _STATUS_RANK.get(parsed.get("ship_status") or "", 0)
    if new > old:
        patch["ship_status"] = parsed["ship_status"]
        if parsed["ship_status"] == "delivered" and not (existing.get("delivered_on") or "").strip():
            patch["delivered_on"] = parsed["received"]
    # the store's own word of trouble rings the bell (notify/sources.py); a later email that moves
    # the box on clears it. Oldest-first scan order makes "later" hold.
    if parsed.get("problem"):
        patch["store_problem"] = f"{parsed['problem']}, {parsed['received']}: {parsed['subject'][:100]}"
    elif new > old and (existing.get("store_problem") or ""):
        patch["store_problem"] = ""
    return patch


def is_new_parcel(target: dict, parsed: dict) -> bool:
    """A tracking number the matched order row does not carry is a second box of a
    split order. It gets its own row so each box has its own status: Banana Republic
    1T5W6RM, 2026-11-28, folded the jacket's 1ZE4G543YW04650779 into the pant's row
    and the jacket's delivery then marked the unshipped pant delivered too."""
    have = (target.get("tracking_number") or "").strip()
    return bool(have and parsed.get("tracking_number") and parsed["tracking_number"] != have)


def _placeholder(row: dict) -> bool:
    """True when the row's item is still the name this code wrote for want of one."""
    item, vendor = (row.get("item") or "").strip(), (row.get("vendor") or "").strip()
    return item in (f"{vendor} order", f"{vendor} package", "Unknown shipper package", " order")


def apply(db, parsed: dict) -> dict:
    """Fold one email's facts into `orders`: merge into the matching row, open a row for a split
    order's new box, or create one. Returns {"outcome": created | updated | linked, "id", "item",
    "filled", "needs_tracking"}."""
    target = db.match_order(parsed["vendor"], parsed["order_number"], parsed["tracking_number"],
                            parsed["items"] if parsed["ship_status"] != "cancelled" else None)
    sibling = None
    if target and is_new_parcel(target, parsed):
        sibling, target = target, None
    if target:
        newest = max((e.get("received") or "" for e in db.emails_for_order(target["id"])), default="")
        if parsed.get("problem") and parsed["received"] < newest:
            # a retried old trouble notice must not restore an alert a newer email cleared
            parsed = parsed | {"problem": ""}
        patch = merge_fields(target, parsed)
        # the row taking its first tracking number becomes that box, so it is named for that box's
        # items: the Men's Wearhouse confirmation named all five, the first box held only the tie bar
        # ponytail: a name he typed on an email row before it shipped is replaced too; no edit flag exists
        boxed = (parsed.get("tracking_number") and not (target.get("tracking_number") or "").strip()
                 and target.get("source") == "email")
        if parsed.get("items") and (_placeholder(target) or boxed):
            patch["item"] = parsed["item"]
        # a row his Pick opened names the store he compared, the mail names the one he bought from
        if (target.get("source") == "decision" and patch.get("order_number") and parsed["vendor"]
                and not parsed["carrier_mail"] and not db.same_vendor(target["vendor"], parsed["vendor"])):
            patch["vendor"] = parsed["vendor"]
        if patch:
            db.update_order(target["id"], patch)
        db.link_email(parsed["message_id"], target["id"], parsed["kind"],
                      parsed["sender"], parsed["subject"], parsed["received"])
        return {"outcome": "updated" if patch else "linked", "id": target["id"],
                "item": patch.get("item", target["item"]), "filled": sorted(patch),
                "needs_tracking": False}
    fields = {
        "item": parsed["item"], "vendor": parsed["vendor"],
        "order_number": parsed["order_number"],
        "ordered_on": parsed["received"] if parsed["kind"] == "purchase" else "",
        "total": parsed["total"], "carrier": parsed["carrier"],
        "tracking_number": parsed["tracking_number"],
        "ship_status": parsed["ship_status"],
        "delivered_on": parsed["received"] if parsed["ship_status"] == "delivered" else "",
        "return_days": parsed["return_days"],
        "promo_off": parsed["promo_off"],
        "delivery_address": parsed["delivery_address"],
        "source": "email",
        "store_problem": merge_fields({}, parsed).get("store_problem", ""),
        "notes": (UNMATCHED_LINE + "\n" if parsed["carrier_mail"] else "")
                 + f"from email: {parsed['subject'][:120]}",
    }
    if sibling:
        # ponytail: later tracking-less mail for this order lands on the newest box (match_order's id DESC)
        # the shipment mail names what is in THIS box; only a mail that names nothing borrows the first box's name
        fields |= {"item": parsed["item"] if parsed["items"] else f"{sibling['item']}, another package",
                   "vendor": sibling["vendor"],
                   "ordered_on": sibling.get("ordered_on") or "",
                   "delivery_address": sibling.get("delivery_address") or fields["delivery_address"],
                   "total": None,  # the order total already sits on the first box's row
                   "notes": f"Split shipment: another box of order #{parsed['order_number']}, "
                            f"order total on row {sibling['id']}\n" + fields["notes"]}
    row = db.create_order(fields)
    db.link_email(parsed["message_id"], row["id"], parsed["kind"],
                  parsed["sender"], parsed["subject"], parsed["received"])
    db.link_order_to_decision(row)
    return {"outcome": "created", "id": row["id"], "item": row["item"], "filled": [],
            "needs_tracking": not row["tracking_number"]}


BUSY = "the mail lane is running, try again in a minute"


def _ids(gmail, query: str) -> list[str]:
    """Every message id matching `query`, following nextPageToken; Gmail lists newest first."""
    ids, token = [], None
    while True:
        r = gmail.users().messages().list(userId="me", q=query, maxResults=500,
                                          pageToken=token).execute()
        ids += [m["id"] for m in r.get("messages", [])]
        token = r.get("nextPageToken")
        if not token:
            return ids


def scan(db, days: int = 45, cap: int = 30, wait: int = 0, gmail=None, client=None, conn=None) -> dict:
    """The backup read: order mail of the last `days` that neither the lane nor an earlier scan
    has read, up to `cap` of it oldest first, through mail_orders.read. Holds the Gmail lane's
    lock so the two never read one email at once; waits up to `wait` seconds for it, else answers
    busy. Returns the report the UI shows verbatim."""
    from automations import gmail_lane, mail_orders
    from automations import db as adb

    with open(gmail_lane.LOCK, "w") as lock:
        deadline = time.monotonic() + wait
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    return {"busy": True, "error": BUSY}
                time.sleep(1)
        if client is None:
            key = gmail_lane._api_key()
            if not key:
                return {"error": "No ANTHROPIC_API_KEY on this machine, so order mail cannot be read."}
            import anthropic
            client = anthropic.Anthropic(api_key=key)
        if gmail is None:
            try:
                gmail = gmail_lane._service(False)
            except Exception as e:  # noqa: BLE001 - no token, revoked token: a message in the UI
                return {"error": f"Gmail is not connected on this machine ({type(e).__name__})."}
        own = conn is None
        conn = conn or adb.connect()
        try:
            ids = _ids(gmail, SCAN_QUERY.format(days=days))
            done = db.seen_email_ids() | {r[0] for r in conn.execute("SELECT msg_id FROM mail_orders")}
            # oldest first: a split order's first-package email created the row and its package
            # total ($97.75) beat the order's real one ($305.97), Banana Republic 2026-11-28
            todo = [i for i in reversed(ids) if i not in done][:cap]
            created, updated, ignored, failed = [], [], 0, 0
            for mid in todo:
                try:
                    r = mail_orders.read(conn, gmail, client, mid, db)
                except Exception as e:  # noqa: BLE001 - retried by the next scan or lane pass
                    print(f"orders scan failed {mid}: {e}", file=sys.stderr)
                    failed += 1
                    continue
                a = r["applied"]
                if r["outcome"] == "created":
                    created.append({"id": a["id"], "item": a["item"], "needs_tracking": a["needs_tracking"]})
                elif r["outcome"] == "updated":
                    updated.append({"id": a["id"], "item": a["item"], "filled": a["filled"]})
                elif r["outcome"] != "linked":
                    ignored += 1
        finally:
            if own:
                conn.close()
    blank = sum(1 for c in created if c["needs_tracking"])
    outcome = (f"{len(created)} new, {len(updated)} updated" if created or updated
               else f"Nothing new in {len(todo)} emails")
    outcome += f", {blank} still need a tracking number" if blank else ""
    outcome += f", {failed} could not be read" if failed else ""
    return {"scanned": len(todo), "created": created, "updated": updated, "ignored": ignored,
            "failed": failed, "outcome": outcome, "skipped_seen": len(ids) - len([i for i in ids if i not in done])}
