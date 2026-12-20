"""Merges tab API: list the open splits, read one, store a ruling, start the run. See CLAUDE.md here.

Rulings are clicks written into data/merges/<id>.json; `/merge --rulings <id>` reads them back.
Nothing here merges anything: Run queues one conductor item, and the conductor opens the Claude tab
and sends it the skill line once Claude is up (never a herdr call inside the request).
"""
import json
import socket
import threading
from datetime import datetime, timezone
from pathlib import Path

from flask import Blueprint, jsonify, request

import merges
import wheel
from conductor import store
from merges import SAFE_ID, host_of

bp = Blueprint("merges_api", __name__, url_prefix="/merges/api")

CHOICES = {"conflicts": ("ours", "theirs", "newest"), "deletes": ("keep", "drop")}
KINDS = {"conflict": "conflicts", "delete": "deletes"}
_lock = threading.Lock()  # one writer at a time; two clicks never lose each other


def _vault() -> Path:
    return wheel.default_vault()


def _conductor():
    return store.connect(_vault() / "data" / "conductor.db")


def _path(mid):
    if not SAFE_ID.match(mid):
        return None
    return _vault() / "data" / "merges" / f"{mid}.json"


def _read(mid):
    p = _path(mid)
    try:
        return p, json.loads(p.read_text()) if p else None
    except (OSError, ValueError):
        return p, None


def missing(rec) -> list[str]:
    """Ruling ids still unanswered, across every database."""
    out = []
    for name, plan in rec.get("dbs", {}).items():
        r = rec.get("rulings", {}).get(name, {})
        for kind in CHOICES:
            for x in plan.get(kind, []):
                if r.get(kind, {}).get(x["id"]) not in CHOICES[kind]:
                    out.append(f"{name}:{x['id']}")
    return out


def _label(host):
    return wheel.label(host) if host in wheel.peers() else host.capitalize()


def _view(rec):
    mid = rec["id"]
    return {**rec, "missing": missing(rec),
            "ours_label": _label(wheel.machine_name()),
            "theirs_label": _label(host_of(mid))}


@bp.get("/list")
def list_():
    """Every split detect() finds. A branch's merge file is built here when it is missing or a head
    moved, never while a run is going (a rebuild would wipe its progress). A clash, an unreadable
    branch and a text repo's unsent branch come back as notice rows (a `kind`, no rulings)."""
    vault = _vault()
    notes, open_ids = [], set()
    with _lock:
        for m in merges.detect(vault):
            if m["kind"] != "branch":  # clash or error: a notice row
                notes.append(m)
                continue
            _, rec = _read(m["id"])
            try:
                heads = (merges._git(vault, "rev-parse", "HEAD"), merges._git(vault, "rev-parse", f"origin/{m['branch']}"))
                if not rec or (rec.get("status") != "running" and (rec.get("ours_head"), rec.get("theirs_head")) != heads):
                    merges.build(vault, m["branch"])
                open_ids.add(m["id"])
            except (RuntimeError, ValueError, OSError) as e:  # shown, never hidden behind "the machines agree"
                notes.append({**m, "kind": "error", "error": str(e)})
        d = vault / "data" / "merges"
        out = []
        for f in sorted(d.glob("*.json")) if d.is_dir() else []:
            _, rec = _read(f.stem)
            if rec and rec.get("status") != "done" and (rec.get("id") in open_ids or rec.get("status") == "running"):
                out.append(_view(rec))
    notes += [{**m, "theirs_label": _label(host_of(m["branch"].split("/", 1)[-1]))} for m in merges.detect_repos()]
    return jsonify(out + notes)


@bp.get("/<mid>")
def one(mid):
    _, rec = _read(mid)
    return (jsonify(_view(rec)), 200) if rec else (jsonify({"error": "no such merge"}), 404)


@bp.post("/<mid>/rule")
def rule(mid):
    b = request.get_json(silent=True) or {}
    db, kind, rid, choice = (b.get(k) for k in ("db", "kind", "id", "choice"))
    key = KINDS.get(kind) if isinstance(kind, str) else None
    if not key or choice not in CHOICES[key]:
        return jsonify({"error": f"choice must be one of {'|'.join(CHOICES.get(key, ()))}" if key else "kind must be conflict or delete"}), 400
    with _lock:
        p, rec = _read(mid)
        if not rec:
            return jsonify({"error": "no such merge"}), 404
        assert p is not None  # _read gives no record when it has no path
        if rid not in [x["id"] for x in rec.get("dbs", {}).get(db, {}).get(key, [])]:
            return jsonify({"error": "that difference is not in this merge"}), 400
        rec["rulings"].setdefault(db, {"conflicts": {}, "deletes": {}})[key][rid] = choice
        wheel._atomic_write(p, rec)
    return jsonify(_view(rec))


@bp.post("/<mid>/run")
def run(mid):
    with _lock:
        p, rec = _read(mid)
        if not rec:
            return jsonify({"error": "no such merge"}), 404
        assert p is not None  # _read gives no record when it has no path
        todo = missing(rec)
        if todo:
            return jsonify({"error": f"{len(todo)} ruling(s) still missing", "missing": todo}), 409
        conn = _conductor()
        try:
            if store.get_setting(conn, "enabled", "1") != "1":
                return jsonify({"error": "The Claude tab opener is off"}), 409
            last = conn.execute("SELECT state FROM items WHERE key=?", (rec.get("run_key"),)).fetchone()
            if last and last["state"] in ("queued", "sending", "uncertain"):
                return jsonify({"error": "Already queued for a Claude tab"}), 409  # refused, never a second row
            n = rec.get("run_n", 0) + 1  # a new key per Run: INSERT OR IGNORE would drop a Run after a parked one
            key = f"merge:{mid}:{n}"
            if not store.ingest(conn, [{"source": "merge", "key": key, "kind": "click", "prompt": f"/merge --rulings {mid}"}]):
                return jsonify({"error": "Already queued for a Claude tab"}), 409  # that key is taken, nothing would open
        finally:
            conn.close()
        rec.update({"status": "running", "run_key": key, "run_n": n, "run_host": socket.gethostname()})
        rec["progress"].append({"at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                                "step": "Queued for a Claude tab", "state": "queued"})
        wheel._atomic_write(p, rec)
    return jsonify(_view(rec))
