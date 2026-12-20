"""Recurring-series math and the Google calls for "this and following" edits and deletes."""

import json
from datetime import datetime, timedelta, timezone
from itertools import takewhile
from pathlib import Path
from zoneinfo import ZoneInfo

from dateutil.rrule import rrulestr

import gcal
import vault_path

class HasEdits(ValueError):
    """A later copy has its own changes, which a split cannot carry over safely."""


class Stranded(RuntimeError):
    """A split left a new series behind that could not be removed."""


NY_NAME = "America/New_York"
NY = ZoneInfo(NY_NAME)
READ_ONLY = ("id", "iCalUID", "etag", "htmlLink", "created", "updated", "creator", "organizer",
             "sequence", "recurringEventId", "originalStartTime")
EXC_KEYS = ("summary", "description", "location", "colorId", "reminders", "transparency",
            "visibility", "attendees", "eventLabelId")
# The snapshot log keeps only these keys (an allow-list, so new Google fields such as attendees stay out).
SNAPSHOT_KEYS = ("id", "summary", "status", "start", "end", "originalStartTime", "recurrence", "recurringEventId",
                 "eventLabelId", "colorId", "reminders", "transparency", "visibility")


def _lines(master):
    return master.get("recurrence") or []


def supported(master):
    rec = _lines(master)
    return (sum(r.startswith("RRULE:") for r in rec) == 1
            and all(r.startswith(("RRULE:", "EXDATE")) for r in rec))


def _all_day(ev_time):
    return "date" in ev_time


def _parse(s):
    """Date string -> naive midnight; dateTime string -> aware, in New York."""
    s = s.strip()
    if len(s) == 10 or (len(s) == 8 and s.isdigit()):
        return datetime.strptime(s.replace("-", ""), "%Y%m%d")
    if s.endswith("Z") and "-" not in s and ":" not in s:  # basic form 20270314T140000Z
        return datetime.strptime(s, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc).astimezone(NY)
    if "-" not in s and ":" not in s:  # basic form, floating: wall time in New York
        return datetime.strptime(s, "%Y%m%dT%H%M%S").replace(tzinfo=NY)
    d = datetime.fromisoformat(s)
    return d.replace(tzinfo=NY) if d.tzinfo is None else d.astimezone(NY)


def _start(t):
    return _parse(t["date"] if "date" in t else t["dateTime"])


def _rule(master):
    rr = next(r for r in _lines(master) if r.startswith("RRULE:"))
    return rr[6:], rrulestr(rr[6:], dtstart=_start(master["start"]))


def _before(master, split):
    _, rule = _rule(master)
    return list(takewhile(lambda d: d < split, rule))


def is_first(master, instance_original_start):
    return _parse(instance_original_start) == _start(master["start"])


def _fmt_until(d, all_day):
    return d.strftime("%Y%m%d") if all_day else d.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def split_rules(master, instance_original_start):
    # The rule itself counts cancelled copies, which is what COUNT needs.
    all_day = _all_day(master["start"])
    split = _parse(instance_original_start)
    before = _before(master, split)
    if not before:
        raise ValueError("split at the first occurrence has no old side")
    body, _ = _rule(master)
    parts = dict(p.split("=", 1) for p in body.split(";"))
    count = int(parts.pop("COUNT")) if "COUNT" in parts else None
    new_parts = dict(parts)
    if count is not None:
        new_parts["COUNT"] = str(count - len(before))
    old_parts = {k: v for k, v in parts.items() if k != "UNTIL"}
    old_parts["UNTIL"] = _fmt_until(before[-1], all_day)
    def join(p):
        return "RRULE:" + ";".join(f"{k}={v}" for k, v in p.items())
    old, new = [join(old_parts)], [join(new_parts)]
    for line in _lines(master):
        if line.startswith("EXDATE"):
            sides = {0: [], 1: []}
            head, _, vals = line.partition(":")
            for v in filter(None, vals.split(",")):
                d = _parse(v)
                sides[d >= split].append(v)
            old += [f"{head}:{','.join(sides[0])}"] if sides[0] else []
            new += [f"{head}:{','.join(sides[1])}"] if sides[1] else []
    return old, new


def clone_body(master, edit):
    body = {k: v for k, v in master.items() if k not in READ_ONLY}
    body.update(edit)
    return body


def weekday_change_refused(master, delta_days):
    """A shift would break the rule: any day move under a date-anchored rule, a non-multiple of 7 under weekly BYDAY."""
    rec = [r for r in _lines(master) if r.startswith("RRULE:")]
    if not rec or not delta_days:
        return False
    parts = dict(p.split("=", 1) for p in rec[0][6:].split(";") if "=" in p)
    if any(k in parts for k in ("BYMONTHDAY", "BYYEARDAY", "BYSETPOS", "BYMONTH")):
        return True
    if "BYDAY" in parts:
        return parts.get("FREQ") != "WEEKLY" or delta_days % 7 != 0
    return False


def http_status(e):
    resp = getattr(e, "resp", None) or getattr(e, "response", None)
    code = getattr(resp, "status", None) or getattr(resp, "status_code", None)
    return int(code) if code else None


def delete_ok(svc, calendar_id, event_id):
    """Delete; a 404 or 410 means it is already gone, which is the goal (B14)."""
    try:
        svc.events().delete(calendarId=calendar_id, eventId=event_id).execute()
    except Exception as e:
        if http_status(e) not in (404, 410):
            raise


def _shift_exdates(lines, shift):
    """Move each EXDATE value by shift (wall clock), keeping its original text form (B15)."""
    out = []
    for line in lines:
        if not line.startswith("EXDATE") or not shift:
            out.append(line)
            continue
        head, _, vals = line.partition(":")
        new = []
        for v in filter(None, vals.split(",")):
            d = _parse(v) + shift
            new.append(d.strftime("%Y%m%d") if len(v) == 8 else
                       d.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ") if v.endswith("Z") else
                       d.strftime("%Y%m%dT%H%M%S"))
        out.append(f"{head}:{','.join(new)}")
    return out


def master_recurrence(master, edit, shift):
    """Recurrence lines for a master patch: the edit's rule lines (if any) plus the master's EXDATEs moved by shift.
    None when nothing about the recurrence changes. Client EXDATEs are dropped in favour of the shifted master ones."""
    if "recurrence" not in edit and not shift:
        return None
    rules = [r for r in edit.get("recurrence", _lines(master)) if not r.startswith("EXDATE")]
    if "recurrence" in edit and not any(r.startswith("RRULE:") for r in rules):
        return []  # Does not repeat: no rule, so no EXDATEs either
    return rules + [ln for ln in _shift_exdates(_lines(master), shift) if ln.startswith("EXDATE")]


def _paged(req_fn):
    out, token = [], None
    while True:
        r = req_fn(token).execute()
        out += r.get("items", [])
        token = r.get("nextPageToken")
        if not token:
            return out


def _instances(svc, cal, eid, deleted):
    return _paged(lambda t: gcal._with_labels(svc.events().instances(
        calendarId=cal, eventId=eid, showDeleted=deleted, maxResults=250, pageToken=t)))


def _key(t):
    return _start(t).isoformat()


def _modified(inst, master, dur):
    if _key(inst["start"]) != _key(inst["originalStartTime"]):
        return True
    if _start(inst["end"]) - _start(inst["start"]) != dur:
        return True
    return any(inst.get(k) != master.get(k) for k in EXC_KEYS)


def _snapshot(path, cal, master, instances):
    path = Path(path) if path else vault_path.vault_root() / "log" / "calendar-view-snapshots.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    def scrub(e):
        return {k: v for k, v in e.items() if k in SNAPSHOT_KEYS}
    line = {"ts": datetime.now(timezone.utc).isoformat(), "calendar_id": cal,
            "master": scrub(master), "instances": [scrub(i) for i in instances]}
    with path.open("a") as f:
        f.write(json.dumps(line) + "\n")


def _occurrence_times(master, ois):
    """Start and end dicts for the occurrence at original start ois, same duration as the master."""
    ms, me = master["start"], master["end"]
    dur = _start(me) - _start(ms)
    s = _parse(ois)
    if _all_day(ms):
        return {"date": s.strftime("%Y-%m-%d")}, {"date": (s + dur).strftime("%Y-%m-%d")}
    tz = ms.get("timeZone", NY_NAME)
    return ({"dateTime": s.isoformat(), "timeZone": tz},
            {"dateTime": (s + dur).isoformat(), "timeZone": me.get("timeZone", tz)})


def split_series(calendar_id, master_id, instance_original_start, edit, snapshot_path=None):
    svc = gcal._get_service()
    master = gcal._with_labels(svc.events().get(calendarId=calendar_id, eventId=master_id)).execute()
    if not supported(master):
        raise ValueError("unsupported recurrence")
    if "start" in edit and ("date" in edit["start"]) != ("date" in master["start"]):
        raise ValueError("all-day cannot be toggled on a repeating event")
    if is_first(master, instance_original_start):
        body = dict(edit)
        # A rule edit replaces the lines and a start move shifts the master's EXDATEs (B1, B15).
        rec = master_recurrence(master, edit, _start(edit["start"]) - _start(master["start"]) if "start" in edit else timedelta(0))
        if rec is not None:
            body["recurrence"] = rec
        ev = svc.events().patch(calendarId=calendar_id, eventId=master_id, body=body).execute()
        return {"first": True, "id": master_id, "event": ev}
    instances = _instances(svc, calendar_id, master_id, True)
    split = _parse(instance_original_start)
    dur = _start(master["end"]) - _start(master["start"])
    # A deleted copy comes back as a cancelled instance; it does not block, and becomes an EXDATE on the new series below.
    if any("originalStartTime" in i and i.get("status") != "cancelled" and _start(i["originalStartTime"]) >= split
           and _modified(i, master, dur) for i in instances):
        raise HasEdits("Some later events have their own changes. Use This event or All events, or edit them in Google Calendar.")
    _snapshot(snapshot_path, calendar_id, master, instances)
    old, new = split_rules(master, instance_original_start)
    start, end = _occurrence_times(master, instance_original_start)
    body = clone_body(master, {"start": start, "end": end, **edit})
    # A "following" drag moves the new series, so a deleted copy's twin sits at its old start plus this shift.
    shift = _start(body["start"]) - split
    new = _shift_exdates(new, shift)
    all_day = _all_day(master["start"])
    gone = [_start(i["originalStartTime"]) + shift for i in instances
            if i.get("status") == "cancelled" and "originalStartTime" in i and _start(i["originalStartTime"]) > split]
    if gone:  # excluded at insert, so the new series never shows a copy he deleted
        new = new + [("EXDATE;VALUE=DATE:" if all_day else "EXDATE:") + ",".join(_fmt_until(d, all_day) for d in gone)]
    # An edited rule wins over the carried-over one (B1); EXDATEs follow the shift (B15).
    if "recurrence" in edit:
        rules = [r for r in edit["recurrence"] if not r.startswith("EXDATE")]
        body["recurrence"] = rules + [ln for ln in new if ln.startswith("EXDATE")] if any(r.startswith("RRULE:") for r in rules) else []
    else:
        body["recurrence"] = new
    label = body.pop("eventLabelId", None)  # inserts cannot take it; re-set below (B3)
    new_id, trimming = None, False
    try:
        new_id = svc.events().insert(calendarId=calendar_id, body=body).execute()["id"]
        if label:
            gcal.set_event_label(new_id, label, calendar_id)
        trimming = True
        svc.events().patch(calendarId=calendar_id, eventId=master_id,
                           body={"recurrence": old}).execute()
    except Exception as e:
        if new_id and trimming:
            # A lost reply may hide a trim that applied: then the new series is the only copy of the tail.
            # Any change to the rule counts as applied (Google may rewrite the lines), and an unreadable outcome keeps the new series too.
            try:
                applied = svc.events().get(calendarId=calendar_id, eventId=master_id).execute().get("recurrence") != _lines(master)
            except Exception as e3:
                raise Stranded(f"could not confirm whether the original series {master_id} was trimmed; "
                               f"the new series {new_id} was kept so no events are lost") from e3
            if applied:
                raise Stranded(f"the original series {master_id} was trimmed but the reply was lost; "
                               f"the new series {new_id} was kept so no events are lost") from e
        if new_id:
            try:
                svc.events().delete(calendarId=calendar_id, eventId=new_id).execute()
            except Exception as e2:
                raise Stranded(
                    f"split failed and the new series {new_id} could not be deleted; "
                    f"original series {master_id} is untouched") from e2
        raise
    return {"first": False, "id": new_id, "master_id": master_id}


def scoped_delete(calendar_id, event_id, master_id, scope, instance_original_start):
    svc = gcal._get_service()
    ev = svc.events()
    if scope == "this":
        delete_ok(svc, calendar_id, event_id)
    elif scope == "all":
        delete_ok(svc, calendar_id, master_id)
    elif scope == "following":
        master = ev.get(calendarId=calendar_id, eventId=master_id).execute()
        if not supported(master):
            raise ValueError("unsupported recurrence")
        if is_first(master, instance_original_start):
            delete_ok(svc, calendar_id, master_id)
        else:
            old, _ = split_rules(master, instance_original_start)
            ev.patch(calendarId=calendar_id, eventId=master_id, body={"recurrence": old}).execute()
    else:
        raise ValueError("bad scope: " + scope)
