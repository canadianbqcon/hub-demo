"""Ore planner: a port of CallMeTee's "Ore Income Bible, Ver. 2.0" (sheet 1BqNCHjFxwjWCQKvo2Pi2EIUwiEvzm0hcXDzSy4Zp9ho,
read 2026-11-14) plus remaining ore per village from gamedata. Fixed tables live in ore_income.json with their cells.

Cell map (output: cells, then their source cells). Ore keys: shiny = Blue, glowy = Purple, starry = Orange.
- daily (Dashboard J3:L3 = Variables H3:J3) = H6 + H8 + D3 + A3 + H10 + H12 + H14 + H16 + H18 + H20, where
  - H6 war: Fixed Numbers TH row (B win, C tie = B*0.75, D loss = B/2) times Dashboard G25 win, H25 tie, I25 = 1-G25-H25
  - H8 star bonus: Fixed Numbers B18:D51 at Dashboard G3 league
  - D3 raid medals: Fixed Numbers H22:H24 = G22:G24 * 52 / 365, G22 = 500 * packs (purple 50, orange 5)
  - A3 gems: Fixed Numbers D54:D56 * 52 / 365, D54 = B54 ore per pack * packs
  - H10 event pass: Fixed Numbers H66:J66 = pass ore at Dashboard G2 * passes per year (I23) / 365
  - H12 shop: Fixed Numbers F69:F72 * 12 / 365
  - H14 ore wars: if Dashboard I12 = Yes, H6 * 3 * 12 / 365
  - H16 free: purple only, Fixed Numbers E18 = 10 * 52 / 365
  - H18 prospector: per day used, -cost of the given ore, +amount of the received (2000 / 120 / 2), * 12 / 365, Gold Pass only
  - H20 4x days: Fixed Numbers L71:N71 = star bonus * (Dashboard I26 + 5) * 3 / 365
- one piece (Dashboard K5:L6 = Variables M3:P4): piece cost (Fixed Numbers J17:L18) / daily; bottleneck = max days
- days to earn remaining (Dashboard A31:D31 = Variables H26:J26 / H3:J3): (remaining - stock) / daily

Divergences from the sheet: TH and league are exact key lookups (the sheet's MATCH is approximate); a tie names every
tied ore (the sheet's IF chain names the first); remaining comes from his village rows, not the sheet's level list.
"""

from __future__ import annotations

import json
from pathlib import Path

from . import gamedata

FX = json.loads((Path(__file__).resolve().parent / "ore_income.json").read_text(encoding="utf-8"))
ORES = ("shiny", "glowy", "starry")
_GD = {"shiny": "upgradeShinyOre", "glowy": "upgradeGlowingOre", "starry": "upgradeStarryOre"}
PASSES = tuple(FX["event_pass"]["by_choice"])

# The sheet's own sample inputs (Dashboard tab), shown as "sample, not saved" until the first save.
SAMPLE = {
    "stock_shiny": 475, "stock_glowy": 1842, "stock_starry": 406,
    "event_pass": "Paid, Max Ore", "passes_per_year": 6, "league": 34,
    "war_win_pct": 5, "war_tie_pct": 95, "extra_cwl_wars": 1, "boost_days_4x": 16,
    "prosp_orange_blue": 16, "prosp_orange_purple": 0, "prosp_purple_blue": 0,
    "raid_shiny": 0, "raid_glowy": 0, "raid_starry": 0, "gem_shiny": 0, "gem_glowy": 0, "gem_starry": 0,
    "shop_blue": 0, "shop_blue_12k": 0, "shop_purple": 0, "shop_orange": 0,
}
_RANGE = {"passes_per_year": (0, 52), "league": (1, 34), "war_win_pct": (0, 100), "war_tie_pct": (0, 100),
          "extra_cwl_wars": (0, 1), "boost_days_4x": (0, 366),
          "prosp_orange_blue": (0, 31), "prosp_orange_purple": (0, 31), "prosp_purple_blue": (0, 31)}
_PROSP = (("prosp_orange_blue", "starry", "shiny"), ("prosp_orange_purple", "starry", "glowy"), ("prosp_purple_blue", "glowy", "shiny"))


def daily(s: dict, gold_pass: bool, th: int = 18) -> dict:
    """Daily average ore per type (Variables H3:J3). Raises ValueError on a TH or league with no table row."""
    war_row, lg = FX["war_win"]["by_th"].get(str(th)), FX["league"]["by_league"].get(str(s["league"]))
    if war_row is None or lg is None:
        raise ValueError(f"no ore table row for TH{th} / league {s['league']}")
    w, t = s["war_win_pct"] / 100, s["war_tie_pct"] / 100
    share = w + t * FX["war_win"]["tie_factor"] + (1 - w - t) * FX["war_win"]["loss_factor"]
    ep = FX["event_pass"]["by_choice"][s["event_pass"]]
    out = {}
    for k in ORES:
        war = war_row[k] * share
        v = war + lg[k]
        v += FX["raid_medal_pack"][k]["ore"] * s[f"raid_{k}"] * 52 / 365
        v += FX["gem_pack"][k]["ore"] * s[f"gem_{k}"] * 52 / 365
        v += ep[k] * s["passes_per_year"] / 365
        v += sum(o["ore"] * s[name] for name, o in FX["shop"].items() if name != "cells" and o["ore_type"] == k) * 12 / 365
        if s["extra_cwl_wars"]:
            v += war * FX["ore_wars"]["wars_per_month"] * 12 / 365
        if k == "glowy":
            v += FX["free_weekly_glowy"]["per_week"] * 52 / 365
        if gold_pass:
            unit = FX["prospector_unit"]
            v += sum(((got == k) - (give == k)) * unit[k] * s[name] for name, give, got in _PROSP) * 12 / 365
        v += lg[k] * (s["boost_days_4x"] + FX["boost_4x"]["base_days"]) * FX["boost_4x"]["multiplier"] / 365
        out[k] = v
    return out


def _neck(days: dict) -> list:
    """Ores with the most days; None (never at this income) outranks any number. Ties name every tied ore."""
    live = {k: v for k, v in days.items() if v != 0}
    if not live:
        return []
    if any(v is None for v in live.values()):
        return [k for k, v in live.items() if v is None]
    top = max(live.values())
    return [k for k, v in live.items() if v == top]


def _div(need: float, inc: float):
    if need <= 0:
        return 0
    return None if inc <= 0 else need / inc


def one_piece(d: dict) -> dict:
    """Days to max one Common and one Epic from scratch (Dashboard K5:L6), the sheet's benchmark."""
    out = {}
    for rar, cost in FX["piece_cost"].items():
        if rar == "cells":
            continue
        days = {k: _div(cost[k], d[k]) for k in ORES}
        neck = _neck(days)
        out[rar] = {"days": days[neck[0]] if neck else 0, "per_ore": days, "bottleneck": neck}
    return out


def days(remaining: dict, s: dict, d: dict) -> dict:
    """Days to earn the village's remaining ore after stock (Dashboard A31:D31)."""
    per = {k: _div(remaining[k] - s[f"stock_{k}"], d[k]) for k in ORES}
    neck = _neck(per)
    return {"days": per, "bottleneck": neck, "days_left": per[neck[0]] if neck else 0}


def gold_pass(c, tag: str) -> bool:
    from .modifiers import THIS_SEASON  # ponytail: local import, modifiers is not otherwise needed here
    return c.execute(f"SELECT 1 FROM modifier WHERE tag=? AND tier > 0 AND {THIS_SEASON}", (tag,)).fetchone() is not None  # noqa: S608  # SAMPLE keys or THIS_SEASON constant, values bound


def settings(c, tag: str) -> dict:
    row = c.execute("SELECT * FROM ore_setting WHERE tag=?", (tag,)).fetchone()
    if row is None:
        return dict(SAMPLE, unconfirmed=True)
    return dict({k: row[k] for k in SAMPLE}, unconfirmed=False)


def save(c, tag: str, body: dict) -> dict:
    """Merge body into the village's settings and store them. ValueError on a bad field, KeyError on unknown tag."""
    if not c.in_transaction:
        c.execute("BEGIN IMMEDIATE")  # read-merge-write: a second PUT waits instead of writing back stale fields
    if c.execute("SELECT 1 FROM account WHERE tag=?", (tag,)).fetchone() is None:
        raise KeyError(tag)
    cur = {k: v for k, v in settings(c, tag).items() if k != "unconfirmed"}
    for k, v in body.items():
        if k not in SAMPLE:
            raise ValueError(f"unknown field {k}")
        if k == "event_pass":
            if v not in PASSES:
                raise ValueError(f"event_pass must be one of {PASSES}")
        else:
            if type(v) is not int:
                raise ValueError(f"{k} must be a whole number")
            lo, hi = _RANGE.get(k, (0, 10**9))  # stock and pack counts: bounded so sqlite's int64 never overflows
            if not lo <= v <= hi:
                raise ValueError(f"{k} out of range")
        cur[k] = v
    if cur["war_win_pct"] + cur["war_tie_pct"] > 100:
        raise ValueError("win and tie add up to more than 100%")
    cols = list(SAMPLE)
    c.execute(f"INSERT OR REPLACE INTO ore_setting (tag, {', '.join(cols)}) VALUES (?{', ?' * len(cols)})",  # noqa: S608  # SAMPLE keys or THIS_SEASON constant, values bound
              [tag] + [cur[k] for k in cols])
    return dict(cur, unconfirmed=False)


def _zero():
    return {k: 0 for k in ORES}


def remaining(c, tag: str) -> dict:
    """Ore left to max every equipment piece open at the village's TH: owned, not unlocked, above cap, unknown."""
    th = c.execute("SELECT th_level FROM account WHERE tag=?", (tag,)).fetchone()[0]
    eq = {d["dataId"]: d for d in gamedata._index().values() if d["category"] == "hero-equipment"}
    heroes = {d["id"]: d["name"] for d in gamedata._index().values() if d["category"] == "hero"}
    have = {}
    for did, lvl in c.execute("SELECT data_id, MAX(level) FROM structure WHERE tag=? AND data_id/1000000 = 90 GROUP BY data_id", (tag,)):
        have[did] = lvl
    pieces, totals = [], _zero()
    for did, d in eq.items():
        cap, lvl = gamedata.max_level(did, th), have.get(did)
        if cap == 0 and lvl is None:  # not open at this TH; an owned one (event buy before its hero) stays, above cap
            continue
        state = "not unlocked" if lvl is None else ("above cap" if lvl > cap else "owned")
        frm = 1 if lvl is None else lvl
        cost = _zero()
        if state != "above cap":
            for lrow in d["levels"]:
                if frm < lrow["level"] <= cap:
                    for k in ORES:
                        cost[k] += lrow.get(_GD[k], 0)
        for k in ORES:
            totals[k] += cost[k]
        pieces.append({"data_id": did, "name": d["name"], "hero": d.get("hero"), "hero_name": heroes.get(d.get("hero")), "rarity": d.get("rarity"),
                       "level": lvl, "cap": cap, "state": state, "cost": cost, "icon": gamedata.icon(did)})
    for did, lvl in have.items():
        if did not in eq:
            pieces.append({"data_id": did, "name": None, "hero": None, "hero_name": None, "rarity": None, "level": lvl, "cap": None,
                           "state": "unknown", "cost": _zero(), "icon": None})
    partial = any(p["state"] == "unknown" for p in pieces)
    return {"pieces": pieces, "totals": totals, "partial": partial}


def plan(c, tag: str) -> dict:
    """Everything the Ores page shows. Below TH18 days are withheld: the source models TH18 only."""
    th = c.execute("SELECT th_level FROM account WHERE tag=?", (tag,)).fetchone()[0]
    s, gp = settings(c, tag), gold_pass(c, tag)
    d = daily(s, gp)
    rem = remaining(c, tag)
    th18_only = th < 18
    return {"daily": d, "remaining": rem, "days": None if th18_only else days(rem["totals"], s, d),
            "one_piece": one_piece(d), "th18_only": th18_only, "gold_pass": gp, "source": FX["source"]}
