"""Capture the five TFT fixtures from the live sources. Stdlib only, run once by hand:

    python3 tft/capture_fixtures.py

Findings (2026-11-14):
  OP.GG tft_list_meta_decks answers with NO extra arguments: `rpc("tft_list_meta_decks")`
  returns plain JSON ({"data": [10 comps], "metadata": ...}, about 50 KB), no
  desired_output_fields needed. Passing desired_output_fields changes nothing (same bytes),
  so it is ignored by this tool. Parse with json.loads, never opgg_me.decode().
  tftacademy.com answers 403 to urllib's default User-Agent; every fetch here sends the
  desktop browser one.
  tactics.tools answers 200 to a desktop browser User-Agent; the page carries the player's
  last 50 games in <script id="__NEXT_DATA__">.
  Data Dragon tft-augments.json maps many Set 18 augments to a placeholder image
  (Missing-T1/T2/T3.png); the page must treat those as "no icon".
"""
import json
import re
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "fixtures"
sys.path.insert(0, str(HERE.parent))
from forge import opgg_me  # noqa: E402

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
VER = "16.22.1"
KEEP_COMPS = 8  # first 8 in the API order; includes Ahri Zyra and Elderwood Executioners


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read().decode()


def dump(name, obj):
    (OUT / name).write_text(json.dumps(obj, indent=None, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")


def refs(*objs):
    """Every string in the fixtures that looks like a Set 18 key."""
    found = set()

    def walk(o):
        if isinstance(o, dict):
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
        elif isinstance(o, str) and o.startswith("DA_"):
            found.add(o)
    for o in objs:
        walk(o)
    return found


def main():
    OUT.mkdir(exist_ok=True)
    meta = json.loads(opgg_me.rpc("tft_list_meta_decks"))
    (OUT / "opgg-meta-decks.json").write_text(json.dumps(meta, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")

    guides = json.loads(get("https://tftacademy.com/api/tierlist/comps"))["guides"][:KEEP_COMPS]
    titles = {g["title"] for g in guides}
    assert {"Ahri Zyra", "Elderwood Executioners"} <= titles, titles
    ahri = next(g for g in guides if g["title"] == "Ahri Zyra")
    assert "DA_Karma18" in [e["apiName"] for e in ahri["earlyComp"]]
    dump("academy-comps.json", {"guides": guides})

    page = get("https://tactics.tools/player/na/CanadianBacon/PORK")
    block_m = re.search(r'<script id="__NEXT_DATA__"[^>]*>.*?</script>', page, re.S)
    assert block_m is not None, "tactics.tools page has no __NEXT_DATA__ block"
    block = block_m.group(0)
    (OUT / "tactics-player.html").write_text(block, encoding="utf-8")
    data_m = re.search(r">(.*)</script>", block, re.S)
    assert data_m is not None
    tactics = json.loads(data_m.group(1))

    cd = json.loads(get("https://raw.communitydragon.org/latest/cdragon/tft/en_us.json"))
    s18 = next(s for s in cd["setData"] if s["mutator"] == "TFTSet18")
    champs = [c for c in cd["sets"]["18"]["champions"] if c["apiName"].startswith("DA_")]
    traits = cd["sets"]["18"]["traits"]
    for c in champs:  # ponytail: ability text is not used by the page, only its name
        c["ability"] = {"name": (c.get("ability") or {}).get("name")}
    for t in traits:
        t.pop("desc", None)
    by = {i["apiName"]: i for i in cd["items"]}
    want = refs(meta, guides, tactics)
    comps = {k for k in by if k.startswith("DA_Component_") and by[k].get("composition") == []}
    items, augs = [], []
    for k in sorted(want | comps):
        i = by.get(k)
        if not i or k not in set(s18["items"]) | set(s18["augments"]):
            continue
        i = dict(i, desc=None, effects={})  # ponytail: tooltips are not used by the page
        (augs if i.get("isAugment") else items).append(i)
    items += [by[k] for k in sorted(comps) if k not in {x["apiName"] for x in items} and k in by]
    dump("cdragon-set18.json", {"set": 18, "mutator": "TFTSet18", "champions": champs,
                                "traits": traits, "items": items, "augments": augs})

    ids = {"tft-champion": {c["apiName"] for c in champs}, "tft-item": {i["apiName"] for i in items},
           "tft-augments": {a["apiName"] for a in augs}, "tft-trait": {t["apiName"] for t in traits}}
    dd: dict = {"ver": VER}
    for kind, keys in ids.items():
        data = json.loads(get(f"https://ddragon.leagueoflegends.com/cdn/{VER}/data/en_US/{kind}.json"))["data"]
        dd[kind] = {v["id"]: v["image"]["full"] for v in data.values() if v["id"] in keys}
    dump("ddragon-tft.json", dd)
    for p in sorted(OUT.iterdir()):
        print(p.name, p.stat().st_size)


if __name__ == "__main__":
    main()
