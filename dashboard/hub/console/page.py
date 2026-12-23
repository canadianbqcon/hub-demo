"""The Hub's side of the Console: the page with its static files, and one thread that keeps console/server.py running and up to date.

It starts the program when nothing listens on its port, asks it once per Hub start to pick up new code, and keeps
its path on the Hub's own Tailscale address. No service file on either computer, so a pull is the whole install.
"""

from __future__ import annotations

import http.client
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

from flask import Blueprint, send_from_directory

from vault_path import is_sandbox, vault_root

HUB_PORT = 5002  # only the everyday Hub looks after the program, never a test copy on another port
PORT = 5004
UNIT = "hub-console"
SERVER = Path(__file__).resolve().parent / "server.py"
LOG = Path.home() / ".cache" / "console-program.log"
EVERY = 5.0
ROWS_EVERY = 600.0
SLOW = 60.0  # between starts once three in a row never answered
REFUSED = "refused"
PHONE_PATH = True  # the page uses the program, so the https address needs its path too


_FRONTEND = Path(__file__).resolve().parent / "frontend"
bp = Blueprint("console", __name__, static_folder="frontend/static", url_prefix="/console")


@bp.get("/")
def index():
    return send_from_directory(_FRONTEND, "console.html")


def _ask(method: str, path: str):
    """The program's JSON answer, REFUSED when nothing listens, None for silence or anything else."""
    c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=3)
    try:
        c.request(method, path, body=b"" if method == "POST" else None, headers={"X-Console-Feed": "1"})
        r = c.getresponse()
        got = json.loads(r.read())
        return got if r.status == 200 and isinstance(got, dict) else None
    except ConnectionRefusedError:
        return REFUSED
    except (OSError, ValueError, http.client.HTTPException):
        return None
    finally:
        c.close()


def _env() -> dict[str, str]:
    """By name, since systemd-run hands over nothing. Not the sign-in switch: the program reads dashboard/.env itself."""
    return {"VAULT_PATH": str(vault_root()), "HOME": str(Path.home()), "PATH": os.environ.get("PATH", os.defpath)}


class Keeper:
    def __init__(self):
        self.refreshed = False
        self.child: subprocess.Popen | None = None  # the Mac's, while this Hub knows it
        self.unanswered = 0
        self.started = self.rows_at = float("-inf")
        self.said = ""

    def say(self, line: str) -> None:
        if line and line != self.said:  # once, not every 5 s
            print(f"console program: {line}", flush=True)
        self.said = line

    def tick(self, now: float) -> None:
        got = _ask("GET", "/console/feed/hello")
        if got == REFUSED:
            self.start(now)
        elif not isinstance(got, dict) or got.get("app") != "console":
            self.say(f"port {PORT} is taken by something that does not answer as the Console")
        else:
            self.unanswered = 0
            self.say("")
            if not self.refreshed:
                answer = _ask("POST", "/console/feed/refresh")
                self.refreshed = isinstance(answer, dict) and answer.get("state") in ("current", "restarting")
        if PHONE_PATH and now - self.rows_at >= ROWS_EVERY:
            from trips import api_access
            warn = api_access.write_hub_rows()
            if warn is not None:  # None: the share button is at it, so again on the next tick
                self.rows_at = now
                for w in warn:
                    print(f"console program: {w}", flush=True)

    def start(self, now: float) -> None:
        cmd, env = [sys.executable, str(SERVER)], _env()
        if shutil.which("systemd-run"):
            r = subprocess.run(
                # beside app.slice, which holds every tab and all their test runs, not among them, and first in line for a
                # processor: at equal weight it stood in the queue for up to 91 ms on a busy PC, at 1000 for up to 52, at the top weight 19
                ["systemd-run", "--user", "--slice=-.slice", f"--unit={UNIT}", "--collect", "--quiet", "-p", "CPUWeight=10000",
                 # StartLimitIntervalSec=0: with systemd's defaults a crash at start is dropped within 3 s. No growing delay
                 # (RestartSteps): its counter never falls back, and a stop to pick up new code counts too, so the page
                 # ended up without its program for 5 s each time
                 "-p", "Restart=always", "-p", "RestartSec=0.5",
                 "-p", "StartLimitIntervalSec=0", "-p", "TimeoutStopSec=10",
                 f"--working-directory={SERVER.parents[1]}", *(f"--setenv={k}={v}" for k, v in env.items()), *cmd],
                capture_output=True, text=True, timeout=20)
            # a name in use means systemd is already bringing it back
            self.say("" if r.returncode == 0 or "already" in r.stderr else f"did not start: {r.stderr.strip()[-300:]}")
            return
        if self.child is not None:
            if self.child.poll() is None:
                return  # still coming up
            self.child, self.unanswered = None, self.unanswered + 1
        if self.unanswered >= 3 and now - self.started < SLOW:
            self.say(f"ended {self.unanswered} times without answering, see {LOG}")
            return
        self.started = now
        LOG.parent.mkdir(parents=True, exist_ok=True)
        with LOG.open("ab") as out:
            self.child = subprocess.Popen(cmd, cwd=SERVER.parents[1], env=env, stdin=subprocess.DEVNULL, stdout=out,
                                          stderr=subprocess.STDOUT, start_new_session=True)  # outlives this Hub


def _loop() -> None:
    keeper = Keeper()
    while True:
        try:
            keeper.tick(time.monotonic())
        except Exception as e:
            keeper.say(f"check failed: {e!r}")
        time.sleep(EVERY)


def start(port: int) -> None:
    if port == HUB_PORT and not is_sandbox():
        threading.Thread(target=_loop, daemon=True, name="console-program").start()
