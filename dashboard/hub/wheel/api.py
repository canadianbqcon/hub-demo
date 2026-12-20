"""Wheel API: the asking side, the peer calls and the halfway scan. See CLAUDE.md here.

Peer calls are hints: the hostname must be in peers.json, but tailnet requests reach the Hub as
127.0.0.1, so nothing else proves the sender. Acting only on what origin shows is the guard.
"""
import fcntl
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from flask import Blueprint, jsonify, request

import wheel

bp = Blueprint("wheel", __name__, url_prefix="/wheel")

AUTOSYNC = Path(__file__).resolve().parents[3] / "bin" / "vault-autosync"
SCAN_INTERVAL = 30  # seconds; tests patch it
HEADS = re.compile(r"^[0-9a-f]{7,40}:[0-9a-f]{7,40}:[0-9a-f]{7,40}$")
_scan_thread = None
_scan_lock = threading.Lock()
JOB_WAIT = 600  # seconds a handover waits for running jobs before asking; tests patch it
KILL_AFTER = 30  # seconds between SIGTERM and SIGKILL at "hand over now"; tests patch it
LOCK_POLL = 0.5  # seconds between lock attempts; tests patch it
_handover_thread = None
_handover_lock = threading.Lock()


def _vault() -> Path:
    return wheel.default_vault()


def _git(vault, *args) -> str:
    return subprocess.run(["git", "-C", str(vault), *args], capture_output=True, text=True,  # noqa: S607  # fixed argv; tool resolved from PATH
                          timeout=60, check=True).stdout.strip()


def _fetch(vault) -> None:
    """Patchable: fetch the vault's origin. Raises on failure."""
    _git(vault, "fetch", "-q")


def _origin_record(vault):
    """Patchable: (record, parent of the commit that wrote it) from the fetched origin, or None."""
    try:
        r = json.loads(_git(vault, "show", "@{u}:data/wheel.json"))
        if not wheel.valid_record(r):
            return None
        c = _git(vault, "log", "-1", "--format=%H", "@{u}", "--", "data/wheel.json")
        return r, _git(vault, "rev-parse", c + "^")
    except Exception:
        return None


def _post(url, body, timeout=5) -> None:
    """Patchable: POST json to a peer. Raises on failure."""
    req = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json"})
    urllib.request.urlopen(req, timeout=timeout).read()


def _launch(mode, *args) -> None:
    """Patchable: run vault-autosync detached, so stopping the Hub service does not kill it.
    Raises when systemd-run refuses, so the caller rolls its state back instead of waiting forever."""
    cmd = [str(AUTOSYNC), *args]
    if sys.platform.startswith("linux"):
        r = subprocess.run(["systemd-run", "--user", f"--unit=vault-wheel-{mode}-{time.time_ns()}", *cmd],  # noqa: S607  # fixed argv; tool resolved from PATH
                           capture_output=True, text=True, timeout=30)
        if r.returncode:
            raise RuntimeError(f"systemd-run exit {r.returncode}: {r.stderr.strip()[:200]}")
    else:
        subprocess.Popen(cmd, start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def _own(vault):
    return wheel.read_record(Path(vault) / "data" / "wheel.json")


def _sender():
    """(body, error response). The sender must be a known peer and send an int record number."""
    b = request.get_json(silent=True)
    b = b if isinstance(b, dict) else {}
    if b.get("from") not in wheel.peers():
        return b, (jsonify(error="unknown peer"), 403)
    if not isinstance(b.get("number"), int) or isinstance(b.get("number"), bool):
        return b, (jsonify(error="bad number"), 400)
    return b, None


def _heads_of(rec, parent) -> str:
    return f"{parent}:{rec.get('code')}:{rec.get('dotfiles')}"


def _start_take(vault, states, mode, *args) -> bool:
    """Set taking (only from one of states, under the lock) before launching, so a second answer,
    scan or click finds taking and cannot launch the take again."""
    if not wheel.set_local(vault, expect=states, state="taking", error=None):
        return False
    try:
        _launch(mode, *args)
    except Exception as e:
        wheel.set_local(vault, state="idle", error=f"Take did not start: {e}")
        raise
    return True


def _act_on_answer(vault) -> bool:
    """Launch take --expect only while asking, when origin names this machine and its heads equal the stored answer."""
    ans = wheel.local_state(vault).get("answer")
    if not ans or not HEADS.match(str(ans.get("heads"))):
        return False
    o = _origin_record(vault)
    if not o or o[0]["holder"] != wheel.machine_name() or _heads_of(*o) != ans["heads"]:
        return False
    return _start_take(vault, ("asking",), "expect", "take", "--expect", ans["heads"])


def scan_once(vault=None) -> bool:
    """Fetch; when origin's record names this machine with a higher number, publish the heads."""
    vault = vault or _vault()
    try:
        _fetch(vault)
    except Exception:
        return False
    o = _origin_record(vault)
    own = _own(vault)
    if not o or o[0]["holder"] != wheel.machine_name() or (own and o[0]["number"] <= own["number"]):
        return False
    heads = _heads_of(*o)
    wheel.set_local(vault, scan={"at": datetime.now().strftime("%H:%M"), "heads": heads})
    _act_on_answer(vault)
    return True


def _scan_loop():
    global _scan_thread
    try:
        while True:
            time.sleep(SCAN_INTERVAL)
            vault = _vault()
            if wheel.holds(vault) or wheel.local_state(vault)["state"] != "asking":
                return
            try:
                scan_once(vault)
            except Exception:
                pass
    finally:
        with _scan_lock:
            _scan_thread = None


def ensure_scan() -> None:
    """One scan thread at most, only without the wheel and while asking."""
    global _scan_thread
    vault = _vault()
    if wheel.holds(vault) or wheel.local_state(vault)["state"] != "asking":
        return
    with _scan_lock:
        if _scan_thread is None:
            _scan_thread = threading.Thread(target=_scan_loop, daemon=True, name="wheel-scan")
            _scan_thread.start()


def _peer(own, ls, holder):
    """The other machine's wheel name: the holder when it is not us, else the asker, else the record's
    giver, else the one other machine in peers.json. None when none of those names one."""
    me = wheel.machine_name()
    if holder and holder != me:
        return holder
    if (ls.get("ask") or {}).get("from"):
        return ls["ask"]["from"]
    if own and own.get("from") and own["from"] != me:
        return own["from"]
    others = [h for h in wheel.peers() if h != me]
    return others[0] if len(others) == 1 else None


@bp.get("/api/state")
def state():
    vault = _vault()
    ensure_scan()
    own = _own(vault)
    ls = wheel.local_state(vault)
    holder = wheel.current_holder(vault)
    peer = _peer(own, ls, holder)
    return jsonify(me=wheel.machine_name(), me_label=wheel.label(wheel.machine_name()),
                   holder=holder, holder_label=wheel.label(holder) if holder else None,
                   holds=wheel.holds(vault), number=own["number"] if own else None,
                   state=ls["state"], ask=ls.get("ask"), job=ls.get("job"), error=ls.get("error"),
                   scan=ls.get("scan"), answer=ls.get("answer"),
                   peer=peer, peer_label=wheel.label(peer) if peer else None, offline=_offline_state())


def _offline_state():
    """The waiting card, bottom bar count and machine card rows (wheel/offline.py state, spec point 13).
    A broken live copy never takes the whole state down with it."""
    from wheel import offline
    try:
        return offline.state()
    except Exception:
        return None


@bp.post("/api/ask")
def ask():
    vault = _vault()
    own = _own(vault)
    holder = wheel.current_holder(vault)
    url = wheel.peers().get(holder, {}).get("url") if own else None
    if not own or not url:
        return jsonify(unreachable=True)
    try:
        _post(url.rstrip("/") + "/wheel/peer/ask", {"from": wheel.machine_name(), "number": own["number"]})
    except urllib.error.HTTPError as e:
        if e.code == 403:  # the holder answered: it does not list this machine, so a forced take is not the way out
            return jsonify(error="This machine is not in the holder's peers list")
        return jsonify(unreachable=True)
    except Exception:
        return jsonify(unreachable=True)
    wheel.set_local(vault, state="asking", error=None, scan=None, answer=None)
    ensure_scan()
    return jsonify(ok=True, state="asking")


@bp.post("/api/take")
def take():
    b = request.get_json(silent=True)
    b = b if isinstance(b, dict) else {}
    if b.get("force") is True:
        args = ("force", "take", "--force")
    elif isinstance(b.get("expect"), str) and HEADS.match(b["expect"]):
        args = ("expect", "take", "--expect", b["expect"])
    else:
        return jsonify(error="send force: true or expect: <vault>:<code>:<dotfiles>"), 400
    if not _start_take(_vault(), ("idle", "asking", "stuck", "taken_offline"), *args):
        return jsonify(error="A handover or take is already running"), 409
    return jsonify(ok=True)


@bp.post("/peer/ask")
def peer_ask():
    b, err = _sender()
    if err:
        return err
    wheel.set_local(_vault(), ask={"from": b["from"], "number": b["number"],
                                   "at": datetime.now().isoformat(timespec="seconds")})
    return jsonify(received=True)


@bp.post("/peer/answer")
def peer_answer():
    b, err = _sender()
    if err:
        return err
    vault = _vault()
    if b.get("answer") == "no":
        wheel.set_local(vault, state="idle", scan=None, answer={
            "from": b["from"], "no": True, "at": datetime.now().isoformat(timespec="seconds")})
        return jsonify(stored=True)
    heads = b.get("heads")
    if not isinstance(heads, str) or not HEADS.match(heads):
        return jsonify(error="bad heads"), 400
    wheel.set_local(vault, answer={"from": b["from"], "number": b["number"], "heads": heads})
    try:
        _fetch(vault)  # a stale @{u} would hold the take until the next scan
    except Exception:
        pass
    return jsonify(stored=True, acted=_act_on_answer(vault))


@bp.post("/peer/taken")
def peer_taken():
    b, err = _sender()
    if err:
        return err
    vault = _vault()
    try:
        _fetch(vault)
    except Exception:
        return jsonify(stepped_down=False, fetched=False)
    o = _origin_record(vault)
    own = _own(vault)
    down = bool(o and own and wheel.outranks(o[0], own))
    if o and down:
        wheel._atomic_write(Path(vault) / "data" / "wheel-seen.json", o[0])
        wheel.set_local(vault, state="idle", ask=None, error=None)
    return jsonify(stepped_down=down, fetched=True)


@bp.post("/peer/changes")
def peer_changes():
    """The machine without the wheel sends its waiting saves (spec points 7, 8 and 10). Answered only
    by the holder with no handover running, for a known peer and a JSON body; rows for any table
    outside lists, trips and tasks are refused one by one inside the merge."""
    b = request.get_json(silent=True)
    if not isinstance(b, dict):
        return jsonify(error="JSON body required"), 400
    if b.get("sender") not in wheel.peers() or b.get("sender") == wheel.machine_name():
        return jsonify(error="unknown peer"), 403
    vault = _vault()
    if not wheel.holds(vault) or wheel.local_state(vault)["state"] in ("releasing", "taking"):
        return jsonify(error="not holding the wheel"), 409
    n = b.get("send_no")
    if not isinstance(n, int) or isinstance(n, bool) or not isinstance(b.get("files"), dict):
        return jsonify(error="bad send"), 400
    try:
        sent = datetime.fromisoformat(str(b.get("clock")).replace("Z", "+00:00"))
        shift = (datetime.now(timezone.utc) - sent).total_seconds()
    except ValueError:
        shift = 0.0
    from wheel import changes, offline
    answer = changes.receive(Path(vault) / "data", b["sender"], b, shift)
    offline.kick_after()   # calendar, planner and bell work runs beside, never inside, the answer
    return jsonify(answer)


# ---- handover, holding machine ----

def _handover_run(vault, asker):
    """Take every job lock (waiting past JOB_WAIT sets state.job), then launch release. Stops if the state leaves releasing."""
    import scheduler
    held, got, t0 = [], set(), time.monotonic()
    try:
        while True:
            if wheel.local_state(vault)["state"] != "releasing":
                return
            for path in scheduler.LOCK_PATHS:
                if path in got:
                    continue
                path.parent.mkdir(parents=True, exist_ok=True)
                fd = os.open(str(path), os.O_CREAT | os.O_RDWR, 0o644)
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    os.close(fd)
                    continue
                held.append(fd)
                got.add(path)
            pending = [p for p in scheduler.LOCK_PATHS if p not in got]
            if not pending:
                break
            if time.monotonic() - t0 >= JOB_WAIT and not wheel.local_state(vault).get("job"):
                run = next(iter(scheduler.RUNNING.values()), None)
                wheel.set_local(vault, job={"name": run["name"] if run else pending[0].stem,
                                            "since": run["since"] if run else datetime.now().isoformat(timespec="seconds")})
            time.sleep(LOCK_POLL)
        wheel.set_local(vault, job=None, release_launched=True)  # keep() refuses from here on
        _launch("release", "release", asker)
    except Exception as e:  # noqa: BLE001 - a dead wait thread must show, not hang silently
        wheel.set_local(vault, state="stuck", release_launched=False,
                        error=f"Handover failed: {type(e).__name__}: {e}")
    finally:
        for fd in held:
            os.close(fd)
        global _handover_thread
        with _handover_lock:
            _handover_thread = None


def _ensure_handover(vault, asker):
    global _handover_thread
    with _handover_lock:
        if _handover_thread is None:
            _handover_thread = threading.Thread(target=_handover_run, args=(vault, asker), daemon=True,
                                                name="wheel-handover")
            _handover_thread.start()


def resume_handover(vault=None) -> bool:
    """Hub boot: the job wait lives in memory only, so a restart while releasing (release not yet
    launched) starts it again; otherwise the scheduler would skip every job with no button to press."""
    vault = vault or _vault()
    ls = wheel.local_state(vault)
    asker = (ls.get("ask") or {}).get("from")
    if ls["state"] != "releasing" or ls.get("release_launched") or not asker or not wheel.holds(vault):
        return False
    _ensure_handover(vault, asker)
    return True


def _group_alive(pgid) -> bool:
    try:
        os.killpg(pgid, 0)
        return True
    except (ProcessLookupError, PermissionError):
        return False


def _stop_group(pid) -> None:
    """SIGTERM now; SIGKILL after KILL_AFTER if the group is still there."""
    try:
        os.killpg(pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        return
    end = time.monotonic() + KILL_AFTER
    while time.monotonic() < end and _group_alive(pid):
        time.sleep(0.1)
    if _group_alive(pid):
        try:
            os.killpg(pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass


@bp.post("/api/handover")
def handover():
    vault = _vault()
    ask = wheel.local_state(vault).get("ask")
    if not wheel.holds(vault) or not ask:
        return jsonify(error="no pending ask on a machine holding the wheel"), 409
    if not wheel.set_local(vault, expect=("idle", "stuck"), state="releasing", job=None, error=None,
                           release_launched=False):
        return jsonify(error="A handover is already running"), 409
    _ensure_handover(vault, ask["from"])
    return jsonify(ok=True, state="releasing")


@bp.post("/api/handover-now")
def handover_now():
    import scheduler
    vault = _vault()
    ls = wheel.local_state(vault)
    if ls["state"] != "releasing" or not ls.get("ask"):
        return jsonify(error="no handover in progress"), 409
    jobs = [j for j in scheduler.RUNNING.values() if not j.get("interrupted")]
    for j in jobs:
        j["interrupted"] = True
        scheduler._write_run_record({
            "skill": j["name"], "scheduled_time": "", "date": j["since"],
            "ended": datetime.now().isoformat(), "status": "interrupted", "exit_code": None,
            "mode": "full", "outcome": "interrupted: handover"})
        threading.Thread(target=_stop_group, args=(j["pid"],), daemon=True, name="wheel-stop").start()
    _ensure_handover(vault, ls["ask"]["from"])
    return jsonify(ok=True, stopped=[j["name"] for j in jobs],
                   waiting_for_in_process=not jobs,
                   note=None if jobs else "No stoppable job; an in-process job runs to its end, the handover waits for it.")


@bp.post("/api/keep")
def keep():
    vault = _vault()
    ls = wheel.local_state(vault)
    if ls["state"] == "releasing" and ls.get("release_launched"):
        return jsonify(error="Handover already sending"), 409
    ask = ls.get("ask")
    wheel.set_local(vault, state="idle", ask=None, job=None, error=None)
    url = wheel.peers().get(ask["from"], {}).get("url") if ask else None
    if ask and url:
        try:
            _post(url.rstrip("/") + "/wheel/peer/answer",
                  {"from": wheel.machine_name(), "number": ask["number"], "answer": "no"}, timeout=3)
        except Exception:
            pass
    return jsonify(ok=True, state="idle")
