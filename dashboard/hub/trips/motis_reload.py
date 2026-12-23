"""Refresh the transit router's timetables (the scheduler's transit-reload job).

The Home getting-there card plans from whatever GTFS zips the router imported
last. Those run out: the subway feed ended 2026-10-31 and the card routed buses
only until a hand reload on 2026-11-03 (MOTIS.md). This downloads every feed,
re-imports when any of them changed, and puts the old zips back if the import
fails, so a bad night leaves the router on the timetable it already had.

Only the timetables. The street graph comes from a merged, patched OSM extract
that needs a same-day two-state download (MOTIS.md), and it is cached across
imports, which is why a timetable-only import takes about 30 s.
"""
from __future__ import annotations

import csv
import filecmp
import io
import os
import shutil
import subprocess
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

_FEED_ENDS: dict = {}


def _feed_end(path: str) -> str:
    """Last service day (YYYY-MM-DD) in one GTFS zip, cached per file mtime.

    Also read by api_transit, whose card drops the routes of a feed that ended."""
    key = (path, os.path.getmtime(path))
    if key not in _FEED_ENDS:
        days = []
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
            for f, col in (("calendar.txt", "end_date"), ("calendar_dates.txt", "date")):
                if f in names:
                    days += [r[col] for r in csv.DictReader(io.TextIOWrapper(z.open(f), "utf-8-sig"))]
        d = max(days) if days else ""
        _FEED_ENDS[key] = f"{d[:4]}-{d[4:6]}-{d[6:8]}" if d else ""
    return _FEED_ENDS[key]


MOTIS_HOME = Path(os.environ.get("MOTIS_HOME", "~/motis")).expanduser()
MOTIS_URL = "http://127.0.0.1:8080/"
_MTA = "https://rrgtfsfeeds.s3.amazonaws.com/"
# file stem in ~/motis/data -> source; config.yml names these same paths
FEEDS = {
    **{f: f"{_MTA}{f}.zip" for f in ("gtfs_subway", "gtfs_b", "gtfs_q", "gtfs_m", "gtfs_bx",
                                     "gtfs_si", "gtfs_busco", "gtfsmnr", "gtfslirr")},
    "gtfs_njt_rail": "https://www.njtransit.com/rail_data.zip",
    "gtfs_njt_bus": "https://www.njtransit.com/bus_data.zip",
    # PANYNJ's own; Trillium's mirror froze on a feed ending 2026-06-01. PATH
    # publishes about seven weeks ahead, which is why this job runs weekly.
    "gtfs_path": "https://www.panynj.gov/content/dam/path/gtfs/PATH_GTFS.zip",
}


def _download(url: str, dest: Path) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "vault-hub-transit-reload"})
    with urllib.request.urlopen(req, timeout=180) as r, open(dest, "wb") as fh:
        shutil.copyfileobj(r, fh)


def _run(cmd, home: Path, **kw):
    return subprocess.run(cmd, cwd=str(home), capture_output=True, text=True, **kw)


def _router_up(wait_s: int = 180) -> bool:
    end = time.monotonic() + wait_s
    while time.monotonic() < end:
        try:
            urllib.request.urlopen(MOTIS_URL, timeout=5)
            return True
        except urllib.error.HTTPError:
            return True  # it answered, so it is serving
        except OSError:
            time.sleep(3)
    return False


def _import(home: Path, run) -> tuple[bool, str]:
    try:
        r = run(["./motis", "import", "-c", "config.yml"], home, timeout=1800)
    except subprocess.TimeoutExpired:
        return False, "import timed out"
    (home / "import.log").write_text((r.stdout or "") + (r.stderr or ""), encoding="utf-8")
    return r.returncode == 0, (r.stderr or r.stdout or "").strip()[-300:]


def reload(home: Path = MOTIS_HOME, fetch=_download, run=_run, router_up=_router_up) -> dict:
    data, stage, prev = home / "data", home / "data" / "incoming", home / "data" / "prev"
    stage.mkdir(exist_ok=True)
    changed, refused, ends = [], {}, {}
    for name, url in FEEDS.items():
        new, cur = stage / f"{name}.zip", data / f"{name}.zip"
        old_end = _feed_end(str(cur)) if cur.exists() else ""
        try:
            fetch(url, new)
            end = _feed_end(str(new))  # raises on a file that is not a zip
            if not end:
                raise ValueError("no service days in calendar files")
            # An expired mirror (PATH's, since June) must never replace a feed
            # that runs further out than it does.
            if end < old_end:
                raise ValueError(f"ends {end}, before the loaded {old_end}")
        except Exception as exc:  # noqa: BLE001 - one bad source keeps its old feed
            refused[name] = f"{type(exc).__name__}: {exc}"[:200]
            new.unlink(missing_ok=True)
            ends[name] = old_end
            continue
        ends[name] = end
        if cur.exists() and filecmp.cmp(new, cur, shallow=False):
            new.unlink()
        else:
            changed.append(name)

    rec = {"changed": changed, "refused": refused, "feed_ends": ends}
    # Left behind when an import was cut off: the files on disk are newer than what
    # the router loaded, so this run imports even with nothing new to fetch.
    pending = data / ".import-pending"
    if not changed and not pending.exists():
        # every download failing is an outage worth a red row; some failing is not
        status = "failed" if len(refused) == len(FEEDS) else "ok"
        return {"status": status, **rec, "outcome": f"no feed changed, {len(refused)} refused"}

    prev.mkdir(exist_ok=True)
    pending.touch()
    for name in changed:
        cur = data / f"{name}.zip"
        if cur.exists():
            shutil.copy2(cur, prev / cur.name)
        os.replace(stage / cur.name, cur)

    run(["systemctl", "--user", "stop", "motis"], home, timeout=120)
    try:
        ok, err = _import(home, run)
        restored = False
        if not ok and changed:
            for name in changed:
                if (prev / f"{name}.zip").exists():
                    shutil.copy2(prev / f"{name}.zip", data / f"{name}.zip")
            restored, _ = _import(home, run)
            rec["rolled_back"] = restored
        if ok or restored:
            pending.unlink(missing_ok=True)
    finally:
        run(["systemctl", "--user", "start", "motis"], home, timeout=120)
    up = router_up()
    rec["router_up"] = up
    if not ok:
        return {"status": "failed", **rec, "outcome": f"import failed, {'old timetables restored' if restored else 'nothing restored'}: {err}"}
    return {"status": "ok" if up else "failed", **rec,
            "outcome": f"reimported {len(changed)} feeds" + ("" if up else ", router not answering")}
