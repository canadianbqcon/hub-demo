"""Routes for the slow list: POST /speed/api/record, GET /speed/api/entries, GET /speed/api/limits.
And for the phone's float rows: POST /speed/api/phone-float."""

from __future__ import annotations

import json
import sqlite3

from flask import Blueprint, jsonify, request

from . import db, phone_float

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


@bp.route("/api/phone-float", methods=["POST"])
def api_phone_float():
    """One row from the phone's recorder. Refused on type (415), then on size (413), before anything is
    parsed; 400 and 429 store nothing; 503 tells the phone to keep a fault and try later."""
    if request.mimetype != "application/json":
        return jsonify({"error": "send application/json"}), 415
    # one byte past the limit: a body with no declared length is cut off there without a word, so the count is what tells
    request.max_content_length = phone_float.BODY_MAX + 1
    raw = request.get_data()
    if len(raw) > phone_float.BODY_MAX:
        return jsonify({"error": "too large"}), 413
    try:
        row = phone_float.check(json.loads(raw))
    except (ValueError, RecursionError) as e:  # nested too deep, on a Python whose json still recurses
        return jsonify({"error": str(e)}), 400
    try:
        conn = db.connect()
        try:
            rid = phone_float.save(conn, row)
        finally:
            conn.close()
    except phone_float.Capped:
        return jsonify({"error": "capped"}), 429
    except sqlite3.Error:
        return jsonify({"error": "unavailable"}), 503
    if row["kind"] == "fault":
        phone_float.tell()
    return jsonify({"ok": True, "id": rid})
