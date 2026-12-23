"""Per-application company research."""
from __future__ import annotations

from .db_core import _conn, _touch_app


# ── Company research ──────────────────────────────────────────────────────────


def list_research(app_id: int) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT * FROM company_research WHERE application_id = ? ORDER BY category, id",
            (app_id,),
        ).fetchall()
    return [dict(r) for r in rows]


def create_research(app_id: int, data: dict) -> dict:
    """Write one research row, keyed on (application_id, category, subcategory).

    Upsert, not insert: a re-run of Stage 2 (or a second session researching the
    same application) overwrites its own subcategory instead of stacking a
    duplicate row beside it. Migration 006 owns the unique index this relies on.
    """
    category = data.get("category", "general")
    subcategory = data.get("subcategory", "") or ""
    with _conn() as conn:
        conn.execute(
            """INSERT INTO company_research (application_id, category, subcategory, content)
               VALUES (?, ?, ?, ?)
               ON CONFLICT (application_id, category, subcategory)
               DO UPDATE SET content = excluded.content""",
            (app_id, category, subcategory, data.get("content", "")),
        )
        row = conn.execute(
            """SELECT * FROM company_research
               WHERE application_id = ? AND category = ? AND subcategory = ?""",
            (app_id, category, subcategory),
        ).fetchone()
        _touch_app(conn, app_id)
    return dict(row)


def delete_research(item_id: int) -> None:
    with _conn() as conn:
        conn.execute("DELETE FROM company_research WHERE id = ?", (item_id,))
