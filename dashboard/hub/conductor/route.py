"""Per-item routing for the conductor, in the order of spec piece 4.

tick() ingests the scanned items, then walks every queued or uncertain row once:
owner rule -> prompt an idle owner / leave a working one / hold a focused, blocked
or unknown one -> else open a tab. Never types into a pane that is focused, blocked,
unknown or not claude; re-reads the pane in the same tick right before each prompt.
No subprocess here: `herdr` (the conductor.herdr module or a fake) and `notify`
(callable with notify.db.post's keywords) are injected.

Rows: queued (no pane) = route it; queued + pane_id = a tab we opened, waiting to
be prompted; uncertain = a prompt or create that may or may not have landed.
`tries` counts prompts sent (and timed-out creates); a second unconfirmed try parks.
"""
from __future__ import annotations

import json
import logging
import re
import secrets
from datetime import datetime, timezone
from pathlib import Path

from . import budget, owners, store

log = logging.getLogger("conductor")

CTX_DIR = Path("/tmp")  # noqa: S108  # reads the statusline's ctx files, which live in /tmp; overridable in config
CTX_LIMIT = 260000
HANDOFF_WAIT_S = 900  # a full tab asked to hand off that is idle after this gets the click itself
FULL = "its tab is full and is handing off"
ASK = ("Workbench: he clicked on {slug}. This tab is past its context limit, so run /handoff now and do no other work. "
       "His click reaches the next tab by itself: do not look it up or act on it. If this tab holds marks, name them in the handoff.")
CLOSE_AFTER_S = 120  # his 2026-11-16: 10 min left finished tabs cluttering his terminals
OPEN_DEADLINE_S = 600  # a tab still starting after this is closed and its item parked (F8)
DAY_S = 86400
MAX_TRIES = 2
LOGIN_BLOCK = re.compile(
    r"please run /login|not logged in|invalid api key|select login method|paste code here|"
    r"oauth token has expired|please log in", re.I)
LOGIN_EXPIRY = re.compile(r"login expires in", re.I)


def _post(**kw):
    try:
        from notify import db
        db.post(**kw)
    except Exception:  # ponytail: a failed notification never stops routing
        pass


LOGIN_KEYS = ("conductor:login", "conductor:login-expiry")


def login_renewed(conn, expires_ms, clear):
    """A later login expiry than last seen means a sign-in happened: drop both login notifications,
    turn new tabs back on and let the next expiry warning notify at once (mark 022427 #2)."""
    if not expires_ms:
        return False
    seen = float(store.get_setting(conn, "login_expires_ms", 0) or 0)
    store.set_setting(conn, "login_expires_ms", expires_ms)
    if not seen or expires_ms <= seen:
        return False
    for k in LOGIN_KEYS:
        clear(key=k)
    store.set_setting(conn, "login_expiry_notified", 0)
    store.set_setting(conn, "login_renewed_at", store._now())
    store.set_setting(conn, "new_tabs", 1)
    return True


def park_to_planner(key, kind, reason):
    """Real park target, passed in by the loop (tests never pass it)."""
    import tasks
    tasks.add(f"Conductor Parked: {key}", section="loose ends",
              description=f"Kind: {kind}\nReason: {reason}", source="conductor")


def _newest(vault):
    def check(decision_id):
        from . import sources
        c = sources._ro(Path(vault) / "data" / "workbench.db")
        if c is None:
            return True
        try:
            return sources.still_newest(c, decision_id)
        finally:
            c.close()
    return check


def _first_line(text):
    return ((text or "").strip().splitlines() or [""])[0][:60]


def _epoch(ts):
    try:
        return datetime.strptime(ts, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()
    except (TypeError, ValueError):
        return float("inf")  # unreadable: never counts as late


def _ctx_tokens(ctx_dir, pane):
    sid = (pane.get("agent_session") or {}).get("value")
    try:
        return int(json.loads((Path(ctx_dir) / f"claude-ctx-{sid}.json").read_text())["total_input_tokens"])
    except (OSError, ValueError, KeyError, TypeError):
        return None


def holds_open_file(pane_id, vault=None, proc="/proc"):
    """True when the claude process in this pane is named by a .pending/ file, or by a resumed
    .handoff/ file, so its work is not finished even though herdr shows it idle (F7)."""
    pid = owners.pid_of_pane(pane_id, proc)
    return bool(pid) and any(d == ".pending" or "status: resumed" in text
                             for d, _, text in owners.owner_files(vault or owners._VAULT, pid))


def _pending_for(vault):
    def find(slug):
        marked = owners.build_pending(slug, vault)
        if marked:
            return marked
        for f in sorted((Path(vault) / ".pending").glob("*.md")):
            try:
                m = owners.SLUG_RE.search(f.read_text(errors="ignore"))
            except OSError:
                continue
            if m and m.group(1).strip("\"'`* ") == slug:
                return f.name
        return None
    return find


def _file_in(prompt):
    """The .handoff/ or .pending/ file an opening prompt starts from, or None."""
    m = re.match(r"(?:Resume from|Continue) `?(\.(?:handoff|pending)/[^`\n]+?\.md)", prompt or "")
    return m and m.group(1)


class _Tick:
    def __init__(self, conn, herdr, panes, quota, now, notify, resolve, newest, pending_for,
                 find_token, ctx_dir, vault, park_to=None, next_handoff=None):
        self.park_to = park_to
        self.conn, self.herdr, self.panes, self.quota, self.now = conn, herdr, list(panes), quota, now
        self.notify, self.newest, self.ctx_dir, self.vault = notify, newest, Path(ctx_dir), str(vault)
        self.resolve = resolve or (lambda slug, panes: owners.resolve(slug, panes, vault=vault))
        self.pending_for, self.find_token = pending_for, find_token
        self.next_handoff = next_handoff or (lambda slug: owners.next_handoff(slug, vault))
        self.events, self.busy = [], set()

    # -- small helpers
    def row(self, key):
        return self.conn.execute("SELECT * FROM items WHERE key=?", (key,)).fetchone()

    def pane(self, pid):
        return next((p for p in self.panes if p.get("pane_id") == pid), None)

    def ev(self, r, event, **kw):
        self.events.append({"key": r["key"], "event": event, **kw})

    def wait(self, r, reason, notify=False, state=None):
        """Set the reason the /conductor page shows. `notify` only marks it a hold in the events: item
        holds and parks never reach the bell (mark 022427 #1, "dont put conductor items in here")."""
        state = state or self.row(r["key"])["state"]
        if self.row(r["key"])["reason"] == reason and self.row(r["key"])["state"] == state:
            return
        store.set_state(self.conn, r["key"], state, reason=reason)
        self.ev(r, "park" if state == "parked" else "hold" if notify else "wait", reason=reason)

    def park(self, r, reason):
        self.conn.execute("DELETE FROM slots WHERE item_key=? AND pane_id IS NULL", (r["key"],))
        self.wait(r, reason, notify=True, state="parked")
        if self.park_to:  # spec piece 4.6: a park lands on his planner under the same key
            try:
                self.park_to(r["key"], r["kind"], reason)
            except Exception:  # ponytail: a planner write failure never stops routing
                pass

    def delivered(self, r, pane_id):
        self.conn.execute("DELETE FROM settings WHERE key=?", (f"seen:{r['key']}",))
        if store.claim_delivered(self.conn, r["key"]):
            store.set_state(self.conn, r["key"], "delivered", pane_id=pane_id, reason=None)
            self.ev(r, "delivered", pane=pane_id)

    def over(self, p):
        sid = (p.get("agent_session") or {}).get("value")
        try:
            d = json.loads((self.ctx_dir / f"claude-ctx-{sid}.json").read_text())
            return int(d["total_input_tokens"]) >= CTX_LIMIT
        except (OSError, ValueError, KeyError, TypeError):
            return False  # missing counts as under

    def title(self, p):
        return p.get("terminal_title_stripped") or p.get("pane_id")

    def folder_tab(self, item):
        """The oldest tab this conductor opened for an earlier item of this marks folder that herdr still
        lists. Its /marks run claims every free mark when it starts and re-lists before each turn ends,
        so a mark drawn while it starts or works is its own, not a new tab (2026-11-22: seven marks
        drawn over 90 s, each before the first tab had claimed, gave four items and four tabs)."""
        # wb: keys carry a decision id, not the slug, so only wb-answers: slots match a wb item by prefix
        pre = f"mark:{item.slug}:" if item.source == "mark" else f"wb-answers:{item.slug}:"
        for (pid,) in self.conn.execute("SELECT pane_id FROM slots WHERE pane_id IS NOT NULL "
                                        "AND substr(item_key, 1, ?) = ? ORDER BY since", (len(pre), pre)):
            if p := self.pane(pid):
                return p
        return None

    # -- one prompt into one pane
    def ready(self, r, pane_id):
        """True when this pane can be typed into right now; otherwise the row carries the reason."""
        if pane_id in self.busy:
            return self.wait(r, "waits for its turn")
        fresh = self.herdr.pane(pane_id)  # same-tick re-read right before the call
        if not fresh or fresh.get("agent") != "claude":
            return self.wait(r, "tab is not ready")
        st = fresh.get("agent_status")
        if st in ("blocked", "unknown"):
            return self.wait(r, f"tab {self.title(fresh)} is {st}", notify=True)
        if fresh.get("focused") and not self.herdr.box_empty(pane_id):
            return self.wait(r, f"tab {self.title(fresh)} has text in its box", notify=True)
        if st not in ("idle", "done"):
            return self.wait(r, "tab is working")
        self.busy.add(pane_id)
        return True

    def asked(self, p):
        """When this pane's session was asked to hand off, or None."""
        at = store.get_setting(self.conn, f"handoff_asked:{(p.get('agent_session') or {}).get('value')}")
        return float(at) if at else None

    def ask_handoff(self, r, p, slug):
        """Ask a full tab, once per session, to hand its job off. The click is not in the prompt and stays
        queued: the next tab gets it by the normal route. The setting is written first, so a restart
        between the two costs a wait, never a second ask."""
        if self.row(r["key"])["state"] != "queued" or not self.ready(r, p["pane_id"]):
            return
        key = f"handoff_asked:{p['agent_session']['value']}"
        store.set_setting(self.conn, key, self.now)
        if self.herdr.prompt(p["pane_id"], ASK.format(slug=slug)) == "rejected":
            self.conn.execute("DELETE FROM settings WHERE key=?", (key,))
            self.conn.commit()
            return self.wait(r, "tab rejected the prompt")
        self.wait(r, FULL)

    def send(self, r, pane_id, text):
        cur = self.row(r["key"])
        if cur["state"] not in ("queued", "uncertain"):  # the hook claimed it, or it was cancelled
            return
        if not self.ready(r, pane_id):
            return
        # F11: how often the prompt's first line already shows, so an identical earlier prompt on
        # screen never counts as this one landing. ponytail: an old copy scrolled off while the pane
        # sat idle reads as not landed and costs one retry, never a silent double.
        store.set_setting(self.conn, f"seen:{r['key']}",
                          (self.herdr.read(pane_id) or "").count(_first_line(text)) if _first_line(text) else 0)
        store.set_state(self.conn, r["key"], "sending", tries=cur["tries"] + 1, pane_id=pane_id,
                        prompt=text, reason=None)
        out = self.herdr.prompt(pane_id, text)
        if out == "ok":
            self.delivered(r, pane_id)
        elif out in ("stalled", "timeout"):
            # stalled: herdr typed it but no turn started, so the text sits in the input box and a screen
            # match would be a false delivery; only a working pane settles it
            store.set_state(self.conn, r["key"], "uncertain",
                            reason="prompt typed, not submitted" if out == "stalled" else "prompt not confirmed")
            self.ev(r, "prompt", pane=pane_id, result=out)
        elif cur["tries"] + 1 >= MAX_TRIES:  # F12: a rejection counts as a try
            self.park(self.row(r["key"]), "tab rejected the prompt twice")
        else:
            # a tab we opened keeps its pane; an owner's pane is re-resolved next tick (F12)
            mine = self.conn.execute("SELECT 1 FROM slots WHERE pane_id=? AND item_key=?",
                                     (pane_id, r["key"])).fetchone()
            store.set_state(self.conn, r["key"], "queued", tries=cur["tries"] + 1,
                            pane_id=pane_id if mine else None, reason="tab rejected the prompt")

    # -- a tab we opened, waiting for its first prompt
    def opening(self, r, pane_id, new=False):
        if not new and self.pane(pane_id) is None:
            return self.park(r, "tab closed before delivery")
        fresh = self.herdr.pane(pane_id)
        if not fresh or fresh.get("agent") != "claude" or fresh.get("agent_status") not in ("idle", "done"):
            # F8: a tab whose claude never came up is closed after 10 min. Only then: a claude tab that is
            # working or focused may be his. Timed from the row's last change, which a repeated wait leaves
            # alone; chain legs 2+ have no slot row of their own.
            if (not fresh or fresh.get("agent") != "claude") and self.now - _epoch(r["updated"]) >= OPEN_DEADLINE_S:
                tab = (fresh or self.pane(pane_id) or {}).get("tab_id") or pane_id
                if self.herdr.tab_close(tab):
                    self.conn.execute("DELETE FROM slots WHERE pane_id=? OR tab_id=?", (pane_id, tab))
                    self.conn.commit()
                return self.park(r, "tab did not start in 10 min")
            return self.wait(r, "tab is starting")
        if r["tries"] == 0:
            screen = self.herdr.read(pane_id) or ""
            if LOGIN_BLOCK.search(screen):
                if (store.get_setting(self.conn, "login_renewed_at") or "") > r["updated"]:
                    # he signed in after this tab came up: its screen is old, so it says nothing about the
                    # login now. Close it and let the item open a fresh tab; one he is looking at stays.
                    tab = fresh.get("tab_id") or pane_id
                    if not fresh.get("focused") and self.herdr.tab_close(tab):
                        self.conn.execute("DELETE FROM slots WHERE pane_id=? OR tab_id=?", (pane_id, tab))
                        store.set_state(self.conn, r["key"], "queued", pane_id=None, attempt_token=None,
                                        reason="signed in again, opening a new tab")
                    return
                # F10: only new tabs stop; clicks still reach the tabs that are already logged in
                was_on = store.get_setting(self.conn, "new_tabs", "1") == "1"
                store.set_setting(self.conn, "new_tabs", 0)
                self.wait(r, "login needed on a new tab", notify=True)
                if was_on:
                    self.notify(source="conductor", title="Conductor: login needed",
                                body="A new tab showed a login prompt; new tabs are off. Log in, then switch "
                                     "the conductor off and on from its page.",
                                key="conductor:login", push=True, url="/conductor/reauth")
                return
            if LOGIN_EXPIRY.search(screen):
                last = float(store.get_setting(self.conn, "login_expiry_notified", 0) or 0)
                if self.now - last >= DAY_S:
                    store.set_setting(self.conn, "login_expiry_notified", self.now)
                    self.notify(source="conductor", title="Login expires soon",
                                body="A new tab shows a login expiry warning. Click to sign in again.",
                                key="conductor:login-expiry", url="/conductor/reauth")
        self.send(r, pane_id, r["prompt"])

    # -- an unconfirmed prompt: pane state and read decide, only untouched is retried
    def uncertain(self, r):
        p = self.pane(r["pane_id"])
        if p is None:
            return self.park(r, "tab closed before delivery")
        if p.get("agent_status") == "working":
            return self.delivered(r, r["pane_id"])
        first = "" if r["reason"] == "prompt typed, not submitted" else _first_line(r["prompt"])
        seen = int(float(store.get_setting(self.conn, f"seen:{r['key']}", 0) or 0))
        if first and (self.herdr.read(r["pane_id"]) or "").count(first) > seen:
            return self.delivered(r, r["pane_id"])
        if r["tries"] >= MAX_TRIES:
            return self.park(r, "prompt not accepted after one retry")
        self.send(r, r["pane_id"], r["prompt"])

    # -- a new tab for an item
    def open(self, r, item, kind):
        token = r["attempt_token"]
        if token:
            pid = self.find_token(token)
            if pid:  # a timed-out create that did land: adopt, never create twice
                p = self.pane(pid) or {}
                self.conn.execute("UPDATE slots SET tab_id=?, pane_id=? WHERE tab_id=?",
                                  (p.get("tab_id") or pid, pid, f"pending:{token}"))
                self.conn.commit()
                store.set_state(self.conn, r["key"], "queued", pane_id=pid, reason="tab is starting")
                return self.opening(self.row(r["key"]), pid, new=True)
            if r["state"] == "uncertain" and r["tries"] >= MAX_TRIES:
                return self.park(r, "tab did not open after one retry")
        chain = item.slug if item.source == "chain" else None
        ok, why = budget.may_open(self.conn, self.panes, self.quota, kind, chain=chain)
        if not ok:
            return self.wait(r, why)
        # stored before the tab exists, and kept by a retry: another item for the same file must see it (starting())
        text = r["prompt"] if token else self.text(item)
        token = token or secrets.token_hex(8)
        store.set_state(self.conn, r["key"], "sending", attempt_token=token, reason=None, prompt=text)
        # a chain keeps one slot for its life: later legs reuse it, the slot moves on the claim
        if not (chain and self.conn.execute("SELECT 1 FROM slots WHERE chain=?", (chain,)).fetchone()):
            self.conn.execute("INSERT OR IGNORE INTO slots (tab_id, pane_id, item_key, chain, opened_by_conductor, since) "
                              "VALUES (?, NULL, ?, ?, 1, ?)", (f"pending:{token}", r["key"], chain, str(self.now)))
            self.conn.commit()
        # a burn job runs inside its own worktree (item.file); every other item opens at the vault
        cwd = item.file if item.source == "burn" else self.vault
        env = {"CONDUCTOR_ITEM": token}
        # Code Mode for unattended work: a burn job, or a `relay.py start --code` chain's legs
        if item.source == "burn" or (chain and self.code_chain(chain)):
            env["HERDR_TAB"] = "codemode"
        res = self.herdr.tab_create(cwd, env)
        pid = ((res or {}).get("root_pane") or {}).get("pane_id")
        if not pid:
            store.set_state(self.conn, r["key"], "uncertain", tries=r["tries"] + 1, reason="tab create not confirmed")
            return self.ev(r, "wait", reason="tab create not confirmed")
        tab = ((res.get("tab") or {}).get("tab_id")) or (res["root_pane"].get("tab_id")) or pid
        self.conn.execute("UPDATE slots SET tab_id=?, pane_id=? WHERE tab_id=?", (tab, pid, f"pending:{token}"))
        self.conn.commit()
        self.panes.append({"pane_id": pid, "tab_id": tab})  # later items this tick see the new slot
        if kind != "click" and self.quota.get("state") == "stale":
            budget.note_stale_open(self.conn, pid)
        store.set_state(self.conn, r["key"], "queued", pane_id=pid, reason="tab is starting")
        self.ev(r, "open", pane=pid)
        self.opening(self.row(r["key"]), pid, new=True)

    def code_chain(self, chain):
        row = self.conn.execute("SELECT tracker_path FROM chains WHERE name=?", (chain,)).fetchone()
        try:
            return bool(row and json.loads(Path(row[0]).read_text()).get("code"))
        except (OSError, ValueError):
            return False

    def text(self, item):
        if item.kind in ("handoff", "chain", "burn"):
            return item.prompt
        if item.source == "wb":
            state, name = self.next_handoff(item.slug)
            if state:  # one line: a question mark on any other line stops the hook that arms the handoff claim
                return f"Resume from `.handoff/{name}`. Then take his Workbench click: {' '.join(item.prompt.split())}"
        f = self.pending_for(item.slug)
        return f"Continue .pending/{f}\n{item.prompt}" if f else item.prompt

    def starting(self, r, file):
        """True when another item's new tab is on its way to this same file, or got there under 10 min ago."""
        return any(o["state"] != "delivered" or self.now - _epoch(o["updated"]) < OPEN_DEADLINE_S
                   for o in self.conn.execute(
                       "SELECT prompt, state, updated FROM items WHERE key!=? AND attempt_token IS NOT NULL "
                       "AND state IN ('queued','sending','uncertain','delivered')", (r["key"],))
                   if _file_in(o["prompt"]) == file)

    # -- piece 4, steps 1-5
    def route(self, r, item):
        if item.source == "chain":  # no owner to prompt: a chain leg is always a new tab
            return self.open(r, item, "chain")
        if item.source == "burn":  # a burn job is always its own new tab, quota rules apply (kind is not a click)
            return self.open(r, item, "burn")
        if item.key.startswith("wb:") and not self.newest(item.key[3:]):
            return self.wait(r, "superseded by a newer decision", state="done")
        kind = "click" if item.source in ("wb", "mark") else item.kind
        note = item.source == "close"  # corrects one tab's report: never a new tab, however full it is
        if item.owner_pid:  # a mark sent back while the tab working it lives: that tab is the owner
            x = self.pane(owners.pane_of(item.owner_pid))
            how = "owner" if x and x.get("agent") == "claude" else "none"
            if how == "none" and note:  # only the tab showing the stale line needs it
                return self.wait(r, "the tab showing the old line is gone", state="done")
        else:
            how, x = self.resolve(item.slug, self.panes)
            moving = self.next_handoff(item.slug)[0] if how == "none" and item.source == "wb" else None
            if moving == "moving":
                return self.wait(r, "the job is moving to its next tab")
            # a job with a handoff to resume has left the tab once opened for it
            if how == "none" and not moving and item.source in ("mark", "wb") and (tab := self.folder_tab(item)):
                if tab.get("agent") != "claude":
                    return self.wait(r, "a tab for this folder is starting")
                how, x = "owner", tab
        if how == "ambiguous":
            return self.wait(r, f"owner is ambiguous: {x}", notify=True)
        if how == "owner":
            assert isinstance(x, dict)  # every path that answers "owner" holds a herdr pane dict
            st = x.get("agent_status")
            # each hold names the check that failed, so a stuck click on /conductor says why (2026-11-23)
            if st not in ("idle", "done", "working"):
                return self.wait(r, f"owner tab {self.title(x)} is {st or 'unreadable'}", notify=True)
            if st == "working":
                return self.wait(r, FULL if self.over(x) and self.asked(x) else "owner is working")
            # a focused owner is held only while something is typed in its box; an empty box is delivered to
            if x.get("focused") and not self.herdr.box_empty(x["pane_id"]):
                return self.wait(r, f"owner tab {self.title(x)} has text in its box", notify=True)
            full = self.over(x)
            if full and item.source in ("wb", "mark"):  # never a second tab beside a live one (2026-12-24)
                at = self.asked(x)
                if at is None:
                    return self.ask_handoff(r, x, item.slug)
                if self.now - at < HANDOFF_WAIT_S:
                    return self.wait(r, FULL)
                full = False  # the limit is about cost: the tab can still do the work, or hand off with the click
            if note or not full:
                stop = int(store.get_setting(self.conn, "quota_stop", 80))
                if kind != "click" and (self.quota["state"] in ("expired", "missing") or (self.quota["pct"] or 0) > stop):
                    return self.wait(r, f"quota past {stop}%")
                return self.send(r, x["pane_id"], item.prompt)
        if item.source in ("wb", "mark", "handoff") and not r["attempt_token"]:
            file = _file_in(self.text(item))
            if file and self.starting(r, file):
                return self.wait(r, "another tab is starting on this job")
        self.open(r, item, kind)


def tick(conn, herdr, items, panes, quota, now, *, notify=None, resolve=None, newest=None,
         pending_for=None, find_token=None, ctx_dir=CTX_DIR, vault=None, park_to=None,
         next_handoff=None):
    """One routing pass. Returns the events it produced (dicts with key, event, ...)."""
    if panes is None or store.get_setting(conn, "enabled", "1") != "1":
        return []
    vault = vault or owners._VAULT
    store.ingest(conn, items)
    t = _Tick(conn, herdr, panes, quota, now, notify or _post, resolve, newest or _newest(vault),
              pending_for or _pending_for(vault), find_token or owners.find_by_token, ctx_dir, vault, park_to,
              next_handoff)
    by_key = {i.key: i for i in items}
    # a queued row its source no longer lists (resumed elsewhere, superseded) is dropped, not left queued
    # forever: with no pane nothing is in flight. If the source lists it again it is simply re-inserted
    for r in conn.execute("SELECT key FROM items WHERE state='queued' AND pane_id IS NULL").fetchall():
        if r["key"] not in by_key:
            conn.execute("DELETE FROM items WHERE key=?", (r["key"],))
    conn.commit()
    for r in conn.execute("SELECT * FROM items WHERE state IN ('queued','uncertain') ORDER BY id").fetchall():
        try:  # one bad item must not stall every other item's routing (F13)
            if r["pane_id"]:
                (t.uncertain if r["state"] == "uncertain" else lambda r: t.opening(r, r["pane_id"]))(r)
            elif r["key"] in by_key:
                if r["state"] == "uncertain":
                    i = by_key[r["key"]]
                    t.open(r, i, "click" if i.source in ("wb", "mark") else i.kind)
                else:
                    t.route(r, by_key[r["key"]])
            elif r["state"] == "uncertain":  # F5: an unconfirmed create its source dropped frees its slot
                landed = r["attempt_token"] and t.find_token(r["attempt_token"])
                lp = herdr.pane(landed) if landed else None
                if r["attempt_token"] and not landed and now - _epoch(r["updated"]) < OPEN_DEADLINE_S:
                    continue  # the tab may still be starting claude: its slot keeps tracking it
                if landed and lp is None:
                    continue  # herdr did not answer for a tab that exists: retry, the slot still tracks it
                if lp and not lp.get("focused") and not herdr.tab_close(lp.get("tab_id") or landed):
                    continue  # close failed: retry next tick, the slot still tracks it
                t.park(r, "source no longer lists it")
        except Exception as e:
            log.exception("conductor: routing %s failed", r["key"])
            try:
                t.wait(r, f"routing error: {e}", notify=True)
            except Exception:
                log.exception("conductor: could not record the error for %s", r["key"])
    try:
        advance_chains(conn, herdr, panes, now)
    except Exception:
        log.exception("conductor: advance_chains failed")
    return t.events


def _tracker(conn, name):
    row = conn.execute("SELECT tracker_path FROM chains WHERE name=?", (name,)).fetchone()
    try:
        return json.loads(Path(row[0]).read_text()) if row else None
    except (OSError, ValueError):
        return None


def advance_chains(conn, herdr, panes, now):
    """Chain follow-through, after the new leg's tab got its prompt. Once the tracker shows the new
    leg claimed (a pid, working) and the previous leg handed off, close the previous leg's tab, only
    while that tab still holds its terminal, and move the chain's single slot to the new tab.
    An ended chain frees its slot. Returns the tab ids closed."""
    closed = []
    for (name,) in conn.execute("SELECT name FROM chains WHERE state='active'").fetchall():
        t = _tracker(conn, name)
        if t is not None and t.get("status") != "running":
            conn.execute("DELETE FROM slots WHERE chain=?", (name,))
            conn.execute("UPDATE chains SET state=? WHERE name=?", (t.get("status") or "ended", name))
            conn.commit()
    for r in conn.execute("SELECT * FROM items WHERE source='chain' AND state='delivered'").fetchall():
        _, name, *run, seq = r["key"].split(":")  # rows written before 2026-12-22 carry no run
        t = _tracker(conn, name)
        if t and run and run[0] != t.get("run"):  # an earlier chain of the same name: these legs are not its legs
            store.set_state(conn, r["key"], "done", reason=None)
            continue
        legs = {lg["seq"]: lg for lg in (t or {}).get("legs", [])}
        leg, prev = legs.get(int(seq)), legs.get(int(seq) - 1) or {}
        if not t or not leg or not leg.get("pid") or leg.get("state") not in ("working", "handed", "done"):
            continue  # not claimed yet: the old tab stays (a short leg may claim and end the chain in one tick)
        if prev.get("state") not in ("handed", "done"):
            continue  # relay's own rule: close only a leg that has handed off
        tab = prev.get("tab")
        if tab and tab.get("tab_id") != (leg.get("tab") or {}).get("tab_id"):
            p = herdr.pane(tab["pane_id"]) or {}
            # /clear keeps the terminal but starts a new conversation: that tab is his again (relay.py records it)
            shows = (p.get("agent_session") or {}).get("value")
            reused = tab.get("session") and shows and shows != tab["session"]
            if not reused and p.get("terminal_id") == tab.get("terminal_id") and p.get("tab_id") == tab["tab_id"]:
                if p.get("focused"):
                    continue  # F6: he is looking at the old leg; retry next tick
                if herdr.tab_close(tab["tab_id"]):
                    closed.append(tab["tab_id"])
        if t.get("status") != "running":  # the chain ended: its slot is already freed above
            store.set_state(conn, r["key"], "done", reason=None)
            continue
        new = leg.get("tab") or {}
        new_pane = r["pane_id"]
        new_tab = new.get("tab_id") or next((p.get("tab_id") for p in panes or [] if p.get("pane_id") == new_pane), new_pane)
        conn.execute("DELETE FROM slots WHERE chain=?", (name,))
        conn.execute("INSERT OR REPLACE INTO slots (tab_id, pane_id, item_key, chain, opened_by_conductor, since) "
                     "VALUES (?,?,?,?,1,?)", (new_tab, new_pane, r["key"], name, str(now)))
        conn.execute("UPDATE chains SET slot_tab_id=? WHERE name=?", (new_tab, name))
        conn.commit()
        store.set_state(conn, r["key"], "done", reason=None)
    return closed


def _finished(conn, slot, pane):
    st = pane.get("agent_status")
    if st == "idle":
        return conn.execute("SELECT 1 FROM items WHERE key=? AND state IN ('delivered','done')",
                            (slot["item_key"],)).fetchone() is not None
    return st == "done"


def close_finished(conn, herdr, panes, now, *, ctx_dir=CTX_DIR, holds=None):
    """Close conductor-opened tabs whose pane has been finished for CLOSE_AFTER_S (2 min), after a fresh re-read
    (same session, still finished, not focused). Finished is `done`, or `idle` once the slot's item
    was delivered: herdr turns `done` into `idle` when he views the tab, and that tab must still
    free its slot. A fresh tab is idle before its prompt lands, hence the delivered test.
    Not closed while its session still names an open pending or resumed handoff file, and the
    wait restarts whenever the session's context grew (a short turn between ticks) (F7).
    Returns the tab ids closed."""
    holds = holds or holds_open_file
    closed = []
    for s in conn.execute("SELECT * FROM slots WHERE opened_by_conductor=1 AND chain IS NULL "
                          "AND pane_id IS NOT NULL").fetchall():
        p = next((p for p in panes or [] if p.get("pane_id") == s["pane_id"]), None)
        mark = f"done_since:{s['pane_id']}"
        if p is None or not _finished(conn, s, p):
            conn.execute("DELETE FROM settings WHERE key=?", (mark,))
            conn.commit()
            continue
        sess = (p.get("agent_session") or {}).get("value")
        if s["session"] is None and sess:
            conn.execute("UPDATE slots SET session=? WHERE tab_id=?", (sess, s["tab_id"]))
            conn.commit()
        seen = str(store.get_setting(conn, mark) or "")
        since, _, was = seen.partition("|")
        tok = _ctx_tokens(ctx_dir, p)
        if not since or was != str(tok):
            store.set_setting(conn, mark, f"{now}|{tok}")
            continue
        if now - float(since) < CLOSE_AFTER_S or holds(s["pane_id"]):
            continue
        fresh = herdr.pane(s["pane_id"])
        fsess = ((fresh or {}).get("agent_session") or {}).get("value")
        if (not fresh or fresh.get("focused") or not _finished(conn, s, fresh)
                or (s["session"] and fsess != s["session"])):
            continue
        if herdr.tab_close(s["tab_id"]):
            conn.execute("DELETE FROM slots WHERE tab_id=?", (s["tab_id"],))
            conn.execute("DELETE FROM settings WHERE key=?", (mark,))
            conn.execute("UPDATE items SET state='done', updated=updated WHERE pane_id=? AND state='delivered'",
                         (s["pane_id"],))
            conn.commit()
            closed.append(s["tab_id"])
    return closed


def reconcile_on_start(conn, herdr):
    """After a restart: `sending` rows may or may not have landed. A pane already working means
    delivered; everything else becomes `uncertain` for the next tick to settle. Never resends."""
    panes = herdr.panes() or []
    n = 0
    for r in conn.execute("SELECT key, pane_id FROM items WHERE state='sending'").fetchall():
        p = next((p for p in panes if p.get("pane_id") == r["pane_id"]), None)
        if p and p.get("agent_status") == "working" and store.claim_delivered(conn, r["key"]):
            store.set_state(conn, r["key"], "delivered", reason=None)
        else:
            store.set_state(conn, r["key"], "uncertain", reason="restart during delivery")
        n += 1
    return n
