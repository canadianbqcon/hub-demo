"""Win% model calibration (spec Pipeline 3).

Candidates, each scored as White win% per position against the game result:
  v0           Chesskit / lichess curve, k = 0.00368208
  lichess-fit  the same curve with k fit by logistic regression on his games
  maia3-5m+N   Maia-3 5M ONNX value head (W + D/2 for the side to move), both ratings + N, N in 0/200/400/600
Games are split by end time: fit and pick on the oldest 80%, score once on the newest 20%. Each game
weighs the same (positions per game averaged); terminal positions are left out (their value is exact).
The pick must beat v0's held-out Brier or v0 stays. Every run writes one win_model row; the newest is active.
It then relabels every game under the new model (the daily refresh only labels new games), holding the
engine lock for the whole run: when a refresh or engine pass holds it, nothing is saved.

    python3 -m chess_review.calibrate [--db PATH] [--no-maia]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # dashboard/: vault_path, sqlite_helpers

import chess  # noqa: E402

from chess_review import db  # noqa: E402

V0_K = 0.00368208
TRAIN = 0.8
OFFSETS = (0, 200, 400, 600)
MAIA_URL = "https://huggingface.co/bqrio/maia3-onnx/resolve/main/maia3-5m.fp32.onnx"
MAIA_PATH = Path.home() / ".cache" / "chess-review" / "maia3-5m.fp32.onnx"  # outside the repo (AGPL-3.0 weights)
MAIA_SHA256 = "02944645ab2454f628aa814887e5d4bdcd1b4f58b1aed6cfdbd1bbfbc55b7e4a"  # the file every win_model row was fit with
PIECE = {chess.PAWN: 0, chess.KNIGHT: 1, chess.BISHOP: 2, chess.ROOK: 3, chess.QUEEN: 4, chess.KING: 5}


# ---- the curve ----

def curve(line: dict, k: float) -> float:
    """White win% of a White-POV line on the lichess curve with constant k."""
    if line.get("mate") is not None:
        return 100.0 if line["mate"] > 0 else 0.0
    cp = max(-1000, min(1000, line["cp"]))
    return 100 / (1 + math.exp(-k * cp))


def fit_k(games: list[dict], k: float = V0_K) -> float:
    """Logistic regression with no intercept, score ~ sigmoid(k * cp), each game weighing 1, by Newton steps."""
    pts = []
    for g in games:
        cps = [p["cp"] for p in g["positions"] if p.get("cp") is not None]
        pts += [(max(-1000, min(1000, cp)), g["score"], 1 / len(cps)) for cp in cps]
    for _ in range(50):
        grad = hess = 0.0
        for cp, s, w in pts:
            p = 1 / (1 + math.exp(-k * cp))
            grad += w * (p - s) * cp
            hess += w * p * (1 - p) * cp * cp
        if hess <= 0:
            break
        step = grad / hess
        k -= step
        if abs(step) < 1e-9:
            break
    return k


# ---- scoring ----

def split(games: list[dict]) -> tuple[list[dict], list[dict]]:
    """Chronological by game: oldest 80% to fit and pick, newest 20% held out."""
    order = sorted(games, key=lambda g: (g["end_epoch"], g["uuid"]))
    cut = int(round(len(order) * TRAIN))
    return order[:cut], order[cut:]


def brier(games: list[dict], wins: dict[str, list[float]]) -> float:
    """Mean over games of the mean squared error (White win% / 100 vs White's score) over its positions."""
    per = []
    for g in games:
        w = wins[g["uuid"]]
        if w:
            per.append(sum((x / 100 - g["score"]) ** 2 for x in w) / len(w))
    return sum(per) / len(per) if per else float("nan")


def curve_wins(games: list[dict], k: float) -> dict[str, list[float]]:
    return {g["uuid"]: [curve(p, k) for p in g["positions"]] for g in games}


# ---- Maia-3 ----

def maia_session(path: Path = MAIA_PATH):
    import onnxruntime as ort
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        req = urllib.request.Request(MAIA_URL, headers={"User-Agent": "chess-review/1"})
        with urllib.request.urlopen(req, timeout=120) as r:
            data = r.read()
        if hashlib.sha256(data).hexdigest() != MAIA_SHA256:
            raise RuntimeError(f"Maia download from {MAIA_URL} does not match MAIA_SHA256")
        part = path.with_suffix(".part")
        part.write_bytes(data)
        part.replace(path)  # atomic: a cut-off write never leaves a file that exists() accepts
    opts = ort.SessionOptions()
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC  # the model card's fusion bug note
    return ort.InferenceSession(str(path), opts, providers=["CPUExecutionProvider"])


def tokens(board: chess.Board):
    """Upstream maia3 tokenize_board: mirrored when Black moves, white pieces 0-5, black 6-11, a1 = 0."""
    import numpy as np
    b = board.mirror() if board.turn == chess.BLACK else board
    t = np.zeros((64, 12), dtype=np.float32)
    for sq, pc in b.piece_map().items():
        t[sq, PIECE[pc.piece_type] + (6 if pc.color == chess.BLACK else 0)] = 1
    return t


def maia_wins(sess, games: list[dict], offset: int, batch: int = 512) -> dict[str, list[float]]:
    """White win% per position from the value head, ratings shifted by offset."""
    import numpy as np
    rows = []  # (uuid, white_to_move, tokens, elo_self, elo_oppo)
    for g in games:
        for p in g["positions"]:
            board = chess.Board(p["fen"])
            white = board.turn == chess.WHITE
            mine = white == (g["colour"] == "white")
            me, opp = g["rating"] + offset, g["opp_rating"] + offset
            rows.append((g["uuid"], white, tokens(board), me if mine else opp, opp if mine else me))
    out: dict[str, list[float]] = {g["uuid"]: [] for g in games}
    for i in range(0, len(rows), batch):
        chunk = rows[i:i + batch]
        feeds = {"tokens": np.stack([r[2] for r in chunk]),
                 "elo_self": np.array([r[3] for r in chunk], dtype=np.float32),
                 "elo_oppo": np.array([r[4] for r in chunk], dtype=np.float32)}
        value = sess.run(["logits_value"], feeds)[0]
        e = np.exp(value - value.max(axis=1, keepdims=True))
        pr = e / e.sum(axis=1, keepdims=True)  # [loss, draw, win] for the side to move
        for (uuid, white, *_), (_loss, dr, wi) in zip(chunk, pr, strict=False):
            mover = 100 * (wi + dr / 2)
            out[uuid].append(float(mover if white else 100 - mover))
    return out


# ---- selection ----

def select(games: list[dict], maia=None) -> dict:
    """Fit and pick on the train split, score on the held-out split. maia: an onnxruntime session or None."""
    train, test = split(games)
    k = fit_k(train)
    cands = {"lichess-fit": lambda gs: curve_wins(gs, k)}
    notes = []
    if maia is not None:
        for off in OFFSETS:
            cands[f"maia3-5m+{off}"] = lambda gs, off=off: maia_wins(maia, gs, off)
    fit_scores, held = {}, {"v0": brier(test, curve_wins(test, V0_K))}
    for name, fn in cands.items():
        try:
            fit_scores[name] = brier(train, fn(train))
            held[name] = brier(test, fn(test))
        except Exception as e:  # an input-shape mismatch skips the candidate, never fatal
            notes.append(f"{name} skipped: {type(e).__name__}: {e}")
    pick = min(fit_scores, key=lambda n: fit_scores[n]) if fit_scores else None
    active = pick if pick and held[pick] < held["v0"] else "v0"
    params = {"k": k} if active == "lichess-fit" else {"k": V0_K} if active == "v0" else {"offset": int(active.split("+")[1])}
    return {"active": active, "k": k, "params": params, "pick": pick, "held_out": held, "fit": fit_scores,
            "n_train": len(train), "n_test": len(test), "notes": notes}


def load(conn) -> list[dict]:
    """Analyzed games with White's score and the non-terminal positions' best line (fen kept for Maia)."""
    games = []
    for g in conn.execute("SELECT uuid, end_epoch, colour, result, rating, opp_rating FROM game "
                          "WHERE status = 'analyzed' ORDER BY end_epoch"):
        win = {"win": 1.0, "loss": 0.0, "draw": 0.5}[g["result"]]
        positions = []
        for p in conn.execute("SELECT fen, eval FROM position WHERE game_uuid = ? AND terminal = 0 ORDER BY ply",
                              (g["uuid"],)):
            line = json.loads(p["eval"])["lines"][0]
            positions.append({"fen": p["fen"], "cp": line.get("cp"), "mate": line.get("mate")})
        games.append({"uuid": g["uuid"], "end_epoch": g["end_epoch"], "colour": g["colour"],
                      "score": win if g["colour"] == "white" else 1 - win,
                      "rating": g["rating"] or 800, "opp_rating": g["opp_rating"] or 800, "positions": positions})
    return games


def save(conn, res: dict) -> None:
    with conn:
        insert(conn, res)


def insert(conn, res: dict) -> None:
    """The win_model row for a select() result, inside the caller's transaction."""
    conn.execute("INSERT INTO win_model (fitted_at, active, k, params, brier, note) VALUES (?, ?, ?, ?, ?, ?)",
                     (db.now(), res["active"], res["k"], json.dumps(res["params"]),
                      json.dumps({"held_out": res["held_out"], "fit": res["fit"], "n_train": res["n_train"],
                                  "n_test": res["n_test"]}), "; ".join(res["notes"])))


def current(conn) -> dict:
    """The active model: {"active", "k", "params"}; v0 when calibrate has never run."""
    r = conn.execute("SELECT active, k, params FROM win_model ORDER BY id DESC LIMIT 1").fetchone()
    if not r:
        return {"active": "v0", "k": V0_K, "params": {"k": V0_K}}
    return {"active": r["active"], "k": r["k"], "params": json.loads(r["params"])}


def position_wins(conn, uuid: str, model: dict, sess=None) -> list[float]:
    """White win% per ply (0 to the end) under the model; terminal positions keep their exact value."""
    rows = conn.execute("SELECT fen, eval, win_white, terminal FROM position WHERE game_uuid = ? ORDER BY ply",
                        (uuid,)).fetchall()
    if not str(model["active"]).startswith("maia"):
        k = V0_K if model["active"] == "v0" else model["k"]
        return [r["win_white"] if r["terminal"] else curve(json.loads(r["eval"])["lines"][0], k) for r in rows]
    g = conn.execute("SELECT colour, rating, opp_rating FROM game WHERE uuid = ?", (uuid,)).fetchone()
    live = [{"fen": r["fen"]} for r in rows if not r["terminal"]]
    w = iter(maia_wins(sess or maia_session(), [{"uuid": uuid, "colour": g["colour"], "rating": g["rating"] or 800,
                                                 "opp_rating": g["opp_rating"] or 800, "positions": live}],
                       model["params"]["offset"])[uuid])
    return [r["win_white"] if r["terminal"] else next(w) for r in rows]


def _fit_and_relabel(conn, no_maia: bool) -> dict:
    """Fit, then relabel every game under the new model: the daily refresh only labels new games, so a
    refit is what moves the old ones. The win_model row lands in the relabel's transaction, so the newest
    model is always the one the labels came from; a relabel crash saves nothing."""
    from chess_review import engine, relabel  # both import this module
    sess, note = None, []
    if not no_maia:
        try:
            sess = maia_session()
        except Exception as e:
            note.append(f"maia skipped: {type(e).__name__}: {e}")
    res = select(load(conn), sess)
    res["notes"] = note + res["notes"]
    c = relabel.relabel(conn, apply=True, note="calibrate refit", sess=sess, deepen=engine.deepen, fit=res)
    res["notes"].append(f"relabelled every game: labels changed {c['labels_changed']}, "
                        f"deciding moves changed {c['deciding_changed']}, tags changed {c['tags_changed']}")
    return res


def main(argv=None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", type=Path, default=None)
    ap.add_argument("--no-maia", action="store_true")
    a = ap.parse_args(argv)
    path = a.db or db.default_db()
    from chess_review import engine  # engine imports this module
    try:
        with engine.held(path):  # the refit and its relabel land together, never beside a refresh
            res = _fit_and_relabel(db.connect(path), a.no_maia)
    except BlockingIOError:
        print("skipped: an engine pass is already running on this db; nothing saved", flush=True)
        return
    for name, b in sorted(res["held_out"].items(), key=lambda x: x[1]):
        print(f"{name:16s} held-out Brier {b:.5f}" + (f"  (fit {res['fit'][name]:.5f})" if name in res["fit"] else ""))
    print(f"active {res['active']}, k {res['k']:.6f}, train {res['n_train']} games, held out {res['n_test']}")
    for n in res["notes"]:
        print(n)


if __name__ == "__main__":
    main()
