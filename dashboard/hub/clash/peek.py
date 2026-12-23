"""Next-Town-Hall levels from the Clash wiki, before the npm package carries them (mark 2026-11-16-015441 #1).

Wiki editors stage a new Town Hall's levels from the creator sneak peeks, some rows still inside <!-- -->. `parse`
reads every level table on an entity's page; `build` keeps the levels the package lacks and gives each a Town Hall
through the building its table names (Laboratory, Hero Hall, Pet House levels map to the Town Hall they need).
The result is an overlay `gamedata._load` merges in as levels flagged `peek: true` (unconfirmed); a level the
package already has always wins, so the overlay fades out by itself once the package catches up."""

from __future__ import annotations

import json
import re
import urllib.parse
import urllib.request
from pathlib import Path

from .gamedata import _camel

API = "https://clashofclans.fandom.com/api.php"
_TABLE = re.compile(r"\{\|(.*?)\n\|\}", re.S)
_ATTR = re.compile(r'^\s*(?:[a-z-]+\s*=\s*"[^"]*"\s*)+\|')
_RES = re.compile(r"Dark Elixir|Elixir|Gold|Gems")
_REQ = ("Town Hall", "Laboratory", "Hero Hall", "Pet House")
# entity categories whose level line the overlay extends; equipment and modules have no Town Hall column
CATS = {"troop", "spell", "siege-machine", "wall", "pet", "hero", "defense", "trap", "resource", "army", "research", "town-hall", "guardian"}


def _cell(s: str) -> str:
    return _ATTR.sub("", s).strip()


def _num(s: str):
    m = re.match(r"\s*(\d[\d,]*)", s)
    return int(m[1].replace(",", "")) if m else None


def _time(s: str):
    """'15d 12h' -> {'days': 15, 'hours': 12}; None for N/A or blank."""
    parts = dict((u, int(n)) for n, u in re.findall(r"(\d+)\s*([dhms])\b", s))
    if not parts:
        return None
    return {"days": parts.get("d", 0), "hours": parts.get("h", 0), "minutes": parts.get("m", 0), "seconds": parts.get("s", 0)}


def parse(text: str) -> list[dict]:
    """Every row of every level table: {level, cost, resource, time, req: (building, level) | None}."""
    text = text.replace("<!--", "").replace("-->", "")  # staged rows are commented out; their cells are what we want
    out = []
    for m in _TABLE.finditer(text):
        body = m.group(1)
        heads = [h for line in body.split("\n") if line.startswith("!") for h in line[1:].split("!!")]
        if not heads or "Level" not in heads[0] or "Charge" in heads[0] or "colheader" in heads[0]:
            continue
        col = {}
        for i, h in enumerate(heads):
            if "Cost" in h and "cost" not in col:
                col["cost"], col["resource"] = i, (_RES.search(h) or [None])[0]
            elif "Time" in h and "time" not in col:
                col["time"] = i
            elif "Level Required" in h and "req" not in col:
                b = next((b for b in _REQ if b in h), None)
                if b:
                    col["req"], col["req_b"] = i, b
        th_table = heads[0].startswith("TH Level")  # the Town Hall's own table: each level needs itself
        if "cost" not in col or ("req" not in col and not th_table):
            continue
        for row in body.split("\n|-")[1:]:
            cells = [_cell(c) for line in row.split("\n") if line.startswith("|") and not line.startswith(("|-", "|}"))
                     for c in line[1:].split("||")]
            if len(cells) != len(heads) or _num(cells[0]) is None:
                continue  # rowspan rows and notes: skip rather than guess which column shifted
            out.append({"level": _num(cells[0]), "cost": _num(cells[col["cost"]]), "resource": col["resource"],
                        "time": _time(cells[col["time"]]) if "time" in col else None,
                        "req": ("Town Hall", _num(cells[0])) if th_table else (col["req_b"], _num(cells[col["req"]]))})
    return out


def _th_of(rows: list[dict]) -> dict:
    """A building's level -> the Town Hall it needs, from its own table rows."""
    return {r["level"]: r["req"][1] for r in rows if r["req"] and r["req"][0] == "Town Hall" and r["req"][1]}


def build(index: dict, pages: dict[str, str], th_top: int) -> dict:
    """Overlay {dataId: {"levels": [...], "town_hall": th}} for levels past the package, at Town Hall th_top + 1."""
    rows = {name: parse(t) for name, t in pages.items()}
    by_name = {e["name"]: e for e in index.values() if e.get("category") in CATS}
    via = {b: _th_of(rows.get(b, [])) for b in _REQ[1:]}
    # a hall level the wiki lacks a Town Hall for comes from the package's own table
    for b in _REQ[1:]:
        e = by_name.get(b)
        for lv in (e or {}).get("levels", []):
            via[b].setdefault(lv["level"], lv.get("townHallRequired"))
    nxt = th_top + 1
    out = {}
    for name, e in by_name.items():
        have = max((lvl["level"] for lvl in e.get("levels", [])), default=0)
        base = e.get("sc_base") or have  # a supercharged line: new normal levels follow the last normal one
        new = []
        for r in rows.get(name, []):
            if r["level"] <= base or r["cost"] is None:
                continue
            b, n = r["req"]
            th = n if b == "Town Hall" else via.get(b, {}).get(n)
            if th != nxt:
                continue
            new.append({"level": r["level"], "buildCost": r["cost"], "buildCostResource": r["resource"],
                        "buildTime": r["time"] or {}, "peek": True,
                        # the package's own Town Hall levels carry no requirement; any other level needs the new hall
                        **({} if e["category"] == "town-hall" else {"townHallRequired": nxt}),
                        **({"heroHallLevelRequired": n} if b == "Hero Hall" else {})})
        if new:
            out[e["dataId"]] = {"name": name, "levels": sorted({x["level"]: x for x in new}.values(), key=lambda x: x["level"])}
    hall = by_name.get("Hero Hall")
    for h in out.get(hall["dataId"], {}).get("levels", []) if hall else []:  # a hero's cap is read off the Hero Hall's own row
        h["heroLevelCaps"] = {_camel(index[i]["id"]): max(lv) for i, v in out.items() if index[i]["category"] == "hero"
                              and (lv := [x["level"] for x in v["levels"] if x.get("heroHallLevelRequired", 0) <= h["level"]])}
    return out


def _page(name: str, category: str, get) -> str | None:
    """The entity's wikitext, None when the wiki has no page. A failed read raises: the wiki answers 200 for a missing page."""
    tries = ([f"{name}/Home Village"] if category not in ("troop", "spell", "hero", "pet", "siege-machine") else []) + [name]
    for p in tries:
        r = get(f"{API}?" + urllib.parse.urlencode({"action": "parse", "page": p, "prop": "wikitext", "format": "json", "redirects": 1}))
        t = r.get("parse", {}).get("wikitext", {}).get("*")
        if t:
            # tabbed pages pull the village table in from a subpage: {{:Barbarian/Home Village}}
            for sub in re.findall(r"\{\{:([^}|]+/Home Village)\}\}", t):
                s = get(f"{API}?" + urllib.parse.urlencode({"action": "parse", "page": sub, "prop": "wikitext", "format": "json"}))
                t += "\n" + s.get("parse", {}).get("wikitext", {}).get("*", "")
            return t
    return None


def _get_json(url: str):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (Hub clash tracker)"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def fetch(index: dict, th_top: int, out: Path, get=_get_json) -> dict:
    """Read every entity's wiki page, write the overlay to `out`, return a count summary. An entity whose page could
    not be read keeps its last overlay entry: queued upgrades hang on those levels."""
    pages, failed = {}, set()
    for e in index.values():
        if e.get("category") in CATS and e["name"] not in pages and not e.get("geared_of"):  # a variant has no page
            try:
                t = _page(e["name"], e["category"], get)
            except Exception:
                failed.add(e["name"])
                continue
            if t:
                pages[e["name"]] = t
    ov = build(index, pages, th_top)
    try:
        last = json.loads(out.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        last = {}
    if last.get("town_hall") == th_top + 1:
        ov |= {int(k): v for k, v in last.get("entities", {}).items() if v.get("name") in failed and int(k) in index}
    # nothing read, or a page every other one takes its Town Hall from is missing: keep the last overlay whole
    if not ov or failed & set(_REQ[1:]):
        return {"entities": 0, "levels": 0, "pages": len(pages), "failed": len(failed)}
    rel = last.get("release_at", {})  # release times are typed in by hand (the wiki has none): carry them over
    tmp = out.with_suffix(".tmp")
    tmp.write_text(json.dumps({"town_hall": th_top + 1, "release_at": rel, "entities": ov}, indent=1), encoding="utf-8")
    tmp.replace(out)
    return {"entities": len(ov), "levels": sum(len(v["levels"]) for v in ov.values()), "pages": len(pages), "failed": len(failed)}


def refresh(get=_get_json) -> dict:
    """The daily job's step: read the wiki against the bare package (no overlay, or its own levels would hide
    themselves) at the package's top Town Hall, write the overlay beside the store, drop the caches."""
    from . import gamedata
    out = gamedata.peek_path()
    if out is None:
        return {"error": "no store"}
    idx = gamedata._load(str(gamedata.root()), 0)
    th_top = max(lvl["level"] for e in idx.values() if e["id"] == "town-hall" for lvl in e.get("levels", []))
    res = fetch(idx, th_top, out, get)
    gamedata.reload()
    return {"town_hall": th_top + 1, **res}
