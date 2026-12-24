"""Page API for the conductor: state, enabled switch, cancel, close tab, end chain.

Behind the Hub's sign-in gate like every route. Everything environmental comes
from app.config["CONDUCTOR"] (a dict) so tests use tmp paths and fakes:
  vault, db, herdr (module-like: panes(), tab_close()), done_dir, ctx_dir, proc,
  quota_path, relay_end (callable(name) -> (ok, message)).
The tests going and waiting, how full the PC is and the tabs closed for memory come from
workload.py's own files (~/.cache/work-limiter, or $WORK_LIMIT_DIR), read only.
Done markers are display only; nothing here reads one to decide anything.
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import workload
from flask import Blueprint, current_app, jsonify, redirect, request

from . import budget, herdr as herdr_mod, owners, route, store

bp = Blueprint("conductor_api", __name__, url_prefix="/conductor", static_folder="frontend/static")


@bp.before_request
def _same_origin_posts():
    """F14: a POST from another site (a page he has open elsewhere) never switches, cancels or closes."""
    if request.method == "POST" and request.headers.get("Sec-Fetch-Site", "none") not in ("same-origin", "none"):
        return jsonify({"error": "cross-site request refused"}), 403
_FRONTEND_DIR = Path(__file__).parent / "frontend"

_CANCELLABLE = ("queued", "sending", "uncertain", "parked")


def _cfg():
    c = dict(current_app.config.get("CONDUCTOR") or {})
    if not c.get("vault"):
        from vault_path import vault_root
        c["vault"] = vault_root()
    c["vault"] = Path(c["vault"])
    c.setdefault("herdr", herdr_mod)
    c.setdefault("done_dir", Path.home() / ".config" / "herdr-tab" / "done")
    c.setdefault("ctx_dir", route.CTX_DIR)
    c.setdefault("proc", "/proc")
    c.setdefault("relay_end", lambda name: _relay_end(c["vault"], name))
    return c


def _relay_end(vault, name):
    """Run relay.py's cmd_end in-process via importlib, nothing spawned. my_claude is pinned to 0 so
    the Hub's own ancestry never marks a leg done; RELAY_ROOT is the vault."""
    import os
    path = Path(vault) / ".claude" / "skills" / "relay" / "relay.py"
    spec = importlib.util.spec_from_file_location("relay_cli", path)
    assert spec is not None and spec.loader is not None  # the file is read from the vault
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod.my_claude = lambda: 0  # pyright: ignore[reportAttributeAccessIssue]  (relay.py defines it, loaded by path)
    old = os.environ.get("RELAY_ROOT")
    os.environ["RELAY_ROOT"] = str(vault)
    try:
        mod.cmd_end(SimpleNamespace(chain=name))
    except SystemExit as e:  # relay exits with a message on a bad name or a missing chain
        return False, str(e.code)
    finally:
        if old is None:
            os.environ.pop("RELAY_ROOT", None)
        else:
            os.environ["RELAY_ROOT"] = old
    return True, f"chain {name} ended"


def _wait_s(created, now):
    try:
        t = datetime.strptime(created, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        return max(0, int(now - t.timestamp()))
    except (TypeError, ValueError):
        return None


_CHAIN_MEMO = {}  # {path: (stamp, parsed)}; the stamp is (mtime_ns, size, ino), exact because relay.py writes via os.replace


def _row_copy(row):
    """Hand out a copy, so no caller can edit the memo: each leg is copied and `last` points at the copy."""
    legs = [dict(leg) for leg in row["legs"]]
    return {**row, "legs": legs, "last": legs[-1] if legs else None}


def _chains(vault):
    out, seen = [], set()
    for f in sorted((vault / ".handoff" / "relay").glob("*.json")):
        seen.add(f)
        try:
            st = os.stat(f)
            stamp = (st.st_mtime_ns, st.st_size, st.st_ino)  # read before the parse it guards
        except OSError:
            stamp = None  # no stamp: skip the memo and take the original path
        hit = _CHAIN_MEMO.get(f)
        if stamp is not None and hit and hit[0] == stamp:
            out.append(_row_copy(hit[1]))
            continue
        try:
            t = json.loads(f.read_text())
            legs = [{"seq": leg.get("seq"), "state": leg.get("state"), "at": leg.get("at")} for leg in t.get("legs", [])]
            row = {"name": t.get("chain", f.stem), "state": t.get("status"), "legs": legs,
                   "last": legs[-1] if legs else None}
        except (OSError, ValueError, AttributeError, TypeError):
            continue  # one corrupt tracker never hides the rest (and is never cached)
        if stamp is not None:
            _CHAIN_MEMO[f] = (stamp, row)  # one tuple assignment
        out.append(_row_copy(row))
    for k in [k for k in list(_CHAIN_MEMO) if k not in seen]:  # list(): another request thread may add keys meanwhile
        _CHAIN_MEMO.pop(k, None)
    return out


def _owner_index(vault):
    """{pid text: ".pending/x.md"} in the order owners.owner_files walks: .pending then .handoff, sorted, first wins."""
    idx = {}
    for d in (".pending", ".handoff"):
        for f in sorted((Path(vault) / d).glob("*.md")):
            try:
                text = f.read_text(errors="ignore")
            except OSError:
                continue
            for p in owners.PID_RE.findall(text):
                idx.setdefault(p, f"{d}/{f.name}")
    return idx


def _label(r):
    if r["kind"] == "burn":  # burn's prompt opens on its copy paths, not a title
        return "Burn job " + r["key"].rsplit(":", 1)[-1]
    first = ((r["prompt"] or "").strip().splitlines() or [""])[0]
    return first[:240] or r["key"]


_CLOSED_S = 86400  # tabs that closed by themselves stay on the page this long


def _load(titles, now):
    """How full the PC is, the test runs in the order they go, and the tabs closed to free memory.
    Anything unreadable leaves these three out; the rest of the page never depends on them."""
    try:
        got = workload.snapshot()
        r = got["reading"]
        pc = {"cpu": round(r["cpu"]), "cpu_full": workload.CPU_FULL,
              "cpu_state": workload.cpu_level(r),
              "free_gb": round(r["free_gb"], 1), "total_gb": round(r["total_gb"], 1), "short_gb": workload.MEM_FREE_GB,
              "mem_state": "short" if workload.short(r) else "ok"}

        def name(pane):
            return titles.get(pane) or next((x["title"] for x in got["runs"] if x["pane"] == pane and x["title"]), pane)
        runs = [{"pane_id": x["pane"], "title": name(x["pane"]), "what": x["what"], "state": x["state"],
                 "secs": workload.secs(x, now),
                 "part": bool(x.get("part")), "his": x["his"], "why": x.get("why") or "", "began": x["began"],
                 "ahead": ("another test of this tab" if x["ahead"] == x["pane"] else name(x["ahead"])) if x.get("ahead") else None}
                for x in got["runs"]]
        closed = workload._read(workload.DIR / "closed.json")
        closed = [{"title": c["title"], "at": c["at"]} for c in (closed if isinstance(closed, list) else [])
                  if isinstance(c, dict) and c.get("title") and isinstance(c.get("at"), int) and now - c["at"] < _CLOSED_S]
        return {"pc": pc, "runs": runs, "closed": closed}
    except Exception:  # noqa: BLE001 - see above
        return {"pc": None, "runs": [], "closed": []}


def _cancel(conn, key):
    """Cancel one item and drop its not-yet-opened slot. Returns False when the key is absent."""
    ok = store.set_state(conn, key, "cancelled", reason="cancelled from the page")
    conn.execute("DELETE FROM slots WHERE item_key=? AND pane_id IS NULL", (key,))
    conn.commit()
    return ok


@bp.route("/")
def index():
    return redirect("/machines/?tab=claude")  # the page now lives inside Machines; its files stay in frontend/


@bp.route("/api/state")
def state():
    c = _cfg()
    now = time.time()
    conn = store.connect(c.get("db"))
    try:
        panes = c["herdr"].panes() or []
        claude = [p for p in panes if p.get("agent") == "claude"]
        held_rows = {r["pane_id"]: r["item_key"] for r in conn.execute(
            "SELECT pane_id, item_key FROM slots WHERE opened_by_conductor=1 AND pane_id IS NOT NULL")}
        live = {p["pane_id"] for p in panes}
        pending = conn.execute("SELECT COUNT(*) FROM slots WHERE opened_by_conductor=1 AND pane_id IS NULL").fetchone()[0]
        held = pending + sum(1 for p in held_rows if p in live)
        pids = {pane: pid for pane, (pid, _) in owners.claude_panes(c["proc"]).items()}
        tabs, idx = [], None  # owner index: built on the first tab that needs it, once per request
        for p in claude:
            pid, tab = p["pane_id"], p.get("tab_id")
            mine = pid in held_rows
            if idx is None and not mine and pid in pids:
                idx = _owner_index(c["vault"])
            tabs.append({
                "tab_id": tab, "pane_id": pid, "title": p.get("terminal_title_stripped") or pid,
                "opened_by": "conductor" if mine else "you", "state": p.get("agent_status"),
                "done_marker": (Path(c["done_dir"]) / str(tab).replace(":", "_")).exists(),
                "owner_file": held_rows[pid] if mine else (idx.get(str(pids[pid])) if idx is not None and pid in pids else None),
                "ctx_tokens": route._ctx_tokens(c["ctx_dir"], p), "focused": bool(p.get("focused"))})
        load = _load({t["pane_id"]: t["title"] for t in tabs}, now)
        oldest = {}  # a tab with several runs shows the one it started first
        for i, r in sorted(enumerate(load["runs"]), key=lambda x: x[1].pop("began")):
            oldest.setdefault(r["pane_id"], i)
        for t in tabs:
            t["run"] = oldest.get(t["pane_id"])
        rows = conn.execute("SELECT * FROM items WHERE state IN ('queued','sending','uncertain','parked') "
                            "ORDER BY id").fetchall()
        queue = [{"key": r["key"], "label": _label(r), "kind": r["kind"], "wait_s": _wait_s(r["created"], now),
                  "reason": r["reason"], "parked": r["state"] == "parked"} for r in rows]
        waiting = [q["wait_s"] for q, r in zip(queue, rows, strict=True) if r["state"] != "parked" and q["wait_s"] is not None]
        cap = int(store.get_setting(conn, "cap", budget.CAP))
        return jsonify({
            "enabled": store.get_setting(conn, "enabled", "1") == "1", "cap": cap,
            "new_tabs": store.get_setting(conn, "new_tabs", "1") == "1",
            "quota": budget.quota(c.get("quota_path"), now),
            "slots": {"held": held, "cap": cap, "yours": sum(1 for p in claude if p["pane_id"] not in held_rows)},
            "oldest_wait": max(waiting) if waiting else None,
            "queued": sum(1 for r in rows if r["state"] != "parked"),
            "last_delivery": store.get_setting(conn, "last_delivery"),
            "last_tick": store.get_setting(conn, "last_tick"),
            "tabs": tabs, "queue": queue, "chains": _chains(c["vault"]), **load})
    finally:
        conn.close()


@bp.route("/api/enabled", methods=["POST"])
def enabled():
    body = request.get_json(silent=True)
    on = body.get("on") if isinstance(body, dict) else None
    if not isinstance(on, bool):
        return jsonify({"error": "on must be true or false"}), 400
    conn = store.connect(_cfg().get("db"))
    try:
        store.set_setting(conn, "enabled", 1 if on else 0)
        if on:  # switching on after a login prompt also turns new tabs back on
            store.set_setting(conn, "new_tabs", 1)
    finally:
        conn.close()
    return jsonify({"ok": True, "enabled": on})


@bp.route("/api/item/<path:key>/cancel", methods=["POST"])
def cancel(key):
    conn = store.connect(_cfg().get("db"))
    try:
        r = conn.execute("SELECT state FROM items WHERE key=?", (key,)).fetchone()
        if r is None:
            return jsonify({"error": "no such item"}), 404
        if r["state"] not in (*_CANCELLABLE, "cancelled"):  # a double click is a no-op
            return jsonify({"error": f"item is {r['state']}"}), 409
        _cancel(conn, key)
    finally:
        conn.close()
    return jsonify({"ok": True, "key": key})


@bp.route("/api/tab/<tab_id>/close", methods=["POST"])
def close_tab(tab_id):
    c = _cfg()
    here = [p for p in c["herdr"].panes() or [] if p.get("tab_id") == tab_id]
    if not here:
        return jsonify({"error": "no such tab"}), 404
    if any(p.get("focused") for p in here):
        return jsonify({"error": "that tab is the one you are looking at"}), 409
    conn = store.connect(c.get("db"))
    try:
        keys = {r[0] for r in conn.execute("SELECT item_key FROM slots WHERE tab_id=? AND item_key IS NOT NULL", (tab_id,))}
        for p in here:
            keys |= {r[0] for r in conn.execute("SELECT key FROM items WHERE pane_id=?", (p["pane_id"],))}
        for k in keys:  # cancel first so a tick can never route into a closing tab
            r = conn.execute("SELECT state FROM items WHERE key=?", (k,)).fetchone()
            if r and r["state"] in _CANCELLABLE:
                _cancel(conn, k)
        if not c["herdr"].tab_close(tab_id):
            return jsonify({"error": "herdr did not close the tab"}), 502
        conn.execute("DELETE FROM slots WHERE tab_id=?", (tab_id,))
        conn.commit()
    finally:
        conn.close()
    return jsonify({"ok": True, "tab_id": tab_id, "cancelled": sorted(keys)})


@bp.route("/api/chain/<name>/end", methods=["POST"])
def end_chain(name):
    c = _cfg()
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", name):
        return jsonify({"error": "bad chain name"}), 400
    ok, msg = c["relay_end"](name)
    if not ok:
        return jsonify({"error": msg}), 404
    conn = store.connect(c.get("db"))
    try:
        keys = [r[0] for r in conn.execute("SELECT key FROM items WHERE key LIKE ? AND state IN (?,?,?,?)",
                                           (f"chain:{name}:%", *_CANCELLABLE))]
        for k in keys:
            _cancel(conn, k)
        conn.execute("UPDATE chains SET state='ended' WHERE name=?", (name,))
        conn.commit()
    finally:
        conn.close()
    return jsonify({"ok": True, "chain": name, "cancelled": keys})


# -- reauth: both login notifications land here (mark 054558 #1). Signing in on claude.ai does not
# renew Claude Code's login; only `claude auth login` does. Run in a herdr shell tab with BROWSER set
# to reauth-open.sh, it hands that script a sign-in link whose callback is its own localhost port, so
# the sign-in finishes by itself (no code to paste). This route waits for the link and redirects his
# browser to it: one click. The tab closes itself when the command exits. A load while a login is
# still waiting reuses it: a fresh login would void the link already open (new PKCE state).
_OPENER = Path(__file__).parent / "reauth-open.sh"


def _url_file(c):
    return Path(c.get("reauth_url_file") or Path.home() / ".cache" / "hub-reauth-url")


def _auth_status():
    """{loggedIn, loginExpiresAt} read from Claude Code's credential file: the same expiry
    `claude auth status` prints, without a subprocess (herdr is the only process this module starts)."""
    try:
        o = json.loads((Path.home() / ".claude" / ".credentials.json").read_text()).get("claudeAiOauth") or {}
        ms = o["refreshTokenExpiresAt"]
        iso = datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        return {"loggedIn": True, "loginExpiresAt": iso}
    except (OSError, ValueError, KeyError, TypeError):
        return {}


@bp.route("/api/reauth/status")
def reauth_status():
    s = current_app.config.get("CONDUCTOR", {}).get("auth_status", _auth_status)()
    return jsonify({"logged_in": bool(s.get("loggedIn")), "expires": s.get("loginExpiresAt")})


@bp.route("/reauth")
def reauth():
    # the sign-in calls back to the PC's localhost, so a tap from the phone (push) would dead-end there
    if request.remote_addr not in ("127.0.0.1", "::1"):
        return "Sign in again from the PC: open this notification there. The sign-in finishes on the PC.", 409
    c = _cfg()
    f = _url_file(c)
    conn = store.connect(c.get("db"))
    try:
        pane = store.get_setting(conn, "reauth_pane")
        if pane and c["herdr"].pane(pane) and f.exists():
            return redirect(f.read_text().strip())
        f.unlink(missing_ok=True)
        cmd = (f'REAUTH_URL_FILE="{f}" BROWSER="{_OPENER}" claude auth login; '
               'herdr tab close "$HERDR_TAB_ID"')
        r = c["herdr"].shell_tab(cmd, "reauth")
        if not r:
            return "herdr could not open a tab for the login", 502
        store.set_setting(conn, "reauth_pane", r["root_pane"]["pane_id"])
    finally:
        conn.close()
    for _ in range(c.get("reauth_polls", 40)):
        if f.exists() and f.read_text().strip():
            return redirect(f.read_text().strip())
        time.sleep(c.get("reauth_wait_s", 0.5))
    return "the login command gave no sign-in link; check the reauth tab in herdr", 504
