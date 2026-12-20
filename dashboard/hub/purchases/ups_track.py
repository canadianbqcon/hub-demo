"""Close open UPS orders from the public ups.com tracking page.

Ground Saver parcels end with USPS and never send a UPS "delivered" email, so
an order stayed open months after it arrived (order 6, Sep 2026). The
`ups-track` scheduler job reads each open parcel's tracking page in headless
Chrome and marks the order delivered with the day UPS shows once every parcel
reads delivered. Any read it cannot trust rings the bell with a phone push.
Spec: docs/specs/2026-11-30-ups-track-design.md (vault).

    python3 -m purchases.ups_track [--dry]
    python3 -m purchases.ups_track --tracknum 1Z... [--ordered-on YYYY-MM-DD] --dry
"""
from __future__ import annotations

import logging
import re
import sys
import time
from datetime import date, timedelta
from pathlib import Path

if __name__ == "__main__":  # CLI: dashboard/ holds sqlite_helpers and vault_path, which the Hub puts on the path
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import notify  # noqa: E402
from . import db  # noqa: E402
from .orders_mail import _TRACK_PATTERNS  # noqa: E402

logger = logging.getLogger(__name__)

UPS_RE = dict(_TRACK_PATTERNS)["ups"]
NOTIFY_KEY = "ups-track:read-failed"  # not "purchases:": that source's 30 s sync deletes keys it did not make
URL = "https://www.ups.com/track?loc=en_US&requester=ST&tracknum={}"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
POLL_S, CAP_S = 2, 40

ANCHOR = "Tracking No. or Delivery Notice"
# The statuses a parcel moving normally shows. Anything else UPS prints before Delivered (Delay,
# Exception, Returned to Sender, Action Required, ...) is kept as the status and is trouble
# (notify/sources.py order_trouble): until 2026-12-09 an unfamiliar status was dropped as
# unreadable, so the likeliest trouble words could never reach the card (mark 2026-12-09-143921 #2).
NORMAL = {"Label Created", "We Have Your Package", "On the Way", "Out for Delivery"}


def is_trouble(status: str) -> bool:
    s = (status or "").strip()
    return bool(s) and s not in NORMAL and not s.startswith(("Arriving", "Estimated", "Delivered"))
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
MONTHS = ["January", "February", "March", "April", "May", "June", "July",
          "August", "September", "October", "November", "December"]
DATE_RE = re.compile(rf"^({'|'.join(DAYS)}), ({'|'.join(MONTHS)}) (\d{{1,2}})$")
TIME_RE = re.compile(r"^(\d{1,2}:\d{2}) ([AP])\.?M\.?$")
CLOSED = ("delivered", "returned", "cancelled")


def _day(s) -> date | None:
    try:
        return date.fromisoformat(str(s or "").strip()[:10])
    except ValueError:
        return None


def _year(weekday: str, month: int, mday: int, lo: date, hi: date) -> date | None:
    """The one date in lo..hi with this month/day falling on this weekday, else None."""
    hits = []
    for y in range(lo.year, hi.year + 1):
        try:
            d = date(y, month, mday)
        except ValueError:
            continue
        if lo <= d <= hi and DAYS[d.weekday()] == weekday:
            hits.append(d)
    return hits[0] if len(hits) == 1 else None


def parse(text: str, tracknum: str, ordered_on=None, today: date | None = None) -> dict:
    """Page text -> {"state": delivered|in_transit|unrecognized, ...}. Never guesses delivered."""
    today = today or date.today()
    lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    bad = lambda why: {"state": "unrecognized", "why": why}  # noqa: E731
    if ANCHOR not in lines:
        return bad("no tracking anchor")
    i = lines.index(ANCHOR)
    if i + 2 >= len(lines):
        return bad("page ends at anchor")
    status = lines[i + 1].removesuffix("check_circle").strip()
    if lines[i + 2].upper() != tracknum.upper():
        return bad(f"number line is {lines[i + 2][:40]!r}")
    if not status.startswith("Delivered"):  # never guesses delivered; an unfamiliar status is kept, see NORMAL
        return {"state": "in_transit", "status": status, **_dates(lines[i + 1:], today)}
    # ponytail: date line searched within 15 lines of the number; the saved page has it 7 down
    rest = lines[i + 3:i + 18]
    for j, ln in enumerate(rest):
        m = DATE_RE.match(ln)
        if not m:
            continue
        lo = _day(ordered_on) or today - timedelta(days=365)
        day = _year(m[1], MONTHS.index(m[2]) + 1, int(m[3]), lo, today)
        if not day:
            return bad(f"no single year for {ln!r}")
        spot = rest[j + 1] if j + 1 < len(rest) else ""
        when = next((TIME_RE.match(x) for x in rest[j + 1:j + 4] if TIME_RE.match(x)), None)
        if not spot or TIME_RE.match(spot) or not when:
            return bad("delivered without spot or time")
        return {"state": "delivered", "day": day.isoformat(), "time": f"{when[1]} {when[2]}M",
                "spot": spot, "status": status}
    return bad("delivered without a date line")


BILLED_RE = re.compile(r"^(\d{2})/(\d{2})/(\d{4})$")
DATE_IN_RE = re.compile(rf"\b({'|'.join(DAYS)}),? ({'|'.join(MONTHS)}) (\d{{1,2}})\b")


def _dates(lines: list[str], today: date) -> dict:
    """{"shipped": label day from "Shipped / Billed On", "eta": UPS's arriving day}, each only when read.
    The eta is taken only from a line that says arriving/estimated, or the line right after one, so a
    scan date elsewhere on the page is never read as the arrival."""
    out = {}
    for j, ln in enumerate(lines):
        if ln == "Shipped / Billed On" and j + 1 < len(lines) and (m := BILLED_RE.match(lines[j + 1])):
            try:
                out["shipped"] = date(int(m[3]), int(m[1]), int(m[2])).isoformat()
            except ValueError:
                pass
        if "eta" in out or not re.search(r"arriv|estimated", ln, re.I):
            continue
        # ponytail: in-transit wording guessed from the label-created page; no real "Arriving" page saved yet
        for cand in lines[j:j + 2]:
            if m := DATE_IN_RE.search(cand):
                d = _year(m[1], MONTHS.index(m[2]) + 1, int(m[3]), today - timedelta(days=30), today + timedelta(days=90))
                if d:
                    out["eta"] = d.isoformat()
                break
    return out


def parcels(order: dict) -> list[str]:
    seen: list[str] = []
    for n in UPS_RE.findall(f"{order.get('tracking_number') or ''}\n{order.get('notes') or ''}".upper()):
        if n not in seen:
            seen.append(n)
    return seen


def pick() -> list[dict]:
    """Open orders with at least one 1Z number; an order with none is never picked."""
    with db._conn() as conn:
        rows = [dict(r) for r in conn.execute(
            f"SELECT id, ship_status, tracking_number, notes, ordered_on, carrier FROM orders "  # noqa: S608  # only code constants are interpolated, values bound
            f"WHERE COALESCE(ship_status,'') NOT IN {CLOSED!r}").fetchall()]
    return [r | {"parcels": parcels(r)} for r in rows if parcels(r)]


def read_all(jobs: list[tuple[str, str | None]]) -> dict[str, dict]:
    """{tracknum: parse result} for each (tracknum, ordered_on). One browser, closed on exit."""
    from playwright.sync_api import sync_playwright

    out: dict[str, dict] = {}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True, timeout=60_000)
        try:
            ctx = browser.new_context(user_agent=UA, locale="en-US")
            for num, ordered_on in jobs:
                out[num] = _read_one(ctx, num, ordered_on)
        finally:
            browser.close()
    return out


def _read_one(ctx, num, ordered_on) -> dict:
    pg = ctx.new_page()
    text, res = "", {"state": "unrecognized", "why": "page never loaded"}
    try:
        for attempt in range(2):
            try:
                if attempt == 0:
                    pg.goto(URL.format(num), wait_until="domcontentloaded", timeout=45_000)
                else:
                    pg.reload(wait_until="domcontentloaded", timeout=45_000)
            except Exception as e:  # a slow navigation still gets polled
                res = {"state": "unrecognized", "why": f"{type(e).__name__}: {str(e)[:120]}"}
            end = time.monotonic() + CAP_S
            while time.monotonic() < end:
                try:
                    text = pg.evaluate("document.body ? document.body.innerText : ''") or ""
                except Exception:  # UPS redirects mid-load ("Execution context was destroyed"); poll again
                    time.sleep(POLL_S)
                    continue
                res = parse(text, num, ordered_on)
                if res["state"] != "unrecognized":
                    return res
                time.sleep(POLL_S)
        return res | {"tail": text[-600:]}
    finally:
        pg.close()


def _note(num: str, r: dict) -> str:
    d = date.fromisoformat(r["day"])
    return f"UPS delivered {DAYS[d.weekday()][:3]} {r['day']} {r['time']}, {r['spot']} ({num})"


def _post(body: str) -> None:
    try:
        notify.post(source="purchases", title="UPS tracking read failed", body=body,
                    url="/purchases/?half=orders", push=True, key=NOTIFY_KEY)
    except Exception:  # the run record still says failed
        logger.exception("ups-track: notify post failed")


def _changed(o: dict) -> bool:
    """He edited the row while the pages were being read: his words win, this pass writes nothing."""
    now = db.get_order(o["id"]) or {}
    return any((now.get(k) or "") != (o.get(k) or "") for k in ("ship_status", "tracking_number", "notes", "carrier"))


def run(dry: bool = False, reader=read_all) -> dict:
    """One pass. Returns the scheduler run record fields."""
    try:
        orders = pick()
        jobs = [(n, o.get("ordered_on")) for o in orders for n in o["parcels"]]
        if not jobs:
            # No open UPS box is left, so a "read failed" entry describes nothing. Reverses the
            # 2026-11-30 rule that an empty pass left it (his approval, 2026-12-12).
            if not dry:
                try:
                    notify.clear(NOTIFY_KEY)
                except Exception:
                    logger.exception("ups-track: notify clear failed")
            return {"status": "ok", "parcels": 0, "outcome": "0 parcels"}
        reads = reader(jobs)
        failed = {n: r for n, r in reads.items() if r["state"] == "unrecognized"}
        failed |= {n: {"state": "unrecognized", "why": "not read"} for n, _ in jobs if n not in reads}
        written, skipped, report, words = [], [], [], []
        for o in orders:
            rs = [reads.get(n, {}) for n in o["parcels"]]
            report.append({"order": o["id"], "parcels": {n: r.get("state") for n, r in zip(o["parcels"], rs, strict=True)}})
            if not all(r.get("state") == "delivered" for r in rs):
                # UPS's own word for this row's box, so the Orders card stops showing a
                # never-scanned label as shipped (Banana Republic pant, 2026-12-07)
                own = (o.get("tracking_number") or "").strip().upper()
                r = reads.get(own if own in o["parcels"] else o["parcels"][0], {})
                if r.get("state") == "in_transit":
                    st = {"carrier_status": r["status"], "carrier_checked": date.today().isoformat(),
                          "carrier_shipped": r.get("shipped", ""), "carrier_eta": r.get("eta", "")}
                    if r["status"] == "Out for Delivery" and o.get("ship_status") in ("ordered", "shipped"):
                        st["ship_status"] = "out for delivery"
                    if _changed(o):
                        skipped.append(o["id"])
                        continue
                    if not dry:
                        db.update_order(o["id"], st)
                    words.append({"order": o["id"], **st})
                continue
            if _changed(o):
                skipped.append(o["id"])
                continue
            lines = "\n".join(_note(n, r) for n, r in zip(o["parcels"], rs, strict=True))
            fields = {"ship_status": "delivered", "delivered_on": max(r["day"] for r in rs),
                      "carrier_status": "Delivered", "carrier_checked": date.today().isoformat(),
                      "notes": f"{o.get('notes') or ''}\n{lines}".strip()}
            if not dry:
                db.update_order(o["id"], fields)
            written.append({"order": o["id"], **fields})
        rec = {"status": "failed" if failed else "ok", "parcels": len(jobs), "orders": report,
               "written": written, "carrier_words": words, "skipped_changed": skipped, "dry": dry,
               "failed": {n: {k: r.get(k) for k in ("why", "tail") if r.get(k)} for n, r in failed.items()},
               "outcome": f"{len(jobs)} parcels, {len(written)} closed, {len(failed)} failed"}
        if dry:
            return rec
        if failed:
            _post("; ".join(f"{n}: {r.get('why', '?')}" for n, r in failed.items()))
        else:
            try:
                notify.clear(NOTIFY_KEY)
            except Exception:
                logger.exception("ups-track: notify clear failed")
        return rec
    except Exception as e:
        if not dry:
            _post(f"job crashed: {type(e).__name__}: {str(e)[:200]}")
        raise


def _cli() -> None:
    import argparse
    import json

    from vault_path import vault_root

    ap = argparse.ArgumentParser()
    ap.add_argument("--dry", action="store_true")
    ap.add_argument("--tracknum")
    ap.add_argument("--ordered-on")
    a = ap.parse_args()
    if a.tracknum:
        print(json.dumps(read_all([(a.tracknum.upper(), a.ordered_on)]), indent=2))
        return
    db.init(vault_root() / "data" / "purchases.db")
    print(json.dumps(run(dry=a.dry), indent=2, default=str))


if __name__ == "__main__":
    _cli()
