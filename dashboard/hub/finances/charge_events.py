"""Ties a bank charge to the calendar event it belongs to, only on proof.

A wrong tie reads as fact on the Finances page, so every rule here answers one proven event or
nothing. The first rule that finds any event decides: two events that fit leave the charge blank and
no later rule is tried. The bank date only limits which events are looked at, it is never read as the
day of the charge. Rules, in order (docs/specs/2026-12-21-charge-events-design.md, "Proof rules"):

  ride  the ride's receipt (company, amount, time) has the event's address at the right end
  shop  the shop's name is a phrase in the event's title or its place
  job   food or supplies whose memo names one job that had one shift then

A charge is a dict: uid, date (bank date, ISO), amount_cents (negative for spend), payee (clean name
or ''), raw (bank text), category, category_group, memo, pending, deleted, transfer, split.
An event is a row of gcal.range_events. The rules read and write nothing; run() below reads the calendar
and the mail copy, and writes through automations.api.finance_apply. The bank sync job calls it.

  cd dashboard/hub && python3 -m finances.charge_events --dry-run [--days N] [--json PATH]
"""
import json
import logging
import re
from contextlib import closing
from calendar import month_name
from datetime import date, datetime, time, timedelta
from html import unescape
from typing import NamedTuple

from finances import autocat, book  # noqa: F401 - run as a command, autocat puts dashboard/ on the path

logger = logging.getLogger(__name__)


class Ride(NamedTuple):
    company: str
    cents: int
    pickup_at: datetime  # wall clock where the ride was
    pickup: str
    dropoff_at: datetime
    dropoff: str


class Tie(NamedTuple):
    event: dict  # calendar_id, event_id, title, start, color, location
    rule: str  # receipt, ride, shop or job
    reason: str  # one sentence he reads on the page


# --- which charges are looked at ---------------------------------------------

SKIP_GROUPS = {"Subscriptions", "Digital", "Internal Master Category", "Credit Card Payments"}
SKIP_CATEGORIES = {"Fees & Interest", "Sapphire Pref. Fee", "Taxes"}
DELIVERY = re.compile(r"door ?dash|\buber\W*eats|grubhub|\bseamless\b|instacart|\bcaviar\b|postmates|^\s*dd\s*\*", re.I)
COMPANIES = {"uber": r"\buber\b", "lyft": r"\blyft\b", "empower": r"\bempower\b", "citi bike": r"\bciti ?bik"}


def _text(charge, key) -> str:
    return str(charge.get(key) or "")


def eligible(charge) -> bool:
    """Posted, categorised spending that could have happened at an event."""
    cents = charge.get("amount_cents")
    return (isinstance(cents, int) and cents < 0
            and not (charge.get("deleted") or charge.get("transfer") or charge.get("pending"))
            and bool(charge.get("split") or charge.get("category"))
            and charge.get("category_group") not in SKIP_GROUPS
            and charge.get("category") not in SKIP_CATEGORIES
            and not DELIVERY.search(_text(charge, "payee")) and not DELIVERY.search(_text(charge, "raw")))


CHARGE_SQL = """
SELECT t.uid, t.date, t.amount_cents, COALESCE(p.short_name, p.name, ''), t.raw_description, c.name, g.name,
       t.memo, t.pending, t.deleted, t.transfer_account_id IS NOT NULL,
       EXISTS (SELECT 1 FROM split s WHERE s.txn_id = t.id)
FROM txn t
LEFT JOIN payee p ON p.id = t.payee_id
LEFT JOIN category c ON c.id = t.category_id
LEFT JOIN category_group g ON g.id = c.group_id
WHERE t.date >= ?
ORDER BY t.date, t.id
"""
CHARGE_KEYS = ("uid", "date", "amount_cents", "payee", "raw", "category", "category_group",
               "memo", "pending", "deleted", "transfer", "split")


def charges(conn, since: str) -> list[dict]:
    """Every row of an open book on or after since, as the charge dicts match() takes."""
    return [dict(zip(CHARGE_KEYS, r)) for r in conn.execute(CHARGE_SQL, (since,))]


# --- ride receipts -----------------------------------------------------------

SENDERS = {"noreply@uber.com": "uber", "no-reply@lyftmail.com": "lyft", "noreply@rideempower.com": "empower",
           "no-reply@updates.citibikenyc.com": "citi bike"}
CLOCK = r"(\d{1,2}:\d\d ?[AaPp][Mm])"
DAY = r"([A-Za-z]{3,9} \d{1,2}, 20\d\d)"
USD = r"\$(\d[\d,]*\.\d\d)(?!\d)"  # no \b: older Uber mail runs the total into the date, "$14.79October 2, 2025"


def _at(day: str, clock: str) -> datetime:
    """'NOVEMBER 21, 2026' or 'Nov 21, 2026', and '12:10 am'."""
    month, rest = day.split(" ", 1)
    return datetime.strptime(f"{month[:3]} {rest} {clock.replace(' ', '').upper()}", "%b %d, %Y %I:%M%p")


def _uber(x):
    day = re.search(DAY + r"(?: / " + CLOCK + ")?", x)
    total = re.search(r"\bTotal / " + USD, x)
    # Newer mail prints the stops twice. Stops in between are not the drop-off, so it is the last one.
    stops = list(dict.fromkeys(
        (clock, place) for clock, place in re.findall(CLOCK + r" / ([^/]{8,120}?) /", x)
        if "," in place and "$" not in place and re.search(r"\d", place) and not re.search(r"\d:\d\d", place)))
    if not (day and total and len(stops) >= 2):
        return None
    start = _at(day[1], stops[0][0])
    # The printed clock is when he asked for the car: asked before midnight, picked up after it.
    if day[2] and _at(day[1], day[2]) - start > timedelta(hours=12):
        start += timedelta(days=1)
    # A parcel he sent, not a ride he took. It keeps its place in the count, so a ride at the same price
    # is not picked for its charge, but with no addresses it can never tie.
    parcel = re.search(r"/ Courier\b", x)
    return total[1], start, "" if parcel else stops[0][1], stops[-1][0], "" if parcel else stops[-1][1]


def _lyft(x):
    day = re.search(r"\bON " + DAY + " AT ", x)
    total = re.search(r"Thanks for riding with (?:(?!Your trip).)*?/ [^/$]+ / " + USD, x)
    trip = re.search("Pickup " + CLOCK + r" / ([^/]+) / .*?Drop-off " + CLOCK + r" / ([^/]+) /", x)
    return day and total and trip and (total[1], _at(day[1], trip[1]), trip[2], trip[3], trip[4])


def _empower(x):
    trip = re.search(r"on (\d+/\d+/\d{4}) at " + CLOCK + r".*?Duration: (\d+) min.*?"
                     r"Pickup location: ([^/]+) / Dropoff location: ([^/]+) /", x)
    total = re.search(r"\bTotal / " + USD, x)
    if not (trip and total):
        return None
    start = datetime.strptime(trip[1] + trip[2].replace(" ", "").upper(), "%m/%d/%Y%I:%M%p")
    end = start + timedelta(minutes=int(trip[3]))
    return total[1], start, trip[4], end.strftime("%I:%M%p"), trip[5]


def _citi_bike(x):
    day = re.search(DAY, x)
    total = re.search("Bike ride total: " + USD, x)
    trip = re.search(r"Your Trip / ([^/]+) / Start / " + CLOCK + r" / ([^/]+) / End / " + CLOCK, x)
    return day and total and trip and (total[1], _at(day[1], trip[2]), trip[1], trip[4], trip[3])


READERS = {"uber": _uber, "lyft": _lyft, "empower": _empower, "citi bike": _citi_bike}


def read_ride(company: str, subject: str, body: str) -> Ride | None:
    """The ride on one receipt, or None for any mail that does not read cleanly as one."""
    if company == "uber" and "trip" not in (subject or "").lower():
        return None  # Uber Eats mail also has two clock times and two addresses
    lines = (re.sub(r"[\s\u200c\u034f]+", " ", s).strip() for s in unescape(body or "").splitlines())
    try:
        got = READERS[company](" / ".join(s for s in lines if s) + " /")
        if not got:
            return None
        total, start, pickup, end_clock, dropoff = got
        end = _at(start.strftime("%b %d, %Y"), end_clock)
    except ValueError:  # an impossible date or clock
        return None
    if end < start:
        end += timedelta(days=1)
    return Ride(company, round(float(total.replace(",", "")) * 100), start, pickup.strip(), end, dropoff.strip())


def rides(mail_conn, since: str) -> list[Ride]:
    """Every ride receipt mailed on or after since. One ride mailed twice (summary, then receipt) is one ride.
    Start a week before the first charge: a missing receipt can make another at the same price look like the only one."""
    lo = int(datetime.fromisoformat(since).timestamp() * 1000)
    marks = ",".join("?" * len(SENDERS))
    rows = mail_conn.execute(
        # body_text is filled from the HTML when a mail has no plain part (mail/gmail_sync.py)
        f"SELECT from_addr, subject, body_text FROM message WHERE from_addr IN ({marks}) "  # noqa: S608 - placeholders only
        "AND internal_date >= ? ORDER BY internal_date", (*SENDERS, lo))
    found = (read_ride(SENDERS[sender], subject, body) for sender, subject, body in rows)
    return list(dict.fromkeys(r for r in found if r))


# --- addresses ---------------------------------------------------------------

ALIASES = {
    "street": "st", "avenue": "ave", "av": "ave", "boulevard": "blvd", "road": "rd", "drive": "dr", "place": "pl",
    "lane": "ln", "parkway": "pkwy", "court": "ct", "square": "sq", "terrace": "ter", "highway": "hwy",
    "circle": "cir", "plaza": "plz", "turnpike": "tpke", "north": "n", "south": "s", "east": "e", "west": "w"}
NAMED_ALONE = {"broadway", "bowery"}  # whole street names, with no type after them
STREET_TYPES = {"st", "ave", "blvd", "rd", "dr", "pl", "ln", "pkwy", "ct", "sq", "ter", "hwy", "cir", "plz",
                "tpke", "way"} | NAMED_ALONE
DIRECTIONS = {"n", "s", "e", "w", "ne", "nw", "se", "sw"}
UNIT = re.compile(r"\s*(?:#|\b(?:ste|suite|unit|apt|fl|floor|rm|room|bldg|building)\b).*", re.I)
# States wholly on New York time. One split between zones (FL, MI, IN, KY, TN) counts as outside.
NY_TIME = {"ny", "nj", "ct", "pa", "ma", "ri", "vt", "nh", "me", "de", "md", "dc", "va", "wv", "nc", "sc", "ga", "oh"}


class Address(NamedTuple):
    street: tuple  # number, then the words with the type and directions in one spelling
    state: str
    city: str
    zip: str


def _street(part: str) -> tuple | None:
    m = re.match(r"\s*(\d+(?:-\d+)?[a-z]?)\s+(.+)", UNIT.sub("", part.lower()))
    if not m:
        return None
    words = [ALIASES.get(w, re.sub(r"^(\d+)(?:st|nd|rd|th)$", r"\1", w)) for w in re.findall(r"[a-z0-9]+", m[2])]
    core = words[:-1] if words and words[-1] in DIRECTIONS else words
    if not core or core[-1] not in STREET_TYPES or (len(core) == 1 and core[0] not in NAMED_ALONE):
        return None
    return (m[1], *words)


def _address(text) -> Address | None:
    """The parts two addresses are compared on, or None when the number, street, type or state is missing."""
    parts = [p.strip() for p in str(text or "").split(",")]
    i = next((i for i, p in enumerate(parts) if _street(p)), None)
    if i is None:
        return None
    for j in range(i + 1, len(parts)):
        m = re.fullmatch(r"([A-Za-z]{2})(?:\s+(\d{5})(?:-\d{4})?)?", parts[j])
        if m:
            city = parts[j - 1].lower() if j - 1 > i else ""
            return Address(_street(parts[i]) or (), m[1].lower(),
                           "new york" if city == "new york city" else city, m[2] or "")
    return None


def _same_address(a, b) -> bool:
    """The same building, in a state on New York time (events are read in New York time, receipts are local)."""
    a, b = _address(a), _address(b)
    if not a or not b or a.street != b.street or a.state != b.state or a.state not in NY_TIME:
        return False
    return a.zip == b.zip if a.zip and b.zip else bool(a.city) and a.city == b.city


def _place_name(location) -> str:
    first = str(location or "").split(",")[0].strip()
    return "" if _street(first) else first


# --- memo dates --------------------------------------------------------------

_MONTHS = {m[:3].lower(): i for i, m in enumerate(month_name) if m}
_MONTH = "|".join(f"{m[:3]}(?:{m[3:]})?" for m in month_name if m).replace("Sep(?:", "Sep(?:t|")
MEMO_DATES = (re.compile(r"(?<![\d/.])(?P<m>\d{1,2})/(?P<d>\d{1,2})(?:/(?P<y>(?:20)?\d\d))?(?![\d/])"),
              re.compile(r"\b(?P<y>20\d\d)-(?P<m>\d\d)-(?P<d>\d\d)\b"),
              re.compile(rf"\b(?P<m>{_MONTH})\.? (?P<d>\d{{1,2}})(?:st|nd|rd|th)?\b(?:,? (?P<y>20\d\d))?", re.I))


def _memo_dates(memo: str, posted: date) -> set[date]:
    """The dates written in a memo. One with no year is the latest that is not after the bank date."""
    out = set()
    for pattern in MEMO_DATES:
        for m in pattern.finditer(memo):
            month = _MONTHS.get(m["m"][:3].lower()) or int(m["m"])
            years = [int(m["y"]) % 100 + 2000] if m["y"] else [posted.year, posted.year - 1]
            for year in years:
                try:
                    day = date(year, month, int(m["d"]))
                except ValueError:
                    continue
                if m["y"] or day <= posted:
                    out.add(day)
                    break
    return out


# --- the rules ---------------------------------------------------------------

LONGEST_EVENT = timedelta(hours=16)
RIDE_GAP = timedelta(minutes=90)
MEMO_GAP = timedelta(minutes=20)
HEDGE = re.compile(r"\?|\b(?:likely|maybe|probably|possibly|might)\b", re.I)
# Work expenses is where milk and cups bought for a job sit; a fare or a ride can sit there too.
NOT_SUPPLIES = re.compile(r"\bmta\b|omny|\bpath\b|\bsubway\b|\bfares?\b|\brides?\b|deliver|" + DELIVERY.pattern, re.I)
SHIFT = re.compile(r"shift|barback|prep", re.I)
JOBS = {"juniper": r"\bj ?(?:and|&) ?c\b|\bjade (?:and|&) sorrel\b", "salud": r"\bsalud\b", "loulou": r"\bloulou\b"}
# Words that do not make a shop's name by themselves.
COMMON = set("the and new york ny usa st ave to from for with home shift ride street nyc of in at a an brooklyn food "
             "order plus tax tip no my on via by check payment square co llc inc cafe restaurant kitchen market city "
             "bar".split())


def _words(text) -> str:
    """Lower-case words padded with spaces, so a phrase matches on whole words. An & that starts a word
    stays on it: &pizza is a shop, and "Drinks and pizza" is not that shop."""
    s = re.sub(r"['\u2019]", "", unescape(str(text or "")).lower())
    s = re.sub(r"(?<=\w)&|&(?!\w)", " and ", s)
    return f" {' '.join(re.findall(r'&?[a-z0-9]+', s))} "


def _shop(charge) -> str:
    """The shop's name as a phrase, or '' when it is too short or common to mean one shop."""
    name = re.sub(r"^\s*(?:tst|sq|sp)\b[\s*]*|#\s*\d+", "", _text(charge, "payee") or _text(charge, "raw"), flags=re.I)
    phrase = _words(name)
    return phrase if len("".join(w for w in phrase.split() if w not in COMMON)) > 3 else ""


def _timed(events) -> list[tuple[dict, datetime, datetime]]:
    """Events with a start and end on the clock. All-day and very long ones cover everything, so prove nothing."""
    out = []
    for e in events or []:
        try:
            start, end = datetime.fromisoformat(e["ny_start"]), datetime.fromisoformat(e["ny_end"])
        except (KeyError, TypeError, ValueError):
            continue
        if not e.get("all_day") and timedelta(0) <= end - start <= LONGEST_EVENT:
            out.append((e, start, end))
    return out


def _find_ride(charge, company, posted, all_rides) -> Ride | None:
    """The one receipt for this charge. A bank row has no clock time, so the memo's is used when it has one."""
    window = [posted - timedelta(days=n) for n in range(4)]
    fits = [r for r in all_rides if r.company == company and r.cents == -charge["amount_cents"]]
    memo = _text(charge, "memo")
    clock = re.search(r"\b(\d{1,2}):(\d\d) ?([ap])\.?m\b", memo, re.I)
    if clock:
        hour, minute = int(clock[1]), int(clock[2])
        if not (1 <= hour <= 12 and minute < 60):
            return None
        at = time(hour % 12 + (12 if clock[3].lower() == "p" else 0), minute)
        times = [datetime.combine(d, at) for d in _memo_dates(memo, posted) or window]
        fits = [r for r in fits if any(abs(r.pickup_at - t) <= MEMO_GAP for t in times)]
    else:
        fits = [r for r in fits if r.pickup_at.date() in window]
    return fits[0] if len(fits) == 1 else None


def _by_ride(ride, timed):
    for e, start, end in timed:
        if abs(ride.dropoff_at - start) <= RIDE_GAP and _same_address(ride.dropoff, e.get("location")):
            yield e, "The ride receipt drops off at the event's address around its start"
        elif abs(ride.pickup_at - end) <= RIDE_GAP and _same_address(ride.pickup, e.get("location")):
            yield e, "The ride receipt picks up at the event's address around its end"


def _by_shop(charge, near):
    shop = _shop(charge)
    for e in near if shop else ():
        title = _words(e.get("summary"))
        # one word can be an ordinary one ("Target" in "Hit savings target"), so it must be the whole title
        if title == shop or (" " in shop.strip() and shop in title):
            yield e, "Shop name is in the event's title"
        elif shop in _words(_place_name(e.get("location"))):
            yield e, "Shop name is the event's place"


def _by_job(charge, near, posted):
    memo = _text(charge, "memo")
    said = " ".join(_text(charge, k) for k in ("payee", "raw", "memo"))
    if not (charge.get("category_group") == "Food" or charge.get("category") == "Work expenses"):
        return
    jobs = [job for job, pattern in JOBS.items() if re.search(pattern, memo, re.I)]
    if len(jobs) != 1 or HEDGE.search(memo) or NOT_SUPPLIES.search(said):
        return
    days = _memo_dates(memo, posted)
    for e in near:
        where = f"{e.get('summary') or ''} {e.get('location') or ''}".lower()
        if SHIFT.search(e.get("summary") or "") and jobs[0] in where and (not days or e["ny_start"][:10] in map(str, days)):
            yield e, "The memo names this job and " + ("the date of this shift" if days else "it had one shift in those days")


def match(charge, events, all_rides) -> Tie | None:
    """The one event this charge is proven to belong to, or None."""
    try:
        posted = date.fromisoformat(charge["date"])
    except (KeyError, TypeError, ValueError):
        return None
    if not eligible(charge):
        return None
    timed = _timed(events)
    said = f"{_text(charge, 'payee')} {_text(charge, 'raw')}"
    company = next((c for c, pattern in COMPANIES.items() if re.search(pattern, said, re.I)), None)
    ride = None
    if company:  # "Uber" in an event's title does not say which ride, so a ride is proven by its receipt alone
        ride = _find_ride(charge, company, posted, all_rides or [])
        rules = {"ride": _by_ride(ride, timed) if ride else ()}
    else:
        near = [e for e, start, _ in timed if timedelta(0) <= posted - start.date() <= timedelta(days=2)]
        rules = {"shop": _by_shop(charge, near), "job": _by_job(charge, near, posted)}
    for rule, found in rules.items():
        hits = list(found)
        if hits:
            if len(hits) > 1:
                return None
            e, reason = hits[0]
            return Tie({"calendar_id": e.get("calendar_id"), "event_id": e.get("id"), **_saved(e)}, rule, reason)
    return None


def _saved(e) -> dict:
    """What a charge keeps of a calendar row."""
    return {"title": e.get("summary"), "start": e.get("ny_start"), "color": e.get("color"), "location": e.get("location") or None}


# --- the run -----------------------------------------------------------------

def events_between(lo: date, hi: date) -> list[dict]:
    """Every calendar event from lo to hi, each once, also when it is on two of his calendars: the copies share
    one id, and two hits would prove nothing. The reader takes 62 days at a time."""
    import gcal
    found = {}
    while lo <= hi:
        end = min(lo + timedelta(days=61), hi)
        for e in gcal.range_events(str(lo), str(end)):
            if not e.get("busy_only"):  # a calendar that only shows busy times cannot be read back by find_events
                found.setdefault(e["id"], e)
        lo = end + timedelta(days=1)
    return list(found.values())


def _untied(c, since: str) -> list[dict]:
    """Charges that could have an event and whose event nobody has decided, him clearing it included."""
    rows = [r for r in charges(c, since) if eligible(r)]
    seen = book.get_contexts(c, [r["uid"] for r in rows])
    return [r for r in rows if not seen.get(r["uid"], {}).get("event_by")]


_COPY = re.compile(r"_\d{8}(T\d{6}Z)?$")  # the end of a repeating event's copy's id: its first planned time


def recheck(event_id: str | None = None) -> int:
    """Make the saved copy of every tied event what Google has now, read by id, or mark it gone. A copy of a repeating
    event is never marked gone: moving the series in time gives its copies new ids, so not finding one proves nothing.
    With an event id, only that one and the other copies of its repeating event. The one place that does this: the bank sync, each
    calendar route and undo all call it, and what it could not read stays as it was until the next call.
    Never raises. Returns the charges written."""
    try:
        import gcal
        with book._conn() as c:
            if not book.has_context(c):
                return 0
            tied = dict(c.execute("SELECT event_id, calendar_id FROM txn_context WHERE event_id IS NOT NULL").fetchall())
        if event_id:
            series = _COPY.sub("", event_id)
            tied = {i: cal for i, cal in tied.items() if i in (event_id, series) or i.startswith(series + "_")}
        if not tied:
            return 0
        found, failed = gcal.find_events(tied)
        if failed:
            logger.warning("%d tied events could not be read, first: %s", len(failed), next(iter(failed.values())))
        return sum(book.event_seen(e["_row"]["calendar_id"] if e else tied[i], i, _saved(e["_row"]) if e else None)
                   for i, e in found.items() if e or not _COPY.search(i))
    except Exception:  # offline, or a book this machine may only read: the calendar action itself went through
        logger.warning("tied events not brought up to date", exc_info=True)
        return 0


def write(ties: list[dict]) -> dict:
    """Save run()'s list lines as logged decisions, filling only charges nobody has decided meanwhile."""
    from automations.api import finance_apply
    got = []
    for t in ties:
        res, _ = finance_apply({"uid": t["uid"], "event": {**t["event"], "reason": t["reason"]}}, made_by="auto", fill_only=True, reason=t["reason"])
        got.append((res.get("fields") or {}).get("event", "failed"))
    return {"tied": got.count("applied"), "failed": got.count("failed")}


def run(days=45, dry_run=False) -> dict:
    """Tie every untied charge of the last `days` that a rule proves. Looking back 45 days each time catches
    a late receipt and an outage without remembering the last good run. Events already tied are brought up to date.
    "list" holds one line per tie, "blank" counts the charges no rule could place."""
    since = str(date.today() - timedelta(days=days))
    with book._conn() as c:
        if not dry_run and not book.has_context(c):
            return {"status": "skipped", "reason": "the book has no table for events yet"}
        todo = _untied(c, since)
    out = {"status": "ok", "considered": len(todo), "tied": 0, "failed": 0, "blank": 0, "list": []}
    lo = date.fromisoformat(since) - timedelta(days=7)
    try:
        events = events_between(lo, date.today() + timedelta(days=1))
    except Exception as e:  # noqa: BLE001 - offline, signed out or a Google error: the next sync tries again
        return {**out, "status": "skipped", "reason": f"the calendar could not be read: {e}"}
    if not dry_run:
        recheck()
    from mail import db as mail_db
    with closing(mail_db.connect()) as m:
        receipts = rides(m, str(lo))
    for r in todo:
        tie = match(r, events, receipts)
        if tie:
            out["list"].append({**{k: r[k] for k in ("uid", "date", "amount_cents", "payee", "raw", "memo")}, **tie._asdict()})
    out["blank"] = len(todo) - len(out["list"])
    out.update({"tied": len(out["list"])} if dry_run else write(out["list"]))
    return out


if __name__ == "__main__":
    import argparse
    from pathlib import Path
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--days", type=int, default=45)
    ap.add_argument("--json", type=Path, help="write the full result here")
    a = ap.parse_args()
    got = run(a.days, a.dry_run)
    if a.json:
        a.json.write_text(json.dumps(got, indent=1, ensure_ascii=False))
    for t in got.get("list", []):
        print(f"{t['date']} {t['amount_cents'] / 100:+9.2f} {(t['payee'] or t['raw'])[:28]:28} -> {t['event']['title']} "
              f"{t['event']['start'][:16]} ({t['rule']})")
    print(json.dumps({k: v for k, v in got.items() if k != "list"}))
