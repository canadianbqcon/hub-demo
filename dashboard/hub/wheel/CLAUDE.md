# wheel/

The wheel says which machine may write the synced databases (`data/*.db`). Only the holder writes; the other machine is fenced read-only.

## The record

`data/wheel.json` (tracked): `holder`, `number`, `kind`, `from`, `at` (UTC), `code`, `dotfiles` (git heads at handover).

Who writes it:
- The giver, in its handover commit (`kind: handover`).
- The taker, in a forced take (`kind: forced`).
- The bootstrap, once (`kind: bootstrap`, number 1, holder demo-desktop).

## Files

- `data/wheel.json`: tracked, the record that travels with git.
- `data/wheel-seen.json`: gitignored, the newest record this machine has seen from a peer.
- `wheel/peers.json` (code, not data): hostname to label and tailnet URL for every machine that can hold the wheel. A host missing here gets 403 on every peer call, so it can neither ask nor answer. It lists `demo-desktop` (PC) and `brendans-macbook-air` (Mac, from the `hostname -s` its autosave commits carry); the Mac's URL answers only once `tailscale serve` runs there, and until then a post to it fails quietly (best effort).
- `data/wheel-local.json`: gitignored, this machine's handover state (`idle | asking | releasing | taking | stuck`, plus `ask`, `error`). Every write goes through `set_local`, which holds an flock on `data/wheel-local.lock` (gitignored) for the read-merge-replace; `vault-autosync`'s `lstate` calls `set_local`, so it takes the same lock.

## Outrank rule

`outranks(a, b)`: higher number wins. Equal number naming a different holder also wins (a fork, so neither side may trust itself). Equal number and same holder is agreement, not outranking.

## holds()

True only when our own record names this machine AND `wheel-seen.json` holds nothing that outranks it. Missing, unreadable or corrupt record is false. It never raises: fail closed.

## The fence (`fence.py`)

`flag` chmods the tracked top-level `data/*.db` (and `-wal`/`-shm`) read-only, then does one read-only warm-up per database to absorb the first-read `disk I/O error` on drvfs. `lift` restores owner write. `busy_wals` returns the names of databases whose `-wal` is non-empty.

Limits:
- It catches in-place writes only. A rename over a file or a delete-and-recreate gets past it.
- A git pull replaces files and drops the flag: re-flag after every pull.
- Root ignores the flag.

## Offline saves (`changes.py`, `offline.py`)

The machine without the wheel still saves lists, trips and tasks (spec `docs/specs/2026-12-16-mac-offline-saves-design.md` in the vault; built 2026-12-19/20). Nothing in the code names the PC or the Mac: every name comes from the record and `peers.json`, so it works with the wheel on either machine.

- **Recording** (`changes.py`): triggers on the in-scope tables (`IN_SCOPE`) write `hub_changes` rows per field; the holder's Hub runs `install()` at start. `hub_after` holds after-merge work.
- **Live copy** (`offline.py`): `data/offline/live/` holds one copy of each of the three files, refilled in place with SQLite's backup call and never deleted, so a page on it can always finish. It is in use while `data/offline/in-use` exists; `activate()` then routes every open of the real files to it (`sqlite_helpers.resolve`). Fills are built in `data/offline/incoming/` first (`_fill`). Each file carries its own base and copy id in `hub_changes`, row `('_base', '', <copy id>)`; waiting changes are the rows above that rev. Other tables in the copy are fenced with RAISE ABORT triggers.
- **Which saves wait** (`routes.WAITS`): `/checklists/`, `/api/tasks/`, `/trips/api/trips`, `/trips/api/crew-packing/`, `/trips/api/reader-ticks/`. The save guard answers `X-Hub-Waiting`, and the page shows the toast. Side effects (calendar, wiki, planner, departures) run only on the holder: gated on `offline.writing()`.
- **Sending** (`send_once`): POST `/wheel/peer/changes` with every file's base and the rows; the holder merges per file (`changes.merge`: later change wins per field, delete groups, send numbers so a resend never double-applies), runs `hub_after` (`run_after`), and answers with a fresh copy of each file it has changed; `_swap` refills the live files with it, one transaction per file, only if nothing was saved here meanwhile. A send turn with nothing waiting stops using the copy (`_drop`) once the pulled real files caught up.
- **Settling** (`settle`, run by `settle_if_holding()` from a before_request hook and the after-work turn): when this machine takes the wheel with a copy still here, the copy's waiting rows merge into the real files (never a copy over them), then the copy is no longer in use.
- **Showing it**: `/wheel/api/state` carries `offline` (`state()`, `waiting()`); the Wheel tab's waiting card, the bottom bar's "n waiting" and the toast read it. Settled lines drop off 24 h after the answer.
- Tests: `tests/test_offline_changes.py` (merge rules), `tests/test_offline_saves.py` (sender, holder, swap, settle, state). Claude's own saves on the machine without the wheel: `pc` prints the fallback at exit 255 (working-rules.md).

CLI: `python3 holds.py [--name|--json|write-record ...]`, `python3 fence.py flag|lift|check-wal`.
