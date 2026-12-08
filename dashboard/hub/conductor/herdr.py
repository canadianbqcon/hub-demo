"""Thin herdr wrapper: the only process the conductor ever starts is `herdr`.

Same shape as relay.herdr(): JSON `result` or None, never raises. RUN is the
injectable runner; tests replace it.
"""
import json
import subprocess

RUN = subprocess.run


def _exec(args, timeout):
    """(status, stdout) with status 'ok', 'fail' (nonzero exit) or 'timeout'; never raises."""
    try:
        r = RUN(["herdr", *args], capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return "timeout", ""
    except OSError:
        return "fail", ""
    return ("ok" if r.returncode == 0 else "fail"), (r.stdout or "") + (r.stderr or "" if r.returncode else "")


def _json(out):
    try:
        d = json.loads(out)
        return d if isinstance(d, dict) else {}
    except ValueError:
        return {}


def call(*args, timeout=10):
    status, out = _exec(args, timeout)
    if status != "ok":
        return None
    return _json(out).get("result")


def panes():
    r = call("pane", "list")
    return r.get("panes") if isinstance(r, dict) else None


def pane(pane_id):
    r = call("pane", "get", pane_id)
    return r.get("pane") if isinstance(r, dict) else None


def prompt(pane_id, text):
    """'ok' | 'stalled' | 'timeout' | 'rejected'. Waits for the turn to start so a lost submit shows as stalled."""
    args = ["agent", "prompt", pane_id, text, "--wait", "--until", "working", "--until", "blocked",
            "--until", "done", "--timeout", "15000"]
    status, out = _exec(args, 25)
    if status == "timeout":
        return "timeout"
    if status == "ok":
        return "ok"
    code = (_json(out).get("error") or {}).get("code", "")
    if code == "agent_prompt_stalled":
        return "stalled"
    return "timeout" if code == "timeout" else "rejected"


def read(pane_id):
    """Recent terminal text of the pane ('' on any failure). herdr prints plain text here, not JSON."""
    status, out = _exec(["agent", "read", pane_id], 10)
    return out if status == "ok" else ""


def box_empty(pane_id):
    """True only when the pane's prompt box shows a bare prompt glyph and nothing typed (any failure or
    doubt is False, so the caller keeps its hold)."""
    status, out = _exec(["pane", "read", pane_id, "--source", "detection", "--lines", "12"], 10)
    if status != "ok":
        return False
    lines = out.splitlines()
    at = [i for i, l in enumerate(lines) if l.startswith("\u276f")]
    if not at:
        return False
    box = []
    for l in lines[at[-1]:]:
        if l.lstrip().startswith("\u2500"):  # the rule under the box ends it
            break
        box.append(l.replace("\u276f", "", 1).replace("\xa0", " ").strip())
    return not any(box)


def tab_create(cwd, env):
    """New unfocused Claude tab. Returns herdr's result (root_pane, tab) or None."""
    args = ["tab", "create", "--cwd", cwd, "--env", "HERDR_TAB=claude"]
    for k, v in (env or {}).items():
        args += ["--env", f"{k}={v}"]
    return call(*args)


def tab_close(tab_id):
    return call("tab", "close", tab_id) is not None


def shell_tab(cmd, label):
    """New unfocused tab running `cmd` in bash (herdr-tab's HERDR_TAB_CMD), not Claude. herdr's result or None."""
    return call("tab", "create", "--cwd", "/tmp", "--label", label, "--no-focus", "--env", f"HERDR_TAB_CMD={cmd}")

