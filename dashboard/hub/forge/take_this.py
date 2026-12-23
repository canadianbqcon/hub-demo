"""Per-champion "Take this ..." lines for Autobuild: one Claude call per champion, role and patch.

Lines are cached in data/forge-take-this.json keyed `champion|role|patch|item id`. His own lines
(non-auto sets) are read fresh from `his_sets`, newest set wins, never cached and never rewritten.
Asks are never cached, so the next run asks again for those items only.
Spec: docs/specs/2026-12-03-forge-autobuild-menu-design.md section 5.
"""
from __future__ import annotations

import json
import os
import re
import sys
import tempfile
import threading
from pathlib import Path

_HUB = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(_HUB), str(_HUB.parent)]  # hub first (see dashboard/hub/app.py)

from vault_path import vault_root  # noqa: E402

from . import build_styles  # noqa: E402

MODEL = "claude-sonnet-5-5"
CACHE = vault_root() / "data" / "forge-take-this.json"
_LOCK = threading.Lock()
NO_LINE_BLOCKS = {"Starting Items", "Utility", "Components"}  # starters, wards, elixirs and parts
SWAP_WORDS = ("instead of", "swap", "replace")
RULES = ("Write one line per item, starting with 'Take this', saying only when this champion wants to buy "
         "the item. Never name another item, never say swap, replace or instead of. Use the web search tool "
         "to see what players build the item against. If the item's purpose for this champion is still "
         "unclear after searching, return an ask (a short question for the player) and no line. "
         "Never guess. Finish with ONE JSON object and nothing after it: "
         '{"<item id>": {"line": "Take this ...", "sources": ["url"]} or {"ask": "question", "sources": []}}.')


def _read_cache() -> dict:
    try:
        return json.loads(CACHE.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (ValueError, OSError):
        CACHE.rename(CACHE.with_name(CACHE.name + ".bad"))  # never overwrite an unreadable file
        return {}


def _write_cache(new: dict) -> None:
    with _LOCK:
        merged = {**_read_cache(), **new}
        CACHE.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=CACHE.parent, prefix=CACHE.name, suffix=".tmp")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(merged, f, indent=1, sort_keys=True)
        os.replace(tmp, CACHE)


def _patch_key(p: str) -> tuple:
    return tuple(int(x) if x.isdigit() else 0 for x in str(p or "").split("."))


def his_lines(champ: str, his_sets: list) -> dict:
    """{item id: his first note line starting 'Take'} from his own sets of this champion, newest wins."""
    mine = [s for s in his_sets if not s.get("auto") and s.get("champion") == champ]
    out: dict = {}
    # oldest first, so the newest set overwrites
    for s in sorted(mine, key=lambda s: (_patch_key(s.get("patch")), str(s.get("updated") or s.get("created") or ""))):
        for b in s.get("blocks") or []:
            for it in b.get("items") or []:
                first = (it.get("note") or "").split("\n")[0].strip()
                if first.startswith("Take"):
                    out[str(it["id"])] = first
    return out


def completed(bodies: list, catalog: dict) -> dict:
    """{item id: block type} for completed catalog items in the item blocks of the bodies."""
    out: dict = {}
    for body in bodies:
        for b in body.get("blocks") or []:
            if b.get("type") in NO_LINE_BLOCKS:
                continue
            for it in b.get("items") or []:
                i = str(it["id"])
                c = catalog.get(i)
                if c and build_styles.finished(c):
                    out.setdefault(i, b["type"])
    return out


def _valid(line, names: set) -> bool:
    """Line must start 'Take this' and must not name a swap: another completed item of these bodies
    by name, or the words in SWAP_WORDS. Simple substring test, kept deliberately blunt."""
    if not isinstance(line, str) or not line.startswith("Take this"):
        return False
    low = line.lower()
    return not any(w in low for w in SWAP_WORDS) and not any(n.lower() in low for n in names)


def _runes() -> dict:
    p = Path(__file__).resolve().parent / "frontend" / "static" / "runes.json"
    try:
        return json.loads(p.read_text(encoding="utf-8")).get("runes") or {}
    except (OSError, ValueError):
        return {}


def _prompt(champ, role, patch, bodies, todo, catalog, his) -> str:
    from . import autobuild, build_styles
    runes = _runes()
    sets = []
    for b in bodies:
        ak = str(b.get("autoKey") or "")
        kid = ak.split(":", 1)[1] if ak.startswith("lola:") else (b.get("runes") or {}).get("keystone")
        kname = (runes.get(str(kid)) or {}).get("name")
        sets.append({"name": b.get("name"), "keystone": kname or kid,
                     "winCondition": autobuild.KEYSTONE_WIN.get(kname or ""), "styles": list(autobuild.KEYSTONE_STYLES.get(kname or "") or ())})
    items = []
    for i, block in todo.items():
        c = catalog[i]
        items.append({"id": i, "name": c["n"], "block": block, "passive": c.get("p"), "passives": c.get("ps"),
                      "counterTags": build_styles.counter_tags(c["n"])})
    return (f"Champion: {champ}. Role: {role}. Patch: {patch}.\n{RULES}\n"
            f"Sets:\n{json.dumps(sets)}\nItems needing a line:\n{json.dumps(items)}\n"
            f"His own lines, for how he reasons (examples only, never copy them to another champion):\n"
            f"{json.dumps(his)}")


def _parse(msg) -> dict:
    """The last top-level JSON object in the reply's text. Web search splits the answer into
    several cited text blocks, so the object can span blocks and have prose after it."""
    full = "".join(b.text or "" for b in msg.content if getattr(b, "type", "") == "text")
    dec, i, last = json.JSONDecoder(), full.find("{"), None
    while i != -1:
        try:
            obj, end = dec.raw_decode(full, i)
        except ValueError:
            i = full.find("{", i + 1)
            continue
        if isinstance(obj, dict):
            last = obj
        i = full.find("{", end)
    if last is None:
        raise ValueError("reply holds no JSON object")
    return last


def _entries(msg, ids) -> dict:
    """The complete entries of a reply cut off at the token limit, {id: entry}."""
    full = "".join(b.text or "" for b in msg.content if getattr(b, "type", "") == "text")
    dec, out = json.JSONDecoder(), {}
    for i in ids:
        for m in re.finditer(rf'"{re.escape(i)}"\s*:\s*(?={{)', full):
            try:
                out[i] = dec.raw_decode(full, m.end())[0]
            except ValueError:
                pass
    return out


def lines(champ, role, patch, bodies, his_sets, catalog, client=None) -> dict:
    """{"lines": {id: str}, "ask": [id], "error": str | None}. Never raises on API trouble."""
    comp = completed(bodies, catalog)
    his = his_lines(champ, his_sets)
    out = {i: his[i] for i in comp if i in his}
    cache = _read_cache()
    pre = f"{champ}|{role}|{patch}|"
    out.update({i: cache[pre + i] for i in comp if i not in out and pre + i in cache})
    todo = {i: b for i, b in comp.items() if i not in out}
    ask: list = []
    if todo:
        try:
            if client is None:
                from finances.autocat import _api_key
                key = _api_key()
                if not key:
                    return {"lines": out, "ask": [], "error": "no ANTHROPIC_API_KEY"}
                import anthropic
                client = anthropic.Anthropic(api_key=key)
            import anthropic
            msg = client.messages.create(
                model=MODEL, max_tokens=16000,
                tools=[{"type": "web_search_20260209", "name": "web_search", "max_uses": 8}],
                messages=[{"role": "user", "content": _prompt(champ, role, patch, bodies, todo, catalog, his)}])
            if msg.stop_reason in ("refusal", "pause_turn"):
                return {"lines": out, "ask": [], "error": f"model stopped: {msg.stop_reason}"}
            cut = msg.stop_reason == "max_tokens"
            reply = _entries(msg, todo) if cut else _parse(msg)
        except anthropic.APIError as e:
            return {"lines": out, "ask": [], "error": f"{type(e).__name__}: {e}"}
        except (ValueError, KeyError, TypeError) as e:
            return {"lines": out, "ask": [], "error": f"unusable reply: {e}"}
        names = {catalog[i]["n"] for i in comp}
        new = {}
        for i in todo:
            ent = reply.get(i)
            line = ent.get("line") if isinstance(ent, dict) else None
            own = names - {catalog[i]["n"]}
            if _valid(line, own):
                new[pre + i] = out[i] = line
            elif ent is not None or not cut:   # an item past the cut was never answered: the next run asks it
                ask.append(i)
        if new:
            _write_cache(new)
        if cut:
            return {"lines": out, "ask": ask, "error": "the reply was cut off at the token limit"}
    return {"lines": out, "ask": ask, "error": None}
