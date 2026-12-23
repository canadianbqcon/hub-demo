"""ZapQuake data for one village: every target's HP by level and every damage source's numbers, from Hub gamedata,
with the village's own levels as `his`. The math (modifiers, the repeated-Earthquake rule, plans and grouping) runs in
the browser in zq-engine.js, ported from https://clashify.app/zapquake. Shape matches the Workbench preview's window.ZD."""

from __future__ import annotations

import json
from functools import lru_cache

from . import gamedata as g

RULES_CITE = "https://clashify.app/zapquake"
# Stat key per equipment piece, and whether it only hits buildings (Clashify target_types: Spiky Ball, Seeking Shield).
EQUIPMENT = {"spiky-ball": ("projectileDamagePerTarget", True), "giant-arrow": ("projectileDamage", False),
             "seeking-shield": ("projectileDamage", True), "fireball": ("projectileDamage", False),
             "flame-blower": ("abilityDamage", False), "rocket-backpack": ("abilityDamage", False)}
SKIP_DEFENSES = ("builders-hut", "crafting-station")


# Read once per game-data folder (a new generation is a new folder), never per request; callers only read the result.
@lru_cache(maxsize=64)
def _read(root, rel):
    return json.loads((root / "home" / rel).read_text())


@lru_cache(maxsize=16)
def _read_all(root, folder):
    return tuple(json.loads(p.read_text()) for p in sorted((root / "home" / folder).glob("*.json")))


def _load(rel):
    return _read(g.root(), rel)


def _each(folder):
    return _read_all(g.root(), folder)


def _target(d, kind, group, lv):
    # ponytail: a level with no hit points yet (a game-file level whose stats the files lack) is left off the top
    rows = [(bool(L.get("supercharge")), L["hitpoints"], L.get("townHallRequired") or (g.unlock_th(d["dataId"], L["level"]) if group == "hero" else None))
            for L in d["levels"] if "hitpoints" in L]  # hero levels name no hall; the Hero Hall's caps say which
    top = sum(1 for sc, _, _ in rows if not sc)
    return dict(id=d["dataId"], n=d["name"], kind=kind, group=group, top=top, rows=[[hp, th] for _, hp, th in rows],
                his=lv.get(d["dataId"]), ic=g.icon(d["dataId"], top if kind == "building" else 1))


def targets(lv: dict) -> list[dict]:
    out = [_target(d, "building", "defense", lv) for d in _each("defenses")
           if d["id"] not in SKIP_DEFENSES and any("hitpoints" in L for L in d["levels"])]
    # Crafted defenses: this season's only (isCurrent); HP is the Hitpoints module, his level sits under that module's dataId.
    for d in _each("crafted-defenses"):
        if not d.get("isCurrent"):
            continue
        m = next(x for x in d["modules"] if x["name"] == "Hitpoints")
        out.append(dict(id=d["dataId"], n=d["name"], kind="building", group="crafted", top=len(m["upgrades"]),
                        rows=[[u["stat"], None] for u in m["upgrades"]], his=lv.get(m["dataId"]), ic=g.icon(d["dataId"], 1)))
    out.append(_target(_load("town-hall/town-hall.json"), "building", "core", lv))
    out.append(_target(_load("resource-buildings/clan-castle.json"), "building", "core", lv))
    out += [_target(d, "troop", "hero", lv) for d in _each("heroes")]
    out += [_target(d, "troop", "guardian", lv) for d in _each("guardians")]
    return out


def sources(lv: dict) -> list[dict]:
    cite = "Hub gamedata " + g.version()
    ls, eq = _load("spells/lightning-spell.json"), _load("spells/earthquake-spell.json")
    zap = [L["damage"] for L in ls["levels"] if "damage" in L]
    out = [dict(id=ls["dataId"], n="Lightning", type="spell", pct=False, b=zap, t=zap),
           dict(id=eq["dataId"], n="Earthquake", type="spell", pct=True,
                b=[L["buildingDamagePercent"] for L in eq["levels"]], t=[L.get("troopDamagePercent", 0) for L in eq["levels"]])]
    for k, (stat, buildings_only) in EQUIPMENT.items():
        d = _load(f"hero-equipment/{k}.json")
        dmg = [L["stats"][stat] for L in d["levels"]]
        out.append(dict(id=d["dataId"], n=d["name"], type="equipment", pct=False, epic=d["rarity"] == "Epic",
                        b=dmg, t=[0] * len(dmg) if buildings_only else dmg))
    for s in out:
        s.update(his=lv.get(s["id"]), ic=g.icon(s["id"], 1), cite=cite)
    return out


def data(c, tag: str) -> dict | None:
    """window.ZD for this village, or None for an unknown tag."""
    acct = c.execute("SELECT name, th_level FROM account WHERE tag=?", (tag,)).fetchone()
    if acct is None:
        return None
    lv = dict(c.execute("SELECT data_id, MAX(level) FROM structure WHERE tag=? GROUP BY data_id", (tag,)).fetchall())
    return dict(village=acct[0], th=acct[1], version=g.version(), rules_cite=RULES_CITE,
                sources=sources(lv), targets=targets(lv))
