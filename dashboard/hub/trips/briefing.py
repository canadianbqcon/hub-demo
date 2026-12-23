"""Trip briefing writer: job state machine and validated writes, no LLM.

Design: docs/specs/2026-12-01-trip-briefing-design.md (Storage, The document,
Writer). One row per trip in trip_briefing keeps the published `doc` apart from
the nightly job's state, so a failed job never removes the last good briefing.

Run as `python3 "<code>/dashboard/hub/trips/briefing.py" <cmd>` from any
directory: reap | due | trip <id> | start <id> build|recheck | write <id> - |
fail <id> <reason> | get <id> | sweep [--days N] [--max-results N] <topic>. The DB is data/trips.db unless TRIP_BRIEFING_DB
names another (tests); an env var rather than a flag so the headless run's allow
rule, which starts at `python3`, cannot point the CLI elsewhere.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import sys
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import urlparse

if __name__ == "__main__":
    # Run as a script, relative imports fail; hand off to the package module
    # the way intake.py does.
    _hub = str(Path(__file__).resolve().parent.parent)
    sys.path[:0] = [_hub, str(Path(_hub).parent)]
    from trips import briefing as _pkg  # noqa: E402

    sys.exit(_pkg.main())

# the page's display order (trips-briefing.jsx ORDER, docs/specs/2026-12-09-briefing-section-order-design.md);
# validation reads membership only, so a doc may list its sections in any order
SECTION_KEYS = ("before-you-fly", "hazards-and-health", "safety", "rules-and-laws", "numbers",
                "scams", "money", "getting-around", "customs-and-culture", "language")
_EXTRA = {"do": (), "dont": (), "fact": (), "scam": ("avoid",), "number": ("phone",),
          "price": ("amount",), "phrase": ("phrase", "meaning")}
_BASE = {"kind", "label", "body", "source", "checked", "until", "changed", "unverified", "key"}
_PHONE = re.compile(r"^\+?[0-9][0-9 ()-]{1,19}$")
_ISO = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MAX_BYTES = 256 * 1024
MAX_KEY_ITEMS = 8
DEAD_JOB_HOURS = 4
RECHECK_DAYS = 14
LATE_DAYS = 3


def _now() -> datetime:
    return datetime.now()


def _plan(title: str) -> None:
    import tasks
    tasks.add(title, section="loose ends", source="trip-briefing")


def _iso(dt: datetime) -> str:
    return dt.isoformat(timespec="seconds")


def _date(s):
    try:
        return date.fromisoformat(s[:10]) if s else None
    except (ValueError, TypeError):
        return None


def _cli_conn() -> sqlite3.Connection:
    db_path = os.environ.get("TRIP_BRIEFING_DB")
    if not db_path:
        from vault_path import vault_root
        db_path = vault_root() / "data" / "trips.db"
    conn = sqlite3.connect(Path(db_path), timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def _trip(conn, trip_id):
    return conn.execute("SELECT * FROM trips WHERE id=?", (trip_id,)).fetchone()


def _ensure(conn, trip_id, now):
    conn.execute("INSERT OR IGNORE INTO trip_briefing (trip_id, updated_at) VALUES (?, ?)",
                 (trip_id, _iso(now)))


def current(doc_json, destination) -> bool:
    """A stored doc counts only when its stamp matches the trip's destination today;
    a doc for an old destination is treated as absent everywhere (due, start, write,
    reap, the route) so a changed destination gets a fresh build, not a recheck."""
    if not doc_json:
        return False
    doc = json.loads(doc_json) if isinstance(doc_json, str) else doc_json
    return doc.get("trip_destination") == destination


def load(conn, trip_id) -> dict | None:
    """The trip's briefing row as a dict with `doc` parsed, or None."""
    cur = conn.execute("SELECT * FROM trip_briefing WHERE trip_id=?", (trip_id,))
    r = cur.fetchone()
    if r is None:
        return None
    out = dict(zip([d[0] for d in cur.description], tuple(r)))
    out["doc"] = json.loads(out["doc"]) if out["doc"] else None
    return out


# ---- validation ----

def _strings(node):
    if isinstance(node, str):
        yield node
    elif isinstance(node, dict):
        for v in node.values():
            yield from _strings(v)
    elif isinstance(node, list):
        for v in node:
            yield from _strings(v)


def _private_values(conn, trip_id):
    """(field name, lowercase value) for every private value the guard refuses."""
    out = []

    def add(label, v):
        v = (v or "").strip().lower() if isinstance(v, str) else ""
        if v:
            out.append((label, v))

    for r in conn.execute("SELECT name, address, confirmation_code, wifi_ssid, wifi_pass, host "
                          "FROM housing WHERE trip_id=?", (trip_id,)):
        for f in ("name", "confirmation_code", "wifi_ssid", "wifi_pass", "host"):
            add(f"housing.{f}", r[f])
        if any(ch.isdigit() for ch in r["address"] or ""):
            add("housing.address", r["address"])
        street = (r["address"] or "").split(",")[0]
        # ponytail: a first part with no digit is a city ("Santa Tecla, La Libertad"),
        # not a street; refusing it would refuse every briefing of that place.
        # Ceiling: an unnumbered street ("Calle La Mascota, ...") is not caught.
        if any(ch.isdigit() for ch in street):
            add("housing.address street line", street)
    for t in ("flights", "transportation"):
        for r in conn.execute(f"SELECT confirmation FROM {t} WHERE trip_id=?", (trip_id,)):
            add(f"{t}.confirmation", r["confirmation"])
    for r in conn.execute("SELECT name, email FROM members WHERE trip_id=?", (trip_id,)):
        add("members.name", r["name"])
        add("members.email", r["email"])
    return out


def _check_date(v, where, errs):
    if not isinstance(v, str) or not _ISO.match(v):
        errs.append(f"{where}: must be an ISO date YYYY-MM-DD")
        return None
    try:
        return date.fromisoformat(v)
    except ValueError:
        errs.append(f"{where}: not a real date")
        return None


def _check_item(it, where, today, errs) -> bool:
    """Validate one item; return True when it carries key: true."""
    if not isinstance(it, dict):
        errs.append(f"{where}: must be an object")
        return False
    kind = it.get("kind")
    if not isinstance(kind, str) or kind not in _EXTRA:
        errs.append(f"{where}: unknown kind {kind!r}")
        return False
    for k in it:
        if k not in _BASE and k not in _EXTRA[kind]:
            errs.append(f"{where}: unknown key {k!r} for kind {kind}")
    v = it.get("label")
    if not isinstance(v, str) or not 1 <= len(v) <= 60:
        errs.append(f"{where}.label: string of 1 to 60 chars required")
    v = it.get("body")
    if isinstance(v, list) and kind != "phrase":
        # the page draws a list as bullets, one fact each
        if not 1 <= len(v) <= 6 or not all(isinstance(p, str) and 1 <= len(p.strip()) and len(p) <= 160 for p in v):
            errs.append(f"{where}.body: 1 to 6 points of 1 to 160 chars each required")
    elif not isinstance(v, str) or not 1 <= len(v) <= 1200:
        errs.append(f"{where}.body: string of 1 to 1200 chars, or a list of points, required")
    for k in _EXTRA[kind]:
        v = it.get(k)
        if not isinstance(v, str) or not v.strip():
            errs.append(f"{where}.{k}: required for kind {kind}")
    if kind == "price" and isinstance(it.get("amount"), str) and len(it["amount"]) > 20:
        errs.append(f"{where}.amount: 20 chars max")
    if kind == "number" and isinstance(it.get("phone"), str) and not _PHONE.match(it["phone"]):
        errs.append(f"{where}.phone: not a phone number")
    src = it.get("source")
    try:
        u = urlparse(src) if isinstance(src, str) else None
        ok = bool(u and u.scheme in ("http", "https") and u.hostname and not re.search(r"\s", str(src)))
    except ValueError:
        ok = False
    if not ok:
        errs.append(f"{where}.source: absolute http or https URL with a host required")
    checked = _check_date(it.get("checked"), f"{where}.checked", errs)
    if checked and checked > today:
        errs.append(f"{where}.checked: after today")
    if "until" in it:
        until = _check_date(it["until"], f"{where}.until", errs)
        if until and checked and until < checked:
            errs.append(f"{where}.until: before checked")
    for k in ("changed", "unverified", "key"):
        if k in it and it[k] is not True:
            errs.append(f"{where}.{k}: only boolean true is allowed")
    return it.get("key") is True


def validate(doc, trip_id, conn, today: date | None = None) -> list[str]:
    """Every reason `doc` must be refused; empty list means it passes."""
    today = today or _now().date()
    errs: list[str] = []
    if not isinstance(doc, dict):
        return ["document must be a JSON object"]
    for k in doc:
        if k not in ("destination", "scope", "sections", "trip_destination"):
            errs.append(f"unknown top-level key {k!r}")
    if not isinstance(doc.get("destination"), str) or not doc["destination"].strip():
        errs.append("destination: non-empty string required")
    if doc.get("scope") not in ("country", "us"):
        errs.append("scope: must be 'country' or 'us'")
    secs = doc.get("sections")
    keys_seen: set = set()
    key_items = 0
    if not isinstance(secs, list) or not secs:
        errs.append("sections: non-empty array required")
        secs = []
    for i, s in enumerate(secs):
        where = f"sections[{i}]"
        if not isinstance(s, dict):
            errs.append(f"{where}: must be an object")
            continue
        for k in s:
            if k not in ("key", "items"):
                errs.append(f"{where}: unknown key {k!r}")
        k = s.get("key")
        if k not in SECTION_KEYS:
            errs.append(f"{where}: unknown section key {k!r}")
        elif k in keys_seen:
            errs.append(f"{where}: duplicate section key {k!r}")
        else:
            keys_seen.add(k)
        items = s.get("items")
        if not isinstance(items, list) or not items:
            errs.append(f"{where}.items: at least one item required")
            continue
        for j, it in enumerate(items):
            key_items += _check_item(it, f"{where}.items[{j}]", today, errs)
    if key_items > MAX_KEY_ITEMS:
        errs.append(f"{key_items} key items; at most {MAX_KEY_ITEMS} allowed")
    text = "\n".join(_strings(doc)).lower()
    for label, v in _private_values(conn, trip_id):
        if v in text:
            # name where, never the value: the nightly run cannot see the private data
            at = [f"sections[{i}].items[{j}]" for i, s in enumerate(secs) if isinstance(s, dict)
                  for j, it in enumerate(s.get("items") or []) if v in "\n".join(_strings(it)).lower()]
            errs.append(f"privacy guard: {', '.join(at) or 'destination'} contains a copied {label} value")
    return errs


# ---- commands ----

def _fail(conn, trip_id, reason, now, plans):
    conn.execute("UPDATE trip_briefing SET job='', job_started_at=NULL, updated_at=? WHERE trip_id=?",
                 (_iso(now), trip_id))
    r = conn.execute("SELECT attempts, gave_up_at FROM trip_briefing WHERE trip_id=?",
                     (trip_id,)).fetchone()
    if r and r["attempts"] >= 3 and not r["gave_up_at"]:
        conn.execute("UPDATE trip_briefing SET gave_up_at=? WHERE trip_id=?", (_iso(now), trip_id))
        plans.append(f"Trip briefing failed 3 times: {_trip(conn, trip_id)['name']} ({reason})")


def _reap(conn, now, plans):
    cutoff = now - timedelta(hours=DEAD_JOB_HOURS)
    for r in conn.execute("SELECT trip_id, job_started_at FROM trip_briefing WHERE job != ''").fetchall():
        started = r["job_started_at"]
        if not started or datetime.fromisoformat(started) < cutoff:
            _fail(conn, r["trip_id"], "timed out", now, plans)
    today = now.date()
    soon = (today + timedelta(days=LATE_DAYS)).isoformat()
    for t in conn.execute(
            "SELECT t.id, t.name, t.start_date, t.destination, b.doc FROM trips t "
            "LEFT JOIN trip_briefing b ON b.trip_id=t.id "
            "WHERE t.start_date >= ? AND t.start_date <= ? "
            "AND COALESCE(b.job, '') = '' AND b.late_warned_at IS NULL",
            (today.isoformat(), soon)).fetchall():
        if not (t["destination"] or "").strip() or current(t["doc"], t["destination"]):
            continue
        _ensure(conn, t["id"], now)
        conn.execute("UPDATE trip_briefing SET late_warned_at=? WHERE trip_id=?", (_iso(now), t["id"]))
        plans.append(f"Trip briefing not ready: {t['name']}, departs {t['start_date']}")


def _due(conn, today) -> list[str]:
    out = []
    for t in conn.execute(
            "SELECT t.id, t.start_date, t.destination, b.doc, b.built_at, b.rechecked_at FROM trips t "
            "LEFT JOIN trip_briefing b ON b.trip_id=t.id "
            "WHERE COALESCE(b.job, '') = '' AND b.gave_up_at IS NULL"):
        start = _date(t["start_date"])
        if start is None or start <= today or not (t["destination"] or "").strip():
            continue
        if not current(t["doc"], t["destination"]):
            out.append((start, "build", t["id"]))
            continue
        window = start - timedelta(days=RECHECK_DAYS)
        last = max(_date(t["built_at"]) or date.min, _date(t["rechecked_at"]) or date.min)
        if window <= today and last < window:
            out.append((start, "recheck", t["id"]))
    return [f"{i} {k}" for _, k, i in sorted(out)]  # same day: "build" sorts before "recheck"


def main(argv=None, stdin: bytes | None = None, conn=None) -> int:
    import argparse
    ap = argparse.ArgumentParser(prog="briefing.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("reap")
    sub.add_parser("due")
    for c in ("trip", "get"):
        sub.add_parser(c).add_argument("id", type=int)
    p = sub.add_parser("start")
    p.add_argument("id", type=int)
    p.add_argument("kind", choices=("build", "recheck"))
    p = sub.add_parser("write")
    p.add_argument("id", type=int)
    p.add_argument("source", choices=("-",), help="the document is read from stdin")
    p = sub.add_parser("fail")
    p.add_argument("id", type=int)
    p.add_argument("reason")
    p = sub.add_parser("sweep")
    p.add_argument("--days", type=int, choices=(30, 90, 180, 365), default=365)
    p.add_argument("--max-results", type=int, choices=range(1, 13), default=12)
    p.add_argument("topic", nargs="+")
    a = ap.parse_args(argv)
    if a.cmd == "sweep":
        # The headless run gets last30days only through here: its own CLI takes
        # --output/--save-dir (write any path), --plan (read any file) and
        # --publish, so the flags are fixed and the topic goes after `--`.
        import subprocess
        script = Path.home() / ".claude/tools/last30days/skills/last30days/scripts/last30days.py"
        return subprocess.run([sys.executable, str(script), "--quick", "--no-browser-cookies",
                               "--emit=compact", "--max-results", str(a.max_results),
                               "--days", str(a.days), "--", " ".join(a.topic)],
                              stdin=subprocess.DEVNULL).returncode
    own = conn is None
    conn = conn or _cli_conn()
    now = _now()
    try:
        if a.cmd == "due":
            for line in _due(conn, now.date()):
                print(line)
            return 0
        if a.cmd == "reap":
            plans = []
            with conn:
                _reap(conn, now, plans)
            for title in plans:  # after commit: a rollback cannot undo a tasks.db write
                _plan(title)
            return 0
        if a.cmd == "get":
            r = load(conn, a.id)
            if r is None:
                print("error: no briefing row", file=sys.stderr)
                return 1
            print(json.dumps(r, indent=1, ensure_ascii=False))
            return 0
        t = _trip(conn, a.id)
        if t is None:
            print("error: no such trip", file=sys.stderr)
            return 1
        if a.cmd == "trip":
            print(f"destination: {t['destination']}\nstart_date: {t['start_date']}\n"
                  f"end_date: {t['end_date']}")
            return 0
        with conn:
            if a.cmd == "start":
                _ensure(conn, a.id, now)
                r = conn.execute("SELECT job, doc, attempts FROM trip_briefing WHERE trip_id=?",
                                 (a.id,)).fetchone()
                last = r["job"] or ("recheck" if current(r["doc"], t["destination"]) else "build")
                attempts = (r["attempts"] if last == a.kind else 0) + 1
                conn.execute("UPDATE trip_briefing SET job=?, job_started_at=?, attempts=?, "
                             "updated_at=? WHERE trip_id=?",
                             (a.kind, _iso(now), attempts, _iso(now), a.id))
                return 0
            if a.cmd == "fail":
                _ensure(conn, a.id, now)
                plans = []
                _fail(conn, a.id, a.reason, now, plans)
        if a.cmd == "fail":
            for title in plans:  # after the `with` commits
                _plan(title)
            return 0
        with conn:
            raw = stdin if stdin is not None else sys.stdin.buffer.read()
            if len(raw) > MAX_BYTES:
                print(f"error: document over {MAX_BYTES // 1024} KB", file=sys.stderr)
                return 2
            try:
                doc = json.loads(raw)
            except ValueError as e:
                print(f"error: not JSON: {e}", file=sys.stderr)
                return 2
            errs = validate(doc, a.id, conn, now.date())
            if errs:
                print("\n".join(f"error: {e}" for e in errs), file=sys.stderr)
                return 2
            _ensure(conn, a.id, now)
            row = load(conn, a.id)
            assert row is not None  # _ensure just made it
            col = "rechecked_at" if current(row["doc"], t["destination"]) else "built_at"
            doc["trip_destination"] = t["destination"]  # _due rebuilds when the trip's destination changes
            conn.execute(f"UPDATE trip_briefing SET doc=?, {col}=?, job='', job_started_at=NULL, "
                         "attempts=0, gave_up_at=NULL, updated_at=? WHERE trip_id=?",
                         (json.dumps(doc, ensure_ascii=False), _iso(now), _iso(now), a.id))
            return 0
    finally:
        if own:
            conn.close()
