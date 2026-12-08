"""Ores, ZapQuake, Compare and Guide tabs for /clash (build clash-hub-sources). Routes attach to api.bp; api.py imports this module at its bottom."""

from __future__ import annotations

import json
from functools import cache
from pathlib import Path

from flask import jsonify, request

from . import compare, db, meta, ores, zapquake
from .api import _shell, _tag, bp
from .war_pages import _age

TOOL_PAGES = ("ores", "zapquake", "compare", "guide", "meta")


def _base(c):
    """The account picker every tab's bar needs: picked village (or the first) plus all villages.
    These tabs read the village export, so the bar's age is the last export's."""
    acct = _tag(c, request.args.get("tag"))
    at = acct["last_export_ts"] if acct else None
    return acct, {"account": dict(acct) if acct else None, "accounts": db.accounts(c), "ok_at": at, "age_secs": _age(at), "banner": None}


@bp.route("/ores")
def ores_page():
    return _shell("ores")


@bp.route("/zapquake")
def zapquake_page():
    return _shell("zapquake")


@bp.route("/compare")
def compare_page():
    return _shell("compare")


@bp.route("/guide")
def guide_page():
    return _shell("guide")


@bp.route("/meta")
def meta_page():
    return _shell("meta")


@bp.route("/api/ores")
def api_ores():
    with db.conn() as c:
        acct, out = _base(c)
        if acct:
            out.update(settings=ores.settings(c, acct["tag"]), plan=ores.plan(c, acct["tag"]))
        return jsonify(out)


@bp.route("/api/ores", methods=["PUT"])
def api_ores_put():
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or not isinstance(body.get("tag"), str):
        return jsonify(error="body must be an object with a village tag"), 400
    tag = body.pop("tag")
    with db.conn() as c:
        try:
            return jsonify(ores.save(c, tag, body))
        except KeyError:
            return jsonify(error="unknown village"), 404
        except ValueError as e:
            return jsonify(error=str(e)), 400


@bp.route("/api/zapquake")
def api_zapquake():
    """Data only; the browser runs the math (zq-engine.js). Unknown tag falls back to the first village, like the picker."""
    with db.conn() as c:
        acct, out = _base(c)
        if acct:
            out["zd"] = zapquake.data(c, acct["tag"])
        return jsonify(out)


@bp.route("/api/compare")
def api_compare():
    """Every village at one as_of, so running timers and export ages line up."""
    with db.conn() as c:
        out = _base(c)[1]
        out["as_of"] = db.now()
        out["villages"] = compare.villages(c, out["as_of"])
        return jsonify(out)


@cache
def _rush_bible():
    return json.loads((Path(__file__).with_name("rush_bible.json")).read_text())


@bp.route("/api/guide")
def api_guide():
    """CallMeTee's Rush Bible as structured entries plus the picked village's TH, so its band lights up."""
    with db.conn() as c:
        acct, out = _base(c)
        out.update(guide=_rush_bible(), th=acct["th_level"] if acct else None)
        return jsonify(out)


@bp.route("/api/meta")
def api_meta():
    """One Town Hall's attack-army meta. An unusable `th` falls back to the picked village's Town Hall, else 18.
    The bar's age is the shown snapshot's pull time, not the village export's."""
    with db.conn() as c:
        acct, out = _base(c)
        try:
            th = int(request.args.get("th", ""))
        except ValueError:
            th = 0
        if not 9 <= th <= 19:
            th = acct["th_level"] if acct and 9 <= (acct["th_level"] or 0) <= 19 else 18
        v = meta.view(c, th)
        out.update(v, ok_at=v.pop("fetched_at"))
        out["age_secs"] = _age(out["ok_at"])
        return jsonify(out)
