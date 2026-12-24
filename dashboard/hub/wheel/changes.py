"""The three offline-capable databases record their own changes (spec docs/specs/2026-12-16-mac-offline-saves-design.md, point 1).

Triggers on the in-scope tables write one `hub_changes` row per changed field, inside the
same transaction as the change: `(tbl, pk, field, rev, at, by)`. A new row is field `+`, a
deleted row field `-`, and a row carries only whichever of the two happened last, so tick,
untick, tick ends on one marker. `rev` counts up per file from the counter row
`('_rev', '', '')`; every field one row change touches gets the same number. Rows whose `tbl`
starts with `_` are bookkeeping, never changes.

The triggers are generated from each table's columns, so the holder's Hub calls
`install()` at every start and a table rebuilt by a migration gets them back.

Trigger bodies use a DELETE then a plain INSERT, never INSERT OR REPLACE: SQLite lets the
outer statement's conflict clause override one inside a trigger, so an outer
INSERT OR IGNORE would silently keep a stale row.
"""
import base64
import json
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

IN_SCOPE: dict[str, list[str]] = {
    "checklists": ["checklists", "checklist_items"],
    "trips": ["trips", "housing", "flights", "transportation", "expenses", "activities",
              "activity_opinions", "members", "crew_packing_list", "crew_packing_item",
              "crew_packing_tick", "crew_packing_seeded", "packing_optional_on", "reader_ticks",
              "packing_ticks"],  # host packing and grocery ticks (list and item ids are checklists.db's)
    "tasks": ["tasks"],
}

_TABLES = (
    "CREATE TABLE IF NOT EXISTS hub_changes(tbl TEXT NOT NULL, pk TEXT NOT NULL, field TEXT NOT NULL,"
    " rev INTEGER NOT NULL, at TEXT NOT NULL, by TEXT, PRIMARY KEY(tbl, pk, field)) WITHOUT ROWID",
    "CREATE INDEX IF NOT EXISTS hub_changes_rev ON hub_changes(rev)",
    "CREATE TABLE IF NOT EXISTS hub_after(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, tbl TEXT, pk TEXT,"
    " payload TEXT, created TEXT NOT NULL, done_at TEXT)",
    "INSERT OR IGNORE INTO hub_changes VALUES('_rev', '', '', 0, '', NULL)",
)
_NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"
_REV = "(SELECT rev FROM hub_changes WHERE tbl = '_rev' AND pk = '' AND field = '')"
_BUMP = "UPDATE hub_changes SET rev = rev + 1 WHERE tbl = '_rev' AND pk = '' AND field = '';"
PREFIX = "hub_chg_"
STAMPS = frozenset({"updated", "updated_at", "created", "created_at", "ticked_at", "completed_date"})
#   columns a route writes beside the user's own change: the later one is kept, and nothing is listed
EFFECTS = {   # which writes call for work outside the row, run by offline.run_after once merged
    "tasks": ("add", "edit", "delete"), "trips": ("add", "edit", "delete"), "activities": ("add", "edit", "delete"),
    "housing": ("add", "edit"), "checklists": ("delete",), "checklist_items": ("delete",)}


def _q(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _lit(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def _layout(conn, tbl) -> tuple[list[str], list[str]]:
    """(columns, primary key columns in key order); ([], []) for a table that is not there."""
    info = conn.execute(f"PRAGMA table_info({_q(tbl)})").fetchall()
    cols = [r[1] for r in info]
    pks = [r[1] for r in sorted((r for r in info if r[5]), key=lambda r: r[5])]
    return cols, pks


def _pk_expr(pks, side) -> str:
    if len(pks) == 1:
        return f"CAST({side}.{_q(pks[0])} AS TEXT)"
    return "json_array(" + ", ".join(f"{side}.{_q(c)}" for c in pks) + ")"


def _triggers(tbl, cols, pks) -> dict[str, str]:
    t, qt = _lit(tbl), _q(tbl)
    new, old = _pk_expr(pks, "NEW"), _pk_expr(pks, "OLD")
    mark = lambda sign, pk: (  # noqa: E731
        f"{_BUMP} DELETE FROM hub_changes WHERE tbl = {t} AND pk = {pk}; "
        f"INSERT INTO hub_changes VALUES({t}, {pk}, '{sign}', {_REV}, {_NOW}, NULL);")
    differs = [f"NEW.{_q(c)} IS NOT OLD.{_q(c)}" for c in cols]
    changed = " UNION ALL ".join(f"SELECT {_lit(c)} AS f WHERE NEW.{_q(c)} IS NOT OLD.{_q(c)}" for c in cols)
    return {
        f"{PREFIX}{tbl}_ins": f"CREATE TRIGGER {_q(PREFIX + tbl + '_ins')} AFTER INSERT ON {qt} BEGIN "
                              f"{mark('+', new)} END",
        f"{PREFIX}{tbl}_del": f"CREATE TRIGGER {_q(PREFIX + tbl + '_del')} AFTER DELETE ON {qt} BEGIN "
                              f"{mark('-', old)} END",
        f"{PREFIX}{tbl}_upd": f"CREATE TRIGGER {_q(PREFIX + tbl + '_upd')} AFTER UPDATE ON {qt} "
                              f"WHEN {new} IS {old} AND ({' OR '.join(differs)}) BEGIN {_BUMP} "
                              f"DELETE FROM hub_changes WHERE tbl = {t} AND pk = {new} AND field IN ({changed}); "
                              f"INSERT INTO hub_changes SELECT {t}, {new}, f, {_REV}, {_NOW}, NULL FROM ({changed}); END",
        # a changed key is another row to everyone who names rows by key: the old one went, a new one came
        f"{PREFIX}{tbl}_key": f"CREATE TRIGGER {_q(PREFIX + tbl + '_key')} AFTER UPDATE ON {qt} "
                              f"WHEN {new} IS NOT {old} BEGIN {mark('-', old)} {mark('+', new)} END",
    }


def install(db_path) -> None:
    """Create hub_changes and hub_after, and (re)create the triggers whose text changed. Idempotent.
    A file outside IN_SCOPE, or an in-scope table the file does not have, is skipped."""
    tables = IN_SCOPE.get(Path(db_path).stem)
    if not tables:
        return
    conn = sqlite3.connect(str(db_path), isolation_level=None, timeout=30)
    try:
        conn.execute("BEGIN IMMEDIATE")
        for s in _TABLES:
            conn.execute(s)
        have = dict(conn.execute("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'hub_chg_%'"))
        for tbl in tables:
            cols, pks = _layout(conn, tbl)
            if not pks:
                continue
            for name, sql in _triggers(tbl, cols, pks).items():
                if have.get(name) != sql:
                    conn.execute(f"DROP TRIGGER IF EXISTS {_q(name)}")
                    conn.execute(sql)
        conn.execute("COMMIT")
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()


def max_rev(conn) -> int:
    """The file's change counter; 0 before install()."""
    try:
        r = conn.execute("SELECT rev FROM hub_changes WHERE tbl = '_rev' AND pk = '' AND field = ''").fetchone()
    except sqlite3.OperationalError:
        return 0
    return r[0] if r else 0


def _is(pks, pk) -> tuple[str, list]:
    """(WHERE text, its values) for the one row a hub_changes pk names."""
    return " AND ".join(f"{_q(c)} = ?" for c in pks), [pk] if len(pks) == 1 else json.loads(pk)


def _fetch(conn, tbl, pk, layouts) -> dict | None:
    if tbl not in layouts:
        layouts[tbl] = _layout(conn, tbl)
    pks = layouts[tbl][1]
    if not pks:
        return None
    where, vals = _is(pks, pk)
    cur = conn.execute(f"SELECT * FROM {_q(tbl)} WHERE {where}", vals)
    r = cur.fetchone()
    return dict(zip([d[0] for d in cur.description], r)) if r else None


def since(conn, base_rev: int) -> list[dict]:
    """Changes above base_rev, oldest first, each with its live value: the whole row for `+`,
    None for `-`, the column's current value for a field."""
    out, rows, layouts = [], {}, {}
    for tbl, pk, field, rev, at, by in conn.execute(
            "SELECT tbl, pk, field, rev, at, by FROM hub_changes WHERE rev > ? AND substr(tbl, 1, 1) <> '_' "
            "ORDER BY rev, tbl, pk, field", (base_rev,)):
        if field == "-":
            value = None
        else:
            if (tbl, pk) not in rows:
                rows[(tbl, pk)] = _fetch(conn, tbl, pk, layouts)
            row = rows[(tbl, pk)]
            value = row if field == "+" else (row or {}).get(field)
        out.append({"tbl": tbl, "pk": pk, "field": field, "rev": rev, "at": at, "by": by, "value": value})
    return out


# ---- the merge on the holder (spec points 8 and 10) ----

def _ts(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def _fmt(dt: datetime) -> str:
    return f"{dt.astimezone(timezone.utc):%Y-%m-%dT%H:%M:%S}.{dt.microsecond // 1000:03d}Z"


def _numbered(conn, tbl) -> bool:
    """A table whose single key is a counted number; every other in-scope table is keyed by a pair."""
    sql = conn.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", (tbl,)).fetchone()
    return bool(sql and "AUTOINCREMENT" in sql[0].upper())


def _fks(conn, tbl) -> list[tuple[str, list[str], list[str], str]]:
    """(parent table, child columns, parent columns, on delete) per foreign key of tbl."""
    keys: dict[int, list] = {}
    for kid, _seq, parent, frm, to, _upd, ondel, _m in conn.execute(f"PRAGMA foreign_key_list({_q(tbl)})"):
        k = keys.setdefault(kid, [parent, [], [], ondel])
        k[1].append(frm)
        k[2].append(to)
    return [tuple(k) for k in keys.values()]


def _parents_first(conn, tables) -> list[str]:
    order, seen = [], set()

    def visit(t):
        if t in seen:
            return
        seen.add(t)
        for parent, *_ in _fks(conn, t):
            if parent in tables:
                visit(parent)
        order.append(t)
    for t in tables:
        visit(t)
    return order


def merge(conn, sender: str, part: dict, shift: float = 0.0, send_no: int | None = None,
          checklists=None) -> dict:
    """Merge one file's waiting changes from `sender` into this (holder's) file. conn must be in
    autocommit mode (isolation_level=None).

    part = {"base": the holder rev the sender's copy started from, "rows": changes.since() rows,
    "copy": the sender's copy id}.
    shift = seconds to add to the sender's times (its clock difference), used only when both sides
    changed the same field. checklists = path of the checklists file, for the trips file's
    host packing ticks, whose items live there. A send_no at or below the last one accepted from
    the sender changes nothing ("stale"). Every other merge raises the file's rev, even an empty one.
    Rows at or below the highest rev already merged from the same copy id are skipped, so a resend after a lost answer lists nothing twice (kept as ('_seen', sender, 'rev@copy')).

    Returns {"accepted": n, "replaced": [...], "refused": [...], "rev": int, "stale": bool}. Written
    in the same transaction: each replaced and refused item as a hub_after row, and one 'effect' row
    per row the merge wrote that EFFECTS names, with that row as it was here before the merge
    (offline.run_after compares it with the row as it stands then). An activity a deleted trip
    took along gets its own.
    """
    base = int(part.get("base") or 0)
    copy = part.get("copy") if isinstance(part.get("copy"), str) else None
    rows = [r for r in part.get("rows") or [] if isinstance(r, dict)]
    stem = Path(conn.execute("PRAGMA database_list").fetchone()[2]).stem
    out = {"accepted": 0, "replaced": [], "refused": [], "rev": 0, "stale": False}
    conn.execute("PRAGMA foreign_keys = ON")
    if checklists:
        conn.execute("ATTACH DATABASE ? AS ck", (str(checklists),))
    try:
        conn.execute("BEGIN IMMEDIATE")
        last = conn.execute("SELECT max(CAST(field AS INTEGER)) FROM hub_changes WHERE tbl = '_send' AND pk = ?",
                            (sender,)).fetchone()[0]
        if send_no is not None and last is not None and send_no <= last:
            out["stale"] = True
            out["last"] = int(last)   # the sender's next number must go past this one
            out["rev"] = max_rev(conn)
            conn.execute("ROLLBACK")
            return out
        conn.execute(_BUMP)
        if send_no is not None:
            conn.execute("DELETE FROM hub_changes WHERE tbl = '_send' AND pk = ?", (sender,))
            conn.execute(f"INSERT INTO hub_changes VALUES('_send', ?, ?, {_REV}, {_NOW}, ?)",
                         (sender, str(int(send_no)), sender))
        if copy:
            seen = 0
            for (f,) in conn.execute("SELECT field FROM hub_changes WHERE tbl = '_seen' AND pk = ?", (sender,)):
                r, _, cid = f.partition("@")
                if cid == copy and r.isdigit():
                    seen = max(seen, int(r))
            revs = [r["rev"] for r in rows if type(r.get("rev")) is int]
            rows = [r for r in rows if not (type(r.get("rev")) is int and r["rev"] <= seen)]
            conn.execute("DELETE FROM hub_changes WHERE tbl = '_seen' AND pk = ?", (sender,))
            conn.execute(f"INSERT INTO hub_changes VALUES('_seen', ?, ?, {_REV}, {_NOW}, ?)",
                         (sender, f"{max([seen, *revs])}@{copy}", sender))
        m = _Merge(conn, sender, base, shift, IN_SCOPE.get(stem, []), out, bool(checklists))
        m.run(rows)
        for (t, pk), e in m.effects.items():
            conn.execute(f"INSERT INTO hub_after(kind, tbl, pk, payload, created) VALUES('effect', ?, ?, ?, {_NOW})",
                         (t, pk, json.dumps({**e, "by": sender}, default=str)))
        for kind in ("replaced", "refused"):
            for item in out[kind]:
                conn.execute(f"INSERT INTO hub_after(kind, tbl, pk, payload, created) VALUES(?, ?, ?, ?, {_NOW})",
                             (kind, item["tbl"], item["pk"], json.dumps({**item, "sender": sender}, default=str)))
        out["rev"] = max_rev(conn)
        conn.execute("COMMIT")
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    finally:
        if checklists:
            conn.execute("DETACH DATABASE ck")
    return out


class _Merge:
    """One file's merge, inside merge()'s transaction. Each item runs under its own savepoint."""

    def __init__(self, conn, sender, base, shift, scope, out, has_ck):
        self.c, self.sender, self.base, self.shift, self.scope, self.out = conn, sender, base, shift, scope, out
        self.has_ck = has_ck
        self.layouts: dict = {}
        self.skip: set = set()     # rows whose other items are settled: refused, kept deleted, kept back
        self.effects: dict = {}    # (tbl, pk) -> {"op", "before", "edited"} for EFFECTS

    # -- reading --
    def lay(self, t):
        if t not in self.layouts:
            self.layouts[t] = _layout(self.c, t)
        return self.layouts[t]

    def row(self, t, pk):
        return _fetch(self.c, t, pk, self.layouts)

    def entries(self, t, pk) -> dict:
        return {f: (rev, at, by) for f, rev, at, by in self.c.execute(
            "SELECT field, rev, at, by FROM hub_changes WHERE tbl = ? AND pk = ?", (t, pk))}

    def theirs(self, e) -> bool:
        """Changed on this machine since the sender's copy was made, by anyone but the sender."""
        return e is not None and e[0] > self.base and e[2] != self.sender

    def when(self, at):
        return _ts(at) + timedelta(seconds=self.shift)

    # -- recording --
    def refuse(self, r, why, field=None):
        self.out["refused"].append({"tbl": r["tbl"], "pk": r["pk"], "field": field or r["field"],
                                    "value": r.get("value"), "why": why})
        self.skip.add((r["tbl"], r["pk"]))

    def unknown(self, t, pk, field, value, edited=False):
        """A field this machine does not have: listed, and the row's other fields still go in. A blank in a new
        row loses nothing; in an edit it is what he did."""
        if edited or value not in (None, ""):
            self.out["refused"].append({"tbl": t, "pk": pk, "field": field, "value": value,
                                        "why": "that field is not on the machine with the wheel"})

    def write(self, sql, args, at, t, pk, op):
        """Run one write; mark the hub_changes rows it produced with the sender's time and name, and
        note the work outside the file it calls for."""
        self.note(t, pk, op)
        r0 = max_rev(self.c)
        self.c.execute(sql, args)
        self.c.execute("UPDATE hub_changes SET at = ?, by = ? WHERE rev > ? AND substr(tbl, 1, 1) <> '_'",
                       (_fmt(self.when(at)), self.sender, r0))
        self.out["accepted"] += 1

    def note(self, t, pk, op):
        """Called before the write, so the row read here is the one it changes."""
        if op not in EFFECTS.get(t, ()):
            return
        if (t, pk) not in self.effects:
            self.effects[(t, pk)] = {"op": op, "before": self.row(t, pk), "edited": False}
        e = self.effects[(t, pk)]
        if op == "edit":
            e["edited"] = True
        elif op == "delete":
            e["op"] = op

    def guarded(self, fn, r):
        self.c.execute("SAVEPOINT item")
        effects = {k: dict(e) for k, e in self.effects.items()}
        accepted = self.out["accepted"]
        try:
            fn(r)
        except Exception as e:   # one unreadable item (time, key, value) is refused alone, never the whole send
            self.c.execute("ROLLBACK TO item")
            self.effects, self.out["accepted"] = effects, accepted   # a write undone calls for no outside work
            self.refuse(r, "what it belongs to is gone" if "FOREIGN KEY" in str(e) else f"refused: {e}")
        self.c.execute("RELEASE item")

    # -- the three kinds --
    def run(self, rows):
        bad = [r for r in rows if r.get("tbl") not in self.scope or not isinstance(r.get("pk"), str)
               or not isinstance(r.get("field"), str) or not isinstance(r.get("at"), str)
               or type(r.get("rev", 0)) is not int]   # the sort below needs whole-number revs
        for r in bad:
            self.refuse({"tbl": str(r.get("tbl")), "pk": str(r.get("pk")), "field": str(r.get("field"))},
                        "not something that is saved offline")
        rows = [r for r in rows if r not in bad]
        order = {t: i for i, t in enumerate(_parents_first(self.c, self.scope))}
        self.latest: dict = {}
        for r in rows:
            k = (r["tbl"], r["pk"])
            self.latest[k] = max(self.latest.get(k, r["at"]), r["at"])
        by_parent = lambda r: (order[r["tbl"]], r.get("rev", 0))  # noqa: E731
        for r in sorted((r for r in rows if r["field"] == "+"), key=by_parent):
            self.guarded(self.add, r)
        for r in sorted((r for r in rows if r["field"] not in "+-"), key=lambda r: r.get("rev", 0)):
            if (r["tbl"], r["pk"]) not in self.skip:
                self.guarded(self.edit, r)
        for r in sorted((r for r in rows if r["field"] == "-"), key=by_parent):
            if (r["tbl"], r["pk"]) not in self.skip:
                self.guarded(self.delete, r)

    def edit(self, r):
        t, pk, f, v = r["tbl"], r["pk"], r["field"], r.get("value")
        cols, pks = self.lay(t)
        if f not in cols:
            return self.unknown(t, pk, f, v, edited=True)
        if t == "members" and f == "person_id":   # given once, and the row's "+" carried it
            return
        cur = self.row(t, pk)
        if cur is None:
            ent = self.entries(t, pk)
            return self.refuse(r, "deleted on the machine with the wheel" if "-" in ent else "not found")
        if cur[f] == v:
            if (t, pk) in self.effects:   # a row added in this merge came whole, later edits included
                self.effects[(t, pk)]["edited"] = True
            return
        ent = self.entries(t, pk)
        e = ent.get(f) or ent.get("+")
        if self.theirs(e):
            mine = self.when(r["at"])
            lost = mine <= _ts(e[1])   # a tie keeps the holder's
            ours, sent = (cur[f], e[2], e[1]), (v, self.sender, _fmt(mine))
            (kept, kept_by, kept_at), (dropped, dropped_by, dropped_at) = (ours, sent) if lost else (sent, ours)
            if f not in STAMPS:
                self.out["replaced"].append({"tbl": t, "pk": pk, "field": f, "kept": kept, "dropped": dropped,
                                             "kept_by": kept_by, "dropped_by": dropped_by,
                                             "kept_at": kept_at, "dropped_at": dropped_at})
            if lost:
                return
        where, vals = _is(pks, pk)
        self.write(f"UPDATE {_q(t)} SET {_q(f)} = ? WHERE {where}", [v, *vals], r["at"], t, pk, "edit")

    def add(self, r):
        t, pk, v = r["tbl"], r["pk"], r.get("value")
        if not isinstance(v, dict):
            return self.refuse(r, "no row was sent")
        cols, pks = self.lay(t)
        if t == "members" and v.get("contact_slug") and "contact_slug" not in cols:   # a copy from before `people`
            who = self.c.execute("SELECT person_id FROM people WHERE contact_slug = ?", (v["contact_slug"],)).fetchone()
            if who:   # its IDs are from before migration 034
                v = {**v, "person_id": who[0], "contact_slug": ""}
        for c in [c for c in v if c not in cols]:
            self.unknown(t, pk, c, v[c])
        v = {c: x for c, x in v.items() if c in cols}
        numbered = _numbered(self.c, t)
        ent = self.entries(t, pk)
        if self.row(t, pk) is not None:
            plus = ent.get("+")
            if numbered and not (plus and plus[2] == self.sender):
                return self.refuse(r, "that number is already used on the machine with the wheel")
            for c, x in v.items():   # a resend, or a pair already there: each field as an edit
                if c not in pks:
                    self.edit({"tbl": t, "pk": pk, "field": c, "value": x, "at": r["at"]})
            return
        gone = ent.get("-")
        if self.theirs(gone):
            later = self.when(self.latest[(t, pk)]) > _ts(gone[1])
            if numbered or not later:   # pair keys: the later word wins
                if numbered and later:
                    return self.refuse(r, "deleted on the machine with the wheel")
                self.skip.add((t, pk))
                return
        if t == "packing_ticks" and self.has_ck and not self.c.execute(
                "SELECT 1 FROM ck.checklist_items WHERE id = ?", (v.get("item_id"),)).fetchone():
            return self.refuse(r, "what it belongs to is gone")
        names = list(v)
        self.write(f"INSERT INTO {_q(t)}({', '.join(map(_q, names))}) VALUES({', '.join('?' * len(names))})",
                   [v[c] for c in names], r["at"], t, pk, "add")

    def group(self, t, pk) -> list[tuple[str, str]]:
        """The row plus every row a delete of it would take with it on this machine."""
        out, todo = [], [(t, pk)]
        while todo:
            tt, kk = todo.pop()
            out.append((tt, kk))
            row = self.row(tt, kk)
            if row is None:
                continue
            for child in self.scope:
                for parent, frm, to, ondel in _fks(self.c, child):
                    if parent != tt or ondel.upper() != "CASCADE":
                        continue
                    cpks = self.lay(child)[1]
                    q = _q(child)
                    todo += [(child, k) for (k,) in self.c.execute(
                        f"SELECT {_pk_expr(cpks, q)} FROM {q} WHERE " + " AND ".join(f"{_q(a)} = ?" for a in frm),
                        [row[b] for b in to])]
        return out

    def delete(self, r):
        t, pk = r["tbl"], r["pk"]
        if self.row(t, pk) is None:
            return
        members = self.group(t, pk)
        if any(self.theirs(e) for gt, gk in members for e in self.entries(gt, gk).values()):
            self.refuse(r, "changed on the machine with the wheel since, so it was kept")
            self.skip.update(members)
            return
        for gt, gk in members[1:]:
            if gt == "activities":   # the only rows taken along with work of their own: their calendar events
                self.note(gt, gk, "delete")
        where, vals = _is(self.lay(t)[1], pk)
        self.write(f"DELETE FROM {_q(t)} WHERE {where}", vals, r["at"], t, pk, "delete")


def receive(data_dir, sender: str, body: dict, shift: float = 0.0) -> dict:
    """The holder's answer to one send: merge each file named in body["files"] that carries rows
    (checklists, then trips, then tasks) and return a copy of every named file whose rev is above
    the sender's base, so changes made here reach the sender even for a file it had nothing for."""
    files = body.get("files") if isinstance(body.get("files"), dict) else {}
    results, copies = {}, {}
    for stem in IN_SCOPE:
        part = files.get(stem)
        if not isinstance(part, dict):
            continue
        conn = sqlite3.connect(str(Path(data_dir) / f"{stem}.db"), isolation_level=None, timeout=30)
        try:
            if part.get("rows"):   # a file sent only for its base is not merged, so its rev stays put
                results[stem] = merge(conn, sender, part, shift, body.get("send_no"),
                                      Path(data_dir) / "checklists.db" if stem == "trips" else None)
            copies[stem] = (base64.b64encode(conn.serialize()).decode()
                            if max_rev(conn) > int(part.get("base") or 0) else None)
        finally:
            conn.close()
    return {"results": results, "files": copies}
