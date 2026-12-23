"""Capture the TFT fixtures from the live sources, through the module's own fetchers. Run once by hand
after a source changes its format, then correct the ids named in test_tft.py:

    python3 tft/capture_fixtures.py

tactics-player.html is left alone: its game list only has to parse.
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent), str(HERE.parent.parent)]
from tft import merge, sources  # noqa: E402

GUIDES, COMPS = 8, 10


def dump(name, obj):
    (HERE / "fixtures" / name).write_text(json.dumps(obj, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")


def main(meta=None, academy=None, gd=None):
    meta, academy, gd = (meta or sources._fetch_meta(), academy or sources._fetch_academy(), gd or sources._fetch_gamedata())
    champs, _, _ = sources.parse_gamedata(gd)
    comps, live, _ = sources.parse_meta(meta)
    guides = sources.parse_academy(academy, live)[0]["comps"]
    odd = next((g["id"] for g in guides if any(u["k"] not in champs["champs"] for u in g["final"])), None)
    keep = [g["id"] for g in guides if g["id"] != odd][:GUIDES - 1] + [odd]
    mains = {g["main"] for g in guides if g["id"] in keep}
    # the comps those guides can join first, so the join tests have something to join
    data = sorted(meta["data"], key=lambda d: next(c["carry"] for c in comps["comps"] if c["id"] == d["id"]) not in mains)[:COMPS]
    dump("opgg-meta-decks.json", {**meta, "data": data})
    dump("academy-comps.json", {"guides": [g for g in academy["guides"] if g["id"] in keep]})
    dump("opgg-items.json", {**gd["items"], "data": [{k: i.get(k) for k in ("apiName", "name", "category", "composition")}
                                                     for i in gd["items"]["data"]]})
    dump("ddragon-tft.json", {"ver": gd["ddragon"]["ver"], **{
        kind: {k: {"id": k, "name": v["name"], "tier": v.get("tier"), "image": {"full": v["image"]["full"]}} for k, v in recs.items()}
        for kind, recs in gd["ddragon"].items() if kind != "ver"}})
    m = sources.parse_meta({**meta, "data": data})[0]["comps"]
    a = [g for g in guides if g["id"] in keep]
    for gid, o in merge._pairs(m, a, champs).items():
        print("pair", gid, next(g["title"] for g in a if g["id"] == gid), "->", o["id"], o["name"])
    print("odd unit in", odd, "| comps", [(c["id"], c["name"], c["carry"]) for c in m])


if __name__ == "__main__":
    main()
