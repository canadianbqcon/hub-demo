"""Pollen for the home weather block, from Google's Pollen API (same key as Places).
Google's forecast has one reading per day, so one background loop fetches it at Hub start
and from 04:00 each day, retrying every 30 minutes after a failure. /api/wx-extras only
reads what the loop stored: a page load never waits on Google."""
from __future__ import annotations

import json
import os
import sys
import threading
import time
import urllib.request
from datetime import date, datetime

_KEYS_DIR = os.path.expanduser("~/.config/vault-api")

# Same Brooklyn pin as Home's air quality (today-weather.jsx AQ_URL)
LAT, LON = 40.69, -73.99
URL = f"https://pollen.googleapis.com/v1/forecast:lookup?location.latitude={LAT}&location.longitude={LON}&days=2"
FETCH_AT = 4  # hour the day's reading is fetched (his pick, 2026-12-10)
TICK = 30 * 60  # seconds between loop wakes; also the retry gap after a failure
TIMEOUT = 10

_cache: tuple[str, dict] | None = None  # (day, reading); written only by the loop


def _fetch() -> dict:
    if _KEYS_DIR not in sys.path:  # at first fetch, not at Hub import (same as transit.py)
        sys.path.insert(0, _KEYS_DIR)
    from services import PLACES_API_KEY  # pyright: ignore[reportAttributeAccessIssue]
    req = urllib.request.Request(URL, headers={"X-Goog-Api-Key": PLACES_API_KEY})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        return json.load(r)


LEVELS = [None, "very low", "low", "moderate", "high", "very high"]  # Universal Pollen Index 0-5 words


def _day(info: dict) -> tuple[int | None, str | None, set]:
    """Highest grass/tree/weed index for one day, that type's category, and the types with no usable reading. 0 counts as no reading."""
    best: tuple[int | None, str | None] = (None, None)
    unread: set = set()
    for t in info.get("pollenTypeInfo", []):
        ix = t.get("indexInfo")
        v = ix.get("value") if ix else None
        if isinstance(v, float):
            v = round(v)
        word = ((ix.get("category") or "").lower() or (LEVELS[v] if isinstance(v, int) and 0 <= v < len(LEVELS) else None)) if v else None
        if not word:  # a reading with no category word is skipped, never shown bare
            unread.add(t.get("code"))
        elif v is not None and (best[0] is None or v > best[0]):
            best = (v, word)
    return best[0], best[1], unread


def _empty(today: str) -> dict:
    return {"index": None, "level": None, "triggers": [], "tomorrow": None, "date": today}


def _ymd(info: dict) -> str | None:
    d = info.get("date")
    return f"{d['year']:04d}-{d['month']:02d}-{d['day']:02d}" if d else None


def _parse(d: dict, today: str) -> dict:
    days = d["dailyInfo"]
    # Google's own day, so a Hub clock in another zone never files a reading under the wrong date; an undated entry counts as today
    i = next((k for k, x in enumerate(days) if _ymd(x) in (today, None)), None)
    if i is None:
        return _empty(today)
    index, level, unread = _day(days[i])

    def val(p):
        return (p.get("indexInfo") or {}).get("value") or 0
    # a plant whose type had no usable reading is not shown beside another type's level; a nameless plant is skipped
    plants = [p for p in days[i].get("plantInfo", []) if p.get("displayName") and val(p) >= 1
              and (p.get("plantDescription") or {}).get("type") not in unread]
    plants.sort(key=lambda p: -val(p))  # Google lists plants in a fixed order, not by strength
    return {
        "index": index,
        "level": level,
        "triggers": [p["displayName"] for p in plants],
        "tomorrow": _day(days[i + 1])[0] if len(days) > i + 1 else None,
        "date": today,
    }


def _tick(now: datetime) -> None:
    """One loop wake: fetch when today has no reading, from FETCH_AT on, or at once while nothing was ever fetched."""
    global _cache
    today = now.date().isoformat()
    if _cache and (_cache[0] == today or now.hour < FETCH_AT):
        return
    try:
        d = _fetch()
    except Exception as e:
        print(f"wx_extras: pollen fetch failed, retry in {TICK // 60} min: {e!r}", file=sys.stderr)
        return
    try:
        r = _parse(d, today)
    except Exception as e:  # the same reply would fail again: keep the empty day, no refetch until tomorrow
        print(f"wx_extras: pollen reply unreadable, none shown today: {e!r}", file=sys.stderr)
        r = _empty(today)
    _cache = (today, r)


def _loop() -> None:
    while True:
        try:
            _tick(datetime.now())
        except Exception:  # noqa: S110 -- the loop outlives any one bad wake
            pass
        time.sleep(TICK)  # ponytail: short sleeps re-read the wall clock, so a PC that slept catches up within one tick


def start() -> None:
    threading.Thread(target=_loop, daemon=True, name="pollen").start()


def pollen() -> dict:
    today = date.today().isoformat()
    c = _cache
    # Yesterday's reading is never shown as today's: no reading today means the null shape.
    return c[1] if c and c[0] == today else _empty(today)


if __name__ == "__main__":
    d = {"dailyInfo": [
        {"pollenTypeInfo": [{"code": "TREE", "indexInfo": {"value": 3, "category": "Moderate"}},
                            {"code": "GRASS", "indexInfo": {"value": 1, "category": "Very Low"}}],
         "plantInfo": [{"displayName": "Elm", "indexInfo": {"value": 1}}, {"displayName": "Oak", "indexInfo": {"value": 3}}]},
        {"pollenTypeInfo": [{"code": "WEED"}]}]}
    r = _parse(d, "x")
    assert r["index"] == 3 and r["level"] == "moderate" and r["triggers"] == ["Oak", "Elm"] and r["tomorrow"] is None
    _tick(datetime.now())
    print(pollen())
