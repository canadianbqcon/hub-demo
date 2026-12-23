"""Game data update tracker: fetch the npm package, stage, validate, then activate a new generation.

Generations are folders beside gamedata/ (`gamedata.<version>/`); the newest gamedata_generation row is the pointer
(gamedata.root()). One lock file serialises the scheduler job, the Refresh button and clash.cli.
"""

from __future__ import annotations

import base64
import fcntl
import hashlib
import io
import json
import re
import shutil
import sqlite3
import tarfile
from collections.abc import Sequence
from contextlib import contextmanager
from pathlib import Path

from . import db, gamedata, patch

REGISTRY = "https://registry.npmjs.org/clash-of-clans-data"
KEEP = 2  # generations kept on disk: the current one and the one before it
IDENTITY_LOSS = 0.3  # a package that drops more than this share of the old generation's ids is a rename, not an update
MAX_UNPACKED = 200 * 1024 * 1024
_STABLE = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:\+[0-9A-Za-z.-]+)?$")


def is_cdn(version: str) -> bool:
    """A game-file build carries a `+` suffix (0.19.1+cdn.0f8af5eb); an npm package version never does."""
    return "+" in version

# category folder -> the key prefix its levels carry (cost, resource and time all required)
COSTED = {"army-buildings": "build", "defenses": "build", "guardians": "build", "other": "build",
          "resource-buildings": "build", "town-hall": "build", "traps": "build", "walls": "build",
          "heroes": "upgrade", "pets": "upgrade", "siege-machines": "research", "spells": "research",
          "troops": "research"}


class Rejected(Exception):
    """The package failed a check; live data is untouched."""


def _after_switch() -> None:
    """Test seam: runs between the folder switch and the SQLite commit."""


@contextmanager
def lock():
    f = open(gamedata.GAMEDATA.parent / ".gamedata.lock", "a")
    try:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield
    finally:
        f.close()  # closing releases the flock


def _semver(v: str):
    m = _STABLE.match(v)
    return tuple(map(int, m.groups())) if m else None


def pick(registry: dict, installed: str):
    """(version, dist) of the highest stable version above `installed`, or None. Prereleases never count."""
    cur = _semver(installed) or (0, 0, 0)
    best = None
    for v, meta in (registry.get("versions") or {}).items():
        s = _semver(v)
        if s and s > cur and (best is None or s > best[0]):
            best = (s, v, meta.get("dist") or {})
    return best[1:] if best else None


def _check_integrity(data: bytes, integrity) -> None:
    if not isinstance(integrity, str) or not integrity.startswith("sha512-"):
        raise Rejected("registry gave no sha512 integrity hash")
    if base64.b64encode(hashlib.sha512(data).digest()).decode() != integrity[7:]:
        raise Rejected("integrity hash does not match the download")


def extract(data: bytes, dest: Path) -> str:
    """Unpack `package/data/home/**.json` to dest/home and write dest/VERSION; returns the version.
    Rejects absolute paths, `..`, links, anything outside package/ and an oversized archive."""
    try:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:*") as t:
            members = t.getmembers()
            if sum(m.size for m in members) > MAX_UNPACKED:
                raise Rejected("package unpacks too large")
            meta = None
            changelog = ""
            for m in members:
                parts = Path(m.name).parts
                if m.name.startswith("/") or ".." in parts or parts[:1] != ("package",):
                    raise Rejected(f"unsafe or foreign path {m.name!r}")
                if m.isdir():
                    continue
                if not m.isfile():
                    raise Rejected(f"link or special member {m.name!r}")
                fh = t.extractfile(m)
                assert fh is not None  # isfile() was checked above
                if m.name == "package/package.json":
                    meta = json.loads(fh.read())
                elif m.name == "package/CHANGELOG.md":
                    changelog = fh.read().decode("utf-8", "replace")
                elif parts[1:3] == ("data", "home") and m.name.endswith(".json"):
                    out = dest / "home" / Path(*parts[3:])
                    out.parent.mkdir(parents=True, exist_ok=True)
                    out.write_bytes(fh.read())
    except Rejected:
        raise
    except (tarfile.TarError, EOFError, OSError, ValueError) as e:
        raise Rejected(f"package does not unpack: {e}") from e
    version = meta.get("version") if isinstance(meta, dict) else None
    if not isinstance(version, str) or not _semver(version):
        raise Rejected(f"package version {version!r} is not a stable release")
    d = re.search(r"## \[%s\] - (\S+)" % re.escape(version), changelog)
    (dest / "VERSION").write_text(f"{version} {d.group(1) if d else 'unknown'}\n")
    return version


def _stored_ids() -> set[int]:
    """data_ids in structure and upgrade, which a new package must still carry."""
    ids = set()
    with db.conn() as c:
        for t in ("structure", "upgrade"):
            try:
                ids |= {r[0] for r in c.execute(f"SELECT DISTINCT data_id FROM {t}")}  # noqa: S608  # literal table names or ? placeholders
            except sqlite3.OperationalError:
                pass
    return ids


def _num(v, hi) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= hi  # a literal zero is fine


def validate(home: Path, stored: set[int]) -> None:
    """Strict: required categories, every level of a costed category carries cost, resource and time (zero is
    allowed, absent is not), no duplicate data ids, and every stored data id still resolves."""
    for cat in COSTED:
        if not any((home / cat).glob("*.json")):
            raise Rejected(f"category {cat} missing")
    seen: set[int] = set()
    geared: set[int] = set()  # gamedata._geared makes these at load time, so a stored geared copy resolves through them
    for f in sorted(home.rglob("*.json")):
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
        except ValueError as e:
            raise Rejected(f"{f.name} is not JSON: {e}") from e
        if not isinstance(d, dict):
            continue
        for e in [*gamedata._modules(d), *([d] if d.get("dataId") is not None else [])]:
            if not isinstance(e["dataId"], int):
                raise Rejected(f"{f.name}: dataId is not a number")
            if e["dataId"] in seen:
                raise Rejected(f"duplicate data id {e['dataId']} ({f.name})")
            seen.add(e["dataId"])
        if isinstance(d.get("gearUp"), dict) and isinstance(d.get("dataId"), int):
            geared.add(gamedata.GEARED + d["dataId"])
        pre = COSTED.get(f.parent.name)
        if pre is None or d.get("dataId") is None:
            continue
        levels = d.get("levels")
        if not isinstance(levels, list) or not levels:
            raise Rejected(f"{f.name}: no levels")
        for lv in levels:
            if not isinstance(lv, dict) or not isinstance(lv.get("level"), int):
                raise Rejected(f"{f.name}: level without a number")
            miss = [k for k in (f"{pre}Cost", f"{pre}CostResource", f"{pre}Time") if k not in lv]
            if miss:
                raise Rejected(f"{f.name} level {lv['level']}: missing {', '.join(miss)}")
            t = lv[f"{pre}Time"]
            if not _num(lv[f"{pre}Cost"], 10**9) or not isinstance(t, dict) or not all(_num(x, 10**6) for x in t.values()):
                raise Rejected(f"{f.name} level {lv['level']}: cost or time out of range")
    lost = sorted(stored - seen - geared)
    if lost:
        raise Rejected(f"new package lacks stored data_ids {lost}")


def _record_rejection(version: str, reason: str, now: str) -> None:
    with db.conn() as c:
        c.execute("INSERT INTO gamedata_rejection (version, reason, rejected_at) VALUES (?,?,?)", (version, reason, now))


def _vals(raw: dict) -> dict:
    lv = gamedata._level(raw)
    return {"cost": lv["buildCost"], "resource": lv["buildCostResource"], "time": lv["buildTime"], "th": lv["townHallLevel"]}


def _ver(root: Path) -> str:
    return (root / "VERSION").read_text().split()[0]


def diff(old_root: Path, new_root: Path) -> list[dict]:
    """Package rows between two generations, keyed (data_id, level). Raises Rejected when more than
    IDENTITY_LOSS of the old ids are gone (a mass rename); nothing is truncated."""
    old, new = (gamedata._load.__wrapped__(str(r)) for r in (old_root, new_root))  # uncached: a stage folder moves
    if old and len(old.keys() - new.keys()) / len(old) > IDENTITY_LOSS:
        raise Rejected(f"{len(old.keys() - new.keys())} of {len(old)} old data ids are gone")
    frm, to = _ver(old_root), _ver(new_root)
    rows = []
    for i in sorted(old.keys() | new.keys()):
        ol = {lvl["level"]: _vals(lvl) for lvl in (old.get(i) or {}).get("levels", [])}
        nl = {lvl["level"]: _vals(lvl) for lvl in (new.get(i) or {}).get("levels", [])}
        e = new.get(i) or old[i]
        for lv in sorted(ol.keys() | nl.keys()):
            o, n = ol.get(lv), nl.get(lv)
            if o == n:
                continue
            kind = "retired" if n is None else "changed" if o else "new_level" if ol else "new_item"
            rows.append({"data_id": i, "level": lv, "kind": kind, "name": e["name"], "category": e.get("category"),
                         "old": o, "new": n, "from_version": frm, "to_version": to, "source": "package", "confirmed": 1})
    return rows


_LEVEL = re.compile(r"\blevel\s+(\d+)", re.I)
_COST = re.compile(r"(\d[\d,]*)\s+(Dark Elixir|Elixir|Gold|Gems)")
_TIME = re.compile(r"(\d+)\s*(day|hour)s?\b", re.I)
_TH = re.compile(r"Town Hall\s*(\d+)", re.I)


def _stated(text: str):
    """Numbers a release-notes line clearly states; None when it states none. Never guessed."""
    v = {}
    if m := _COST.search(text):
        v["cost"], v["resource"] = int(m[1].replace(",", "")), m[2]
    if m := _TIME.search(text):
        v["time"] = int(m[1]) * (86400 if m[2].lower() == "day" else 3600)
    if m := _TH.search(text):
        v["th"] = int(m[1])
    return v or None


NOTE_DAYS = 60  # an older post is about levels the package has had for long, or a passing mention


def from_release_notes(c, now: str) -> int:
    """Unconfirmed rows for the levels a recent classified post names, of units the package knows, that the package
    lacks. Rows that no longer qualify go. Returns rows added; a name and level already stored is left alone."""
    by_name = {e["name"].lower(): {lvl["level"] for lvl in e.get("levels", [])} for e in gamedata._index().values()}
    ver = gamedata.version().split()[0]
    want: dict = {}
    for r in c.execute("SELECT unit, text FROM patch_change JOIN blog_post USING (slug) "
                       "WHERE posted_on >= date(?, ?) ORDER BY slug, pos", (now, f"-{NOTE_DAYS} days")).fetchall():
        names = [r["unit"]]
        if names[0].lower().startswith("super "):
            names.append(names[0][6:])  # a super troop runs at its base troop's level, so its levels are the base's
        names += [n[:-1] for n in names if n.lower().endswith("s")]  # "Walls" is the package's Wall
        unit = next((n for n in names if n.lower() in by_name), None)
        if unit is None:
            continue
        for lv in sorted({int(x) for x in _LEVEL.findall(r["text"])} - by_name[unit.lower()]):
            want.setdefault((unit.lower(), lv), (unit, r["text"]))
    for r in c.execute("SELECT id, name, level FROM gamedata_change WHERE source='release-notes'").fetchall():
        if (r["name"].lower(), r["level"]) not in want:
            c.execute("DELETE FROM gamedata_change WHERE id=?", (r["id"],))
    added = 0
    for (_, lv), (unit, text) in want.items():
        if c.execute("SELECT 1 FROM gamedata_change WHERE name=? COLLATE NOCASE AND level=?", (unit, lv)).fetchone():
            continue
        new = _stated(text)
        c.execute("INSERT INTO gamedata_change (data_id, level, kind, name, new_json, from_version, source, confirmed, created_at) "
                  "VALUES (NULL,?,'new_level',?,?,?,'release-notes',0,?)", (lv, unit, json.dumps(new) if new else None, ver, now))
        added += 1
    return added


def _store_rows(c, rows: Sequence[dict], now: str) -> None:
    for r in rows:
        c.execute("DELETE FROM gamedata_change WHERE source='release-notes' AND name=? COLLATE NOCASE AND level=?",
                  (r["name"], r["level"]))
        c.execute("INSERT INTO gamedata_change (data_id, level, kind, name, category, old_json, new_json, from_version, "
                  "to_version, source, confirmed, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                  (r["data_id"], r["level"], r["kind"], r["name"], r["category"],
                   json.dumps(r["old"]) if r["old"] else None, json.dumps(r["new"]) if r["new"] else None,
                   r["from_version"], r["to_version"], r["source"], r["confirmed"], now))


def activate(stage: Path, version: str, now: str, rows: Sequence[dict] = ()) -> None:
    """Switch the staged folder in and move the pointer, with its change rows, in one SQLite commit; any failure
    leaves the old generation current and removes the new folder. Caller holds lock()."""
    final = gamedata.GAMEDATA.parent / f"{gamedata.GAMEDATA.name}.{version}"
    if final == gamedata.root():  # a re-run of the live version would delete the folder the Hub is serving
        shutil.rmtree(stage, ignore_errors=True)
        raise Rejected(f"{version} is already the live generation")
    if final.is_dir() and final.name in _kept():  # the rollback generation is not debris
        shutil.rmtree(stage, ignore_errors=True)
        raise Rejected(f"{version} is a kept generation")
    shutil.rmtree(final, ignore_errors=True)  # debris of an earlier failed run
    stage.rename(final)
    try:
        _after_switch()
        with db.conn() as c:
            c.execute("INSERT INTO gamedata_generation (version, path, activated_at) VALUES (?,?,?)",
                      (version, final.name, now))
            _store_rows(c, rows, now)
    except BaseException:
        shutil.rmtree(final, ignore_errors=True)
        raise
    gamedata.reload()
    keep = _kept()
    with db.conn() as c:
        olds = [r[0] for r in c.execute("SELECT path FROM gamedata_generation WHERE path NOT IN (%s)" % ",".join("?" * len(keep)), keep)]  # noqa: S608  # literal table names or ? placeholders
    for p in olds:
        shutil.rmtree(gamedata.GAMEDATA.parent / p, ignore_errors=True)


def _kept() -> list[str]:
    """Generation folders never pruned: the newest KEEP, plus the newest package one (cdn builds stage from it)."""
    with db.conn() as c:
        keep = [r[0] for r in c.execute("SELECT path FROM gamedata_generation GROUP BY path ORDER BY MAX(id) DESC LIMIT ?",
                                        (KEEP,))]  # by folder: a reinstalled pruned version is one folder, not two
    p = package_root()
    return keep + [p.name] if p != gamedata.GAMEDATA else keep


def package_root() -> Path:
    """Newest npm-package generation folder on disk (no `+cdn` build suffix), else the bundled GAMEDATA."""
    with db.conn() as c:
        rows = c.execute("SELECT version, path FROM gamedata_generation ORDER BY id DESC").fetchall()
    return next((gamedata.GAMEDATA.parent / p for v, p in rows
                 if not is_cdn(v) and (gamedata.GAMEDATA.parent / p).is_dir()), gamedata.GAMEDATA)


def install(data: bytes, now: str, integrity: str | None = None, want: str | None = None) -> str:
    """Verify, stage, validate and activate one tarball. Raises Rejected (and records it) on any failed
    check. Caller holds lock(). Returns the activated version."""
    stage = gamedata.GAMEDATA.parent / f"{gamedata.GAMEDATA.name}.staging"
    shutil.rmtree(stage, ignore_errors=True)
    stage.mkdir(parents=True)
    try:
        if integrity is not None:
            _check_integrity(data, integrity)
        version = extract(data, stage)
        if want and version != want:
            raise Rejected(f"package is {version}, registry said {want}")
        validate(stage / "home", _stored_ids())
        rows = diff(gamedata.root(), stage)
    except Rejected as e:
        shutil.rmtree(stage, ignore_errors=True)
        _record_rejection(want or "unknown", str(e), now)
        raise
    activate(stage, version, now, rows)
    return version


def _record_check(now: str, error: str | None = None) -> None:
    with db.conn() as c:
        c.execute("INSERT OR IGNORE INTO gamedata_check (id) VALUES (1)")
        if error is None:
            c.execute("UPDATE gamedata_check SET ok_at=? WHERE id=1", (now,))
        else:
            c.execute("UPDATE gamedata_check SET error=?, error_at=? WHERE id=1", (error, now))


def check(get_json, get_bytes, now: str) -> dict:
    """One tracker run. status: current, activated, rejected (reason) or error (fetch failed)."""
    with lock():
        gamedata.reload()  # another process may have activated while we waited
        installed = gamedata.version().split()[0]
        with db.conn() as c:
            from_release_notes(c, now)
        try:
            found = pick(get_json(REGISTRY), installed)
            data = found and get_bytes(found[1]["tarball"])
        except Exception as e:
            _record_check(now, str(e))
            return {"status": "error", "version": installed, "reason": str(e)}
        _record_check(now)
        if found is None:
            return {"status": "current", "version": installed}
        assert data is not None  # found is set, so get_bytes ran
        ver, dist = found
        try:
            install(data, now, dist.get("integrity"), ver)
        except Rejected as e:
            return {"status": "rejected", "version": ver, "reason": str(e)}
        except Exception as e:  # activation failed after validation: old generation stays current
            return {"status": "error", "version": installed, "reason": str(e)}
        return {"status": "activated", "version": ver}


def fetch_json(url: str):
    return json.loads(patch.http_get_bytes(url))


def cut_running(now: str) -> list[dict]:
    """His 2026-11-16 ask: an update that shortens a level's time shortens running timers too. Any running upgrade
    whose time left is longer than its level's current game-data time now finishes at now + that time (the game
    caps a running timer the same way). Wiki-peek times are unconfirmed, so they never cut. Returns the rows cut."""
    from datetime import timedelta
    t0 = db.parse(now)
    out = []
    with db.conn() as c:
        for u in c.execute("SELECT id, tag, data_id, from_level, finishes_at FROM upgrade").fetchall():
            try:
                lv = next(lvl for lvl in gamedata.entity(u["data_id"])["levels"] if lvl["level"] == u["from_level"] + 1)
            except (KeyError, StopIteration):
                continue
            new = lv["buildTime"]
            if lv.get("peek") or not new or (db.parse(u["finishes_at"]) - t0).total_seconds() <= new:
                continue
            fin = db.edit_finish(c, u["id"], (t0 + timedelta(seconds=new)).strftime(db.FMT), keep_boosts=True)
            out.append({"id": u["id"], "tag": u["tag"], "data_id": u["data_id"], "from": u["finishes_at"], "to": fin})
    return out
