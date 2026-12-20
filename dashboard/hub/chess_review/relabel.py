"""Relabel every game under a judge, and show what it would move before it lands (spec Research loop).

    python3 -m chess_review.relabel [--judge v0|v1] [--apply] [--note wiki/notes/<slug>] [--db PATH]

--judge defaults to the judge of the last full relabel (v1 before any).

Without --apply the db is opened read-only and nothing is written: it prints
labels changed N, deciding moves changed M, tags changed T against what is stored now.
With --apply the labels, deciding moves and tags are replaced and one judge_run row is added, in one transaction.
Win% comes from the active calibrate model; tags use the stored evals.
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import subprocess
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # dashboard/: vault_path, sqlite_helpers

from chess_review import calibrate, db, deciding, engine, judge, tags  # noqa: E402

BATCH = 100  # games per judge.mts call


def connect_ro(path: Path | str) -> sqlite3.Connection:
    """Read-only: a dry run can neither write nor checkpoint someone else's WAL into the file."""
    c = sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)
    c.row_factory = sqlite3.Row
    return c


def deep_evals(conn, uuid: str, ply: int) -> list[dict]:
    """Stored evals for one game, with the positions before and after his deciding move swapped for
    their 4x searches where deep_eval holds them."""
    ev = [json.loads(e) for (e,) in conn.execute("SELECT eval FROM position WHERE game_uuid = ? ORDER BY ply", (uuid,))]
    for p, e in conn.execute("SELECT ply, eval FROM deep_eval WHERE game_uuid = ? AND nodes = ? AND ply IN (?, ?)",
                             (uuid, engine.DEEP, ply - 1, ply)):
        ev[p] = json.loads(e)
    return ev


def compute(conn, judge_name: str, model: dict, sess=None, judge_fn=judge.run,
            deepen=None, only: set | None = None) -> tuple[dict, dict, dict]:
    """(labels {uuid: [{ply, label, drop}]}, deciding {uuid: ply}, tags {uuid: [tag]}) for every game, or
    for the uuids in only. deepen(conn, [(uuid, ply)]) searches the deciding positions at 4x first; a dry
    run passes none and reads whatever deep_eval already holds."""
    keep = (lambda u: True) if only is None else only.__contains__
    games = [g for g in conn.execute("SELECT uuid, colour, result FROM game WHERE status = 'analyzed' ORDER BY end_epoch")
             if keep(g["uuid"])]
    wins, batch = {}, []
    for g in games:
        rows = conn.execute("SELECT fen, eval FROM position WHERE game_uuid = ? ORDER BY ply", (g["uuid"],)).fetchall()
        w = calibrate.position_wins(conn, g["uuid"], model, sess)
        wins[g["uuid"]] = w
        batch.append({"uuid": g["uuid"], "colour": g["colour"],
                      "positions": [{"fen": r["fen"], "lines": json.loads(r["eval"])["lines"], "win_white": x}
                                    for r, x in zip(rows, w, strict=False)]})
    labels = {}
    for i in range(0, len(batch), BATCH):
        for g in judge_fn(batch[i:i + BATCH], judge=judge_name, k=model["k"])["games"]:
            labels[g["uuid"]] = g["labels"]
    dec = {}
    for g in games:
        if g["result"] != "loss":
            continue
        mine = [x if g["colour"] == "white" else 100 - x for x in wins[g["uuid"]]]
        ls = labels.get(g["uuid"], [])
        plies = [ln["ply"] for ln in ls if ln["label"] not in deciding.SKIP_LABELS]
        p = deciding.find(mine, {ln["ply"]: ln["drop"] for ln in ls}, plies, "loss")
        if p is not None:
            dec[g["uuid"]] = p
    if deepen:
        deepen(conn, [(u, q) for u, p in dec.items() for q in (p - 1, p)])
    tg = {u: tags.tag_game(conn, u, labels.get(u, []), dec.get(u), deep_evals(conn, u, dec[u]) if u in dec else None)
          for (u,) in conn.execute("SELECT uuid FROM game ORDER BY end_epoch") if keep(u)}
    return labels, dec, tg


def current_judge(conn) -> str:
    """The judge of the last full relabel: the one every stored label came from (v1 before any)."""
    r = conn.execute("SELECT judge FROM judge_run ORDER BY id DESC LIMIT 1").fetchone()
    return r[0] if r else "v1"


def label_new(conn, judge_name: str | None = None, sess=None, judge_fn=judge.run, deepen=None) -> tuple[int, int]:
    """Label the games with no tag row (every game gets its opening, colour and time-class tags) and the
    analysed games where he moved but no move_label row exists: new games, games engine.store wiped on re-analysis, and games
    the judge skipped. Same judge and model as the stored labels; labelled games are left alone, and no
    judge_run row is added. A judge or model change relabels every game through relabel(apply=True)
    instead (calibrate.main runs it after a refit). Returns (labelled, skipped): skipped games failed
    even one by one, and refresh exits nonzero on them so the scheduler shows the failure."""
    # he moved: more positions than ply 0 plus, when the side to move at ply 0 is not his colour, the opponent's first move
    todo = {u for (u,) in conn.execute(
        "SELECT uuid FROM game WHERE uuid NOT IN (SELECT game_uuid FROM tag) "
        "OR (status = 'analyzed' AND uuid NOT IN (SELECT game_uuid FROM move_label) "
        "AND (SELECT count(*) FROM position WHERE game_uuid = game.uuid) > 1 + "
        "(((SELECT fen FROM position WHERE game_uuid = game.uuid AND ply = 0) LIKE '% w %') != (game.colour = 'white')))")}
    if not todo:
        return 0, 0
    judge_name = judge_name or current_judge(conn)
    model, sess = _model(conn, sess)
    try:
        tags.write_all(conn, *compute(conn, judge_name, model, sess, judge_fn, deepen, only=todo), only=todo)
        return len(todo), 0
    except Exception as e:  # one bad game must not fail the batch every day: label the rest one by one
        print(f"label batch failed ({type(e).__name__}: {e}); labelling game by game", file=sys.stderr, flush=True)
    n = 0
    for u in sorted(todo):
        try:
            tags.write_all(conn, *compute(conn, judge_name, model, sess, judge_fn, deepen, only={u}), only={u})
            n += 1
        except Exception as e:
            print(f"label skipped {u}: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
    return n, len(todo) - n


def _model(conn, sess=None, fit: dict | None = None):
    """The model labels are judged with: a fresh calibrate result when given, else the stored one."""
    model = {k: fit[k] for k in ("active", "k", "params")} if fit else calibrate.current(conn)
    model = {**model, "params": dict(model["params"])}
    # v0 active keeps the fitted k in win_model.k (for the board) but judges with params.k = V0_K
    model["k"] = model["params"].get("k", model["k"])
    if str(model["active"]).startswith("maia") and sess is None:
        sess = calibrate.maia_session()
    return model, sess


def stored(conn) -> tuple[dict, dict, Counter]:
    lab = {(r["game_uuid"], r["ply"]): r["label"] for r in conn.execute("SELECT game_uuid, ply, label FROM move_label")}
    dec = {r[0]: r[1] for r in conn.execute("SELECT game_uuid, ply FROM move_label WHERE deciding = 1")}
    tg = Counter(tuple(r) for r in conn.execute("SELECT game_uuid, kind, name, ply FROM tag"))
    return lab, dec, tg


def diff(conn, labels: dict, dec: dict, tg: dict) -> dict:
    old_lab, old_dec, old_tg = stored(conn)
    new_lab = {(u, ln["ply"]): ln["label"] for u, ls in labels.items() for ln in ls}
    new_tg = Counter((u, t["kind"], t["name"], t.get("ply")) for u, ts in tg.items() for t in ts)
    return {"labels_changed": sum(old_lab.get(k) != new_lab.get(k) for k in old_lab.keys() | new_lab.keys()),
            "deciding_changed": sum(old_dec.get(u) != dec.get(u) for u in old_dec.keys() | dec.keys()),
            "tags_changed": sum((old_tg - new_tg).values()) + sum((new_tg - old_tg).values())}


def relabel(conn, judge_name: str | None = None, apply: bool = False, note: str = "", sess=None,
            judge_fn=judge.run, deepen=None, fit: dict | None = None) -> dict:
    """Relabel every game. fit, a calibrate.select result, judges under that model and (with apply)
    saves its win_model row in the same transaction as the labels."""
    judge_name = judge_name or current_judge(conn)
    model, sess = _model(conn, sess, fit)
    labels, dec, tg = compute(conn, judge_name, model, sess, judge_fn, deepen if apply else None)
    counts = diff(conn, labels, dec, tg)
    if apply:
        params = {**model["params"], "k": model["k"],
                  "deciding": {**deciding.THRESHOLDS, "skip_labels": list(deciding.SKIP_LABELS)}}
        tags.write_all(conn, labels, dec, tg, judge_run={"ran_at": db.now(), "judge": judge_name, "commit_sha": _commit_sha(),
                                               "model": model["active"], "params": json.dumps(params),
                                               "note": note, **counts},
                        also=(lambda c: calibrate.insert(c, fit)) if fit else None)
    return counts


def _commit_sha() -> str:
    p = subprocess.run(["git", "-C", str(Path(__file__).resolve().parents[3]), "rev-parse", "--short", "HEAD"],  # noqa: S607  # fixed argv; tool resolved from PATH
                       capture_output=True, text=True)
    return p.stdout.strip() if p.returncode == 0 else ""


def main(argv=None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", type=Path, default=None)
    ap.add_argument("--judge", choices=("v0", "v1"), default=None)
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--note", default="", help="the finding's wiki note, e.g. wiki/notes/<slug>")
    a = ap.parse_args(argv)
    path = a.db or db.default_db()
    if a.apply:  # --apply runs engine.deepen: one engine pass per db, like refresh
        try:
            with engine.held(path):
                c = relabel(db.connect(path), a.judge, True, a.note, deepen=engine.deepen)
        except BlockingIOError:
            print("skipped: an engine pass is already running on this db", flush=True)
            return
    else:
        c = relabel(connect_ro(path), a.judge, False, a.note)
    print(f"labels changed {c['labels_changed']}, deciding moves changed {c['deciding_changed']}, "
          f"tags changed {c['tags_changed']}" + ("" if a.apply else " (dry run, nothing written)"))


if __name__ == "__main__":
    main()
