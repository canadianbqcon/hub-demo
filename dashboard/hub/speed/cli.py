"""Work through the slow list. Run from dashboard/hub:

python3 -m speed.cli list [--all]
python3 -m speed.cli show <id>
python3 -m speed.cli close <id> --cause "what made it slow" --fix "what was changed"
python3 -m speed.cli days            fast and slow counts per page, last 7 days
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # dashboard/, for vault_path and sqlite_helpers

from speed import db  # noqa: E402


def _split(s: dict) -> str:
    return ", ".join(f"{p} {ms:.0f}" for p, ms in s["parts"].items() if ms)


def _line(e: dict) -> str:
    what = f"{e['kind']} {e['page']}" + (f" [{e['action']}]" if e["action"] else "")
    state = "closed" if e["closed_at"] else f"open, reopened {e['reopened']}x" if e["reopened"] else "open"
    s = e["slowest"]
    return f"#{e['id']} {what}: {e['main']}, {e['count']}x, slowest {s['total']:.0f} ms on {s['device']} ({_split(s)}), {state}"


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="speed.cli", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list").add_argument("--all", action="store_true")
    sub.add_parser("days")
    sub.add_parser("show").add_argument("id", type=int)
    c = sub.add_parser("close")
    c.add_argument("id", type=int)
    c.add_argument("--cause", required=True)
    c.add_argument("--fix", required=True)
    a = ap.parse_args(argv)
    conn = db.connect()
    try:
        if a.cmd == "list":
            rows = db.entries(conn, open_only=not a.all)
            print("\n".join(map(_line, rows)) or "nothing slow")
        elif a.cmd == "days":
            for r in conn.execute("SELECT * FROM daily WHERE day >= date('now', '-7 days') ORDER BY day, kind, page"):
                print(f"{r['day']} {r['device']} {r['kind']} {r['page']}: {r['n']} timed, {r['slow']} slow, "
                      f"average {r['sum_ms'] / r['n']:.0f} ms, worst {r['max_ms']:.0f} ms")
        elif a.cmd == "show":
            e = next((e for e in db.entries(conn, open_only=False) if e["id"] == a.id), None)
            if not e:
                print(f"no entry {a.id}")
                return 1
            print(_line(e))
            if e["cause"]:
                print(f"last cause: {e['cause']}\nlast fix: {e['fix']}")
            for s in db.samples(conn, a.id):
                print(f"  {s['at']} {s['device']} {s['total']:.0f} ms: {_split(s)}")
        elif not db.close(conn, a.id, a.cause, a.fix):
            print(f"no open entry {a.id}")
            return 1
        else:
            print(f"closed {a.id}")
        return 0
    except ValueError as e:
        print(e)
        return 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
