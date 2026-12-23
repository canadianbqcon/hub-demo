"""Workbench Hub blueprint: routes under /workbench.

Specs and plans are read live off disk and rendered to HTML with Python-
Markdown; approvals are appended to data/workbench.db through workbench.store.
No init() needed: store.py resolves the vault via vault_path.vault_root()
directly (artifacts/forge pattern). Design doc: docs/specs/
2026-09-24-build-creation-mode-design.md §3.
"""

from __future__ import annotations

import functools
import hashlib
import html
import json
import os
import tempfile
import threading
from contextlib import nullcontext
import re
import sqlite3
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, NoReturn

import markdown
from flask import Blueprint, Response, jsonify, request, send_from_directory

sys.path.insert(0, str(Path(__file__).resolve().parent))
import docview  # noqa: E402
import holds  # noqa: E402
import store  # noqa: E402
from sqlite_helpers import db_stamp  # noqa: E402
from numbered_choices import choices_of, other_lines  # noqa: E402  (dashboard/ is on sys.path via store)

bp = Blueprint(
    "workbench",
    __name__,
    template_folder="frontend",
    static_folder="frontend/static",
    url_prefix="/workbench",
)
store.answer_db_errors(bp)



@bp.before_request
def _same_site_writes():
    """Every write here records his decisions, and _body() reads any body as JSON (a text/plain post
    needs no CORS preflight): another site's page could approve a plan. Same-site callers only; the
    hold runner's test-client posts carry no Origin or Sec-Fetch-Site and pass (run 25 finding 182)."""
    from marks.api import _same_site
    if request.method not in ("GET", "HEAD", "OPTIONS") and not _same_site():
        return jsonify({"error": "cross-site write refused"}), 403


_FRONTEND_DIR = Path(__file__).resolve().parent / "frontend"
_MD_EXTENSIONS = ["tables", "fenced_code"]

_DATE_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})-")
_TITLE_RE = re.compile(r"^#\s+(.+)$", re.MULTILINE)
_TASK_SIZE_RE = re.compile(r"^### Task \d+:.*~(\d+)k\s*$", re.MULTILINE)
_RUNS_AS_RE = re.compile(r"\*\*Runs as:\*\*\s*(\w+)")

_LIST_KINDS = ("spec", "plan")


def _render_markdown(text: str) -> str:
    return markdown.markdown(text, extensions=_MD_EXTENSIONS)


# ── Page ──────────────────────────────────────────────────────────────────


@bp.route("/")
def index():
    page = _FRONTEND_DIR / "workbench.html"
    if page.is_file():
        return page.read_text(encoding="utf-8")
    # ponytail: real page is Task 4; this keeps /workbench alive meanwhile.
    return Response(
        "<html><body><h1>Workbench</h1><p>Coming soon.</p></body></html>",
        mimetype="text/html",
    )


# ── docs listing ─────────────────────────────────────────────────────────


def _doc_slug(path: Path) -> str:
    m = _DATE_RE.match(path.stem)
    slug = path.stem[m.end():] if m else path.stem
    return slug[: -len("-design")] if slug.endswith("-design") else slug


_SET_DONE = ("approved", "not_applicable", "abandoned")


def _set_builds() -> dict[str, str]:
    """{option set name: build slug its build.txt names}. Read once per request and shared
    across plans: per plan it was 14 x 170 reads, 8.3 s of a 1.9 s threaded list (2026-11-23)."""
    opts = store._roots()["design"]
    if not opts.is_dir():
        return {}
    with os.scandir(opts) as it:
        names = sorted(e.name for e in it if e.is_dir())
    with ThreadPoolExecutor(max_workers=16) as pool:
        tags = pool.map(lambda n: (_read(opts / n / "build.txt") or "").strip(), names)
    return {n: t for n, t in zip(names, tags, strict=True) if t}


def _unreadable(e: Exception) -> str:
    return "unreadable: " + ("not UTF-8 text" if isinstance(e, UnicodeDecodeError)
                             else getattr(e, "strerror", None) or type(e).__name__)


def signoff_block(slug: str, kind: str, path: Path, set_builds: dict | None = None,
                  decoded: bool = False) -> str | None:
    """Why this spec or plan cannot be approved now, or None. A sign-off counts only for the
    file its open build registered (build_mode.py create --spec / set-plan), and a plan only
    once every option set tagged with the build (build.txt) is picked or abandoned.
    2026-11-12: a draft plan no build had registered sat approvable and was approved 15 s
    after a design pick, before the plan was rewritten for that pick.
    decoded: the caller already read the file as UTF-8 (the list), so it is not read twice."""
    if kind not in _LIST_KINDS:
        return None
    link = store.symlink_refusal(kind, path)   # first, as at the click (store._validate_doc_path): one reason everywhere
    if link:
        return link
    if not decoded:   # the list passes decoded=True, so this read costs it nothing (run 39, 241: it stays first)
        try:   # a doc he cannot read is never approvable (store._snapshot would fail at the write)
            Path(path).read_bytes().decode("utf-8")
        except (OSError, UnicodeDecodeError) as e:
            return _unreadable(e)
    root = store.vault_root()
    marker = _marker(slug)
    if marker is None:   # most list rows stop here, before any resolve: ~20 ms each on /mnt/c (run 38, 239)
        return f"no open build has registered this {kind}"
    registered = marker.get(f"{kind}_path")
    if not registered:
        return f"the build has not registered its {kind} yet"
    if (root / registered).resolve() != Path(path).resolve():
        return f"the build registered a different {kind} file ({registered})"
    try:   # the write records only a doc under its root; a symlink, or a marker's path, can point out (runs 36-37)
        store._validate_doc_path(kind, path)
    except ValueError as e:
        return str(e)
    if kind == "plan":
        for name, tag in (_set_builds() if set_builds is None else set_builds).items():
            if tag != slug:
                continue
            row = store.current(name, "design")
            if not row or row["verdict"] not in _SET_DONE:
                return f"option set {name} has no pick yet"
    if kind == "spec" and (root / "data" / "workbench" / "interviews" / f"{slug}.json").is_file():
        st = store.interview_state(slug)  # malformed counts as open: fail closed
        if st["malformed"]:
            return f"the interview file is broken ({st.get('error')}), so its topics count as open"
        if st["open"]:
            return f"the interview has {st['open']} open topics"
    return None


def _riding_block(slug: str, ride: "dict | None") -> str | None:
    """Why the spec riding on a plan's Approve stops that click, or None: the one rule the list,
    /api/doc and check_decide share (run 34, 232: the list re-read only its text, /api/doc never looked).
    Its read errors are decided here too: riding_spec hands an unreadable spec over with no hash (run 35, 233)."""
    if not ride:
        return None
    block = signoff_block(slug, "spec", Path(ride["path"]))
    if not block and ride["rendered_sha256"] is None:   # unreadable for riding_spec, readable again now
        block = "unreadable: it changed while being read, reload"
    return f"the spec {block}" if block else None


def _doc_summary(kind: str, path: Path, set_builds: dict | None = None) -> dict:
    # path is already under the resolved root: a per-file resolve() cost ~9 lstats
    # each on /mnt/c, which was a third of the list's 2s.
    raw = path.read_bytes()  # one read: the hash must be of the exact bytes store.doc_hash sees
    text = store.decode_doc(raw)
    stem = path.stem
    m = _DATE_RE.match(stem)
    date = m.group(1) if m else None
    slug = _doc_slug(path)
    title_m = _TITLE_RE.search(text)
    item = {
        "filename": path.name,
        "path": str(path),
        "slug": slug,
        "title": title_m.group(1).strip() if title_m else stem,
        "date": date,
        "mtime": path.stat().st_mtime,  # when it last changed: the inbox age, since the filename date has no hour
        "sha256": hashlib.sha256(raw).hexdigest(),
        "blocked": signoff_block(slug, kind, path, set_builds, decoded=True),
    }
    if kind == "plan":
        runs_m = _RUNS_AS_RE.search(text)
        item["runs_as"] = runs_m.group(1) if runs_m else None
        sizes = [int(n) for n in _TASK_SIZE_RE.findall(text)]
        item["task_size_k"] = sum(sizes) if sizes else None
    return item


@bp.route("/api/docs", methods=["GET"])
def api_docs():
    kind = request.args.get("kind")
    if kind not in _LIST_KINDS:
        return jsonify({"error": f"kind must be one of {_LIST_KINDS}"}), 400
    try:
        return jsonify(_docs(kind))
    except FileNotFoundError as e:   # no workbench.db (_row re-raises it): the list fails visibly (run 33 R4)
        return jsonify({"error": str(e)}), 503


def _docs(kind: str) -> list:
    root = store._roots()[kind].resolve()
    # A plan's `-gates.md` sibling rides along in /api/doc, never as its own row; its `-rejected.md`
    # (quality-gates.md's ruled-findings list) is no plan either: it sat in Pending as a build (2026-12-12).
    with os.scandir(root) as it:
        paths = [root / e.name for e in it
                 if e.name.endswith(".md") and e.is_file() and not e.name.endswith(("-gates.md", "-rejected.md"))]
    # threads, not a loop: each open/stat is ~5ms of /mnt/c latency, not CPU.
    set_builds = _set_builds() if kind == "plan" else None

    def _row(f):
        try:
            return _doc_summary(kind, f, set_builds)
        except FileNotFoundError:   # renamed or deleted after the scan: it is gone, so no row (never a 500 for the rest)
            if f.exists():   # the doc is there, so it was the ledger (no workbench.db): 503, never a dropped row (run 33 R4)
                raise
            return None
        except (OSError, UnicodeDecodeError) as e:   # still there but unreadable: one refused row, never a 500
            m = _DATE_RE.match(f.stem)
            return {"filename": f.name, "path": str(f), "slug": _doc_slug(f), "title": f.stem,
                    "date": m.group(1) if m else None, "mtime": 0, "sha256": None,
                    "blocked": store.symlink_refusal(kind, f) or _unreadable(e)}   # the click's reason first (run 40, R40-2)
    with store.request_scope() as scope:   # one ledger connection per thread, not one per doc
        with ThreadPoolExecutor(max_workers=16) as pool:
            items = [d for d in pool.map(scope.run(_row), paths) if d]
        items.sort(key=lambda d: (d["date"] or "", d["mtime"]), reverse=True)
        # riding_spec()'s answer on every row, so the page and the drawer draw from it, never their own rule
        try:
            open_builds = {p.stem for p in markers_dir().glob("*.json")}
        except OSError:
            open_builds = set()
        ride = {s: riding_spec(s) for s in {d["slug"] for d in items} & open_builds}
    for d in items:
        r = ride.get(d["slug"])
        if kind == "spec":
            d["rides"] = bool(r) and r["path"] == d["path"]
        else:
            d["also"] = r
            if not d["blocked"]:   # the plan's Approve carries the spec, so its refusals block the row (run 33 R8, run 34)
                d["blocked"] = _riding_block(d["slug"], r)
    return items


# ── single doc, rendered ────────────────────────────────────────────────


def _infer_kind(path_str: str):
    """(kind, resolved): the kind is the root the path sits in before its last link is followed, the root
    the list and the click use (run 38, 238: a symlink into the other root took that root's kind, so
    signoff_block's root check could never fire). None when the target resolves outside both roots:
    that read is refused, the trust boundary."""
    p = Path(path_str)
    resolved = p.resolve()
    roots = {k: store._roots()[k].resolve() for k in _LIST_KINDS}

    def under(x, root):
        return x == root or root in x.parents
    if not any(under(resolved, r) for r in roots.values()):
        return None, resolved
    parent = p.parent.resolve()
    return next((k for k, r in roots.items() if under(parent, r)), None), resolved


@bp.route("/api/doc", methods=["GET"])
def api_doc():
    path_param = request.args.get("path", "")
    if not path_param:
        return jsonify({"error": "path required"}), 400
    try:
        kind, resolved = _infer_kind(path_param)
    except ValueError as e:   # resolve() on an embedded NUL: a malformed path is a 400, as at the click (run 39, 242)
        return jsonify({"error": f"bad path: {e}"}), 400
    if kind is None:
        return jsonify({"error": f"path must be under the specs or plans root: {path_param}"}), 400
    if not resolved.is_file():
        return jsonify({"error": f"not found: {resolved}"}), 404

    try:
        raw = resolved.read_bytes()   # one read: the hash is of the text shown (run 33 R5)
        text = store.decode_doc(raw)
    except (OSError, UnicodeDecodeError) as e:
        return jsonify({"error": _unreadable(e)}), 422
    # glance + folding sections; plain Markdown when the doc does not parse
    html = docview.render(text, kind) or _render_markdown(text)
    payload: dict[str, Any] = {
        "path": str(resolved),
        "kind": kind,
        "html": html,
        "sha256": hashlib.sha256(raw).hexdigest(),
    }
    doc = Path(path_param)   # judged by the name the list and the click use, never the link's target (run 39, 240)
    slug = _doc_slug(doc)
    try:   # the riding spec's refusals too, as in the list (run 34, 232)
        payload["blocked"] = signoff_block(slug, kind, doc, decoded=True) or (
            _riding_block(slug, riding_spec(slug)) if kind == "plan" else None)
    except FileNotFoundError as e:   # no workbench.db: 503 as the list and the click, never 200 or a 500 (run 35, 234)
        return jsonify({"error": str(e)}), 503
    if kind == "plan":
        gates_path = resolved.with_name(resolved.stem + "-gates.md")
        try:   # a gates file is extra: unreadable or gone, the plan still opens (run 33 R6)
            payload["gates_html"] = _render_markdown(store.decode_doc(gates_path.read_bytes()))
        except FileNotFoundError:
            pass
        except (OSError, UnicodeDecodeError) as e:
            payload["gates_html"] = f"<p>Gates file {_unreadable(e)}</p>"
    return jsonify(payload)


# ── decide ───────────────────────────────────────────────────────────────


def _body() -> dict:
    """The posted JSON object; any other body (an array, a string, none) reads as {}, so a route answers 400, never a 500 (run 21, 159)."""
    d = request.get_json(force=True, silent=True)
    return d if isinstance(d, dict) else {}


DECIDE, DELETE, ANSWER = "/workbench/api/decide", "/workbench/api/option/delete", "/workbench/api/interview/answer"


def _refusing(fn):
    """A store refusal as holds.Refused with the route's status: a check answers the click with it, an
    apply settles its row with it (the typed late refusal, spec section 6)."""
    @functools.wraps(fn)
    def inner(*a, **k):
        try:
            return fn(*a, **k)
        except holds.Refused:
            raise
        except (store.StaleDocument, CardMismatch) as e:   # AlreadyDecided is a StaleDocument
            raise holds.Refused(409, str(e)) from e
        except ValueError as e:
            raise holds.Refused(400, str(e)) from e
        except (FileNotFoundError, store.SchemaOutdated) as e:   # no workbench.db, or one older than this code
            raise holds.Refused(503, str(e)) from e
    return inner


def _answer(url, body, status=200):
    """The direct route: apply(check(body)), refused when a waiting answer holds its item."""
    try:
        return jsonify(holds.direct(url, body)), status
    except holds.Refused as e:
        return jsonify({"error": e.error}), e.status


@bp.route("/api/decide", methods=["POST"])
def api_decide():
    return _answer(DECIDE, _body(), 201)


@_refusing
def check_decide(data: dict) -> dict:
    """Every refusal api_decide makes, nothing kept: the route's own gates, then the real write in a
    transaction that rolls back. A pick carrying `title` must name the card at its letter; `drop`
    {letters, titles} makes it a fork (cards deleted and the send-back recorded in one answer)."""
    slug = data.get("slug")
    kind = data.get("kind")
    path = data.get("path")
    rendered_sha256 = data.get("rendered_sha256")
    verdict = data.get("verdict")
    choice = data.get("choice")
    comment = data.get("comment")

    def no(status, error) -> NoReturn:
        raise holds.Refused(status, error)

    if not slug or not isinstance(slug, str):
        no(400, "slug required")
    if kind not in store.KINDS:
        no(400, f"kind must be one of {store.KINDS}")
    assert isinstance(kind, str)  # a member of store.KINDS
    if kind in ("interview", "topic"):
        no(400, f"kind {kind} is written only by /api/interview/answer")
    if kind == "checklist":
        return _check_checklist(data)
    if verdict not in store.VERDICTS:
        no(400, f"verdict must be one of {store.VERDICTS}")
    if verdict == "sent_back" and not comment:
        no(400, "comment required for sent_back")
    doc_path = store._validate_doc_path(kind, path) if path else None   # a path outside the root stays a 400

    if verdict == "approved" and kind in _LIST_KINDS:
        if doc_path is None:
            no(400, f"path required to approve a {kind}")
        if block := signoff_block(slug, kind, doc_path):
            no(409, f"not approvable: {block}")
    # One sign-off per build (2026-12-07): the spec riding_spec() names is approved by the plan's
    # click, which must name it in `also` with the hash he was shown. The server never adds a spec
    # the click did not name (run 3 findings 23, 24). A spec that stopped riding since he was shown
    # it (approved elsewhere meanwhile, finding 37) is not written again: the plan is recorded alone.
    also = data.get("also")
    ride = riding_spec(slug) if kind == "plan" and verdict == "approved" else None
    if block := _riding_block(slug, ride):   # first, so the click names the same reason the list and doc show
        no(409, f"not approvable: {block}")
    rows, targets = [], ([f"set:{slug}"] if kind == "design" else [f"doc:{doc_path}"] if doc_path else [f"{kind}:{slug}"])
    if ride:
        spec_path = Path(ride["path"])
        spec_sha = None
        if isinstance(also, dict) and also.get("kind") == "spec" and isinstance(also.get("path"), str) \
                and also["path"] and Path(also["path"]).resolve() == spec_path:
            spec_sha = also.get("rendered_sha256") if isinstance(also.get("rendered_sha256"), str) else None
        if not spec_sha:
            no(409, "reload: the spec needs approving with the plan")
        rows.append(dict(kind="spec", doc_path=str(spec_path), verdict="approved",
                         comment="approved with the plan", expected_sha256=spec_sha))
        targets.append(f"doc:{spec_path}")
    elif kind == "plan" and verdict == "approved":
        spec_path = _registered_spec(slug)
        spec = store.latest_for(slug, "spec", spec_path) if spec_path else None
        if spec and spec["verdict"] == "sent_back":
            no(409, "the spec was sent back; it needs signing off before the plan")
    rows.append(dict(kind=kind, doc_path=str(doc_path) if doc_path else None, verdict=verdict, choice=choice,
                     comment=comment, expected_sha256=rendered_sha256))
    ans = {"kind": "decide", "targets": targets, "slug": slug, "rows": rows, "drop": None}

    title, drop = data.get("title"), data.get("drop")
    if (title is not None or drop is not None) and (kind != "design" or doc_path is None):
        no(400, "title and drop go with a design decision on a set")
    if title is not None:   # the pick lands on the card he clicked, not whatever holds its letter now (row 213)
        if not isinstance(choice, str) or not isinstance(title, str):
            no(400, "title goes with a one-card choice")
        assert doc_path is not None  # the guard above ties title to a design with a path
        if rendered_sha256 != store.doc_hash(doc_path):
            no(409, "option set changed since it was rendered")
        _cards(_options_text(doc_path), [choice], [title])
    if drop is not None:
        if verdict != "sent_back" or not isinstance(drop, dict):
            no(400, "drop goes with a send-back: {letters, titles}")
        assert doc_path is not None  # the guard above ties drop to a design with a path
        if rendered_sha256 != store.doc_hash(doc_path):
            no(409, "option set changed since it was rendered")
        new = drop_cards(_options_text(doc_path), drop.get("letters") or [], drop.get("titles"))
        after, manifest = _after(doc_path, new)
        ans.update(kind="fork", drop={"letters": drop.get("letters"), "titles": drop.get("titles"),
                                      "before": rendered_sha256, "after": after, "manifest": manifest})
    with store.dry_run() as c:
        _decide_write(ans, c, files=False)
    return ans


def _checklist_file(slug) -> "tuple[Path, dict]":
    """data/workbench/checklists/<slug>.json parsed; a bad slug, a missing or broken file is a 400."""
    if not isinstance(slug, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", slug):
        raise holds.Refused(400, "slug required")
    p = store._roots()["checklist"] / f"{slug}.json"
    try:
        d = json.loads(p.read_text())
    except (OSError, ValueError) as e:
        raise holds.Refused(400, f"checklist {slug} is missing or broken: {e}") from e
    if not isinstance(d, dict) or not isinstance(d.get("groups"), list):
        raise holds.Refused(400, f"checklist {slug} has no groups")
    return p, d


def _checklist_keys(d: dict) -> list:
    return [i["key"] for g in d["groups"] for i in g.get("items", []) if isinstance(i, dict) and "key" in i]


def _list_hash(p: Path, d: dict) -> str:
    """The hash the card was shown: the file's own list_hash (move-diff writes it), else the file's sha256."""
    return d["list_hash"] if isinstance(d.get("list_hash"), str) and d["list_hash"] else store.doc_hash(p)


@_refusing
def _check_checklist(data: dict) -> dict:
    """An Approve on a checklist: records the unticked keys and the list hash shown. Refused when the
    file has changed since (its hash differs) or a key is not on the list."""
    p, d = _checklist_file(data.get("slug"))
    if data.get("verdict") != "approved":
        raise holds.Refused(400, "a checklist is only approved")
    unticked = data.get("unticked")
    if not isinstance(unticked, list) or not all(isinstance(k, str) and k for k in unticked):
        raise holds.Refused(400, "unticked must be a list of keys")
    if bad := sorted(set(unticked) - set(_checklist_keys(d))):
        raise holds.Refused(400, f"not on the list: {', '.join(bad)}")
    want = _list_hash(p, d)
    if data.get("list_hash") != want:
        raise holds.Refused(409, "the list changed since it was shown; reload")
    row = dict(kind="checklist", doc_path=str(p), verdict="approved", choice=want,
               comment="\n".join(sorted(set(unticked))))
    ans = {"kind": "decide", "targets": [f"checklist:{data['slug']}"], "slug": data["slug"], "rows": [row], "drop": None}
    with store.dry_run() as c:
        _decide_write(ans, c, files=False)
    return ans


@bp.route("/api/checklist", methods=["GET"])
def api_checklist():
    try:
        p, d = _checklist_file(request.args.get("slug"))
    except holds.Refused as e:
        return jsonify({"error": e.error}), e.status
    return jsonify(dict(d, slug=p.stem, path=str(p), list_hash=_list_hash(p, d),
                        decision=_checklist_decision(p.stem)))


def _checklist_list() -> list:
    """One entry per checklist file, approved = the ledger holds an Approve of the list's current hash.
    The page's checklist rows (/api/checklists) and the server's waiting list (live.py) both read this."""
    d, out = store._roots()["checklist"], []
    for f in sorted(d.glob("*.json")) if d.is_dir() else []:
        try:
            p, data = _checklist_file(f.stem)
        except holds.Refused:
            continue
        h, dec = _list_hash(p, data), _checklist_decision(p.stem)
        out.append({"slug": p.stem, "path": str(p), "title": data.get("title") or f"Move to {data.get('machine') or p.stem}",
                    "n": len(_checklist_keys(data)), "list_hash": h, "mtime": p.stat().st_mtime,
                    "approved": dec["verdict"] == "approved" and dec["list_hash"] == h})
    return out


@bp.route("/api/checklists", methods=["GET"])
def api_checklists():
    return jsonify(_checklist_list())


def _checklist_decision(slug: str) -> dict:
    row = store.current(slug, "checklist")
    if not row:
        return {"verdict": "none", "list_hash": None, "unticked": []}
    return {"verdict": row["verdict"], "list_hash": row["choice"],
            "unticked": [k for k in (row["comment"] or "").split("\n") if k]}


@_refusing
def _decide_write(ans: dict, c, files: bool = True) -> dict:
    """The decision rows on the caller's write transaction, every store check run again (the stale
    hash, the latest-row checks, a final set). A fork drops its cards first: the set at its before
    hash is rewritten, at its after hash it already was (a restart between the file and the commit),
    anything else is refused. Returns the last row, as api_decide always has."""
    slug, rows, drop = ans["slug"], ans["rows"], ans.get("drop")
    mine = rows[-1]
    if mine["kind"] == "design":
        last = c.execute("SELECT verdict, choice FROM decisions WHERE build_slug = ? AND kind = 'design' "
                         "ORDER BY seq DESC, decided_at DESC LIMIT 1", (slug,)).fetchone()
        # an approved, n/a or abandoned set is final (store.current): a different pick is refused
        # (run 15 finding 127); the same pick again falls to _insert's AlreadyDecided
        if last and last["verdict"] in _SET_DONE and (last["verdict"], last["choice"]) != (mine["verdict"], mine["choice"]):
            raise holds.Refused(409, _decided_text(last))
    if drop:
        folder = Path(mine["doc_path"])
        now = store.doc_hash(folder)
        if now not in (drop["before"], drop["after"]):
            raise holds.Refused(409, "the set changed")
        d = {"kind": "design", "resolved_path": folder, "sha256": drop["after"], "verdict": mine["verdict"],
             "choice": mine["choice"], "comment": mine["comment"],
             "snapshot": json.dumps(drop["manifest"], sort_keys=True, indent=2)}
        row = store._insert(c, slug, d)
        if files and now == drop["before"]:
            _replace(folder / "options.html", drop_cards(_options_text(folder), drop["letters"], drop["titles"]))
        return row
    ds = [store._prepare(**r) for r in rows]
    c.execute("SAVEPOINT pair")
    try:
        out = [store._insert(c, slug, d) for d in ds]
    except store.AlreadyDecided:
        # the riding spec was approved between the check and the write (or the plan already was, which
        # _insert refuses again): the plan alone
        c.execute("ROLLBACK TO pair")
        c.execute("RELEASE pair")
        if len(ds) == 1:
            raise
        return store._insert(c, slug, ds[-1])
    c.execute("RELEASE pair")
    return out[-1]


# ── waiting answers (holds.py): checked at the click, written at 5 s unless undone ──


@bp.route("/api/hold", methods=["POST"])
def api_hold():
    d = _body()
    try:
        row = holds.push(d.get("id"), d.get("label"), d.get("url"), d.get("body"), d.get("meta"))
        return jsonify(dict(holds.listing(), hold=row)), 201
    except holds.Refused as e:
        return jsonify({"error": e.error}), e.status
    except FileNotFoundError as e:
        return jsonify({"error": str(e)}), 503


@bp.route("/api/hold/undo", methods=["POST"])
def api_hold_undo():
    try:
        why = holds.undo(str(_body().get("id") or ""))
        return (jsonify(dict(holds.listing(), ok=True)), 200) if why is None else (jsonify({"error": why}), 409)
    except FileNotFoundError as e:
        return jsonify({"error": str(e)}), 503


@bp.route("/api/holds", methods=["GET"])
def api_holds():
    # ids: the asking page's own answers, listed whatever their age
    try:
        return jsonify(holds.listing(ids=[i for i in request.args.get("ids", "").split(",") if i]))
    except (FileNotFoundError, sqlite3.Error):
        # unavailable: the page never reads this empty list as proof a waiting answer is gone (run 25, 185)
        return jsonify({"now": holds._now(), "holds": [], "unavailable": True})


def markers_dir() -> Path:
    """Where build_mode.py keeps one marker per open build."""
    return store.vault_root() / ".claude" / ".build-mode"


def _marker(slug: str, base: "Path | None" = None) -> "dict | None":
    """The open build's marker (build_mode.py owns the format), or None."""
    try:
        m = json.loads(((base or markers_dir()) / f"{slug}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return m if isinstance(m, dict) else None


def _registered_spec(slug: str) -> "Path | None":
    """The spec file this build registered, or None."""
    rel = (_marker(slug) or {}).get("spec_path")
    root = store.vault_root()
    if not rel or not (root / rel).is_file():
        return None
    p = root / rel   # folders resolved, the file's own name kept: a registered symlink stays a link to every reader (run 40, R40-1)
    return p.parent.resolve() / p.name


def riding_spec(slug: str) -> "dict | None":
    """The spec that rides on this build's plan Approve, as the plan's `also` names it
    ({kind, path, rendered_sha256}), or None. One rule (reframe d, 2026-12-08): the file the
    open build registered while the ledger has no verdict for that file. /api/docs and the
    drawer's rows carry this answer and api_decide checks against it; nothing else decides."""
    path = _registered_spec(slug)
    if path is None:
        return None
    try:
        if store.latest_for(slug, "spec", path):
            return None
        # a plan approved before one sign-off (old flow) leaves no click to ride on: the spec keeps its own
        # Approve (run 11 finding 95)
        plan = store.current(slug, "plan")
    except FileNotFoundError:
        plan = None   # no workbench.db: no verdicts yet, so the spec rides (run 14: /api/docs was a 500)
    if plan and plan.get("verdict") == "approved":
        return None
    try:
        sha = store.doc_hash(path)
    except OSError:
        if not path.is_file():   # renamed or deleted mid-read: no longer the registered file, so it does not ride
            return None
        sha = None   # there but unreadable: it still rides, and _riding_block refuses it (run 35, 233)
    return {"kind": "spec", "path": str(path), "rendered_sha256": sha}


# ── interview ────────────────────────────────────────────────────────────


@bp.route("/api/interviews", methods=["GET"])
def api_interviews():
    return jsonify(_interview_list())


def _interview_list() -> list:
    d = store.vault_root() / "data" / "workbench" / "interviews"
    out = []
    with store.request_scope():   # one ledger connection for the whole list
        for f in sorted(d.glob("*.json")) if d.is_dir() else []:
            iv = store.load_interview(f.stem)
            st = store.interview_state(f.stem, iv=iv)
            try:
                mtime = f.stat().st_mtime
            except OSError:
                mtime = None
            asked = sum(t["state"] != "assumed" for t in st["topics"])
            out.append({
                "slug": f.stem, "path": str(f), "title": iv["title"] or f.stem, "mtime": mtime,
                "sha256": iv["file_sha256"], "total": asked, "open": st["open"],
                # a point answered elsewhere moves neither sha256 nor open; this lets the page see it
                "points_open": st["points_open"],
                "error": st.get("error"), "kind": iv["kind"],
            })
    return out


@bp.route("/api/live", methods=["GET"])
def api_live():
    """The drawer's list: what waits on him now, oldest first, and the builds Claude is on.
    Same rule as the page's Waiting on you (live.py); failed names a source that did not load."""
    from datetime import datetime, timezone
    from workbench import live
    state = live.load_state()
    waiting = live.rows(state)[::-1]
    return jsonify({"waiting": waiting, "claude": live.claude(state), "failed": state["failed"],
                    "at": datetime.now(timezone.utc).isoformat(timespec="seconds")})


@bp.route("/api/interview", methods=["GET"])
def api_interview():
    build = request.args.get("build")
    if not build:
        return jsonify({"error": "build required"}), 400
    iv = store.load_interview(build)
    if iv["error"]:
        return jsonify({"error": iv["error"]}), 400
    st = store.interview_state(build, iv=iv)
    by_key = {t["key"]: t for t in st["topics"]}
    # assumed-only topics are not his to decide: they go to the spec, never to a card
    # choices: the answer buttons, read once here (numbered_choices); facts: the topic's other lines
    topics = [
        dict(t, **{k: by_key[t["key"]][k] for k in ("state", "words", "earlier", "by", "points")},
             choices=choices_of(t.get("answer", [])), facts=other_lines(t.get("answer", [])))
        for t in iv["topics"] if by_key[t["key"]]["state"] != "assumed"
    ]
    return jsonify({
        "build": build, "title": iv["title"], "context": iv["context"], "topics": topics,
        "total": len(topics), "open": st["open"], "sha256": iv["file_sha256"],
        "points_total": st["points_total"], "points_open": st["points_open"],
    })


@bp.route("/api/interview/answer", methods=["POST"])
def api_interview_answer():
    return _answer(ANSWER, _body())


@_refusing
def check_answer(data: dict) -> dict:
    """api_interview_answer's refusals, nothing kept. One waiting answer per topic (`topic:<build>:<key>`)."""
    build, key, sha = data.get("build"), data.get("key"), data.get("sha256")
    # "open": the click came off an open card or point, so the store refuses it if another tab
    # settled that first (run 24 finding 177); absent on a Change of a settled card
    if data.get("seen") not in (None, "open"):
        raise holds.Refused(400, "seen must be \"open\" or absent")
    points = "points" in data
    if not isinstance(build, str) or not build or not isinstance(key, str) or not key:
        raise holds.Refused(400, "build and key required")
    if points and data.get("action") is not None:
        raise holds.Refused(400, "send points or action, not both")
    if not points and not sha:
        raise holds.Refused(400, "build, key and sha256 required")
    ans = {"kind": "points" if points else "topic", "targets": [f"topic:{build}:{key}"], "build": build,
           "key": key, "sha256": sha, "action": data.get("action"), "words": data.get("words"),
           "points": data.get("points"), "seen_open": data.get("seen") == "open"}
    with store.dry_run() as c:
        _answer_write(ans, c)
    return ans


@_refusing
def _answer_write(ans: dict, c) -> dict:
    """The topic or point rows on the caller's write transaction; the store's open guard and hash run again."""
    build, key = ans["build"], ans["key"]
    if ans["kind"] == "points":
        try:
            res = store.record_points(build, key, ans["points"], seen_open=ans["seen_open"], conn=c)
        except store.AlreadyDecided as exc:
            raise holds.Refused(409, str(exc)) from exc
        except LookupError as exc:
            raise holds.Refused(409, f"{exc}, reload the page") from exc
    else:
        if ans["action"] in ("confirm", "answer"):
            topic = next((t for t in store.load_interview(build)["topics"] if t["key"] == key), None)
            if topic and store._points(topic):
                raise holds.Refused(409, "this topic is answered per point, reload the page")
        try:
            res = store.record_topic(build, key, ans["sha256"], ans["action"], ans["words"],
                                     seen_open=ans["seen_open"], conn=c)
        except store.AlreadyDecided as exc:
            raise holds.Refused(409, str(exc)) from exc
        except store.StaleDocument as exc:
            raise holds.Refused(409, "this topic changed, reload") from exc
        except store.AnsweredElsewhere as exc:
            raise holds.Refused(409, f"{exc}, reload the page") from exc
    return {"state": res["topic_state"]["state"], "open": res["open"]}


# ── history ──────────────────────────────────────────────────────────────


# newest first; the page's latestRow keeps the first of equal seqs, so live.py reads this same order
HISTORY_ORDER = " FROM decisions ORDER BY decided_at DESC, rowid DESC"


_HISTORY_MEMO: tuple = (None, None)   # (key, rows) of the last successful list; one tuple assignment


@bp.route("/api/history", methods=["GET"])
def api_history():
    # Doc snapshots (whole spec/plan text, ~1.9 MB of the 2.25 MB list on 2026-11-03) stay
    # server-side until a row is opened (/api/history/snapshot); mark snapshots are small
    # JSON the list itself reads, so they ride along.
    global _HISTORY_MEMO
    # Memo key = db path + db_stamp read before the query: the list depends on nothing else, and any
    # commit moves the stamp (shared memo rule); an unreadable stamp skips the memo. Rows are flat
    # scalars, so a per-row dict copy is a full copy.
    stamp = db_stamp(store.db_path())
    key = (str(store.db_path()), stamp)
    memo = _HISTORY_MEMO
    if stamp is not None and memo[0] == key:
        return jsonify([dict(r) for r in memo[1]])
    with store._conn() as conn:
        rows = conn.execute(
            "SELECT id, seq, build_slug, kind, here(doc_path) AS doc_path, doc_sha256, verdict, choice, comment,"
            " CASE WHEN kind = 'mark' THEN snapshot END AS snapshot, decided_at" + HISTORY_ORDER
        ).fetchall()
    out = [dict(r) for r in rows]
    if stamp is not None:
        _HISTORY_MEMO = (key, out)
    return jsonify([dict(r) for r in out])


@bp.route("/api/history/snapshot", methods=["GET"])
def api_history_snapshot():
    with store._conn() as conn:
        row = conn.execute("SELECT snapshot FROM decisions WHERE id = ?",
                           (request.args.get("id", ""),)).fetchone()
    if row is None:
        return jsonify({"error": "no such decision"}), 404
    return jsonify({"snapshot": row["snapshot"]})


@bp.route("/api/short-titles", methods=["POST"])
def api_short_titles():
    """{title: 2-4 word name} for the build list; see names.py."""
    import names
    titles = _body().get("titles")
    if not isinstance(titles, list):
        return jsonify({"error": "titles must be a list"}), 400
    return jsonify(names.short_names(titles))


@bp.route("/api/viewer-theme", methods=["POST"])
def api_viewer_theme():
    """Save his current hub theme so headless stills match it (spec item 13)."""
    from datetime import datetime, timezone
    body = request.get_json(silent=True)
    keys = ("theme", "surface", "glass")
    if (not isinstance(body, dict) or set(body) != set(keys)
            or not all(isinstance(body[k], str) for k in keys)):
        return jsonify({"error": "body must be exactly theme, surface, glass strings"}), 400
    out = store._roots()["design"].parent / "viewer-theme.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    data = {f"hub.{k}": body[k] for k in keys}
    data["saved_at"] = datetime.now(timezone.utc).isoformat()
    fd, tmp = tempfile.mkstemp(dir=out.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f)
        os.replace(tmp, out)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    return "", 204


# ── options (UI option sets from /workbench) ──────────────────────────────

# mark.html: the mark this set was made from (M to-options), shown under the head
_OPTION_FILES = ("head.html", "styles.css", "options.html", "mark.html")
_H1_RE = re.compile(r"<h1[^>]*>(.*?)</h1>", re.DOTALL)


def _option_dir(set_slug: str):
    """The option folder for set_slug, or None if it escapes the options
    root or does not exist. Same containment check as decide."""
    if not set_slug:
        return None
    try:
        folder = store._validate_doc_path("design", store._roots()["design"] / set_slug)
    except ValueError:
        return None
    if folder == store._roots()["design"].resolve() or not folder.is_dir():
        return None
    return folder


def _read(f: Path) -> str | None:
    try:
        return f.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None


# set dir -> (file stat signature, sha256): a set is rehashed only when a file in
# it is added, removed or rewritten, not on every list load
READY_STAMP_SINCE = 1794274800  # 2026-11-10 UTC, when shot_set.py began writing ready.txt
#
# Both caches are keyed on a digest of the set's file signature and kept on native disk
# (_CACHE_FILE), so a Hub restart does not re-read all 93 MB of sets to rehash them:
# that made the first Workbench load after each restart 3.3 s (2026-11-10, ~19 restarts
# that day). ponytail: one JSON file, rewritten when a set changed; never pruned beyond
# dropping sets that are gone.
_HASH_CACHE: dict[str, tuple[str, str]] = {}
_META_CACHE: dict[str, tuple[str, list]] = {}
# set dir -> its last list item. Reused without walking once the set's verdict is final
# (approved, abandoned, not needed): no later edit reopens it, so its row cannot change
# meaning. Walking all 170 decided sets was 1.3 s of every list load (2026-11-23).
_ITEM_CACHE: dict[str, dict] = {}
_LAST_MEMO: tuple = (None, None)   # (key, {build_slug: verdict}) of the last successful query
_CACHE_FILE = Path.home() / ".cache" / "hub-workbench-options.json"
_loaded_from_disk = False


def _persists(root: Path) -> bool:
    # test vaults live under the temp dir, or pytest's (conftest moved it to ~/.cache/pytest-tmp,
    # 2026-12-09); they must not overwrite the real cache
    r = str(root.resolve())
    return not any(r.startswith(t) for t in (tempfile.gettempdir(), os.environ.get("PYTEST_DEBUG_TEMPROOT")) if t)


def _load_caches(root: Path) -> None:
    global _loaded_from_disk
    if _loaded_from_disk or not _persists(root):
        return
    _loaded_from_disk = True
    try:
        disk = json.loads(_CACHE_FILE.read_text(encoding="utf-8"))
        for k, v in disk.get("hash", {}).items():
            _HASH_CACHE.setdefault(k, tuple(v))
        for k, v in disk.get("meta", {}).items():
            _META_CACHE.setdefault(k, tuple(v))
        for k, v in disk.get("item", {}).items():
            _ITEM_CACHE.setdefault(k, v)
    except (OSError, ValueError, AttributeError, TypeError):
        pass


_SAVE_LOCK = threading.Lock()   # Flask serves on threads: /api/live, /api/option and the bell tick all save


def _save_caches(root: Path, live: set[str]) -> None:
    if not _persists(root):
        return
    try:
        with _SAVE_LOCK:
            _CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
            tmp = _CACHE_FILE.with_suffix(".tmp")
            # dict() copies in one step; looping the live dict while another thread adds raises
            tmp.write_text(json.dumps({
                "hash": {k: v for k, v in dict(_HASH_CACHE).items() if k in live},
                "meta": {k: v for k, v in dict(_META_CACHE).items() if k in live},
                "item": {k: v for k, v in dict(_ITEM_CACHE).items() if k in live},
            }), encoding="utf-8")
            tmp.replace(_CACHE_FILE)
    except OSError:
        pass                     # the disk copy is only a speed-up


def _files(top: str):
    """(dir, name, stat) for every file under top. scandir's entry.stat is ~3x
    faster than os.walk + os.stat on /mnt/c (0.3 s against 0.9 s for 749 files,
    threaded, 2026-11-10)."""
    with os.scandir(top) as it:
        for e in it:
            try:
                if e.is_dir(follow_symlinks=False):
                    yield from _files(e.path)
                else:
                    yield top, e.name, e.stat(follow_symlinks=False)
            except OSError:
                continue         # removed mid-walk


def _set_hash(d: Path) -> str:
    """store.doc_hash(d), served from _HASH_CACHE while the file stats match (the same
    signature _option_item keys it on). Hashing a 40 MB set of stills was 1.2 s per open
    (2026-11-23). A stale hit only means a pick is refused as changed: decide rehashes."""
    _load_caches(d.parent)
    sig = hashlib.md5(json.dumps(sorted(
        (top, name, st.st_mtime_ns, st.st_size) for top, name, st in _files(str(d))
        if not (top == str(d) and name in ("build.txt", "ready.txt")))).encode(), usedforsecurity=False).hexdigest()
    hit = _HASH_CACHE.get(str(d))
    if hit and hit[0] == sig:
        return hit[1]
    sha = store.doc_hash(d)
    _HASH_CACHE[str(d)] = (sig, sha)
    return sha


def _option_item(d: Path, real_root: Path) -> dict:
    newest = 0
    sig = set()
    build_sig = None
    joined = None
    ready_at = None
    for top, name, st in _files(str(d)):
        if top == str(d) and name == "build.txt":
            build_sig = (st.st_mtime_ns, st.st_size)
            joined = st.st_mtime   # written once when the set is tagged; a rebuild rewrites the cards, not this
            continue
        if top == str(d) and name == "ready.txt":
            ready_at = st.st_mtime
            continue
        newest = max(newest, st.st_mtime)
        sig.add((top, name, st.st_mtime_ns, st.st_size))
    sig = hashlib.md5(json.dumps(sorted(sig)).encode(), usedforsecurity=False).hexdigest()
    # The three reads below were 0.75 s of every list (228 reads on /mnt/c,
    # 2026-10-22) for files the walk above already stat'd, so they are kept
    # against those stats the same way the hash is.
    meta_key = f"{sig}|{build_sig}"
    meta = _META_CACHE.get(str(d))
    if meta and meta[0] == meta_key:
        title, build, cards = meta[1]
    else:
        head = _read(d / "head.html")
        m = _H1_RE.search(head) if head else None
        title = html.unescape(re.sub(r"<[^>]+>", "", m.group(1))).strip() if m else d.name
        build = (_read(d / "build.txt") or "").strip() or None  # a bad link fails open: ungrouped
        cards = len(_CARD_RE.findall(_read(d / "options.html") or ""))
        _META_CACHE[str(d)] = (meta_key, [title, build, cards])
    hit = _HASH_CACHE.get(str(d))
    if hit and hit[0] == sig:
        sha256 = hit[1]
    else:
        try:
            sha256 = store.doc_hash(d)
            _HASH_CACHE[str(d)] = (sig, sha256)
        except OSError:  # a set being rewritten mid-walk: no hash this load, never a failed list
            sha256 = None
    return {
        "slug": d.name,
        "build": build,
        "path": str(real_root / d.name),
        "title": title,
        "cards": cards,
        # ready.txt is the handed-over stamp: a set still being written (or edited since) stays out of Waiting on you.
        # The vault Stop hook vault-workbench-ready-stamp.py writes it at the end of the turn that wrote the set, so it
        # no longer depends on the session remembering (forgotten 2026-11-13 wb-walk-head, clash-helper-tile;
        # 2026-11-14 conductor-page-final, mark 095733 #1). Sets last written before the stamp existed count as ready.
        "ready": cards > 0 and ((ready_at is not None and ready_at >= newest) or newest < READY_STAMP_SINCE),
        "mtime": newest,
        # a set's place in its build's line (2026-11-30): by mtime, a rebuild sent it to the back and locked it.
        # ponytail: a fresh clone stamps every build.txt at checkout time; a joined row in the DB if that bites
        "joined": joined or newest,
        "sha256": sha256,
    }


@bp.route("/api/options", methods=["GET"])
def api_options():
    return jsonify(_options())


def _options() -> list:
    root = store._roots()["design"]
    # scandir's is_dir comes from the listing itself; Path.is_dir stats each set (~0.4 s for 170 on /mnt/c)
    with os.scandir(root) if root.is_dir() else nullcontext([]) as it:
        dirs = [root / e.name for e in it if e.is_dir() and not e.name.startswith(".")]
    real_root = root.resolve()
    # The walk is latency-bound on the Windows drive, not CPU-bound: run the sets side by side.
    _load_caches(root)
    before = (dict(_HASH_CACHE), dict(_META_CACHE), dict(_ITEM_CACHE))
    # every set whose current design verdict is final: store.current's rule (highest seq), for all sets in one query
    # Memo key = db path + db_stamp read before the query (the dict depends on nothing else; shared memo
    # rule); a missing db has no stamp, so it skips the memo and reaches the FileNotFoundError branch.
    global _LAST_MEMO
    stamp = db_stamp(store.db_path())
    key = (str(store.db_path()), stamp)
    if stamp is not None and _LAST_MEMO[0] == key:
        last = dict(_LAST_MEMO[1])   # values are strings: a dict copy is a full copy
    else:
        try:
            with store._conn() as conn:
                last = dict(conn.execute("SELECT build_slug, verdict FROM decisions WHERE kind = 'design'"
                                         " ORDER BY seq, decided_at").fetchall())  # later rows overwrite: same order as current()
            if stamp is not None:
                _LAST_MEMO = (key, dict(last))
        except FileNotFoundError:
            last = {}   # no workbench.db yet: nothing is final, every set is read fresh (run 13 finding 113)
    final = {s for s, v in last.items() if v in _SET_DONE}

    def item(d):
        hit = _ITEM_CACHE.get(str(d))
        # frozen: walked while final. One cached before the verdict is walked once more, so a rewrite
        # between the last listing and the pick shows (run 17 finding 136)
        if hit and d.name in final and hit.get("frozen"):
            return hit
        it = _option_item(d, real_root)
        if d.name in final and it.get("sha256") and it.get("cards"):   # a walk mid-write never freezes (run 25, 184)
            it["frozen"] = True
        _ITEM_CACHE[str(d)] = it
        return it

    with ThreadPoolExecutor(max_workers=16) as ex:
        items = list(ex.map(item, dirs))
    live = {str(d) for d in dirs}
    if before != (_HASH_CACHE, _META_CACHE, _ITEM_CACHE) or not live >= set(_HASH_CACHE):
        _save_caches(root, live)
    items.sort(key=lambda d: d["mtime"], reverse=True)
    return items


@bp.route("/api/option", methods=["GET"])
def api_option():
    folder = _option_dir(request.args.get("set", ""))
    if folder is None:
        return jsonify({"error": "set must name a folder under the options root"}), 400
    sha = _set_hash(folder)
    # v: a round rewrites assets under the same names, and an open page reuses images it
    # already holds by URL without asking the server (2026-12-10), so every asset URL carries it
    payload = {"slug": folder.name, "path": str(folder), "sha256": sha, "v": sha[:12]}
    # only this set's whole `?set=<slug>&path=<name>` URLs: a concatenated URL, another set's,
    # and the #fragment after a name are left alone (d1 review, 2026-12-10)
    own = re.compile(r"/workbench/api/option/asset\?set=" + re.escape(folder.name)
                     + r"&(?:amp;)?path=[^\"'`\s<>()#&]+")
    for name in _OPTION_FILES:
        f = folder / name
        text = f.read_text(encoding="utf-8") if f.is_file() else ""
        payload[name.split(".")[0]] = own.sub(lambda m: m.group(0) + "&v=" + payload["v"], text)
    return jsonify(payload)


@bp.route("/api/option/asset", methods=["GET"])
def api_option_asset():
    """A file under a set's assets/ folder: lossless stills, and the css/js a
    live preview injects into its iframe. send_from_directory refuses paths
    that climb out of assets/."""
    folder = _option_dir(request.args.get("set", ""))
    if folder is None:
        return jsonify({"error": "set must name a folder under the options root"}), 400
    return send_from_directory(folder / "assets", request.args.get("path", ""), max_age=0)


# Cards are sibling <article class="opt"> blocks; the page letters them in
# document order, so card N here is letter N there.
_CARD_RE = re.compile(r'(?=<article\b[^>]*\bclass="[^"]*\bopt\b)')


_H2_RE = re.compile(r"<h2[^>]*>(.*?)</h2>", re.DOTALL)


class CardMismatch(ValueError):
    """The card at a letter is not the one the page showed there."""


def card_title(card: str) -> str:
    m = _H2_RE.search(card)
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", m.group(1)))).strip() if m else ""


def _cards(text: str, letters, titles=None) -> tuple:
    """(head, cards, indexes) for these letters. Raises ValueError on a letter that names no card,
    and CardMismatch when titles (parallel to letters) name a different card at that letter: the
    page's letters are positions, so this is the check that the card he clicked is the card meant."""
    head, *cards = _CARD_RE.split(text)
    if not isinstance(letters, list) or not letters:
        raise ValueError("letters required")
    if titles is not None and (not isinstance(titles, list) or len(titles) != len(letters)):
        raise ValueError("titles must match letters one to one")
    idx = set()
    for k, L in enumerate(letters):
        # the page labels card 27 on "27", "28" (letter() / idxOf in workbench-decide.jsx) (run 17 finding 139)
        i = int(L) - 1 if str(L).isdigit() else ord(str(L).upper()) - ord("A") if len(str(L)) == 1 else -1
        if not 0 <= i < len(cards):
            raise ValueError(f"no option {L!r} (set has {len(cards)})")
        if titles is not None and card_title(cards[i]) != re.sub(r"\s+", " ", str(titles[k])).strip():
            raise CardMismatch(f"option {L} is now {card_title(cards[i])!r}, not {titles[k]!r}")
        idx.add(i)
    return head, cards, idx


def drop_cards(text: str, letters, titles=None) -> str:
    """options.html with the cards at these letters removed (_cards' refusals, and a drop of every card)."""
    head, cards, idx = _cards(text, letters, titles)
    if cards and len(idx) == len(cards):
        raise ValueError("cannot delete every option in a set")
    return head + "".join(c for i, c in enumerate(cards) if i not in idx)


def _options_text(folder: Path) -> str:
    """options.html exactly as stored (no newline translation), so a rewrite changes only the cards dropped."""
    return (Path(folder) / "options.html").read_bytes().decode("utf-8")


def _after(folder: Path, text: str) -> tuple:
    """(doc_hash, manifest) the set will have once options.html holds text."""
    m = store._manifest(Path(folder))
    m["options.html"] = hashlib.sha256(text.encode("utf-8")).hexdigest()
    return hashlib.sha256(json.dumps(m, sort_keys=True).encode()).hexdigest(), m


def _replace(f: Path, text: str) -> None:
    """A whole new file or none: written beside it, then swapped in."""
    fd, tmp = tempfile.mkstemp(dir=f.parent, prefix=".options-", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(text.encode("utf-8"))
        os.replace(tmp, f)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def _final_set(slug):
    """The set's current design row when its verdict is final (approved, n/a, abandoned), else None.
    No workbench.db: None, and the write itself answers the 503."""
    try:
        last = store.current(slug, "design")
    except FileNotFoundError:
        return None
    return last if last and last["verdict"] in _SET_DONE else None


def _decided_text(last) -> str:
    return (f"this set is already decided ({last['verdict']}"
            f"{' ' + last['choice'] if last['choice'] else ''}), reload the page")


@bp.route("/api/option/delete", methods=["POST"])
def api_option_delete():
    return _answer(DELETE, _body())


@_refusing
def check_delete(data: dict) -> dict:
    """The cards he deleted, checked against the set he saw: {set, letters, titles, before, after}.
    Reads the database only (holds._join runs it again under the push's write lock)."""
    folder = _option_dir(data.get("set", ""))
    if folder is None:
        raise holds.Refused(400, "set must name a folder under the options root")
    letters, titles = data.get("letters") or [], data.get("titles")
    before = store.doc_hash(folder)
    if data.get("sha256") != before:
        raise holds.Refused(409, "option set changed since it was rendered")
    # a decided set keeps its cards (run 17 finding 135)
    if last := _final_set(folder.name):
        raise holds.Refused(409, _decided_text(last))
    after, _ = _after(folder, drop_cards(_options_text(folder), letters, titles))
    return {"kind": "delete", "targets": [f"set:{folder.name}"], "set": folder.name, "letters": letters,
            "titles": titles, "before": before, "after": after}


@_refusing
def _delete_write(ans: dict, c) -> dict:
    """Drop the cards: from the before hash, rewrite; at the after hash it already landed (a restart
    between the file and the commit); anything else changed the set under the answer."""
    folder = _option_dir(ans["set"])
    if folder is None:
        raise holds.Refused(409, "the set is gone")
    last = c.execute("SELECT verdict, choice FROM decisions WHERE build_slug = ? AND kind = 'design' "
                     "ORDER BY seq DESC, decided_at DESC LIMIT 1", (folder.name,)).fetchone()
    if last and last["verdict"] in _SET_DONE:
        raise holds.Refused(409, _decided_text(last))
    now = store.doc_hash(folder)
    if now == ans["before"]:
        # his own delete postdates ready.txt: a set waiting on him keeps waiting on him
        ready = _option_item(folder, folder.parent)["ready"]
        _replace(folder / "options.html", drop_cards(_options_text(folder), ans["letters"], ans["titles"]))
        if ready:
            (folder / "ready.txt").touch()
    elif now != ans["after"]:
        raise holds.Refused(409, "the set changed")
    return {"sha256": ans["after"]}


holds.register(DECIDE, check_decide, {"decide": _decide_write, "fork": _decide_write})
holds.register(DELETE, check_delete, {"delete": _delete_write})
holds.register(ANSWER, check_answer, {"topic": _answer_write, "points": _answer_write})
