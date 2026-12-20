"""Mark mode Hub blueprint: /marks/frame and /marks/api/*.

The frame page wraps a Hub page in an iframe so the marker overlay can sit
over it. Save takes multipart meta (JSON) plus an optional full PNG (the crop is cut from it); when
the browser could not capture, the page is re-rendered headlessly. Design:
docs/specs/2026-10-12-hub-mark-mode-design.md.
"""

from __future__ import annotations

import ipaddress
import json
import os
import re
import socket
import sqlite3
from urllib.parse import urlsplit

from flask import Blueprint, jsonify, render_template, request, send_from_directory

# package imports: a bare "import store" would collide with workbench's store module
from marks import render, store  # noqa: E402
from numbered_choices import other_lines  # noqa: E402  (dashboard/ is on sys.path via marks.store)
from workbench import store as wb_store  # noqa: E402  package import: bare "store" is marks'
from workbench.api import holds  # noqa: E402  the waiting answers: a mark answer is one of them

bp = Blueprint("marks", __name__, template_folder="frontend", url_prefix="/marks")
wb_store.answer_db_errors(bp)   # the ledger lives in workbench.db: one answer for its trouble (run 31, 215)

MAX_UPLOAD = 25 * 1024 * 1024  # ponytail: two viewport PNGs at 4K fit with room to spare


def _ours(host) -> bool:
    """A DNS-rebinding page controls Host and Origin together, so each is checked
    on its own: a non-public IP literal (loopback, LAN, WSL, tailnet; rebinding
    needs a name, and a public one would let any VPS page post over plain http,
    where browsers send no Sec-Fetch-Site), localhost, this machine's name, or a
    tailnet *.ts.net name."""
    h = urlsplit("//" + (host or "")).hostname or ""
    try:
        ip = ipaddress.ip_address(h)
        # 6to4 and Teredo wrap a public IPv4 but read as non-global
        return not ip.is_global and not getattr(ip, "sixtofour", None) and not getattr(ip, "teredo", None)
    except ValueError:
        return h in ("localhost", socket.gethostname().lower()) or h.endswith(".ts.net")


@bp.get("/frame")
def frame():
    u = request.args.get("u", "")
    if not render.hub_path(u):
        return jsonify({"error": "u must be a Hub path"}), 400
    # the session name is fixed when the frame opens, so a retried first save
    # whose response was lost lands in the same session
    return render_template("frame.html", u=u, session=store.session_name())


@bp.get("/api/session")
def session():
    """The session name for mark mode opened over a page (marks.js), fixed on entry like the frame's."""
    return jsonify({"session": store.session_name()})


def _same_site() -> bool:
    site = request.headers.get("Sec-Fetch-Site")
    origin = request.headers.get("Origin")
    return not ((site and site not in ("same-origin", "none")) or not _ours(request.host)
                or (origin is not None and not _ours(urlsplit(origin).netloc)))


@bp.post("/api/mark")
def save_mark():
    # Another site's page can post here (multipart needs no CORS preflight), and
    # /marks treats the comment as Sam's request: same-origin callers only.
    if not _same_site():
        return jsonify({"error": "cross-site save refused"}), 403
    # a chunked body has no length to check up front; the browser always sends one
    if request.content_length is None:
        return jsonify({"error": "Content-Length required"}), 411
    if request.content_length > MAX_UPLOAD:
        return jsonify({"error": "upload too large"}), 413
    try:
        meta = json.loads(request.form.get("meta", ""))
        if not isinstance(meta, dict):
            raise ValueError
    except ValueError:
        return jsonify({"error": "meta must be a JSON object"}), 400
    full = request.files["full"].read() if "full" in request.files else None
    if full is not None and not full.startswith(b"\x89PNG"):
        return jsonify({"error": "full must be a PNG"}), 400
    crop = None
    try:
        session = meta.pop("session", None) or store.new_session()
        capture = meta.get("capture")
        # the crop is always cut here, from the full shot (which already has the mark drawn on it),
        # so the before and the after shot share render.frame
        if full is not None and capture != "rerender":
            try:
                crop = render.crop_frame(full, meta["rect"], meta["viewport"])
            except Exception:
                full = None
        if capture == "rerender" or (crop is None and capture != "none"):
            cookie = request.headers.get("Cookie") if os.environ.get("DASHBOARD_EXPOSED") == "1" else None
            try:
                shot = render.shoot(meta["url"], meta["viewport"], meta["scroll"], meta["rect"], cookie, meta.get("look"), meta.get("store"),
                                    click=render.view_click(meta), phone=meta.get("phone"))
            except (KeyError, TypeError):
                shot = None
            if shot:
                full, crop = shot
                meta["capture"] = "rerender"
            else:
                full = crop = None
                meta["capture"] = "none"
        n = store.add_mark(session, meta, crop, full)
    except (json.JSONDecodeError, OSError) as e:
        return jsonify({"error": f"mark store unreadable: {e}"}), 500
    except ValueError:
        return jsonify({"error": "bad session name"}), 400
    except store.DbBusy:
        return jsonify({"error": "workbench db busy, try again"}), 503
    return jsonify({"session": session, "n": n})


# ── walk-through (Workbench ?walk=<session>): his Close / Send back per fixed mark ──


def _notes(m: dict, sendbacks: list) -> list:
    """Every round of his words on a mark, oldest first, for the walk card's You said stack:
    the first comment, then each send-back from the ledger. "make options" is a button, not words."""
    notes = [{"label": "First mark", "at": m.get("created"), "text": m.get("comment") or m.get("quote") or ""}]
    for at, words in sendbacks:
        text = re.sub(r"^make options:?\s*", "", words) if words.startswith("make options") else words
        if text.strip():
            notes.append({"label": f"Send-back {len(notes)}", "at": at.replace(" ", "T") + "Z", "text": text})
    return notes


@bp.get("/api/walk")
def walk():
    """Every mark in the session with its status (fixed ones wait on his answer),
    with picture URLs for the before crop and the after shot."""
    session = request.args.get("session", "")
    try:
        data = store.load(session)
    except ValueError:
        return jsonify({"error": "bad session name"}), 400
    except FileNotFoundError:
        data = {"marks": []}  # every mark closed: the folder goes with the last one
    out = []
    try:
        from workbench import store as wb_store  # package import: bare "store" is marks'
        rounds = wb_store.mark_sendbacks(session)
    except (FileNotFoundError, sqlite3.Error):
        rounds = {}  # ponytail: no ledger, the card falls back to first and latest
    # open marks come too, so the Workbench Marks row always opens to something; only fixed ones get Close / Send back
    for m in data["marks"]:
        # ?v=<mtime>: a re-fix rewrites NN-after.png under the same name, and an open walk page
        # kept drawing the old picture from the browser's image cache (2026-10-26, "you didnt do it?")
        pics = {k: f"/marks/api/png/{session}/{p.name}?v={int(p.stat().st_mtime)}"
                for k in ("crop", "after") if (p := store.marks_root() / session / f"{m['n']:02d}-{k}.png").exists()}
        # NN-play.js: a script that plays the fix's motion in the live page (the walk card's Motion play view)
        if (store.marks_root() / session / f"{m['n']:02d}-play.js").exists():
            pics["play"] = f"/marks/api/png/{session}/{m['n']:02d}-play.js"
        out.append({k: m.get(k) for k in ("n", "url", "title", "comment", "kind", "status", "fix_note", "reply", "options", "answered", "quote", "by")}
                   | pics | {"notes": _notes(m, rounds.get(str(m["n"]), []))}
                   # a held mark's answer buttons and its question lines, parsed once (numbered_choices)
                   | {"choices": store.held_choices(m), "ask": other_lines(m.get("fix_note"), True),
                      "waits": store.waiting_on_him(m)})
    # the session header feeds the walk page's head card (when, which machine, which code)
    return jsonify({"session": session, "marks": out} | {k: data.get(k) for k in ("started", "machine", "code_commit")})


@bp.get("/api/walk/sessions")
def walk_sessions():
    """Every session with marks, for Workbench's Marks group: `waiting` are fixes for his
    Close / Send back, `open` are marks still on Claude (sent-back ones included)."""
    return jsonify(store.session_counts())


@bp.get("/api/png/<session>/<name>")
def png(session, name):
    if not re.fullmatch(r"\d{2}-((crop|after|full)\.png|play\.js)", name):
        return jsonify({"error": "bad file"}), 400
    try:
        folder = store._folder(session)
    except ValueError:
        return jsonify({"error": "bad session name"}), 400
    return send_from_directory(folder, name, max_age=0)


WALK = "/marks/api/walk/decide"


@bp.post("/api/walk/decide")
def walk_decide():
    """close: delete the mark (same as `cli.py close`). send_back: back to
    fixing with his words as `reply`, which `cli.py wait` hands the session.
    options: back to fixing flagged for a Workbench option set (store.decide).
    All write the ledger row first (store.decide). The direct path of a waiting answer (holds.py)."""
    if not _same_site():
        return jsonify({"error": "cross-site answer refused"}), 403
    try:
        return jsonify(holds.direct(WALK, request.get_json(silent=True) or {}))
    except holds.Refused as e:
        return jsonify({"error": e.error}), e.status


def _closed(session, n) -> bool:
    """The ledger holds this mark's Close: a gone mark was closed, not lost (run 23, 171)."""
    try:
        return wb_store.mark_closed(session, n)
    except (FileNotFoundError, sqlite3.Error):
        return False


def check_mark(d: dict) -> dict:
    """Every refusal walk_decide makes, nothing written. A Close on a mark the ledger shows closed is
    accepted: apply finds it gone and counts it done."""
    if not isinstance(d, dict):
        d = {}
    session, n, verdict, reply = d.get("session"), d.get("n"), d.get("verdict"), d.get("reply") or ""
    if verdict not in ("close", "send_back", "options") or not isinstance(n, int) or isinstance(n, bool) \
            or not isinstance(reply, str):
        raise holds.Refused(400, "verdict must be close, send_back or options, n an integer")
    reply = reply.strip()
    if verdict == "send_back" and not reply:
        raise holds.Refused(400, "say what is still off")
    ans = {"kind": "mark", "targets": [f"mark:{session}:{n}"], "session": session, "n": n,
           "verdict": verdict, "reply": reply}
    try:
        store.check_decide(session, n, verdict)
    except ValueError:
        raise holds.Refused(400, "bad session name") from None
    except store.NotWaiting as e:
        raise holds.Refused(409, f"{e}, nothing recorded") from e
    except (store.NoMark, FileNotFoundError):
        if not (verdict == "close" and _closed(session, n)):
            raise holds.Refused(404, f"mark {n} is already closed") from None
    return ans


def apply_mark(ans: dict, _conn=None) -> dict:
    """The write: files under the marks session lock, the ledger row on its own connection (own_txn).
    store.decide re-runs every check, so an answer given elsewhere inside the 5 s is refused here."""
    session, n, verdict, reply = ans["session"], ans["n"], ans["verdict"], ans["reply"]
    try:
        stuck = store.decide(session, n, "close") if verdict == "close" else \
            store.decide(session, n, verdict, reply=reply)
    except ValueError:
        raise holds.Refused(400, "bad session name") from None
    except store.NotWaiting as e:
        raise holds.Refused(409, f"{e}, nothing recorded") from e
    except store.LedgerError as e:
        if holds._busy(e.__cause__) and e.__cause__ is not None:
            raise e.__cause__   # a busy ledger at promotion: the row stays waiting for the next tick  # noqa: B904  # re-raises the original ledger error itself
        raise holds.Refused(503, f"could not record the answer, nothing changed: {e}") from e
    except (store.NoMark, FileNotFoundError):
        if verdict == "close" and _closed(session, n):
            return {"ok": True}   # closed elsewhere, or by this answer before a restart
        raise holds.Refused(404, f"mark {n} is already closed") from None
    except OSError as e:
        raise holds.Refused(409, f"recorded, but could not update the mark: {e}; answer again") from e
    if stuck:
        raise holds.Refused(409, f"could not delete {stuck[0]}; close it again")
    return {"ok": True}


holds.register(WALK, check_mark, {"mark": (apply_mark, True)})
