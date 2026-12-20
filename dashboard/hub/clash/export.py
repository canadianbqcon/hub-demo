"""Parse a pasted village export into the store. Three outcomes: rejected, applied, kept (unknown ids)."""

from __future__ import annotations

import json
from datetime import datetime, timezone

from . import db, gamedata, notify_glue

# category -> facility for its timers (None: no timers expected, a stray one is ignored)
STORED = {"buildings": "builder", "traps": "builder", "heroes": "builder", "guardians": "builder", "units": "lab", "spells": "lab",
          "siege_machines": "lab", "pets": "pet_house", "equipment": None}
COSMETIC = {"decos", "obstacles", "house_parts", "skins", "sceneries", "emotes", "building_variants"}
# game-data entity category -> the export list it arrives in (crafted defenses/modules ride inside buildings
# records in a shape not verified for absence, so they are left out and never deleted for being missing)
EXPORT_LIST = {**dict.fromkeys(("defense", "army", "resource", "town-hall", "other", "wall", "research"), "buildings"),
               "trap": "traps", "hero": "heroes", "guardian": "guardians", "troop": "units", "spell": "spells",
               "siege-machine": "siege_machines", "pet": "pets", "hero-equipment": "equipment"}
# not structure records; boosts is read apart by _boost
UNUSED = {"boosts", "buildings2", "traps2", "heroes2", "units2", "decos2", "obstacles2", "skins2", "sceneries2",
          "building_variants2"}
HELPER_FAC = {93000000: "builder", 93000001: "lab"}  # Builder's Apprentice, Lab Assistant (api._HELPER_IDS)
# each boosts key -> its facility, kind and rate (api.BOOSTS). <facility>_boost is the potion, <facility>_consumable
# the snack: lab_consumable is the Study Soup (his 2026-11-22 paste, Soup running, no lab_boost key) and
# builder_consumable the Builder Bite (his word, same day)
BOOST_KEYS = {"builder_boost": ("builder", "builder_potion", 10), "builder_consumable": ("builder", "builder_bite", 2),
              "lab_boost": ("lab", "research_potion", 24), "lab_consumable": ("lab", "study_soup", 4),
              "pet_boost": ("pet_house", "pet_potion", 24)}
META = {"tag", "timestamp"}
# every record field the paste reads (classify, _build, _recur, _helpers); any other is named in the result's unread
FIELDS = {"data", "lvl", "cnt", "timer", "gear_up", "supercharge", "types", "helper_recurrent", "helper_cooldown"}


class Reject(Exception):
    pass


def unread(d: dict) -> list[str]:
    """Names in the paste nothing reads, as boosts.<key> / <category>.<field> (his yes 2026-11-23, after a Study
    Soup's lab_consumable was dropped without a word). An unknown category already counts in kept_unknown."""
    b = d.get("boosts")
    out = [f"boosts.{k}" for k in b if k not in BOOST_KEYS] if isinstance(b, dict) else []
    for cat in (*STORED, "helpers"):
        val = d.get(cat)
        if isinstance(val, list):
            out += sorted({f"{cat}.{k}" for r in val if isinstance(r, dict) for k in r if k not in FIELDS})
    return out


def _iso(ts) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).strftime(db.FMT)


def _int(v, what: str) -> int:
    if isinstance(v, bool) or not isinstance(v, int):
        raise Reject(f"{what} is not a whole number: {v!r}")
    return v


def classify(d: dict, th: int | None = None) -> dict:
    """Sort every record: applied (structures, validated), unused, cosmetic, skipped (unknown)."""
    out = {"applied": [], "helpers": 0, "unused": 0, "cosmetic": 0, "skipped": [], "records": 0}
    for cat, val in d.items():
        if cat in META:
            continue
        recs = val if isinstance(val, list) else [val]
        out["records"] += len(recs)
        if cat == "helpers":  # stored by _helpers into the helper table
            out["helpers"] += len(recs)
        elif cat in COSMETIC:
            out["cosmetic"] += len(recs)
        elif cat in UNUSED:
            out["unused"] += len(recs)
        elif cat not in STORED or not isinstance(val, list):
            out["skipped"] += [f"{cat}:{r.get('data') if isinstance(r, dict) else '?'}" for r in recs]
        else:
            for r in recs:
                if not isinstance(r, dict) or "data" not in r:
                    raise Reject(f"{cat}: record without data id")
                did = _int(r["data"], f"{cat} data id")
                if "types" in r:  # Crafting Station: each crafted defense's modules level on their own dataIds
                    mods = [m for t in r["types"] if isinstance(t, dict) for m in t.get("modules") or [] if isinstance(m, dict)]
                    for m in mods:
                        if "data" not in m:
                            raise Reject(f"{cat}: crafting module without data id")
                        mid = _int(m["data"], f"{cat} module data id")
                        if mid in gamedata._index():
                            out["applied"].append((cat, mid, m))
                        else:
                            out["skipped"].append(f"{cat}:{mid}")
                    continue
                if r.get("gear_up") and gamedata.GEARED + did in gamedata._index():
                    did += gamedata.GEARED  # a geared-up copy is its own item (gamedata._geared)
                if r.get("supercharge"):
                    # tiers sit above lvl: his 2026-11-22 paste has 8 (Mortar lvl 18 + 2 = 20, the data's top tier)
                    r = {**r, "lvl": _int(r.get("lvl"), f"{cat} {did} level") + _int(r["supercharge"], f"{cat} {did} supercharge")}
                try:
                    gamedata.entity(did)
                except KeyError:
                    out["skipped"].append(f"{cat}:{did}")
                    continue
                out["applied"].append((cat, did, r))
    return out


def _parse(text: str):
    try:
        d = json.loads(text)
    except (TypeError, ValueError):
        raise Reject("not JSON") from None
    if not isinstance(d, dict):
        raise Reject("not a village export")
    tag = d.get("tag")
    if not isinstance(tag, str) or not tag.strip("# "):
        raise Reject("no player tag")
    tag = "#" + tag.strip().lstrip("#").upper()
    ts = d.get("timestamp")
    if isinstance(ts, bool) or not isinstance(ts, (int, float)) or ts <= 0:
        raise Reject("no export timestamp")
    return d, tag, int(ts)


def _build(d: dict, ts: int):
    """-> (th, skipped, structures {(did, level): cnt}, upgrades {(did, from_level, finishes_at): (facility, extra)},
    extras {"recur": {facility: (did, from_level, finishes_at)}})."""
    th = next((r["lvl"] for r in d.get("buildings", []) if isinstance(r, dict) and r.get("data") == 1000001), None)
    cl = classify(d)
    if th is None:
        th = 1
    structs: dict = {}
    ups: dict = {}
    ext: dict = {"recur": {}}
    for cat, did, r in cl["applied"]:
        lvl = _int(r.get("lvl"), f"{cat} {did} level")
        cnt = _int(r.get("cnt", 1), f"{cat} {did} count")
        timer = _int(r.get("timer", 0), f"{cat} {did} timer")
        # no upper check: the game writes the export, so a level above the bundled cap is real. Level 0 is a new
        # copy still under construction (his TH19 paste 2026-11-16: the 5th Air Defense); its timer builds level 1
        if lvl < 0:
            raise Reject(f"{gamedata.entity(did)['name']} level {lvl} is negative")
        if cnt < 1:
            raise Reject(f"{gamedata.entity(did)['name']} count {cnt} is not positive")
        if timer < 0:
            raise Reject(f"{gamedata.entity(did)['name']} timer {timer} is negative")
        structs[(did, lvl)] = structs.get((did, lvl), 0) + cnt
        if timer and STORED[cat]:
            # extra: true marks the event Goblin Builder / Goblin Researcher timer
            ups[(did, lvl, _iso(ts + timer))] = (STORED[cat], 1 if r.get("extra") else 0)
            if r.get("helper_recurrent") is True:  # the Apprentice / Assistant is set to repeat on this timer
                ext["recur"][STORED[cat]] = (did, lvl, _iso(ts + timer))
    return th, cl["skipped"], structs, ups, ext


def _recur(c, tag, d, recur, present) -> list:
    """Point each helper in the paste at the timer the export marks helper_recurrent, or at nothing when its
    facility's lists are in the paste and none is marked (a mark on an item with no timer has nothing to repeat on).
    -> [helper data_id whose repeat was stopped]"""
    stopped = []
    lists = {"builder": ("buildings", "heroes", "guardians", "traps"), "lab": ("units", "spells", "siege_machines")}
    pasted = {r.get("data") for r in d.get("helpers") or [] if isinstance(r, dict)}
    for hid, fac in HELPER_FAC.items():
        if hid not in pasted or not any(k in present for k in lists[fac]):
            continue
        u = recur.get(fac) and c.execute("SELECT id FROM upgrade WHERE tag=? AND data_id=? AND from_level=? AND finishes_at=?",
                                         (tag, *recur[fac])).fetchone()
        old = c.execute("SELECT recur_upgrade_id FROM helper WHERE tag=? AND data_id=?", (tag, hid)).fetchone()
        if old and old[0] and not u:
            stopped.append(hid)
        c.execute("UPDATE helper SET recur_upgrade_id=? WHERE tag=? AND data_id=?", (u["id"] if u else None, tag, hid))
    return stopped


def _helper_hours(c, tag, d, ts, ups, recur, kept, was=None) -> list:
    """A helper used in game leaves only a cooldown in the paste, and every helper gets the same one: 23h from the
    first use of the day (his word 2026-11-17: "the first helper used starts the timer"). So the paste is sure only
    of the first-used helper's hour, ready - 23h plus one hour; one used later ends later. A helper window
    already on record (`kept`, read before the paste touched any timer: his own Hub use or a corrected one) wins over
    that guess. Live helper windows on the facility's pasted timers go (their finish is the export's already) and
    come back as [(upgrade id, rate, start, secs)]: the kept window from the export time, else the guessed hour on the
    timer the export marks helper_recurrent. A one-off use names no timer, so it gets no window. Run before _boost,
    while the pasted finishes still match. `was` is each helper's ready_at before the paste: when the Hub had it
    resting over an hour past the paste's, the use behind the kept window never happened in game, so it goes too
    (2026-11-30: the Hub's recurring forecast ran a lab hour at 09:58 that the 10:20 paste showed was not running,
    and every paste after kept stamping it back on)."""
    t, out, was = _iso(ts), [], was or {}
    for did, lvl, ready in _helpers(d, ts):
        fac = HELPER_FAC.get(did)
        rate = gamedata.helper_rate(did, lvl)
        if not fac or not rate:
            continue
        rows = [r for r in c.execute("SELECT * FROM upgrade WHERE tag=? AND facility=? AND finishes_at > ?", (tag, fac, t))
                if (r["data_id"], r["from_level"], r["finishes_at"]) in ups]
        for r in rows:
            c.execute("DELETE FROM speedup WHERE upgrade_id=? AND kind='helper' AND until > ?", (r["id"], t))
        k = kept.get(fac)
        if k and ready and was.get(did) and db.parse(was[did]).timestamp() - db.parse(ready).timestamp() > 3600:
            k = None
        if k and k["id"] in {r["id"] for r in rows}:
            start = max(k["starts_at"], t)
            out.append((k["id"], rate, start, int(db.parse(k["until"]).timestamp() - db.parse(start).timestamp())))
            continue
        left = ready and int(db.parse(ready).timestamp() - db.COOLDOWN + 3600 - ts)
        u = next((r for r in rows if (r["data_id"], r["from_level"], r["finishes_at"]) == recur.get(fac)), None)
        if left and 0 < left <= 3600 and u:
            out.append((u["id"], rate, t, left))
    return out


def _boost(c, tag, d, ts, ups) -> list:
    """boosts.<key> (BOOST_KEYS) is the seconds left on that boost running at export time (builder_boost, lab_boost /
    pet_boost from his 2026-11-17 pastes, lab_consumable from 2026-11-22). The exported timers hold none of what is
    still to come, so the paste is the truth per facility: live windows go, and each boost left is put back from the
    export time on every timer of the paste there (a potion and a snack both running add up). A facility with no key
    in a boosts dict has none running.
    -> [(row before, row after)]"""
    b = d.get("boosts")
    if not isinstance(b, dict):
        return []
    t, moved = _iso(ts), []
    for fac in dict.fromkeys(f for f, _, _ in BOOST_KEYS.values()):
        keys = {k: (kind, rate) for k, (f, kind, rate) in BOOST_KEYS.items() if f == fac}
        kinds = [kind for kind, _ in keys.values()]
        c.execute("DELETE FROM boost_window WHERE tag=? AND facility=? AND until > ?", (tag, fac, t))
        rows = [r for r in c.execute("SELECT * FROM upgrade WHERE tag=? AND facility=? AND finishes_at > ?", (tag, fac, t))
                if (r["data_id"], r["from_level"], r["finishes_at"]) in ups]
        for r in rows:  # their finish is the export's already, so the windows go without moving it
            c.execute("DELETE FROM speedup WHERE upgrade_id=? AND until > ? AND kind IN (%s)" % ",".join("?" * len(kinds)),  # noqa: S608  # only ? placeholders are interpolated, values bound
                      (r["id"], t, *kinds))
        for key, (kind, rate) in keys.items():
            secs = b.get(key)
            if isinstance(secs, bool) or not isinstance(secs, int) or not 0 < secs <= 86400:
                continue
            for r in rows:
                fin = db.speed_up(c, r["id"], rate, t, secs=secs, kind=kind)
                moved.append((dict(r), {**dict(r), "finishes_at": fin}))
            c.execute("INSERT INTO boost_window (tag, facility, kind, extra, starts_at, until) VALUES (?, ?, ?, ?, ?, ?)",
                      (tag, fac, kind, rate - 1, t, _iso(ts + secs)))
    return moved


def _helpers(d: dict, ts: int) -> list[tuple]:
    """-> [(data_id, level, ready_at|None)]; a malformed helper record is dropped, never a reject."""
    out = []
    for r in d.get("helpers") or []:
        if not isinstance(r, dict):
            continue
        did, lvl, cd = r.get("data"), r.get("lvl"), r.get("helper_cooldown")
        if not (isinstance(did, int) and not isinstance(did, bool) and isinstance(lvl, int) and not isinstance(lvl, bool)) or lvl < 1:
            continue
        # a helper rests a day at most
        out.append((did, lvl, _iso(ts + cd) if isinstance(cd, int) and not isinstance(cd, bool) and cd >= 0 and cd <= 7 * 86400 else None))
    return out


def take_started(c, tag, uid, did, lvl, goblin=0) -> list:
    """A timer the paste shows that was waiting in the queue: he started it in game, so it leaves the queue
    and what was chained after it follows the running timer (as /api/start with queue_id does). -> [queue id]
    Only when the level's copies are oversubscribed: two copies, one queued and the other started, keeps the item.
    A plan of the same kind (builder or goblin, `goblin`) is taken first."""
    n = lambda q: c.execute(q, (tag, did, lvl)).fetchone()[0]  # noqa: E731
    copies = n("SELECT COALESCE(SUM(cnt), 0) FROM structure WHERE tag=? AND data_id=? AND level=?")
    if n("SELECT COUNT(*) FROM upgrade WHERE tag=? AND data_id=? AND from_level=?") \
            + n("SELECT COUNT(*) FROM queue_item WHERE tag=? AND data_id=? AND from_level=?") <= copies:
        return []
    q = c.execute("SELECT id, goblin FROM queue_item WHERE tag=? AND data_id=? AND from_level=? "
                  "ORDER BY (goblin <> ?), position, id LIMIT 1", (tag, did, lvl, int(bool(goblin)))).fetchone()
    if not q:
        return []
    hand_over(c, tag, uid, q)
    return [q["id"]]


def _chain_lane(c, tag, qid):
    """The builder row a queued item is locked to: the row its chain's head is pinned to (None: head unpinned)."""
    seen = set()
    while qid is not None and qid not in seen:  # seen guards a stored cycle
        seen.add(qid)
        r = c.execute("SELECT after_q, after_u, pin_lane FROM queue_item WHERE id=? AND tag=?", (qid, tag)).fetchone()
        if not r:
            return None
        if r["pin_lane"] is not None:
            return r["pin_lane"]
        if r["after_u"] is not None:  # a pin from before migration 019 whose timer had no row
            u = c.execute("SELECT slot FROM upgrade WHERE id=?", (r["after_u"],)).fetchone()
            return u["slot"] if u else None
        qid = r["after_q"]
    return None


def hand_over(c, tag, uid, q):
    """Queued item `q` (id, goblin) now runs as timer `uid` (2026-11-16 builder lock): the timer takes the builder
    row the item was locked to (unless another timer holds it), and what was chained after the item is pinned first
    on the timer's row. A goblin holds no row, so what followed a goblin plan stays on the row the chain had."""
    lane = None if q["goblin"] else _chain_lane(c, tag, q["id"])
    u = c.execute("SELECT facility, extra FROM upgrade WHERE id=?", (uid,)).fetchone()
    if u and not u["extra"] and not q["goblin"]:
        lane = db.free_slot(c, tag, u["facility"], lane, skip=uid)
        c.execute("UPDATE upgrade SET slot=? WHERE id=?", (lane, uid))
    c.execute("UPDATE queue_item SET after_q=NULL, after_u=NULL, pin_lane=? WHERE after_q=? AND tag=?", (lane, q["id"], tag))
    c.execute("DELETE FROM queue_item WHERE id=?", (q["id"],))


def apply(c, text: str, now) -> dict:
    now = now if isinstance(now, str) else now.astimezone(timezone.utc).strftime(db.FMT)
    res = {"status": "rejected", "reason": None, "tag": "", "added": 0, "changed": 0, "kept_unknown": 0, "skipped": []}
    try:
        d, tag, ts = _parse(text)
        res["tag"] = tag
        th, skipped, structs, ups, ext = _build(d, ts)
        acct = c.execute("SELECT last_export_ts FROM account WHERE tag=?", (tag,)).fetchone()
        if acct and acct["last_export_ts"] and _iso(ts) < acct["last_export_ts"]:
            raise Reject(f"export is older than the last one ({acct['last_export_ts']})")
    except Reject as e:
        res["reason"] = str(e)
        return res

    unknown_ids = {int(s.split(":")[1]) for s in skipped if s.split(":")[1].isdigit()}
    # a new hall's buildings arrive with ids the package lacks; keep their shape so they can be named later
    unknown_recs = [{"cat": cat, **{k: r[k] for k in ("data", "lvl", "cnt", "timer") if k in r}}
                    for cat in STORED for r in d.get(cat) or [] if isinstance(r, dict) and r.get("data") in unknown_ids]
    seen = {did for did, _ in structs}
    present = {cat for cat in STORED if isinstance(d.get(cat), list)}
    # every known id whose export list is in the paste is reconciled, so a building the game merged away goes too
    owned = seen | {i for i, e in gamedata._index().items() if EXPORT_LIST.get(e["category"]) in present}
    drop, post, unq = [], [], []
    db._begin(c)
    try:
        # helper windows on record, before a moved timer's windows are cleared below (see _helper_hours)
        kept = {r["facility"]: r for r in c.execute(
            "SELECT u.id, u.facility, s.starts_at, s.until FROM speedup s JOIN upgrade u ON u.id = s.upgrade_id "
            "WHERE u.tag=? AND s.kind='helper' AND s.until > ? ORDER BY s.until", (tag, _iso(ts)))}
        was = dict(c.execute("SELECT data_id, ready_at FROM helper WHERE tag=?", (tag,)).fetchall())
        nb = sum(1 for f, extra in ups.values() if f == "builder" and not extra)  # a goblin is not his builder
        c.execute("INSERT OR IGNORE INTO account (tag, builders) VALUES (?, ?)", (tag, max(nb, 2)))
        c.execute("UPDATE account SET th_level=?, last_export_ts=?, "
                  "updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE tag=?", (th, _iso(ts), tag))
        old = {(r["data_id"], r["level"]): r for r in
               c.execute("SELECT * FROM structure WHERE tag=?", (tag,)) if r["data_id"] in owned}
        for k, _r in old.items():
            if k not in structs:
                c.execute("DELETE FROM structure WHERE tag=? AND data_id=? AND level=?", (tag, *k))
                res["changed"] += 1
        for (did, lvl), cnt in structs.items():
            o = old.get((did, lvl))
            if o is None:
                res["added"] += 1
            elif o["cnt"] != cnt:
                res["changed"] += 1
            elif not o["predicted"]:
                continue
            c.execute("INSERT INTO structure (tag, data_id, level, cnt, predicted) VALUES (?,?,?,?,0) "
                      "ON CONFLICT(tag, data_id, level) DO UPDATE SET cnt=excluded.cnt, predicted=0, "
                      "observed_at=strftime('%Y-%m-%dT%H:%M:%SZ','now')", (tag, did, lvl, cnt))
        have = {(r["data_id"], r["from_level"], r["finishes_at"]): r for r in
                c.execute("SELECT * FROM upgrade WHERE tag=?", (tag,)) if r["data_id"] not in unknown_ids}
        # mark 2026-11-12-045507 #1: a timer whose finish moved keeps its row (and id), so queue pins
        # (after_u) and a recurring helper stay on it; deleting and re-inserting gave pins a stranger's id
        left = [r for k, r in have.items() if k not in ups]
        new = []
        for (did, lvl, fin), (fac, extra) in ups.items():
            if (did, lvl, fin) in have:
                continue
            same = [r for r in left if (r["data_id"], r["from_level"]) == (did, lvl)]
            if same:
                r = min(same, key=lambda r: abs(db.parse(r["finishes_at"]).timestamp() - db.parse(fin).timestamp()))
                left.remove(r)
                c.execute("DELETE FROM speedup WHERE upgrade_id=?", (r["id"],))  # the game's timer already counts them
                c.execute("UPDATE upgrade SET finishes_at=?, extra=? WHERE id=?", (fin, extra, r["id"]))
                drop.append(dict(r))
                post.append({**dict(r), "finishes_at": fin})
                continue
            new.append((did, lvl, fin, fac, extra))
        for r in left:  # before the new timers, so a row a finished timer frees is free for them
            cat = (gamedata._index().get(r["data_id"]) or {}).get("category")
            if EXPORT_LIST.get(cat or "", "buildings") not in present:  # crafted modules ride in buildings
                continue  # the paste lacks the list this item's timer comes from: its absence proves nothing
            c.execute("DELETE FROM upgrade WHERE id=?", (r["id"],))
            drop.append(dict(r))
        for did, lvl, fin, fac, extra in sorted(new, key=lambda x: x[2]):  # a first paste numbers rows by finish
            uid = c.execute("INSERT INTO upgrade (tag, data_id, from_level, facility, finishes_at, source, extra, slot) "
                            "VALUES (?,?,?,?,?, 'export', ?, ?)",
                            (tag, did, lvl, fac, fin, extra, None if extra else db.free_slot(c, tag, fac))).lastrowid
            post.append({"tag": tag, "data_id": did, "from_level": lvl, "finishes_at": fin})
            unq += take_started(c, tag, uid, did, lvl, extra)
        for did, lvl, ready in _helpers(d, ts):
            c.execute("INSERT INTO helper (tag, data_id, level, ready_at) VALUES (?,?,?,?) ON CONFLICT(tag, data_id) "
                      "DO UPDATE SET level=excluded.level, ready_at=excluded.ready_at", (tag, did, lvl, ready))
        stopped = _recur(c, tag, d, ext["recur"], present)
        hours = _helper_hours(c, tag, d, ts, ups, ext["recur"], kept, was)
        boosted = _boost(c, tag, d, ts, ups)
        for uid, rate, start, secs in hours:
            r = dict(c.execute("SELECT * FROM upgrade WHERE id=?", (uid,)).fetchone())
            boosted.append((r, {**r, "finishes_at": db.speed_up(c, uid, rate + 1, start, secs=secs, kind="helper")}))
        c.execute("UPDATE account SET last_paste=? WHERE tag=?", (text, tag))
        c.execute("INSERT INTO import_run (tag, pasted_at, export_ts, added, changed, kept_unknown, skipped_json, "
                  "data_version) VALUES (?,?,?,?,?,?,?,?)",
                  (tag, now, _iso(ts), res["added"], res["changed"], len(skipped), json.dumps(skipped + unknown_recs),
                   gamedata.version()))
        c.commit()
    except Exception:
        c.rollback()
        raise
    key = lambda r: (r["data_id"], r["from_level"], r["finishes_at"])  # noqa: E731
    # speed_up already moved each boosted timer's reminder (edit_finish): drop the export-time post it replaced,
    # and never cancel the boosted one a repeat paste lands on again
    was, final = {key(a) for a, _ in boosted}, {key(b) for _, b in boosted}
    drop, post = [r for r in drop if key(r) not in final], [p for p in post if key(p) not in was]
    for r in drop:
        notify_glue.dropped(r)
    for r in post:
        notify_glue.scheduled(r)
    for qid in unq:
        notify_glue.unqueued(qid)
    for hid in stopped:
        notify_glue.helper_unrecur(tag, hid)
    res.update(status="applied", kept_unknown=len(skipped), skipped=skipped, unread=unread(d))
    return res
