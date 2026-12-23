"""Flight day live read: the flight's real times and the airport's security lines.

GET /api/trips/<id>/live -> {"flights": {row_id: {...}}, "security": {IATA: {terminal: {...}}}}

Flight times come from Flightradar24's public flight list (no key). The day-of
tab swaps them into the flight row, so every time that hangs off the departure
moves with the airline's clock (Sam 2026-12-15, mark 060245 #1). Security
waits come from the Port Authority's own airport site, per terminal, PreCheck
and standard (mark 060245 #2). Both are cached for two minutes: one upstream
call per flight per window however many people have the page open, the public
mirror included.

Only flights departing between yesterday and two days out are looked up; any
other row gets nothing and the page keeps its booked times.
"""

from __future__ import annotations

import json
import re
import threading
import time
import urllib.request
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from flask import jsonify

from . import api as _api
from . import db

_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
_TTL = 120
_CACHE: dict[str, tuple[float, object]] = {}
_LOCK = threading.Lock()

_FR24 = "https://api.flightradar24.com/common/v1/flight/list.json?query={q}&fetchBy=flight&page=1&limit=25"
# The JFK site's own SecurityWaitTimes query (airportCode JFK, every terminal),
# lz-string packed the way its page sends it. Captured 2026-12-15.
# ponytail: JFK only; LGA and EWR run the same API under their own body, capture one when a trip leaves from there.
_PANYNJ = {
    "JFK": ("https://www.jfkairport.com/api/graphql",
            "N4Ig9gDgpgTghgFwJZgHYDk4FsogFwgDiUCAylAMYCuMSCAngOpx0AqSOAziADQgBucWnABGAGyjc8oFjAhgYCAMJgAJrgIApAGIBpEAF8+UAB4IoqTikv5QFMUgsIAMkhHwY9WyFTYNIAAE4eTExMAB6e0dUBF4BWCs0fBAAFgA6AAY0lMMjEABHKlgvAkLigAJiMkoaOiYWBHYuAAoAEll5RRV1PHLSBFpUAHMAQh5y1vMYLCRfMV7+waGASnLgAB1UcvLOGtoGZjYOSWaOhWU1KF72pDlz7qhxqZm56+fZuDFVja3t8uQEBJNn9-rAXp9gX8hogoJDthQABaUADWAAUwLMEHDymUiqx6NBsUhOAB5aCobEAdwaTVhv22xMOjWOAEFBEgxKIgfSdghEFRONjOZwEABVCCqGGqbEAfRlDHJfkhBk2BkMQA"),
}


def _cached(key, fn):
    now = time.time()
    with _LOCK:
        hit = _CACHE.get(key)
        if hit and now - hit[0] < _TTL:
            return hit[1]
    try:
        val = fn()
    except Exception:  # an upstream that is down reads as "no live data", never a 500
        val = None
    with _LOCK:
        _CACHE[key] = (now, val)
    return val


def _get(url, body=None, headers=None):
    req = urllib.request.Request(url, data=body.encode() if body else None,
                                 headers={"User-Agent": _UA, "Accept": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=8) as r:
        return json.loads(r.read().decode())


def _row_day(stamp, today):
    """'2026-12-16 05:50' or 'Dec 16, 2026' -> that date; 'Dec 16, 5:50 AM' -> the year nearest today."""
    iso = re.match(r"\s*(\d{4}-\d{2}-\d{2})", str(stamp or ""))
    if iso:
        try:
            return date.fromisoformat(iso.group(1))
        except ValueError:
            return None
    m = re.match(r"\s*([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})\b(?:,?\s+(\d{4})\b)?", str(stamp or ""))
    if not m:
        return None
    best = None
    for y in (int(m.group(3)),) if m.group(3) else (today.year - 1, today.year, today.year + 1):
        try:
            d = datetime.strptime(f"{m.group(1)} {m.group(2)} {y}", "%b %d %Y").date()
        except ValueError:
            continue
        if best is None or abs((d - today).days) < abs((best - today).days):
            best = d
    return best


def _stamp(epoch, tz):
    t = datetime.fromtimestamp(epoch, ZoneInfo(tz))
    return t.strftime("%b ") + str(t.day) + ", " + t.strftime("%I:%M %p").lstrip("0")


def flight_live(row, data, today):
    """One flight row against FR24's list for its number -> the live read, or None."""
    day = _row_day(row.get("departure_time"), today)
    port = (row.get("from_airport") or "").strip().upper()
    for f in data or []:
        o = ((f.get("airport") or {}).get("origin") or {})
        tz = (o.get("timezone") or {}).get("name")
        t = f.get("time") or {}
        sd = (t.get("scheduled") or {}).get("departure")
        if not tz or not sd or ((o.get("code") or {}).get("iata") or "").upper() != port:
            continue
        if datetime.fromtimestamp(sd, ZoneInfo(tz)).date() != day:
            continue
        dtz = ((((f.get("airport") or {}).get("destination") or {}).get("timezone")) or {}).get("name") or tz
        real, est, sch = t.get("real") or {}, t.get("estimated") or {}, t.get("scheduled") or {}
        dep = real.get("departure") or est.get("departure") or sd
        delay = round((dep - sd) / 60)
        sa = sch.get("arrival")
        # No arrival estimate yet: the landing moves by the departure's delay, said so with arr_est False.
        arr = real.get("arrival") or est.get("arrival") or (sa + (dep - sd) if sa else None)
        st = f.get("status") or {}
        return {
            "dep": _stamp(dep, tz), "arr": _stamp(arr, dtz) if arr else None,
            "sched_dep": _stamp(sd, tz),
            "delay_min": delay,
            "departed": bool(real.get("departure")),
            "landed": bool(real.get("arrival")),
            "airborne": bool(st.get("live")),
            "arr_est": bool(real.get("arrival") or est.get("arrival")),
            "text": st.get("text") or "",
            "updated": (t.get("other") or {}).get("updated"),
        }
    return None


def security_live(data, terminal=None):
    """PANYNJ SecurityWaitTimes -> {terminal: {"pre": min, "std": min, "updated": "6:03 AM"}}."""
    out = {}
    for p in data or []:
        term = str(p.get("terminal") or "")
        if terminal and term != terminal:
            continue
        q = {"tsapre": "pre", "reg": "std"}.get(str(p.get("queueType") or "").lower())
        if not q or not term:
            continue
        slot = out.setdefault(term, {"updated": p.get("lastUpdated") or ""})
        # a closed lane or one without a reading is None, never a made-up 0
        slot[q] = int(p.get("waitTime") or 0) if p.get("isOpen") and p.get("isWaitTimeAvailable") else (
            0 if p.get("isOpen") and str(p.get("status") or "").lower() == "no wait" else None)
    return out


@_api.bp.route("/api/trips/<int:trip_id>/live", methods=["GET"])
def api_trip_live(trip_id):
    cols = ("id", "flight_num", "from_airport", "departure_time")
    with db._conn() as conn:
        rows = [dict(zip(cols, tuple(r))) for r in conn.execute(
            "SELECT id, flight_num, from_airport, departure_time FROM flights WHERE trip_id=?", (trip_id,))]
    today = date.today()
    flights, ports = {}, set()
    for r in rows:
        day = _row_day(r["departure_time"], today)
        num = re.sub(r"\s+", "", str(r["flight_num"] or "").split("+")[0].split(" via ")[0]).upper()
        if not day or not num or not (today - timedelta(days=1) <= day <= today + timedelta(days=2)):
            continue
        num = re.sub(r"^([A-Z0-9]{2})0+(\d)", r"\1\2", num)  # fr24 keys AV569, not AV0569
        data = _cached("fr24:" + num, lambda n=num: _get(_FR24.format(q=n))["result"]["response"]["data"])
        live = flight_live(r, data, today)
        if live:
            flights[str(r["id"])] = live
        port = (r["from_airport"] or "").strip().upper()
        if port in _PANYNJ and day >= today:
            ports.add(port)
    security = {}
    for port in ports:
        url, body = _PANYNJ[port]
        data = _cached("sec:" + port, lambda u=url, b=body: _get(
            u, b, {"Content-Type": "text/plain", "Referer": u.split("/api/")[0] + "/"})["data"]["securityWaitTimes"])
        if data:
            security[port] = security_live(data)
    return jsonify({"flights": flights, "security": security, "at": int(time.time())})
