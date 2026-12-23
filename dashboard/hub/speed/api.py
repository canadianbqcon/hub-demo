"""Routes for the slow list: POST /speed/api/record, GET /speed/api/entries, GET /speed/api/limits."""

from __future__ import annotations

import sqlite3

from flask import Blueprint, jsonify, request

from . import db

bp = Blueprint("speed", __name__, url_prefix="/speed")


@bp.route("/api/record", methods=["POST"])
def api_record():
    """One record, or {"records": [...]}. 400 stores nothing; 503 tells the browser to keep it and try later."""
    body = request.get_json(silent=True)
    recs = body["records"] if isinstance(body, dict) and "records" in body else [body]
    try:
        conn = db.connect()
        try:
            return jsonify({"ok": True, "slow": db.record_all(conn, recs)})
        finally:
            conn.close()
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except sqlite3.Error:
        return jsonify({"error": "unavailable"}), 503


@bp.route("/api/entries")
def api_entries():
    try:
        conn = db.connect()
        try:
            return jsonify({"entries": db.entries(conn)})
        finally:
            conn.close()
    except sqlite3.Error:
        return jsonify({"error": "unavailable"}), 503


@bp.route("/api/limits")
def api_limits():
    return jsonify(db.LIMITS)
