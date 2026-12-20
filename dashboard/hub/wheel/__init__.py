"""The wheel: which machine may write the synced databases. See CLAUDE.md here."""
import fcntl
import json
import logging
import os
import socket
import sqlite3
import tempfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

STATES = ("idle", "asking", "releasing", "taking", "stuck", "taken_offline")
_IDLE = {"state": "idle", "ask": None, "error": None}


def default_vault() -> Path:
    from vault_path import vault_root
    return vault_root()


def machine_name() -> str:
    env = os.environ.get("VAULT_WHEEL_NAME")
    if env:
        return env.strip().lower()
    return socket.gethostname().split(".")[0].lower()


def valid_record(r) -> bool:
    return isinstance(r, dict) and isinstance(r.get("number"), int) and not isinstance(r["number"], bool) \
        and isinstance(r.get("holder"), str)


def read_record(path) -> dict | None:
    try:
        r = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None
    return r if valid_record(r) else None


def outranks(a: dict, b: dict) -> bool:
    """Higher number wins; equal number naming a different holder also wins (a tie is a fork)."""
    if a["number"] != b["number"]:
        return a["number"] > b["number"]
    return a["holder"] != b["holder"]


def holds(vault=None) -> bool:
    """True when our own record names this machine and nothing seen outranks it. Never raises."""
    try:
        data = Path(vault or default_vault()) / "data"
        own = read_record(data / "wheel.json")
        if own is None or own["holder"] != machine_name():
            return False
        seen = read_record(data / "wheel-seen.json")
        return seen is None or not outranks(seen, own)
    except Exception:
        return False


def current_holder(vault=None) -> str | None:
    """Who holds the wheel as far as this machine knows: the seen record when it outranks our own, else our own.
    None when our own record is missing or unreadable. Never raises."""
    try:
        data = Path(vault or default_vault()) / "data"
        own = read_record(data / "wheel.json")
        if own is None:
            return None
        seen = read_record(data / "wheel-seen.json")
        return (seen if seen is not None and outranks(seen, own) else own)["holder"]
    except Exception:
        return None


def _atomic_write(path: Path, obj: dict) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(obj, f, indent=2)
            f.write("\n")
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def write_record(vault, holder, number, kind, frm, code, dotfiles) -> None:
    _atomic_write(Path(vault) / "data" / "wheel.json", {
        "holder": holder, "number": number, "kind": kind, "from": frm,
        "at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "code": code, "dotfiles": dotfiles})


def local_state(vault=None) -> dict:
    try:
        s = json.loads((Path(vault or default_vault()) / "data" / "wheel-local.json").read_text())
        return {**_IDLE, **s} if isinstance(s, dict) else dict(_IDLE)
    except (OSError, ValueError):
        return dict(_IDLE)


@contextmanager
def _local_lock(vault):
    """flock on data/wheel-local.lock: Hub threads and vault-autosync's lstate (through set_local) take turns."""
    fd = os.open(str(Path(vault) / "data" / "wheel-local.lock"), os.O_CREAT | os.O_RDWR, 0o644)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def set_local(vault, expect=None, **fields) -> dict | None:
    """Merge fields into wheel-local.json. With expect (a tuple of states), write only when the
    current state is one of them, checked under the lock; None when it is not."""
    if "state" in fields and fields["state"] not in STATES:
        raise ValueError(f"unknown wheel state: {fields['state']!r}")
    vault = vault or default_vault()
    with _local_lock(vault):
        cur = local_state(vault)
        if expect and cur["state"] not in expect:
            return None
        s = {**cur, **fields}
        _atomic_write(Path(vault) / "data" / "wheel-local.json", s)
    return s


def peers() -> dict:
    """peers.json beside this file; VAULT_WHEEL_PEERS names another file (two sandbox Hubs on two ports)."""
    return json.loads(Path(os.environ.get("VAULT_WHEEL_PEERS") or Path(__file__).parent / "peers.json").read_text())


def label(host) -> str:
    return peers().get(host, {}).get("label", host)


def boot(fn, *args):
    """Run one init(). Without the wheel a read-only database is logged and swallowed; holding, it raises."""
    try:
        return fn(*args)
    except sqlite3.OperationalError as e:
        msg = str(e).lower()
        if holds() or not ("readonly" in msg or "disk i/o" in msg):
            raise
        logging.getLogger(__name__).warning("%s skipped, no wheel: %s", getattr(fn, "__qualname__", fn), e)
