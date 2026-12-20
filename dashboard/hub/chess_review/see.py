"""Static exchange evaluation by the swap algorithm over legal captures on one square.

Legal-move generation covers pins and lets a slider behind a capturer join in (x-ray);
en passant and promotion captures are scored. A king may recapture only where that is legal.
"""

from __future__ import annotations

from typing import cast

import chess

VALUE = {chess.PAWN: 100, chess.KNIGHT: 300, chess.BISHOP: 300, chess.ROOK: 500, chess.QUEEN: 900, chess.KING: 20000}


def _gain(b: chess.Board, m: chess.Move) -> int:
    if b.is_en_passant(m):
        g = VALUE[chess.PAWN]
    else:
        p = b.piece_at(m.to_square)
        g = VALUE[p.piece_type] if p else 0
    if m.promotion:
        g += VALUE[m.promotion] - VALUE[chess.PAWN]
    return g


def _reply(b: chess.Board, sq: int) -> int:
    """Best material the side to move wins by capturing on sq, standing pat at 0."""
    caps = [m for m in b.legal_moves if m.to_square == sq]
    if not caps:
        return 0
    m = min(caps, key=lambda m: (VALUE[cast(int, b.piece_type_at(m.from_square))], -(m.promotion or 0)))
    g = _gain(b, m)
    b.push(m)
    try:
        return max(0, g - _reply(b, sq))
    finally:
        b.pop()


def see(board: chess.Board, move: chess.Move) -> int:
    """Centipawns the mover nets from playing move and the exchange on its square; negative loses material."""
    b = board.copy(stack=False)
    g = _gain(b, move)
    b.push(move)
    return g - _reply(b, move.to_square)
