"""Tags per game (spec Pipeline 5).

Every game: opening family, colour, time class. Deciding move of a loss only: phase, the motifs
his move allowed (cook.py with his move as mainline[0], the engine's reply line as the solution,
solver = opponent), the motifs he missed (the move before, his best line, solver = him),
hung-piece by static exchange, and clock. Mate tags come from the engine's mate score.
"""

from __future__ import annotations

import io
import json
import re

import chess
import chess.pgn

from chess_review import cook
from chess_review.deciding import elapsed
from chess_review.divider import phase
from chess_review.see import see

# cook tags that name a motif in the line; the rest (length, endgame type, advantage...) are dropped
MOTIFS = {
    "fork", "skewer", "pin", "discoveredAttack", "deflection", "attraction", "hangingPiece", "trappedPiece",
    "doubleCheck", "xRayAttack", "interference", "intermezzo", "capturingDefender", "clearance", "sacrifice",
    "exposedKing", "smotheredMate", "backRankMate", "anastasiaMate", "hookMate", "arabianMate", "bodenMate",
    "doubleBishopMate", "dovetailMate",
}
NEEDS_SECOND_MOVE = 4   # mainline[0] + solver, reply, solver: fork, skewer, deflection, trapped piece read that far
HUNG_DROP = 10.0
FAST = 5.0              # seconds


def _puzzle(board: chess.Board, first: chess.Move, pv: list[str]) -> cook.Puzzle:
    g = chess.pgn.Game()
    g.setup(board)
    node = g.add_main_variation(first)
    b = board.copy(stack=False)
    b.push(first)
    for u in pv:
        m = chess.Move.from_uci(u)
        if m not in b.legal_moves:
            break
        node = node.add_main_variation(m)
        b.push(m)
    return cook.Puzzle(id="", game=g, cp=0)


def motifs(board: chess.Board, first: chess.Move, reply: dict) -> list[str]:
    """Motif names in the line board -> first -> reply's best PV, solver = the side replying.
    Mate from the engine's mate score; 'unknown' when the line is too short to read and shows nothing."""
    line = reply["lines"][0] if reply.get("lines") else {}
    pv = line.get("pv", [])
    p = _puzzle(board, first, pv)
    found = [t for t in cook.cook(p) if t in MOTIFS] if len(p.mainline) >= 2 else []
    mate = line.get("mate")
    solver_white = board.turn == chess.BLACK  # the side to move after first
    if mate and (mate > 0) == solver_white:
        found.insert(0, f"mateIn{min(abs(mate), 5)}")
    if not found and len(p.mainline) < NEEDS_SECOND_MOVE:
        found = ["unknown"]
    return found


def _increment(tc: str) -> float | None:
    m = re.fullmatch(r"(\d+)(?:\+(\d+))?", tc or "")
    return float(m.group(2) or 0) if m else None


def game_tags(row) -> list[dict]:
    t = [{"kind": "opening", "name": row["family"]}, {"kind": "colour", "name": row["colour"]},
         {"kind": "time-class", "name": row["time_class"]}]
    if row["result"] == "loss" and row["end_reason"] == "timeout":
        t.append({"kind": "clock", "name": "timeout"})
    return t


def deciding_tags(row, evals: list[dict], ply: int) -> list[dict]:
    """Move tags for his move that produced position ply. evals[p] is the PositionEval at ply p."""
    game = chess.pgn.read_game(io.StringIO(row["pgn"]))
    if game is None:
        raise ValueError("no game in PGN")
    nodes = list(game.mainline())
    moves = [n.move for n in nodes]
    before = game.board()
    for m in moves[: ply - 1]:
        before.push(m)
    his = moves[ply - 1]
    after = before.copy()
    after.push(his)
    fen = before.fen()
    out = [{"kind": "phase", "name": phase(after), "ply": ply, "fen": fen}]

    reply = evals[ply]
    pv = (reply.get("lines") or [{}])[0].get("pv", [])
    punished = int(len(moves) > ply and bool(pv) and moves[ply].uci() == pv[0])
    for name in motifs(before, his, reply):
        out.append({"kind": "allowed", "name": name, "ply": ply, "fen": fen, "pv": " ".join(pv), "punished": punished})

    if ply >= 2:
        root = before.copy()
        opp = root.pop()
        best = evals[ply - 1]
        bpv = (best.get("lines") or [{}])[0].get("pv", [])
        if bpv and bpv[0] != his.uci():
            for name in motifs(root, opp, best):
                out.append({"kind": "missed", "name": name, "ply": ply, "fen": fen, "pv": " ".join(bpv)})

    if see(before, his) < 0 and (row.get("drop") or 0) >= HUNG_DROP:
        moved = before.piece_type_at(his.from_square)
        assert moved is not None  # his move is legal, so a piece stands on its from-square
        piece = chess.piece_name(moved)
        took = int(len(moves) > ply and moves[ply].to_square == his.to_square and after.is_capture(moves[ply]))
        out.append({"kind": "hung-piece", "name": piece, "ply": ply, "fen": fen, "punished": took})

    inc = _increment(row["time_control"])
    if inc is not None:
        prev = nodes[ply - 3].clock() if ply >= 3 else float(row["time_control"].split("+")[0])
        el = elapsed(prev, nodes[ply - 1].clock(), inc)
        if el is None:
            out.append({"kind": "clock", "name": "unknown", "ply": ply})
        elif el < FAST:
            out.append({"kind": "clock", "name": "move-under-5s", "ply": ply})
    return out


def tag_game(conn, uuid: str, labels: list[dict], deciding_ply: int | None = None,
             evals: list[dict] | None = None) -> list[dict]:
    """Every tag for one game. labels: this game's judge output ({ply, label, drop}); evals default to the stored ones
    (pass the 4x re-run evals for the deciding positions to use them)."""
    row = dict(conn.execute("SELECT * FROM game WHERE uuid = ?", (uuid,)).fetchone())
    tags = game_tags(row)
    if deciding_ply is None:
        return tags
    if evals is None:
        evals = [json.loads(e) for (e,) in conn.execute("SELECT eval FROM position WHERE game_uuid = ? ORDER BY ply", (uuid,))]
    row["drop"] = next((ln["drop"] for ln in labels if ln["ply"] == deciding_ply), None)
    return tags + deciding_tags(row, evals, deciding_ply)


def write_all(conn, labels: dict, deciding: dict, tags: dict, judge_run: dict | None = None,
              only: set | None = None, also=None) -> None:
    """Replace the move_label and tag rows of every game (or of the uuids in only) and add the
    judge_run row when given, in one transaction; also(conn), when given, writes inside it too."""
    with conn:
        if also is not None:
            also(conn)
        if only is None:
            conn.execute("DELETE FROM move_label")
            conn.execute("DELETE FROM tag")
        else:
            conn.executemany("DELETE FROM move_label WHERE game_uuid = ?", [(u,) for u in only])
            conn.executemany("DELETE FROM tag WHERE game_uuid = ?", [(u,) for u in only])
        conn.executemany(
            "INSERT INTO move_label (game_uuid, ply, label, win_drop, deciding) VALUES (?, ?, ?, ?, ?)",
            [(u, ln["ply"], ln["label"], ln["drop"], int(deciding.get(u) == ln["ply"])) for u, ls in labels.items() for ln in ls])
        conn.executemany(
            "INSERT INTO tag (game_uuid, kind, name, ply, fen, pv, punished) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [(u, t["kind"], t["name"], t.get("ply"), t.get("fen"), t.get("pv"), t.get("punished"))
             for u, ts in tags.items() for t in ts])
        if judge_run is not None:
            conn.execute(
                "INSERT INTO judge_run (ran_at, judge, commit_sha, model, params, labels_changed, deciding_changed, tags_changed, note) "
                "VALUES (:ran_at, :judge, :commit_sha, :model, :params, :labels_changed, :deciding_changed, :tags_changed, :note)",
                {"commit_sha": "", "labels_changed": 0, "deciding_changed": 0, "tags_changed": 0, "note": "", **judge_run})
