# CLAUDE.md — console module

Hub module at `/console/`. One page for every live Claude tab in herdr: read its
conversation, answer its reports, send to it, on the PC and the phone over
Tailscale. Tier `system`. Spec: `docs/specs/2026-12-19-hub-sessions-design.md`
(vault); plan: `docs/plans/2026-12-20-hub-sessions.md`.

## Files

- **`api.py`:** blueprint `console` at `/console`. `GET /` (page),
  `GET api/tabs` -> `{tabs, stale}`, `GET api/tab/<pane>/log?since=<pos>:<ino>` ->
  `{events, cursor, reset, truncated, checklist}`. A `<pane>` that is not a live
  Claude tab in `terminals()` is a 404; a malformed `since` is a 400. The tab list
  keeps the last good answer in `_last_good` and returns it with `stale: true` when
  herdr or `claude agents --json` fails. Status per tab: **working** (`busy`),
  **waiting on you** (`waiting`, an open permission request, or the newest report
  holds unanswered Options/Required items or a Workbench wait line), **finished**
  (`idle` and the newest report is a full one asking nothing), else **idle**; sorted
  in that order, then newest. The newest-report read is cached per transcript by
  size and mtime. `perm` stays `[]` until the permission cards exist.
- **Sending (`api.py`):** `POST api/tab/<pane>/send` {session_id, text, items} and `POST api/tab/<pane>/stop` {session_id}. Same-site only; 413 over 100,000 bytes; under `pane_lock(pane)` the tab row is re-read (session mismatch 409 "this tab changed"), a blocked tab is 409 "answer the prompt first", a non-empty terminal box is 409 "the terminal box has text", a failed `herdr.submit` is 502 with its code. `items` are Viewer upload ids, turned into paths with `viewer.store.paths()` and appended after a blank line. Stop sends `esc`.
- **`transcript.py`:** reads a tab's `~/.claude/projects/*/<session>.jsonl` into
  cards: `find` (UUID and live-id checked, found by listing), `first` (newest 200
  cards, at most 2 MB, backwards), `since` (byte cursor plus inode).
- **`report.py`:** Python port of the report-decisions mod's parser
  (`parse_report`, `report_for_turn`, `items_for_turn`, `is_full_report`,
  `compose_decisions`), plus `workbench_wait(text)`, which parse_report drops.
- **`checklist.py`:** the `.pending/*.md` file whose `**Owner PID:**` is the tab's pid.
- **`frontend/console.html`:** the page shell on the tabbed 3-pane origin.

## Never

- No headless Claude runs and no `anthropic` SDK in this module; every tab stays an
  ordinary interactive one. No raw terminal mirror (`herdr agent read` is not used
  for drawing).
- No AskUserQuestion popups on the page, no Mac tabs, no access off Tailscale.
- No model, effort, /clear or other terminal controls; no search across
  conversations, no history of closed tabs, no editing past messages.
- No thinking blocks drawn, no database (open permission requests live in memory).
- A `<pane>` or session never comes from the request alone: it must be a live tab
  from `terminals()`, and the session id is looked up there.
- Tests never touch his real tabs: herdr is a stand-in in `tests/test_console_api.py`.
  Live sends, permission prompts, Stop and Close run only against scratch tabs.
- `/console/` stays in `static/js/sw.js`'s never-cache list (live state).
- Spacing only from the scale; no em-dashes in text, comments or identifiers.
- Tests run one file at a time (`timeout 600 python3 -m pytest -q tests/<file>`).
