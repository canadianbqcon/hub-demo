"""herdr over its own socket: one JSON line per request, about 2 ms where the command line takes half a second.

Typed text stays with conductor/herdr.py submit(), which watches the box between text and enter.
"""

from __future__ import annotations

import json
import os
import socket
import time
from pathlib import Path

from console import procs

SOCK = Path.home() / ".config" / "herdr" / "herdr.sock"
SESSIONS = Path.home() / ".claude" / "sessions"
RETRY = 1.0  # seconds before listening again
QUIET = 5.0  # seconds without an event before the tabs are read anyway, in case one was missed
OPENING, SOON = 30.0, 0.5  # seconds after a pane opened or closed in which the tabs are read this often
_ALWAYS = ("pane.created", "pane.closed", "pane.agent_detected", "tab.created", "tab.closed", "tab.renamed", "tab.moved")


class Error(Exception):
    pass


class Down(Error):
    """herdr is not there: nothing was sent."""


class Unsure(Error):
    """It failed after the request went out: it may have been carried out."""


class Refused(Error):
    """herdr said no: nothing was carried out."""


def _open(method: str, params: dict, timeout: float):
    """(socket, reader, result) after herdr's first answer line."""
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(timeout)
    try:
        s.connect(str(SOCK))
    except OSError as e:
        s.close()
        raise Down(str(e)) from e
    try:
        s.sendall((json.dumps({"id": "console", "method": method, "params": params}) + "\n").encode())
        reader = s.makefile("rb")
        got = json.loads(reader.readline())
        if got.get("error"):
            raise Refused(got["error"].get("code") or "refused")
        return s, reader, got["result"]
    except Refused:
        s.close()
        raise
    except (OSError, ValueError, KeyError, AttributeError) as e:  # no answer, or half of one
        s.close()
        raise Unsure(f"{method}: {e}") from e


def call(method: str, params: dict, timeout: float = 3) -> dict:
    s, reader, result = _open(method, params, timeout)
    reader.close()
    s.close()
    return result


def agents() -> list[dict]:
    """The open Claude tabs: {pane, tab_id, label, panes, status, session_id, title, cwd}."""
    found = call("agent.list", {})["agents"]
    tabs = {t["tab_id"]: t for t in call("tab.list", {})["tabs"]}
    return [{"pane": a["pane_id"], "tab_id": a["tab_id"], "label": tabs[a["tab_id"]].get("label") or "",
             "panes": tabs[a["tab_id"]].get("pane_count") or 1, "status": a.get("agent_status") or "",
             "session_id": (a.get("agent_session") or {}).get("value") or "",
             "title": a.get("terminal_title_stripped") or "", "cwd": a.get("cwd") or ""}
            for a in found if a.get("agent") == "claude" and a.get("tab_id") in tabs]


def esc(pane: str) -> None:
    call("pane.send_keys", {"pane_id": pane, "keys": ["esc"]})


def _panes() -> list[str]:
    return [p["pane_id"] for p in call("pane.list", {})["panes"]]


def listen(on_change, stop) -> None:
    """Calls on_change() after every change of a pane or tab, until stop is set. Also after each (re)connection
    and every QUIET seconds, for what was missed, and when herdr does not answer, so the caller notices.
    More often just after a pane opened: herdr says nothing when it learns the session of a new tab."""
    while not stop.is_set():
        try:
            _listen_once(on_change, stop)
        except (Error, OSError):  # herdr restarting, or a named pane closed meanwhile
            on_change()
            stop.wait(RETRY)


def _listen_once(on_change, stop) -> None:
    """Returns when the panes changed: herdr takes a pane's status events only by its name."""
    panes = _panes()
    s, reader, _ = _open("events.subscribe", {"subscriptions": [
        *({"type": "pane.agent_status_changed", "pane_id": p} for p in panes), *({"type": t} for t in _ALWAYS)]}, 3)
    with s, reader:
        on_change()
        if set(_panes()) != set(panes):  # opened or closed before the subscription held
            return
        s.settimeout(0.5)
        buf, new = b"", time.monotonic() + OPENING  # a pane that opens or closes starts this function again
        pause = lambda: SOON if time.monotonic() < new else QUIET  # noqa: E731
        due = time.monotonic() + pause()
        while not stop.is_set():
            if time.monotonic() >= due:
                on_change()
                due = time.monotonic() + pause()
            try:
                got = s.recv(65536)
            except TimeoutError:
                continue
            if not got:
                raise Unsure("events: closed")
            *lines, buf = (buf + got).split(b"\n")
            if lines:
                on_change()
                due = time.monotonic() + pause()
            if any(b'"event":"pane_created"' in ln.replace(b" ", b"") or b'"event":"pane_closed"' in ln.replace(b" ", b"") for ln in lines):
                return


def stamp(pid: int) -> int | None:
    """Changes with every write of session()'s file. Costs one stat."""
    try:
        return (SESSIONS / f"{pid}.json").stat().st_mtime_ns
    except OSError:
        return None


def session(pid: int) -> dict | None:
    """Claude Code's own record of one of its processes; None when it cannot be read right now."""
    try:
        d = json.loads((SESSIONS / f"{pid}.json").read_text(encoding="utf-8"))
        return {"session_id": str(d["sessionId"]), "status": d.get("status") or "", "changed": d.get("statusUpdatedAt"),
                "began": float(d.get("startedAt") or 0), "start": d.get("procStart")}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


def sessions() -> dict[int, dict]:
    """The records of the live processes: {pid: {session_id, start, began}}, start "" when not known."""
    found = {}
    for name in os.listdir(SESSIONS) if SESSIONS.is_dir() else []:
        stem, dot, ext = name.partition(".")
        if ext != "json" or not stem.isdigit():
            continue
        pid = int(stem)
        try:
            os.kill(pid, 0)  # thousands of old files stay behind: this costs nothing, a look on the Mac is a process
        except PermissionError:
            pass
        except (OSError, OverflowError):
            continue
        st, start = procs.look(pid)
        said = None if procs.ended(st) else session(pid)
        if said and (not start or _same(start, said["start"], said["began"])):
            found[pid] = {"session_id": said["session_id"], "start": start or "", "began": said["began"]}
    return found


def _same(start: str, said, began: float) -> bool:
    if procs.MAC:  # what Claude Code writes there was not looked at: a process begun after the file is another one
        return time.mktime(time.strptime(start, procs.LSTART)) * 1000 <= began + 2000
    return start == str(said)
