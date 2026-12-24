"""Cycle finished Claude sessions' temp folders: memory, then disk, then gone.

/tmp is held in memory, so every closed tab's scratch folder keeps using RAM until a restart wipes it
(6.7 GB and full swap on 2026-12-24). A folder idle for a day that no open tab, process or unfinished
work names is packed whole into one .tar.gz on disk, then removed from /tmp. Packs are dropped after
KEEP_DAYS, or oldest first once they pass MAX_BYTES. Nothing here judges what a file is worth: a database
backup and a test screenshot get the same two weeks.

Get one back: tar -xzf ~/.cache/claude-temp-old/<folder>.tar.gz -C /tmp/claude-<uid>/s
"""

import glob
import json
import os
import re
import shutil
import tarfile
import time
from pathlib import Path

ROOT = Path(f"/tmp/claude-{os.getuid()}/s")
DEST = Path.home() / ".cache" / "claude-temp-old"
CLAUDE = Path.home() / ".claude"
PROC = Path("/proc")
IDLE_HOURS = 24
KEEP_DAYS = 14
MAX_BYTES = 5 * 1024**3
_ID = re.compile(rb"claude-\d+/s/(\d+)")


def _ids(path):
    try:
        with open(path, "rb") as fh:
            return {m.decode() for line in fh for m in _ID.findall(line)}
    except OSError:
        return set()


def _newest(folder):
    """Latest change in the tree. ctime counts too: a file copied in keeps its old mtime."""
    newest = 0
    for base, _, files in os.walk(folder):
        for p in [base, *(os.path.join(base, f) for f in files)]:
            try:
                st = os.lstat(p)
            except OSError:
                continue
            newest = max(newest, st.st_mtime, st.st_ctime)
    return newest


def _in_use(vault):
    """Folder ids an open tab's chat, a running process, a handoff or a pending file names."""
    ids = set()
    for f in glob.glob(str(CLAUDE / "sessions" / "*.json")):
        try:
            d = json.loads(Path(f).read_text("utf-8"))
            pid, sid = d.get("pid") or Path(f).stem, d["sessionId"]
        except (OSError, ValueError, KeyError, AttributeError):
            continue
        if (PROC / str(pid)).exists():
            for t in glob.glob(str(CLAUDE / "projects" / "*" / f"{sid}*" / "**" / "*.jsonl"), recursive=True) \
                    + glob.glob(str(CLAUDE / "projects" / "*" / f"{sid}*.jsonl")):
                ids |= _ids(t)
    for p in PROC.glob("[0-9]*"):
        for name in ("cmdline", "environ", "maps"):
            ids |= _ids(p / name)
        for link in [p / "cwd", *glob.glob(str(p / "fd" / "*"))]:
            try:
                ids |= {m.decode() for m in _ID.findall(os.fsencode(os.readlink(link)))}
            except OSError:
                pass
    for f in [*Path(vault).glob(".handoff/*.md"), *Path(vault).glob(".pending/**/*")]:
        if f.is_file():
            ids |= _ids(f)
    return ids


def _pack(folder, dest):
    """Write the folder to dest/<name>.tar.gz. The name appears only once the pack is complete."""
    out = dest / f"{folder.name}.tar.gz"
    if out.exists():  # the folder came back after an earlier pack: keep both
        out = dest / f"{folder.name}-{int(time.time())}.tar.gz"
    part = out.with_name(out.name + ".part")
    try:
        with tarfile.open(part, "w:gz", compresslevel=1) as tar:
            tar.add(folder, arcname=folder.name)
        os.replace(part, out)
    finally:
        part.unlink(missing_ok=True)


def _expire(dest, now):
    packs = sorted(dest.glob("*.tar.gz"), key=lambda p: p.stat().st_mtime, reverse=True)
    total, dropped = 0, []
    for p in packs:
        st = p.stat()
        total += st.st_size
        if now - st.st_mtime > KEEP_DAYS * 86400 or total > MAX_BYTES:
            p.unlink()
            dropped.append(p.name)
    return dropped


def cycle(vault):
    if not PROC.is_dir():  # the Mac: /tmp is on disk there, and open tabs could not be told apart
        return {"status": "ok", "outcome": "nothing to do on this machine"}
    now = time.time()
    DEST.mkdir(parents=True, exist_ok=True, mode=0o700)
    used = _in_use(vault)
    packed, held, failed = [], [], []
    for folder in sorted(ROOT.iterdir()) if ROOT.is_dir() else []:
        if folder.is_symlink() or not folder.is_dir() or not folder.name.isdigit():
            continue
        newest = _newest(folder)
        if now - newest < IDLE_HOURS * 3600:
            continue
        if folder.name in used:
            held.append(folder.name)
            continue
        try:
            _pack(folder, DEST)
            if _newest(folder) != newest:  # written to while packing: leave it for tomorrow
                held.append(folder.name)
                continue
            shutil.rmtree(folder)
            packed.append(folder.name)
        except (OSError, tarfile.TarError) as exc:
            failed.append(f"{folder.name}: {exc}")
    dropped = _expire(DEST, now)
    size = sum(p.stat().st_size for p in DEST.glob("*.tar.gz"))
    return {"status": "partial" if failed else "ok", "packed": packed, "held": held, "dropped": dropped,
            "failed": failed, "disk_mb": size >> 20,
            "outcome": f"{len(packed)} moved to disk, {len(held)} held by open work, {len(dropped)} dropped"
                       + (f", {len(failed)} failed" if failed else "")}
