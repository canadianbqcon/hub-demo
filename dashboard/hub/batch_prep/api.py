from __future__ import annotations

from flask import Blueprint, jsonify, redirect, request

from . import db

# The storage map's data for Juniper & Co, under /batch/api/batch/storage/*. The page is
# /jc/#map (jc/frontend/static/map.jsx). The prep-day plan and the recipe scaling run in the
# browser (jc/frontend/static/board.jsx) and have no endpoint here.

bp = Blueprint("batch_prep", __name__, url_prefix="/batch")


def _ok(data):
    return jsonify({"status": "ok", "data": data})


def _err(message: str, code: int = 400):
    return jsonify({"status": "error", "message": message}), code


@bp.route("/")
def index():
    """The page is a tab of /jc/ now — see the module note above. 308 so
    bookmarks and the phone's home-screen shortcut still land right."""
    return redirect("/jc/#batch", code=308)


# ── Structured storage map (Phase D) ───────────────────────────────────────────
# The map view's live data: a four-level tree (area → unit → section → item) with
# full CRUD + up/down reorder. Every mutation returns the whole tree under
# {"tree": ...} so the frontend re-renders from authoritative state; adds also
# return {"new_id": ...}.

_KINDS = ("area", "unit", "section", "subsection", "item")


@bp.route("/api/batch/storage/tree")
def api_storage_tree():
    """The full structured storage tree (areas → units → sections → items)."""
    return _ok(db.get_storage_tree())


@bp.route("/api/batch/storage/<kind>", methods=["POST"])
def api_storage_add(kind: str):
    """Append a node of `kind` under parent_id (null for an area). Returns tree + new_id."""
    if kind not in _KINDS:
        return _err(f"unknown level: {kind}", 400)
    payload = request.get_json(silent=True) or {}
    parent_id = payload.get("parent_id")
    label = payload.get("label", "")
    if kind != "area" and not isinstance(parent_id, int):
        return _err("parent_id (int) required", 400)
    if not isinstance(label, str):
        return _err("label must be a string", 400)
    if kind == "item" and not label.strip():
        return _err("item text required", 400)
    try:
        data = db.add_node(kind, parent_id if kind != "area" else None, label)
        return jsonify({"status": "ok", "data": data, "id": data["new_id"]})   # "id": hubSave numbers its new row from it
    except ValueError as e:
        return _err(str(e), 400)


@bp.route("/api/batch/storage/<kind>/<int:node_id>", methods=["PUT"])
def api_storage_rename(kind: str, node_id: int):
    """Rename a node (label = name, or `text` for an item)."""
    if kind not in _KINDS:
        return _err(f"unknown level: {kind}", 400)
    payload = request.get_json(silent=True) or {}
    label = payload.get("label")
    if not isinstance(label, str):
        return _err("label (string) required", 400)
    if kind == "item" and not label.strip():
        return _err("item text can't be empty", 400)
    try:
        return _ok(db.rename_node(kind, node_id, label))
    except ValueError as e:
        return _err(str(e), 404)


@bp.route("/api/batch/storage/<kind>/<int:node_id>", methods=["DELETE"])
def api_storage_delete(kind: str, node_id: int):
    """Delete a node; its children cascade."""
    if kind not in _KINDS:
        return _err(f"unknown level: {kind}", 400)
    try:
        return _ok(db.delete_node(kind, node_id))
    except ValueError as e:
        return _err(str(e), 404)


@bp.route("/api/batch/storage/<kind>/<int:node_id>/move", methods=["POST"])
def api_storage_move(kind: str, node_id: int):
    """Reorder a node up/down within its parent (sort_order swap)."""
    if kind not in _KINDS:
        return _err(f"unknown level: {kind}", 400)
    payload = request.get_json(silent=True) or {}
    direction = payload.get("direction")
    if direction not in ("up", "down"):
        return _err("direction must be 'up' or 'down'", 400)
    try:
        return _ok(db.move_node(kind, node_id, direction))
    except ValueError as e:
        return _err(str(e), 400)


@bp.route("/api/batch/storage/item/<int:item_id>/note", methods=["PUT"])
def api_storage_item_note(item_id: int):
    """Set an item's note (the small grey detail under its name)."""
    payload = request.get_json(silent=True) or {}
    note = payload.get("note", "")
    if not isinstance(note, str):
        return _err("note must be a string", 400)
    try:
        return _ok(db.set_item_note(item_id, note))
    except ValueError as e:
        return _err(str(e), 404)


@bp.route("/api/batch/storage/item/<int:item_id>/reparent", methods=["POST"])
def api_storage_item_reparent(item_id: int):
    """Move an item to another section."""
    payload = request.get_json(silent=True) or {}
    section_id = payload.get("section_id")
    before_id = payload.get("before_id")
    if not isinstance(section_id, int):
        return _err("section_id (int) required", 400)
    if before_id is not None and not isinstance(before_id, int):
        return _err("before_id must be an int", 400)
    try:
        return _ok(db.reparent_item(item_id, section_id, before_id))
    except ValueError as e:
        return _err(str(e), 400)


@bp.route("/api/batch/storage/item/<int:item_id>/refill", methods=["PUT"])
def api_storage_item_refill(item_id: int):
    """Set the back-stock shelf a lowboy item is refilled from (null clears it)."""
    payload = request.get_json(silent=True) or {}
    section_id = payload.get("section_id")
    if section_id is not None and not isinstance(section_id, int):
        return _err("section_id must be an int or null", 400)
    try:
        return _ok(db.set_item_refill(item_id, section_id))
    except ValueError as e:
        return _err(str(e), 400)
