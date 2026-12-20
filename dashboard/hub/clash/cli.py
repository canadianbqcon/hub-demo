"""Clash CLI: python3 -m clash.cli refresh-data [--tarball PATH] | refresh-cdn <fingerprint> <base fingerprint>
(same lock and activation as the update tracker) | build-report <YYYY-MM-DD_fp12.md>."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # dashboard/: vault_path, sqlite_helpers

from clash import db, updates

PKG = "clash-of-clans-data"
try:
    from vault_path import vault_root
    DB_PATH = vault_root() / "data" / "clash.db"
except Exception:  # ponytail: import fallback; tests monkeypatch DB_PATH
    DB_PATH = Path("clash.db")


def refresh_data(tarball: str | None = None) -> int:
    with tempfile.TemporaryDirectory() as tmp:
        if tarball is None:
            r = subprocess.run(["npm", "pack", PKG, "--silent"], cwd=tmp, capture_output=True, text=True)  # noqa: S607  # fixed argv; tool resolved from PATH
            if r.returncode:
                print(f"refresh-data: npm pack failed: {r.stderr.strip()}", file=sys.stderr)
                return 1
            tarball = str(Path(tmp) / r.stdout.strip().splitlines()[-1])
        db.init(DB_PATH)
        try:
            data = Path(tarball).read_bytes()
            with updates.lock():
                version = updates.install(data, db.now())
        except updates.Rejected as e:
            print(f"refresh-data: {e}; gamedata unchanged", file=sys.stderr)
            return 1
        except Exception as e:
            print(f"refresh-data: package does not load: {e}", file=sys.stderr)
            return 1
    print(f"refresh-data: now {version}")
    return 0


def refresh_cdn(fp: str, base: str) -> int:
    from clash import cdn

    db.init(DB_PATH)
    try:
        with updates.lock():
            version, stat = cdn.install(fp, base, db.now(), cdn.http_get)
    except Exception as e:  # Rejected, a fetch error, a table that does not parse: live data is untouched
        print(f"refresh-cdn: {e}; gamedata unchanged", file=sys.stderr)
        return 1
    print(f"refresh-cdn: now {version} ({stat})")
    return 0


def build_report(name: str) -> int:
    from clash import cdn

    db.init(DB_PATH)
    try:
        names = sorted(f["name"] for f in json.loads(cdn.http_get(cdn.REPORTS)) if cdn._REPORT.match(f.get("name", "")))
        if name not in names:
            raise ValueError(f"{name} is not in the datamine reports listing")
        text = cdn.http_get(cdn.RAW + name).decode("utf-8", "replace")
        m = cdn._FP.search(text)
        if not m or not m.group(1).startswith(name[11:23]):
            raise ValueError(f"report {name} has no fingerprint matching its name")
        i = names.index(name)
        kept = cdn.store_report(m.group(1), name, names[i - 1][11:23] if i else None, text, db.now())
    except Exception as e:
        print(f"build-report: {e}", file=sys.stderr)
        return 1
    print(f"build-report: {name} kept {kept}")
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="clash.cli")
    sub = ap.add_subparsers(dest="cmd", required=True)
    pa = sub.add_parser("refresh-api")
    pa.add_argument("--tag")
    p = sub.add_parser("refresh-data")
    p.add_argument("--tarball")
    c = sub.add_parser("refresh-cdn")
    c.add_argument("fp")
    c.add_argument("base")
    b = sub.add_parser("build-report")
    b.add_argument("name")
    a = ap.parse_args(argv)
    if a.cmd == "build-report":
        return build_report(a.name)
    if a.cmd == "refresh-cdn":
        return refresh_cdn(a.fp, a.base)
    if a.cmd == "refresh-data":
        return refresh_data(a.tarball)
    if a.cmd == "refresh-api":
        from clash import coc_api
        cdb = db
        cdb.init(DB_PATH)
        res = {}
        with cdb.conn() as c:
            tags = [a.tag] if a.tag else [r[0] for r in c.execute("SELECT tag FROM account")]
            for t in tags:
                res[t] = coc_api.refresh(c, t)
        print(json.dumps(res[a.tag] if a.tag else res, indent=2))
        return 0
    ap.error(f"unknown command: {a.cmd}")


if __name__ == "__main__":
    sys.exit(main())
