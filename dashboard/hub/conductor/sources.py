"""Work-item sources for the conductor. scan() is read-only and keyed, so a
re-scan yields the same keys; store.ingest() ignores keys it already holds.

Keys: wb:<decision id>, wb-answers:<slug>:<seq> (the newest topic-or-interview row per build, settled TOPIC_SETTLE_S), mark:<folder>:<hash of its actionable marks>, handoff:<file>, task:<task_key>,
chain:<name>:<run>:<seq>, burn:<run>:<job id> (Task 11), merge:<merge id>:<n> (the Merges tab Run).
`vault` is a parameter: workbench.db, tasks.db, data/marks and .handoff all hang
off it. `conn` (conductor.db) is accepted for the later chain and burn sources;
the four sources here do not need it.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import sys
import time
import logging
from collections import namedtuple
from pathlib import Path

_HUB = Path(__file__).resolve().parents[1]
for _p in (_HUB, _HUB.parent):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))
from marks import store as marks_store  # noqa: E402
from sqlite_helpers import note_failure, note_ok  # noqa: E402

log = logging.getLogger("conductor")
Item = namedtuple("Item", "source key kind prompt slug file owner_pid", defaults=(None,))


def _ro(path):
    """Read-only connection, or None when the file is absent."""
    path = Path(path)
    if not path.is_file():
        return None
    c = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=10)
    c.row_factory = sqlite3.Row
    return c


def frontmatter(path: Path) -> dict:
    """Same parse as relay.frontmatter (.claude/skills/relay/relay.py)."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return {}
    m = re.match(r"---\n(.*?)\n---", text, re.S)
    if not m:
        return {}
    out = {}
    for line in m[1].splitlines():
        k, _, v = line.partition(":")
        out[k.strip()] = v.split("#")[0].strip().strip('"')
    return out


def _alive(pid) -> bool:
    try:
        os.kill(int(pid), 0)
    except (ValueError, TypeError, ProcessLookupError):
        return False
    except PermissionError:
        return True
    return True


# Newest row per (build_slug, kind) overall, then the host and window tests: a newer Mac row
# supersedes an older PC one, and an old newest row hides an earlier one, never the reverse.
# Mark rows belong to the marks source; topic and interview rows are one stream (the topic query
# in _workbench), so the closing click's interview row settles with the burst. Every verdict is listed.
_NEWEST = (
    "SELECT d.*, CAST(strftime('%s', d.decided_at) AS INTEGER) AS t FROM decisions d "
    "WHERE d.kind NOT IN ('mark', 'topic', 'interview') AND d.seq = "
    "(SELECT MAX(seq) FROM decisions WHERE build_slug=d.build_slug AND kind=d.kind)"
)
# ponytail: short on purpose. A burst needs no long settle: while the owner works on the first wake,
# later clicks are held ("owner is working") and each newer seq drops the older queued key, so they
# land as one batch at its next idle. 60 s made the first answer wait a minute past his last click (2026-12-09).
TOPIC_SETTLE_S = 5
WINDOW_S = 86400     # older rows never open tabs (the window _closes uses)


def _workbench(vault, host, now=None):
    c = _ro(Path(vault) / "data" / "workbench.db")
    if c is None:
        return []
    try:
        rows = c.execute(_NEWEST).fetchall()
        topics = c.execute(
            "SELECT d.*, CAST(strftime('%s', d.decided_at) AS INTEGER) AS t FROM decisions d "
            "WHERE d.kind IN ('topic', 'interview') AND d.seq = "
            "(SELECT MAX(seq) FROM decisions WHERE build_slug=d.build_slug AND kind IN ('topic', 'interview'))").fetchall()
    finally:
        c.close()
    now = now or time.time()

    def grading(slug):
        # Forge purpose-book grading cards get the Forge prompt (answers, reply, handled).
        try:
            p = Path(vault) / "data" / "workbench" / "interviews" / f"{slug}.json"
            return json.loads(p.read_text(encoding="utf-8")).get("kind") == "grading"
        except (OSError, ValueError, AttributeError):
            return False

    def forge(slug):
        return (f"Forge grading card {slug}: he clicked on it. Follow forge/CLAUDE-items-and-runes.md "
                f"'Answering a grading card': run python3 forge/purposes.py answers {slug} from dashboard/hub "
                "and handle every line.")

    out = []
    for r in rows:
        if r["origin_host"] != host or r["t"] is None or now - r["t"] > WINDOW_S:
            continue
        # the plan's Approve writes this spec row too (workbench/api.py api_decide): one click, one item, the plan's
        if (r["kind"], r["verdict"], r["comment"]) == ("spec", "approved", "approved with the plan"):
            continue
        if grading(r["build_slug"]):
            prompt = forge(r["build_slug"])
        else:
            prompt = f"Workbench decision for {r['build_slug']}: kind {r['kind']}, verdict {r['verdict']}."
            if r["comment"]:
                prompt += f" Comment: {r['comment']}"
        out.append(Item("wb", f"wb:{r['id']}", "decision", prompt, r["build_slug"], r["doc_path"]))
    for r in topics:
        if r["origin_host"] != host or r["t"] is None or not TOPIC_SETTLE_S <= now - r["t"] <= WINDOW_S:
            continue
        slug = r["build_slug"]
        prompt = forge(slug) if grading(slug) else (
            f"Workbench interview {slug}: he clicked on it. Run cli.py answers {slug} <cursor from your pending file, "
            f"0 if none> and cli.py interview {slug} and act on what changed (interview.md \"Live answers\").")
        out.append(Item("wb", f"wb-answers:{slug}:{r['seq']}", "decision", prompt, slug, r["doc_path"]))
    return out


def still_newest(conn_wb, decision_id) -> bool:
    """True when decision_id is still the highest-seq row for its (build_slug, kind)."""
    r = conn_wb.execute("SELECT build_slug, kind, seq FROM decisions WHERE id=?", (decision_id,)).fetchone()
    if r is None:
        return False
    top = conn_wb.execute("SELECT MAX(seq) FROM decisions WHERE build_slug=? AND kind=?", (r[0], r[1])).fetchone()[0]
    return r[2] == top


def _marks(vault, host):
    """One item per folder (F9): `/marks <folder>` works every mark in it. The key hashes the folder's
    actionable marks, so a new mark or a second send-back is a new item, not the delivered one.
    Marks an open handoff still names are left for the tab that resumes it (F15)."""
    root = Path(vault) / "data" / "marks"
    held = marks_store.handoff_held(handoff_dir=Path(vault) / ".handoff")
    out = []
    for s in marks_store.list_sessions(root=root):
        name = s["session"]
        if name.split("-", 4)[-1] != host:  # folder machine, as add_mark recovers it
            continue
        def live(m):
            return m.get("owner") and marks_store.lane_alive(m["owner"])
        free = [m for m in s["marks"] if (name, int(m["n"])) not in held]
        # new (open) marks nobody works yet: one item for the folder
        tags = [str(m["n"]) for m in free if m.get("status") == "open" and not live(m)]
        # sent back (fixing with a reply): to the live tab that owns it, else with the folder
        backs = [m for m in free if m.get("status") == "fixing" and m.get("reply")]
        tags += [f"{m['n']}:{m['reply']}:{m.get('sent_at')}" for m in backs if not live(m)]
        if tags:
            h = hashlib.sha1("\n".join(tags).encode(), usedforsecurity=False).hexdigest()[:8]
            out.append(Item("mark", f"mark:{name}:{h}", "mark", f"/marks {name}", name, str(root / name)))
        for m in backs:
            if pid := (m.get("owner") and marks_store.live_pid(m["owner"])):  # a resumed tab's new pid
                h = hashlib.sha1(f"{m['reply']}:{m.get('sent_at')}".encode(), usedforsecurity=False).hexdigest()[:8]
                out.append(Item("mark", f"mark:{name}:{m['n']}:{h}", "mark", f"/marks {name}", name,
                                str(root / name), pid))
    return out


CLOSE_SETTLE_S = 90  # his Closes land a few seconds apart: one wake per batch, not per click


def _closes(vault, host, now=None):
    """His Close clicks on a walk wake the live tab that walked it, so its report's Waiting line is
    rewritten instead of staying on screen after he dealt with it (2026-12-07). One item per
    (walk, tab), keyed on the newest close, listed once the closes have settled; a newer close
    re-keys a still queued item, which tick() then drops. decide() stamps the tab as snapshot.wake
    only on his Hub clicks, so a close Claude ran itself wakes nobody."""
    c = _ro(Path(vault) / "data" / "workbench.db")
    if c is None:
        return []
    try:
        rows = c.execute(
            "SELECT id, build_slug, choice, snapshot, CAST(strftime('%s', decided_at) AS INTEGER) AS t "
            "FROM decisions WHERE kind='mark' AND verdict='approved' AND origin_host=? "
            "AND decided_at > datetime('now', '-1 day') ORDER BY seq", (host,)).fetchall()
    finally:
        c.close()
    now = now or time.time()
    batches = {}
    for r in rows:
        try:
            wake = json.loads(r["snapshot"] or "{}").get("wake")
        except ValueError:
            continue
        if isinstance(wake, dict) and str(wake.get("pid", "")).isdigit():
            batches.setdefault((r["build_slug"], int(wake["pid"])), []).append((r, wake))
    out = []
    for (walk, pid), b in batches.items():
        last, wake = b[-1]
        # the tab that walked it, or the one that resumed its session after a restart (2026-12-15)
        if now - last["t"] < CLOSE_SETTLE_S or not (to := marks_store.live_pid(wake)):
            continue
        ns = ", ".join(f"#{r['choice']}" for r, _ in b)
        prompt = (f"Workbench: he closed mark {ns} on walk {walk}. Your last report's Waiting line is stale. "
                  "Run `M waiting` (/marks skill: M = marks/cli.py) and end on a fresh short report: Required carries exactly what "
                  "it prints, or none when it prints nothing. Do no other work.")
        out.append(Item("close", f"close:{walk}:{pid}:{last['id']}", "click", prompt, walk, None, to))
    return out


def _launched(proc="/proc"):
    """Every live process command line, NUL-joined. A tab /handoff's spawn.sh opened carries
    `Resume from .handoff/<file>` in argv (vsterm, then bash -lic, then claude) for the seconds
    before it fills owner_pid; opening another tab in that window gave two resumers (2026-11-17)."""
    out = []
    for p in Path(proc).glob("[0-9]*/cmdline"):
        try:
            out.append(p.read_bytes().replace(b"\0", b" ").decode(errors="ignore"))
        except OSError:
            continue
    return "\0".join(out)


WRITER_GRACE_S = 600  # spawn.sh gives its resume tab 10 min to claim before it says "not picked up"


def _writer_delivering(fm, f, proc):
    """The session that wrote this handoff (handed_from) is a live claude and the file is fresh: its
    spawn.sh tab, or its own /clear resume, is seconds away. The argv check below starts only once
    spawn.sh runs, and a tick in the ~7 s between the Write and spawn.sh opened a second resumer
    (2026-11-22, jc-recipe-book-sync). Past the grace, a stalled delivery is the conductor's to open."""
    pid = fm.get("handed_from", "")
    if not pid.isdigit():
        return False
    try:
        live = (Path(proc) / pid / "comm").read_text().strip() == "claude"
        return live and time.time() - f.stat().st_mtime < WRITER_GRACE_S
    except OSError:
        return False


def _handoffs(vault, proc="/proc"):
    out = []
    launched = None
    for f in sorted((Path(vault) / ".handoff").glob("*.md")):
        fm = frontmatter(f)
        # relay-pending legs of a chain are the chain source's, never this one's; a chain handoff
        # released to unresumed (chain ended, broken or capped) is his to resume, not auto-opened (F3)
        if (fm.get("status") != "unresumed" or fm.get("chain")
                or (fm.get("owner_pid") and _alive(fm["owner_pid"]))
                or _writer_delivering(fm, f, proc)):
            continue
        if launched is None:
            launched = _launched(proc)
        if f"Resume from .handoff/{f.name}" in launched:  # spawn.sh's tab is starting: it owns this one
            continue
        out.append(Item("handoff", f"handoff:{f.name}", "handoff", f"Resume from .handoff/{f.name}",
                        fm.get("slug") or f.stem, str(f)))
    return out


def _tasks(vault):
    db = Path(vault) / "data" / "tasks.db"
    c = _ro(db)  # same filter as /burn tasks leg 1
    if c is None:
        return []
    try:
        rows = c.execute("SELECT task_key, title FROM tasks WHERE status='open' "
                         "AND input_level='none' AND blocked=0 ORDER BY id").fetchall()
    except sqlite3.OperationalError as exc:
        # This scan runs all night, so it sees a broken tasks.db first (Bug 7:
        # 1586 failures here while nothing else asked) and counts toward the restart.
        note_failure(str(db), exc)
        raise
    finally:
        c.close()
    note_ok(str(db))
    # a task burn armed is burn's job (burn's own sources skip tasks the conductor holds)
    armed = set()
    for f in (Path(vault) / ".claude" / ".burn").glob("*.armed.json"):
        try:
            armed.add(json.loads(f.read_text())["job"])
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return [Item("task", f"task:{r['task_key']}", "task", f"Planner task {r['task_key']}: {r['title']}",
                 r["task_key"], None) for r in rows if f"task-{r['task_key']}" not in armed]


def _chains(vault, conn):
    """Next leg of every registered, still running conductor chain whose previous leg wrote its
    relay-pending handoff. The relay tracker stays the authority: a leg that already has an
    identity (claimed) is not an item. Key chain:<name>:<run>:<seq>: without the run, a second
    chain of the same name met the first one's done rows and its next leg never opened (2026-12-21)."""
    if conn is None:
        return []
    out = []
    for name, tp in conn.execute("SELECT name, tracker_path FROM chains WHERE state='active'").fetchall():
        try:
            t = json.loads(Path(tp).read_text())
        except (OSError, ValueError):
            continue
        if t.get("status") != "running" or t.get("driver") != "conductor":
            continue
        for f in sorted((Path(vault) / ".handoff").glob("*.md")):
            fm = frontmatter(f)
            if (fm.get("status") != "relay-pending" or fm.get("chain") != name
                    or fm.get("chain_run") != t.get("run") or not fm.get("chain_seq", "").isdigit()):
                continue
            seq = int(fm["chain_seq"]) + 1
            leg = next((lg for lg in t["legs"] if lg["seq"] == seq), None)
            if leg is None or leg.get("state") != "queued":
                continue
            rel = f.relative_to(vault).as_posix()
            # same first prompt relay.py wait gives, plus the claim the leg runs itself
            prompt = (f"Resume from `{rel}`. Relay leg {seq} of chain `{name}`: follow the /relay skill's "
                      f"leg loop (cap {t['cap_tokens']} tokens). First run "
                      f"`python3 .claude/skills/relay/relay.py claim {name} {seq} {rel} --owner-pid` to claim the handoff.")
            out.append(Item("chain", f"chain:{name}:{t['run']}:{seq}", "chain", prompt, name, str(f)))
    return out


def _burn(vault):
    """Jobs burn armed: `ledger.py arm` writes <vault>/.claude/.burn/<run>.<job>.armed.json (burn is the
    only writer; this source only reads, so items keep one writer, the conductor). The job's worktree
    (item.file) is the tab's cwd. A job whose worktree already holds .burn-done, or whose file burn
    removed on finalize, is not offered again."""
    out = []
    for f in sorted((Path(vault) / ".claude" / ".burn").glob("*.armed.json")):
        try:
            a = json.loads(f.read_text())
            run, job, cwd, prompt = a["run"], a["job"], a["cwd"], a["prompt"]
        except (OSError, ValueError, KeyError, TypeError):
            continue
        if not Path(cwd).is_dir() or (Path(cwd) / ".burn-done").exists():
            continue
        out.append(Item("burn", f"burn:{run}:{job}", "burn", prompt, run, cwd))
    return out


def _merges(vault, host):
    """The Run the Merges tab queued on this machine (merges/api.py run()): without a source listing it,
    tick() drops a never-tried queued row. Lists only the latest key of a still running merge."""
    out = []
    for f in sorted((Path(vault) / "data" / "merges").glob("*.json")):
        try:
            r = json.loads(f.read_text())
            if r.get("status") == "running" and r.get("run_host") == host and r.get("run_key"):
                out.append(Item("merge", r["run_key"], "click", f"/merge --rulings {r['id']}", r["id"], None))
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue
    return out


def scan(vault, host, conn=None) -> list[Item]:
    """Every source's items; one source that raises is logged and skipped, never the whole scan (F13)."""
    out = []
    for fn in (lambda: _workbench(vault, host), lambda: _marks(vault, host), lambda: _closes(vault, host),
               lambda: _handoffs(vault),
               lambda: _tasks(vault), lambda: _chains(vault, conn), lambda: _burn(vault), lambda: _merges(vault, host)):
        try:
            out += fn()
        except Exception:
            log.exception("conductor: a source scan failed")
    return out
