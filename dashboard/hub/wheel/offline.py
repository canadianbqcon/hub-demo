"""Offline saves on the machine without the wheel (spec docs/specs/2026-12-16-mac-offline-saves-design.md).

The live copy (points 2 and 3): `data/offline/<n>/live/{checklists,trips,tasks}.db`, made with
SQLite's backup call, never a file copy. `<n>/base.json` is written last and records each file's
`rev` at copy time, so a folder without it is unfinished and ignored. Waiting changes are the
`hub_changes` rows above that base (wheel/changes.py); there is no separate queue.

`activate()` installs the resolver in sqlite_helpers: while a live copy exists, every open of the
three real files goes to the copy, chosen once per request (kept on flask.g) so one request never
spans two copies. Connections to the copy are `query_only` unless the save guard called
`allow_writes()` for this request.
"""
import base64
import json
import logging
import os
import shutil
import sqlite3
import tempfile
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

import sqlite_helpers
import wheel
from wheel import changes

STEMS = tuple(changes.IN_SCOPE)
NAMES = frozenset(f"{s}.db" for s in STEMS)
NUMBER_GAP = 10_000
VAULT = None            # tests point this at a scratch vault; None means wheel.default_vault()
save_lock = threading.RLock()
log = logging.getLogger(__name__)

_data_dir: Path | None = None
blocked: str | None = None   # point 11: a layout changed while changes wait; pages read the real files
_live: Path | None | bool = False   # False: not looked up yet


def _data() -> Path:
    global _data_dir
    if _data_dir is None:
        _data_dir = Path(VAULT or wheel.default_vault()) / "data"
    return _data_dir


def _root() -> Path:
    return _data() / "offline"


def reset() -> None:
    """Forget the cached folder and data path (a test switched vaults, or a swap moved the folder)."""
    global _data_dir, _live, blocked
    _data_dir, _live, blocked = None, False, None


def _numbered() -> list[Path]:
    try:
        return sorted((p for p in _root().iterdir() if p.name.isdigit()), key=lambda p: int(p.name))
    except OSError:
        return []


def live_dir() -> Path | None:
    """The newest finished live copy, or None."""
    global _live
    if _live is False:
        done = [p for p in _numbered() if (p / "base.json").exists() and (p / "live").is_dir()]
        _live = done[-1] / "live" if done else None
    return _live


def base() -> dict[str, int]:
    d = live_dir()
    if d is None:
        return {}
    return json.loads((d.parent / "base.json").read_text())["base"]


def _write_json(path: Path, obj) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name + ".", suffix=".tmp")
    with os.fdopen(fd, "w") as f:
        json.dump(obj, f, indent=2)
    os.replace(tmp, path)


def jump_counters(conn, gap: int = NUMBER_GAP) -> None:
    """Move every in-scope AUTOINCREMENT counter `gap` above the highest number its table has used."""
    stem = Path(conn.execute("PRAGMA database_list").fetchone()[2]).stem
    for tbl in changes.IN_SCOPE.get(stem, ()):
        sql = conn.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", (tbl,)).fetchone()
        if not sql or "AUTOINCREMENT" not in sql[0].upper():
            continue
        hi = conn.execute(f'SELECT max(rowid) FROM "{tbl}"').fetchone()[0] or 0
        seq = conn.execute("SELECT seq FROM sqlite_sequence WHERE name = ?", (tbl,)).fetchone()
        top = max(hi, seq[0] if seq else 0) + gap
        if seq:
            conn.execute("UPDATE sqlite_sequence SET seq = ? WHERE name = ?", (top, tbl))
        else:
            conn.execute("INSERT INTO sqlite_sequence(name, seq) VALUES(?, ?)", (tbl, top))


BLOCK = "hub_block_"


def fence_copy(conn) -> None:
    """Refuse, in a live copy only, any write to a table that is not saved offline.

    A waiting save that touched such a table would be kept on this machine and never sent, so it
    fails loudly instead (the route answers 500 and nothing is saved). Deletes go through, so a
    cascade or the schema's own delete triggers work; the holder's merge takes the same rows.
    """
    stem = Path(conn.execute("PRAGMA database_list").fetchone()[2]).stem
    keep = set(changes.IN_SCOPE.get(stem, ())) | {"hub_changes", "hub_after"}
    tables = [r[0] for r in conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")]
    for tbl in tables:
        if tbl in keep:
            continue
        for op in ("INSERT", "UPDATE"):
            conn.execute(f'CREATE TRIGGER IF NOT EXISTS "{BLOCK}{tbl}_{op.lower()}" BEFORE {op} ON "{tbl}" '
                         f"BEGIN SELECT RAISE(ABORT, '{tbl} is not saved offline'); END")


def unfence(conn) -> None:
    for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE ?",
                                (BLOCK + "%",)).fetchall():
        conn.execute(f'DROP TRIGGER "{name}"')


def _prep(path: Path) -> int:
    """Make a fresh copy file ready for saves: change triggers (a pulled file may lack them),
    counters moved up, other tables fenced. Returns its rev."""
    changes.install(path)
    c = sqlite3.connect(path)
    try:
        with c:
            jump_counters(c)
            fence_copy(c)
        return changes.max_rev(c)
    finally:
        c.close()


def _forget(folder: Path) -> None:
    for s in STEMS:
        sqlite_helpers.forget(str(folder / "live" / f"{s}.db"))
    shutil.rmtree(folder, ignore_errors=True)


def _drop() -> None:
    """Remove every copy folder: pages read the real files again."""
    global _live, blocked
    with save_lock:
        for p in _numbered():
            _forget(p)
        _live, blocked = None, None


def _made() -> str | None:
    d = live_dir()
    try:
        return json.loads((d.parent / "base.json").read_text()).get("made") if d else None
    except (OSError, ValueError):
        return None


def _set_base(stem: str, rev: int) -> None:
    p = live_dir().parent / "base.json"
    j = json.loads(p.read_text())
    j["base"][stem] = rev
    _write_json(p, j)


def ensure_copy() -> Path:
    """The live copy, made from the real files if there is none yet."""
    global _live
    with save_lock:
        d = live_dir()
        if d is not None:
            return d
        n = int(_numbered()[-1].name) + 1 if _numbered() else 1
        folder = _root() / str(n)
        (folder / "live").mkdir(parents=True)
        revs = {}
        for s in STEMS:
            src = sqlite3.connect(f"file:{_data() / (s + '.db')}?mode=ro", uri=True)
            dst = sqlite3.connect(folder / "live" / f"{s}.db")
            try:
                src.backup(dst)
            finally:
                src.close()
                dst.close()
            revs[s] = _prep(folder / "live" / f"{s}.db")
        _write_json(folder / "base.json", {"base": revs, "made": datetime.now(timezone.utc).isoformat()})
        _live = folder / "live"
        return _live


def waiting_count() -> int:
    """How many changes in the live copy have not reached the holder."""
    d = live_dir()
    if d is None:
        return 0
    b, n = base(), 0
    for s in STEMS:
        c = sqlite3.connect(f"file:{d / (s + '.db')}?mode=ro", uri=True)
        try:
            n += c.execute("SELECT count(*) FROM hub_changes WHERE rev > ? AND substr(tbl, 1, 1) <> '_'",
                           (b.get(s, 0),)).fetchone()[0]
        except sqlite3.OperationalError:
            pass
        finally:
            c.close()
    return n


def _g():
    try:
        from flask import g, has_request_context
    except ImportError:
        return None
    return g if has_request_context() else None


def _copy_for_pages() -> Path | None:
    # the holder always reads its real files, even while a failing settle leaves a copy behind
    return None if wheel.holds(VAULT) else live_dir()


def _chosen() -> Path | None:
    g = _g()
    if g is None:
        return _copy_for_pages()
    if "offline_live" not in g:
        g.offline_live = _copy_for_pages()
    return g.offline_live


class Refused(Exception):
    """A save for lists, trips or tasks that cannot be kept on this machine right now; the message says why."""


def allow_writes() -> Path:
    """For the save guard: this request writes into the live copy (made now if missing)."""
    if blocked:
        raise Refused(blocked)
    live = ensure_copy()
    g = _g()
    if g is not None:
        g.offline_live = live
        g.offline_write = True
    return live


def _resolve(path):
    p = Path(path)
    if blocked or p.name not in NAMES or os.path.abspath(p.parent) != os.path.abspath(_data()):
        return path
    live = _chosen()
    return path if live is None else live / p.name


def writing() -> bool:
    """True inside a request the save guard let write into the live copy: a save that waits.

    Calendar pushes, the planner note, wiki marks and the "Leave home base" rows are skipped for
    such a save; the holder runs them after the merge (spec point 6).
    """
    g = _g()
    return bool(g is not None and g.get("offline_write"))


def _read_only(_key) -> bool:
    return not writing()


def activate() -> None:
    sqlite_helpers.set_resolver(_resolve, _read_only)


# ---- the holder's work after a merge (spec points 6 and 9) ----

NOUN = {"checklists": "list", "checklist_items": "list item", "trips": "trip", "housing": "stay",
        "flights": "flight", "transportation": "ride", "expenses": "expense", "activities": "activity",
        "activity_opinions": "activity rating", "members": "crew member", "tasks": "task"}


def _bell(key, title, body):
    """Patchable: one bell row per hub_after entry; the key makes a retry update, never double."""
    from notify import db as notify_db
    notify_db.post("wheel", title, body, key=key)


def _push_trip(*a, **k):
    from trips.api_trips import push_trip_effects
    push_trip_effects(*a, strict=True, **k)   # a failure raises, so the entry stays for the next turn


def _push_activity(*a, **k):
    from trips.api_items import push_activity_effects
    push_activity_effects(*a, strict=True, **k)


def _departures(trip_id):
    from trips import db as trips_db
    try:   # best-effort, as the routes' _seed_departures: never blocks the calendar push after it
        trips_db.ensure_departures(trip_id)
    except Exception:
        log.exception("ensure_departures failed for trip %s", trip_id)


def _task_effects(task_key, kind, payload):
    import tasks
    tasks.apply_effects(task_key, kind, payload, strict=True)


def _text(v) -> str:
    if isinstance(v, dict):
        v = v.get("name") or v.get("text") or v.get("title") or json.dumps(v, default=str)
    return "(empty)" if v in (None, "") else str(v)


def _bell_text(kind, p) -> tuple[str, str]:
    what = NOUN.get(p.get("tbl"), (p.get("tbl") or "row").replace("_", " "))
    if kind == "replaced":
        who = lambda h: wheel.label(h) if h else wheel.label(wheel.machine_name())  # noqa: E731
        return (f"Two edits to one {what}: the later one was kept",
                f"{p.get('field')}: kept \"{_text(p.get('kept'))}\" from {who(p.get('kept_by'))}, "
                f"dropped \"{_text(p.get('dropped'))}\" from {who(p.get('dropped_by'))}.")
    return (f"A change from {wheel.label(p.get('sender'))} was not saved",
            f"{what} {p.get('pk')}, {p.get('field')} \"{_text(p.get('value'))}\": {p.get('why')}.")


def _effect(conn, tbl, pk, p) -> None:
    """The work outside the file for one merged row, on the row as it stands now."""
    now = changes._fetch(conn, tbl, pk, {})
    row = now or p.get("row") or {}
    fields, op = set(p.get("fields") or ()), "delete" if now is None else p.get("op")
    if tbl == "tasks":
        if not row.get("task_key"):
            return
        if op == "delete" or op == "add":
            kind = op
        elif "status" in fields:
            kind = "complete" if row.get("status") == "done" else "reopen"
        else:
            kind = "update"
        _task_effects(row["task_key"], kind, row)
    elif tbl == "trips":
        if op == "delete":
            if (p.get("row") or {}).get("cal_event_id"):
                _push_trip(int(pk), deleted_event_id=p["row"]["cal_event_id"])
        else:
            _push_trip(int(pk), create=op == "add")
    elif tbl == "activities" and row.get("trip_id"):
        if op == "delete":
            if (p.get("row") or {}).get("cal_event_id"):
                _push_activity(row["trip_id"], int(pk), deleted_event_id=p["row"]["cal_event_id"])
            return
        _departures(row["trip_id"])
        if op != "add":   # as the routes do: a new activity gets its departure rows, an edit its event too
            _push_activity(row["trip_id"], int(pk))


def run_after(conn) -> int:
    """Do this file's waiting hub_after entries, oldest first: an 'effect' runs the calendar, wiki,
    planner and departure work; a 'replaced' or 'refused' becomes one bell row. An entry that fails
    stays for the next turn and never stops the others. Returns how many were done."""
    stem = Path(conn.execute("PRAGMA database_list").fetchone()[2]).stem
    done = 0
    for id_, kind, tbl, pk, payload in conn.execute(
            "SELECT id, kind, tbl, pk, payload FROM hub_after WHERE done_at IS NULL ORDER BY id").fetchall():
        try:
            p = json.loads(payload or "{}")
            if kind == "effect":
                r0 = changes.max_rev(conn)
                _effect(conn, tbl, pk, p)
                if p.get("by"):   # the event id the push wrote is the sender's change, so it never blocks its later delete
                    # ponytail: a PC edit to a trip in the same seconds as the push is credited to the sender too;
                    # mark only the push's own fields if that ever refuses a delete it should not
                    conn.execute("UPDATE hub_changes SET by = ? WHERE rev > ? AND by IS NULL "
                                 "AND tbl IN ('trips', 'activities')", (p["by"], r0))
            else:
                _bell(f"offline-saves:{stem}:{id_}", *_bell_text(kind, {**p, "tbl": tbl, "pk": pk}))
        except Exception:
            log.exception("offline after-work %s %s failed; retried next turn", stem, id_)
            continue
        conn.execute("UPDATE hub_after SET done_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?", (id_,))
        conn.commit()
        done += 1
    return done


_after_wake = threading.Event()
_after_thread = None
AFTER_EVERY = 30  # seconds between turns; tests patch it


def _after_turn() -> None:
    if not wheel.holds(VAULT):
        return
    settle_if_holding()
    for s in STEMS:
        p = _data() / f"{s}.db"
        if not p.exists():
            continue
        c = sqlite3.connect(str(p), timeout=30)
        try:
            run_after(c)
        except sqlite3.Error:
            log.exception("offline after-work on %s failed", s)
        finally:
            c.close()


def _ticker(name, fn, wake, every) -> threading.Thread:
    def loop():
        while True:
            wake.wait(every())
            wake.clear()
            try:
                fn()
            except Exception:
                log.exception("%s turn failed", name)
    t = threading.Thread(target=loop, daemon=True, name=name)
    t.start()
    return t


def kick_after() -> None:
    """Run the holder's after-work now (after a merge) and every AFTER_EVERY seconds from then on;
    the first call, at Hub start, starts the thread."""
    global _after_thread
    _after_wake.set()
    if _after_thread is None:
        _after_thread = _ticker("offline-after", _after_turn, _after_wake, lambda: AFTER_EVERY)


# ---- sending, on the machine without the wheel (spec points 7, 10 sender side, 11) ----

SEND_EVERY = 30     # seconds between turns while a live copy exists; tests patch it
SEND_TIMEOUT = 20
WHERE = {"checklists": "Lists", "trips": "Trips", "tasks": "Tasks"}
REASONS = {404: "The other machine's Hub does not take these saves yet (it answered 404).",
           401: "The other machine asked for a sign-in (it answered 401).",
           409: "The other machine does not hold the wheel right now."}
_send_lock = threading.Lock()
_send_wake = threading.Event()
_send_thread = None


def _status() -> dict:
    try:
        return json.loads((_root() / "status.json").read_text())
    except (OSError, ValueError):
        return {}


def _set_status(**kw) -> None:
    _root().mkdir(parents=True, exist_ok=True)
    _write_json(_root() / "status.json", {**_status(), **kw})


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _post_changes(url, body, timeout) -> dict:
    """Patchable: POST the send, return the answer. Raises on any failure (HTTPError carries the code)."""
    req = urllib.request.Request(url, json.dumps(body, default=str).encode(), {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def _rev_of(path) -> int:
    c = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        return changes.max_rev(c)
    finally:
        c.close()


def send_once() -> dict | None:
    """One send of everything waiting to the machine with the wheel; on an answer, swap in the
    fresh copies (point 10). None when nothing was sent or the send failed (status.json says why)."""
    if not _send_lock.acquire(blocking=False):
        return None   # one send at a time
    try:
        live = live_dir()
        holder = wheel.current_holder(VAULT)
        if live is None or holder is None or holder == wheel.machine_name():
            return None
        url = wheel.peers().get(holder, {}).get("url")
        if not url:
            _set_status(reason="This machine has no address for the machine with the wheel.")
            return None
        b, files, start = base(), {}, {}
        with save_lock:
            for s in STEMS:
                c = sqlite3.connect(live / f"{s}.db", isolation_level=None)
                try:
                    rows = changes.since(c, b.get(s, 0))
                    if any(r["field"] == "+" for r in rows):
                        jump_counters(c)   # point 5: the holder's next number never meets ours
                    start[s] = changes.max_rev(c)
                finally:
                    c.close()
                files[s] = {"base": b.get(s, 0), "rows": rows}   # every base: the answer brings any file changed there
            if not any(f["rows"] for f in files.values()):
                if all(_rev_of(_data() / f"{s}.db") >= b.get(s, 0) for s in STEMS):
                    _drop()   # the pull caught up with the copy: pages read the real files again
                return None
            sent = len(waiting())   # for the settled card's "n of m went in as you made them"
            n = max(int(time.time() * 1000), int(_status().get("send_no") or 0) + 1)
            _set_status(send_no=n)
        # milliseconds: the holder's clock shift is now minus this, so whole seconds would put the sender up to 1 s ahead
        clock = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
        body = {"sender": wheel.machine_name(), "send_no": n, "clock": clock, "files": files, "copy": _made()}
        try:
            ans = _post_changes(url.rstrip("/") + "/wheel/peer/changes", body, SEND_TIMEOUT)
        except urllib.error.HTTPError as e:
            _set_status(reason=REASONS.get(e.code, f"The other machine refused the send ({e.code})."))
            return None
        except Exception:
            _set_status(reason=UNREACHABLE)
            return None
        _set_status(last_reached=_now(), reason=None)
        stale = [r["last"] for r in (ans.get("results") or {}).values() if r.get("stale") and "last" in r]
        if stale:   # the holder had a later number (status.json lost): nothing went in, resend past it
            _set_status(send_no=max(stale))
            return None
        if _swap(live, start, ans, sent):
            _set_status(last_sent=_now())
        return ans
    finally:
        _send_lock.release()


def _swap(live: Path, start: dict, ans: dict, sent: int = 0) -> bool:
    """Under the save lock, and only if nothing was saved here since the send began: the answer's
    copies (and this copy's other files) become folder <n+1>. The folder before the old one goes."""
    global _live, blocked
    copies = ans.get("files") or {}
    with save_lock:
        if any(_rev_of(live / f"{s}.db") != start.get(s) for s in STEMS):
            return False   # a save landed meanwhile: throw the answer away, the next turn resends
        if blocked:   # the copy has the old layout and nothing waits now: the real files take over
            _note_settled(ans.get("results") or {}, live, sent)
            _drop()
            return True
        old = live.parent
        new = _root() / str(int(old.name) + 1)
        shutil.rmtree(new, ignore_errors=True)
        (new / "live").mkdir(parents=True)
        b, revs = base(), {}
        for s in STEMS:
            dst = new / "live" / f"{s}.db"
            if copies.get(s):
                dst.write_bytes(base64.b64decode(copies[s]))
            else:
                src, d = sqlite3.connect(live / f"{s}.db"), sqlite3.connect(dst)
                try:
                    src.backup(d)
                finally:
                    src.close()
                    d.close()
            rev = _prep(dst)
            revs[s] = rev if copies.get(s) else b.get(s, 0)
        _write_json(new / "base.json", {"base": revs, "made": datetime.now(timezone.utc).isoformat()})
        _note_settled(ans.get("results") or {}, live, sent)
        _live, blocked = new / "live", None
        for s in STEMS:   # open requests finish on the old folder; its keep-alive handles go now
            sqlite_helpers._unpin(str(live / f"{s}.db"))
        for p in _numbered():
            if int(p.name) < int(old.name):
                _forget(p)
        return True


UNREACHABLE = "The other machine is not reachable."
SETTLED_FOR = timedelta(hours=24)   # how long a replaced or refused change stays on the Wheel tab
SKIP = {"updated", "updated_at", "created", "created_at", "completed_date", "sort_order", "position", "ticked_at"}
LABELS = ("text", "name", "title", "description")
TICKS = {"crew_packing_tick": ("trips", "crew_packing_item"), "packing_ticks": ("checklists", "checklist_items")}
ICON = {"checklists": "list", "trips": "trip", "tasks": "task"}


def _a(noun: str) -> str:
    return ("an " if noun[:1] in "aeiou" else "a ") + noun


def _label(row) -> str | None:
    for c in LABELS:
        if row and row.get(c) not in (None, ""):
            return str(row[c])
    return None


class _Rows:
    """Row lookups for the plain-words lists: the live copy, then the real file (the pulled base,
    where a deleted row's name and a renamed row's old name still are)."""

    def __init__(self, live: Path | None):
        self.conns, self.lays = {}, {}
        for s in STEMS:
            for side, p in (("live", live / f"{s}.db" if live else None), ("real", _data() / f"{s}.db")):
                if p is not None and p.exists():
                    self.conns[(s, side)] = sqlite3.connect(f"file:{p}?mode=ro", uri=True)

    def get(self, s, tbl, pk, side=None):
        if pk is None:
            return None
        for sd in (side,) if side else ("live", "real"):
            c = self.conns.get((s, sd))
            try:
                r = c and changes._fetch(c, tbl, str(pk), self.lays.setdefault((s, sd), {}))
            except (sqlite3.Error, ValueError):
                r = None
            if r:
                return r
        return None

    def key(self, s, tbl, pk) -> dict:
        """A gone row's key columns, so a deleted tick still names its trip and item."""
        c = self.conns.get((s, "live")) or self.conns.get((s, "real"))
        pks = changes._layout(c, tbl)[1] if c else []
        try:
            vals = [pk] if len(pks) == 1 else json.loads(pk)
        except ValueError:
            return {}
        return dict(zip(pks, vals))

    def close(self):
        for c in self.conns.values():
            c.close()


def _where(rows: _Rows, s, tbl, row) -> str:
    if s == "tasks":
        return "Tasks"
    if s == "checklists":
        hit = rows.get(s, "checklists", row.get("checklist_id")) if tbl == "checklist_items" and row else None
        return _label(hit) or "Lists"
    if row and row.get("trip_id") is not None:
        return _label(rows.get(s, "trips", row["trip_id"])) or "Trips"
    if tbl == "crew_packing_item" and row:
        return _label(rows.get(s, "crew_packing_list", row.get("list_id"))) or "Trips"
    return "Trips"


def _money(v) -> str:
    return f"${v:,.2f}".removesuffix(".00")


def _phrase(rows: _Rows, s, r) -> tuple[str, dict]:
    """One waiting change in his words ("Ticked Q-tips"), and the row it is about."""
    tbl, pk, f, v = r["tbl"], r["pk"], r["field"], r.get("value")
    noun = NOUN.get(tbl, tbl.replace("_", " "))
    row = (rows.get(s, tbl, pk, "real") if f == "-" else rows.get(s, tbl, pk)) or rows.key(s, tbl, pk)
    if tbl in TICKS:
        stem, items = TICKS[tbl]
        return ("Unticked " if f == "-" else "Ticked ") + (_label(rows.get(stem, items, row.get("item_id"))) or "an item"), row
    name = _label(row)
    if f == "+":
        if tbl == "expenses":
            amt = row.get("amount")
            return "Added an expense" + (f", {name}" if name else "") + (f", {_money(amt)}" if isinstance(amt, (int, float)) and amt else ""), row
        if tbl in ("checklists", "trips") and name:
            return f"Added {noun} {name}", row
        return f"Added {name}" if name else f"Added {_a(noun)}", row
    if f == "-":
        return f"Removed {name}" if name else f"Removed {_a(noun)}", row
    name = name or _a(noun)
    if f == "checked":
        return ("Ticked " if v else "Unticked ") + name, row
    if tbl == "tasks" and f == "status":
        return ("Finished " if v == "done" else "Reopened ") + name, row
    if f in LABELS and row and f == next((c for c in LABELS if c in row), None):
        old = (rows.get(s, tbl, pk, "real") or {}).get(f)
        return f"Renamed {old} to {_text(v)}" if old and old != v else f"Renamed to {_text(v)}", row
    return f"Changed {f.replace('_', ' ')} on {name}", row


def _note_settled(results: dict, live: Path | None = None, sent: int = 0) -> None:
    """Replaced and refused changes from one answer, in plain words for the Wheel tab's settled card."""
    holder = wheel.label(wheel.current_holder(VAULT)) or "the other machine"
    rows, got = _Rows(live), []
    try:
        for s, r in results.items():
            for kind in ("replaced", "refused"):
                for i in r.get(kind) or []:
                    tbl, f = i.get("tbl"), i.get("field")
                    noun = str(NOUN.get(tbl) or str(tbl).replace("_", " "))
                    row = rows.get(s, tbl, i.get("pk"), "real") or rows.get(s, tbl, i.get("pk")) or rows.key(s, tbl, i.get("pk"))
                    verb = ("renamed" if f in LABELS else "ticked" if f == "checked" or tbl in TICKS
                            else "added" if f == "+" else "removed" if f == "-" else "changed")
                    e = {**i, "kind": kind, "icon": ICON.get(s, "list"), "where": _where(rows, s, tbl, row), "at": _now(),
                         "machine": holder, "what": noun}
                    name = _label(row) or _a(noun)
                    if kind == "replaced":
                        e["title"] = f"{name} was {verb} on both" if verb != "changed" else f"{name}'s {str(f).replace('_', ' ')} was changed on both"
                        e["kept_label"] = wheel.label(i["kept_by"]) if i.get("kept_by") else holder
                        e["dropped_label"] = wheel.label(i["dropped_by"]) if i.get("dropped_by") else holder
                    else:
                        e["title"] = f"{name} could not be {verb}"
                        why = str(i.get("why") or "").replace("the machine with the wheel", f"the {holder}")
                        e["reason"] = why[:1].upper() + why[1:]
                    got.append(e)
    finally:
        rows.close()
    kw = {"batch": {"sent": sent, "off": len(got), "at": _now()}}
    if got:
        kw["settled"] = (_status().get("settled") or []) + got
    _set_status(**kw)


def waiting() -> list[dict]:
    """What waits, one entry per change, in plain words: {kind, icon, what, where, at}."""
    d = live_dir()
    if d is None:
        return []
    b, out, rows = base(), [], _Rows(d)
    try:
        for s in STEMS:
            c = sqlite3.connect(f"file:{d / (s + '.db')}?mode=ro", uri=True)
            try:
                ch = changes.since(c, b.get(s, 0))
            finally:
                c.close()
            added = {(r["tbl"], r["pk"]) for r in ch if r["field"] == "+"}
            for r in ch:
                f = r["field"]
                if f in SKIP or ((r["tbl"], r["pk"]) in added and f not in ("+", "checked", "status")):
                    continue   # a new row's own fields are part of "Added"
                what, row = _phrase(rows, s, r)
                out.append({"kind": {"+": "added", "-": "deleted"}.get(f, "changed"), "icon": ICON[s],
                            "what": what, "where": _where(rows, s, r["tbl"], row), "at": r["at"]})
    finally:
        rows.close()
    return sorted(out, key=lambda e: e["at"])


def _recent(e) -> bool:
    try:
        return datetime.now(timezone.utc) - datetime.fromisoformat(e["at"].replace("Z", "+00:00")) < SETTLED_FOR
    except (KeyError, TypeError, ValueError):
        return False


def state() -> dict:
    s = _status()
    holder = wheel.current_holder(VAULT)
    w = waiting()
    return {"waiting": w, "count": len(w), "settled": [e for e in s.get("settled") or [] if _recent(e)],
            "batch": s.get("batch"), "last_sent": s.get("last_sent"), "last_reached": s.get("last_reached"),
            "holder_label": wheel.label(holder) if holder else None,
            "unreachable": s.get("reason") == UNREACHABLE, "reason": blocked or s.get("reason")}


def _cols(path) -> dict:
    c = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        return {t: changes._layout(c, t)[0] for t in changes.IN_SCOPE[Path(path).stem]}
    finally:
        c.close()


def startup() -> None:
    """Hub start on the machine without the wheel (point 11). Nothing waiting: drop the live copy
    when the pulled files are newer or laid out differently. Changes waiting and a layout changed:
    pages read the pulled files and saves for the three are refused until a send succeeds."""
    global blocked
    try:
        _startup()
    except Exception:
        log.exception("offline copy unreadable at start")
        blocked = ("The saves waiting on this machine could not be read. Lists, trips and tasks show the "
                   "other machine's last copy and cannot be saved here; the waiting files are kept.")


def _startup() -> None:
    global blocked
    live = live_dir()
    if live is None:
        return
    b = base()
    changed = any(_cols(_data() / f"{s}.db") != _cols(live / f"{s}.db") for s in STEMS)
    if waiting_count() == 0:
        if changed or any(_rev_of(_data() / f"{s}.db") > b.get(s, 0) for s in STEMS):
            _drop()
        return
    if changed:
        blocked = ("A database layout changed with an update while saves were waiting. They are sent first; "
                   "until then lists, trips and tasks show the other machine's last copy and cannot be saved here.")


def kick_send() -> None:
    """Send now (after a save, at Hub start) and every SEND_EVERY seconds while a live copy exists."""
    global _send_thread
    _send_wake.set()
    if _send_thread is None:
        _send_thread = _ticker("offline-send", send_once, _send_wake, lambda: SEND_EVERY)


# ---- taking the wheel with changes waiting (spec point 12) ----

def settle() -> None:
    """This machine holds the wheel while a live copy exists: per file, the waiting changes go
    through the merge into the real file, never a copy over it (the real file keeps tables nobody
    records, and each merged row gets its after-work). Each file's base moves up as it commits, so a
    retry after a failure never merges a file twice. Rows the copy had from the other machine but
    the real file lacks come back through /merge when that machine is up."""
    with save_lock:
        live = live_dir()
        if live is None:
            return
        me = wheel.machine_name()
        for s in STEMS:
            b = base().get(s, 0)
            c = sqlite3.connect(f"file:{live / (s + '.db')}?mode=ro", uri=True)
            try:
                rows, top = changes.since(c, b), changes.max_rev(c)
            finally:
                c.close()
            if rows:
                dst = sqlite3.connect(_data() / f"{s}.db", isolation_level=None, timeout=30)
                try:
                    changes.merge(dst, me, {"base": b, "rows": rows}, 0.0, None,
                                  _data() / "checklists.db" if s == "trips" else None)
                finally:
                    dst.close()
                _set_base(s, top)
        _drop()
    kick_after()


def settle_if_holding() -> None:
    """Before each request and on each after-work turn: settle when this machine has taken the wheel
    with a live copy still here. Costs nothing while there is no copy."""
    if live_dir() is not None and wheel.holds(VAULT):
        settle()
