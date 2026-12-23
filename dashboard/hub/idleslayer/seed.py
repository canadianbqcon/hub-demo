"""One-time seed of data/idleslayer.db from tree.json, plus --refresh-tree for a newer tree.json.

Run by hand: python3 -m idleslayer.seed [--refresh-tree] from dashboard/hub. Never run by init or a request.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # dashboard/: sqlite_helpers, vault_path when run as a CLI

from . import db  # noqa: E402

SP = 26780  # in-game capture 2026-11-12
SP_AS_OF = "2026-11-12"
PORTALS_COST = 20  # the game's cost (Sam, 2026-10-27); the wiki says 12

# The 68 nodes the 2026-11-12 in-game capture shows owned (capture names matched to tree.json base ids once).
OWNED = [
    "base:map", "base:reinvest", "base:money-laundering",
    "base:stocks-buyer", "base:portals", "base:portal-traveler",
    "base:special-random-box-magnet", "base:permanent-slayer", "base:soul-gatherer-bundle",
    "base:mining-jewels", "base:soul-reaper", "base:permanent-quests",
    "base:boost-coin", "base:red-ore", "base:blue-ore",
    "base:king-of-the-sea", "base:tornado-of-souls", "base:true-idle-slayer",
    "base:cheap-darkness", "base:sword-edge", "base:souls-bonus",
    "base:cheap-cooldown", "base:purple-ore", "base:green-ore",
    "base:pink-ore", "base:soul-gem", "base:monolith",
    "base:idle-earrings-i", "base:boost-kill", "base:ancient-slayer",
    "base:random-box-magnet", "base:slowmo-bonus", "base:every-day-counts",
    "base:doomed", "base:idle-earrings-ii", "base:dagger-edge",
    "base:augmented-soul-gatherer", "base:bullet-time", "base:doesnt-matter-to-me",
    "base:bring-hell", "base:saved", "base:idle-earrings-iii",
    "base:idle-earrings-iv", "base:idle-earrings-of-death", "base:legendary-belt",
    "base:sacred-book-of-projectiles", "base:lunar-idle-earrings", "base:royalties",
    "base:soul-slash", "base:shinies", "base:sword-edge-ii",
    "base:solar-idle-earrings", "base:dual-randomness", "base:axe-edge",
    "base:silver-money-amulet", "base:golden-money-amulet", "base:soul-amulet",
    "base:coins-in-the-box", "base:minions", "base:soul-reaper-ii",
    "base:embrace-the-fear", "base:book-of-efficiency-i", "base:ethereal-wand",
    "base:dark-wand", "base:dark-wizard", "base:skeleton",
    "base:book-of-efficiency-ii", "base:rock-and-stone",
]

TREE = Path(__file__).with_name("tree.json")
DIVS = Path(__file__).with_name("divinities.json")
_COLS = ("id", "phase", "section", "name", "wiki_cost", "effect", "requires_raw", "requires_json", "requires_all",
         "requires_flag", "reset", "astral_locked", "gate", "grade", "why", "gx", "gy", "sprite")




class SeedError(Exception):
    pass


def _load(tree_path):
    out = []
    for n in json.loads(Path(tree_path).read_text()):
        r = {k: n.get(k) for k in _COLS}
        r["requires_json"] = json.dumps(n.get("requires") or [])
        r["wiki_cost"] = float(r["wiki_cost"])  # REAL column; sqlite3 cannot bind ints past int64 (1e23)
        for k in ("requires_all", "requires_flag", "astral_locked"):
            r[k] = int(bool(n.get(k)))
        r["grade"] = r["grade"] or "C"  # NOT NULL column; a freshly scraped node has no grade yet
        r["effect"], r["requires_raw"], r["why"] = r["effect"] or "", r["requires_raw"] or "", r["why"] or ""
        out.append(r)
    return out


def _note_lines(note_path):
    """Dated top-level bullets under '## Where Sam is', each with its indented sub-bullets."""
    if note_path is None:
        raise SeedError("note_path is required")
    head, sep, rest = Path(note_path).read_text().partition("## Where Sam is")
    if not sep:
        raise SeedError(f"{note_path} has no '## Where Sam is' section")
    text = rest.split("\n## ", 1)[0]
    items = []
    for ln in text.splitlines():
        if re.match(r"- \d{4}-\d\d-\d\d", ln):
            items.append({"date": ln[2:12], "line": ln[2:], "sub": []})
        elif items and ln.startswith("  - "):
            items[-1]["sub"].append(ln.strip()[2:])
    return items


def run(db_path, tree_path=TREE, note_path=None):
    rows = _load(tree_path)
    ids = {r["id"] for r in rows}
    if missing := [i for i in OWNED if i not in ids]:
        raise SeedError(f"OWNED ids not in tree: {missing}")
    db.init(db_path)
    ph = ", ".join("?" * len(_COLS))
    with db.conn(write=True) as c:
        if c.execute("SELECT 1 FROM owned LIMIT 1").fetchone():
            raise SeedError("db already has owned rows; refusing to seed over it")
        c.executemany(f"INSERT OR IGNORE INTO node ({', '.join(_COLS)}) VALUES ({ph})", [[r[k] for k in _COLS] for r in rows])  # noqa: S608  # column names are a constant tuple, values bound
        c.execute("UPDATE node SET cost_override=? WHERE id='base:portals'", (PORTALS_COST,))
        now = db.now()
        c.executemany("INSERT INTO owned (node_id, ua_no, bought_at, source) VALUES (?, 0, ?, 'note-import')", [(i, now) for i in OWNED])
        c.execute("UPDATE state SET sp_banked=?, sp_as_of=? WHERE id=1", (SP, SP_AS_OF))
        for it in _note_lines(note_path):
            c.execute("INSERT INTO event (at, kind, detail_json) VALUES (?, 'note_import', ?)", (now, json.dumps(it)))
    return {"nodes": len(rows), "owned": len(OWNED)}


def refresh_tree(db_path, tree_path=TREE):
    """Insert new nodes; update source fields (and grade/why unless he edited them) of existing ones.
    Never touches cost_override, requirement edits, edited grades or owned rows."""
    rows = _load(tree_path)
    db.init(db_path)
    ph = ", ".join("?" * len(_COLS))
    with db.conn(write=True) as c:
        have = {r[0] for r in c.execute("SELECT id FROM node")}
        new = [r for r in rows if r["id"] not in have]
        c.executemany(f"INSERT INTO node ({', '.join(_COLS)}) VALUES ({ph})", [[r[k] for k in _COLS] for r in new])  # noqa: S608  # column names are a constant tuple, values bound
        for r in rows:
            if r["id"] in have:
                c.execute("UPDATE node SET name=?, section=?, wiki_cost=?, effect=?, reset=?, astral_locked=?, gate=?, gx=?, gy=?, sprite=? WHERE id=?",
                          (r["name"], r["section"], r["wiki_cost"], r["effect"], r["reset"], r["astral_locked"], r["gate"], r["gx"], r["gy"], r["sprite"], r["id"]))
                # the two requirement columns are one edit: the text follows the tree only while the list still does
                c.execute("UPDATE node SET requires_raw=? WHERE id=? AND requires_json=?", (r["requires_raw"], r["id"], r["requires_json"]))
                c.execute("UPDATE node SET grade=?, why=? WHERE id=? AND grade_edited=0", (r["grade"], r["why"], r["id"]))
    return {"added": len(new), "total": len(rows)}


def seed_divinities(db_path, path=DIVS):
    """Upsert the Divinity list. Never touches div_owned or div_event, so a reseed keeps what he owns."""
    cols = ("id", "name", "cost", "effect", "tier", "tier_rank", "note", "sprite")
    rows = [{k: d.get(k) for k in cols} for d in json.loads(Path(path).read_text())]
    for r in rows:
        r["effect"], r["note"] = r["effect"] or "", r["note"] or ""
    db.init(db_path)
    sets = ", ".join(f"{k}=excluded.{k}" for k in cols[1:])
    with db.conn(write=True) as c:
        c.executemany(f"INSERT INTO divinity ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))}) ON CONFLICT(id) DO UPDATE SET {sets}",  # noqa: S608  # column names are a constant tuple, values bound
                      [[r[k] for k in cols] for r in rows])
    return {"upserted": len(rows)}


def main(argv=None):
    from vault_path import vault_root

    vault = vault_root()
    path = vault / "data" / "idleslayer.db"
    if not path.exists():
        sys.exit(f"{path} missing: run python3 db/migrate.py up idleslayer from the repo root first")
    try:
        if "--divinities" in (argv or sys.argv[1:]):
            print(seed_divinities(path))
        elif "--refresh-tree" in (argv or sys.argv[1:]):
            print(refresh_tree(path))
        else:
            print(run(path, TREE, vault / "wiki/notes/idle-slayer-ascension-guide.md"))
    except SeedError as e:
        sys.exit(str(e))


if __name__ == "__main__":
    main()
