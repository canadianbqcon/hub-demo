"""Mark mode CLI: the /marks skill's only door into data/marks/.

  list [--open]                 sessions and marks as JSON (--open drops fixed marks, so it never says what waits on him)
  waiting [<session>]           the report's Required line per session with marks waiting on his click
                                (`- **Waiting on you on Workbench: N.** #a, #b <walk link>`); prints nothing when none
  new <url> (--sel CSS | --rect X,Y,W,H) --comment TEXT [--session S] [--viewport WxH] [--click SEL]
                                Claude marks a Hub change he asked for in chat, before touching code: renders the page
                                headlessly in his current look (data/workbench/viewer-theme.json), saves NN-crop.png and
                                NN-full.png with the element highlighted, owned by this lane. --session adds to one walk.
                                Prints {"session", "n", "crop"}; the rest is the normal aftershot / set fixed flow
  show <session> <n>            one mark as JSON, with absolute PNG paths
  aftershot <session> <n> [--click SEL] [--changed SEL]
                                re-render the mark's url/viewport/scroll into NN-after.png, cut to the before crop's frame;
                                --click opens a view the page keeps in memory first (a mark over a Hub PDF picks its own);
                                --changed boxes what the fix changed, in the mark's red, on every Claude-drawn mark
  set <session> <n> <status> [--note TEXT]
                                open | fixing | fixed; --note says what changed (Workbench walk-through).
                                A fixing note is a question for him and must carry 2+ numbered answers
                                ("1. Yes", "2. No"), which the card draws as buttons; exit 2 otherwise
  doc <session> <n>             for a mark over a PDF in the Hub (jobs resume or cover letter viewer): the
                                file, its editable .html source, the page, and the text under the mark
  close <session> <n>           record his close in the ledger, delete the mark's PNGs and entry; exit 1 naming any file that stuck
  to-options <session> <n> <slug>
                                the mark becomes Workbench option set <slug> (written first): its words and shots go
                                into the set's mark.html, an approved ledger row names the set, the mark is deleted
  wait <session> <n>...       block until each of these fixed marks has his Workbench answer, then print
                                {"closed": [n...], "sent_back": [{n, comment, reply}...]}
  claim SESSION:N ... [--to PID] [--label TEXT]
                                take these marks for this Claude session's lane, or hand them to the live
                                claude PID given; a mark moves only when free (no owner, ours, or a dead owner).
                                Prints {"claimed": [...], "refused": [{mark, owner}...]}; exit 1 if any refused
  watch [--own-only] [--label TEXT]
                                block until a mark this lane owns is open or sent back, or a free mark appears
                                (claimed for this lane before printing; one on a page another live lane works
                                goes to that lane), then print [{session, n, status, comment, reply, options}...];
                                the /marks cycle's wake-up (options true: his Make options click, run /workbench
                                in its own tab). --own-only takes no free marks

Lanes: a mark's `owner` is the claude process working it, found by walking up from this process.
set, aftershot and close exit 5 naming the owner when another live Claude session owns the mark,
and take a free mark for this lane. His Hub clicks are never blocked and keep the owner.

Nothing else deletes marks. Design: docs/specs/2026-10-12-hub-mark-mode-design.md §5.
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from marks import render, store  # noqa: E402

STATUSES = ("open", "fixing", "fixed")


def _with_paths(session, mark):
    folder = store.marks_root() / session
    out = dict(mark, session=session)
    for kind in ("crop", "full", "after"):
        p = folder / f"{mark['n']:02d}-{kind}.png"
        out[kind] = str(p) if p.exists() else None
    return out


def _mark(session, n):
    for m in store.load(session)["marks"]:
        if m["n"] == n:
            return m
    raise KeyError(f"no mark {n} in {session}")


def wait(session, ns, poll=10, root=None):
    """Block until none of marks `ns` (the ones put on the walk-through) is
    still `fixed` (Close removes the mark, Send back flips it to `fixing` with
    a reply), then report both. Taking ns, not a snapshot of what is fixed when
    the wait starts, keeps an answer clicked before the wait began. A session
    folder gone entirely means every mark was closed."""
    def marks():
        try:
            return store.load(session, root)["marks"]
        except FileNotFoundError:
            return []
    start = set(ns)
    while True:
        now = marks()
        if not any(m["n"] in start and m.get("status") == "fixed" for m in now):
            break
        time.sleep(poll)
    left = {m["n"]: m for m in now}
    return {
        "closed": sorted(n for n in start if n not in left),
        "sent_back": [{"n": n, "comment": left[n].get("comment"), "reply": left[n].get("reply")}
                      for n in sorted(start) if n in left and left[n].get("reply")],
    }


def _page(m):
    return urlsplit(m.get("url") or "").path


def watch(me, own_only=False, poll=10, root=None):
    """Block until some mark needs this lane (`me`): new (`open`) or sent back
    (`fixing` with his reply). Returns only marks this lane owns, plus free ones
    (no owner, or a dead owner) it claimed under the lock before returning, so
    two watching tabs never get the same mark. A free mark on a page another
    live lane is working (and this lane is not) is handed to that lane instead,
    but only while that lane has a watch running (store.watching_lanes).
    `own_only` takes no free marks (an option-set tab, a split's second tab).
    A mark set aside for him is answered on the mark (`set ... fixing --note`),
    which clears his reply, so it stays quiet until he answers."""
    while True:
        alive = {}

        def live(o):
            k = (o.get("pid"), o.get("start"))
            if k not in alive:  # noqa: B023  # called within the same iteration
                alive[k] = store.lane_alive(o)  # noqa: B023  # called within the same iteration
            return alive[k]  # noqa: B023  # called within the same iteration
        sessions = store.list_sessions(open_only=True, root=root)
        watching = store.watching_lanes()
        held = store.handoff_held(me)   # free marks a handoff still lists wait for its resumer
        mine, theirs = set(), {}
        for s in sessions:
            for m in s["marks"]:
                o = m.get("owner")
                if store.same_lane(o, me):
                    mine.add(_page(m))
                elif o and live(o) and (o.get("pid") in watching or store.live_pid(o) in watching) and not (o.get("label") or "").startswith("options "):
                    # an option-set tab works one mark; same-page marks never route to it.
                    # Only a lane with a watch running gets handed marks; a parked one would sit on them.
                    theirs.setdefault(_page(m), o)
        due = []
        for s in sessions:
            own, take, give = [], [], []
            for m in s["marks"]:
                if not (m.get("status") == "open" or (m.get("status") == "fixing" and m.get("reply"))):
                    continue
                o = m.get("owner")
                if store.same_lane(o, me):
                    own.append(m)
                elif (o and live(o)) or (s["session"], m["n"]) in held:
                    continue
                elif _page(m) in theirs and _page(m) not in mine:
                    give.append(m)
                elif not own_only:
                    take.append(m)
            for m in give:
                store.claim(s["session"], [m["n"]], me, to=theirs[_page(m)], root=root)
            got = set(store.claim(s["session"], [m["n"] for m in take], me, root=root)["claimed"]) if take else set()
            due += [{"session": s["session"], "n": m["n"], "status": m.get("status"), "comment": m.get("comment"),
                     "reply": m.get("reply"), "options": bool(m.get("options"))}
                    for m in own + [m for m in take if m["n"] in got]]
        if due:
            return due
        time.sleep(poll)


def _his_look(root=None):
    """The theme he is on now, as the Hub last saved it ({} when unknown: the shot renders light)."""
    vault = Path(root) if root else store.vault_root()
    try:
        saved = json.loads((vault / "data" / "workbench" / "viewer-theme.json").read_text())
    except (OSError, ValueError):
        return {}
    return {k: saved.get(key) for k, (key, _ok) in render.LOOKS.items() if saved.get(key)}


def new(a, me, shoot=None, vault=None, root=None):
    """A mark Claude draws itself for a change he asked for in chat (his 2026-12-09 ask: "you mark the
    changes, fix them, then ask me if good"). Same mark as his, so aftershot, set fixed, the walk-through
    and his Close / Send back all work unchanged; `by` says who drew it, `sel` lets the after shot
    scroll to the same element. None when the page could not be shot."""
    w, _, h = a.viewport.partition("x")
    viewport = {"w": int(w), "h": int(h)}
    rect = dict(zip("xywh", map(int, a.rect.split(",")), strict=False)) if a.rect else {}
    scroll = {"x": 0, "y": 0}
    look = _his_look(vault)
    shot = (shoot or render.shoot)(a.url, viewport, scroll, rect, look=look, click=a.click, locate=a.sel)
    if shot is None or not rect:
        return None
    full, crop = shot
    session = a.session or store.new_session(root=root)
    meta = {"url": a.url, "viewport": viewport, "scroll": scroll, "rect": rect, "look": look, "kind": "box",
            "comment": a.comment, "by": "claude", "owner": me, "capture": "rerender"}
    meta.update({k: v for k, v in (("sel", a.sel), ("click", a.click)) if v})
    n = store.add_mark(session, meta, crop, full, root=root)
    return {"session": session, "n": n, "crop": str(store.marks_root(root) / session / f"{n:02d}-crop.png")}


def _pairs(items):
    """SESSION:N ... -> {session: [n, ...]}"""
    out = {}
    for it in items:
        s, _, n = it.rpartition(":")
        out.setdefault(s, []).append(int(n))
    return out


_PDF_TAG = re.compile(r'data-pdf="([^"]+)"[^>]*?data-page="(\d+)"')
_RESUME_VIEW = re.compile(r"^/jobs/api/resumes/(\d+)/view$")


def _resume_file(url, root=None):
    """The vault file behind a jobs viewer URL, read from data/jobs.db; None for any other URL."""
    m = _RESUME_VIEW.match(url)
    if not m:
        return None
    vault = Path(root) if root else store.vault_root()
    con = sqlite3.connect(f"file:{vault / 'data' / 'jobs.db'}?mode=ro", uri=True)
    try:
        row = con.execute("SELECT file_path FROM resumes WHERE id = ?", (int(m.group(1)),)).fetchone()
    finally:
        con.close()
    return vault / row[0] if row else None


def doc(mark, resolve=_resume_file):
    """Where a mark over a pdf.js page lands in the document. The viewer tags each page
    canvas with data-pdf and data-page (jobs-surfaces-a.jsx renderPdf); the mark's rect,
    taken as a share of that canvas's rect, is the same share of the PDF page.
    None when the mark is not over a tagged PDF page.
    A passage mark (kind "doc", from the resume pop-out) names the file and page itself and
    its text is the quote he highlighted."""
    d = mark.get("doc")
    if isinstance(d, dict) and d.get("pdf"):
        pdf = resolve(d["pdf"])
        ok = bool(pdf and pdf.exists())
        html = pdf.with_suffix(".html") if ok else None
        return {"url": d["pdf"], "page": d.get("page"), "share": None, "pdf": str(pdf) if ok else None,
                "html": str(html) if html and html.exists() else None, "text": mark.get("quote")}
    for e in mark.get("elements") or []:
        t = _PDF_TAG.search(e.get("html") or "")
        b = e.get("rect") or {}
        if not t or not b.get("w") or not b.get("h"):
            continue
        r = mark["rect"]
        share = lambda v, o, n: min(1.0, max(0.0, (v - o) / n))  # noqa: E731
        box = (share(r["x"], b["x"], b["w"]), share(r["y"], b["y"], b["h"]),
               share(r["x"] + r["w"], b["x"], b["w"]), share(r["y"] + r["h"], b["y"], b["h"]))
        out = {"url": t.group(1), "page": int(t.group(2)), "share": [round(v, 4) for v in box],
               "pdf": None, "html": None, "text": None}
        pdf = resolve(t.group(1))
        if pdf and pdf.exists():
            import fitz
            out["pdf"] = str(pdf)
            html = pdf.with_suffix(".html")
            out["html"] = str(html) if html.exists() else None
            with fitz.open(pdf) as d:
                pg = d[min(out["page"], len(d)) - 1]
                W, H = pg.rect.width, pg.rect.height
                clip = fitz.Rect(box[0] * W, box[1] * H, box[2] * W, box[3] * H)
                # whole lines the mark touches: a clip cuts glyphs at its edge, and a whole line is what
                # gets searched for in the .html source
                lines = {}
                for w in pg.get_text("words"):
                    if fitz.Rect(w[:4]).intersects(clip):
                        lines.setdefault((w[5], w[6]), [])
                for w in pg.get_text("words"):
                    if (w[5], w[6]) in lines:
                        lines[(w[5], w[6])].append(w[4])
                out["text"] = "\n".join(" ".join(ws) for _, ws in sorted(lines.items()))
        return out
    return None


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="marks")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list").add_argument("--open", action="store_true")
    sub.add_parser("waiting").add_argument("session", nargs="?")
    for name in ("show", "aftershot", "close", "doc"):
        p = sub.add_parser(name)
        p.add_argument("session")
        p.add_argument("n", type=int)
        if name == "aftershot":
            # marks saved before the look was recorded: say which theme and surface he was on
            p.add_argument("--theme")
            p.add_argument("--surface")
            p.add_argument("--click")
            p.add_argument("--changed", help="CSS selector of what the fix changed; boxed in red on the after shot")
    p = sub.add_parser("set")
    p.add_argument("session")
    p.add_argument("n", type=int)
    p.add_argument("status", choices=STATUSES)
    p.add_argument("--note")
    p = sub.add_parser("new")
    p.add_argument("url")
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--sel")
    g.add_argument("--rect")
    p.add_argument("--comment", required=True)
    p.add_argument("--session")
    p.add_argument("--viewport", default="1440x900")
    p.add_argument("--click")
    p = sub.add_parser("to-options")
    p.add_argument("session")
    p.add_argument("n", type=int)
    p.add_argument("slug")
    p = sub.add_parser("wait")
    p.add_argument("session")
    p.add_argument("n", type=int, nargs="+")
    p = sub.add_parser("claim")
    p.add_argument("marks", nargs="+", metavar="SESSION:N")
    p.add_argument("--to", type=int, metavar="PID")
    p.add_argument("--label")
    p = sub.add_parser("watch")
    p.add_argument("--own-only", action="store_true")
    p.add_argument("--label")
    a = ap.parse_args(argv)
    me = store.my_lane(getattr(a, "label", None))
    if a.cmd in ("claim", "watch", "new") and me is None:
        print(f"{a.cmd} needs a lane: run it from inside a Claude session", file=sys.stderr)
        return 6
    try:
        return _run(a, me)
    except store.Owned as e:
        print(f"{e}; nothing changed. Leave it to that session, or ask it to hand the mark over "
              f"(M claim {a.session}:{a.n} --to <your pid>)", file=sys.stderr)
        return 5


def _run(a, me) -> int:
    if a.cmd in ("new", "aftershot"):
        # takes turns with other tabs' tests while the PC is full
        sys.path.append(str(Path(__file__).resolve().parents[2]))
        import workload  # pyright: ignore[reportMissingImports]
        workload.wait_turn("Mark screenshot")
    if a.cmd == "list":
        out = [dict(s, marks=[_with_paths(s["session"], m) for m in s["marks"]])
               for s in store.list_sessions(open_only=a.open)]
        print(json.dumps(out, indent=2))
        return 0
    if a.cmd == "waiting":
        # the report's Required line, printed from the store so its count is never assembled by hand
        # (2026-12-07: `list --open` hides fixed marks, and a hand-built line said 1 while 3 waited)
        for s in store.list_sessions():
            ns = [m["n"] for m in s["marks"] if store.waiting_on_him(m)]
            if ns and a.session in (None, s["session"]):
                print(f"- **Waiting on you on Workbench: {len(ns)}.** {', '.join(f'#{n}' for n in ns)} "
                      f"http://localhost:5002/workbench?walk={s['session']}&panel=1")
        return 0
    if a.cmd == "new":
        try:
            out = new(a, me)
        except store.DbBusy as e:   # the ledger locked past busy_timeout, as api.save_mark's 503 (run 30 finding 209)
            print(f"new failed: workbench db busy ({e}), try again", file=sys.stderr)
            return 1
        if out is None:
            print("new failed: render returned nothing (Hub down, bad selector, Chrome missing or a /login landing)",
                  file=sys.stderr)
            return 1
        print(json.dumps(out))
        return 0
    if a.cmd == "show":
        print(json.dumps(_with_paths(a.session, _mark(a.session, a.n)), indent=2))
        return 0
    if a.cmd == "doc":
        out = doc(_mark(a.session, a.n))
        if out is None:
            print("not over a PDF page in the Hub", file=sys.stderr)
            return 1
        print(json.dumps(out, indent=2))
        return 0
    if a.cmd == "aftershot":
        m = _mark(a.session, a.n)
        look = dict(m.get("look") or {}, **{k: v for k, v in (("theme", a.theme), ("surface", a.surface)) if v})
        shot = render.shoot(m["url"], m["viewport"], m.get("scroll") or {"x": 0, "y": 0}, m["rect"], look=look, store=m.get("store"),
                            highlight=False, click=a.click or m.get("click") or render.view_click(m), phone=m.get("phone"),
                            locate=m.get("sel"), changed=a.changed)
        if shot is None:
            print("aftershot failed: render returned nothing (Hub down, Chrome missing or a /login landing)",
                  file=sys.stderr)
            return 1
        store.save_after(a.session, a.n, shot[1], me=me)
        print(_with_paths(a.session, _mark(a.session, a.n))["after"])
        return 0
    if a.cmd == "set":
        # a fresh fix clears the last send-back's reply so the walk-through asks again; the reply moves to
        # `answered`, the words this fix answers, which the walk-through shows as what he said
        extra = {}
        # a held mark's question is answered by clicks, never a typed box (his 223241 #2: "there should never be
        # a full short answer item in marks, always some form of mcq or yes no"); the walk API sends them parsed (numbered_choices)
        if a.note:
            m = _mark(a.session, a.n)
            extra = {"fix_note": a.note, "reply": None, "options": None,
                     "answered": m.get("reply") if m.get("reply") and not m.get("options") else m.get("answered")}
        try:
            store.set_status(a.session, a.n, a.status, me=me, **extra)
        except store.NoQuestion:   # the rule lives in the store; this is its message
            print("a fixing note is a question: give it 2+ numbered answers, one per line "
                  "(\"1. Yes (my pick)\", \"2. No\")", file=sys.stderr)
            return 2
        return 0
    if a.cmd == "wait":
        print(json.dumps(wait(a.session, a.n)))
        return 0
    if a.cmd == "claim":
        to = None
        if a.to is not None:
            to = store.lane_of(a.to, a.label)
            if to is None:
                print(f"pid {a.to} is not a live Claude session, nothing handed over", file=sys.stderr)
                return 6
        out = {"claimed": [], "refused": []}
        for s, ns in _pairs(a.marks).items():
            r = store.claim(s, ns, me, to=to)
            out["claimed"] += [f"{s}:{n}" for n in r["claimed"]]
            out["refused"] += [{"mark": f"{s}:{x['n']}", "owner": x["owner"]} for x in r["refused"]]
        print(json.dumps(out))
        return 1 if out["refused"] else 0
    if a.cmd == "watch":
        print(json.dumps(watch(me, own_only=a.own_only)))
        return 0
    from workbench import store as wb_store  # package import: bare "store" is marks'
    if a.cmd == "to-options":
        set_dir = wb_store._roots()["design"] / a.slug
        if not (set_dir / "head.html").is_file():
            print(f"no option set {a.slug} (head.html missing): write the set first", file=sys.stderr)
            return 2
        m = _mark(a.session, a.n)
        words = [m.get("comment") or m.get("quote") or ""]
        for _at, w in wb_store.mark_sendbacks(a.session).get(str(a.n), []):
            w = re.sub(r"^make options:?\s*", "", w) if w.startswith("make options") else w
            words.append(w.strip())
        try:
            stuck = store.to_options(a.session, a.n, set_dir, words, wb_store.record_mark, me=me)
        except store.LedgerError:
            print("could not record the verdict, nothing changed", file=sys.stderr)
            return 3
        for p in stuck:
            print(f"could not delete {p}; mark {a.n} kept", file=sys.stderr)
        return 1 if stuck else 0
    try:
        m = _mark(a.session, a.n)
        if m.get("by") == "claude" and m.get("status") == "open" and store.same_lane(m.get("owner"), me):
            # a self-mark on the wrong element: its drawer may drop it before fixing; his marks still need fixed
            store.set_status(a.session, a.n, "fixed", me=me)
        stuck = store.decide(a.session, a.n, "close", reply=None, me=me,
                             record=lambda s, n, v, _w, snap: wb_store.record_mark(s, n, v, "closed from terminal", snap),
                             closed=wb_store.mark_closed)
    except store.NotWaiting:
        print(f"mark {a.n} is not fixed, nothing changed", file=sys.stderr)
        return 2
    except store.LedgerError:
        print("could not record the verdict, nothing changed", file=sys.stderr)
        return 3
    except (KeyError, FileNotFoundError):
        print(f"no mark {a.n}", file=sys.stderr)
        return 4
    for p in stuck:
        print(f"could not delete {p}; mark {a.n} kept", file=sys.stderr)
    return 1 if stuck else 0


if __name__ == "__main__":
    sys.exit(main())
