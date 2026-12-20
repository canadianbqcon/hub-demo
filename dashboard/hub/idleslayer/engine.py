"""Pure Idle Slayer rules: status, path value, ranking, headline. No db, no I/O.

A node dict carries id, name, grade, why, wiki_cost, cost_override (optional), requires (ids),
requires_raw, requires_all, reset ('ua' | 'astral'), gate (None or a name).
"""

from __future__ import annotations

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


def ranked(nodes, st: dict, sp: int) -> list:
    """The buy order as a sequence: pick the best open node, pretend it is bought, repeat. A node a buy unlocks
    appears at the spot it would be reached, as a locked row naming what it waits on, so buying row 1 never
    reorders the rows below it (his 2026-12-14 report: a newly opened S jumped over the row 2 he had already paid for)."""
    real, sim, by_id, out = dict(st), dict(st), {n["id"]: n for n in nodes}, []
    while True:
        rows = _snapshot(nodes, sim, sp)
        if not rows:
            return out
        r = rows[0]
        if real.get(r["id"]) != "open":
            req = set(by_id[r["id"]].get("requires") or [])  # the latest earlier row it needs is the one that opens it
            r |= {"locked": True, "affordable": False, "after": next(x["name"] for x in reversed(out) if x["id"] in req)}
        out.append(r)
        sim[r["id"]] = "owned"
        owned = {i for i, s in sim.items() if s == "owned"}
        for n in nodes:
            if sim.get(n["id"]) == "locked" and _met(n, owned):
                sim[n["id"]] = "open"


def _snapshot(nodes, st: dict, sp: int) -> list:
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
        c = cost(n)
        out.append({"id": n["id"], "name": n["name"], "grade": n["grade"], "eff_grade": eff, "why": why,
                    "cost": c, "affordable": c <= sp, "short": max(0, c - sp)})
    out.sort(key=lambda r: (rank(r["eff_grade"]), rank(r["grade"]), r["cost"], r["name"]))
    return out


def headline(rows: list) -> dict:
    """{target, buy_now}: the first row as 'Buy X' or 'Save for X (N more)'; when it is out of reach, the best
    affordable row with what it delays the target by (its cost). Either is None when there is nothing to say."""
    if not rows:
        return {"target": None, "buy_now": None}
    t = rows[0]
    if t["affordable"]:
        return {"target": f"Buy {t['name']}", "buy_now": None}
    b = next((r for r in rows[1:] if r["affordable"]), None)
    return {"target": f"Save for {t['name']} ({t['short']} more)",
            "buy_now": f"Buy {b['name']}, delays {t['name']} by {b['cost']}" if b else None}
