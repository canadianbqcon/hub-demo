"""What the page did to each tab and what came of it, one JSON line each, so a message found unsent can be traced afterwards.

Never the words of a message. The file is for a person to read; nothing in the Hub does.
"""

from __future__ import annotations

import json
import logging
import time
from datetime import datetime
from logging.handlers import RotatingFileHandler
from pathlib import Path

PATH = Path.home() / ".cache" / "console-actions.jsonl"
log = logging.getLogger("console.record")
_last: dict[str, tuple[str, float]] = {}  # pane -> the newest press on it, and when it began


def start() -> None:
    """Only the running program writes the file: this one and the one before it, 2 MB each."""
    PATH.parent.mkdir(parents=True, exist_ok=True)
    log.addHandler(RotatingFileHandler(PATH, maxBytes=2_000_000, backupCount=1, encoding="utf-8", delay=True))
    log.setLevel(logging.INFO)
    log.propagate = False


def write(what: str, pane: str, **more) -> None:
    at = datetime.now().astimezone().isoformat(timespec="milliseconds")
    log.info("%s", json.dumps({"at": at, "what": what, "pane": pane, **more}, ensure_ascii=False))


def press(pane: str, what: str) -> None:
    _last[pane] = (what, time.time())


def last(pane: str) -> dict:
    """The newest press on this tab from the page and the seconds since; None for a tab it never touched."""
    what, at = _last.get(pane, (None, None))
    return {"last": what, "ago": at and round(time.time() - at, 1)}
