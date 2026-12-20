"""Daily chess refresh (scheduler job chess-refresh): pull new games, run Stockfish on games
not yet analysed (new or failed), then label the games with no labels yet (relabel.label_new), so tags
and ranks follow. Labelled games are left alone; a game a failed run left unlabelled is picked up next run.
A judge or win% model change relabels every game by hand (relabel --apply, or calibrate, which runs it).

    python3 -m chess_review.refresh [--db PATH]

Prints one line: pulled N, analyzed M, failed F, labelled L, label skipped S, and exits nonzero when
S > 0 (a game the judge failed on even alone). A chess.com error (a 429, a timeout) stops the pull
for this run only: months not stored stay queued for the next run, and games already pulled are still
analysed.
"""

from __future__ import annotations

import argparse
import os
import sys
import urllib.error
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # hub/: chess_review as a package

from chess_review import db, engine, pull, relabel  # noqa: E402


def _count(conn) -> int:
    return conn.execute("SELECT count(*) FROM game").fetchone()[0]


def run(conn) -> dict:
    before = _count(conn)
    note = ""
    try:
        pull.run(conn)
    except (urllib.error.URLError, TimeoutError, OSError) as e:  # HTTPError is a URLError
        note = f"pull stopped: {e}"
    pulled = _count(conn) - before
    jobs = engine.pending(conn)
    done = failed = 0
    if jobs:
        version, net = engine.engine_id()
        done, failed = engine.run(conn, jobs, engine.NODES, os.cpu_count() or 1, version=version, net=net)
    labelled, skipped = relabel.label_new(conn, deepen=engine.deepen)  # game tags land on new games too, analysed or not
    return {"pulled": pulled, "analyzed": done, "failed": failed, "labelled": labelled, "label_skipped": skipped,
            "note": note}


def line(r: dict) -> str:
    return (f"pulled {r['pulled']}, analyzed {r['analyzed']}, failed {r['failed']}, "
            f"labelled {r['labelled']}, label skipped {r['label_skipped']}") + (f" ({r['note']})" if r["note"] else "")


def main(argv=None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", type=Path, default=None)
    a = ap.parse_args(argv)
    path = a.db or db.default_db()
    try:
        with engine.held(path):
            c = db.connect(path)
            try:
                r = run(c)
                print(line(r), flush=True)
            finally:
                c.close()
    except BlockingIOError:
        print("skipped: an engine pass is already running on this db", flush=True)
        return
    if r["label_skipped"]:  # the scheduler logs a nonzero exit as an error, with this as its message
        sys.exit(f"{r['label_skipped']} games could not be labelled (judge errors above)")


if __name__ == "__main__":
    main()
