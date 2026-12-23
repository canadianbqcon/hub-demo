"""Gold Pass and event discounts: the time and cost an upgrade really has at a given start."""
import json
import math
import re
from datetime import datetime, timedelta, timezone
from fractions import Fraction


def tier(value):
    """Validate a Gold Pass tier for saving: blank -> None (counts as 0), else a finite number 0..100."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, bool):
        raise ValueError("Tier must be a number from 0 to 100")
    try:
        t = float(value)
    except (TypeError, ValueError):
        raise ValueError("Tier must be a number from 0 to 100") from None
    if not math.isfinite(t) or not 0 <= t <= 100:
        raise ValueError("Tier must be a number from 0 to 100")
    return t


# A Gold Pass tier lasts one season: the calendar month, turning over at 08:00 UTC on the 1st (migration 027's
# default stamps it on every write). Every read of modifier adds this, so last season's pick reads as blank.
THIS_SEASON = "season = strftime('%Y-%m', 'now', '-8 hours')"


def _season(t):
    return (t - timedelta(hours=8)).strftime("%Y-%m")


def tiers(c, account):
    """{facility: tier} for this season only."""
    return {r[0]: r[1] for r in c.execute(f"SELECT facility, tier FROM modifier WHERE tag = ? AND {THIS_SEASON}", (account,))}  # noqa: S608  # only code constants are interpolated, values bound


def table(c, account):
    """The village's Gold Pass tiers and every event, read once. A caller pricing many items passes it to
    effective(): each read is a disk round trip on /mnt/c, and ~600 per village poll took 3-7 s (2026-11-27)."""
    tiers_ = tiers(c, account)
    evs = [{**dict(e), "resources": json.loads(e["resources"]), "excludes": json.loads(e["excludes"])}
           for e in c.execute("SELECT * FROM event")]
    return tiers_, evs


def effective(c, item, at, account, tab=None):
    """item = {facility, resource, cls, secs, cost, th}; at = db.FMT string; account = tag; tab = table(c, account).
    Cuts multiply: product of (1 - cut/100), separately for time and cost. The Gold Pass tier cuts both (his word
    2026-11-16: "the gold pass boosts applies to costs not just timers"). Rounding is the game's (Clash wiki,
    Season Challenges, "Builder and Research Boosts"; his in-game 7d 13h 59m on a 9d 12h upgrade at 20%,
    2026-12-08): see cut_secs; cost fractions round up. The tier stops at the season's end: a start after the 1st has
    no pass until he picks that season's. Events are rounded the same way (assumed, not checked)."""
    tiers, evs = tab or table(c, account)
    t = k = Fraction(1)
    tier_ = tiers.get(item["facility"])
    if tier_ and _season(datetime.fromisoformat(at)) <= _season(datetime.now(timezone.utc)):
        t = k = 1 - Fraction(str(tier_)) / 100
    for e in evs:
        if (e["starts_at"] <= at < e["ends_at"] and item["resource"] in e["resources"] and item["cls"] not in e["excludes"]
                and item["th"] >= e["th_min"]):
            t *= 1 - Fraction(str(e["time_cut"])) / 100
            k *= 1 - Fraction(str(e["cost_cut"])) / 100
    return {"secs": cut_secs(item["secs"], t), "cost": math.ceil(item["cost"] * k)}


def cut_secs(secs, t):
    """The game's discounted length, judged on the uncut length: over 1 day rounds down to the hour, 30 min to
    1 day down to 10 minutes, under 30 min only fractional seconds round up. No cut, no rounding."""
    if t == 1:
        return secs
    x = secs * t
    step = 3600 if secs > 86400 else 600 if secs >= 1800 else None
    return math.floor(x / step) * step if step else math.ceil(x)


def seed_hammer_jam(c):
    c.execute("INSERT OR IGNORE INTO event (name, starts_at, ends_at, time_cut, cost_cut, resources, excludes, th_min, source)"
              " VALUES ('Hammer Jam', '2026-11-01T08:00:00Z', '2026-11-16T08:00:00Z', 50, 50, ?, ?, 3, ?)",
              (json.dumps(["Gold", "Elixir", "Dark Elixir"]), json.dumps(["supercharge", "crafted"]),
               "Supercell Hammer Jam announcement"))


_JAMS = r"(?:Summer|Winter|Spring|Autumn|Fall|Hammer|Builder|Lab|Pet|Spell|Hero|Troop|Clash|Halloween|Anniversary) Jam"
_MON = r"(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?"
_AT = r"\s*(?:,|at)?\s*(\d{1,2}):(\d\d)\s*UTC"
# a date needs its own stated UTC time; a window without both times is not parsed (no invented hours)
_WIN = re.compile(_MON + r"\s+(\d{1,2})(?:,?\s*(\d{4}))?" + _AT + r"\s*(?:to|until|through|-|–)\s*" + _MON
                  + r"\s+(\d{1,2})(?:,?\s*(\d{4}))?" + _AT, re.I)
_RES = (("Gold", r"\bGold\b"), ("Elixir", r"(?<!Dark )\bElixir\b"), ("Dark Elixir", r"\bDark Elixir\b"))


def parse_jam(title, text, posted_on):
    """Event dict from release-notes text, or None. Only a named jam with a dated, timed window creates an event;
    cuts and resources are taken only when stated (0 and [] otherwise)."""
    blob = f"{title}\n{text}"
    name = re.search(_JAMS, blob, re.I)
    w = _WIN.search(blob)
    if not (name and w):
        return None
    mon = {m: i + 1 for i, m in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split())}
    y0 = int(posted_on[:4])
    try:
        a = datetime(int(w[3] or y0), mon[w[1][:3].lower()], int(w[2]), int(w[4]), int(w[5]))
        b = datetime(int(w[8] or w[3] or y0), mon[w[6][:3].lower()], int(w[7]), int(w[9]), int(w[10]))
    except ValueError:
        return None
    if not w[3] and not w[8] and b < a:  # a window across New Year, year not stated
        b = b.replace(year=b.year + 1)
    if b <= a:
        return None
    def cut(word):
        return next((float(x) for x in re.findall(r"(\d+(?:\.\d+)?)\s*%\s+(?:\w+\s+){0,3}" + word, blob, re.I)), 0.0)
    fmt = "%Y-%m-%dT%H:%M:%SZ"
    return {"name": " ".join(w_.capitalize() for w_ in name[0].split()), "starts_at": a.strftime(fmt), "ends_at": b.strftime(fmt),
            "time_cut": cut("time"), "cost_cut": cut("cost"),
            "resources": [r for r, pat in _RES if re.search(pat, blob)], "source": "release-notes"}


_MONTHS: list[str] = list("january february march april may june july august september october november december".split())
_CAL = re.compile(r"^\s*(" + "|".join(_MONTHS) + r")\s+(\d{1,2})(?:\s*[-–]\s*(?:(" + "|".join(_MONTHS)
                  + r")\s+)?(\d{1,2}))?\s*:\s*(.+?)\.?\s*$", re.I)
_KINDS = (("cwl", r"\bClan War Leagues?\b|\bCWL\b"), ("clan-games", r"\bClan Games\b"), ("jam", r"\bJam\b"))


def _day(y, m, d):
    # ponytail: the calendar gives dates only; game days turn over at 08:00 UTC, so a listed day runs 08:00 to 08:00
    return datetime(y, m, d, 8).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_calendar(lines, posted_on):
    """Supercell's month calendar lines ("November 1-10: November Clan War League.") -> CWL, Clan Games and jam rows.
    The last listed day counts in full, so a window ends 08:00 UTC the day after it."""
    out, y0 = [], int(posted_on[:4])
    for line in lines:
        m = _CAL.match(line)
        if not m:
            continue
        name = re.split(r"[.!]\s", m[5], maxsplit=1)[0].strip()  # the post runs a blurb on after the title
        kind = next((k for k, pat in _KINDS if re.search(pat, name, re.I)), None)
        if not kind:
            continue
        ma = _MONTHS.index(m[1].lower()) + 1
        mb = _MONTHS.index(m[3].lower()) + 1 if m[3] else ma
        try:
            a = datetime(y0, ma, int(m[2]))
            b = datetime(y0 + (mb < ma), mb, int(m[4] or m[2]))
        except ValueError:
            continue
        b = b.fromordinal(b.toordinal() + 1)
        if b <= a:
            continue
        out.append({"name": name, "kind": kind, "starts_at": _day(a.year, a.month, a.day),
                    "ends_at": _day(b.year, b.month, b.day)})
    return out


def usual_windows(y, m):
    """The fixed monthly schedule, used for a month whose calendar post is not out yet:
    CWL sign-up opens the 1st and wars run through the 10th; Clan Games run the 22nd to the 28th."""
    return [{"name": "Clan War League", "kind": "cwl", "starts_at": _day(y, m, 1), "ends_at": _day(y, m, 11)},
            {"name": "Clan Games", "kind": "clan-games", "starts_at": _day(y, m, 22), "ends_at": _day(y, m, 29)}]


def sync_release_notes(c):
    """Idempotent: one event row per parseable jam post . A row of that name whose window overlaps
    wins (the seeded Hammer Jam, a repeat run); a later year's jam is its own row."""
    for p in c.execute("SELECT slug, title, posted_on FROM blog_post WHERE classify_state = 'done'").fetchall():
        text = "\n".join(r[0] for r in c.execute("SELECT text FROM patch_change WHERE slug = ? UNION ALL "
                                                 "SELECT text FROM patch_note WHERE slug = ?", (p[0], p[0])))
        e = parse_jam(p[1], text, p[2])
        if e and not c.execute("SELECT 1 FROM event WHERE name=? AND starts_at < ? AND ends_at > ?",
                               (e["name"], e["ends_at"], e["starts_at"])).fetchone():
            c.execute("INSERT OR IGNORE INTO event (name, starts_at, ends_at, time_cut, cost_cut, resources, excludes, th_min, source)"
                      " VALUES (?,?,?,?,?,?,'[]',0,?)", (e["name"], e["starts_at"], e["ends_at"], e["time_cut"], e["cost_cut"],
                                                         json.dumps(e["resources"]), e["source"]))
