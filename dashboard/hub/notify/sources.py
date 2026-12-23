"""Bell rows for things waiting on him, kept in step with where they live.

Each source returns {key: post() kwargs} for what waits on him right now; reconcile()
hands that to db.sync(), which adds the new ones and removes the ones he has since
dealt with at the root (an email read, a rule confirmed, a mark closed). A source
that fails to read is skipped for that run, never synced as empty, so a locked store
does not wipe its rows. Runs from the notify-push tick, read-only against every store.

The source name is the Hub module whose icon the row shows.
"""

from __future__ import annotations

import logging
import re
import sqlite3
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

import sqlite_helpers
from purchases.orders_mail import UNMATCHED_LINE

from . import db

log = logging.getLogger(__name__)

MAIL_SINCE = datetime(2026, 11, 11, 2, 30, tzinfo=timezone.utc)  # mail from before the feature never rings
MAIL_DAYS = 3  # an email still unread after this stops ringing
MAIL_SKIP = {"CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "SPAM", "TRASH"}
JOB_FIT = 75  # fit_score is 0-100; the Jobs page shows it as 7.5 out of 10
JOB_DAYS = 30
JOB_DONE = ("applied", "cut", "ignored", "rejected")


def _ro(name: str) -> sqlite3.Connection:
    from vault_path import vault_root

    path = sqlite_helpers.resolve(vault_root() / "data" / name)
    if not path.exists():
        raise FileNotFoundError(name)
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=5)
    conn.row_factory = sqlite3.Row
    return conn


def _utc(ts) -> datetime:
    """A store timestamp (ISO, with or without offset, or SQLite's 'YYYY-MM-DD HH:MM:SS' in UTC)."""
    d = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _past(d: datetime) -> datetime:
    return min(d, datetime.now(timezone.utc))  # a clock-skewed future time would hide the row


def mail(now=None) -> dict:
    now = now or datetime.now(timezone.utc)
    since = max(MAIL_SINCE, now - timedelta(days=MAIL_DAYS))
    conn = _ro("mail.db")
    try:
        rows = conn.execute(
            "SELECT id, from_name, from_addr, subject, internal_date, label_ids FROM message "
            "WHERE internal_date >= ? AND label_ids LIKE '%\"INBOX\"%' AND label_ids LIKE '%\"UNREAD\"%'",
            (int(since.timestamp() * 1000),)).fetchall()
    finally:
        conn.close()
    out = {}
    for r in rows:
        if any(f'"{x}"' in r["label_ids"] for x in MAIL_SKIP):
            continue
        out[f"mail:{r['id']}"] = {
            "title": r["from_name"] or r["from_addr"] or "unknown sender",
            "body": r["subject"] or "(no subject)",
            "url": "/mail/?label=INBOX&sender=" + quote(r["from_addr"] or "", safe="@"),
            "due_at": _past(datetime.fromtimestamp(r["internal_date"] / 1000, timezone.utc)),
        }
    return out


def automations() -> dict:
    """One row for every proposed rule: keyed by the newest ever proposed (every rule starts
    as one), so a fresh proposal rings again, while deciding any of them only updates the count."""
    conn = _ro("automations.db")
    try:
        r = conn.execute("SELECT SUM(state='proposed') n, MAX(id) top, MAX(created_at) at FROM rule").fetchone()
    finally:
        conn.close()
    if not r["n"]:
        return {}
    n = r["n"]
    return {f"automations:rules:{r['top']}": {
        "title": f"{n} rule{'s' if n != 1 else ''} wait{'' if n != 1 else 's'} for your yes",
        "body": None, "url": "/automations/?tab=rules", "due_at": _past(_utc(r["at"]))}}


def trips() -> dict:
    conn = _ro("trips.db")
    try:
        codes = conn.execute("SELECT id, name, first_name, last_name, created_at FROM guest_codes WHERE status='pending'").fetchall()
        subs = conn.execute(
            "SELECT i.id, i.submitted_at, t.name trip FROM trip_intake i LEFT JOIN trips t ON t.id = i.trip_id "
            "WHERE i.status='pending'").fetchall()
    finally:
        conn.close()
    out = {}
    for r in codes:
        who = " ".join(x for x in (r["first_name"], r["last_name"]) if x) or r["name"] or "someone"
        out[f"trips:code:{r['id']}"] = {"title": f"{who} asked for a trip code", "body": None,
                                        "url": "/trips/crew", "due_at": _past(_utc(r["created_at"]))}
    for r in subs:
        out[f"trips:intake:{r['id']}"] = {"title": "a crew member sent trip changes", "body": r["trip"],
                                          "url": "/trips/crew", "due_at": _past(_utc(r["submitted_at"]))}
    return out


def jobs(now=None) -> dict:
    now = now or datetime.now(timezone.utc)
    conn = _ro("jobs.db")
    try:
        rows = conn.execute(
            "SELECT id, company, role, fit_score, score_role, fit_reason, created FROM applications "  # noqa: S608  # only ? placeholders are interpolated, values bound
            f"WHERE COALESCE(fit_score, score_role * 10) > ? AND status NOT IN ({','.join('?' * len(JOB_DONE))}) "
            "AND created >= ?",
            (JOB_FIT, *JOB_DONE, (now - timedelta(days=JOB_DAYS)).date().isoformat())).fetchall()
    finally:
        conn.close()
    out = {}
    for r in rows:
        fit = (r["fit_score"] if r["fit_score"] is not None else r["score_role"] * 10) / 10
        out[f"jobs:fit:{r['id']}"] = {
            "title": f"{r['role']} at {r['company']}", "body": f"fit {fit:.1f}" + (f": {_cut(r['fit_reason'])}" if r["fit_reason"] else ""),
            "url": f"/jobs/#app/{r['id']}", "due_at": _past(_utc(r["created"]))}
    return out


ORDER_OPEN = ("ordered", "shipped", "out for delivery")
NO_WORD_LATE, NO_WORD_DAYS = 3, 14  # the Orders card reads order_trouble too (/api/orders "trouble")
LABEL_STUCK_DAYS = 3
ORDERS_URL = "/purchases/?half=orders"
# ponytail: one courtesy code as constants; a codes table when there is a second one. One use only:
# delete these and code_check() once it is spent.
GAP_CODE = "BJ3F42V9DRNT86KYJJXG"  # 15% off, one use, online, from BR 2026-12-08
GAP_CODE_FROM, GAP_CODE_UNTIL = "2026-12-08", "2027-06-08"
CODE_ROW_DAYS = 14


def _iso(s):
    from datetime import date

    try:
        return date.fromisoformat(str(s or "")[:10])
    except ValueError:
        return None


def _md(d) -> str:
    return f"{d:%b} {d.day}"


def purchases(today=None) -> dict:
    """Every sign of trouble on an open box, each its own row with a phone push, gone once the box
    moves on or arrives (the key stops waiting). The pant for the Dec 16 wedding sat as a UPS label
    for 9 days with nothing said (Banana Republic, 2026-12-07). Facts come from ups_track (carrier_*)
    and orders_mail (store_problem). Keys carry the status or date they ring for, so a new Delay or a
    second slip rings again. The no-word row: 3+ days past the store's due date, or 14+ days old with
    none, since many stores never send a delivered email (marks 2026-11-30-095430 #3, #4).
    Carrier mail that matched no order rings on any row, open or closed, with no phone push."""
    from datetime import date

    today = today or date.today()
    conn = _ro("purchases.db")
    try:
        rows = conn.execute(
            "SELECT id, item, vendor, eta, ordered_on, created, carrier_status, carrier_checked, carrier_shipped, "  # noqa: S608  # only ? placeholders are interpolated, values bound
            f"carrier_eta, store_problem FROM orders WHERE ship_status IN ({','.join('?' * len(ORDER_OPEN))})",
            ORDER_OPEN).fetchall()
        flagged = conn.execute("SELECT id, item, notes FROM orders WHERE notes LIKE '%matched no order%'").fetchall()
    finally:
        conn.close()
    out = {}
    for push, found, trouble in ((True, rows, lambda r: order_trouble(r, today)), (False, flagged, unmatched_trouble)):
        for r in found:
            for kind, title, body in trouble(r):
                out[f"purchases:{kind}:{r['id']}"] = {"title": title, "body": body, "url": ORDERS_URL, "push": push}
    return out | code_check(today)


def unmatched_trouble(r) -> list[tuple[str, str, str]]:
    """Carrier mail that matched no order sat unseen as its own row (2026-12-12). Exact line only,
    so his own wording in the notes never rings."""
    if UNMATCHED_LINE not in [s.strip() for s in (r["notes"] or "").splitlines()]:
        return []
    return [("unmatched", f"Carrier mail matched no order: {_cut(r['item'] or 'an order', 80)}",
             "Confirm the item and store on the Orders card")]


def order_trouble(r, today) -> list[tuple[str, str, str]]:
    """(key kind, title, body) for each sign of trouble on one open order row. The bell rings
    one row per entry and the Orders card goes red on any (purchases/api.py list_orders), so
    the two can never disagree (mark 2026-12-09-143921 #2: the bell knew, the card stayed calm)."""
    from purchases.ups_track import is_trouble

    item = _cut(r["item"] or "an order", 80)
    out = []
    ring = lambda kind, title, body: out.append((kind, title, body))  # noqa: E731
    eta = re.findall(r"\d{4}-\d{2}-\d{2}", r["eta"] or "")
    store_due = _iso(eta[-1]) if eta else None   # _iso: an impossible date (2026-02-30) is None, not a raise
    since = next((_iso(d) for d in (r["ordered_on"], r["created"]) if re.fullmatch(r"\d{4}-\d{2}-\d{2}", d or "")), None)
    if (store_due and (today - store_due).days >= NO_WORD_LATE) or (
            not store_due and since and (today - since).days >= NO_WORD_DAYS):
        ring("noword", f"Did {item} arrive?", "No delivery email came for it")

    word, checked = r["carrier_status"] or "", _iso(r["carrier_checked"])
    shipped, ups_eta = _iso(r["carrier_shipped"]), _iso(r["carrier_eta"])
    if word == "Label Created" and shipped and (today - shipped).days >= LABEL_STUCK_DAYS:
        ring("label", f"UPS never picked up {item}",
             f"Label made {_md(shipped)}, no UPS scan in {(today - shipped).days} days. Ask {r['vendor'] or 'the store'} to reship")
    if is_trouble(word):
        out_key = f"ups:{word.lower().replace(' ', '-')[:30]}"
        ring(out_key, f"UPS reports trouble with {item}", f"Tracking says: {word}")
    if ups_eta and store_due and ups_eta > store_due:
        ring(f"slip:{ups_eta}", f"{item} will be late",
             f"UPS now says {_md(ups_eta)}, the store said {_md(store_due)}")
    if ups_eta and checked and ups_eta < checked:  # UPS's own read today still shows a past date
        ring(f"missed:{ups_eta}", f"{item} missed its UPS date",
             f"UPS said {_md(ups_eta)} and still reads {word or 'not delivered'} on {_md(checked)}")
    if r["store_problem"]:
        what, _, rest = r["store_problem"].partition(", ")
        ring("store", f"{r['vendor'] or 'The store'} says {item} is {what}", rest)
    return out


def code_check(today=None) -> dict:
    """A row and phone push for each new Gap-family order while the courtesy code is live. The mail
    never names a code, so "not used" is said only when the order shows no discount at all; any
    discount could be a sale, so it says to check. Part of the purchases source (one source name
    per sync, so it is merged there)."""
    from datetime import date

    from purchases.orders_mail import GAP_FAMILY

    today = today or date.today()
    conn = _ro("purchases.db")
    try:
        rows = conn.execute(
            "SELECT id, vendor, order_number, ordered_on, promo_off FROM orders "
            "WHERE ordered_on BETWEEN ? AND ? ORDER BY id DESC", (GAP_CODE_FROM, GAP_CODE_UNTIL)).fetchall()
    finally:
        conn.close()
    out = {}
    for r in rows:
        placed = _iso(r["ordered_on"])
        if not GAP_FAMILY.fullmatch(r["vendor"] or "") or not placed or (today - placed).days > CODE_ROW_DAYS:
            continue
        number = r["order_number"] or str(r["id"])
        name, off = f"{r['vendor']} order {number}", r["promo_off"]
        if off == 0:
            title, why = f"Code NOT used on {name}", "The order shows no discount."
        elif off is None:
            title, why = f"Check your code on {name}", "The discount could not be read from the email."
        else:
            title, why = f"Check your code on {name}", f"${off:,.2f} off, but the email does not say if it was the code."
        # split boxes share an order number: the oldest row (the one holding the email's facts) wins
        out[f"purchases:code:{number}"] = {"title": title, "body": f"{why} Code {GAP_CODE}",
                                           "url": ORDERS_URL, "push": True}
    return out


def _cut(t: str, n: int = 110) -> str:
    return t if len(t) <= n else t[:n].rsplit(" ", 1)[0].rstrip(",;:") + "…"


def workbench() -> dict:
    """The Workbench waiting list, from the rule the page and the drawer share (workbench/live.py),
    minus interview answers. Build rows open the drawer (panel=1); mark rows open the walk."""
    from workbench import live

    state = live.load_state()
    if state["failed"]:
        # a source read as empty would make sync delete its rows (tombstones too), so this run skips the bell
        raise RuntimeError(f"workbench sources did not load: {', '.join(state['failed'])}")
    out = {}
    for r in live.rows(state):
        if r["kind"] == "answer":
            continue
        due = _past(datetime.fromtimestamp(r["time"] / 1000, timezone.utc) if r["time"] else datetime.now(timezone.utc))
        if r["source"] == "mark":
            sid = r["open"]["walk"]
            out[f"workbench:mark:{sid}"] = {"title": f"Check {r['object']}", "body": None,  # held marks count too, so not "fixed"
                                            "url": f"/workbench/?walk={quote(sid)}", "due_at": due}
            continue
        slug, step = r["open"]["build"], r["open"]["step"]
        out[f"workbench:{slug}:{step}"] = {
            "title": f"{r['verb']} {r['object']}", "body": None if r["kind"] == "sign-off" or r["source"] == "oneoff" else r["tag"],
            "url": f"/workbench/?build={quote(slug)}&step={quote(step)}&panel=1", "due_at": due}
    return out


def merges() -> dict:
    """One row (and a phone push) per open split: an unsent/* branch not yet merged (vault, vault-code
    or dotfiles), or a take stopped by a text clash."""
    import merges as merges_mod  # the hub/merges package; lazy so a missing one only skips this source
    from vault_path import vault_root

    out = {}
    for m in merges_mod.detect(vault_root()) + merges_mod.detect_repos():
        what = {"clash": "Take stopped by a text clash",
                "repo": f"Unsent {m.get('repo')} saves on {m['branch']}"}.get(m["kind"], f"Unsent saves on {m['branch']}")
        out[f"merges:{m['id']}"] = {"title": f"Merge needed: {what}", "body": None,
                                    "url": "/machines/?tab=merges", "push": True}
    return out


def wheel() -> dict:
    """Holder: a pending ask, or a handover stuck on a job. Asker: the answer, or the halfway scan."""
    import wheel as w

    vault = w.default_vault()
    ls = w.local_state(vault)
    url = "/machines/?tab=wheel"
    out = {}
    if ls["state"] == "stuck":
        out[f"wheel:stuck:{ls.get('error')}"] = {
            "title": f"Wheel handover stuck: {ls.get('error') or 'see Machines'}", "body": None, "url": url, "push": True}
        return out
    if w.holds(vault):
        ask, job = ls.get("ask"), ls.get("job")
        if ls["state"] == "idle" and ask:
            out[f"wheel:ask:{ask['from']}:{ask['number']}"] = {
                "title": f"{w.label(ask['from'])} wants the wheel. Hand over?", "body": None, "url": url, "push": True}
        elif ls["state"] == "releasing" and job:
            out[f"wheel:job:{job['name']}"] = {
                "title": f"A job is still running ({job['name']}). Keep waiting, or hand over now?",
                "body": None, "url": url, "push": True}
        elif ls["state"] == "taken_offline" and ls.get("error"):  # the record went out on top; main waits for /merge
            own = w.read_record(vault / "data" / "wheel.json") or {}
            out[f"wheel:merge:{own.get('number')}"] = {
                "title": "Merge needed: taken offline while the other machine kept saving",
                "body": ls["error"], "url": url, "push": True}
        return out
    own = w.read_record(vault / "data" / "wheel.json")
    holder = w.label(own["holder"]) if own else "The other machine"
    ans, scan = ls.get("answer"), ls.get("scan")
    if ls["state"] == "idle" and ans and ans.get("no"):
        out[f"wheel:no:{ans['at']}"] = {"title": f"{w.label(ans['from'])} said no", "body": None, "url": url, "push": True}
    elif ls["state"] == "asking" and scan and not ans:
        out[f"wheel:scan:{scan['heads']}"] = {
            "title": f"{holder} finished handing over at {scan['at']}, its data arrived. Take the wheel?",
            "body": None, "url": url, "push": True}
    return out


AUTOSYNC_RUNS = 2       # a one-run refusal (a hook, a sleep) fixes itself and never rings
AUTOSYNC_MINUTES = 60


def autosync(now=None) -> dict:
    """A row and phone push per repo whose automatic save has been refused at least twice and for
    over an hour (bin/vault-autosync writes the record; a lock left in vault-code went unseen for
    five weeks, 2026-11-11 to 2026-12-15). No link: the reason is in the row, the detail in the log.
    No Hub module, so the bell shows a plain dot."""
    import json
    import os
    from pathlib import Path

    now = now or datetime.now(timezone.utc)
    path = Path(os.environ.get("VAULT_AUTOSYNC_STATE") or Path.home() / ".local" / "state") / "vault-autosync-sent.json"
    if not path.exists():
        return {}
    data = json.loads(path.read_text())  # malformed raises, so reconcile() keeps the last rows
    if not isinstance(data, dict):
        raise ValueError("vault-autosync-sent.json is not an object")

    def hm(d: datetime) -> str:
        local = d.astimezone()
        return local.strftime("%H:%M") if local.date() == now.astimezone().date() else local.strftime("%b %-d %H:%M")

    out = {}
    for name, e in data.items():
        since, last = _utc(e["since"]), _utc(e["last"])
        if e.get("runs", 0) < AUTOSYNC_RUNS or now - since < timedelta(minutes=AUTOSYNC_MINUTES):
            continue
        out[f"autosync:{name}:{e['since']}"] = {
            "title": f"Automatic save blocked: {name} since {hm(since)}",
            "body": f"{e.get('reason') or 'refused'}. Last tried {hm(last)}.", "push": True}
    return out


SOURCES = {"mail": mail, "automations": automations, "trips": trips, "jobs": jobs, "workbench": workbench,
           "merges": merges, "wheel": wheel, "purchases": purchases, "autosync": autosync}


def reconcile(conn, sources=None) -> dict:
    """Sync every source; one that raises is logged and left as it was."""
    counts = {}
    for name, fn in (sources or SOURCES).items():
        t = time.monotonic()
        try:
            counts[name] = db.sync(name, fn(), conn=conn) | {"ms": round((time.monotonic() - t) * 1000)}
        except Exception as e:  # noqa: BLE001 - a broken source (or a locked store) must not stop the others
            log.warning("notify source %s skipped: %s: %s", name, type(e).__name__, e)
    return counts
