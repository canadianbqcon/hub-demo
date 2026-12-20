"""Static Clash of Clans game data (npm clash-of-clans-data, home village), read from gamedata/home/**."""

from __future__ import annotations

import json
import sqlite3
import time
from functools import lru_cache
from pathlib import Path

GAMEDATA = Path(__file__).resolve().parent / "gamedata"
ICONS = Path(__file__).resolve().parent / "frontend" / "static" / "icons"

# Each category stores a level's cost and time under its own keys; first present wins.
_COST = (("buildCost", "buildCostResource", "buildTime"),
         ("upgradeCost", "upgradeCostResource", "upgradeTime"),
         ("researchCost", "researchCostResource", "researchTime"))


def _secs(t) -> int:
    t = t or {}
    return t.get("days", 0) * 86400 + t.get("hours", 0) * 3600 + t.get("minutes", 0) * 60 + t.get("seconds", 0)


def _level(raw: dict) -> dict:
    cost, res, secs = 0, None, 0
    for ck, rk, tk in _COST:
        if ck in raw or tk in raw:
            cost, res, secs = raw.get(ck, 0), raw.get(rk), _secs(raw.get(tk))
            break
    return {"level": raw["level"], "buildCost": cost, "buildCostResource": res, "buildTime": secs,
            "townHallLevel": raw.get("townHallRequired"), **({"peek": True} if raw.get("peek") else {})}


def _camel(s: str) -> str:
    a = s.split("-")
    return a[0] + "".join(w.title() for w in a[1:])


CRAFTED_TH = 18  # Crafting Station's Town Hall (crafting-station.json availablePerTownHall); modules carry none


def _supercharge(d: dict) -> None:
    """Supercharge tiers come after the max as levels 1, 2 flagged supercharge: renumber them max+1, max+2 so
    timers, queue, caps and plan run on one level line. `sc_base` (the last normal level) is the label's split."""
    lv = d.get("levels") or []
    base = max((lvl["level"] for lvl in lv if not lvl.get("supercharge")), default=0)
    if base and any(lvl.get("supercharge") for lvl in lv):
        d["sc_base"] = base
        d["levels"] = [lvl if not lvl.get("supercharge") else {**lvl, "level": base + lvl["level"]} for lvl in lv]


def _modules(d: dict) -> list:
    """A crafted defense's three modules as entities of their own: the export levels each module by its dataId."""
    return [{"dataId": m["dataId"], "id": d["id"], "name": f"{d['name']} {m['name']}", "category": "crafted-module",
             "current": d.get("isCurrent") is not False,  # this season's station loadout; past seasons' modules are not buildable
             "levels": [{**u, "townHallRequired": CRAFTED_TH} for u in m.get("upgrades", [])]}
            for m in d.get("modules") or [] if isinstance(m.get("dataId"), int)]


POINTER_TTL = 5  # seconds between pointer reads; a request never stats gamedata
_ptr: tuple = (None, 0.0, None)  # (db path, read at, generation folder name or None)
_peek_m: float = 0  # overlay file mtime, refreshed with the pointer (0 = none)


def root() -> Path:
    """Current generation: the newest gamedata_generation row's folder beside GAMEDATA, else GAMEDATA itself.
    The pointer is re-read at most every POINTER_TTL seconds, so a new generation lands without a restart."""
    global _ptr
    from . import db  # ponytail: lazy import, db is only needed once the Hub has a store
    path, at, name = _ptr
    if path != db._db_path or time.monotonic() - at > POINTER_TTL:
        name = None
        if db._db_path is not None and db._db_path.exists():
            c = sqlite3.connect(str(db._db_path))
            try:
                row = c.execute("SELECT path FROM gamedata_generation ORDER BY id DESC LIMIT 1").fetchone()
                name = row[0] if row and (GAMEDATA.parent / row[0]).is_dir() else None
            except sqlite3.OperationalError:  # no table yet
                pass
            finally:
                c.close()
        if name != _ptr[2]:
            _icons.cache_clear()  # the new generation's art may have landed after start
        _ptr = (db._db_path, time.monotonic(), name)
        global _peek_m
        p = peek_path()
        m = p.stat().st_mtime if p is not None and p.exists() else 0
        _peek_m = m
    return GAMEDATA.parent / name if name else GAMEDATA


def peek_path() -> Path | None:
    """The wiki overlay of next-Town-Hall levels (`peek.py`), beside the store."""
    from . import db
    return db._db_path.parent / "clash-peek.json" if db._db_path is not None else None


def release_at(th: int) -> str | None:
    """When Town Hall `th` goes live in the game (UTC ISO), from the overlay's hand-kept `release_at`; None if unset.
    Mark 2026-11-16-022122 #1: a hall can be queued before it but starts no earlier."""
    p = peek_path()
    try:
        return json.loads(p.read_text(encoding="utf-8")).get("release_at", {}).get(str(th)) if p else None
    except (OSError, ValueError):
        return None


def cache_key() -> str:
    """Generation folder plus overlay stamp: every cache of derived game data keys on this."""
    return f"{root()}|{_peek_m}"


def _index() -> dict:
    root()  # refreshes _peek_m with the pointer
    return _load(str(root()), _peek_m)


def _overlay(out: dict, m: float) -> None:
    """Merge the wiki's staged levels (flagged peek) past each package line. A supercharged line is skipped:
    the game removes its supercharges when the new normal level lands, and until then the two would share numbers."""
    p = peek_path()
    if not m or p is None:
        return
    try:
        ov = json.loads(p.read_text(encoding="utf-8")).get("entities", {})
    except (OSError, ValueError):
        return
    for k, v in ov.items():
        d = out.get(int(k))
        if not d or d.get("sc_base"):
            continue
        have = max((lvl["level"] for lvl in d.get("levels", [])), default=0)
        d["levels"] = d.get("levels", []) + [lvl for lvl in v.get("levels", []) if lvl["level"] > have]


@lru_cache(maxsize=4)
def _load(root: str, peek_m: float = 0) -> dict:  # keyed by root and overlay stamp, so each has its own entry
    out = {}
    for f in Path(root, "home").rglob("*.json"):
        d = json.loads(f.read_text(encoding="utf-8"))
        if not isinstance(d, dict):
            continue
        for m in _modules(d):
            out[m["dataId"]] = m
        if d.get("dataId") is not None:
            _supercharge(d)
            out[d["dataId"]] = d
    _overlay(out, peek_m)
    _geared(out)
    return out


GEARED = 900_000_000  # a geared-up copy is its own item: package dataId + GEARED (his "should be different item")

# The package tags Prospector 93000002 and Alchemist with no id, but his export has 93000002 at level 5
# and Prospector has 1 level: 93000002 is the Alchemist (release order), so ids map by hand.
HELPER_IDS = {93000000: "builders-apprentice", 93000001: "lab-assistant", 93000002: "alchemist",
              93000003: "prospector"}


@lru_cache(maxsize=None)
def helper_data(slug, root):
    f = root / "home/other/helpers" / f"{slug}.json"
    return json.loads(f.read_text(encoding="utf-8")) if f.exists() else None


def helper_rate(data_id, level):
    """A helper's work rate at that level (8 at Builder's Apprentice 8: 9x for its hour), or None."""
    slug = HELPER_IDS.get(data_id)
    d = helper_data(slug, root()) if slug else None
    return next((x.get("workRate") for x in (d or {}).get("levels", []) if x["level"] == level), None)


# Level 1 unlock of a unit: (field, type field, type value) -> building slug. A field is read from the unit
# itself, then from its level 1 (heroes and squads carry it there).
_UNLOCK_FIELD = {("barrackLevelRequired", "troopType", "regular"): "barracks",
                 ("barrackLevelRequired", "troopType", "dark"): "dark-barracks",
                 ("spellFactoryLevelRequired", "spellType", "regular"): "spell-factory",
                 ("spellFactoryLevelRequired", "spellType", "dark"): "dark-spell-factory",
                 ("workshopLevelRequired", None, None): "workshop",
                 ("petHouseLevelRequired", None, None): "pet-house",
                 ("heroHallLevelRequired", None, None): "hero-hall",
                 ("squadBarracksLevelRequired", None, None): "squad-barracks"}

# merged building -> (base building, base level, copies consumed); buildings.csv MergeRequirement, build 0f8af5eb
MERGES = {"multi-archer-tower": [("archer-tower", 21, 2)],
          "ricochet-cannon": [("cannon", 21, 2)],
          "multi-gear-tower": [("archer-tower", 21, 1), ("cannon", 21, 1)],
          "super-wizard-tower": [("wizard-tower", 17, 2)],
          "firecracker-tower": [("archer-tower", 21, 1), ("scattershot", 7, 1)]}

# What upgrading out of Town Hall t needs. "at" is set when the rule holds for that one hall, else None
# (from_th is the first hall it holds for). kind: placed = every building t allows, max = slug at max level,
# level = slug at `level`. tracked False: no data to check it (Inferno Artillery).
HALL_RULES = [{"n": 1, "from_th": 1, "at": None, "kind": "placed", "slug": None, "level": None, "tracked": True},
              {"n": 2, "from_th": 8, "at": None, "kind": "max", "slug": "hero-hall", "level": None, "tracked": True},
              {"n": 3, "from_th": 16, "at": 16, "kind": "level", "slug": "eagle-artillery", "level": 7, "tracked": True},
              {"n": 4, "from_th": 17, "at": 17, "kind": "max", "slug": "inferno-artillery", "level": None, "tracked": False}]


def event_piece(data_id: int) -> bool:
    """Hero equipment bought in an event or from the Trader (its unlockRequirement text), not made by the Blacksmith."""
    return any(s.startswith(("Buy in", "Purchasable from the Trader"))
               for s in (_index().get(int(data_id)) or {}).get("unlockRequirement") or [])


def unlocked_by(data_id: int) -> tuple[int, int] | None:
    """(building dataId, building level) that unlocks this unit's level 1, or None."""
    d = _index().get(int(data_id)) or {}
    lv1 = next((lvl for lvl in d.get("levels", []) if lvl["level"] == 1), {})
    for (field, tf, tv), slug in _UNLOCK_FIELD.items():
        n = d.get(field) or lv1.get(field)
        if n and (tf is None or d.get(tf) == tv):
            return _slug(slug)["dataId"], n
    return None


def patch_squads(root: Path) -> int:
    """One-off: write squadBarracksLevelRequired on level 1 of each squad file that lacks it (the live generation
    cannot be rebuilt). SB level is the one whose townHallRequired equals the squad's level 1 hall. Returns files written."""
    sb = json.loads((Path(root) / "home/army-buildings/squad-barracks.json").read_text(encoding="utf-8"))
    by_th = {lvl["townHallRequired"]: lvl["level"] for lvl in sb["levels"] if lvl.get("townHallRequired")}
    n = 0
    for f in sorted((Path(root) / "home/troops").glob("*-squad.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        l1 = next(lvl for lvl in d["levels"] if lvl["level"] == 1)
        if "squadBarracksLevelRequired" in l1:
            continue
        l1["squadBarracksLevelRequired"] = by_th[l1["townHallRequired"]]
        f.write_text(json.dumps(d, indent=1, ensure_ascii=False), encoding="utf-8")
        n += 1
    _load.cache_clear()
    return n


def _geared(out: dict) -> None:
    """2026-11-16: a geared-up Cannon, Archer Tower or Mortar looks different and is its own item. Same levels,
    costs and times from the gear-up level on; art i-<id>-geared-<level>.png (package geared-up-normal, unaltered).
    No per-hall count: geared copies come out of the base building's, never as extra ones to build."""
    for d in [d for d in out.values() if isinstance(d.get("gearUp"), dict) and d.get("dataId") is not None]:
        lo = d["gearUp"].get("requiresLevel") or 1
        g = {k: v for k, v in d.items() if k not in ("gearUp", "availablePerTownHall")}
        g.update(dataId=GEARED + d["dataId"], id=d["id"] + "-geared", name=d["name"] + " (Geared Up)",
                 levels=[lvl for lvl in d.get("levels", []) if lvl["level"] >= lo], geared_of=d["dataId"])
        out[g["dataId"]] = g


def peeked(data_id: int, level: int) -> bool:
    """True when this level comes from the wiki overlay, not the game data (shown unconfirmed)."""
    d = _index().get(int(data_id))
    return bool(d and any(lvl["level"] == level and lvl.get("peek") for lvl in d.get("levels", [])))


def sc_base(data_id: int) -> int | None:
    """Last normal level when the structure has supercharge tiers above it, else None."""
    d = _index().get(int(data_id))
    return d.get("sc_base") if d else None


def group(data_id: int) -> str | None:
    """Mark 2026-11-11-044926: a crafted defense upgrades one module at a time, so its modules share a group
    (the parent defense's id). None for everything else."""
    d = _index().get(int(data_id))
    return d["id"] if d and d.get("category") == "crafted-module" else None


def reload() -> None:
    global _ptr
    _ptr = (None, 0.0, None)
    _load.cache_clear()
    _icons.cache_clear()
    _version.cache_clear()
    reload_api()


def entity(data_id: int) -> dict:
    d = _index()[int(data_id)]
    return {"data_id": d["dataId"], "id": d["id"], "name": d["name"], "category": d["category"],
            "levels": [_level(lvl) for lvl in d.get("levels", [])]}


def count_for_th(data_id: int, th: int) -> int:
    rows = [r for r in _index()[int(data_id)].get("availablePerTownHall", []) if r["townHallLevel"] <= th]
    return rows[-1]["count"] if rows else 0


def _slug(slug: str) -> dict:
    """The entity whose id is slug (StopIteration if none)."""
    return next(x for x in _index().values() if x["id"] == slug)


def _hero_hall() -> list:
    return _slug("hero-hall")["levels"]


def _api_hero_max() -> dict:
    return _api_hero_max_at(cache_key())


@lru_cache(maxsize=4)
def _api_hero_max_at(key: str) -> dict:
    """data_id -> official API hero maxLevel, from every cached /players/ body; {} with no store or no data."""
    from . import db  # ponytail: lazy import, db is only needed once the Hub has a store
    if db._db_path is None or not db._db_path.exists():
        return {}
    ids = {d["name"]: d["dataId"] for d in _index().values() if d["category"] == "hero"}
    out = {}
    with db.conn() as c:
        rows = c.execute("SELECT ok_body FROM api_cache WHERE path LIKE '/players/%' AND ok_body IS NOT NULL").fetchall()
    for (body,) in rows:
        for h in (json.loads(body).get("heroes") or []):
            did = ids.get(h.get("name"))
            if did is not None and isinstance(h.get("maxLevel"), int):
                out[did] = max(out.get(did, 0), h["maxLevel"])
    return out


def reload_api() -> None:
    """Call after a new /players/ body lands in api_cache."""
    _api_hero_max_at.cache_clear()
    _unlock_th.cache_clear()


def max_level(data_id: int, th: int) -> int:
    d = _index()[int(data_id)]
    lv = d.get("levels", [])
    if d["category"] == "hero":  # levels carry no TH; the Hero Hall caps them
        key = _camel(d["id"])
        hall = _hero_hall()
        caps = [h.get("heroLevelCaps", {}).get(key, 0) for h in hall if (h.get("townHallRequired") or 0) <= th]
        cap = max(caps, default=0)
        # The API's maxLevel is the hero's overall max, which is the cap only at the top Town Hall.
        # The package lags game updates (0.19.1 has King 105 at TH18, the game 110), so the API wins there.
        if th >= max((h.get("townHallRequired") or 0) for h in hall):
            cap = max(cap, _api_hero_max().get(d["dataId"], 0))
        return min(cap, len(lv))
    if d["category"] == "hero-equipment":  # levels carry no TH; the Blacksmith's level at this TH caps them
        bs = max_level(_slug("blacksmith")["dataId"], th)
        hero = _slug(d.get("hero"))["dataId"]
        if not bs or not max_level(hero, th):
            return 0
        return max((lvl["level"] for lvl in lv if lvl.get("blacksmithLevelRequired", 1) <= bs), default=0)
    ok =[lvl["level"] for lvl in lv if (lvl.get("townHallRequired") or 0) <= th]
    return max(ok, default=0)


@lru_cache(maxsize=None)
def _icons() -> dict:
    # one listing at start, not a stat per structure per poll: 190 stats on /mnt/c were 2.4 s of every village poll (2026-11-11)
    return {p.name: int(p.stat().st_mtime) for p in ICONS.glob("i-*.png")}


def icon_file(name: str) -> str | None:
    """`name?v=<mtime>`, or None when the icon is missing. The matching ?v= is what app.py serves as
    immutable, so a page open stops revalidating ~130 icons one round trip each."""
    v = _icons().get(name)
    return None if v is None else f"{name}?v={v}"


def icon(data_id: int, level: int | None = None) -> str | None:
    """Mark 2026-11-11-045043: buildings and traps show their own level's art (`i-<id>-<level>.png`, package
    images/home/<cat>/<id>/normal/level-N.png, unaltered); a supercharge tier keeps its base level's art."""
    d = _index().get(int(data_id))
    if not d:
        return None
    if level is not None:
        lv = min(level, d.get("sc_base") or level)
        f = icon_file(f"i-{d['id']}-{lv}.png")
        if f:
            return f
    return icon_file(f"i-{d['id']}.png")


def warm() -> None:
    """Load the package and icon list in the background at Hub start: the cold rglob over /mnt/c is ~3.5 s,
    which the first /clash/ open after a restart otherwise pays. Called from app.py's serving block only."""
    import threading
    threading.Thread(target=lambda: (_index(), _icons(), version()), daemon=True, name="clash-gamedata-warm").start()


def version() -> str:
    return _version(str(root()))


@lru_cache(maxsize=None)
def _version(root: str) -> str:
    return (Path(root) / "VERSION").read_text().strip()


# a level's lock on another building's level (mark 2026-11-16-022122 #1 round 2), besides townHallRequired
_GATES = {"laboratoryRequired": "laboratory", "heroHallLevelRequired": "hero-hall",
          "petHouseLevelRequired": "pet-house", "blacksmithLevelRequired": "blacksmith"}


def requires(data_id: int, level: int) -> tuple[int, int] | None:
    """(building dataId, level) that `level` of this item waits on, or None."""
    d = _index().get(int(data_id)) or {}
    lv = next((lvl for lvl in d.get("levels", []) if lvl["level"] == level), {})
    for k, b in _GATES.items():
        if lv.get(k):
            return _slug(b)["dataId"], lv[k]
    return None


def unlock_th(data_id: int, level: int) -> int | None:
    """Lowest Town Hall whose cap reaches `level`, or None when no Town Hall does."""
    return _unlock_th(int(data_id), level, cache_key())


@lru_cache(maxsize=16384)  # ~4k (id, level) pairs per key; old keys age out as the overlay stamp moves daily
def _unlock_th(data_id: int, level: int, key: str) -> int | None:
    if _index()[int(data_id)]["category"] == "town-hall":  # hall levels carry no TH: hall N is built at hall N - 1
        return level - 1 if any(lvl["level"] == level for lvl in _index()[int(data_id)].get("levels", [])) else None
    return next((t for t in range(1, 31) if max_level(data_id, t) >= level), None)


_BUILDING_CATS = {"defense", "army", "trap", "resource", "other", "guardian", "research"}
_UNIT_CATS = {"troop", "spell", "siege-machine", "pet", "hero"}
_SKIPPED = {"builders-hut", "bobs-hut", "helper-hut", "crafting-station"}


def expected(copies: dict, th: int, cap: int) -> list[dict]:
    """Virtual copies a village at Town Hall `th` should have but does not store (nothing is written).
    `copies`: data_id -> {level: cnt}. Building copies come at level 0, each with the lowest hall that allows it,
    only when that hall is <= cap; units and Crafting Station modules at level 1. Merges and geared copies come
    out of their base building's count. ponytail: walls and the crafted-defense shells keep today's handling."""
    ix = _index()
    def own(i):
        return sum((copies.get(i) or {}).values())
    def gear(i):
        return sum(sum(v.values()) for k, v in copies.items() if k == GEARED + i) if GEARED + i in copies else 0
    used: dict[int, int] = {}
    for slug, parts in MERGES.items():
        try:
            m = _slug(slug)["dataId"]
        except StopIteration:
            continue
        for base, _lvl, n in parts:
            used[_slug(base)["dataId"]] = used.get(_slug(base)["dataId"], 0) + n * own(m)
    out = []
    for d in ix.values():
        i, cat = d.get("dataId"), d.get("category")
        if i is None or i >= GEARED:
            continue
        if cat in _BUILDING_CATS and d["id"] not in _SKIPPED and d.get("availablePerTownHall"):
            have = own(i) + gear(i) + used.get(i, 0)
            want = count_for_th(i, cap)
            for k in range(have + 1, want + 1):
                hall = next(t for t in range(1, cap + 1) if count_for_th(i, t) >= k)
                rec = next((r for r in out if r["data_id"] == i and r["hall"] == hall), None)
                if rec:
                    rec["cnt"] += 1
                else:
                    out.append({"data_id": i, "level": 0, "cnt": 1, "hall": hall, "kind": "building"})
        elif cat in _UNIT_CATS and not own(i) and max_level(i, cap) >= 1:
            out.append({"data_id": i, "level": 1, "cnt": 1, "hall": unlock_th(i, 1), "kind": "unit"})
        elif cat == "hero-equipment" and not own(i) and own(_slug(d["hero"])["dataId"]) and max_level(i, cap) >= 1:
            out.append({"data_id": i, "level": 1, "cnt": 1, "hall": unlock_th(i, 1), "kind": "unit"})
        elif cat == "crafted-module" and d.get("current", True) and not own(i) and count_for_th(cs := _slug("crafting-station")["dataId"], cap) >= 1:
            # the station's own first hall (19 in build 0f8af5eb, not CRAFTED_TH): hall rule 1 asks for it from there
            hall = next(t for t in range(1, cap + 1) if count_for_th(cs, t) >= 1)
            out.append({"data_id": i, "level": 1, "cnt": 1, "hall": hall, "kind": "module"})
    return out
