"""The 04:30 speed check (scheduler job speed-check): times every page and its buttons the way he uses them.

Opens are read off the live Hub, presses are made on a sandbox Hub with a fresh copy of the vault, both by
tests/page_smooth_check.py. All of it runs once with the PC idle and once with every core busy, since that is
when the Hub used to drag. A page over its limit is timed once more before it counts; what is still over joins
the slow list (Machines, Slow) and he gets one notification. A clean night posts nothing.

By hand: python3 -m speed.nightly [--pages /jobs/,/news/] [--dry]   (from the hub folder; --dry posts nothing)
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

HUB = Path(__file__).resolve().parent.parent
CHECK = HUB / "tests" / "page_smooth_check.py"
CASES = HUB / "tests" / "smooth_presses.json"
SANDBOX = HUB / "tests" / "sandbox_hub.py"
WORK = Path.home() / ".cache" / "hub-speed-check"      # on disk: the snapshot is about 1 GB
RUN = Path("/dev/shm/hub-speed-check")     # the sandbox may write only under /tmp and /dev
PORT = "5079"
TIMEOUT = 2 * 3600
# Ends by itself when the check does: its parent is gone.
SPIN = "import os\nos.nice(19)\np = os.getppid()\nwhile os.getppid() == p: pass"
OPENS, PRESSES = "opens", "presses"


@contextmanager
def busy(on: bool):
    kids = [subprocess.Popen([sys.executable, "-c", SPIN]) for _ in range(os.cpu_count() or 4)] if on else []
    try:
        yield
    finally:
        for k in kids:
            k.kill()
            k.wait()


def hub_env() -> dict:
    env = {**os.environ, "SMOOTH_ROOT": str(RUN), "SANDBOX_ROOT": str(RUN / "vault"), "SANDBOX_SNAPSHOT": str(WORK / "snapshot"), "PYTHONUNBUFFERED": "1"}
    env.pop("HUB_SHELL_PAGES", None)
    return env


def copy_vault() -> str:
    """The sandbox Hub's copy of the vault, made before anything is timed. Left to the sandbox's own start it took longer
    than the 90 s the check waits for an answer, and no press was ever timed.
    "" when it is there, else why it is not: then the presses are left out, the opens run on the live Hub."""
    with (WORK / "check.log").open("a") as log:
        try:
            r = subprocess.run([sys.executable, str(SANDBOX), "--restore"], cwd=HUB, env=hub_env(), stdout=log, stderr=log, timeout=1800, check=False)
            end = f"exit {r.returncode}" if r.returncode else ""
        except (OSError, subprocess.TimeoutExpired) as e:
            end = type(e).__name__
    return end and f"the vault could not be copied, so no press was timed ({end})"


def run_check(pages: list[str], what: str) -> dict:
    """One run of the check: {"timings": [...], "failures": [...]}, with a failure when it did not reach its end."""
    if not pages:
        return {"timings": [], "failures": []}
    out = WORK / "result.json"
    out.unlink(missing_ok=True)
    flags = ["--live", "--only", "computer,phone"] if what == OPENS else ["--saves", "--only", "normal"]
    end = ""
    with (WORK / "check.log").open("a") as log:
        try:
            subprocess.run([sys.executable, str(CHECK), PORT, "--quick", "--pages", ",".join(pages), "--json", str(out), *flags],
                           cwd=HUB, env=hub_env(), stdout=log, stderr=log, timeout=TIMEOUT)
        except (OSError, subprocess.TimeoutExpired) as e:
            end = f" ({type(e).__name__})"
    try:
        got = json.loads(out.read_text())
    except (OSError, ValueError):
        got = {"timings": [], "failures": []}
    if not got.get("done"):
        got["failures"].append(f"the check of the {what} stopped before its end{end}")
    return got


def over(rows: list[dict]) -> list[dict]:
    return [r for r in rows if r["ms"] > r["limit"]]


def sweep(pages: list[str], cases: dict, check=run_check) -> tuple[list[dict], list[str], int]:
    """(still over the limit the second time, everything else that failed twice, how many timings)."""
    slow, failed, n = [], [], 0
    failed += [f"{p}: not in smooth_presses.json, so not timed" for p in pages if p not in cases]
    pages = [p for p in pages if p in cases]
    for load in (False, True):
        for what, todo in ((OPENS, pages), (PRESSES, [p for p in pages if cases[p].get("presses")])):
            with busy(load):
                got = check(todo, what)
                n += len(got["timings"])
                bad = {r["page"] for r in over(got["timings"])} | {p for p in todo for f in got["failures"] if f.startswith(p + " ")}
                lost = [f for f in got["failures"] if not any(f.startswith(p + " ") for p in todo)]
                if bad:
                    was = {(r["page"], r["what"], r["device"]) for r in over(got["timings"])}
                    again = check([p for p in todo if p in bad], what)
                    slow += [{**r, "load": load} for r in over(again["timings"]) if (r["page"], r["what"], r["device"]) in was]
                    lost += [f for f in again["failures"] if f in got["failures"] or f.startswith("the check of")]
                failed += [f for f in lost if f not in failed]
    return slow, failed, n


def name(path: str) -> str:
    """As the Slow tab names a page."""
    text = path.strip("/").replace("-", " ").replace("/", " / ")
    return text[:1].upper() + text[1:] or "Home"


def line(r: dict) -> str:
    return (f"{name(r['page'])} {'on the phone' if r['device'] == 'phone' else 'on the PC'}: {r['what']} took {r['ms'] / 1000:.2f} s, "
            f"the limit is {r['limit'] / 1000:.2f} s" + (" (PC busy)" if r["load"] else ""))


def report(slow: list[dict], failed: list[str], day: str, notify=None, speed=None) -> None:
    """The slow list and one notification per night: its key makes a second run update the first one's."""
    from notify import db as ndb
    from speed import db as sdb

    if slow:
        conn = sdb.connect(speed)
        try:
            for r in slow:
                sdb.record(conn, {"kind": "press" if r["limit"] == sdb.LIMITS["press"]["pc"] else "open", "device": r["device"], "page": r["page"],
                                  "action": f"Nightly check: {r['what']}"[:120], "total": r["ms"], "parts": {}})
        finally:
            conn.close()
        top = max(slow, key=lambda r: r["ms"] / r["limit"])
        rest = len({r["page"] for r in slow} - {top["page"]})
        title = f"{name(top['page'])} is slow: {top['ms'] / 1000:.1f} s" + (f", and {rest} more page{'s' * (rest > 1)}" if rest else "")
    elif failed:
        title = "The nightly speed check could not finish"
    else:
        return
    worst = sorted(slow, key=lambda r: -r["ms"] / r["limit"])
    body = "\n".join([*map(line, worst[:8]), *(f"Not timed: {f}" for f in failed[:5])])
    ndb.post("speed", title, body, "/machines/?tab=slow", push=bool(slow) or any(f.startswith("the check of") for f in failed),
             key=f"speed-check:{day}", conn=notify)


def run(pages: list[str] | None = None, dry: bool = False) -> dict:
    """The job's work: the fields of its run record."""
    import shell

    shutil.rmtree(WORK, ignore_errors=True)     # last night's copy of the vault and log
    WORK.mkdir(parents=True)
    try:
        cases = json.loads(CASES.read_text())
        no_copy = copy_vault()
        slow, failed, n = sweep(pages or list(shell.SHELL_PAGES), {p: {} for p in cases} if no_copy else cases)
        failed += [no_copy] if no_copy else []
    finally:
        for d in (RUN, WORK / "snapshot", WORK / "snapshot.partial"):
            shutil.rmtree(d, ignore_errors=True)
    if not dry:
        report(slow, failed, datetime.now().date().isoformat())
    return {"status": "ok" if n else "failed", "timed": n, "slow": [line(r) for r in slow], "failed_checks": failed[:20],
            "outcome": f"{n} timings, {len(slow)} over the limit" + (f", {len(failed)} could not be timed" if failed else "")}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--pages", default="")
    ap.add_argument("--dry", action="store_true")
    a = ap.parse_args()
    sys.path[:0] = [str(HUB), str(HUB.parent), str(HUB.parent.parent)]
    print(json.dumps(run([p for p in a.pages.split(",") if p], a.dry), indent=1))
