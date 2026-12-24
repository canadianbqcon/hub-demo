import datetime
import json
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

_HUB = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(_HUB), str(_HUB.parent)]  # hub (idleslayer pkg) and dashboard (sqlite_helpers)

from idleslayer import db as idb
from idleslayer import engine as eng

UP = "".join(p.read_text().split("-- +migrate down")[0]
             for p in sorted((Path(__file__).resolve().parents[3] / "db/migrations/idleslayer").glob("*.sql")))


def N(id, grade="C", cost=10, requires=(), all_=True, gate=None, reset="ua", raw=None, **kw):
    return {"id": id, "name": id.title(), "grade": grade, "why": kw.pop("why", ""), "wiki_cost": cost,
            "requires": list(requires), "requires_raw": ",".join(requires) if raw is None else raw,
            "requires_all": all_, "gate": gate, "reset": reset, **kw}


def st(nodes, owned=(), gates=()):
    return eng.statuses(nodes, set(owned), set(gates))


# statuses

def test_all_of_needs_every_requirement():
    ns = [N("a"), N("b"), N("c", requires=["a", "b"])]
    assert st(ns, {"a"})["c"] == "locked"
    assert st(ns, {"a", "b"})["c"] == "open"


def test_any_of_needs_one():
    ns = [N("a"), N("b"), N("c", requires=["a", "b"], all_=False)]
    assert st(ns, {"b"})["c"] == "open"
    assert st(ns)["c"] == "locked"


def test_no_requirements_is_open_and_owned_wins():
    ns = [N("a")]
    assert st(ns)["a"] == "open"
    assert st(ns, {"a"})["a"] == "owned"


def test_unresolved_requirement_stays_locked():
    ns = [N("a", requires=[], raw="Mystery Node")]
    assert st(ns)["a"] == "locked"
    ns = [N("b", requires=["ghost"])]  # id absent from the tree
    assert st(ns)["b"] == "locked"


def test_gated_node_never_open():
    ns = [N("a", gate="orchard")]
    assert st(ns)["a"] == "gated"
    assert st(ns, gates={"orchard"})["a"] == "open"
    ns = [N("a"), N("b", requires=["a"], gate="orchard")]
    assert st(ns, {"a"})["b"] == "gated"  # requirements met, gate not


# owned_ids and UA reset

def test_ua_reset_unowns_ua_nodes_astral_stays():
    rows = [{"node_id": "base", "ua_no": 0}, {"node_id": "astro", "ua_no": 0}]
    reset = {"base": "ua", "astro": "astral"}
    assert eng.owned_ids(rows, 0, reset) == {"base", "astro"}
    assert eng.owned_ids(rows, 1, reset) == {"astro"}
    assert eng.owned_ids(rows + [{"node_id": "base", "ua_no": 1}], 1, reset) == {"base", "astro"}


# ranking

def rank(ns, owned=(), gates=()):
    return eng.ranked(ns, st(ns, owned, gates))


def test_path_value_lifts_node_that_opens_s_now():
    ns = [N("pre", "C"), N("factory", "S", requires=["pre"])]
    r = rank(ns)
    assert [x["id"] for x in r] == ["pre", "factory"]  # factory sits where buying pre opens it
    assert r[1]["locked"] and r[1]["after"] == "Pre"
    assert r[0]["eff_grade"] == "S" and r[0]["grade"] == "C"
    assert r[0]["why"] == "opens Factory (S)"


def test_no_lift_when_other_requirement_missing():
    ns = [N("a", "C"), N("b", "C"), N("factory", "S", requires=["a", "b"])]
    r = {x["id"]: x for x in rank(ns)}
    assert r["a"]["eff_grade"] == "C" and "opens" not in r["a"]["why"]
    assert "toward Factory" in r["a"]["why"]


def test_no_lift_two_steps_away():
    ns = [N("a", "C", why="meh"), N("mid", "D", requires=["a"]), N("factory", "S", requires=["mid"])]
    r = rank(ns)
    assert [x["id"] for x in r] == ["a", "mid", "factory"]
    assert r[0]["eff_grade"] == "C"
    assert r[0]["why"] == "meh; toward Factory"


def test_lift_only_when_higher():
    ns = [N("a", "A", why="own"), N("b", "C", requires=["a"])]
    r = rank(ns)
    assert r[0]["eff_grade"] == "A" and r[0]["why"] == "own; toward B"


def test_lift_not_applied_through_gated_node():
    ns = [N("a", "C"), N("x", "S", requires=["a"], gate="orchard")]
    assert rank(ns)[0]["eff_grade"] == "C"


def test_ranked_order_and_ties():
    ns = [N("d1", "D", 1), N("s1", "S", 50), N("a_cheap", "A", 5), N("a_dear", "A", 9),
          N("b_tie_z", "B", 7), N("b_tie_a", "B", 7), N("owned", "S", 1)]
    r = rank(ns, owned={"owned"})
    assert [x["id"] for x in r] == ["s1", "a_cheap", "a_dear", "b_tie_a", "b_tie_z", "d1"]


def test_effective_grade_before_own_grade():
    ns = [N("lifted", "D", 99), N("tgt", "S", requires=["lifted"]), N("plain", "A", 1)]
    assert [x["id"] for x in rank(ns)] == ["lifted", "tgt", "plain"]


def test_buying_row_one_never_reorders_the_rest():
    # his 2026-12-14 report: buying row 1 opened an S that jumped over the row 2 he had already bought
    ns = [N("a", "A", 5), N("b", "A", 6), N("hidden", "S", 50, requires=["a"]), N("c", "C", 1, requires=["b"])]
    before = [x["id"] for x in rank(ns)]
    assert before[:2] == ["a", "hidden"]  # the S is shown at its real spot before he buys anything
    assert [x["id"] for x in rank(ns, owned={"a"})] == before[1:]


def test_cost_override_wins():
    assert rank([N("p", "B", 12, cost_override=20)])[0]["cost"] == 20


# store

@pytest.fixture
def c(tmp_path):
    p = tmp_path / "idleslayer.db"
    idb.init(p)
    with sqlite3.connect(p) as raw:
        raw.executescript(UP)
    return p


def _node(c, id="a", **kw):
    row = {"id": id, "phase": "base", "section": "s", "name": id, "wiki_cost": 1, "reset": "ua", "grade": "C", **kw}
    c.execute(f"INSERT INTO node ({','.join(row)}) VALUES ({','.join('?' * len(row))})", list(row.values()))


def test_migration_makes_four_tables_and_state_row():
    m = sqlite3.connect(":memory:")
    m.executescript(UP)
    names = {r[0] for r in m.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
    assert names == {"node", "state", "owned", "event", "divinity", "div_owned", "div_event"}
    assert m.execute("SELECT sp_banked, ascension_no, ua_no, dp_banked FROM state").fetchall() == [(0, 0, 0, 0)]
    for f in ("002_divinities.sql", "001_init.sql"):
        m.executescript((MIG / f).read_text().split("-- +migrate down")[1])
    assert not m.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall()


MIG = Path(__file__).resolve().parents[3] / "db/migrations/idleslayer"


def _up(f):
    return (MIG / f).read_text().split("-- +migrate down")[0]


def test_migration_002_keeps_tree_data():
    m = sqlite3.connect(":memory:")
    m.executescript(_up("001_init.sql"))
    m.execute("INSERT INTO node (id, phase, section, name, wiki_cost, reset, grade) VALUES ('a','base','s','A',1,'ua','C')")
    m.execute("INSERT INTO owned (node_id, ua_no, bought_at, source) VALUES ('a', 0, 't', 'page')")
    m.executemany("INSERT INTO event (at, kind) VALUES ('t', ?)", [("buy",), ("sp_set",)])
    q = "SELECT (SELECT COUNT(*) FROM node), (SELECT COUNT(*) FROM owned), (SELECT COUNT(*) FROM event), (SELECT MAX(id) FROM event)"
    before = m.execute(q).fetchone()
    m.executescript(_up("002_divinities.sql"))
    assert m.execute(q).fetchone() == before == (1, 1, 2, 2)
    assert m.execute("SELECT dp_banked FROM state").fetchone() == (0,)


def test_div_event_kind_check():
    m = sqlite3.connect(":memory:")
    m.executescript(UP)
    m.execute("INSERT INTO div_event (at, kind) VALUES ('t', 'div_buy')")
    with pytest.raises(sqlite3.IntegrityError):
        m.execute("INSERT INTO div_event (at, kind) VALUES ('t', 'buy')")
    with pytest.raises(sqlite3.IntegrityError):
        m.execute("UPDATE state SET dp_banked = -1")


def test_node_position_nullable_and_checks(c):
    with idb.conn(write=True) as k:
        _node(k, "a")
        _node(k, "b", gx=12.5, gy=40.0)
    with idb.conn() as k:
        rows = {r["id"]: (r["gx"], r["gy"]) for r in k.execute("SELECT * FROM node")}
    assert rows == {"a": (None, None), "b": (12.5, 40.0)}
    for bad in ({"grade": "E"}, {"wiki_cost": -1}, {"reset": "x"}, {"cost_override": -2}):
        with pytest.raises(sqlite3.IntegrityError):
            with idb.conn(write=True) as k:
                _node(k, "bad", **bad)


def test_owned_unique_per_ua_and_state_singleton(c):
    with idb.conn(write=True) as k:
        _node(k)
        k.execute("INSERT INTO owned (node_id, ua_no, bought_at, source) VALUES ('a', 0, 't', 'page')")
        k.execute("INSERT INTO owned (node_id, ua_no, bought_at, source) VALUES ('a', 1, 't', 'page')")
    with pytest.raises(sqlite3.IntegrityError):
        with idb.conn(write=True) as k:
            k.execute("INSERT INTO owned (node_id, ua_no, bought_at, source) VALUES ('a', 0, 't', 'page')")
    with pytest.raises(sqlite3.IntegrityError):
        with idb.conn(write=True) as k:
            k.execute("INSERT INTO state (id) VALUES (2)")
    with pytest.raises(sqlite3.IntegrityError):
        with idb.conn(write=True) as k:
            k.execute("UPDATE state SET sp_banked = -1")


def test_conn_rolls_back_on_error_and_commits_on_success(c):
    with pytest.raises(RuntimeError):
        with idb.conn(write=True) as k:
            _node(k, "gone")
            raise RuntimeError
    with idb.conn(write=True) as k:
        _node(k, "kept")
        k.execute("INSERT INTO event (at, kind) VALUES ('t', 'buy')")
    with idb.conn() as k:
        assert [r["id"] for r in k.execute("SELECT id FROM node")] == ["kept"]
        assert k.execute("SELECT COUNT(*) FROM event").fetchone()[0] == 1


# API (Flask test client on a tmp db with a five-node tree)

import json

from flask import Flask

from idleslayer import api


def _tree(k):
    _node(k, "a", name="Alpha", wiki_cost=10, grade="C", gx=1, gy=2, sprite="Alpha.png", requires_json="[]")
    _node(k, "b", name="Beta", wiki_cost=20, grade="A", requires_json='["a"]', requires_raw="Alpha")
    _node(k, "c", name="Gamma", wiki_cost=30, grade="S", requires_json='["a","b"]', requires_raw="Alpha,Beta", requires_flag=1)
    _node(k, "d", name="Delta", wiki_cost=5, grade="B", reset="astral", gate="orchard")
    _node(k, "e", name="Epsilon", wiki_cost=100, grade="D")


@pytest.fixture
def cl(c):
    with idb.conn(write=True) as k:
        _tree(k)
    app = Flask(__name__)
    app.register_blueprint(api.bp)
    return app.test_client()


def post(cl, path, body=None):
    r = cl.post("/idleslayer/api/" + path, json=body)
    return r.status_code, r.get_json()


def state(cl):
    return cl.get("/idleslayer/api/state").get_json()


def tree(cl):
    return {n["id"]: n for n in state(cl)["tree"]}


def events(kind=None):
    with idb.conn() as k:
        q = "SELECT kind, detail_json FROM event" + (" WHERE kind=?" if kind else "") + " ORDER BY id"
        return [(r["kind"], json.loads(r["detail_json"])) for r in k.execute(q, [kind] if kind else [])]


def test_state_shape_and_tree_items(cl):
    s = state(cl)
    assert set(s) == {"state", "headline", "ranked", "tree", "history", "divinities", "plan"}
    assert s["divinities"] == {"empty": True}  # the tree-only fixture has no divinity rows
    assert "sp_banked" not in s["state"] and s["state"]["gates"] == []
    a = tree(cl)["a"]
    for key in ("gx", "gy", "sprite", "status", "cost", "grade", "why", "requires", "effect", "name", "requires_all"):
        assert key in a
    assert (a["gx"], a["gy"], a["sprite"], a["status"], a["cost"]) == (1, 2, "Alpha.png", "open", 10)
    t = tree(cl)
    assert (t["b"]["status"], t["c"]["status"], t["d"]["status"], t["e"]["status"]) == ("locked", "locked", "gated", "open")
    assert [r["id"] for r in s["ranked"]][0] == "a"  # a opens b (A), lifted over e (D)
    assert s["headline"]["target"] == "Alpha"


def test_empty_state(tmp_path):
    p = tmp_path / "e.db"
    idb.init(p)
    with sqlite3.connect(p) as raw:
        raw.executescript(UP)
    app = Flask(__name__)
    app.register_blueprint(api.bp)
    assert app.test_client().get("/idleslayer/api/state").get_json() == {"empty": True}


def test_missing_db_is_empty_and_never_created(tmp_path):
    p = tmp_path / "none.db"
    idb.init(p)
    app = Flask(__name__)
    app.register_blueprint(api.bp)
    cl = app.test_client()
    assert cl.get("/idleslayer/api/state").get_json() == {"empty": True}
    assert cl.post("/idleslayer/api/ascend").status_code == 409
    assert not p.exists()


def test_buy_needs_no_balance_and_stores_sp_cost(cl):
    with idb.conn(write=True) as k:
        k.execute("UPDATE node SET cost_override=15 WHERE id='a'")
    code, s = post(cl, "buy", {"id": "a"})
    assert code == 200
    assert tree(cl)["a"]["status"] == "owned" and tree(cl)["b"]["status"] == "open"
    with idb.conn() as k:
        row = k.execute("SELECT * FROM owned WHERE node_id='a'").fetchone()
    assert (row["sp_cost"], row["source"], row["ua_no"], row["ascension_no"]) == (15, "page", 0, 0)
    assert [e[0] for e in events()] == ["buy"] and events("buy")[0][1]["node_id"] == "a"


def test_buy_refused_owned_locked_gated_unknown(cl):
    assert post(cl, "buy", {"id": "a"})[0] == 200
    assert post(cl, "buy", {"id": "a"})[0] == 409  # double buy
    assert post(cl, "buy", {"id": "c"})[0] == 409  # locked
    assert post(cl, "buy", {"id": "d"})[0] == 409  # gated
    assert post(cl, "buy", {"id": "nope"})[0] == 400
    assert len(events("buy")) == 1  # refusals log nothing


def test_unbuy_and_refusals(cl):
    post(cl, "buy", {"id": "a"})
    post(cl, "buy", {"id": "b"})
    code, body = post(cl, "unbuy", {"id": "a"})
    assert code == 409 and "Beta" in body["error"]  # dependent owned
    code, s = post(cl, "unbuy", {"id": "b"})
    assert code == 200 and tree(cl)["b"]["status"] == "open"
    assert post(cl, "unbuy", {"id": "b"})[0] == 409  # not owned
    with idb.conn(write=True) as k:
        k.execute("INSERT INTO owned (node_id, ua_no, bought_at, source) VALUES ('e', 0, 't', 'note-import')")
    assert post(cl, "unbuy", {"id": "e"})[0] == 409  # note import
    assert tree(cl)["e"]["status"] == "owned"
    assert [e[1]["refund"] for e in events("unbuy")] == [20]


def test_ascend_bumps_counter(cl):
    code, s = post(cl, "ascend")
    assert code == 200 and s["state"]["ascension_no"] == 1
    assert events("ascend")[0][1]["ascension_to"] == 1
    post(cl, "buy", {"id": "a"})
    with idb.conn() as k:
        assert k.execute("SELECT ascension_no FROM owned").fetchone()[0] == 1


def test_ultra_snapshots_resets_and_undo_restores(cl):
    post(cl, "gate", {"gate": "orchard", "on": True})
    post(cl, "buy", {"id": "a"})
    post(cl, "buy", {"id": "d"})
    post(cl, "ascend")
    before = state(cl)["state"]
    code, s = post(cl, "ultra")
    assert code == 200 and s["state"]["ua_no"] == 1
    t = tree(cl)
    assert t["a"]["status"] == "open" and t["d"]["status"] == "owned"  # ua unowned, astral stays
    snap = events("ultra")[0][1]
    assert (snap["ascension_no"], snap["ua_no"]) == (before["ascension_no"], 0)
    code, s = post(cl, "ultra/undo")
    assert code == 200
    assert {k: s["state"][k] for k in ("ascension_no", "ua_no")} == \
        {k: before[k] for k in ("ascension_no", "ua_no")}
    assert tree(cl)["a"]["status"] == "owned"
    assert post(cl, "ultra/undo")[0] == 409  # already undone


def test_ultra_undo_refused_after_buy_or_without_ultra(cl):
    assert post(cl, "ultra/undo")[0] == 409
    post(cl, "ultra")
    assert post(cl, "buy", {"id": "a"})[0] == 200
    code, body = post(cl, "ultra/undo")
    assert code == 409 and "error" in body
    assert state(cl)["state"]["ua_no"] == 1


def test_node_edit_logs_old_and_new(cl):
    code, s = post(cl, "node", {"id": "c", "cost_override": 25, "grade": "B", "why": "mine", "requires": ["a"], "requires_all": False})
    assert code == 200
    n = tree(cl)["c"]
    assert (n["cost"], n["cost_override"], n["wiki_cost"], n["grade"], n["why"]) == (25, 25, 30, "B", "mine")
    assert (n["requires"], n["requires_all"], n["requires_flag"], n["grade_edited"]) == (["a"], False, 0, True)
    kind, d = events("node_edit")[0]
    assert d["id"] == "c" and d["old"]["grade"] == "S" and d["new"]["grade"] == "B"
    assert d["old"]["cost_override"] is None and d["new"]["cost_override"] == 25
    assert d["old"]["requires"] == ["a", "b"] and d["new"]["requires"] == ["a"]
    post(cl, "node", {"id": "c", "cost_override": None})
    assert tree(cl)["c"]["cost"] == 30


def test_node_edit_validation(cl):
    for body in ({"id": "c", "grade": "E"}, {"id": "c", "requires": ["ghost"]}, {"id": "c", "requires": ["c"]},
                 {"id": "c", "cost_override": -1}, {"id": "c", "why": 5}, {"id": "c", "requires_all": "yes"},
                 {"id": "zzz", "grade": "A"}, {"id": "c"}):
        assert post(cl, "node", body)[0] == 400, body
    assert events("node_edit") == []


def test_node_edit_to_no_requirements_opens_it(cl):
    post(cl, "node", {"id": "c", "requires": []})
    assert tree(cl)["c"]["status"] == "open"


def test_gate_toggle(cl):
    code, s = post(cl, "gate", {"gate": "orchard", "on": True})
    assert code == 200 and s["state"]["gates"] == ["orchard"] and tree(cl)["d"]["status"] == "open"
    code, s = post(cl, "gate", {"gate": "orchard", "on": False})
    assert s["state"]["gates"] == [] and tree(cl)["d"]["status"] == "gated"
    assert [e[1]["on"] for e in events("gate_set")] == [True, False]


def test_ultra_ascend_opens_ultra_gate_and_undo_closes_it(cl):
    with idb.conn(write=True) as k:
        _node(k, "u", name="Upsilon", wiki_cost=5, grade="S", gate="ultra_ascended")
    assert tree(cl)["u"]["status"] == "gated"
    code, s = post(cl, "ultra")
    assert code == 200 and "ultra_ascended" in s["state"]["gates"] and tree(cl)["u"]["status"] == "open"
    post(cl, "ultra/undo")
    assert tree(cl)["u"]["status"] == "gated"


def test_bank_route_is_gone_and_old_balances_stay_out_of_history(cl):
    assert cl.post("/idleslayer/api/sp", json={"sp": 5}).status_code == 404
    with idb.conn(write=True) as k:
        k.execute("INSERT INTO event (at, kind, detail_json) VALUES ('t', 'sp_set', '{\"old\": 1, \"new\": 2, \"ascension_no\": 0}')")
    assert state(cl)["history"] == {"groups": [], "before": []}


@pytest.mark.parametrize("path,body", [
    ("buy", [1]), ("buy", {}), ("buy", {"id": 5}), ("unbuy", {"id": None}), ("unbuy", "a"),
    ("ascend", [1]), ("ascend", "x"),
    ("gate", {"gate": 3, "on": True}), ("gate", {"gate": "x", "on": "y"}), ("gate", {"gate": "", "on": True}), ("gate", [1]),
    ("node", [1]), ("node", {"id": 1}),
    ("ultra", [1]), ("ultra/undo", "x"),
])
def test_bad_bodies_give_400_and_change_nothing(cl, path, body):
    before = state(cl)
    code, out = post(cl, path, body)
    assert code == 400 and "error" in out
    assert state(cl) == before
    assert events() == []


def test_history_grouped_by_ascension_with_imports_before(cl):
    with idb.conn(write=True) as k:
        k.execute("INSERT INTO event (at, kind, detail_json) VALUES ('2026-10-26T00:00:00Z', 'note_import', '{\"line\": \"old\"}')")
    post(cl, "buy", {"id": "a"})
    post(cl, "ascend")
    post(cl, "buy", {"id": "b"})
    h = state(cl)["history"]
    assert [e["detail"]["line"] for e in h["before"]] == ["old"]
    nos = [g["ascension_no"] for g in h["groups"]]
    assert nos == sorted(nos, reverse=True) and set(nos) == {0, 1}
    g1 = next(g for g in h["groups"] if g["ascension_no"] == 1)
    assert [e["kind"] for e in g1["events"]] == ["buy"]


def test_mutation_is_one_transaction(cl, monkeypatch):
    """A failure after the owned insert rolls everything back: no owned row, no event."""
    def boom(*a, **k):
        raise sqlite3.OperationalError("disk")
    monkeypatch.setattr(api, "_log", boom)
    assert post(cl, "buy", {"id": "a"})[0] == 500
    monkeypatch.undo()
    with idb.conn() as k:
        assert k.execute("SELECT COUNT(*) FROM owned").fetchone()[0] == 0


# page

def test_page_serves_shell_and_script(cl):
    r = cl.get("/idleslayer/")
    assert r.status_code == 200
    assert b"idleslayer.jsx" in r.data


def test_script_has_crafting_tab_and_prestige_rule(cl):
    js = cl.get("/idleslayer/static/idleslayer.jsx").data
    assert b'"#crafting"' in js and b"function CraftTab" in js
    assert b"window.prestigeRule = prestigeRule" in js


def test_script_has_the_buy_order(cl):
    js = cl.get("/idleslayer/static/idleslayer.jsx").get_data(as_text=True)
    for want in ("planView", "est. +", "Grade list", "Then: toward"):
        assert want in js, want


_VIEW = """
const crit = ["c1", "c2", "c3"], ids = ["n1", "n2", ...crit, "f1", "ramen", "stew", "f2", "rage", "g1", "astral", "z1"];
const stage = {n1: 0, n2: 0, c1: 0, c2: 0, c3: 0, f1: 1, ramen: 1, stew: 1, f2: 2, rage: 2, g1: 3, astral: 3, z1: 4};
const base = (own = [], drop = []) => ({
  state: {ua_no: 1},
  tree: ["b1", "b2", "b3", "b4", ...ids].map((id) => ({id, name: id, cost: 10, status: id[0] === "b" || own.includes(id) ? "owned" : "open",
    ...(own.includes(id) ? {ticked: own.indexOf(id) + 1} : {})})),
  plan: {goal: "astral", before: ["b1", "b2", "b3", "b4"],
    milestones: [["Critical hits", crit], ["Ramen and Stew", ["ramen", "stew"]], ["Rage Mode", ["rage"]], ["Astral Slayer", ["astral"]], ["the Ultra", []]]
      .map(([name, need]) => ({name, need, done: false, reached: true})),
    rows: ids.filter((i) => !drop.includes(i)).map((id) => ({id, stage: stage[id], after: null, gate_for: null, gain: null, verdict: id[0] === "n" ? "now" : id === "astral" ? "goal" : "way"}))}});
const id = (l) => l.map((x) => (x.more ? "+" + x.more : x.id)).join(" ");
const show = (v) => v && {before: v.before.join(" "), now: id(v.now), save: v.saveFor && v.saveFor.id, next: v.next.name + ": " + id(v.next.rows),
  then: v.then && v.then.name + ": " + id(v.then.rows), after: id(v.after), lit: v.lit.join(" "), kind: v.kind};
const off = base(); off.plan = {off: "error"};
const cheap = base(); cheap.plan.rows.forEach((r) => { if (crit.includes(r.id)) r.verdict = "now"; });
const second = base(); second.state.ua_no = 2;
console.log(JSON.stringify([show(planView(base())), show(planView(base(["n2", "n1", ...crit]))), show(planView(base([], ["n1", "n2"]))), planView(off), planView(second), show(planView(cheap))]));
"""


def test_plan_view():
    """What the bar and shelves show, from the page's own function run in node."""
    src = (Path(__file__).parent / "frontend/static/idleslayer.jsx").read_text()
    fn = src.split("/* planView: start */")[1].split("/* planView: end */")[0]
    today, ticked, dear, off, second, cheap = json.loads(subprocess.run(["node", "-e", fn + _VIEW], capture_output=True, text=True, check=True).stdout)
    assert today["now"] == "n1 n2" and today["save"] is None and today["before"] == "b1 b2 b3 b4"
    assert today["next"] == "Critical hits: c1 c2 c3" and today["then"] == "Ramen and Stew: f1 ramen stew"
    assert today["after"] == "c1 c2 c3 +2 stew +1 rage +1 astral"
    assert "z1" not in today["lit"] and today["lit"].endswith("astral")  # nothing past the goal is lit
    assert [today["kind"][i] for i in ("n1", "c1", "stew", "astral")] == ["now", "next", "late", "goal"]
    # ticked on screen, the Hub's order not back yet
    assert ticked["now"] == "" and ticked["save"] == "f1" and ticked["before"] == "n1 c1 c2 c3"
    assert ticked["next"] == "Ramen and Stew: f1 ramen stew" and ticked["then"] == "Rage Mode: f2 rage"
    assert ticked["after"] == "ramen stew +1 rage +1 astral"  # f1 stands under Save for, not twice
    assert dear["save"] == "c1" and dear["after"].startswith("c2 c3 +2 stew")
    assert off is None and second is None
    assert cheap["next"].startswith("Ramen and Stew") and cheap["then"].startswith("Rage Mode")  # the crits all stand under Now


def test_page_serves_sprite(cl):
    assert cl.get("/idleslayer/static/sprites/Factory.png").status_code == 200


def test_review_regressions(tmp_path, monkeypatch):
    """Gate findings: huge ints refused, double Ultra refused, SP edit blocks Ultra undo, strict note heading."""
    import pytest
    from idleslayer import api, seed
    with pytest.raises(api.Refuse):
        api._int({"sp": 2**63}, "sp")
    assert api._int({"sp": 10**12}, "sp") == 10**12
    assert "sp_set" in api._STATE_KINDS
    bad = tmp_path / "n.md"
    bad.write_text("no heading here")
    with pytest.raises(seed.SeedError):
        seed._note_lines(bad)


# Divinities

_DIVS = [("wind-waker", "Wind Waker", 200, 1, 1), ("ultra-instinct", "Ultra Instinct", 150, 1, 2),
         ("big-troubles", "Big Troubles", 30, 2, 1), ("loose", "Loose One", 10, None, None),
         ("minion-elixir", "Minion Elixir", 190, 3, 5)]


@pytest.fixture
def dcl(cl):
    with idb.conn(write=True) as k:
        for i, n, cost, tier, rk in _DIVS:
            k.execute("INSERT INTO divinity (id, name, cost, tier, tier_rank) VALUES (?,?,?,?,?)", (i, n, cost, tier, rk))
    return cl


def div(cl):
    return state(cl)["divinities"]


def devents(kind=None):
    with idb.conn() as k:
        q = "SELECT kind, detail_json FROM div_event" + (" WHERE kind=?" if kind else "") + " ORDER BY id"
        return [(r["kind"], json.loads(r["detail_json"])) for r in k.execute(q, [kind] if kind else [])]


def test_div_order_is_minion_elixir_then_tier_then_untiered(dcl):
    d = div(dcl)
    assert set(d) == {"ranked", "owned", "first"} and d["owned"] == []  # no Divinity Points balance anywhere
    assert "dp_banked" not in state(dcl)["state"]
    assert [r["id"] for r in d["ranked"]] == ["minion-elixir", "wind-waker", "ultra-instinct", "big-troubles", "loose"]


def test_div_buy_needs_no_balance(dcl):
    for i in ("wind-waker", "minion-elixir", "ultra-instinct"):  # 540 DP of buys with nothing typed
        assert post(dcl, "div/buy", {"id": i})[0] == 200
    assert {o["id"] for o in div(dcl)["owned"]} == {"wind-waker", "minion-elixir", "ultra-instinct"}
    assert [r["id"] for r in div(dcl)["ranked"]] == ["big-troubles", "loose"]
    assert devents("div_buy")[0][1] == {"id": "wind-waker", "name": "Wind Waker", "cost": 200}


def test_div_buy_refusals(dcl):
    post(dcl, "div/buy", {"id": "wind-waker"})
    assert post(dcl, "div/buy", {"id": "wind-waker"})[0] == 409
    assert post(dcl, "div/buy", {"id": "nope"})[0] == 400
    assert post(dcl, "div/buy", {})[0] == 400
    assert len(devents("div_buy")) == 1


def test_div_undo_refunds_stored_cost(dcl):
    post(dcl, "div/buy", {"id": "wind-waker"})
    with idb.conn(write=True) as k:
        k.execute("UPDATE divinity SET cost=999 WHERE id='wind-waker'")  # a later wiki fix must not change the refund
    code, s = post(dcl, "div/undo", {"id": "wind-waker"})
    assert code == 200 and s["divinities"]["owned"] == [] and devents("div_undo")[0][1]["refund"] == 200
    assert post(dcl, "div/undo", {"id": "wind-waker"})[0] == 409
    assert post(dcl, "div/undo", {"id": "nope"})[0] == 400


def test_typed_dp_routes_are_gone(dcl):
    for path in ("dp", "prestige"):
        assert dcl.post(f"/idleslayer/api/{path}", json={"dp": 5}).status_code == 404


def test_div_reset_clears_the_record(dcl):
    assert post(dcl, "div/reset")[0] == 409  # nothing owned
    post(dcl, "div/buy", {"id": "wind-waker"})
    post(dcl, "div/buy", {"id": "loose"})
    code, s = post(dcl, "div/reset")
    assert code == 200 and s["divinities"]["owned"] == []
    assert devents("div_reset")[0][1] == {"ids": ["wind-waker", "loose"], "refunded": 210}


def test_div_div_buy_leaves_tree_state_alone(dcl):
    before = state(dcl)
    after = post(dcl, "div/buy", {"id": "wind-waker"})[1]
    for k in ("ranked", "tree", "history", "state"):
        assert after[k] == before[k]


def test_div_block_is_empty_when_table_missing(c):
    with idb.conn(write=True) as k:
        _tree(k)
        k.execute("ALTER TABLE state DROP COLUMN dp_banked")
        k.execute("DROP TABLE div_event")
        k.execute("DROP TABLE div_owned")
        k.execute("DROP TABLE divinity")
    app = Flask(__name__)
    app.register_blueprint(api.bp)
    s = app.test_client().get("/idleslayer/api/state").get_json()
    assert s["divinities"] == {"empty": True} and "tree" in s


def test_unbuy_allows_an_any_of_node_another_owned_one_still_opens(cl):
    with idb.conn(write=True) as k:
        for i in ("p", "q"):
            _node(k, i)
        _node(k, "either", requires_json='["p","q"]', requires_raw="p or q", requires_all=0)
    for i in ("p", "q", "either"):
        assert post(cl, "buy", {"id": i})[0] == 200
    assert post(cl, "unbuy", {"id": "p"})[0] == 200
    code, r = post(cl, "unbuy", {"id": "q"})  # the last one that opens it
    assert code != 200 and "either" in str(r)


# the plan: income, buy order, plan block

CRITS = ["base:critical-practice", "base:critical-study", "base:critical-training"]
AS, IP = "ua:astral-slayer", "ua:inner-power"
MEAN = (0.6e6 * 3.4e6) ** .5  # income with no usable tick and no soul boost


def plan_tree(goal_cost=1_000_000, **change):
    ns = [*(N(i, cost=350_000) for i in CRITS),
          N("base:ramen", cost=200_000), N("base:stew", cost=300_000, requires=["base:ramen"]),
          N("ua:rage-mode", cost=500_000, requires=["base:stew"]),
          N(IP, cost=100_000), N("door", cost=200_000),
          N(AS, cost=goal_cost, requires=[IP, "door"]),
          N("keeper", cost=5_000_000, requires=[AS], gate="astral_slayer", reset="astral"),
          N("extra", cost=4_000_000)]
    return [n | change.get(n["id"].split(":")[-1].replace("-", "_"), {}) for n in ns]


def tick(node_id, day, sp):  # day: fraction of days after 2026-12-01
    t = datetime.datetime(2026, 12, 1) + datetime.timedelta(days=day)
    return {"node_id": node_id, "ua_no": 1, "bought_at": t.strftime("%Y-%m-%dT%H:%M:%SZ"), "sp_cost": sp}


def plan(ns=None, owned=(), rows=()):
    return eng.plan(ns or plan_tree(), set(owned), set(), list(rows))


def by_id(p):
    return {r["id"]: r for r in p["rows"]}


def ms(p):
    return [(m["name"], m["done"], m["reached"]) for m in p["milestones"]]


def test_plan_rows_are_open_when_their_turn_comes():
    ns, own, gates = plan_tree(), set(), set()
    ids = [r["id"] for r in plan(ns)["rows"]]
    assert sorted(ids) == sorted(n["id"] for n in ns)
    for i in ids:
        assert eng.statuses(ns, own, gates)[i] == "open", i
        own.add(i)
        gates |= {"astral_slayer"} if i == AS else set()


def test_plan_replay_ticking_the_first_row():
    ns, own, gates, rows = plan_tree(), set(), set(), []
    for step in range(len(ns)):
        q = eng.plan(ns, own, gates, rows)["rows"][0]
        assert eng.statuses(ns, own, gates)[q["id"]] == "open", q
        own.add(q["id"])
        rows.append(tick(q["id"], step, next(eng.cost(n) for n in ns if n["id"] == q["id"])))
        gates |= {"astral_slayer"} if q["id"] == AS else set()
    assert eng.plan(ns, own, gates, rows)["rows"] == []


def test_income_without_a_usable_window_is_the_scaled_mean():
    assert eng.GOAL == AS
    assert eng.income([], set()) == pytest.approx(MEAN)
    one = [tick("a", 0, 100), tick("b", .1, 100)]
    assert eng.income(one, set()) == pytest.approx(MEAN)
    boost = eng.souls(set(CRITS)) / eng.souls(set())
    assert boost > 1.1
    assert eng.income(one, set(CRITS)) == pytest.approx(MEAN * boost)


@pytest.mark.parametrize("sp, held", [(100_000_000, 3.4e6), (1_000_000, 0.6e6)])
def test_income_held_inside_the_believable_range(sp, held):
    rows = [tick("a", 0, sp), tick("b", 20, sp), tick("c", 22, sp)]
    assert eng.income(rows, set()) == pytest.approx(held)


def test_income_sessions_do_not_chain():
    rows = [tick("a", -1, 300_000), *(tick(f"n{h}", h / 24, 300_000) for h in range(0, 30, 5))]
    # windows: 1.2M over 20 h and 1.8M over 49 h; chained into one session there would be one window
    assert eng.income(rows, set()) == pytest.approx((1.2e6 * 24 / 20 * 1.8e6 * 24 / 49) ** .5)


def test_income_takes_minion_pay_off_only_after_inner_power():
    def inc(second, elixir_at=None):
        rows = [tick("a", 0, 1_000_000), tick(second, 1, 2_000_000), tick("c", 2, 2_000_000)]
        return eng.income(rows, set(), elixir_at)
    assert inc("b") == pytest.approx(2e6)
    # ticked on day 1: only the day 1 to 2 stretch pays, 4.5% of the 3M spent by then
    assert inc(IP) == pytest.approx((1_865_000 * (4_000_000 - 135_000) / 2) ** .5)
    assert inc(IP, "2026-12-01T12:00:00Z") == pytest.approx(((2e6 - 337_500) * (4e6 - 337_500) / 2) ** .5)


def test_plan_ends_without_inner_power():
    ns = [n for n in plan_tree(astral_slayer={"requires": ["door"]}) if n["id"] != IP]
    p = plan(ns)
    assert sorted(r["id"] for r in p["rows"]) == sorted(n["id"] for n in ns)
    assert ("Astral Slayer", False, True) in ms(p)


def test_plan_unreachable_goal_stands_after_the_ultra():
    p = plan(plan_tree(astral_slayer={"requires": [], "requires_raw": "nothing"}))
    assert ms(p)[-2:] == [("the Ultra", False, True), ("Astral Slayer", False, False)]
    assert AS not in by_id(p) and "extra" in by_id(p)


def test_plan_half_reachable_milestone_is_not_reached():
    p = plan(plan_tree(stew={"requires": [], "requires_raw": "nothing"}))
    assert "base:ramen" in by_id(p)
    assert ("Ramen and Stew", False, False) in ms(p)


def test_verdict_goal():
    assert by_id(plan())[AS]["verdict"] == "goal"


def test_verdict_now():
    r = by_id(plan(plan_tree(extra={"wiki_cost": 1000})))["extra"]  # off the path, but under 2 hours of income
    assert r["verdict"] == "now"


def test_verdict_gate():
    r = by_id(plan())["door"]
    assert (r["verdict"], r["gate_for"]) == ("gate", "Astral Slayer")


def test_verdict_cheap_gate_reads_now():
    r = by_id(plan())[IP]
    assert (r["verdict"], r["gate_for"]) == ("now", "Astral Slayer")


def test_verdict_keeps_and_spare():
    p = plan()
    assert by_id(p)["keeper"]["verdict"] == "keeps"
    assert by_id(p)["extra"]["verdict"] == "spare"
    ids = [r["id"] for r in p["rows"]]
    assert ids.index(AS) < ids.index("keeper") < ids.index("extra")  # survivors first


def test_verdict_way():
    # a crit off the path, bought first because it brings a dear goal closer
    p = plan(plan_tree(goal_cost=20_000_000))
    ids = [r["id"] for r in p["rows"]]
    r = by_id(p)[CRITS[0]]
    assert ids.index(CRITS[0]) < ids.index(AS)
    assert (r["verdict"], r["gate_for"]) == ("way", None)
    assert r["gain"] == round((eng.souls({CRITS[0]} | set(ids[:ids.index(CRITS[0])])) / eng.souls(set(ids[:ids.index(CRITS[0])])) - 1) * 100, 1)


def test_plan_locked_rows_say_what_they_wait_on():
    r = by_id(plan())
    assert r["base:ramen"]["after"] is None and r["door"]["after"] is None
    assert r["base:stew"]["after"] == "Base:Ramen"
    assert r["keeper"]["after"] == "Ua:Astral-Slayer"


def test_plan_milestones_in_reach_order_and_last_four_ticks():
    rows = [tick("ua:rage-mode", 3, 1), tick("x", 0, 1), tick("base:ramen", 1, 1), tick("y", 4, 1), tick("base:stew", 2, 1)]
    p = plan(owned={"base:ramen", "base:stew", "ua:rage-mode"}, rows=rows)
    assert p["goal"] == AS
    assert p["before"] == ["base:ramen", "base:stew", "ua:rage-mode", "y"]
    assert [m["name"] for m in p["milestones"]] == ["Ramen and Stew", "Rage Mode", "Astral Slayer", "Critical hits", "the Ultra"]
    assert [m["done"] for m in p["milestones"]] == [True, True, False, False, False]
    ends = [r["stage"] for r in p["rows"]]
    assert ends == sorted(ends) and by_id(p)[AS]["stage"] == 2


# the plan in the page's data

@pytest.fixture
def pcl(cl):
    """The API over a table with Astral Slayer, one row behind it, and the wiki's second Giant Horde."""
    with idb.conn(write=True) as k:
        _node(k, AS, name="Astral Slayer", wiki_cost=50, reset="astral", gate="ultra_ascended")
        _node(k, "star", name="Star", wiki_cost=60, reset="astral", gate="astral_slayer")
        _node(k, "base:giant-horde", name="Giant Horde")
    return cl


def test_plan_only_in_the_first_ultra_run(pcl):
    assert state(pcl)["plan"] == {"off": "ultra"}
    assert "rows" in post(pcl, "ultra")[1]["plan"] and AS in by_id(state(pcl)["plan"])
    assert post(pcl, "buy", {"id": "a"})[1]["plan"]["before"] == ["a"]  # and a second Ultra is allowed after a buy
    assert post(pcl, "ultra")[1]["plan"] == {"off": "ultra"}
    assert post(pcl, "ultra/undo")[1]["plan"]["before"] == ["a"]


def test_plan_reads_minion_elixir_and_works_without_its_table(pcl, monkeypatch):
    seen = []
    monkeypatch.setattr(eng, "plan", lambda *a: seen.append(a[-1]) or {"rows": []})
    post(pcl, "ultra")
    with idb.conn(write=True) as k:
        k.execute("INSERT INTO divinity (id, name, cost, effect) VALUES ('minion-elixir', 'Minion Elixir', 190, '')")
    post(pcl, "div/buy", {"id": "minion-elixir"})
    with idb.conn(write=True) as k:
        k.execute("DROP TABLE div_owned")
    assert state(pcl)["plan"] == {"rows": []}
    assert seen[0] is None and seen[1].endswith("Z") and seen[2] is None


def test_plan_fault_leaves_the_rest_of_the_page(pcl, monkeypatch, caplog):
    post(pcl, "ultra")

    def boom(*a):
        raise ZeroDivisionError("plan broke")
    monkeypatch.setattr(eng, "plan", boom)
    code, s = post(pcl, "buy", {"id": "a"})
    assert code == 200 and s["plan"] == {"off": "error"} and s["ranked"]
    r = pcl.get("/idleslayer/api/state")
    assert r.status_code == 200 and r.get_json()["plan"] == {"off": "error"} and r.get_json()["ranked"]
    assert "plan broke" in caplog.text


def test_a_buy_is_saved_before_the_plan_is_worked_out(pcl, monkeypatch):
    post(pcl, "ultra")

    def second_writer(*a):
        with idb.conn(write=True) as k:
            return {"rows": [], "saved": k.execute("SELECT count(*) FROM owned WHERE node_id='a'").fetchone()[0]}
    monkeypatch.setattr(eng, "plan", second_writer)
    assert post(pcl, "buy", {"id": "a"})[1]["plan"] == {"rows": [], "saved": 1}


def test_owning_astral_slayer_opens_its_gate_and_undo_closes_it(pcl):
    post(pcl, "ultra")
    assert tree(pcl)["star"]["status"] == "gated"
    s = post(pcl, "buy", {"id": AS})[1]
    assert "astral_slayer" in s["state"]["gates"] and tree(pcl)["star"]["status"] == "open"
    s = post(pcl, "unbuy", {"id": AS})[1]
    assert "astral_slayer" not in s["state"]["gates"] and tree(pcl)["star"]["status"] == "gated"


def test_second_giant_horde_is_not_read(pcl):
    s = state(pcl)
    assert "base:giant-horde" not in {n["id"] for n in s["tree"]} | {r["id"] for r in s["ranked"]}
    assert s["state"]["total"] == len(s["tree"]) == 7
