"""One-time Idle Slayer wiki pull: Ascension + Ultra Ascension tables -> tree.json; `--divinities`
reads the saved Divinity and Divinity Tier List fixtures -> divinities.json plus sprites/div.

Run by hand from dashboard/hub: `python3 -m idleslayer.scrape`. The Hub never calls the wiki.
Fails closed (ScrapeError, nothing written) on an unresolved prerequisite, duplicate id,
cycle or unparseable cost.
"""
import json
import re
import shutil
import sys
import urllib.parse
import urllib.request
from decimal import Decimal, InvalidOperation
from pathlib import Path

HERE = Path(__file__).parent
API = "https://idleslayer.fandom.com/api.php"
UA_HEADER = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
CAPTURE_DIR = Path("data/workbench/options/idle-slayer-tree")  # under the vault

# UA page section -> (reset, gate), from each section's intro text. Sections not listed that
# carry a Cost column make parse() fail, so new wiki content is never dropped silently.
UA_SECTIONS = {
    "new ascension upgrades": ("ua", "ultra_ascended"),
    "astral upgrades": ("astral", "astral_slayer"),
    "wind dash": ("astral", "orchard"),
    "after the first boss": ("astral", "first_boss"),
    "grapple run": ("astral", "first_boss"),  # "shortly after obtaining the above upgrade"
    "coimbo shield": ("astral", "coimbo_shield"),  # bought in the Lounge
    "ascending heights": ("astral", "colo_quest"),  # Colo's Quest reward
    "after the second boss": ("astral", "second_boss"),
}
# Names a requirement cell cites but neither wiki page has a row for (Yellow Ore is a real
# in-game node, sprite in the capture, missing from the wiki table). Kept in `requires` as an
# unresolved `missing:` id so the node stays locked, and flagged; any other unresolved name fails the scrape.
WIKI_GAPS = {"yellow ore"}
# The game (capture 2026-11-12) shows Gala's Bone locked with Skeleton owned, so the wiki's
# requirement is incomplete; an unresolved id keeps it locked and flagged until edited (spec delta 4).
GAME_REQUIRES = {"base:galas-bone": ["base:skeleton", "missing:in-game-requirement"],
                 # 2026-12-13 clip: links run from Ramen and Stew into Astral Slayer; the wiki's Astral table has no
                 # requirement column. Both unowned in the clip, so all-of vs any-of is unknown: flagged, all-of.
                 "ua:astral-slayer": ["base:ramen", "base:stew"]}
# Astral Slayer is what opens the Astral section, so it cannot be gated by itself.
GATE_OVERRIDE = {"ua:astral-slayer": "ultra_ascended"}

# The wiki has no positions for post-UA nodes. These are game px read off Sam's 2026-12-13 clip of the
# in-game tree (clip fit from 64 base nodes, rms ~2 game px), snapped to the 40 px grid the base nodes sit on.
# Provisions (needs Leadership Master) is not in the clip and stays unplaced.
UA_POS = {
    "ua:stones-of-time": (95.53, 84.0), "ua:village-key": (95.53, 124.0), "ua:dangerous-while-alone": (95.53, 164.0),
    "ua:blessing-of-cronus": (95.53, 237.33),
    "ua:hot-desert": (295.53, 4.0), "ua:ancient-quests": (335.53, 4.0),
    "ua:orange-ore": (295.53, 140.7), "ua:pink-ore": (402.2, 140.7),
    "ua:3-rows": (548.87, 70.67), "ua:astral-slayer": (615.53, 200.67),
    "ua:giant-horde": (602.2, 277.33), "ua:magic-beetle-box": (655.53, 317.33),
    "ua:souls-surge-i": (575.53, 357.33), "ua:souls-surge-ii": (615.53, 357.33),
    "ua:triple-silvers": (655.53, 357.33), "ua:the-eye-of-providence": (695.53, 357.33),
    "ua:reincarnation": (615.53, 397.33), "ua:wanders-path": (615.53, 437.33), "ua:generations": (655.53, 437.33),
    "ua:rare-soul-vase": (468.87, 397.33), "ua:unique-soul-vase": (468.87, 437.33), "ua:chemical-x": (428.87, 437.33),
    "ua:climbing-boots": (428.87, 517.33), "ua:bonus-sphere-control": (428.87, 557.33),
    "ua:bonus-stage-3": (468.87, 557.33), "ua:board-the-platforms": (508.87, 557.33),
    "ua:silver-spirit": (468.87, 597.33), "ua:clerics-staff": (428.87, 597.33), "ua:shadow-essence": (428.87, 637.33),
    "ua:rage-mode": (215.53, 584.0), "ua:already-enraged": (255.53, 584.0), "ua:outrage": (295.53, 584.0),
    "ua:bad-tempered": (388.87, 584.0), "ua:endless-aggression": (348.87, 544.0),
    "ua:uncontrolled-anger": (348.87, 624.0), "ua:inner-power": (308.87, 530.67),
}
# Same clip: base nodes the 2026-11-12 capture placed off their game spot. Book of Efficiency V sits straight
# under Idle Earrings of Unity in the game; the capture had it 6.67 px left, which drew a slanted link.
BASE_POS = {"base:book-of-efficiency-v": (135.53, 544.0)}
# Same clip: the game's card at the wiki's "Pink Ore" UA spot reads "Yellow Ore", needing Blue Ore and Pink Ore
# (the wiki swapped the names, which left the node waiting on a Yellow Ore no row has). Applied after
# resolution, so the id stays ua:pink-ore and owned rows keep matching.
GAME_FIX = {"ua:pink-ore": {"name": "Yellow Ore", "requires_raw": "Blue Ore, Pink Ore", "requires": ["base:blue-ore", "base:pink-ore"],
                            "requires_flag": False, "sprite": "Yellow Ore.png"}}
# Same clip: post-UA nodes the game has and the wiki has no row for. Costs and effects off the game's cards.
GAME_ONLY = [
    ("ua:cyan-ore", "Cyan Ore", 40 * 10**12, "Gain +4% CpS bonus.", "ua:generations", (695.53, 437.33)),
    ("ua:mirror-force", "Mirror Force", 40 * 10**12, "Gain +4% Souls bonus.", "ua:generations", (655.53, 477.33)),
    ("ua:fury", "Fury", 10, "When getting the Horde Random Event, your Rage Mode cooldown will be reduced by 50%.",
     "ua:rage-mode", (255.53, 624.0)),
    ("ua:book-of-efficiency-vi", "Book of Efficiency VI", 100 * 10**12,
     "Doubling your offline Coin gains also grants +20% extra offline Slayer Points gains.",
     "base:book-of-efficiency-v", (135.53, 584.0)),
]


class ScrapeError(Exception):
    pass


def _norm(s):
    return re.sub(r"\s+", " ", s).strip().casefold()


def _alnum(s):
    return re.sub(r"[^a-z0-9]", "", s.casefold())


def _slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower().replace("'", "")).strip("-")


def _clean(s):
    s = re.sub(r"<ref[^>]*>.*?</ref>", "", s, flags=re.S)
    s = re.sub(r"\[\[File:[^\]]*\]\]", "", s)
    s = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", s)
    s = re.sub(r"<br\s*/?>", " ", s)
    s = re.sub(r"</?[a-zA-Z][^>]*>", "", s).replace("''", "")
    return re.sub(r"\s+", " ", s).strip()


def _cell(raw):
    """Split a raw cell into (attrs, text); `data-sort-value="x" | text` form."""
    m = re.match(r'^\s*((?:[\w-]+="[^"]*"\s*)+)\|(?!\|)(.*)$', raw, re.S)
    return (m.group(1), m.group(2)) if m else ("", raw)


def _cost(attrs, text, who):
    m = re.search(r'data-sort-value="([^"]*)"', attrs)
    s = m.group(1) if m else re.split(r"<br\s*/?>", text)[0]
    s = s.replace(",", "").replace("SP", "").strip()
    try:
        d = Decimal(s)
    except InvalidOperation:
        raise ScrapeError(f"unparseable cost {text!r} for {who}") from None
    if d < 0 or d != d.to_integral_value():
        raise ScrapeError(f"unparseable cost {text!r} for {who}")
    return int(d)


def _sections(wikitext):
    """[(heading, body)] for level-2 headings."""
    parts = re.split(r"^==([^=].*?[^=])==\s*$", wikitext, flags=re.M)
    return [(parts[i].strip(), parts[i + 1]) for i in range(1, len(parts) - 1, 2)]


def _tables(body):
    """Each wiki table in body as (columns, rows); a row is a list of raw cells."""
    out = []
    for t in re.findall(r"^\{\|.*?^\|\}", body, flags=re.S | re.M):
        cols, rows, cur = [], [], None
        for line in t.splitlines()[1:]:
            if line.startswith("|-") or line.startswith("|}"):
                if cur:
                    rows.append(cur)
                cur = []
            elif line.startswith("!"):
                for h in re.sub(r"<ref[^>]*>.*?</ref>", "", line[1:]).split("!!"):
                    cols.append(_norm(h.rsplit("|", 1)[-1]))
            elif line.startswith("|"):
                if cur is None:
                    cur = []
                text = line[1:]
                if text.startswith("|"):  # base format: `||a||b||c`
                    text = text[1:]
                cur.extend(text.split("||"))
            elif cur:  # continuation of the previous cell
                cur[-1] += " " + line
        out.append((cols, rows))
    return out


def _col(cols, *starts):
    for i, c in enumerate(cols):
        if any(c.startswith(s) for s in starts):
            return i
    return None


def _rows(table, who):
    """Table -> list of dicts: name, cost, effect, req, all, astral, image (raw where noted)."""
    cols, rows = table
    ix = {"name": _col(cols, "name"), "cost": _col(cols, "cost"), "effect": _col(cols, "effect", "description"),
          "req": _col(cols, "required"), "all": _col(cols, "all req"), "astral": _col(cols, "astral"),
          "image": _col(cols, "image")}
    out = []
    for r in rows:
        def get(k):
            i = ix[k]
            return r[i] if i is not None and i < len(r) else ""  # noqa: B023  # called within the same iteration
        attrs, ctext = _cell(get("cost"))
        name = _clean(_cell(get("name"))[1])
        out.append({
            "name": name,
            "wiki_cost": _cost(attrs, ctext, f"{who}:{name}"),
            "effect": _clean(get("effect")),
            "requires_raw": _clean(get("req")),
            "all": _clean(get("all")).lower() == "yes",
            "astral": _clean(get("astral")),
            "image": (re.search(r"\[\[File:([^|\]]+)", get("image")) or ("", ""))[1].strip(),
        })
    return out


def _names(raw, known):
    """Split a requirement text into names; returns (names, joined_by_comma)."""
    names, comma = [], False

    def with_and(tok):
        if known(tok) or _norm(tok) in WIKI_GAPS:
            return [tok]
        for m in re.finditer(r"\s+and\s+", tok, flags=re.I):
            if known(tok[:m.start()]):
                return [tok[:m.start()]] + with_and(tok[m.end():])
        raise ScrapeError(f"unresolved prerequisite {tok!r} in {raw!r}")

    toks = [t.strip() for t in raw.split(",")] if not known(raw) else [raw]
    comma = len(toks) > 1
    for t in toks:
        names += with_and(t)
    return names, comma


def _load_capture():
    sys.path.insert(0, str(HERE.parents[1]))  # dashboard/, for vault_path
    from vault_path import vault_root
    d = vault_root() / CAPTURE_DIR
    nodes = json.loads((d / "tree.json").read_text())["nodes"]
    return {
        "pos": {_norm(n["name"]): (n["gx"], n["gy"], n["name"]) for n in nodes},
        "sprites": {p.name for p in (d / "assets" / "sprites").glob("*.png")},
        "dir": d,
    }


def parse(base_wikitext, ua_wikitext, capture=None):
    capture = _load_capture() if capture is None else capture
    pos, sprites = capture["pos"], capture["sprites"]
    by_alnum = {_alnum(Path(s).stem): s for s in sprites}

    nodes = []  # in source order, resolved later
    for heading, body in _sections(base_wikitext):
        if _norm(heading) != "ascension skills":
            continue
        for t in _tables(body):
            for r in _rows(t, "base"):
                nodes.append({**r, "phase": "base", "section": heading, "reset": "ua", "gate": None})
    for heading, body in _sections(ua_wikitext):
        key = _norm(heading)
        for t in _tables(body):
            if _col(t[0], "cost") is None:
                continue
            if key not in UA_SECTIONS:
                raise ScrapeError(f"unknown section with a cost table: {heading!r}")
            reset, gate = UA_SECTIONS[key]
            for r in _rows(t, "ua"):
                nodes.append({**r, "phase": "ua", "section": heading, "reset": reset, "gate": gate})

    # Same name twice in one phase (Provisions, Astral Key on the real page) is two nodes:
    # every colliding node gets its section as a suffix, so ids stay stable on a re-scrape.
    seen = {}
    for n in nodes:
        seen.setdefault((n["phase"], _slug(n["name"])), []).append(n)
    ids = {}
    for (phase, slug), group in seen.items():
        for n in group:
            n["id"] = f"{phase}:{slug}" + (f"@{_slug(n['section'])}" if len(group) > 1 else "")
            if not slug or n["id"] in ids:
                raise ScrapeError(f"duplicate or empty id {n['id']!r}")
            ids[n["id"]] = n
            n["gate"] = GATE_OVERRIDE.get(n["id"], n["gate"])

    local = {"base": {}, "ua": {}}
    for n in nodes:
        local[n["phase"]].setdefault(_norm(n["name"]), []).append(n["id"])

    for n in nodes:
        scopes = [local[n["phase"]]] + ([local["base"]] if n["phase"] == "ua" else [])

        def find(name):
            for sc in scopes:  # noqa: B023  # called within the same iteration
                hit = sc.get(_norm(name), [])
                if len(hit) > 1:
                    raise ScrapeError(f"ambiguous prerequisite {name!r}: {hit}")
                if hit:
                    return hit[0]
            return None

        names, comma = _names(n["requires_raw"], lambda x: find(x) is not None) if n["requires_raw"] else ([], False)
        gaps = [x for x in names if _norm(x) in WIKI_GAPS]
        names = [x for x in names if _norm(x) not in WIKI_GAPS]
        # a wiki gap stays in requires as an id no node has, so the engine keeps the node locked
        n["requires"] = [find(x) for x in names] + ["missing:" + _norm(x).replace(" ", "-") for x in gaps]
        if n["phase"] == "base":
            n["requires_all"], n["requires_flag"] = n["all"], False
        else:  # UA tables have no all/any column: all-of, comma lists flagged for review
            n["requires_all"], n["requires_flag"] = True, bool(gaps) or (comma and len(names) > 1)
        if n["id"] in GAME_REQUIRES:
            n["requires"], n["requires_all"], n["requires_flag"] = GAME_REQUIRES[n["id"]], True, True
            n["requires_raw"] = n["requires_raw"] or ", ".join(ids[r]["name"] for r in n["requires"] if r in ids)
        n["astral_locked"] = n["astral"].lower().startswith("yes") and "locked" in n["astral"].lower()

    # cycle check (DFS, 0 new / 1 on stack / 2 done)
    mark = {}

    def visit(i):
        if mark.get(i) == 1:
            raise ScrapeError(f"prerequisite cycle through {i}")
        if mark.get(i) == 2:
            return
        mark[i] = 1
        for j in ids[i]["requires"]:
            if j in ids:
                visit(j)
        mark[i] = 2

    for i in ids:
        visit(i)

    out = []
    for n in nodes:
        gx = gy = sprite = None
        if n["phase"] == "base" and _norm(n["name"]) in pos:
            gx, gy, cname = pos[_norm(n["name"])]
            gx, gy = BASE_POS.get(n["id"], (gx, gy))
            sprite = cname + ".png"
        else:
            for c in (n["image"], n["name"] + ".png"):
                sprite = sprite or (c if c in sprites else by_alnum.get(_alnum(Path(c).stem)) if c else None)
            gx, gy = UA_POS.get(n["id"], (None, None))
        out.append({k: n[k] for k in ("id", "phase", "section", "name", "wiki_cost", "effect", "requires_raw",
                                      "requires", "requires_all", "requires_flag", "reset", "astral_locked",
                                      "gate")} | {"gx": gx, "gy": gy, "sprite": sprite}
                   | (GAME_FIX.get(n["id"], {}) if "missing:yellow-ore" in n["requires"] else {}))  # only while the wiki still has the swap
    # ponytail: game-only rows join when their prerequisite parsed; the real-fixture test pins the count
    for i, name, cost, effect, req, (gx, gy) in GAME_ONLY:
        if req in ids and i not in ids:
            out.append({"id": i, "phase": "ua", "section": "New Ascension Upgrades", "name": name, "wiki_cost": cost,
                        "effect": effect, "requires_raw": ids[req]["name"], "requires": [req], "requires_all": True,
                        "requires_flag": False, "reset": "ua", "astral_locked": False, "gate": "ultra_ascended",
                        "gx": gx, "gy": gy, "sprite": name + ".png"})
    return out


# ---- Divinities (base set only; the Dark and later sets are deferred until he can unlock them)

# Tier-list names with no row on the Divinity page: kept with the tier list's own cost, effect and image.
DIV_GAPS = {"multiplier increaser": "On the Tier List, missing from the Divinity page"}
DIV_SPRITES = HERE / "frontend" / "static" / "sprites" / "div"


def _dp(text, who):
    s = _clean(text).replace("DP", "").replace(",", "").replace(".", "").strip()  # the wiki writes both 1,800 and 1.800
    if not s.isdigit():
        raise ScrapeError(f"unparseable DP cost {text!r} for {who}")
    return int(s)


def _div_rows(body, who):
    out = []
    for cols, rows in _tables(body):
        ix = {k: _col(cols, k) for k in ("image", "name", "cost", "description")}
        if ix["name"] is None or ix["cost"] is None:
            continue
        for r in rows:
            get = lambda k: r[i] if (i := ix[k]) is not None and i < len(r) else ""  # noqa: E731, B023
            name = _clean(get("name"))
            out.append({"name": name, "cost": _dp(get("cost"), f"{who}:{name}"), "effect": _clean(get("description")),
                        "image": (re.search(r"\[\[File:([^|\]]+)", get("image")) or ("", ""))[1].strip() or None})
    return out


def parse_divinities(div_wikitext, tier_wikitext):
    """Base Divinities from the Divinity page's ==Divinities== table, ranked by the Tier List's groups
    (Tier 1 to 5, then 6 for "Require extra consideration"), each in its listed order."""
    base = next((b for h, b in _sections(div_wikitext) if _norm(h) == "divinities"), None)
    if base is None:
        raise ScrapeError("no ==Divinities== section on the Divinity page")
    rows, by_name = [], {}
    for r in _div_rows(base, "divinity"):
        r |= {"id": _slug(r["name"]), "tier": None, "tier_rank": None, "note": ""}
        if not r["id"] or any(x["id"] == r["id"] for x in rows):
            raise ScrapeError(f"duplicate or empty id {r['id']!r}")
        rows.append(r)
        by_name[_norm(r["name"])] = r
    tiers = re.split(r"\n==[^=]", tier_wikitext, maxsplit=1)[0]  # base part ends at the first set heading
    groups = re.split(r"'''<big>(.*?)</big>'''", tiers)
    for label, body in zip(groups[1::2], groups[2::2], strict=False):
        m = re.fullmatch(r"tier (\d)", _norm(label))
        tier = int(m.group(1)) if m else 6 if _norm(label) == "require extra consideration" else None
        if tier is None:
            raise ScrapeError(f"unknown tier group {label!r}")
        for rank, t in enumerate(_div_rows(body, f"tier {tier}"), 1):
            key = _norm(t["name"])
            if key not in by_name:
                if key not in DIV_GAPS:
                    raise ScrapeError(f"tier list name {t['name']!r} has no Divinity row")
                t |= {"id": _slug(t["name"]), "tier": None, "tier_rank": None, "note": DIV_GAPS[key]}
                if any(x["id"] == t["id"] for x in rows):
                    raise ScrapeError(f"duplicate id {t['id']!r}")
                rows.append(t)
                by_name[key] = t
            by_name[key]["tier"], by_name[key]["tier_rank"] = tier, rank
    return rows


def _sprite(image):
    """Download a wiki File: image once into sprites/div; None when it cannot be had."""
    if not image:
        return None
    dest = DIV_SPRITES / image
    if dest.exists():
        return image
    try:
        q = urllib.parse.urlencode({"action": "query", "titles": "File:" + image, "prop": "imageinfo", "iiprop": "url", "format": "json"})
        with urllib.request.urlopen(urllib.request.Request(API + "?" + q, headers={"User-Agent": UA_HEADER}), timeout=30) as r:
            page = next(iter(json.load(r)["query"]["pages"].values()))
        url = page["imageinfo"][0]["url"]
        # the image CDN 403s a browser User-Agent from a non-browser client (2026-11-24), so send a plain client name
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "idleslayer-hub-scrape/1.0"}), timeout=30) as r:
            dest.write_bytes(r.read())
        return image
    except Exception as e:  # a missing image only costs the icon
        print(f"no sprite for {image}: {e}")
        return None


def divinities_main():
    rows = parse_divinities((HERE / "fixtures" / "Divinity.wikitext").read_text(),
                            (HERE / "fixtures" / "Divinity_Tier_List.wikitext").read_text())
    DIV_SPRITES.mkdir(parents=True, exist_ok=True)
    out = [{k: r[k] for k in ("id", "name", "cost", "effect", "tier", "tier_rank", "note")} | {"sprite": _sprite(r["image"])}
           for r in rows]
    tmp = HERE / "divinities.json.tmp"
    tmp.write_text("[\n" + ",\n".join(json.dumps(r) for r in out) + "\n]\n")
    tmp.replace(HERE / "divinities.json")
    print(f"wrote {len(out)} divinities, {sum(1 for r in out if r['sprite'])} sprites")


def fetch(page):
    url = API + "?" + urllib.parse.urlencode({"action": "parse", "page": page, "prop": "wikitext", "format": "json"})
    req = urllib.request.Request(url, headers={"User-Agent": UA_HEADER})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)["parse"]["wikitext"]["*"]


def carry_grades(tree, old):
    """Keep hand-written grade/why across a re-scrape, matched by id."""
    prev = {n["id"]: n for n in old}
    for n in tree:
        for k in ("grade", "why"):
            if k in prev.get(n["id"], {}):
                n[k] = prev[n["id"]][k]


def main():
    tree = parse(fetch("Ascension"), fetch("Ultra_Ascension"))  # raises before anything is written
    cap = _load_capture()
    if (HERE / "tree.json").exists():
        carry_grades(tree, json.loads((HERE / "tree.json").read_text()))
    tmp = HERE / "tree.json.tmp"  # hand-graded file: write beside, then swap, so a crash cannot truncate it
    tmp.write_text("[\n" + ",\n".join(json.dumps(n) for n in tree) + "\n]\n")
    tmp.replace(HERE / "tree.json")
    dest = HERE / "frontend" / "static" / "sprites"
    dest.mkdir(parents=True, exist_ok=True)
    for f in (cap["dir"] / "assets" / "sprites").glob("*.png"):
        shutil.copy2(f, dest / f.name)
    print(f"wrote {len(tree)} nodes")


if __name__ == "__main__":
    divinities_main() if "--divinities" in sys.argv[1:] else main()
