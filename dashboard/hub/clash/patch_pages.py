"""Patch page: the page shell, one read view and a manual refresh (routes join api.bp)."""

from __future__ import annotations

import fcntl
import json
import os
from pathlib import Path

from flask import jsonify, request

from vault_path import vault_root

from . import cdn, db, gamedata, patch, updates
from .api import _err, _shell, bp
from .war_pages import _age

LOCK_PATH = Path(vault_root()) / ".pending" / "clash-patch.lock"  # the scheduler job takes this same file
POSTS, BLOG, LEAKS = 50, 50, 90


def _get():
    return patch.http_get


def _client():
    return patch.make_client()


def _gd_json():
    return updates.fetch_json


def _get_bytes():
    return patch.http_get_bytes


@bp.route("/patch")
def patch_page():
    return _shell("patch")


@bp.route("/api/patch")
def api_patch():
    """Newest first. `before` pages the three lists, strict less-than, each on its own column:
    posts and blog on posted_on (YYYY-MM-DD), leaks on posted_at (ISO timestamp). One value serves
    both: a bare date excludes that whole day of leaks, a full timestamp cuts leaks exactly and
    blog by its date part. posts = balance/update posts that are classified, with entries."""
    before = request.args.get("before") or None
    with db.conn() as c:
        def rows(sql, col, n):
            where, args = (f"AND {col} < ?", [before]) if before else ("", [])
            return c.execute(sql.format(where=where), (*args, n)).fetchall()

        posts = rows("SELECT slug FROM blog_post WHERE kind IN ('balance','update') AND classify_state='done' "
                     "{where} ORDER BY posted_on DESC, slug LIMIT ?", "posted_on", POSTS)
        blog = rows("SELECT slug, title, url, posted_on AS date, kind, classify_state FROM blog_post WHERE 1 "
                    "{where} ORDER BY posted_on DESC, slug LIMIT ?", "posted_on", BLOG)
        leaks = rows("SELECT id, title, credit, author, score, comments, posted_at, url, image_url FROM leak_post "
                     "WHERE 1 {where} ORDER BY posted_at DESC, id LIMIT ?", "posted_at", LEAKS)
        fetch = {}
        for src in ("blog", "leaks", "classify"):
            r = c.execute("SELECT ok_at, last_error FROM patch_fetch WHERE source=?", (src,)).fetchone()
            fetch[src] = {"ok_at": r and r["ok_at"], "last_error": r and r["last_error"],
                          "age_secs": _age(r["ok_at"]) if r and r["ok_at"] else None}
        def n(s):
            return c.execute("SELECT count(*) FROM blog_post WHERE classify_state=?", (s,)).fetchone()[0]
        bf = c.execute("SELECT backfill_page FROM patch_fetch WHERE source='blog'").fetchone()
        return jsonify({"posts": [patch.post_view(c, r["slug"]) for r in posts], "blog": [dict(r) for r in blog],
                        "leaks": [dict(r) for r in leaks], "fetch": fetch, "unsorted": n("pending"),
                        "failed": n("failed"), "blog_total": c.execute("SELECT count(*) FROM blog_post").fetchone()[0],
                        "backfill_done": bf is not None and bf[0] is None})


@bp.route("/api/patch/refresh", methods=["POST"])
def api_patch_refresh():
    LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(LOCK_PATH), os.O_CREAT | os.O_RDWR, 0o644)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return _err("a refresh is already running", 409)
        # ponytail: runs inside the request (up to ~1 minute with 5 classify calls); a background thread if it ever times out
        with db.conn() as c:
            res = patch.run(c, _get(), _client())
        try:  # a tracker failure must not fail the patch refresh
            gd = updates.check(_gd_json(), _get_bytes(), db.now())
        except Exception as e:
            gd = {"status": "error", "reason": str(e)}
        return jsonify({**res, "gamedata": gd})
    finally:
        os.close(fd)


@bp.route("/api/gamedata")
def api_gamedata():
    """Installed version, last good check, last error (a rejection or a failed fetch, whichever is newer) and the
    changes newest version first; release-notes rows (unconfirmed, no version yet) form the first group."""
    with db.conn() as c:
        chk = c.execute("SELECT ok_at, error, error_at FROM gamedata_check WHERE id=1").fetchone()
        rej = c.execute("SELECT version, reason, rejected_at FROM gamedata_rejection ORDER BY id DESC LIMIT 1").fetchone()
        errs = [{"kind": "fetch", "reason": chk["error"], "at": chk["error_at"]}] if chk and chk["error"] else []
        errs += [{"kind": "rejected", "version": rej["version"], "reason": rej["reason"], "at": rej["rejected_at"]}] if rej else []
        groups: dict = {}
        for r in c.execute("SELECT * FROM gamedata_change ORDER BY to_version IS NOT NULL, id"):
            g = groups.setdefault(r["to_version"], [])
            g.append({"data_id": r["data_id"], "level": r["level"], "kind": r["kind"], "name": r["name"],
                      "category": r["category"], "old": json.loads(r["old_json"]) if r["old_json"] else None,
                      "new": json.loads(r["new_json"]) if r["new_json"] else None, "from_version": r["from_version"],
                      "source": r["source"], "confirmed": bool(r["confirmed"]),
                      "icon": (r["data_id"] and gamedata.icon(r["data_id"], r["level"])) or patch.named_icon(r["name"], r["level"])})
        # newest first by when its rows were written (rows come in id order): a game-file build `0.19.1+cdn.<fp>`
        # does not parse as numbers, which 500ed this route from 2026-11-16 to 2026-12-10
        gens = [r["version"] for r in c.execute("SELECT version FROM gamedata_generation ORDER BY id")]
        reps = [dict(r) for r in c.execute("SELECT fp, name, prev, kept FROM build_report")]
        chg: dict = {}
        for r in c.execute("SELECT * FROM build_change ORDER BY fp, pos"):
            chg.setdefault(r["fp"], []).append({
                "section": r["section"], "unit": r["unit"], "levels": r["levels"], "field": r["field"],
                "old": r["old"], "new": r["new"], "icon": patch.named_icon(r["unit"])})

        def report(v):  # the stored datamine report for a `<pkg>+cdn.<fp8>` version, None when absent or ambiguous
            if not v or "+cdn." not in v:
                return None
            pkg, fp8 = v.split("+cdn.", 1)
            hit = [r for r in reps if r["fp"].startswith(fp8)]
            if len(hit) != 1:
                return None
            r = hit[0]
            before = gens[gens.index(v) - 1] if v in gens[1:] else None  # the build this one came from
            src = before.split("+cdn.", 1)[1] if before and "+cdn." in before else cdn.BASE.get(pkg)
            return {"name": r["name"], "kept": r["kept"],
                    "partial": not (r["prev"] and src and src.startswith(r["prev"][:8])),
                    "rows": chg.get(r["fp"], [])}

        for v in gens:  # a generation whose report lists no game-data change still shows its report
            if v not in groups and report(v):
                groups[v] = []
        pos = {v: i for i, v in enumerate(gens)}  # stable: builds with no generation row (newest) keep write order
        order = sorted((v for v in groups if v), key=lambda v: pos.get(v, len(gens)))[::-1]
        return jsonify({"version": gamedata.version().split()[0], "last_check_ok_at": chk and chk["ok_at"],
                        "last_error": max(errs, key=lambda e: e["at"]) if errs else None,
                        "changes": [{"version": v, "rows": groups[v], **({"report": report(v)} if v else {})}
                                    for v in ([None] if None in groups else []) + order]})
