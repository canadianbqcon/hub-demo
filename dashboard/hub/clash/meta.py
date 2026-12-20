"""Clash attack-army meta (spec docs/specs/2026-11-17-clash-meta-design.md): link safety, the store
(migration 025), movers and the API view, the TrophyCoach / clasher.app / creator-feed parsers, and the
daily job run.
"""
import re
import time
import urllib.request
import xml.etree.ElementTree as ET
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from html import unescape
from html.parser import HTMLParser
from urllib.parse import unquote, urlsplit

from . import db


class LayoutChanged(Exception):
    """A source page no longer has the shape the parser expects."""


class Blocked(Exception):
    """A source answered with a checkpoint page instead of data."""


_URLC = r"[A-Za-z0-9\-._~:/?#\[\]@!$&()*+,;=%]"  # URL-safe ASCII: an emoji, U+200B or curly quote after a link is not in it
COPY_RE = re.compile(rf"^https://link\.clashofclans\.com/{_URLC}*[?&]action=CopyArmy(?:&|\Z){_URLC}*\Z")  # \Z: $ lets a trailing
# newline through; no quote or angle bracket, so a stored link is safe even where nothing escapes it
_UNSAFE = re.compile(r"[\s\"'<>`\\]")  # the same rule for a source page url (built from an unescaped slug)


def safe_link(url, host=None):
    """The url if it is a CopyArmy link, or an https page on `host`; else None."""
    if not isinstance(url, str):
        return None
    if COPY_RE.match(url):
        return url
    if host and url.startswith(f"https://{host}/") and urlsplit(url).hostname == host and not _UNSAFE.search(url):
        return url
    return None


_ARMY = ("pos", "slug", "army", "share", "three_star", "vs_baseline", "avg_stars",  # meta_army.share_delta is unused: changes() computes it
         "avg_destruction", "battles", "page_url", "army_link", "army_link_attacks")
_CREATOR = ("video_id", "channel", "creator", "video_title", "published", "th", "army", "link")


def store_snapshot(c, source, source_date, th, meta, rows):
    """Replace the (source, source_date, th) snapshot with `rows`; return its id. All or nothing."""
    host = {"trophycoach": "trophycoach.com", "clasher": "clasher.app"}.get(source)
    c.execute("BEGIN IMMEDIATE")  # not db._begin: this commits, so it refuses to join (and end) a caller's open transaction
    try:
        for (old,) in c.execute("SELECT id FROM meta_snapshot WHERE source=? AND source_date=? AND th=?",
                                (source, source_date, th)).fetchall():
            c.execute("DELETE FROM meta_army WHERE snapshot_id=?", (old,))
            c.execute("DELETE FROM meta_snapshot WHERE id=?", (old,))
        sid = c.execute(
            "INSERT INTO meta_snapshot (source, fetched_at, source_date, th, window_label, baseline, attacks, army_count)"
            " VALUES (?,?,?,?,?,?,?,?)",
            (source, db.now(), source_date, th, meta["window_label"], meta.get("baseline"),
             meta.get("attacks"), meta.get("army_count"))).lastrowid
        for r in rows:
            v = [r.get(k) for k in _ARMY]
            v[_ARMY.index("page_url")] = safe_link(r.get("page_url"), host)
            v[_ARMY.index("army_link")] = safe_link(r.get("army_link"))
            if v[_ARMY.index("army_link")] is None:
                v[_ARMY.index("army_link_attacks")] = None  # a refused link's count describes nothing stored
            c.execute(f"INSERT INTO meta_army (snapshot_id, {', '.join(_ARMY)}) VALUES (?{',?' * len(_ARMY)})", (sid, *v))  # noqa: S608  # column names are a constant tuple, values bound
        c.commit()  # each source is its own transaction: a later source failing must not undo this one
    except Exception:
        c.rollback()  # a failed COMMIT too, so the next store's BEGIN is not refused
        raise
    return sid


def store_creators(c, rows, now):
    """Each fed video's links replace its stored ones, in description order (the view reads them by id), so a link
    the creator removed goes and a new first link reads first. first_seen is kept for a link seen before, last_seen
    moves. Unsafe links are dropped. Returns rows written."""
    n, first = 0, {}
    c.execute("BEGIN IMMEDIATE")  # same as store_snapshot: never commits a caller's open transaction
    try:
        # ponytail: a fed video whose description lost every CopyArmy link gives no rows, so its old links stay
        for vid in dict.fromkeys(r.get("video_id") for r in rows):
            first.update({(vid, link): f for link, f in c.execute(
                "SELECT link, first_seen FROM creator_army WHERE video_id=?", (vid,))})
            c.execute("DELETE FROM creator_army WHERE video_id=?", (vid,))
        for r in rows:
            link = safe_link(r.get("link"))
            if link is None:
                continue
            n += 1
            c.execute(
                f"INSERT INTO creator_army ({', '.join(_CREATOR)}, first_seen, last_seen)"  # noqa: S608  # column names are a constant tuple, values bound
                f" VALUES ({','.join('?' * len(_CREATOR))},?,?)"
                " ON CONFLICT (video_id, link) DO UPDATE SET channel=excluded.channel, creator=excluded.creator,"
                " video_title=excluded.video_title, published=excluded.published, th=excluded.th,"
                " army=excluded.army, last_seen=excluded.last_seen",
                (*[link if k == "link" else r.get(k) for k in _CREATOR], first.get((r.get("video_id"), link), now), now))
        c.commit()
    except Exception:
        c.rollback()
        raise
    return n


# ---- movers and API (Task 5) ----

def source_for(th):
    """One source per Town Hall, so history stays continuous and Town Halls never mix."""
    return "clasher" if th == 19 else "trophycoach"


def latest(c, source, th):
    """Newest snapshot row for (source, th), or None."""
    return c.execute("SELECT * FROM meta_snapshot WHERE source=? AND th=? ORDER BY source_date DESC LIMIT 1",
                     (source, th)).fetchone()


def _compare(c, source, th):
    """(latest snapshot, comparison snapshot or None, days of history). Comparison = the snapshot whose
    source_date is closest to 7 days before the latest, within 6 to 8 days; a 6-day and an 8-day tie goes to
    the older, so the change covers at least the week."""
    cur = latest(c, source, th)
    if cur is None:
        return None, None, 0
    d = date.fromisoformat(cur["source_date"])
    first = date.fromisoformat(c.execute("SELECT MIN(source_date) FROM meta_snapshot WHERE source=? AND th=?",
                                         (source, th)).fetchone()[0])
    prev = c.execute(
        "SELECT * FROM meta_snapshot WHERE source=? AND th=? AND source_date BETWEEN ? AND ?"
        " ORDER BY ABS(julianday(?) - julianday(source_date) - 7), source_date LIMIT 1",
        (source, th, (d - timedelta(days=8)).isoformat(), (d - timedelta(days=6)).isoformat(), cur["source_date"])).fetchone()
    return cur, prev, (d - first).days


def changes(c, source, th):
    """({slug: share change in points}, {slugs new since the comparison}, comparison date or None).
    A change is the stored shares' difference rounded to 0.1 (half away from zero), the precision the page shows, so a 0.03 move is 0
    and never reads as "+0.0". The shares are not rounded first: the page never shows the comparison share, and
    17.56 -> 17.64 is a real 0.08 move. A clasher row with no battle count holds the page's whole percent, too
    coarse to diff against a counted share, so it gets no change."""
    cur, prev, _ = _compare(c, source, th)
    if cur is None or prev is None:
        return {}, set(), None
    def coarse(r):
        return r["share"] is None or (source == "clasher" and r["battles"] is None)
    q = "SELECT slug, share, battles FROM meta_army WHERE snapshot_id=? ORDER BY pos, id"  # page order: movers' stable
    # sort keeps it among tied changes, so a tie at the 5-item cutoff goes to the more used army, never the alphabet
    old = {r["slug"]: r for r in c.execute(q, (prev["id"],))}
    ch, new = {}, set()
    for r in c.execute(q, (cur["id"],)):
        o = old.get(r["slug"])
        if o is None:
            new.add(r["slug"])
        elif not (coarse(r) or coarse(o)):
            d = (Decimal(str(r["share"])) - Decimal(str(o["share"]))).quantize(Decimal("0.1"), ROUND_HALF_UP)
            ch[r["slug"]] = float(d) + 0.0  # decimal, so every 0.05 rounds the same way; + 0.0 turns -0.0 into 0.0
    return ch, new, prev["source_date"]


def movers(c, source, th):
    """{up, down, dropped, since, history_days}: top 5 share gainers and losers against the 7-day comparison,
    zero changes left out. Armies in only one snapshot are never ranked: rows mark the new ones, and
    `dropped` lists the comparison's armies missing from the latest (top 5 by their old share)."""
    cur, prev, days = _compare(c, source, th)
    ch, _, since = changes(c, source, th)
    if cur is None:
        return {"up": [], "down": [], "dropped": [], "since": None, "history_days": 0}
    info = {r["slug"]: r for r in c.execute("SELECT slug, army, share, page_url FROM meta_army WHERE snapshot_id=?", (cur["id"],))}
    def item(s):
        return {"slug": s, "army": info[s]["army"], "share": info[s]["share"], "change": ch[s], "page_url": info[s]["page_url"]}
    up = sorted((s for s, v in ch.items() if v > 0), key=lambda s: -ch[s])[:5]
    down = sorted((s for s, v in ch.items() if v < 0), key=lambda s: ch[s])[:5]
    gone = [] if prev is None else [dict(r) for r in c.execute(
        "SELECT slug, army, share, page_url FROM meta_army WHERE snapshot_id=? ORDER BY share DESC, pos", (prev["id"],))
        if r["slug"] not in info][:5]
    return {"up": [item(s) for s in up], "down": [item(s) for s in down], "dropped": gone, "since": since, "history_days": days}


def utc_today():
    """Today in UTC, the calendar every stored source_date uses (db.now())."""
    return date.fromisoformat(db.now()[:10])


_ROW_KEYS = {
    "trophycoach": ("pos", "slug", "army", "share", "three_star", "vs_baseline", "avg_stars", "battles", "page_url"),
    "clasher": ("pos", "slug", "army", "share", "avg_destruction", "battles", "page_url", "army_link", "army_link_attacks"),
}


def view(c, th):
    """The /clash/api/meta payload minus the village picker fields, for one Town Hall. Every read below
    shares one snapshot of the database: the daily job replaces today's snapshot (delete, then insert)
    and a request reading between two of these queries would mix the old id with the new one."""
    own = not c.in_transaction
    if own:
        c.execute("BEGIN")  # deferred: a read transaction, takes no write lock
    try:
        return _view(c, th)
    finally:
        if own:
            c.rollback()  # nothing written; ends the read


def _view(c, th):
    source = source_for(th)
    ths = [r[0] for r in c.execute(
        "SELECT DISTINCT th FROM meta_snapshot WHERE source = CASE WHEN th=19 THEN 'clasher' ELSE 'trophycoach' END ORDER BY th")]
    cur = latest(c, source, th)
    out = {"th": th, "ths": ths, "source": source, "window_label": None, "baseline": None, "attacks": None,
           "army_count": None, "last_good": None, "stale": False, "rows": [], "fetched_at": None,
           "movers": movers(c, source, th)}
    if cur:
        ch, new, _ = changes(c, source, th)
        rows = []
        for r in c.execute("SELECT * FROM meta_army WHERE snapshot_id=? ORDER BY pos, id", (cur["id"],)):
            d = {k: r[k] for k in _ROW_KEYS[source]}
            d["change"] = ch.get(r["slug"])
            if r["slug"] in new:
                d["mark"] = "new"
            rows.append(d)
        out.update(window_label=cur["window_label"], baseline=cur["baseline"], attacks=cur["attacks"],
                   army_count=cur["army_count"], last_good=cur["source_date"], fetched_at=cur["fetched_at"], rows=rows,
                   stale=(utc_today() - date.fromisoformat(cur["source_date"])).days > 2)
    cutoff = (utc_today() - timedelta(days=60)).isoformat()
    out["creators"] = [dict(r) for r in c.execute(
        "SELECT creator, channel, video_id, video_title, published, army, link FROM creator_army"
        " WHERE th=? AND published >= ? ORDER BY published DESC, video_id, id", (th, cutoff))]  # a video's links in description order
    return out


# ---- TrophyCoach (Task 2) ----
TC_HOST = "trophycoach.com"
TC_ARMY = "/clash-of-clans/army-meta/"
_TC_SLUG = re.compile(re.escape(TC_ARMY) + r"([^/?#]+)/?(?:[?#]|$)")  # an army's own page; not the index, no query in the slug
TC_HEADERS = ["Army", "Share", "3★ rate", "vs baseline", "Avg ★", "Battles"]
_CHECKPOINT = ("Vercel Security Checkpoint", "Checking your browser", "Just a moment", "cf-chl")  # Vercel's (its 429
# page title), then Cloudflare's; a bare "Vercel" would be any page with the host's footer


def _slug_ok(slug):
    """An army slug that builds a page url: URL-safe path characters only, never "." or "..", checked decoded,
    since a browser or server reads "%2e%2e" as ".." and "%2f" as "/"."""
    u = unquote(slug)  # no '%' left after it: "%252e%252e" is a double-encoded ".."
    return bool(re.fullmatch(r"[A-Za-z0-9\-._~!$&()*+,;=:@]+", u) and u.strip("."))


def _raise_if_blocked(html):
    """A checkpoint page has no per-TH tables; a real page may mention a vendor name, so require both."""
    if "th-tier-" not in html and any(m in html for m in _CHECKPOINT):
        raise Blocked("TrophyCoach answered with a checkpoint page")


class _TierWalk(HTMLParser):
    """Collects, per <details data-testid="th-tier-N">, its text, table headers and rows (cells + first href).
    Only the tier's own table makes rows: a table nested in a cell is that cell's text."""

    def __init__(self):
        super().__init__()
        self.tiers, self._t, self._row, self._cell, self._tables = [], None, None, None, 0
        self._depth = 0  # open <details> inside the current tier, so a nested one's close does not end it

    def _end_cell(self):
        if self._cell is not None and self._row is not None:
            self._row["cells"].append(" ".join("".join(self._cell).split()))
        self._cell = None

    def _end_row(self):
        self._end_cell()  # an unclosed cell ends with its row
        r, self._row = self._row, None
        if r is not None and any(r["cells"]):
            assert self._t is not None  # a row only opens inside a tier
            self._t["head" if r["th"] else "rows"].append(r)

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        tid = a.get("data-testid") or ""
        if tag == "details" and re.fullmatch(r"th-tier-\d+", tid):  # "th-tier-18-info" nests
            if self._t is not None:
                self._end_row()  # a row the last tier left open is that tier's
            self._t = {"th": tid[8:], "text": [], "head": [], "rows": []}
            self.tiers.append(self._t)
            self._depth, self._row, self._cell, self._tables = 1, None, None, 0
        elif self._t is None:
            return
        elif tag == "details":
            self._depth += 1
        elif tag == "table":
            self._tables += 1
        elif (tag == "a" and self._tables == 1 and self._row is not None and self._row["href"] is None
              and _TC_SLUG.search(a.get("href") or "")):
            self._row["href"] = a.get("href")  # the army's own page; any other link in the row, or nested in a cell, is not its slug
        elif self._tables != 1:
            return  # outside the tier's table, or in one nested in a cell
        elif tag == "tr":
            self._end_row()  # an unclosed <tr> ends where the next one starts
            self._row = {"cells": [], "href": None, "th": True}  # a header row is all <th>; <th scope="row"> is a body row
        elif tag in ("td", "th") and self._row is not None:
            self._end_cell()  # an unclosed cell ends where the next one starts
            self._cell = []
            self._row["th"] = self._row["th"] and tag == "th"

    def handle_endtag(self, tag):
        if self._t is None:
            return
        if tag == "table":
            if self._tables == 1:
                self._end_row()
            self._tables = max(0, self._tables - 1)
        elif tag == "details":
            self._depth -= 1
            if not self._depth:  # the tier ends here; text after it belongs to no tier
                self._end_row()  # a row left open by an unclosed <tr> or <table> still counts
                self._t, self._row, self._cell, self._tables = None, None, None, 0
        elif self._tables != 1:
            return
        elif tag in ("td", "th"):
            self._end_cell()
        elif tag == "tr":
            self._end_row()

    def close(self):
        super().close()
        if self._t is not None:
            self._end_row()  # a row still open at the end of the page counts

    def handle_data(self, data):
        if self._cell is not None:
            self._cell.append(data)
        if self._t is not None and not self._tables:
            self._t["text"].append(data)


_GROUPED = r"[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+"  # a comma only between thousands groups: "1,5" is a decimal comma, never 15


def _tc_num(s, lo=None, hi=None, kind=float):
    """Number from a cell: U+2212 or U+2013 minus, a trailing '%' or ' pp', thousands commas or spaces, leading '+'
    all accepted, and a leading '\u00b1' on a zero ('\u00b10.0 pp'); '\u00b12' is a spread, not a value."""
    t = re.sub(r"^\u00b1|(?:pp|%)$", "", re.sub(r"\u2013(?=\s*\d)", "-", s.replace("\u2212", "-")).strip()).strip()
    t = re.sub(r"\s", "", re.sub(r"(?<=[0-9])\s+(?=[0-9])", ",", t))  # a space between digits separates groups as a
    # comma does, so "1 5" is refused as "1,5" is; a unit inside a cell ("5pp5") is not stripped into one number
    try:
        if not re.fullmatch(rf"[+-]?(?:{_GROUPED})(?:\.[0-9]+)?", t):  # int()/float() also take '1_000', Unicode digits, 'NaN', 'inf'
            raise ValueError
        v = kind(t.replace(",", ""))
        if v and "\u00b1" in s:
            raise ValueError
    except ValueError:
        raise LayoutChanged(f"unparseable number {s!r}") from None
    if (lo is not None and v < lo) or (hi is not None and v > hi):
        raise LayoutChanged(f"number out of range {s!r}")
    return v


def _tc_opt(s, lo=None, hi=None):
    """A rate cell that may hold a placeholder (dash, n/a, blank): None then, so one sparse army
    never fails the day's pull. Share and battles stay required."""
    blank = s.replace("\u2212", "-").strip().lower() in ("", "-", "\u2013", "\u2014", "n/a")  # U+2212 is the site's minus
    return None if blank else _tc_num(s, lo, hi)


def parse_trophycoach(html):
    """{th: {source_date, window_label, baseline, attacks, rows, skipped}} for every TH9..TH18 tier, nothing else.
    A tier with no army over the floor has rows []; skipped counts malformed rows left out.
    A tier whose every row is malformed, or whose baseline is missing or odd, is {error, skipped}: that Town Hall
    fails, the others still store."""
    _raise_if_blocked(html)
    snap = re.search(r"snapshot:\s*(\d{4}-\d{2}-\d{2})", html)
    if not snap:
        raise LayoutChanged("snapshot date not found")
    try:  # stored as source_date, which _compare and _view parse, and a future one would stay latest forever
        sd = date.fromisoformat(snap.group(1))
    except ValueError:
        raise LayoutChanged(f"snapshot date {snap.group(1)!r} is not a date") from None
    if sd > utc_today() + timedelta(days=1):  # a day of slack: the site's calendar may run ahead of UTC
        raise LayoutChanged(f"snapshot date {sd} is in the future")
    sd = sd.isoformat()
    win = re.search(r"same Town Hall(?:<[^>]*>)*,\s*last (\d+ days)", html)  # one shared line above the tiers
    if not win:
        raise LayoutChanged("window line missing")
    w = _TierWalk()
    w.feed(html)
    w.close()
    out, present = {}, set()
    for t in w.tiers:
        if not t["th"].isdigit() or not 9 <= int(t["th"]) <= 18:
            continue  # TH7/TH8 and an "empty" tier; TH19 is clasher's, and a new TH20 tier must not fail the pull
        th, text = int(t["th"]), " ".join(" ".join(t["text"]).split())
        present.add(th)
        base = re.search(r"baseline ([\d.]+)% three-star over ([\d,]+) attacks", text)
        try:  # the baseline is the tier's own data, so an odd one costs that Town Hall, as an all-malformed table does
            baseline, attacks = base and _tc_num(base.group(1), 0, 100), base and _tc_num(base.group(2), 0, kind=int)
        except LayoutChanged as e:
            out[th] = {"error": f"TH{th} baseline: {e}", "skipped": 0}
            continue
        if not t["rows"] and re.search(r"\b0 armies over the floor", text):  # with or without an empty table
            # no army over TrophyCoach's battle floor: an empty snapshot, so the tab says so instead of serving an old one as stale
            out[th] = {"source_date": sd, "window_label": win.group(1), "rows": [], "skipped": 0,
                       "baseline": baseline, "attacks": attacks}
            continue
        if [r["cells"] for r in t["head"]] != [TC_HEADERS]:
            raise LayoutChanged(f"TH{th} header changed")
        if not base:
            out[th] = {"error": f"TH{th} baseline missing", "skipped": 0}
            continue
        rows, seen, skipped = [], set(), 0
        for i, r in enumerate(t["rows"], 1):
            cells = r["cells"]
            try:  # the header still matches, so one odd row (shape, number, repeat) costs that row, not the day
                if len(cells) != len(TC_HEADERS) or not r["href"] or not cells[0]:  # no name: an icon-only cell
                    raise LayoutChanged(f"TH{th} row {i} shape")
                sm = _TC_SLUG.search(r["href"])
                if sm is None:
                    raise LayoutChanged(f"TH{th} row {i} link")
                slug = sm.group(1)
                if not _slug_ok(slug):
                    raise LayoutChanged(f"TH{th} odd slug {slug!r}")
                if slug in seen:
                    raise LayoutChanged(f"TH{th} repeats {slug}")
                url = f"https://{TC_HOST}{TC_ARMY}{slug}"  # from the slug: an absolute or www. href still links
                row = {
                    "pos": i, "slug": slug, "army": cells[0],  # pos keeps the page rank across skipped rows
                    "share": _tc_num(cells[1], 0, 100), "three_star": _tc_opt(cells[2], 0, 100),
                    "vs_baseline": _tc_opt(cells[3]), "avg_stars": _tc_opt(cells[4], 0, 3),
                    "battles": _tc_num(cells[5], 0, kind=int), "page_url": safe_link(url, TC_HOST)}
            except LayoutChanged:
                skipped += 1
                continue
            seen.add(slug)  # only a kept row claims its slug
            rows.append(row)
        if not rows:  # TH9/TH10 can hold one army, so one odd cell must not cost TH11-18 too
            out[th] = {"error": f"TH{th} has no well-formed rows ({skipped} malformed)", "skipped": skipped}
            continue
        out[th] = {"source_date": sd, "window_label": win.group(1), "baseline": baseline, "attacks": attacks,
                   "rows": rows, "skipped": skipped}
    named = re.search(r'<(\w+)[^>]*\bdata-testid="th-tier-empty"[^>]*>(.*?)</\1>', html, re.S)  # "...yet: TH6, TH9."
    named = {int(n) for n in re.findall(r"\bTH(\d{1,2})\b", re.sub(r"<[^>]+>", "", named.group(2)))} if named else set()
    for th in (set(range(9, 19)) - present) & named:  # too few ranked battles, listed there with no tier: an empty
        present.add(th)  # snapshot, as the 0-armies tier is, never a missing tier that fails the other nine
        out[th] = {"source_date": sd, "window_label": win.group(1), "rows": [], "skipped": 0,
                   "baseline": None, "attacks": None}
    missing = set(range(9, 19)) - present
    if missing:
        raise LayoutChanged(f"TH tiers missing: {sorted(missing)}")
    if not any(d.get("rows") for d in out.values()):  # an {error} tier has no rows; ten empty tiers at once too,
        # on purpose: a rolling 30-day window over all ranked battles never empties all ten, so that page rendered
        # no data, and the last good tables (shown stale) beat ten "no army over the floor" snapshots
        errs = "; ".join(d["error"] for d in out.values() if "error" in d)
        raise LayoutChanged("no TH9-18 tier has a table" + (f": {errs}" if errs else ""))
    return out


def fetch_trophycoach():
    """Rendered army-meta page HTML from headless system Chrome. Raises Blocked on a checkpoint page."""
    import asyncio

    from playwright.async_api import async_playwright

    async def go():
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(channel="chrome", headless=True)
            try:
                page = await browser.new_page()
                await page.goto(f"https://{TC_HOST}/clash-of-clans/army-meta", timeout=60_000)
                try:
                    # the last tier the parse needs, not the first table (the pooled one above the tiers);
                    # attached, since a tier with no army over the floor has no table to wait for
                    await page.wait_for_selector('[data-testid="th-tier-9"], [data-testid="th-tier-empty"]', state="attached",
                                                timeout=30_000)  # TH9 can sit on the too-few-battles line instead
                except Exception:
                    pass  # no table: the checkpoint check below decides Blocked vs LayoutChanged
                return await page.content()
            finally:
                await browser.close()

    return asyncio.run(go())  # parse_trophycoach runs the checkpoint check


# ---- clasher.app (Task 3) ----

_CL_CARD = re.compile(r'aria-label="([^"]*?) details"[^>]*?href="(/meta/legend-i/([^"/?#]+))"')
_CL_TH = re.compile(r'title="TH(\d+)">TH\d+</div>(?:(?!title="TH).)*?<span[^>]*>(?:&lt;)?(\d+)<!-- -->%</span><span[^>]*>([\d,]+)</span>', re.S)
_CL_ARMIES = re.compile(r'([\d,]+)</div><div[^>]*>Armies</div>')
_CL_ROW = re.compile(r"([\d.]+)\|%\|avg destruction\|(<?\s*\d+(?:\.\d+)?)\|%\|? ?usage(?: · \|([\d,]+))?")


def _int(s):
    if not re.fullmatch(_GROUPED, s):  # a ',' only or '1,5' cell: the parsers' own error, so a pull fails as a layout change
        raise LayoutChanged(f"clasher count {s!r}")
    return int(s.replace(",", ""))


def _pct(v, what):
    if not 0 <= v <= 100:
        raise LayoutChanged(f"clasher {what} out of range: {v}")
    return v


def parse_clasher(html):
    """clasher.app /meta/legend-i page -> {th19_pct, attacks, rows}. Raises LayoutChanged on any doubt.

    th19_pct = TH19 attackers / all attackers in the page's Town Hall distribution (counts, not the rounded %).
    attacks = the "N Armies last 2d" stat at the top of the page (armies sampled over the last two days)."""
    ths = {int(t): _int(n) for t, _, n in _CL_TH.findall(html)}
    if not ths or sum(ths.values()) == 0:
        if any(m in html for m in _CHECKPOINT):
            raise Blocked("clasher.app answered with a checkpoint page")
        raise LayoutChanged("clasher Town Hall distribution missing")
    th19 = _pct(ths.get(19, 0) / sum(ths.values()) * 100, "th19_pct")
    if th19 < 90:
        raise LayoutChanged(f"clasher page is not mostly TH19 ({th19:.0f}%)")
    m = _CL_ARMIES.search(html)
    if not m:
        raise LayoutChanged("clasher armies count missing")
    attacks = _int(m.group(1))
    cards = list(_CL_CARD.finditer(html))
    rows, seen, skipped = [], set(), 0
    for i, cm in enumerate(cards):
        name, path, slug = unescape(cm.group(1)).strip(), unescape(cm.group(2)), unescape(cm.group(3))
        end = cards[i + 1].start() if i + 1 < len(cards) else len(html)
        chunk = unescape(re.sub(r"\|+", "|", re.sub(r"<[^>]+>", "|", html[cm.end():end])))
        r = _CL_ROW.search(chunk)
        try:  # one odd card (incomplete, repeated, bad number) costs that card; the 5-row floor is the layout check
            if not (name and r and _slug_ok(slug)):  # the slug builds the page fetched next
                raise LayoutChanged(f"clasher strategy row incomplete or odd slug: {slug or name}")
            if slug in seen:
                raise LayoutChanged(f"clasher repeated slug: {slug}")
            battles, usage = (_int(r.group(3)) if r.group(3) else None), r.group(2)
            if battles is not None and attacks:  # the page's usage is a whole percent: diffing it would be rounding noise
                share = round(battles / attacks * 100, 2)
                if not usage.startswith("<") and abs(share - float(usage)) > 1:  # a count misparse hits every card
                    raise LayoutChanged(f"clasher usage {usage}% disagrees with counts ({share}%): {slug}")
            elif usage.startswith("<"):
                skipped += 1  # '<1%' with no count has no share to store; that card is skipped, the source is not
                continue
            else:  # the page's whole percent: no battles, so changes() never diffs it as a counted share
                share, battles = float(usage), None
            row = {"pos": i + 1, "slug": slug, "army": name, "share": _pct(share, "usage"),  # pos is the page rank
                   "avg_destruction": _pct(float(r.group(1)), "destruction"), "battles": battles,
                   "page_url": "https://clasher.app" + path}
        except (LayoutChanged, ValueError):  # ValueError: a cell like "1.2.3" that the regex lets through
            skipped += 1
            continue
        seen.add(slug)  # only a kept card claims its slug
        rows.append(row)
    if len(rows) < 5:
        raise LayoutChanged(f"clasher has only {len(rows)} strategies ({skipped} malformed)")
    return {"th19_pct": th19, "attacks": attacks, "rows": rows, "skipped": skipped}


_CL_COPY = re.compile(r'href="([^"]*action=CopyArmy[^"]*)"')
_CL_USES = re.compile(rf'avg destruction\W*<span[^>]*>({_GROUPED})</span>attacks')  # the card's own stat line
# ("avg destruction · <span>390</span>attacks"), never a page total like "30,774 attacks" above the first card


def parse_clasher_strategy(html):
    """First safe CopyArmy link on a strategy page (the most-used listed army) and that army's attack count
    (None when the page shows none). None when there is no safe link. The count sits in the army's card
    just above its link, so it is the last count after the previous CopyArmy link, never an earlier card's."""
    prev = 0
    for m in _CL_COPY.finditer(html):
        link = safe_link(unescape(m.group(1)))
        if link:
            us = _CL_USES.findall(html, prev, m.start())
            return link, _int(us[-1]) if us else None
        prev = m.end()  # a refused link's card count is that card's, not the next one's
    return None


# ---- creator feeds (Task 4) ----

CREATORS = [
    ("Judo Sloth Gaming", "UC85aYbNSFjsJdxfpxgQr8tA"),
    ("Sir Moose Gaming", "UCFn8X8ddUJxFbzdywMmK6IQ"),
    ("HookedToClash", "UCOigsbKiByxFZMpzQ-BdYqQ"),
    ("Aky16", "UCj36AB2gZB0T-3flRor6elw"),
    ("Applesauce", "UC1Vvz_7lccJF9bUzB810BTA"),
    ("ShocK", "UCIMKOmtCOZv86cSPImRX7Mg"),
    ("Ace", "UCFi3w8g5RTXtfhvR1TNrGaw"),
]

_NS = {"a": "http://www.w3.org/2005/Atom", "m": "http://search.yahoo.com/mrss/",
       "yt": "http://www.youtube.com/xml/schemas/2015"}
_FEED_LINK = re.compile(r"https://link\.clashofclans\.com/[A-Za-z0-9\-._~:/?#\[\]@!$&()*+=%]+")  # URL-safe ASCII but , ;
# (a list comma): a separator, quote, emoji or other text right after the link ends it
_FEED_TH = re.compile(r"\b(?:TH|Town[\s-]*Hall)[\s#-]*(?![1-3]\s*-?\s*stars?\b)(\d{1,2})"  # "TH 16", "TH-16", "TH#16";
                      r"(?:[-/\u2013\u2014](?:TH\s*)?(\d{1,2})(?!\s*-?\s*stars?\b|:\d))?\b", re.I)  # a range "TH16-17" names both (unspaced:
# "TH17 - 4 Root Riders" is a count); never "TH18s" (the bases attacked), "TH 3 star" (a star count) or "TH17 - 3 stars"
_FEED_TH_CUT = re.compile(_FEED_TH.pattern + r"(?:['’]s\b|\+)?", re.I)  # "Town Hall 16's best army" -> "best army";
# "(TH16+)" (and up) leaves "()", never "(+)"
_FEED_NUM = re.compile(r"^[^\w(\[]*(?:\d{1,2}:\d{2}(?::\d{2})?\s+)?(?:Attack\s*\d+|\d+\s*[.)](?!\d))?[^\w(\[]*",
                       re.I)  # "Attack 2 -", "1.", "👉 ", a chapter time "1:20 "
_FEED_HEAD = re.compile(r"^(?!\s*\d{1,2}:\d{2})(?!.*https?://).*:\W*$")  # a header ends on ':' ("TH17 armies:"); never
# a chapter time ("2:10 TH16 bonus"), a playlist line ("TH11 Attack Strategies: <url>") or prose ("TH18 CC: 2 Witches")
_FEED_EDGE = re.compile(r"^[^\w(\[]+|[^\w)\]]+$")  # separators, arrows and emoji at a label's ends: "Hybrid ->", "Link 👉"
_FEED_GENERIC = re.compile(r"^(?:(?:copy|this|the|my)\s+)?(?:arm(?:y|ies)(?:\s*links?)?|links?(?:\s+to\s+(?:the\s+)?arm(?:y|ies))?"
                           r"|strateg(?:y|ies))(?:\s+here)?\s*#?\d*\s*(?:\(.*\))?$", re.I)  # "Army 2" as generic as "Strategy #2",
# "My Army Link", "Copy army", "Army link here", "Link to army"
_FEED_EMPTY = re.compile(r"\(\s*\)|\[\s*\]")  # brackets the cut Town Hall token leaves empty: "(TH16)", "[TH16]"
_FEED_WRAPPED = re.compile(r"[(\[]([^()\[\]]*)[)\]]")  # a whole label inside one pair: "(TH16 Hybrid)" -> "Hybrid"
_FEED_JOIN = re.compile(r"^(?:and|or|for|vs\.?)(?:\s+|$)|\s*\b(?:and|or|for|vs\.?)$", re.I)  # "TH16 and TH17 Hybrid", "Army for TH16"


def _feed_label(before):
    """A link's label from the text before it: Town Hall and 'Attack 2' cut, unmatched brackets dropped."""
    t = _FEED_EMPTY.sub("", _FEED_NUM.sub("", _FEED_TH_CUT.sub("", before)))
    stack, drop = [], set()
    for i, ch in enumerate(t):
        if ch in "([":
            stack.append(i)
        elif ch in ")]":
            if stack and t[stack[-1]] + ch in ("()", "[]"):
                stack.pop()
            else:
                drop.add(i)
    drop.update(stack)  # "Hybrid (<link>" leaves its opener; "(TH16 Hybrid):" keeps the pair
    t = "".join(ch for i, ch in enumerate(t) if i not in drop)
    t = _FEED_EDGE.sub("", " ".join(re.sub(r"\s+([)\]])", r"\1", re.sub(r"([(\[])\s+", r"\1", t)).split()))
    t = _FEED_EDGE.sub("", _FEED_JOIN.sub("", t))  # the word that joined two cut Town Halls is not a label
    m = _FEED_WRAPPED.fullmatch(t)
    return _FEED_EDGE.sub("", m.group(1)) if m else t


def _feed_ths(text):
    """Every Town Hall (1..19) the text names."""
    return {int(n) for pair in _FEED_TH.findall(text) for n in pair if n and 1 <= int(n) <= 19}


def _feed_th(text):
    """Town Hall named in text, only when exactly one is named: text naming two (or a range) is ambiguous."""
    ths = _feed_ths(text)
    return ths.pop() if len(ths) == 1 else None


def parse_feed(xml, creator, channel):
    """Rows (one per CopyArmy link) from a YouTube Atom feed; see _CREATOR for keys."""
    rows, seen = [], set()
    for e in ET.fromstring(xml).findall("a:entry", _NS):  # noqa: S314  # YouTube's Atom feed; expat >=2.4.1 blocks entity-expansion bombs and fetches no external entities
        vid = e.findtext("yt:videoId", "", _NS)
        if not vid:
            continue  # id-less entries would share video_id '' and replace each other's links
        title = (e.findtext("a:title", "", _NS) or "").strip()
        published = e.findtext("a:published", "", _NS)
        desc = e.findtext("m:group/m:description", "", _NS) or ""
        line_th = set()  # the Town Halls a header names ("TH17 armies:"), carried down to the links under it
        above, undo = "", None  # the line above (a bare link's label: "🔥 Barch Farming Method" then the link)
        # and the Town Halls it dropped when it is a header naming none
        for line in desc.splitlines():
            start, dropped = 0, None
            if not line.strip():
                line_th = set()  # a blank line ends the block
            elif _FEED_HEAD.match(line):
                named = _feed_ths(line)  # every header starts a block; "Base links:" names none, so carries none
                dropped, line_th = (None if named else line_th), named
            here = line_th  # a link line's own Town Hall stays on that line: "Last week TH17 version: <link>" is not a header
            for m in _FEED_LINK.finditer(line):
                first = not start
                before, start = line[start:m.start()], m.end()  # a link's own text runs from the previous link on the line
                own = _feed_label(before)
                link = safe_link(m.group(0).rstrip(").,]!:?*_~-"))  # prose punctuation or a *bold* / _italic_ marker
                # after a link is not part of it; an army string ends in a digit
                if first and not _FEED_TH.search(before) and (
                        not own or (_FEED_GENERIC.match(own) and _FEED_HEAD.match(above))):
                    before = above  # a bare link's text is the line above, Town Hall included; so is a generic
                    # caption's ("Link 👉 <link>") under a header, never under prose
                    if undo is not None and link:  # "TH17 armies:" / "Hybrid:" / <link>: that header was a label, the
                        line_th = here = undo  # block goes on; over a layout link ("Base links:") it labels no army
                if _FEED_TH.search(before):  # text naming no Town Hall keeps the one named earlier on the line
                    here = _feed_ths(before)
                if not link or (vid, link) in seen:
                    continue
                th = _feed_th(title)  # none named: the title decides; two ("TH17 vs TH18"): only one of them
                th = next(iter(here)) if len(here) == 1 else th if not here or th in here else None
                if th is None:
                    continue
                label = _feed_label(before)
                if not label or _FEED_GENERIC.match(label):  # the title, its Town Hall cut when it names another one
                    label = title if not _feed_ths(title) - {th} else (_feed_label(title) or title)
                seen.add((vid, link))
                rows.append({"video_id": vid, "channel": channel, "creator": creator, "video_title": title,
                             "published": published, "th": th, "army": label, "link": link})
            above, undo = ("", None) if "://" in line else (line, dropped)
    return rows


# ---- job run (Task 7) ----
_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
CL_HOST = "clasher.app"
CL_WINDOW = "Legend I attacks, {pct:g}% TH19, last 2 days per source"  # the measured share, never a fixed 98


def http_get(url):
    req = urllib.request.Request(url, headers={"User-Agent": _UA, "Accept-Language": "en-US,en;q=0.9"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read().decode("utf-8", "replace")


def _run_trophycoach(c, chrome):
    data, failed = parse_trophycoach(chrome()), {}
    for th, d in data.items():
        if "error" in d:
            failed[th] = d["error"]
            continue
        try:  # each Town Hall commits alone, so one failing is named here, never a silent half update
            store_snapshot(c, "trophycoach", d["source_date"], th, {**d, "army_count": len(d["rows"])}, d["rows"])
        except Exception as e:
            failed[th] = f"{type(e).__name__}: {e}"
    if len(failed) == len(data):
        raise RuntimeError(f"every TrophyCoach Town Hall failed: {failed}")
    ok = [d for th, d in data.items() if th not in failed]
    return {"snapshots": len(ok), "rows": sum(len(d["rows"]) for d in ok), "failed": failed,
            "skipped": {th: d["skipped"] for th, d in data.items() if d["skipped"]}}


def _run_clasher(c, get, sleep):
    d, today = parse_clasher(get(f"https://{CL_HOST}/meta/legend-i")), utc_today().isoformat()
    kept = {s: (link, n) for s, link, n in c.execute(  # the links an earlier run today stored, which this run replaces
        "SELECT a.slug, a.army_link, a.army_link_attacks FROM meta_army a JOIN meta_snapshot s ON s.id = a.snapshot_id"
        " WHERE s.source = 'clasher' AND s.source_date = ? AND s.th = 19 AND a.army_link IS NOT NULL", (today,))}
    link_errors = link_misses = 0
    for i, r in enumerate(d["rows"]):
        if i:
            sleep(1)
        try:  # ponytail: a dead strategy page costs that row its army link, not the whole source
            s = parse_clasher_strategy(get(r["page_url"]))
        except Exception:
            link_errors, s = link_errors + 1, False
        if s is None:
            link_misses += 1  # a page with no CopyArmy link (a checkpoint or a redesign) is not silent
        if s:
            r["army_link"], r["army_link_attacks"] = s
        elif r["slug"] in kept:  # a same-day rerun that cannot reach the page keeps the link it replaces
            r["army_link"], r["army_link_attacks"] = kept[r["slug"]]
    meta = {"window_label": CL_WINDOW.format(pct=round(d["th19_pct"], 1)), "baseline": None, "attacks": d["attacks"], "army_count": len(d["rows"])}
    store_snapshot(c, "clasher", today, 19, meta, d["rows"])
    return {"rows": len(d["rows"]), "th19_pct": round(d["th19_pct"], 1), "link_errors": link_errors, "link_misses": link_misses,
            "skipped": d["skipped"]}


def _run_creators(c, get):
    rows, failed = [], {}
    for name, cid in CREATORS:
        try:
            rows += parse_feed(get(f"https://www.youtube.com/feeds/videos.xml?channel_id={cid}"), name, cid)
        except Exception as e:
            failed[name] = f"{type(e).__name__}: {e}"
    if len(failed) == len(CREATORS):
        raise RuntimeError(f"all {len(CREATORS)} creator feeds failed: {failed}")
    if not rows:  # every live feed gives links, so none at all is a feed change (descriptions moved), never a quiet ok
        raise LayoutChanged(f"no creator feed gave a CopyArmy link (failed: {failed})")
    return {"rows": store_creators(c, rows, db.now()), "failed": failed}


def run(c, get=http_get, chrome=fetch_trophycoach, sleep=time.sleep):
    """Pull all three sources; each is independent. {source: result dict, or {"error": str}}."""
    out = {}
    for name, job in (("trophycoach", lambda: _run_trophycoach(c, chrome)),
                      ("clasher", lambda: _run_clasher(c, get, sleep)),
                      ("creators", lambda: _run_creators(c, get))):
        try:
            out[name] = job()
        except Exception as e:
            out[name] = {"error": f"{type(e).__name__}: {e}"}
    return out
