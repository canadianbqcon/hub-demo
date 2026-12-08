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

CLI: `python3 holds.py [--name|--json|write-record ...]`, `python3 fence.py flag|lift|check-wal`.
