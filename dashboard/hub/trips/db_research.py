"""Travel Research storage: routes, fare scans and hand-found award prices.

Tables are in migration 026 and the db_schema bootstrap. Every function takes
the caller's connection (`db._conn()` in the Hub, a plain sqlite3 connection in
tests) and enforces foreign keys itself, so a cascade never depends on who
opened it.

CLI (run from dashboard/hub):
    python3 -m trips.db_research routes
    python3 -m trips.db_research award --route 3 --month 2027-03 --program Aeroplan \
        --points 60000 --taxes 250 --direction roundtrip [--cash 1000] [--note ...]
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from datetime import datetime, timezone

_JSON_COLS = ("calls", "days", "months", "errors")
_SCAN_FIELDS = {"finished_at", "status", "searches", "progress", *_JSON_COLS}
_SCAN_SUMMARY = "id, route_id, started_at, finished_at, status, searches, progress"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _fk(conn) -> None:
    conn.execute("PRAGMA foreign_keys = ON")


def _query(conn, sql, args=()) -> list[dict]:
    cur = conn.execute(sql, args)
    names = [d[0] for d in cur.description]
    return [dict(zip(names, r)) for r in cur.fetchall()]


def upsert_route(conn, origin: str, dest: str, days: int) -> int:
    _fk(conn)
    o, d = origin.strip().upper(), dest.strip().upper()
    conn.execute("INSERT INTO research_routes (origin, dest, trip_days) VALUES (?,?,?)"
                 " ON CONFLICT DO NOTHING",
                 (o, d, days))
    return conn.execute("SELECT id FROM research_routes WHERE origin=? AND dest=? AND trip_days=?"
                        " AND cabin='economy' AND adults=1", (o, d, days)).fetchone()[0]


def list_routes(conn) -> list[dict]:
    out = _query(conn, "SELECT * FROM research_routes ORDER BY id DESC LIMIT 500")  # newest: a new route always lists
    for r in out:
        s = _query(conn, f"SELECT {_SCAN_SUMMARY} FROM research_scans WHERE route_id=?"
                        " ORDER BY id DESC LIMIT 1", (r["id"],))
        r["latest_scan"] = s[0] if s else None
    return out


def get_route(conn, route_id: int) -> dict | None:
    rows = _query(conn, "SELECT * FROM research_routes WHERE id=?", (route_id,))
    if not rows:
        return None
    r = rows[0]
    r["scans"] = _query(conn, f"SELECT {_SCAN_SUMMARY} FROM research_scans WHERE route_id=?"
                             " ORDER BY id DESC LIMIT 50", (route_id,))  # page shows 8; loadAll wants the newest done and the done before it
    r["awards"] = _query(conn, "SELECT * FROM research_awards WHERE route_id=? ORDER BY id", (route_id,))
    return r


def delete_route(conn, route_id: int) -> None:
    _fk(conn)
    conn.execute("DELETE FROM research_routes WHERE id=?", (route_id,))


def create_scan(conn, route_id: int, searches: int) -> int:
    _fk(conn)
    return conn.execute("INSERT INTO research_scans (route_id, started_at, searches) VALUES (?,?,?)",
                        (route_id, _now(), searches)).lastrowid


def update_scan(conn, scan_id: int, **fields) -> None:
    bad = set(fields) - _SCAN_FIELDS
    if bad:
        raise ValueError(f"unknown scan fields: {sorted(bad)}")
    if not fields:
        return
    vals = [json.dumps(v) if k in _JSON_COLS and not isinstance(v, str) else v
            for k, v in fields.items()]
    conn.execute(f"UPDATE research_scans SET {', '.join(f'{k}=?' for k in fields)} WHERE id=?",
                 (*vals, scan_id))


def get_scan(conn, scan_id: int) -> dict | None:
    rows = _query(conn, "SELECT * FROM research_scans WHERE id=?", (scan_id,))
    if not rows:
        return None
    for k in _JSON_COLS:
        rows[0][k] = json.loads(rows[0][k])
    return rows[0]


def finish_running_scans(conn, reason: str) -> int:
    """Ends every `scanning`/`pricing` row; the caller knows none of them is alive.
    It ends `done` when any search succeeded (its days and months were saved call by call), else `failed`."""
    cur = conn.execute(
        "UPDATE research_scans SET status = CASE WHEN EXISTS (SELECT 1 FROM json_each(calls)"
        " WHERE json_extract(value, '$.ok')) THEN 'done' ELSE 'failed' END,"
        " finished_at=?, errors=json_insert(errors, '$[#]', ?) WHERE status IN ('scanning','pricing')",
        (_now(), reason))
    return cur.rowcount


def _fallback_cash(conn, route_id: int, month: str):
    """The newest done scan that priced this month: a scan cut short is still done, with months unpriced."""
    for (raw,) in conn.execute("SELECT months FROM research_scans WHERE route_id=? AND status='done'"
                               " ORDER BY id DESC", (route_id,)):
        months = json.loads(raw)
        if not isinstance(months, dict):  # the column defaults to '[]' when no call was ever saved
            continue
        eff = (months.get(month) or {}).get("effective")
        if isinstance(eff, (int, float)) and not isinstance(eff, bool):
            return float(eff)
    return None


def record_award(conn, route_id: int, month: str, program: str, points: int, taxes: float,
                 direction: str, cash: float | None = None, note: str = "") -> int:
    if not re.fullmatch(r"[0-9]{4}-(0[1-9]|1[0-2])", month or ""):  # \d takes any Unicode digit; the CHECK wants ASCII
        raise ValueError("month must be YYYY-MM")
    if not isinstance(points, int) or isinstance(points, bool) or points <= 0:
        raise ValueError("points must be a positive whole number")
    if not math.isfinite(taxes) or taxes < 0:  # NaN passes `< 0` and breaks the CHECK; inf makes "inf cpp"
        raise ValueError("taxes must be a number, 0 or more")
    if cash is not None and (not math.isfinite(cash) or cash < 0):
        raise ValueError("cash must be a number, 0 or more")
    if direction not in ("roundtrip", "oneway"):
        raise ValueError("direction must be roundtrip or oneway")
    if not program.strip():
        raise ValueError("program is required")
    _fk(conn)
    if cash is None and direction == "roundtrip":
        cash = _fallback_cash(conn, route_id, month)
    # cents per point of the cash saved: (fare - award taxes) / points
    cpp = round((cash - taxes) / points * 100, 4) if cash is not None else None
    return conn.execute(
        "INSERT INTO research_awards (route_id, month, program, points, taxes, direction, cash, cpp, note)"
        " VALUES (?,?,?,?,?,?,?,?,?)",
        (route_id, month, program.strip(), points, taxes, direction, cash, cpp, note)).lastrowid


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="trips.db_research")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("routes", help="list routes with their latest scan")
    a = sub.add_parser("award", help="record a hand-found award price")
    a.add_argument("--route", type=int, required=True)
    a.add_argument("--month", required=True, help="YYYY-MM")
    a.add_argument("--program", required=True)
    a.add_argument("--points", type=int, required=True)
    a.add_argument("--taxes", type=float, required=True)
    a.add_argument("--direction", required=True, choices=["roundtrip", "oneway"])
    a.add_argument("--cash", type=float)
    a.add_argument("--note", default="")
    args = ap.parse_args(argv)

    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    from vault_path import vault_root
    from trips import db
    db.init(vault_root() / "data" / "trips.db")
    with db._conn() as conn:
        if args.cmd == "routes":
            for r in list_routes(conn):
                s = r["latest_scan"]
                print(f"{r['id']:>3}  {r['origin']}-{r['dest']}  {r['trip_days']}d  "
                      f"{s['status'] + ' ' + s['started_at'] if s else 'no scans'}")
            return 0
        if get_route(conn, args.route) is None:
            print(f"no route {args.route}", file=sys.stderr)
            return 1
        try:
            aid = record_award(conn, args.route, args.month, args.program, args.points,
                               args.taxes, args.direction, args.cash, args.note)
        except ValueError as e:
            print(f"error: {e}", file=sys.stderr)
            return 2
        cpp = conn.execute("SELECT cpp FROM research_awards WHERE id=?", (aid,)).fetchone()[0]
        print(f"award {aid} recorded, cpp {cpp if cpp is not None else 'n/a'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
