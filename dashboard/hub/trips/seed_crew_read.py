"""One-time, idempotent seed of the crew read: backfill crew_form_history from every
attributed member_prefs row, copy each contact's card_read and summary into crew_read where
no row exists, then run catch_up() in the foreground for anyone still without a read.

Run by hand after migration 030: python3 trips/seed_crew_read.py
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

try:
    from . import crew_read, db_prefs
    from . import preferences as prefs
except ImportError:   # run as a script
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    from trips import db  # noqa: F401  # load db first: db_prefs is imported from inside it
    from trips import crew_read, db_prefs
    from trips import preferences as prefs


def _strip_name(summary: str, name: str) -> str:
    """summary with only a leading '<Name> —' (or ' - ') removed."""
    if not name:
        return summary
    return re.sub(r"^" + re.escape(name) + r"\s*[—-]\s*", "", summary)


def main(ask=None, contacts_dir=None) -> int:
    ask = ask or crew_read._ask
    if contacts_dir is None:
        from vault_path import vault_root
        contacts_dir = vault_root() / "wiki" / "contacts"
    contacts_dir = Path(contacts_dir)
    db = crew_read._db()
    hist = seeded = 0
    with db._conn() as conn:
        for r in conn.execute("SELECT * FROM member_prefs WHERE ref != '' ORDER BY submitted_at, rowid").fetchall():
            hist += db_prefs.append_history(conn, r["ref"], r["kind"], r["response_id"],
                                            db._json.loads(r["payload"] or "{}"), r["submitted_at"])
        for path in sorted(contacts_dir.glob("*.md")):
            slug = path.stem
            c = prefs.contact_for_member(contacts_dir.parents[1], {"contact_slug": slug})
            read = (c or {}).get("card_read") or {}
            person = conn.execute("SELECT person_id FROM people WHERE contact_slug=?", (slug,)).fetchone()
            if not read or not person or conn.execute("SELECT 1 FROM crew_read WHERE ref=?", (person[0],)).fetchone():
                continue
            ref = person[0]
            last = conn.execute("SELECT COALESCE(MAX(id), 0) FROM crew_form_history WHERE ref=?", (ref,)).fetchone()[0]
            conn.execute(
                """INSERT INTO crew_read (ref, trait, line, read, last_history_id, updated_at, source)
                   VALUES (?,?,?,?,?, datetime('now'), 'seed')""",
                (ref, read.get("trait", ""), read.get("line", ""),
                 _strip_name(c.get("summary") or "", c.get("name") or ""), last))
            seeded += 1
    written = crew_read.catch_up(ask)
    with db._conn() as conn:
        missing = [r["ref"] for r in conn.execute(
            """SELECT DISTINCT h.ref FROM crew_form_history h
               LEFT JOIN crew_read r ON r.ref = h.ref WHERE r.ref IS NULL""")]
    print(f"history rows added: {hist}; reads seeded: {seeded}; reads written by model: {written}")
    if missing:
        print("no read for: " + ", ".join(missing))
        return 1
    return 0


if __name__ == "__main__":
    from vault_path import vault_root
    crew_read._db().init(vault_root() / "data" / "trips.db")
    sys.exit(main())
