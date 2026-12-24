"""The skills he can type after a slash, for the list over the message box. Read off disk on every ask, most used first."""

from __future__ import annotations

import json
import re
from pathlib import Path

from vault_path import vault_root

HOME = Path.home()

# Claude Code's own, in no folder. Only those that work without a terminal dialog, which the page could not answer.
BUILT_IN = {
    "clear": "Start fresh in this tab", "compact": "Shorten the conversation so far",
    "code-review": "Review the current changes for bugs", "simplify": "Clean up the changed code",
    "security-review": "Security review of the pending changes", "loop": "Run a prompt again and again",
    "schedule": "Set up a scheduled cloud agent", "init": "Write a CLAUDE.md for this folder",
    "plugin-authoring": "Make or change a mod", "update-config": "Change Claude Code's settings",
    "claude-api": "Claude API reference", "dataviz": "Rules for charts",
}
_BLOCK = re.compile(r"[>|][+-]?\s*")


def _json(path: Path) -> dict:
    try:
        got = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return got if isinstance(got, dict) else {}


def _head(path: Path) -> dict[str, str]:
    """The top fields of a SKILL.md, as text. Not YAML: many descriptions hold a bare ": ", which a YAML reader refuses."""
    try:
        with path.open(encoding="utf-8", errors="replace") as f:
            text = f.read(8000)
    except OSError:
        return {}
    if not text.startswith("---"):
        return {}
    out, key = {}, None
    for line in text.split("\n---", 1)[0].splitlines()[1:]:
        m = re.match(r"([A-Za-z][\w-]*):\s*(.*)", line)
        if m:
            key = m[1]
            out[key] = "" if _BLOCK.fullmatch(m[2]) else m[2].strip()
        elif key and line[:1].isspace():
            out[key] = (out[key] + " " + line.strip()).strip()
    return {k: v[1:-1].replace('\\"', '"') if len(v) > 1 and v[0] == v[-1] and v[0] in "\"'" else v for k, v in out.items()}


def _folders():
    """(what stands before the name, a folder of skills)."""
    yield "", vault_root() / ".claude/skills"
    yield "", HOME / ".claude/skills"
    for synced in (HOME / ".claude/skills/synced").glob("[!.]*"):
        yield "anthropic-skills:", synced
    on = _json(HOME / ".claude/settings.json").get("enabledPlugins")
    have = _json(HOME / ".claude/plugins/installed_plugins.json").get("plugins")
    for plugin, at in (have.items() if isinstance(have, dict) and isinstance(on, dict) else ()):
        if on.get(plugin) is True and isinstance(at, list) and at and isinstance(at[0], dict) and at[0].get("installPath"):
            yield plugin.split("@")[0] + ":", Path(at[0]["installPath"]) / "skills"


def _uses() -> dict[str, int]:
    """How often each was run, as Claude Code itself counts it."""
    got = _json(HOME / ".claude.json").get("skillUsage")
    n = {k: v.get("usageCount") for k, v in got.items() if isinstance(v, dict)} if isinstance(got, dict) else {}
    return {k: v for k, v in n.items() if isinstance(v, int)}


def listing() -> list[dict[str, str]]:
    found = dict(BUILT_IN)
    for before, folder in _folders():
        for path in folder.glob("*/SKILL.md"):
            head = _head(path)
            if head.get("user-invocable", "").lower() != "false":
                what = head.get("description", "")
                found[before + path.parent.name] = re.split(r"(?<=[.!?])\s", what, maxsplit=1)[0].rstrip(".")[:200]
    uses = _uses()
    return [{"name": n, "what": found[n]} for n in sorted(found, key=lambda n: (-uses.get(n, 0), n))]
