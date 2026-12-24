# Design

## Overview

The Hub renders through a token system layered as `[data-theme][data-surface]`. **Theme** picks the identity (`liquid`, the only one the Hub can show; `cobalt.css` stays on disk for `trips/frontend/lostlands-open.html`); **surface** picks `dark` or `light`. **All Hub UI work is designed in liquid** (his call, 2026-10-17): designs, Workbench previews and new styling target Liquid Glass. **Every UI change is verified under liquid in light and dark** (screenshot and read both) before it counts as done; liquid fixes go in the module's CSS under `[data-theme="liquid"]`, since `themes/liquid.css` is frozen to module-specific tweaks; a Hub-wide token fix (contrast, a token value every page reads) goes in its one definition there (2026-12-02: light `--fg-dim` #636366 -> #545458, 4.2:1 -> 4.9:1+ on the light glass cards; 2026-12-22: dark `--fg-dim` #aeaeb2 -> #bababf, 4.2:1 where the wallpaper glow sits behind a dark card, now over 4.5:1). Every module links the shared chrome and reads tokens — it never hardcodes color, spacing, or radius. New modules mirror an existing frontend's `<head>` (chrome.css, base.css, then the theme CSS files) and style exclusively through `var(--*)`. **A module that renders a Leaflet map also links `static/css/map.css`, after the theme files** — it carries the whole Leaflet chrome (zoom bar, tooltip, tile treatment in both surfaces) and is the reason no module writes a `.leaflet-*` rule of its own. Marks that belong to one map (pins, route strokes, zoom-dependent variants) stay in that module's stylesheet and outrank it on specificity.

## Color (tokens, not literals)

Consume these; do not redefine them. Values below are the `vesper` theme for reference.

| Token | Role | vesper·dark | vesper·light |
|---|---|---|---|
| `--bg` | page ground | `#1a1f3a` | `#fdf3df` |
| `--bg-elev` / `--bg-elev-2` | raised panels, cards | `#232846` / `#2a3052` | `#f6e8c6` / `#f0dba8` |
| `--bg-hover` | hover fill | `#2a3052` | `#f6e8c6` |
| `--fg` … `--fg-ghost` | text ramp (full → ghost) | `#f4dcb0` → 0.24α | `#231848` → 0.22α |
| `--line` / `--line-soft` / `--line-strong` | borders | tinted α | tinted α |
| `--accent` / `--accent-dim` / `--accent-faint` | primary action, selection, links | `#a4b3d8` | `#3a4878` |
| `--warn` / `--alert` / `--good` | semantic state (separate from accent) | `#e8cc88` / `#e07878` / `#a8c488` | `#a87818` / `#a83838` / `#5a7825` |
| `--warn-ink` | warn as text (`--warn` is a fill and fails 4.5:1 as text on light glass); `tests/test_warn_ink.py` fails on `color: var(--warn)` | warn 70% white | warn 58% black |
| `--good-ink` | green as text (`--good` is a fill, 2.2:1 as text on light glass); `tests/test_warn_ink.py` fails on `color: var(--good)` | good | good 58% black |
| `--violet-label` | category / label hue | `#b094d4` | `#5a3878` |

Register is **product → Restrained**: accent for actions/selection/state only, never decoration. Semantic (`--warn/--alert/--good`) is separate from the accent and does not count as it. Body text must clear 4.5:1 on all four theme×surface combos.

## Typography

Family comes from the theme (`--font`, `--font-display`, `--font-body`) — vesper ships Cormorant Garamond / Fraunces (serif); other themes differ, so never hardcode a face.

**Size: six tiers, Apple text styles (picked 2026-10-17, Workbench set `hub-type-scale`).** Every font size is one of these tokens, defined in `static/css/base.css` (repeated in `forge/frontend/static/forge-base.css`, since forge pages do not load base.css). Pick the tier by the role the text plays, not by how it looks next to its neighbour:

| Token | px | Role |
|---|---|---|
| `--fs-caption` | 11 | eyebrows, uppercase labels, timestamps, legal-small |
| `--fs-footnote` | 13 | secondary lines, metadata, table cells in dense views |
| `--fs-subhead` | 15 | controls, list rows, compact UI text |
| `--fs-body` | 17 | reading copy |
| `--fs-headline` | 17 semibold | card headings, row titles |
| `--fs-title` | 22 | section headings, detail-view names, a card's lead figure |
| `--fs-large-title` | 34 | page heroes, big numbers |

**Card heading tier: `--fs-headline`, weight 600, `--fg` (named 2026-12-07, fix plan A10).** The name a card carries at its top is never footnote and never `--fg-dim`, so it never reads smaller than the rows it heads. Footnote dim is for in-card labels only: a figure's label, a table header, the right-hand readout beside a heading. Gaming and Clash get it from `.gx-hd > .k:first-child`, Work from `.wx-row > .wx-k:first-child`, Finances from its liquid card-heading list.

`tests/test_type_tiers.py` fails on any px/rem/em font size outside `trips/frontend/hallmark/`, `lostlands-open.html`, vendor and test fixtures (bespoke brochure type). The 2026-10-17 rollout snapped every old size to the nearest tier (ties up), so body copy mostly landed on subhead. The role pass (2026-10-17, Workbench `hub-role-pass-check`) moved paragraph copy to `--fs-body` (blueprint intro and card purposes, vault-map panel purpose, food summaries, batch method steps, `.hub-block-text`, liquid checklist descriptions) and news card titles to `--fs-headline`; dialog messages, empty-state hints and list rows stay at subhead by role. Tabular numerals for any aligned digits via `--feat-tnum`. Prose caps at 65–75ch; dense tables may run wider.

## Spacing & Radius

Spacing scale: `--s-0-5:2 --s-1:4 --s-1-5:6 --s-2:8 --s-2-5:10 --s-3:12 --s-4:16 --s-5:20 --s-6:24 --s-7:32` (the half steps added 2026-11-26 as the best fit to the tight values finance and the rest of the Hub actually used). Every gap, padding and margin uses one; `hub/tests/test_spacing_scale.py` fails on a hand-typed 2-32px value (0, 1px hairlines, negatives and calc() arithmetic are exempt). Radii: `--r:2` (controls), `--r-card:4` (panels), `--r-pill:999` (chips). Lay groups out with flex/grid + `gap`, not per-element margins.

Radius steps (2026-12-01): `--r-1:4 --r-2:8 --r-3:12 --r-4:16 --r-5:24 --r-6:30` in `base.css`, fixed px, not themed (a theme's own `--r`, `--r-card`, `--r-pill` still apply). Write `var(--r-3, 12px)`; the fallback keeps pages that skip base.css the same size. A box nested in a rounded corner takes the parent's step minus its inset (`calc(var(--r-5) - var(--s-2))`) so the two curves share a centre. `hub/tests/test_radius_scale.py` fails on a bare 2-30px radius (values over 30px, `%` and `1px` are exempt). Pills stay `999px`.

## Components

Standard affordances, consistent vocabulary screen to screen. Cards only where they're the right affordance — never nested.

**Card fill [BINDING] (2026-11-10, from the Game Hub slab):** under liquid every card paints `background:var(--lq-card)` with `box-shadow:var(--lq-slab-shade)`. `--lq-card` is translucent fill under a 150deg wash from `--lg-hue-1` into `--lq-card-h2`. Every page is the standard Apple blue (per-module hues dropped 2026-11-10; brand apps forge, armory and barback keep their own), so all three wallpaper hues are one blue and the second colour comes from `--lq-card-h2`: indigo `94 92 230` on both surfaces (Workbench picks `hub-card-light` and `hub-card-dark`, 2026-11-11). Dark keeps the `/gaming` `.gx-slab` strength (washes `.20` / `.26` to 70%, over `rgb(28 28 30 / .72)`); light is washes `.18` / `.22` to 75% over white `.72`. /gaming follows the Hub's light/dark with its slabs taking the light fill in game hues. Hover on a clickable card uses `--lq-card-hi`. Defined in `themes/liquid.css` section 16, which lists every card class; a new card class joins that list (or uses the token in its own rule), never a solid `--bg-elev`. Page panes, list columns and headers take it too. A card nested in a card is cleared (`background:none`) so the wash never stacks; inner tiles stay solid. Blueprint layer: `tinted`. Chips (`--r-pill`) for categories/state. Every interactive element carries default/hover/focus states through the tokens. Status band height is `--status-h`.

### Finances look

Six static parts from Finances Earnings and Spending (2026-11-25), in `components.css` under `/* Finances look parts */`, each with a card on `/blueprints`:

- `hub-band`: a period or a group the reader opens (a month, a person, a day), rows inside. A row that carries action buttons puts its caret and title in a native `hub-band-toggle` button, with the actions as siblings.
- `hub-rank`: a sorted list where each row carries a bar or an amount.
- `hub-heat`: one value per day or week as a strip of cells.
- `hub-share`: parts of a whole as one segmented bar, coloured from `--series-1` to `--series-5` (defined once in `components.css` for both surfaces; a page maps them to its own series).
- `hub-stepper`: moving a period back and forward, with an "all" toggle.
- `hub-delta`: a change against a baseline, neutral or `is-good` / `is-alert`.

Motion stays page-side, with one exception: the band caret turns with `transform 200ms var(--ease)`, the value Earnings already used, so it plays the same both ways. Body entrances stay on the page.

### Home

The today hero (`static/js/today-hero.jsx`, `static/css/home/hero.css`; picked on Workbench 2026-12-09 as "Split screen") and the modules under it ("Inset grouped lists"):

- **The hero fits the first screen exactly.** Its bottom sits 16px above the status strip at every desktop size; `fitHero` steps density (`data-hx-d` 0 to 5) and, when the single right column still overflows at d5, splits it into two columns (`data-hx-split`). Nothing inside it scrolls, clamps or hides a row. `tests/test_home_hero.py::test_fit` checks nine sizes in two states.
- **Left: the day grid alone** (head, week strip, hour grid with events as blocks by duration and a now line). **Right, in reading order:** now, conditions, hours, week, next event with its transit rows, prep, to do.
- **No sky and no background image** on the hero; no backdrop-filter inside the scroll region. Hero text uses `--hm-accent-ink`, `--hm-alert-ink` or `--fg-dim` for AA contrast.
- **Every checkbox, bullet or dot sits on its text's first line**: the row aligns to start and the marker takes `margin-top: calc((var(--row-line) - size) / 2)` (`--row-line` is `1lh`, registered in `day.css`).
- **Phone (640px and under):** the hero is pager page 1, in `PhoneStack` order (head, day grid, next event, hours and week, prep, to do), scrolling inside its page.
- **Modules:** heads on the page ground, rows in one glass group per module, three columns at 1200px and up, two at 900 to 1199px, pager pages on phone. The planner opens collapsed to critical and due in 7 days, with `show all <n>`.

## Always the same

Universal chrome looks and behaves identically on every page, in every theme, at every width. A page never codes it, styles it, or opts out of it: the behavior lives in one shared file, and a page only ships its own extras.

The top bar is ONE React component, `static/js/topbar.jsx` (2026-10-12; before that a React copy in `chrome.jsx` and a DOM-building copy in `theme-switch.js` drifted apart). React pages (home, purchases, work) render `<Topbar crumb="work" />`. Every other page ships `<header class="topbar">` holding only its extras, loads react + react-dom (deferred) and `/jsx/static/js/topbar.jsx` after `theme-switch.js`, and topbar.jsx draws the bar into it. Each extra carries `data-slot`: `crumb` (the page title, a pill, a section line), `lead` (between brand and crumb: the phone section toggle), `left` (after the crumb block: jobs' view modes), `right` (ahead of the controls; untagged lands here). Extras are moved, not copied, so ids and listeners a page script bound stay live.

| Element | What the page ships | Where it is built (the only place to change it) |
|---|---|---|
| Top bar (`.topbar`, `.topbar-l`, `.topbar-r`) | `<header class="topbar">` with its `data-slot` extras | `static/js/topbar.jsx`; CSS injected by `static/js/theme-switch.js`, liquid sticky + island in `static/css/themes/liquid.css` section 11 |
| Island on scroll (`.topbar[data-scrolled]`) | nothing | `watchScroll()` in `static/js/theme-switch.js` |
| Brand wordmark + slogan | nothing | `TopbarInner` in `topbar.jsx` (slogan from `HubTheme.slogan()`) |
| Back button | nothing | `BackButton` in `topbar.jsx` (behavior `window.HubBack`) |
| Light/dark toggle, theme picker, sign-out, modules launcher | nothing | `topbar.jsx`; surface persisted by `HubTheme.surface`; module list and the sign-out flag from `/hub-modules.js` (`hub_modules.py`, `DASHBOARD_EXPOSED`) |
| Phone view (gear → view: desktop / phone, desktop pointers only) | nothing | `phoneView()` in `topbar.jsx`: the page laid out at 390x844 in a same-origin iframe under the bar, scaled as a whole to the window height so the phone's shape holds (`fit()`, refit on resize), with an iPhone's 47px notch and 34px home-bar insets set on the frame (`--safe-t`/`--safe-b`, theme-switch.js) and its island and home bar drawn over it, on a frosted-glass backdrop over the page (liquid solid: the theme's colour wall; a11y modes: plain background), kept on across pages in `localStorage` `hub.phoneview`; the frame's own bars (native and liquid's `#sb-layer`) are hidden and `phoneScrollbar()` draws one just outside its right edge, following the last-scrolled pane |
| Phone dock (`.topbar-r` under 900px) | nothing | `injectUniversalCss()` in `theme-switch.js` |
| Scroll bars at 640px and under | nothing | none is drawn, the Hub's own or the browser's: `static/js/liquid-scrollbar.js` draws no rail at `(max-width: 640px)` and `static/css/base.css` hides the browser's there with `!important`. Phone view's bar beside its frame is drawn in the desktop window and stays. Checked by the `scrollbar:` line of `bin/hub-viewport-audit.py` |

**The one exception is Forge** (`/forge`, four pages): a project, not part of the Hub, reached from artifacts links, with its own bar and theme system. It stays out until a Hub "side tools" module exists.

**Named page-side bar rules (fix plan A12, 2026-12-07).** Every other page rule on a chrome class was deleted; these three stay, each for a reason the shared file cannot cover yet:

| Page | Rule | Why it stays |
|---|---|---|
| J&Co bar back (`jc/frontend/barback.html`) | modules launcher pinned 44x44 | its bar is a plain block, so the launcher's stretched square has no definite height and drew 20px wide; goes when the shared launcher sizes off a definite height |
| Trips sign-in gate (`trips/frontend/gate.html`) | `#gate-root .topbar` fixed | the gate card centres on the viewport; a sticky bar in flow pushed it down |
| Blueprints (`blueprints.css`, `.el-preview .topbar-r`) | dock static inside previews | styles a specimen of the bar inside a preview frame, never the live bar |

A page's own slot extras (J&Co's `.sync` pill, the trips account page's "back to the board" chip) are the page's, and the page styles them.

Rules:

- **No layout exemptions.** A rule that turns universal chrome off for one page type (3-pane, a reader, a map page) is the bug, not a feature. The 3-pane exemption keyed on the class existing anywhere in the DOM, so `/blueprints` (which renders 3-pane specimens) and phone `/news`, `/workbench` lost the sticky bar (2026-10-12).
- **Never restyle a universal element in module CSS.** Need it to differ? Change the shared file, for every page.
- **Guarded by the registry, not a hand list.** `tests/test_liquid_topbar_scroll.py` reads every module from `hub_modules.py`, so registering a module puts it under the check: the bar exists, is sticky, turns into the island when the page or a big pane scrolls, and comes back flush at the top; and every page has exactly one bar with back (not on home), brand, crumb, toggle, theme picker and modules, with no page script throwing.
- **Adding a new universal element:** build it in `topbar.jsx` (bar parts) or `theme-switch.js` (behavior, injected CSS), add its row here, and extend the registry-driven test.

## Motion

Timing and touch rules live in the vault node `wiki/patterns/apple-liquid-glass-pattern.md`, sections "Motion: expand and collapse mirror each other" and "Touch and motion": hover and press feedback is quick (about 100–250ms) and answers the press, not the release; anything that opens or closes plays the same motion both ways, a slower mirrored ease with no overshoot on anything that sizes a neighbour (the mail pane runs 620–680ms). Conveys state (hover, selection, reveal), never decorates. No page-load choreography — the Hub loads into a task. One exception: a page's one hero may play one entrance on its first draw (never on a repaint or a re-shown tab), off under reduced motion (his 2026-11-23 Earnings hero round, "more animations"). Frequency sets the amount: the more often someone does an action, the less it animates, and a daily click gets no flourish. Anything that answers an action responds within 400 ms. Every transition has a `prefers-reduced-motion: reduce` fallback.

## Absolute bans (inherited)

No side-stripe accent borders, gradient text, default glassmorphism, hero-metric templates, identical card grids, or per-section eyebrow/numbered scaffolding. These are the AI-slop tells the Hub explicitly avoids.
