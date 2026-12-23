from __future__ import annotations

from pathlib import Path

from sqlite_helpers import connect as sqlite_connect

# The storage map behind /jc/#map, and the work.db connection /jc/ and /work/ share.
# work.db is not owned by this module: its schema lives in db/migrations/work/
# (warehouse contract). This module only opens connections and runs queries; it
# never CREATEs or migrates.
_db_path: Path | None = None


def init(db_path: Path) -> None:
    """Point the module at work.db. Called once at app startup with data/work.db.

    Unlike jobs/vault_map, this module does NOT bootstrap a schema here — work.db
    already exists and is migrated via `python db/migrate.py up work`.
    """
    global _db_path
    if not db_path.exists():
        raise FileNotFoundError(
            f"work.db not found at {db_path}; run db/migrate.py up work"
        )
    _db_path = db_path


def _conn():
    return sqlite_connect(_db_path, "batch_prep.db")


# ── Structured storage map (Phase D, revived 2026-06-20) ───────────────────────
# A four-level tree (area → unit → section → item) replacing the free-text blob on
# the map view. The blob (storage_note) is kept as the seed source + archive; this
# layer is the live one. `get_storage_tree` reads the whole thing in four ordered
# queries (assembled in Python — the tree is tiny); the CRUD helpers are generic
# over the four levels via _LEVELS so add/rename/delete/reorder isn't written four
# times. Reordering is sort_order swap with the adjacent same-parent sibling
# (the up/down arrows). Every mutation returns the full tree so the frontend always
# re-renders from authoritative state.

# kind → (table, parent column or None for the root, label column). The parent
# column ties a row to its container and scopes both "next sort_order" and the
# reorder sibling set. Whitelisted here so table/column names never come from input.
_LEVELS = {
    "area": ("storage_area", None, "name"),
    "unit": ("storage_unit", "area_id", "name"),
    "section": ("storage_section", "unit_id", "name"),
    # a subsection IS a section — same table, hung off another section instead of
    # off the unit. The separate kind exists so add/reorder scope to the right
    # parent column; nesting depth is unbounded (migration 018).
    "subsection": ("storage_section", "parent_id", "name"),
    "item": ("storage_item", "section_id", "text"),
}

# kind → the table its parent lives in (FK existence checks). Not derivable by
# index any more, since section and subsection share a table.
_PARENT_TABLE = {
    "unit": "storage_area",
    "section": "storage_unit",
    "subsection": "storage_section",
    "item": "storage_section",
}


def get_storage_tree() -> dict:
    """The whole storage tree as nested areas → units → sections → items.

    Each node carries its id + label; items also carry `note`. Empty branches are
    kept (a unit with no sections, a section with no items) so the editor can show
    and fill them. Blank-named units/sections are passthroughs — the frontend draws
    them without a sub-header but still lets you name them.
    """
    with _conn() as conn:
        areas = [
            {"id": r["id"], "name": r["name"], "units": []}
            for r in conn.execute(
                "SELECT id, name FROM storage_area ORDER BY sort_order, id"
            ).fetchall()
        ]
        units = {
            r["id"]: {"id": r["id"], "name": r["name"], "area_id": r["area_id"], "sections": []}
            for r in conn.execute(
                "SELECT id, area_id, name FROM storage_unit ORDER BY sort_order, id"
            ).fetchall()
        }
        sections = {
            r["id"]: {
                "id": r["id"], "name": r["name"], "unit_id": r["unit_id"],
                "parent_id": r["parent_id"], "items": [], "sections": [],
            }
            for r in conn.execute(
                "SELECT id, unit_id, parent_id, name FROM storage_section"
                " ORDER BY sort_order, id"
            ).fetchall()
        }
        items = conn.execute(
            "SELECT id, section_id, text, note, refill_section_id FROM storage_item ORDER BY sort_order, id"
        ).fetchall()

    for it in items:
        sec = sections.get(it["section_id"])
        if sec is not None:
            sec["items"].append({"id": it["id"], "text": it["text"], "note": it["note"],
                                 "refill": it["refill_section_id"]})
    area_by_id = {a["id"]: a for a in areas}
    # preserve query order (already sort_order, id) when threading children up.
    # Sections nest (migration 018): a row with a parent_id hangs off that
    # section, one without hangs off its unit. The dicts are threaded in place,
    # so a child appended here is already visible inside its parent's payload.
    for sec in sections.values():
        node = {k: sec[k] for k in ("id", "name", "items", "sections")}
        sec["payload"] = node
    for sec in sections.values():
        parent = sections.get(sec["parent_id"]) if sec["parent_id"] else None
        if parent is not None:
            parent["payload"]["sections"].append(sec["payload"])
            continue
        unit = units.get(sec["unit_id"])
        if unit is not None:
            unit["sections"].append(sec["payload"])
    for unit in units.values():
        area = area_by_id.get(unit["area_id"])
        if area is not None:
            area["units"].append({k: unit[k] for k in ("id", "name", "sections")})
    return {"areas": areas}


def _level(kind: str):
    """Resolve a kind to (table, parent_col, label_col); raise on an unknown kind."""
    if kind not in _LEVELS:
        raise ValueError(f"unknown storage level: {kind}")
    return _LEVELS[kind]


def add_node(kind: str, parent_id: int | None, label: str = "") -> dict:
    """Append a node of `kind` under `parent_id` (None for an area). Returns
    {"tree": ..., "new_id": id}. sort_order is max(sibling)+1 so it lands last."""
    table, parent_col, label_col = _level(kind)
    with _conn() as conn:
        if parent_col is None:
            nxt = conn.execute(
                f"SELECT COALESCE(MAX(sort_order), -1) + 1 FROM {table}"
            ).fetchone()[0]
            cur = conn.execute(
                f"INSERT INTO {table}({label_col}, sort_order) VALUES(?, ?)",
                (label, nxt),
            )
        else:
            if conn.execute(
                f"SELECT 1 FROM {_parent_table(kind)} WHERE id = ?", (parent_id,)
            ).fetchone() is None:
                raise ValueError(f"{kind} parent {parent_id} not found")
            nxt = conn.execute(
                f"SELECT COALESCE(MAX(sort_order), -1) + 1 FROM {table} WHERE {parent_col} = ?",
                (parent_id,),
            ).fetchone()[0]
            if kind == "subsection":
                # unit_id is NOT NULL and stays populated on nested rows too — it
                # is what scopes a whole branch to its fixture. Inherit the
                # parent section's.
                unit_id = conn.execute(
                    "SELECT unit_id FROM storage_section WHERE id = ?", (parent_id,)
                ).fetchone()["unit_id"]
                cur = conn.execute(
                    f"INSERT INTO {table}(unit_id, {parent_col}, {label_col}, sort_order)"
                    " VALUES(?, ?, ?, ?)",
                    (unit_id, parent_id, label, nxt),
                )
            else:
                cur = conn.execute(
                    f"INSERT INTO {table}({parent_col}, {label_col}, sort_order) VALUES(?, ?, ?)",
                    (parent_id, label, nxt),
                )
        new_id = cur.lastrowid
    return {"tree": get_storage_tree(), "new_id": new_id}


def _parent_table(kind: str) -> str:
    """The table of `kind`'s parent level (for FK existence checks)."""
    return _PARENT_TABLE[kind]


def rename_node(kind: str, node_id: int, label: str) -> dict:
    """Set a node's label (name, or `text` for an item). Returns the full tree."""
    table, _parent_col, label_col = _level(kind)
    with _conn() as conn:
        cur = conn.execute(
            f"UPDATE {table} SET {label_col} = ? WHERE id = ?", (label, node_id)
        )
        if cur.rowcount == 0:
            raise ValueError(f"{kind} {node_id} not found")
    return {"tree": get_storage_tree()}


def set_item_note(item_id: int, note: str) -> dict:
    """Set an item's note field. Returns the full tree."""
    with _conn() as conn:
        cur = conn.execute(
            "UPDATE storage_item SET note = ? WHERE id = ?", (note, item_id)
        )
        if cur.rowcount == 0:
            raise ValueError(f"item {item_id} not found")
    return {"tree": get_storage_tree()}


def delete_node(kind: str, node_id: int) -> dict:
    """Delete a node; children cascade (FK ON DELETE CASCADE). Returns the tree."""
    table, _parent_col, _label_col = _level(kind)
    with _conn() as conn:
        cur = conn.execute(f"DELETE FROM {table} WHERE id = ?", (node_id,))
        if cur.rowcount == 0:
            raise ValueError(f"{kind} {node_id} not found")
    return {"tree": get_storage_tree()}


def move_node(kind: str, node_id: int, direction: str) -> dict:
    """Reorder a node up/down by swapping sort_order with its adjacent same-parent
    sibling. No-op (still returns the tree) at the end of the list. Returns the tree."""
    if direction not in ("up", "down"):
        raise ValueError("direction must be 'up' or 'down'")
    table, parent_col, _label_col = _level(kind)
    with _conn() as conn:
        row = conn.execute(
            "SELECT id, sort_order"
            + (f", {parent_col}" if parent_col else "")
            + f" FROM {table} WHERE id = ?",
            (node_id,),
        ).fetchone()
        if row is None:
            raise ValueError(f"{kind} {node_id} not found")
        my_order = row["sort_order"]
        # the adjacent sibling: nearest smaller sort_order (up) or larger (down),
        # scoped to the same parent. ties on sort_order break by id in the same
        # direction so repeated taps always make progress.
        if direction == "up":
            cmp, order_dir = "<", "DESC"
        else:
            cmp, order_dir = ">", "ASC"
        where = f"(sort_order {cmp} ? OR (sort_order = ? AND id {cmp} ?))"
        params: list = [my_order, my_order, node_id]
        if parent_col:
            where = f"{parent_col} = ? AND " + where
            params = [row[parent_col]] + params
        if kind == "section":
            # top-level sections only — a unit's nested rows share its unit_id but
            # are not siblings of the shelves hanging directly off it.
            where = "parent_id IS NULL AND " + where
        sib = conn.execute(
            f"SELECT id, sort_order FROM {table} WHERE {where} "
            f"ORDER BY sort_order {order_dir}, id {order_dir} LIMIT 1",
            params,
        ).fetchone()
        if sib is not None:
            # swap their sort_order values
            conn.execute(
                f"UPDATE {table} SET sort_order = ? WHERE id = ?",
                (sib["sort_order"], node_id),
            )
            conn.execute(
                f"UPDATE {table} SET sort_order = ? WHERE id = ?",
                (my_order, sib["id"]),
            )
    return {"tree": get_storage_tree()}


def reparent_item(item_id: int, section_id: int, before_id: int | None = None) -> dict:
    """Move an item to another section (or within its own), landing just before
    `before_id` when that item is in the target section, else at the end.
    Returns the tree."""
    with _conn() as conn:
        if conn.execute(
            "SELECT 1 FROM storage_item WHERE id = ?", (item_id,)
        ).fetchone() is None:
            raise ValueError(f"item {item_id} not found")
        if conn.execute(
            "SELECT 1 FROM storage_section WHERE id = ?", (section_id,)
        ).fetchone() is None:
            raise ValueError(f"section {section_id} not found")
        order = [r[0] for r in conn.execute(
            "SELECT id FROM storage_item WHERE section_id = ? AND id != ? ORDER BY sort_order, id",
            (section_id, item_id),
        )]
        at = order.index(before_id) if before_id in order else len(order)
        order.insert(at, item_id)
        conn.execute("UPDATE storage_item SET section_id = ? WHERE id = ?", (section_id, item_id))
        conn.executemany("UPDATE storage_item SET sort_order = ? WHERE id = ?",
                         [(i, iid) for i, iid in enumerate(order)])
    return {"tree": get_storage_tree()}


def set_item_refill(item_id: int, section_id: int | None) -> dict:
    """Set (or clear, with None) the back-stock shelf a lowboy item is refilled from."""
    with _conn() as conn:
        if section_id is not None and conn.execute(
            "SELECT 1 FROM storage_section WHERE id = ?", (section_id,)
        ).fetchone() is None:
            raise ValueError(f"section {section_id} not found")
        cur = conn.execute(
            "UPDATE storage_item SET refill_section_id = ? WHERE id = ?", (section_id, item_id)
        )
        if cur.rowcount == 0:
            raise ValueError(f"item {item_id} not found")
    return {"tree": get_storage_tree()}
