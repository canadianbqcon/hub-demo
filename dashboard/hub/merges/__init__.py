"""Merge helper: finds a split, writes the merge file the Merges tab and `/merge --rulings` read.
See CLAUDE.md here. Read-only against git (no fetch, no write outside data/merges/)."""
import json
import os
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import wheel

CODE = Path(__file__).resolve().parents[3]
DB_MERGE = CODE / "bin" / "db-merge.py"
KEYS = DB_MERGE.parent.parent / "db" / "merge-keys.json"
AUTOSAVE = re.compile(r"^autosave (\S+) (\S+)$")
SAFE_ID = re.compile(r"^[A-Za-z0-9._-]+$")


def _git(vault, *args, raw=False, ok=False) -> Any:  # bytes when raw, None when ok and git fails, else str
    r = subprocess.run(["git", "-C", str(vault), *args], capture_output=True)  # noqa: S607
    if r.returncode != 0:
        if ok:
            return None
        raise RuntimeError(f"git {args}: {r.stderr.decode(errors='replace')}")
    return r.stdout if raw else r.stdout.decode().strip()


def host_of(mid: str) -> str:
    """The machine in a merge id <machine>-<record number>-<UTC time>; the machine name may hold dashes."""
    return mid.rsplit("-", 2)[0]


def merge_id(branch: str) -> str:
    mid = branch.split("/", 1)[-1]
    if not SAFE_ID.match(mid):
        raise ValueError(f"unsafe branch name: {branch!r}")
    return mid


def _unsent(repo) -> list[str]:
    """unsent/* branches on origin (as of the last fetch) whose files differ from where they left HEAD's history.
    One already merged, or one that kept the other side's files whole, holds nothing to bring in. One git cannot
    compare stays listed (any exit but 0)."""
    refs = _git(repo, "for-each-ref", "--format=%(refname:short)", "refs/remotes/origin/unsent/")
    return [r.removeprefix("origin/") for r in refs.split()
            if _git(repo, "diff-tree", "--quiet", "--merge-base", "HEAD", r, ok=True) is None]


def _row(branch, kind, repo=None) -> dict:
    """One split row. A branch name a merge file cannot carry comes back as an error row instead
    of raising, since one bad name would otherwise take down the tab and the bell."""
    try:
        mid = merge_id(branch)
    except ValueError as e:
        return {"id": branch, "kind": "error", "branch": branch, "repo": repo, "error": str(e)}
    if not repo:
        return {"id": mid, "kind": kind, "branch": branch}
    return {"id": f"{repo}:{mid}", "kind": kind, "repo": repo, "branch": branch}


def detect(vault) -> list[dict]:
    """Open splits in the vault: each unsent branch, plus a take stopped by a text clash
    (`clash`: list of files in wheel-local.json)."""
    out = [_row(b, "branch") for b in _unsent(vault)]
    clash = wheel.local_state(vault).get("clash")
    if clash:
        out.append({"id": "clash", "kind": "clash", "branch": None,
                    "files": clash if isinstance(clash, list) else []})
    return out


def text_repos() -> dict:
    """The text repos autosync also sends to unsent/, at the paths autosync itself uses."""
    return {"vault-code": CODE,
            "dotfiles": Path(os.environ.get("VAULT_AUTOSYNC_DOTFILES") or Path.home() / ".claude-dotfiles")}


def detect_repos() -> list[dict]:
    """Unsent branches in vault-code and dotfiles. They get no merge file: /merge step 2 merges
    a text repo with one typed line, so the tab and the bell only point there."""
    return [_row(b, "repo", name)
            for name, repo in text_repos().items() if (Path(repo) / ".git").exists()
            for b in _unsent(repo)]


def _why(vault, rng, side, fallback_machine):
    rows = []
    log = _git(vault, "log", "--format=%H%x09%ct%x09%s", rng)
    for line in log.splitlines():
        sha, ts, subject = line.split("\t", 2)
        m = AUTOSAVE.match(subject)
        # every at is UTC Z, like the autosave subjects, so the timeline sorts as text
        rows.append({"side": side, "sha": sha[:12], "subject": subject,
                     "machine": m.group(1) if m else fallback_machine,
                     "at": m.group(2) if m else datetime.fromtimestamp(int(ts), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")})
    return rows


def _wheel_json(vault, rev):
    raw = _git(vault, "show", f"{rev}:data/wheel.json", ok=True)
    try:
        r = json.loads(raw) if raw else {}
    except ValueError:
        r = {}
    return r if isinstance(r, dict) else {}


def _changed(vault, base, rev):
    return set(_git(vault, "diff", "--name-only", base, rev).splitlines())


def _union_driven(vault, path):
    return _git(vault, "check-attr", "merge", "--", path).endswith(": union")


def _plan(vault, name, ours, theirs, base, keys, tmp):
    paths = {}
    for side, rev in (("ours", ours), ("theirs", theirs), ("base", base)):
        blob = _git(vault, "show", f"{rev}:data/{name}.db", raw=True, ok=True)
        if blob is None:
            continue
        d = Path(tmp) / side
        d.mkdir(exist_ok=True)
        (d / f"{name}.db").write_bytes(blob)
        paths[side] = str(d / f"{name}.db")
    if "ours" not in paths or "theirs" not in paths:
        return {"error": "database exists on one side only"}
    pj = Path(tmp) / f"{name}.plan.json"
    cmd = [sys.executable, str(DB_MERGE), "plan", "--ours", paths["ours"], "--theirs", paths["theirs"],
           "--keys", str(keys), "--db", name, "--json", str(pj)]
    if "base" in paths:
        cmd += ["--base", paths["base"]]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode in (0, 3) and pj.exists():
        return json.loads(pj.read_text())
    return {"error": r.stderr.strip() or f"db-merge exited {r.returncode}"}


def build(vault, branch, keys=KEYS) -> dict:
    """Read the split and write data/merges/<id>.json. Rulings, status and progress of an
    existing file survive while both heads are unchanged; after a head moves, only the rulings on
    rows identical on both sides survive. The run counter always does."""
    vault = Path(vault)
    mid = merge_id(branch)
    ours, theirs = _git(vault, "rev-parse", "HEAD"), _git(vault, "rev-parse", f"origin/{branch}")
    base = _git(vault, "merge-base", ours, theirs)
    both = _changed(vault, base, ours) & _changed(vault, base, theirs)
    dbs, text, agreed = {}, [], None
    ours_holder, theirs_rec = _wheel_json(vault, ours).get("holder"), _wheel_json(vault, theirs)
    with tempfile.TemporaryDirectory() as tmp:
        for f in sorted(both):
            if re.fullmatch(r"data/[^/]+\.db", f):
                name = f[5:-3]
                dbs[name] = _plan(vault, name, ours, theirs, base, keys, tmp)
            elif f == "data/wheel.json" and ours_holder and ours_holder == theirs_rec.get("holder"):
                agreed = wheel.label(ours_holder)
            elif not _union_driven(vault, f):
                text.append(f)
    rec = {"id": mid, "branch": branch, "ours_head": ours, "theirs_head": theirs, "base": base,
           "why": _why(vault, f"{base}..{theirs}", "theirs", host_of(mid))
                  + _why(vault, f"{base}..{ours}", "ours", wheel.machine_name()),
           "forced": theirs_rec.get("kind") == "forced",
           "text": text, "dbs": dbs,
           "rulings": {n: {"conflicts": {}, "deletes": {}} for n in dbs},
           "status": "open", "progress": []}
    if agreed:
        rec["agreed"] = agreed
    path = vault / "data" / "merges" / f"{mid}.json"
    try:
        old = json.loads(path.read_text())
        # the run counter always survives: a reused merge:<id>:<n> key would be ignored by the conductor
        rec.update({k: old[k] for k in ("run_n", "run_key") if k in old})
        if old["ours_head"] == ours and old["theirs_head"] == theirs:
            rec.update({k: old[k] for k in ("rulings", "status", "progress") if k in old})
        else:  # a head moved (often just an autosave): keep each ruling whose row is identical on both sides
            for n, plan in dbs.items():
                for kind in ("conflicts", "deletes"):
                    was = {r["id"]: r for r in (old["dbs"].get(n) or {}).get(kind, [])}
                    same = {r["id"] for r in plan.get(kind, []) if was.get(r["id"]) == r}
                    rec["rulings"][n][kind] = {i: c for i, c in old["rulings"].get(n, {}).get(kind, {}).items() if i in same}
    except (OSError, ValueError, KeyError, TypeError):
        pass
    path.parent.mkdir(parents=True, exist_ok=True)
    wheel._atomic_write(path, rec)
    return rec
