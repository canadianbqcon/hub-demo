#!/usr/bin/env python3
"""Workbench CLI: reads data/workbench.db directly, no Hub process needed.

`status <slug> <kind>` prints the current verdict: one of approved,
sent_back, not_applicable, abandoned, none. On sent_back, the comment
on a second line; on an approved design pick, the picked letter, then the picked card's title
(recorded by the page since 2026-09-29; older picks have no title line),
then a "note: " line when he typed a note with the pick (since 2026-10-15). This is what the build skill polls (background until-loop)
to get an approval click back into the session; see spec §3.

Exit 0 always, except exit 3 when the DB file is missing: this CLI never
creates it (that's db/migrate.py's job), so a fresh checkout with no
migration run yet fails loud instead of silently reporting "none".
"""

from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import store  # noqa: E402


def cmd_status(slug: str, kind: str) -> int:
    path = store.db_path()
    if not path.exists():
        print(f"workbench db not found: {path}", file=sys.stderr)
        return 3
    if kind == "interview":
        return _print_interview_status(slug)
    return _print_row(store.current(slug, kind))


def _print_interview_status(slug: str) -> int:
    """Derived from the topic rows, never the last interview row: a reopen after completion reads none."""
    st = store.interview_state(slug)
    if st["malformed"]:
        print("malformed")
        print(st["error"], file=sys.stderr)
        return 2
    print("approved" if st["open"] == 0 else "none")
    return 0


_TAG_WORDS = {"you": "You", "disk": "from disk", "proposed": "proposed"}


def cmd_interview(slug: str) -> int:
    """Print the spec's `## Interview` section; stdout stays empty unless every topic is closed."""
    if not store.db_path().exists():
        print(f"workbench db not found: {store.db_path()}", file=sys.stderr)
        return 3
    iv = store.load_interview(slug)
    st = store.interview_state(slug, iv=iv)
    if st["malformed"]:
        print(f"interview file is malformed: {st['error']}", file=sys.stderr)
        return 2
    still = [t["key"] for t in st["topics"] if t["state"] == "open"]
    if still:
        print(f"{len(still)} open topics: {', '.join(still)}", file=sys.stderr)
        return 1
    out = ["## Interview", ""]
    for t, s in zip(iv["topics"], st["topics"]):
        head = store.INTERVIEW_KEYS.get(t["key"], t["title"])
        out += [f"### {head}"]
        if s["state"] == "answered":
            # a line of his starting with # is indented so it can never open a heading
            lines = [l.strip() for l in s["words"].splitlines() if l.strip()]
            out += ["- " + ("  " + l if l.startswith("#") else l) for l in lines]
            src = "Source: Sam"
        elif s["state"] == "confirmed":
            out += ["- " + b for b in t["answer"]]
            src = "Source: " + ", ".join(_TAG_WORDS[x] for x in t["tags"]) + ", confirmed by Sam"
        else:
            out += ["- " + b for b in t["answer"]]
            src = "Source: waived by Sam"
        out += ["", src, ""]
    print("\n".join(out).rstrip("\n"))
    return 0


def _print_row(row) -> int:
    if row is None:
        print("none")
        return 0
    print(row["verdict"])
    if row["verdict"] == "sent_back":
        print(row["comment"] or "")
    elif row["verdict"] == "approved" and row["choice"]:
        print(row["choice"])
        # the letter is a position that re-letters after a delete or fork; the
        # page records the picked card's title as a "title: " comment, and that is
        # the pick. Other writers (import_rig) leave notes without the prefix.
        # A note he typed with the pick rides on its own "note: " line, printed as is.
        lines = (row["comment"] or "").split("\n")
        if lines[0].startswith("title: "):
            print(lines[0][len("title: "):])
        for line in lines:
            if line.startswith("note: "):
                print(line)
    return 0


def cmd_seq(slug: str, kind: str) -> int:
    """Newest decision seq for this slug/kind, hash-blind (0 if none). A waiter
    snapshots it at handoff and wakes when it grows: `status` alone cannot tell
    a second fork or send-back from the first, since both read `sent_back`."""
    path = store.db_path()
    if not path.exists():
        print(f"workbench db not found: {path}", file=sys.stderr)
        return 3
    with store._conn(None) as conn:
        r = conn.execute(
            "SELECT MAX(seq) FROM decisions WHERE build_slug = ? AND kind = ?", (slug, kind)
        ).fetchone()
    print(r[0] or 0)
    return 0


def tick(fn):
    # a 20 s poll over hours hits a Hub write holding the lock past busy_timeout, or a file
    # deleted between rglob and stat; either used to kill the watcher with exit 1 (2026-11-11,
    # jc-map-rework died after 56 min), so a failed tick just waits for the next one
    try:
        return fn()
    except (sqlite3.OperationalError, OSError) as e:
        print(f"poll skipped: {e}", file=sys.stderr)
        return None


def _wait_interview(slug: str) -> int:
    """Poll the derived state every 20 s until no topic is open (the interview row only wakes the conductor)."""
    import time
    while True:
        st = tick(lambda: store.interview_state(slug))
        if st is not None and (st["malformed"] or st["open"] == 0):
            return _print_interview_status(slug)
        time.sleep(20)


def cmd_wait(slug: str, kind: str, since: int | None = None) -> int:
    """Block until a decision row newer than `since` lands for slug/kind, then
    print `status`. Keyed on rows, not on status text, so a second fork or
    send-back wakes it too. Pass `since` (the `seq` read BEFORE the round's
    first file write): a click made while the files were still being edited
    is then caught; a self-snapshot taken later would swallow it (2026-10-11)."""
    import contextlib
    import io
    import time

    # picks are filed under the option set's folder name: a design wait on a
    # build slug would sleep forever (2026-10-17), so refuse it up front
    if kind == "design" and not (store._roots()["design"] / slug).is_dir():
        print(f"no option set named {slug!r}: a design wait takes the set's folder name, not the build slug", file=sys.stderr)
        return 2

    def newest() -> int:
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            cmd_seq(slug, kind)
        return int(buf.getvalue().strip() or 0)

    def latest():
        with store._conn(None) as conn:
            return conn.execute(
                "SELECT * FROM decisions WHERE build_slug = ? AND kind = ? ORDER BY seq DESC LIMIT 1",
                (slug, kind),
            ).fetchone()

    if kind == "interview":
        return _wait_interview(slug)

    # an approval (or abandon) is final: nothing more can come, so a wait started after it
    # would sleep forever while the session tells him it is waiting (2026-11-12)
    row = latest()
    if row is not None and row["verdict"] in ("approved", "abandoned", "not_applicable") and (since is None or row["seq"] <= since):
        print(f"already decided before this wait started (seq {row['seq']}, {row['decided_at']} UTC): nothing is waiting on him", file=sys.stderr)
        return _print_row(row)

    # Workbench lists a set under Waiting on you only while ready.txt is at least as new as every other
    # file in it (api._option_item); otherwise it sits under Pending as Claude's, so both sides wait.
    # 2026-11-13: wb-walk-head (a css edit 43 s after the stamp) and clash-helper-tile (never stamped).
    if kind == "design":
        def unready():
            d = store._roots()["design"] / slug
            stamp = d / "ready.txt"
            if not stamp.exists():
                return "it has no ready.txt (never stamped handed over)"
            files = [p for p in d.rglob("*") if p.is_file() and p.name not in ("ready.txt", "build.txt")]
            late = max(files, key=lambda p: p.stat().st_mtime, default=None)
            if late and late.stat().st_mtime > stamp.stat().st_mtime:
                return f"{late.relative_to(d)} changed after the stamp"
            return None
        why = unready()
        if why:
            print(f"{slug} is not on his Waiting list yet ({why}; your turn end stamps it, but this wait runs inside the turn). "
                  "Write ready.txt in it after the last edit (no fit check before the pick), then wait.", file=sys.stderr)
            return 4

    start = newest() if since is None else since

    while (n := tick(newest)) is None or n <= start:
        time.sleep(20)
        why = kind == "design" and tick(unready)
        if why:   # edited after hand-over: it just dropped off his list, so wake the tab
            print(f"{slug} dropped off his Waiting list: {why}. Rerun shot_set.py on it, then wait again.", file=sys.stderr)
            return 4
    # print the row that woke us, not the hash-matched current one: an edit
    # after the click changes the folder hash and `status` would say none.
    return _print_row(latest())


def cmd_close(slug: str, reason: str) -> int:
    """Record an option set as abandoned, with why: the way to take a dead set off his list.
    Deleting its ready.txt only moved it to Pending, where it sat with a sent-back pip
    and no owner (2026-11-12, hub-notify-stacks)."""
    folder = store._roots()["design"] / slug
    if not folder.is_dir():
        print(f"no option set named {slug!r}", file=sys.stderr)
        return 2
    row = store.record(slug, "design", folder, "abandoned", comment=reason)
    print(f"closed {slug} (seq {row['seq']}): {reason}")
    return 0


def main(argv=None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if len(argv) == 3 and argv[0] == "close":
        return cmd_close(argv[1], argv[2])
    if len(argv) == 3 and argv[0] == "status":
        return cmd_status(argv[1], argv[2])
    if len(argv) == 2 and argv[0] == "interview":
        return cmd_interview(argv[1])
    if len(argv) == 3 and argv[0] == "seq":
        return cmd_seq(argv[1], argv[2])
    if len(argv) in (3, 4) and argv[0] == "wait":
        return cmd_wait(argv[1], argv[2], int(argv[3]) if len(argv) == 4 else None)
    print("usage: cli.py status|seq <slug> <kind> | interview <slug> | wait <slug> <kind> [since] | close <set> <reason>", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
