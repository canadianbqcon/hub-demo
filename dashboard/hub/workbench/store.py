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
import socket
import sqlite3
import sys
import uuid
from contextlib import contextmanager
from pathlib import Path

# dashboard/ on sys.path → vault_path (the Hub already inserts it, but make
# this module importable standalone too: mirrors purchases/api.py).
if str(Path(__file__).resolve().parents[2]) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from vault_path import vault_root  # noqa: E402

KINDS = ("spec", "design", "plan", "mark", "interview", "topic")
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


class AlreadyDecided(StaleDocument):
    """An approval of a doc whose newest row is already that same approval
    (same hash, same pick): the caller is a stale page, so recording it would
    only add a misleading row."""


def db_path() -> Path:
    return vault_root() / "data" / "workbench.db"


def _roots() -> dict[str, Path]:
    root = vault_root()
    return {
        "spec": root / "docs" / "specs",
        "plan": root / "docs" / "plans",
        "design": root / "data" / "workbench" / "options",
        "interview": root / "data" / "workbench" / "interviews",
    }


def _validate_doc_path(kind: str, doc_path) -> Path:
    """doc_path must resolve under this kind's root (specs/plans/options)."""
    resolved = Path(doc_path).resolve()
    root = _roots()[kind].resolve()
    if resolved != root and root not in resolved.parents:
        raise ValueError(f"doc_path {resolved} is outside the {kind} root ({root})")
    return resolved


@contextmanager
def _conn(db: "Path | str | None" = None):
    path = Path(db) if db else db_path()
    if not path.exists():
        raise FileNotFoundError(f"workbench db not found: {path}")
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    # Own busy_timeout, deliberately shorter than the dashboard's shared 5000ms
    # default (sqlite_helpers.py): a click that can't get the lock in 2s should
    # fail fast with a retry message, not make the browser hang (see spec §6).
    conn.execute(f"PRAGMA busy_timeout = {BUSY_TIMEOUT_MS}")
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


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


def _snapshot(kind: str, path: Path) -> str:
    if kind == "design":
        return json.dumps(_manifest(path), sort_keys=True, indent=2)
    return path.read_text()


def record(
    slug: str,
    kind: str,
    doc_path,
    verdict: str,
    choice: "str | None" = None,
    comment: "str | None" = None,
    expected_sha256: "str | None" = None,
    db: "Path | str | None" = None,
) -> dict:
    """Append one decision row. Never updates or deletes a prior row.

    doc_path is None only for not_applicable/abandoned (nothing to hash).
    expected_sha256, when given, must match the doc's real hash right now:
    the API layer passes the hash it rendered, so a doc edited after render
    but before the click raises StaleDocument instead of recording a stale
    approval.
    """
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
        sha256 = doc_hash(resolved_path)
        if expected_sha256 is not None and expected_sha256 != sha256:
            raise StaleDocument(f"{resolved_path} changed since it was rendered")
        snapshot = _snapshot(kind, resolved_path)
    elif verdict not in NO_DOC_VERDICTS:
        raise ValueError(f"doc_path is required for verdict {verdict!r}")

    row_id = str(uuid.uuid4())
    with _conn(db) as conn:
        if verdict == "sent_back":
            last = conn.execute(
                "SELECT verdict, doc_sha256, comment FROM decisions "
                "WHERE build_slug = ? AND kind = ? AND doc_path IS ? ORDER BY seq DESC LIMIT 1",
                (slug, kind, str(resolved_path) if resolved_path else None),
            ).fetchone()
            # the same words on the same version are a resend, not a new note (2026-11-13 and
            # 2026-11-05: an open send box read as refused, so he sent twice)
            if last and tuple(last) == ("sent_back", sha256, comment):
                raise AlreadyDecided("this send-back is already recorded; nothing new to send")
        if verdict == "approved":
            last = conn.execute(
                "SELECT verdict, doc_sha256, choice FROM decisions "
                "WHERE build_slug = ? AND kind = ? AND doc_path = ? ORDER BY seq DESC LIMIT 1",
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


def current(slug: str, kind: str, db: "Path | str | None" = None) -> "dict | None":
    """The current verdict row for this build/kind: the highest seq. An
    approval is final: edits after it are his own, made in session, so they
    never void it; new work on the item is a new set or build. The hash still
    guards the click itself (record()'s expected_sha256).
    Marks are never current: a session holds several, see record_mark().
    """
    if kind in ("mark", "topic"):
        return None
    with _conn(db) as conn:
        row = conn.execute(
            "SELECT * FROM decisions WHERE build_slug = ? AND kind = ? "
            "ORDER BY seq DESC, decided_at DESC LIMIT 1",  # seq ties after a two-machine merge
            (slug, kind),
        ).fetchone()
    return dict(row) if row else None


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
        ans = t.get("answer")
        if not isinstance(ans, list) or not ans or not all(_nonempty_str(a) for a in ans):
            return f"topic {key!r}: answer must be a nonempty list of nonempty strings"
    missing = [k for k in INTERVIEW_KEYS if k not in seen]
    if missing:
        return f"missing required topics: {', '.join(missing)}"
    return None


def _topic_hash(topic: dict) -> str:
    return hashlib.sha256(json.dumps(topic, sort_keys=True).encode()).hexdigest()


def load_interview(build: str) -> dict:
    """Parse data/workbench/interviews/<build>.json once. error is None when
    valid; a malformed file still returns whatever parsed, with error set."""
    out = {"path": None, "title": None, "context": None, "topics": [], "file_sha256": None, "error": None}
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
        out["title"], out["context"] = data["title"], data["context"]
        out["topics"] = [dict(t, sha256=_topic_hash(t)) for t in data["topics"]]
    return out


def _state_from(iv: dict, rows: list) -> dict:
    """rows: this build's topic rows, oldest first."""
    topics, n_open = [], 0
    for t in iv["topics"]:
        mine = [r for r in rows if r["choice"] == t["key"]]
        same = [r for r in mine if r["doc_sha256"] == t["sha256"]]
        last = same[-1] if same else None  # rows arrive ordered, so the last is newest
        if last is None:
            state, words = "open", None
            n_open += 1
        elif last["verdict"] == "not_applicable":
            state, words = "waived", None
        elif last["comment"]:
            state, words = "answered", last["comment"]
        else:
            state, words = "confirmed", None
        earlier = [r["comment"] for r in mine if r["doc_sha256"] != t["sha256"] and r["comment"]]
        topics.append({"key": t["key"], "sha256": t["sha256"], "state": state, "words": words, "earlier": earlier})
    return {"total": len(topics), "open": n_open, "malformed": False, "topics": topics}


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
        return {"total": 0, "open": None, "malformed": True, "topics": [], "error": iv["error"]}
    with _conn(db) as conn:
        return _state_from(iv, _topic_rows(conn, build))


def record_topic(
    build: str,
    key: str,
    topic_sha: str,
    action: str,
    words: "str | None" = None,
    db: "Path | str | None" = None,
) -> dict:
    """One topic click. Writes the interview row in the same transaction when
    this click leaves no open topic."""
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
    host = socket.gethostname()
    insert = (
        "INSERT INTO decisions "
        "(id, seq, build_slug, kind, doc_path, doc_sha256, verdict, "
        " choice, comment, snapshot, decided_at, origin_host) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)"
    )
    interview_row = None
    try:
        with _conn(db) as conn:
            def next_seq():
                return conn.execute(
                    "SELECT COALESCE(MAX(seq), 0) + 1 FROM decisions WHERE build_slug = ?", (build,)
                ).fetchone()[0]

            conn.execute(insert, (str(uuid.uuid4()), next_seq(), build, "topic", iv["path"],
                                  topic_sha, verdict, key, words, snap, host))
            state = _state_from(iv, _topic_rows(conn, build))
            if state["open"] == 0:
                c = {s: sum(1 for t in state["topics"] if t["state"] == s) for s in ("confirmed", "answered", "waived")}
                note = f"{state['total']} topics: {c['confirmed']} confirmed, {c['answered']} answered, {c['waived']} waived"
                rid = str(uuid.uuid4())
                conn.execute(insert, (rid, next_seq(), build, "interview", iv["path"],
                                      iv["file_sha256"], "approved", None, note, None, host))
                interview_row = dict(conn.execute("SELECT * FROM decisions WHERE id = ?", (rid,)).fetchone())
    except sqlite3.IntegrityError as e:
        if "CHECK constraint failed" in str(e):
            raise SchemaOutdated("workbench db needs `python3 db/migrate.py up workbench`") from e
        raise
    return {
        "topic_state": next(t for t in state["topics"] if t["key"] == key),
        "open": state["open"],
        "interview_row": interview_row,
    }
