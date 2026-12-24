"""The Console program: every Console route but the page itself, on port 5004, for this computer only.

The Hub serves /console/ and starts this program. It holds the tabs' state in memory, so an open
page keeps going while the Hub restarts. Two callers, two rules:
/console/api/   the page. Hub addresses only, and the Hub's sign-in when that is on.
/console/feed/  the add-on, the permission hook and the Hub. This computer only, never on the tailnet.
"""

from __future__ import annotations

import logging
import os
import signal
import sys
import time
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit

_HERE = Path(__file__).resolve().parent
_HUB, _DASHBOARD, ROOT = _HERE.parent, _HERE.parents[1], _HERE.parents[2]
# Run as a script, Python puts console/ first, where api.py and report.py would shadow the Hub's own names.
sys.path[:] = [str(_HUB), str(_DASHBOARD)] + [p for p in sys.path if Path(p or ".").resolve() not in (_HERE, _HUB, _DASHBOARD)]

import envfile  # noqa: E402

if __name__ == "__main__":
    envfile.load()  # before config, which reads the sign-in switch at import

import config  # noqa: E402
import serve  # noqa: E402
from flask import Flask, Response, jsonify, request, session  # noqa: E402

PORT = 5004
HOSTS = ("127.0.0.1", "::1")
PAGES = ("http://localhost:5002", "http://127.0.0.1:5002")  # the Hub's page, which calls this port from another address
FEED_BODY = 1024 * 1024
_LOOPBACK_NAMES = ("127.0.0.1", "localhost", "::1")


def loaded_files() -> dict[str, tuple[int, int]]:
    """Every file this program has loaded from the code repo, plus dashboard/.env: path -> (size, mtime_ns)."""
    paths = {getattr(m, "__file__", None) for m in list(sys.modules.values())}
    root = str(ROOT) + os.sep
    out = {}
    for p in [p for p in paths if p and p.startswith(root)] + [str(envfile.PATH)]:
        try:
            st = os.stat(p)
            out[p] = (st.st_size, st.st_mtime_ns)
        except OSError:
            out[p] = (0, 0)
    return out


_at_start: dict[str, tuple[int, int]] = {}
_started_ns = time.time_ns()


def _changed() -> bool:
    """A file imported after the start has no first reading, so it counts once it is newer than this program."""
    return any(v != _at_start[p] if p in _at_start else v[1] > _started_ns for p, v in loaded_files().items())


def _stop() -> None:
    os.kill(os.getpid(), signal.SIGTERM)  # serve.py: this answer still goes out, then the program ends


def _host() -> str:
    try:
        return urlsplit("//" + request.host).hostname or ""
    except ValueError:
        return ""


def _refuse(code: int, error: str):
    return jsonify({"error": error}), code


def _feed_gate():
    if not request.path.startswith("/console/feed/"):
        return None
    proxied = "X-Forwarded-For" in request.headers or "Tailscale-User-Login" in request.headers
    # the Host check stops a DNS-rebound page; the header one stops any page, which would need a preflight to set it
    if (proxied or _host() not in _LOOPBACK_NAMES or request.remote_addr not in HOSTS
            or request.headers.get("X-Console-Feed") != "1"):
        return _refuse(403, "this computer only")
    if request.method == "POST":
        if request.content_length is None:
            return _refuse(411, "length required")
        if request.content_length > FEED_BODY:
            return _refuse(413, "body too large")
    return None


def _from_our_page() -> bool:
    host, origin, site = _host(), request.headers.get("Origin"), request.headers.get("Sec-Fetch-Site")
    if host not in _LOOPBACK_NAMES and not host.endswith(".ts.net"):
        return False
    if origin is not None:
        return origin in PAGES or (urlsplit(origin).netloc == request.host and site in (None, "same-origin"))
    # browsers name the origin on every POST; a GET without one is the page at the tailnet address, or curl
    return site == "same-origin" or (request.method in ("GET", "HEAD") and site in (None, "none"))


def _page_gate():
    if not request.path.startswith("/console/api/"):
        return None
    if "Tailscale-Funnel-Request" in request.headers:  # from the open internet, whatever the rows say; Tailscale alone sets it
        return _refuse(403, "not on a public address")
    if not _from_our_page():
        return _refuse(403, "the Hub's own pages only")
    if request.method == "OPTIONS":
        return Response(status=204)  # browsers send it without the cookie
    if config.EXPOSED and not session.get("authed"):
        return _refuse(401, "sign in on the Hub")
    return None


def _allow_page(resp):
    """On refusals too, or the browser hides the reason from the page."""
    origin = request.headers.get("Origin")
    if request.path.startswith("/console/api/"):
        resp.headers.add("Vary", "Origin")
        if origin in PAGES:
            resp.headers["Access-Control-Allow-Origin"] = origin
            resp.headers["Access-Control-Allow-Credentials"] = "true"
            if request.method == "OPTIONS":
                resp.headers["Access-Control-Allow-Methods"] = "GET, POST"
                resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
                resp.headers["Access-Control-Max-Age"] = "600"
    return resp


def make_app() -> Flask:
    from console import api, permissions
    app = Flask("console", static_folder=None)
    app.secret_key = config.load_or_create_secret_key()  # the Hub's cookie, which browsers send to every port of a host
    app.permanent_session_lifetime = timedelta(days=7)   # as app.py
    app.before_request(_feed_gate)
    app.before_request(_page_gate)
    app.after_request(_allow_page)
    app.register_blueprint(api.bp)

    @app.get("/console/feed/hello")
    def hello():
        return jsonify({"app": "console", "pid": os.getpid(), "boot": serve.BOOT_ID})

    @app.post("/console/feed/refresh")
    def refresh():
        """The Hub asks once after each of its own starts: new code on disk is picked up by starting again."""
        if not _changed():
            return jsonify({"state": "current"})
        permissions.settle()  # a hook reads once a second; a click it has not read yet would be lost
        _stop()
        return jsonify({"state": "restarting"})

    _at_start.clear()
    _at_start.update(loaded_files())
    return app


if __name__ == "__main__":
    logging.getLogger("werkzeug").setLevel(logging.WARNING)  # the add-ons post many times a second
    app = make_app()
    from console import live, record
    record.start()
    live.start()
    serve.run(app, int(sys.argv[1]) if len(sys.argv) > 1 else PORT, HOSTS, "console")
