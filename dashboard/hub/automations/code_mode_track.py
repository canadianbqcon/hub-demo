"""Code Mode tracker: measures Claude Code sessions, Code Mode (REPL tool) vs normal.

Spec: docs/specs/2026-11-24-code-mode-tracker-design.md. Read-only on transcripts.
Rows hold counts and constructed error kinds, never prompt or error text.

CLI:
    python3 code_mode_track.py --report [--days N]    # default 14
"""
import json
import os
import re
import socket
import statistics
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # dashboard/, for vault_path
from vault_path import vault_root  # noqa: E402

PROJECTS = Path.home() / ".claude" / "projects"
EDIT_TOOLS = {"Edit", "Write", "MultiEdit"}
MIN_AGE = 20 * 60  # a session touched in the last 20 minutes may still be live
# search, not match: an inner denial arrives wrapped, "Error: edit <path>: Permission denied for Edit: PreToolUse:Edit hook error: ..."
_HOOK = re.compile(r"\b([A-Za-z]{1,30}):([A-Za-z]{1,30}) hook error:\s*(.*)", re.S)
_TAG = re.compile(r"\[([A-Z][A-Z _-]{2,})\]")
_CAPS = re.compile(r"[A-Z]{2,}(?: [A-Z]{2,})*(?![A-Za-z])")  # lookahead: OSError is a class, not "OS"
_CLASS = re.compile(r"[A-Z][A-Za-z]{0,30}Error\b")
KIND_MAX = 40  # copied tag or caps phrase is cut here, so a kind can never carry a sentence


def machine_slug():
    return re.sub(r"[^a-z0-9-]", "-", socket.gethostname().lower())


def error_kind(text):
    """Built kind, never copied text: hook gate, leading ALL-CAPS phrase, error class, else unknown."""
    t = (text or "").strip()
    m = _HOOK.search(t)
    head, rest = (f"{m.group(1)}:{m.group(2)} hook", m.group(3).lstrip()) if m else ("", t)
    tag = _TAG.match(rest)
    if tag:
        label = f"[{tag.group(1)[:KIND_MAX].strip()}]"
    else:
        caps = _CAPS.match(rest)
        label = caps.group(0)[:KIND_MAX].strip() if caps else ""
    if head:
        return f"{head} {label}".strip()
    if label:
        return label
    cls = _CLASS.match(rest)
    return cls.group(0) if cls else "unknown"


def _n(v):
    return v if isinstance(v, int) and not isinstance(v, bool) else 0


def _text(x):
    return x if isinstance(x, str) else ""


def _read(path):
    """-> (row, lines_bad, turns, human). turns counts parseable user/assistant lines."""
    ids, seen = {}, set()
    row: dict[str, Any] = dict(session=path.stem, project=path.parent.name, first=None, last=None, code_mode=False,
               model_calls=0, input_tokens=0, output_tokens=0, max_ctx=0, edits=0, repl_calls=0,
               repl_errors={}, user_shell=0)
    human, bad, turns = False, 0, 0
    with open(path, errors="replace") as fh:
        for line in fh:
            if not line.strip():
                continue
            try:
                e = json.loads(line)
            except ValueError:
                bad += 1
                continue
            if not isinstance(e, dict):
                bad += 1
                continue
            # api-request-blob and other bookkeeping lines echo messages; only real turns count
            if e.get("type") not in ("user", "assistant"):
                continue
            ts = e.get("timestamp")
            if ts:
                row["first"] = row["first"] or ts
                row["last"] = ts
            m = e.get("message")
            if not isinstance(m, dict):
                continue
            turns += 1
            c = m.get("content")
            if m.get("role") == "user":
                o = e.get("origin")
                if isinstance(o, dict) and o.get("kind") == "human":
                    human = True
                texts = [c] if isinstance(c, str) else [b.get("text") for b in c if isinstance(b, dict)] if isinstance(c, list) else []
                row["user_shell"] += sum(1 for t in texts if _text(t).startswith("<bash-input>"))
            if m.get("role") == "assistant":
                u, mid = m.get("usage"), m.get("id")
                # id-less calls are counted each time; only a real id can repeat across lines
                if m.get("model") != "<synthetic>" and isinstance(u, dict) and not (isinstance(mid, str) and mid in seen):
                    if isinstance(mid, str):
                        seen.add(mid)
                    ctx = sum(_n(u.get(k)) for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))
                    row["model_calls"] += 1
                    row["input_tokens"] += ctx
                    row["output_tokens"] += _n(u.get("output_tokens"))
                    row["max_ctx"] = max(row["max_ctx"], ctx)
            if not isinstance(c, list):
                continue
            for b in c:
                if not isinstance(b, dict):
                    continue
                bid, uid = b.get("id"), b.get("tool_use_id")
                if b.get("type") == "tool_use" and isinstance(bid, str) and bid not in ids:
                    nm = _text(b.get("name"))
                    ids[bid] = nm
                    if nm == "REPL":
                        row["repl_calls"] += 1
                    elif nm in EDIT_TOOLS:
                        row["edits"] += 1
                elif b.get("type") == "tool_result" and b.get("is_error") and isinstance(uid, str) and ids.get(uid) == "REPL":
                    s = b.get("content")
                    s = s if isinstance(s, str) else " ".join(_text(x.get("text")) for x in s if isinstance(x, dict)) if isinstance(s, list) else ""
                    k = error_kind(s)
                    row["repl_errors"][k] = row["repl_errors"].get(k, 0) + 1
    row["code_mode"] = row["repl_calls"] > 0
    return row, bad, turns, human


def parse(path):
    """-> (row or None, lines_bad). None when no prompt has origin.kind == human."""
    row, bad, _, human = _read(path)
    return (row if human else None), bad


def scan(days=14, now=None, root=PROJECTS):
    """-> (rows, parse_skipped, lines_bad). Window is file mtime (epoch, so UTC) within days, older than 20 min."""
    now = time.time() if now is None else now
    rows, skipped, bad = [], 0, 0
    for p in sorted(root.glob("*/*.jsonl")):  # top level only, so subagents are skipped
        age = now - p.stat().st_mtime
        if age > days * 86400 or age < MIN_AGE:
            continue
        row, b, turns, human = _read(p)
        bad += b
        if not turns:
            skipped += 1  # format drift: nothing parseable
        elif human:
            rows.append(row)
    return rows, skipped, bad


def _kinds(rows):
    kinds = {}
    for r in rows:
        for k, n in r["repl_errors"].items():
            kinds[k] = kinds.get(k, 0) + n
    return kinds


_ROW_KEYS = {"session": str, "code_mode": bool, "model_calls": int, "repl_errors": dict}


def _valid(r):
    """A stored row the job can use; anything else is dropped on load rather than failing every run."""
    return isinstance(r, dict) and all(isinstance(r.get(k), t) for k, t in _ROW_KEYS.items()) \
        and all(isinstance(r.get(f), int) for f in ("input_tokens", "output_tokens", "edits", "max_ctx", "user_shell")) \
        and all(isinstance(k, str) and len(k) <= 120 and isinstance(n, int) for k, n in r["repl_errors"].items())


def report(rows, days):
    out = [f"Code Mode vs normal, last {days} days (descriptive, not causal)"]
    for label, grp in (("code mode", [r for r in rows if r["code_mode"]]), ("normal", [r for r in rows if not r["code_mode"]])):
        if not grp:
            out.append(f"{label}: n=0 sessions")
            continue
        out.append(f"{label}: n={len(grp)} sessions")
        for f in ("model_calls", "input_tokens", "output_tokens", "edits", "max_ctx", "user_shell"):
            v = [r[f] for r in grp]
            out.append(f"  {f:14} median {statistics.median(v):>12,.0f}  range {min(v):,} to {max(v):,}")
    kinds = _kinds(rows)
    out.append("code mode error kinds:")
    out += [f"  {n:3}  {k}" for k, n in sorted(kinds.items(), key=lambda x: -x[1])] or ["  none"]
    return "\n".join(out)


def _ts(s):
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    except (AttributeError, ValueError):
        return None


def _write_atomic(path, text):
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text)
    os.replace(tmp, path)


def _median(rows, f):
    return statistics.median(r[f] for r in rows) if rows else 0


def _weekly_body(rows):
    cm = [r for r in rows if r["code_mode"]]
    nm = [r for r in rows if not r["code_mode"]]
    out = [f"{len(cm)} code mode sessions in the last 7 days ({len(nm)} normal). Median per session, code mode vs normal:"]
    out += [f"- {f}: {_median(cm, f):,.0f} vs {_median(nm, f):,.0f}" for f in ("model_calls", "edits", "input_tokens")]
    kinds = _kinds(rows)
    out.append("Error kinds: " + (", ".join(f"{k} {n}" for k, n in sorted(kinds.items(), key=lambda x: -x[1])) or "none"))
    out.append("Detail: `python3 automations/code_mode_track.py --report --days 7`")
    return "\n".join(out)


def run(now=None, root=PROJECTS, vault=None):
    """Scan, merge into the stored rows, park new error kinds and the weekly review, write both files."""
    import tasks  # lazy, so tests can swap it
    now = time.time() if now is None else now
    vault = Path(vault) if vault else Path(vault_root())
    slug = machine_slug()
    rows_p = vault / "log" / f"code-mode-sessions-{slug}.jsonl"
    state_p = vault / "log" / f"code-mode-track-state-{slug}.json"
    rows_p.parent.mkdir(parents=True, exist_ok=True)

    merged: dict[str, Any] = {}
    if rows_p.exists():
        for line in rows_p.read_text(errors="replace").splitlines():
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if _valid(r):
                merged[r["session"]] = r
    scanned, skipped, bad = scan(14, now, root)
    for r in scanned:
        old = merged.get(r["session"])
        if not old or r["model_calls"] >= old["model_calls"]:
            merged[r["session"]] = r
    rows = list(merged.values())

    # only a missing state file seeds; a corrupt one re-parks known kinds (visible) instead of hiding new ones
    seeding = not state_p.exists()
    try:
        state = json.loads(state_p.read_text(errors="replace"))
    except (OSError, ValueError):
        state = {}
    state = state if isinstance(state, dict) else {}
    sk = state.get("seen_kinds")
    seen = {k for k in sk if isinstance(k, str)} if isinstance(sk, list) else set()
    lw = state.get("last_week")
    last_week = lw if isinstance(lw, str) else ""

    by_kind = {}
    for r in rows:
        for k in r["repl_errors"]:
            by_kind.setdefault(k, []).append(r)
    kinds = set(by_kind)

    dt = datetime.fromtimestamp(now, timezone.utc)
    iso = dt.isocalendar()
    week = f"{iso[0]}-W{iso[1]:02d}"
    monday = (dt - timedelta(days=dt.weekday())).strftime("%Y-%m-%d")

    parked, failed, seeded, new_kinds = [], [], [], []
    if seeding:
        seen, seeded, last_week = kinds, sorted(kinds), week
    else:
        open_names = {str(t.get("name") or "").lower() for t in tasks.list_active()}

        def park(title, desc):
            if title.lower() not in open_names:
                tasks.add(title, section="loose ends", description=desc)
                open_names.add(title.lower())
                parked.append(title)

        for k in sorted(kinds - seen):
            new_kinds.append(k)
            if k == "ShellError":
                seen.add(k)
                continue
            hit = by_kind[k]
            ids = ", ".join(r["session"][:8] for r in hit)
            n = sum(r["repl_errors"][k] for r in hit)
            try:
                park(f"Code mode hit a new problem: {k}",
                     f"{n} errors in sessions {ids}. Detail: `python3 automations/code_mode_track.py --report --days 14`")
                seen.add(k)
            except Exception as e:  # stays out of seen so the next run retries
                failed.append(f"{k}: {type(e).__name__}")

        week_rows = [r for r in rows if (_ts(r.get("last")) or 0) >= now - 7 * 86400]
        if week > last_week and any(r["code_mode"] for r in week_rows):
            try:
                park(f"Review code mode sessions, week of {monday}", _weekly_body(week_rows))
                last_week = week
            except Exception as e:
                failed.append(f"weekly: {type(e).__name__}")
        elif week > last_week:
            last_week = week  # no code mode this week; the week is done either way

    _write_atomic(rows_p, "".join(json.dumps(r) + "\n" for r in sorted(rows, key=lambda r: r["session"])))
    _write_atomic(state_p, json.dumps({"seen_kinds": sorted(seen), "last_week": last_week}))
    cm = sum(1 for r in rows if r["code_mode"])
    outcome = f"{len(rows)} sessions ({cm} code mode), {len(new_kinds)} new kinds, {len(parked)} parked"
    if seeded:
        outcome += f", seeded {len(seeded)} kinds: {', '.join(seeded)}"
    if failed:
        outcome += f", park failed: {'; '.join(failed)}"
    return dict(status="failed" if failed else "ok", sessions=len(rows), code_mode=cm, new_kinds=new_kinds,
                seeded_kinds=seeded, parked=parked, parse_skipped=skipped, lines_bad=bad, outcome=outcome)


if __name__ == "__main__":
    args = sys.argv[1:]
    days = int(args[args.index("--days") + 1]) if "--days" in args else 14
    if "--report" in args:
        rows, skipped, bad = scan(days)
        print(report(rows, days))
        print(f"parse_skipped={skipped} lines_bad={bad}")
    else:
        print(__doc__)
