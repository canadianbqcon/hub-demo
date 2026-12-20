"""Page actions for gmail_item rows: approve, move, keep, delete, unsubscribe, back, note.

Every action loads the row by id, re-reads the message from Gmail, and writes
nothing if the message has moved on (state 'stale'). Rules: CLAUDE-gmail.md
"Keep tracking" and "Unsubscribe safety check"; one-click per execution.md
Phase 7; only a one-click POST returning exactly 200 counts as unsubscribed.
"""

from __future__ import annotations

import ipaddress
import json
import os
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timezone
from pathlib import Path

from . import db, decisions

# ponytail: the rules list no ESPs, so this is a small conservative set of
# unsubscribe-hosting domains; extend it here if a legit sender is refused.
KNOWN_ESPS = frozenset({"list-manage.com", "sendgrid.net", "mandrillapp.com", "mailchimp.com",
                        "kmail-lists.com"})  # kmail-lists.com: Klaviyo's unsubscribe host (manage.kmail-lists.com)
_SLD = {"co", "com", "org", "net", "gov", "edu", "ac"}  # second levels under a 2-letter ccTLD


def _gmail_dir() -> Path:
    from vault_path import vault_root

    return vault_root() / ".claude" / "skills" / "email"


def default_paths() -> dict:
    d = _gmail_dir()
    return {n: d / n for n in ("known-inbox.json", "approved-senders.txt", "gmail-decisions.jsonl")}


def registrable(host: str) -> str:
    parts = (host or "").lower().strip(".").split(".")
    if len(parts) >= 3 and len(parts[-1]) == 2 and parts[-2] in _SLD:
        return ".".join(parts[-3:])
    return ".".join(parts[-2:])


def unsub_safe(url: str, sender_domain: str) -> bool:
    u = urllib.parse.urlparse(url or "")
    if u.scheme != "https" or not u.hostname or "." not in u.hostname:
        return False
    try:
        ipaddress.ip_address(u.hostname)
        return False  # IP literal
    except ValueError:
        pass
    reg = registrable(u.hostname)
    sender = registrable((sender_domain or "").rsplit("@", 1)[-1])
    return bool(sender) and (reg == sender or reg in KNOWN_ESPS)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None  # a 3xx surfaces as HTTPError, never silently re-sent as a GET


def _default_http(method: str, url: str, data: dict | None = None) -> int:
    body = urllib.parse.urlencode(data).encode() if data else None
    req = urllib.request.Request(url, data=body, method=method)
    try:
        return urllib.request.build_opener(_NoRedirect).open(req, timeout=15).status
    except urllib.error.HTTPError as e:
        return e.code


def _atomic_write(path: Path, text: str) -> None:
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


_now = decisions.token  # updated_at is a staleness token: one ms format for every writer


def _set_state(conn, item_id: int, st: str) -> None:
    conn.execute("UPDATE gmail_item SET state=?, updated_at=? WHERE id=?", (st, _now(), item_id))
    conn.commit()


def _live_gmail():
    sys.path.insert(0, os.path.expanduser("~/.config/vault-api"))
    from services import gmail

    return gmail()


def _labels(gmail) -> list:
    return gmail.users().labels().list(userId="me").execute().get("labels", [])


def _label_id(gmail, name: str | None, *, user_only: bool = True) -> str:
    for lb in _labels(gmail):
        if lb["name"] == name and (lb.get("type") == "user" or not user_only):
            return lb["id"]
    raise ValueError(f"not a live user label: {name!r}")


def _modify(gmail, mid, add, remove) -> None:
    gmail.users().messages().modify(
        userId="me", id=mid, body={"addLabelIds": add, "removeLabelIds": remove}
    ).execute()


def _record_keep(paths, row, reason: str) -> None:
    p = paths["known-inbox.json"]
    data = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}
    today = date.today().isoformat()
    entry = data.get(row["msg_id"])
    if not isinstance(entry, dict):
        entry = {}
    entry.update(
        status="keep", reason=reason, type=entry.get("type", "other"), processed=today,
        trigger_date=entry.get("trigger_date"), trigger_type=entry.get("trigger_type", "manual"),
        destination=entry.get("destination"), subject=row["subject"], sender=row["domain"],
        last_seen=today,
    )
    data[row["msg_id"]] = entry
    _atomic_write(p, json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def _mark_unsubscribed(paths, domain: str) -> None:
    p = paths["approved-senders.txt"]
    lines = p.read_text(encoding="utf-8").splitlines() if p.exists() else []
    new = f"{domain}  # unsubscribed {date.today().isoformat()}"
    out, placed = [], False
    for ln in lines:
        if ln.split("#")[0].strip().lower() == domain:
            if not placed:
                out.append(new)
                placed = True
            continue
        out.append(ln)
    if not placed:
        out.append(new)
    _atomic_write(p, "\n".join(out) + "\n")


UNSUB_NO_CAPTURE = "unsubscribed; brief capture failed"

# gmail-decisions.jsonl uses the /email skill's words, so both writers' streaks add up
FILE_WORD = {"UNSUBSCRIBE": "UNSUB", "SECURITY_ALERT": "SECURITY ALERT", "YOUR_CALL": "YOUR CALL"}


def _log_correction(paths, row, confirmed: str, label: str | None) -> None:
    """Every answer is logged, agreements and your-call answers too: three same answers in a row
    teach the lane that sender (gmail_lane.learned)."""
    proposed = (row["action"] or "").upper().replace(" ", "_") or "YOUR_CALL"
    rec = {
        "sender_domain": (row["domain"] or "").rsplit("@", 1)[-1].lower(),
        "category_hint": (row["subject"] or "")[:80],
        "proposed": FILE_WORD.get(proposed, proposed),
        "confirmed": FILE_WORD.get(confirmed, confirmed),
        "confirmed_label": label if confirmed == "MOVE" else None,
        "date": date.today().isoformat(),
        "kind": row["kind"] if "kind" in row.keys() else None,
        "ts": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    with open(paths["gmail-decisions.jsonl"], "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")


NOTE_MAX = 2000


def _append_note(conn, row, text, button=None) -> None:
    """Append a dated line to the item's note and record it with its email and button; its reach
    (scope) is judged later by followups.judge_pending, outside the lock, because that is a model call."""
    stamp = f"[{date.today().isoformat()}] {text}"
    conn.execute("UPDATE gmail_item SET note = COALESCE(note || char(10), '') || ?, updated_at=? WHERE id=?",
                 (stamp, _now(), row["id"]))
    conn.execute("INSERT INTO gmail_note (domain, kind, text, created_at, item_id, button) VALUES (?,?,?,?,?,?)",
                 (row["domain"], row["kind"], text, _now(), row["id"], button))
    conn.commit()


def _note(conn, row, text) -> dict:
    """Store his free-text answer; the row stays proposed and the next /email run carries it out."""
    text = str(text or "").strip()
    if not text:
        raise ValueError("note is empty")
    if len(text) > NOTE_MAX:
        raise ValueError(f"note is over {NOTE_MAX} characters")
    if row["state"] not in ("proposed", "unconfirmed"):
        return {"state": row["state"], "detail": "already handled"}
    _append_note(conn, row, text)
    return {"state": row["state"], "detail": "note saved for the next /email run"}


def _recheck(domain, kind) -> None:
    """Background: own connection and Gmail service, no lock held. Judges any new note's scope,
    files new proposals, then re-judges that kind's waiting siblings."""
    from automations import gmail_lane
    conn = db.connect()
    try:
        import anthropic
        client = anthropic.Anthropic(api_key=gmail_lane._api_key())
        from automations import followups, rules
        followups.judge_pending(conn, client)
        try:  # a book.db hiccup in discover must not cost the rejudge
            rules.discover(conn)
        except Exception as e:
            print(f"gmail_actions recheck discover failed: {e}", file=sys.stderr)
        # rules are per archetype, so an answer re-sorts that archetype's waiting mail from every sender
        wide = kind and kind not in rules.SENDER_SCOPED
        gmail_lane.rejudge(conn, _live_gmail(), client, "*" if wide else domain, kind)
    except Exception as e:  # a daemon thread: never let it die loudly into the page
        print(f"gmail_actions recheck failed: {e}", file=sys.stderr)
    finally:
        conn.close()


def set_scope(conn, note_id, scope) -> dict:
    """His pick on the /mail note line. standing or both files the proposed rule if none is live;
    once withdraws the rule: rejects a still-proposed one, turns a confirmed one off. A done
    action is never undone here."""
    from automations import followups, rules
    if scope not in followups.SCOPES:
        raise ValueError(f"scope must be one of {followups.SCOPES}")
    with decisions.locked():
        n = conn.execute("SELECT * FROM gmail_note WHERE id=?", (note_id,)).fetchone()
        if n is None:
            raise LookupError(f"no gmail_note {note_id}")
        rule = rules.get(conn, n["rule_id"]) if n["rule_id"] else None
        rid = n["rule_id"]
        if scope == "once":
            if rule and rule["state"] == "proposed":
                rules.reject(conn, rule["id"], rule["rev"])
            elif rule and rule["state"] == "confirmed":
                rules.set_off(conn, rule["id"], rule["rev"], reason="your pick: this email only")
        elif not rule or rule["state"] not in ("proposed", "confirmed"):
            rid = followups.propose_note_rule(conn, n, n["text"], n["op"]) or rid
        conn.execute("UPDATE gmail_note SET scope=?, judged_at=?, rule_id=? WHERE id=?",
                     (scope, _now(), rid, note_id))
        conn.commit()
    return {"scope": scope, "rule_id": rid}


def act(item_id, action, label=None, gmail=None, http=None, conn=None, paths=None, note=None,
        recheck=None, *, made_by="sam", reason=None, expect=None) -> dict:
    if made_by not in ("auto", "sam"):  # the decision table's CHECK would fail after claim() committed
        raise ValueError(f"made_by must be 'auto' or 'sam', not {made_by!r}")
    action = action.lower()
    if made_by == "auto" and action in ("note", "unsubscribed", "back", "read"):  # his answer, browser step or click
        raise ValueError(f"{action} is his answer; an auto act cannot send it")
    own = conn is None
    conn = conn or db.connect()
    try:
        with decisions.locked():  # the lane's dispatcher takes the same lock, so one row gets one effect
            row = conn.execute("SELECT * FROM gmail_item WHERE id=?", (item_id,)).fetchone()
            if row is None:
                raise LookupError(f"no gmail_item {item_id}")
            if expect is not None and row["updated_at"] != expect:
                return {"state": "changed"}  # a page note, click or rejudge landed since the caller read it
            if action != "note":
                gmail = gmail or _live_gmail()
            if action == "note":  # no Gmail call: nothing changes in the mailbox yet
                answered = row["state"] in ("proposed", "unconfirmed")  # _note stores it only then
                res = _note(conn, row, note)
            else:
                text = str(note or "").strip()[:NOTE_MAX] if made_by == "sam" else ""  # a note is his words
                paths = paths or default_paths()
                res = _act(conn, row, action, label, gmail, http or _default_http, paths, made_by, reason)
                answered = res["state"] in ("done", "undone", "moved") or res.get("detail") == UNSUB_NO_CAPTURE
                if text and res["state"] == "done":  # a note typed beside a button rides along; /email reads it
                    _append_note(conn, row, text, f"{action}:{label}" if label else action)
                    res["detail"] += ", note sent"
        if answered and made_by == "sam":  # outside the lock: the re-check may call the model.
            # An auto act skips it: a skill batch would rejudge its own siblings and see them all `changed`
            threading.Thread(target=recheck or _recheck, args=(row["domain"], row["kind"]), daemon=True).start()
        return res
    finally:
        if own:
            conn.close()


_APPROVE = {"MOVE": "move", "DELETE": "delete", "UNSUBSCRIBE": "unsubscribe", "KEEP": "keep",
            "SECURITY_ALERT": "keep"}


def _want(gmail, action: str, label) -> str:
    """The answer this act would record, in _key_blocked's words: MOVE:<label id> or the bare verb.
    `action` is already resolved (approve mapped by _act)."""
    if action == "move":
        return f"MOVE:{_label_id(gmail, label)}"  # a bad label raises here, as _act would
    return {"unsubscribed": "UNSUBSCRIBE"}.get(action, action.upper())


def _rule_key(row) -> str:
    """domain|kind as the lane files it: a row with no kind (a resurfaced keep) is `other`."""
    from automations.gmail_lane import _kind  # lazy: gmail_lane pulls in the model client stack
    return f"{row['domain']}|{_kind(row['kind'])}"


def _auto_refusal(row, action, label, gmail, have, msg) -> str | None:
    """Why an auto act must ask him instead, else None: the lane's own code guards, for a caller
    (the /email skill) that read the mail as a model does and can be steered the same way.
    `msg` is the format=full fetch: the From name and body the row does not store."""
    from automations import gmail_lane
    from automations.injection import injection_line
    it = gmail_lane.extract(msg)
    if row["note"]:
        return "his note on this email waits for the next /email run"
    if "[injection attempt" in (row["reason"] or "") or injection_line(row["subject"], row["summary"], it["body"]):
        return "possible prompt injection"
    if action == "keep":
        return None
    if row["action"] == "SECURITY_ALERT" or gmail_lane.security_like(row["kind"], row["subject"]):
        return "looks security-related"
    if gmail_lane.contact_match(row["sender"] or it["sender"], it["name"]):
        return "sender is a contact"
    if action == "move" and gmail_lane.review_only(label):
        return f"{label} is review-only"
    if action == "delete":
        names = {lb["id"]: lb["name"] for lb in _labels(gmail)}
        return gmail_lane._delete_guard({"subject": row["subject"]}, {"kind": row["kind"]}, False,
                                        [names[i] for i in have if i in names])
    return None


def _key_blocked(conn, row, want) -> bool:
    """Blocked until his last three applied answers agree, and agree on `want`, the answer the
    auto act is about to give: three MOVEs to Orders never license a DELETE. `want` may be a
    callable, run only when the key has a block (it can cost a labels().list)."""
    key = _rule_key(row)
    since = conn.execute("SELECT blocked_since FROM rule_block WHERE lane='gmail' AND rule_key=?",
                         (key,)).fetchone()
    if since is None:
        return False
    want = want() if callable(want) else want
    answers = []
    for a, chg in conn.execute(
            "SELECT action, changed_json FROM decision WHERE lane='gmail' AND made_by='sam' AND state='applied'"
            " AND rule_key=? AND made_at>=? ORDER BY made_at, id", (key, since[0])):  # >=: both stamps are seconds
        c = json.loads(chg)
        before, after = (set(x) for x in c["labels"])
        if a == "MOVE":  # the label he picked; rows from before `target` existed fall back to what was added
            tgt = c.get("target") or ",".join(sorted(after - before))
            if tgt:  # an old no-add move cannot say where it went: it neither builds nor breaks a streak
                answers.append(f"MOVE:{tgt}")
        elif a != "READ":  # a read click is an ack, not a training answer
            answers.append("KEEP" if a == "BACK" else a)  # a back click trains as KEEP
    # not answers: blocked() reads rule_block again, and a block removed in between returns False
    return not answers or decisions.blocked(conn, "gmail", key, answers) or answers[-1] != want


def _effect(conn, row, to_state, action, changed, call, *, undo="reversible", made_by="sam",
            reason="") -> bool:
    """Claim the row, log the intent, make the Gmail call, log the result. False when someone else
    already took the row. A failed call hands the row back and re-raises."""
    iid = row["id"]
    if not decisions.claim(conn, iid, row["state"], to_state):
        return False
    did = decisions.begin(conn, "gmail", row["msg_id"], action, changed, made_by=made_by, undo=undo,
                          rule_key=_rule_key(row), item_id=iid, reason=reason or "")
    try:
        call()
    except Exception as e:
        decisions.finish(conn, did, "failed" if getattr(getattr(e, "resp", None), "status", None) else "unknown",
                         str(e)[:200])
        decisions.claim(conn, iid, to_state, row["state"])
        raise
    decisions.finish(conn, did, "applied")
    _set_state(conn, iid, to_state)
    return True


def _chg(before, after) -> dict:
    return {"labels": [sorted(before), sorted(after)]}


def _trashed(have) -> set:
    return (set(have) - {"INBOX"}) | {"TRASH"}


def _trash(gmail, mid) -> None:
    gmail.users().messages().trash(userId="me", id=mid).execute()


def _capture_brief(conn, row, gmail) -> bool:
    """Save a Brief entry before a trash verb's Gmail write. False means capture failed: do not trash."""
    if not row["brief"]:
        return True
    from automations import brief, gmail_lane  # lazy: gmail_lane pulls in the model client stack
    try:
        msg = gmail.users().messages().get(userId="me", id=row["msg_id"], format="full").execute()
        item = gmail_lane.extract(msg)
        item["domain"] = row["domain"] or item["domain"]  # filed under the row's key, as rejudge files it
        if brief.sender_choice(conn, item["domain"]) == "unsub":  # checked on the domain it would file under
            return True
        brief.capture(conn, item, row["id"])
    except Exception as e:
        conn.rollback()  # capture never commits; a half-written entry must not ride the next commit
        print(f"brief capture failed for {row['msg_id']}: {e}", file=sys.stderr)
        return False
    return True


def _act(conn, row, action, label, gmail, http, paths, made_by="sam", reason=None) -> dict:  # noqa: C901 - one branch per action verb; each is short and independent
    if action == "approve":
        a = (row["action"] or "").upper().replace(" ", "_")
        action = _APPROVE.get(a)
        if action is None:
            raise ValueError(f"nothing to approve for {a or 'no proposal'}")
        label = row["label"] if action == "move" else None
    if action == "unsubscribe" and row["state"] == "unconfirmed" and row["reason"] == UNSUB_NO_CAPTURE:
        action = "unsubscribed"  # the sender already took the POST: capture and trash, never a second POST
    fx = {"made_by": made_by, "reason": reason or ""}
    log = _log_correction if made_by == "sam" else (lambda *a: None)  # only his answers become training rows
    if action not in ("move", "keep", "delete", "unsubscribe", "unsubscribed", "back", "read"):
        raise ValueError(f"unknown action {action!r}")
    allowed = {"back": ("moved",), "unsubscribed": ("unconfirmed",), "read": ("proposed",)}.get(
        action, ("proposed", "unconfirmed"))
    if row["state"] not in allowed:
        return {"state": row["state"], "detail": "already handled"}
    if made_by == "auto" and action in ("unsubscribe", "unsubscribed"):
        # the POST cannot be undone, and finishing a taken one stores his unsubscribe as auto
        raise ValueError("an unsubscribe is his click; an auto act cannot send it")
    iid, mid = row["id"], row["msg_id"]
    try:  # an auto act reads the full message: its guards need the From name and the body
        msg = gmail.users().messages().get(userId="me", id=mid,
                                           format="full" if made_by == "auto" else "minimal").execute()
        have = set(msg.get("labelIds", []))
    except Exception as e:
        if getattr(getattr(e, "resp", None), "status", None) != 404:
            raise
        if action == "unsubscribed":  # he emptied the trash too; the unsubscribe still counts
            _mark_unsubscribed(paths, (row["domain"] or "").rsplit("@", 1)[-1].lower())
            _set_state(conn, iid, "done")
            return {"state": "done", "detail": "unsubscribed"}
        _set_state(conn, iid, "stale")
        return {"state": "stale", "detail": "message no longer exists"}
    if action == "back":
        try:
            lid = _label_id(gmail, row["label"], user_only=False)
        except ValueError:  # the label was deleted in Gmail
            lid = None
        if lid not in have:
            _set_state(conn, iid, "stale")
            return {"state": "stale", "detail": "message no longer carries its label"}
    elif "INBOX" not in have and action != "unsubscribed":  # he may archive it after unsubscribing
        _set_state(conn, iid, "stale")
        return {"state": "stale", "detail": "message left the inbox"}
    if made_by == "auto":  # checked after the state and stale checks: a handled row says so
        why = _auto_refusal(row, action, label, gmail, have, msg)
        if why:
            return {"state": "refused", "detail": why}
        if _key_blocked(conn, row, lambda: _want(gmail, action, label)):
            return {"state": "blocked"}

    if action == "back":
        if not _effect(conn, row, "undone", "BACK", _chg(have, (have - {lid}) | {"INBOX"}),
                       lambda: _modify(gmail, mid, ["INBOX"], [lid]), **fx):
            return {"state": row["state"], "detail": "already handled"}
        log(paths, row, "KEEP", None)
        return {"state": "undone", "detail": "back in inbox"}

    if action == "move":
        lid = _label_id(gmail, label)
        if not _effect(conn, row, "done", "MOVE", {**_chg(have, (have - {"INBOX"}) | {lid}), "target": lid},
                       lambda: _modify(gmail, mid, [lid], ["INBOX"]), **fx):
            return {"state": row["state"], "detail": "already handled"}
        log(paths, row, "MOVE", label)
        return {"state": "done", "detail": f"moved to {label}"}

    if action == "keep":
        if not _effect(conn, row, "done", "KEEP", _chg(have, have), lambda: _record_keep(
                paths, row, reason or row["reason"] or "kept from the Automations page"), **fx):
            return {"state": row["state"], "detail": "already handled"}
        log(paths, row, "KEEP", None)
        return {"state": "done", "detail": "kept in inbox"}

    if action in ("delete", "read", "unsubscribed") and not _capture_brief(conn, row, gmail):
        # raised, not returned: the page APIs answer 502 so a click that did nothing says so
        raise RuntimeError("brief capture failed; the email stays in the inbox")
    if action in ("delete", "read"):  # read is the ack_then_trash click: same trash, no training row
        if not _effect(conn, row, "done", "DELETE" if action == "delete" else "READ", _chg(have, _trashed(have)),
                       lambda: _trash(gmail, mid), undo="expires", **fx):
            return {"state": row["state"], "detail": "already handled"}
        if action == "delete":
            log(paths, row, "DELETE", None)
        return {"state": "done", "detail": "trashed" if action == "delete" else "read, trashed"}

    if action == "unsubscribed":  # he finished an unconfirmed unsubscribe in a browser
        if not _effect(conn, row, "done", "UNSUBSCRIBE", _chg(have, _trashed(have)),
                       lambda: "TRASH" in have or _trash(gmail, mid), undo="expires", **fx):
            return {"state": row["state"], "detail": "already handled"}
        _mark_unsubscribed(paths, (row["domain"] or "").rsplit("@", 1)[-1].lower())
        return {"state": "done", "detail": "unsubscribed and trashed"}

    # unsubscribe
    url, domain = row["unsub_url"], (row["domain"] or "").rsplit("@", 1)[-1].lower()
    if not unsub_safe(url, domain):
        return {"state": row["state"], "detail": "unsafe"}
    try:
        if row["unsub_one_click"]:
            ok = http("POST", url, {"List-Unsubscribe": "One-Click"}) == 200
        else:
            http("GET", url)
            ok = False  # a GET is an attempt, never a confirmation
    except Exception:
        ok = False
    if not ok:
        _set_state(conn, iid, "unconfirmed")
        return {"state": "unconfirmed", "detail": f"finish in a browser: {url}"}  # `unsubscribed` captures later
    if not _capture_brief(conn, row, gmail):  # the sender took the unsubscribe: record it, trash later
        _mark_unsubscribed(paths, domain)
        log(paths, row, "UNSUBSCRIBE", None)
        conn.execute("UPDATE gmail_item SET reason=? WHERE id=?", (UNSUB_NO_CAPTURE, iid))  # committed below
        _set_state(conn, iid, "unconfirmed")  # `unsubscribed` (or a repeat unsubscribe) captures and trashes
        return {"state": "unconfirmed", "detail": UNSUB_NO_CAPTURE}
    if not _effect(conn, row, "done", "UNSUBSCRIBE", _chg(have, _trashed(have)), lambda: _trash(gmail, mid),
                   undo="expires", **fx):
        return {"state": row["state"], "detail": "already handled"}
    _mark_unsubscribed(paths, domain)
    log(paths, row, "UNSUBSCRIBE", None)
    return {"state": "done", "detail": "unsubscribed"}


# ---- Brief sender choice (brief_sender); mirrors the per-row unsubscribe above, keyed by domain ----

def _upsert_sender(conn, domain, choice, state) -> None:
    conn.execute(
        "INSERT INTO brief_sender (domain, choice, unsub_state, updated_at) VALUES (?,?,?,?) "
        "ON CONFLICT(domain) DO UPDATE SET choice=excluded.choice, unsub_state=excluded.unsub_state, "
        "updated_at=excluded.updated_at", (domain, choice, state, _now()))
    conn.commit()


def _sender_state(conn, domain, detail) -> dict:
    r = conn.execute("SELECT choice, unsub_state FROM brief_sender WHERE domain=?", (domain,)).fetchone()
    return {"choice": r["choice"] if r else "read", "unsub_state": r["unsub_state"] if r else None, "detail": detail}


def unsubscribe_sender(conn, domain, http=None, paths=None) -> dict:
    domain = (domain or "").rsplit("@", 1)[-1].lower()
    http, paths = http or _default_http, paths or default_paths()
    row = conn.execute(
        "SELECT unsub_url, unsub_one_click FROM gmail_item WHERE domain=? AND unsub_url IS NOT NULL "
        "AND unsub_url<>'' ORDER BY received_at DESC, id DESC LIMIT 1", (domain,)).fetchone()
    if row is None:  # still his instruction: stop the entries, nothing to send
        _upsert_sender(conn, domain, "unsub", "unconfirmed")
        return {"choice": "unsub", "unsub_state": "unconfirmed", "detail": "no unsubscribe link"}
    url = row["unsub_url"]
    if not unsub_safe(url, domain):
        return _sender_state(conn, domain, "unsafe")
    ok = False
    if row["unsub_one_click"]:  # POST only; a GET is never sent
        try:
            ok = http("POST", url, {"List-Unsubscribe": "One-Click"}) == 200
        except Exception:
            ok = False
    if ok:
        _upsert_sender(conn, domain, "unsub", "done")
        _mark_unsubscribed(paths, domain)
        return {"choice": "unsub", "unsub_state": "done", "detail": "unsubscribed"}
    _upsert_sender(conn, domain, "unsub", "unconfirmed")
    return {"choice": "unsub", "unsub_state": "unconfirmed", "detail": f"finish in a browser: {url}", "url": url}


def sender_done(conn, domain, paths=None) -> dict:
    domain = (domain or "").rsplit("@", 1)[-1].lower()
    cur = conn.execute("UPDATE brief_sender SET unsub_state='done', updated_at=? WHERE domain=? "
                       "AND choice='unsub' AND unsub_state='unconfirmed'", (_now(), domain))
    conn.commit()
    if cur.rowcount:
        _mark_unsubscribed(paths or default_paths(), domain)
    return _sender_state(conn, domain, "done" if cur.rowcount else "unchanged")


def sender_read(conn, domain) -> dict:
    domain = (domain or "").rsplit("@", 1)[-1].lower()
    _upsert_sender(conn, domain, "read", None)
    return {"choice": "read", "unsub_state": None, "detail": "read"}
