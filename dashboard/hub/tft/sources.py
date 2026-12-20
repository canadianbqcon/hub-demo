"""TFT source readers: four JSON caches under data/, one pure parse_<name> each.

Cache file shape: {"data", "set", "source_updated", "last_success_at", "last_attempt_at",
"error", "next_retry_at"}. A failed fetch or parse writes only the status fields and keeps
the last good data. Run `python3 -m tft.sources --force` to refresh all four.
"""
import base64
import fcntl
import io
import json
import os
import re
import sys
import tempfile
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from forge import opgg_me  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from vault_path import vault_root  # noqa: E402

DATA = vault_root() / "data"
PATHS = {n: DATA / f"tft-{n}.json" for n in ("meta", "academy", "me", "gamedata")}
TTL = {"meta": 21600, "academy": 21600, "me": 600, "gamedata": 86400}
BACKOFF_MIN, BACKOFF_MAX = 600, 21600
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
ME_URL = "https://tactics.tools/player/na/CanadianBacon/PORK"
ACADEMY_URL = "https://tftacademy.com/api/tierlist/comps"
CDRAGON_URL = "https://raw.communitydragon.org/latest/cdragon/tft/en_us.json"
DD = "https://ddragon.leagueoflegends.com"
DD_KINDS = ("tft-champion", "tft-item", "tft-augments", "tft-trait")
QUEUE = 1100


def _get(url, timeout=120):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode()


def _num(v, what):
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise ValueError(f"{what} is not a number: {v!r}")
    return v


def _list(v, what):
    if not isinstance(v, list):
        raise ValueError(f"{what} is not a list")
    return v


def _str(v, what):
    if not isinstance(v, str) or not v:
        raise ValueError(f"{what} is not a string: {v!r}")
    return v


def _set_of(team_code):
    m = re.search(r"TFTSet(\d+)", team_code or "")
    return int(m.group(1)) if m else None


# ---- pure parsers: raw source answer -> (data, set, source_updated) ----

def parse_meta(raw, cur=None):
    comps, sets = [], set()
    for d in _list(raw["data"], "data"):
        s = _set_of(d.get("teamCode"))
        if cur is not None and s is not None and s != cur:
            continue
        units = _list(d["units"], "units")
        if not units:
            raise ValueError(f"comp {d.get('id')} has no units")
        deck = d["stat"]["deck"]
        ranked = [u for u in units if isinstance(u.get("priority"), int)]
        carry = min(ranked, key=lambda u: u["priority"])["key"] if ranked else None
        comps.append({
            "id": _str(d["id"], "id"),
            "name": _str(d["name"]["en_US"], "name"),
            "opTier": _str(d["stat"]["opTier"], "opTier"),
            "top4": _num(deck["top4Rate"], "top4"),
            "avg": _num(deck["avgPlacement"], "avg"),
            "pick": _num(deck["pickRate"], "pick"),
            "games": _num(deck["totalCount"], "games"),
            "carry": carry,
            "final": [{"k": _str(u["key"], "unit key"), "i": [x for x in _list(u["items"], "items") if x],
                       "core": bool(u.get("isCore")), "p": u.get("priority"), "s": u.get("tier"),
                       "cell": u.get("cell")} for u in units],
            "early": [u["characterId"] for u in _list(d["early"]["units"], "early")],
            "mid": [u["characterId"] for u in _list(d["middle"]["units"], "middle")],
            "traits": _list(d["traits"], "traits"),
        })
        if s is not None:
            sets.add(s)
    if not comps:
        raise ValueError("no comps")
    return {"comps": comps}, max(sets) if sets else cur, raw.get("metadata", {}).get("gameStatDateTime")


def parse_academy(raw, cur=None):
    comps, sets = [], set()
    for g in _list(raw["guides"], "guides"):
        if cur is not None and g.get("set") != cur:
            continue
        final = _list(g["finalComp"], "finalComp")
        if not final:
            raise ValueError(f"guide {g.get('id')} has no units")
        comps.append({
            "id": _str(g["id"], "id"),
            "title": _str(g["title"], "title"),
            "tier": _str(g["tier"], "tier"),
            "style": g.get("style"),
            "diff": g.get("difficulty"),
            "main": (g.get("mainChampion") or {}).get("apiName"),
            "updated": _str(g["updated"], "updated"),
            "early": [{"k": e["apiName"]} for e in _list(g["earlyComp"], "earlyComp")],
            "final": [{"k": _str(u["apiName"], "unit key"), "i": _list(u["items"], "items"), "s": _num(u["stars"], "stars")}
                      for u in final],
            "aug": [a["apiName"] for a in _list(g["augments"], "augments")],
            "carousel": [c["apiName"] for c in _list(g["carousel"], "carousel")],
            "tips": [{"stage": t["stage"], "tip": t["tip"]} for t in _list(g["tips"], "tips")],
        })
        for k in ("mainAugment", "mainItem"):
            if g.get(k):
                comps[-1][k] = g[k]
        sets.add(g.get("set"))
    if not comps:
        raise ValueError("no guides")
    sets.discard(None)
    return {"comps": comps}, max(sets) if sets else cur, max(c["updated"] for c in comps)


def parse_me(raw, cur=None):
    m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', raw, re.S)
    if not m:
        raise ValueError("no __NEXT_DATA__ in page")
    init = json.loads(m.group(1))["props"]["pageProps"]["initialData"]
    games, seen = [], set()
    for g in _list(init["matches"], "matches"):
        if g.get("queueId") != QUEUE or g["id"] in seen:
            continue
        seen.add(g["id"])
        info = g["info"]
        games.append({
            "id": _str(g["id"], "id"),
            "t": int(_num(g["dateTime"], "dateTime")) // 1000,
            "patch": g.get("patch"),
            "queue": g["queueId"],
            "place": _num(info["placement"], "placement"),
            "level": _num(info["level"], "level"),
            "units": [{"k": _str(u["id"], "unit id"), "s": u.get("tier"), "i": _list(u.get("items2") or [], "items2")}
                      for u in _list(info["units"], "units")],
        })
    if not games:
        raise ValueError("no queue 1100 games")
    games.sort(key=lambda g: -g["t"])
    return {"rank": _rank(init.get("playerInfo")), "games": games}, cur, games[0]["t"]


def _rank(info):
    """{tier: "Emerald IV", lp} or tier None when unranked. Best-effort: an odd shape never costs the games."""
    rl = info.get("rankedLeague") if isinstance(info, dict) else None
    tier, lp = (list(rl) + [None, None])[:2] if isinstance(rl, list) else (None, None)
    if not isinstance(tier, str) or not tier.strip() or tier.strip().upper() == "UNRANKED":
        return {"tier": None, "lp": None}
    words = tier.split()  # display form here, once: "EMERALD IV" -> "Emerald IV"
    return {"tier": " ".join(w if set(w) <= set("IV") else w.title() for w in words),
            "lp": lp if isinstance(lp, (int, float)) and not isinstance(lp, bool) else 0}


def _is_component(item):
    """A basic component of this set: no recipe, DA_Component_ prefix. A recipe-based rule also
    picks up the legacy TFT_Item_* basics. ponytail: set 18's prefix; a rename empties the pool,
    which parse_gamedata turns into a refresh error rather than a blank tray."""
    return item["apiName"].startswith("DA_Component_") and not item.get("composition")


def _icon(ver, kind, file):
    if not file or file.startswith("Missing-"):
        return None
    return f"{DD}/cdn/{ver}/img/{kind}/{file}"


def parse_gamedata(raw, cur=None):
    """raw = {"cdragon": {set, champions, traits, items, augments}, "ddragon": {ver, <kind>: {key: file}}}"""
    cd, dd = raw["cdragon"], raw["ddragon"]
    ver = _str(dd["ver"], "ver")
    n = _num(cd["set"], "set")
    champs = {c["apiName"]: {"n": c["name"], "c": c["cost"], "traits": c.get("traits") or [],
                             "icon": _icon(ver, "tft-champion", dd["tft-champion"].get(c["apiName"]))}
              for c in _list(cd["champions"], "champions")}
    traits = {t["apiName"]: {"n": t["name"], "bp": [e["minUnits"] for e in t.get("effects") or []],
                             "icon": _icon(ver, "tft-trait", dd["tft-trait"].get(t["apiName"]))}
              for t in _list(cd["traits"], "traits")}
    items = {i["apiName"]: {"n": i["name"], "r": i.get("composition") or [],
                            "icon": _icon(ver, "tft-item", dd["tft-item"].get(i["apiName"])),
                            "comp": _is_component(i)}
             for i in _list(cd["items"], "items")}
    augs = {a["apiName"]: {"n": a["name"], "icon": _icon(ver, "tft-augment", dd["tft-augments"].get(a["apiName"]))}
            for a in _list(cd["augments"], "augments")}
    if not champs or not items or not any(v["comp"] for v in items.values()):
        raise ValueError("empty game data")
    return ({"set": n, "ver": ver, "champs": champs, "traits": traits, "items": items, "augs": augs,
             "components": [k for k, v in items.items() if v["comp"]]}, n, ver)


# ---- fetchers: network -> raw ----

def _fetch_meta():
    return json.loads(opgg_me.rpc("tft_list_meta_decks"))


def _fetch_academy():
    return json.loads(_get(ACADEMY_URL))


def _fetch_me():
    return _get(ME_URL)


def _fetch_gamedata():
    full = json.loads(_get(CDRAGON_URL))
    n = max(int(m.group(1)) for s in full["setData"] if (m := re.fullmatch(r"TFTSet(\d+)", s.get("mutator") or "")))
    s = next(s for s in full["setData"] if s["mutator"] == f"TFTSet{n}")
    sd = full["sets"][str(n)]
    by = {i["apiName"]: i for i in full["items"]}
    comps = [k for k, i in by.items() if _is_component(i)]
    items = [by[k] for k in dict.fromkeys(list(s["items"]) + comps) if k in by and not by[k].get("isAugment")]
    augs = [by[k] for k in s["augments"] if k in by]
    cd = {"set": n, "champions": [c for c in sd["champions"] if c["apiName"].startswith("DA_")],
          "traits": sd["traits"], "items": items, "augments": augs}
    # Data Dragon's newest version can already carry the next set's art while the game and
    # CommunityDragon are still on this one (16.23.1 held only set 19 ids while set 18 was
    # live, so every champion icon came back null). Take the newest version that has this
    # set's champions. ponytail: looks back 5 versions; a set lag past that raises.
    ids = {c["apiName"] for c in cd["champions"]}
    for ver in json.loads(_get(f"{DD}/api/versions.json"))[:5]:
        data = json.loads(_get(f"{DD}/cdn/{ver}/data/en_US/tft-champion.json"))["data"]
        if ids & {v["id"] for v in data.values()}:
            break
    else:
        raise ValueError(f"no recent Data Dragon version has set {n} champions")
    dd = {"ver": ver}
    for kind in DD_KINDS:
        if kind != "tft-champion":
            data = json.loads(_get(f"{DD}/cdn/{ver}/data/en_US/{kind}.json"))["data"]
        dd[kind] = {v["id"]: v["image"]["full"] for v in data.values()}
    return {"cdragon": cd, "ddragon": dd}


# ---- champion art: baked to 96 px, once per game version ----

def _download(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=5) as r:
        return r.read()


def _bake_one(url):
    """URL -> 96x96 WEBP data URI (center-square crop, as object-fit: cover does); the URL on any failure."""
    try:
        from PIL import Image
        im = Image.open(io.BytesIO(_download(url))).convert("RGB")
        w, h = im.size
        m = min(w, h)
        im = im.crop(((w - m) // 2, (h - m) // 2, (w - m) // 2 + m, (h - m) // 2 + m)).resize((96, 96), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, "WEBP")
        return "data:image/webp;base64," + base64.b64encode(buf.getvalue()).decode()
    except Exception:
        return url  # ponytail: a failed image stays remote and is retried next refresh


def bake_champs(data, prev):
    """Replace champion icon URLs with data URIs. Reuses prev's bake when ver and source URL match;
    `src` keeps the URL so reuse is checkable (tft.jsx reads only .icon)."""
    old = prev["champs"] if prev and prev.get("ver") == data["ver"] else {}
    todo = []
    for k, c in data["champs"].items():
        url = c["icon"]
        if not url:
            continue
        o = old.get(k) or {}
        if o.get("src") == url and str(o.get("icon", "")).startswith("data:"):
            c["icon"], c["src"] = o["icon"], url
        else:
            todo.append((c, url))
    with ThreadPoolExecutor(8) as ex:
        for (c, url), icon in zip(todo, ex.map(_bake_one, [u for _, u in todo]), strict=True):
            c["icon"], c["src"] = icon, url
    return data


def _baked(parsed, path):
    data, s, ver = parsed
    return bake_champs(data, _read(path or PATHS["gamedata"])["data"]), s, ver


# ---- cache write path ----

_tlocks, _guard = {}, threading.Lock()


def _blank() -> dict[str, Any]:
    return {"data": None, "set": None, "source_updated": None, "last_success_at": None,
            "last_attempt_at": None, "error": None, "next_retry_at": None}


def _read(path):
    try:
        return {**_blank(), **json.loads(Path(path).read_text(encoding="utf-8"))}
    except (OSError, ValueError):
        return _blank()


def _write(path, cache):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(cache, f, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, path)
    except BaseException:
        os.unlink(tmp)
        raise


def _due(name, c, now):
    if c["next_retry_at"] and now < c["next_retry_at"]:
        return False
    return not (c["last_success_at"] and not c["error"] and now - c["last_success_at"] < TTL[name])


def _refresh(name, path, force, fetch, parse, cur):
    path = Path(path or PATHS[name])
    with _guard:
        tl = _tlocks.setdefault(str(path), threading.Lock())
    with tl:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(str(path) + ".lock", "w") as lf:
            try:
                fcntl.flock(lf, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:  # another process is refreshing it
                return _read(path)
            c = _read(path)
            now = int(time.time())
            if not force and not _due(name, c, now):  # recheck after the lock
                return c
            prev = BACKOFF_MIN / 2  # failure streak: last delay, doubled below
            if c["error"] and c["next_retry_at"] and c["last_attempt_at"]:
                prev = max(c["next_retry_at"] - c["last_attempt_at"], BACKOFF_MIN)
            c["last_attempt_at"] = now
            try:
                data, s, src = parse(fetch(), cur)
                c.update(data=data, set=s, source_updated=src, last_success_at=now, error=None, next_retry_at=None)
            except Exception as e:
                c["error"] = f"{type(e).__name__}: {e}"
                c["next_retry_at"] = now + int(min(prev * 2, BACKOFF_MAX))
            _write(path, c)
            return c


def _cur():
    return _read(PATHS["gamedata"])["set"]


def meta(path=None, force=False, cur=None):
    return _refresh("meta", path, force, _fetch_meta, parse_meta, cur or _cur())


def academy(path=None, force=False, cur=None):
    return _refresh("academy", path, force, _fetch_academy, parse_academy, cur or _cur())


def me(path=None, force=False):
    return _refresh("me", path, force, _fetch_me, parse_me, None)


def gamedata(path=None, force=False):
    return _refresh("gamedata", path, force, _fetch_gamedata,
                    lambda raw, cur: _baked(parse_gamedata(raw, cur), path), None)


def load(name, path=None):
    """Read a cache file; never the network."""
    return _read(path or PATHS[name])


def refresh_all(force=False):
    # gamedata first: meta and academy drop comps from other sets by its set number
    return {"gamedata": gamedata(force=force), "meta": meta(force=force),
            "academy": academy(force=force), "me": me(force=force)}


def main():
    force = "--force" in sys.argv
    for name, c in refresh_all(force).items():
        d = c["data"] or {}
        n = len(d.get("comps") or d.get("games") or d.get("champs") or [])
        print(name, PATHS[name].stat().st_size, n, "error=" + str(c["error"]))


if __name__ == "__main__":
    main()
