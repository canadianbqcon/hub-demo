import json
import sys
from pathlib import Path

import pytest

_HUB = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(_HUB), str(_HUB.parent)]

from idleslayer import db as idb
from idleslayer import engine as eng
from idleslayer import seed

REPO = Path(__file__).resolve().parents[3]
UP = "".join(p.read_text().split("-- +migrate down")[0] for p in sorted((REPO / "db/migrations/idleslayer").glob("*.sql")))
TREE = Path(__file__).with_name("tree.json")
VAULT = Path(__file__).resolve().parents[4] / "Obsidian Vault"
NOTE = Path(__file__).parent / "fixtures/note-history.md"  # frozen copy of the note log the seed imported (the live note now points at the page)
CAPTURE = VAULT / "data/workbench/options/idle-slayer-tree/tree.json"


@pytest.fixture
def db(tmp_path):
    p = tmp_path / "is.db"
    import sqlite3
    c = sqlite3.connect(p)
    c.executescript(UP)
    c.close()
    idb.init(p)
    seed.run(p, TREE, NOTE)
    return p


def _nodes():
    with idb.conn() as c:
        rows = [dict(r) for r in c.execute("SELECT * FROM node")]
        owned = {r["node_id"] for r in c.execute("SELECT node_id FROM owned")}
    for r in rows:
        r["requires"] = json.loads(r["requires_json"])
        r["requires_all"] = bool(r["requires_all"])
    return rows, owned


def test_owned_set_is_the_list_and_matches_capture(db):
    _, owned = _nodes()
    assert owned == set(seed.OWNED) and len(seed.OWNED) == len(set(seed.OWNED)) == 68
    cap = json.load(open(CAPTURE))
    by_name = {n["name"].lower(): n["id"] for n in json.load(open(TREE)) if n["phase"] == "base"}
    assert owned == {by_name[n["name"].lower()] for n in cap["nodes"] if n["status"] == "owned"}
    assert not any("bow" in i for i in owned)


def test_owned_rows_are_note_imports(db):
    with idb.conn() as c:
        assert {(r["source"], r["ua_no"], r["sp_cost"], r["ascension_no"]) for r in c.execute("SELECT * FROM owned")} == {("note-import", 0, None, None)}


def test_portals_sp_and_events(db):
    nodes, _ = _nodes()
    p = next(n for n in nodes if n["id"] == "base:portals")
    assert eng.cost(p) == 20 and p["wiki_cost"] != 20
    with idb.conn() as c:
        s = c.execute("SELECT * FROM state").fetchone()
        assert (s["sp_banked"], s["sp_as_of"]) == (26780, "2026-11-12")
        dated = [ln for ln in NOTE.read_text().split("## Where Sam is")[1].split("\n## ")[0].splitlines() if ln.startswith("- 20")]
        ev = c.execute("SELECT detail_json FROM event WHERE kind='note_import'").fetchall()
        assert len(ev) == len(dated) > 15
        assert json.loads(ev[0]["detail_json"])["line"] == dated[0][2:]


def test_capture_open_nodes_read_open(db):
    nodes, owned = _nodes()
    st = eng.statuses(nodes, owned, set())
    by_name = {n["name"].lower(): n["id"] for n in nodes if n["phase"] == "base"}
    cap = json.load(open(CAPTURE))["nodes"]
    opn = [by_name[n["name"].lower()] for n in cap if n["status"] == "open"]
    assert len(opn) == 21
    assert [i for i in opn if st[i] != "open"] == []
    assert "base:mystic-valley" in opn
    assert st["ua:pink-ore"] == "gated"  # gate ultra_ascended wins; with it ticked the game's Yellow Ore opens (Blue + Pink Ore owned)
    assert eng.statuses(nodes, owned, {"ultra_ascended"})["ua:pink-ore"] == "open"


def test_galas_bone_reads_locked(db):
    nodes, owned = _nodes()
    assert eng.statuses(nodes, owned, set())["base:galas-bone"] == "locked"


def test_seed_refuses_over_owned_rows(db):
    with pytest.raises(seed.SeedError):
        seed.run(db, TREE, NOTE)


def test_refresh_tree_keeps_edits(db, tmp_path):
    with idb.conn(write=True) as c:
        c.execute("UPDATE node SET cost_override=7, grade='D', why='mine', grade_edited=1 WHERE id='base:map'")
    t = json.load(open(TREE))
    for n in t:
        if n["id"] == "base:map":
            n["wiki_cost"] = 999
    t.append({**t[0], "id": "base:brand-new", "name": "Brand New"})
    tp = tmp_path / "t.json"
    tp.write_text(json.dumps(t))
    seed.refresh_tree(db, tp)
    with idb.conn() as c:
        m = c.execute("SELECT * FROM node WHERE id='base:map'").fetchone()
        assert (m["wiki_cost"], m["cost_override"], m["grade"], m["why"]) == (999, 7, "D", "mine")
        assert c.execute("SELECT 1 FROM node WHERE id='base:brand-new'").fetchone()
        assert c.execute("SELECT COUNT(*) FROM owned").fetchone()[0] == 68


def test_huge_costs_kept_exact(db):
    with idb.conn() as c:
        assert c.execute("SELECT wiki_cost FROM node WHERE id='ua:master-of-realms'").fetchone()[0] == 1e23
        assert type(eng.cost({"wiki_cost": 150.0})) is int


def test_seed_divinities_keeps_ownership(db, tmp_path):
    rows = json.load(open(seed.DIVS))
    assert seed.seed_divinities(db) == {"upserted": len(rows)} and len(rows) == 28
    with idb.conn(write=True) as c:
        c.execute("INSERT INTO div_owned (divinity_id, bought_at, dp_cost) VALUES (?, 'x', 200)", (rows[0]["id"],))
        c.execute("INSERT INTO div_event (at, kind) VALUES ('x', 'div_buy')")
    rows[0]["cost"] = 777
    alt = tmp_path / "d.json"
    alt.write_text(json.dumps(rows))
    seed.seed_divinities(db, alt)
    with idb.conn() as c:
        assert c.execute("SELECT cost FROM divinity WHERE id=?", (rows[0]["id"],)).fetchone()[0] == 777
        assert c.execute("SELECT count(*) FROM divinity").fetchone()[0] == 28
        assert c.execute("SELECT count(*) FROM div_owned").fetchone()[0] == 1
        assert c.execute("SELECT count(*) FROM div_event").fetchone()[0] == 1


def test_refresh_tree_keeps_a_cleared_requirement_open(db, tmp_path):
    with idb.conn(write=True) as c:
        c.execute("UPDATE node SET requires_json='[]', requires_raw='' WHERE id='base:galas-bone'")
    seed.refresh_tree(db, TREE)
    n = next(r for r in _nodes()[0] if r["id"] == "base:galas-bone")
    assert (n["requires_json"], n["requires_raw"]) == ("[]", "")


def test_refresh_tree_changes_labels_but_not_an_edited_grade(db, tmp_path):
    with idb.conn(write=True) as c:
        c.execute("UPDATE node SET grade='D', why='mine', grade_edited=1 WHERE id='base:map'")
    t = json.load(open(TREE))
    for n in t:
        if n["id"] in ("base:map", "base:reinvest"):
            n |= {"name": "Renamed", "grade": "S", "why": "new why"}
    tp = tmp_path / "t.json"
    tp.write_text(json.dumps(t))
    seed.refresh_tree(db, tp)
    with idb.conn() as c:
        got = {r["id"]: (r["name"], r["grade"], r["why"]) for r in c.execute("SELECT * FROM node WHERE id IN ('base:map', 'base:reinvest')")}
    assert got == {"base:map": ("Renamed", "D", "mine"), "base:reinvest": ("Renamed", "S", "new why")}


def test_grades_and_chest_names_in_the_tree():
    t = {n["id"]: n for n in json.load(open(TREE))}
    grades = {"base:critical-practice": "A", "base:critical-study": "A", "base:critical-training": "A", "ua:inner-power": "S",
              "ua:astral-slayer": "S", "ua:rare-soul-vase": "B", "ua:unique-soul-vase": "B",
              "base:book-of-efficiency-v": "C", "ua:book-of-efficiency-vi": "C"}
    assert {i: t[i]["grade"] for i in grades} == grades
    for k in ("super", "mega", "master"):
        n = t[f"base:{k}-chest-souls"]
        assert (n["name"], n["grade"], n["why"]) == (f"{k.title()} Chest Coins", "C", "Chest Hunt coins, minor")
