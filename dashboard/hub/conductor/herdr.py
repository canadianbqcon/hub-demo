"""Thin herdr wrapper: the only process the conductor ever starts is `herdr`.

Same shape as relay.herdr(): JSON `result` or None, never raises. RUN is the
injectable runner; tests replace it.
"""
import json
import re
import subprocess
import time

import workload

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
    """'ok' | 'stalled' | 'timeout' | 'rejected'. Waits for the turn to start so a lost submit shows as stalled.
    For what the Hub sends by itself; his own Console messages go through submit(), which leaves no mark."""
    workload.mark_auto(pane_id, text)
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


_CTRL = re.compile(r"[\x00-\x1f\x7f]")  # an escape or bare CR typed into the box would drive the terminal

CHUNK = 200  # ponytail: one send-text stays under Claude Code's paste collapse (a 390-char send wrapped, 2026-12-20)


SEEN_WAIT = 8.0   # seconds for the typed text to show in the box (a busy tab draws late)
CLEAR_WAIT = 20.0  # seconds for a full box to be emptied
SENT_WAIT = 1.5   # seconds for the box to let go of it after each enter
ENTERS = 3


def _box(pane_id):
    """The prompt box's lines, how many rows are scrolled away above and below them, and the width: (lines, above, below, width).
    False: a dialog took its place. None: read failed."""
    status, out = _exec(["pane", "read", pane_id, "--source", "recent", "--format", "ansi", "--lines", "200"], 10)
    if status != "ok":
        return None
    lines = [SGR.sub("", DIM_RUN.sub("", ln)) for ln in out.replace("\r", "").splitlines()]
    rules = [i for i, ln in enumerate(lines) if ln.startswith("\u2500")]  # the edges stand at column 0, his own lines never do
    if len(rules) < 2:
        return False
    above, below = re.search(r"\u2191 (\d+) more", lines[rules[-2]]), re.search(r"\u2193 (\d+) more", lines[rules[-1]])
    if not above and not lines[rules[-2] + 1].lstrip().startswith(("\u276f", "!")):  # "!" is shell mode; a tall message scrolls the glyph's row out of the box
        return False  # no prompt box right under the rule: a dialog, never one to press enter on
    return lines[rules[-2] + 1:rules[-1]], int(above[1]) if above else 0, int(below[1]) if below else 0, len(lines[rules[-1]].strip())


def _in_box(pane_id, tail):
    """True: the prompt box shows `tail` (or a collapsed paste). False: it does not, or a dialog took its place. None: read failed."""
    got = _box(pane_id)
    if not got:
        return got
    box = "".join("".join(got[0]).split())
    return tail in box or "[Pastedtext" in box


_HELD = re.compile(r"\[(Pasted text|Image) #")  # stands for something the box does not show


def _text(lines, width):
    """The rows of the box as one text."""
    shell = lines[0].startswith("!")
    rows = [ln.replace("\xa0", " ")[0 if shell and not i else 2:].rstrip() for i, ln in enumerate(lines)]
    text = rows[0]
    for a, b in zip(rows, rows[1:]):
        # a word that would still have fitted on the line above was put on a new line by him, the rest is the terminal's wrap
        fits = not a or not b or len(a) + 1 + len(b.split(" ")[0]) <= width - 6
        text += ("\n" if fits else " " if " " in a.strip() else "") + b
    return text.strip("\n")


def box(pane_id):
    """What stands in the prompt box: {'text', 'whole'}; text "" for an empty one, None when it cannot be seen.
    whole: this is all of it. It is not for a tall text scrolled in the box, a collapsed paste or a shell command.
    inside: the cursor was moved up into a tall text, so he is at work on it."""
    got = _box(pane_id)
    if not got:
        return None
    lines, above, below, width = got
    text = _text(lines, width)
    return {"text": text, "whole": not (above or below or lines[0].startswith("!") or _HELD.search(text)), **({"inside": True} if below else {})}


def send_box(pane_id, text):
    """Presses enter on `text`, which the box was just read to hold. True once it left the box."""
    send_keys(pane_id, "enter")
    return _until(False, pane_id, "".join(text.split())[-20:], SEEN_WAIT)


def clear_box(pane_id):
    """Empties a full box: (what stood there, whether it is empty now). A tall text shows only its end, so its rows are read
    as they come into view: the rule over the box counts the hidden ones, which numbers each row. It stops at a paste or an
    image, which would be lost, and leaves a text alone that he is inside of; "" when no key was pressed.
    ctrl+u takes a row's text or a line break each time and does nothing in an empty box or to a running turn, where ctrl+c
    would end Claude or the turn and esc would open the rewind menu."""
    seen, width, still, end = {}, 80, None, time.monotonic() + CLEAR_WAIT
    while time.monotonic() < end:
        got = _box(pane_id)
        if not got or got[2] or _HELD.search(" ".join(got[0])):
            break
        lines, above, _, width = got
        if got == still and time.monotonic() < again:
            time.sleep(0.05)  # the keys have not shown yet: pressing on would skip rows
            continue
        if seen and not above and not "".join(lines).replace("\xa0", " ").strip(" \u276f"):
            return _text([seen[i] for i in sorted(seen)], width), True
        for i, ln in enumerate(lines):
            seen.setdefault(above + i, ln)  # the first look at a row is the full one
        send_keys(pane_id, *["ctrl+u"] * (max(1, (len(lines) - 1) // 2) if above else 20))
        still, again = got, time.monotonic() + 0.6
    return _text([seen[i] for i in sorted(seen)], width) if seen else "", False


def _until(want, pane_id, tail, seconds):
    end = time.monotonic() + seconds
    while (got := _in_box(pane_id, tail)) is not want and time.monotonic() < end:
        time.sleep(0.1)
    return got is want


def submit(pane_id, text):
    """Type text into the pane as one message and see it leave the box. {'ok', 'status', 'error'}.

    Enter waits until the text shows in the box, and is pressed again while the text stays there: keys that
    reach a busy tab in one read count as a paste, whose enter is only a new line (2026-12-22, his answer sat
    unsent while the page said sent). Enter is never pressed unless the box shows this text, so it cannot
    answer a dialog.

    Typed, not pasted: each line goes in CHUNK-sized send-text calls with shift+enter between lines, then
    enter. One `agent prompt` or send-text of a long message arrives as a paste, which Claude Code collapses
    into a <pasted_content> block, so a strip answer would no longer start with "Report decisions"."""
    lines = [_CTRL.sub(" ", ln) for ln in text.replace("\r\n", "\n").replace("\t", "    ").split("\n")]  # a typed tab is dropped by Claude Code
    steps = []
    for i, line in enumerate(lines):
        if i:
            steps.append(["pane", "send-keys", pane_id, "shift+enter"])
        steps += [["pane", "send-text", pane_id, line[j:j + CHUNK]] for j in range(0, len(line), CHUNK)]
    for i, args in enumerate(steps):
        status, out = _exec(args, 10)
        if status != "ok":
            # after any step landed, part of the message may sit in the box: say so, send no keys to clear it
            # (a timed-out step may still land, and esc stops a running turn or opens the rewind menu)
            code = "sent_partly" if i else (_json(out).get("error") or {}).get("code", status)
            return {"ok": False, "status": status, "error": code}
    tail = "".join("".join(lines).split())[-20:]
    if _until(True, pane_id, tail, SEEN_WAIT):
        for _ in range(ENTERS):
            send_keys(pane_id, "enter")
            if _until(False, pane_id, tail, SENT_WAIT):
                return {"ok": True, "status": "ok", "error": ""}
            if _in_box(pane_id, tail) is None:
                break  # cannot see the box: no more enters
    return {"ok": False, "status": "timeout", "error": "sent_partly"}  # still in the box: never say sent


def send_keys(pane_id, *keys):
    """Key presses into the pane (herdr names, e.g. 'esc'). True on success."""
    return _exec(["pane", "send-keys", pane_id, *keys], 10)[0] == "ok"


def read(pane_id):
    """Recent terminal text of the pane ('' on any failure). herdr prints plain text here, not JSON."""
    status, out = _exec(["agent", "read", pane_id], 10)
    return out if status == "ok" else ""


DIM_RUN = re.compile(r"\x1b\[2m.*?(?=\x1b\[(?:0|22)?m|$)")
SGR = re.compile(r"\x1b\[[0-9;]*m")


def box_empty(pane_id, timeout=10):
    """True only when the pane's prompt box shows a bare prompt glyph and nothing typed (any failure or
    doubt is False, so the caller keeps its hold). Read with colour so the dim ghost text Claude Code
    draws in an empty box (the `Try "..."` placeholder, a prompt suggestion after a turn) is dropped:
    the plain read shows it as typed text, which held a Workbench click for 5 min (2026-11-23)."""
    status, out = _exec(["pane", "read", pane_id, "--source", "recent", "--format", "ansi", "--lines", "12"], timeout)
    if status != "ok":
        return False
    lines = [SGR.sub("", DIM_RUN.sub("", ln)).replace("\r", "") for ln in out.splitlines()]
    at = [i for i, ln in enumerate(lines) if ln.startswith("\u276f")]
    if not at:
        return False
    box = []
    for ln in lines[at[-1]:]:
        if ln.startswith("\u2500"):  # the rule under the box ends it
            break
        box.append(ln.replace("\u276f", "", 1).replace("\xa0", " ").strip())
    return not any(box)


def tab_create(cwd, env):
    """New unfocused Claude tab. Returns herdr's result (root_pane, tab) or None."""
    args = ["tab", "create", "--cwd", cwd, "--no-focus"]  # herdr's default focus is undocumented
    for k, v in {"HERDR_TAB": "claude", **(env or {})}.items():  # env may pick HERDR_TAB=codemode
        args += ["--env", f"{k}={v}"]
    return call(*args)


def tab_close(tab_id):
    return call("tab", "close", tab_id) is not None


def shell_tab(cmd, label):
    """New unfocused tab running `cmd` in bash (herdr-tab's HERDR_TAB_CMD), not Claude. herdr's result or None."""
    return call("tab", "create", "--cwd", "/tmp", "--label", label, "--no-focus", "--env", f"HERDR_TAB_CMD={cmd}")  # noqa: S108  # neutral cwd for the new tab, no file is created there

