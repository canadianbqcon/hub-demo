from __future__ import annotations

import json
import os

from flask import Blueprint, Response, jsonify, send_from_directory

from . import db

bp = Blueprint(
    "vault_map",
    __name__,
    template_folder="frontend",
    static_folder="frontend/static",
    url_prefix="/vault-map",
)

_FRONTEND_DIR = os.path.join(os.path.dirname(__file__), "frontend")


# ── Page ──────────────────────────────────────────────────────────────────────


@bp.route("/")
def index():
    # The interactive Miller-columns map: drill-right columns with lit ancestry,
    # click-only select, a terminal-leaf info panel, and the 10-bucket function
    # palette. Served as a static file (no Jinja) so the inline ${…} template
    # literals and CSS braces pass through untouched. It reads the live cache
    # from /vault-map/api/tree; populate that cache with POST /vault-map/api/refresh.
    return send_from_directory(_FRONTEND_DIR, "vault_map.html")


# ── API ───────────────────────────────────────────────────────────────────────


# Built once and handed back as the same string until rebuild() drops it: the cache only
# changes there. The app-wide ETag hook turns the unchanged body into a 304.
_tree_json: str | None = None
_WORDS = ("name", "node_kind", "node_function", "purpose", "mtime", "wiki_type", "ext")
_PLAIN = ("file_count", "size", "lines", "generated")


def _pack(rows: list[dict]) -> dict:
    """The tree as columns, 27 MB as one object per row and 6 MB like this. `up` is the row number
    of the parent (-1 for none), a text column holds places in `words`, and path, parent_path and
    depth are left out: treeOf() in vault_map.jsx rebuilds them from the parent row and the name.
    `paths` holds the few rows whose path is not parent/name. Rows come parents first (get_tree)."""
    at = {r["path"]: i for i, r in enumerate(rows)}
    words: dict[str, int] = {}
    up, paths = [], {}
    for i, r in enumerate(rows):
        p = r["parent_path"]
        up.append(at.get(p, -1))
        if r["path"] != (r["name"] if p in (None, ".") else f"{p}/{r['name']}"):
            paths[i] = r["path"]
    cols = {k: [None if r[k] is None else words.setdefault(r[k], len(words)) for r in rows] for k in _WORDS}
    cols |= {k: [r[k] for r in rows] for k in _PLAIN}
    return {"up": up, "paths": paths, "words": list(words), "cols": cols}


@bp.route("/api/tree", methods=["GET"])
def api_tree():
    global _tree_json
    if _tree_json is None:
        _tree_json = json.dumps(
            {"status": "ok", "count": db.node_count(), "word_cols": _WORDS, **_pack(db.get_tree())},
            separators=(",", ":"),
        )
    return Response(_tree_json, mimetype="application/json")


def rebuild() -> int:
    """Rewalk both repos into the cache and drop the served JSON. Also run daily
    by the scheduler's vault-map-refresh job, since a walk takes ~3 minutes."""
    global _tree_json
    count = db.refresh()
    _tree_json = None          # the only thing that can change the tree
    return count


@bp.route("/api/refresh", methods=["POST"])
def api_refresh():
    return jsonify({"status": "ok", "count": rebuild()})
