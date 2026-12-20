"""Pull Sam's chess.com games into data/chess.db (spec Pipeline 1).

Every monthly archive not yet fetched in full: a month counts as done once a fetch of it ran on or
after the first day of the month after next (table archive, migration 004), so the current and previous
month are refetched every run (games arrive late) and a run that missed a month catches it up.
Standard rules only. One request at a time.

    python3 -m chess_review.pull [--db PATH]
"""

from __future__ import annotations

import argparse
import io
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # dashboard/: vault_path, sqlite_helpers

import chess.pgn  # noqa: E402

from chess_review import db  # noqa: E402
from chess_review.families import family  # noqa: E402

USER = "sam_quan2"
ARCHIVES_URL = f"https://api.chess.com/pub/player/{USER}/games/archives"
UA = "vault-hub-chess/1.0"
DRAWS = {"agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient"}


def fetch(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def opening_name(eco_url: str) -> str:
    """'.../openings/Italian-Game-Two-Knights-Defense-4.d4' -> 'Italian Game Two Knights Defense'."""
    slug = (eco_url or "").rstrip("/").rsplit("/", 1)[-1]
    slug = re.split(r"\.\.\.|-(?=\d)", slug)[0]
    return slug.replace("-", " ").strip()


def month_of(archive_url: str) -> str:
    return "/".join(archive_url.rstrip("/").split("/")[-2:])


def parse_game(g: dict, archive: str) -> dict | None:
    """One archive entry to a game row, or None for a variant (crazyhouse, chess960...)."""
    if g.get("rules") != "chess":
        return None
    white = g["white"]["username"].lower() == USER
    me, opp = (g["white"], g["black"]) if white else (g["black"], g["white"])
    if me["result"] == "win":
        result, reason = "win", opp["result"]
    elif me["result"] in DRAWS:
        result, reason = "draw", me["result"]
    else:
        result, reason = "loss", me["result"]
    pg = chess.pgn.read_game(io.StringIO(g["pgn"]))
    plies = sum(1 for _ in pg.mainline_moves()) if pg else 0
    name = opening_name(g.get("eco", ""))
    return {
        "uuid": g["uuid"], "url": g["url"], "archive": archive, "end_epoch": int(g["end_time"]),
        "time_class": g["time_class"], "time_control": g["time_control"],
        "colour": "white" if white else "black", "result": result, "end_reason": reason,
        "rating": me.get("rating"), "opp_rating": opp.get("rating"), "opponent": opp.get("username", ""),
        "opening": name, "family": family(name), "pgn": g["pgn"], "plies": plies, "pulled_at": db.now(),
    }


def settled(month: str) -> str:
    """'2026/10' -> '2026-12-01T00:00:00Z': a fetch at or after this time holds every game of the month."""
    y, m = map(int, month.split("/"))
    y, m = (y + 1, m - 10) if m > 10 else (y, m + 2)
    return f"{y:04d}-{m:02d}-01T00:00:00Z"


def months_to_fetch(archives: list[str], fetched: dict[str, str]) -> list[str]:
    """Archive urls whose month has no fetch since it settled. fetched = {month: last fetched_at}."""
    return [a for a in archives if fetched.get(month_of(a), "") < settled(month_of(a))]


def run(conn) -> tuple[int, int]:
    """Returns (pulled, skipped). skipped = variants plus games already stored."""
    archives = fetch(ARCHIVES_URL)["archives"]
    fetched = {r[0]: r[1] for r in conn.execute("SELECT month, fetched_at FROM archive")}
    pulled = skipped = 0
    for i, url in enumerate(months_to_fetch(archives, fetched)):
        if i:
            time.sleep(0.5)  # ponytail: fixed courtesy gap; chess.com asks for serial requests, not a rate
        archive = month_of(url)
        at = db.now()  # taken before the request: a game finishing mid-fetch is not counted as seen
        for g in fetch(url).get("games", []):
            row = parse_game(g, archive)
            if row is None:
                skipped += 1
                continue
            cur = conn.execute(
                f"INSERT INTO game ({', '.join(row)}) VALUES ({', '.join('?' * len(row))}) "  # noqa: S608  # column names are parse_game's fixed keys
                "ON CONFLICT (uuid) DO NOTHING", list(row.values()))
            if cur.rowcount:
                pulled += 1
            else:
                skipped += 1
        conn.execute("INSERT INTO archive (month, fetched_at) VALUES (?, ?) "
                     "ON CONFLICT (month) DO UPDATE SET fetched_at = excluded.fetched_at", (archive, at))
        conn.commit()
    return pulled, skipped


def main(argv=None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", type=Path, default=None)
    a = ap.parse_args(argv)
    c = db.connect(a.db or db.default_db())
    try:
        pulled, skipped = run(c)
    finally:
        c.close()
    print(f"pulled {pulled}, skipped {skipped}")


if __name__ == "__main__":
    main()
