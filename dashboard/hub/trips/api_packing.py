"""Packing-list routes.

Split from trips/api.py (Task 3 of the 2026-09-24 trips-split plan; Task 4
moved `packing_rank` and the `_PACKING_*` constants in here from the facade,
to keep api.py under 500 lines — tests that did `from trips.api import
packing_rank` still work, since this file's names are re-exported from
`trips.api` same as everything else it owns). See
dashboard/hub/tests/test_trips_facades.py.
"""

from __future__ import annotations

import os
from typing import Any

from flask import abort, jsonify, make_response, request

from checklists import db as checklists_db

from . import api as _api
from . import db, packing_import
from .db_items import _ITEM_CAPS, _clip, _name

checklists_db.after_delete.append(db.prune_packing_ticks)

# Sam's own lists, read straight out of checklists.db: everything /checklists
# files under "packing", plus the activity-specific lists (Rave, Beach, Snowboarding,
# Camera Gear) that sit beside them there. The CONTENTS are /checklists' and are
# never copied; the TICKS are the trip's own and live in trips.packing_ticks, so
# packing for Denver leaves the Toiletries list on /checklists untouched and the
# next trip starts from nothing. Withheld from the mirror (public_app._WITHHELD_PREFIXES):
# a guest's board has no business showing somebody else's toiletries, and the
# read-only gate would refuse the writes anyway.
_PACKING_CATEGORIES = ("packing", "activity")

# Reading order on the packing tab. The seed's ids no longer give it: Camera Gear
# is filed "activity" but packs on every trip, and it belongs above the first aid
# kit rather than after it. Anything not named here falls in after, by id.
# ponytail: matched on name, so a rename on /checklists drops that list to the
# tail — fine until a list is actually renamed, then move the order into the db.
_PACKING_ORDER = (
    "Travel", "Clothes", "Toiletries", "Tech Gear",
    "Miscellaneous", "Camera Accessories", "First Aid Kit",
)

# Not every trip is a beach trip. These three ride along only when the board asks
# for them, so they come back flagged and the tab decides whether to draw them.
_PACKING_OPTIONAL = ("Beach", "Snowboarding", "Rave")


def packing_rank(cl):
    """Sort key: the optional three last, then the declared order, then seed order."""
    try:
        named = _PACKING_ORDER.index(cl["name"])
    except ValueError:
        named = len(_PACKING_ORDER)
    return (cl["name"] in _PACKING_OPTIONAL, named, cl["id"])


# ── Crew packing: one tab for everyone ───────────────────────────────────────
# Prefix is /crew-packing, never /packing...: the public link withholds anything
# starting /trips/api/packing, so a name under it would 404 there.

HOST_KEY = "@host"   # contact slugs are kebab-case, so no guest can be this


def _stop(msg: str, code: int):
    abort(make_response(jsonify({"error": msg}), code))


def _packing_owner(write: bool = False) -> tuple[str, str, bool]:
    """(kind, member_key, writable) for this request, or aborts.

    Branches on app context, never on the key: the public link (GUEST) is the
    bound guest, Hub under view as is that guest read-only, plain Hub is Sam.
    A view-only account is a guest who may not write.
    A write by a read-only owner answers 403 when `write` is set.
    """
    if _api.is_guest():
        from .api_account import _bound_key
        key = (_bound_key() or "").strip()
        if not key:
            _stop("no member on this session", 403)
        owner = ("guest", key, not db.is_viewer_key(key))
    elif _api._preview_slug():
        owner = ("guest", _api._preview_slug(), False)
    else:
        owner = ("host", HOST_KEY, True)
    if write and not owner[2]:
        _stop("read-only preview", 403)
    # A cross-site form can only POST, and only a non-JSON body; anything else
    # cross-site is preflighted and refused (no CORS). DELETE carries no body.
    if write and request.method != "DELETE":
        from .api_intake import _cross_site
        if bad := _cross_site():
            abort(make_response(*bad))
    return owner


def _crew_body() -> Any:  # a dict; its fields are untrusted and checked by the db layer
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def _not_optional(name: str) -> str:
    """Refuse a host list name that would make it, or stop it being, one of the
    opt-in three: they are keyed by name, so a rename would flip it on every trip."""
    if name in _PACKING_OPTIONAL:
        _stop(f"{name} is an opt-in list name; pick another", 409)
    return name


def _bad(exc: Exception):
    return jsonify({"error": str(exc)}), 400


def _need_checklists():
    if checklists_db._db_path is None:
        _stop("checklists unavailable", 503)


def _host_list(cid: int) -> dict | None:
    """A /checklists list the tab may touch: packing or activity only."""
    cl = checklists_db.get_checklist(cid)
    return cl if cl and cl["category"] in _PACKING_CATEGORIES else None


def _host_item(iid: int) -> tuple[dict, dict] | None:
    """(list, item) for a host item id, when its list is a packing list."""
    with checklists_db._conn() as conn:
        row = conn.execute("SELECT checklist_id FROM checklist_items WHERE id = ?", (iid,)).fetchone()
    cl = _host_list(row["checklist_id"]) if row else None
    item = next((i for i in cl["items"] if i["id"] == iid), None) if cl else None
    return (cl, item) if cl and item else None


def _item_out(item: dict, checked: bool) -> dict:
    return {"id": item["id"], "text": item["text"], "qty": item.get("qty") or "",
            "note": item.get("note") or "", "section": item.get("section") or "",
            "checked": bool(checked)}


def _host_payload(trip_id: int) -> list[dict]:
    ticks, on = db.packing_ticks(trip_id), db.optional_on(trip_id)
    heads = [cl for cl in checklists_db.list_checklists() if cl["category"] in _PACKING_CATEGORIES]
    heads.sort(key=packing_rank)
    out = []
    for head in heads:
        full = checklists_db.get_checklist(head["id"])
        if not full:
            continue
        opt = full["name"] in _PACKING_OPTIONAL
        out.append({
            "id": full["id"], "name": full["name"], "optional": opt,
            "on": full["id"] in on if opt else True,
            "items": [_item_out(i, (full["id"], i["id"]) in ticks) for i in full["items"]],
        })
    return out


@_api.bp.route("/api/crew-packing/<int:trip_id>")
def api_crew_packing(trip_id):
    kind, key, writable = _packing_owner()
    if kind == "host":
        _need_checklists()
        return jsonify({"writable": True, "host": True, "lists": _host_payload(trip_id)})
    if writable and os.access(str(db._db_path), os.W_OK):  # a read-only copy still answers
        db.crew_seed_once(key, packing_import.STARTER)
    return jsonify({"writable": writable, "host": False,
                    "lists": [_list_out(l) for l in db.crew_lists(key, trip_id)]})


def _list_out(lst: dict) -> dict:
    return {"id": lst["id"], "name": lst["name"], "optional": False, "on": True,
            "items": lst.get("items", [])}


@_api.bp.route("/api/crew-packing/<int:trip_id>/lists", methods=["POST"])
def api_crew_list_add(trip_id):
    kind, key, _ = _packing_owner(write=True)
    try:
        if kind == "host":
            _need_checklists()
            cl = checklists_db.create_checklist({"name": _not_optional(_name(_crew_body().get("name"))), "category": "packing"})
            return jsonify(_list_out(cl)), 201
        return jsonify(_list_out(db.crew_list_create(key, _crew_body().get("name")))), 201
    except ValueError as e:
        return _bad(e)


@_api.bp.route("/api/crew-packing/<int:trip_id>/lists/<int:lid>", methods=["PATCH"])
def api_crew_list_rename(trip_id, lid):
    kind, key, _ = _packing_owner(write=True)
    try:
        if kind == "host":
            _need_checklists()
            name = _not_optional(_name(_crew_body().get("name")))
            cl = _host_list(lid)
            if not cl:
                return jsonify({"error": "not found"}), 404
            _not_optional(cl["name"])
            try:
                checklists_db.update_checklist(lid, {"name": name})
            except checklists_db.ProtectedChecklist:
                return jsonify({"error": "protected on /checklists"}), 409
            return jsonify({"id": lid, "name": name})
        got = db.crew_list_rename(key, lid, _crew_body().get("name"))
    except ValueError as e:
        return _bad(e)
    return (jsonify(got), 200) if got else (jsonify({"error": "not found"}), 404)


@_api.bp.route("/api/crew-packing/<int:trip_id>/lists/<int:lid>", methods=["DELETE"])
def api_crew_list_delete(trip_id, lid):
    kind, key, _ = _packing_owner(write=True)
    if kind == "host":
        _need_checklists()
        if not _host_list(lid):
            return jsonify({"error": "not found"}), 404
        try:
            checklists_db.delete_checklist(lid)
        except checklists_db.ProtectedChecklist:
            return jsonify({"error": "protected on /checklists"}), 409
        return jsonify({"deleted": 1})
    if not db.crew_list_delete(key, lid):
        return jsonify({"error": "not found"}), 404
    return jsonify({"deleted": 1})


@_api.bp.route("/api/crew-packing/<int:trip_id>/lists/<int:lid>/items", methods=["POST"])
def api_crew_item_add(trip_id, lid):
    kind, key, _ = _packing_owner(write=True)
    data = _crew_body()
    try:
        if kind == "host":
            _need_checklists()
            if not _host_list(lid):
                return jsonify({"error": "not found"}), 404
            text = _clip(data.get("text"), _ITEM_CAPS["text"])
            if not text:
                raise ValueError("an item needs text")
            item = checklists_db.add_item(lid, {k: _clip(data.get(k), _ITEM_CAPS[k]) for k in ("qty", "note", "section")} | {"text": text})
            return jsonify(_item_out(item, False)), 201
        item = db.crew_item_add(key, lid, data.get("text"), data.get("qty"), data.get("note"), data.get("section"))
    except ValueError as e:
        return _bad(e)
    return (jsonify(item), 201) if item else (jsonify({"error": "not found"}), 404)


@_api.bp.route("/api/crew-packing/<int:trip_id>/items/<int:iid>", methods=["PATCH"])
def api_crew_item_edit(trip_id, iid):
    kind, key, _ = _packing_owner(write=True)
    data = _crew_body()
    if "checked" in data and data["checked"] not in (0, 1):   # true/false or 1/0; bool("false") would tick
        return _bad(ValueError("checked must be true or false"))
    fields = {k: data[k] for k in _ITEM_CAPS if k in data}
    try:
        if kind == "host":
            _need_checklists()
            hit = _host_item(iid)
            if not hit:
                return jsonify({"error": "not found"}), 404
            cl, _item = hit
            fields = {k: _clip(v, _ITEM_CAPS[k]) for k, v in fields.items()}
            if "text" in fields and not fields["text"]:
                raise ValueError("an item needs text")
            # the text edit is to his own /checklists item, valid whether or not the trip still exists;
            # only the tick belongs to the trip
            if fields:
                checklists_db.update_item(cl["id"], iid, fields)
            if "checked" in data:
                try:
                    db.set_packing_tick(trip_id, cl["id"], iid, bool(data["checked"]))
                except LookupError:
                    return jsonify({"error": "not found"}), 404
            now = checklists_db.get_checklist(cl["id"])
            if now is None:  # the list went away between the write and this read
                return jsonify({"error": "not found"}), 404
            item = next(i for i in now["items"] if i["id"] == iid)
            return jsonify(_item_out(item, (cl["id"], iid) in db.packing_ticks(trip_id)))
        item = db.crew_item_update(key, iid, **fields)
        if item is None:
            return jsonify({"error": "not found"}), 404
        if "checked" in data:
            if db.crew_tick(key, trip_id, iid, bool(data["checked"])) is None:
                return jsonify({"error": "not found"}), 404
        item["checked"] = any(
            i["checked"] for l in db.crew_lists(key, trip_id) for i in l["items"] if i["id"] == iid)
        return jsonify(item)
    except ValueError as e:
        return _bad(e)


@_api.bp.route("/api/crew-packing/<int:trip_id>/items/<int:iid>", methods=["DELETE"])
def api_crew_item_delete(trip_id, iid):
    kind, key, _ = _packing_owner(write=True)
    if kind == "host":
        _need_checklists()
        hit = _host_item(iid)
        if not hit:
            return jsonify({"error": "not found"}), 404
        checklists_db.delete_item(hit[0]["id"], iid)
        return jsonify({"deleted": 1})
    if not db.crew_item_delete(key, iid):
        return jsonify({"error": "not found"}), 404
    return jsonify({"deleted": 1})


@_api.bp.route("/api/crew-packing/<int:trip_id>/lists/<int:lid>/reset", methods=["POST"])
def api_crew_reset(trip_id, lid):
    kind, key, _ = _packing_owner(write=True)
    if kind == "host":
        _need_checklists()
        if not _host_list(lid):
            return jsonify({"error": "not found"}), 404
        return jsonify({"cleared": db.clear_packing_ticks(trip_id, lid)})
    if not any(l["id"] == lid for l in db.crew_lists(key, trip_id)):
        return jsonify({"error": "not found"}), 404
    return jsonify({"cleared": db.crew_reset(key, trip_id, lid)})


@_api.bp.route("/api/crew-packing/<int:trip_id>/import", methods=["POST"])
def api_crew_import(trip_id):
    kind, key, _ = _packing_owner(write=True)
    data = _crew_body()
    try:
        parsed = packing_import.parse(data.get("content"), str(data.get("filename") or ""))
        title = _clip(data.get("name"), 120)
        lists = [(title or lst["name"], lst["items"]) for lst in parsed["lists"]]
        if kind != "host":
            ids = set(db.crew_import(key, lists))
            made = [_list_out(l) for l in db.crew_lists(key, trip_id) if l["id"] in ids]
        else:
            _need_checklists()
            names = [_not_optional(_name(n)) for n, _ in lists]
            made = []
            try:
                for name, (_n, items) in zip(names, lists):
                    cl = checklists_db.create_checklist({"name": name, "category": "packing"})
                    made.append(_list_out(cl))
                    checklists_db.add_items_bulk(cl["id"], [{k: _clip(i.get(k), _ITEM_CAPS[k]) for k in ("text", "section", "note")} for i in items])
            except Exception:
                # ponytail: two dbs' worth of transactions, so undo by hand; a crash mid-undo leaves a list
                for m in made:
                    checklists_db.delete_checklist(m["id"])
                raise
    except ValueError as e:      # includes packing_import.ImportError_
        return _bad(e)
    return jsonify({"lists": made, "kept": parsed["kept"], "cut": parsed["cut"]}), 201


def _host_only():
    kind, _key, _w = _packing_owner(write=True)
    if kind != "host":
        _stop("host only", 403)
    _need_checklists()


def _as_id(v) -> int | None:
    # a real int (not bool, not 3.9 / Infinity / 1e30) or an all-digit string, inside SQLite's 63 bits
    if isinstance(v, str) and v.isascii() and v.isdigit() and len(v) <= 19:   # int() refuses 4300+ digits with a 500
        v = int(v)
    return v if type(v) is int and 0 <= v < 2**63 else None


def _optional_list(lid: int) -> dict | None:
    cl = _host_list(lid)
    return cl if cl and cl["name"] in _PACKING_OPTIONAL else None


@_api.bp.route("/api/crew-packing/<int:trip_id>/optional/<int:lid>", methods=["PUT", "DELETE"])
def api_crew_optional(trip_id, lid):
    _host_only()
    if not _optional_list(lid):
        return jsonify({"error": "not found"}), 404
    try:
        db.set_optional(trip_id, lid, request.method == "PUT")
    except LookupError:
        return jsonify({"error": "not found"}), 404
    return jsonify({"id": lid, "on": request.method == "PUT"})


@_api.bp.route("/api/crew-packing/<int:trip_id>/optional/carry", methods=["POST"])
def api_crew_optional_carry(trip_id):
    _host_only()
    ids = _crew_body().get("ids")
    if not isinstance(ids, list):
        return _bad(ValueError("ids must be a list"))
    keep = [n for n in map(_as_id, ids) if n is not None and _optional_list(n)]   # a bad entry is skipped, never a 400 forever
    return jsonify({"written": db.optional_carry(trip_id, keep)})


@_api.bp.route("/api/reader-ticks/<int:trip_id>")
def api_reader_ticks(trip_id):
    _kind, key, writable = _packing_owner()
    # His settled car time per leg ("car" in a dayof scope), so a guest's day-of
    # card follows it until they set their own (Sam 2026-12-15: the public
    # board kept the old leave time after he set 2:30). Car times only.
    host = {} if key == "@host" else {
        s: {"car": v["car"]} for s, v in db.reader_ticks(trip_id, "@host").items()
        if s.startswith("dayof:") and "car" in v}
    return jsonify({"writable": writable, "ticks": db.reader_ticks(trip_id, key), "host": host})


@_api.bp.route("/api/reader-ticks/<int:trip_id>", methods=["PUT"])
def api_reader_tick_put(trip_id):
    _kind, key, _ = _packing_owner(write=True)
    data = _crew_body()
    try:
        db.set_reader_tick(trip_id, key, data.get("scope"), data.get("key"), data.get("value"))
    except LookupError:
        return jsonify({"error": "not found"}), 404
    except ValueError as e:
        return _bad(e)
    return jsonify({"ok": True})


@_api.bp.route("/api/reader-ticks/<int:trip_id>/carry", methods=["POST"])
def api_reader_carry(trip_id):
    _kind, key, _ = _packing_owner(write=True)
    return jsonify({"written": db.reader_carry(trip_id, key, _crew_body())})
