"""Workbench decisions store: the append-only sign-off ledger for /build
creation mode.

No global connection state: every function takes an optional `db` path so
tests can point at a scratch database (the CLI and API layer use the real
one, `db_path()`, by default). The store never creates the database file:
sqlite3.connect() would silently create an empty one, which is wrong for a
CLI that must exit 3 when the DB is missing: so every connect checks the
file exists first. Schema and migration: db/migrations/workbench/001_init.sql.
Design: docs/archive/specs/2026-09-24-build-creation-mode-design.md §3.
"""

from __future__ import annotations

import hashlib
import json
import re
import socket
import sqlite3
import sys
import threading
import uuid
from contextlib import contextmanager, nullcontext
from functools import lru_cache
from pathlib import Path

# dashboard/ on sys.path → vault_path (the Hub already inserts it, but make
# this module importable standalone too: mirrors purchases/api.py).
if str(Path(__file__).resolve().parents[2]) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from vault_path import vault_root  # noqa: E402
from numbered_choices import choices_of  # noqa: E402

KINDS = ("spec", "design", "plan", "mark", "interview", "topic", "checklist")
VERDICTS = ("approved", "sent_back", "not_applicable", "abandoned")
# not_applicable/abandoned rows may have no doc to hash (§3): a non-screen
# build's design sign-off, or a build abandoned before a doc existed.
NO_DOC_VERDICTS = ("not_applicable", "abandoned")

BUSY_TIMEOUT_MS = 2000


class StaleDocument(Exception):
    """record() was given expected_sha256 and the file's real hash differs:
    the doc changed between when the caller rendered it and this call."""


class SchemaOutdated(Exception):
    """An insert failed a CHECK: this code is newer than its workbench.db."""


def answer_db_errors(bp) -> None:
    """One answer for database trouble on every route of a blueprint (run 31 finding 215: routes mapped
    it by hand, one missed and a locked db was a bare 500). All 503, nothing was decided: `busy` for a
    lock (the caller sends the same thing again; holds' runner keeps the hold pending), `error` otherwise."""
    from flask import jsonify

    @bp.errorhandler(sqlite3.OperationalError)
    def _operational(exc):
        msg = str(exc)
        if "locked" in msg or "busy" in msg:
            return jsonify({"busy": msg}), 503
        if "no such table" in msg:
            return jsonify({"error": "workbench db needs `python3 db/migrate.py up workbench`"}), 503
        return jsonify({"error": f"workbench db error: {msg}"}), 503

    @bp.errorhandler(SchemaOutdated)
    def _outdated(exc):
        return jsonify({"error": str(exc)}), 503


class AnsweredElsewhere(LookupError):
    """A click made off an open topic or point that another tab settled first (_open_guard)."""


class AlreadyDecided(StaleDocument):
    """An approval of a doc whose newest row is already that same approval
    (same hash, same pick): the caller is a stale page, so recording it would
    only add a misleading row."""


def db_path() -> Path:
    return vault_root() / "data" / "workbench.db"


@lru_cache(maxsize=32)
def _real_root(root: str) -> str:
    return Path(root).resolve().as_posix()


_IN_VAULT = re.compile(r"^.*?/(?=(?:docs/(?:specs|plans)|data/workbench)/)")


def here(doc_path: "str | None") -> "str | None":
    """A ledger doc_path as this machine spells it. Rows keep the full path of the machine that took the
    click (/mnt/c/... on the PC, /Users/... on the Mac) and the ledger is append-only, so every reader
    that compares or returns doc_path goes through this: compared raw, all his PC answers read as
    unanswered on the Mac (2026-12-16, 21 items). SQL on a store connection has it as here()."""
    if not doc_path:
        return doc_path
    root = _real_root(str(vault_root()))
    if doc_path.startswith(root + "/"):
        return doc_path
    return _IN_VAULT.sub(lambda _: root + "/", doc_path, count=1)


def _local(row) -> "dict | None":
    return {**dict(row), "doc_path": here(row["doc_path"])} if row else None


def _roots() -> dict[str, Path]:
    root = vault_root()
    return {
        "spec": root / "docs" / "specs",
        "plan": root / "docs" / "plans",
        "design": root / "data" / "workbench" / "options",
        "interview": root / "data" / "workbench" / "interviews",
        "checklist": root / "data" / "workbench" / "checklists",
    }


def symlink_refusal(kind: str, doc_path) -> str | None:
    """A spec or plan that is a symlink is never approvable. It has two names (the link the list and the click
    use, the target a resolve and the ledger use), and six bugs came from readers picking different ones
    (gates 236-244). Nothing in the vault makes these links; refusing them removes the case (his pick, 2026-12-10)."""
    if kind in ("spec", "plan") and Path(doc_path).is_symlink():
        return f"doc_path {doc_path} is a symlink: approve the real {kind} file, not a link to it"
    return None


def _validate_doc_path(kind: str, doc_path) -> Path:
    """doc_path must resolve under this kind's root (specs/plans/options)."""
    err = symlink_refusal(kind, doc_path)
    if err:
        raise ValueError(err)
    resolved = Path(doc_path).resolve()
    root = _roots()[kind].resolve()
    if resolved != root and root not in resolved.parents:
        raise ValueError(f"doc_path {resolved} is outside the {kind} root ({root})")
    return resolved


def _open(db, **kw) -> sqlite3.Connection:
    path = Path(db) if db else db_path()
    if not path.exists():
        raise FileNotFoundError(f"workbench db not found: {path}")
    conn = sqlite3.connect(str(path), **kw)
    conn.row_factory = sqlite3.Row
    # Own busy_timeout, deliberately shorter than the dashboard's shared 5000ms
    # default (sqlite_helpers.py): a click that can't get the lock in 2s should
    # fail fast with a retry message, not make the browser hang (see spec §6).
    conn.execute(f"PRAGMA busy_timeout = {BUSY_TIMEOUT_MS}")
    conn.execute("PRAGMA foreign_keys = ON")
    conn.create_function("here", 1, here, deterministic=True)
    return conn


@contextmanager
def _conn(db: "Path | str | None" = None):
    conn = _open(db)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


# ---- request scope: one read connection per thread for a list route (hub-load-speed 2026-12-10) ----
# /api/docs read the ledger once per doc, one connect+close each on /mnt/c. Inside request_scope()
# the read paths (current, latest_for, interview_state) reuse their thread's connection; writes
# always take a fresh _conn(). Outside a scope nothing changes.

_active = threading.local()


class _Scope:
    def __init__(self):
        self.lock = threading.Lock()
        self.conns: dict = {}   # (thread id, db path) -> connection, each used by that one thread only

    def run(self, fn):
        """fn wrapped so it sees this scope from a pool worker thread."""
        def inner(*a, **k):
            prev = getattr(_active, "scope", None)
            _active.scope = self
            try:
                return fn(*a, **k)
            finally:
                _active.scope = prev
        return inner


@contextmanager
def request_scope():
    scope = _Scope()
    prev = getattr(_active, "scope", None)
    _active.scope = scope
    try:
        yield scope
    finally:
        _active.scope = prev
        for c in scope.conns.values():
            c.close()


@contextmanager
def _read_conn(db: "Path | str | None" = None):
    scope = getattr(_active, "scope", None)
    if scope is None:
        with _conn(db) as conn:
            yield conn
        return
    key = (threading.get_ident(), str(Path(db) if db else db_path()))
    conn = scope.conns.get(key)
    if conn is None:
        conn = _open(db, check_same_thread=False)   # the scope closes it from the request thread
        with scope.lock:
            scope.conns[key] = conn
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def _file_hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


META_FILES = ("build.txt", "ready.txt")


def _manifest(folder: Path) -> dict[str, str]:
    """relative path -> sha256, for every file in the folder. Changes if any
    file's content changes, or a file is added or removed. The top-level
    build.txt (the set's build tag) and ready.txt (shot_set.py's stamp) are
    metadata and are skipped."""
    return {
        f.relative_to(folder).as_posix(): _file_hash(f)
        for f in sorted(folder.rglob("*"))
        if f.is_file() and not (f.name in META_FILES and f.parent == folder)
    }


def doc_hash(path) -> str:
    """sha256 of a file, or the manifest hash of every file in a directory
    (an option folder): either way, any change to the doc changes the hash."""
    path = Path(path)
    if path.is_dir():
        blob = json.dumps(_manifest(path), sort_keys=True).encode()
        return hashlib.sha256(blob).hexdigest()
    return _file_hash(path)


def decode_doc(raw: bytes) -> str:
    """A spec or plan's text: strict UTF-8 whatever the locale, newlines as read_text gives them.
    The one decode the list, /api/doc and the recorded snapshot share."""
    return raw.decode("utf-8").replace("\r\n", "\n").replace("\r", "\n")


def _hash_and_snapshot(kind: str, path: Path) -> tuple[str, str]:
    """(sha256, snapshot) from one read, so the snapshot is the text that was hashed (run 33 R5)."""
    if path.is_dir():
        m = _manifest(path)
        return (hashlib.sha256(json.dumps(m, sort_keys=True).encode()).hexdigest(),
                json.dumps(m, sort_keys=True, indent=2))
    raw = path.read_bytes()
    return hashlib.sha256(raw).hexdigest(), decode_doc(raw)


def record(
    slug: str,
    kind: str,
    doc_path,
    verdict: str,
    choice: "str | None" = None,
    comment: "str | None" = None,
    expected_sha256: "str | None" = None,
    db: "Path | str | None" = None,
    conn=None,
) -> dict:
    """Append one decision row. Never updates or deletes a prior row.

    doc_path is None only for not_applicable/abandoned (nothing to hash).
    expected_sha256, when given, must match the doc's real hash right now:
    the API layer passes the hash it rendered, so a doc edited after render
    but before the click raises StaleDocument instead of recording a stale
    approval. conn: the caller's open write transaction (holds' runner), else one of its own.
    """
    return _record_all(slug, [_prepare(kind, doc_path, verdict, choice, comment, expected_sha256)], db, conn)[0]


def record_pair(slug: str, first: dict, second: dict, db: "Path | str | None" = None, conn=None) -> list:
    """Two decision rows on one click (the plan's Approve with the spec riding on it), each
    a dict of record()'s keyword arguments: both rows or neither. Each row's checks run inside
    one IMMEDIATE transaction, so a refusal of the second rolls back the first."""
    return _record_all(slug, [_prepare(**first), _prepare(**second)], db, conn)


def _record_all(slug: str, ds: list, db, conn=None) -> list:
    """Insert prepared rows under the write lock: the ledger checks and MAX(seq)+1 see no
    concurrent writer, and any refusal rolls back every row. A caller's conn is already
    inside BEGIN IMMEDIATE and commits or rolls back itself."""
    if conn is not None:
        return [_insert(conn, slug, d) for d in ds]
    with _conn(db) as conn:
        conn.execute("BEGIN IMMEDIATE")
        return [_insert(conn, slug, d) for d in ds]


@contextmanager
def dry_run(db: "Path | str | None" = None):
    """A write transaction that always rolls back: a check runs the real write's own checks
    (holds.py, spec section 6) and nothing is kept."""
    conn = _open(db)
    try:
        conn.execute("BEGIN IMMEDIATE")
        yield conn
    finally:
        conn.rollback()
        conn.close()


def _prepare(kind, doc_path, verdict, choice=None, comment=None, expected_sha256=None) -> dict:
    """record()'s checks that need no database: kind, verdict, doc path, the rendered hash."""
    if kind == "mark":
        raise ValueError("mark rows are written by record_mark(), not record()")
    if kind in ("interview", "topic"):
        raise ValueError(f"{kind} rows are written by record_topic(), not record()")
    if kind not in KINDS:
        raise ValueError(f"bad kind: {kind!r}, expected one of {KINDS}")
    if verdict not in VERDICTS:
        raise ValueError(f"bad verdict: {verdict!r}, expected one of {VERDICTS}")

    sha256 = None
    snapshot = None
    resolved_path = None
    if doc_path is not None:
        resolved_path = _validate_doc_path(kind, doc_path)
        sha256, snapshot = _hash_and_snapshot(kind, resolved_path)
        if expected_sha256 is not None and expected_sha256 != sha256:
            raise StaleDocument(f"{resolved_path} changed since it was rendered")
    elif verdict not in NO_DOC_VERDICTS:
        raise ValueError(f"doc_path is required for verdict {verdict!r}")
    return {"kind": kind, "resolved_path": resolved_path, "sha256": sha256, "verdict": verdict,
            "choice": choice, "comment": comment, "snapshot": snapshot}


def _insert(conn, slug: str, d: dict) -> dict:
    """record()'s ledger checks and the INSERT, on the caller's connection."""
    kind, resolved_path, sha256, verdict = d["kind"], d["resolved_path"], d["sha256"], d["verdict"]
    choice, comment, snapshot = d["choice"], d["comment"], d["snapshot"]
    row_id = str(uuid.uuid4())
    if verdict == "sent_back":
        last = conn.execute(
            "SELECT verdict, doc_sha256, comment FROM decisions "
            "WHERE build_slug = ? AND kind = ? AND here(doc_path) IS ? ORDER BY seq DESC LIMIT 1",
            (slug, kind, str(resolved_path) if resolved_path else None),
        ).fetchone()
        # the same words on the same version are a resend, not a new note (2026-11-13 and
        # 2026-11-05: an open send box read as refused, so he sent twice)
        if last and tuple(last) == ("sent_back", sha256, comment):
            raise AlreadyDecided("this send-back is already recorded; nothing new to send")
    if verdict == "approved":
        last = conn.execute(
            "SELECT verdict, doc_sha256, choice FROM decisions "
            "WHERE build_slug = ? AND kind = ? AND here(doc_path) = ? ORDER BY seq DESC LIMIT 1",
            (slug, kind, str(resolved_path)),
        ).fetchone()
        if last and tuple(last) == ("approved", sha256, choice):
            raise AlreadyDecided(f"{resolved_path.name} is already approved at this version; reload the page")  # pyright: ignore[reportOptionalMemberAccess]  resolved_path is a Path here
        # a send-back voids that version: approving it unchanged picks what he rejected
        # (2026-11-12, idle-slayer-page picked 4 h after its send-back, files untouched)
        if last and last["verdict"] == "sent_back" and last["doc_sha256"] == sha256:
            raise StaleDocument(f"{resolved_path.name} was sent back at this version; it must change before it can be approved")  # pyright: ignore[reportOptionalMemberAccess]
        if last and last["verdict"] == "abandoned":
            raise StaleDocument(f"{resolved_path.name} was abandoned; new work is a new item")  # pyright: ignore[reportOptionalMemberAccess]
    if verdict in ("not_applicable", "abandoned"):
        # the kind's newest row, whatever its path: a newer row on another path means this one is new
        # (run 23 finding 170)
        last = conn.execute(
            "SELECT verdict, choice, here(doc_path) FROM decisions "
            "WHERE build_slug = ? AND kind = ? ORDER BY seq DESC LIMIT 1",
            (slug, kind),
        ).fetchone()
        # a stale tab or drawer sending the same final verdict again is a resend (run 21 finding 160)
        if last and tuple(last) == (verdict, choice, str(resolved_path) if resolved_path else None):
            raise AlreadyDecided(f"this {verdict.replace('_', ' ')} is already recorded; nothing new to send")
    seq = (
        conn.execute(
            "SELECT COALESCE(MAX(seq), 0) FROM decisions WHERE build_slug = ?",
            (slug,),
        ).fetchone()[0]
        + 1
    )
    conn.execute(
        "INSERT INTO decisions "
        "(id, seq, build_slug, kind, doc_path, doc_sha256, verdict, "
        " choice, comment, snapshot, decided_at, origin_host) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)",
        (
            row_id,
            seq,
            slug,
            kind,
            str(resolved_path) if resolved_path else None,
            sha256,
            verdict,
            choice,
            comment,
            snapshot,
            socket.gethostname(),
        ),
    )
    row = conn.execute(
        "SELECT * FROM decisions WHERE id = ?", (row_id,)
    ).fetchone()
    return dict(row)


def record_mark(
    session: str,
    n: int,
    verdict: str,
    words: "str | None",
    snapshot: dict,
    db: "Path | str | None" = None,
) -> dict:
    """Append one mark verdict row: Close = approved, Send back = sent_back.

    A mark has no doc, so doc_path and doc_sha256 stay NULL; choice holds the
    mark number, comment his words, snapshot the mark entry before the change.
    A session holds several marks, so current() does not serve this kind.
    """
    if verdict not in ("approved", "sent_back"):
        raise ValueError(f"bad mark verdict: {verdict!r}, expected approved or sent_back")
    row_id = str(uuid.uuid4())
    with _conn(db) as conn:
        seq = (
            conn.execute(
                "SELECT COALESCE(MAX(seq), 0) FROM decisions WHERE build_slug = ?",
                (session,),
            ).fetchone()[0]
            + 1
        )
        conn.execute(
            "INSERT INTO decisions "
            "(id, seq, build_slug, kind, doc_path, doc_sha256, verdict, "
            " choice, comment, snapshot, decided_at, origin_host) "
            "VALUES (?, ?, ?, 'mark', NULL, NULL, ?, ?, ?, ?, datetime('now'), ?)",
            (row_id, seq, session, verdict, str(n), words, json.dumps(snapshot), socket.gethostname()),
        )
        row = conn.execute(
            "SELECT * FROM decisions WHERE id = ?", (row_id,)
        ).fetchone()
    return dict(row)


def mark_closed(session: str, n: int, db: "Path | str | None" = None) -> bool:
    """True when the ledger holds a Close (approved) for this mark: a gone mark was closed, not
    lost (run 23 finding 171). record_mark stores n as text."""
    with _conn(db) as conn:
        return conn.execute(
            "SELECT 1 FROM decisions WHERE build_slug = ? AND kind = 'mark' AND verdict = 'approved' "
            "AND choice = ? AND json_extract(snapshot, '$.option_set') IS NULL LIMIT 1",   # to_options' row is no Close (run 25, 181)
            (session, str(n))).fetchone() is not None


def mark_max(session: str, db: "Path | str | None" = None) -> int:
    """The highest mark number the ledger holds for this session, 0 for none: a recreated
    session folder numbers on from it (run 24 finding 176)."""
    with _conn(db) as conn:
        row = conn.execute("SELECT MAX(CAST(choice AS INTEGER)) FROM decisions "
                           "WHERE build_slug = ? AND kind = 'mark'", (session,)).fetchone()
    return int(row[0] or 0)


def mark_sendbacks(session: str, db: "Path | str | None" = None) -> dict:
    """His send-back words per mark number, oldest first: [(decided_at, words), ...].
    The walk card lists them as the rounds before the latest (mark 032557 #1)."""
    out: dict = {}
    with _conn(db) as conn:
        for r in conn.execute(
            "SELECT choice, comment, decided_at FROM decisions WHERE kind = 'mark' AND build_slug = ? "
            "AND verdict = 'sent_back' AND comment IS NOT NULL ORDER BY seq",
            (session,),
        ):
            out.setdefault(r["choice"], []).append((r["decided_at"], r["comment"]))
    return out


def latest_for(slug: str, kind: str, doc_path, db: "Path | str | None" = None) -> "dict | None":
    """The highest-seq row for this one file, or None: current() is per kind, so a re-dated
    file would read the old file's verdict."""
    with _read_conn(db) as conn:
        row = conn.execute(
            "SELECT * FROM decisions WHERE build_slug = ? AND kind = ? AND here(doc_path) = ? "
            "ORDER BY seq DESC, decided_at DESC LIMIT 1", (slug, kind, str(doc_path))).fetchone()
    return _local(row)


def current(slug: str, kind: str, db: "Path | str | None" = None) -> "dict | None":
    """The current verdict row for this build/kind: the highest seq. An
    approval is final: edits after it are his own, made in session, so they
    never void it; new work on the item is a new set or build. The hash still
    guards the click itself (record()'s expected_sha256).
    Marks are never current: a session holds several, see record_mark().
    """
    if kind in ("mark", "topic"):
        return None
    with _read_conn(db) as conn:
        row = conn.execute(
            "SELECT * FROM decisions WHERE build_slug = ? AND kind = ? "
            "ORDER BY seq DESC, decided_at DESC LIMIT 1",  # seq ties after a two-machine merge
            (slug, kind),
        ).fetchone()
    return _local(row)


# ---- interview item: one JSON file per build, one ledger row per topic click ----

INTERVIEW_KEYS = {
    "goal": "Goal",
    "user": "User and moment",
    "done": "Done looks like",
    "out": "Out of scope",
    "constraints": "Constraints",
    "existing": "Existing pieces",
    "risks": "Risks",
    "where": "Where it lives",
}
INTERVIEW_TAGS = ("you", "disk", "proposed")
TOPIC_ACTIONS = ("confirm", "answer", "waive")


def _interview_path(build: str) -> Path:
    return _validate_doc_path("interview", _roots()["interview"] / f"{build}.json")


def _nonempty_str(v) -> bool:
    return isinstance(v, str) and bool(v.strip())


def _check_interview(data) -> "str | None":
    """The first problem found in a parsed interview file, or None."""
    if not isinstance(data, dict):
        return "top level is not an object"
    for f in ("title", "context"):
        if not _nonempty_str(data.get(f)):
            return f"{f} must be a nonempty string"
    topics = data.get("topics")
    if not isinstance(topics, list) or not topics:
        return "topics must be a nonempty list"
    seen = set()
    for i, t in enumerate(topics):
        if not isinstance(t, dict):
            return f"topic {i} is not an object"
        for f in ("key", "title"):
            if not _nonempty_str(t.get(f)):
                return f"topic {i}: {f} must be a nonempty string"
        key = t["key"]
        if key in seen:
            return f"duplicate key {key!r}"
        seen.add(key)
        tags = t.get("tags")
        if not isinstance(tags, list) or not tags or any(x not in INTERVIEW_TAGS for x in tags):
            return f"topic {key!r}: tags must be a nonempty list from {INTERVIEW_TAGS}"
        # answer = points he decides; assumed = safe bullets that go straight to the spec, never a card
        ans, asm = t.get("answer", []), t.get("assumed", [])
        for name, v in (("answer", ans), ("assumed", asm)):
            if not isinstance(v, list) or not all(_nonempty_str(a) for a in v):
                return f"topic {key!r}: {name} must be a list of nonempty strings"
        if not ans and not asm:
            return f"topic {key!r}: needs an answer or assumed bullet"
        if set(ans) & set(asm):
            return f"topic {key!r}: a bullet is both asked and assumed"
        if "note" in t and not isinstance(t["note"], str):
            return f"topic {key!r}: note must be a string"
        pts = _points(t)
        if len(set(pts)) != len(pts):
            return f"topic {key!r}: repeats a point"
    missing = [k for k in INTERVIEW_KEYS if k not in seen]
    if missing and data.get("kind") != "grading":
        return f"missing required topics: {', '.join(missing)}"
    return None


def _points(topic: dict) -> list:
    """The answer lines of a plain topic; [] for a pick-one topic (any numbered line, numbered_choices:
    the same reading that draws its buttons, sent as the topic's `choices`)."""
    ans = topic.get("answer", [])
    return [] if choices_of(ans) else list(ans)


def _point_hash(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def _topic_hash(topic: dict) -> str:
    return hashlib.sha256(json.dumps(topic, sort_keys=True).encode()).hexdigest()


def load_interview(build: str) -> dict:
    """Parse data/workbench/interviews/<build>.json once. error is None when
    valid; a malformed file still returns whatever parsed, with error set."""
    out = {"path": None, "title": None, "context": None, "topics": [], "file_sha256": None, "error": None, "kind": None}
    try:
        path = _interview_path(build)
    except ValueError as e:
        out["error"] = str(e)
        return out
    out["path"] = str(path)
    try:
        raw = path.read_bytes()
    except OSError as e:
        out["error"] = f"cannot read {path.name}: {e.strerror or e}"
        return out
    out["file_sha256"] = hashlib.sha256(raw).hexdigest()
    try:
        data = json.loads(raw)
    except ValueError as e:
        out["error"] = f"not valid JSON: {e}"
        return out
    out["error"] = _check_interview(data)
    if out["error"] is None:
        out["kind"] = data.get("kind")
        out["title"], out["context"] = data["title"], data["context"]
        out["topics"] = [dict(t, sha256=_topic_hash(t)) for t in data["topics"]]
    return out


def _state_from(iv: dict, rows: list) -> dict:
    """rows: this build's topic rows, oldest first."""
    topics, n_open, p_open, p_total = [], 0, 0, 0
    for t in iv["topics"]:
        mine = [r for r in rows if r["choice"] == t["key"]]
        texts = _points(t)
        hashes = [_point_hash(x) for x in texts]
        t_idx = max((i for i, r in enumerate(mine) if r["doc_sha256"] == t["sha256"]), default=-1)
        own = {h: [i for i, r in enumerate(mine) if r["doc_sha256"] == h] for h in hashes}
        newest_point = max((i for v in own.values() for i in v), default=-1)

        def of(r):
            if r["verdict"] == "not_applicable":
                return "waived", None
            return ("answered", r["comment"]) if r["comment"] else ("confirmed", None)

        deciding, points = set(), []
        if not t.get("answer"):  # only assumed bullets: nothing to ask, never open
            by, state, words = "assumed", "assumed", None
        elif t_idx >= 0 and t_idx > newest_point:
            by = "card"
            state, words = of(mine[t_idx])
            deciding.add(t_idx)
            points = [{"sha256": h, "text": x, "state": state, "words": None} for h, x in zip(hashes, texts, strict=True)]
        elif t_idx < 0 and not texts:
            by, state, words = "card", "open", None
        else:
            by, words = "points", None
            # a card confirm or answer still settles the points not clicked since it; a card waive
            # does not (a point click after a waive takes the topic off it)
            card = of(mine[t_idx]) if t_idx >= 0 and mine[t_idx]["verdict"] != "not_applicable" else None
            for h, x in zip(hashes, texts, strict=True):
                idx = [i for i in own[h] if i > t_idx]
                if idx:
                    ps, pw = of(mine[idx[-1]])
                    deciding.add(idx[-1])
                elif card:
                    (ps, pw), words = (card[0], None), card[1]
                    deciding.add(t_idx)
                else:
                    ps, pw = "open", None
                points.append({"sha256": h, "text": x, "state": ps, "words": pw})
            sts = [p["state"] for p in points]
            state = "open" if "open" in sts else "answered" if "answered" in sts else "confirmed"
        earlier = []
        for i, r in enumerate(mine):
            if i not in deciding and r["comment"] and r["comment"] not in earlier:
                earlier.append(r["comment"])
        n_open += state == "open"
        p_total += len(points)
        p_open += sum(p["state"] == "open" for p in points)
        topics.append({"key": t["key"], "sha256": t["sha256"], "state": state, "words": words,
                       "earlier": earlier, "note": t.get("note"), "by": by, "points": points})
    return {"total": len(topics), "open": n_open, "malformed": False, "topics": topics,
            "points_open": p_open, "points_total": p_total}


def _topic_rows(conn, build: str) -> list:
    return conn.execute(
        "SELECT * FROM decisions WHERE build_slug = ? AND kind = 'topic' "
        "ORDER BY seq ASC, decided_at ASC",
        (build,),
    ).fetchall()


def interview_state(build: str, db: "Path | str | None" = None, iv: "dict | None" = None) -> dict:
    """Derived, never read off the last row. A malformed file reports
    malformed True and open None (callers fail closed: not done). Pass the
    caller's own load_interview result as iv so one read parses once."""
    iv = iv or load_interview(build)
    if iv["error"]:
        return {"total": 0, "open": None, "malformed": True, "topics": [], "error": iv["error"],
                "points_open": None, "points_total": 0}
    with _read_conn(db) as conn:
        return _state_from(iv, _topic_rows(conn, build))


def record_topic(
    build: str,
    key: str,
    topic_sha: str,
    action: str,
    words: "str | None" = None,
    db: "Path | str | None" = None,
    seen_open: bool = False,
    conn=None,
) -> dict:
    """One topic click. Writes the interview row in the same transaction when
    this click leaves no open topic. seen_open: the click came off an open card
    (_open_guard); a Change on a settled card leaves it False."""
    if action not in TOPIC_ACTIONS:
        raise ValueError(f"bad action: {action!r}, expected one of {TOPIC_ACTIONS}")
    if action == "answer":
        words = (words or "").strip()
        if not words:
            raise ValueError("answer needs words")
    else:
        words = None
    iv = load_interview(build)
    if iv["error"]:
        raise ValueError(f"interview file is malformed: {iv['error']}")
    topic = next((t for t in iv["topics"] if t["key"] == key), None)
    if topic is None:
        raise ValueError(f"no topic {key!r} in {build}")
    if topic["sha256"] != topic_sha:
        raise StaleDocument(f"topic {key!r} changed since it was rendered")
    verdict = "not_applicable" if action == "waive" else "approved"
    snap = json.dumps({k: v for k, v in topic.items() if k != "sha256"}, sort_keys=True)
    want = {"confirm": "confirmed", "answer": "answered", "waive": "waived"}[action]
    guard = _open_guard(key, [(None, want, words)]) if seen_open else None
    state, interview_row = _write_topic_rows(build, iv, [(topic_sha, verdict, words, snap)], key, db, guard, conn)
    return {
        "topic_state": next(t for t in state["topics"] if t["key"] == key),
        "open": state["open"],
        "interview_row": interview_row,
    }


def _open_guard(key: str, wants: list):
    """A click made off an open card or point, checked inside the write against what is stored now
    (run 24 finding 177: a stale tab's Agree overwrote an answer just given elsewhere).
    wants: [(point sha256, or None for the card, state this click writes, its words)]. Still open:
    write. Already holding this same answer: AlreadyDecided. Settled any other way: AnsweredElsewhere,
    nothing written. Both refuse; neither text is read by code (amendment h)."""
    def guard(state):
        t = next(x for x in state["topics"] if x["key"] == key)
        pts = {p["sha256"]: (p["state"], p["words"]) for p in t["points"]}
        # a card write (Skip) over a by-points topic: open only while no point is settled (run 25 finding 180)
        card = ("partly answered", None) if t["state"] == "open" and any(s != "open" for s, _ in pts.values()) \
            else (t["state"], t["words"])
        now = [card if h is None else pts.get(h, ("open", None)) for h, _, _ in wants]
        if all(s == "open" for s, _ in now):
            return
        if now == [(s, w) for _, s, w in wants]:
            raise AlreadyDecided("this answer is already recorded; nothing new to send")
        raise AnsweredElsewhere(f"{key!r} was answered elsewhere")
    return guard


def _write_topic_rows(build: str, iv: dict, specs: list, key: str, db, guard=None, conn=None) -> tuple:
    """Insert topic rows (doc_sha256, verdict, comment, snapshot) in one write
    transaction, plus the interview row when the click leaves no open topic.
    guard(state before the insert) may raise to refuse the click under the write lock.
    conn: the caller's open write transaction (holds' runner, a check's dry_run)."""
    host = socket.gethostname()
    insert = (
        "INSERT INTO decisions "
        "(id, seq, build_slug, kind, doc_path, doc_sha256, verdict, "
        " choice, comment, snapshot, decided_at, origin_host) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)"
    )
    interview_row = None
    own = conn is None
    try:
        with (_conn(db) if own else nullcontext(conn)) as conn:
            if own:
                conn.execute("BEGIN IMMEDIATE")
            if guard:
                guard(_state_from(iv, _topic_rows(conn, build)))

            def next_seq():
                return conn.execute(
                    "SELECT COALESCE(MAX(seq), 0) + 1 FROM decisions WHERE build_slug = ?", (build,)
                ).fetchone()[0]

            for sha, verdict, comment, snap in specs:
                conn.execute(insert, (str(uuid.uuid4()), next_seq(), build, "topic", iv["path"],
                                      sha, verdict, key, comment, snap, host))
            state = _state_from(iv, _topic_rows(conn, build))
            if state["open"] == 0:
                c = {s: sum(1 for t in state["topics"] if t["state"] == s) for s in ("confirmed", "answered", "waived", "assumed")}
                note = f"{state['total']} topics: {c['confirmed']} confirmed, {c['answered']} answered, {c['waived']} waived"
                if c["assumed"]:
                    note += f", {c['assumed']} assumed"
                rid = str(uuid.uuid4())
                conn.execute(insert, (rid, next_seq(), build, "interview", iv["path"],
                                      iv["file_sha256"], "approved", None, note, None, host))
                interview_row = dict(conn.execute("SELECT * FROM decisions WHERE id = ?", (rid,)).fetchone())
    except sqlite3.IntegrityError as e:
        if "CHECK constraint failed" in str(e):
            raise SchemaOutdated("workbench db needs `python3 db/migrate.py up workbench`") from e
        raise
    return state, interview_row


def record_points(build: str, key: str, decisions: list, db: "Path | str | None" = None,
                  seen_open: bool = False, conn=None) -> dict:
    """Per-point clicks on a plain topic, all rows in one transaction (any error
    rolls the whole call back). decisions: [{"sha256", "action", "words"}].
    seen_open: every point was shown open (_open_guard)."""
    if not isinstance(decisions, list) or not decisions:
        raise ValueError("points must be a nonempty list")
    if not all(isinstance(d, dict) and _nonempty_str(d.get("sha256")) for d in decisions):
        raise ValueError("each point needs its sha256")
    hashes = [d["sha256"] for d in decisions]
    if len(set(hashes)) != len(hashes):
        raise ValueError("a point is repeated")
    for d in decisions:
        if not isinstance(d, dict) or d.get("action") not in ("confirm", "answer"):
            raise ValueError("point action must be confirm or answer")
        if d["action"] == "answer" and not _nonempty_str(d.get("words")):
            raise ValueError("answer needs words")
    iv = load_interview(build)
    if iv["error"]:
        raise ValueError(f"interview file is malformed: {iv['error']}")
    topic = next((t for t in iv["topics"] if t["key"] == key), None)
    if topic is None:
        raise ValueError(f"no topic {key!r} in {build}")
    texts = _points(topic)
    if not topic.get("answer"):   # run 22, 168
        raise ValueError(f"topic {key!r} is assumed only, it has nothing to answer")
    if not texts:
        raise ValueError(f"topic {key!r} is pick-one, it takes no points")
    by_hash = {_point_hash(x): x for x in texts}
    if any(h not in by_hash for h in hashes):
        raise LookupError(f"a point of {key!r} changed since it was rendered")
    specs = [(d["sha256"], "approved", d["words"].strip() if d["action"] == "answer" else None,
              json.dumps({"key": key, "point": by_hash[d["sha256"]]}, sort_keys=True)) for d in decisions]
    guard = _open_guard(key, [(sha, "answered" if c else "confirmed", c) for sha, _, c, _ in specs]) if seen_open else None
    state, interview_row = _write_topic_rows(build, iv, specs, key, db, guard, conn)
    return {
        "topic_state": next(t for t in state["topics"] if t["key"] == key),
        "open": state["open"],
        "interview_row": interview_row,
    }
