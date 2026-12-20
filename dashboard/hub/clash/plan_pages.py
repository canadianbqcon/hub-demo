"""Layouts page (and the old /plan redirect) for /clash. Routes attach to api.bp; api.py imports this module at its bottom."""

from __future__ import annotations

import json
import re
import uuid

from flask import abort, jsonify, redirect, request, send_from_directory, url_for

from . import db
from .api import _err, _shell, _tag, bp

MAX_IMG = 10 * 1024 * 1024
NAME_RE = re.compile(r"^[0-9a-f]{32}\.(png|jpg|webp)$")


@bp.route("/plan")
def plan_page():
    # mark 2026-11-14-020826 #3: Plan page removed ("this is what village is for"); old links land on the village
    return redirect(url_for(".index"))


@bp.route("/layouts")
def layouts_page():
    return _shell("layouts")


# ---- layouts ----

def _dir():
    assert db._db_path is not None  # db.init() runs at startup
    d = db._db_path.parent / "clash" / "layouts"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _kind(head: bytes):
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    return None


def _save(f):
    """Validated upload -> server-made file name, or (None, error)."""
    data = f.stream.read(MAX_IMG + 1)
    if len(data) > MAX_IMG:
        return None, "Image is over 10 MB"
    ext = _kind(data[:12])
    if not ext:
        return None, "Image must be PNG, JPEG or WebP"
    name = f"{uuid.uuid4().hex}.{ext}"
    (_dir() / name).write_bytes(data)
    return name, None


def _unlink(name):
    if name and NAME_RE.match(name):
        (_dir() / name).unlink(missing_ok=True)


def _form():
    return request.form if request.form else (request.get_json(silent=True) or {})


def _fields(b):
    link = str(b.get("link") or "").strip()
    if link and not re.match(r"^https?://", link, re.I):
        return None, "Link must start with http:// or https://"
    try:
        th = int(b.get("th_level"))
    except (TypeError, ValueError):
        return None, "th_level must be a number"
    if not 1 <= th <= 30:
        return None, "th_level must be 1 to 30"
    tags, e = _tags(b.get("tags"))
    if e:
        return None, e
    setup = {k: str(b.get(k) or "").strip() for k in ("guardian", "hero", "cc")}
    if setup["guardian"] not in GUARDIANS:
        return None, "guardian must be one of " + ", ".join(GUARDIANS[1:])
    if setup["hero"] not in HEROES:
        return None, "hero must be one of " + ", ".join(HEROES[1:])
    if len(setup["cc"]) > 200:
        return None, "Clan Castle troops are over 200 characters"
    return {"th_level": th, "link": link, "notes": str(b.get("notes") or "").strip(), "tags": tags, **setup}, None


# migration 024: a layout's defense setup; "" = not set. One Guardian defends at a time (TH18 notes).
GUARDIANS = ("", "Longshot", "Smasher", "Logger")
HEROES = ("", "Barbarian King", "Archer Queen", "Minion Prince", "Grand Warden", "Royal Champion", "Dragon Duke")


def _tags(raw):
    """Tags arrive as a JSON array string (multipart) or a list (JSON body) -> deduped, trimmed list, or error."""
    if raw in (None, ""):
        return [], None
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            return None, "tags must be a JSON list"
    if not isinstance(raw, list) or not all(isinstance(t, str) for t in raw):
        return None, "tags must be a list of text"
    out = []
    for t in raw:
        t = t.strip()
        if t and t not in out:
            if len(t) > 60:
                return None, "A tag is over 60 characters"
            out.append(t)
    if len(out) > 40:
        return None, "Over 40 tags"
    return out, None


@bp.route("/api/layouts", methods=["GET"])
def layouts_list():
    with db.conn() as c:
        # 2026-11-17 "layouts should not be account tagged": layouts belong to no village; the open village only
        # sets the add form's default hall
        acct = _tag(c, request.args.get("tag"))
        rows = c.execute("SELECT * FROM layout ORDER BY th_level DESC, id DESC")
        out = [{**dict(r), "tags": json.loads(r["tags"])} for r in rows]
        return jsonify({"th": acct["th_level"] if acct else None, "layouts": out})


@bp.route("/api/layouts", methods=["POST"])
def layouts_add():
    b = _form()
    f, e = _fields(b)
    if e:
        return _err(e, 400)
    assert f is not None  # no error means the fields parsed
    name = ""
    up = request.files.get("image")
    if up and up.filename:
        name, e = _save(up)
        if e:
            return _err(e, 400)
    with db.conn() as c:
        cur = c.execute("INSERT INTO layout (th_level, link, image_file, notes, tags, guardian, hero, cc)"
                        " VALUES (?,?,?,?,?,?,?,?)", (f["th_level"], f["link"], name, f["notes"], json.dumps(f["tags"]),
                                                     f["guardian"], f["hero"], f["cc"]))
        return jsonify({"id": cur.lastrowid, "image_file": name}), 201


@bp.route("/api/layouts", methods=["PUT"])
def layouts_edit():
    b = _form()
    f, e = _fields(b)
    if e:
        return _err(e, 400)
    assert f is not None  # no error means the fields parsed
    with db.conn() as c:
        row = c.execute("SELECT * FROM layout WHERE id=?", (b.get("id"),)).fetchone()
        if not row:
            return _err("Unknown layout", 404)
        name = row["image_file"]
        up = request.files.get("image")
        if up and up.filename:
            new, e = _save(up)
            if e:
                return _err(e, 400)
            name = new
        c.execute("UPDATE layout SET th_level=?, link=?, notes=?, image_file=?, tags=?, guardian=?, hero=?, cc=? WHERE id=?",
                  (f["th_level"], f["link"], f["notes"], name, json.dumps(f["tags"]), f["guardian"], f["hero"], f["cc"],
                   row["id"]))
    if name != row["image_file"]:
        _unlink(row["image_file"])
    return jsonify({"id": row["id"], "image_file": name})


@bp.route("/api/layouts", methods=["DELETE"])
def layouts_delete():
    b = request.get_json(silent=True) or {}
    lid = request.args.get("id") or b.get("id")
    with db.conn() as c:
        row = c.execute("SELECT image_file FROM layout WHERE id=?", (lid,)).fetchone()
        if not row:
            return _err("Unknown layout", 404)
        c.execute("DELETE FROM layout WHERE id=?", (lid,))
    _unlink(row["image_file"])
    return jsonify({"deleted": True})


@bp.route("/layouts/img/<name>")
def layout_img(name):
    if not NAME_RE.match(name):
        abort(404)
    return send_from_directory(_dir(), name)
