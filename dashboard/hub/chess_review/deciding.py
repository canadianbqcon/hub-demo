"""The deciding move of a loss, and per-move clock time (spec Pipeline 4 and 5)."""

from __future__ import annotations

DROP = 15.0      # win% drop of the move itself
FROM = 45.0      # his win% before the move, at or above
TO = 30.0        # his win% after the move, at or below
RECOVER = 40.0   # back above this inside the window undoes it
WINDOW = 6       # plies after the move

# His moves the judge labels best or forced are never the deciding move: their drop comes from the win%
# model (Maia reads some best moves as harder positions), not from a mistake. 9 of 75 were before this rule.
SKIP_LABELS = ("best", "forced")

THRESHOLDS = {"drop": DROP, "from": FROM, "to": TO, "recover": RECOVER, "window": WINDOW}


def find(mover_win_pcts: list[float], drops: dict[int, float], his_plies: list[int], result: str) -> int | None:
    """Ply of the position after his deciding move, or None.

    mover_win_pcts[p] is his win% at position p (ply 0 = start); drops[p] is the drop of his move
    that produced position p. The last qualifying move wins: a later one can only qualify after
    a recovery, which undid the earlier collapse. A game ending inside the window is not recovered."""
    if result != "loss":
        return None
    found = None
    for p in sorted(his_plies):
        if p < 1 or p >= len(mover_win_pcts):
            continue
        if drops.get(p, 0) < DROP or mover_win_pcts[p - 1] < FROM or mover_win_pcts[p] > TO:
            continue
        if any(w > RECOVER for w in mover_win_pcts[p + 1: p + 1 + WINDOW]):
            continue
        found = p
    return found


def elapsed(prev_clk: float | None, clk: float | None, increment: float) -> float | None:
    """Seconds his move took: previous clock minus this clock plus the increment; None without both clocks."""
    if prev_clk is None or clk is None:
        return None
    return prev_clk - clk + increment
