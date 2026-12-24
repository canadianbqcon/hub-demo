"""Idle Slayer Hub blueprint, routes under /idleslayer: the page and its JSON API.

Every mutation is one write transaction (db.conn(write=True)) that changes rows and logs its event row;
it returns the full state, read after the save, or {error} with 400 (bad request) or 409 (refused by the rules).
"""

from __future__ import annotations

import json
import logging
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
TWICE = "base:giant-horde"  # the wiki lists Giant Horde twice; ua:giant-horde is the one on the tree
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
    if v > 2**53:  # the page holds numbers as JS doubles, exact to here; sqlite goes further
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
    for r in c.execute("SELECT * FROM node WHERE id != ? ORDER BY rowid", (TWICE,)):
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
    rows = [dict(r) for r in c.execute("SELECT * FROM owned")]
    reset = {n["id"]: n["reset"] for n in nodes}
    owned = engine.owned_ids(rows, s["ua_no"], reset)
    if engine.GOAL in owned:  # derived the same way: owning Astral Slayer opens the upgrades behind it
        s["gates"] = sorted(set(s["gates"]) | {"astral_slayer"})
    st = engine.statuses(nodes, owned, s["gates"])
    return {"nodes": nodes, "s": s, "rows": rows, "owned": owned, "st": st}


def _history(c) -> dict:
    """Events newest first, grouped by the ascension they happened in (detail.ascension_no);
    imported note lines and anything without one go under 'before'."""
    groups: dict = {}
    before = []
    for r in c.execute("SELECT * FROM event WHERE kind != 'sp_set' ORDER BY id DESC"):  # old typed balances: kept, not shown
        e = {"id": r["id"], "at": r["at"], "kind": r["kind"], "detail": json.loads(r["detail_json"] or "{}")}
        no = e["detail"].get("ascension_no")
        if r["kind"] == "note_import" or not isinstance(no, int):
            before.append(e)
        else:
            groups.setdefault(no, []).append(e)
    return {"groups": [{"ascension_no": n, "events": groups[n]} for n in sorted(groups, reverse=True)], "before": before}


def _plan(c, L: dict) -> dict:
    """The buy order to the next Ultra. Only the first Ultra run has one: the boost table in engine.py does not value
    what an Ultra gives back to buy. A fault here never takes the page down."""
    s = L["s"]
    if s["ua_no"] != 1:
        return {"off": "ultra"}
    try:
        try:
            elixir = c.execute("SELECT bought_at FROM div_owned WHERE divinity_id='minion-elixir'").fetchone()
        except sqlite3.OperationalError as e:
            if "no such table" not in str(e):
                raise
            elixir = None
        run = [r for r in L["rows"] if r["ua_no"] == s["ua_no"]]
        return engine.plan(L["nodes"], L["owned"], s["gates"], run, elixir["bought_at"] if elixir else None)
    except Exception:
        logging.getLogger(__name__).exception("idleslayer: the buy order could not be worked out")
        return {"off": "error"}


def _state(c) -> dict:
    L = _load(c)
    if not L["nodes"]:
        return {"empty": True}
    st, s = L["st"], L["s"]
    ranked = engine.ranked(L["nodes"], st)
    tree = []
    for n in L["nodes"]:
        tree.append({
            "id": n["id"], "name": n["name"], "phase": n["phase"], "section": n["section"],
            "gx": n["gx"], "gy": n["gy"], "sprite": n["sprite"], "status": st[n["id"]],
            "cost": engine.cost(n), "wiki_cost": n["wiki_cost"], "cost_override": n["cost_override"],
            "grade": n["grade"], "grade_edited": n["grade_edited"], "why": n["why"], "effect": n["effect"],
            "requires": n["requires"], "requires_all": n["requires_all"], "requires_flag": n["requires_flag"],
            "reset": n["reset"], "gate": n["gate"],
        })
    counts = list(st.values())
    # typed balances he had removed 2026-12-22 (SP and Divinity Points): the columns stay, nothing reads or writes them
    state = {**{k: v for k, v in s.items() if k not in ("sp_banked", "sp_as_of", "dp_banked")}, "owned_count": counts.count("owned"), "open_count": counts.count("open"), "total": len(counts)}
    return {"state": state, "headline": {"target": ranked[0]["name"] if ranked else None}, "ranked": ranked, "tree": tree, "history": _history(c),
            "divinities": _divinities(c), "plan": _plan(c, L)}


DIV_FIRST = "minion-elixir"  # leads the wiki tiers: x2.5 minion SP, the one Divinity that speeds up the tree


def _divinities(c) -> dict:
    """The Divinities tab block. {"empty": true} when the tables are missing (unmigrated db) or hold no rows,
    so the tree page still loads."""
    try:
        rows = [dict(r) for r in c.execute("SELECT * FROM divinity")]
        own = {r["divinity_id"]: dict(r) for r in c.execute("SELECT * FROM div_owned")}
    except sqlite3.OperationalError as e:
        if "no such" in str(e):
            return {"empty": True}
        raise
    if not rows:
        return {"empty": True}
    todo = sorted((r for r in rows if r["id"] not in own),  # DIV_FIRST, then by tier and rank; untiered last, cheapest first
                  key=lambda r: (r["id"] != DIV_FIRST, r["tier"] is None, r["tier"] or 0, r["tier_rank"] or 0, r["cost"], r["name"]))
    owned = sorted(({**r, "bought_at": own[r["id"]]["bought_at"], "dp_cost": own[r["id"]]["dp_cost"]}
                    for r in rows if r["id"] in own), key=lambda r: r["bought_at"])
    return {"ranked": todo, "owned": owned, "first": DIV_FIRST}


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
    """Run fn(c) in one write transaction, then answer with the full state from a second connection,
    so working out the plan never holds the write lock."""
    with db.conn(write=True) as c:
        fn(c)
    with db.conn() as c:
        return jsonify(_state(c))


def _node_by_id(L: dict, nid: str) -> dict:
    n = next((n for n in L["nodes"] if n["id"] == nid), None)
    if n is None:
        raise Refuse(f"Unknown node: {nid}", 400)
    return n


@bp.post("/api/buy")
def buy():
    nid = _str(_body(), "id")

    def go(c):
        L = _load(c)
        n = _node_by_id(L, nid)
        stat, price = L["st"][nid], engine.cost(n)
        if stat == "owned":
            raise Refuse(f"{n['name']} is already owned")
        if stat != "open":
            raise Refuse(f"{n['name']} is {stat}, not open")
        c.execute("INSERT INTO owned (node_id, ua_no, bought_at, ascension_no, sp_cost, source) VALUES (?,?,?,?,?,'page')",
                  (nid, L["s"]["ua_no"], db.now(), L["s"]["ascension_no"], price))
        _log(c, "buy", node_id=nid, name=n["name"], cost=price)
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
            raise Refuse(f"{n['name']} came from the note import, so it stays")
        deps = [d["name"] for d in L["nodes"] if d["id"] in L["owned"] and nid in d["requires"]
                and not engine._met(d, L["owned"] - {nid})]  # an any-of node another owned one still opens is no obstacle
        if deps:
            raise Refuse(f"{', '.join(deps)} owned and requires {n['name']}; undo that first")
        c.execute("DELETE FROM owned WHERE id=?", (row["id"],))
        _log(c, "unbuy", node_id=nid, name=n["name"], refund=row["sp_cost"] or 0)
    return _mutate(go)


@bp.post("/api/ascend")
def ascend():
    _body(required=False)

    def go(c):
        _log(c, "ascend", ascension_to=c.execute("SELECT ascension_no FROM state WHERE id=1").fetchone()[0] + 1)
        c.execute("UPDATE state SET ascension_no=ascension_no+1 WHERE id=1")
    return _mutate(go)


@bp.post("/api/ultra")
def ultra():
    _body(required=False)

    def go(c):
        s = dict(c.execute("SELECT * FROM state WHERE id=1").fetchone())
        marks = ",".join("?" * len(_STATE_KINDS))
        last = c.execute(f"SELECT kind FROM event WHERE kind IN ({marks}) ORDER BY id DESC LIMIT 1", _STATE_KINDS).fetchone()  # noqa: S608  # literal column names or ? placeholders, values bound
        if last is not None and last["kind"] == "ultra":  # a double tap would count two Ultras
            raise Refuse("Already Ultra Ascended; undo it or buy something first")
        _log(c, "ultra", ascension_no=s["ascension_no"], ua_no=s["ua_no"])
        c.execute("UPDATE state SET ua_no=ua_no+1 WHERE id=1")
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
        c.execute("UPDATE state SET ascension_no=?, ua_no=? WHERE id=1", (snap["ascension_no"], snap["ua_no"]))
        _log(c, "ultra_undo", undone_event=last["id"], ascension_no=snap["ascension_no"], ua_no=snap["ua_no"])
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


def _div_log(c, kind: str, **detail) -> None:
    c.execute("INSERT INTO div_event (at, kind, detail_json) VALUES (?, ?, ?)", (db.now(), kind, json.dumps(detail)))


def _div(c, did: str) -> dict:
    r = c.execute("SELECT * FROM divinity WHERE id=?", (did,)).fetchone()
    if r is None:
        raise Refuse(f"Unknown Divinity: {did}", 400)
    return dict(r)


@bp.post("/api/div/buy")
def div_buy():
    did = _str(_body(), "id")

    def go(c):
        d = _div(c, did)
        if c.execute("SELECT 1 FROM div_owned WHERE divinity_id=?", (did,)).fetchone():
            raise Refuse(f"{d['name']} is already owned")
        c.execute("INSERT INTO div_owned (divinity_id, bought_at, dp_cost) VALUES (?,?,?)", (did, db.now(), d["cost"]))
        _div_log(c, "div_buy", id=did, name=d["name"], cost=d["cost"])
    return _mutate(go)


@bp.post("/api/div/undo")
def div_undo():
    did = _str(_body(), "id")

    def go(c):
        d = _div(c, did)
        row = c.execute("SELECT dp_cost FROM div_owned WHERE divinity_id=?", (did,)).fetchone()
        if row is None:
            raise Refuse(f"{d['name']} is not owned")
        c.execute("DELETE FROM div_owned WHERE divinity_id=?", (did,))
        _div_log(c, "div_undo", id=did, name=d["name"], refund=row[0])
    return _mutate(go)


@bp.post("/api/div/reset")
def div_reset():
    _body(required=False)

    def go(c):
        rows = c.execute("SELECT divinity_id, dp_cost FROM div_owned").fetchall()
        if not rows:
            raise Refuse("Nothing owned to reset")
        c.execute("DELETE FROM div_owned")
        _div_log(c, "div_reset", ids=[r[0] for r in rows], refunded=sum(r[1] for r in rows))
    return _mutate(go)
