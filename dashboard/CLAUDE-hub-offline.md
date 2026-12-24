# CLAUDE-hub-offline.md — the Hub's offline paths [BINDING]

Split out of `dashboard/CLAUDE.md` 2026-08-30 at the 250-line ceiling. Both rules were
added the same day, answering the same question from two directions: what the Hub shows
when it cannot reach something. Read this alongside the **Hub asset pipeline** section in
`dashboard/CLAUDE.md`, which is where the vendored-libs and server-side-JSX rules live and
which both of these are built to preserve.

The shared principle, and the thing to not undo: **last copy first, marked, never for money**
(his pick, 2026-12-21, replacing the August rule that a saved copy is never preferred for speed).
A page may open from this browser's last copy when it goes through `hubRead`, which marks it as
updating and asks the Hub at the same moment. Everything else still asks first and falls back only
on a real failure. No path hides a breakage behind old data that looks live, and an old balance is
never shown at all.

## Opening from the last copy: `hubRead`

**`hub/static/js/hub-read.js` (added 2026-12-22) is the only way a page draws a saved copy for
speed.** It is in every page head. `hubRead(url, onData)` calls `onData(data, {kept, at, failed})`
with the copy, then with the live answer; it returns a function that stops it, so a React effect
can return it as it is. A page not converted to it waits for live data as before.

- **The mark.** `hubRead.state()` gives `{updating, kept}` and every change fires `hub-read` on the
  window; the round mark beside the bell draws it. A failed live read turns the mark into "saved
  copy, <time>".
- **`X-Hub-Kept`.** `sw.js` stamps every copy with when it was asked for, by the browser's own clock.
  An answer that carries it came from the store and is never counted as live.
- **Money.** `hub/money_fields.json` sorts every GET under `/finances/api/` and `/stocks/api/`, plus
  `/api/home`: `held` (route to its money fields), `pending` (its page cannot hold money back yet, so
  the phone's saved copy works as before) or `not_money`. A new read fails
  `hub/tests/test_money_hold.py` until it is on one list. For a `held` route `hubRead` hands the
  fields over as `null` in a copy, and `sw.js` never answers it from the store, off the network
  included. Field paths are dotted, go through lists by themselves, and take `*` for every key or
  item (`cards.balance`, `months.*`). The file is read once at start, so an edit needs a Hub restart.
  Move a route to `held` in the same change that makes its page draw `null` as `hub-money`.
- **A read never undoes a press.** The save queue calls `hubRead.saving(true)` and `(false)`. An answer
  asked for before a save ended is dropped and read again, a copy older than the section's last save
  is not drawn, and a second after the last save the page's copies are read again for the next open.

Checks: `hub/tests/hub_read_check.py` (real Chrome, sandbox Hub), `hub/tests/hub-read.selftest.js`.

## The outer page: last document first

**`/shell` keeps each Hub page alive in its own frame (`hub/shell.py`, `hub/static/js/hub-shell.js`,
added 2026-12-22).** Only pages on `SHELL_PAGES` get it; the worker has the list as `HUB_SHELL`,
filled in by `app.py` when it serves `/sw.js` (empty in the file, because the public trips app serves
the file raw).

- **A visit** to a listed page is answered with the kept `/shell`, refreshed behind. An answer with
  `X-Hub-Shell` is the outer page standing in for a page, so it is never stored under that page's address.
- **A frame of the outer page** (its referrer is the bare origin, from `referrerPolicy="origin"`) gets that
  page's last document, and the live one is fetched behind it. Workbench previews and the phone view
  carry a full referrer and always ask the network first.
- **`hubNewer`.** When the live document names other `?v=` files, or redirects, the worker posts
  `{hubNewer: url, moved?}`. `hub-shell.js` swaps the newer page in only if he has not pressed, typed or
  scrolled in it; otherwise it waits for the next open. An edit to HTML alone, with no new `?v=`, shows at
  the next open. Pull to reload always asks for the live page first.
- **Its data is not covered by this.** The page's own reads still go through `hubRead` or wait for live.
- **Workbench's reads are kept by name (2026-12-22).** `LIVE` in `sw.js` leaves out mail, the bell, the
  Console, the wheel and `/saves/`. Under `/workbench/` it lets through only `docs`, `doc`, `interviews`,
  `interview`, `options`, `option`, `history`, `checklists` and `checklist`; the waiting answers stay live. A new
  Workbench read that should open from its last copy is added to that pattern by name.

Checks: `hub/tests/shell_check.py` (parts `computer phone broken tools marks worker`), `hub/tests/sw.selftest.js`.

## Saving: `hubSave`

**`hub/static/js/hub-save.js` (added 2026-12-22) is the one way a page saves.** The queue lives in the
outer page (`window.hubSaves`), or in the page itself when there is none; a page only ever calls
`hubSave({...})`, which resolves to `{ok, data, status}` and never rejects.

| option | what it is |
|---|---|
| `item` | what is being changed, `"checklist-item:12"`. Saves for one item go one at a time in press order, across tabs too (a browser lock per item) |
| `label` | his words for it, shown on a trouble card |
| `url`, `method`, `body` | the request; `method` is POST unless said |
| `apply`, `undo` | change the screen now; put it back after a refusal |
| `done(data)` | runs at every success, a Retry's included (the promise has ended by then) |
| `again: true` | sending it twice does no harm (a tick, a title). Never on an add, a delete, a move or a count |
| `makes` | on an add: a name from `hubSave.newId()` that stands for the new row until the Hub has numbered it. Later saves put that name in their address or body and the queue fills in the number, so a tick on a row added a moment ago is never lost. The add and every save that names its row share one `item`. Needs an add that answers with an `id` |
| `leaves: true` | it leaves the Hub (calendar, a message). Never resent by itself; no answer reads "not confirmed" with Check |

- **No answer** (restart, dead line): the same id is sent again until one comes; after 30 s the mark says it
  is waiting. The server keeps each id's first answer (`hub/saves.py`), so a resend never doubles.
- **Refused:** the screen is undone, later saves of that item stop with it, one card offers Retry. A Retry
  is a new id, because the refusal is stored as the old id's answer.
- **Never seen to finish** (409 `unclear`): not run again unless `again`. The page gets a `hub-reread` event
  on its window and reads its data again.
- **Closed tab:** saves are kept in IndexedDB. The next open asks `GET /saves/<id>` (`done`, `running`,
  `unclear`, `unknown`) and lists only what did not land. With no storage the tab warns before closing.
- **`/saves/` is never touched by the worker:** a kept answer to "did it land" would be a wrong one.
- A Workbench preview saves nothing and keeps no list.

Checks: `hub/tests/hub_save_check.py` (parts `order refused fresh leaves closed down private plain shots`),
`hub/tests/test_hub_save.py`.

## Phone off the tailnet — the service worker

**The offline service worker (`hub/static/js/sw.js`, added 2026-08-30) is network-first for every
request that reaches it, with two exceptions: the copy `hubRead` reads from the store itself and
marks, and a page inside the outer page (section above).** It exists so the installed home-screen Hub still reads on a phone that is
off the tailnet — it keeps whatever that phone last loaded and serves it back only when a fetch
genuinely fails. Answering anything else from the cache first inside the worker, or a precache manifest, would trade
away the "an edit is never masked" guarantee the asset-pipeline rules are built around, so don't. An
older `?v=` build of a file stays in the store only while a kept page names it. It is served from `/sw.js`
(root scope; a worker under `/static/` could only control `/static/`) and registered from
`_HEAD_TAGS` in `app.py`, alongside the manifest link. Non-GET and cross-origin are skipped, so
writes fail offline instead of looking saved, and map tiles never fill the cache. The reader is
told the page is a saved copy by the stale banner in `App.jsx`, which fires off `GENERATED_AT`.
Registration needs a secure context: `https://<machine>.ts.net` (the `tailscale serve --https=443`
mapping) works, a bare `http://100.x.x.x:5002` does not. Checks: `hub/tests/test_offline_sw.py`.

**Three additions from 2026-09-18 (Lost Lands, no signal inside the venue), none of which
changes network-first.** Each came from driving the real page in Chrome with the network cut:

- **A hung fetch counts as a failed one.** A festival crowd leaves a phone with bars and no
  throughput, so the fetch neither fails nor finishes. After `SLOW_MS` (6s) the worker serves
  the kept copy and lets the request finish behind it, still updating the copy. With nothing
  kept it keeps waiting. A frame load whose referrer is not a Hub page (a foreign page
  framed in the Viewer that redirects to the Hub) is left to the browser unhandled, so `app.py`
  `_refuse_cross_site_framing` sees the real frame request (a `fetch` from the worker arrives
  unmarked and got through, 2026-12-21); nothing is kept from it, and Hub-started
  frames (the warmer's, trip previews) keep this fallback. Check: `hub/tests/sw.selftest.js`
  cases 12-13. Every module's data calls (any path with `/api/`) are exempt and always wait: `/api/home`
  measured 4 to 17s from a hotel link with a healthy server, and saved money numbers shown
  because the server was slow is the masking this file forbids. `/trips/api/` is not exempt.
- **The kept copy is matched with `ignoreVary`.** The pages send `Vary: Cookie`, and a plain
  `caches.match` refuses a copy stored under a different cookie header, so a rotated session
  cookie would have emptied the cache in the field without a trace.
- **Field pages are saved ahead of time.** "Keeps what the phone last loaded" meant a page
  never opened online was a browser error offline. `_HEAD_SCRIPTS` in `app.py` now loads each
  `_OFFLINE_WARM` page once in a hidden frame from any Hub page opened online, at most every
  30 minutes per browser. The frames load side by side, live 90s, and the throttle is stamped
  only when they come down. A frame closed 6s after its load event passed on localhost and
  failed against the real PC over a hotel link, where the trip data and the map were still
  downloading: test this against the tailnet address, never only localhost. The frame runs the page for
  real, so there is no url list to keep in step, which is the objection to a precache manifest
  above and still stands. A hallmark page must fetch its field assets at load, not on first tab
  open (`lostlands.js` does this for the festival map), or the frame never sees them. The
  scripts are injected on every page, including the trips templates that keep their own
  manifest; those used to be skipped whole and so never registered the worker.

`app.py` is Python, so that last part needs a Hub restart to go live; `sw.js` and the
hallmark modules are read per request and do not.

**The open Lost Lands page has its own copy of the worker, scoped to itself (2026-09-18).**
`trips/public_app.py` serves the same `sw.js` at `/lostlands/<key>/sw.js`, so its scope is that
one page. The gated guest board on the public site deliberately gets NO worker: a guest whose
code is revoked must not keep a saved copy of a board they can no longer open. Do not move that
worker to the public root to "cover everything".

## Desktop with no route out — the last-good cache

**The last-good cache in `home_data.py` (`_last_good`/`_online`/`_cached_at`, added 2026-08-30)
serves a saved copy of the calendar, subscriptions and card balances, but ONLY when a TCP probe
says the box has no network.** That narrowness is the design, not an optimisation. gcal and ynab
swallow their own failures and return `[]`, so if the cache were consulted on any empty result,
an expired Google login or a dead YNAB token would render plausible old numbers indefinitely and
never get noticed. Blank has to keep meaning broken whenever the box is online. Only a non-empty
result is written, so one bad refresh cannot overwrite a good copy; `CACHED_AT` in the payload is
non-null exactly when a saved copy is being served, and drives the second wording of the App.jsx
banner. Checks: `hub/tests/test_last_good_cache.py`.

## Early fetch: starting a page's requests sooner, not answering from a copy

**`hub/static/js/early-fetch.js` (added 2026-10-22) is injected into every page head by
`_HEAD_SCRIPTS` in `app.py`.** It replays the same-origin `/api/` JSON GETs the page made on
its last load while the HTML is still parsing, and the page's own `fetch()` of the same URL
adopts the in-flight request. It never serves a saved body: the list of URLs is the only thing
it remembers, so the page still gets a live answer. Three limits keep it honest: a replay is
handed out once, only within 6s of load, and any non-GET closes every replay still waiting and
stops learning for that load (reads after a write depend on the write). A replay still unclaimed at 6s is
closed too, never only forgotten: Mail kept one open for good until 2026-12-24. Measured on localhost:
first data request 40-120ms after navigation on every data page, from 120-960ms. It is on
`public_area.SHARED_STATIC` and the trips mirror's `_STATIC_ALLOW` because the login page
carries it too. Check: `hub/tests/early-fetch.selftest.js`.

## Timing every open and press: `hub-timing.js`

**`hub/static/js/hub-timing.js` (added 2026-12-22) times each page open and press in his own browser
and posts them to `hub/speed/`, which keeps the ones over his limits with their cause.** It loads after
`early-fetch.js` and wraps `fetch` only to watch. A record made while the Hub is down waits in
`localStorage` and goes out on the next load. An open counts from the first thing `hubRead` draws, copy
or live. Check: `hub/tests/hub_timing_check.py`.

## Machine without the wheel — offline saves (2026-12-20)

**The machine without the wheel saves lists, trips and tasks into its own live copy and sends them to the machine with the wheel when it answers** (spec `docs/specs/2026-12-16-mac-offline-saves-design.md` in the vault, code `hub/wheel/offline.py` and `changes.py`, detail in `hub/wheel/CLAUDE.md` "Offline saves"). It keeps the principle above: the page never claims a save landed where it did not. Every waiting save is answered with `X-Hub-Waiting`, which `early-fetch.js` turns into the toast "Saved on this <machine>. It goes to the <holder> when it is reachable."; the Wheel tab's waiting card lists each change, and once the holder answers it lists what was replaced or refused. Every other save on that machine still fails with the 409 "has the wheel" answer. Side effects (calendar, wiki, planner) run only on the holder, after its merge. Checks: `hub/tests/test_offline_saves.py`, `hub/tests/test_offline_changes.py`.
