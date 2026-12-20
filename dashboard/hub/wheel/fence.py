"""Read-only flag on the synced databases while this machine lacks the wheel."""
import sqlite3
import stat
import subprocess
import sys
from contextlib import closing
from pathlib import Path

if __name__ == "__main__":
    _hub = Path(__file__).resolve().parents[1]
    for _p in (_hub.parent, _hub):
        sys.path.insert(0, str(_p))

_WRITE = stat.S_IWUSR | stat.S_IWGRP | stat.S_IWOTH


def synced_dbs(vault) -> list[Path]:
    """Tracked top-level data/*.db files, from git."""
    out = subprocess.run(["git", "-C", str(vault), "ls-files", "data/"], capture_output=True,  # noqa: S607  # fixed argv; tool resolved from PATH
                         text=True, check=True).stdout.split("\n")
    return [Path(vault) / p for p in sorted(out)
            if p.startswith("data/") and "/" not in p[5:] and p.endswith(".db")]


def _files(db: Path):
    return [f for f in (db, Path(str(db) + "-wal"), Path(str(db) + "-shm")) if f.exists()]


def _dbs(vault, dbs):
    return list(dbs) if dbs is not None else synced_dbs(vault)


def _warm(db: Path) -> None:
    # The first read after chmod on drvfs gives one "disk I/O error"; take it here, once.
    for _ in range(2):
        try:
            with closing(sqlite3.connect(f"file:{db}?mode=ro", uri=True)) as con:
                con.execute("SELECT count(*) FROM sqlite_master").fetchone()
            return
        except sqlite3.OperationalError:
            continue


def flag(vault, dbs=None) -> None:
    dbs = _dbs(vault, dbs)
    for db in dbs:
        for f in _files(db):
            f.chmod(f.stat().st_mode & ~_WRITE)
    for db in dbs:
        _warm(db)


def lift(vault, dbs=None) -> None:
    for db in _dbs(vault, dbs):
        for f in _files(db):
            f.chmod(f.stat().st_mode | stat.S_IWUSR)


def busy_wals(vault, dbs=None) -> list[str]:
    """Names of databases whose -wal is non-empty (rows never sent); empty means every WAL is empty."""
    out = []
    for db in _dbs(vault, dbs):
        wal = Path(str(db) + "-wal")
        if wal.exists() and wal.stat().st_size > 0:
            out.append(db.name)
    return out


def main(argv) -> int:
    from vault_path import vault_root
    cmd = argv[0] if argv else ""
    vault = vault_root()
    if cmd == "flag":
        flag(vault)
    elif cmd == "lift":
        lift(vault)
    elif cmd == "check-wal":
        names = busy_wals(vault)
        if names:
            print("\n".join(names))
            return 1
    else:
        print("usage: fence.py flag|lift|check-wal", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
