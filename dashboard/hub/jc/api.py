from __future__ import annotations

import json
from pathlib import Path

from flask import Blueprint, Response, jsonify, request

# The Juniper & Co page: a straight copy of the "Juniper & Co Bar Back" artifact
# (open, close, batch prep, cocktails, map, stock), swapped in for the old
# three-tab umbrella 2026-11-09. Served as a static file, not a template, so the
# artifact's own markup is never run through Jinja.
# ponytail: no window.claude here, so the page runs in its built-in local mode
# (state saved in this browser only). Add a Hub-backed db shim if two devices
# need to share one board.
bp = Blueprint(
    "jc",
    __name__,
    static_folder="frontend/static",
    url_prefix="/jc",
)

_FRONTEND = Path(__file__).parent / "frontend"


_OPT = (("glass", "glassware"), ("garnish", "garnish"), ("desc", "description"), ("method", "method"),
        ("allergy", "allergy"), ("notes", "notes"), ("yq", "yield_qty"), ("yu", "yield_unit"),
        ("lead", "lead_minutes"), ("leadl", "lead_label"))


def build_recipes(conn) -> list[dict]:
    """JC.recipes from work.db, in the shape the page's embed always had."""
    ings, deps = {}, {}
    for i in conn.execute("SELECT * FROM recipe_ingredients ORDER BY recipe_id, sort_order, id"):
        d = {"n": i["ingredient"]}
        for k, col in (("a", "amount"), ("q", "qty"), ("u", "unit"), ("p", "produces_recipe_id")):
            if i[col] not in (None, ""):
                d[k] = i[col]
        if not i["scalable"]:
            d["ns"] = 1
        ings.setdefault(i["recipe_id"], []).append(d)
    for d in conn.execute("SELECT recipe_id, depends_on_recipe_id, note FROM recipe_dependencies ORDER BY id"):
        deps.setdefault(d[0], []).append((d[1], d[2]))
    out = []
    for r in conn.execute("SELECT * FROM recipes ORDER BY id"):
        o = {"id": r["id"], "kind": r["kind"], "name": r["name"], "cat": r["category"]}
        o.update({k: r[col] for k, col in _OPT if r[col] not in (None, "")})
        o["ings"] = ings.get(r["id"], [])
        ds = deps.get(r["id"], [])
        if r["kind"] != "cocktail":
            o["deps"] = sorted({d for d, _ in ds})
        elif ds:  # cocktails keep link order (batch base first), as the embed always had
            o["deps"] = list(dict.fromkeys(d for d, _ in ds))
        base = [d for d, note in ds if note == "batch base"]
        if r["kind"] == "cocktail" and base:
            o["batch"] = base[-1]
        out.append(o)
    return out


def embed_live(page: str, conn) -> str:
    """Swap JC.recipes and JC.tiers inside the page's window.JC for work.db's, as plain text
    (never Jinja). Everything else in window.JC (duties, stock lists) stays as written."""
    start = page.index("window.JC=") + len("window.JC=")
    jc, end = json.JSONDecoder().raw_decode(page, start)
    jc["recipes"] = build_recipes(conn)
    jc["tiers"] = {r[0]: r[1] for r in conn.execute("SELECT name, tier FROM ingredient_tier ORDER BY name")}
    blob = json.dumps(jc, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    return page[:start] + blob + page[end:]


@bp.route("/")
def index():
    from batch_prep import db as work_db  # initialised at Hub start with data/work.db
    page = (_FRONTEND / "barback.html").read_text()
    with work_db._conn() as conn:
        page = embed_live(page, conn)
    return Response(page, mimetype="text/html")


@bp.route("/api/shifts")
def shifts():
    """J&Co scheduled shifts between ?from= and ?to= (YYYY-MM-DD), as {date: [start, end]}.
    Read from earnings_scheduled_shifts, which the calendar sync fills; drives the week bar."""
    from finances.shift_calendar import _conn
    lo, hi = request.args.get("from", ""), request.args.get("to", "")
    with _conn() as conn:
        rows = conn.execute(
            "SELECT shift_date, start_at, end_at FROM earnings_scheduled_shifts "
            "WHERE source = 'juniper-and-co' AND shift_date BETWEEN ? AND ? AND start_at IS NOT NULL",
            (lo, hi)).fetchall()
    return jsonify({r[0]: [r[1], r[2]] for r in rows})
