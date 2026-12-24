"""What he and Claude said in his conversations, held in memory, and the search over it.

past.py says which conversations are his and which job each belongs to; the text of a line comes only from transcript._entry,
so what is searched is what the page draws. Nothing is read before the first search or the first opening of Past. Read only."""

from __future__ import annotations

import logging
import re
import threading
import time
from dataclasses import dataclass

from console import past, transcript

JOBS = 60
WAIT = 0.3  # seconds a search waits for what the files gained since
SPEAKS = (b'"user"', b'"assistant"', b'"queued_command"')
WORDS = re.compile(rb'"text"|"content":\s*"|"queued_command"')
QUOTES = str.maketrans("\u2018\u2019\u201c\u201d", "''\"\"")  # an iPhone types curly ones


@dataclass(frozen=True)
class Talk:
    """What was said in one conversation, up to a byte of its file."""
    stat: tuple  # (inode, size, mtime) at the last read
    pos: int = 0
    lines: tuple = ()  # (card key, time, "you" or "claude", the text as it is searched), oldest first


_talks: dict[str, Talk] = {}  # by session id; only the reading thread writes, one finished Talk at a time
_failed: set[str] = set()
_cond = threading.Condition()
_asked = _done = 0
_reading = False


# reading

def read() -> int:
    """Asks for a round over the files, on the one reading thread; what is asked during a round becomes one more. The number is for wait()."""
    global _asked, _reading
    with _cond:
        _asked += 1
        if not _reading:
            _reading = True
            threading.Thread(target=_rounds, name="console-said", daemon=True).start()
        return _asked


def wait(turn: int, seconds: float = WAIT) -> bool:
    with _cond:
        return _cond.wait_for(lambda: _done >= turn, seconds)


def _rounds() -> None:
    global _done, _reading
    while True:
        with _cond:
            if _done == _asked:
                _reading = False
                return
            turn = _asked
        try:
            _round()
        except Exception:  # the thread must live to answer the next one
            logging.exception("console: reading what was said failed")
        with _cond:
            _done = turn
            _cond.notify_all()


def _round() -> None:
    his = past.his()
    for sid in _talks.keys() - his.keys():
        del _talks[sid]
    _failed.intersection_update(his)
    for sid, path in his.items():
        was = _talks.get(sid)
        try:
            st = path.stat()
            stat = (st.st_ino, st.st_size, st.st_mtime_ns)
            if was and was.stat == stat:
                continue
            _talks[sid] = _more(was, path, stat)
            _failed.discard(sid)
        except FileNotFoundError:  # deleted since it was listed: nothing left to find in it
            _talks[sid] = Talk((0, 0, 0))
            _failed.discard(sid)
        except (OSError, ValueError, LookupError, TypeError, AttributeError):
            _failed.add(sid)
        time.sleep(past.REST)


def _more(was: Talk | None, path, stat: tuple) -> Talk:
    if was is None or was.stat[0] != stat[0] or stat[1] < was.pos:
        was = Talk(stat)
    pos, lines = was.pos, []
    with open(path, "rb") as f:
        f.seek(pos)
        for line in f:
            if not line.endswith(b"\n"):  # half written: the next round reads it whole
                break
            if any(s in line for s in SPEAKS) and WORDS.search(line):
                lines += [(e["key"], e["at"] if isinstance(e["at"], str) else "", e["k"], fold(e["text"]))
                          for e in transcript._entry(line, pos) if e["k"] in ("you", "claude") and e["text"]]
            pos += len(line)
    return Talk(stat, pos, was.lines + tuple(lines))


# searching

def fold(text: str) -> str:
    """The text as it is searched."""
    return text.lower().translate(QUOTES)


def search(q: str, job: str | None = None, live_ids=()) -> dict | None:
    """{jobs, of, total, unread, failed}, each job with its newest match, newest first, those open in a tab before the others. job: only the job this conversation
    belongs to, with all its matches; None when it is not known. of: how many jobs there are."""
    words, long = fold(q).split(), len(q.strip()) > 1
    jobs = past.jobs()
    of = len(jobs)
    if job is not None:
        jobs = [j for j in jobs if job == j["session_id"] or job in j["ids"]][:1]
        if not jobs:
            return None
    found = []
    for j in jobs if words else ():
        hits = [(line[1], sid, line) for sid in j["ids"] if long and (t := _talks.get(sid))
                for line in t.lines if all(w in line[3] for w in words)]
        if hits or all(w in fold(j["name"]) for w in words):
            hits.sort(key=lambda h: h[:2], reverse=True)
            found.append((hits[0][0] if hits else j["end"], j, hits))
    found.sort(key=lambda f: (f[1]["session_id"] in live_ids or bool(f[2]) and f[2][0][1] in live_ids, f[0], f[1]["session_id"]), reverse=True)
    known = past.his()
    return {
        "jobs": [{"session_id": j["session_id"], "name": j["name"], "end": j["end"], "parts": j["parts"], "n": len(hits),
                  "hits": [{"session_id": sid, "key": line[0], "at": at, "who": line[2]} for at, sid, line in (hits if job else hits[:1])]}
                 for _, j, hits in found[:JOBS]],
        "of": of, "total": len(found), "unread": sum(s not in _talks and s not in _failed for s in known), "failed": len(_failed)}
