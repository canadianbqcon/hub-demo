"""Waiting answers: every check runs at the click, the finished answer waits 5 s behind Undo, then it
is written in one step (spec docs/specs/2026-12-07-workbench-drawer-design.md section 6, amendment h).

- Each write route registers `check(body) -> answer` (every check it makes, nothing written; the answer
  carries `kind` and `targets`) and its kind's `apply(answer, conn)` (the write). The direct route is
  `direct(url, body)`: apply(check(body)).
- push: check, then one transaction reserves the answer's targets (`pending_target`) and inserts the row
  (`pending`). A target another waiting answer holds is refused at the click; a second card delete on a
  set whose delete is waiting joins it (letters added, 5 s restarts). A push whose id exists, or whose
  id joined a delete (`joined_ids` in its answer), answers that row, so a retry after a lost answer never
  makes a second. The 5 s start when the row is written: the clock is read after the check, under the lock.
- undo: only while waiting and before `until`; frees its targets. No cascade.
- The runner (one per serving process) writes each due row of this host: under BEGIN IMMEDIATE it
  re-reads the row as still waiting and still due (a join resets `until`; Undo reads its clock inside
  its own lock, so none lands after this), runs apply (which re-runs the store's own checks, so
  anything changed in the 5 s is refused with the store's reason), settles the row and frees its
  targets, then commits. A mark answer writes files under the marks session lock and its own ledger
  connection, so it claims the row in a short transaction first, applies, then settles in a second
  step, waiting out a busy database rather than applying twice.
- Another host's rows (a vault copied between machines) are never applied, written or listed.
- Every change bumps pending_gen.seq in its own transaction; a listing reads seq with its rows.

Tables: db/migrations/workbench/006_pending.sql.
"""

from __future__ import annotations

import json
import re
import socket
import sqlite3
import threading
import time

import store

HOLD_MS = 5000
RECENT_MS = 120_000           # listing keeps settled rows this long, so every page sees the outcome
PRUNE_MS = 86_400_000         # settled rows older than a day go at start
HOST = socket.gethostname()

ROUTES: dict = {}             # url -> check(body) -> answer
APPLY: dict = {}              # answer kind -> (apply(answer, conn), own_txn)


class Refused(Exception):
    """A check or an apply said no: the status and reason go back to the click, or onto the toast."""

    def __init__(self, status: int, error: str):
        super().__init__(error)
        self.status, self.error = status, error


def register(url: str, check, applies: dict) -> None:
    """applies: kind -> apply, or kind -> (apply, own_txn) for a write that opens its own connection."""
    ROUTES[url] = check
    for kind, fn in applies.items():
        APPLY[kind] = fn if isinstance(fn, tuple) else (fn, False)


def _now() -> int:
    return int(time.time() * 1000)


def _bump(c) -> None:
    c.execute("UPDATE pending_gen SET seq = seq + 1 WHERE one = 1")


def _gen(c) -> dict:
    r = c.execute("SELECT gen, seq FROM pending_gen WHERE one = 1").fetchone()
    return {"gen": r["gen"], "seq": r["seq"]}


def _row(r) -> dict:
    d = dict(r)
    d["answer"] = json.loads(d["answer"])
    d["meta"] = json.loads(d["meta"]) if d["meta"] else None
    d["targets"] = d["answer"].get("targets", [])
    return d


def _get(c, op_id):
    r = c.execute("SELECT * FROM pending WHERE id = ? AND host = ?", (op_id, HOST)).fetchone()
    return _row(r) if r else None


def _pushed(c, op_id):
    """The row a push with this id made, or the delete it joined (run 33 R2: a retry answers it)."""
    r = _get(c, op_id)
    if r:
        return r
    r = c.execute("SELECT * FROM pending WHERE host = ? AND kind = 'delete' AND EXISTS "
                  "(SELECT 1 FROM json_each(answer, '$.joined_ids') WHERE value = ?)", (HOST, op_id)).fetchone()
    return _row(r) if r else None


def _holder(c, targets):
    """This host's waiting row that reserves any of these targets, or None. Another host's reservation
    (a vault copied between machines) never blocks: push replaces it."""
    for t in targets:
        r = c.execute("SELECT p.* FROM pending_target t JOIN pending p ON p.id = t.op "
                      "WHERE t.target = ? AND p.host = ?", (t, HOST)).fetchone()
        if r:
            return _row(r)
    return None


def _refuse_held(holder) -> None:
    raise Refused(409, f"{holder['label']} is waiting, Undo it first")


def _settle(c, op_id, state, why, now) -> None:
    c.execute("UPDATE pending SET state = ?, why = ?, settled = ? WHERE id = ?", (state, why, now, op_id))
    c.execute("DELETE FROM pending_target WHERE op = ?", (op_id,))
    _bump(c)


def push(op_id, label, url, body, meta=None, db=None, now=None) -> dict:
    if not (isinstance(op_id, str) and re.fullmatch(r"[0-9a-f]{32}", op_id)):
        raise Refused(400, "id must be 32 hex characters")
    if not isinstance(label, str) or not label.strip():
        raise Refused(400, "label required")
    if url not in ROUTES:
        raise Refused(400, f"url must be one of {sorted(ROUTES)}")
    if not isinstance(body, dict):
        raise Refused(400, "body must be an object")
    if meta is not None and not isinstance(meta, dict):
        raise Refused(400, "meta must be an object")
    with store._conn(db) as c:
        had = _pushed(c, op_id)
        if had:
            return dict(had, **_gen(c))
    ans = ROUTES[url](body)   # no lock held: a check may take the write lock itself (store.dry_run)
    with store._conn(db) as c:
        c.execute("BEGIN IMMEDIATE")
        now = _now() if now is None else now   # after the check and the lock: the 5 s start at the write (run 33 R1)
        had = _pushed(c, op_id)
        if had:
            return dict(had, **_gen(c))
        holder = _holder(c, ans["targets"])
        if holder and holder["kind"] == ans["kind"] == "delete":
            return _join(c, holder, ans, now, op_id)
        if holder:
            _refuse_held(holder)
        c.execute("INSERT INTO pending (id, kind, label, url, answer, meta, host, until, created) "
                  "VALUES (?,?,?,?,?,?,?,?,?)",
                  (op_id, ans["kind"], label.strip(), url, json.dumps(ans),
                   json.dumps(meta) if meta is not None else None, HOST, now + HOLD_MS, now))
        c.executemany("INSERT OR REPLACE INTO pending_target (target, op) VALUES (?, ?)", [(t, op_id) for t in ans["targets"]])
        _bump(c)
        row = _get(c, op_id)
        assert row is not None  # just inserted
        return dict(row, **_gen(c))


def _join(c, holder, ans, now, op_id) -> dict:
    """A second delete on a set whose delete waits: one answer, letters added, 5 s restarts, under the
    caller's write lock with the row still waiting. The delete check only reads (files and the db, on
    its own connection, never taking the write lock), so it is safe to run again here. The joining
    push's id is kept in the answer (`joined_ids`), so its retry answers this row."""
    old = holder["answer"]
    letters, titles = list(old["letters"]), list(old["titles"] or [])
    for L, t in zip(ans["letters"], ans["titles"] or [None] * len(ans["letters"]), strict=False):
        if L not in letters:
            letters.append(L)
            titles.append(t)
    proof = old["titles"] is not None and ans["titles"] is not None
    merged = ROUTES[holder["url"]]({"set": old["set"], "letters": letters, "sha256": old["before"],
                                    "titles": titles if proof else None})
    merged["joined_ids"] = old.get("joined_ids", []) + [op_id]
    c.execute("UPDATE pending SET answer = ?, until = ? WHERE id = ? AND state = 'waiting'",
              (json.dumps(merged), now + HOLD_MS, holder["id"]))
    _bump(c)
    row = _get(c, holder["id"])
    assert row is not None  # the holder row is still waiting under this lock
    return dict(row, joined=True, **_gen(c))


def undo(op_id, db=None, now=None) -> str | None:
    """None when undone; else why not."""
    with store._conn(db) as c:
        c.execute("BEGIN IMMEDIATE")
        now = _now() if now is None else now   # inside the lock: a runner's claim committed first is seen
        if c.execute("UPDATE pending SET state = 'undone', settled = ? WHERE id = ? AND host = ? "
                     "AND state = 'waiting' AND until > ?", (now, str(op_id), HOST, now)).rowcount:
            c.execute("DELETE FROM pending_target WHERE op = ?", (str(op_id),))
            _bump(c)
            return None
        r = _get(c, str(op_id))
    if not r:
        return "no such answer"
    return "already sending" if r["state"] == "waiting" else f"already {r['state']}"


def listing(db=None, now=None, ids=()) -> dict:
    """Waiting rows, rows settled in the last RECENT_MS, and any named in ids however old; seq read in
    the same transaction as the rows."""
    now = _now() if now is None else now
    ids = [i for i in ids if isinstance(i, str)][:200]
    with store._conn(db) as c:
        c.execute("BEGIN")
        rows = c.execute("SELECT * FROM pending WHERE host = ? AND (state = 'waiting' OR settled >= ? "  # noqa: S608  # only ? placeholders are interpolated, values bound
                         f"OR id IN ({','.join('?' * len(ids))})) ORDER BY created, rowid",
                         (HOST, now - RECENT_MS, *ids)).fetchall()
        return {"now": now, **_gen(c), "holds": [_row(r) for r in rows]}


def direct(url, body, db=None):
    """A click with no Undo window: apply(check(body)), refused when a waiting answer holds its item."""
    if url not in ROUTES:
        raise Refused(400, f"url must be one of {sorted(ROUTES)}")
    ans = ROUTES[url](body)
    fn, own = APPLY[ans["kind"]]
    if own:
        with store._conn(db) as c:
            if h := _holder(c, ans["targets"]):
                _refuse_held(h)
        return fn(ans, None)   # ponytail: a push landing between this read and the write is not seen
    with store._conn(db) as c:
        c.execute("BEGIN IMMEDIATE")
        if h := _holder(c, ans["targets"]):
            _refuse_held(h)
        return fn(ans, c)


def _busy(exc) -> bool:
    return isinstance(exc, sqlite3.OperationalError) and ("locked" in str(exc) or "busy" in str(exc))


def _claim(c, op_id, now):
    """Under the caller's write lock: the row's answer when it is still waiting and still due, else None.
    The answer is read here, never from the unlocked SELECT: a join may have changed it (run 33 R3)."""
    r = c.execute("SELECT answer FROM pending WHERE id = ? AND state = 'waiting' AND until <= ?",
                  (op_id, now)).fetchone()
    return json.loads(r["answer"]) if r else None


def _promote(r, db, now):
    """Write one due row. True when settled; None when an Undo or a join got it first; False when the
    database was busy: the row stays waiting for the next tick."""
    fn, own = APPLY[r["kind"]]
    if own:
        try:
            with store._conn(db) as c:
                c.execute("BEGIN IMMEDIATE")
                ans = _claim(c, r["id"], now)
                if ans is None:
                    return None
        except sqlite3.OperationalError as e:
            if _busy(e):
                return False
            raise
        try:
            fn(ans, None)
            state, why = "sent", None
        except Refused as e:
            state, why = "refused", e.error
        except Exception as e:  # noqa: BLE001 -- a bad row is refused, never ends the runner
            if _busy(e):
                return False
            state, why = "refused", f"the Hub hit an error writing it ({e})"
        # ponytail: the write is done, so a busy settle waits here (the runner thread blocks) instead of
        # leaving the row due; a crash between the write and the settle still applies it again on restart
        while True:
            try:
                with store._conn(db) as c:
                    c.execute("BEGIN IMMEDIATE")
                    _settle(c, r["id"], state, why, now)
                return True
            except sqlite3.OperationalError as e:
                if not _busy(e):
                    raise
                time.sleep(0.25)
    try:
        with store._conn(db) as c:
            c.execute("BEGIN IMMEDIATE")
            ans = _claim(c, r["id"], now)
            if ans is None:
                return None   # undone or joined before the lock was ours
            c.execute("SAVEPOINT answer")
            try:
                fn(ans, c)
                state, why = "sent", None
            except Refused as e:
                state, why = "refused", e.error
            except Exception as e:  # noqa: BLE001
                if _busy(e):
                    raise
                state, why = "refused", f"the Hub hit an error writing it ({e})"
            if state != "sent":
                c.execute("ROLLBACK TO answer")
            c.execute("RELEASE answer")
            _settle(c, r["id"], state, why, now)
    except sqlite3.OperationalError as e:
        if _busy(e):
            return False
        raise
    return True


def apply_due(db=None, now=None) -> int:
    """Write every due waiting row of this host, earliest `until` first. `now` is a number or a clock
    function. Stops at a busy database. Returns how many settled."""
    clock = now if callable(now) else (lambda: now) if now is not None else _now
    n = 0
    while True:
        t = clock()
        with store._conn(db) as c:
            r = c.execute("SELECT * FROM pending WHERE state = 'waiting' AND host = ? AND until <= ? "
                          "ORDER BY until, rowid LIMIT 1", (HOST, t)).fetchone()
        if not r:
            return n
        done = _promote(_row(r), db, t)
        if done is False:
            return n
        n += bool(done)


def recover(db=None, now=None) -> None:
    """At start: settled rows older than a day go. Due waiting rows apply on the runner's first tick;
    each apply's own checks decide what a crash left half done (a card delete reads its before and
    after hashes, a mark Close skips a ledger row it already wrote)."""
    now = _now() if now is None else now
    with store._conn(db) as c:
        c.execute("DELETE FROM pending WHERE host = ? AND state != 'waiting' AND settled < ?", (HOST, now - PRUNE_MS))


def start(app=None, tick: float = 0.25) -> threading.Thread:
    """The runner: serving process only (app.py main), never on import or in tests."""
    def loop():
        recovered, last = False, None
        while True:
            try:
                if not recovered:   # a db locked or missing at start retries, never ends the runner
                    recover()
                    recovered = True
                apply_due()
                last = None
            except Exception as exc:  # noqa: BLE001 -- a locked db or a bad row must not end the runner
                if str(exc) != last:   # once per distinct error, not 4 a second
                    print(f"workbench holds runner: {exc}")
                    last = str(exc)
            time.sleep(tick)

    t = threading.Thread(target=loop, daemon=True, name="workbench-holds")
    t.start()
    return t
