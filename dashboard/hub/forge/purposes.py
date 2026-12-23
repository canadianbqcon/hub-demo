"""The Forge purpose book: one entry per keystone, rune, shard and item, with a written purpose.

Usage: python3 forge/purposes.py scope | draft <group> | save <group> <file> | card <group>
       | ingest | next | stale | redraft [keys] | save-redraft <file> | drift | score

Every write goes through update(), which holds the lock and reads the book fresh.
"""
from __future__ import annotations

import fcntl
import hashlib
import json
import logging
import os
import re
import sys
from collections import Counter
from contextlib import contextmanager
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parents[1]))
sys.path.insert(0, str(HERE.parent))  # the hub: workbench, tasks
from build_styles import COUNTERS, counter_tags  # noqa: E402
from vault_path import vault_root  # noqa: E402

# Module-level paths: tests monkeypatch these. FORGE_PURPOSES_BOOK points a scratch run at a
# copy: the lock and the card folder then sit beside it.
BOOK = vault_root() / "data" / "forge-purposes.json"
LOCK = vault_root() / "data" / ".forge-purposes.lock"
INTERVIEWS = vault_root() / "data" / "workbench" / "interviews"
NOTES = vault_root() / "data" / "forge-patch-notes.json"
WBDB = None            # tests point this at a scratch workbench db; None is the real one
CATALOG = HERE / "frontend" / "static" / "catalog.json"
RUNES = HERE / "frontend" / "static" / "runes.json"
if os.environ.get("FORGE_PURPOSES_BOOK"):
    BOOK = Path(os.environ["FORGE_PURPOSES_BOOK"])
    LOCK = BOOK.with_name(".forge-purposes.lock")
    INTERVIEWS = BOOK.with_name("interviews")

CARD = 20              # entries per card
ITEM_GOLD = 2000       # items over this go in the book
BOOTS_GOLD = 300       # Boots-tagged items over this go in the boots group
FIELDS = ("purpose", "when", "counters")
LABELS = (("What it does", "purpose"), ("When", "when"), ("Counters", "counters"))
SAVE_KEYS = FIELDS + ("counterTags", "questions", "sources")   # riot is always scope's, never the worker's
TASK_TITLE = "Redraft the Forge purposes Riot changed"
NOTE_SKIP = {"aram", "arammayhem", "arena"}   # folded section names the notes signal ignores
log = logging.getLogger("forge.purposes")
TREES = ("Precision", "Domination", "Sorcery", "Resolve", "Inspiration")


def load() -> dict:
    """The book, or an empty one when the file is missing. Bad JSON raises ValueError."""
    try:
        raw = BOOK.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {"version": 1, "lastStale": None, "groups": [], "entries": {}}
    try:
        book = json.loads(raw)
    except ValueError as e:
        raise ValueError(f"{BOOK.name} is not valid JSON: {e}") from e
    if not isinstance(book, dict) or not isinstance(book.get("groups"), list) or not isinstance(book.get("entries"), dict):
        raise ValueError(f"{BOOK.name} is not a purpose book")
    return book


def _write_file(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def _dump(book: dict) -> None:
    _write_file(BOOK, json.dumps(book, indent=2, ensure_ascii=False) + "\n")


@contextmanager
def locked():
    LOCK.parent.mkdir(parents=True, exist_ok=True)
    with open(LOCK, "a") as fh:     # closing the file releases the lock
        fcntl.flock(fh, fcntl.LOCK_EX)
        yield


def write(book: dict) -> None:
    with locked():
        _dump(book)


def update(fn):
    """Read the book fresh under the lock, let fn change it, write it back. Returns fn's value.
    fn raising leaves the file untouched."""
    with locked():
        book = load()
        out = fn(book)
        _dump(book)
        return out


def _entry(kind: str, rid: str, name: str, riot: str, tags: list) -> dict:
    return {
        "kind": kind, "id": rid, "name": name, "active": True,
        "purpose": None, "when": None, "counters": None, "counterTags": tags,
        "questions": {}, "sources": [], "riot": riot, "draftedOn": None,
        "grade": None, "fixed": [], "yourWords": None, "patch": None,
        "regrade": None, "proposed": None, "history": [],
    }


def _line(text: str | None) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _universe(catalog: dict, runes: dict) -> tuple[list, dict]:
    """(groups, entries): groups as (key, title, [entry keys]) in order, entries as {key: entry}."""
    entries, groups = {}, []
    trees = runes["trees"]
    rr = runes["runes"]

    def add(kind, rid, name, riot, tags=()):
        k = f"{kind}:{rid}"
        entries[k] = _entry(kind, str(rid), name, riot, list(tags))
        return k

    keystones = [add("keystone", i, r["name"], _line(r.get("long") or r.get("short")))
                 for i, r in rr.items() if r["row"] == 0 and r["tree"]]
    groups.append(("keystones", "Keystones", keystones))
    for tid in sorted(trees, key=lambda t: TREES.index(trees[t]["name"]) if trees[t]["name"] in TREES else 99):
        name = trees[tid]["name"]
        ks = [add("rune", i, r["name"], _line(r.get("long") or r.get("short")))
              for i, r in rr.items() if str(r["tree"]) == str(tid) and r["row"] in (1, 2, 3)]
        groups.append((f"runes-{name.lower()}", f"{name} runes", ks))
    shards = [add("shard", i, r["name"], _line(r.get("long") or r.get("short")))
              for i, r in sorted(rr.items(), key=lambda kv: int(kv[0])) if r["row"] == 4]
    groups.append(("shards", "Stat shards", shards))

    counter_names = {n for names in COUNTERS.values() for n in names}
    boots, rest = [], []
    for it in catalog["items"]:
        tags = it.get("t") or []
        if "Boots" in tags and it["g"] > BOOTS_GOLD:
            boots.append(it)
        elif it["g"] > ITEM_GOLD or it["n"] in counter_names:
            rest.append(it)

    def item(it):
        # Data Dragon's plaintext ("p") is stale for many items (Cryptbloom's still names an
        # old active), so Riot's text is the stats plus the passives and actives only.
        riot = _line(" ".join(list(it.get("st") or []) + [p["t"] for p in it.get("ps") or []]))
        return add("item", it["id"], it["n"], riot, counter_tags(it["n"]))

    groups.append(("boots", "Boots", [item(i) for i in sorted(boots, key=lambda i: i["n"])]))
    rest.sort(key=lambda i: ((i.get("t") or [""])[0], i["n"]))
    keys = [item(i) for i in rest]
    for n in range(0, len(keys), CARD):
        groups.append((f"items-{n // CARD + 1}", f"Items {n // CARD + 1}", keys[n:n + CARD]))
    return groups, entries


def _group(key: str, title: str, keys: list) -> dict:
    return {"key": key, "title": title, "card": f"forge-purposes-{key}", "entries": keys,
            "state": "drafting", "cardSha256": None, "score": None, "gradedOn": None, "handled": 0}


def _settle(book: dict, g: dict) -> None:
    """A drafting group whose active entries are all drafted becomes drafted; inactive ones never hold it."""
    act = [book["entries"][k] for k in g["entries"] if book["entries"][k]["active"]]
    if g["state"] == "drafting" and act and all(e["draftedOn"] for e in act):
        g["state"] = "drafted"


def _additions_group(book: dict) -> dict:
    """The additions group still to be graded, or a new one at the end of the queue."""
    add = next((g for g in book["groups"] if g["key"].startswith("additions") and g["state"] in ("drafting", "drafted")), None)
    if add is None:
        n = sum(g["key"].startswith("additions") for g in book["groups"])
        key = "additions" if n == 0 else f"additions-{n + 1}"
        add = _group(key, "Additions" if n == 0 else f"Additions {n + 1}", [])
        book["groups"].append(add)
    return add


def scope() -> dict:
    """Build or refresh the entry list. Never deletes an entry; returns counts."""
    catalog = json.loads(CATALOG.read_text(encoding="utf-8"))
    runes = json.loads(RUNES.read_text(encoding="utf-8"))
    groups, found = _universe(catalog, runes)

    def run(book):
        entries = book["entries"]
        if not book["groups"]:
            book["groups"] = [_group(k, t, ks) for k, t, ks in groups]
            entries.update(found)
        else:
            new = []
            for k, e in found.items():
                if k in entries:
                    # back after a card went out without it: nothing will ever post it, so queue it again
                    if (not entries[k]["active"] and entries[k]["grade"] is None and not any(
                            k in g["entries"] and g["state"] in ("drafting", "drafted") for g in book["groups"])):
                        new.append(k)
                    entries[k]["name"] = e["name"]
                    entries[k]["active"] = True
                    if not entries[k]["draftedOn"]:
                        entries[k]["riot"] = e["riot"]   # undrafted: nothing was checked against the old text
                else:
                    entries[k] = e
                    new.append(k)
            for k, e in entries.items():
                if k not in found:
                    e["active"] = False
            if new:
                add = _additions_group(book)
                add["entries"] += [k for k in new if k not in add["entries"]]
                add["state"] = "drafting"
            for g in book["groups"]:
                _settle(book, g)
        counts = Counter(e["kind"] for e in entries.values())
        return {"entries": len(entries), "counts": counts, "cards": len(book["groups"]),
                "groups": {g["key"]: len(g["entries"]) for g in book["groups"]}}

    return update(run)


def _group_of(book: dict, key: str) -> dict:
    for g in book["groups"]:
        if g["key"] == key:
            return g
    raise ValueError(f"no group {key!r}; groups: {', '.join(g['key'] for g in book['groups'])}")


def draft(group: str) -> str:
    """The worker's brief for one group: each entry's name, Riot text and current counter tags."""
    book = load()
    g = _group_of(book, group)
    out = [f"Group {g['key']} ({g['title']}), {len(g['entries'])} entries.",
           "Counter tags (use only these): " + ", ".join(COUNTERS), ""]
    for k in g["entries"]:
        e = book["entries"][k]
        out += [f"{k}: {e['name']}" + ("" if e["active"] else " (inactive)"),
                f"  Riot: {e['riot']}",
                f"  Current counter tags: {', '.join(e['counterTags']) or 'none'}", ""]
    return "\n".join(out)


def _check_save(key: str, e, entry: dict) -> None:
    """Raise ValueError naming the entry when the worker's draft breaks a rule."""
    def bad(msg):
        raise ValueError(f"{key} ({entry['name']}): {msg}")

    if not isinstance(e, dict):
        bad("not an object")
    qs = e.get("questions") or {}
    if not isinstance(qs, dict) or any(f not in FIELDS or not isinstance(q, str) or not q.strip() for f, q in qs.items()):
        bad(f"questions must map {', '.join(FIELDS)} to a nonempty question")
    if len({q.strip() for q in qs.values()}) != len(qs):
        bad("two fields carry the same question; the Workbench refuses a repeated point")
    covered = set()
    srcs = e.get("sources") or []
    if not isinstance(srcs, list):
        bad("sources must be a list")
    for s in srcs:
        if (not isinstance(s, dict) or not isinstance(s.get("title"), str) or not s["title"].strip()
                or not isinstance(s.get("url"), str) or not s["url"].startswith("http")
                or not isinstance(s.get("for"), list)):
            bad("each source needs a title, an http url and a for list")
        covered.update(s["for"])
    for f in FIELDS:
        v = e.get(f)
        if isinstance(v, str) and v.strip() and qs.get(f):
            bad(f"{f} is filled and also has a question; the card shows only the question")
        if isinstance(v, str) and v.strip():
            # "none" for counters is the absence of a claim, so no source can back it
            if f not in covered and not (f == "counters" and v.strip().lower() == "none"):
                bad(f"{f} is filled but no source covers it")
        elif not qs.get(f):
            bad(f"{f} is empty and has no question")
    tags = e.get("counterTags")
    if not isinstance(tags, list) or any(t not in COUNTERS for t in tags):
        bad("counterTags must be a list drawn from the 20 COUNTERS names")
    if not (_line(e.get("riot") if isinstance(e.get("riot"), str) else "") or _line(entry.get("riot"))):
        bad("no riot text recorded")


def save(group: str, path: str) -> int:
    """Write a worker's drafts into the book. All-or-nothing; returns the count saved."""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("drafts file must be an object keyed by entry key")
    ver = json.loads(CATALOG.read_text(encoding="utf-8"))["ver"]

    def run(book):
        g = _group_of(book, group)
        if g["state"] in ("out", "graded"):
            raise ValueError(f"{group} is already {g['state']}; its card shows the saved text")
        for k in data:
            if k not in g["entries"]:
                raise ValueError(f"{k}: not in group {group}")
        for k, e in data.items():
            ent = book["entries"][k]
            if ent["grade"] is not None or ent["fixed"]:
                raise ValueError(f"{k} ({ent['name']}): already graded or holds his words, never redrafted here")
            _check_save(k, dict(e, riot=ent["riot"]) if isinstance(e, dict) else e, ent)
        for k, e in data.items():
            ent = book["entries"][k]
            # the whole draft replaces the last one: a field or question it leaves out is gone
            ent.update({f: e.get(f) for f in FIELDS}, counterTags=e["counterTags"],
                       questions=e.get("questions") or {}, sources=e.get("sources") or [])
            for f in FIELDS:
                if not (isinstance(ent[f], str) and ent[f].strip()):
                    ent[f] = None
            ent["draftedOn"] = ver
        _settle(book, g)
        return len(data)

    return update(run)


def _tags_text(tags) -> str:
    return ", ".join(tags) or "none"


def _graded_text(e: dict) -> str:
    if e.get("yourWords"):
        return e["yourWords"]
    return " | ".join(f"{label}: {e[f]}" for label, f in LABELS if e[f])


def _topic(e: dict, regrade: bool = False) -> dict:
    src = e["proposed"] if regrade else e      # a regrade card shows the redraft
    pts = []
    for label, f in LABELS:
        q = (src.get("questions") or {}).get(f)
        r = (e.get("replies") or {}).get(f)
        if r:     # the four labels Workbench splits (build interview.md "Live answers")
            pts.append(f"The point said: {r['said']} You wrote: {r['wrote']} Plain answer: {r['answer']} "
                       f"Proposal: {label}: {src[f]}")
        else:
            pts.append(f"Question: {q}" if q else f"{label}: {src[f]}")
    note = ["Sources: " + ("; ".join(s["title"] for s in src["sources"]) or "none") + ".",
            f"Riot: {_line(src['riot'])}"]
    if regrade:
        note.append(f"Graded text on {e['patch']}: {_graded_text(e)}")
    if e["kind"] == "item" and set(src["counterTags"]) != set(counter_tags(e["name"])):
        note.append(f"Forge's counter list says {_tags_text(counter_tags(e['name']))}; "
                    f"this draft says {_tags_text(src['counterTags'])}")
    return {"key": e["kind"] + "-" + e["id"], "title": e["name"], "tags": ["proposed"],
            "note": " ".join(note), "answer": pts}


def _context(book: dict) -> str:
    text = ("Confirm keeps my draft as written. Send back replaces it with your words. "
            "A question needs Send back with your answer; confirming it leaves the entry ungraded. "
            "Counters means what it is good against, not what beats it.")
    done = [(g["gradedOn"] or "", i, g) for i, g in enumerate(book["groups"]) if g.get("score")]
    if done:
        g = max(done, key=lambda t: t[:2])[2]
        s = g["score"]
        text += f" Last card, {g['title']}: {s['confirmed']} of {s['of']} confirmed unchanged."
    return text


def card_data(book: dict, g: dict) -> dict:
    """The Workbench interview dict for one group (no I/O)."""
    n = [x["key"] for x in book["groups"]].index(g["key"]) + 1
    ents = [book["entries"][k] for k in g["entries"] if book["entries"][k]["active"]]
    return {"kind": "grading", "title": f"Forge purposes: {g['title']}, card {n} of {len(book['groups'])}",
            "context": _context(book), "topics": [_topic(e, g["key"].startswith("regrade-")) for e in ents]}


def _regrade_groups(book: dict, key: str) -> dict:
    """The regrade group named key, made from the entries flagged for that version when it does
    not exist yet (cards of CARD entries; the extra cards wait as drafted). Returns the first."""
    live = next((g for g in book["groups"] if g["key"] == key and g["state"] != "graded"), None)
    if live:
        return live
    ver = key[len("regrade-"):]
    queued = {k for g in book["groups"] if g["key"].startswith("regrade-") and g["state"] != "graded" for k in g["entries"]}
    keys = [k for k, e in book["entries"].items() if e["active"] and e["regrade"] == ver and k not in queued]
    if not keys:
        raise ValueError(f"no entries are flagged for regrade {ver}")
    missing = [k for k in keys if not book["entries"][k]["proposed"]]
    if missing:
        raise ValueError(f"{len(missing)} flagged entries have no redraft yet, first {missing[0]}")
    first = None
    for n in range(0, len(keys), CARD):
        used = {g["key"] for g in book["groups"]}
        k = next(c for c in [key] + [f"{key}-{i}" for i in range(2, 99)] if c not in used)
        g = _group(k, f"Regrade {ver}" + ("" if k == key else k[len(key):].replace("-", " ")), keys[n:n + CARD])
        g["state"] = "drafted"
        book["groups"].append(g)
        first = first or g
    assert first is not None  # keys is not empty, so the loop ran
    return first


def card(group: str) -> Path:
    def run(book):
        regrade = group.startswith("regrade-")
        g = _regrade_groups(book, group) if regrade else _group_of(book, group)
        if g["state"] in ("out", "graded"):
            raise ValueError(f"{g['key']} is already {g['state']}")
        unsaved = [k for k in g["entries"] if book["entries"][k]["active"]
                   and not (book["entries"][k]["proposed"] if regrade else book["entries"][k]["draftedOn"])]
        if unsaved:
            raise ValueError(f"{group} has {len(unsaved)} unsaved entries, first {unsaved[0]}")
        data = card_data(book, g)
        if not data["topics"]:
            raise ValueError(f"{group} has no active entries")
        from workbench import store
        err = store._check_interview(data)
        if err:
            raise ValueError(f"{group}: the Workbench would refuse this card: {err}")
        text = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
        path = INTERVIEWS / f"{g['card']}.json"
        _write_file(path, text)
        g["cardSha256"] = hashlib.sha256(text.encode("utf-8")).hexdigest()
        g["state"] = "out"
        return path

    return update(run)


# ---- ingest, next, stale, redraft, drift, score, get, graded ----


def _ver(s) -> tuple[int, ...] | None:
    """'16.23.1' as (16, 23, 1); None when it is not a dotted number."""
    try:
        return tuple(int(x) for x in s.split("."))
    except (ValueError, AttributeError):
        return None


def _fold(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (s or "").lower())


def _catalog_ver() -> str:
    return json.loads(CATALOG.read_text(encoding="utf-8"))["ver"]


def _current() -> dict:
    """Riot's current entries, {key: entry}, as scope would build them now."""
    catalog = json.loads(CATALOG.read_text(encoding="utf-8"))
    return _universe(catalog, json.loads(RUNES.read_text(encoding="utf-8")))[1]


def _grade(e: dict, t: dict, ver: str, regrade: bool) -> bool:
    """Copy one closed topic into entry e. False when a question point was confirmed instead of
    answered: the entry stays as it was (a regrade) or keeps only his typed words (a first grade)."""
    src = e["proposed"] if regrade else e
    vals = {f: src[f] for f in FIELDS}
    fixed, words = [], None
    if t["state"] == "waived":
        grade = "waived"
    elif t["by"] == "card":
        grade = "fixed" if t["state"] == "answered" else "confirmed"
        if grade == "fixed":
            fixed, words = ["entry"], t["words"]       # whole-entry answer: kept whole, never split
    else:
        grade = "confirmed"
        for f, p in zip(FIELDS, t["points"], strict=False):
            if p["state"] == "answered":
                vals[f] = p["words"]
                fixed.append(f)
                grade = "fixed"
    if regrade and grade == "waived":
        # keeps the text he graded before, and records what he skipped: stale() flags on these two
        e.update(riot=src["riot"], patch=ver, proposed=None, regrade=None)
        e.pop("replies", None)
        return True
    if not regrade:
        # an earlier card's answers count too (the entry came back through additions)
        fixed = ["entry"] if words else [f for f in FIELDS if f in fixed or f in e["fixed"]]
        if grade != "waived":
            grade = "fixed" if fixed else grade
    qs = {f: q for f, q in (src.get("questions") or {}).items() if f not in fixed}
    # a confirmed question is unanswered, even over a filled value the card never showed
    if grade != "waived" and not words and qs:
        if not regrade:
            e.update({f: vals[f] for f in fixed}, questions=qs, fixed=fixed)
        return False
    if regrade:
        e["history"].append({k: e.get(k) for k in FIELDS + ("counterTags", "questions", "sources", "riot",
                                                            "grade", "fixed", "yourWords", "patch", "draftedOn")})
        e.update({k: src[k] for k in ("counterTags", "sources", "riot")})
        e["draftedOn"], e["proposed"], e["regrade"] = ver, None, None
    e.update(vals, questions=qs, grade=grade, fixed=fixed, yourWords=words, patch=ver)
    e.pop("replies", None)
    return True


def _score(book: dict, g: dict) -> None:
    grades = [book["entries"][k]["grade"] for k in g["entries"] if book["entries"][k]["active"]]
    c, f = grades.count("confirmed"), grades.count("fixed")
    g["score"] = {"confirmed": c, "of": c + f}      # waived and ungraded stay out


def _read(card: str) -> tuple:
    """(interview state, typed rows) for a card from one read of the decisions table. A typed row
    is a topic row carrying his words, from any host."""
    from workbench import store
    iv = store.load_interview(card)
    with store._conn(WBDB) as conn:
        rows = store._topic_rows(conn, card)
    st = {"malformed": True, "open": None} if iv["error"] else store._state_from(iv, rows)
    return st, [r for r in rows if r["comment"] is not None]


def _out_group(book: dict, card: str) -> dict:
    g = next((x for x in book["groups"] if x["card"] == card), None)
    if g is None:
        raise ValueError(f"no card {card!r}")
    return g


def answers(card: str) -> list:
    """His typed words on the card above the group's handled cursor, one line each, then the cursor."""
    book = load()
    g = _out_group(book, card)
    cur = g.get("handled", 0)
    regrade = g["key"].startswith("regrade-")
    by_topic = {k.replace(":", "-"): k for k in g["entries"]}
    out = []
    for r in _read(card)[1]:
        if r["seq"] <= cur:
            continue
        key = by_topic.get(r["choice"], r["choice"])
        point = json.loads(r["snapshot"] or "{}").get("point")
        field = "entry"
        if point is not None:
            pts = _topic(book["entries"][key], regrade)["answer"] if key in book["entries"] else []
            reps = book["entries"].get(key, {}).get("replies") or {}
            field = next((f for (_, f), x in zip(LABELS, pts, strict=False) if x == point or reps.get(f, {}).get("said") == point), "?")
        out.append(f"{r['seq']} {key} {field}: {' '.join(r['comment'].split())}"
                   + (f" (point: {point})" if point is not None else ""))
    return out + [f"cursor {cur}"]


def handled(card: str, seq: int) -> None:
    """Move the card's handled cursor to seq, a typed row's seq above the current cursor."""
    def run(book):
        g = _out_group(book, card)
        if seq <= g.get("handled", 0) or seq not in {r["seq"] for r in _read(card)[1]}:
            raise ValueError(f"seq {seq} is not an unhandled typed row of {card}; run answers first")
        g["handled"] = seq
    update(run)


def reply(key: str, field: str, answer: str, proposal: str) -> None:
    """Answer his typed words on one point of the out card: the point becomes the four-label rewrite
    (said, wrote, answer, proposal) and the card file is rewritten and re-stamped in the same lock.
    Raises before writing anything when the entry is not on the out card, he typed nothing on that
    point, or Workbench would refuse the rewritten card."""
    if field not in FIELDS:
        raise ValueError(f"field must be one of {', '.join(FIELDS)}")
    label = dict((f, lab) for lab, f in LABELS)[field]
    # answers prints points as "<label>: <text>", so a proposal often arrives with the label; the card adds it back
    proposal = re.sub(rf"^\s*{re.escape(label)}:\s*", "", proposal)
    if not _line(answer) or not _line(proposal):
        raise ValueError("answer and proposal must not be empty")

    def run(book):
        g = next((x for x in book["groups"] if x["state"] == "out" and key in x["entries"]), None)
        if g is None:
            raise ValueError(f"{key} is not on the card that is out")
        e, regrade = book["entries"][key], g["key"].startswith("regrade-")
        src = e["proposed"] if regrade else e
        now = _topic(e, regrade)["answer"][FIELDS.index(field)]
        topic = key.replace(":", "-")
        rows = [r for r in _read(g["card"])[1] if r["seq"] > g.get("handled", 0) and r["choice"] == topic
                and json.loads(r["snapshot"] or "{}").get("point") == now]
        if not rows:
            raise ValueError(f"no unhandled typed words on {key} {field}; run answers first")
        prior = (e.get("replies") or {}).get(field)
        e["replies"] = dict(e.get("replies") or {}, **{field: {
            "said": prior["said"] if prior else now, "wrote": _line(rows[-1]["comment"]), "answer": _line(answer)}})
        src[field] = _line(proposal)
        src["questions"] = {f: q for f, q in (src.get("questions") or {}).items() if f != field}
        data = card_data(book, g)
        from workbench import store
        err = store._check_interview(data)
        if err:
            raise ValueError(f"{g['key']}: the Workbench would refuse the rewritten card: {err}")
        text = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
        _write_file(INTERVIEWS / f"{g['card']}.json", text)
        g["cardSha256"] = hashlib.sha256(text.encode("utf-8")).hexdigest()

    update(run)


def ingest() -> dict:
    """Copy every fully graded card into the book, then write the next card.
    Returns {graded, refused, waiting, next}; a card file that no longer matches its sha256 is
    logged and left out, a half-graded card copies nothing."""
    if os.environ.get("FORGE_PURPOSES_BOOK"):
        # the Workbench reads its real folder and db, so a scratch book would take his real clicks
        raise ValueError("ingest runs on the real book only; a FORGE_PURPOSES_BOOK copy stops at card")
    ver = _catalog_ver()
    res = {"graded": [], "refused": [], "waiting": [], "next": None}

    def run(book):
        for g in book["groups"]:
            if g["state"] != "out":
                continue
            path = INTERVIEWS / f"{g['card']}.json"
            try:
                sha = hashlib.sha256(path.read_bytes()).hexdigest()
            except OSError as e:
                sha = f"unreadable: {e.strerror or e}"
            if sha != g["cardSha256"]:
                msg = f"{g['key']}: card file changed since it went out, refused ({sha[:12]})"
                log.warning(msg)
                res["refused"].append(msg)
                continue
            st, typed = _read(g["card"])
            if st.get("malformed") or st["open"] != 0 or any(r["seq"] > g.get("handled", 0) for r in typed):
                res["waiting"].append(g["key"])
                continue
            regrade = g["key"].startswith("regrade-")
            by_key = {t["key"]: t for t in st["topics"]}
            ungraded = [k for k in g["entries"]
                        if by_key.get(k.replace(":", "-")) and not _grade(book["entries"][k], by_key[k.replace(":", "-")], ver, regrade)]
            g["state"], g["gradedOn"] = "graded", date.today().isoformat()
            _score(book, g)
            if ungraded and not regrade:
                add = _additions_group(book)
                add["entries"] += [k for k in ungraded if k not in add["entries"]]
                add["state"] = "drafting" if any(not book["entries"][k]["draftedOn"] for k in add["entries"]) else "drafted"
            res["graded"].append(g["key"])

    update(run)
    res["next"] = next_card()
    return res


def next_card():
    """Write the card for the first drafted group when none is out. Safe to run twice."""
    book = load()
    if any(g["state"] == "out" for g in book["groups"]):
        return None
    ents = book["entries"]
    g = next((g for g in book["groups"] if g["state"] == "drafted" and any(ents[k]["active"] for k in g["entries"])), None)
    if g:
        return card(g["key"])
    flagged = {}
    for e in ents.values():
        if e["active"] and e["regrade"]:
            flagged.setdefault(e["regrade"], []).append(e)
    ver = next((v for v, es in sorted(flagged.items()) if all(e["proposed"] for e in es)), None)
    return card(f"regrade-{ver}") if ver else None


def _notes_names(ver: str):
    """Folded names the patch notes mention, or None when the notes are not for this version."""
    try:
        d = json.loads(NOTES.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if _ver(ver) is None or _ver(d.get("ddragon")) != _ver(ver):
        return None
    names = set()

    def walk(x):
        if isinstance(x, dict):
            n = x.get("name")
            if isinstance(n, str):
                if _fold(n) in NOTE_SKIP:
                    return
                names.add(_fold(n))
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)

    walk(d.get("sections") or [])
    return names


def _park() -> None:
    import tasks
    if not any(t.get("name") == TASK_TITLE.lower() for t in tasks.list_active()):
        tasks.add(TASK_TITLE, section="loose ends",
                  description="Run: python3 forge/purposes.py redraft, then draft each flagged entry "
                              "and save it with save-redraft; the hourly forge-purposes job then posts the regrade card")


def stale() -> list:
    """Flag graded entries Riot changed since their grade. Returns the newly flagged keys; parks one
    planner item when any. A failed park leaves the flags unwritten, so the next run retries."""
    ver = _catalog_ver()
    found = _current()
    notes = _notes_names(ver)

    def run(book):
        new = []
        for k, e in book["entries"].items():
            if not e["active"] or e["grade"] is None or e["regrade"]:
                continue
            cur = found.get(k)
            hit = bool(cur) and _line(cur["riot"]) != _line(e["riot"])
            if not hit and notes is not None and _fold(e["name"]) in notes:
                had, now = _ver(e["patch"]), _ver(ver)
                hit = had is None or (now is not None and had < now)
            if hit:
                e["regrade"] = ver
                new.append(k)
        if notes is not None:
            book["lastStale"] = ver
        if new:
            _park()
        return new

    return update(run)


def redraft(keys: list | None = None) -> str:
    """The brief for the flagged entries (all of them, or the keys given): graded text beside Riot's
    current text. The worker's drafts go back through save_redraft."""
    book, found = load(), _current()
    keys = keys or [k for k, e in book["entries"].items() if e["regrade"] and e["active"]]
    out = ["Counter tags (use only these): " + ", ".join(COUNTERS), ""]
    for k in keys:
        e = book["entries"][k]
        out += [f"{k}: {e['name']} (graded on {e['patch']}, changed in {e['regrade']})",
                f"  Graded: {_graded_text(e)}",
                f"  Riot now: {(found.get(k) or e)['riot']}",
                f"  Current counter tags: {', '.join(e['counterTags']) or 'none'}", ""]
    return "\n".join(out)


def save_redraft(path: str) -> int:
    """Store a worker's redrafts in proposed, beside the graded text, never over it. Same checks
    as save; Riot's current text is recorded as the riot the redraft was checked against."""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("drafts file must be an object keyed by entry key")
    found = _current()

    def run(book):
        out = {}
        for k, e in data.items():
            ent = book["entries"].get(k)
            if ent is None or not ent["regrade"]:
                raise ValueError(f"{k}: not flagged for regrade")
            if any(k in g["entries"] and g["state"] == "out" for g in book["groups"]):
                raise ValueError(f"{k}: its regrade card is out; its redraft is what he is grading")
            if isinstance(e, dict):
                e = dict(e, riot=(found.get(k) or ent)["riot"])
            _check_save(k, e, ent)
            p = {f: e[f] if isinstance(e.get(f), str) and e[f].strip() else None for f in FIELDS}
            p.update(counterTags=e["counterTags"], questions=e.get("questions") or {},
                     sources=e.get("sources") or [], riot=e["riot"])
            out[k] = p
        for k, p in out.items():
            book["entries"][k]["proposed"] = p
        return len(out)

    return update(run)


def drift() -> list:
    """One line per item whose draft tags differ from COUNTERS, then one per item whose counters he
    fixed in words (a person reads those; changing COUNTERS is a later decision)."""
    book = load()
    lines = []
    for e in book["entries"].values():
        if e["kind"] != "item":
            continue
        if set(e["counterTags"]) != set(counter_tags(e["name"])):
            lines.append(f"{e['name']}: Forge's counter list says {_tags_text(counter_tags(e['name']))}; "
                         f"the book says {_tags_text(e['counterTags'])}")
        if "counters" in e["fixed"] or "entry" in e["fixed"]:
            lines.append(f"{e['name']}: counters fixed in his words: " + (e["yourWords"] if "entry" in e["fixed"] else e["counters"]))
    return lines


def score() -> list:
    return [f"{g['title']}: {g['score']['confirmed']} of {g['score']['of']} confirmed unchanged ({g['gradedOn']})"
            for g in load()["groups"] if g.get("score")]


def get(key: str):
    return load()["entries"].get(key)


def graded() -> dict:
    """{key: entry} for active entries he confirmed or fixed. Waived and ungraded are left out."""
    return {k: e for k, e in load()["entries"].items() if e["active"] and e["grade"] in ("confirmed", "fixed")}


def main(argv: list) -> int:
    usage = ("usage: python3 forge/purposes.py scope | draft <group> | save <group> <file> | card <group> | ingest | next | "
             "stale | redraft [keys] | save-redraft <file> | drift | score | answers <card> | handled <card> <seq> | reply <entry key> <field> --answer <text> --proposal <text>")
    try:
        cmd, args = (argv[0] if argv else ""), argv[1:]
        if cmd == "scope" and not args:
            r = scope()
            c = r["counts"]
            print(f"{r['entries']} entries ({c.get('keystone', 0)} keystones, {c.get('rune', 0)} runes, "
                  f"{c.get('shard', 0)} shards, {c.get('item', 0)} items) in {r['cards']} cards")
            for k, n in r["groups"].items():
                print(f"  {k}: {n}")
        elif cmd == "draft" and len(args) == 1:
            print(draft(args[0]))
        elif cmd == "save" and len(args) == 2:
            print(f"saved {save(*args)} entries")
        elif cmd == "card" and len(args) == 1:
            print(card(args[0]))
        elif cmd == "ingest" and not args:
            r = ingest()
            print(f"graded: {', '.join(r['graded']) or 'none'}; waiting: {', '.join(r['waiting']) or 'none'}; next card: {r['next'] or 'none'}")
            for m in r["refused"]:
                print(m, file=sys.stderr)
        elif cmd == "next" and not args:
            print(next_card() or "no card to write")
        elif cmd == "stale" and not args:
            print("flagged: " + (", ".join(stale()) or "none"))
        elif cmd == "redraft":
            print(redraft([k for a in args for k in a.split(",") if k]))
        elif cmd == "save-redraft" and len(args) == 1:
            print(f"saved {save_redraft(args[0])} redrafts")
        elif cmd == "drift" and not args:
            print("\n".join(drift()) or "no drift")
        elif cmd == "answers" and len(args) == 1:
            print("\n".join(answers(args[0])))
        elif cmd == "handled" and len(args) == 2:
            handled(args[0], int(args[1]))
            print(f"handled through {args[1]}")
        elif cmd == "reply" and len(args) == 6 and args[2] in ("--answer", "--proposal") and args[4] in ("--answer", "--proposal") and args[2] != args[4]:
            opts = {args[2]: args[3], args[4]: args[5]}
            reply(args[0], args[1], opts["--answer"], opts["--proposal"])
            print(f"replied on {args[0]} {args[1]}")
        elif cmd == "score" and not args:
            print("\n".join(score()) or "nothing graded yet")
        else:
            print(usage, file=sys.stderr)
            return 2
    except (ValueError, OSError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
