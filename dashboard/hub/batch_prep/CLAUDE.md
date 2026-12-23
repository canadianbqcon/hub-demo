# CLAUDE.md: dashboard/hub/batch_prep/ (Juniper & Co storage map and seeds)

Read `dashboard/CLAUDE.md` for the rules every module shares and `dashboard/hub/jc/CLAUDE.md` for the page.

This folder has no page. It holds:

| Part | What it does |
|---|---|
| `db.py` | The connection to `data/work.db` that `/jc/` and `/work/` also use (`_conn`), and the storage map tree |
| `api.py` | `/batch/api/batch/storage/*`, read and written by `jc/frontend/static/map.jsx`; `/batch/` forwards to `/jc/#batch` |
| `seed_*.py` | Hand-entered facts, safe to run again, except `seed_storage_map.py --force` |

The server-side planner, recipe list, text storage routes and `batch.js` were deleted 2026-12-22: nothing had called them since the page moved to `/jc/`. The plan is `plan()` in `jc/frontend/static/board.jsx`, tested by `tests/jcboard.selftest.js`. The `prep_day*` tables and `storage_note` stay in `work.db`, unread.

## Prep plan rules [BINDING, his]

`plan()` follows these; keep them in any change to it.

- **Three stages:** raw (everything gathered first, one line per name), build-up (each prep with its full card recipe), assemble (each picked batch).
- **Original units, never grams.** Juices are in quarts, sugars and waters in oz, spirits in ml. A name needed in two units is one line that sums each unit apart. Quart to gram is unknown until he weighs one.
- **Preps are whole card batches.** A prep's raw ingredients count once at full batch size, however many drinks use it.
- **Raw order:** 0 Fresh, 1 Pantry, 2 Alcohol, 3 Refrigerated (dairy, eggs, fresh sugarcane juice), by name inside each. Refrigerated is last because it is taken out last.
- **Build-up order:** deepest dependency first, then longest brew, then name.
- **Earliest ready:** the longest chain of brew times under a batch, with brews running at once. Active work is not counted.

## Facts behind the plan

- **Tiers:** `ingredient_tier(name, tier, note)`, name in lowercase exactly as in `recipe_ingredients`. Each is judged by hand, never by keyword. A name with no row shows as Pantry. After adding an ingredient, add it to `seed_ingredient_tiers.py` and run it: it prints every ingredient that still has no tier.
- **Brew times:** `recipes.lead_minutes` and `lead_label`, from `seed_prep_lead.py`. Passive waits only (infuse, steep, chill, freeze, sous vide). Times found by research carry a `RESEARCHED:` note.

## Storage map

Room (`storage_area`), fixture (`storage_unit`), shelf (`storage_section`), item (`storage_item`).

- A shelf can sit inside another shelf (`parent_id`, migration 018), to any depth. The API calls that a `subsection`.
- A blank fixture or shelf name means its items sit directly under the level above. The page draws no heading for it.
- `sort_order` is the physical order, top shelf first.
- `storage_item.refill_section_id` is the back shelf a lowboy item is refilled from (migration 020).
- Every write returns the whole tree under `{"tree": ...}`; an add also returns `new_id`.
- `seed_storage_map.py --seed --force` wipes the tree and rebuilds it from the old text, losing every edit since. Never run it on the live database.

## work.db is not owned here [BINDING]

The schema lives in `db/migrations/work/`. Change it only with a new migration, applied from the repo root: `python3 db/migrate.py up work`.

## Units [BINDING]

- 1 oz = 29.5735 g, for display, on rows stored in `g` only. It matches the laminated cards. Do not change it to 28.3495 unless he says the bar weighs on a true gram scale.
- Counts, containers and text such as "to taste" are never converted.
- `qty` holds the value he named; conversions stay in the parentheses of `amount`.

## Access [BINDING]

Private tailnet only, never Tailscale Funnel: Funnel exposes all of port 5002, the jobs tracker included.

## Keeping notes in step

A change to the schema, units, plan rules or access updates this file, [[wiki/decisions/onboard-jc-batch-prep]] and `data/CLAUDE.md` in the same edit.
