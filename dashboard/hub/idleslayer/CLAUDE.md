# idleslayer module

`/idleslayer/`: tracks Sam's Idle Slayer Ascension tree (owned, open, locked), ranks the open nodes by value, and records each buy against his SP. Design: `docs/specs/2026-11-12-idle-slayer-hub-design.md`; plan: `docs/plans/2026-11-12-idle-slayer-hub.md`; page look picked on Workbench set `idle-slayer-page`, tree on `idle-slayer-tree`.

- **Data:** `data/idleslayer.db` (tables `node`, `state`, `owned`, `event`; migration `db/migrations/idleslayer/001_init.sql`). `tree.json` is the scraped wiki tree (280 nodes), loaded by `seed.py`. Never reseed over a live db; any live mutation test backs the db up first and restores it after.
- **Code:** `db.py` store, `engine.py` open/locked and ranking logic, `api.py` blueprint (`/api/state`, SP set, buy, unbuy, ascend, ultra), `scrape.py` wiki pull, `frontend/idleslayer.html` page.
- **Costs and grades are editable in the page** because the wiki lags the game (Portals 12 on the wiki, 20 in game). Value grades are Claude's judgment, not a wiki ranking.
- **Rulings:** Pink Ore keeps `missing:yellow-ore`; Gala's Bone is flagged locked; `wiki_cost` is REAL; After Ultra Ascension rows fold into a closed `<details>` until one is open or owned; Undo Ultra Ascend is hidden at UA 0.
- **Page must load `/static/css/base.css`**; without it the status strip does not hide under 640px and the page overflows at 390.
- **No chip floods:** the tree is a canvas with tooltips, never a grid of chips (`dashboard/CLAUDE-blueprints.md`).
- **Tests:** `python3 -m pytest idleslayer gaming -q`.
- **Never** read the game's save file or click Ascend in the game; the page only records what Sam did.
