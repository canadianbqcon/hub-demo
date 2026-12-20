"""Autobuild: turn the stores the advice engines already load into saved-set bodies.

Pure, no I/O. `generate` returns the bodies `api._save` accepts, one outcome per
source (what was built, skipped or unavailable and why) and the item ids the
catalog does not know. Spec: docs/specs/2026-11-04-forge-autobuild-design.md.
"""
from __future__ import annotations

import sys
if __name__ == "__main__":  # python3 forge/autobuild.py: run the self-check through the package so relative imports resolve
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from forge.autobuild import demo
    demo()
    print("autobuild demo ok")
    raise SystemExit(0)

from . import build_engine, build_styles
from .bake_lolalytics import CAPS, slug

MIN_GAMES = build_engine.MIN_GAMES  # a test pins it equal to api.MIN_GAMES
BLOCK_ORDER = ("Starting Items", "Utility", "Boots", "Components", "Root", "Core", "Post-Core", "Niche", "Armor", "MR")
OVERLAP = {("Root", "Core"), ("Armor", "MR")}  # the only items allowed in two blocks
ITEM_FLOOR = 0.001   # share of the champion-role's games, summed over item slots 1 to 5
ROOT_SHARE = 0.004   # share of games as the first item
BOOTS_FLOOR = 50     # games
# Win condition per keystone and the build styles that serve it, in order (spec section 1).
# Claude's draft; the purpose book is where he grades it. An empty tuple means the champion's main styles.
KEYSTONE_STYLES = {
    "Conqueror": ("bruiser", "on-hit", "AP bruiser"),
    "Hail of Blades": ("crit", "lethality", "burst AP"),
    "Lethal Tempo": ("on-hit", "crit"),
    "Press the Attack": ("crit", "on-hit", "lethality"),
    "Fleet Footwork": ("crit", "on-hit", "bruiser"),
    "Electrocute": ("lethality", "burst AP"),
    "Dark Harvest": ("lethality", "burst AP", "crit"),
    "First Strike": ("lethality", "burst AP", "crit"),
    "Arcane Comet": ("burst AP", "burn AP", "enchanter"),
    "Summon Aery": ("enchanter", "burst AP"),
    "Stormraider's Surge": ("burst AP", "AP bruiser", "lethality"),
    "Deathfire Touch": ("burn AP", "AP bruiser", "burst AP"),
    "Grasp of the Undying": ("tank", "bruiser"),
    "Aftershock": ("tank", "bruiser"),
    "Guardian": ("enchanter", "tank"),
    "Glacial Augment": ("tank", "enchanter", "burst AP"),
    "Unsealed Spellbook": (),
}
KEYSTONE_WIN = {
    "Conqueror": "stack through longer trades, heal, outlast", "Hail of Blades": "burst in the first three autos",
    "Lethal Tempo": "sustained auto attacks", "Press the Attack": "three-hit burst on one target",
    "Fleet Footwork": "kite and sustain in long fights", "Electrocute": "one combo burst",
    "Dark Harvest": "burst that scales off kills", "First Strike": "open the fight first, gold lead",
    "Arcane Comet": "poke", "Summon Aery": "poke and shield allies", "Stormraider's Surge": "burst then reposition",
    "Deathfire Touch": "burn with abilities", "Grasp of the Undying": "long trades on a tank",
    "Aftershock": "engage and absorb", "Guardian": "protect an ally", "Glacial Augment": "slow and peel",
    "Unsealed Spellbook": "summoner spell utility",
}
STAT_TAGS = {"anti-HP", "anti-armor", "anti-MR", "magic amp", "physical amp"}  # damage by enemy stats, not a counter passive
NOT_PASSIVE = STAT_TAGS | {"anti-kite"}  # anti-kite reads like a stat on Trinity, Cleaver, BotRK (spec section 3)
JUNK = {"Consumable", "Trinket", "Boots"}
AD_STYLES, AP_STYLES = {"crit", "lethality", "on-hit", "bruiser"}, {"burst AP", "burn AP", "AP bruiser"}
UTILITY = ("Health Potion", "Stealth Ward", "Oracle Lens", "Control Ward", "Elixir of Iron")
NOT_ITEMS = {"Jungle", "Trinket", "Consumable"}  # starting pets and wards are not Core or Post-Core
SPELL_NOTE = "Read on its own across all games, not as an observed pair with the other spell."


def _caps(champ):
    return CAPS.get(slug(champ), (5, 5, 5, 3))


def _skills_ok(order, champ):
    """18 letters of QWER, each within the champion's rank cap."""
    c = dict(zip("QWER", _caps(champ), strict=False))
    return (isinstance(order, str) and len(order) == 18
            and all(ch in c and order.count(ch) <= c[ch] for ch in set(order)))


def _rune_page(page, runes):
    """(runes body without shards, None) for a legal [keystone, p1, p2, p3, s1, s2], else (None, why)."""
    if not isinstance(page, (list, tuple)) or len(page) != 6:
        return None, "rune page is not keystone, 3 primary and 2 secondary"
    ks, rows, sec = page[0], list(page[1:4]), list(page[4:6])
    m = lambda i: runes.get(str(i)) or {}  # noqa: E731
    if not all(m(i) for i in page):
        return None, "rune page holds a rune missing from the rune catalog"
    tree, stree = m(ks).get("tree"), m(sec[0]).get("tree")
    if (m(ks).get("row") != 0 or not tree or stree in (tree, None, 0)
            or any(m(i).get("tree") != tree or m(i).get("row") != r for i, r in zip(rows, (1, 2, 3), strict=False))
            or any(m(i).get("tree") != stree for i in sec) or m(sec[0]).get("row") == m(sec[1]).get("row")):
        return None, "rune page does not fit the rune trees"
    return {"primary": tree, "keystone": ks, "rows": rows, "secondary": stree, "sec": sec}, None


def _shards(lola_runes):
    """Most-picked shard per row from the role's rune picks (percent of games).
    5008 and 5001 sit in two rows each, so the shared id's pick is split by what
    the row's own ids leave of 100. A row with no reading is left out."""
    if not lola_runes:
        return {}
    p = lambda i: (lola_runes.get(str(i)) or {}).get("pick") or 0  # noqa: E731
    off8 = max(0.0, 100 - p(5005) - p(5007))
    def5001 = max(0.0, 100 - p(5011) - p(5013))
    rows = {"offense": {5005: p(5005), 5007: p(5007), 5008: off8},
            "flex": {5010: p(5010), 5008: max(0.0, p(5008) - off8), 5001: max(0.0, p(5001) - def5001)},
            "defense": {5011: p(5011), 5013: p(5013), 5001: def5001}}
    return {k: max(v, key=lambda i: v[i]) for k, v in rows.items() if max(v.values()) > 0}


def _block_items(entries, catalog, dropped, placed, block):
    """[{id, count, note?}] from (id, note) pairs: catalog misses go to `dropped`. An id already
    placed in another block is skipped unless that pair is in OVERLAP; `placed` maps id -> blocks."""
    out = []
    for i, note in entries:
        i = str(i)
        if block in placed.get(i, ()) or any((p, block) not in OVERLAP for p in placed.get(i, ())):
            continue
        if i not in catalog:
            if i not in dropped:
                dropped.append(i)
            continue
        placed.setdefault(i, []).append(block)
        out.append({"id": i, "count": 1, **({"note": note} if note else {})})
    return out


def _blocks(spec, catalog, dropped):
    placed: dict = {}
    blocks = [{"type": t, "items": _block_items(spec.get(t, []), catalog, dropped, placed, t)} for t in BLOCK_ORDER]
    return [b for b in blocks if b["items"]]


def _plan(spells, skills, spell_notes=None):
    return {"spells": list(spells or []), "spellNotes": spell_notes or {}, "skills": list(skills or ""), "paths": []}


def _body(champ, role, name, key, patch, rune_body, blocks, plan, sources, champ_id):
    return {"name": name, "patch": patch, "champion": champ, "role": role,
            "champions": [champ_id] if champ_id else [], "blocks": blocks, "runes": rune_body,
            "plan": plan, "autoKey": key, "sources": sources}


def _wr_note(wr, n, tail, line=None):
    text = f"{wr:.1f}% win rate over {n:,} games {tail}"
    return f"{line}\n{text}" if line else text


def _menu(champ, role, lola, stores):
    """Everything the ten block rules share across a champion-role's keystone sets."""
    catalog = stores["catalog"]
    N = lola.get("n") or 1
    by_item = {str(i): build_styles.item_styles({"id": i, **c}, completed=True) for i, c in catalog.items()}
    champst = {r["style"]: r["tier"] for r in build_styles.champion_styles({role: lola}, by_item)}
    slots = lambda i: lola["items"][i]  # noqa: E731
    games = lambda i, ks: sum((slots(i).get(k) or {}).get("n", 0) for k in ks)  # noqa: E731
    share = lambda i, ks: games(i, ks) / N  # noqa: E731
    tags = lambda i: set(build_styles.counter_tags(catalog[i]["n"]))  # noqa: E731
    items = [i for i in lola.get("items") or {} if i in catalog and not set(catalog[i].get("t") or []) & JUNK
             and share(i, "12345") >= ITEM_FLOOR and (by_item[i] & set(champst) or tags(i))]
    items.sort(key=lambda i: -share(i, "12345"))
    return {"catalog": catalog, "by_item": by_item, "champst": champst, "items": items, "share": share,
            "games": games, "tags": tags, "lola": lola}


def _stat(c, s):
    return any(x.endswith(" " + s) for x in c.get("st") or [])


def _starting(champ, role, stores, catalog):
    st = ((((stores.get("stats") or {}).get("champions") or {}).get(champ) or {}).get("roles") or {}).get(role) or {}
    rows = st.get("items") or (((stores.get("roster") or {}).get("champions") or {}).get(champ) or {}).get(role, {}) \
        .get("items", {}).get("role") or []
    total = st.get("n") or sum(r.get("n") or 0 for r in rows)

    def ok(c):
        t = set(c.get("t") or [])
        return (t & {"Jungle", "Lane"} and not t & {"Consumable", "Trinket"} and (c.get("g") or 0) <= 500
                and not c.get("f") and len(c.get("to") or []) <= 1)
    return [str(r["id"]) for r in rows if str(r["id"]) in catalog and ok(catalog[str(r["id"])])
            and (r.get("n") or 0) >= ITEM_FLOOR * total]


def _keystone_blocks(m, S, boots, starting, lines):
    """Block spec {type: [(id, note)]} for one keystone set with styles S (spec section 3)."""
    catalog, by_item, share, tags = m["catalog"], m["by_item"], m["share"], m["tags"]
    items = m["items"]
    passive = lambda i: tags(i) - NOT_PASSIVE  # noqa: E731
    fit = lambda i: by_item[i] & set(S)  # noqa: E731
    root = [i for i in items if fit(i) and share(i, "1") >= ROOT_SHARE]
    core = sorted([i for i in items if fit(i)], key=lambda i: -share(i, "23"))[:3]
    rest = [i for i in items if i not in root + core]
    post = [i for i in rest if fit(i) and not _stat(catalog[i], "Armor") and not _stat(catalog[i], "Magic Resist") and not passive(i)]
    rest = [i for i in rest if i not in post]
    armor = [i for i in rest if _stat(catalog[i], "Armor")]
    mr = [i for i in rest if _stat(catalog[i], "Magic Resist")]
    niche = [i for i in rest if i not in armor + mr and (passive(i) or (tags(i) and not by_item[i] & m["anyS"]))]
    comps: dict = {}
    for i in root + core:
        for c in catalog[i].get("f") or []:
            comps[c] = comps.get(c, 0) + 1
    byname = {c["n"]: i for i, c in catalog.items() if "Consumable" in (c.get("t") or []) or "Trinket" in (c.get("t") or [])}
    util = [byname[n] for n in UTILITY if n in byname]
    if set(S) & AD_STYLES and "Elixir of Wrath" in byname:
        util.append(byname["Elixir of Wrath"])
    if set(S) & AP_STYLES and "Elixir of Sorcery" in byname:
        util.append(byname["Elixir of Sorcery"])

    def note(i):
        n = m["games"](i, "12345")
        if not n:
            return None
        wr = sum(((m["lola"]["items"][i].get(k) or {}).get("wr") or 0) * ((m["lola"]["items"][i].get(k) or {}).get("n") or 0)
                 for k in "12345") / n
        return _wr_note(wr, n, "across item slots", lines.get(i))
    full = lambda ln: [(i, note(i)) for i in ln]  # noqa: E731
    bnote = lambda i, r: (_wr_note(r["wr"], r["n"], "as boots in this role", lines.get(i))  # noqa: E731
                          if build_styles.finished(catalog.get(i) or {}) else None)  # plain Boots is a component: no note
    return {"Starting Items": [(i, None) for i in starting], "Utility": [(i, None) for i in util],
            "Boots": [(i, bnote(i, r)) for i, r in boots],
            "Components": [(c, None) for c, _ in sorted(comps.items(), key=lambda kv: -kv[1])],
            "Root": full(root), "Core": full(core), "Post-Core": full(post), "Niche": full(niche),
            "Armor": full(armor), "MR": full(mr)}


def _lolalytics(champ, role, stores, patch, champ_id, bodies, outcomes, dropped, lines):
    arch = ((((stores.get("archetypes") or {}).get("modes") or {}).get("ranked") or {}).get(champ) or {}).get(role) or {}
    lola = ((stores["lolalytics"].get("champions") or {}).get(champ) or {}).get(role) or {}
    ok = [a for a in arch.get("archetypes") or [] if a.get("state") == "ok"]
    if not ok or not lola.get("items"):
        outcomes.append({"source": "lolalytics", "key": "lolalytics", "state": "unavailable",
                         "why": "no readable archetype or lolalytics item table for this champion and role"})
        return
    catalog, runes = stores["catalog"], stores["runes"]
    groups: dict = {}
    for a in sorted(ok, key=lambda a: (-a["games"], -a["wr"], a["id"])):
        groups.setdefault(a["keystone"], []).append(a)  # base first; rune pages come from here
    # One set per ok archetype keystone (spec 2026-11-04, section 1), most-played base first. Not per
    # lolalytics keystone slice: nothing in a slice is read here, and lolalytics publishes none for a
    # keystone under 5% pick or about two thousand games, which dropped those sets without a word.
    kname = lambda ks: (runes.get(str(ks)) or {}).get("name") or str(ks)  # noqa: E731
    m = _menu(champ, role, lola, stores)
    main = [s for s, t in m["champst"].items() if t == "main"]
    styles = {}
    for ks in groups:
        want = KEYSTONE_STYLES.get(kname(ks)) or ()
        styles[ks] = [s for s in want if s in m["champst"]] or main
    m["anyS"] = set().union(*styles.values()) if styles else set()
    boots = [(i, r) for i, r in sorted((lola.get("boots") or {}).items(), key=lambda kv: -kv[1]["n"])
             if r["n"] >= BOOTS_FLOOR]
    starting = _starting(champ, role, stores, catalog)
    shards = _shards(lola.get("runes"))
    spells = ((lola.get("plan") or {}).get("spells") or {}).get("ids")
    for ks, grp in groups.items():
        key, base = f"lola:{ks}", grp[0]
        rune_body, why = _rune_page((base.get("runes") or {}).get("page"), runes)
        if not rune_body or str(rune_body["keystone"]) != str(ks):
            outcomes.append({"source": "lolalytics", "key": key, "state": "unavailable",
                             "why": why or "rune page keystone differs from the archetype's"})
            continue
        rune_body = {**rune_body, "shards": shards, "scope": "role-wide"}
        before = len(dropped)
        blocks = _blocks(_keystone_blocks(m, styles[ks], boots, starting, lines), catalog, dropped)
        if not any(b["type"] == "Core" for b in blocks):
            outcomes.append({"source": "lolalytics", "key": key, "state": "unavailable",
                             "why": "no core item is in the catalog"})
            continue
        order = (base.get("skills") or {}).get("order")
        skills = order if _skills_ok(order, champ) else None
        missing = [n for n, ok_ in (("spells", spells), ("shards", len(shards) == 3), ("skills", skills)) if not ok_]
        bodies.append(_body(champ, role, f"Auto {kname(ks)} {champ} {role.capitalize()}", key, patch, rune_body, blocks,
                            _plan(spells, skills), {"archetypes": base.get("patch") or arch.get("patch"),
                                                    "lolalytics": lola.get("patch")}, champ_id))
        why = "built" + (f"; not read: {', '.join(missing)}" if missing else "")
        if kname(ks) not in KEYSTONE_STYLES:
            why += f"; {kname(ks)} not in KEYSTONE_STYLES, used the champion's main styles"
        if len(dropped) > before:
            why += f"; {len(dropped) - before} item ids not in the catalog"
        outcomes.append({"source": "lolalytics", "key": key, "state": "built", "why": why})


def _coachless(champ, role, stores, pool, patch, champ_id, bodies, outcomes, dropped):
    def out(state, why):
        outcomes.append({"source": "coachless", "key": "coachless", "state": state, "why": why})
    if champ not in pool:
        return out("skipped", "not in the pool")
    st = ((((stores["stats"].get("champions") or {}).get(champ) or {}).get("roles") or {}).get(role))
    page = build_engine._coach_page(st, None) if st else None
    if not page:
        return out("unavailable", "coachless has no rune reading for this role")
    assert st  # page is only set from a non-empty st
    catalog, runes = stores["catalog"], stores["runes"]
    ks = page["keystone"]
    rune_body, why = _rune_page([ks, *page["primary"], *page["secondary"]], runes)
    if not rune_body or len(page["shards"]) != 3 or not all(page["shards"]):
        return out("unavailable", why or "coachless page has no 3 shards")
    rune_body = {**rune_body, "shards": dict(zip(("offense", "flex", "defense"), page["shards"], strict=False)), "scope": "role-wide"}
    own = (st.get("itemsByKeystone") or {}).get(str(ks)) or None
    rows = sorted((r for r in own or st.get("items") or [] if (r.get("n") or 0) >= MIN_GAMES),
                  key=lambda r: -r["share"])
    tags = lambda r: set((catalog.get(str(r["id"])) or {}).get("t") or [])  # noqa: E731
    note = lambda r: f"{r['wrPost']}% win rate over {r['n']:,} games"  # noqa: E731
    boots = [r for r in rows if "Boots" in tags(r)][:1]
    rest = [r for r in rows if "Boots" not in tags(r) and not tags(r) & NOT_ITEMS and str(r["id"]) in catalog]
    for r in rows:  # catalog misses are listed, not shown
        if str(r["id"]) not in catalog and str(r["id"]) not in dropped:
            dropped.append(str(r["id"]))
    spec = {"Boots": [(r["id"], note(r)) for r in boots],
            "Core": [(r["id"], note(r)) for r in rest[:3]],
            "Post-Core": [(r["id"], note(r)) for r in rest[3:6]]}
    blocks = _blocks(spec, catalog, dropped)
    if not any(b["type"] == "Core" for b in blocks):
        return out("unavailable", "no item reached the minimum games")
    spells = [r["id"] for r in sorted(st.get("spells") or [], key=lambda r: -r["share"])[:2]]
    arch = ((((stores.get("archetypes") or {}).get("modes") or {}).get("ranked") or {}).get(champ) or {}).get(role) or {}
    same = sorted((a for a in arch.get("archetypes") or [] if a.get("state") == "ok" and a["keystone"] == ks),
                  key=lambda a: (-a["games"], -a["wr"], a["id"]))
    order = ((same[0].get("skills") or {}).get("order")) if same else None
    skills = order if _skills_ok(order, champ) else None
    missing = [n for n, v in (("spells", spells), ("skills", skills)) if not v]
    kname = (runes.get(str(ks)) or {}).get("name") or str(ks)
    bodies.append(_body(champ, role, f"Auto Coachless {champ} {role.capitalize()}", "coachless", patch, rune_body,
                        blocks, _plan(spells, skills, {str(i): SPELL_NOTE for i in spells}),
                        {"coachless": stores["stats"].get("patch")}, champ_id))
    out("built", f"built under {kname}" + (f"; items are role-wide, no {kname} rows" if own is None else "")
        + (f"; not read: {', '.join(missing)}" if missing else ""))


def generate(champ: str, role: str, stores: dict, pool: dict, live: str, lines: dict | None = None) -> dict:
    """Bodies to save, one outcome per source, and the item ids missing from the catalog.
    `lines` is {item id: "Take this ..."}, put above each item's win-rate line."""
    bodies, outcomes, dropped = [], [], []
    cc = stores.get("catalogChamps") or {}
    champ_id = next((c["k"] for c in (cc.values() if isinstance(cc, dict) else cc) if c.get("n") == champ), None)
    _lolalytics(champ, role, stores, live, champ_id, bodies, outcomes, dropped, lines or {})
    _coachless(champ, role, stores, pool, live, champ_id, bodies, outcomes, dropped)
    return {"bodies": bodies, "outcomes": outcomes, "dropped": dropped}


def demo():
    runes = {"1": {"name": "Key", "tree": 10, "row": 0}, "2": {"tree": 10, "row": 1}, "3": {"tree": 10, "row": 2},
             "4": {"tree": 10, "row": 3}, "5": {"tree": 20, "row": 1}, "6": {"tree": 20, "row": 2}}
    cat = {"100": {"t": ["Boots"], "g": 300}, "999": {"t": [], "g": 0},
           "200": {"t": ["CriticalStrike"], "g": 3000, "st": ["50 Attack Damage"], "f": ["300"], "to": []},
           "201": {"t": ["CriticalStrike"], "g": 3000, "st": ["50 Attack Damage"], "to": []},
           "202": {"t": [], "g": 3000, "st": ["60 Armor"], "to": []}, "300": {"t": [], "g": 800, "to": ["200"]}}
    cat = {i: {"id": i, "n": f"Item {i}", **c} for i, c in cat.items()}
    slot = lambda n, pick: {"n": n, "pick": pick, "wr": 50.0}  # noqa: E731
    lola = {"n": 1000, "patch": "1.0", "boots": {"100": {"n": 400, "wr": 51.0}, "998": {"n": 60, "wr": 50.0}},
            "items": {"200": {"1": slot(600, 60), "2": slot(300, 30)}, "201": {"1": slot(2, 0.2), "2": slot(500, 50)},
                      "202": {"3": slot(50, 5)}}}
    page = {"id": "a", "keystone": 1, "core": [200], "wr": 50.0, "games": 90, "state": "ok", "patch": "1.0",
            "runes": {"page": [1, 2, 3, 4, 5, 6]}}
    stores = {"archetypes": {"modes": {"ranked": {"Foo": {"top": {"archetypes": [page]}}}}},
              "lolalytics": {"champions": {"Foo": {"top": lola}}}, "stats": {"champions": {}}, "catalog": cat, "runes": runes}
    r = generate("Foo", "top", stores, {}, "1.1", lines={"200": "Take this when X"})
    (b,) = r["bodies"]
    assert b["name"] == "Auto Key Foo Top" and b["patch"] == "1.1" and b["autoKey"] == "lola:1"
    got = {x["type"]: [i["id"] for i in x["items"]] for x in b["blocks"]}
    assert got == {"Boots": ["100"], "Components": ["300"], "Root": ["200"], "Core": ["201", "200"], "Armor": ["202"]}, got
    assert b["blocks"][2]["items"][0]["note"] == "Take this when X\n50.0% win rate over 900 games across item slots"
    assert r["dropped"] == ["998"] and r["outcomes"][0]["state"] == "built", r
    assert "not read: spells, shards, skills" in r["outcomes"][0]["why"] and "Key not in KEYSTONE_STYLES" in r["outcomes"][0]["why"]
    assert [o["state"] for o in r["outcomes"]] == ["built", "skipped"]  # coachless: not in the pool
    assert _skills_ok("QEWQQRQEQEREEWWRWW", "Gwen") and not _skills_ok("Q" * 18, "Gwen")
    assert _skills_ok("Q" * 6 + "W" * 6 + "E" * 6, "Jayce")
    stores["runes"]["3"]["row"] = 1
    assert generate("Foo", "top", stores, {}, "1.1")["outcomes"][0]["state"] == "unavailable"
