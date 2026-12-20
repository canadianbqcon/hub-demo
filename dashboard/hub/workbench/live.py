"""The Workbench waiting list on the server: one port of the page's groupBuilds + inboxRows
(workbench-docs.jsx), so the drawer (/workbench/api/live) and the bell (notify/sources.py)
read the same rule as the page. tests/test_workbench_live.py runs the page's own JS and this
port over one fixture and compares the rows field by field, so a change to either fails there.
Design: docs/specs/2026-12-07-workbench-drawer-design.md section 1.
"""

from __future__ import annotations

import os
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from workbench import api

store = api.store  # the module object api.py uses (it imports workbench/store.py bare)


def _history() -> list:
    # the columns inboxRows reads, in /api/history's order (latestRow keeps the first of equal seqs)
    with store._conn() as conn:
        rows = conn.execute("SELECT seq, build_slug, kind, here(doc_path) AS doc_path, doc_sha256, verdict, decided_at"
                            + api.HISTORY_ORDER).fetchall()
    return [dict(r) for r in rows]


def _marks() -> list:
    from marks import store as marks_store
    return marks_store.session_counts()


def _names() -> dict:
    import names
    try:
        return names._load(names._cache_path())
    except Exception:  # noqa: BLE001 - names are cosmetic: the trimmed title stands in
        return {}


def load_state() -> dict:
    """S as the Workbench page builds it in loadAll(), from the functions its endpoints call.
    A source that raises is named in failed and left empty, as the page does."""
    load = {"specs": lambda: api._docs("spec"), "plans": lambda: api._docs("plan"),
            "interviews": api._interview_list, "checklists": api._checklist_list, "options": api._options, "history": _history, "marks": _marks}
    state = {"names": _names(), "failed": []}
    with ThreadPoolExecutor(max_workers=len(load)) as pool:  # /mnt/c latency, not CPU
        futs = {k: pool.submit(f) for k, f in load.items()}
    for k in futs:
        try:
            state[k] = futs[k].result()
        except Exception:  # noqa: BLE001 - fail visible: the drawer says the list may be incomplete
            state[k] = []
            state["failed"].append(k)
    return state


# ── the page's helpers, ported line for line ─────────────────────────────


def _stamp(s) -> float:
    """stamp(): a bare date is UTC midnight, a datetime without an offset is UTC; 0 when unreadable."""
    if not s:
        return 0
    s = str(s).replace(" ", "T")
    try:
        t = datetime.fromisoformat(s[:-1] if s.endswith("Z") else s)
    except ValueError:
        return 0
    return (t if t.tzinfo else t.replace(tzinfo=timezone.utc)).timestamp() * 1000


def _latest_rows(state) -> dict:
    """(kind, doc_path) -> its highest-seq row (the first of equal seqs, as latestRow keeps),
    built once per state instead of a scan of the whole ledger per lookup."""
    if "_latest" not in state:
        idx = {}
        for r in state.get("history") or []:
            k = (r["kind"], r["doc_path"])
            if k not in idx or (r.get("seq") or 0) > (idx[k].get("seq") or 0):
                idx[k] = r
        state["_latest"] = idx
    return state["_latest"]


def _badge(latest, kind, path):
    row = latest.get((kind, path))
    return row["verdict"] if row else None


def _is_closed(v, kind) -> bool:
    return v in ("approved", "not_applicable") or (kind == "design" and v == "abandoned")


def _waits_on_him(latest, kind, d) -> bool:
    row = latest.get((kind, d["path"]))
    if not row:
        return True
    return (row["verdict"] == "sent_back" and bool(d.get("sha256")) and bool(row.get("doc_sha256"))
            and d["sha256"] != row["doc_sha256"])


_SHORT = re.compile(r"\s*(?:[—–:-]\s*)?(?:design(?: spec)?|spec|implementation plan|plan|interview)$", re.I)


def short_title(t) -> str:
    return _SHORT.sub("", str(t or "")).strip() or t


def _set_no(slug) -> int:
    m = re.search(r"-(\d+)-", slug)
    return int(m.group(1)) if m else -1


def builds(state) -> dict:
    """groupBuilds(): slug -> {slug, title, steps}; steps run interview, checklist, sets, spec, plan."""
    by = {}

    def get(slug):
        return by.setdefault(slug, {"slug": slug, "spec": None, "plan": None, "interview": None, "checklist": None, "sets": []})

    def step(key, kind, d):
        return {"key": key, "kind": kind, "path": d["path"], "slug": d["slug"], "title": d.get("title"),
                "rides": bool(d.get("rides"))}

    for d in state.get("interviews") or []:
        get(d["slug"])["interview"] = {**step("interview", "interview", d), "open": d.get("open")}
    for d in state.get("checklists") or []:  # a move checklist is a build of one step
        get(d["slug"])["checklist"] = step("checklist", "checklist", d)
    for kind in ("specs", "plans"):
        for d in state.get(kind) or []:  # newest first: the first doc per slug is the build's (a re-dated spec)
            b = get(d["slug"])
            if not b[kind[:-1]]:
                b[kind[:-1]] = step(kind[:-1], kind[:-1], d)
    for d in sorted(state.get("options") or [], key=lambda d: d.get("joined") or d.get("mtime") or 0):
        get(d.get("build") or d["slug"])["sets"].append(step(d["slug"], "design", d))
    for b in by.values():
        b["sets"].sort(key=lambda s: _set_no(s["slug"]))
        b["steps"] = ([b["interview"]] if b["interview"] else []) + ([b["checklist"]] if b["checklist"] else []) + b["sets"] + \
            ([b["spec"]] if b["spec"] else []) + ([b["plan"]] if b["plan"] else [])
        b["title"] = next((s["title"] for s in (b["spec"], b["plan"], b["sets"][0] if b["sets"] else None, b["interview"], b["checklist"])
                           if s), None) or b["slug"]
    return {k: b for k, b in by.items() if b["steps"]}


def _open_step(state, b):
    """isNext's first step: the first one not closed, a spec riding on its plan (api.riding_spec) skipped.
    None with no ledger, where every step would read as open."""
    if "history" in (state.get("failed") or ()):
        return None
    h = _latest_rows(state)
    for s in b["steps"]:
        if s["kind"] == "interview":
            if s.get("open") != 0:
                return s
        elif not _is_closed(_badge(h, s["kind"], s["path"]), s["kind"]) and not s.get("rides"):
            return s
    return None


def _session_ms(s) -> float:
    """sessionStart(): YYYY-MM-DD-HHMMSS read as local time."""
    try:
        return datetime.strptime(s[:15], "%Y-%m-%d-%H%M").timestamp() * 1000
    except ValueError:
        return 0


def rows(state) -> list:
    """inboxRows(): one row per thing waiting on him, newest first, plus what the drawer needs
    to act on it (path, sha256; cards for sets; doc_title for sign-offs)."""
    h = _latest_rows(state)
    names = state.get("names") or {}
    bs = builds(state)

    def name(slug):
        b = bs.get(slug)
        return (names.get(b["title"]) or short_title(b["title"])) if b else slug

    def is_next(slug, path):
        b = bs.get(slug)
        first = _open_step(state, b) if b else None
        return not first or first["path"] == path

    specs = state.get("specs") or []
    out = []
    if "history" in (state.get("failed") or ()):
        # no ledger: every signed doc and picked set would read as waiting, so none are listed (the drawer
        # says the list is incomplete); interviews and marks do not read the ledger and stay
        specs, state = [], dict(state, plans=[], options=[], checklists=[])  # a checklist's approved reads the ledger too
    for d in state.get("interviews") or []:
        if not (isinstance(d.get("open"), (int, float)) and d["open"] > 0):
            continue
        n = name(d["slug"])
        out.append({"key": f"build:{d['slug']}:interview", "source": "build", "kind": "answer", "verb": "Answer",
                    "object": f"the {n} interview, {d['open']} left", "tag": n, "time": (d.get("mtime") or 0) * 1000,
                    "open": {"build": d["slug"], "step": "interview"}, "path": d["path"], "sha256": d.get("sha256")})
    for d in state.get("checklists") or []:
        if d.get("approved"):
            continue
        out.append({"key": f"build:{d['slug']}:checklist", "source": "build", "kind": "check", "verb": "Approve",
                    "object": f"the {d['title']}, {d['n']} items", "tag": name(d["slug"]), "time": (d.get("mtime") or 0) * 1000,
                    "open": {"build": d["slug"], "step": "checklist"}, "path": d["path"], "list_hash": d.get("list_hash")})
    for kind, docs in (("spec", specs), ("plan", state.get("plans") or [])):
        for i, d in enumerate(docs):
            if any(o["slug"] == d["slug"] for o in docs[:i]):
                continue  # groupBuilds keeps the newest doc per slug
            if d.get("blocked") or d.get("rides") or not _waits_on_him(h, kind, d) or not is_next(d["slug"], d["path"]):
                continue
            n = name(d["slug"])
            both = d.get("also") if kind == "plan" else None
            row = {"key": f"build:{d['slug']}:{kind}", "source": "build", "kind": "sign-off", "verb": "Sign off",
                   "object": f"the {n} {'spec and plan' if both else kind}", "tag": n,
                   "time": d["mtime"] * 1000 if d.get("mtime") else _stamp(d.get("date")),
                   "open": {"build": d["slug"], "step": kind}, "path": d["path"], "sha256": d.get("sha256"),
                   "doc_title": d.get("title")}
            if both:  # the plan's Approve names the spec riding on it, at the version he was shown (api_decide)
                row["also"] = both
            out.append(row)
    for d in state.get("options") or []:
        one, oneoff, slug = d.get("cards") == 1, not d.get("build"), d.get("build") or d["slug"]
        if d.get("ready") is False or not _waits_on_him(h, "design", d) or not is_next(slug, d["path"]):
            continue
        out.append({"key": f"{'oneoff' if oneoff else 'build'}:{slug}:{d['slug']}", "source": "oneoff" if oneoff else "build",
                    "kind": "check" if one else "pick", "verb": "Check" if one else "Pick", "object": short_title(d.get("title")),
                    "tag": "One-off" if oneoff else name(slug), "time": (d.get("mtime") or 0) * 1000,
                    "open": {"build": slug, "step": d["slug"]}, "path": d["path"], "sha256": d.get("sha256"),
                    "set": d["slug"], "cards": d.get("cards")})
    for m in state.get("marks") or []:
        w = max(0, m.get("waiting") or 0)  # the page also subtracts its held marks; the drawer does that itself
        if not w > 0:
            continue
        s = m["session"]
        t = _session_ms(s)
        at = datetime.fromtimestamp(t / 1000)
        out.append({"key": f"mark:{s}:walk", "source": "mark", "kind": "check", "verb": "Check",
                    "object": f"{w} mark{'' if w == 1 else 's'}",
                    "tag": f"Marks, {at.hour % 12 or 12}:{at.minute:02d} {'AM' if at.hour < 12 else 'PM'}",
                    "time": t, "open": {"walk": s}})
    return sorted(out, key=lambda r: (-r["time"], r["key"]))


def claude(state, base=None) -> list:
    """Builds Claude is working on: open build markers whose owner is still the claude process
    that claimed it (pid and start time, so a recycled pid does not count), each with its name
    and the first open step of its chain ("building" when every step is closed)."""
    from marks import store as marks_store
    d = base or api.markers_dir()
    try:
        files = sorted(d.glob("*.json"))
    except OSError:
        return []
    bs = builds(state)
    names = state.get("names") or {}
    out = []
    for f in files:
        m = api._marker(f.stem, d) or {}
        pid = m.get("owner_pid")
        if not (isinstance(pid, int) and pid > 0 and os.path.exists(f"/proc/{pid}")  # cheap filter before ps
                and marks_store.lane_alive({"pid": pid, "start": m.get("owner_start_time")})):
            continue
        b = bs.get(f.stem)
        st = _open_step(state, b) if b else None
        out.append({"slug": f.stem, "name": (names.get(b["title"]) or short_title(b["title"])) if b else f.stem,
                    "step": (short_title(st["title"]) if st["kind"] == "design" else st["key"]) if st else "building"})
    return out
