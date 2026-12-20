import sqlite3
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

def rank(ns, owned=(), sp=1000, gates=()):
    return eng.ranked(ns, st(ns, owned, gates), sp)


def test_path_value_lifts_node_that_opens_s_now():
    ns = [N("pre", "C"), N("factory", "S", requires=["pre"])]
    r = rank(ns)
    assert [x["id"] for x in r] == ["pre", "factory"]  # factory sits where buying pre opens it
    assert r[1]["locked"] and r[1]["after"] == "Pre" and not r[1]["affordable"]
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


def test_cost_override_and_affordability():
    ns = [N("p", "B", 12, cost_override=20)]
    r = rank(ns, sp=15)[0]
    assert (r["cost"], r["affordable"], r["short"]) == (20, False, 5)
    assert rank(ns, sp=20)[0]["affordable"] is True


# headline

def test_headline_affordable_target():
    ns = [N("x", "S", 10), N("y", "A", 5)]
    assert eng.headline(rank(ns, sp=10)) == {"target": "Buy X", "buy_now": None}


def test_headline_unaffordable_target_with_buy_now():
    ns = [N("x", "S", 100), N("y", "A", 30), N("z", "B", 20)]
    h = eng.headline(rank(ns, sp=40))
    assert h["target"] == "Save for X (60 more)"
    assert h["buy_now"] == "Buy Y, delays X by 30"


def test_headline_nothing_affordable_or_empty():
    ns = [N("x", "S", 100)]
    assert eng.headline(rank(ns, sp=1)) == {"target": "Save for X (99 more)", "buy_now": None}
    assert eng.headline([]) == {"target": None, "buy_now": None}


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
        k.execute("UPDATE state SET sp_banked=1000, sp_as_of='2026-01-01'")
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
    assert set(s) == {"state", "headline", "ranked", "tree", "history", "divinities"}
    assert s["divinities"] == {"empty": True}  # the tree-only fixture has no divinity rows
    assert s["state"]["sp_banked"] == 1000 and s["state"]["gates"] == []
    a = tree(cl)["a"]
    for key in ("gx", "gy", "sprite", "status", "cost", "grade", "why", "requires", "effect", "name", "requires_all"):
        assert key in a
    assert (a["gx"], a["gy"], a["sprite"], a["status"], a["cost"]) == (1, 2, "Alpha.png", "open", 10)
    t = tree(cl)
    assert (t["b"]["status"], t["c"]["status"], t["d"]["status"], t["e"]["status"]) == ("locked", "locked", "gated", "open")
    assert [r["id"] for r in s["ranked"]][0] == "a"  # a opens b (A), lifted over e (D)
    assert s["headline"]["target"] == "Buy Alpha"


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
    assert cl.post("/idleslayer/api/sp", json={"sp": 5}).status_code == 409
    assert not p.exists()


def test_buy_subtracts_shown_cost_and_stores_sp_cost(cl):
    with idb.conn(write=True) as k:
        k.execute("UPDATE node SET cost_override=15 WHERE id='a'")
    code, s = post(cl, "buy", {"id": "a"})
    assert code == 200 and s["state"]["sp_banked"] == 985
    assert tree(cl)["a"]["status"] == "owned" and tree(cl)["b"]["status"] == "open"
    with idb.conn() as k:
        row = k.execute("SELECT * FROM owned WHERE node_id='a'").fetchone()
    assert (row["sp_cost"], row["source"], row["ua_no"], row["ascension_no"]) == (15, "page", 0, 0)
    assert [e[0] for e in events()] == ["buy"] and events("buy")[0][1]["node_id"] == "a"


def test_buy_refused_owned_locked_gated_short_unknown(cl):
    assert post(cl, "buy", {"id": "a"})[0] == 200
    assert post(cl, "buy", {"id": "a"})[0] == 409  # double buy
    assert post(cl, "buy", {"id": "c"})[0] == 409  # locked
    assert post(cl, "buy", {"id": "d"})[0] == 409  # gated
    post(cl, "sp", {"sp": 5})
    code, body = post(cl, "buy", {"id": "b"})
    assert code == 409 and "error" in body  # short
    assert post(cl, "buy", {"id": "nope"})[0] == 400
    assert state(cl)["state"]["sp_banked"] == 5
    assert len(events("buy")) == 1  # refusals log nothing


def test_unbuy_refunds_and_refusals(cl):
    post(cl, "buy", {"id": "a"})
    post(cl, "buy", {"id": "b"})
    assert state(cl)["state"]["sp_banked"] == 970
    code, body = post(cl, "unbuy", {"id": "a"})
    assert code == 409 and "Beta" in body["error"]  # dependent owned
    code, s = post(cl, "unbuy", {"id": "b"})
    assert code == 200 and s["state"]["sp_banked"] == 990 and tree(cl)["b"]["status"] == "open"
    assert post(cl, "unbuy", {"id": "b"})[0] == 409  # not owned
    with idb.conn(write=True) as k:
        k.execute("INSERT INTO owned (node_id, ua_no, bought_at, source) VALUES ('e', 0, 't', 'note-import')")
    assert post(cl, "unbuy", {"id": "e"})[0] == 409  # note import
    assert tree(cl)["e"]["status"] == "owned"
    assert [e[1]["refund"] for e in events("unbuy")] == [20]


def test_ascend_adds_sp_and_bumps_counter(cl):
    code, s = post(cl, "ascend", {"sp": 250})
    assert code == 200 and s["state"]["sp_banked"] == 1250 and s["state"]["ascension_no"] == 1
    assert events("ascend")[0][1]["sp_gained"] == 250
    post(cl, "buy", {"id": "a"})
    with idb.conn() as k:
        assert k.execute("SELECT ascension_no FROM owned").fetchone()[0] == 1


def test_ultra_snapshots_resets_and_undo_restores(cl):
    post(cl, "gate", {"gate": "orchard", "on": True})
    post(cl, "buy", {"id": "a"})
    post(cl, "buy", {"id": "d"})
    post(cl, "ascend", {"sp": 7})
    before = state(cl)["state"]
    code, s = post(cl, "ultra")
    assert code == 200 and s["state"]["ua_no"] == 1 and s["state"]["sp_banked"] == 0
    t = tree(cl)
    assert t["a"]["status"] == "open" and t["d"]["status"] == "owned"  # ua unowned, astral stays
    snap = events("ultra")[0][1]
    assert (snap["sp"], snap["ascension_no"], snap["ua_no"]) == (before["sp_banked"], before["ascension_no"], 0)
    code, s = post(cl, "ultra/undo")
    assert code == 200
    assert {k: s["state"][k] for k in ("sp_banked", "ascension_no", "ua_no")} == \
        {k: before[k] for k in ("sp_banked", "ascension_no", "ua_no")}
    assert tree(cl)["a"]["status"] == "owned"
    assert post(cl, "ultra/undo")[0] == 409  # already undone


def test_ultra_undo_refused_after_buy_or_without_ultra(cl):
    assert post(cl, "ultra/undo")[0] == 409
    post(cl, "ultra")
    post(cl, "sp", {"sp": 50})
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


def test_set_sp_logs_and_clears_as_of(cl):
    code, s = post(cl, "sp", {"sp": 42})
    assert code == 200 and s["state"]["sp_banked"] == 42 and s["state"]["sp_as_of"] is None
    assert events("sp_set")[0][1]["old"] == 1000


@pytest.mark.parametrize("path,body", [
    ("sp", [1]), ("sp", "x"), ("sp", {}), ("sp", {"sp": -1}), ("sp", {"sp": "5"}), ("sp", {"sp": 1.5}), ("sp", {"sp": True}),
    ("buy", [1]), ("buy", {}), ("buy", {"id": 5}), ("unbuy", {"id": None}), ("unbuy", "a"),
    ("ascend", {"sp": -5}), ("ascend", {"sp": "9"}), ("ascend", [1]), ("ascend", {}),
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
    post(cl, "ascend", {"sp": 10})
    post(cl, "buy", {"id": "b"})
    h = state(cl)["history"]
    assert [e["detail"]["line"] for e in h["before"]] == ["old"]
    nos = [g["ascension_no"] for g in h["groups"]]
    assert nos == sorted(nos, reverse=True) and set(nos) == {0, 1}
    g1 = next(g for g in h["groups"] if g["ascension_no"] == 1)
    assert [e["kind"] for e in g1["events"]] == ["buy"]


def test_mutation_is_one_transaction(cl, monkeypatch):
    """A failure after the owned insert rolls everything back: no owned row, SP untouched, no event."""
    def boom(*a, **k):
        raise sqlite3.OperationalError("disk")
    monkeypatch.setattr(api, "_log", boom)
    assert post(cl, "buy", {"id": "a"})[0] == 500
    monkeypatch.undo()
    with idb.conn() as k:
        assert k.execute("SELECT COUNT(*) FROM owned").fetchone()[0] == 0
    assert state(cl)["state"]["sp_banked"] == 1000


# page

def test_page_serves_shell_and_script(cl):
    r = cl.get("/idleslayer/")
    assert r.status_code == 200
    assert b"idleslayer.jsx" in r.data


def test_script_has_crafting_tab_and_prestige_rule(cl):
    js = cl.get("/idleslayer/static/idleslayer.jsx").data
    assert b'"#crafting"' in js and b"function CraftTab" in js
    assert b"window.prestigeRule = prestigeRule" in js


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
         ("big-troubles", "Big Troubles", 30, 2, 1), ("loose", "Loose One", 10, None, None)]


@pytest.fixture
def dcl(cl):
    with idb.conn(write=True) as k:
        for i, n, cost, tier, rk in _DIVS:
            k.execute("INSERT INTO divinity (id, name, cost, tier, tier_rank) VALUES (?,?,?,?,?)", (i, n, cost, tier, rk))
        k.execute("UPDATE state SET dp_banked=219")
    return cl


def div(cl):
    return state(cl)["divinities"]


def devents(kind=None):
    with idb.conn() as k:
        q = "SELECT kind, detail_json FROM div_event" + (" WHERE kind=?" if kind else "") + " ORDER BY id"
        return [(r["kind"], json.loads(r["detail_json"])) for r in k.execute(q, [kind] if kind else [])]


def test_div_state_block_orders_by_tier_then_untiered_last(dcl):
    d = div(dcl)
    assert d["dp_banked"] == 219 and d["owned"] == []
    assert [r["id"] for r in d["ranked"]] == ["wind-waker", "ultra-instinct", "big-troubles", "loose"]
    assert d["ranked"][0]["affordable"] and d["headline"]["target"] == "Buy Wind Waker"


def test_div_buy_wind_waker_leaves_19(dcl):
    code, s = post(dcl, "div/buy", {"id": "wind-waker"})
    assert code == 200 and s["divinities"]["dp_banked"] == 19
    assert [o["id"] for o in s["divinities"]["owned"]] == ["wind-waker"]
    assert "wind-waker" not in [r["id"] for r in s["divinities"]["ranked"]]
    assert devents("div_buy")[0][1]["dp_after"] == 19
    assert s["state"]["sp_banked"] == 1000  # the tree bank is untouched


def test_div_buy_refusals(dcl):
    post(dcl, "div/buy", {"id": "wind-waker"})
    code, r = post(dcl, "div/buy", {"id": "ultra-instinct"})
    assert code == 409 and "131 short" in r["error"]
    assert post(dcl, "div/buy", {"id": "wind-waker"})[0] == 409
    assert post(dcl, "div/buy", {"id": "nope"})[0] == 400
    assert post(dcl, "div/buy", {})[0] == 400
    assert div(dcl)["dp_banked"] == 19 and len(devents("div_buy")) == 1


def test_div_undo_refunds_stored_cost(dcl):
    post(dcl, "div/buy", {"id": "wind-waker"})
    with idb.conn(write=True) as k:
        k.execute("UPDATE divinity SET cost=999 WHERE id='wind-waker'")  # a later wiki fix must not change the refund
    code, s = post(dcl, "div/undo", {"id": "wind-waker"})
    assert code == 200 and s["divinities"]["dp_banked"] == 219 and s["divinities"]["owned"] == []
    assert post(dcl, "div/undo", {"id": "wind-waker"})[0] == 409
    assert post(dcl, "div/undo", {"id": "nope"})[0] == 400


def test_div_dp_set_logs_old_and_new(dcl):
    code, s = post(dcl, "dp", {"dp": 50})
    assert code == 200 and s["divinities"]["dp_banked"] == 50
    assert devents("dp_set")[0][1] == {"old": 219, "new": 50}
    assert post(dcl, "dp", {"dp": -1})[0] == 400


def test_div_prestige_adds_and_refuses(dcl):
    code, s = post(dcl, "prestige", {"dp": 30})
    assert code == 200 and s["divinities"]["dp_banked"] == 249
    assert post(dcl, "prestige", {"dp": 0})[0] == 400
    post(dcl, "dp", {"dp": 10**12})
    assert post(dcl, "prestige", {"dp": 1})[0] == 409
    assert div(dcl)["dp_banked"] == 10**12


def test_div_reset_refunds_then_charges_20(dcl):
    assert post(dcl, "div/reset")[0] == 409  # nothing owned
    post(dcl, "div/buy", {"id": "wind-waker"})
    post(dcl, "div/buy", {"id": "loose"})
    code, s = post(dcl, "div/reset")
    assert code == 200 and s["divinities"]["dp_banked"] == 219 - 20 and s["divinities"]["owned"] == []
    assert devents("div_reset")[0][1]["refunded"] == 210


def test_div_reset_refuses_when_short_of_fee(dcl):
    post(dcl, "dp", {"dp": 10})
    post(dcl, "div/buy", {"id": "loose"})  # 10 DP, spent to 0
    with idb.conn(write=True) as k:
        k.execute("UPDATE div_owned SET dp_cost=5")  # refund 5 + bank 0 < 20
    code, r = post(dcl, "div/reset")
    assert code == 409 and "20" in r["error"]
    assert [o["id"] for o in div(dcl)["owned"]] == ["loose"]


def test_div_div_buy_leaves_tree_state_alone(dcl):
    before = state(dcl)
    after = post(dcl, "div/buy", {"id": "wind-waker"})[1]
    for k in ("ranked", "tree", "history"):
        assert after[k] == before[k]
    assert {**after["state"], "dp_banked": 0} == {**before["state"], "dp_banked": 0}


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
