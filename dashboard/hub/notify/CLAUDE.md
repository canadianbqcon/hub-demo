# CLAUDE.md — dashboard/hub/notify/ (Hub notifications)

Scoped rules for the notifications module (the bell in the top bar). Cross-module rules are in `dashboard/CLAUDE.md`, which loads too. Design: `docs/specs/2026-11-10-hub-notifications-design.md` in the vault.

Store: `data/notify.db`, gitignored, one per machine, one STRICT table `notification`, schema from `db/migrations/notify/` (self-migrating: a new migration applies on the next connect), rebuilt on connect when missing. Importing needs `dashboard/` on the path (`PYTHONPATH=..` from `hub/`): `from notify import post, cancel`.

## The post call [BINDING]

Signatures are frozen:

```python
post(source, title, body=None, url=None, push=False, due_at=None, key=None, *, conn=None) -> int
cancel(key, *, conn=None) -> bool
```

- `source` and `title` are required. Title is cut at 200 characters, body at 2000.
- `url` is a Hub path (`/gaming/clash`) or an `https://` link with a host. `//x`, `/\x`, whitespace and control characters raise `ValueError`.
- `due_at` must be timezone-aware (datetime, or ISO string with an offset). Naive or malformed raises `ValueError`. It is stored as UTC `YYYY-MM-DDTHH:MM:SSZ`. None means now. A row shows in the bell and is pushed only once due.
- `push=True` marks the row for an ntfy push. `post` returns the row id. `conn` is for tests; omit it in callers.
- `cancel(key)` deletes the row only while it is not yet due and returns whether it did. A due row stays.
- `clear(key)` deletes the row whatever its state, for a caller that knows it is stale (a started or removed clash queue item); `clear(prefix=...)` deletes every DUE row whose key starts with the prefix (a clash paste clears that village's fired `clash:<tag>:` rows). Returns the count. A cleared key posted again shows as new. (2026-11-12, mark 045815 #1.)
- Clash rows carry the village name as `body`, so the bell says which account.

The bell groups a source's rows (two or more) under a header he can fold; the fold is kept in localStorage `nb.fold` and glides open and shut through `HubCollapse`, as the pane does (mark 045815 #1; an iPhone-style newest-first stack set, `hub-notify-stacks`, was tried and dropped for this). It re-fetches every 15 s while visible and on a `hub:notify` document event, which a page fires right after it changes notification state (the clash paste does).

Key table (`key` names one occurrence; namespace it by module, `clash:...`):

| call on an existing key | effect |
|---|---|
| `due_at=None` | keeps the stored `due_at` |
| same fields | nothing changes |
| `due_at` moved under 5 minutes | counts as unchanged |
| `due_at` moved 5 minutes or more, row not yet due | updated in place, set unread, push back to `pending` if `push` |
| `due_at` moved, row already due | keeps its time (that occurrence fired) |
| only wording changed | text updated; read and push state untouched, so a sent push never re-sends |
| `push` on with state `none` | set `pending` |
| `push` off with state `pending` | set `none` |

## Out of sync: calendar changes that did not land [BINDING]

`notify/out_of_sync.py`, table `out_of_sync` in the same file (migration 003). His pick 2026-12-22, "One try, then the notice": a Google Calendar change a save makes is tried once, never retried by itself.

- Wrap every such change in `with out_of_sync.tried(key, name):` (keys `trip:<id>`, `activity:<id>`, `task:<task_key>`, `event:<event id>` for an event whose row is deleted, which needs `name`). A failure is recorded and never raised, a success clears the row. Decide first whether there is anything to write: signed out with nothing to write is not a failure.
- gcal's delete, mark and unmark answer False instead of raising: pass the answer to `out_of_sync.accepted(ok, gcal)`, which raises with the error gcal kept in `last_error()`.
- `GET /notify/api/out-of-sync` lists, `POST /notify/api/out-of-sync/retry {"key"}` pushes that thing as it stands now (200 in sync, 502 failed again, 409 without the wheel). Rows whose trip, activity or task is gone are dropped on read.
- Not a bell row on purpose: clearing the bell leaves a tombstone that would hide a problem still there.

## Sources: rows for what waits on him [BINDING]

`notify/sources.py` posts rows for things waiting on Sam elsewhere in the Hub, and removes them once he deals with them where they live. A module with "something is waiting on you" state adds a source there rather than calling `post` from its own write paths.

- Each source returns `{key: post() kwargs}` for what waits right now. Keys start with `<source>:`, and the source name is the Hub module whose icon the row shows. `reconcile()` runs at the start of every `notify-push` tick and hands each result to `db.sync()`.
- `db.sync()` adds new keys, updates changed wording, and hard-deletes keys that are no longer waiting, tombstone included, so the same key waiting again later shows as new.
- The machine without the wheel still runs `notify-push`, but reconciles and pushes only the `wheel` and `merges` sources (`scheduler.NON_HOLDER_SOURCES = ("wheel", "merges")`), so it can report an ask result or a split without duplicating the holder's mail, jobs and Workbench pushes. `notify.db` is per machine, so this writes nothing synced.
- A source that raises (store missing, locked, a bad read) is logged and skipped for that tick. It is never synced as empty, which would wipe its rows.
- The sources today:
  - `mail`: inbox and unread, not Promotions or Social, arrived after `MAIL_SINCE` and within the last 3 days.
  - `automations`: one row counting proposed rules, keyed by the highest id in the whole rule table, so a new proposal rings again and deciding the newest one does not. Links to `/automations/?tab=rules`.
  - `trips`: pending code requests and pending trip submissions.
  - `jobs`: fit over 7.5 (`fit_score` > 75), not applied, cut, ignored or rejected, created in the last 30 days.
  - `wheel`: a handover ask waiting on the holder ("Mac wants the wheel. Hand over?"), with a phone push, plus the answer and halfway-scan results on the asker. Links to `/machines/?tab=wheel`.
  - `merges`: one row per open split between the machines (an `unsent/` branch not yet in `main`, or a take stopped by a text clash), link `/machines/?tab=merges`. See `hub/merges/CLAUDE.md`.
  - `purchases`: one row per sign of trouble on an open order, each with a phone push: no delivery word 3+ days past the store's date (or 14+ days old with none), a UPS label with no scan, UPS trouble words, a UPS date later than the store's, a missed UPS date, or a store-reported problem. Keys carry the status or date, so a new slip rings again. Links to the orders page.
    Also, while the Gap courtesy code is live (`sources.code_check`, constants `GAP_CODE*`), one row with a push per new Banana Republic, Gap, Old Navy or Athleta order: "NOT used" only when the confirmation shows no discount, else "check" (the mail never names a code). Rows last 14 days. Remove once the code is spent.
  - `autosync`: one row with a phone push per repo whose automatic save has been refused at least twice and for over an hour, read from `~/.local/state/vault-autosync-sent.json` (written per machine by `bin/vault-autosync`, which also clears a `.git/index.lock` left over an hour with no git running). No link: the reason and the last try are in the row. Not a Hub module, so the bell shows a plain dot.
  - `workbench`: maps `workbench/live.py` `rows()`, the one waiting rule the Workbench page, the drawer and the bell share (each build's first unapproved step that waits on him, plus marks sessions with fixes to check), minus interview answers. A run where any Workbench source failed to load raises, so the bell keeps its rows instead of syncing a partial list.

Delete: `POST /notify/api/delete` takes `{"ids": [...]}` and answers with the list, with no confirm. It tombstones the row (`deleted_at`, read set, a pending push skipped), so a source still reporting the key does not bring it back. Every list query skips tombstones.

## No network in post [BINDING]

`post` only writes the store. Pushes go out from the `notify-push` trigger job (`scheduler.py` `_run_notify_push`, every 30 s tick, all sources only on the machine that holds the wheel, a non-blocking flock skips an overlapping tick):

- A row is claimed (`pending` to `sending`, committed) before the send and never resent; a raise marks it `failed`, never retried. A `sending` row older than 5 minutes turns `failed`.
- A pending row more than 6 hours past due is `skipped` (it still shows in the bell).
- The sweep pushes nothing unless `~/.config/vault-api/ntfy_topic` exists, is readable and non-empty, since `news.alerts._post` would otherwise mint a topic the phone does not follow; the 30-day prune runs either way. Logs name the row id, never the request URL (it holds the topic).
- A relative `url` gets the Hub tailnet base before sending. Read rows older than 30 days are deleted in the same run, except the keys of the sources synced in that run (`synced`): `db.sync()` removes those once they stop waiting, and pruning one that still waits would ring it again as new.

## Fail open [BINDING]

- `post` and `cancel` raise `sqlite3.Error` when the store is locked or broken. Callers must treat that as non-fatal (wrap the call); a missed post is not recovered, so repost from your own state on the next run.
- The top bar renders on every page, so a store failure must not break it. `GET /notify/api/list` answers 503 when the store fails; the bell keeps its last good count and the pane says `unavailable`. `POST /notify/api/read` takes `{"ids": [n, ...]}` (due rows only), answers with the fresh list, and 400 otherwise. There is no mark-everything call: "mark all read" sends the ids the pane showed, so a row that came due after the last refresh stays unread. An unread row with a url links to `GET /notify/go/<id>`, which marks it read and redirects (to Home when the store fails), so every way of opening it marks it first.
- Routes sit behind the Hub sign-in gate; nothing here is on the public list, and the bell does not render when `window.MODULES` is empty (public trips mirror, login page).

Tests: `dashboard/hub/tests/test_notify.py`.
