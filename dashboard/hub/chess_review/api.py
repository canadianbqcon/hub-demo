"""Chess review Hub blueprint. Routes under /chess/board/ serve the static Chesskit export;
/chess/api/ serves stored games and the win% model to the board."""

from __future__ import annotations

import copy
import functools
import json
import re
import urllib.error
from datetime import datetime, timezone
from pathlib import Path

import chess
from flask import Blueprint, abort, jsonify, render_template, send_from_directory

from chess_review import calibrate, db, rank
from sqlite_helpers import db_stamp

bp = Blueprint("chess_review", __name__, template_folder="frontend", static_folder="frontend/static",
               static_url_path="/chess/static")

BOARD_OUT = Path(__file__).resolve().parent / "board" / "out"
_BUILD_HINT = "board not built: cd chess_review/board && npm ci && npm run build"
_UUID = re.compile(r"[0-9a-f-]{8,64}")
_CC_USER = re.compile(r"[A-Za-z0-9_-]{1,50}")
_sess = None  # ponytail: one Maia session per Hub process, loaded on first use only when Maia is the active model


def _have_db() -> bool:
    p = db.path()
    return p is not None and p.exists()


@bp.route("/chess/board/", defaults={"path": ""})
@bp.route("/chess/board/<path:path>")
def board(path):
    if not (BOARD_OUT / "index.html").is_file():
        return _BUILD_HINT, 503
    # send_from_directory refuses anything that resolves outside BOARD_OUT
    for name in (path or "index.html", f"{path}.html", f"{path}/index.html"):
        if name and (BOARD_OUT / name).is_file():
            return send_from_directory(BOARD_OUT, name)
    abort(404)


@bp.route("/chess/")
def page():
    modules, connectors = [], {}
    try:  # shell context is cosmetic; the page still works without it
        from gaming.api import _connectors
        from hub_modules import MODULES as modules
        connectors = _connectors()
    except Exception:
        pass
    return render_template("chess.html", modules=modules, connectors=connectors)


@functools.lru_cache(maxsize=4096)
def _san(prev_fen: str, fen: str) -> str | None:
    """The move that turns prev_fen into fen, in SAN (position stores FENs, not moves)."""
    b = chess.Board(prev_fen)
    want = fen.split(" ")[0]
    for m in b.legal_moves:
        san = b.san(m)
        b.push(m)
        hit = b.board_fen() == want
        b.pop()
        if hit:
            return san
    return None


def _games(c, uuids: set[str]) -> dict:
    """One row per game the lists point at: what the side rail shows and where the board link lands."""
    if not uuids:
        return {}
    q = ",".join("?" * len(uuids))
    args = sorted(uuids)
    dec = {r[0]: r[1] for r in c.execute(
        f"SELECT game_uuid, ply FROM move_label WHERE deciding = 1 AND game_uuid IN ({q})", args)}  # noqa: S608  # only ? placeholders are interpolated, values bound
    why = {}
    for r in c.execute(f"SELECT game_uuid, kind, name FROM tag WHERE kind IN ('allowed', 'missed', 'hung-piece') "  # noqa: S608  # only ? placeholders are interpolated, values bound
                       f"AND name != 'unknown' AND game_uuid IN ({q}) ORDER BY id", args):
        why.setdefault(r[0], rank.label(r[1], r[2]))
    out = {}
    for g in c.execute(f"SELECT uuid, end_epoch, opp_rating, colour, family, time_class, result, end_reason, status "  # noqa: S608  # only ? placeholders are interpolated, values bound
                       f"FROM game WHERE uuid IN ({q})", args):
        u, ply, san = g["uuid"], dec.get(g["uuid"]), None
        if ply:
            f = [r[0] for r in c.execute("SELECT fen FROM position WHERE game_uuid = ? AND ply IN (?, ?) ORDER BY ply",
                                         (u, ply - 1, ply))]
            san = _san(*f) if len(f) == 2 else None
        if g["result"] == "loss" and g["end_reason"] == "timeout":
            w = "lost on time"
        elif g["status"] != "analyzed":
            w = "not analysed yet"
        elif not ply:
            w = "no single deciding move"
        else:
            w = why.get(u, "no motif tag")
        out[u] = {"d": datetime.fromtimestamp(g["end_epoch"], timezone.utc).date().isoformat(), "op": g["opp_rating"],
                  "c": "W" if g["colour"] == "white" else "B", "f": g["family"], "tc": g["time_class"],
                  "ply": ply, "san": san, "why": w}
    return out


_sum_memo = None  # (key, summary dict)


@bp.route("/chess/api/summary")
def summary():
    global _sum_memo
    if not _have_db():
        return jsonify({"empty": True})
    # The summary reads only chess.db (no request args, clock or other files), so its stamp, read before
    # the connection opens, is an exact key; an unreadable stamp skips the memo.
    stamp = db_stamp(db.path())
    key = (str(db.path()), stamp)
    m = _sum_memo
    if stamp is not None and m and m[0] == key:
        return jsonify(copy.deepcopy(m[1]))
    with db.conn() as c:
        out = rank.lists(c)
        res = {r[0]: r[1] for r in c.execute("SELECT result, count(*) FROM game GROUP BY result")}
        st = {r[0]: r[1] for r in c.execute("SELECT status, count(*) FROM game GROUP BY status")}
        rt = c.execute("SELECT rating FROM game WHERE time_class = 'rapid' AND rating IS NOT NULL "
                       "ORDER BY end_epoch DESC LIMIT 1").fetchone()
        pulled = c.execute("SELECT max(pulled_at) FROM game").fetchone()[0]
        # an analysis change = a full relabel (relabel --apply by hand, or calibrate's refit); the old
        # daily-refresh rows are not changes (commit_sha can't tell them apart while the judge edit is uncommitted)
        changes = c.execute("SELECT count(*) FROM judge_run WHERE note != 'chess-refresh'").fetchone()[0]
        games = _games(c, {u for r in out["decided"] + out["where"] for u in r["games"]})
    first, last = out.pop("range")
    out.update({"N": sum(res.values()), "W": res.get("win", 0), "L": res.get("loss", 0), "D": res.get("draw", 0),
                "first": first, "last": last, "rating": rt[0] if rt else None,
                "pulled_at": pulled, "status": {"analyzed": st.get("analyzed", 0), "failed": st.get("failed", 0),
                                                "pending": st.get("pulled", 0)}, "games": games, "changes": changes})
    if stamp is not None:
        _sum_memo = (key, copy.deepcopy(out))
    return jsonify(out)


@bp.route("/chess/api/model")
def model():
    if not _have_db():
        return jsonify({"k": calibrate.V0_K})
    with db.conn() as c:
        return jsonify({"k": calibrate.current(c)["k"]})


@bp.route("/chess/api/game/<uuid>")
def game(uuid):
    global _sess
    if not _UUID.fullmatch(uuid) or not _have_db():
        abort(404)
    with db.conn() as c:
        g = c.execute("SELECT uuid, pgn, colour, rating, opp_rating, status FROM game WHERE uuid = ?", (uuid,)).fetchone()
        if not g or g["status"] != "analyzed":
            abort(404)
        rows = c.execute("SELECT fen, eval FROM position WHERE game_uuid = ? ORDER BY ply", (uuid,)).fetchall()
        m = calibrate.current(c)
        if str(m["active"]).startswith("maia") and _sess is None:
            _sess = calibrate.maia_session()
        wins = calibrate.position_wins(c, uuid, m, _sess)
        labels = [dict(r) for r in c.execute(
            "SELECT ply, label, win_drop AS drop_, deciding FROM move_label WHERE game_uuid = ? ORDER BY ply", (uuid,))]
        tags = [dict(r) for r in c.execute(
            "SELECT kind, name, ply, pv, punished FROM tag WHERE game_uuid = ? ORDER BY id", (uuid,))]
    for ln in labels:
        ln["drop"] = ln.pop("drop_")
    return jsonify({"uuid": g["uuid"], "pgn": g["pgn"], "colour": g["colour"], "rating": g["rating"],
                    "opp_rating": g["opp_rating"], "fens": [r["fen"] for r in rows],
                    "positions": [json.loads(r["eval"]) for r in rows], "wins": wins, "labels": labels,
                    "deciding_ply": next((ln["ply"] for ln in labels if ln["deciding"]), None), "tags": tags})


@bp.route("/chess/api/chesscom/<user>/<year>/<month>")
def chesscom_month(user, year, month):
    """One chess.com monthly archive for the board's import dialog, fetched by the Hub. Cloudflare answers
    a browser's request to api.chess.com from this machine with a 403 challenge, while the Hub's own user
    agent gets through, and a page cannot set its user agent."""
    if not (_CC_USER.fullmatch(user) and re.fullmatch(r"[0-9]{4}", year) and re.fullmatch(r"[0-9]{2}", month)):
        abort(404)
    from chess_review import pull
    try:
        return jsonify(pull.fetch(f"https://api.chess.com/pub/player/{user}/games/{year}/{month}"))
    except urllib.error.HTTPError as e:
        try:
            body = json.loads(e.read() or b"{}")
        except ValueError:
            body = {}
        msg = body.get("message") if isinstance(body, dict) else None
        return jsonify({"message": msg or f"chess.com answered {e.code}"}), e.code
    except OSError:
        return jsonify({"message": "chess.com unreachable"}), 502
