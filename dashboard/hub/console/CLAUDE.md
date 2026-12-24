# CLAUDE.md — console module

Hub module at `/console/`. One page for every live Claude tab in herdr: read its conversation as it is
written, answer its reports and permission prompts, send to it, on the PC and on the phone over Tailscale.
Tier `system`. Spec: `docs/specs/2026-12-19-hub-sessions-design.md` (vault, "Design" on); plan:
`docs/plans/2026-12-22-hub-sessions.md`.

## Two programs

- **The Hub** serves the page (`page.py`: `/console/` and its static files) and the Viewer upload. It holds no Console state.
- **The Console program** (`server.py`, port 5004, `127.0.0.1` and `::1` only) serves everything else and keeps every
  tab's state in memory, so an open page keeps going while the Hub restarts.
- **Start:** a thread in the Hub (`page.py`, `Keeper`) tries the port every 5 s and starts the program only on a refused
  connection. PC: `systemd-run --user --slice=-.slice -p CPUWeight=10000 --unit=hub-console` (beside all tabs and their test
  runs and first in line for a processor: at equal weight it queued up to 91 ms and pieces came up to 186 ms late; at weight 1000 still up to 52 ms, 28 late moments in a minute against 1); Mac: a detached process, output in `~/.cache/console-program.log`.
  No service file on either computer, so a pull is the whole install. A sandbox Hub or one on another port never starts it.
- **New code:** the program never watches files. After each Hub start it is asked to refresh, and starts again only when a
  file it loaded (shared ones too) or `dashboard/.env` changed. By hand, without a Hub restart:
  `curl -X POST -H 'X-Console-Feed: 1' -H 'Content-Type: application/json' -d '{}' http://127.0.0.1:5004/console/feed/refresh`
- **By hand on the PC:** `systemctl --user status|restart hub-console`, `journalctl --user -u hub-console`. A program that
  hangs with its port open is not ended by the Hub: restart it this way.

## Who may call (`server.py`)

- **`/console/api/`** is the page's. From `localhost:5002` or `127.0.0.1:5002` it calls port 5004 on the same host name;
  from the `https` tailnet address it calls that address, where `trips/api_access.py` `write_hub_rows()` keeps the path.
  The Hub's own sign-in, cookie and key file apply. The switch is read from `dashboard/.env` alone: a Hub started with
  another value in its environment refuses to start (`envfile.sign_in_elsewhere`), and so do both programs on anything but 0, 1 or empty (`envfile.load`). A request from the open internet is
  refused by its `Tailscale-Funnel-Request` header, and a public :443 row loses the path. Refusals carry the allow headers too, or the browser hides the reason.
- **`/console/feed/`** is the add-on's, the permission hook's and the Hub's: loopback, `X-Console-Feed: 1`, a body length,
  never on the tailnet. A new route goes under the group whose rule it needs.

## Four rules

1. **A tab is its Claude process** (pid and start time). The session id is a value it has now; `/clear` changes the value.
2. **Streams carry state, not events.** A connection starts with the whole state, then gets differences. No cursors, replays
   or queues; a reconnect is a new start.
3. **Text says where it belongs:** turn, step, block and starting offset. Nothing is matched by how it begins.
4. **The Console never signals Claude or anything Claude started.** Stop is one Esc over herdr's socket.

## Files

- **`api.py`:** the routes. `_here(pane, session_id)` is the one lookup of a tab, under `pane_lock(pane)`: another session
  there is 409 "this tab changed". `_hand_over` sends through the add-on or types, never both (a text beginning with `/`, a path too, is always typed: Claude Code refuses it from an add-on), and a `client_id` it knows
  is answered, not sent again. `GET commands` answers 204 only for a session no tab has (the add-on then waits a minute) and 503 until the first list of tabs is in. `POST events` answers 204 also while the tab's own record still names its old session: the add-on keeps the post and waits, where a 200 made it post again at once. No answer from the add-on in 3 s is a 504, never followed by typing: it may have landed.
  - Page: `GET stream?pane=`, `POST tab/<pane>/send|report|switch|stop|close`, `POST tab/<pane>/unsent` (whether this page's box for that tab holds something),
    `POST tabs/new`, `POST permission/<id>/answer`, `GET conversation/<id>?before=` (one page of a conversation, open or closed), `GET conversation/<id>/output?at=&id=` (all of a cut output),
    `GET past` (jobs without an open tab) and `GET past/<id>` (one of them), `POST past/<id>/open` (Open again), `GET search?q=&job=` (jobs by name and by what was said, open or not; `job`: all matches of one), `GET clear` (tabs at rest and why each stays).
    `past` and `clear` answer 503 until herdr has said which tabs are open: every open job would be listed as past.
  - Feed: `POST events`, `GET commands` (add-on), `POST permission`, `GET permission/<id>` (hook), `GET hello`, `POST refresh` (Hub).
- **`live.py`:** the state. Seven threads (session files, processes, checklists, limits, terminal boxes, jobs, herdr), and an eighth on the PC (tabs to close while memory is short), read outside the lock
  and apply inside it. `state(pane)` is what a page shows, `diff` what changed, `apply` the page's half, kept for the tests.
  Status words: **working**, **waiting on you** (a prompt, a permission request, or a report with open questions),
  **finished** (a full report asking nothing), **idle**.
- **`hsock.py`:** herdr over its socket, and Claude Code's own record of a process (`~/.claude/sessions/<pid>.json`).
- **`record.py`:** `~/.cache/console-actions.jsonl` (and `.1`, 2 MB each), one line per press on a tab, per state of a message and per
  message found back in the terminal's box with the last press before it. Never the words. Read it first when a message was not sent.
- **`procs.py`:** process state and running commands: `/proc` on Linux, `ps` and `lsof` on the Mac. A failed reading is None,
  "not known", never "gone".
- **`permissions.py`:** requests from `~/.claude-dotfiles/hooks/console-permission.py`. A Yes in the terminal leaves that hook
  running, so `told()` clears the card from Claude Code's record. `spelled` makes all text on the card: a character a
  browser hides or that turns the order round is written as its code, so the card shows everything Allow runs.
- **`past.py`:** which conversations make one job, joined by the handoff file each one resumed from. Of the conversations that named that file, one whose first message is about the same job comes before a tab of another job that named it later (`_about`). The view's `parts` is a job's earlier ones, newest first. No index: it reads the last 1 MB of each file once, then only what was added, and
  searches a whole file (in 1 MB steps, with a rest after each file, or live text is held up) when no link newer than 10 minutes was found.
  Automatic runs and tabs under `/tmp` or `~/.cache` are never listed. Claude Code deletes conversations after 14 days (his pick).
- **`said.py`:** what he and Claude said in every conversation of his, in memory, and the search over it. The text of a line comes only from
  `transcript._entry`: a raw read holds injected rule files, and nearly every word matches all of them. One thread reads (`read`, about 15 s the first
  time, then only what files gained), newest first with `past.REST` between files, and swaps in finished lists; a search takes no lock and puts jobs open in a tab before the others, so its limit of 60 never drops one. Nothing is read before the first search or the first opening of Past.
- **`transcript.py`:** marks a message of his that is only a command (`slash`): it answers no report. Which commands also begin no
  conversation is `SETUP` in `past.py`. A conversation file into cards: `first` (newest 200, at most 2 MB, backwards), `since` (byte cursor
  plus inode), `settings` (model and effort it says).
- **`report.py`:** port of the report-decisions mod's `parse.ts`; a change there is carried over here with its test case. One walk
  (`_walk`) makes the items and the page's other parts, so every line of a report is drawn; what no item owns is `loose`.
  `_code` marks the lines inside code blocks before anything is read as a label, bullet or answer (parse.ts has no such pass);
  `BOLD` drops only paired bold, never the `**` of a path or a sum (`plain` in the page is the same rule).
- **`checklist.py`:** the `.pending/*.md` whose `**Owner PID:**` is the tab's pid.
- **`usage.py`:** context and the plan's two limits, read from the files his terminal status line saves, never a call of ours.
  A limit whose window is over reads "no reading yet".
- **`skills.py`:** what he can type after a slash (`GET skills`): the vault's, his own, synced and enabled plugins' skills off disk, plus `BUILT_IN` (Claude Code's own that open no terminal dialog), sorted by the use counts in `~/.claude.json`. Takes about 2 s, so the page asks as it loads.
- **The add-on:** `~/.claude-dotfiles/mods/console-feed/`. Draws nothing in the terminal. Without it a tab shows finished
  blocks only, and its header says live text is off.

## The page (`frontend/`)

- **Replies are read by marked** (`static/vendor/marked-18.4.4.umd.js`, set up as `MD`); only its tokens are drawn, never HTML. The
  rules that would make typed words vanish are switched off there: HTML, link definitions, `_` emphasis, stars inside words and paths,
  a backslash before a plain letter or dot. Add no Markdown rule of our own beside it. Links still pass `linkInfo`.
- **`console-stream.jsx`** holds the connection and what is sent; **`console.jsx`** draws. A saved `.jsx` is live on his page at once.
- **A key press redraws no finished card.** Cards are memoized, a reply is drawn block by block (`Md`, `Block`) so only its last one
  is drawn while it grows, and each `Clock` ticks alone: never put a timer in `Body` or `App`. No blur on the message box and no fade
  mask on the thread: with them each key repainted everything behind (48 ms with the fade, 24 without). On the phone the card is as tall as the whole
  conversation, so its sheen is held to 480 px at each corner (`background-size`): stretched over 30,000 px every tile cost 12 ms.
- **Never put `hub-t3p-list` back on `.cn-list`.** Its shared `:has(...) > *` rule restyled the whole page (2,278 elements, 20 ms) at
  every new paragraph of a reply; the Console overrides all that class gives anyway.
- **Every press answers at once** (his ask 2026-12-22). Each tab has one ordered line of jobs (messages and switches), run one at a time
  behind the page; nothing is locked while one is on its way. Model and effort show the picked value, dimmed until the row confirms it,
  and go back only on failure, with the reason. A failed switch does not hold back the message behind it. A refused message returns to
  the box with the ones queued behind it, in order.
- **New tab:** the page makes the row, the box and the focus on the press (`makings`, `openTab`); what he sends waits for the session id.
  After two minutes or a failure the words return to the box, with Try again and Close tab. A tab took 41 s once: keep the limit.
- **After Clear,** messages written since wait for the new conversation's id and never go to the old one.
- **Close names all that ends with the tab** (`bg`: helpers and background commands) and posts those names as `ends`; one it did not name refuses the close.
- **A step without a result runs only in the tab's current run** (`live` in `Thread`), else it reads "no result".
- **Never resend a message that got no answer.** Only a refusal that carries `again` (`api.py`: nothing was handed over) is tried again,
  on a conversation that is just up, with the same `client_id`. The add-on's own refusal never carries it. A Clear that made no new
  conversation in two minutes is given up: the next message goes to the one on screen.
- **An open tab goes by a key** (`keyOf(pane)`, `paneOf(key)`), not its pane. The stream stays open out of sight only while a line has jobs.
- **`Inbox`** (a row over the message box) shows the view's `box`: words that stand in the terminal's own box, not sent. A typed
  message goes back there when its turn is stopped before Claude's first words. Send presses Enter on them
  (`POST api/tab/<pane>/box`, `do: send`). When they are a message of his and not a draft (`Tab.unsent`), the tab's row says so and waits on him. `live.py` reads the box of a tab at rest twice before it says so; a message whose outcome is
  `boxed` leaves the thread. A message the add-on took that left no entry and no box text is `refused` by `_lost`, so its words come back.
- **A message he stopped from the page blocks nothing** (his words, 2026-12-23) **and is never lost** (his approval, 2026-12-24). One stopped
  after a page's Stop (`Tab.halted`) or whose enter got lost has `back` in the view's `box`: the page takes it out (`do: take`, `takeBoxed`; it
  names its `page`, so the route itself notes those words as unsent there) and into its own message box, without a row. When a send, report,
  switch or close (never Clear's sweep) finds it there first, `_room` in `api.py` takes it out and **the program holds the words** (`live.lifted`,
  `Tab.loose`, `loose` in the view's `box`, outcome state `lifted`, shown as `boxed`) until a page has them (`live.dropped`), whatever came of that
  press, also over a /clear. While they wait, `undelivered` keeps the tab from Clear and from closing by itself. In memory only: a restart forgets them.
  - **What comes back is what stood there**, not what was sent: `herdr.clear_box` reads the rows while it removes them (the "\u2191 N more" on the
    rule numbers them), and a take answers with `text` and `edited`. It leaves alone a paste, an image, and a text he moved the cursor up into.
  - **Never his own draft in the terminal** (`live.superseded`): once two looks in a row did not find the stopped message there, its card and outcome are
    done with (`pulled`, `gone`), and the same words typed later are a draft. A draft still refuses with "the terminal box has text".
- **`Skills`** (over the message box, his ask 2026-12-24) opens at a slash word under the cursor (`slashAt`), at the start of a message or after a space, never in a path. Enter and Tab fill the name in, a click too; a name typed whole goes out on the first Enter. `fit` orders the hits: whole, start, start of a part, inside, letters left out (the last two only at the start of a message). Ordinary typing still redraws nothing.
- **`LiveLines`** (over the message box) draws `live` in the program's order, one line open at a time, eight seen and five on the phone.
  A running command shows its output there only, never in the thread. `keep` holds the thread at its end when a line opens.
- **Older messages** are one store in `console-stream.jsx` (`older`, `loadOlder`, `useOlder`), an entry per conversation, an open tab's own under
  `<session id>|tab`. Nothing older loads on opening: an earlier part only when he presses it. The next page up loads by itself near the top on a wide
  screen, on the phone only by the button (`.cn-load`): loading there pushed Tabs and the job's line out of reach. Every load draws through
  `Pane`'s `hold`, which keeps the line he reads in place. A live window that skipped cards drops the loaded pages.
- **`JobCard`** (his pick, `console-past-sessions-look`, as are Past and the Clear table): "This job, N parts" above the checklist, on the phone one line over the thread.
- **One row per job:** an open tab whose job went on in a later open tab has no row of its own, unless it works or waits on him (`later`).
- **Past** (`PastList`, `usePast`) takes the list's place while open: a row back to the live tabs, one row per job. A closed
  conversation is read only and has Open again where the message box was; a second press goes to the same tab for as long as its Claude is starting.
- **Search** (his pick, `past-search-look`, "Step from match to match"; over everything, not only Past, his 2026-12-24 note on `past-search-check`): the box stands over the
  tab list, always. `useFind` holds its text and the last answer in `Body`; with text `Found` takes the place of the list and of Past: open tabs first, also found by the
  name their row shows, then closed jobs. Results and steps keep the text (`pick` with `stay`); any other way to a tab empties it. A press (`toFound`) opens the newest match and `Bar`, which steps (`step`); the first
  step back asks for the job's other matches. The bar and the marks stand as long as the aim does: whatever he opens himself, or new text, does `setAim(null)`.
- **The aim** (`aimAt` in `Body`, `step` in `Pane`): the message a search goes to, found by its `data-card` (`<session id>:<card key>`). One page after another loads
  until it is drawn, nothing else meanwhile; its words are marked with `CSS.highlights` (`cn-found`), else the card (`data-found`). Wheel, touch, a scroll key or
  sending ends it without an answer; `onAimed` says false (no longer drawn) or null (a live window dropped the pages twice).
- **Clear** (`useClear`, `ClearTable`) lists every tab at rest first, ticked when it may close. `_stays` in `api.py` names what keeps one: text in its
  box (the terminal's, or a page's own on any of his devices), a message that did not arrive (both from one list on disk, `live.written`: each page tells what it holds, and a refused message is noted as `m:<id>` until a page has its words back, `back`, or a later one sent from a page landed; none for refused answers to a report, whose picks are free again. Not dropped for a later message in the conversation: the Hub's own prompts look like his there), one on its way (`live.undelivered`), a running command or helper, steps left on its checklist, a wake-up it set (noted by `tab-done.py` when it is set and taken away only by Claude Code's own list at a turn's end, which a stopped turn does not have; never read from the conversation), other panes, answers that may not have arrived, or a look
  that failed ("could not check"). The close route runs the same looks again with `clear: true`, so a tab that changed since stays and says why.
- **A finished tab closes by itself while memory is short** (his pick 2026-12-23: "as long as we have the tab history, close them"; `make_room` and `_keeps` in `api.py`). Once a minute, one tab, the
  one finished longest: **finished** for over 30 min, never only idle, the program up for 10 min, not in focus, on no open page, nothing in `_stays`, nothing unsent on any page (`live.written`), and
  `past.kept` says Past can list it. Focus and rest are read again last, under `pane_lock`, and it closes through `_close`, the Close button's own code. The Hub's conductor types into tabs without that lock, so its own note (`_prompted`: `items` in `data/conductor.db`) is the very last look. Any look that fails keeps the tab.
- **The page tells what stands in its boxes** (`unsent`, `tellUnsent`, `retell` in `console-stream.jsx`; words, files and messages not handed over yet, from then on the program follows a message; a post that failed is asked again at the next state; a list that cannot be read counts for every tab until a day after the file was last written, `ANY`; Clear reads the list once more right before it closes a tab): when a box fills or empties, all of them on a reconnect, and nothing is left of a page that is closed or loaded anew (`pagehide`). Text on a page that went away without saying so counts for a day.
- **Address:** the open tab is `#pane=<id>`, a closed conversation `#past=<session id>`, so a pin saved from the page opens the page; an old `?pane=` link still works.
- **His picks**, each bound to its Workbench set: conversation (`console-conversation`), tab list (`console-tab-list`: waiting is a
  large amber block with what it wants, working two lines, the rest one; status an 8px pip and its word, never a chip), live
  lines (`console-live-parts`), model and effort (`console-model-picker`), limits (`console-status-line`).
- **A short window** (`SHORT`, 901px wide and up, at most 850 tall: his MacBook tab is 1470x719; his pick `console-mac-room`, "Thin bars and a one-line message box", with "collapse the running
  work"): the title shares one line with its details, the box is one line (`is-thin`) until he clicks into it, and `live` is a count (`.cn-runs`) that unfolds (`is-lines`). Only classes: every other window draws them the same.
  Words, a file, a refusal or an `Inbox` row keep the box open. It closes on the click, never the press: the thread moves and the press would miss. The Hub's own bars belong to `hub-mac-bars`.
- **Control bar:** Yes, Continue, Catch up, Handoff and Clear are ordinary sends. Model and effort go through `switch`:
  `/model` on a tab with a conversation opens a terminal dialog, so the route presses enter only when the foot of the pane is that
  dialog with its cursor on Yes for that model. A switch also rewrites his saved default for new sessions, as in the terminal.
- **The thread's end:** a ResizeObserver in `Pane` follows what loads late (the pinned pages, a font) while he is at the end;
  his own click in the thread stops it, or a step run he opens is thrown off the screen.
- **Answers no tab confirmed** (`unsure`) never read "Answers sent": the card says to look at the tab.
- **Limits, context, folder** (`Dials`, `Context`, `Folder`) take props only. The dials sit under the checklist, on the phone in the
  top bar (`#cnLimits`).
- On the phone `.cn-list` stays `overflow: clip`: with `hidden` the message box leaves 150px empty under it.

## Never

- No headless Claude runs and no `anthropic` SDK here; every tab stays an ordinary interactive one. No raw terminal mirror.
- No AskUserQuestion popups on the page, no tabs of the other computer, no access off Tailscale.
- No terminal controls past the control bar (his 2026-12-22 ask); no editing past messages.
- No thinking blocks drawn, no database.
- A `<pane>` or session never comes from the request alone: `_here` looks it up among the live tabs.
- Tests never touch his real tabs: herdr is a stand-in. Live sends, prompts, Stop and Close run only against scratch tabs.
- `/console/` stays in `static/js/sw.js`'s never-cache list (live state).
- Spacing only from the scale; no em-dashes in text, comments or identifiers.
- Tests run one file at a time (`timeout 600 python3 -m pytest -q tests/<file>`).
