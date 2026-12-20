"""Read the League client's champ select and post it to the Hub's Draft feed.

Runs under Windows Python (`pythonw.exe`), stdlib only, started at logon by a
Task Scheduler entry. The client's local API (the LCU) listens on 127.0.0.1
Windows-side with a self-signed certificate and a per-launch password in the
lockfile; WSL cannot reach it, so this is the half that lives on Windows.

    pythonw.exe lcu_poller.py              # run forever (Task Scheduler)
    python.exe  lcu_poller.py --once --dry # print one envelope, post nothing

Every post is an envelope (`forge/draft_feed.py` reads it): a random
`pollerId` per start, a `seq` that only counts up, `capturedAt`, `status`
idle|draft, and in a draft the session body plus his current rune page (the
session carries no perks, probe-notes "lcu runes"). It posts on any change and
as a heartbeat every HEARTBEAT seconds, so the page can tell idle from dead.
The last-sent hash moves only after a 2xx, so a failed post retries next tick.

Once a game is up, Riot's Live Client Data API (port 2999, same self-signed
certificate, no password) lists every player's keystone and items; that goes to
/forge/api/draft/ingame every POLL_GAME seconds while no draft is live. The first
real payload is saved beside the log, because the test fixture only follows
Riot's documented shape.

Against the client it only reads, with one write: at his lock-in (and again on a
trade or an archetype change) `RuneJob` writes his build's rune page into a page
named `Forge: <Champion> <Keystone>` and tells him with a toast (spec "Rune changer").
It never picks, locks in, touches champ select or the shop, and never issues a DELETE
(`Client.send` refuses one).
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import http.client
import json
import logging
import logging.handlers
import os
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

LOCKFILE = Path(r"C:\Riot Games\League of Legends\lockfile")
HUB = "http://127.0.0.1:5002/forge/api/draft/session"
HUB_INGAME = "http://127.0.0.1:5002/forge/api/draft/ingame"
HUB_ROSTER = "http://127.0.0.1:5002/forge/api/draft/roster"
HUB_RANK = "http://127.0.0.1:5002/forge/api/me/rank"
LIVE_CLIENT = "https://127.0.0.1:2999/liveclientdata/playerlist"
# 0.5 s in champ select keeps the worst case near 1.3 s of the 2 s budget
# (spec section 1); 3 s otherwise is cheap and still catches a draft starting.
POLL_DRAFT = 0.5
POLL_IDLE = 3.0
HEARTBEAT = 5.0
POLL_GAME = 15.0
TIMEOUT = 3.0
HOME = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "forge-poller"

# Certificate checks off for the client's own loopback host only. The context is
# never used for the Hub post (plain http) or anything off this machine.
_LCU_TLS = ssl.create_default_context()
_LCU_TLS.check_hostname = False
_LCU_TLS.verify_mode = ssl.CERT_NONE

log = logging.getLogger("forge-poller")


class Client:
    """The LCU, re-read from the lockfile whenever a call fails (client restart)."""

    def __init__(self):
        self.base = self.auth = None

    def _load(self) -> bool:
        try:
            _name, _pid, port, pw, _proto = LOCKFILE.read_text().split(":")
        except (OSError, ValueError):
            self.base = None
            return False
        if not port.isdigit():                  # a port like "1@host" would move the password off-box
            self.base = None
            return False
        self.base = f"https://127.0.0.1:{port}"
        self.auth = "Basic " + base64.b64encode(f"riot:{pw}".encode()).decode()
        return True

    def _call(self, method: str, path: str, body=None, keep_error=False):
        if method == "DELETE":
            raise ValueError("the poller never deletes anything in the client")
        if self.base is None and not self._load():
            return None, None
        assert self.base is not None and self.auth is not None  # _load set both
        data = None if body is None else json.dumps(body).encode()
        headers = {"Authorization": self.auth, "Accept": "application/json"}
        if data is not None:
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, context=_LCU_TLS, timeout=TIMEOUT) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                self.base = None              # password rotated: re-read next call
            if not keep_error:
                return e.code, None
            try:
                return e.code, json.loads(e.read() or b"null")
            except (OSError, ValueError, http.client.HTTPException):
                return e.code, None
        except (OSError, ValueError, http.client.HTTPException):
            self.base = None
            return None, None

    def get(self, path: str):
        """(status, body) or (None, None) when the client is not reachable."""
        return self._call("GET", path)

    def send(self, method: str, path: str, body=None):
        """PUT or POST with a JSON body: (status, body), the error's body kept on a
        4xx or 5xx; (None, None) when no answer came (the write may still have landed)."""
        return self._call(method, path, body, keep_error=True)


def snapshot(lcu: Client) -> dict:
    """One reading: status plus, in a draft, the session and rune page."""
    code, session = lcu.get("/lol-champ-select/v1/session")
    if code != 200 or not isinstance(session, dict):
        return {"status": "idle"}
    _c, runes = lcu.get("/lol-perks/v1/currentpage")
    return {"status": "draft", "session": session, "queueId": _game(lcu).get("queue", {}).get("id"),
            "runes": runes if isinstance(runes, dict) else None}


def _game(lcu: Client) -> dict:
    """gameflow's gameData, or {}: the only place that names the queue and game id."""
    _c, flow = lcu.get("/lol-gameflow/v1/session")
    data = flow.get("gameData") if isinstance(flow, dict) else None
    return data if isinstance(data, dict) else {}


def roster_ids(flow) -> list:
    """Riot IDs (Name#TAG) of both teams from a gameflow session; [] when none carry one."""
    data = flow.get("gameData") if isinstance(flow, dict) else None
    out = []
    for team in ("teamOne", "teamTwo"):
        for p in (data or {}).get(team) or []:
            name = p.get("gameName") or p.get("riotIdGameName")
            tag = p.get("tagLine") or p.get("riotIdTagLine")
            if name and tag:
                out.append(f"{name}#{tag}")
    return out


def ingame_body(payload: list, seq: int, now: float, game_id=None, poller=None) -> dict:
    """The playerlist to what the Hub keeps. Consumables are dropped; a component
    stays in `items`, since only a finished core item can match a core."""
    players = []
    for p in payload:
        keystone = ((p.get("runes") or {}).get("keystone") or {}).get("id")
        players.append({"riotId": p.get("riotId") or p.get("summonerName"),
                        "team": p.get("team"), "champion": p.get("championName"),
                        "keystone": keystone,
                        "items": [i["itemID"] for i in p.get("items") or []
                                  if i.get("itemID") and not i.get("consumable")]})
    if game_id is None:   # the client closed mid-game: the ten players still name this game
        game_id = "live:" + "|".join(sorted(str(p["riotId"]) for p in players))
    return {"gameId": game_id, "pollerId": poller, "seq": seq, "capturedAt": now, "players": players}


def read_players():
    """The Live Client playerlist, or None when no game is running."""
    try:
        with urllib.request.urlopen(LIVE_CLIENT, context=_LCU_TLS, timeout=TIMEOUT) as r:
            body = json.loads(r.read() or b"null")
    except (OSError, ValueError, http.client.HTTPException):
        return None
    return body if isinstance(body, list) and body else None


def poll_game(lcu: Client, seq: int, now: float, read=read_players, send=None, poller=None) -> bool:
    """One in-game reading; False when no game is up, and then nothing is posted."""
    players = read()
    if players is None:
        return False
    sample = HOME / "playerlist-sample.json"
    if not sample.exists():
        sample.parent.mkdir(parents=True, exist_ok=True)
        sample.write_text(json.dumps(players, indent=1), encoding="utf-8")
    body = ingame_body(players, seq, now, _game(lcu).get("gameId"), poller)
    (send or (lambda b: post(b, HUB_INGAME)))(body)
    return True


HUB_DRAFT = "http://127.0.0.1:5002/forge/api/draft"
RUNES_JSON = Path(__file__).resolve().parent / "frontend" / "static" / "runes.json"
BUILD_WAIT = 10.0       # how long a lock-in waits for the Hub to have the build
REFETCH = 2.0           # how often a finished job looks for a trade or archetype change
NAME_MAX = 25           # the client's page-name limit, as documented (not captured)
# Stat shard rows, the same sets as build_engine.SHARD_ROWS (this file is stdlib only).
SHARD_ROWS = ({5008, 5005, 5007}, {5008, 5010, 5001}, {5011, 5013, 5001})
POWERSHELL_AUMID = r"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe"


def rune_body(page, champion, runes_json) -> dict | None:
    """The build's page as an LCU page body, or None when it is not a legal page:
    nine ids all in runes.json, keystone in the primary tree's row 0, one primary
    rune per row, a secondary of two rows from another tree, shards in their rows."""
    try:
        ks, prim, sec, sh = page["keystone"], list(page["primary"]), list(page["secondary"]), list(page["shards"])
    except (KeyError, TypeError):
        return None
    ids = [ks, *prim, *sec, *sh]
    if len(ids) != 9 or len(prim) != 3 or len(sec) != 2 or any(type(i) is not int for i in ids):
        return None
    table = runes_json.get("runes") if isinstance(runes_json, dict) else None
    if not isinstance(table, dict) or any(str(i) not in table for i in ids):
        return None
    r = lambda i: table[str(i)]  # noqa: E731
    tree = r(ks)["tree"]
    if r(ks)["row"] != 0 or not tree or len(set(ids[:6])) != 6:
        return None
    if sorted(r(i)["row"] for i in prim) != [1, 2, 3] or any(r(i)["tree"] != tree for i in prim):
        return None
    sub = r(sec[0])["tree"]
    rows = [r(i)["row"] for i in sec]
    if sub == tree or r(sec[1])["tree"] != sub or 0 in rows or rows[0] == rows[1]:
        return None
    if any(s not in SHARD_ROWS[k] for k, s in enumerate(sh)):
        return None
    return {"name": f"Forge: {champion} {r(ks)['name']}"[:NAME_MAX], "primaryStyleId": tree,
            "subStyleId": sub, "selectedPerkIds": ids, "current": True}


def toast(message: str) -> None:
    """A Windows toast with sound from a detached, hidden powershell.exe: the poller
    never waits on it, and a failure is logged and not retried. No-op off Windows."""
    if sys.platform != "win32":
        return
    text = message.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    for q in "'\u2018\u2019\u201a\u201b":     # PowerShell ends a '...' string on any of these
        text = text.replace(q, "''")
    ps = ("[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null;"
          "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null;"
          "$x = New-Object Windows.Data.Xml.Dom.XmlDocument;"
          f"$x.LoadXml('<toast><visual><binding template=\"ToastGeneric\"><text>{text}</text></binding></visual>"
          "<audio src=\"ms-winsoundevent:Notification.Default\"/></toast>');"
          f"[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{POWERSHELL_AUMID}')"
          ".Show([Windows.UI.Notifications.ToastNotification]::new($x))")
    try:
        subprocess.Popen(["powershell.exe", "-NoProfile", "-WindowStyle", "Hidden", "-EncodedCommand",  # noqa: S607  # fixed argv; tool resolved from PATH
                          base64.b64encode(ps.encode("utf-16-le")).decode()],
                         creationflags=0x08000008,   # CREATE_NO_WINDOW | DETACHED_PROCESS
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        log.exception("toast failed")


def fetch_draft():
    """The Hub's Draft payload (locked champion, build, archetype), or None."""
    try:
        with urllib.request.urlopen(HUB_DRAFT, timeout=TIMEOUT) as r:
            return json.loads(r.read() or b"null")
    except (OSError, ValueError, http.client.HTTPException):
        return None


def write_page(lcu: Client, body: dict) -> tuple[bool, str]:
    """Write `body` (spec branches 1 to 3), then settle by reading the current page back."""
    _c, pages = lcu.get("/lol-perks/v1/pages")
    pages = [p for p in pages if isinstance(p, dict)] if isinstance(pages, list) else []
    mine = next((p for p in pages if str(p.get("name", "")).startswith("Forge: ") and p.get("isEditable")), None)
    if mine:                                                    # 1: update our own page
        code, err = lcu.send("PUT", f"/lol-perks/v1/pages/{mine['id']}", body)
    else:
        _c, inv = lcu.get("/lol-perks/v1/inventory")
        owned = inv.get("ownedPageCount") if isinstance(inv, dict) else None
        if not isinstance(owned, int):              # unreadable is not "no free slot": never replace on a guess
            return False, "page inventory unreadable"
        if sum(1 for p in pages if p.get("isEditable")) < owned:
            code, err = lcu.send("POST", "/lol-perks/v1/pages", body)   # 2: a free slot
        else:                                                   # 3: replace the current page
            cur = next((p for p in pages if p.get("current") or p.get("isActive")), None)
            if not cur or not cur.get("isEditable"):
                return False, "no editable page to write"
            HOME.mkdir(parents=True, exist_ok=True)
            (HOME / "replaced-page.json").write_text(json.dumps(cur, indent=1), encoding="utf-8")
            code, err = lcu.send("PUT", f"/lol-perks/v1/pages/{cur['id']}", body)
    _c, now = lcu.get("/lol-perks/v1/currentpage")
    if isinstance(now, dict) and sorted(now.get("selectedPerkIds") or []) == sorted(body["selectedPerkIds"]):
        return True, ""
    msg = err.get("message") if isinstance(err, dict) else None
    return False, f"client answered {code}" + (f": {msg}" if msg else "") if code else "client did not answer"


class RuneJob:
    """Writes the build's rune page, one step per tick, never sleeping. States: idle (no
    locked champion), wait (locked, build not in yet, up to BUILD_WAIT), write, done,
    failed. The write key is (game, champion, archetype): written once, again on a trade
    or an archetype change. A toast says the result and is never retried."""

    def __init__(self, fetch=fetch_draft, runes_json=None, notify=toast):
        self.fetch, self.notify = fetch, notify
        self.runes = runes_json
        self.state, self.key, self.first_seen, self.t0, self.next_at, self.body = "idle", None, None, 0.0, 0.0, None

    def end(self) -> None:
        """The draft is over: a new draft is a new game key, and nothing pending carries over."""
        self.first_seen, self.state, self.body = None, "idle", None

    def _fail(self, reason: str) -> None:
        self.state = "failed"
        log.warning("runes not set: %s", reason)
        self.notify(f"Runes not set: {reason}")

    def step(self, lcu: Client, now: float) -> str:
        if self.state == "write":
            assert self.body is not None  # state "write" is only set with a body
            ok, reason = write_page(lcu, self.body)
            if ok:
                self.state = "done"
                self.notify(f"Runes set: {self.body['name']}")
            else:
                self._fail(reason)
            return self.state
        if self.state in ("done", "failed") and now < self.next_at:
            return self.state
        self.next_at = now + REFETCH
        j = self.fetch()
        j = j if isinstance(j, dict) else {}
        # only a live draft: the Hub replays the last real draft while idle (Arena, a failed post)
        cid = ((j.get("draft") or {}).get("me") or {}).get("championId") if j.get("live") else None
        if not cid:
            if self.state == "wait":
                self.state = "idle"
            return self.state
        if self.first_seen is None:
            self.first_seen = now
        game = _game(lcu).get("gameId") or self.first_seen
        adv = j.get("advice") or {}
        champ, build = adv.get("me"), j.get("build")
        if not champ or not isinstance(build, dict):
            if self.state == "idle":
                self.state, self.t0 = "wait", now
            elif self.state == "wait" and now - self.t0 >= BUILD_WAIT:
                self.key = (game, cid, "no-build")   # never equal to a later success key
                self._fail("the build was not ready")
            return self.state
        key = (game, cid, ((adv.get("archetypes") or {}).get(champ) or {}).get("id"))
        if key == self.key:
            return self.state
        self.key = key
        if build.get("runes") is None:      # a mode with no rune page (Mayhem): nothing to write
            self.state = "done"
        else:
            self.body = rune_body(build["runes"], build.get("champ") or champ, self.runes or load_runes())
            if self.body is None:
                self._fail("the build's page is not a legal rune page")
            else:
                self.state = "write"
        return self.state


def load_runes() -> dict:
    return json.loads(RUNES_JSON.read_text(encoding="utf-8"))


_DIVISIONS = {"I": 1, "II": 2, "III": 3, "IV": 4}


def ranked(lcu: Client) -> dict | None:
    """His Solo / Duo standing straight from the client: tier, division, LP and the
    win / loss count. The count is what ties a reading to games: it steps by one per
    ranked game, so the first reading after a game is that game's LP exactly."""
    _c, body = lcu.get("/lol-ranked/v1/current-ranked-stats")
    if not isinstance(body, dict):
        return None
    q = (body.get("queueMap") or {}).get("RANKED_SOLO_5x5") or next(
        (x for x in body.get("queues") or [] if x.get("queueType") == "RANKED_SOLO_5x5"), None)
    if not isinstance(q, dict) or q.get("tier") in (None, "", "NONE", "UNRANKED"):
        log.warning("no Solo / Duo standing in ranked stats (keys %s)", sorted(body)[:8])
        return None
    return {"tier": q["tier"], "division": _DIVISIONS.get(q.get("division") or ""),
            "lp": q.get("leaguePoints"), "wins": q.get("wins"), "losses": q.get("losses")}


def post(body: dict, url: str = HUB) -> bool:
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return 200 <= r.status < 300
    except urllib.error.HTTPError as e:
        log.warning("hub refused: %s", e.code)
        return e.code == 409           # stale: nothing a retry fixes
    except (OSError, http.client.HTTPException) as e:
        log.warning("hub unreachable: %s", e)
        return False


def _single_instance():
    """Hold a lock file for the process lifetime; exit if another poller has it."""
    import msvcrt
    HOME.mkdir(parents=True, exist_ok=True)
    fh = open(HOME / "poller.lock", "a+")
    try:
        msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)  # pyright: ignore[reportAttributeAccessIssue]  (msvcrt locking is Windows only)
    except OSError:
        sys.exit("another forge poller is running")
    return fh


def tick(lcu: Client, st: dict, job: RuneJob, now: float) -> dict:
    """One poll: post the reading (change or heartbeat), advance the rune job, and
    while no draft is live read the game and the ranked standing."""
    snap = snapshot(lcu)
    h = hashlib.md5(json.dumps(snap, sort_keys=True).encode(), usedforsecurity=False).hexdigest()
    if h != st["sent_hash"] or now - st["sent_at"] >= HEARTBEAT:
        st["seq"] += 1
        if post({"pollerId": st["pid"], "seq": st["seq"], "capturedAt": now, **snap}):
            st["sent_hash"], st["sent_at"] = h, now
    if snap["status"] == "draft":
        try:
            job.step(lcu, now)
        except Exception:                   # a rune failure never stops the heartbeats
            log.exception("rune job failed")
    else:
        job.end()
    _c, flow = lcu.get("/lol-gameflow/v1/session")
    phase = flow.get("phase") if isinstance(flow, dict) else None
    if phase == "InProgress" and st.get("phase") != "InProgress":
        ids = roster_ids(flow)
        if ids:
            post({"riotIds": ids}, HUB_ROSTER)
    st["phase"] = phase
    if snap["status"] == "idle" and now - st["game_at"] >= POLL_GAME:
        st["game_at"] = now
        st["seq"] += 1
        poll_game(lcu, st["seq"], now, poller=st["pid"])
        # Every change is posted (plus the first read, the baseline): the
        # Hub matches each to the game that ended before it.
        rank = ranked(lcu)
        if rank and rank != st["sent_rank"] and post({**rank, "capturedAt": now}, HUB_RANK):
            st["sent_rank"] = rank
    return snap


def run() -> None:
    HOME.mkdir(parents=True, exist_ok=True)
    handler = logging.handlers.RotatingFileHandler(HOME / "poller.log", maxBytes=1_000_000,
                                                   backupCount=1, encoding="utf-8")
    logging.basicConfig(level=logging.INFO, handlers=[handler],
                        format="%(asctime)s %(levelname)s %(message)s")
    _lock = _single_instance()  # noqa: F841 -- held open for the process lifetime
    lcu, job = Client(), RuneJob()
    st = {"pid": uuid.uuid4().hex[:12], "seq": 0, "sent_hash": None, "sent_at": 0.0, "game_at": 0.0, "sent_rank": None}
    log.info("poller %s started", st["pid"])
    while True:
        snap = {"status": "idle"}
        try:
            snap = tick(lcu, st, job, time.time())
        except Exception:                   # pythonw has no stderr: name it, keep polling
            log.exception("poll failed")
        time.sleep(POLL_DRAFT if snap["status"] == "draft" else POLL_IDLE)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true", help="one reading, then exit")
    ap.add_argument("--dry", action="store_true", help="print instead of posting")
    a = ap.parse_args()
    if not a.once:
        run()
        return 0
    snap = snapshot(Client())
    body = {"pollerId": "once", "seq": 1, "capturedAt": time.time(), **snap}
    if a.dry:
        print(f"status: {snap['status']}")
        print(f"ranked: {ranked(Client())}")
        if snap["status"] == "draft":
            print(json.dumps(body)[:2000])
        return 0
    return 0 if post(body) else 1


if __name__ == "__main__":
    sys.exit(main())
