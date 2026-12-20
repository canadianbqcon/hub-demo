"""Game data from Supercell's asset CDN (the game's own logic/*.csv), for the days between a game update and npm
`clash-of-clans-data` catching up (2026-11-16: TH19 shipped, package still 0.19.1; his send-back "the information
exists, find it, and make it plannable").

`build` starts from the live generation's JSON, rewrites every level's cost, resource, time and requirement from
the game files, adds the levels and the new home-village entities the package lacks, rebuilds Town Hall counts and
Hero Hall caps, and `install` activates it through `updates` (same validate, diff and generation switch). The
version is `<package version>+cdn.<fingerprint[:8]>`: semver build metadata ranks equal to the package version, so
the npm tracker replaces it the day a newer package ships (updates._STABLE accepts the `+...` suffix; without it
an unparsed installed version reads as 0.0.0 and the tracker would reinstall 0.19.1 over it).

The fingerprint names one game build; https://github.com/NotAmti/Clash-of-Clans-Datamine reports carry it.
Files are b"Sig:" + 64 signature bytes, then LZMA-alone with a 4-byte size (padded to 8 here).

Also covered: the Squads (characters whose first row has ProductionBuilding "Squad Barracks"; the package has none,
so they are added as troops) and hero equipment (`character_items`: ore costs and Blacksmith level, delta-applied to
the package's equipment, plus equipment the package lacks)."""

from __future__ import annotations

import csv
import io
import json
import lzma
import re
import shutil
import urllib.error
import urllib.request
from pathlib import Path

from . import gamedata, updates

CDN = "https://game-assets.clashofclans.com/{fp}/logic/{name}.csv"
TABLES = ("buildings", "characters", "spells", "heroes", "pets", "traps", "townhall_levels", "upgrade_data", "guardians",
          "character_items")
RES = {"DarkElixir": "Dark Elixir", "Gold": "Gold", "Elixir": "Elixir", "Gems": "Gems"}
# id prefix of tables with no GlobalID column: the entity's row order is its id (verified: heroes, pets match)
PREFIX = {"heroes": 28, "pets": 73, "guardians": 107}
# entities the package lacks, added from the game files: id -> (folder, slug, category)
NEW = {1000105: ("army-buildings", "guardian-shrine", "army"),
       1000106: ("army-buildings", "squad-barracks", "army"),
       1000107: ("defenses", "spiky-tower", "defense"),
       1000108: ("defenses", "firecracker-tower", "defense")}
NAMES = {1000105: "Guardian Shrine"}  # the game file calls it "Guardian Building"
SQUAD = "Squad Barracks"
EQUIP_ID = 90_000_000  # an equipment's id is this plus its entity index in character_items (true for 58 of 63; see build)
ORES = {"CommonOre": "upgradeShinyOre", "RareOre": "upgradeGlowingOre", "EpicOre": "upgradeStarryOre"}
# the game build each npm package was cut from (its report header in the datamine repo); a package missing here
# stops the daily watch with an error naming it, since a delta against the wrong base drops or repeats changes
BASE = {"0.19.1": "443f20eb3aa749c454b1da26259eac44f145a40b"}
REPORTS = "https://api.github.com/repos/NotAmti/Clash-of-Clans-Datamine/contents/reports"
_REPORT = re.compile(r"^\d{4}-\d{2}-\d{2}_[0-9a-f]{12}\.md$")
_FP = re.compile(r"\*\*Fingerprint:\*\*\s*`([0-9a-f]{40})`")


KEEP_SECTIONS = ("Troops", "Heroes", "Pets", "Spells", "Equipment", "Buildings", "Traps", "Equipment & Hero Abilities")
# price and gate fields the group already shows, plus the game's internal bookkeeping; any other field is kept
SKIP_FIELDS = frozenset((
    "BuildCost", "BuildResource", "UpgradeCost", "UpgradeResource", "UpgradeCosts", "UpgradeResources",
    "TownHallLevel", "LaboratoryLevel", "RequiredTownHallLevel", "RequiredHeroTavernLevel", "RequiredBlacksmithLevel",
    "BarrackLevel", "UnlockByTH", "StrengthWeight", "StrengthMaxSquadTypes", "GlobalID", "SeedA", "SeedB",
    "CardNumber", "HintPriority", "MaxRankedPrestige", "RankedPrestigeCap", "AllowFirstWarSizeOnly"))
_SKIP_PREFIX = ("BuildTime", "UpgradeTime")  # BuildTimeH, UpgradeTimeD, ...
_MARKERS = ("📊 Changed", "⬆️ New levels", "🆕 New units", "🔧 Bulk changes", "🎨 Visual only", "🗑️ Removed")
_SECTION = re.compile(r"^## \S+ (.+?) _\(\d+ new, (\d+) changed, \d+ visual, \d+ bulk\)_$")
_HEADER = "| Unit | Levels | Field | Old → New |"


def _cells(line: str) -> list[str]:
    return [c.strip() for c in line.strip().strip("|").split("|")]


def parse_report(text: str) -> list[dict]:
    """Every Changed row of a datamine report, unfiltered: {section, unit, levels, field, old, new}. A state
    machine over the lines; a layout it does not know raises ValueError naming the line, so a format change
    fails loudly instead of yielding an empty list. Row counts are never compared with the summary."""
    rows, section, block, header, summary, sections = [], None, None, False, 0, 0
    for n, line in enumerate(text.splitlines(), 1):
        if line.startswith("## "):
            m = _SECTION.match(line)
            if not m:
                raise ValueError(f"line {n}: section heading has no counts: {line[:80]}")
            section, block, header, sections = m.group(1), None, False, sections + 1
        elif section is None:
            if line.startswith("| ") and line[2:3].isdigit():  # the summary row under the title
                try:
                    summary = int(_cells(line)[1])
                except (IndexError, ValueError):
                    raise ValueError(f"line {n}: summary row does not parse: {line[:80]}") from None
        elif line.startswith("**"):
            body = line[2:].split("**")[0]
            if body not in _MARKERS:
                raise ValueError(f"line {n}: unknown sub-block marker: {line[:80]}")
            block, header = body, False
        elif block == "📊 Changed" and line.startswith("|"):
            if not header:
                if line.strip() != _HEADER:
                    raise ValueError(f"line {n}: Changed table header is not the four columns: {line[:80]}")
                header = True
            elif not line.startswith("|---"):
                c = _cells(line)
                if len(c) != 4 or " → " not in c[3]:
                    raise ValueError(f"line {n}: Changed row is not four cells with ' → ': {line[:80]}")
                old, new = (None if v.strip() == "(none)" else v.strip() for v in
                            (x.rstrip("🔺🔻⬆⬇️ ") for x in c[3].split(" → ", 1)))  # 12-11 report switched to ⬆️ / ⬇️
                rows.append({"section": section, "unit": c[0], "levels": c[1], "field": c[2], "old": old, "new": new})
    if summary and not sections:
        raise ValueError(f"line 1: summary counts {summary} balance changes but the report has no section headings")
    return rows


def keep(rows: list[dict]) -> list[dict]:
    """Home-village stat rows worth listing: kept sections, no price or bookkeeping fields, no Builder Base."""
    return [dict(r, unit=re.sub(r"\s*\([^()]*\)$", "", r["unit"])) for r in rows
            if r["section"] in KEEP_SECTIONS and r["field"] not in SKIP_FIELDS and not r["field"].startswith(_SKIP_PREFIX) and "(Builder Base)" not in r["unit"]]


def decode(raw: bytes) -> str:
    if raw[:4] == b"Sig:":
        raw = raw[68:]
    return lzma.LZMADecompressor(lzma.FORMAT_ALONE).decompress(raw[:9] + b"\0" * 4 + raw[9:]).decode("utf-8")


def table(text: str) -> list[dict]:
    """[{name, rows}] in file order. A blank cell repeats the row above (the files write a value once)."""
    r = list(csv.reader(io.StringIO(text)))
    head, out, prev = r[0], [], {}
    for row in r[2:]:
        if not any(row):  # a blank line is no row (it would reset the carry-down)
            continue
        if row[0]:
            out.append({"name": row[0], "rows": []})
            prev = {}
        if not out:
            continue
        row = row + [""] * (len(head) - len(row))  # trimmed trailing cells carry down like blank ones
        d = {k: (v if v != "" else prev.get(k, "")) for k, v in zip(head, row, strict=False)}
        out[-1]["rows"].append(d)
        prev = d
    return out


def _slug(name: str) -> str:
    return "-".join(name.lower().split())


def _unused(name: str) -> bool:
    """A blank or placeholder ("unused_item_3") game row: never made into an entity."""
    return not name or name.lower().startswith("unused")


def _int(v) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


def _time(row: dict, pre: str) -> dict:
    s = sum(_int(row.get(pre + u)) * m for u, m in (("D", 86400), ("H", 3600), ("M", 60), ("S", 1),
                                                    ("Days", 86400), ("Hours", 3600), ("Minutes", 60), ("Seconds", 1)))
    return {"days": s // 86400, "hours": s % 86400 // 3600, "minutes": s % 3600 // 60, "seconds": s % 60}


def _by_id(tables: dict) -> dict[int, tuple[str, dict]]:
    """id -> (table name, entity). GlobalID column where the table has one (row order does NOT match ids there)."""
    out: dict[int, tuple[str, dict]] = {}
    for t in ("buildings", "characters", "spells", "traps"):
        for e in tables[t]:
            gid = _int(e["rows"][0].get("GlobalID"))
            if gid:
                out[gid] = (t, e)
    for t, p in PREFIX.items():
        for i, e in enumerate(tables[t]):
            out[p * 1_000_000 + i] = (t, e)
    return out


def _th_of(tables: dict, name: str) -> dict:
    """A building's level -> the Town Hall it needs (Laboratory, Pet House)."""
    e = next(e for e in tables["buildings"] if e["name"] == name)
    return {_int(r["BuildingLevel"]): _int(r["TownHallLevel"]) for r in e["rows"]}


def levels(t: str, e: dict, tables: dict) -> dict:
    """level -> {cost, res, time, th, lab, hh, hp, dmg}; cost and time are the price of reaching that level."""
    rows, out = e["rows"], {}
    if t in ("buildings", "traps"):
        lk = "BuildingLevel" if t == "buildings" else "Level"
        for r in rows:
            if _int(r.get(lk)):
                out[_int(r[lk])] = {"cost": _int(r["BuildCost"]), "res": RES.get(r["BuildResource"]),
                                    "time": _time(r, "BuildTime"), "th": _int(r["TownHallLevel"]) or None,
                                    "hp": _int(r.get("Hitpoints")), "dmg": _int(r.get("Damage"))}
        return out
    if t == "guardians":  # levels live in upgrade_data under the guardian's UpgradeData name; level L = UpgradeLevel L-1
        up = next(u for u in tables["upgrade_data"] if u["name"] == rows[0]["UpgradeData"])["rows"]
        out[1] = {"cost": 0, "res": "Elixir", "time": _time({}, ""), "th": _int(up[0].get("RequiredTownHallLevel"))}
        for u in up:
            out[_int(u["UpgradeLevel"]) + 1] = {"cost": _int(u["UpgradeCost"]), "res": RES.get(u["UpgradeResource"]),
                                                "time": _time(u, "UpgradeTime"), "th": _int(u.get("RequiredTownHallLevel"))}
        # Hit points sit on the character a guardian row names (CharacterDatas, row CharacterLevels): all 15
        # package levels matched, 2026-11-17.
        ch = {c["name"]: c["rows"] for c in tables["characters"]}
        for k, r in enumerate(rows, 1):
            c = ch.get(r.get("CharacterDatas") or "") or []
            n = _int(r.get("CharacterLevels"))
            if k in out and 0 < n <= len(c):
                out[k]["hp"] = _int(c[n - 1].get("Hitpoints"))
        return out
    req = _th_of(tables, "Pet House" if t == "pets" else "Laboratory")
    squad = t == "characters" and rows[0].get("ProductionBuilding") == SQUAD
    for k, r in enumerate(rows, 1):
        lab = _int(r.get("LaboratoryLevel"))
        if t in ("characters", "spells", "pets") and k > 1 and lab not in req:
            break  # a row past the top Laboratory is not reachable yet
        p = rows[k - 2] if k > 1 else None  # row k's UpgradeCost/Time is the price of level k+1 (Archer verified)
        out[k] = {"cost": _int(p["UpgradeCost"]) if p else 0, "res": RES.get((p or r)["UpgradeResource"]),
                  "time": _time(p or {}, "UpgradeTime"), "th": req.get(lab), "lab": lab,
                  "hh": _int(r.get("RequiredHeroTavernLevel")) or None,
                  "hp": _int(r.get("Hitpoints")), "dmg": _int(r.get("Damage"))}
    if squad and out:  # level 1 is gated by the Squad Barracks level, not the Laboratory
        out[1]["th"], out[1]["lab"] = _th_of(tables, SQUAD).get(_int(rows[0].get("BarrackLevel"))), 0
        out[1]["sb"] = _int(rows[0].get("BarrackLevel"))
    if t == "heroes":  # a hero level exists only once some Hero Hall level unlocks it
        hh = {_int(r["BuildingLevel"]) for r in next(x for x in tables["buildings"] if x["name"] == "Hero Hall")["rows"]}
        out = {k: v for k, v in out.items() if v["hh"] in hh}
    return out


_KEYS = {"build": ("buildCost", "buildCostResource", "buildTime"), "upgrade": ("upgradeCost", "upgradeCostResource", "upgradeTime"),
         "research": ("researchCost", "researchCostResource", "researchTime")}
_REQ = {"troops": "laboratoryRequired", "spells": "laboratoryRequired", "siege-machines": "laboratoryRequired",
        "pets": "petHouseLevelRequired"}


def _apply(d: dict, folder: str, lv: dict, base: dict) -> int:
    """Rewrite d's level line from lv; returns levels added. A level the package already has takes only the
    fields the game changed since the base build (`base`, same shape as lv): the package and the files disagree
    on some conventions (low-level Town Hall gates, troop unlocks, Hero Hall 1), and those were right before.
    Supercharge tiers stay unless the game added normal levels past them (the game drops the charges then:
    his TH19 export, 2026-11-16)."""
    ck, rk, tk = _KEYS[updates.COSTED[folder]]
    old = d.get("levels") or []
    charged = [lvl for lvl in old if lvl.get("supercharge")]
    normal = {lvl["level"]: lvl for lvl in old if not lvl.get("supercharge")}
    top = max(normal, default=0)
    has_th = any("townHallRequired" in lvl for lvl in old) or folder not in ("heroes", "town-hall")
    # Hit points and damage only where the package's own levels carry that field: the CSV columns match it at
    # 1539 of 1565 shared levels (the rest are this update's balance changes, Hero Hall, guardians), 2026-11-17.
    def has(k):
        return k if any(k in lvl for lvl in normal.values()) else None
    keys = {"cost": ck, "res": rk, "time": tk, "lab": _REQ.get(folder), "hh": "heroHallLevelRequired",
            "sb": "squadBarracksLevelRequired", "th": "townHallRequired" if has_th else None, "hp": has("hitpoints"), "dmg": has("damage")}
    added = 0
    for n, v in sorted(lv.items()):
        lvl, b = normal.get(n), base.get(n) or {}
        if lvl is None:
            lvl, b = normal.setdefault(n, {"level": n}), {}
            added += 1
        for f, k in keys.items():
            val = v.get(f)
            if not k or (f in ("lab", "hh", "sb", "th", "hp", "dmg") and not val) or (b and b.get(f) == val):
                continue
            lvl[k] = val if f != "res" else (val or lvl.get(k) or "Elixir")
    keep = charged if max(normal, default=0) <= top else []
    d["levels"] = sorted(normal.values(), key=lambda lvl: lvl["level"]) + keep
    return added


def _equip(tables: dict) -> dict:
    """id -> entity of character_items; a missing table (an older build) is empty."""
    return {EQUIP_ID + i: e for i, e in enumerate(tables.get("character_items") or [])}


def equip_levels(e: dict) -> dict:
    """level -> {upgradeShinyOre, upgradeGlowingOre, upgradeStarryOre, blacksmithLevelRequired}. Row k's ore cost
    is the price of level k+1, so level n takes its cost from row n-1 (level 1 is free)."""
    out = {}
    for k, r in enumerate(e["rows"], 1):
        p = e["rows"][k - 2] if k > 1 else {}
        cost = {v: 0 for v in ORES.values()}
        names = [x.strip() for x in (p.get("UpgradeResources") or "").split(";") if x.strip()]
        for n, c in zip(names, (p.get("UpgradeCosts") or "").split(";"), strict=False):
            if n in ORES:
                cost[ORES[n]] = _int(c)
        out[k] = {**cost, "blacksmithLevelRequired": _int(r.get("RequiredBlacksmithLevel")) or 1}
    return out


def _apply_equip(d: dict, lv: dict, base: dict) -> int:
    """Same delta rule as _apply: a level the package has takes only fields the game changed since `base`."""
    by = {lvl["level"]: lvl for lvl in d.get("levels") or []}
    added = 0
    for n, v in sorted(lv.items()):
        lvl, b = by.get(n), base.get(n) or {}
        if lvl is None:
            lvl, b = by.setdefault(n, {"level": n}), {}
            added += 1
        for k, val in v.items():
            if b.get(k) != val:
                lvl[k] = val
    d["levels"] = sorted(by.values(), key=lambda lvl: lvl["level"])
    return added


def _counts(tables: dict, csv_name: str):
    th = tables["townhall_levels"]
    if not th or csv_name not in th[0]["rows"][0]:
        return None
    return [{"townHallLevel": _int(e["name"]), "count": _int(e["rows"][0][csv_name])}
            for e in th if _int(e["name"]) and _int(e["rows"][0][csv_name])]


def _hero_caps(d: dict, heroes: dict) -> None:
    """Hero Hall level -> each hero's cap, from the heroes' own Hero Hall requirement. Same delta rule as _apply:
    a cap is written only where the game changed it since the base build, merged into the package's caps, so a
    hero the files do not cover keeps its cap. A Hall level with no caps yet (new) takes every covered hero's cap.
    heroes: camelCase id -> (levels, base levels)."""
    def cap(lv, hall):
        return max((n for n, v in lv.items() if v["hh"] and v["hh"] <= hall), default=0)
    for lvl in d["levels"]:
        new = "heroLevelCaps" not in lvl
        for k, (lv, bl) in heroes.items():
            if (c := cap(lv, lvl["level"])) and (new or c != cap(bl, lvl["level"])):
                lvl.setdefault("heroLevelCaps", {})[k] = c


def _save(p: Path, d: dict) -> None:
    p.write_text(json.dumps(d, indent=1), encoding="utf-8")


def _write_new(p: Path, d: dict, stat: dict) -> None:
    """A new entity's file. A package file already at that slug is another entity (the caller skipped its own
    dataId): it is never overwritten."""
    if p.exists():
        stat["collisions"] += 1
        return
    p.parent.mkdir(exist_ok=True)
    _save(p, d)
    stat["new"] += 1


def build(home: Path, tables: dict, base: dict) -> dict:
    """Patch every entity under home in place with what changed from game build `base` to `tables`; add NEW.
    Returns counts."""
    ids, bids = _by_id(tables), _by_id(base)
    stat = {"entities": 0, "levels_added": 0, "new": 0, "equipment_skipped": 0, "collisions": 0}
    heroes, hero_hall = {}, None
    present = set()  # dataId of every file in any folder, read once: NEW, equipment and squads skip what is there
    for f in sorted(home.glob("*/*.json")):
        folder = f.parent.name
        d = json.loads(f.read_text(encoding="utf-8"))
        present.add(d.get("dataId") if isinstance(d, dict) else None)
        if not isinstance(d, dict) or folder not in updates.COSTED or d.get("dataId") not in ids:
            continue
        t, e = ids[d["dataId"]]
        lv = levels(t, e, tables)
        if not lv:
            continue
        bl = levels(*bids[d["dataId"]], base) if d["dataId"] in bids else {}
        stat["levels_added"] += _apply(d, folder, lv, bl)
        stat["entities"] += 1
        if t == "buildings" and (c := _counts(tables, e["name"])) and c != _counts(base, e["name"]):
            d["availablePerTownHall"] = c
        if folder == "heroes":
            heroes[gamedata._camel(d["id"])] = (lv, bl)
        if d.get("id") == "hero-hall":
            hero_hall = (f, d)
        _save(f, d)
    eq, beq = _equip(tables), _equip(base)
    for f in sorted((home / "hero-equipment").glob("*.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        if isinstance(d, dict) and d.get("dataId") in eq:
            if _slug(eq[d["dataId"]]["name"]) != _slug(d.get("name", "")):
                # the id is the row index only mostly (the package has Electro Fangs and Monolith Arrow swapped
                # against it, three items renamed): a name clash is left alone, never written with another item's costs
                stat["equipment_skipped"] += 1
                continue
            bl = equip_levels(beq[d["dataId"]]) if d["dataId"] in beq else {}
            stat["levels_added"] += _apply_equip(d, equip_levels(eq[d["dataId"]]), bl)
            stat["entities"] += 1
            _save(f, d)
    for gid, e in eq.items():
        r = e["rows"][0]
        if gid in present or _unused(e["name"]) or (r.get("Deprecated") or "").upper() == "TRUE":
            continue
        slug = _slug(e["name"])
        d = {"id": slug, "dataId": gid, "name": e["name"], "base": "home", "category": "hero-equipment",
             "hero": _slug((r.get("AllowedCharacters") or "").split(";")[0]), "rarity": (r.get("Rarity") or "").title(),
             "provisional": "cdn", "levels": []}
        _apply_equip(d, equip_levels(e), {})
        _write_new(home / "hero-equipment" / f"{slug}.json", d, stat)
    if hero_hall:
        f, d = hero_hall
        _hero_caps(d, heroes)
        _save(f, d)
    for gid, (folder, slug, cat) in NEW.items():
        if gid not in ids or gid in present:
            continue
        t, e = ids[gid]
        d = {"id": slug, "dataId": gid, "name": NAMES.get(gid, e["name"]), "base": "home", "category": cat,
             "provisional": "cdn", "levels": []}
        _apply(d, folder, levels(t, e, tables), {})
        d["availablePerTownHall"] = _counts(tables, e["name"]) or \
            [{"townHallLevel": min(lvl.get("townHallRequired") or 19 for lvl in d["levels"]), "count": 1}]
        _write_new(home / folder / f"{slug}.json", d, stat)
    for gid, (t, e) in ids.items():
        if t != "characters" or e["rows"][0].get("ProductionBuilding") != SQUAD or gid in present or _unused(e["name"]):
            continue
        slug = _slug(e["name"])
        d = {"id": slug, "dataId": gid, "name": e["name"], "base": "home", "category": "troop",
             "provisional": "cdn", "levels": []}
        _apply(d, "troops", levels(t, e, tables), {})
        _write_new(home / "troops" / f"{slug}.json", d, stat)
    return stat


EMPTY = '"Name"\n"String"\n'


LATER = {"character_items", "guardians", "upgrade_data"}  # tables older builds lack; any other 404 is a bad fingerprint


def fetch(fp: str, get) -> dict:
    """Every table of one build; a LATER table the build does not have (HTTP 404) is empty."""
    out = {}
    for n in TABLES:
        try:
            out[n] = table(decode(get(CDN.format(fp=fp, name=n))))
        except urllib.error.HTTPError as e:
            if e.code != 404 or n not in LATER:
                raise
            out[n] = table(EMPTY)
    return out


def install(fp: str, base_fp: str, now: str, get) -> tuple[str, dict]:
    """Stage the newest package generation (never a live cdn one: the delta is from the package's base build),
    patch it with what changed from game build base_fp (the one the package was cut from) to fp, validate, diff,
    activate. Caller holds updates.lock()."""
    live, pkg = gamedata.root(), updates.package_root()
    version = f"{updates._ver(pkg).split('+')[0]}+cdn.{fp[:8]}"
    if live.name == f"{gamedata.GAMEDATA.name}.{version}":  # before two full downloads
        raise updates.Rejected(f"{version} is already the live generation")
    tables, base = fetch(fp, get), fetch(base_fp, get)
    stage = gamedata.GAMEDATA.parent / f"{gamedata.GAMEDATA.name}.staging"
    shutil.rmtree(stage, ignore_errors=True)
    shutil.copytree(pkg, stage)
    try:
        stat = build(stage / "home", tables, base)
        (stage / "VERSION").write_text(f"{version} cdn-{fp}\n")
        updates.validate(stage / "home", updates._stored_ids())
        rows = updates.diff(live, stage)
        for r in rows:
            r["source"] = "cdn"
    except Exception as e:
        shutil.rmtree(stage, ignore_errors=True)
        if isinstance(e, updates.Rejected):  # on the Patch tab like a refused npm package
            updates._record_rejection(version, str(e), now)
        raise
    updates.activate(stage, version, now, rows)
    return version, {**stat, "changes": len(rows)}


def http_get(url: str) -> bytes:
    """Game table GET: no size cap (a whole table), 60 s timeout."""
    return urllib.request.urlopen(url, timeout=60).read()


RAW = "https://raw.githubusercontent.com/NotAmti/Clash-of-Clans-Datamine/main/reports/"


def newest_build(get_bytes) -> tuple[str, str, str, str | None]:
    """(fingerprint, report name, report text, fp12 of the report listed just before it) for the newest datamine
    report (file names start with their date, so the name sorts by age). Raises ValueError when the listing or the
    report no longer reads as expected, so a format change fails loudly."""
    names = sorted(f["name"] for f in json.loads(get_bytes(REPORTS)) if _REPORT.match(f.get("name", "")))
    if not names:
        raise ValueError("datamine repo lists no reports")
    text = get_bytes(RAW + names[-1]).decode("utf-8", "replace")
    m = _FP.search(text)
    if not m or not m.group(1).startswith(names[-1][11:23]):
        raise ValueError(f"report {names[-1]} has no fingerprint matching its name")
    return m.group(1), names[-1], text, names[-2][11:23] if len(names) > 1 else None


def store_report(fp: str, name: str, prev: str | None, text: str, now: str) -> int:
    """Parse the report and save its kept rows (replacing any earlier copy of the build's); returns rows kept.
    Parse and both writes share one transaction: a failure leaves no build_report row, so the next watch retries."""
    rows = keep(parse_report(text))
    from . import db
    with db.conn() as c:
        c.execute("DELETE FROM build_report WHERE fp = ?", (fp,))  # build_change rows go with it (foreign_keys is ON)
        c.execute("INSERT INTO build_report (fp, name, prev, read_at, kept) VALUES (?, ?, ?, ?, ?)", (fp, name, prev, now, len(rows)))
        c.executemany("INSERT INTO build_change (fp, pos, section, unit, levels, field, old, new) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                      [(fp, n, r["section"], r["unit"], r["levels"], r["field"], r["old"], r["new"]) for n, r in enumerate(rows)])
    return len(rows)


def _store(res: dict, fp: str, name: str, prev, text: str, now: str) -> dict:
    try:
        res["report"] = store_report(fp, name, prev, text, now)
    except Exception as e:  # the build stays live; the next watch retries while no build_report row exists
        res["report_error"] = str(e)
    return res


def watch(now: str, get_bytes, get_cdn) -> dict:
    """Daily: install the newest game build when it is not live yet, and keep its report. status current, activated,
    rejected or error; report (rows kept) or report_error when a report was stored or failed to store.
    get_bytes reads GitHub (small bodies), get_cdn the game tables (no size cap)."""
    try:
        fp, name, text, prev = newest_build(get_bytes)
    except Exception as e:
        return {"status": "error", "reason": f"datamine read: {e}"}
    with updates.lock():
        gamedata.reload()
        live = gamedata.version().split()
        pkg = updates._ver(updates.package_root()).split("+")[0]
        if f"cdn-{fp}" in live:  # live already; a report that never stored (an earlier parse failure) is retried
            res = {"status": "current", "build": fp[:8]}
            from . import db
            with db.conn() as c:
                stored = c.execute("SELECT 1 FROM build_report WHERE fp = ?", (fp,)).fetchone()
            return res if stored else _store(res, fp, name, prev, text, now)
        if BASE.get(pkg) == fp:  # the package itself is this build
            return {"status": "current", "build": fp[:8]}
        if pkg not in BASE:
            return {"status": "error", "build": fp[:8],
                    "reason": f"no base build known for package {pkg}: add its fingerprint to cdn.BASE"}
        try:
            version, stat = install(fp, BASE[pkg], now, get_cdn)
        except updates.Rejected as e:
            return {"status": "rejected", "build": fp[:8], "reason": str(e)}
        except Exception as e:  # a fetch or parse failure: live data is untouched
            return {"status": "error", "build": fp[:8], "reason": str(e)}
    return _store({"status": "activated", "version": version, **stat}, fp, name, prev, text, now)
