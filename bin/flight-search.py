#!/usr/bin/env python3
"""Cash flight search, ranked by effective all-in cost.

Wraps fast-flights (Google Flights protobuf endpoint, no API key) and applies the
vault's own evaluation rules from wiki/notes/flight-rewards-redemption-practice.md:
search every NYC airport together, and never compare a ULCC base fare against a
legacy all-in fare -- add carry-on both directions first.

Award/points availability is deliberately out of scope. This is cash only.

    flight-search.py NYC AUS 2026-09-15 2026-09-19
    flight-search.py JFK,EWR LAX 2026-09-15 --max-stops 0 --cabin business
    flight-search.py NYC AUS 2026-09-15 --json
    flight-search.py CMH LGA 2026-09-21 --verify   # cross-check against the rendered page
"""

import argparse
import datetime
import email.message
import json
import re
import sys

# Airport groups. Add here when a new metro is worth searching as a set.
GROUPS = {
    "NYC": ["JFK", "EWR", "LGA"],
    "LON": ["LHR", "LGW", "STN"],
    "BAY": ["SFO", "OAK", "SJC"],
    "CHI": ["ORD", "MDW"],
    "WAS": ["DCA", "IAD", "BWI"],
    "TYO": ["HND", "NRT"],
    "LAX": ["LAX"],  # explicit so "LAX" never resolves as a group by accident
}

# Carriers that sell a fare excluding the overhead carry-on. Cost of that bag per
# direction when bought with the ticket -- the midpoint of the $65-85 band in the
# practice node. Gate prices are higher; this is the honest floor, not the worst case.
ULCC = {
    "Spirit", "Frontier", "Allegiant", "Avelo", "Sun Country", "Breeze",
    "Ryanair", "Wizz Air", "easyJet",
}
CARRYON_FEE = 79.0

# ponytail: fare-brand blind. Google's payload doesn't reliably expose the brand, so
# a legacy Basic Economy ticket (United, in particular) reads as carry-on-included
# when it isn't. The ULCC set is the reliable signal; verify the brand before booking
# a suspiciously cheap legacy fare. Upgrade path is SerpApi, whose booking-options
# endpoint does carry brand.


# ---------------------------------------------------------------------------
# Points layer. Chase Ultimate Rewards is the only transferable currency here --
# Sapphire Preferred transfers, Freedom Unlimited feeds it, and neither the Discover
# nor the Citi Diamond Preferred earns transferable points.
#
# Verified 2026-07-25. This table ages: partners get dropped (Emirates went
# 2025-10-16) and ratios change (Hyatt drops to 4:3 for Sapphire Preferred on
# 2026-10-01). Re-check before leaning on it for a real booking.
# ---------------------------------------------------------------------------

TARGET_CPP = 2.0  # UR consensus value, ~2.0-2.1c -- wiki/facts/chase-marriott-transfer-value

# code -> (program name, ratio, transfer speed)
UR_AIRLINES = {
    "UA": ("United MileagePlus", "1:1", "instant"),
    "AC": ("Air Canada Aeroplan", "1:1", "instant"),
    "SQ": ("Singapore KrisFlyer", "1:1", "1-2 days"),
    "BA": ("British Airways Executive Club (Avios)", "1:1", "instant"),
    "IB": ("Iberia Plus (Avios)", "1:1", "instant"),
    "EI": ("Aer Lingus AerClub (Avios)", "1:1", "instant"),
    "AF": ("Air France-KLM Flying Blue", "1:1", "1 hour"),
    "VS": ("Virgin Atlantic Flying Club", "1:1", "instant"),
    "B6": ("JetBlue TrueBlue", "1:1", "instant"),
    "WN": ("Southwest Rapid Rewards", "1:1", "instant"),
}

UR_HOTELS = {
    "Hyatt": ("World of Hyatt", "4:3 from 2026-10-01 on Sapphire Preferred", "instant"),
    "IHG": ("IHG One Rewards", "1:1", "1 day"),
    "Marriott": ("Marriott Bonvoy", "1:1 -- destroys value, see vault fact node", "2 days"),
    "Wyndham": ("Wyndham Rewards", "1:1", "1-7 days"),
}

# Which alliance's award programs can ticket a given operating carrier.
ALLIANCE = {
    "United": "star", "Air Canada": "star", "Lufthansa": "star", "Swiss": "star",
    "Austrian": "star", "Brussels Airlines": "star", "TAP Air Portugal": "star",
    "Turkish Airlines": "star", "ANA": "star", "Avianca": "star", "Copa": "star",
    "EVA Air": "star", "Asiana": "star", "Air India": "star", "Ethiopian": "star",
    "Singapore Airlines": "star", "Thai": "star", "LOT": "star",

    "American": "oneworld", "Alaska": "oneworld", "British Airways": "oneworld",
    "Iberia": "oneworld", "Aer Lingus": "oneworld", "Finnair": "oneworld",
    "Qatar Airways": "oneworld", "Japan Airlines": "oneworld", "Cathay Pacific": "oneworld",
    "Qantas": "oneworld", "Royal Jordanian": "oneworld", "Malaysia Airlines": "oneworld",
    "SriLankan": "oneworld", "Fiji Airways": "oneworld",

    "Delta": "skyteam", "Air France": "skyteam", "KLM": "skyteam",
    "Korean Air": "skyteam", "Aeromexico": "skyteam",
    # Virgin Atlantic is not formally in SkyTeam. It sits in the Delta/Air France-KLM
    # joint venture, which gives Flying Blue the same practical reach, so it is filed
    # here on purpose -- alliance as a proxy for who can ticket it, not for membership.
    "Virgin Atlantic": "skyteam",
    "ITA Airways": "skyteam", "Kenya Airways": "skyteam", "Saudia": "skyteam",
    "China Airlines": "skyteam", "Vietnam Airlines": "skyteam", "SAS": "skyteam",
    "Garuda Indonesia": "skyteam", "TAROM": "skyteam", "Middle East Airlines": "skyteam",
}

ALLIANCE_PROGRAMS = {
    "star": ["UA", "AC", "SQ"],
    "oneworld": ["BA", "IB", "EI"],
    "skyteam": ["AF"],
}

# Reach that doesn't follow from alliance membership alone.
EXTRA_REACH = {
    "Delta": ["VS"],       # Virgin Atlantic prices Delta on a distance chart -- often the win
    "Virgin Atlantic": ["VS"],
    "JetBlue": ["B6"],     # not in an alliance; own program only
    "Southwest": ["WN"],   # own program only, never bookable with partner miles
    "Hawaiian": ["AC"],    # Alaska/Hawaiian tie-up; verify before relying on it
}

# Rough saver-award anchors, one-way economy, in miles. A rule of thumb for deciding
# what deserves a manual look -- NOT an award chart. Real pricing is per-program and
# frequently dynamic. Anchors: United domestic from 8k, Virgin Atlantic Delta domestic
# 12.5k, Flying Blue JFK-LAX 13.5k, BA short-haul from 4k.
# ponytail: bucketed by flying time because the payload has no distance field. Override
# with --saver when you know the real number for the route.
SAVER_BANDS = [(360, 12_500), (600, 25_000), (10_000, 35_000)]

# Premium cabins cost multiples of the economy saver, and ignoring that quoted a
# 25,000-mile economy award against a $3,000 business fare -- a fake 12c/pt.
CABIN_FACTOR = {"economy": 1.0, "premium-economy": 1.6, "business": 2.8, "first": 4.0}


def saver_estimate(duration_min: int, directions: int, cabin: str = "economy") -> int:
    miles = SAVER_BANDS[-1][1]
    for max_min, band in SAVER_BANDS:
        if duration_min <= max_min:
            miles = band
            break
    return round(miles * directions * CABIN_FACTOR.get(cabin, 1.0))


def programs_for(airlines: list[str]) -> list[str]:
    """Which of his award programs could ticket this WHOLE itinerary.

    Intersected, not unioned: one program has to cover every carrier on the ticket.
    A mixed-alliance itinerary (Icelandair plus Finnair, say) is reachable by neither
    side's program, and unioning them invents an option that cannot be booked.

    Still based on the marketing carriers Google reports, so a codeshare can shift
    this -- treat a hit as a prompt to look, not a promise."""
    if not airlines:
        return []
    per_carrier = []
    for name in airlines:
        codes = list(ALLIANCE_PROGRAMS.get(ALLIANCE.get(name, ""), []))
        codes.extend(EXTRA_REACH.get(name, []))
        per_carrier.append(dict.fromkeys(codes))
    common = set(per_carrier[0]).intersection(*(set(c) for c in per_carrier[1:]))
    return [c for c in per_carrier[0] if c in common]


def points_view(price: float, duration_min: int, airlines: list[str], directions: int,
                target_cpp: float, saver_override=None, cabin: str = "economy") -> dict | None:
    """Break-even math for one itinerary. None when no program of his can ticket it."""
    codes = programs_for(airlines)
    if not codes:
        return None
    saver = (saver_override * directions if saver_override
             else saver_estimate(duration_min, directions, cabin))
    return {
        "programs": codes,
        "breakeven_pts": round(price * 100 / target_cpp),
        "saver_est": saver,
        "implied_cpp": round(price * 100 / saver, 2),
        "check": (price * 100 / saver) >= target_cpp,
    }


def resolve(code: str) -> list[str]:
    """'NYC' -> the three airports; 'JFK,EWR' -> both; 'AUS' -> itself."""
    out = []
    for part in code.upper().split(","):
        part = part.strip()
        if part:
            out.extend(GROUPS.get(part, [part]))
    return list(dict.fromkeys(out))  # dedupe, keep order


def effective_cost(price: float, airlines: list[str], directions: int) -> float:
    """Base fare plus the carry-on it doesn't include. The only number worth ranking on."""
    if any(a in ULCC for a in airlines):
        return price + CARRYON_FEE * directions
    return price


def _parts(seq, n):
    """Google's payload occasionally ships a short or empty date/time list.
    Pad it out rather than letting one bad leg kill the whole search."""
    vals = list(seq or [])[:n]
    return vals + [None] * (n - len(vals))


def _hhmm(t) -> str:
    h, m = _parts(t.time, 2)
    return "--:--" if h is None else f"{h:02d}:{m or 0:02d}"


def _gap(arrive, depart) -> int:
    """Minutes between arriving somewhere and leaving it again.

    Only ever called on two timestamps at the SAME airport, so both are in the same
    local zone and plain subtraction is correct. Returns 0 if either is malformed."""
    a_h, a_m = _parts(arrive.time, 2)
    d_h, d_m = _parts(depart.time, 2)
    try:  # whole dates, so a layover across a month or year end counts its days
        days = (datetime.date(*_parts(depart.date, 3)) - datetime.date(*_parts(arrive.date, 3))).days
    except (TypeError, ValueError):
        return 0
    if None in (a_h, d_h):
        return 0
    return max(0, days * 1440 + (d_h - a_h) * 60 + ((d_m or 0) - (a_m or 0)))


def _leg_summary(legs) -> dict:
    first, last = legs[0], legs[-1]

    # Elapsed time is flying time plus layovers -- NOT arrival-clock minus departure-clock.
    # Those two clocks are in different timezones on any route that crosses one, which
    # rendered a 6-hour JFK-LAX nonstop as "2h59m". Each leg's own duration is already
    # true elapsed minutes, and layovers subtract two clocks at the same airport.
    total_min = sum(leg.duration or 0 for leg in legs)
    total_min += sum(_gap(legs[i].arrival, legs[i + 1].departure) for i in range(len(legs) - 1))

    return {
        "from": first.from_airport.code,
        "to": last.to_airport.code,
        "depart": _hhmm(first.departure),
        "arrive": _hhmm(last.arrival),
        "duration_min": total_min,
        # Award pricing tracks how far you fly, not how long the trip takes. A
        # three-leg domestic hop can run 11 hours and still be a domestic award, so
        # the longest single leg is the distance proxy -- total elapsed is not.
        "longest_leg_min": max((leg.duration or 0) for leg in legs),
        "stops": len(legs) - 1,
        "via": [leg.to_airport.code for leg in legs[:-1]],
    }


class NoFlightData(RuntimeError):
    """Google sent a page with no flight data (its error page), not a parse failure."""


def _get_flights(query):
    """fast-flights reads only Google's "Other departing flights" block and silently
    drops "Best departing flights" -- which is where the cheap nonstops live.

    Google ships the two as payload[2][0] and payload[3][0]; the library's parse_js
    hardcodes payload[3][0]. Verified 2026-08-07 on CMH-LGA 2026-09-21: block 2 held
    [274, 349, 349, 349, 419] (incl. the cheapest nonstop on the day) and block 3 held
    [293, 384, 545, 545, 545, 589, 591]. Only block 3 came back, so the tool called an
    11h45m 2-stop at $293 the cheapest option when a $274 nonstop existed. This is
    upstream issue #101, open since 2026-03-05.

    Splice the blocks and hand the payload back to the library's own parser -- that
    keeps all the field-mapping in one place instead of forking 50 lines of it.
    """
    from fast_flights.fetcher import fetch_flights_html
    from fast_flights.parser import parse_js
    from selectolax.lexbor import LexborHTMLParser

    html = fetch_flights_html(query)
    script = LexborHTMLParser(html).css_first(r"script.ds\:1")
    if script is None:
        raise ValueError("no ds:1 script -- Google's response format changed")

    text = script.text()
    if "data:" not in text:
        raise NoFlightData("no flight data in Google's page")
    body = text.split("data:", 1)[1].rsplit(",", 1)[0]
    if body.endswith("errorHasStatus: true"):  # the error page parse_js itself checks for
        raise NoFlightData("Google returned an error page")
    payload = json.loads(body)
    if not isinstance(payload, list) or len(payload) < 8:  # parse_js reads payload[7] and payload[3]
        raise ValueError(f"Google's flight data has {len(payload) if isinstance(payload, list) else 0} slots, "
                         "the parser needs 8 -- Google's response format changed")
    payload = splice_blocks(payload)

    # parse_js re-splits on "data:" and strips a trailing comma, so rebuild that shape.
    return dedupe(parse_js(f"data:{json.dumps(payload)},"))


def splice_blocks(payload):
    """Merge Google's "Best" itineraries (payload[2][0]) into the block the library
    reads (payload[3][0]). Returns the payload mutated in place."""
    def block(i):
        slot = payload[i] if i < len(payload) else None
        return (slot[0] or []) if slot else []

    best, other = block(2), block(3)
    if best:
        payload[3] = [best + other, *(payload[3][1:] if payload[3] else [])]
    return payload


def dedupe(found):
    """Blocks can overlap; drop repeats so one itinerary is never ranked twice."""
    seen, unique = set(), []
    for f in found:
        key = (f.price, tuple(f.airlines),
               tuple((s.from_airport.code, s.to_airport.code, tuple(s.departure.time or ()))
                     for s in f.flights))
        if key not in seen:
            seen.add(key)
            unique.append(f)
    return unique


def search(origins, dests, depart, ret=None, adults=1, cabin="economy", max_stops=None,
           target_cpp=TARGET_CPP, saver=None):
    """Every origin x destination pair, merged into one ranked list."""
    import fast_flights as ff

    directions = 2 if ret else 1
    results, errors = [], []

    for o in origins:
        for d in dests:
            legs = [ff.FlightQuery(date=depart, from_airport=o, to_airport=d, max_stops=max_stops)]
            if ret:
                legs.append(ff.FlightQuery(date=ret, from_airport=d, to_airport=o, max_stops=max_stops))
            query = ff.create_query(
                flights=legs,
                trip="round-trip" if ret else "one-way",
                seat=cabin,  # type: ignore[arg-type]  # argparse choices already constrain this
                passengers=ff.Passengers(adults=adults),
                currency="USD",
            )
            try:
                found = _get_flights(query)
            except NoFlightData:  # Google's error page: a bad airport code is the usual cause
                errors.append(f"{o}->{d}: no results (check the airport code)")
                continue
            except Exception as exc:  # one dead pair must not kill the whole run
                errors.append(f"{o}->{d}: no results [{type(exc).__name__}: {exc}]")
                continue

            for f in found:
                if f.price is None or not f.flights:  # no price or no legs: nothing to rank
                    continue
                summary = _leg_summary(f.flights)
                results.append({
                    "airlines": f.airlines,
                    "price": float(f.price),
                    "effective": effective_cost(float(f.price), f.airlines, directions),
                    "ulcc": any(a in ULCC for a in f.airlines),
                    "outbound": summary,
                    "route": f"{o}-{d}",
                    "points": points_view(float(f.price), summary["longest_leg_min"],
                                          f.airlines, directions, target_cpp, saver, cabin),
                })

    results.sort(key=lambda r: (r["effective"], r["outbound"]["duration_min"]))
    return results, errors


def _prices_in(text: str) -> list[int]:
    """Every dollar figure in one scraped result row, cheapest first.

    A row carries more than the fare -- "1 stop", "2h 15m", "$274" -- and Google
    thousands-separates, so a naive \\d+ scan reads "$1,043" as 1. Anchor on the
    dollar sign and strip the commas.
    """
    return sorted(int(m.replace(",", "")) for m in re.findall(r"\$([\d,]+)", text))


def verify_ui(origin: str, dest: str, depart: str, ret: str | None = None, rows: int = 12):
    """Scrape the rendered Google Flights page for one origin-dest pair.

    The protobuf endpoint is the fast path (~3s); this is the ground truth (~45s),
    which is why it is opt-in behind --verify rather than part of every run. Drives
    system Chrome -- never `playwright install`.

    Returns (row_texts, cheapest_price_or_None).
    """
    from playwright.sync_api import sync_playwright

    when = f"on {depart}" + (f" returning {ret}" if ret else " oneway")
    url = (f"https://www.google.com/travel/flights?q=Flights%20to%20{dest}"
           f"%20from%20{origin}%20{when}&curr=USD&hl=en&gl=US").replace(" ", "%20")

    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True)
        page = browser.new_page(locale="en-US")
        try:
            page.goto(url, wait_until="domcontentloaded")
            page.wait_for_selector("li.pIav2d", timeout=45000)
            page.wait_for_timeout(2500)
            texts = [re.sub(r"\s*\n\s*", " | ", r.inner_text().strip())
                     for r in page.query_selector_all("li.pIav2d")[:rows]]
        finally:
            browser.close()

    # Parse the full row, truncate only for display: a row's emissions blurb can
    # push the fare past 200 chars, and truncating first drops it from the diff.
    prices = [p for t in texts for p in _prices_in(t)]
    return [t[:200] for t in texts], (min(prices) if prices else None)


def render_verify(results, origins, dests, depart, ret=None):
    """Diff the endpoint's cheapest fare against the live UI's, per route.

    A disagreement is reported, never resolved: fares genuinely move between two
    searches minutes apart, so a gap is a prompt to look, not proof of a bug.

    Writes to stderr so `--json --verify` still pipes clean JSON on stdout.
    """
    def out(line):
        print(line, file=sys.stderr)

    for o in origins:
        for d in dests:
            out(f"\n-- live UI check {o}->{d} " + "-" * 40)
            try:
                texts, ui_cheapest = verify_ui(o, d, depart, ret)
            except Exception as exc:
                out(f"  scrape failed [{type(exc).__name__}: {exc}]")
                continue
            for t in texts:
                out(f"  {t}")

            route = f"{o}-{d}"
            endpoint = [r["price"] for r in results if r["route"] == route]
            api_cheapest = min(endpoint, default=None)
            if ui_cheapest is None:
                out("  no prices parsed from the page -- Google's markup changed")
            elif api_cheapest is None:
                out(f"  UI cheapest ${ui_cheapest:.0f}; endpoint returned nothing for this route")
            elif abs(api_cheapest - ui_cheapest) < 1:
                out(f"  agree: ${ui_cheapest:.0f}")
            else:
                out(f"  DIFFER: UI ${ui_cheapest:.0f} vs endpoint ${api_cheapest:.0f}")


# ---------------------------------------------------------------------------
# Calendar mode: cheapest fare for every departure day over a year, one route.
#
# Google's own feed for this (FlightsFrontendService/GetCalendarGraph, the price
# graph and date picker) returns exactly this data, but it only answers requests
# carrying the page's anti-bot token (x-goog-batchexecute-bgr). Probed 2026-12-01:
# plain POSTs got error 13, and after ~10 headless page loads Google refused even
# the page's own untouched calendar calls. So this goes through SerpApi's
# google_flights_calendar engine instead (free tier 250 searches/month).
# ---------------------------------------------------------------------------

SERPAPI = "https://serpapi.com/search"
ENV = "~/.config/vault-api/.env"
# Measured 2026-12-01 on JFK-HND: 59, 90, 120 and 180-day ranges all came back full;
# 320 and 365 days returned "no results". A month counts as 30 days, so 12 months is
# exactly two windows per airport pair. Comma lists of airports also return "no results",
# so every origin x destination pair is its own call: NYC-TYO is 6 pairs, 12 searches.
CAL_WINDOW_DAYS = 180
# A window ending past the airlines' sales horizon also returns "no results" for the WHOLE
# window (May 31 - Nov 26 2027 failed on all 6 pairs; May 31 - Oct 17 came back full).
# 320 days out is the furthest end measured to work, so the scan stops there.
CAL_HORIZON_DAYS = 320
# That was measured with 10-day trips, so returns reached 330 days out. A round trip is for
# sale only when its return is, so a longer trip's departures stop sooner (60 days: 270).
CAL_MEASURED_TRIP = 10
SERP_TIMEOUT = 90  # seconds one SerpApi call may take
SERP_CABIN = {"economy": 1, "premium-economy": 2, "business": 3, "first": 4}
# SerpApi stops: 0 any, 1 nonstop, 2 up to one stop, 3 up to two.
SERP_STOPS = {None: 0, 0: 1, 1: 2, 2: 3}


def _serpapi_key() -> str:
    import os
    from pathlib import Path
    if os.environ.get("SERPAPI_KEY"):
        return os.environ["SERPAPI_KEY"]
    try:
        for line in Path(ENV).expanduser().read_text(encoding="utf-8").splitlines():
            name, _, val = line.partition("=")
            val = val.strip()
            if val[:1] in ("'", '"'):  # SERPAPI_KEY="abc" is still abc
                val = val[1:].split(val[0], 1)[0]
            else:  # an unquoted trailing comment is not part of the key
                val = val.split(" #", 1)[0].strip()
            if name.strip().removeprefix("export ").strip() == "SERPAPI_KEY" and val:
                return val
    except OSError:
        pass
    sys.exit(f"--calendar needs SERPAPI_KEY in {ENV} (free key at serpapi.com)")


def _serpapi_get(params: dict) -> dict:
    import urllib.error
    import urllib.parse
    import urllib.request
    url = SERPAPI + "?" + urllib.parse.urlencode({**params, "api_key": _serpapi_key()})
    try:
        with urllib.request.urlopen(url, timeout=SERP_TIMEOUT) as r:
            data = json.load(r)
    except urllib.error.HTTPError as e:  # a 4xx carries SerpApi's reason as JSON {"error": ...}
        try:
            data = json.loads(e.read())
        except ValueError:
            raise e from None
        if not (isinstance(data, dict) and data.get("error")):
            raise
    if not isinstance(data, dict):  # a proxy or glitch can answer 200 with a list or a bare value
        raise RuntimeError("SerpApi returned no JSON object")
    if data.get("error"):
        raise RuntimeError(data["error"])
    return data


def windows(start, days_total: int, step: int = CAL_WINDOW_DAYS):
    """Split [start, start+days_total) into (lo, hi) inclusive ISO date pairs."""
    from datetime import timedelta
    out, lo, end = [], start, start + timedelta(days=days_total - 1)
    while lo <= end:
        hi = min(lo + timedelta(days=step - 1), end)
        out.append((lo.isoformat(), hi.isoformat()))
        lo = hi + timedelta(days=1)
    return out


def horizon_days(trip_days: int) -> int:
    """Furthest departure day out that a calendar search can return, for this trip length."""
    return min(CAL_HORIZON_DAYS, CAL_HORIZON_DAYS + CAL_MEASURED_TRIP - trip_days)


def calendar_end(months: int, today=None, trip_days: int = 0):
    """Last departure day calendar() searches from tomorrow: --months, capped at the horizon."""
    from datetime import date, timedelta
    return (today or date.today()) + timedelta(days=min(months * 30, horizon_days(trip_days)))


def calendar(origins, dests, trip_days, months=12, adults=1, cabin="economy",
             max_stops=None, start=None, fetch=_serpapi_get, today=None):
    """(rows, errors). rows: [(depart, return_or_None, price, route)] for every day Google has
    a fare, sorted by date: the cheapest airport pair wins each day. errors: one line per
    failed call. trip_days 0 means one-way. `today` pins the horizon for a caller that
    plans the calls first and runs them later."""
    from datetime import date, timedelta
    today = today or date.today()
    start = start or today + timedelta(days=1)
    span = min(months * 30, (today + timedelta(days=horizon_days(trip_days)) - start).days + 1)
    base = {
        "engine": "google_flights_calendar",
        "type": 1 if trip_days else 2, "currency": "USD", "hl": "en", "gl": "us",
        "adults": adults, "travel_class": SERP_CABIN[cabin], "stops": SERP_STOPS[max_stops],  # KeyError, never a silent "any"
    }
    if trip_days:
        base["round_trip_days"] = trip_days
    days, errors = {}, []
    for o in origins:
        for d in dests:
            for lo, hi in windows(start, span):
                try:  # a malformed reply is one bad call too: price_rows sits inside
                    data = fetch({**base, "departure_id": o, "arrival_id": d,
                                  "date_range_start": lo, "date_range_end": hi})
                    merge_days(days, price_rows(data), f"{o}-{d}")
                except Exception as exc:  # one bad call must not lose the rest
                    errors.append(f"{o}-{d} {lo}..{hi}: {exc}")
    return sorted(days.values()), errors


def price_rows(data: dict) -> list:
    """[(depart, return_or_None, price)] for every priced day in one calendar response."""
    return [(p["outbound_date"], p.get("return_date"), int(p["price"]))
            for p in data.get("prices") or [] if p.get("outbound_date") and p.get("price") is not None]


def merge_days(days: dict, rows, pair: str) -> dict:
    """Fold one call's rows into {day: (depart, return, price, pair)}: the cheapest wins a day,
    the first seen keeps a tie. calendar() and the Hub's scan both merge through here."""
    for day, ret, price in rows:
        if day not in days or price < days[day][2]:
            days[day] = (day, ret, price, pair)
    return days


def cheapest_by(rows, key):
    """Cheapest row per bucket, buckets in date order. key maps an ISO date to a label."""
    best = {}
    for row in rows:
        k = key(row[0])
        if k not in best or row[2] < best[k][2]:
            best[k] = row
    return list(best.items())


def _week(d: str) -> str:
    from datetime import date
    monday = date.fromisoformat(d)
    monday = monday.fromordinal(monday.toordinal() - monday.weekday())
    return f"wk of {monday.strftime('%b %d')}"


def render_calendar(rows, errors, label, end=None, months=None, today=None):
    def line(r):
        from datetime import date
        dep = date.fromisoformat(r[0]).strftime("%a %b %d %Y")
        ret = f" -> {date.fromisoformat(r[1]).strftime('%a %b %d')}" if r[1] else ""
        return f"${r[2]:>5}  {r[3]:<8} {dep}{ret}"

    if end is not None:
        from datetime import date
        out = (end - (today or date.today())).days  # the search's own today: a run can cross midnight
        capped = months is not None and months * 30 > out
        print(f"Searched departures through {end:%a %b %d %Y}"
              + (f" ({out} days out, the airlines' sales horizon,"
                 f" short of the {months} months asked)" if capped else "") + ".")
    if not rows:
        print("No calendar prices returned.")
    else:
        print(f"Cheapest fare per departure day, {label}. {len(rows)} days priced.\n")
        print("CHEAPEST 10 DAYS")
        for r in sorted(rows, key=lambda r: (r[2], r[0]))[:10]:
            print(f"  {line(r)}")
        print("\nBY MONTH")
        for month, r in cheapest_by(rows, lambda d: d[:7]):
            print(f"  {month}  {line(r)}")
        print("\nBY WEEK")
        for wk, r in cheapest_by(rows, _week):
            print(f"  {wk:<14}{line(r)}")
        print("\nGoogle's lowest display fare per day: no carry-on added, airline not shown.")
        print("Run a normal date search on the days you like for the all-in ranking.")
    for e in errors:
        print(f"  ! {e}", file=sys.stderr)


def annotate(results):
    """Flag connections that are pointless because a nonstop costs about the same."""
    nonstops = [r for r in results if r["outbound"]["stops"] == 0]
    cheapest_nonstop = min((r["effective"] for r in nonstops), default=None)
    for r in results:
        if r["outbound"]["stops"] == 0:
            r["tier"] = "budget" if r["ulcc"] else "nonstop"
        elif cheapest_nonstop is not None and r["effective"] >= cheapest_nonstop - 50:
            r["tier"] = "skip"  # connecting, and a nonstop is within $50
        else:
            r["tier"] = "connect"
    return results


def print_partners():
    """The prebuilt conversion list. One source of truth -- the tool uses this same table."""
    print("Chase Ultimate Rewards transfer partners (verified 2026-07-25)")
    print("Your transferring card is the Sapphire Preferred; Freedom Unlimited feeds it.\n")
    print(f"  {'CODE':<5} {'AIRLINE PROGRAM':<40} {'RATIO':<8} {'SPEED':<10} ALLIANCE REACH")
    reach = {c: [] for c in UR_AIRLINES}
    for alliance, codes in ALLIANCE_PROGRAMS.items():
        for c in codes:
            reach[c].append(alliance)
    for code, (name, ratio, speed) in UR_AIRLINES.items():
        r = "/".join(reach[code]) or "own metal only"
        print(f"  {code:<5} {name:<40} {ratio:<8} {speed:<10} {r}")

    print(f"\n  {'HOTEL PROGRAM':<40} RATIO")
    for name, ratio in ((v[0], v[1]) for v in UR_HOTELS.values()):
        print(f"  {name:<40} {ratio}")

    print("\nWhat this buys you that isn't obvious:")
    print("  Delta and American are NOT Chase partners, but their flights are still")
    print("  reachable -- Delta via Flying Blue or Virgin Atlantic, American and Alaska")
    print("  via any Avios program. Virgin Atlantic prices Delta domestic on a distance")
    print("  chart, which is routinely far cheaper than Delta's own SkyMiles pricing.")
    print("  Southwest and JetBlue are own-program only; no partner miles book them.")
    print("  Spirit, Frontier, Allegiant, Avelo, Breeze and Sun Country reach nothing.")
    print("\n  Emirates Skywards was dropped 2025-10-16. Hyatt drops to 4:3 on the")
    print("  Sapphire Preferred from 2026-10-01. Marriott at 1:1 destroys value --")
    print("  see wiki/facts/chase-marriott-transfer-value.")
    print("  Transfers are one-way and irreversible. Never transfer before confirming")
    print("  the award seat is actually there.")


def render(results, errors, directions, target_cpp=TARGET_CPP):
    if not results:
        print("No flights found.")
        for e in errors:
            print(f"  ! {e}", file=sys.stderr)
        return

    label = "RT" if directions == 2 else "OW"
    print(f"{'':2} {'ROUTE':<9} {'AIRLINE':<20} {'DEPART':<7} {'ARRIVE':<7} "
          f"{'DUR':<7} {'STOPS':<13} {'FARE':>7} {'ALL-IN':>8}  {'POINTS':<16}")
    print("-" * 114)
    for r in results:
        o = r["outbound"]
        dur = f"{o['duration_min'] // 60}h{o['duration_min'] % 60:02d}m"
        stops = "nonstop" if o["stops"] == 0 else f"{o['stops']} via {'/'.join(o['via'])}"
        mark = {"skip": " x", "budget": " $"}.get(r["tier"], "")
        allin = f"${r['effective']:.0f}" + ("*" if r["ulcc"] else "")
        pts = r["points"]
        pts_col = "--" if not pts else ("! " if pts["check"] else "  ") + "/".join(pts["programs"])
        print(f"{mark:<2} {r['route']:<9} {', '.join(r['airlines'])[:20]:<20} "
              f"{o['depart']:<7} {o['arrive']:<7} {dur:<7} {stops:<13} "
              f"${r['price']:>6.0f} {allin:>8}  {pts_col:<16}")

    print(f"\nPrices are {label}, per adult, USD.")
    if any(r["ulcc"] for r in results):
        print(f"* all-in adds ${CARRYON_FEE:.0f}/direction carry-on (ULCC base fare excludes it)")
    if any(r["tier"] == "skip" for r in results):
        print("x connecting itinerary with a nonstop within $50 -- skip")
    print("POINTS = Chase UR programs that can ticket it; -- = no transfer partner reaches it")
    print("Google Flights display prices. Confirm on the airline site before booking.")

    _render_points(results, target_cpp)
    for e in errors:
        print(f"  ! {e}", file=sys.stderr)


def _render_points(results, target_cpp):
    """The award callout. Only ever says 'go look' -- it cannot price an award."""
    flagged = [r for r in results if r["points"] and r["points"]["check"]]
    if not flagged:
        reachable = [r for r in results if r["points"]]
        if reachable:
            # The best points candidate is the PRICIEST reachable fare -- more cash
            # avoided per mile spent. Reporting the cheapest would understate the case.
            best = max(reachable, key=lambda r: r["points"]["implied_cpp"])
            print(f"\nPOINTS: nothing worth a manual check. Best candidate is "
                  f"{', '.join(best['airlines'])} at ${best['price']:.0f}, only "
                  f"~{best['points']['implied_cpp']:.2f}c/pt at typical saver pricing "
                  f"-- under your {target_cpp:.1f}c target, so pay cash.")
        return

    print(f"\nPOINTS -- worth checking award space manually (target {target_cpp:.1f}c/pt):")
    seen = set()
    for r in flagged[:5]:
        p, key = r["points"], (tuple(r["airlines"]), r["price"])
        if key in seen:
            continue
        seen.add(key)
        names = [UR_AIRLINES[c][0] for c in p["programs"]]
        print(f"  {', '.join(r['airlines'])} {r['route']} ${r['price']:.0f}")
        print(f"    transfer 1:1 to {' or '.join(names)}")
        print(f"    break-even {p['breakeven_pts']:,} pts at {target_cpp:.1f}c; "
              f"typical saver ~{p['saver_est']:,} implies {p['implied_cpp']:.2f}c/pt")
    print("  Saver figures are rules of thumb, not award charts -- check the program's own")
    print("  site for real availability and price. Award search is not wired up.")


def selftest():
    """No network. Guards the two things that are actually easy to get wrong."""
    assert resolve("NYC") == ["JFK", "EWR", "LGA"]
    assert resolve("jfk,ewr") == ["JFK", "EWR"]
    assert resolve("NYC,JFK") == ["JFK", "EWR", "LGA"], "dedupe across group + explicit"

    # The whole point: a ULCC fare must not look cheaper than it is. Worked example
    # from the practice node -- a $95 Spirit RT is really ~$253, so a $259 legacy RT
    # with the bag included is a $6 difference, not a $164 one.
    assert effective_cost(95.0, ["Spirit"], 2) == 253.0
    assert effective_cost(259.0, ["Delta"], 2) == 259.0
    gap_before = 259.0 - 95.0
    gap_after = 259.0 - effective_cost(95.0, ["Spirit"], 2)
    assert gap_before == 164.0 and gap_after == 6.0, "carry-on must close the apparent gap"
    assert effective_cost(150.0, ["Frontier"], 1) == 229.0, "one-way charges the bag once"

    # --verify's price parser. A scraped row mixes durations and stop counts in with
    # the fare, and Google thousands-separates, so "$1,043" must not read as 1.
    assert _prices_in("7:00 AM | 1 stop | 5 hr 12 min | $274 | round trip") == [274]
    assert _prices_in("Nonstop | 2 hr 15 min | $1,043") == [1043]
    assert _prices_in("$274 | $293") == [274, 293]
    assert _prices_in("Nonstop | 2 hr 15 min") == [], "no fare shown is not a $0 fare"

    # Cheapest nonstop here is $200, so the $50 cutoff sits at $150.
    rows = annotate([
        {"effective": 200.0, "ulcc": False, "outbound": {"stops": 0}},
        {"effective": 190.0, "ulcc": False, "outbound": {"stops": 1}},  # saves only $10 -- skip
        {"effective": 100.0, "ulcc": False, "outbound": {"stops": 1}},  # saves $100 -- worth it
        {"effective": 260.0, "ulcc": True, "outbound": {"stops": 0}},
    ])
    assert [r["tier"] for r in rows] == ["nonstop", "skip", "connect", "budget"]

    # A cheap ULCC nonstop becomes the baseline every connection is judged against.
    rows = annotate([
        {"effective": 120.0, "ulcc": True, "outbound": {"stops": 0}},
        {"effective": 100.0, "ulcc": False, "outbound": {"stops": 1}},
    ])
    assert [r["tier"] for r in rows] == ["budget", "skip"], \
        "$20 off a nonstop is not worth a connection, whoever flies it"

    # A malformed timestamp must degrade, not crash -- this is what killed the first run.
    assert _parts([], 2) == [None, None]
    assert _parts([7], 2) == [7, None]
    assert _parts([7, 5, 9], 2) == [7, 5]

    class _T:
        def __init__(self, d, t):
            self.date, self.time = d, t

    class _Leg:
        def __init__(self, dep, arr, dur=60):
            self.departure, self.arrival, self.duration = dep, arr, dur
            self.from_airport = self.to_airport = type("A", (), {"code": "XXX"})()

    # Transcon nonstop: JFK 06:00 -> LAX 08:59 is 2h59m on the clock but 6h in the air.
    # Reading the clocks would under-report it by the 3-hour timezone offset.
    transcon = _Leg(_T([2026, 9, 15], [6, 0]), _T([2026, 9, 15], [8, 59]), dur=359)
    assert _leg_summary([transcon])["duration_min"] == 359, "must not read across timezones"
    assert _hhmm(transcon.departure) == "06:00"

    # Connection: two 2h legs with a 1h layover is 5h, and the layover subtraction is
    # valid because both of its clocks are at the same airport.
    hop1 = _Leg(_T([2026, 9, 15], [8, 0]), _T([2026, 9, 15], [10, 0]), dur=120)
    hop2 = _Leg(_T([2026, 9, 15], [11, 0]), _T([2026, 9, 15], [13, 0]), dur=120)
    assert _leg_summary([hop1, hop2])["duration_min"] == 300
    assert _gap(hop1.arrival, hop2.departure) == 60

    # A long domestic connection is still a DOMESTIC award. An 11h JFK-AUS via two
    # stops must not be priced against a long-haul saver band just because it drags.
    long_dom = [_Leg(_T([2026, 9, 15], [8, 0]), _T([2026, 9, 15], [10, 0]), dur=150),
                _Leg(_T([2026, 9, 15], [15, 0]), _T([2026, 9, 15], [17, 0]), dur=130),
                _Leg(_T([2026, 9, 15], [18, 0]), _T([2026, 9, 15], [19, 0]), dur=60)]
    s = _leg_summary(long_dom)
    assert s["duration_min"] > 600, "elapsed really is long"
    assert s["longest_leg_min"] == 150, "but no single leg is long-haul"
    assert saver_estimate(s["longest_leg_min"], 2) == 25_000, "domestic band, not 70k"

    # Overnight layover crossing midnight.
    late = _Leg(_T([2026, 9, 15], [22, 30]), _T([2026, 9, 15], [23, 30]), dur=60)
    nextday = _Leg(_T([2026, 9, 16], [7, 0]), _T([2026, 9, 16], [9, 0]), dur=120)
    assert _gap(late.arrival, nextday.departure) == 450
    # ... and across a month end and a year end (the day of month alone goes negative)
    jan31 = _Leg(_T([2027, 1, 31], [20, 0]), _T([2027, 1, 31], [23, 10]), dur=190)
    feb1 = _Leg(_T([2027, 2, 1], [9, 40]), _T([2027, 2, 1], [12, 0]), dur=140)
    assert _gap(jan31.arrival, feb1.departure) == 630
    dec31 = _Leg(_T([2026, 12, 31], [20, 0]), _T([2026, 12, 31], [23, 0]), dur=180)
    jan1 = _Leg(_T([2027, 1, 1], [1, 0]), _T([2027, 1, 1], [3, 0]), dur=120)
    assert _gap(dec31.arrival, jan1.departure) == 120

    bad = _Leg(_T([2026, 9, 15], []), _T([2026, 9, 15], [9, 20]), dur=95)
    assert _leg_summary([bad])["duration_min"] == 95, "malformed clock, duration still right"
    assert _hhmm(bad.departure) == "--:--"
    assert _gap(bad.departure, bad.arrival) == 0, "malformed gap is 0, never negative"

    # --- points layer ---
    # Direct partners.
    assert "UA" in programs_for(["United"])
    assert "AC" in programs_for(["United"]), "Aeroplan tickets Star metal, not just Air Canada"
    assert "WN" == programs_for(["Southwest"])[0]

    # The non-obvious reach: neither Delta nor American is a Chase partner, but both
    # are bookable with miles he can actually get to.
    assert set(programs_for(["Delta"])) == {"AF", "VS"}, "Flying Blue + Virgin Atlantic"
    assert set(programs_for(["American"])) == {"BA", "IB", "EI"}, "any Avios program"
    assert programs_for(["Alaska"]) == ["BA", "IB", "EI"], "Alaska is oneworld"

    # Same alliance across a connection keeps the reach.
    assert programs_for(["United", "Lufthansa"]) == ["UA", "AC", "SQ"]
    assert programs_for(["American", "British Airways"]) == ["BA", "IB", "EI"]

    # Mixed alliances reach NOTHING -- one program has to cover the whole ticket.
    # Unioning here invented an Avios booking for an Icelandair segment.
    assert programs_for(["Icelandair", "Finnair"]) == [], "Icelandair is in no alliance"
    assert programs_for(["United", "Delta"]) == [], "no program tickets both"
    assert programs_for(["Delta", "Virgin Atlantic"]) == ["AF", "VS"], \
        "the Delta/AF-KLM/Virgin JV means both programs cover both carriers"

    # ULCCs reach nothing. Emirates was dropped, so it must not resolve either.
    assert programs_for(["Spirit"]) == []
    assert programs_for(["Frontier", "Allegiant"]) == []
    assert programs_for(["United", "Spirit"]) == [], "one unreachable leg kills it"
    assert "EK" not in UR_AIRLINES, "Emirates dropped 2025-10-16"
    assert len(UR_AIRLINES) == 10

    # Break-even: cheap cash should not trigger a check, expensive cash should.
    cheap = points_view(339.0, 200, ["United"], 2, 2.0)
    assert cheap and cheap["breakeven_pts"] == 16_950
    assert cheap["saver_est"] == 25_000 and not cheap["check"], \
        "$339 RT against a 25k saver is ~1.36c/pt -- pay cash"

    rich = points_view(900.0, 200, ["United"], 2, 2.0)
    assert rich and rich["check"] and rich["implied_cpp"] == 3.6, \
        "$900 RT against the same 25k saver is 3.6c/pt -- check award space"

    # No reachable program means no opinion at all, however expensive the fare.
    assert points_view(2000.0, 200, ["Spirit"], 2, 2.0) is None

    # The cpp target is the lever. $450 RT against a 25k saver is 1.8c: below a 2.0
    # target, above a 1.2 one. Same fare, different answer, purely from what he
    # thinks a point is worth.
    lo = points_view(450.0, 200, ["Delta"], 2, 2.0)
    hi = points_view(450.0, 200, ["Delta"], 2, 1.2)
    assert lo and hi and lo["implied_cpp"] == 1.8
    assert lo["check"] is False and hi["check"] is True

    # Longer flights assume a pricier saver band, and --saver overrides the guess.
    assert saver_estimate(300, 1) == 12_500
    assert saver_estimate(500, 1) == 25_000
    assert saver_estimate(800, 2) == 70_000
    override = points_view(500.0, 200, ["United"], 1, 2.0, saver_override=8_000)
    assert override and override["saver_est"] == 8_000

    # Cabin scales the saver. Quoting an economy award against a business fare is how
    # a $3,000 transatlantic ticket faked a 12c/pt redemption.
    assert saver_estimate(450, 1, "economy") == 25_000
    assert saver_estimate(450, 1, "business") == 70_000
    assert saver_estimate(450, 2, "business") == 140_000

    econ = points_view(3000.0, 450, ["British Airways"], 2, 2.0, cabin="economy")
    biz = points_view(3000.0, 450, ["British Airways"], 2, 2.0, cabin="business")
    assert econ and biz
    assert econ["implied_cpp"] == 6.0 and biz["implied_cpp"] == 2.14
    assert biz["check"] is True, "transatlantic business at $3k is still worth a look"
    assert biz["saver_est"] > econ["saver_est"], "business must not use the economy band"

    # --- calendar mode ---
    from datetime import date
    w = windows(date(2027, 1, 1), 12 * 30)
    assert w == [("2027-01-01", "2027-06-29"), ("2027-06-30", "2027-12-26")], w
    assert len(windows(date(2027, 1, 1), 6 * 30)) == 1, "6 months is one call per pair"
    w = windows(date(2027, 1, 1), 365, step=60)
    assert all(date.fromisoformat(b[0]).toordinal() == date.fromisoformat(a[1]).toordinal() + 1
               for a, b in zip(w, w[1:], strict=False)), "windows must tile the span with no gap or overlap"
    assert w[-1][1] == "2027-12-31"

    calls = []

    def fake(params):
        calls.append(params)
        if params["departure_id"] == "EWR" and len(calls) == 4:  # EWR's second window
            raise RuntimeError("no results")
        cheap = 120 if params["departure_id"] == "EWR" else 150
        return {"prices": [
            {"outbound_date": params["date_range_start"], "return_date": "x", "price": 300},
            {"outbound_date": "2027-01-05", "price": cheap},
            {"outbound_date": "2027-01-06", "price": None},  # no fare is not a $0 fare
        ]}

    # The horizon clamp: today's run must never ask past 320 days out, however many months.
    calls.clear()
    calendar(["JFK"], ["NRT"], 7, months=24, fetch=lambda p: calls.append(p) or {})
    from datetime import timedelta
    assert max(c["date_range_end"] for c in calls) == \
        (date.today() + timedelta(days=CAL_HORIZON_DAYS)).isoformat(), "scan stops at the horizon"
    assert len(calls) == 2, "12 months from tomorrow is 2 windows once clamped"
    assert calendar_end(24).isoformat() == max(c["date_range_end"] for c in calls), "the printed end is the real one"
    assert calendar_end(1) == date.today() + timedelta(days=30)
    calls.clear()
    pinned = date(2027, 6, 1)  # a caller's today pins the windows, whatever the clock says
    calendar(["JFK"], ["NRT"], 7, fetch=lambda p: calls.append(p) or {}, today=pinned)
    assert calls[0]["date_range_start"] == "2027-06-02" and \
        calls[-1]["date_range_end"] == calendar_end(12, pinned).isoformat()
    calls.clear()
    # A 60-day trip's returns must stay inside the horizon too: departures stop at 270 days.
    calendar(["JFK"], ["NRT"], 60, fetch=lambda p: calls.append(p) or {}, today=pinned)
    assert calls[-1]["date_range_end"] == (pinned + timedelta(days=270)).isoformat() == \
        calendar_end(12, pinned, 60).isoformat(), "a long trip's last return is inside the horizon"
    calls.clear()

    # SerpApi's 4xx carries its reason as JSON; the message must survive, not "HTTP Error 400"
    import io
    import os
    import urllib.error
    import urllib.request
    real_open, key = urllib.request.urlopen, os.environ.get("SERPAPI_KEY")
    os.environ["SERPAPI_KEY"] = "selftest"
    try:
        for body, want in ((b'{"error": "Invalid date range"}', "Invalid date range"),
                           (b"<html>bad gateway</html>", "HTTP Error 502")):
            def refuse(url, timeout=None, body=body):
                raise urllib.error.HTTPError(url, 502 if b"html" in body else 400, "x", email.message.Message(), io.BytesIO(body))
            urllib.request.urlopen = refuse
            try:
                _serpapi_get({})
                raise AssertionError("an HTTP error must raise")
            except (RuntimeError, urllib.error.HTTPError) as e:
                assert want in str(e), str(e)
    finally:
        urllib.request.urlopen = real_open
        if key is None:
            os.environ.pop("SERPAPI_KEY", None)
        else:
            os.environ["SERPAPI_KEY"] = key

    rows, errs = calendar(["JFK", "EWR"], ["NRT"], 7, start=date.today() + timedelta(days=1),
                          fetch=fake)
    assert len(calls) == 4, "2 pairs x 2 windows, one airport each side per call"
    assert calls[0]["departure_id"] == "JFK" and calls[0]["arrival_id"] == "NRT"
    assert calls[0]["round_trip_days"] == 7
    assert calls[0]["type"] == 1 and calls[0]["stops"] == 0 and calls[0]["travel_class"] == 1
    assert len(errs) == 1 and "EWR-NRT" in errs[0], "one failed call is reported, not fatal"
    assert ("2027-01-05", None, 120, "EWR-NRT") in rows, "cheapest pair wins the day"
    assert not any(r[0] == "2027-01-06" for r in rows)
    assert [r[0] for r in rows] == sorted(r[0] for r in rows), "rows come back in date order"

    calendar(["JFK"], ["NRT"], 0, months=1, start=date(2027, 1, 1), fetch=fake,
                     max_stops=0, cabin="business")
    assert calls[-1]["type"] == 2 and "round_trip_days" not in calls[-1]
    assert calls[-1]["stops"] == 1 and calls[-1]["travel_class"] == 3, "nonstop business maps right"
    try:  # an unmapped stop count must refuse, not search "any stops"
        calendar(["JFK"], ["NRT"], 0, months=1, fetch=fake, max_stops=3)
        raise AssertionError("max_stops=3 must raise")
    except KeyError:
        pass

    import tempfile
    global ENV
    real_env, key = ENV, os.environ.pop("SERPAPI_KEY", None)
    try:  # a quoted .env value is the bare key
        with tempfile.NamedTemporaryFile("w", suffix=".env", delete=False) as f:
            f.write('SERPAPI_KEY="abc"\n')
        ENV = f.name
        assert _serpapi_key() == "abc", _serpapi_key()
    finally:
        ENV = real_env
        os.unlink(f.name)
        if key is not None:
            os.environ["SERPAPI_KEY"] = key

    sample = [("2027-01-04", None, 400, "A-B"), ("2027-01-06", None, 250, "A-B"),
              ("2027-01-11", None, 300, "A-B"), ("2027-02-01", None, 500, "A-B")]
    assert cheapest_by(sample, lambda d: d[:7]) == [("2027-01", sample[1]), ("2027-02", sample[3])]
    assert _week("2027-01-06") == _week("2027-01-04") == "wk of Jan 04", "Mon-Sun weeks"
    assert len(cheapest_by(sample, _week)) == 3
    print("selftest ok")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("origin", nargs="?", help="airport, comma list, or group (NYC, LON, BAY, CHI, WAS, TYO)")
    p.add_argument("dest", nargs="?", help="airport, comma list, or group")
    p.add_argument("depart", nargs="?", help="YYYY-MM-DD")
    p.add_argument("ret", nargs="?", default=None, help="YYYY-MM-DD; omit for one-way")
    p.add_argument("--adults", type=int, default=1)
    p.add_argument("--cabin", default="economy",
                   choices=["economy", "premium-economy", "business", "first"])
    p.add_argument("--max-stops", type=int, default=None)
    p.add_argument("--cpp", type=float, default=TARGET_CPP,
                   help=f"cents-per-point you value UR at (default {TARGET_CPP})")
    p.add_argument("--saver", type=int, default=None,
                   help="known one-way saver award in miles, overrides the estimate")
    p.add_argument("--partners", action="store_true", help="print the transfer partner table and exit")
    p.add_argument("--json", action="store_true", help="raw results, for downstream use")
    p.add_argument("--verify", action="store_true",
                   help="cross-check each route against the rendered Google Flights page "
                        "(~45s/route vs ~3s; opt-in for when a result looks wrong)")
    p.add_argument("--trip", type=int, default=None,
                   help="also save the top 10 to this trip's flight research on the Hub")
    p.add_argument("--calendar", type=int, metavar="DAYS", default=None,
                   help="cheapest fare for every departure day over --months, at DAYS-long "
                        "round trips (0 = one-way). Needs SERPAPI_KEY; no depart date")
    p.add_argument("--months", type=int, default=12, help="calendar span (default 12)")
    p.add_argument("--selftest", action="store_true")
    a = p.parse_args()

    if a.selftest:
        selftest()
        return
    if a.partners:
        print_partners()
        return
    if a.calendar is not None:
        if not (a.origin and a.dest):
            p.error("origin and dest are required")
        if a.calendar < 0 or a.months < 1:  # refused before any search is spent
            p.error("--calendar must be 0 or more days and --months at least 1")
        if horizon_days(a.calendar) < 1:  # no departure day has its return on sale
            p.error(f"--calendar trips longer than {horizon_days(0) + CAL_MEASURED_TRIP - 1} days "
                    "return past the sales horizon")
        if a.depart or a.trip is not None:
            p.error("--calendar searches every day itself: drop the depart date and --trip")
        if a.max_stops not in SERP_STOPS:
            p.error("--calendar takes --max-stops 0, 1 or 2")
        from datetime import date
        today = date.today()
        end = calendar_end(a.months, today, a.calendar)
        rows, errors = calendar(resolve(a.origin), resolve(a.dest), a.calendar, a.months,
                                adults=a.adults, cabin=a.cabin, max_stops=a.max_stops, today=today)
        if a.json:
            json.dump({"through": end.isoformat(),
                       "days": [{"depart": d, "return": r, "price": pr, "route": rt}
                                for d, r, pr, rt in rows],
                       "errors": errors}, sys.stdout, indent=2)
            print()
        else:
            trip = f"{a.calendar}-day round trips" if a.calendar else "one-way"
            render_calendar(rows, errors, f"{a.origin.upper()}-{a.dest.upper()} {trip}, {a.cabin}",
                            end, a.months, today)
        return
    if not (a.origin and a.dest and a.depart):
        p.error("origin, dest and depart are required")

    origins, dests = resolve(a.origin), resolve(a.dest)
    results, errors = search(
        origins, dests, a.depart, a.ret,
        adults=a.adults, cabin=a.cabin, max_stops=a.max_stops,
        target_cpp=a.cpp, saver=a.saver,
    )
    results = annotate(results)

    if a.json:
        json.dump({"results": results, "errors": errors}, sys.stdout, indent=2)
        print()
    else:
        render(results, errors, 2 if a.ret else 1, target_cpp=a.cpp)

    if a.trip is not None:
        save_research(a.trip, vars(a), results, errors)

    if a.verify:
        render_verify(results, origins, dests, a.depart, a.ret)


def save_research(trip_id, args, results, errors, db_path=None):
    """Top 10 into trips.db flight_research; the Hub's flights tab shows it."""
    import sqlite3
    from contextlib import closing
    from pathlib import Path
    if db_path is None:
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "dashboard"))
        from vault_path import vault_root
        db_path = vault_root() / "data" / "trips.db"
    query = {k: args.get(k) for k in ("origin", "dest", "depart", "ret", "adults", "cabin", "max_stops")}
    with closing(sqlite3.connect(db_path)) as conn, conn:
        if not conn.execute("SELECT 1 FROM trips WHERE id=?", (trip_id,)).fetchone():
            sys.exit(f"no trip {trip_id} in {db_path}")
        conn.execute(
            "INSERT INTO flight_research (trip_id, query, results, errors) VALUES (?,?,?,?)",
            (trip_id, json.dumps(query), json.dumps(results[:10]), json.dumps(errors)))
    print(f"saved top {min(len(results), 10)} to trip {trip_id} flight research", file=sys.stderr)


if __name__ == "__main__":
    main()
