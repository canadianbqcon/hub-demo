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
  - Page: `GET stream?pane=`, `GET tab/<pane>/before?session_id=&back=`, `POST tab/<pane>/send|report|switch|stop|close`,
    `POST tabs/new`, `POST permission/<id>/answer`.
  - Feed: `POST events`, `GET commands` (add-on), `POST permission`, `GET permission/<id>` (hook), `GET hello`, `POST refresh` (Hub).
- **`live.py`:** the state. Four threads (main loop, process reader, herdr listener, checklist reader) read outside the lock
  and apply inside it. `state(pane)` is what a page shows, `diff` what changed, `apply` the page's half, kept for the tests.
  Status words: **working**, **waiting on you** (a prompt, a permission request, or a report with open questions),
  **finished** (a full report asking nothing), **idle**.
- **`hsock.py`:** herdr over its socket, and Claude Code's own record of a process (`~/.claude/sessions/<pid>.json`).
- **`procs.py`:** process state and running commands: `/proc` on Linux, `ps` and `lsof` on the Mac. A failed reading is None,
  "not known", never "gone".
- **`permissions.py`:** requests from `~/.claude-dotfiles/hooks/console-permission.py`. A Yes in the terminal leaves that hook
  running, so `told()` clears the card from Claude Code's record. `spelled` makes all text on the card: a character a
  browser hides or that turns the order round is written as its code, so the card shows everything Allow runs.
- **`before.py`:** the conversation a tab was handed from, shown above its own messages. "Nothing yet" and "not found" are
  never kept: the route says `early`, and the page asks again with his next message.
- **`transcript.py`:** marks a command of his that only sets the tab up (`setup`: `/model`, `/effort` and the like); it answers no report
  and begins no conversation, and everything reads that mark. A conversation file into cards: `first` (newest 200, at most 2 MB, backwards), `since` (byte cursor
  plus inode), `settings` (model and effort it says).
- **`report.py`:** port of the report-decisions mod's `parse.ts`; a change there is carried over here with its test case. One walk
  (`_walk`) makes the items and the page's other parts, so every line of a report is drawn; what no item owns is `loose`.
  `_code` marks the lines inside code blocks before anything is read as a label, bullet or answer (parse.ts has no such pass);
  `BOLD` drops only paired bold, never the `**` of a path or a sum (`plain` in the page is the same rule).
- **`checklist.py`:** the `.pending/*.md` whose `**Owner PID:**` is the tab's pid.
- **`usage.py`:** context and the plan's two limits, read from the files his terminal status line saves, never a call of ours.
  A limit whose window is over reads "no reading yet".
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
  message goes back there when its turn is stopped before Claude's first words. Send presses Enter on them, Edit moves them into the
  page's box (`POST api/tab/<pane>/box`). `live.py` reads the box of a tab at rest twice before it says so; a message whose outcome is
  `boxed` leaves the thread. A message the add-on took that left no entry and no box text is `refused` by `_lost`, so its words come back.
- **`LiveLines`** (over the message box) draws `live` in the program's order, one line open at a time, eight seen and five on the phone.
  A running command shows its output there only, never in the thread. `keep` holds the thread at its end when a line opens.
- **Address:** the open tab is `#pane=<id>`, so a pin saved from the page opens the page; an old `?pane=` link still works.
- **His picks**, each bound to its Workbench set: conversation (`console-conversation`), tab list (`console-tab-list`: waiting is a
  large amber block with what it wants, working two lines, the rest one; status an 8px pip and its word, never a chip), live
  lines (`console-live-parts`), model and effort (`console-model-picker`), limits (`console-status-line`).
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
- No terminal controls past the control bar (his 2026-12-22 ask); no search across conversations, no editing past messages.
- No thinking blocks drawn, no database.
- A `<pane>` or session never comes from the request alone: `_here` looks it up among the live tabs.
- Tests never touch his real tabs: herdr is a stand-in. Live sends, prompts, Stop and Close run only against scratch tabs.
- `/console/` stays in `static/js/sw.js`'s never-cache list (live state).
- Spacing only from the scale; no em-dashes in text, comments or identifiers.
- Tests run one file at a time (`timeout 600 python3 -m pytest -q tests/<file>`).
