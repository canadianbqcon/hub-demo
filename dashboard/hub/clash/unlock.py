"""The game's unlock order for lab troops, siege machines, spells, heroes and pets.

Each army building's levels name what they unlock; the rank is the building's place in
the game's list, then that building's level. Buildings and traps have no rank."""

from functools import lru_cache

from . import gamedata

_UNLOCKERS = ("barracks", "dark-barracks", "squad-barracks", "workshop", "spell-factory", "dark-spell-factory", "hero-hall", "pet-house")


def _ranks() -> dict:
    return _ranks_at(gamedata.cache_key())


@lru_cache(maxsize=4)
def _ranks_at(key: str) -> dict:
    by_id = {d["id"]: d for d in gamedata._index().values()}
    out = {}
    for i, b in enumerate(_UNLOCKERS):
        for lv in by_id.get(b, {}).get("levels", []):
            for k, v in lv.items():
                if k.startswith("unlocked"):
                    for name in v if isinstance(v, list) else [v]:
                        if name:
                            out.setdefault(name, i * 100 + lv["level"])
    sb = _UNLOCKERS.index("squad-barracks")  # squads name no unlock on the barracks; their level 1 names the barracks level
    for d in by_id.values():
        n = (d.get("levels") or [{}])[0].get("squadBarracksLevelRequired")
        if n:
            out.setdefault(d["name"], sb * 100 + n)
    return out


def order(name: str):
    return _ranks().get(name)
