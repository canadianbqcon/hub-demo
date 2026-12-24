"""Guest access routes: the share URL, guest codes, the gate-freeze, roster and
crew members.

Split from trips/api.py (Task 4 of the 2026-09-24 trips-split plan). Reaches
every trips.api global through the `_api` alias and every trips.db function
through `db`, both by attribute at call time (never `from .api import ...` /
`from .db import ...`), so a test's monkeypatch on either facade still lands
here. See dashboard/hub/tests/test_trips_facades.py.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading

from flask import jsonify, request

from . import api as _api
from . import db
from .api_intake import _cross_site  # the same JSON + Sec-Fetch-Site guard, one copy


# ── Guest codes — Hub only ────────────────────────────────────────────────────
# These live on the shared blueprint, so they exist in the public process too.
# The writes are already dead there (non-GET is rejected), but the GET would
# publish every guest's name and code to the internet, so public_app.py withholds
# the whole prefix. If that guard is ever removed, this becomes a data leak.


_TS_WIN = "/mnt/c/Program Files/Tailscale/tailscale.exe"
_PUBLIC_BACKEND = "http://127.0.0.1:5003"   # the public mirror, funnelled on :8443
_HUB_BACKEND = "http://127.0.0.1:5002"      # the Hub itself, tailnet-only on :443
_CONSOLE_PATH = "/console/api"              # and the Console program's page routes, on the same row
_CONSOLE_BACKEND = "http://127.0.0.1:5004/console/api"
_PREFLIGHT = "/app/bin/web-preflight.py"
_SHARE_LOCK = threading.Lock()


def _ts() -> str:
    # Windows binary first: on the PC the WSL `tailscale` on PATH is the rivera-wsl
    # node, which never carries the funnel, so asking it always answered null.
    return _TS_WIN if os.path.exists(_TS_WIN) else (shutil.which("tailscale") or "tailscale")


def _run(cmd: list[str], timeout: int):
    """(exit code, stdout, stderr); exit code -1 when the command could not run or timed out."""
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return r.returncode, r.stdout or "", r.stderr or ""
    except Exception as e:
        return -1, "", str(e)


def _status_json():
    """Parsed `serve status --json`, or None when unreadable."""
    rc, out, _ = _run([_ts(), "serve", "status", "--json"], 8)
    try:
        data = json.loads(out) if rc == 0 else None
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def _parse_state(data) -> dict:
    if data is None:
        return {"state": "unknown", "url": None, "serve443": None}
    web = data.get("Web") or {}
    funnel = data.get("AllowFunnel") or {}

    def proxy(key):
        return ((web.get(key) or {}).get("Handlers") or {}).get("/", {}).get("Proxy")

    k443 = next((k for k in web if k.endswith(":443")), None)
    k8443 = next((k for k in web if k.endswith(":8443")), None)
    serve443 = proxy(k443) if k443 else None
    if k8443 is None:
        return {"state": "off", "url": None, "serve443": serve443}
    if proxy(k8443) == _PUBLIC_BACKEND and funnel.get(k8443):
        return {"state": "on", "url": "https://%s/" % k8443, "serve443": serve443}
    return {"state": "unknown", "url": None, "serve443": serve443}


def share_state() -> dict:
    """{state: on|off|unknown, url, serve443}, read straight out of Tailscale
    rather than stored, so a manual /share off is reflected on the next click."""
    return _parse_state(_status_json())


def _write_hub_rows(data, lost: bool = False) -> list[str]:
    """What went wrong, [] when nothing did. The only writer of the Hub's two :443 rows, page and Console together,
    so neither write drops the other. Call with _SHARE_LOCK held. lost: the page row was ours a moment ago."""
    if data is None:
        return ["could not read the Tailscale rows"]
    web = data.get("Web") or {}
    key = next((k for k in web if k.endswith(":443")), None)
    rows = (web.get(key) or {}).get("Handlers") or {}
    page = (rows.get("/") or {}).get("Proxy")
    if (data.get("AllowFunnel") or {}).get(key):  # 443 is open to the internet: never the Console there
        if _CONSOLE_PATH in rows and _run([_ts(), "serve", "--https=443", f"--set-path={_CONSOLE_PATH}", "off"], 8)[0] != 0:
            return ["the :443 row is public and the Console path could not be taken off it"]
        return ["the :443 row is public, the Console path is off"]
    warn = []
    if page is None and lost:
        if _run([_ts(), "serve", "--bg", "--https=443", _HUB_BACKEND], 8)[0] != 0:
            return ["the Hub's :443 row is missing and could not be restored"]
    elif page != _HUB_BACKEND:
        return []
    if (rows.get(_CONSOLE_PATH) or {}).get("Proxy") != _CONSOLE_BACKEND:
        rc, _, err = _run([_ts(), "serve", "--bg", "--https=443", f"--set-path={_CONSOLE_PATH}", _CONSOLE_BACKEND], 8)
        if rc != 0:
            warn.append("the Console's :443 path could not be written: %s" % err.strip()[:200])
    return warn


def write_hub_rows() -> list[str] | None:
    """Put the Console path back beside the Hub's own :443 row when it is missing or wrong. None: a share change
    is running, try later."""
    if not _SHARE_LOCK.acquire(blocking=False):
        return None
    try:
        return _write_hub_rows(_status_json())
    finally:
        _SHARE_LOCK.release()


def _outside_check(url: str) -> bool:
    """Resolve the domain through a public resolver, then ask for /gate over :8443
    pinned to that address: what a phone off the tailnet would get."""
    domain = url.split("//", 1)[1].rsplit(":", 1)[0]
    rc, out, _ = _run(["curl", "-s", "-m", "15",
                       "https://dns.google/resolve?name=%s&type=A" % domain], 15)
    try:
        ip = next(a["data"] for a in json.loads(out).get("Answer", []) if a.get("type") == 1)
    except Exception:
        return False
    if rc != 0:
        return False
    rc, out, _ = _run(["curl", "-s", "-m", "15", "-o", "/dev/null", "-w", "%{http_code}",
                       "--resolve", "%s:8443:%s" % (domain, ip),
                       "https://%s:8443/gate" % domain], 15)
    return rc == 0 and out.strip() == "200"


@_api.bp.route("/api/share-url", methods=["GET"])
def api_share_url():
    """The live public share link and state. Called on click, not at render: the
    subprocess is too slow to sit in the landing page's path. `?check=1` runs only
    the outside check, for the page to re-ask while the link warms up."""
    st = share_state()
    if request.args.get("check"):
        ok = _outside_check(st["url"]) if st["state"] == "on" else None
        return jsonify({"state": st["state"], "url": st["url"], "reachable": ok})
    return jsonify({"url": st["url"], "state": st["state"]})


@_api.bp.route("/api/share-url", methods=["POST"])
def api_share_toggle():
    """Turn the public link on or off. Hub only (public_app withholds this prefix)."""
    if bad := _cross_site():
        return bad
    on = (request.get_json(silent=True) or {}).get("on")
    if not isinstance(on, bool):
        return jsonify({"error": "send {\"on\": true|false}"}), 400
    if not _SHARE_LOCK.acquire(blocking=False):
        return jsonify({"error": "a share change is already running"}), 409
    try:
        return jsonify(_toggle(on))
    finally:
        _SHARE_LOCK.release()


def _toggle(on: bool) -> dict:
    ts = _ts()
    warn: list[str] = []
    before = _parse_state(_status_json())
    reachable = preflight = None
    if on:
        if _run(["systemctl", "--user", "is-active", "trips-public.service"], 10)[0] != 0:
            if _run(["systemctl", "--user", "start", "trips-public.service"], 10)[0] != 0:
                warn.append("trips-public.service would not start")
        rc, _, err = _run([ts, "funnel", "--bg", "--https=8443", _PUBLIC_BACKEND], 8)
        if rc != 0:
            warn.append("funnel on failed: %s" % err.strip()[:200])
    else:
        rc, _, err = _run([ts, "funnel", "--https=8443", "off"], 8)
        if rc != 0:
            warn.append("funnel off failed: %s" % err.strip()[:200])
    data = _status_json()
    after = _parse_state(data)
    # The Hub's own :443 row must survive either change.
    if data is None:
        warn.append("could not read the Hub's :443 row after the change")
    elif before["serve443"] == _HUB_BACKEND and after["serve443"] is None:
        warn += _write_hub_rows(data, lost=True) or ["the Hub's :443 row went missing and was restored"]
    elif before["serve443"] not in (None, _HUB_BACKEND) or after["serve443"] not in (None, _HUB_BACKEND):
        warn.append("the :443 row points at %s, left alone" % (after["serve443"] or before["serve443"]))
    if not on:
        others = [k for k, v in ((data or {}).get("AllowFunnel") or {}).items()
                  if v and not k.endswith(":8443")]
        if others:
            warn.append("other funnel rows still open: %s" % ", ".join(sorted(others)))
        if after["state"] != "off":
            warn.append("the :8443 row is still there")
    elif after["state"] == "on":
        reachable = _outside_check(after["url"])
        if reachable:
            domain = after["url"].split("//", 1)[1].rsplit(":", 1)[0]
            preflight = _run(["python3", _PREFLIGHT, "https://%s:8443" % domain], 120)[0] == 0
    out = {"state": after["state"], "url": after["url"], "reachable": reachable, "preflight": preflight}
    if warn:
        out["warning"] = "; ".join(warn)
    return out


@_api.bp.route("/api/guest-codes", methods=["GET"])
def api_guest_codes():
    """The signup requests plus what Sam needs to action them: the roster of
    people a code can be linked to, and the failed-attempt counter."""
    roster = db.roster()
    # Everyone on the roster is pickable, contact node or not — plenty of crew
    # were typed straight into a trip and never got one.
    keys = [db.member_key(p) for p in roster]
    trips = db.trips_by_key(keys)   # one query, not one connection per person
    people = [
        {
            "contact_slug": key,
            "name": person.get("name", ""),
            "trip_ids": sorted(trips.get(key, ())),
        }
        for person, key in zip(roster, keys, strict=True)
    ]
    return jsonify({
        "requests": db.list_guest_codes(),
        "people": people,
        "stats": db.gate_stats(),
    })


@_api.bp.route("/api/guest-codes", methods=["POST"])
def api_create_viewer():
    """Make a view-only account: a name and four digits that open every trip
    Sam is on."""
    if bad := _cross_site():
        return bad
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "send a name and a code"}), 400
    first, last, code = (data.get(k, "") for k in ("first_name", "last_name", "code"))
    if not all(isinstance(v, str) for v in (first, last, code)):
        return jsonify({"error": "the name and code must be text"}), 400
    first, last, code = first.strip(), last.strip(), code.strip()
    if not first or len(first) > 40:
        return jsonify({"error": "give a first name, up to 40 characters"}), 400
    if len(last) > 40:
        return jsonify({"error": "keep the last name to 40 characters"}), 400
    if not re.fullmatch("[0-9]{4}", code):
        return jsonify({"error": "a code is four digits"}), 400
    try:
        return jsonify(db.create_viewer(first, last, code)), 201
    except UnicodeEncodeError:  # half of an emoji: valid JSON, but SQLite cannot store it
        return jsonify({"error": "that name has a character that cannot be saved"}), 400
    except ValueError as e:
        return jsonify({"error": str(e)}), 409


@_api.bp.route("/api/guest-codes/<int:code_id>", methods=["PATCH"])
def api_patch_guest_code(code_id: int):
    """Approve/re-link a row, change its four digits or who it belongs to — any
    combination, in one call."""
    data = request.get_json(force=True, silent=True) or {}
    idents = {k: data[k] for k in db.GUEST_FIELDS if k in data}
    if not idents and "code" not in data and "status" not in data and "contact_slug" not in data:
        return jsonify({"error": "nothing to change"}), 400
    try:
        row = None
        if idents:
            row = db.set_guest_fields(code_id, idents)
        if "code" in data:
            row = db.set_guest_code(code_id, str(data.get("code") or ""))
        if "status" in data or "contact_slug" in data:
            if data.get("status") != "approved":
                return jsonify({"error": "only 'approved' is settable here; deny uses DELETE"}), 400
            slug = (data.get("contact_slug") or "").strip()
            if not slug:
                return jsonify({"error": "pick who this code belongs to"}), 400
            row = db.approve_guest_code(code_id, slug)
        return jsonify(row)
    except ValueError as e:
        return jsonify({"error": str(e)}), 409


@_api.bp.route("/api/guest-codes/<int:code_id>", methods=["DELETE"])
def api_deny_guest_code(code_id: int):
    db.deny_guest_code(code_id)
    return jsonify({"ok": True})


@_api.bp.route("/api/gate-freeze", methods=["DELETE"])
def api_clear_gate_freeze():
    """Reopen the keypad after the strike system shut it.

    Hub only — public_app withholds this prefix. Deliberately a person's decision
    rather than a longer timer: past the fifth strike the honest reading is that
    someone is walking the code space, and the right response is Sam looking
    at it, not the gate quietly letting them carry on.
    """
    return jsonify(db.clear_gate_freeze())


# ── Members ───────────────────────────────────────────────────────────────────


@_api.bp.route("/api/trips/roster", methods=["GET"])
def api_roster():
    """Everyone who has ever been on a trip, for the "add from roster" picker.

    `?exclude=<trip_id>` drops people already on that trip, so the picker only
    ever offers someone you can actually add.
    """
    raw = request.args.get("exclude", "")
    return jsonify(db.roster(int(raw) if raw.isdigit() else None))


@_api.bp.route("/api/trips/<int:trip_id>/members", methods=["POST"])
def api_add_member(trip_id):
    try:
        return jsonify(db.add_member(trip_id, request.get_json(force=True, silent=True) or {})), 201
    except ValueError as e:
        return jsonify({"error": str(e)}), 409


@_api.bp.route("/api/people/<person_id>/contact", methods=["PATCH"])
def api_set_contact(person_id):
    """The contact on a person's profile, for every trip they are on. "" takes it away."""
    if bad := _cross_site():
        return bad
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or not isinstance(data.get("contact_slug"), str):
        return jsonify({"error": "send a contact, or an empty one to take it away"}), 400
    try:
        return jsonify(db.set_contact(person_id, data["contact_slug"]))
    except ValueError as e:
        return jsonify({"error": str(e)}), 409


@_api.bp.route("/api/trips/<int:trip_id>/members/<int:mid>", methods=["PATCH"])
def api_update_member(trip_id, mid):
    row = db.update_member(trip_id, mid, request.get_json(force=True, silent=True) or {})
    return jsonify(row) if row else (jsonify({"error": "not found"}), 404)


@_api.bp.route("/api/trips/<int:trip_id>/members/<int:mid>", methods=["DELETE"])
def api_delete_member(trip_id, mid):
    return jsonify({"ok": db.delete_member(trip_id, mid)})
