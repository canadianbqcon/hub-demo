"""Pure joins: OP.GG comps to TFT Academy guides, and his games to comps. No I/O."""

JOIN_FLOOR = 0.5
AMBIGUOUS = 0.05
GAME_FLOOR = 0.4


def _jac(a, b):
    a, b = set(a), set(b)
    return len(a & b) / (len(a | b) or 1)


def _board(units, gd):
    """Identity board: unique champion keys in order; plants and other entities are not in gd champs."""
    champs = gd.get("champs", {})
    return list(dict.fromkeys(u["k"] for u in units if u["k"] in champs))


def _pairs(meta, academy, gd):
    """Greedy one-to-one join. Returns {academy id: opgg comp}."""
    cands = []
    for g in academy:
        gb = _board(g["final"], gd)
        for o in meta:
            if g["main"] and o["carry"] == g["main"]:
                s = _jac(gb, _board(o["final"], gd))
                if s >= JOIN_FLOOR:
                    cands.append((s, g["id"], o["id"]))
    # a pair is ambiguous when either comp has another candidate within AMBIGUOUS of it
    ok = [c for c in cands
          if not any(d is not c and (d[1] == c[1] or d[2] == c[2]) and abs(d[0] - c[0]) <= AMBIGUOUS for d in cands)]
    ok.sort(key=lambda c: (-c[0], c[1], c[2]))
    by_op = {o["id"]: o for o in meta}
    used_g, used_o, out = set(), set(), {}
    for _, gid, oid in ok:
        if gid not in used_g and oid not in used_o:
            used_g.add(gid)
            used_o.add(oid)
            out[gid] = by_op[oid]
    return out


def _finish(r, gd):
    r["board"] = _board(r["final"], gd)
    r["carryItems"] = next((u["i"] for u in r["final"] if u["k"] == r["carry"]), [])
    return r


def rows(meta, academy, gd):
    pair = _pairs(meta, academy, gd)
    out = []
    for g in academy:
        o = pair.get(g["id"])
        out.append(_finish({
            "id": g["id"], "title": g["title"], "tier": g["tier"], "style": g["style"], "diff": g["diff"],
            "carry": g["main"], "final": o["final"] if o else g["final"], "acFinal": g["final"],
            "early": [u["k"] for u in g["early"]], "mid": o["mid"] if o else [],
            "opTier": o["opTier"] if o else None, "top4": o["top4"] if o else None,
            "avg": o["avg"] if o else None, "pick": o["pick"] if o else None,
            "games": o["games"] if o else None, "opName": o["name"] if o else None,
            "aug": g["aug"], "tips": g["tips"], "carousel": g["carousel"],
            "core": [u["k"] for u in o["final"] if u["core"]] if o else [g["main"]],
        }, gd))
    taken = {o["id"] for o in pair.values()}
    for o in meta:
        if o["id"] not in taken:
            out.append(_finish({
                "id": o["id"], "title": o["name"], "tier": None, "style": None, "diff": None,
                "carry": o["carry"], "final": o["final"], "acFinal": None,
                "early": o["early"], "mid": o["mid"], "opTier": o["opTier"], "top4": o["top4"],
                "avg": o["avg"], "pick": o["pick"], "games": o["games"], "opName": o["name"],
                "aug": [], "tips": [], "carousel": [],
                "core": [u["k"] for u in o["final"] if u["core"]],
            }, gd))
    return out


def _avg(xs):
    return sum(xs) / len(xs) if xs else None


def mine(rows_, games, gd):
    """Assign each game to a comp (or None for Other); sets rows_[i]["my"]."""
    champs = gd.get("champs", {})
    games = sorted(games, key=lambda g: -g["t"])  # newest first
    placed, by = [], {}
    for g in games:
        us = g["units"]
        c = max(us, key=lambda u: (len(u["i"]), champs.get(u["k"], {}).get("c", 0), u["s"] or 0), default=None)
        carry = c["k"] if c and c["i"] else None
        best = None
        if carry:
            b = _board(us, gd)
            for r in rows_:
                if r["carry"] == carry:
                    j = _jac(b, r["board"])
                    if j >= GAME_FLOOR and (best is None or (j, r["id"]) > best[0]):
                        best = ((j, r["id"]), r["id"])
        cid = best[1] if best else None
        by.setdefault(cid, []).append(g["place"])
        placed.append({"id": g["id"], "t": g["t"], "place": g["place"], "carry": carry, "comp": cid})
    P = [g["place"] for g in games]
    for r in rows_:
        p = by.get(r["id"])
        r["my"] = {"n": len(p), "avg": _avg(p)} if p else None
    return {
        "games": placed, "avg20": _avg(P[:20]), "avg50": _avg(P[:50]),
        "top4": sum(1 for p in P if p <= 4),
        "byComp": sorted(({"id": k, "n": len(p), "avg": _avg(p)} for k, p in by.items() if k is not None),
                         key=lambda x: (-x["n"], x["avg"], x["id"])),
        "other": {"n": len(by.get(None, [])), "avg": _avg(by.get(None, []))},
    }
