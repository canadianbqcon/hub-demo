"""Scraper tests: synthetic rows for each wiki table format, then the real fixtures."""
from pathlib import Path

import pytest

from idleslayer import scrape

HERE = Path(__file__).parent
NOCAP = {"pos": {}, "sprites": set()}  # synthetic cases never read the game capture

BASE = """==Ascension Skills==
{|class="wikitable"
!class=unsortable|Name!!Cost!!Effect!!Required Ascension Upgrades!!All requirements needed
|-
||Silver Money Amulet||5||x||||
|-
||Minions||5||y||||
|-
||Rock And Stone||15,000||z||||
|-
||Wall Breaker||10||w||Silver Money Amulet,Minions||No
|-
||[[Idle Earrings|Idle Earrings I]]||20||e||||
|-
||Both||7||b||Silver Money Amulet, Minions||Yes
|-
||Pink Ore||50||p||||
|-
||Gold Hammer||1.80e8<br/>180 M||h||Both||
|}
Trailing text.
"""

UA = """==New Ascension Upgrades==
{|class="wikitable mw-collapsible
!Image
!Name
!Cost
!Effect
!Required Ascension Upgrades
|-
|[[File:Pink Ore.png|40px]]
|Pink Ore
|5 SP
|Gain 6% bonus CpS.
|Silver Money Amulet, Minions
|-
|[[File:Orange Ore.png|40px]]
|Orange Ore
|5.00e8<br/>500 M SP
|Gain.
|Silver Money Amulet and Minions
|-
|[[File:Stone.png|40px]]
|Stone Thing
|9 SP
|Needs the pair.
|Rock and Stone
|-
|[[File:Ear.png|40px]]
|Ear Thing
|9 SP
|Needs a link label.
|Idle Earrings I
|}

==Wind Dash==
Intro.
{| class="wikitable sortable"
! class="unsortable" |Image
!Name
!Astral<ref name=":0">note</ref>
!Cost
! class="unsortable" |Description
|-
|[[File:Soul to Wind.png|40x40px]]
|Soul to Wind
|Yes, Locked
| data-sort-value="3.5e5" | 350,000 SP
|Faster.
|}
"""


def p(base=BASE, ua=UA):
    return {n["id"]: n for n in scrape.parse(base, ua, NOCAP)}


def test_base_row_yes_is_all_of():
    n = p()["base:both"]
    assert n["requires"] == ["base:silver-money-amulet", "base:minions"]
    assert n["requires_all"] is True and n["requires_flag"] is False


def test_base_row_no_is_any_of():
    n = p()["base:wall-breaker"]
    assert n["requires"] == ["base:silver-money-amulet", "base:minions"]
    assert n["requires_all"] is False


def test_ua_and_is_all_of():
    n = p()["ua:orange-ore"]
    assert n["requires"] == ["base:silver-money-amulet", "base:minions"]
    assert n["requires_all"] is True and n["requires_flag"] is False


def test_ua_bare_comma_is_all_of_and_flagged():
    n = p()["ua:pink-ore"]
    assert n["requires_all"] is True and n["requires_flag"] is True
    assert len(n["requires"]) == 2


def test_wiki_gap_stays_unresolved_so_it_locks():
    import json
    t = {n["id"]: n for n in json.load(open(Path(__file__).parent / "tree.json"))}
    assert t["ua:pink-ore"]["requires"] == ["base:blue-ore", "missing:yellow-ore"]


def test_link_label_reduced():
    ids = p()
    assert "base:idle-earrings-i" in ids and ids["base:idle-earrings-i"]["name"] == "Idle Earrings I"


def test_case_insensitive_name_with_and_inside():
    # "Rock and Stone" (UA text) is one name, not "Rock" + "Stone"
    assert p()["ua:stone-thing"]["requires"] == ["base:rock-and-stone"]


def test_ua_link_label_requirement_resolves():
    assert p()["ua:ear-thing"]["requires"] == ["base:idle-earrings-i"]


def test_costs():
    ids = p()
    assert ids["ua:soul-to-wind"]["wiki_cost"] == 350000  # data-sort-value
    assert ids["ua:orange-ore"]["wiki_cost"] == 500000000  # 5.00e8<br/>500 M
    assert ids["base:rock-and-stone"]["wiki_cost"] == 15000


def test_last_base_row_closed_by_table_end():
    n = p()["base:gold-hammer"]
    assert n["wiki_cost"] == 180000000 and n["requires"] == ["base:both"]


def test_same_name_two_phases_two_ids():
    ids = p()
    assert ids["base:pink-ore"]["wiki_cost"] == 50 and ids["ua:pink-ore"]["wiki_cost"] == 5
    assert ids["base:pink-ore"]["phase"] == "base" and ids["ua:pink-ore"]["phase"] == "ua"


def test_reset_gate_astral_lock():
    ids = p()
    assert ids["base:minions"]["reset"] == "ua" and ids["base:minions"]["gate"] is None
    assert ids["ua:pink-ore"]["reset"] == "ua" and ids["ua:pink-ore"]["gate"] == "ultra_ascended"
    w = ids["ua:soul-to-wind"]
    assert w["reset"] == "astral" and w["gate"] == "orchard" and w["astral_locked"] is True
    assert w["requires"] == [] and w["requires_raw"] == ""


def test_unresolved_name_raises():
    bad = BASE.replace("||Both||7||b||Silver Money Amulet, Minions||Yes", "||Both||7||b||Nope||")
    with pytest.raises(scrape.ScrapeError):
        scrape.parse(bad, UA, NOCAP)


def test_two_node_cycle_raises():
    cyc = """==Ascension Skills==
{|class="wikitable"
!Name!!Cost!!Effect!!Required Ascension Upgrades!!All requirements needed
|-
||A||1||a||B||
|-
||B||1||b||A||
|}
"""
    with pytest.raises(scrape.ScrapeError):
        scrape.parse(cyc, "", NOCAP)


def test_bad_cost_raises():
    with pytest.raises(scrape.ScrapeError):
        scrape.parse(BASE.replace("||Minions||5||", "||Minions||lots||"), UA, NOCAP)


def test_repeated_name_in_phase_gets_section_suffix():
    head, _, tail = UA.rpartition("|}\n")
    ua = head + "|-\n|[[File:x.png]]\n|Pink Ore\n|No\n|7 SP\n|Dup.\n|}\n" + tail
    ids = p(ua=ua)
    assert "ua:pink-ore@new-ascension-upgrades" in ids and "ua:pink-ore@wind-dash" in ids
    assert "ua:pink-ore" not in ids
    ua2 = ua.replace("|Idle Earrings I\n|}", "|Pink Ore\n|}", 1)  # naming it as a prerequisite is ambiguous
    with pytest.raises(scrape.ScrapeError):
        scrape.parse(BASE, ua2, NOCAP)


def test_duplicate_id_in_one_section_raises():
    dup = BASE.replace("||Minions||5||y||||", "||Minions||5||y||||\n|-\n||Minions||6||y||||")
    with pytest.raises(scrape.ScrapeError):
        scrape.parse(dup, UA, NOCAP)


@pytest.fixture(scope="module")
def real():
    base = (HERE / "fixtures" / "Ascension.wikitext").read_text()
    ua = (HERE / "fixtures" / "Ultra_Ascension.wikitext").read_text()
    return scrape.parse(base, ua)


def test_real_unique_ids(real):
    # The plan expected 281; the page has 122 base rows + 158 post-UA rows (the spec counted 27
    # in "After the Second Boss", but one of its 27 File links sits inside an effect, 26 rows).
    assert len(real) == 280
    assert len({n["id"] for n in real}) == 280
    assert sum(n["phase"] == "base" for n in real) == 122


def test_real_every_requirement_resolved(real):
    assert not [n["id"] for n in real if n["requires_raw"] and not n["requires"]]


def test_real_positions_and_sprites(real):
    pos = [n for n in real if n["gx"] is not None]
    assert len(pos) == 121 and all(n["phase"] == "base" for n in pos)
    sprites = HERE / "frontend" / "static" / "sprites"
    assert all(n["sprite"] and (sprites / n["sprite"]).is_file() for n in pos)


def test_real_giant_horde_unpositioned(real):
    g = {n["id"]: n for n in real}["base:giant-horde"]
    assert g["gx"] is None and g["gy"] is None


def test_real_portals_and_hammer(real):
    ids = {n["id"]: n for n in real}
    assert ids["base:portals"]["wiki_cost"] == 12
    assert ids["base:gold-hammer"]["wiki_cost"] == 180000000


def test_every_node_graded():
    import json
    for n in json.load(open(HERE / "tree.json")):
        assert n.get("grade") in {"S", "A", "B", "C", "D"}, n["id"]
        assert isinstance(n.get("why"), str) and n["why"].strip() and "—" not in n["why"], n["id"]


def test_rerun_keeps_grades():
    old = [{"id": "base:a", "grade": "S", "why": "x"}, {"id": "base:b"}]
    new = [{"id": "base:a"}, {"id": "base:b"}, {"id": "base:c"}]
    scrape.carry_grades(new, old)
    assert new[0] == {"id": "base:a", "grade": "S", "why": "x"} and "grade" not in new[1] and "grade" not in new[2]
