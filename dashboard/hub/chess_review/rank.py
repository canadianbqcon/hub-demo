"""The two ranked lists behind /chess/ (spec Pipeline 6).

What decided your losses: tags only a deciding move carries (phase, allowed, missed, hung-piece, clock),
counted over losses, share of the losses that have a deciding move. Rows overlap; shares do not add to 100%.
Where you lose more than usual: tags every game carries (opening, colour, time-class), with the raw
loss rate, its Wilson 95% interval and the rate pulled toward his overall one. Draws count as non-losses.
Rows under GATE eligible games carry fold=True (the page's "not enough games" fold).
"""

from __future__ import annotations

import math
import re
from datetime import datetime

GATE = 12
PRIOR = 15  # games of pull toward the overall loss rate
Z = 1.96
DECIDED = ("phase", "allowed", "missed", "hung-piece", "clock")
WHERE = ("opening", "colour", "time-class")
CLOCK = {"move-under-5s": ("under 5s", "Deciding move in under 5 seconds"),  # (label, row name)
         "timeout": ("lost on time", "Lost on time"), "unknown": ("clock unknown", "Clock unknown")}


def wilson(k: int, n: int, z: float = Z) -> tuple[float, float]:
    if n == 0:
        return 0.0, 1.0
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return max(0.0, c - h), min(1.0, c + h)


def shrunk(losses: int, games: int, overall: float) -> float:
    return (losses + PRIOR * overall) / (games + PRIOR)


def _words(name: str) -> str:
    return re.sub(r"(?<=[a-z])(?=[A-Z0-9])", " ", name).lower()


def label(kind: str, name: str) -> str:
    if kind == "clock":
        return CLOCK[name][0] if name in CLOCK else name
    if kind in ("allowed", "missed"):
        return f"{kind} {_words(name)}"
    if kind == "hung-piece":
        return f"hung a {name}"
    if kind == "colour":
        return f"as {name}"
    return name if kind == "opening" else _words(name)


def name(kind: str, tag: str) -> str:
    """The row name the page and the Gaming band show."""
    short = label(kind, tag)
    if kind == "phase":
        return f"Decided in the {short}"
    if kind == "colour":
        return f"Playing {tag}"
    if kind == "time-class":
        return f"{short.capitalize()} games"
    if kind == "clock":
        return CLOCK[tag][1] if tag in CLOCK else short.capitalize()
    if kind == "opening" and tag == "other":
        return "Other openings"
    return short[:1].upper() + short[1:]


def _day(epoch: int) -> str:
    return datetime.fromtimestamp(epoch).date().isoformat()  # local, the day chess.com shows him


def lists(conn) -> dict:
    games = conn.execute("SELECT uuid, result, end_epoch FROM game").fetchall()
    result = {g["uuid"]: g["result"] for g in games}
    losses = sum(r == "loss" for r in result.values())
    overall = losses / len(games) if games else 0.0
    rng = [_day(min(g["end_epoch"] for g in games)), _day(max(g["end_epoch"] for g in games))] if games else [None, None]
    base = conn.execute("SELECT count(DISTINCT game_uuid) FROM move_label WHERE deciding = 1").fetchone()[0]

    groups: dict[tuple[str, str], set[str]] = {}
    # 'unknown' marks a line too short to read a motif from: a gap in the detector, not a weak spot
    for r in conn.execute("SELECT DISTINCT game_uuid, kind, name FROM tag WHERE name != 'unknown'"):
        groups.setdefault((r["kind"], r["name"]), set()).add(r["game_uuid"])

    decided, where = [], []
    for (kind, tag), us in groups.items():
        row = {"id": f"{kind}:{tag}", "name": name(kind, tag), "kind": kind}
        if kind in DECIDED:
            lost = sorted(u for u in us if result.get(u) == "loss")
            if lost:
                n = len(lost)
                # lost on time often has no deciding move, so its share is of all losses (the approved look's rule)
                b = losses if (kind, tag) == ("clock", "timeout") else base
                decided.append({**row, "n": n, "share": n / b if b else 0.0, "base": b, "games": lost,
                                "fold": n < GATE})
        elif kind in WHERE:
            n = len(us)
            lost = sorted(u for u in us if result.get(u) == "loss")
            lo, hi = wilson(len(lost), n)
            where.append({**row, "n": n, "l": len(lost), "r": len(lost) / n, "lo": lo, "hi": hi,
                          "s": shrunk(len(lost), n, overall), "games": lost, "fold": n < GATE})
    decided.sort(key=lambda x: (-x["n"], x["id"]))
    where.sort(key=lambda x: (-x["l"], -x["n"], x["id"]))
    return {"decided": decided, "decided_base": base, "where": where, "overall": overall, "range": rng, "gate": GATE}
