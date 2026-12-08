"""Compare tab: what each village has left to max at its own Town Hall, every village measured at one as_of.

Per structure copy: gamedata cost and time of levels level+1 to max_level(id, th), supercharges included.
A building the Town Hall allows that the village has never placed counts from level 0, count_for_th copies.
Only buildings with no copy at all, and only when some village at this Town Hall or higher has one:
merges (Cannons into Ricochet Cannons, Archer Towers, Wizard Towers) leave a TH18 village with none,
so count_for_th minus owned would invent copies. Ids no export carries at this Town Hall or above
(guardians, Crafting Station, fully merged Cannons) are skipped, since the data cannot say they exist.
A running upgrade counts only its time left, its cost already paid. Times and costs take the Gold Pass cut
(modifiers.effective) and no event, since an event ends long before the work does.
Percent to max is levels gained over levels available, walls excluded. Ore comes from ores.remaining."""

from __future__ import annotations

from functools import lru_cache

from . import db, gamedata, modifiers, ores
from .api import _facility
from .war_pages import _age

RES = ("Gold", "Elixir", "Dark Elixir")
FAR_PAST = "1970-01-01T00:00:00Z"  # ponytail: effective() at a time before every event = Gold Pass cut only


def village(c, acct, as_of: str, exported: dict) -> dict:
    tag, th = acct["tag"], acct["th_level"]
    cost = dict.fromkeys(RES, 0)
    secs = {"builder": 0, "lab": 0, "pet_house": 0}
    gained = avail = 0
    heroes, owned = [], {}
    eq_done = eq_total = 0
    running = {}
    for u in c.execute("SELECT data_id, from_level, finishes_at FROM upgrade WHERE tag=?", (tag,)):
        running.setdefault((u["data_id"], u["from_level"]), []).append(u["finishes_at"])

    @lru_cache(maxsize=None)
    def timed(fac, cat, res, t, k):
        return modifiers.effective(c, {"facility": fac, "resource": res, "cls": cat, "secs": t, "cost": k, "th": th}, FAR_PAST, tag)

    def steps(data_id, cat, frm, to, n, run=0):
        """Add n copies' work from level frm to to; `run` of them have the first step already running."""
        fac = _facility(cat)
        for lv in gamedata.entity(data_id)["levels"]:
            if not frm < lv["level"] <= to:
                continue
            first = lv["level"] == frm + 1
            paid = run if first else 0  # running copies: cost spent, time counted from finishes_at instead
            e = timed(fac, cat, lv.get("buildCostResource"), lv.get("buildTime") or 0, lv.get("buildCost") or 0)
            if lv.get("buildCostResource") in cost:
                cost[lv["buildCostResource"]] += e["cost"] * (n - paid)
            if fac and lv.get("buildTime"):
                secs[fac] += e["secs"] * (n - paid)

    for r in c.execute("SELECT data_id, level, cnt FROM structure WHERE tag=?", (tag,)):
        try:
            e = gamedata.entity(r["data_id"])
        except KeyError:
            continue
        cat, mx = e["category"], gamedata.max_level(r["data_id"], th)
        owned[r["data_id"]] = owned.get(r["data_id"], 0) + r["cnt"]
        if cat == "hero-equipment":
            if mx:
                eq_done += r["cnt"] if r["level"] >= mx else 0
            continue  # ore work: ores.remaining
        if cat == "hero":
            heroes.append({"n": e["name"], "lv": r["level"], "mx": max(mx, r["level"]), "ic": gamedata.icon(r["data_id"], 1)})
        if cat != "wall":
            gained += min(r["level"], mx) * r["cnt"]
            avail += mx * r["cnt"]
        ends = running.get((r["data_id"], r["level"]), [])
        run = min(len(ends), r["cnt"])
        fac = _facility(cat)
        for f in ends[:run]:
            if fac:
                secs[fac] += _age_left(as_of, f)
        steps(r["data_id"], cat, r["level"], mx, r["cnt"], run)

    for d in gamedata._index().values():
        if d["category"] == "hero-equipment":
            eq_total += 1 if gamedata.max_level(d["dataId"], th) else 0
            continue
        missing = 0 if d["dataId"] in owned or exported.get(d["dataId"], 0) < th else gamedata.count_for_th(d["dataId"], th)
        if missing > 0:
            mx = gamedata.max_level(d["dataId"], th)
            if d["category"] != "wall":
                avail += mx * missing
            steps(d["dataId"], d["category"], 0, mx, missing)

    ore = ores.remaining(c, tag)
    return {"tag": tag, "name": acct["name"], "th": th, "builders": acct["builders"], "th_icon": gamedata.icon_file(f"i-town-hall-{th}.png"),
            "remaining": {**cost, **ore["totals"], "partial": ore["partial"]},
            "heroes": heroes, "equipment": {"done": eq_done, "total": eq_total},
            "builder_secs": secs["builder"], "lab_secs": secs["lab"], "pet_secs": secs["pet_house"],
            "gained": gained, "avail": avail, "pct_max": round(100 * gained / avail, 1) if avail else 0.0,
            "pct_denominator": f"levels available at Town Hall {th}, walls excluded",
            "export_at": acct["last_export_ts"], "export_age_secs": _age(acct["last_export_ts"])}


def _age_left(as_of, finishes_at):
    return max(0, int((db.parse(finishes_at) - db.parse(as_of)).total_seconds()))


def villages(c, as_of: str) -> list[dict]:
    """Every village, in the picker's order (main first)."""
    rows = c.execute("SELECT * FROM account ORDER BY position, name COLLATE NOCASE, tag").fetchall()
    exported = {r[0]: r[1] for r in c.execute(  # data_id -> highest Town Hall that has a copy
        "SELECT s.data_id, MAX(a.th_level) FROM structure s JOIN account a USING (tag) GROUP BY s.data_id")}
    return [village(c, a, as_of, exported) for a in rows]
