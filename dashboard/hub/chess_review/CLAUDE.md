# chess_review module

`/chess/`: a ranked weak-spots page over every chess.com game of `sam_quan2`, plus the Chesskit board ported in at `/chess/board/`. Data lives in `data/chess.db` (see `data/CLAUDE.md`). Package name is `chess_review`, never `chess` (a `chess/` folder here would shadow python-chess). Spec: `docs/specs/2026-12-02-chess-analysis-design.md`; plan: `docs/plans/2026-12-02-chess-analysis.md` (vault).

## Module map

- **Pipeline (command line, cwd = `dashboard/hub`):**
  - `pull.py`: chess.com monthly archives into `game` (standard rules only, one request at a time). Each fetch stamps `archive.fetched_at` (migration 004); a month is done once fetched on or after the first day of month+2 (`settled()`), so the current and previous month are refetched until then. `python3 -m chess_review.pull`.
  - `db.py`: `connect()` for command-line jobs, `conn()` for the Hub (opens with BEGIN, so a page's reads share one snapshot and never mix an old model with new labels), `default_db()` = vault `data/chess.db` (every CLI's default `--db`).
  - `engine.py`: Stockfish 19 (`~/.local/bin/stockfish`, Threads=1, MultiPV 3, node budget `NODES`) over games with status `pulled` or `failed`; one worker per core. `held(db)` is a flock on `data/chess.engine.lock`, so only one engine pass runs per db. `python3 -m chess_review.engine [--uuids ...] [--nodes N]`. `NODES` = 2.25M (Task 3 sweep: 100k and 500k matched 2.25M labels on 73.9% and 79.7% of moves, under the 95% bar). `deepen()` searches the positions before and after each deciding move at `DEEP` = 4x NODES into `deep_eval` (migration 003), skipping ones already stored at that budget. `store()` replaces a game's positions and drops its `deep_eval`, `move_label` and `tag` rows, so a re-analysed game is labelled again from fresh evals.
  - `judge.mts` / `judge.py`: the one move judge (v0 = Chesskit as shipped, v1 = ours), shared with the board through `board/src/lib/engine/helpers/moveClassification.ts`. Python calls it through `board/node_modules/.bin/tsx`.
  - `calibrate.py`: win% models (`win_model` table, migration 002); the **active model is the newest `win_model` row**, and its `k` is always stored. `main` holds the engine lock for the whole run and relabels every game under the fresh fit (`relabel(fit=res)`, note `calibrate refit`); the `win_model` row is written in the relabel's transaction, so the newest model is always the one the stored labels came from, and a failed relabel or a held lock saves nothing. Maia-3 runs through onnxruntime, file cached in `~/.cache/chess-review/`.
  - `divider.py` (phase split, port of scalachess Divider), `see.py` (static exchange), `deciding.py` (the deciding move of a loss; plies the judge labels `best` or `forced` are never candidates, `SKIP_LABELS`, recorded in `judge_run` params), `cook.py` + `tags.py` (motif tags, lichess-puzzler tagger port).
  - `relabel.py`: recompute labels, deciding moves and tags under a judge. Dry run (default) opens the db read-only; `--apply` writes one `judge_run` row and first runs `engine.deepen` on the deciding positions; tags read those 4x evals (`deep_evals()`), a dry run reads whatever `deep_eval` already holds. `--apply` takes the engine lock (`engine.held`) and prints skipped if another pass holds it. `--judge` defaults to `current_judge()`, the judge of the newest `judge_run` row (v1 before any). `label_new()` labels only the games with no tag row (new games, and games `engine.store` wiped on re-analysis) or analysed with a move of his (side to move read from the ply-0 FEN, so set-up positions count right) but no `move_label` row (a game the judge skipped), with the current judge and model; if the batch fails it labels game by game and prints each skipped uuid to stderr; returns `(labelled, skipped)`; it writes no `judge_run` row and leaves labelled games alone: a game is labelled once, and only a judge or model change relabels every game.
  - `refresh.py`: pull, engine on new or failed games, then `relabel.label_new()` on every run, so a game a failed run left unlabelled is picked up next morning; prints `pulled N, analyzed M, failed F, labelled L, label skipped S` and exits nonzero when S > 0, so the scheduler logs a broken judge as an error, not ok. Run daily at 05:00 by the scheduler job `chess-refresh` (`scheduler.py` `run_chess_refresh_job`, as a subprocess so the engine's worker pool never forks the Hub). Skips while another engine pass holds the db.
  - `rank.py`: the page's two ranked lists (`lists()`), Wilson intervals, the 12-game fold gate. `decided_base` = losses with a deciding move; lost on time is a share of all losses.
- **Web (`api.py`, blueprint `chess_review`):** `GET /chess/` (`frontend/chess.html`, `static/chess.jsx`, `static/chess.css`, option A "two ranked cards, games in the side rail"), `GET /chess/api/summary`, `GET /chess/api/game/<uuid>`, `GET /chess/api/model`, and `/chess/board/` serving `board/out/`.
- **Board (`board/`):** Chesskit at `9622d50`, stripped (no Sentry, Firebase, play or database pages; Stockfish 19 the only engine), `basePath /chess/board`, icons bundled offline (`src/lib/icons.json`). `src/lib/hub.ts` loads a stored game on `?game=<uuid>&ply=<n>`. The Next build is the one accepted build step in the Hub. **Rebuild:** `cd chess_review/board && npm ci && npm run build` (output `board/out/`, gitignored with `node_modules/`), then restart the Hub. **chess.com import goes through the Hub** (`GET /chess/api/chesscom/<user>/<yyyy>/<mm>`, fetched with `pull.UA`): Cloudflare answers a browser request to api.chess.com from this machine with a 403 challenge (2026-12-02), and a page cannot set its user agent. The player-avatar lookup is removed (it sent stored games' player names to api.chess.com), so the board makes no chess.com request on any path.
- **Gaming band:** `gaming/api.py` `_chess_stats()` reads the db read-only: headline "Top weak spot", tile "N of M games analysed".

## Licenses

| part | license | where |
|---|---|---|
| Chesskit (`board/`) | AGPL-3.0 | `board/LICENCE`, `board/COPYING.md` |
| `cook.py` (lichess-puzzler tagger at dd094fa) | AGPL-3.0 | header and upstream URL in the file |
| Maia-3 model | AGPL-3.0 | downloaded at run time, not vendored |
| Divider (`divider.py`, from scalachess) | MIT | header in the file |
| Stockfish 19 | GPL-3.0 | separate binary, `~/.local/bin/stockfish` |

AGPL code is never served on the public mirror (`public_app.py`, port 5003): `/chess/` 404s there and `tests/mirror_leak_check.py` passes.

## Rules

- Never point a test or a relabel `--apply` at `data/chess.db` by hand; tests build a temp db from `db/migrations/chess/`.
- A full engine pass takes hours: run it in the background, and it resumes (only `pulled`/`failed` games are taken).
- **Tests:** `python3 -m pytest chess_review/test_chess_review.py gaming/test_gaming.py -q`; `python3 tests/jsx_globals_check.py chess_review/frontend/chess.html`.
