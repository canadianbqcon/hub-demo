"""Shell entry to the wheel: exit 0 when this machine holds it, 1 when not.

  holds.py                 exit code only
  holds.py --name          this machine's wheel name
  holds.py --json          record, name and holds as JSON
  holds.py write-record --holder H --number N --kind K [--from F --code C --dotfiles D]

Exit 3 means it could not tell (an import or read error), so callers act only on 0 or 1.
"""
import argparse
import json
import sys
from pathlib import Path

if __name__ == "__main__":
    # Run by path: put dashboard/hub (and dashboard/) first so `wheel` and vault_path import.
    _hub = Path(__file__).resolve().parents[1]
    for _p in (_hub.parent, _hub):
        sys.path.insert(0, str(_p))


def main(argv=None) -> int:
    from wheel import default_vault, holds, machine_name, read_record, write_record

    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd")
    ap.add_argument("--name", action="store_true")
    ap.add_argument("--json", action="store_true")
    w = sub.add_parser("write-record")
    w.add_argument("--holder", required=True)
    w.add_argument("--number", type=int, required=True)
    w.add_argument("--kind", required=True)
    w.add_argument("--from", dest="frm", default=None)
    w.add_argument("--code", default=None)
    w.add_argument("--dotfiles", default=None)
    a = ap.parse_args(argv)
    vault = default_vault()
    if a.cmd == "write-record":
        write_record(vault, a.holder, a.number, a.kind, a.frm, a.code, a.dotfiles)
        return 0
    if a.name:
        print(machine_name())
        return 0
    if a.json:
        own = read_record(vault / "data" / "wheel.json") or {}
        print(json.dumps({"holder": own.get("holder"), "number": own.get("number"),
                          "me": machine_name(), "holds": holds(vault),
                          "seen": read_record(vault / "data" / "wheel-seen.json")}))
        return 0
    # holds() reads a bad record as "not holding"; a caller acting on that would flag the holder's live dbs
    if read_record(vault / "data" / "wheel.json") is None:
        print("holds.py: data/wheel.json missing or unreadable", file=sys.stderr)
        return 3
    return 0 if holds(vault) else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # noqa: BLE001 - 3 = could not tell
        print(f"holds.py: {type(e).__name__}: {e}", file=sys.stderr)
        sys.exit(3)
