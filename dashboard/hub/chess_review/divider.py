"""Game phase by lichess's Divider (scalachess core/src/main/scala/Divider.scala, MIT).

Middlegame starts at the first position with ten or fewer majors and minors, a sparse back rank
(fewer than four of a side's own pieces on its home rank), or mixedness over 150. Endgame starts at
the first position with six or fewer majors and minors, and only once a middlegame exists.
"""

from __future__ import annotations

import chess


def majors_and_minors(b: chess.Board) -> int:
    return chess.popcount(b.occupied & ~(b.kings | b.pawns))


def backrank_sparse(b: chess.Board) -> bool:
    return (chess.popcount(chess.BB_RANK_1 & b.occupied_co[chess.WHITE]) < 4
            or chess.popcount(chess.BB_RANK_8 & b.occupied_co[chess.BLACK]) < 4)


def _score(y: int, white: int, black: int) -> int:
    if white == 0:
        return {1: 1 + y, 2: 2 + (6 - y) if y < 6 else 0, 3: 3 + (7 - y) if y < 7 else 0,
                4: 3 + (7 - y) if y < 7 else 0}.get(black, 0)
    if white == 1:
        return {0: 1 + (8 - y), 1: 5 + abs(4 - y), 2: 4 + (7 - y), 3: 5 + (7 - y)}.get(black, 0)
    if white == 2:
        return {0: 2 + (y - 2) if y > 2 else 0, 1: 4 + (y - 1), 2: 7}.get(black, 0)
    if white == 3:
        return {0: 3 + (y - 1) if y > 1 else 0, 1: 5 + (y - 1)}.get(black, 0)
    if white == 4:
        return 3 + (y - 1) if black == 0 and y > 1 else 0
    return 0


_REGIONS = [0x0303 << (x + 8 * y) for y in range(7) for x in range(7)]


def mixedness(b: chess.Board) -> int:
    w, k = b.occupied_co[chess.WHITE], b.occupied_co[chess.BLACK]
    return sum(_score(i // 7 + 1, chess.popcount(w & r), chess.popcount(k & r)) for i, r in enumerate(_REGIONS))


def division(boards: list[chess.Board]) -> tuple[int | None, int | None]:
    """(middlegame start index, endgame start index), as Divider returns them."""
    mid = next((i for i, b in enumerate(boards)
                if majors_and_minors(b) <= 10 or backrank_sparse(b) or mixedness(b) > 150), None)
    end = next((i for i, b in enumerate(boards) if majors_and_minors(b) <= 6), None) if mid is not None else None
    if mid is not None and end is not None and mid >= end:
        mid = None
    return mid, end


def phase(board: chess.Board) -> str:
    """Phase of the board's current position, using its move stack as the game so far."""
    root = board.root()
    boards = [root.copy(stack=False)]
    for m in board.move_stack:
        root.push(m)
        boards.append(root.copy(stack=False))
    mid, end = division(boards)
    ply = len(boards) - 1
    if end is not None and ply >= end:
        return "endgame"
    if mid is not None and ply >= mid:
        return "middlegame"
    return "opening"
