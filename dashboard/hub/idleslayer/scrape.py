"""One-time Idle Slayer wiki pull: Ascension + Ultra Ascension tables -> tree.json.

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
GAME_REQUIRES = {"base:galas-bone": ["base:skeleton", "missing:in-game-requirement"]}
# Astral Slayer is what opens the Astral section, so it cannot be gated by itself.
GATE_OVERRIDE = {"ua:astral-slayer": "ultra_ascended"}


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
        raise ScrapeError(f"unparseable cost {text!r} for {who}")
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
            return r[i] if i is not None and i < len(r) else ""
        attrs, ctext = _cell(get("cost"))
        name = _clean(_cell(get("name"))[1])
        out.append({
            "name": name,
            "wiki_cost": _cost(attrs, ctext, f"{who}:{name}"),
            "effect": _clean(get("effect")),
            "requires_raw": _clean(get("req")),
            "all": _clean(get("all")).lower() == "yes",
            "astral": _clean(get("astral")),
            "image": (re.search(r"\[\[File:([^|\]]+)", get("image")) or [None, ""])[1].strip(),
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
            for sc in scopes:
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
            sprite = cname + ".png"
        else:
            for c in (n["image"], n["name"] + ".png"):
                sprite = sprite or (c if c in sprites else by_alnum.get(_alnum(Path(c).stem)) if c else None)
        out.append({k: n[k] for k in ("id", "phase", "section", "name", "wiki_cost", "effect", "requires_raw",
                                      "requires", "requires_all", "requires_flag", "reset", "astral_locked",
                                      "gate")} | {"gx": gx, "gy": gy, "sprite": sprite})
    return out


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
    main()
