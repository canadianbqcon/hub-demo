"""Clash store and the shared timer engine over data/clash.db (schema: db/migrations/clash)."""

from __future__ import annotations

import sqlite3
from bisect import insort
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sqlite_helpers import apply_pragmas

from . import notify_glue

_db_path: Path | None = None

FMT = "%Y-%m-%dT%H:%M:%SZ"  # every stored time: UTC, whole seconds


def now() -> str:
    return datetime.now(timezone.utc).strftime(FMT)


def parse(s: str) -> datetime:
    return datetime.strptime(s, FMT).replace(tzinfo=timezone.utc)


def accounts(c) -> list[dict]:
    return [dict(r) for r in c.execute("SELECT tag, name, th_level FROM account ORDER BY position, name COLLATE NOCASE, tag")]

FACILITIES = ("builder", "lab", "pet_house")
TOWN_HALL = 1000001  # game-data id; a hall upgrade on the timeline gates the next hall's levels (mark 2026-11-16-015441 #1)


class FacilityFull(Exception):
    """Every builder, or the lab, or the pet house, is already busy."""


def init(db_path: Path) -> None:
    global _db_path
    _db_path = Path(db_path)
    _db_path.parent.mkdir(parents=True, exist_ok=True)


@contextmanager
def conn():
    if _db_path is None:  # str(None) would create a database file named "None"
        raise RuntimeError("clash.db.init() must be called before any query")
    c = sqlite3.connect(str(_db_path))
    c.row_factory = sqlite3.Row
    apply_pragmas(c)
    try:
        yield c
        c.commit()
    except Exception:
        c.rollback()
        raise
    finally:
        c.close()


def _begin(c: sqlite3.Connection) -> None:
    # Python's sqlite3 only opens a transaction before DML; take the write lock up front
    # so the delete and the count move below are one unit. Nested use joins the open one.
    if not c.in_transaction:
        c.execute("BEGIN IMMEDIATE")


def _move_count(c: sqlite3.Connection, tag: str, data_id: int, frm: int, to: int, predicted: int) -> None:
    """Move one copy from level frm to level to. Decrement (delete at 0) then upsert."""
    took = c.execute("DELETE FROM structure WHERE tag=? AND data_id=? AND level=? AND cnt = 1", (tag, data_id, frm)).rowcount
    took += c.execute("UPDATE structure SET cnt = cnt - 1 WHERE tag=? AND data_id=? AND level=?", (tag, data_id, frm)).rowcount
    if not took:  # no copy left at frm (a re-paste moved it): adding one at `to` would invent a building
        return
    c.execute(
        "INSERT INTO structure (tag, data_id, level, cnt, predicted) VALUES (?,?,?,1,?) "
        "ON CONFLICT(tag, data_id, level) DO UPDATE SET cnt = cnt + 1, predicted = excluded.predicted, "
        "observed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')",
        (tag, data_id, to, predicted),
    )
    if data_id == TOWN_HALL:  # the hall gates the queue: left at the old level, _queue drops all that was planned behind it
        c.execute("UPDATE account SET th_level = MAX(th_level, ?), updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') "
                  "WHERE tag=?", (to, tag))


def apply_due(c: sqlite3.Connection, now: str) -> list[dict]:
    """Apply every upgrade with finishes_at <= now (UTC ISO string). Returns the applied rows.

    DELETE ... RETURNING claims each row, so two overlapping calls cannot both apply it.
    """
    _begin(c)
    rows = c.execute("DELETE FROM upgrade WHERE finishes_at <= ? RETURNING *", (now,)).fetchall()
    out = [dict(r) for r in rows]
    for u in out:
        _move_count(c, u["tag"], u["data_id"], u["from_level"], u["from_level"] + 1, 1)
    return out


def start_upgrade(c: sqlite3.Connection, tag: str, data_id: int, from_level: int, facility: str,
                  finishes_at: str, source: str = "tap", extra: int = 0) -> int:
    """Start a timer; FacilityFull when the facility has no free slot. extra=1: the goblin slot."""
    if facility not in FACILITIES:
        raise ValueError(f"unknown facility {facility!r}")
    if extra and facility == "pet_house":
        raise ValueError("the pet house has no goblin slot")
    _begin(c)
    limit = 1
    if facility == "builder":
        row = c.execute("SELECT builders FROM account WHERE tag=?", (tag,)).fetchone()
        if row is None:
            raise ValueError(f"unknown account {tag!r}")
        limit = row["builders"]
    if extra:  # its own slot, one per facility, beside the regular ones
        busy = c.execute("SELECT COUNT(*) FROM upgrade WHERE tag=? AND facility=? AND extra=1", (tag, facility)).fetchone()[0]
        limit = 1
    else:
        busy = c.execute("SELECT COUNT(*) FROM upgrade WHERE tag=? AND facility=? AND extra=0", (tag, facility)).fetchone()[0]
    if busy >= limit:
        raise FacilityFull(f"{facility} {'goblin slot ' if extra else ''}full ({busy}/{limit})")
    uid = c.execute(
        "INSERT INTO upgrade (tag, data_id, from_level, facility, finishes_at, source, extra, slot) VALUES (?,?,?,?,?,?,?,?)",
        (tag, data_id, from_level, facility, finishes_at, source, extra, None if extra else free_slot(c, tag, facility)),
    ).lastrowid
    notify_glue.scheduled({"tag": tag, "data_id": data_id, "from_level": from_level, "finishes_at": finishes_at})
    assert uid is not None  # an INSERT always sets lastrowid
    return uid


def free_slot(c: sqlite3.Connection, tag: str, facility: str, want=None, skip=None) -> int:
    """The builder row a new timer takes (2026-11-16 builder lock): `want` (the row its queued plan was locked to)
    when no other running timer holds it, else the lowest row no running timer holds. `skip`: the timer itself."""
    held = {r[0] for r in c.execute("SELECT slot FROM upgrade WHERE tag=? AND facility=? AND extra=0 "
                                    "AND slot IS NOT NULL AND id IS NOT ?", (tag, facility, skip))}
    if isinstance(want, int) and want >= 0 and want not in held:
        return want
    return next(i for i in range(len(held) + 1) if i not in held)


def edit_finish(c: sqlite3.Connection, upgrade_id: int, finishes_at: str, keep_boosts: bool = False) -> str:
    """Move a timer's finish. Two copies of one level cannot share a finish (UNIQUE), so the later-written one steps
    on a second. Returns the finish stored."""
    old = c.execute("SELECT * FROM upgrade WHERE id=?", (upgrade_id,)).fetchone()
    if old is None:
        raise LookupError(f"no upgrade {upgrade_id}")
    while c.execute("SELECT 1 FROM upgrade WHERE tag=? AND data_id=? AND from_level=? AND finishes_at=? AND id<>?",
                    (old["tag"], old["data_id"], old["from_level"], finishes_at, upgrade_id)).fetchone():
        finishes_at = (parse(finishes_at) + timedelta(seconds=1)).strftime(FMT)
    if not keep_boosts:  # a typed-in finish time is the truth; earlier boost windows no longer apply
        c.execute("DELETE FROM speedup WHERE upgrade_id=?", (upgrade_id,))
    c.execute("UPDATE upgrade SET finishes_at=? WHERE id=?", (finishes_at, upgrade_id))
    notify_glue.dropped(old)
    notify_glue.scheduled({**dict(old), "finishes_at": finishes_at})
    return finishes_at


def undo_upgrade(c: sqlite3.Connection, upgrade_id: int) -> None:
    old = c.execute("SELECT * FROM upgrade WHERE id=?", (upgrade_id,)).fetchone()
    c.execute("DELETE FROM upgrade WHERE id=?", (upgrade_id,))
    if old is not None:
        notify_glue.dropped(old)


def _work(wins: list, t0: float, t1: float) -> float:
    """Seconds of work done between t0 and t1 under the boost windows [(start, end, extra)]."""
    w = t1 - t0
    for a, b, x in wins:
        w += x * max(0.0, min(b, t1) - max(a, t0))
    return w


def _finish(wins: list, t0: float, work: float) -> float:
    """Time at which `work` seconds of work, started at t0, are done under the windows."""
    marks = sorted({t0, *(p for a, b, _ in wins for p in (a, b) if p > t0)})
    for a, b in zip(marks, marks[1:] + [float("inf")], strict=False):
        rate = 1 + sum(x for s, e, x in wins if s <= a and e >= b)
        if work <= rate * (b - a):
            return a + work / rate
        work -= rate * (b - a)
    return t0  # ponytail: unreachable, the last segment is open-ended


def speed_up(c: sqlite3.Connection, upgrade_id: int, rate: int, now: str, secs: int = 3600, kind: str = "") -> str:
    """Run one timer at `rate`x for `secs` from now (a potion, snack or helper). Stacked boosts add
    their extra rates (Potion 10x + Bite 2x = 11x); a second of the same kind runs after the first, as the
    game extends it. Returns the new finish."""
    kind = kind or f"x{rate}"
    row = c.execute("SELECT finishes_at FROM upgrade WHERE id=?", (upgrade_id,)).fetchone()
    if row is None:
        raise LookupError(f"no upgrade {upgrade_id}")
    t0 = parse(now).timestamp()
    rows = c.execute("SELECT * FROM speedup WHERE upgrade_id=? AND until > ?", (upgrade_id, now)).fetchall()
    wins = [(parse(r["starts_at"]).timestamp(), parse(r["until"]).timestamp(), r["extra"]) for r in rows]
    work = _work(wins, t0, max(t0, parse(row["finishes_at"]).timestamp()))
    s0 = max([t0] + [parse(r["until"]).timestamp() for r in rows if r["kind"] == kind])
    wins.append((s0, s0 + secs, rate - 1))
    fin = datetime.fromtimestamp(round(_finish(wins, t0, work)), timezone.utc).strftime(FMT)
    iso = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime(FMT)  # noqa: E731
    c.execute("INSERT INTO speedup (upgrade_id, kind, extra, starts_at, until) VALUES (?, ?, ?, ?, ?)",
              (upgrade_id, kind, rate - 1, iso(s0), iso(s0 + secs)))
    return edit_finish(c, upgrade_id, fin, keep_boosts=True)


def live_boosts(c: sqlite3.Connection, tag: str, facility: str, now: str) -> list:
    """The facility's potion and snack windows still running at `now` (not helpers, which work one timer), clipped to
    now: [(kind, start, end, extra)]. Read off boost_window, which outlives the timers a potion first touched."""
    t0 = parse(now).timestamp()
    return sorted((r["kind"], max(parse(r["starts_at"]).timestamp(), t0), parse(r["until"]).timestamp(), r["extra"])
                  for r in c.execute("SELECT * FROM boost_window WHERE tag=? AND facility=? AND until > ?", (tag, facility, now)))


def inherit_boosts(c: sqlite3.Connection, upgrade_id: int, now: str) -> str | None:
    """A timer started mid-boost runs under what is left of the facility's potions and snacks; None when none is live."""
    u = c.execute("SELECT tag, facility, finishes_at FROM upgrade WHERE id=?", (upgrade_id,)).fetchone()
    t0 = parse(now).timestamp()
    wins = live_boosts(c, u["tag"], u["facility"], now)
    if not wins:
        return None
    iso = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime(FMT)  # noqa: E731
    for kind, a, b, x in wins:
        c.execute("INSERT INTO speedup (upgrade_id, kind, extra, starts_at, until) VALUES (?, ?, ?, ?, ?)",
                  (upgrade_id, kind, x, iso(a), iso(b)))
    work = max(0.0, parse(u["finishes_at"]).timestamp() - t0)
    fin = iso(round(_finish([(a, b, x) for _, a, b, x in wins], t0, work)))
    edit_finish(c, upgrade_id, fin, keep_boosts=True)
    return fin


def unboost(c: sqlite3.Connection, speedup_id: int, now: str) -> bool:
    """Take one boost window back (mark 2026-11-11-062119 #2): the work left when the window began (or now, if it
    has not begun) is re-run without it. False when the window is gone (finished timer, typed-in time)."""
    w = c.execute("SELECT * FROM speedup WHERE id=?", (speedup_id,)).fetchone()
    if w is None:
        return False
    row = c.execute("SELECT finishes_at FROM upgrade WHERE id=?", (w["upgrade_id"],)).fetchone()
    if row is None:
        return False
    rows = c.execute("SELECT id AS rid, * FROM speedup WHERE upgrade_id=?", (w["upgrade_id"],)).fetchall()
    win = lambda r: (parse(r["starts_at"]).timestamp(), parse(r["until"]).timestamp(), r["extra"])  # noqa: E731
    t = min(parse(now).timestamp(), parse(w["starts_at"]).timestamp())
    work = _work([win(r) for r in rows], t, max(t, parse(row["finishes_at"]).timestamp()))
    fin = _finish([win(r) for r in rows if r["rid"] != speedup_id], t, work)
    c.execute("DELETE FROM speedup WHERE id=?", (speedup_id,))
    edit_finish(c, w["upgrade_id"], datetime.fromtimestamp(round(fin), timezone.utc).strftime(FMT), keep_boosts=True)
    return True


# A helper works 1 hour, then rests 23 hours counted from when it was assigned (Supercell patch notes: "1 hour
# every 23 hours ... Once the Builder's Apprentice has been assigned to help, the 23-hour cooldown begins").
COOLDOWN = 23 * 3600


def helper_plan(wins: list, now: float, fin: float, ready: float, extra: int) -> dict:
    """A recurring helper (mark 2026-11-11-043645 #1), simulated: one hour at extra+1 x each time it is ready
    (ready, then every 23 hours) until the timer is done. Returns each use's start, the projected finish, the seconds
    the last use wastes (the timer ends inside its hour) and when the second-last use starts.
    Waste is boost value: the helper's extra rate times the part of its hour after the timer is done. The old
    "extra hour minus wall seconds saved" overstated it under a potion (2026-11-24: 11h 41m for a ~4h 41m loss)."""
    wins, uses, t = list(wins), [], max(now, ready)
    while t < fin:
        work = _work(wins, t, fin)
        wins.append((t, t + 3600, extra))
        fin = _finish(wins, t, work)
        uses.append(t)
        t += COOLDOWN
    return {"uses": uses, "finish": fin, "waste": round(extra * max(0.0, uses[-1] + 3600 - fin)) if uses else 0,
            "second_last": uses[-2] if len(uses) > 1 else None}


def helper_due(c: sqlite3.Connection, now: str, rate_of) -> int:
    """Apply every recurring helper hour that came due (back-dated to its ready time), stepping ready_at 23 hours
    each. rate_of(data_id, level) gives the helper's work rate. Run before apply_due. Returns uses applied."""
    _begin(c)
    n, t_now = 0, parse(now).timestamp()
    iso = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime(FMT)  # noqa: E731
    for h in c.execute("SELECT h.*, u.finishes_at FROM helper h JOIN upgrade u ON u.id = h.recur_upgrade_id").fetchall():
        rate = rate_of(h["data_id"], h["level"])
        t = parse(h["ready_at"]).timestamp() if h["ready_at"] else t_now
        if not rate or t > t_now:
            continue
        fin = parse(h["finishes_at"]).timestamp()
        while t <= t_now and t < fin:  # past the finish the helper is free: its ready time stays where it is
            fin = parse(speed_up(c, h["recur_upgrade_id"], rate + 1, iso(t), kind="helper")).timestamp()
            n += 1
            t += COOLDOWN
        c.execute("UPDATE helper SET ready_at=? WHERE tag=? AND data_id=?", (iso(t), h["tag"], h["data_id"]))
    return n


def schedule(queue: list[dict], running: list[dict], builders: int, now: str,
             have: dict | None = None, secs_at=None, boosts: dict | None = None) -> list[dict]:
    """Place queued items (in position order, each with facility and secs) on lanes. Lane i of a facility
    starts free at the finish of the running upgrade whose `slot` is i, or now. An item upgrading a structure from level L needs a copy at L: an idle one (`have` maps
    (data_id, level) to copies, upgrading ones included), or the copy a running or earlier queued L-1 upgrade
    finishes. It never starts before that copy is ready, and takes the lane where it can start first: the
    same builder right after, or another one held until then. A pinned item (after_q: right after that queued
    item on its lane; after_u: first on the lane that running upgrade frees; pin_lane: first on that idle lane)
    keeps that lane instead, waiting for it if it is later. Items sharing a `group` (a crafted defense's
    modules) never overlap: one waits for the other. `secs_at(item, start_iso)` gives an item's duration at its
    projected start (event and Gold Pass discounts); without it an item takes its own `secs`. `boosts` maps a facility
    to its live potion and snack windows [(start, end, extra)]: an item starting inside one runs under what is left
    of it, as a real start does (inherit_boosts). Returns the items with lane, start, end."""
    t0 = parse(now).timestamp()
    busy: dict = {}  # group -> time the group's running or placed upgrade ends
    for u in running:
        if u.get("group"):
            busy[u["group"]] = max(busy.get(u["group"], t0), parse(u["finishes_at"]).timestamp())
    free = {}
    # a goblin timer still makes its copy (ready below) but holds no lane
    lanes_of = [u for u in running if not u.get("extra")]
    ulane = {}  # running upgrade id -> its lane, for items pinned after it
    for f in FACILITIES:
        mine = sorted((u for u in lanes_of if u["facility"] == f), key=lambda u: parse(u["finishes_at"]).timestamp())
        # builder lock (2026-11-16): a timer sits on its stored row (`slot`); one without (old rows, a duplicate)
        # fills the lowest row nobody holds, in finish order
        held = {u["slot"] for u in mine if isinstance(u.get("slot"), int)}
        rows: dict = {}
        for u in mine:
            s = u.get("slot")
            if not isinstance(s, int) or s in rows:
                s = next(k for k in range(len(mine) + len(held) + 1) if k not in rows and k not in held)
            rows[s] = u
        ulane.update((u["id"], k) for k, u in rows.items() if "id" in u)
        n = max([builders if f == "builder" else 1, len(mine)] + [k + 1 for k in rows])
        free[f] = [max(t0, parse(rows[k]["finishes_at"]).timestamp()) if k in rows else t0 for k in range(n)]
    # goblin lane: one per facility (builder, lab), free once that facility's running goblin timer ends
    gfree = {f: max([t0] + [parse(u["finishes_at"]).timestamp() for u in running
                            if u.get("extra") and u["facility"] == f]) for f in ("builder", "lab")}
    placed: dict = {}  # queued id -> lane it got
    key = lambda x, up=0: (x.get("data_id"), x.get("from_level", 0) + up)  # noqa: E731
    ready: dict = {}  # (data_id, level) -> times a copy at that level is free to upgrade
    for k, cnt in (have or {}).items():
        ready[k] = [t0] * max(0, cnt - sum(key(u) == k for u in running))
    made_on: dict = {}  # (level key, ready time) -> lane that makes that copy, so its next level stays on that builder
    for u in running:
        if "data_id" in u:
            t = max(t0, parse(u["finishes_at"]).timestamp())
            ready.setdefault(key(u, 1), []).append(t)
            if u.get("id") in ulane:
                made_on[(key(u, 1), t)] = ulane[u["id"]]
    out = []
    iso = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime(FMT)  # noqa: E731
    # an item's `gates` [(data_id, level, count)] wait for the count-th time the timeline makes that level (a Town Hall
    # level, a merge's second copy); reach maps each level to the sorted times a copy of it exists: stored ones at t0
    # a gate counts copies at its level or higher (five Cannons at 12 meet "Cannon 1 x6" five times), so each gate
    # key is seeded with every stored copy at or above it; timeline rows add the one level they make
    reach: dict = {(d, lv): [t0] * sum(n for (i, lvl), n in (have or {}).items() if i == d and lvl >= lv and n > 0)
                   for d, lv in {(d, lv) for q in queue for d, lv, _ in q.get("gates", ())}}
    for u in running:
        if "data_id" in u:
            insort(reach.setdefault(key(u, 1), []), max(t0, parse(u["finishes_at"]).timestamp()))
    pending = list(enumerate(queue))
    while pending:
        # queue order, except a level waits for the queued item that produces its copy
        # ponytail: O(n^2) over the queue; a village queues tens of items at most
        # an item pinned after another queued item also waits for that one to be placed
        wait = {p.get("id") for _, p in pending}
        ok = lambda q: ((ready.get(key(q))  # noqa: E731
                         or not any(key(p, 1) == key(q) for _, p in pending))
                        and all(len(reach.get((d, lv), [])) >= n or not any(key(p, 1) == (d, lv) for _, p in pending)
                                for d, lv, n in q.get("gates", ())))
        j = next((j for j, (_, q) in enumerate(pending) if ok(q) and q.get("after_q") not in wait), None)
        if j is None:
            # a stored pin that puts level L after its own higher level can never be met: level order wins, pin dropped
            hi = lambda q: any(p.get("id") == q.get("after_q") and p.get("data_id") == q.get("data_id")  # noqa: E731
                               and p.get("from_level", 0) > q.get("from_level", 0) for _, p in pending)
            j = next((j for j, (_, q) in enumerate(pending) if ok(q) and hi(q)), None)
            if j is None:
                j = 0
            else:
                pending[j] = (pending[j][0], {**pending[j][1], "after_q": None})
        n, q = pending.pop(j)
        pool = ready.get(key(q))
        r = pool.pop(pool.index(min(pool))) if pool else t0
        same = made_on.get((key(q), r)) if pool is not None else None
        r = max(r, busy.get(q.get("group"), t0))
        for d, lv, cnt in q.get("gates", ()):  # cnt, not n: n is the item's queue index for the output order
            if len(reach.get((d, lv), [])) >= cnt:
                r = max(r, reach[(d, lv)][cnt - 1])
        if q.get("not_before"):  # a Town Hall not released yet: the bar sits at its release, gapped after now
            r = max(r, parse(q["not_before"]).timestamp())
        # a goblin row on a facility with no goblin lane (pet_house, refused by the routes) is placed as a plain item
        goblin = bool(q.get("goblin")) and q["facility"] in gfree
        lanes = [gfree[q["facility"]]] if goblin else free[q["facility"]]
        # a pinned item keeps the lane he dropped it on: after a queued item, after a running timer, or an idle lane
        pin = placed.get(q.get("after_q"))
        if goblin:
            pin = 0  # its one lane; after_u and pin_lane do not apply
        elif pin is None and q.get("after_q") is None:
            pin = ulane.get(q.get("after_u")) if q.get("after_u") is not None else q.get("pin_lane")
        i = pin if isinstance(pin, int) and 0 <= pin < len(lanes) \
            else min(range(len(lanes)), key=lambda k: (max(lanes[k], r), k != same, k))  # tie: the builder of its level below
        s = max(lanes[i], r)
        lanes[i] = _finish((boosts or {}).get(q["facility"], []), s, 0 if q.get("instant") else (secs_at(q, iso(s)) if secs_at else q["secs"]))
        if goblin:
            gfree[q["facility"]] = lanes[i]
        if q.get("group"):
            busy[q["group"]] = lanes[i]
        ready.setdefault(key(q, 1), []).append(lanes[i])
        if not goblin:
            placed[q.get("id")] = i
            made_on[(key(q, 1), lanes[i])] = i
        insort(reach.setdefault(key(q, 1), []), lanes[i])
        out.append((n, {**q, "lane": "g" if goblin else i, "seq": len(out), "start": iso(s), "end": iso(lanes[i])}))
    return [x for _, x in sorted(out, key=lambda t: t[0])]


def boost(c: sqlite3.Connection, tag: str, facility: str, rate: int, now: str, kind: str = "", secs: int = 3600) -> int:
    """Speed up every running timer of one facility for `secs` (an hour, or what is left of a potion already running
    when he pasted) and record the window on the facility, so a timer started inside
    it gets what is left (inherit_boosts). A second of the same kind runs after the first. Returns how many moved."""
    kind = kind or f"x{rate}"
    ids = [r["id"] for r in c.execute("SELECT id FROM upgrade WHERE tag=? AND facility=? AND finishes_at > ?",
                                      (tag, facility, now))]
    for i in ids:
        speed_up(c, i, rate, now, secs=secs, kind=kind)
    s0 = max([now] + [r[0] for r in c.execute("SELECT until FROM boost_window WHERE tag=? AND facility=? AND kind=? "
                                              "AND until > ?", (tag, facility, kind, now))])
    end = datetime.fromtimestamp(parse(s0).timestamp() + secs, timezone.utc).strftime(FMT)
    c.execute("INSERT INTO boost_window (tag, facility, kind, extra, starts_at, until) VALUES (?, ?, ?, ?, ?, ?)",
              (tag, facility, kind, rate - 1, s0, end))
    return len(ids)
