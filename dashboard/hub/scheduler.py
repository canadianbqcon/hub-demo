"""
Hub-hosted headless skill scheduler.

Fires vault skills via `claude -p "/skill"` on a schedule, run from the vault
root so the vault CLAUDE.md + skills load, as non-blocking background children,
guarded by an atomic flock so a scheduled run never races a live local session.
No auto-retry: a failed run logs its outcome and exits.

The schedule is data-driven from scheduler-config.json (ships empty — the user
decides which skills run, at which times, and which machine owns the schedule).

Safety boundary (load-bearing):
  /email and /finance perform their external writes via Bash-run Python (the Google
  API client and the book module), NOT via Claude Code tools. So Claude Code's
  --disallowedTools cannot deny "the Gmail modify scope" or "the book write
  endpoint" — there is no such tool to deny, and denying Bash outright also
  breaks reading. The only enforceable draft-only boundary is read-only
  CREDENTIALS. Until a read-only credential profile is configured for an
  irreversible skill, this scheduler REFUSES to launch it (code-enforced, not a
  prompt instruction). Read-only skills (e.g. a briefing build that only writes
  reversible vault files) run to completion unattended.

Cross-machine overlap (PC Hub firing while a live Mac session exists) is not
solvable by a vault lock — the machines sync manually and rarely, and the race
is on the shared auth token, not vault state. It is handled by single-writer
discipline: only the machine that holds the wheel (wheel.holds()) runs the schedule.
"""

import contextlib
import fcntl
import json
import logging
import os
import re
import signal
import subprocess
import sys
import threading
import urllib.request
from datetime import datetime
from pathlib import Path

import demo_views
import wheel
import window_chain
import limit_wake
from finances import shift_calendar
from vault_path import vault_root

logger = logging.getLogger(__name__)

HUB_DIR = Path(__file__).resolve().parent
CODE_DIR = HUB_DIR.parents[1]  # the vault-code repo root
CONFIG_PATH = HUB_DIR / "scheduler-config.json"

VAULT = Path(vault_root())
LOCK_PATH = VAULT / ".pending" / "scheduler.lock"
RUN_LOG = VAULT / "log" / "scheduler-runs.jsonl"
# Every lock a job can hold; a handover waits on all of them. Test-checked against the code.
LOCK_PATHS = [LOCK_PATH] + [VAULT / ".pending" / f"{n}.lock" for n in (
    "transit-reload", "gmail-lane", "voice-memo", "news-digest", "file-sort",
    "downloads-tidy", "demo-refresh", "clash-patch", "clash-meta", "clash-gamedata", "forge-rebake", "ups-track", "forge-purposes", "chess-refresh", "armory-prices", "speed-check", "book-sync", "temp-cycle")]
# Jobs that can run for hours get their own worker thread (and their own lock), never a seat in the
# slot's sequential batch: forge-rebake's ~4 h week1 bake at the head of 06:00 held orders-scan,
# owed-payments, file-sort and /job-sweep behind it, and a Hub restart mid-bake lost them all for
# the day (2026-11-25..27).
SOLO_JOBS = {"forge-rebake", "speed-check"}
# The notify sources the machine without the wheel still reconciles (Tasks 9 and 12 add them).
NON_HOLDER_SOURCES = ("wheel", "merges")
# Skill jobs running as a child process, by skill: {"name", "pid", "since"}. The wheel API reads it to
# stop one at "hand over now"; "interrupted" is set there so the runner leaves the run record to it.
# In-process jobs (_locked_run) never appear: they cannot be signalled.
RUNNING = {}

# Absolute path to the claude binary. The systemd unit's minimal PATH may not
# include ~/.local/bin, so resolve it explicitly rather than relying on PATH.
CLAUDE_BIN = os.environ.get("CLAUDE_BIN", str(Path.home() / ".local" / "bin" / "claude"))

# Skills whose only side effects are reversible vault-file writes are safe to run
# to completion unattended. Irreversible skills take external actions (a Gmail
# modify, a book write) and are gated — see _enforce_boundary.
#
# Note the asymmetry: /email CAN be made credential-read-only (a gmail.readonly
# token; services.gmail() returns it under VAULT_HEADLESS_READONLY=1, so writes
# 403). /finance CANNOT — it writes book.db directly, so there is no read-only
# credential to hand it. Until a read-only profile exists, /finance has no
# satisfiable readonly_cred_profile and stays blocked.
IRREVERSIBLE_SKILLS = {"/email", "/gmail", "/finance"}  # /gmail kept: old name of /email

POLL_SECONDS = 30  # check twice a minute so an HH:MM slot is never missed


def _now():
    # Wall-clock read isolated here so tests can monkeypatch it.
    return datetime.now()


def load_config():
    """Read scheduler-config.json. Missing file -> an empty, inert schedule."""
    if not CONFIG_PATH.exists():
        return {"jobs": []}
    with open(CONFIG_PATH) as fh:
        cfg = json.load(fh)
    cfg.setdefault("jobs", [])
    return cfg


def job_may_start():
    """The wheel is ours and no handover is draining. Checked before a lock and again after."""
    return wheel.holds() and wheel.local_state().get("state") != "releasing"


def _refresh_seen():
    """First tick after boot: fetch origin's wheel record and keep it if it outranks ours, so a machine
    taken over while it was down runs no job before vault-autosync steps it down. Offline: leaves it."""
    try:
        from wheel import api
        vault = wheel.default_vault()
        api._fetch(vault)
        o = api._origin_record(vault)
        own = wheel.read_record(vault / "data" / "wheel.json")
        if o and own and wheel.outranks(o[0], own):
            wheel._atomic_write(vault / "data" / "wheel-seen.json", o[0])
    except Exception:
        logger.exception("wheel seen refresh failed")


def _wheel_skip(base):
    rec = {**base, "status": "skipped", "mode": "wheel", "outcome": "skipped: wheel"}
    _write_run_record(rec)
    return rec


def _enforce_boundary(job):
    """Return (allowed: bool, reason: str) for an irreversible skill.

    The draft-only guarantee is a credential boundary, not a flag. An
    irreversible skill may run only if the job declares a read-only credential
    profile that actually exists on disk. Absent that, refuse — this is the
    code-level enforcement of "no irreversible action unattended."
    """
    skill = job.get("skill")
    if skill not in IRREVERSIBLE_SKILLS:
        return True, "read-only skill"
    profile = job.get("readonly_cred_profile")
    if not profile:
        return False, (
            f"{skill} is irreversible and no readonly_cred_profile is configured; "
            "refusing to run it unattended (would risk an external write with no "
            "human in the loop)"
        )
    if not Path(profile).exists():
        return False, f"{skill} readonly_cred_profile {profile!r} does not exist on disk"
    return True, f"{skill} gated to read-only credentials at {profile}"


def _write_run_record(record):
    RUN_LOG.parent.mkdir(parents=True, exist_ok=True)
    with open(RUN_LOG, "a") as fh:
        fh.write(json.dumps(record) + "\n")


def _gmail_drafts_dir():
    # Computed from the module global VAULT at call time so tests that reassign
    # scheduler.VAULT are honored (same pattern as LOCK_PATH/RUN_LOG).
    return VAULT / "log" / "gmail-drafts"


def _backfill_gmail_draft_if_missing(started):
    """Guarantee a successful draft-only /email run ALWAYS leaves a surfaceable
    artifact, so Sam is always notified the run happened.

    The SessionStart hook (vault-gmail-draft-surface.py) nudges Sam only when
    a *.json draft sits in log/gmail-drafts/. A headless run is *supposed* to
    write that draft — but that depended on the model taking the draft-only
    branch. If it instead ran the interactive flow and stopped at the unmanned
    confirm gate (which is exactly what happened 2026-06-29), no draft was written
    and the run was silent. A notification guarantee must not hinge on LLM
    compliance. So: if this run produced no fresh draft, the scheduler writes a
    fallback stub itself — deterministic Python, runs regardless of what the model
    did. The interactive review flow recognizes the fallback schema and runs a
    fresh triage rather than trying to act on empty decisions.

    Returns the stub Path if one was written, else None.
    """
    ddir = _gmail_drafts_dir()
    ddir.mkdir(parents=True, exist_ok=True)
    cutoff = started.timestamp() - 2  # small clock-skew epsilon
    produced = any(
        p.stat().st_mtime >= cutoff for p in ddir.glob("*.json")
    )
    if produced:
        return None
    stamp = started.strftime("%Y-%m-%dT%H-%M-%S")
    stub = ddir / f"{stamp}.json"
    if stub.exists():  # same-second collision guard
        stub = ddir / f"{stamp}-fallback.json"
    stub.write_text(json.dumps({
        "schema": "gmail-draft-fallback",
        "generated_by": "scheduler-backfill",
        "run_started": started.isoformat(),
        "note": (
            "Headless /email run completed but emitted no structured draft (it did "
            "not take the draft-only branch). The inbox was NOT pre-classified into "
            "this file. Running /email will surface this, archive the empty stub, "
            "and run a fresh interactive triage."
        ),
        "decisions": [],
    }, indent=2))
    return stub


def _already_ran(skill_or_job, scheduled_time, day, *, _record_key="skill"):
    """Dedupe across service restarts: was this skill/job+slot already logged today?

    _record_key selects which JSON field in the run log to match against
    skill_or_job. Defaults to "skill" so existing callers are unchanged.
    Python jobs pass _record_key="job" because their records carry "job":
    "<name>" rather than a "skill" field.
    """
    for r in _all_runs():
        if (
            r.get(_record_key) == skill_or_job
            and r.get("scheduled_time") == scheduled_time
            and (r.get("date") or "").startswith(day)
        ):
            return True
    return False


def _locked_run(name, job, work, lock_path=None):
    """Run an LLM-free Python job under the same flock as run_skill, and log it.

    `work` returns the job-specific fields to merge into the run record. It is
    never handed the lock, and it must never shell out to `claude` — the whole
    point of these jobs is removing the LLM from the unattended path.
    `lock_path` gives a job its own lock, so /job-sweep holding the shared one
    never skips it (the API lanes), or so its own waiting never skips the others (book-sync).
    """
    started = _now()
    base = {"job": name, "scheduled_time": job.get("time", ""), "date": started.isoformat()}
    if not job_may_start():
        return _wheel_skip(base)
    lock_path = Path(lock_path or LOCK_PATH)
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    lock_fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o644)
    try:
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            rec = {
                **base,
                "status": "skipped",
                "mode": "locked",
                "outcome": "another run or live session holds the lock",
            }
            _write_run_record(rec)
            return rec
        if not job_may_start():  # the state can flip while we waited for the lock
            return _wheel_skip(base)
        try:
            rec = {**base, **work()}
        except Exception as exc:
            # A failing job must still leave a record; no auto-retry, same as run_skill.
            logger.exception("scheduled job %s failed", name)
            rec = {**base, "status": "failed", "outcome": f"{type(exc).__name__}: {exc}"}
        _write_run_record(rec)
        return rec
    finally:
        os.close(lock_fd)


def run_shift_sync_job(job):
    """Resync scheduled work shifts from Google Calendar, then double-check them.

    Reads the calendar (read-only) and replaces the future rows of
    earnings_scheduled_shifts, which is what the earnings forecast prices
    against. The only write is to a local SQLite table this pipeline owns, so
    there is no irreversible external action.

    The sync itself stays LLM-free: pattern matching decides every row that gets
    written. The `audit` call after it is a separate read-only claude subprocess
    that writes nothing but its own report file, and its result is deliberately
    ignored here beyond being logged -- it exists because the matcher can go
    blind silently, as it did for ten days in Aug 2026. Its exceptions are
    swallowed inside `audit`, so a check that fails cannot take the sync down.
    """
    def work():
        mirror = shift_calendar.mirror_spoton()  # SpotOn calendar -> Personal, first
        events = shift_calendar.list_events()
        shifts = shift_calendar.fetch_shifts(events=events)
        shift_calendar.replace_scheduled(shifts)
        a = shift_calendar.audit(events, shifts)
        return {"status": "ok", "shifts": len(shifts), "mirror": mirror,
                "missed": len(a.get("missed") or []), "audit_error": a.get("error")}

    return _locked_run("shift-sync", job, work)


def run_owed_payments_job(job):
    """Read Venmo and Zelle notification emails into the owed tab.

    Read-only against Gmail (no label change, no send) and the only write is to
    data/owed.db, which this pipeline owns. No claude subprocess: the parsers are
    deterministic and a debt is auto-settled only when the payment note carries
    the request tag and the amount matches to the cent, so the unattended path
    can never guess a settlement.
    """
    def work():
        from finances import payments_scan
        out = payments_scan.scan(days=60)
        return {"status": "ok", **out}

    return _locked_run("owed-payments", job, work)


# A refused bank pull is tried again 10 minutes later, up to 3 times. A timer, not a sleep: a sleeping
# job would hold up its slot's other jobs for half an hour. ponytail: a Hub restart, or another bank pull
# running when it fires, drops the waiting retry; the next scheduled pull covers it.
RETRY_SECONDS = 600
MAX_ATTEMPTS = 4
_retry = None  # the one waiting retry


def _retry_later(job, attempt):
    global _retry
    if _retry:
        _retry.cancel()
    # no slot of its own: logged as "23:30", one that runs after midnight would pass for the next day's 23:30 pull
    _retry = threading.Timer(RETRY_SECONDS, _retry_book_sync, ({**job, "time": ""}, attempt))
    _retry.daemon = True
    _retry.start()


def _retry_book_sync(job, attempt):
    from finances import simplefin
    try:
        if simplefin.last_pull_refused():
            run_book_sync_job(job, attempt)
    except Exception:
        logger.exception("bank pull retry failed")


def _tell_retry_result():
    """After 10 retried refusals, say once how many retries worked (the fixed key keeps it to one)."""
    try:
        from finances import book, simplefin
        from notify import db as notify_db
        with book._conn() as c:
            stats = simplefin.retry_report(c)
        if not stats:
            return
        body = None
        if stats["worked"] * 2 < stats["retried"]:
            body = "Retrying is not fixing it, so the bank connection needs a different fix."
        notify_db.post("book-sync", f"Bank pull retries: {stats['worked']} of {stats['retried']} refused pulls "
                       "worked on a later try.", body, "/automations", push=True, key="book-sync:retry-result")
    except Exception:
        logger.exception("bank retry report failed")


def run_book_sync_job(job, attempt=1):
    """Pull new bank transactions from SimpleFIN into data/book.db.

    The config is static JSON, so the credential check lives here: with no
    SIMPLEFIN_ACCESS_URL in dashboard/.env the run is a logged skip, not a
    failure. The only write is to book.db; the access URL never reaches the log.
    After the sync, finances.autocat asks Haiku 5.5 (Anthropic API) to categorize
    new rows and approves the sure ones; it can take a minute or two and never
    fails the sync (its result or error lands in the record's `autocat`). Then
    finances.memo_lane fills blank memos from matching Gmail receipts (record's `memo`),
    and finances.charge_events ties charges to the calendar event they are proven to belong to
    (record's `events`), after the memos because a memo can name the job.
    Last, automations.mail_calendar.mark_paid marks card-bill calendar events paid once the
    card's payments since the statement cover them (record's `bills_paid`).
    A pull the bank refuses runs this whole job again later as `attempt` 2 to 4.
    """
    def work():
        from finances import autocat, charge_events, memo_lane, simplefin
        if not simplefin.access_url_or_none():
            return {"status": "skipped", "outcome": f"{simplefin.ENV_KEY} is not set in dashboard/.env"}
        try:
            out = simplefin.sync(attempt=attempt)
        except simplefin.Busy as e:
            return {"status": "skipped", "outcome": str(e)}
        if attempt < MAX_ATTEMPTS and simplefin.refused(out["errors"]):
            _retry_later(job, attempt + 1)
        else:  # no retry to wait for, so the count is settled
            _tell_retry_result()
        try:
            ac = autocat.run()
        except Exception as e:
            logger.exception("autocat failed")
            ac = {"status": "error", "reason": str(e)}
        try:
            memo = memo_lane.run()
        except Exception as e:
            logger.exception("memo lane failed")
            memo = {"status": "error", "reason": str(e)}
        try:
            events = charge_events.run()
            events.pop("list", None)  # each tie is a decision already
        except Exception as e:
            logger.exception("charge events failed")
            events = {"status": "error", "reason": str(e)}
        try:  # card payments just pulled mark their bill's calendar event paid
            from automations import db as auto_db, mail_calendar
            from finances import book
            with book._conn() as bc:
                ac_conn = auto_db.connect()
                try:
                    paid = mail_calendar.mark_paid(ac_conn, bc)
                finally:
                    ac_conn.close()
        except Exception as e:
            logger.exception("mark_paid failed")
            paid = {"status": "error", "reason": str(e)}
        # error = the pull itself failed (nothing fetched); partial = a bank-side warning
        status = "error" if out.get("status") == "error" else "partial" if out["errors"] else "ok"
        rec = {"status": status, "added": out["added"],
               "updated": out["updated"], "superseded": out["superseded"],
               "errors": len(out["errors"]), "autocat": ac, "memo": memo, "events": events,
               "bills_paid": paid}
        if out["errors"]:  # the Automations page shows outcome as the run's reason
            rec["outcome"] = "; ".join(out["errors"])
        return rec

    # its own lock: a pull can wait 5 minutes on the bank, and a once-a-day job due then would be skipped for the day
    return _locked_run("book-sync", job, work, lock_path=LOCK_PATH.parent / "book-sync.lock")


def run_orders_scan_job(job):
    """The daily backup for order and shipping email the Gmail lane missed.

    The lane reads each order email with Haiku on every pass (automations/mail_orders.py);
    this 06:00 run reads, the same way, whatever order mail of the last 45 days nothing has
    read yet (a lane that was down, mail filed before the lane saw it). Gmail is only searched
    and read; the writes are data/purchases.db and the mail_orders ledger. The merge only fills
    a BLANK field, so an unattended run never overwrites a tracking number Sam typed. It
    waits up to 10 minutes for a lane pass holding the lane lock.
    """
    def work():
        from purchases import db as purchases_db
        from purchases import orders_mail

        report = orders_mail.scan(purchases_db, days=int(job.get("days", 45)), wait=600)
        if report.get("error"):
            return {"status": "failed", "outcome": report["error"]}
        nothing_read = report["failed"] and report["failed"] == report["scanned"]
        return {"status": "failed" if nothing_read else "ok", "scanned": report["scanned"],
                "created": len(report["created"]), "updated": len(report["updated"]),
                "outcome": report["outcome"]}

    return _locked_run("orders-scan", job, work)


FORGE_DIR = HUB_DIR / "forge"
DDRAGON_VERSIONS = "https://ddragon.leagueoflegends.com/api/versions.json"

# The bakes to re-run when a patch lands, in dependency order. The item catalog
# is deliberately not here: its builder lives outside this repo, and the shop
# only moves when Riot adds or removes an item. The job reports catalog drift
# rather than silently leaving it unsaid.
# Order is a dependency chain, not a preference: bake_catalog.py writes the item
# shop bake_passives.py resolves against and build_diff.py filters by, and
# build_runes.py writes the keystone->tree map bake_stats.py reads.
# Each entry is a script or a script plus its args. The Draft bakes come after
# the catalog, which they read. The matchup bake is ~1,200 page loads, so it gets
# MATCHUP_TIMEOUT; cut off, it resumes from its work file on the next day's retry
# (FORGE_READERS), and drops that work file if the patch moved on in between.
FORGE_BAKES = ("bake_catalog.py", "build_runes.py", "bake_patchnotes.py",
               "build_diff.py", "bake_passives.py", "bake_stats.py",
               "bake_lolalytics.py", "bake_mino.py",
               ("bake_traits.py", "--items"),
               ("bake_lolalytics.py", "--matchups"),
               # teammate rows go into the store --matchups just rewrote; ~265 pages
               ("bake_lolalytics.py", "--synergy"),
               ("bake_lolalytics.py", "--archetypes"),
               ("bake_lolalytics.py", "--archetypes", "--mode", "aram"),
               ("bake_stats.py", "--roster"), "bake_identity.py",
               "bake_mayhem.py",        # ~15 s a champion, about 45 min
               ("bake_traits.py", "--archetypes"),
               # champion pages read the published archetypes and calculator; ~25 min
               "bake_champions.py")
MATCHUP_TIMEOUT = 4 * 3600
LONG_BAKE_FLAGS = {"--matchups", "--synergy", "--archetypes", "--roster"}
# A bake that failed, or that exits EX_TEMPFAIL because a rate limit left it part
# done, is run again each day until it passes or the patch changes. The bakes that
# read its output run after it when it does pass.
FORGE_READERS = {
    "bake_catalog.py": ("build_diff.py", "bake_passives.py", "bake_traits.py --items", "bake_champions.py"),
    "build_runes.py": ("bake_stats.py",),
    "bake_lolalytics.py --matchups": ("bake_lolalytics.py --synergy",),
    "bake_lolalytics.py --archetypes": ("bake_traits.py --archetypes",),
    "bake_lolalytics.py --archetypes --mode aram": ("bake_traits.py --archetypes",),
    "bake_traits.py --archetypes": ("bake_champions.py",),
}


def _forge_name(entry):
    return entry if isinstance(entry, str) else " ".join(entry)


def _live_ddragon():
    """Riot's newest Data Dragon version, e.g. "16.17.1"."""
    req = urllib.request.Request(DDRAGON_VERSIONS, headers={"User-Agent": "vault-hub"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode())[0]


# A patch lands, and then it settles. The first day's win rates are a few thousand
# games of people first-timing the changes; a week in they are the numbers you
# would actually build against. So each patch gets three bakes, not one, and the
# cycle repeats on Riot's own two-week cadence because it is anchored to the drop.
FORGE_MILESTONES = (("drop", 0), ("day1", 1), ("week1", 7))


def _forge_state_path():
    return VAULT / "data" / "forge-rebake-state.json"


def _forge_due(state, live, today):
    """Which milestones this run owes, and the state to write after they run.

    A new patch resets the cycle and owes `drop` immediately. Otherwise a
    milestone is owed once its offset from the drop date has elapsed and it has
    not already run -- so a Hub that was off for a week still fires day1 and
    week1 on its next tick rather than skipping them, which is the whole reason
    the milestones are recorded by name instead of by a timer.
    """
    if state.get("patch") != live:
        return ["drop"], {"patch": live, "landed": today.isoformat(), "done": []}
    landed = datetime.fromisoformat(state["landed"]).date()
    done = list(state.get("done") or [])
    due = [name for name, offset in FORGE_MILESTONES
           if name not in done and (today - landed).days >= offset]
    return due, dict(state)


def run_forge_rebake_job(job):
    """Re-bake the Item Set Forge's numbers on the patch cycle, three times a patch.

    Rebaking on page open was the other candidate and it is worse twice over:
    `bake_lolalytics.py` drives a headless Chrome for ~5 minutes, so the Forge
    would block on it every visit, and it would re-scrape to re-derive numbers
    that cannot have changed since the last visit. The staleness that matters is
    patch-shaped, so the trigger is patch-shaped.

    The cadence is anchored to the patch Riot actually shipped, not to a fixed
    fortnightly timer. Patches slip, and a timer that started aligned drifts into
    baking halfway through a patch and then missing the next drop by days. The
    check is one version fetch and costs nothing on a day when nothing moved.

    The baked patch is read off forge-patch-notes.json rather than the catalog,
    because that file is written by a script in this list -- keying the check on
    something the job cannot advance would make it fire forever.
    """
    def work():
        live = _live_ddragon()
        today = _now().date()
        path = _forge_state_path()
        state = json.loads(path.read_text("utf-8")) if path.exists() else {}
        # A first run against an already-current vault must not re-bake: seed the
        # cycle from what is on disk instead of treating it as a fresh drop.
        if not state:
            notes = json.loads((VAULT / "data" / "forge-patch-notes.json").read_text("utf-8"))
            if notes.get("ddragon") == live:
                state = {"patch": live, "landed": today.isoformat(), "done": ["drop"]}
        due, state = _forge_due(state, live, today)
        catalog = json.loads(
            (FORGE_DIR / "frontend" / "static" / "catalog.json").read_text("utf-8")).get("ver")
        want = {_forge_name(e) for e in FORGE_BAKES} if due else set(state.get("retry") or [])
        if not want:
            return {"status": "ok", "outcome": f"nothing due on {live}", "patch": live,
                    "milestones": [], "baked": [], "catalog_stale": catalog != live}
        ran, failed, more, why = [], [], [], {}
        for entry in FORGE_BAKES:
            name = _forge_name(entry)
            if name not in want:
                continue
            script, *args = (entry,) if isinstance(entry, str) else entry
            try:
                done = subprocess.run(
                    [sys.executable, str(FORGE_DIR / script), *args], cwd=str(HUB_DIR),
                    capture_output=True, text=True,
                    # the plain lolalytics bake covers every champion-role since
                    # 2026-11-04: 292 roles measured 3032 s, too near the 3600 s default
                    timeout=MATCHUP_TIMEOUT if LONG_BAKE_FLAGS & set(args)
                    or script in ("bake_lolalytics.py", "bake_mayhem.py") else 3600)
                ok = done.returncode in (0, os.EX_TEMPFAIL)
                if done.returncode == os.EX_TEMPFAIL:
                    more.append(name)
                if not ok:
                    why[name] = f"exit {done.returncode}: " + (done.stderr.strip().splitlines() or [""])[-1][:300]
            except subprocess.TimeoutExpired as e:
                ok, why[name] = False, f"stopped after {e.timeout:.0f} s"
            # One bake failing must not cost the others: they read different
            # sources and a 403 on one says nothing about the next.
            (ran if ok else failed).append(name)
            if ok:
                want.update(FORGE_READERS.get(name, ()))
        # A milestone is only spent if something actually baked, so a run that
        # failed outright retries on the next tick instead of being marked done.
        if ran:
            state["done"] = sorted(set((state.get("done") or []) + due))
            state["retry"] = failed + more
            path.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
        return {
            "status": "ok" if not failed else "failed",
            "outcome": f"{'+'.join(due) or 'retry'} on {live}"
                       + (f"; failed: {', '.join(failed)}" if failed else "")
                       + (f"; continues tomorrow: {', '.join(more)}" if more else ""),
            "patch": live, "milestones": due, "baked": ran, "errors": why,
            # Now that bake_catalog.py is in the list this can only mean its bake
            # failed, which is worth saying out loud rather than inferring.
            "catalog_stale": catalog != live,
        }

    return _locked_run("forge-rebake", job, work, lock_path=LOCK_PATH.parent / "forge-rebake.lock")


def run_forge_purposes_job(job):
    """Hourly: copy graded cards into the purpose book, post the next card, flag stale entries.

    No claude subprocess: forge/purposes.py is deterministic. Own lock, so nothing
    else's lock ever skips it.
    """
    def work():
        if str(FORGE_DIR) not in sys.path:
            sys.path.insert(0, str(FORGE_DIR))
        import purposes
        r = purposes.ingest()
        card = r["next"] or purposes.next_card()    # ingest already posts the next card; next_card is a no-op then
        flagged = purposes.stale()
        # a refused card (edited after it went out) holds the whole queue, so the run says failed
        return {"status": "failed" if r["refused"] else "ok", "ingested": len(r["graded"]),
                "card": str(card) if card else None, "stale": len(flagged), "refused": r["refused"],
                "outcome": f"ingested {len(r['graded'])}, card {card.name if card else 'none'}, stale {len(flagged)}"
                           + (f", refused: {'; '.join(r['refused'])}" if r["refused"] else "")}

    return _locked_run("forge-purposes", job, work,
                       lock_path=VAULT / ".pending" / "forge-purposes.lock")


def run_vault_map_refresh_job(job):
    """Rewalk the vault and vault-code into the Vault Map cache.

    Nothing else rebuilds that cache (the page only reads it), so without this
    the map froze at whenever someone last POSTed /vault-map/api/refresh.
    """
    def work():
        from vault_map import api as vault_map_api

        count = vault_map_api.rebuild()
        return {"status": "ok", "nodes": count, "outcome": f"{count} nodes"}

    return _locked_run("vault-map-refresh", job, work)


def run_transit_reload_job(job):
    """Download fresh transit timetables and re-import the router when one changed.

    Weekly, not monthly: the MTA republishes on its own schedule, and the
    2026-10-31 subway run-out sat three days before a hand reload. A run where
    nothing changed costs twelve downloads and no router downtime.
    """
    def work():
        from trips import motis_reload
        return motis_reload.reload()

    return _locked_run("transit-reload", job, work, VAULT / ".pending" / "transit-reload.lock")


def run_chess_refresh_job(job):
    """Pull new chess.com games, analyse them with Stockfish and relabel (chess_review/refresh.py).
    A subprocess, not an import: the engine pass forks a worker pool, which must never fork the Hub.
    refresh.py's own lock skips the run while a hand-started engine pass holds data/chess.db."""
    def work():
        p = subprocess.run([sys.executable, "-m", "chess_review.refresh"], cwd=str(Path(__file__).resolve().parent),
                           capture_output=True, text=True, timeout=6 * 3600)
        last = (p.stdout.strip().splitlines() or [""])[-1]
        if p.returncode:
            raise RuntimeError(f"exit {p.returncode}: {(p.stderr.strip().splitlines() or [''])[-1]}")
        return {"status": "skipped" if last.startswith("skipped") else "ok", "outcome": last}

    return _locked_run("chess-refresh", job, work, VAULT / ".pending" / "chess-refresh.lock")


RELOGIN_TASK = "Log in to Spotify again for the music pull"


def run_music_pull_job(job):
    """Read Sam's Spotify playlists into data/music.db and log what changed.

    Read-only against Spotify; the only write is to data/music.db, which this
    pipeline owns. A night with any failed read writes nothing. A lapsed login
    parks one planner item to log in again, never a second while one is open.
    """
    def work():
        from music import library, spotify
        try:
            return {"status": "ok", **library.pull()}
        except spotify.AuthError:
            import tasks
            if not any(t.get("name") == RELOGIN_TASK.lower() for t in tasks.list_active()):
                tasks.add(RELOGIN_TASK, section="loose ends",
                          description="Run: cd vault-code/dashboard/hub && python3 -m music.library login")
            raise

    return _locked_run("music-pull", job, work)


def _lane_record(res):
    """A lane's result dict as run-record fields: status from its outcome, cost_usd kept."""
    status = {"failed": "failed", "citation_failed": "failed", "skipped": "skipped"}.get(res.get("outcome"), "ok")
    return {"status": status, **res}


def run_gmail_lane_job(job):
    """Hourly Haiku sort of new inbox mail (automations/gmail_lane.py), on its own lock."""
    def work():
        from automations import gmail_lane
        return _lane_record(gmail_lane.run(auto_move=bool(job.get("auto_move"))))

    return _locked_run("gmail-lane", job, work, VAULT / ".pending" / "gmail-lane.lock")


def run_voice_memo_job(job):
    """Acts on new voice memos with one Sonnet call each (automations/voice_memo_lane.py), on its own lock."""
    def work():
        from automations import voice_memo_lane
        return _lane_record(voice_memo_lane.run())

    return _locked_run("voice-memo", job, work, VAULT / ".pending" / "voice-memo.lock")


def _news_digest_due(now):
    """news.digest_api.due() against today's run records and today's digests row."""
    from news import db as news_db, digest_api
    today = now.date().isoformat()
    runs = [r for r in recent_runs(500) if str(r.get("date", "")).startswith(today)]
    return digest_api.due(now, runs, news_db.get_digest(today) is not None)


def run_news_digest_job(job):
    """The 06:00 digest as one Sonnet call (news/digest_api.py), on its own lock."""
    def work():
        from news import digest_api
        return _lane_record(digest_api.run())

    return _locked_run("news-digest", job, work, VAULT / ".pending" / "news-digest.lock")


SORT_TASK = "Sort the files the file sorter could not place"


def run_file_sort_job(job):
    """Restart iCloud (its sync stalls silently), then move new loose files from
    Downloads, Desktop and the capture folders into Demo Files.

    Rules only (automations/file_sort.py); a file no rule places stays put, and one
    planner item points at /files to read and ask about them, never a second
    while one is open.
    """
    def work():
        from automations import file_sort
        from finances import icloud_ingest
        try:
            icloud_ok = icloud_ingest.restart_sync()
        except Exception:
            logger.exception("iCloud restart failed")
            icloud_ok = False
        res = file_sort.run()
        res["icloud_restarted"] = icloud_ok
        if res["unsure"]:
            import tasks
            if not any(t.get("name") == SORT_TASK.lower() for t in tasks.list_active()):
                tasks.add(SORT_TASK, section="loose ends",
                          description="Run /files: Claude reads each one and asks where it goes")
        return res

    return _locked_run("file-sort", job, work, VAULT / ".pending" / "file-sort.lock")


TIDY_IDLE_DAYS = 3
_ANCHOR_RE = re.compile(r"(pending|handoff):\s*([^\s,]+\.md)", re.I)


def _process_folder_held(marker_text, active_keys):
    """True when a marker anchors to work still open: a live .pending/ or
    .handoff/ file, or a planner task key that is not done. Same anchor forms
    the Stop hook vault-downloads-autoclean.py reads."""
    import reconcile_gather as rg
    for kind, name in _ANCHOR_RE.findall(marker_text):
        if (VAULT / f".{kind.lower()}" / name).is_file():
            return True
    return any(k in active_keys for k in rg._HOLD_KEY_RE.findall(marker_text))


def run_downloads_tidy_job(job):
    """Move Claude process folders idle 3+ days from Downloads root into Claude Mockups.

    The CLAUDE-file-delivery.md stage -> move step, which had no runner. Moves
    only (the 14-day delete stays with /reconcile and the autoclean hook), never
    onto an existing folder, and skips any folder whose marker anchors to open work.
    """
    def work():
        import shutil
        import reconcile_gather as rg
        root = rg._downloads_root()
        dest_root = root / rg._DOWNLOADS_CONSOLIDATED
        cutoff = _now().timestamp() - TIDY_IDLE_DAYS * 86400
        active = rg._active_task_keys()
        moved, held, collided = [], [], []
        for entry in sorted(root.iterdir()):
            marker = entry / rg._DOWNLOADS_MARKER
            if not entry.is_dir() or entry.name == rg._DOWNLOADS_CONSOLIDATED or not marker.exists():
                continue
            if rg._newest_mtime(entry) >= cutoff:
                continue
            if _process_folder_held(marker.read_text("utf-8", errors="replace"), active):
                held.append(entry.name)
                continue
            dest = dest_root / entry.name
            if dest.exists():
                collided.append(entry.name)
                continue
            dest_root.mkdir(exist_ok=True)
            shutil.move(str(entry), str(dest))
            moved.append(entry.name)
        return {"status": "ok", "moved": moved, "held": held, "collided": collided,
                "outcome": f"{len(moved)} moved, {len(held)} held by open work"
                           + (f", {len(collided)} already in Claude Mockups" if collided else "")}

    return _locked_run("downloads-tidy", job, work, VAULT / ".pending" / "downloads-tidy.lock")


def run_temp_cycle_job(job):
    """Move finished Claude tabs' temp folders out of memory onto disk; drop the disk copies after two weeks."""
    import temp_cycle
    return _locked_run("temp-cycle", job, lambda: temp_cycle.cycle(VAULT), VAULT / ".pending" / "temp-cycle.lock")


def _branch_task(repo, branch):
    return f"Merge or drop the stranded branch {branch} in {repo}"


def run_branch_check_job(job):
    """Park one planner item per local branch holding work that never reached main.

    Read-only against git (reconcile_gather._unmerged_branches); the only write is
    the planner item, never a second for a branch an open item already names.
    """
    def work():
        import reconcile_gather as rg
        import tasks
        open_names = {t.get("name") for t in tasks.list_active()}
        found = rg._unmerged_branches()
        parked = []
        for repo, branch in found:
            title = _branch_task(repo, branch)
            if title.lower() in open_names:
                continue
            tasks.add(title, section="loose ends",
                      description=f"`git -C <{repo}> log main..{branch}` shows what never landed; /reconcile walks it")
            parked.append(f"{repo}:{branch}")
        return {"status": "ok", "branches": len(found), "parked": parked,
                "outcome": f"{len(found)} unmerged, {len(parked)} new planner items"}

    return _locked_run("branch-check", job, work)


def run_code_mode_track_job(job):
    """Measure Code Mode sessions against normal ones (automations/code_mode_track.py).

    Read-only on transcripts; writes log/code-mode-sessions-<machine>.jsonl and its
    state file, and parks a planner item per new error kind plus a weekly review.
    """
    def work():
        from automations import code_mode_track
        return code_mode_track.run()

    return _locked_run("code-mode-track", job, work)


def _demo_refresh_job(cmd, job):
    """tools/demo_export/refresh.py prepare|publish; its own lock, since prepare runs minutes."""
    script = Path(__file__).resolve().parents[2] / "tools" / "demo_export" / "refresh.py"

    def work():
        r = subprocess.run([sys.executable, str(script), cmd], capture_output=True, text=True, timeout=1800)
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (IndexError, json.JSONDecodeError):
            return {"status": "failed", "outcome": (r.stderr or r.stdout).strip()[-300:]}

    return _locked_run(job.get("job", f"demo-{cmd}"), job, work, lock_path=LOCK_PATH.parent / "demo-refresh.lock")


def run_clash_api_job(job):
    """Refresh Clash of Clans profile and war data for every account, then re-post open timers."""
    def work():
        from clash import coc_api, db as clash_db, notify_glue
        if clash_db._db_path is None:
            clash_db.init(VAULT / "data" / "clash.db")
        with clash_db.conn() as c:
            tags = [r[0] for r in c.execute("SELECT tag FROM account")]
            if not tags:
                return {"status": "ok", "skipped": "no accounts"}
            res = {t: coc_api.refresh(c, t) for t in tags}
            posted = notify_glue.repost_open(c)
        banner = next((r["banner"] for r in res.values() if r["banner"]), None)
        errors = sum(len(r["errors"]) for r in res.values())
        tried = errors + sum(len(r["ok"]) for r in res.values())
        # every fetch failing (IP change, revoked key, API down) shows as failed in the scheduler log
        return {"status": "failed" if banner or (tried and errors == tried) else "ok", "accounts": len(tags),
                "errors": errors, "banner": banner, "reposted": posted}

    return _locked_run("clash-api", job, work)


def run_clash_patch_job(job):
    """Daily: Supercell blog and leaks fetch, then classify new posts (clash/patch.py), on its own lock."""
    def work():
        from clash import db as clash_db, patch
        if clash_db._db_path is None:
            clash_db.init(VAULT / "data" / "clash.db")
        with clash_db.conn() as c:
            res = patch.run(c, patch.http_get, patch.make_client())
        errors = [k for k, v in res.items() if "error" in v]
        # ponytail: failed only when all three steps raised or errored; one bad source is "ok" with errors listed
        return {"status": "failed" if len(errors) == len(res) else "ok",
                "cost_usd": round(res["classify"].get("cost", 0.0), 4), "errors": errors, **res}

    return _locked_run("clash-patch", job, work, VAULT / ".pending" / "clash-patch.lock")


def run_clash_meta_job(job):
    """Daily: attack-army meta from TrophyCoach, clasher.app and creator feeds (clash/meta.py), on its own lock."""
    def work():
        from clash import db as clash_db, meta
        if clash_db._db_path is None:
            clash_db.init(VAULT / "data" / "clash.db")
        with clash_db.conn() as c:
            res = meta.run(c)
        errors = [k for k, v in res.items() if "error" in v]
        # ponytail: failed only when all three sources errored; one bad source is "ok" with errors listed
        return {"status": "failed" if len(errors) == len(res) else "ok", "errors": errors, **res}

    return _locked_run("clash-meta", job, work, VAULT / ".pending" / "clash-meta.lock")


def run_clash_gamedata_job(job):
    """Daily: game-data tracker (clash/updates.py). The job lock below only stops two scheduler runs overlapping;
    check() still takes the gamedata lock it shares with the Refresh button and clash.cli. A rejected build is a
    failed run (so is a build whose report did not store): the same version is picked and rejected every day until it is fixed, and the data stays old."""
    def work():
        from clash import cdn, db as clash_db, patch, peek, updates
        if clash_db._db_path is None:
            clash_db.init(VAULT / "data" / "clash.db")
        res = updates.check(updates.fetch_json, patch.http_get_bytes, clash_db.now())
        # the game's own files when a build ships before npm catches up (2026-12-08: Blacksmith 11 missed for days)
        build = cdn.watch(clash_db.now(), patch.http_get_bytes, cdn.http_get)
        try:  # the wiki's next-Town-Hall levels; a wiki failure never fails the package check
            pk = peek.refresh()
        except Exception as e:
            pk = {"error": str(e)}
        try:  # after a new generation or overlay: running timers longer than their level's new time are cut to it
            cut = updates.cut_running(clash_db.now())
        except Exception as e:
            cut = {"error": str(e)}
        bad = (res["status"] in ("error", "rejected") or build["status"] in ("error", "rejected")
               or bool(build.get("report_error")) or "error" in cut)
        return {"status": "failed" if bad else "ok", "gamedata": res, "build": build, "peek": pk, "time_cuts": cut}

    return _locked_run("clash-gamedata", job, work, VAULT / ".pending" / "clash-gamedata.lock")


def run_armory_prices_job(job):
    """Daily: today's CS2 prices and holdings into data/cs2.db (armory/collect.py). Only the sale feed fails the run:
    it is what the book is priced from, while Steam's inventory list answers 429 for long stretches."""
    def work():
        from armory import collect
        failed = collect.run()
        return {"status": "failed" if "skinport_sales" in failed else "ok", "errors": failed}

    return _locked_run("armory-prices", job, work, VAULT / ".pending" / "armory-prices.lock")


def run_ups_track_job(job):
    """Five a day: read ups.com tracking for open UPS orders and close the delivered ones (purchases/ups_track.py).
    Own lock so a job holding the shared one never skips it; a failed read rings the bell itself, since _locked_run only logs."""
    def work():
        from purchases import ups_track
        return ups_track.run()

    return _locked_run("ups-track", job, work, VAULT / ".pending" / "ups-track.lock")


def run_speed_check_job(job):
    """Time every page and its buttons, idle and with the PC busy (speed/nightly.py). About two hours, so it has
    its own lock and its own thread; the 05:00 jobs may start beside it."""
    from speed import nightly
    return _locked_run("speed-check", job, nightly.run, VAULT / ".pending" / "speed-check.lock")


# Job name in scheduler-config.json -> the Python function that runs it. These are
# the jobs whose decisions are all Python; everything else goes through run_skill.
# shift-sync shells out to claude once for its report-only audit, but nothing that
# subprocess says can change a row it writes.
PYTHON_JOBS = {
    "shift-sync": run_shift_sync_job,
    "forge-rebake": run_forge_rebake_job,
    "forge-purposes": run_forge_purposes_job,
    "clash-api": run_clash_api_job,
    "clash-patch": run_clash_patch_job,
    "clash-gamedata": run_clash_gamedata_job,
    "clash-meta": run_clash_meta_job,
    "owed-payments": run_owed_payments_job,
    "book-sync": run_book_sync_job,
    "orders-scan": run_orders_scan_job,
    "ups-track": run_ups_track_job,
    "armory-prices": run_armory_prices_job,
    "vault-map-refresh": run_vault_map_refresh_job,
    "transit-reload": run_transit_reload_job,
    "music-pull": run_music_pull_job,
    "chess-refresh": run_chess_refresh_job,
    "gmail-lane": run_gmail_lane_job,
    "voice-memo": run_voice_memo_job,
    "news-digest": run_news_digest_job,
    "file-sort": run_file_sort_job,
    "downloads-tidy": run_downloads_tidy_job,
    "temp-cycle": run_temp_cycle_job,
    "branch-check": run_branch_check_job,
    "speed-check": run_speed_check_job,
    "code-mode-track": run_code_mode_track_job,
    "demo-views": lambda job: _locked_run("demo-views", job, lambda: {"status": "ok", **demo_views.check()}),
    "demo-refresh": lambda job: _demo_refresh_job("prepare", job),
    "demo-publish": lambda job: _demo_refresh_job("publish", job),
}

# Extra due checks on top of the clock slot. A "*:MM" time fires every hour at
# MM; the check then decides (the digest's catch-up window lives in digest_api).
DUE_CHECKS = {"news-digest": _news_digest_due,
              "speed-check": lambda now: now.hour < 7}  # it loads every core: a missed night is not made up by day


def _build_env():
    """Explicit, known-good environment for the headless child.

    Inherits the current env but guarantees HOME and a PATH that includes the
    claude binary's directory, since transitive tools (node, etc.) may not be on
    the systemd service's minimal PATH.
    """
    env = dict(os.environ)
    env.setdefault("HOME", str(Path.home()))
    claude_dir = str(Path(CLAUDE_BIN).parent)
    path = env.get("PATH", "")
    if claude_dir not in path.split(":"):
        env["PATH"] = f"{claude_dir}:{path}" if path else claude_dir
    return env


def _skill_prompt(skill):
    """A skill's instructions (SKILL.md minus frontmatter), for a run that
    cannot resolve /skill-name because project settings are not loaded. Words
    after the name ("/trip-intake 7") ride along as the run's arguments."""
    name, _, args = skill.partition(" ")
    text = (VAULT / ".claude" / "skills" / name.lstrip("/") / "SKILL.md").read_text(encoding="utf-8")
    if text.startswith("---"):
        text = text.split("---", 2)[2]
    text = text.replace("<code>", str(CODE_DIR)).strip()
    return f"{text}\n\nArguments: {args}" if args else text


def run_skill(job):
    """Acquire the lock, launch the skill headless, log the outcome, release.

    Blocking by design when called directly (used in tests). The scheduler loop
    calls this inside a worker thread so the poll loop is never blocked.
    """
    skill = job["skill"]
    scheduled_time = job.get("time", "")
    started = _now()

    allowed, reason = _enforce_boundary(job)
    if not allowed:
        rec = {
            "skill": skill,
            "scheduled_time": scheduled_time,
            "date": started.isoformat(),
            "status": "refused",
            "exit_code": None,
            "mode": "blocked",
            "outcome": reason,
        }
        _write_run_record(rec)
        return rec

    skill_base = {"skill": skill, "scheduled_time": scheduled_time, "date": started.isoformat(),
                  "exit_code": None}
    if not job_may_start():
        return _wheel_skip(skill_base)
    LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
    lock_fd = os.open(str(LOCK_PATH), os.O_CREAT | os.O_RDWR, 0o644)
    try:
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            # Another run/session holds the lock. Atomic acquire, not a pgrep
            # check, so there is no check-then-act (TOCTOU) window.
            rec = {
                "skill": skill,
                "scheduled_time": scheduled_time,
                "date": started.isoformat(),
                "status": "skipped",
                "exit_code": None,
                "mode": "locked",
                "outcome": "another run or live session holds the lock",
            }
            _write_run_record(rec)
            return rec
        if not job_may_start():
            return _wheel_skip(skill_base)

        mode = "draft-only" if skill in IRREVERSIBLE_SKILLS else "full"
        env = _build_env()
        if skill in IRREVERSIBLE_SKILLS:
            # Credential-layer draft-only: services.gmail() returns the read-only
            # service when this is set, so write API calls 403. Paired with the
            # _enforce_boundary check that a readonly_cred_profile exists.
            env["VAULT_HEADLESS_READONLY"] = "1"
        cmd = [CLAUDE_BIN, "-p", skill]
        allowed_tools = job.get("allowed_tools")
        if allowed_tools:
            # A per-job tool allow-list only means something if the session's
            # permission mode actually consults it. bypassPermissions (the
            # mode .claude/settings.json turns on for this vault) skips every
            # permission check, allow-list included, so untrusted content the
            # skill reads (a feed title, here) could reach Bash and
            # credentials regardless of --allowedTools. "dontAsk" is the mode
            # that still applies allow/deny rules while auto-denying anything
            # that would otherwise prompt (there's nobody headless to answer
            # it) -- so it's what makes --allowedTools an actual restriction
            # here rather than a no-op under bypass.
            #
            # --allowedTools only ADDS to the allow rules the settings files
            # already carry, and the vault's project settings allow
            # Bash(python3 *), Bash(curl *) and more, so a 2026-09-25 run still
            # ran `python3 -c`. Loading only user settings (no allow list)
            # makes the CLI list the whole list. Project skills load with the
            # project settings, so the skill's own text goes in as the prompt.
            # Rules name the exact script ({code} = this repo's root): a
            # leading `*` would also match `python3 -c '...' /news/cli.py`.
            cmd = [CLAUDE_BIN, "-p", _skill_prompt(skill), "--setting-sources", "user",
                   "--permission-mode", "dontAsk", "--allowedTools",
                   ",".join(t.replace("{code}", str(CODE_DIR)) for t in allowed_tools)]
        try:
            proc = subprocess.Popen(
                cmd,
                cwd=str(VAULT),
                env=env,
                stdin=subprocess.DEVNULL,  # never inherit a TTY; matches headless rule
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                start_new_session=True,  # own process group, so a handover can stop it
            )
            RUNNING[skill] = {"name": skill, "pid": proc.pid, "since": started.isoformat()}
            try:
                out, err = proc.communicate(timeout=job.get("timeout_seconds", 1800))
            except subprocess.TimeoutExpired:
                # The whole group: a command the run started would outlive it and hold the pipe.
                with contextlib.suppress(ProcessLookupError, PermissionError):
                    os.killpg(proc.pid, signal.SIGKILL)
                with contextlib.suppress(subprocess.TimeoutExpired):
                    proc.communicate(timeout=10)
                raise
            exit_code = proc.returncode
            status = "ok" if exit_code == 0 else "failed"
            outcome = (out or "").strip()[-500:] or (err or "").strip()[-500:]
        except subprocess.TimeoutExpired:
            exit_code = None
            status = "failed"
            outcome = "timed out"
        except Exception as exc:  # launch failure (binary missing, env, etc.)
            exit_code = None
            status = "failed"
            outcome = f"launch error: {exc}"
        if RUNNING.pop(skill, {}).get("interrupted"):
            # "hand over now" stopped it and already logged "interrupted: handover".
            return {"skill": skill, "status": "interrupted", "outcome": "interrupted: handover"}

        ended = _now()
        rec = {
            "skill": skill,
            "scheduled_time": scheduled_time,
            "date": started.isoformat(),
            "ended": ended.isoformat(),
            "status": status,  # ok | failed (no auto-retry on failed)
            "exit_code": exit_code,
            "mode": mode,
            "outcome": outcome,
        }
        _write_run_record(rec)
        # Notification guarantee: a successful draft-only /email run must always
        # leave a surfaceable draft, even if the model never wrote one. Never let
        # a backfill failure mask the run record.
        if skill in ("/email", "/gmail") and status == "ok":
            try:
                _backfill_gmail_draft_if_missing(started)
            except Exception:
                logger.exception("gmail draft backfill failed for run started %s", started)
        return rec
    finally:
        # Releasing the fd releases the flock; do it only after the child exits.
        os.close(lock_fd)


def _run_window_chain(job):
    """Trigger-based job: keep the Claude usage window chained.

    Unlike every other job here this one is not tied to a clock time — the
    five-hour boundary moves about an hour earlier each day — so it is evaluated
    on every tick and decides for itself. Ticks that do not fire return None and
    are deliberately not logged; recording 2,880 no-ops a day would bury the
    firings that matter.

    It shells out to claude, so it is not a PYTHON_JOB (that category is
    LLM-free by contract). It takes the same flock inside window_chain.tick, so
    it still cannot race a live session or another scheduled run.
    """
    try:
        rec = window_chain.tick(job, CLAUDE_BIN, LOCK_PATH, env=_build_env())
    except Exception as exc:
        logger.exception("window-chain tick failed")
        rec = {
            "job": "window-chain",
            "scheduled_time": "",
            "date": _now().isoformat(),
            "status": "failed",
            "outcome": f"{type(exc).__name__}: {exc}",
        }
    if rec:
        _write_run_record(rec)
    return rec


def _run_limit_wake(job):
    """Trigger-based job: once per five-hour boundary, wake the Claude tabs the
    usage limit stopped (limit_wake.py). LLM-free here; the woken tabs spend
    their own usage. Ticks that wake nothing return None and are not logged."""
    try:
        rec = limit_wake.tick()
    except Exception as exc:
        logger.exception("limit-wake tick failed")
        rec = {"job": "limit-wake", "scheduled_time": "", "date": _now().isoformat(),
               "status": "failed", "outcome": f"{type(exc).__name__}: {exc}"}
    if rec:
        _write_run_record(rec)
    return rec


def _run_news_poll(job):
    """Trigger-based job: the news poll's own cadence check (poll_state._run
    vs job["interval_minutes"]) and cross-tick lock live in news/poll.py
    itself, same shape as window-chain's flock. This wrapper's only job is
    importing news.poll lazily, so a bug or a missing dependency in that
    module (feedparser, trafilatura) can never take the scheduler process
    down with it -- caught here rather than left to crash `_tick`.
    """
    try:
        from news import poll as news_poll
    except Exception:
        logger.exception("news-poll import failed")
        return
    try:
        news_poll.run(job)
    except Exception:
        logger.exception("news-poll run failed")


def _run_mail_sync(job):
    """Trigger-based job: cadence (account.synced_at) and the overlap lock live
    in mail/gmail_sync.py; lazy import and catch-all keep the scheduler alive."""
    try:
        from mail import gmail_sync
        gmail_sync.run(min_age_minutes=job.get("interval_minutes", 5))
    except Exception:
        logger.exception("mail-sync run failed")
    try:  # list titles after the sync, outside its lock; a failure leaves the full subjects showing
        from mail import claude_actions, db as mail_db
        conn = mail_db.connect()
        try:
            claude_actions.short_titles(conn)
            claude_actions.list_previews(conn)
        finally:
            conn.close()
    except Exception:
        logger.exception("mail short titles failed")


_forge_rank_lock = threading.Lock()


def _run_forge_rank(job):
    """Trigger-based job: reads his OP.GG record so each new Solo / Duo game gets
    the rank from a refresh close after it (LP per game, forge/opgg_me._stamp_rank).
    The cache's 15-minute TTL is the cadence; most ticks return the cached copy."""
    if not _forge_rank_lock.acquire(blocking=False):
        return
    try:
        from forge import opgg_me
        opgg_me.read(VAULT / "data" / "forge-me.json")
    except Exception:
        logger.exception("forge-rank run failed")
    finally:
        _forge_rank_lock.release()


_tft_refresh_lock = threading.Lock()


def _run_tft_refresh(job):
    """Trigger-based job: refreshes the TFT meta comps, TFT Academy tiers and his
    recent games (tft/sources.py); each source keeps its own TTL."""
    if not _tft_refresh_lock.acquire(blocking=False):
        return
    try:
        from tft import sources
        start = int(_now().timestamp())
        for name, c in sources.refresh_all().items():
            # a source that has answered nothing for a day gets a failed row on each try, at most every 6 hours
            if c["error"] and c["last_attempt_at"] >= start and start - (c["last_success_at"] or 0) > 86400:
                _write_run_record({"job": "tft-refresh", "scheduled_time": "", "date": _now().isoformat(),
                                   "status": "failed", "outcome": f"{name}: {c['error']}"})
    except Exception:
        logger.exception("tft-refresh run failed")
    finally:
        _tft_refresh_lock.release()


def _run_sitesearch_alerts(job):
    """Trigger-based job: cadence, quiet hours and the overlap lock live in
    sitesearch/alerts.py. Lazy import and catch-all so a headless-browser or
    network failure can never take the scheduler process down."""
    try:
        from sitesearch import alerts
        alerts.run(job)
    except Exception:
        logger.exception("sitesearch-alerts run failed")


def _run_notify_push(job, only=None):
    """Trigger-based job: sync the bell's source rows (notify/sources.py), then push due
    Hub notifications marked push. A non-blocking
    flock skips an overlapping tick; catch-all so the scheduler never dies."""
    try:
        from notify import db as notify_db
        path = notify_db.default_path().with_suffix(".push.lock")
        fd = os.open(str(path), os.O_CREAT | os.O_RDWR, 0o644)
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return
            conn = notify_db.connect()
            try:
                from notify import sources as notify_sources
                srcs = None if only is None else {  # names not built yet are skipped quietly
                    n: notify_sources.SOURCES[n] for n in only if n in notify_sources.SOURCES}
                notify_sources.reconcile(conn, srcs)  # rows for what waits on him; each source fails on its own
                notify_db.sweep(conn, synced=notify_sources.SOURCES if srcs is None else srcs)
            finally:
                conn.close()
        finally:
            os.close(fd)  # closing releases the flock
    except Exception:
        logger.exception("notify-push run failed")


# Jobs that fire on their own cadence rather than a clock slot: evaluated on
# every tick, deciding for themselves whether they're due, so they carry no
# "time" in config. Kept separate from PYTHON_JOBS because a python job's
# cadence IS the clock slot it's configured with -- window-chain is also an
# LLM job (it shells out to claude) while news-poll is LLM-free, so "not
# LLM-free" is no longer what distinguishes this category. A registry rather
# than a name test in _tick so the config/runner pairing stays checkable from
# one place.
TRIGGER_JOBS = {"window-chain": _run_window_chain, "limit-wake": _run_limit_wake, "news-poll": _run_news_poll,
                "sitesearch-alerts": _run_sitesearch_alerts, "mail-sync": _run_mail_sync,
                "forge-rank": _run_forge_rank, "tft-refresh": _run_tft_refresh,
                "notify-push": _run_notify_push}


def _dispatch_job(job: dict, hhmm: str, day: str) -> tuple[str, dict] | None:
    """One job's dispatch for this tick. A due python or skill job is returned
    as (name, job) so the caller can chain it with any siblings sharing the
    slot; a trigger job fires its own thread here and returns None."""
    if not job.get("enabled"):
        return None
    # Trigger-based jobs fire on a moving boundary rather than a clock
    # slot, so they are evaluated every tick and must be branched before
    # the HH:MM match below. Threaded so a slow or hung ping can never
    # stall the poll loop past an HH:MM slot; the flock inside makes
    # overlapping ticks harmless.
    trigger = job.get("job")
    if trigger in TRIGGER_JOBS:
        threading.Thread(
            target=TRIGGER_JOBS[trigger], args=(job,),
            name=f"skill-run:{trigger}", daemon=True,
        ).start()
        return None
    slot = job.get("time", "")
    if ((slot.startswith("*:") and slot[1:] == hhmm[2:])
            or (slot.startswith("*/") and int(hhmm[3:]) % int(slot[2:]) == 0)):
        job = {**job, "time": hhmm}  # hourly or every N minutes: the record and dedupe carry this slot
    elif slot != hhmm:
        return None
    # Optional "days": ["mon", ...] narrows a slot to those weekdays (the weekly jobs).
    if job.get("days") and _now().strftime("%a").lower() not in job["days"]:
        return None
    # Python jobs: no "skill" key; must be branched before the
    # job["skill"] accesses below to avoid KeyError.
    name = job.get("job")
    if name in PYTHON_JOBS:
        if _already_ran(name, job.get("time", ""), day, _record_key="job"):
            return None
        if name in DUE_CHECKS and not DUE_CHECKS[name](_now()):
            return None
        return (name, job)
    # Normal skill job: returned for the chain, which runs it after the python jobs.
    if _already_ran(job["skill"], job.get("time", ""), day):
        return None
    return (job["skill"], job)


def _missed_slots(cfg: dict, hhmm: str, day: str, since: str = "") -> list[tuple[str, dict]]:
    """Today's fixed HH:MM slots after `since` already past with no run record: what a
    Hub restart or a sleeping PC cost. Only each job's latest past slot is considered, so a 06:00 +
    18:00 job restarted at 19:00 runs once, and one whose 15:00 ran never
    replays a missed 07:00. Hourly and every-N slots are left alone: their next
    slot comes within the hour anyway.
    ponytail: a run killed mid-way leaves no record and runs again here."""
    latest = {}
    for job in cfg.get("jobs", []):
        slot, name = job.get("time", ""), job.get("job") or job.get("skill")
        if (name in TRIGGER_JOBS or not job.get("enabled") or not re.fullmatch(r"\d\d:\d\d", slot)
                or not since < slot < hhmm or (job.get("days") and _now().strftime("%a").lower() not in job["days"])):
            continue
        if name not in latest or latest[name]["time"] < slot:
            latest[name] = job
    return [d for d in (_dispatch_job(j, j["time"], day) for j in latest.values()) if d]


class SkillScheduler:
    """Background daemon thread that fires due jobs from scheduler-config.json."""

    def __init__(self):
        self._stop = threading.Event()
        self._thread = None
        # (name, time, day) already handed to a worker. _already_ran only sees a
        # job once its run record lands, so the second 30s tick inside the same
        # minute would otherwise dispatch it again.
        self._fired = set()
        self._last_tick = None  # slots between two ticks were slept through
        self._seen_fresh = False  # origin's wheel record fetched once since boot

    def start(self):
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(target=self._loop, name="skill-scheduler", daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()

    def _loop(self):
        while not self._stop.is_set():
            try:
                self._tick()
            except Exception:
                # A scheduler tick must never kill the thread; the next tick retries.
                logger.exception("scheduler tick failed")
            self._stop.wait(POLL_SECONDS)

    def _tick(self):
        if not self._seen_fresh:
            self._seen_fresh = True
            _refresh_seen()
        cfg = load_config()
        now = _now()
        day = now.date().isoformat()
        hhmm = now.strftime("%H:%M")
        # Slots since the last tick today, or since midnight on the day's first tick
        # (Hub start, or the PC slept). Moved on even without the wheel: slots the
        # other machine ran are not in this machine's run log yet, so a wheel
        # handover must not replay them.
        last, self._last_tick = self._last_tick, now
        since = last.strftime("%H:%M") if last and last.date() == now.date() else ""
        if not wheel.holds():
            # No wheel: only notify-push fires, and it reconciles just the sources that stay true here.
            for job in cfg.get("jobs", []):
                if job.get("enabled") and job.get("job") == "notify-push":
                    threading.Thread(target=_run_notify_push, args=(job, NON_HOLDER_SOURCES),
                                     name="skill-run:notify-push", daemon=True).start()
            return
        if not job_may_start():
            return  # releasing: nothing new starts
        due = []
        missed = _missed_slots(cfg, hhmm, day, since)
        for d in missed + [_dispatch_job(job, hhmm, day) for job in cfg.get("jobs", [])]:
            if d and (d[0], d[1].get("time", ""), day) not in self._fired:
                self._fired.add((d[0], d[1].get("time", ""), day))
                due.append(d)

        # Jobs sharing a slot run in SEQUENCE, in one worker, not in parallel.
        # They all take the same exclusive flock, so firing them together means
        # one wins and the rest record "skipped: locked" -- and since a slot only
        # matches for its own minute and a skipped run is still a logged run, the
        # losers never get another attempt that day. 06:00 hit this: /job-sweep
        # won the lock and all six python jobs skipped. Python jobs go first
        # (seconds each), then skill jobs (minutes each).
        for name, job in [d for d in due if d[0] in SOLO_JOBS]:
            threading.Thread(target=PYTHON_JOBS[name], args=(job,), name=f"skill-run:{name}",
                             daemon=True).start()
        due = [d for d in due if d[0] not in SOLO_JOBS]
        if due:
            due.sort(key=lambda d: d[0] not in PYTHON_JOBS)

            def _run_due(batch=tuple(due)):
                for name, job in batch:
                    try:
                        (PYTHON_JOBS[name] if name in PYTHON_JOBS else run_skill)(job)
                    except Exception:
                        # _locked_run / run_skill record their own failures; this
                        # is the belt for anything that escapes, and it must not
                        # cost the jobs queued behind it.
                        logger.exception("scheduled job %s raised", name)

            threading.Thread(target=_run_due, name="skill-run:python-jobs",
                             daemon=True).start()


_RUNS_CACHE = {"path": None, "ino": None, "pos": 0, "rows": []}
_RUNS_LOCK = threading.Lock()


def _all_runs() -> list[dict]:
    """Every run record, oldest first. The log is append-only, so only bytes added since
    the last call are parsed (a full parse of 14k lines was ~0.5 s per Automations load,
    2026-11-10). A shorter or replaced file, or a different RUN_LOG, starts over."""
    c = _RUNS_CACHE
    with _RUNS_LOCK:
        try:
            st = RUN_LOG.stat()
        except OSError:
            return []
        if c["path"] != RUN_LOG or c["ino"] != st.st_ino or st.st_size < c["pos"]:
            c.update(path=RUN_LOG, ino=st.st_ino, pos=0, rows=[])
        if st.st_size > c["pos"]:
            with open(RUN_LOG, "rb") as fh:
                fh.seek(c["pos"])
                chunk = fh.read()
            end = chunk.rfind(b"\n") + 1      # a half-written last line waits for next call
            for line in chunk[:end].splitlines():
                try:
                    c["rows"].append(json.loads(line))
                except ValueError:
                    continue
            c["pos"] += end
        return c["rows"]


def recent_runs(limit=20):
    """Most-recent run records for the Hub status panel (newest first)."""
    return _all_runs()[-limit:][::-1]
