"""Stockfish pass over pulled games (spec Pipeline 2).

Native Stockfish 19, Threads=1, fixed Hash and node budget, MultiPV 3, ucinewgame and a hash
clear per game, positions in game order, one engine per worker process. Each analyzed game gets
ply 0 through its final position (ply count + 1 rows). A terminal position (mate, stalemate) gets
its exact value with no search. A crashed engine marks that game failed and the run moves on.

    python3 -m chess_review.engine [--games N] [--nodes N] [--procs N] [--uuids U ...] [--db PATH]
"""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import io
import json
import os
import sys
from contextlib import contextmanager
from multiprocessing import Pool
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # dashboard/: vault_path, sqlite_helpers

import chess  # noqa: E402
import chess.engine  # noqa: E402
import chess.pgn  # noqa: E402

from chess_review import calibrate, db  # noqa: E402

STOCKFISH = Path.home() / ".local" / "bin" / "stockfish"
NODES = 2_250_000  # Task 3 sweep 2026-12-02: 100k and 500k matched 2.25M labels on only 73.9% and 79.7% of moves
DEEP = 4 * NODES  # deciding positions are searched again at 4x before tagging (spec Pipeline 5)
HASH_MB = 64
MULTIPV = 3


@contextmanager
def held(db_path: Path):
    """One engine pass per db at a time (data/chess.engine.lock beside data/chess.db): the daily
    refresh and a hand-run pass would otherwise analyse the same pulled games twice. Raises
    BlockingIOError when another pass holds it."""
    fd = os.open(str(Path(db_path).with_suffix(".engine.lock")), os.O_CREAT | os.O_RDWR, 0o644)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)  # closing releases the flock


def sha256(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def pending(conn) -> list[tuple[str, str]]:
    """(uuid, pgn) of every game the engine has not finished (new or failed), newest first."""
    return [tuple(r) for r in conn.execute(
        "SELECT uuid, pgn FROM game WHERE status IN ('pulled', 'failed') ORDER BY end_epoch DESC")]


def terminal_eval(board: chess.Board) -> dict | None:
    """Exact value for a finished position, or None when it needs a search.
    Mate is stored as White-POV mate 1 / -1 (the side that delivered it), so win% reads 100 / 0."""
    if board.is_checkmate():
        sign = -1 if board.turn == chess.WHITE else 1  # side to move is mated
        return {"lines": [{"pv": [], "mate": sign, "depth": 0, "multiPv": 1}]}
    if board.is_stalemate():
        return {"lines": [{"pv": [], "cp": 0, "depth": 0, "multiPv": 1}]}
    return None


def _line(info: dict) -> dict:
    s = info["score"].white()
    out = {"pv": [m.uci() for m in info.get("pv", [])], "depth": int(info.get("depth", 0)),
           "multiPv": int(info.get("multipv", 1))}
    if s.is_mate():
        out["mate"] = s.mate()
    else:
        out["cp"] = s.score()
    return out


def evaluate(engine, board: chess.Board, nodes: int, token) -> dict:
    """PositionEval for one position: the exact value when it is finished, else a MultiPV search."""
    ev = terminal_eval(board)
    if ev is None:
        infos = engine.analyse(board, chess.engine.Limit(nodes=nodes), multipv=MULTIPV, game=token)
        lines = [_line(i) for i in infos if "score" in i]
        ev = {"bestMove": lines[0]["pv"][0] if lines and lines[0]["pv"] else None, "lines": lines}
    return ev


def analyse_game(engine, pgn: str, nodes: int) -> list[tuple]:
    """(ply, fen, eval_json, win_white, terminal) for ply 0 to the final position."""
    game = chess.pgn.read_game(io.StringIO(pgn))
    if game is None:
        raise ValueError("no game in PGN")
    board = game.board()
    moves = list(game.mainline_moves())
    engine.configure({"Clear Hash": None})
    token = object()  # a new game object makes python-chess send ucinewgame
    rows = []
    for ply in range(len(moves) + 1):
        term = terminal_eval(board) is not None
        ev = evaluate(engine, board, nodes, token)
        rows.append((ply, board.fen(), json.dumps(ev, separators=(",", ":")), calibrate.curve(ev["lines"][0], calibrate.V0_K), int(term)))
        if ply < len(moves):
            board.push(moves[ply])
    return rows


def open_engine(path: Path = STOCKFISH):
    e = chess.engine.SimpleEngine.popen_uci(str(path))
    e.configure({"Threads": 1, "Hash": HASH_MB})
    return e


def engine_run_id(conn, path: Path, nodes: int, version: str = "", net: str = "") -> int:
    key = (sha256(path), version, net, nodes, HASH_MB, 1, MULTIPV)
    conn.execute("INSERT OR IGNORE INTO engine_run (sha256, version, net, nodes, hash_mb, threads, multipv, created_at) "
                 "VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (*key, db.now()))
    return conn.execute("SELECT id FROM engine_run WHERE sha256=? AND version=? AND net=? AND nodes=? AND hash_mb=? "
                        "AND threads=? AND multipv=?", key).fetchone()[0]


def store(conn, uuid: str, rows: list[tuple] | None, error: str | None, run_id: int | None) -> None:
    """One game, one transaction: replace its positions, drop its 4x evals, labels and tags (the next
    relabel.label_new labels it again from the new evals) and set its status."""
    with conn:
        for t in ("position", "deep_eval", "move_label", "tag"):
            conn.execute(f"DELETE FROM {t} WHERE game_uuid = ?", (uuid,))  # noqa: S608  # table names are a literal tuple
        if error is None:
            assert rows is not None  # a successful analysis always has rows
            conn.executemany("INSERT INTO position (game_uuid, ply, fen, eval, win_white, terminal, engine_run) "
                             "VALUES (?, ?, ?, ?, ?, ?, ?)", [(uuid, *r, run_id) for r in rows])
            conn.execute("UPDATE game SET status = 'analyzed', error = NULL WHERE uuid = ?", (uuid,))
        else:
            conn.execute("UPDATE game SET status = 'failed', error = ? WHERE uuid = ?", (error, uuid))


# ---- worker processes: one engine each, restarted after a crash ----

_engine = None
_path = STOCKFISH


def _guarded(fn):
    """Run fn(engine) on this worker's engine; a crash returns (None, error) and the next job gets a fresh engine."""
    global _engine
    try:
        if _engine is None:
            _engine = open_engine(_path)
        return fn(_engine), None
    except (chess.engine.EngineTerminatedError, chess.engine.EngineError) as e:
        try:
            if _engine is not None:
                _engine.quit()
        except Exception:
            pass
        _engine = None
        return None, f"{type(e).__name__}: {e}"


def _close() -> None:
    global _engine
    if _engine is not None:
        try:
            _engine.quit()
        except Exception:
            pass
        _engine = None


def _work(job: tuple[str, str, int]):
    uuid, pgn, nodes = job
    return (uuid, *_guarded(lambda e: analyse_game(e, pgn, nodes)))


def _work_fen(job: tuple[str, int, str, int]):
    uuid, ply, fen, nodes = job

    def one(e):
        e.configure({"Clear Hash": None})
        return json.dumps(evaluate(e, chess.Board(fen), nodes, object()), separators=(",", ":"))
    return (uuid, ply, *_guarded(one))


def _init(path: Path) -> None:
    global _path
    _path = path


@contextmanager
def _mapped(fn, payload: list, procs: int, path: Path):
    """Results of fn over payload: inline when procs is 1, else one engine per worker process."""
    if procs <= 1:
        _init(path)
        try:
            yield map(fn, payload)
        finally:
            _close()  # an open engine child keeps the interpreter alive after main returns
        return
    pool = Pool(procs, initializer=_init, initargs=(path,))
    try:
        yield pool.imap_unordered(fn, payload)
    finally:
        pool.terminate()  # workers hold live engines that never exit on their own; every result is stored by now
        pool.join()


def run(conn, jobs: list[tuple[str, str]], nodes: int, procs: int, path: Path = STOCKFISH,
        version: str = "", net: str = "", work=None) -> tuple[int, int]:
    """Analyse (uuid, pgn) jobs; returns (analyzed, failed). procs=1 runs inline (tests pass work=)."""
    run_id = engine_run_id(conn, path, nodes, version, net)
    conn.commit()
    done = failed = 0
    payload = [(u, p, nodes) for u, p in jobs]
    with _mapped(work or _work, payload, procs, path) as results:
        for uuid, rows, err in results:
            store(conn, uuid, rows, err, run_id)
            done, failed = (done + 1, failed) if err is None else (done, failed + 1)
            if (done + failed) % 25 == 0:
                print(f"{done + failed}/{len(jobs)} analyzed {done}, failed {failed}", flush=True)
    return done, failed


def deepen(conn, wanted: list[tuple[str, int]], nodes: int = DEEP, procs: int | None = None,
           path: Path = STOCKFISH) -> int:
    """Search the (uuid, ply) positions at nodes into deep_eval, skipping ones already stored at that
    budget; returns how many it searched. A crashed search leaves its position out (tags fall back
    to the stored eval)."""
    have = {tuple(r) for r in conn.execute("SELECT game_uuid, ply FROM deep_eval WHERE nodes = ?", (nodes,))}
    payload = []
    for u, p in dict.fromkeys(wanted):
        r = None if (u, p) in have else conn.execute(
            "SELECT fen FROM position WHERE game_uuid = ? AND ply = ?", (u, p)).fetchone()
        if r:
            payload.append((u, p, r[0], nodes))
    if not payload:  # label_new's per-game fallback calls this once per game: no pool when nothing to search
        return 0
    with _mapped(_work_fen, payload, procs or os.cpu_count() or 1, path) as results:
        for u, p, ev, err in results:
            if err is None:
                with conn:
                    conn.execute("INSERT OR REPLACE INTO deep_eval (game_uuid, ply, nodes, eval) VALUES (?, ?, ?, ?)",
                                 (u, p, nodes, ev))
    return len(payload)


def engine_id(path: Path = STOCKFISH) -> tuple[str, str]:
    """(version, net) as the binary reports them."""
    e = chess.engine.SimpleEngine.popen_uci(str(path))
    try:
        net = str(e.options["EvalFile"].default) if "EvalFile" in e.options else ""
        return e.id.get("name", ""), net
    finally:
        e.quit()


def main(argv=None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", type=Path, default=None)
    ap.add_argument("--games", type=int, default=None)
    ap.add_argument("--nodes", type=int, default=NODES)
    ap.add_argument("--procs", type=int, default=os.cpu_count() or 1)
    ap.add_argument("--uuids", nargs="*", default=None)
    a = ap.parse_args(argv)
    path = a.db or db.default_db()
    try:
        with held(path):
            _main(a, db.connect(path))
    except BlockingIOError:
        print("skipped: another engine pass holds the db")


def _main(a, c) -> None:
    if a.uuids:
        q = f"SELECT uuid, pgn FROM game WHERE uuid IN ({','.join('?' * len(a.uuids))}) ORDER BY end_epoch"  # noqa: S608  # only ? placeholders are interpolated, values bound
        jobs = [tuple(r) for r in c.execute(q, a.uuids)]
    else:
        jobs = pending(c)
    jobs = jobs[: a.games] if a.games else jobs
    version, net = engine_id()
    done, failed = run(c, jobs, a.nodes, a.procs, version=version, net=net)
    print(f"analyzed {done}, failed {failed}")


if __name__ == "__main__":
    main()
