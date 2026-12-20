"""Python side of the one judge: runs judge.mts (Chesskit's classifier, v0 or v1) under the board's pinned tsx.

    judge.run(games, judge="v1", k=None) -> {"version": 1, "games": [{"uuid", "labels": [{"ply", "label", "drop"}]}]}

games: [{"uuid", "colour", "positions": [{"fen", "lines", "win_white"}]}], positions ply 0 to the end.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
TSX = HERE / "board" / "node_modules" / ".bin" / "tsx"
JUDGE = HERE / "judge.mts"


class JudgeError(RuntimeError):
    def __init__(self, code: int, message: str):
        super().__init__(f"judge exit {code}: {message}")
        self.code = code


def call(batch: dict | str) -> dict:
    """Run judge.mts on a batch (a dict, or raw text for malformed-input checks)."""
    text = batch if isinstance(batch, str) else json.dumps(batch, separators=(",", ":"))
    env = {**os.environ, "TSX_TSCONFIG_PATH": str(HERE / "board" / "tsconfig.json")}  # the board's "@/" paths
    p = subprocess.run([str(TSX), str(JUDGE)], input=text, capture_output=True, text=True, env=env)
    if p.returncode:
        raise JudgeError(p.returncode, p.stderr.strip())
    return json.loads(p.stdout)


def run(games: list[dict], judge: str = "v1", k: float | None = None) -> dict:
    return call({"version": 1, "judge": judge, "k": k, "games": games})
