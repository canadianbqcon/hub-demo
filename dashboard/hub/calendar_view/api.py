"""Calendar Hub blueprint, routes under /calendar. Live Google only, no local copy of events."""

from __future__ import annotations

import ipaddress
import logging
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import httplib2
from flask import Blueprint, jsonify, make_response, render_template, request
from google.auth.exceptions import GoogleAuthError
from googleapiclient.errors import HttpError

import gcal

from . import series

bp = Blueprint(
    "calendar_view",
    __name__,
    template_folder="frontend",
    static_folder="frontend/static",
    url_prefix="/calendar",
)

logger = logging.getLogger(__name__)

# Google's names for the 24 label hexes (wiki/notes/calendar-event-conventions.md).
GOOGLE_NAMES = {
    "#d50000": "Tomato",
    "#e67c73": "Flamingo",
    "#f4511e": "Tangerine",
    "#ef6c00": "Pumpkin",
    "#f09300": "Mango",
    "#f6bf26": "Banana",
    "#e4c441": "Citron",
    "#c0ca33": "Avocado",
    "#7cb342": "Pistachio",
    "#009688": "Eucalyptus",
    "#0b8043": "Basil",
    "#33b679": "Sage",
    "#039be5": "Peacock",
    "#4285f4": "Cobalt",
    "#3f51b5": "Blueberry",
    "#7986cb": "Lavender",
    "#b39ddb": "Wisteria",
    "#9e69af": "Amethyst",
    "#8e24aa": "Grape",
    "#ad1457": "Radicchio",
    "#d81b60": "Cherry Blossom",
    "#a79b8e": "Birch",
    "#795548": "Cocoa",
    "#616161": "Graphite",
}


class Refused(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


def _shell() -> dict:
    # Same shell context as /recipes/; cosmetic, so a failure renders the page without it.
    try:
        from gaming.api import _connectors
        from hub_modules import MODULES
        return {"modules": MODULES, "connectors": _connectors()}
    except Exception:
        return {"modules": [], "connectors": {}}


def _status(e: Exception) -> int:
    code = series.http_status(e)
    return code if code in (400, 401, 403, 404, 409, 429) else 502


def _host_ok(host: str) -> bool:
    """IP literal, localhost, a dotless name, or a Tailscale name; anything else is a rebinding candidate."""
    h = host.strip().lower()
    h = h[1:h.find("]")] if h.startswith("[") else (h.rsplit(":", 1)[0] if h.count(":") == 1 else h)
    if not h:
        return False
    try:
        ipaddress.ip_address(h)
        return True
    except ValueError:
        return h == "localhost" or "." not in h or h.endswith(".ts.net")


@bp.before_request
def _rebinding_guard():
    # The Hub runs with DASHBOARD_EXPOSED unset, so a rebound DNS name could reach any route here, reads included.
    if not _host_ok(request.headers.get("Host", "")):
        return jsonify({"error": "the calendar only answers on the local or Tailscale address"}), 403


def _unclear(e: Exception) -> dict:
    """{"unclear": True} for a write Google may have done all the same (it timed out, answered 5xx, or left a half
    done split), so the page shows what Google has instead of offering it again. A plain no when nothing was sent:
    a read before the write failed, or Google was never reached."""
    if not gcal.wrote.get() or isinstance(e, httplib2.ServerNotFoundError | GoogleAuthError | ConnectionRefusedError):
        return {}
    return {"unclear": True} if (series.http_status(e) or 500) >= 500 else {}


def _json_errors(fn):
    """Every failure becomes JSON {"error"}, never an HTML 500 (R3)."""
    def wrapped(*a, **kw):
        gcal.wrote.set(False)
        try:
            return fn(*a, **kw)
        except Refused as e:
            return jsonify({"error": e.message}), e.status
        except gcal.RangeReadError as e:
            return jsonify({"error": e.message}), e.status if e.status in (401, 403, 404, 429) else 502
        except series.HasEdits as e:
            return jsonify({"error": str(e)}), 409
        except series.Stranded as e:
            return jsonify({"error": str(e), **_unclear(e)}), 502
        except ValueError as e:
            return jsonify({"error": str(e)}), 400
        except HttpError as e:
            return jsonify({"error": str(e), **_unclear(e)}), _status(e)
        except Exception as e:  # noqa: BLE001
            logger.exception("calendar route %s failed", fn.__name__)
            return jsonify({"error": "calendar request failed", **_unclear(e)}), _status(e)
    wrapped.__name__ = fn.__name__
    return wrapped


def _calendar(cal_id: str | None) -> dict:
    for c in gcal._calendars():
        if c["id"] == cal_id or (cal_id == "primary" and c.get("primary")):
            return c
    raise Refused(404, "unknown calendar")


def _writable(cal_id: str | None) -> None:
    if _calendar(cal_id).get("accessRole") not in ("owner", "writer"):
        raise Refused(403, "this calendar is read-only")


def _prep(fields: dict) -> dict:
    """Timed boundaries get the zone he is in now and snap, only for keys present (R12)."""
    out = dict(fields)
    for k in ("start", "end"):
        if isinstance(out.get(k), dict):
            out[k] = dict(out[k])
            if out[k].get("dateTime"):
                out[k].setdefault("timeZone", gcal.current_tz_name())
    return gcal.snap_event_body(out)


def _shift(slot: dict, days: int, minutes: int) -> dict:
    if slot.get("date"):
        return {"date": (date.fromisoformat(slot["date"]) + timedelta(days=days)).isoformat()}
    tz = ZoneInfo(slot.get("timeZone") or gcal.current_tz_name())
    wall = datetime.fromisoformat(slot["dateTime"].replace("Z", "+00:00")).astimezone(tz).replace(tzinfo=None)
    # Wall-clock arithmetic in the zone, so a shift across DST keeps 10:00 at 10:00.
    return {"dateTime": (wall + timedelta(days=days, minutes=minutes)).replace(tzinfo=tz).isoformat(),
            "timeZone": tz.key}


def _finish(ev: dict, event_id: str, label_id, cal_id: str):
    # None leaves the label alone; "" clears it to the calendar colour (R9, probed live in Task 4).
    # The event write already succeeded, so a label failure is a 200 with label_error (B5).
    if label_id is not None:
        try:
            ev = gcal.set_event_label(event_id, label_id, cal_id)
        except Exception:  # noqa: BLE001
            logger.exception("label write failed for %s", event_id)
            ev = {**ev, "label_error": "saved, but the colour change failed"}
    return jsonify(ev)


def _no_special(ev: dict) -> None:
    if ev.get("eventType") in ("birthday", "fromGmail"):
        raise Refused(403, "this event type cannot be changed here")


def _member(inst: dict, event_id: str, master_id: str) -> None:
    if inst.get("recurringEventId") != master_id and event_id != master_id:
        raise Refused(400, "not an instance of this repeating event")


def _orig_start(inst: dict, master: dict) -> str:
    """The instance's real original start, read from Google, never taken from the client."""
    t = inst.get("originalStartTime") or (master["start"] if inst.get("id") == master.get("id") else None)
    s = t and (t.get("dateTime") or t.get("date"))
    if not s:
        raise Refused(400, "not an instance of this repeating event")
    return s


@bp.route("/")
def index():
    resp = make_response(render_template("calendar.html", tz=gcal.current_tz_name(), **_shell()))
    resp.headers["Cache-Control"] = "no-store"
    return resp


@bp.route("/api/events")
@_json_errors
def api_events():
    start, end = request.args.get("start", ""), request.args.get("end", "")
    return jsonify({"events": gcal.range_events(start, end, gcal.current_tz_name())})


@bp.route("/api/meta")
@_json_errors
def api_meta():
    cals = gcal._calendars(force=request.args.get("refresh") == "1")
    svc = gcal._get_service()
    by_id = {v: k for k, v in gcal.EVENT_LABELS.items()}
    # _label_colors already returns {} for a calendar without label data, so one failure cannot break meta (B16)
    labels = {c["id"]: [{"id": lid, "hex": hx, "google_name": GOOGLE_NAMES.get(hx.lower(), ""),
                         "category": by_id.get(lid, "")}
                        for lid, hx in gcal._label_colors(svc, c["id"]).items()] for c in cals}
    return jsonify({
        "calendars": [{"id": c["id"], "name": c.get("summaryOverride") or c.get("summary", ""),
                       "color": gcal._MODERN.get(c.get("backgroundColor", "").lower(), c.get("backgroundColor", "")),
                       "access_role": c.get("accessRole", ""), "primary": bool(c.get("primary"))}
                      for c in cals],
        "labels": labels,
    })


PLACES = "https://places.googleapis.com/v1/"


def _places(path: str, body: dict | None = None, mask: str = "") -> dict:
    """One Places API (New) call with the vault key, the same API Google Calendar's location box uses.
    No location bias is sent, so Google biases by this machine's IP, as it does for his browser."""
    import json
    import os
    import sys
    import urllib.request
    sys.path.insert(0, os.path.expanduser("~/.config/vault-api"))
    from services import PLACES_API_KEY  # pyright: ignore
    if not PLACES_API_KEY:
        raise Refused(503, "no Places key saved")
    headers = {"X-Goog-Api-Key": PLACES_API_KEY, "Content-Type": "application/json"}
    if mask:
        headers["X-Goog-FieldMask"] = mask
    req = urllib.request.Request(PLACES + path, data=json.dumps(body).encode() if body is not None else None, headers=headers)
    with urllib.request.urlopen(req, timeout=8) as resp:
        return json.load(resp)


def place_label(name: str, address: str) -> str:
    """What Google Calendar writes on a pick: "Name, address" for a place, the bare address when the
    place IS an address or an area (its name already opens the address: "50 W 66th St", "Astoria")."""
    # Google drops the home country (his saved picks read "..., New York, NY 10002"), keeps any other
    name, address = (name or "").strip(), (address or "").strip().removesuffix(", USA")
    if not address or address.lower().startswith(name.lower()):
        return address or name
    return f"{name}, {address}" if name else address


@bp.route("/api/places")
@_json_errors
def api_places():
    q = request.args.get("q", "").strip()[:200]
    if not q:
        return jsonify({"results": []})
    # the session token ties the keystrokes and the one pick into a single billed session, as Google's own widget does
    body = {"input": q, "sessionToken": request.args.get("session", "")[:64] or None}
    out = _places("places:autocomplete", {k: v for k, v in body.items() if v})
    res = []
    for s in out.get("suggestions", []):
        p = s.get("placePrediction")
        if not p:
            continue
        fmt = p.get("structuredFormat", {})
        main = fmt.get("mainText", {})
        res.append({"id": p.get("placeId", ""), "text": p.get("text", {}).get("text", ""),
                    "main": main.get("text", ""), "sub": fmt.get("secondaryText", {}).get("text", ""),
                    "match": [[m.get("startOffset", 0), m.get("endOffset", 0)] for m in main.get("matches", [])]})
    return jsonify({"results": res})


@bp.route("/api/places/<place_id>")
@_json_errors
def api_place(place_id):
    if not place_id.replace("-", "").replace("_", "").isalnum():
        raise ValueError("bad place id")
    sess = request.args.get("session", "")[:64]
    p = _places(f"places/{place_id}" + (f"?sessionToken={sess}" if sess.replace("-", "").isalnum() else ""),
                mask="displayName,formattedAddress")
    return jsonify({"label": place_label(p.get("displayName", {}).get("text", ""), p.get("formattedAddress", ""))})


@bp.route("/api/events/<event_id>")
@_json_errors
def api_get(event_id):
    """One event. With ?anywhere=1 an event that is not on its calendar any more is looked for on his others
    (Google keeps its id when he moves it) and comes back with _row, the page's own row for it, on its calendar of now."""
    cal_id = request.args.get("calendar_id", "primary")
    if not request.args.get("anywhere"):
        _calendar(cal_id)
        return jsonify(gcal.get_event(event_id, cal_id))
    cals = [c for c in gcal._calendars() if c.get("accessRole") != "freeBusyReader"]
    # ponytail: one read per calendar until it is found, fine for his handful; batch them if a gone event is slow
    for c in sorted(cals, key=lambda c: not (c["id"] == cal_id or (cal_id == "primary" and c.get("primary")))):
        try:
            ev = gcal.get_event(event_id, c["id"])
        except HttpError as e:
            if series.http_status(e) in (404, 410):
                continue
            raise  # an outage never reads as a deleted event
        if ev.get("status") != "cancelled":
            labels = gcal._label_colors(gcal._get_service(), c["id"])
            return jsonify({**ev, "_row": gcal.event_row(ev, c, labels, gcal.current_tz_name())})
    raise Refused(404, "this event is on none of his calendars")


@bp.route("/api/events", methods=["POST"])
@_json_errors
def api_create():
    b = request.get_json(silent=True) or {}
    cal_id = b.get("calendar_id") or "primary"
    _writable(cal_id)
    body = _prep(b.get("fields") or {})
    if b.get("client_id"):
        body["id"] = b["client_id"]
    body.setdefault("reminders", {"useDefault": False})
    ev = gcal.create_event(body, cal_id)
    return _finish(ev, ev["id"], b.get("label_id") or None, cal_id)


@bp.route("/api/events/<event_id>", methods=["PATCH"])
@_json_errors
def api_patch(event_id):
    b = request.get_json(silent=True) or {}
    cal_id = b.get("calendar_id") or "primary"
    scope, master_id = b.get("scope") or "this", b.get("master_id")
    fields, label_id = dict(b.get("fields") or {}), b.get("label_id")
    _writable(cal_id)
    inst = gcal.get_event(event_id, cal_id)
    _no_special(inst)
    fields = _prep(fields)
    if scope == "this" or not master_id:
        ev = gcal.patch_event(event_id, fields, cal_id) if fields else {"id": event_id}
        return _finish(ev, event_id, label_id, cal_id)
    master = gcal.get_event(master_id, cal_id)
    _no_special(master)
    _member(inst, event_id, master_id)
    if scope == "all":
        dd, dm = int(b.get("delta_days") or 0), int(b.get("delta_minutes") or 0)
        # The end shifts separately so a duration change in the editor lands right; it defaults to the start's shift.
        ed = dd if b.get("end_delta_days") is None else int(b["end_delta_days"])
        em = dm if b.get("end_delta_minutes") is None else int(b["end_delta_minutes"])
        if series.weekday_change_refused(master, dd):  # only the start's day moves occurrences; an end shift is a duration change
            raise Refused(409, "moving every event to another weekday would break the repeat rule")
        if "start" in fields and ("date" in fields["start"]) != ("date" in master["start"]):
            raise Refused(400, "all-day cannot be toggled on a repeating event")
        for k, (d, m) in (("start", (dd, dm)), ("end", (ed, em))):  # shift the MASTER's own times, never copy the instance's date onto it
            if k in fields:
                fields[k] = _shift(master[k], d, m)
        fields = _prep(fields)  # snap first, so the EXDATE shift is the master's real shift
        shift = series._start(fields["start"]) - series._start(master["start"]) if "start" in fields else timedelta(0)
        rec = series.master_recurrence(master, fields, shift)
        if rec is not None:
            fields["recurrence"] = rec
        ev = gcal.patch_event(master_id, fields, cal_id) if fields else {"id": master_id}
        return _finish(ev, master_id, label_id, cal_id)
    if scope != "following":
        raise Refused(400, "bad scope")
    if not series.supported(master):
        raise Refused(409, "this repeat rule cannot be split")
    orig = _orig_start(inst, master)
    # The edited copy itself must be unedited too, also when it is the first one (which patches the master directly).
    if inst.get("id") != master_id and series._modified(inst, master, series._start(master["end"]) - series._start(master["start"])):
        raise series.HasEdits("This event has its own changes. Use This event or All events, or edit it in Google Calendar.")
    if "end" in fields and "start" not in fields:
        fields["start"] = inst["start"]  # the split clones the series from the start, so it must be explicit
    days = 0
    if "start" in fields:  # a start edit that lands on another day also changes the weekday; client deltas are ignored
        days = (series._start(fields["start"]).date() - series._start({"dateTime" if "T" in orig else "date": orig}).date()).days
    if series.weekday_change_refused(master, days):
        raise Refused(409, "moving this and following events to another weekday would break the repeat rule")
    res = series.split_series(cal_id, master_id, orig, fields)
    new_id = res["id"]
    return _finish(res.get("event") or {"id": new_id}, new_id, label_id, cal_id)


@bp.route("/api/events/<event_id>", methods=["DELETE"])
@_json_errors
def api_delete(event_id):
    cal_id = request.args.get("calendar_id") or "primary"
    master_id = request.args.get("master_id")
    _writable(cal_id)
    if not master_id:
        series.delete_ok(gcal._get_service(), cal_id, event_id)  # 404/410 means already gone, which is success
    else:
        scope, orig = request.args.get("scope") or "this", None
        if scope == "following":
            inst, master = gcal.get_event(event_id, cal_id), gcal.get_event(master_id, cal_id)
            _no_special(master)
            _member(inst, event_id, master_id)
            orig = _orig_start(inst, master)
        series.scoped_delete(cal_id, event_id, master_id, scope, orig)
    return jsonify({"ok": True})


@bp.route("/api/events/<event_id>/move", methods=["POST"])
@_json_errors
def api_move(event_id):
    b = request.get_json(silent=True) or {}
    src, dest = b.get("src"), b.get("dest")
    _writable(src)
    _writable(dest)
    assert isinstance(src, str) and isinstance(dest, str)  # _writable refused anything that is not a known calendar id
    _no_special(gcal.get_event(event_id, src))
    moved = gcal.move_event(event_id, src, dest)
    new_id = moved.get("id", event_id)
    fields = _prep(b.get("fields") or {})
    if fields:
        try:
            moved = gcal.patch_event(new_id, fields, dest)
        except Exception:  # noqa: BLE001
            logger.exception("patch after move failed for %s", new_id)
            return jsonify({"partial": True, "id": new_id, "error": "moved, but the other changes did not save"}), 207
    return jsonify(moved)
