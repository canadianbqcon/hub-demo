"""Pure Idle Slayer rules: status, path value, ranking. No db, no I/O.
The plan block at the end adds income read off the ticks and the buy order to the next Ultra.

A node dict carries id, name, grade, why, wiki_cost, cost_override (optional), requires (ids),
requires_raw, requires_all, reset ('ua' | 'astral'), gate (None or a name).
"""

from __future__ import annotations

import datetime as dt
import math

GRADES = "SABCD"


def cost(n: dict):
    v = n["cost_override"] if n.get("cost_override") is not None else n["wiki_cost"]
    return int(v) if v < 2**63 else v  # wiki_cost is REAL in the db; whole SP below the int ceiling


def owned_ids(rows, ua_no: int, reset_by_id: dict) -> set:
    """'ua' nodes count only with a row for the current ua_no; 'astral' nodes with a row for any ua_no."""
    return {r["node_id"] for r in rows
            if reset_by_id.get(r["node_id"]) == "astral" or r["ua_no"] == ua_no and reset_by_id.get(r["node_id"]) == "ua"}


def _met(n: dict, owned: set) -> bool:
    req = n.get("requires") or []
    if not req:
        return not n.get("requires_raw")  # prerequisite text with no resolved ids: unresolved, stays locked
    return all(r in owned for r in req) if n.get("requires_all", True) else any(r in owned for r in req)


def statuses(nodes, owned, gates) -> dict:
    """{id: 'owned' | 'open' | 'locked' | 'gated'}. A gate not met wins over requirements."""
    owned, gates, out = set(owned), set(gates), {}
    for n in nodes:
        if n["id"] in owned:
            out[n["id"]] = "owned"
        elif n.get("gate") and n["gate"] not in gates:
            out[n["id"]] = "gated"
        else:
            out[n["id"]] = "open" if _met(n, owned) else "locked"
    return out


def ranked(nodes, st: dict) -> list:
    """The buy order as a sequence: pick the best open node, pretend it is bought, repeat. A node a buy unlocks
    appears at the spot it would be reached, as a locked row naming what it waits on, so buying row 1 never
    reorders the rows below it (his 2026-12-14 report: a newly opened S jumped over the row 2 he had already paid for)."""
    real, sim, by_id, out = dict(st), dict(st), {n["id"]: n for n in nodes}, []
    while True:
        rows = _snapshot(nodes, sim)
        if not rows:
            return out
        r = rows[0]
        if real.get(r["id"]) != "open":
            req = set(by_id[r["id"]].get("requires") or [])  # the latest earlier row it needs is the one that opens it
            r |= {"locked": True, "after": next(x["name"] for x in reversed(out) if x["id"] in req)}
        out.append(r)
        sim[r["id"]] = "owned"
        owned = {i for i, s in sim.items() if s == "owned"}
        for n in nodes:
            if sim.get(n["id"]) == "locked" and _met(n, owned):
                sim[n["id"]] = "open"


def _snapshot(nodes, st: dict) -> list:
    """Open nodes by (effective grade, own grade, cost, name). Effective grade lifts to the best grade of a locked
    node this buy opens right now; deeper locked descendants only add a 'toward X' note."""
    by_id = {n["id"]: n for n in nodes}
    owned = {i for i, s in st.items() if s == "owned"}
    locked = [n for n in nodes if st.get(n["id"]) == "locked"]
    rank = GRADES.index
    out = []
    for n in nodes:
        if st.get(n["id"]) != "open":
            continue
        with_n = owned | {n["id"]}
        opens = [y for y in locked if n["id"] in (y.get("requires") or []) and _met(y, with_n)]
        # transitive locked descendants (the nodes this buy leads toward)
        seen, frontier = set(), {n["id"]}
        while frontier:
            nxt = {y["id"] for y in locked if y["id"] not in seen and frontier & set(y.get("requires") or [])}
            seen |= nxt
            frontier = nxt
        eff, why = n["grade"], n.get("why", "")
        best = min(opens, key=lambda y: (rank(y["grade"]), y["name"]), default=None)
        if best and rank(best["grade"]) < rank(eff):
            eff, why = best["grade"], f"opens {best['name']} ({best['grade']})"
        elif seen:
            far = min((by_id[i] for i in seen), key=lambda y: (rank(y["grade"]), y["name"]))
            why = f"{why}; toward {far['name']}" if why else f"toward {far['name']}"
        out.append({"id": n["id"], "name": n["name"], "grade": n["grade"], "eff_grade": eff, "why": why, "cost": cost(n)})
    out.sort(key=lambda r: (rank(r["eff_grade"]), rank(r["grade"]), r["cost"], r["name"]))
    return out


GOAL, ULTRA_SP = "ua:astral-slayer", 2.41e9            # SP earned this run for 33 Ultra Slayer Points
SOULS_DAY = (0.6e6, 3.4e6)                             # believable SP from souls a day with no boost owned (assumed)
MINION, ELIXIR = 0.045, 2.5                            # share of spent SP minions pay a day (assumed), needs Inner Power
SPLIT = {"active": .75, "offline": .15, "chest": .10}  # share of soul income (assumed)
CRIT_P, CRIT_X, CRIT_STEP = .15, 2.62, .04
CRITS = {"base:critical-practice", "base:critical-study", "base:critical-training"}
MULT = {"base:mega-horde": ("active", 1.01), "ua:giant-horde": ("active", 1.01), "base:bonus-rewards": ("active", 1.01),
        "ua:rage-mode": ("active", 1.30), "base:book-of-efficiency-v": ("offline", 2.55 / 2.25),
        "ua:rare-soul-vase": ("offline", 2.0), "ua:unique-soul-vase": ("offline", 2.0),
        "ua:clerics-staff": ("all", 1.25), "ua:souls-surge-i": ("all", 1.2), "ua:souls-surge-ii": ("all", 1.25)}
MILESTONES = (("Critical hits", CRITS), ("Ramen and Stew", {"base:ramen", "base:stew"}),
              ("Rage Mode", {"ua:rage-mode"}), ("Astral Slayer", {GOAL}))


def souls(owned) -> float:
    m = {"active": 1., "offline": 1., "chest": 1.}
    for k, (part, x) in MULT.items():
        if k in owned:
            for p in (m if part == "all" else (part,)):
                m[p] *= x
    crit = 1 + (CRIT_P + CRIT_STEP * len(CRITS & owned)) * (CRIT_X - 1)
    return SPLIT["active"] * m["active"] * crit + SPLIT["offline"] * m["offline"] * crit + SPLIT["chest"] * m["chest"]


def _day(s):
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() / 86400


def income(rows, owned, elixir_at=None) -> float:
    """SP from souls a day, read off this run's ticks: the geometric mean of the spending rates over the last days,
    less what minions paid (only from the day Inner Power was ticked, x2.5 from the day Minion Elixir was)."""
    ses, S = [], 0                                     # [first tick, last tick, total spent]
    for x in sorted(rows, key=lambda x: x["bought_at"]):
        t = _day(x["bought_at"])
        S += x["sp_cost"] or 0
        if ses and t - ses[-1][0] < .25:
            ses[-1][1:] = [t, S]
        else:
            ses.append([t, t, S])
    ip = next((_day(x["bought_at"]) for x in rows if x["node_id"] == "ua:inner-power"), math.inf)
    ex = _day(elixir_at) if elixir_at else math.inf
    lo, hi = (v * souls(owned) / souls(set()) for v in SOULS_DAY)
    w = []
    for i in range(len(ses) - 2, -1, -1):
        d = ses[-1][1] - ses[i][1]
        if d < .5:
            continue
        paid = sum((b[1] - a[1]) * a[2] * MINION * (ELIXIR if a[1] >= ex else 1) for a, b in zip(ses[i:], ses[i + 1:]) if a[1] >= ip)
        w.append(min(max((ses[-1][2] - ses[i][2] - paid) / d, lo), hi))
        if d >= 3:
            break
    if len(w) < 2:                                     # one window proves nothing
        w = [lo, hi]
    return math.exp(sum(map(math.log, w)) / len(w))


def _rate(own, S, k, r):
    return k * souls(own) + (r * S if "ua:inner-power" in own else 0)


def _path(by, own, gates) -> set:
    """Unowned upgrades Astral Slayer needs, itself included; empty when it is owned or cannot be reached."""
    if GOAL in own or GOAL not in by:
        return set()
    path, stack = set(), [GOAL]
    while stack:
        x = stack.pop()
        if x in own or x in path or x not in by:
            continue
        path.add(x)
        req = by[x].get("requires") or []
        if by[x].get("requires_all", True):
            stack += req
        elif req and not own & set(req):               # any-of: the cheapest branch only
            stack.append(min((i for i in req if i in by), key=lambda i: cost(by[i]), default=GOAL))
    got = set(own)
    while new := {i for i, s in statuses([by[i] for i in path], got, gates).items() if s == "open"}:
        got |= new
    return path if GOAL in got else set()


def order(nodes, owned, gates, S, k, r) -> list:
    """[(id, gate_for, cheap)] in buying order until ULTRA_SP is spent. k is soul SP a day per unit of souls(), r the minion share."""
    own, g, by, out = set(owned), set(gates), {n["id"]: n for n in nodes}, []
    while True:
        st = statuses(nodes, own, g)
        av = [n for n in nodes if st[n["id"]] == "open" and S + cost(n) <= ULTRA_SP]
        if not av:
            return out
        inc, path = _rate(own, S, k, r), _path(by, own, g)

        def sc(ns):                                    # days to afford plus days to pay back
            c = sum(map(cost, ns))
            gain = _rate(own | {x["id"] for x in ns}, S + c, k, r) - inc
            return c / inc + (c / gain if gain > 0 else math.inf)

        def score(n):                                  # alone, or with one upgrade it opens
            kids = [m for m in nodes if st[m["id"]] == "locked" and n["id"] in m["requires"]
                    and S + cost(n) + cost(m) <= ULTRA_SP and _met(m, own | {n["id"]})]
            return min([(sc([n]), None)] + [(sc([n, m]), m["name"]) for m in kids], key=lambda x: x[0])

        def togoal(first=None):                        # days to Astral Slayer, with one detour bought first
            o, s, t = own, S, 0
            for c, i in ([(cost(first), first["id"])] if first else []) + [(c, None) for c in sorted(cost(by[x]) for x in path)]:
                t += c / _rate(o, s, k, r)
                s += c
                if i:
                    o = own | {i}
            return t
        keep = [n for n in av if n["reset"] == "astral"]
        now = [n for n in av if cost(n) < inc / 12]
        if now:
            av = now
        elif path:
            b = togoal()
            av = [n for n in av if n["id"] in path or togoal(n) < b - 1e-9] or av
        elif GOAL in own and keep:
            av = keep                                  # what survives the Ultra before what does not
        n = min(av, key=lambda n: (score(n)[0], cost(n), n["name"]))
        out.append((n["id"], "Astral Slayer" if n["id"] in path - {GOAL} else score(n)[1], bool(now)))
        S += cost(n)
        own.add(n["id"])
        if n["id"] == GOAL:
            g.add("astral_slayer")


def plan(nodes, owned, gates, rows, elixir_at=None) -> dict:
    """The page's plan block. rows: this Ultra run's owned rows. Each plan row carries stage, the index of the milestone
    it leads to (the first one not done and reached is the next milestone); before is the last four upgrades ticked, oldest first."""
    owned, by = set(owned), {n["id"]: n for n in nodes}
    S = sum(x["sp_cost"] or 0 for x in rows)
    seq = order(nodes, owned, gates, S, income(rows, owned, elixir_at) / souls(owned), MINION * (ELIXIR if elixir_at else 1))
    ids, st = [i for i, *_ in seq], statuses(nodes, owned, gates)
    goal_at = ids.index(GOAL) if GOAL in ids else -1 if GOAL in owned else len(ids)
    ms = [{"name": nm, "need": sorted(need & set(by)), "done": need <= owned, "reached": need <= owned | set(ids)} for nm, need in MILESTONES]
    end = lambda m: max((ids.index(i) for i in m["need"] if i in ids), default=-1)
    # done first, then in the order the buys reach them, the Ultra, and last any that cannot be reached
    ms = sorted([m for m in ms if m["done"] or m["reached"]], key=lambda m: (not m["done"], end(m))) \
        + [{"name": "the Ultra", "need": [], "done": False, "reached": True}] + [m for m in ms if not (m["done"] or m["reached"])]
    ends = [len(ids) if m["name"] == "the Ultra" else end(m) for m in ms]
    own, out, now = set(owned), [], set()
    for i, (nid, gate_for, cheap) in enumerate(seq):
        n, aft = by[nid], own | {nid}
        if nid == GOAL:
            v = "goal"
        elif cheap and (i < goal_at or goal_at < 0) and (st[nid] == "open" or _met(n, owned | now) and st[nid] == "locked"):
            v = "now"
            now.add(nid)
        elif gate_for:
            v = "gate"
        elif i > goal_at:
            v = "keeps" if n["reset"] == "astral" else "spare"
        else:
            v = "way"
        req = set(n.get("requires") or [])
        after = next((by[j]["name"] for j in reversed(ids[:i]) if j in req), "Astral Slayer" if st[nid] == "gated" else None) if st[nid] != "open" else None
        out.append({"id": nid, "verdict": v, "gate_for": gate_for, "gain": round((souls(aft) / souls(own) - 1) * 100, 1) or None,
                    "after": after, "stage": next(j for j, e in enumerate(ends) if i <= e)})
        own = aft
    before = [x["node_id"] for x in sorted(rows, key=lambda x: x["bought_at"])[-4:]]
    return {"goal": GOAL, "before": before, "milestones": ms, "rows": out}
