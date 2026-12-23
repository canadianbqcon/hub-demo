"""TFT Hub blueprint, routes under /tft: the page and one JSON snapshot.

The snapshot is built from the four cache files only. A source past its TTL is refreshed
on one shared background thread (one source at a time, each queued at most once), so a
request never waits on a remote site.
"""
import logging
import threading
import time

from flask import Blueprint, jsonify, make_response, render_template

from . import merge, sources

logger = logging.getLogger(__name__)

bp = Blueprint(
    "tft", __name__,
    template_folder="frontend",
    static_folder="frontend/static",
    url_prefix="/tft",
)

ORDER = ("gamedata", "meta", "academy", "me")  # gamedata first: academy filters by its set
_lock = threading.Lock()
_queued, _worker = [], None  # names waiting or running; the worker thread, None when idle
_busy = set()


def _drain():
    global _worker
    while True:
        with _lock:
            if not _queued:
                _worker = None
                return
            name = _queued.pop(0)
        try:
            getattr(sources, name)()
        except Exception:
            logger.exception("tft refresh %s failed", name)
        finally:
            with _lock:
                _busy.discard(name)


def _kick(caches):
    global _worker
    now = time.time()
    with _lock:
        for name in ORDER:
            if name in _busy or not sources._due(name, caches[name], now):
                continue
            _busy.add(name)
            _queued.append(name)
        if _queued and _worker is None:
            _worker = threading.Thread(target=_drain, name="tft-refresh", daemon=True)
            _worker.start()


@bp.route("/")
def index():
    modules, connectors = [], {}
    try:  # shell context is cosmetic; the page still works without it
        from gaming.api import _connectors
        from hub_modules import MODULES as modules
        connectors = _connectors()
    except Exception:
        pass
    resp = make_response(render_template("tft.html", modules=modules, connectors=connectors))
    resp.headers["Cache-Control"] = "no-store"
    return resp


@bp.route("/api/data")
def data():
    caches = {n: sources.load(n) for n in ORDER}
    _kick(caches)
    body = lambda n, k: (caches[n]["data"] or {}).get(k)  # noqa: E731
    gd = {k: body("gamedata", k) or ({} if k != "components" else []) for k in ("champs", "items", "augs", "components")}
    comps = merge.rows(body("meta", "comps") or [], body("academy", "comps") or [], gd)
    me = merge.mine(comps, body("me", "games") or [], gd)
    me["rank"] = body("me", "rank")
    resp = jsonify({
        "comps": comps, "me": me, "gd": gd, "patch": body("meta", "patch"),
        "status": {n: {k: c[k] for k in ("last_success_at", "last_attempt_at", "error", "source_updated")}
                   for n, c in caches.items()},
    })
    return resp  # no Cache-Control: app-wide _conditional_json answers 304 when unchanged
