"""Read-only helpers for the scheduler's downloads-tidy and branch-check jobs and for
/reconcile: the Downloads folder, open task keys, and branches that never landed.

Read-only file, task-store and local `git` queries only; no network, no writes.
"""

from __future__ import annotations

import re
import shutil
import subprocess
import sys
from pathlib import Path

_DASHBOARD = Path(__file__).resolve().parents[1]
if str(_DASHBOARD) not in sys.path:
    sys.path.insert(0, str(_DASHBOARD))

from vault_path import vault_root   # noqa: E402  (in dashboard/)

# Branch every other local branch is measured against. A branch holding commits
# not in this one is finished work that never landed.
_TRUNK = "main"

# Marker file that flags a Downloads subfolder as a Claude-managed process
# folder (see the process-folder convention in the vault's CLAUDE-file-delivery.md).
# Excludes unrelated folders Sam keeps in Downloads himself (e.g. Spotify/).
_DOWNLOADS_MARKER = ".claude-process"
_DOWNLOADS_CONSOLIDATED = "Claude Mockups"

# A planner task key on a line of its own inside a marker's hold block:
# kebab slug + the 4-hex suffix tasks.py appends (e.g. polish-glass-…-b947).
_HOLD_KEY_RE = re.compile(r"^\s*([a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-f]{4})\s*$", re.M)


_WSL_DOWNLOADS = Path("/app/home/Downloads")


def _downloads_root() -> Path:
    """Sam's Downloads folder on whichever machine this is running on.

    The PC runs under WSL, where Downloads is the Windows one under /mnt/c; the
    Mac has an ordinary ~/Downloads. This was hardcoded to the WSL path, so on
    the Mac nothing was found and no error said so (2026-09-10 sweep).
    """
    if _WSL_DOWNLOADS.exists():
        return _WSL_DOWNLOADS
    return Path.home() / "Downloads"


def _active_task_keys() -> set[str]:
    """Task keys still open in the planner. An unreadable store raises: an empty set
    would read as "no folder is held by open work" and the tidy job would move one."""
    import tasks  # noqa: E402  # pyright: ignore[reportMissingImports]  (dashboard/hub/, resolved by sys.path at runtime)
    return {t["id"] for t in tasks.list_active()}


def _newest_mtime(folder: Path) -> float:
    """Newest file mtime in a process folder, marker excluded (marker's own if empty)."""
    return max(
        (f.stat().st_mtime for f in folder.rglob("*")
         if f.is_file() and f.name != _DOWNLOADS_MARKER),
        default=(folder / _DOWNLOADS_MARKER).stat().st_mtime,
    )


def _repo_roots() -> list[Path]:
    """The two git repos Sam works in: the vault and its sibling code repo.

    Mirrors vault_map/db.py's _code_root resolution — the machine-local pointer
    file first, a `vault-code` sibling as the fallback. A path that is not a git
    checkout is dropped, so a machine holding only one of the pair still counts.
    """
    root = Path(vault_root())
    pointer = Path.home() / ".config" / "vault-api" / "code_path"
    try:
        code = Path(pointer.read_text(encoding="utf-8").strip())
    except OSError:
        code = root.parent / "vault-code"
    if not code.is_dir():
        code = root.parent / "vault-code"
    return [p for p in (root, code) if (p / ".git").exists()]


def _unmerged_branches() -> list[tuple[str, str]]:
    """(repo name, branch) for every local branch holding commits not in main.

    Finished work nobody merged: a branch that was built, tested and then left
    behind. Deliberately says NOTHING about the remote — not ahead/behind, not
    fetch staleness, not the working tree. Local branch vs. local trunk only.

    `git branch --no-merged main` is the whole check: it lists branches whose
    tip is not an ancestor of main, and excludes main itself. A repo with no
    `main` raises, so the surface records an error rather than a silent zero.
    """
    found: list[tuple[str, str]] = []
    for repo in _repo_roots():
        out = subprocess.run(
            [shutil.which("git") or "git", "-C", str(repo), "branch", "--no-merged", _TRUNK,
             "--format=%(refname:short)"],
            capture_output=True, text=True, check=True, timeout=30,
        ).stdout
        found += [(repo.name, b.strip()) for b in out.splitlines() if b.strip()]
    return found


def _count_unmerged() -> int:
    """Local branches holding work that never landed in main."""
    # ponytail: a worktree in detached HEAD is invisible to --no-merged; every
    # worktree here is checked out on a branch, so add a `git worktree list`
    # pass only if a detached one ever strands work.
    return len(_unmerged_branches())
