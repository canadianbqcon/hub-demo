"""Idle Slayer Hub blueprint, routes under /idleslayer: the page and its JSON API.

Every mutation is one write transaction (db.conn(write=True)) that changes rows and logs its event row;
it returns the full state, or {error} with 400 (bad request) or 409 (refused by the rules).
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from flask import Blueprint, jsonify, render_template, request

from . import db, engine

bp = Blueprint(
    "idleslayer",
    __name__,
    template_folder="frontend",
    static_folder="frontend/static",
    url_prefix="/idleslayer",
)

GRADES = engine.GRADES
_MAX_BODY = 64 * 1024
_STATE_KINDS = ("buy", "unbuy", "ascend", "ultra", "ultra_undo", "sp_set")  # events that decide whether an Ultra undo is safe


class Refuse(Exception):
    def __init__(self, msg: str, code: int = 409):
        super().__init__(msg)
        self.msg, self.code = msg, code


@bp.errorhandler(Refuse)
def _refused(e):
    return jsonify({"error": e.msg}), e.code


@bp.errorhandler(sqlite3.IntegrityError)
def _integrity(e):  # a racing double tap hitting UNIQUE(node_id, ua_no) lands here
    return jsonify({"error": f"Refused by the database: {e}"}), 409


@bp.errorhandler(sqlite3.Error)
def _dberr(e):
    return jsonify({"error": f"Database error: {e}"}), 500


@bp.before_request
def _guard():
    """Same-origin writes only (a cross-site text/plain post needs no preflight); a missing db is 'no data' and is
    never created by a request."""
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        if request.headers.get("Sec-Fetch-Site", "none") not in ("same-origin", "none"):
            return jsonify({"error": "Cross-site writes are refused"}), 403
        if (request.content_length or 0) > _MAX_BODY:
            return jsonify({"error": "Body too large"}), 413
    if request.path.startswith("/idleslayer/api/") and not (db._db_path and Path(db._db_path).exists()):
        if request.method == "GET":
            return jsonify({"empty": True})
        return jsonify({"error": "No data: idleslayer.db is missing (seed it by hand)"}), 409
    return None


@bp.route("/")
def index():
    modules, connectors = [], {}
    try:  # shell context is cosmetic; the page still works without it
        from gaming.api import _connectors
        from hub_modules import MODULES as modules
        connectors = _connectors()
    except Exception:
        pass
    return render_template("idleslayer.html", modules=modules, connectors=connectors)


# ---- body validation

def _body(required: bool = True) -> dict:
    raw = request.get_data()
    if not raw.strip() and not required:
        return {}
    b = request.get_json(silent=True)
    if not isinstance(b, dict):
        raise Refuse("Body must be a JSON object", 400)
    return b


def _int(b: dict, key: str) -> int:
    v = b.get(key)
    if isinstance(v, bool) or not isinstance(v, int):
        raise Refuse(f"{key} must be an integer", 400)
    if v < 0:
        raise Refuse(f"{key} must not be negative", 400)
    if v > 10**12:  # sqlite ints stop at 2**63 and the page shows numbers as JS doubles
        raise Refuse(f"{key} is too large", 400)
    return v


def _str(b: dict, key: str) -> str:
    v = b.get(key)
    if not isinstance(v, str) or not v.strip():
        raise Refuse(f"{key} must be a non-empty string", 400)
    return v.strip()


# ---- reading

def _nodes(c) -> list:
    out = []
    for r in c.execute("SELECT * FROM node ORDER BY rowid"):
        d = dict(r)
        d["requires"] = json.loads(d.pop("requires_json") or "[]")
        d["requires_all"] = bool(d["requires_all"])
        d["requires_flag"] = bool(d["requires_flag"])
        d["astral_locked"] = bool(d["astral_locked"])
        d["grade_edited"] = bool(d["grade_edited"])
        out.append(d)
    return out


def _load(c) -> dict:
    nodes = _nodes(c)
    s = dict(c.execute("SELECT * FROM state WHERE id=1").fetchone())
    s["gates"] = json.loads(s.pop("gates_json") or "[]")
    if s["ua_no"] > 0:  # derived from the Ultra count, never a toggle: a recorded Ultra Ascend opens its nodes
        s["gates"] = sorted(set(s["gates"]) | {"ultra_ascended"})
    rows =[dict(r) for r in c.execute("SELECT * FROM owned")]
    reset = {n["id"]: n["reset"] for n in nodes}
    owned = engine.owned_ids(rows, s["ua_no"], reset)
    st = engine.statuses(nodes, owned, s["gates"])
    return {"nodes": nodes, "s": s, "rows": rows, "owned": owned, "st": st}


def _history(c) -> dict:
    """Events newest first, grouped by the ascension they happened in (detail.ascension_no);
    imported note lines and anything without one go under 'before'."""
    groups: dict = {}
    before = []
    for r in c.execute("SELECT * FROM event ORDER BY id DESC"):
        e = {"id": r["id"], "at": r["at"], "kind": r["kind"], "detail": json.loads(r["detail_json"] or "{}")}
        no = e["detail"].get("ascension_no")
        if r["kind"] == "note_import" or not isinstance(no, int):
            before.append(e)
        else:
            groups.setdefault(no, []).append(e)
    return {"groups": [{"ascension_no": n, "events": groups[n]} for n in sorted(groups, reverse=True)], "before": before}


def _state(c) -> dict:
    L = _load(c)
    if not L["nodes"]:
        return {"empty": True}
    st, s = L["st"], L["s"]
    ranked = engine.ranked(L["nodes"], st, s["sp_banked"])
    src = {r["node_id"]: r["source"] for r in L["rows"]}
    tree = []
    for n in L["nodes"]:
        tree.append({
            "id": n["id"], "name": n["name"], "phase": n["phase"], "section": n["section"],
            "gx": n["gx"], "gy": n["gy"], "sprite": n["sprite"], "status": st[n["id"]],
            "cost": engine.cost(n), "wiki_cost": n["wiki_cost"], "cost_override": n["cost_override"],
            "grade": n["grade"], "grade_edited": n["grade_edited"], "why": n["why"], "effect": n["effect"],
            "requires": n["requires"], "requires_raw": n["requires_raw"], "requires_all": n["requires_all"],
            "requires_flag": n["requires_flag"], "reset": n["reset"], "astral_locked": n["astral_locked"],
            "gate": n["gate"], "owned_source": src.get(n["id"]) if st[n["id"]] == "owned" else None,
        })
    counts = list(st.values())
    state = {**s, "owned_count": counts.count("owned"), "open_count": counts.count("open"), "total": len(counts)}
    return {"state": state, "headline": engine.headline(ranked), "ranked": ranked, "tree": tree, "history": _history(c),
            "divinities": _divinities(c)}


def _divinities(c) -> dict:
    """The Divinities tab block. {"empty": true} when the tables are missing (unmigrated db) or hold no rows,
    so the tree page still loads."""
    try:
        dp = c.execute("SELECT dp_banked FROM state WHERE id=1").fetchone()[0]
        rows = [dict(r) for r in c.execute("SELECT * FROM divinity")]
        own = {r["divinity_id"]: dict(r) for r in c.execute("SELECT * FROM div_owned")}
    except sqlite3.OperationalError as e:
        if "no such" in str(e):
            return {"empty": True}
        raise
    if not rows:
        return {"empty": True}
    todo = sorted((r for r in rows if r["id"] not in own),  # tiered by tier then rank; untiered last, cheapest first
                  key=lambda r: (r["tier"] is None, r["tier"] or 0, r["tier_rank"] or 0, r["cost"], r["name"]))
    ranked = [{**r, "affordable": r["cost"] <= dp, "short": max(0, r["cost"] - dp)} for r in todo]
    owned = sorted(({**r, "bought_at": own[r["id"]]["bought_at"], "dp_cost": own[r["id"]]["dp_cost"]}
                    for r in rows if r["id"] in own), key=lambda r: r["bought_at"])
    return {"dp_banked": dp, "ranked": ranked, "owned": owned, "headline": engine.headline(ranked)}


@bp.route("/api/state")
def get_state():
    with db.conn() as c:
        try:
            return jsonify(_state(c))
        except sqlite3.OperationalError as e:
            if "no such table" in str(e):
                return jsonify({"empty": True})
            raise


# ---- writing

def _log(c, kind: str, **detail) -> None:
    detail.setdefault("ascension_no", c.execute("SELECT ascension_no FROM state WHERE id=1").fetchone()[0])
    c.execute("INSERT INTO event (at, kind, detail_json) VALUES (?, ?, ?)", (db.now(), kind, json.dumps(detail)))


def _mutate(fn):
    """Run fn(c, body-derived args) in one write transaction; return the new full state."""
    with db.conn(write=True) as c:
        fn(c)
        return jsonify(_state(c))


def _node_by_id(L: dict, nid: str) -> dict:
    n = next((n for n in L["nodes"] if n["id"] == nid), None)
    if n is None:
        raise Refuse(f"Unknown node: {nid}", 400)
    return n


@bp.post("/api/sp")
def set_sp():
    sp = _int(_body(), "sp")

    def go(c):
        old = c.execute("SELECT sp_banked FROM state WHERE id=1").fetchone()[0]
        c.execute("UPDATE state SET sp_banked=?, sp_as_of=NULL WHERE id=1", (sp,))
        _log(c, "sp_set", old=old, new=sp)
    return _mutate(go)


@bp.post("/api/buy")
def buy():
    nid = _str(_body(), "id")

    def go(c):
        L = _load(c)
        n = _node_by_id(L, nid)
        stat, price, sp = L["st"][nid], engine.cost(n), L["s"]["sp_banked"]
        if stat == "owned":
            raise Refuse(f"{n['name']} is already owned")
        if stat != "open":
            raise Refuse(f"{n['name']} is {stat}, not open")
        if price > sp:
            raise Refuse(f"{n['name']} costs {price}, you have {sp} ({price - sp} short)")
        c.execute("INSERT INTO owned (node_id, ua_no, bought_at, ascension_no, sp_cost, source) VALUES (?,?,?,?,?,'page')",
                  (nid, L["s"]["ua_no"], db.now(), L["s"]["ascension_no"], price))
        c.execute("UPDATE state SET sp_banked=sp_banked-? WHERE id=1", (price,))
        _log(c, "buy", node_id=nid, name=n["name"], cost=price, sp_after=sp - price)
    return _mutate(go)


@bp.post("/api/unbuy")
def unbuy():
    nid = _str(_body(), "id")

    def go(c):
        L = _load(c)
        n = _node_by_id(L, nid)
        if nid not in L["owned"]:
            raise Refuse(f"{n['name']} is not owned")
        row = max((r for r in L["rows"] if r["node_id"] == nid and (n["reset"] == "astral" or r["ua_no"] == L["s"]["ua_no"])),
                  key=lambda r: r["ua_no"])
        if row["source"] == "note-import":
            raise Refuse(f"{n['name']} came from the note import, which has no recorded price to refund")
        deps = [d["name"] for d in L["nodes"] if d["id"] in L["owned"] and nid in d["requires"]]
        if deps:
            raise Refuse(f"{', '.join(deps)} owned and requires {n['name']}; undo that first")
        # an astral node bought before the last Ultra Ascend was paid for from a bank that Ultra zeroed
        refund = (row["sp_cost"] or 0) if row["ua_no"] == L["s"]["ua_no"] else 0
        c.execute("DELETE FROM owned WHERE id=?", (row["id"],))
        c.execute("UPDATE state SET sp_banked=sp_banked+? WHERE id=1", (refund,))
        _log(c, "unbuy", node_id=nid, name=n["name"], refund=refund, sp_after=L["s"]["sp_banked"] + refund)
    return _mutate(go)


@bp.post("/api/ascend")
def ascend():
    gained = _int(_body(), "sp")

    def go(c):
        s = dict(c.execute("SELECT * FROM state WHERE id=1").fetchone())
        _log(c, "ascend", sp_gained=gained, sp_before=s["sp_banked"], ascension_to=s["ascension_no"] + 1)
        c.execute("UPDATE state SET sp_banked=sp_banked+?, ascension_no=ascension_no+1 WHERE id=1", (gained,))
    return _mutate(go)


@bp.post("/api/ultra")
def ultra():
    _body(required=False)

    def go(c):
        s = dict(c.execute("SELECT * FROM state WHERE id=1").fetchone())
        marks = ",".join("?" * len(_STATE_KINDS))
        last = c.execute(f"SELECT kind FROM event WHERE kind IN ({marks}) ORDER BY id DESC LIMIT 1", _STATE_KINDS).fetchone()  # noqa: S608  # literal column names or ? placeholders, values bound
        if last is not None and last["kind"] == "ultra":  # a double tap would snapshot SP 0 and lose the real bank
            raise Refuse("Already Ultra Ascended; undo it or buy something first")
        _log(c, "ultra", sp=s["sp_banked"], ascension_no=s["ascension_no"], ua_no=s["ua_no"], sp_as_of=s["sp_as_of"])
        c.execute("UPDATE state SET sp_banked=0, ua_no=ua_no+1 WHERE id=1")
    return _mutate(go)


@bp.post("/api/ultra/undo")
def ultra_undo():
    _body(required=False)

    def go(c):
        marks = ",".join("?" * len(_STATE_KINDS))
        last = c.execute(f"SELECT id, kind, detail_json FROM event WHERE kind IN ({marks}) ORDER BY id DESC LIMIT 1",  # noqa: S608  # literal column names or ? placeholders, values bound
                         _STATE_KINDS).fetchone()
        if last is None or last["kind"] != "ultra":
            raise Refuse("Nothing to undo: the last buy, undo, ascend or Ultra Ascend was not an Ultra Ascend")
        snap = json.loads(last["detail_json"])
        c.execute("UPDATE state SET sp_banked=?, ascension_no=?, ua_no=?, sp_as_of=? WHERE id=1",
                  (snap["sp"], snap["ascension_no"], snap["ua_no"], snap.get("sp_as_of")))
        _log(c, "ultra_undo", undone_event=last["id"], sp=snap["sp"], ascension_no=snap["ascension_no"], ua_no=snap["ua_no"])
    return _mutate(go)


_EDITABLE = ("cost_override", "grade", "why", "requires", "requires_all")


@bp.post("/api/node")
def edit_node():
    b = _body()
    nid = _str(b, "id")
    if not any(k in b for k in _EDITABLE):
        raise Refuse("Nothing to edit: send one of " + ", ".join(_EDITABLE), 400)
    if "cost_override" in b and b["cost_override"] is not None:
        _int(b, "cost_override")
    if "grade" in b and b["grade"] not in tuple(GRADES):
        raise Refuse("grade must be one of S, A, B, C, D", 400)
    if "why" in b and not isinstance(b["why"], str):
        raise Refuse("why must be a string", 400)
    if "requires" in b and (not isinstance(b["requires"], list) or not all(isinstance(r, str) for r in b["requires"])):
        raise Refuse("requires must be a list of node ids", 400)
    if "requires_all" in b and not isinstance(b["requires_all"], bool):
        raise Refuse("requires_all must be true or false", 400)

    def go(c):
        L = _load(c)
        n = _node_by_id(L, nid)
        names = {x["id"]: x["name"] for x in L["nodes"]}
        new = {k: b[k] for k in _EDITABLE if k in b}
        if "requires" in new:
            req = list(dict.fromkeys(new["requires"]))
            bad = [r for r in req if r not in names or r == nid]
            if bad:
                raise Refuse(f"Unknown or self requirement: {', '.join(bad)}", 400)
            new["requires"] = req
        old = {k: n[k] for k in new}
        new = {k: v for k, v in new.items() if v != old[k]}
        old = {k: old[k] for k in new}
        if not new:
            return
        sets, args = [], []
        for k, v in new.items():
            if k == "requires":
                sets += ["requires_json=?", "requires_raw=?"]  # raw follows the edit, else an emptied list reads unresolved
                args += [json.dumps(v), ", ".join(names[r] for r in v)]
            elif k == "requires_all":
                sets.append("requires_all=?")
                args.append(int(v))
            else:
                sets.append(f"{k}=?")
                args.append(v)
        if "grade" in new or "why" in new:
            sets.append("grade_edited=1")
        if "requires" in new or "requires_all" in new:
            sets.append("requires_flag=0")
        c.execute(f"UPDATE node SET {', '.join(sets)} WHERE id=?", [*args, nid])  # noqa: S608  # literal column names or ? placeholders, values bound
        _log(c, "node_edit", id=nid, name=n["name"], old=old, new=new)
    return _mutate(go)


@bp.post("/api/gate")
def set_gate():
    b = _body()
    gate = _str(b, "gate")
    if not isinstance(b.get("on"), bool):
        raise Refuse("on must be true or false", 400)

    def go(c):
        gates = json.loads(c.execute("SELECT gates_json FROM state WHERE id=1").fetchone()[0] or "[]")
        new = sorted(set(gates) | {gate}) if b["on"] else [g for g in gates if g != gate]
        c.execute("UPDATE state SET gates_json=? WHERE id=1", (json.dumps(new),))
        _log(c, "gate_set", gate=gate, on=b["on"])
    return _mutate(go)


# ---- divinities

DIV_RESET_FEE = 20  # the Tier List's "spend 20 DP to reset"; whether the game takes it before or after the refund is unverified


def _div_log(c, kind: str, **detail) -> None:
    c.execute("INSERT INTO div_event (at, kind, detail_json) VALUES (?, ?, ?)", (db.now(), kind, json.dumps(detail)))


def _dp(c) -> int:
    return c.execute("SELECT dp_banked FROM state WHERE id=1").fetchone()[0]


def _div(c, did: str) -> dict:
    r = c.execute("SELECT * FROM divinity WHERE id=?", (did,)).fetchone()
    if r is None:
        raise Refuse(f"Unknown Divinity: {did}", 400)
    return dict(r)


@bp.post("/api/dp")
def set_dp():
    dp = _int(_body(), "dp")

    def go(c):
        old = _dp(c)
        c.execute("UPDATE state SET dp_banked=? WHERE id=1", (dp,))
        _div_log(c, "dp_set", old=old, new=dp)
    return _mutate(go)


@bp.post("/api/prestige")
def prestige():
    gained = _int(_body(), "dp")
    if gained < 1:
        raise Refuse("dp must be at least 1", 400)

    def go(c):
        old = _dp(c)
        if old + gained > 10**12:
            raise Refuse(f"{old} + {gained} DP is past the {10**12} limit")
        c.execute("UPDATE state SET dp_banked=? WHERE id=1", (old + gained,))
        _div_log(c, "prestige", gained=gained, dp_before=old, dp_after=old + gained)
    return _mutate(go)


@bp.post("/api/div/buy")
def div_buy():
    did = _str(_body(), "id")

    def go(c):
        d, dp = _div(c, did), _dp(c)
        if c.execute("SELECT 1 FROM div_owned WHERE divinity_id=?", (did,)).fetchone():
            raise Refuse(f"{d['name']} is already owned")
        if d["cost"] > dp:
            raise Refuse(f"{d['name']} costs {d['cost']} DP, you have {dp} ({d['cost'] - dp} short)")
        c.execute("INSERT INTO div_owned (divinity_id, bought_at, dp_cost) VALUES (?,?,?)", (did, db.now(), d["cost"]))
        c.execute("UPDATE state SET dp_banked=? WHERE id=1", (dp - d["cost"],))
        _div_log(c, "div_buy", id=did, name=d["name"], cost=d["cost"], dp_before=dp, dp_after=dp - d["cost"])
    return _mutate(go)


@bp.post("/api/div/undo")
def div_undo():
    did = _str(_body(), "id")

    def go(c):
        d, dp = _div(c, did), _dp(c)
        row = c.execute("SELECT dp_cost FROM div_owned WHERE divinity_id=?", (did,)).fetchone()
        if row is None:
            raise Refuse(f"{d['name']} is not owned")
        if dp + row[0] > 10**12:
            raise Refuse(f"Refunding {row[0]} DP would pass the {10**12} limit")
        c.execute("DELETE FROM div_owned WHERE divinity_id=?", (did,))
        c.execute("UPDATE state SET dp_banked=? WHERE id=1", (dp + row[0],))
        _div_log(c, "div_undo", id=did, name=d["name"], refund=row[0], dp_before=dp, dp_after=dp + row[0])
    return _mutate(go)


@bp.post("/api/div/reset")
def div_reset():
    _body(required=False)

    def go(c):
        dp = _dp(c)
        rows = c.execute("SELECT divinity_id, dp_cost FROM div_owned").fetchall()
        if not rows:
            raise Refuse("Nothing owned to reset")
        refund = sum(r[1] for r in rows)
        if dp + refund < DIV_RESET_FEE:
            raise Refuse(f"Reset costs {DIV_RESET_FEE} DP; the bank {dp} plus refunds {refund} is short")
        after = dp + refund - DIV_RESET_FEE
        if after > 10**12:
            raise Refuse(f"Refunding {refund} DP would pass the {10**12} limit")
        c.execute("DELETE FROM div_owned")
        c.execute("UPDATE state SET dp_banked=? WHERE id=1", (after,))
        _div_log(c, "div_reset", ids=[r[0] for r in rows], refunded=refund, fee=DIV_RESET_FEE, dp_before=dp, dp_after=after)
    return _mutate(go)
