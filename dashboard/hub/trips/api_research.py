"""Travel Research, scan half: quote, start a scan, poll it (spec
docs/specs/2026-12-01-travel-research-hub-design.md).

One scan at a time. A daemon thread runs flight-search.py's own `calendar()`
in-process with a recording `fetch`, then prices each month's cheapest calendar
day with the free single-date search. The page polls the scan row.
"""

from __future__ import annotations

import fcntl
import hashlib
import importlib.util
import json
import os
import tempfile
import math
import re
import statistics
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path

from flask import jsonify, make_response, render_template, request
from sqlite_helpers import close_scoped

from . import api as _api
from . import db, db_research
from .api_intake import _cross_site
from .api_items import _FARE_TIMEOUT, _run_fare_search
from .api_trips import _create_trip

_spec = importlib.util.spec_from_file_location(
    "flight_search", Path(__file__).resolve().parents[3] / "bin" / "flight-search.py")
assert _spec is not None and _spec.loader is not None  # the file ships in bin/
_FS = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_FS)

class _ScanLock:
    """One lock for every process on this trips.db: the Hub, and the Rivera Trips mirror where
    admin opens research too. A flock on a file named after the DB, so a sweep in one process
    sees the other's live scan, and a dead holder lets go by itself. Held from a scan's POST
    to the end of its thread, so it belongs to an open file, never a thread; any thread may
    release it. Same calls as threading.Lock (acquire, release, locked, with)."""

    def __init__(self):
        self._fd = None
        self._mu = threading.Lock()

    def _path(self) -> str:
        key = hashlib.sha1(str(Path(str(db._db_path)).resolve()).encode()).hexdigest()[:12]
        return os.path.join(tempfile.gettempdir(), f"trips-scan-{key}.lock")

    def _try(self):
        fd = os.open(self._path(), os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
        except BlockingIOError:
            os.close(fd)
            return None

    def acquire(self, blocking: bool = True, timeout: float = -1) -> bool:
        end = time.monotonic() + timeout if timeout >= 0 else math.inf
        while (fd := self._try()) is None:
            if not blocking or time.monotonic() >= end:
                return False
            time.sleep(0.05)
        with self._mu:
            self._fd = fd
        return True

    def release(self) -> None:
        with self._mu:
            fd, self._fd = self._fd, None
        if fd is None:
            raise RuntimeError("release unlocked lock")
        os.close(fd)

    def locked(self) -> bool:
        if db._db_path is None:
            return False
        fd = self._try()
        if fd is None:
            return True
        os.close(fd)
        return False

    def __enter__(self):
        self.acquire()
        return self

    def __exit__(self, *exc):
        self.release()


_SCAN_LOCK = _ScanLock()
_SWEEP_WAIT = 5  # seconds a scan start waits out a sweep's SELECT; a live scan holds the lock far longer
_JOB_DEADLINE = 600  # seconds for the whole job
_MAX_SEARCHES = 24
_MAX_DAY_PAIRS = 9  # two 3-airport metro groups, the largest in flight-search.py GROUPS
# ponytail: SerpApi serves an exact repeat within 1 h free but never says which call was one, so the
# page never predicts cost: a scan needs its whole plan in the balance, and a cache hit just leaves more.
_ACCT_TTL = 60
_ACCT = {"at": 0.0, "left": None, "plan": None}
_ACCT_LOCK = threading.Lock()  # one balance read at a time for quotes
_CODES = r"[A-Z]{3}(,[A-Z]{3})*"


def _account_left() -> int:
    """SerpApi searches left this month (account.json is free, not counted)."""
    try:
        key = _FS._serpapi_key()
    except SystemExit as e:
        raise RuntimeError(str(e.code))
    url = "https://serpapi.com/account.json?" + urllib.parse.urlencode({"api_key": key})
    try:
        with urllib.request.urlopen(url, timeout=20) as r:
            acct = json.load(r)
    except urllib.error.HTTPError as e:  # a 4xx carries SerpApi's reason as JSON, as in _serpapi_get
        try:
            reason = json.loads(e.read()).get("error")
        except (ValueError, AttributeError):
            reason = None
        raise RuntimeError(reason or str(e)) from None
    if acct.get("error"):  # a 200 can still carry SerpApi's reason (a revoked key)
        raise RuntimeError(acct["error"])
    _ACCT["plan"] = acct.get("searches_per_month")  # the page's "of N"; the plan can change
    # extra credits (searches carried over on a downgrade) are spent too; total = plan left + extra
    left = acct.get("total_searches_left")
    if left is None:
        left = acct.get("plan_searches_left")
    if left is None:
        raise RuntimeError("SerpApi account read has no searches-left figure")
    return int(left)


def _left_cached() -> int:
    """A failed read is cached too, so SerpApi being down costs one 20 s wait a minute, not one per quote.
    A quote arriving during a read waits for it instead of reading the half-written cache as unreadable."""
    with _ACCT_LOCK:
        if _ACCT["at"] and time.monotonic() - _ACCT["at"] < _ACCT_TTL:
            if _ACCT["left"] is None:
                raise RuntimeError("SerpApi balance unreadable")
            return _ACCT["left"]
        _ACCT.update(at=time.monotonic(), left=None)
        _ACCT["left"] = _account_left()
        return _ACCT["left"]


def _sweep_stale() -> None:
    """Every scan holds `_SCAN_LOCK` from its POST to the end of its thread, so while the
    lock is free no scan on this trips.db is alive (Hub or mirror), and any row still
    `scanning`/`pricing` is dead: left by a restart, or by a thread whose final status write
    failed. Holding the lock for the sweep means no scan can start halfway through it. Runs at the top of every
    research API GET (quote, routes, route, scan), scan start and route delete; the page itself,
    price-day and make-trip skip it (the module loads before `db.init`, so an import-time call
    would see no DB): a restart's dead row ends on the first such request after it."""
    if db._db_path is None or not _SCAN_LOCK.acquire(blocking=False):
        return
    try:
        with db._conn() as conn:
            if conn.execute("SELECT 1 FROM research_scans WHERE status IN ('scanning','pricing')").fetchone():
                db_research.finish_running_scans(conn, "scan stopped before it finished")
    finally:
        _SCAN_LOCK.release()



def _body() -> dict:
    """The JSON body when it is an object; a list or string body reads as empty (400, not 500)."""
    body = request.get_json(silent=True)
    return body if isinstance(body, dict) else {}


def _scan_args(origin, dest, days):
    """(origin, dest, days, error). Codes are airports or city groups, days 1 to 60."""
    origin, dest = str(origin or "").strip().upper(), str(dest or "").strip().upper()
    if not (re.fullmatch(_CODES, origin) and re.fullmatch(_CODES, dest)):
        return origin, dest, 0, "origin and dest must be airport codes, e.g. NYC or JFK,EWR"
    if not re.fullmatch(r"[0-9]{1,2}", str(days)) or not 1 <= int(days) <= 60:  # isdigit takes "²"
        return origin, dest, 0, "trip length must be 1 to 60 days"
    o, d = _FS.resolve(origin), _FS.resolve(dest)
    if set(o) & set(d):  # JFK-JFK would spend a search on nothing
        return origin, dest, 0, "origin and dest share an airport"
    if len(o) * len(d) > _MAX_DAY_PAIRS:  # one limit with price-day, so every scanned route can price a day; also stops _plan building millions
        return origin, dest, 0, f"{len(o) * len(d)} airport pairs is over the {_MAX_DAY_PAIRS} a route can have"
    return origin, dest, int(days), ""


def _plan(origin: str, dest: str, days: int, today=None) -> list[dict]:
    """Every call calendar() will make, built by running it with a fetch that spends nothing.
    A scan passes the POST's `today` so a midnight crossing cannot move its windows."""
    calls = []

    def planner(p):
        calls.append({"pair": f"{p['departure_id']}-{p['arrival_id']}",
                      "lo": p["date_range_start"], "hi": p["date_range_end"]})
        return {}

    _FS.calendar(_FS.resolve(origin), _FS.resolve(dest), days, fetch=planner, today=today)
    return calls


def _ribbon_steps(prices) -> list[int]:
    """Five ascending cut points at the 1/6 to 5/6 quantiles of the route's own fares, floored to whole
    dollars: calendar fares are whole dollars, so a fare's step is unchanged, each cut is the top fare
    its step can hold (the legend label), and two cuts that print the same are the same cut."""
    p = sorted(prices)
    if not p:
        return []
    if len(p) == 1:
        return [math.floor(p[0])] * 5
    return [math.floor(q) for q in statistics.quantiles(p, n=6, method="inclusive")]


@_api.bp.route("/research/api/quote", methods=["GET"])
def api_research_quote():
    _sweep_stale()
    origin, dest, days, err = _scan_args(request.args.get("origin"), request.args.get("dest"),
                                         request.args.get("days"))
    if err:
        return jsonify({"error": err}), 400
    calls = _plan(origin, dest, days)
    if len(calls) > _MAX_SEARCHES:
        return jsonify({"error": f"{len(calls)} searches is over the {_MAX_SEARCHES} limit"}), 400
    try:
        left = _left_cached()
    except Exception:
        left = None
    return jsonify({"total": len(calls), "left": left, "plan": _ACCT["plan"]})


@_api.bp.route("/research/api/scans", methods=["POST"])
def api_start_scan():
    if bad := _cross_site():
        return bad
    _sweep_stale()
    body = _body()
    origin, dest, days, err = _scan_args(body.get("origin"), body.get("dest"), body.get("days"))
    if err:
        return jsonify({"error": err}), 400
    today = date.today()  # once: the thread plans the same windows even across midnight
    calls = _plan(origin, dest, days, today)
    if len(calls) > _MAX_SEARCHES:
        return jsonify({"error": f"{len(calls)} searches is over the {_MAX_SEARCHES} limit"}), 400
    # held through the balance read (up to 20 s), so a second click meanwhile gets the 409 below;
    # the wait lets a sweep (a SELECT under the same lock, on any GET) finish instead of refusing
    if not _SCAN_LOCK.acquire(timeout=_SWEEP_WAIT):
        return jsonify({"error": "a scan is already running or starting"}), 409
    started = False
    try:
        try:  # read fresh under the lock: no other scan can spend between this read and the start
            left = _account_left()
        except Exception as e:  # unreadable fails closed
            return jsonify({"error": f"could not read the SerpApi balance: {e}"}), 409
        _ACCT.update(at=time.monotonic(), left=left)
        if left < len(calls):
            return jsonify({"error": f"{len(calls)} searches needed, {left} left"}), 409
        with db._conn() as conn:
            sid = db_research.create_scan(conn, db_research.upsert_route(conn, origin, dest, days),
                                          len(calls))
        try:
            threading.Thread(target=_scan_job, args=(sid, origin, dest, days, today), daemon=True).start()
        except RuntimeError as e:  # no thread: the row would sit in scanning until a restart
            with db._conn() as conn:
                db_research.update_scan(conn, sid, status="failed", finished_at=db_research._now(),
                                        errors=[f"could not start the scan: {e}"])
            return jsonify({"error": f"could not start the scan: {e}"}), 503
        started = True
        return jsonify({"scan_id": sid}), 202
    finally:
        if not started:
            _SCAN_LOCK.release()


@_api.bp.route("/research/api/scans/<int:scan_id>", methods=["GET"])
def api_get_scan(scan_id):
    _sweep_stale()
    with db._conn() as conn:
        s = db_research.get_scan(conn, scan_id)
        r = db_research.get_route(conn, s["route_id"]) if s else None
    if s is None:
        return jsonify({"error": "not found"}), 404
    cut = _viewer_today(request.args.get("today"))  # the ribbon drops past days by the viewer's date
    good = [c for c in s["calls"] if isinstance(c, dict) and all(isinstance(c.get(k), str) for k in ("pair", "lo", "hi"))]
    cov = {f"{c['pair']}|{c['lo']}|{c['hi']}": "ok" if c.get("ok") else "error" for c in good}
    if r and good and len(good) == len(s["calls"]) and s["status"] != "scanning":
        # windows the deadline or a restart cut never reach the log: re-plan to name them. The first
        # call is always the first window (start = today + 1), so its lo pins the scan's own today.
        # ponytail: a later change to the horizon constant or to GROUPS re-plans an old scan's windows
        # differently; store the planned windows on the row if either ever changes under saved scans.
        try:
            today = date.fromisoformat(min(c["lo"] for c in good)) - timedelta(days=1)
        except ValueError:  # a row not written by this code: show what it logged, name nothing missing
            today = None
        for p in _plan(r["origin"], r["dest"], r["trip_days"], today) if today else []:
            cov.setdefault(f"{p['pair']}|{p['lo']}|{p['hi']}", "not run")
    return jsonify({
        "route_id": s["route_id"], "status": s["status"], "progress": s["progress"], "searches": s["searches"],
        "days": s["days"], "months": s["months"], "errors": s["errors"],
        "coverage": cov,
        "steps": _ribbon_steps([d[1] for d in s["days"] if d[0] >= cut]),  # the days the ribbon shows
    })


@_api.bp.route("/research")
def research_page():
    """The Travel Research page. The mirror withholds the prefix too; this 404 is the belt."""
    if _api.is_guest():
        return jsonify({"error": "not found"}), 404
    return _api._no_store(make_response(render_template("trips-research.html")))


@_api.bp.route("/research/api/routes", methods=["GET"])
def api_list_routes():
    _sweep_stale()
    with db._conn() as conn:
        rows = db_research.list_routes(conn)
    # most recent scan first; routes never scanned last
    rows.sort(key=lambda r: ((r["latest_scan"] or {}).get("started_at") or "", r["id"]), reverse=True)
    return jsonify({"routes": rows})


@_api.bp.route("/research/api/routes/<int:route_id>", methods=["GET"])
def api_get_route(route_id):
    _sweep_stale()
    with db._conn() as conn:
        r = db_research.get_route(conn, route_id)
    if r is None:
        return jsonify({"error": "not found"}), 404
    return jsonify(r)


@_api.bp.route("/research/api/routes/<int:route_id>", methods=["DELETE"])
def api_delete_route(route_id):
    if request.headers.get("Sec-Fetch-Site", "none") not in ("same-origin", "none"):  # no body, so no is_json test
        return jsonify({"error": "send this from the Hub page"}), 403
    _sweep_stale()
    # one writer at a time: every route or scan write holds `_SCAN_LOCK`, so nothing here asks
    # whether a scan is alive. A scan holds it from its POST (before its row exists) to its end.
    if not _SCAN_LOCK.acquire(timeout=_SWEEP_WAIT):
        return jsonify({"error": "a scan is running or starting"}), 409
    try:
        with db._conn() as conn:
            if db_research.get_route(conn, route_id) is None:
                return jsonify({"error": "not found"}), 404
            db_research.delete_route(conn, route_id)
    finally:
        _SCAN_LOCK.release()
    return jsonify({"ok": True})


def _viewer_today(raw) -> str:
    """The page's local date, so a viewer west or east of the Hub sees the same first day the server allows.
    Only within a day of the Hub's date (time zones never differ by more); anything else is the Hub's date."""
    hub = date.today()
    try:
        v = date.fromisoformat(str(raw or ""))
    except ValueError:
        return hub.isoformat()
    return v.isoformat() if abs((v - hub).days) <= 1 else hub.isoformat()


def _day_args(body, origin, dest):
    """(origin, dest, depart, ret, error) for one priced day."""
    origin, dest = str(origin or "").strip().upper(), str(dest or "").strip().upper()
    if not (re.fullmatch(_CODES, origin) and re.fullmatch(_CODES, dest)):
        return origin, dest, "", "", "origin and dest must be airport codes"
    dates = []
    for k in ("depart", "return"):
        try:
            dates.append(datetime.strptime(str(body.get(k) or ""), "%Y-%m-%d").date().isoformat())
        except ValueError:
            return origin, dest, "", "", f"{k} must be a date, YYYY-MM-DD"
    if dates[1] <= dates[0]:
        return origin, dest, "", "", "return must be after depart"
    if dates[0] < _viewer_today(body.get("today")):  # an aged scan's past day: nobody can buy it
        return origin, dest, "", "", "that day has passed"
    n = len(_FS.resolve(origin)) * len(_FS.resolve(dest))
    if n > _MAX_DAY_PAIRS:  # every pair is a Google search inside one 180 s subprocess
        return origin, dest, "", "", f"{n} airport pairs is over the {_MAX_DAY_PAIRS} a day search covers"
    return origin, dest, dates[0], dates[1], ""


def _price(origin, dest, depart, ret) -> dict:
    try:
        return _run_fare_search(origin, dest, depart, ret)
    except Exception as e:
        return {"fares": [], "errors": [str(e)], "status": 500}


_DAY_LOCK = threading.Lock()  # one fare search at a time from day clicks
_DAY_GEN = {"n": 0, "lock": threading.Lock(), "by": {}}  # page id -> its latest click
_DAY_PAGES = 256  # ponytail: forget every page past this many; a forgotten page's queued click just runs


@_api.bp.route("/research/api/price-day", methods=["POST"])
def api_price_day():
    if bad := _cross_site():
        return bad
    body = _body()
    origin, dest, depart, ret, err = _day_args(body, body.get("origin"), body.get("dest"))
    if err:
        return jsonify({"error": err}), 400
    page = str(body.get("page") or "")[:64]  # one id per open page: another tab's click never overtakes this one
    with _DAY_GEN["lock"]:
        if len(_DAY_GEN["by"]) >= _DAY_PAGES and page not in _DAY_GEN["by"]:
            _DAY_GEN["by"].clear()
        _DAY_GEN["n"] += 1
        gen = _DAY_GEN["by"][page] = _DAY_GEN["n"]
    # clicks queue behind the running search; one a newer click on the same page overtook is dropped
    # unrun, so each page costs at most its running search and its latest click. A queued click rechecks
    # every half second, so an overtaken one answers at once instead of holding one of the browser's
    # ~6 connections to the Hub until the running search ends
    def overtaken():
        return gen != _DAY_GEN["by"].get(page, gen)
    while not _DAY_LOCK.acquire(timeout=0.5):
        if overtaken():
            return jsonify({"error": "a newer day was picked"}), 409
    try:
        if overtaken():
            return jsonify({"error": "a newer day was picked"}), 409
        res = _price(origin, dest, depart, ret)
    finally:
        _DAY_LOCK.release()
    return jsonify({"fares": res.get("fares", []), "errors": res.get("errors", [])}), res.get("status", 200)


@_api.bp.route("/research/api/routes/<int:route_id>/trip", methods=["POST"])
def api_route_trip(route_id):
    """Price the picked day, then make the trip and save the fares as its flight research."""
    if bad := _cross_site():
        return bad
    body = _body()
    with db._conn() as conn:
        route = db_research.get_route(conn, route_id)
    if route is None:
        return jsonify({"error": "not found"}), 404
    # price the pair the day card priced (one airport pair of a city group); name the trip by the route
    o, d, depart, ret, err = _day_args(body, body.get("origin") or route["origin"],
                                       body.get("dest") or route["dest"])
    if err:
        return jsonify({"error": err}), 400
    if not (set(_FS.resolve(o)) <= set(_FS.resolve(route["origin"]))
            and set(_FS.resolve(d)) <= set(_FS.resolve(route["dest"]))):
        return jsonify({"error": f"{o}-{d} is not a pair of the {route['origin']}-{route['dest']} route"}), 400
    with _DAY_LOCK:  # one day search at a time, make-trip included; a scan's month pricing runs on its own
        res = _price(o, d, depart, ret)
    if res.get("status") or not res.get("fares"):
        msg = (res.get("errors") or ["no fares returned"])[0]
        return jsonify({"error": f"could not price that day: {msg}"}), 409
    name = str(body.get("name") or "").strip() or \
        f"{route['origin']}-{route['dest']} {datetime.fromisoformat(depart):%b %Y}"
    # destination stays blank: the route holds airport codes, and every reader of `destination`
    # (briefing, geocoding, the home panel, the calendar event) takes it as a place name
    trip = _create_trip({"name": name, "destination": "", "start_date": depart, "end_date": ret})
    query = {"origin": o, "dest": d, "depart": depart, "ret": ret,
             "adults": route["adults"], "cabin": route["cabin"], "max_stops": None}
    try:
        with db._conn() as conn:
            conn.execute("INSERT INTO flight_research (trip_id, query, results, errors) VALUES (?,?,?,?)",
                         (trip["id"], json.dumps(query), json.dumps(res["fares"][:10]),
                          json.dumps(res.get("errors", []))))
    except Exception:  # undo the trip and its calendar event, so a retry does not duplicate it
        _api.logger.exception("make-trip: fares not saved")
        try:
            if not db.delete_trip(trip["id"]):
                raise RuntimeError("row not found")
        except Exception:  # the DB is likely down for both: keep the event, say what is left
            _api.logger.exception("make-trip undo failed")
            return jsonify({"error": f"fares not saved · trip {trip['id']} left on Trips page"}), 500  # causes in the log
        if trip.get("cal_event_id") and _api._cal_ready():  # row first, so a failure here leaves no dangling row
            try:
                _api.gcal.delete_event(trip["cal_event_id"])
            except Exception:
                _api.logger.exception("make-trip undo: delete_event failed")
        return jsonify({"error": "fares not saved · no trip made"}), 500
    return jsonify({"trip": trip}), 201


def _months_between(lo: str, hi: str):
    y, m = int(lo[:4]), int(lo[5:7])
    while f"{y:04d}-{m:02d}" <= hi[:7]:
        yield f"{y:04d}-{m:02d}"
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def _summary(calls: list[dict], planned: list[dict]):
    """(days, months, errors) from the call log alone. A month is partial when a planned
    window touching it has no successful call, whether that call failed or never ran."""
    days: dict = {}
    for c in calls:
        if c["ok"]:
            _FS.merge_days(days, c.get("rows") or [], c["pair"])
    rows = sorted(days.values())
    months = {m: {"date": r[0], "pair": r[3], "price": r[2], "partial": False}
              for m, r in _FS.cheapest_by(rows, lambda d: d[:7])}
    ok = {(c["pair"], c["lo"], c["hi"]) for c in calls if c["ok"]}
    for p in planned:
        if (p["pair"], p["lo"], p["hi"]) not in ok:
            for m in _months_between(p["lo"], p["hi"]):
                months.setdefault(m, {})["partial"] = True
    errors = [f"{c['pair']} {c['lo']}..{c['hi']}: {c['error']}" for c in calls if not c["ok"]]
    return rows, dict(sorted(months.items())), errors


def _scan_job(scan_id: int, origin: str, dest: str, days: int, today=None) -> None:
    """Thread body. Takes over `_SCAN_LOCK` from the request and releases it at the end.
    Every call is logged with its rows, and the days, months and errors saved after it are
    derived from that log, so a scan cut short at any point keeps every window it paid for."""
    t0 = time.monotonic()
    calls: list[dict] = []
    errors: list[str] = []
    planned: list[dict] = []

    def save(**fields):
        with db._conn() as conn:
            db_research.update_scan(conn, scan_id, **fields)

    def log(c):
        nonlocal errors
        calls.append(c)
        rows, months, errors = _summary(calls, planned)
        save(calls=calls, progress=len(calls), days=[[r[0], r[2], r[3]] for r in rows],
             months=months, errors=errors)

    def late(need):
        """Refuse a call whose own timeout would cross the deadline. A ceiling, not a hard stop:
        urlopen's timeout bounds each socket read, so a reply that drips slower than that runs on."""
        if time.monotonic() - t0 + need > _JOB_DEADLINE:  # SystemExit: calendar() does not swallow it
            raise SystemExit(f"scan passed the {_JOB_DEADLINE // 60} minute limit")

    def fetch(params):
        late(_FS.SERP_TIMEOUT)
        c = {"pair": f"{params['departure_id']}-{params['arrival_id']}", "lo": params["date_range_start"],
             "hi": params["date_range_end"], "ok": True, "error": "", "at": db_research._now()}
        try:
            data = _FS._serpapi_get(params)
            c["rows"] = _FS.price_rows(data)  # a malformed reply was still paid for: log it as failed
        except Exception as e:  # a missing key is SystemExit and passes through unlogged: no search was made
            # "no results" too: a window ending past the sales horizon comes back empty WHOLE, so an
            # empty window is a failed read and its months read partial, never "no flights" (run 17 #1)
            c.update(ok=False, error=str(e)[:300] or "failed")
            c.pop("rows", None)
            log(c)
            raise
        log(c)
        return data

    try:
        planned += _plan(origin, dest, days, today)
        _FS.calendar(_FS.resolve(origin), _FS.resolve(dest), days, fetch=fetch, today=today)
        if not any(c["ok"] for c in calls):
            save(status="failed", finished_at=db_research._now(), errors=errors or ["no calendar call succeeded"])
            return
        _, months, errors = _summary(calls, planned)
        save(status="pricing")
        for m, row in months.items():
            if "date" not in row:  # a month a failed window left with no fare
                continue
            late(_FARE_TIMEOUT)
            o, d = row["pair"].split("-")
            ret = (datetime.fromisoformat(row["date"]) + timedelta(days=days)).date().isoformat()  # as the day card
            res = _price(o, d, row["date"], ret)
            if res.get("status") or not res.get("fares"):
                errors = errors + [f"{m} not priced: {(res.get('errors') or ['no fares returned'])[0]}"]
            else:
                f = min(res["fares"], key=lambda x: x.get("effective", x.get("price", 1e9)))
                row.update(price=f.get("price", row["price"]), effective=f.get("effective", f.get("price")),
                           airline=", ".join(f.get("airlines") or []),
                           stops=(f.get("outbound") or {}).get("stops"))
            save(months=months, errors=errors)
        save(status="done", finished_at=db_research._now())
    except (SystemExit, Exception) as e:
        msg = str(e.code) if isinstance(e, SystemExit) else f"scan crashed: {e}"
        # days and months were saved call by call: keep them; unpriced months read "not priced"
        save(status="done" if any(c["ok"] for c in calls) else "failed",
             finished_at=db_research._now(), errors=errors + [msg])
    finally:
        _ACCT.update(at=0.0, left=None)  # the next quote reads what SerpApi actually charged
        _SCAN_LOCK.release()
        close_scoped()
