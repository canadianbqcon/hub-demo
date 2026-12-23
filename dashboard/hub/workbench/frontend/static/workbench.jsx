/* workbench page body (React): one list of builds, each an ordered stage track (spec, option sets, plan),
   on the entry-3-pane origin. Ported from workbench.js; this file holds the page logic that ties the other
   two together (data load, selection, URL, history toggle, stage open) and the mount.
   The origin carries no JS, so every state class is toggled here or by the components: .active and
   aria-selected on rows, is-detail on the shell (phone) which stays in the template and is touched by class.
   API contract: /workbench/api/docs?kind=, /doc?path=, /decide, /history, /options, /option?set=, /option/delete.
   URL is the single history owner: ?build=<slug>&step=<key>, or ?walk=<marks session>
   (the /marks walk-through, read and answered through /marks/api/walk and /walk/decide).
   See docs/specs/2026-10-06-workbench-build-chain-design.md. Files: workbench-docs.jsx, workbench-decide.jsx. */
(() => {
  const UI = window.WorkbenchUI;
  const { useEffect } = React;
  const { S, API, setStatus } = UI;
  const $ = (id) => document.getElementById(id);

  const rerender = () => UI.rerender();
  const isPhone = () => window.matchMedia("(max-width: 900px)").matches;
  const shellEl = () => document.querySelector(".hub-e3p");
  const refs = { headWrap: null };

  // ── redraw helpers ───────────────────────────────────────────────────────

  function isAt(at) { return !!S.cur && S.cur.slug === at.slug && S.cur.key === at.key; }

  // reopen the same stage from disk, after the lists reload: a refusal can mean the server's
  // answer on them moved (which spec rides on a plan, api.riding_spec), and a stale copy would loop
  function reopen(at, msg) {
    setStatus(msg);
    loadAll(true).then(() => {
      // the reload may no longer list the build (its set archived): say so instead of throwing (run 9, finding 79)
      let note = msg;
      if (isAt(at) && !S.hist) {
        if (UI.buildOf(at.slug)) renderStage(UI.buildOf(at.slug), at.key);
        else { selectBuild(at.slug, null, false); note += ` · not found: ${at.slug}`; }
      }
      // keep loadAll's "failed to load" beside the refusal: the lock he sees may be stale (run 7, finding 68)
      setStatus(S.failed.length ? `${note} · failed to load ${S.failed.join(", ")}` : note);
    });
  }

  // after a recorded decision: reload docs and ledger (a plan may have been written since
  // this page loaded), redraw the list and the open stage
  function refresh(at, msg) {
    setStatus(msg);
    loadAll().then(() => {
      setStatus(msg);
      // whichever stage of the decided build is open now: its lock may have moved. Same steps
      // redraw from memory (the click already drew the result); new steps reload the stage
      const b = S.cur && S.cur.slug === at.slug && !S.hist && UI.buildOf(at.slug);
      const c = S.cards;
      if (b && c && c.kind === "stage" && c.build.slug === b.slug && stepsSig(c.build) !== stepsSig(b)) renderStage(b, S.cur.key);
      else redraw();
    });
  }

  function stageSig(cur, lock, step) {
    const row = UI.latestRow(step.kind, step.path);
    return JSON.stringify([cur?.sub, lock.locked, row?.verdict, row?.choice]);
  }

  /* Redraw the open stage from what is in memory, no fetch: a provisional ledger row just went
     in or came out. The cards keep their gen, so they take the new lock and verdict in place: rebuilding them
     emptied his note boxes, jumped to option A and reloaded the previews (2026-12-22). */
  function redraw() {
    renderRail();
    const c = S.cards;
    if (c?.kind !== "stage" || S.hist) return;
    const b = UI.buildOf(c.build.slug) || c.build;
    const cur = paintTrack(b, c.at.key).filter((x) => x.key === c.at.key)[0] || c.cur;
    UI.lockFor(b, c.step).then((lock) => {
      if (S.cards !== c) return;
      const sig = stageSig(cur, lock, c.step);
      if (sig === c.sig) { rerender(); return; }
      S.cards = Object.assign({}, c, { build: b, cur: cur, lock: lock, sig: sig });
      rerender();
    });
  }

  /* A tab left open across a build gains docs it never loaded (the plan lands after the
     spec sign-off). Coming back to the tab reloads, and reopens the build at its default
     stage when its steps changed; otherwise the open card (and any typed comment) is kept. */
  function stepsSig(b) { return b ? b.steps.map((s) => s.path).join("|") : ""; }
  /* Also the list's live refresh (mark 053022 #2): every 15 s while the tab is visible, on window
     focus and on a hub:notify event, the same cadence as the bell. */
  const openStep = () => (UI.buildOf(S.cur?.slug)?.steps || []).find((x) => x.key === S.cur.key);
  const ivOf = (slug) => { const b = UI.buildOf(slug); return b?.steps.find((s) => s.kind === "interview"); };
  // the live answer only (null when there is none), asked again if one of his presses lands meanwhile
  const readNow = (url) => new Promise((ok) => { hubRead(url, (d, { kept, failed }) => { if (failed) ok(null); else if (!kept) ok(d); }); });
  /* Reread the open interview and patch its cards in place (same gen, so each card keeps its own
     unsent words). A failed or malformed read patches d to null; the card then names the error. */
  function reloadInterview(at) {
    const url = UI.interviewUrl(at.slug);
    return readNow(url).then((d) => {
      if (d) S.docs[url] = d;
      const c = S.cards;
      if (c && c.kind === "stage" && c.step.kind === "interview" && isAt(at) && !S.hist) { S.cards = Object.assign({}, c, { d: d }); rerender(); }
    });
  }
  /* His answer to one topic, drawn now: change(topic) in the open interview, or in the one he has since left
     (an answer refused after he left is still taken back there), and the list's counts with it. */
  function patchTopic(build, key, change) {
    const c = S.cards, url = UI.interviewUrl(build);
    const shown = c?.kind === "stage" && c.step.kind === "interview" && c.d?.build === build;
    const was = shown ? c.d : S.docs[url];
    if (!was) return;
    const topics = was.topics.map((t) => (t.key === key ? change(t) : t));
    const open = topics.filter((t) => t.state === "open").length;
    const points = topics.reduce((n, t) => n + (t.points || []).filter((p) => p.state === "open").length, 0);
    S.docs[url] = Object.assign({}, was, { topics: topics, open: open, points_open: points });
    if (shown) S.cards = Object.assign({}, c, { d: S.docs[url] });
    S.interviews = S.interviews.map((iv) => (iv.slug === build ? Object.assign({}, iv, { open: open, points_open: points }) : iv));
    UI.groupBuilds();
    if (S.track?.slug === build) paintTrack(UI.buildOf(build), S.track.key);
    rerender();
  }
  function onVisible() {
    if (document.hidden || !S.loaded) return;
    if (S.busy) { S.missed = true; return; }   // the last own write's end runs it (workbench-docs.jsx idle)
    const was = openNow();
    loadAll(true).then(() => { catchUp(was); });
  }
  /* What is open, before the lists are read again, and the open build brought in line with them after. */
  function openNow() {
    const iv = S.cur && ivOf(S.cur.slug);
    return { steps: S.cur && stepsSig(UI.buildOf(S.cur.slug)), iv: iv && { path: iv.path, sha256: iv.sha256, open: iv.open, points_open: iv.points_open } };
  }
  function catchUp(was) {
    refreshWalk();
    if (!S.cur || S.hist) return;
    if (stepsSig(UI.buildOf(S.cur.slug)) !== was.steps) selectBuild(S.cur.slug, null, false);
    else {
      // the track's subs ("N left") come from the list just reloaded, not from the open cards
      if (S.track && S.track.slug === S.cur.slug) paintTrack(UI.buildOf(S.cur.slug), S.track.key);
      // redraw, not just the rail: the open stage's order lock is read once when it opens, so a set left
      // open while an earlier set waited stayed grey after that pick landed (2026-12-09, home-modules after
      // the hero pick: "why can't I press any of the buttons").
      redraw();
      if (S.cur.key === "interview" && UI.interviewChanged(was.iv, ivOf(S.cur.slug))) reloadInterview(S.cur);
    }
  }

  // ── history toggle and context rail ──────────────────────────────────────

  // global history: every ledger row newest first, each expandable to its snapshot
  function renderHistory() {
    S.cards = { kind: "history", rows: UI.newestFirst(S.history) };
    S.empty.shown = false;
  }

  /* quiet = the caller is about to draw a build, so only the chrome flips */
  function setHist(on, quiet) {
    S.hist = on;
    if (on) {
      S.gen++;
      if (isPhone()) shellEl().classList.add("is-detail");
      renderHistory();
    } else if (!quiet) {
      if (S.cur) selectBuild(S.cur.slug, S.cur.key, null); else fromUrl();
    }
    rerender();
  }

  // this build's decision log: ledger rows naming the build, one of its steps' slugs or paths
  function renderRail() {
    const b = S.cur && UI.buildOf(S.cur.slug);
    if (!b) { S.rail = null; rerender(); return; }
    const slugs = {}, paths = {};
    slugs[b.slug] = 1;
    b.steps.forEach((s) => { slugs[s.slug] = 1; paths[s.path] = 1; });
    S.rail = { kind: "log", rows: UI.newestFirst(S.history.filter((r) => slugs[r.build_slug] || paths[r.doc_path])) };
    rerender();
  }

  // ── stage track and open stage ───────────────────────────────────────────

  function paintTrack(b, key) {
    const stages = UI.stagesOf(b);
    S.track = { stages: stages, key: key, slug: b.slug };
    return stages;
  }

  /* Open one stage of a build: from this browser's last copy, then again if the live answer differs.
     A slower read for a stage the user has since left draws nothing: S.gen moved before it drew, or
     the cards on screen are no longer this opening's (their at is this very object). */
  function renderStage(b, key) {
    const gen = ++S.gen, at = { slug: b.slug, key: key };
    const live = () => (S.cards ? S.cards.at === at && !S.hist : gen === S.gen);
    let drawn = null;
    // the ledger loadAll keeps fresh (every 15 s and after each decision) stands in for a 730 KB refetch per open
    S.memo = S.ledgerOk ? { "#ledger": Promise.resolve() } : {};
    S.cards = null;
    const st = paintTrack(b, key).filter((x) => x.key === key)[0];
    rerender();
    if (!st) return;
    // only the open step: fetching every step made a spec wait on its build's option set (up to 1.2 s, 2026-11-23)
    UI.readStep(st.step, (d) => {
      const text = JSON.stringify(d);
      if (!live() || text === drawn) return;
      drawn = text;
      const cur = paintTrack(b, key).filter((x) => x.key === key)[0];
      UI.lockFor(b, st.step).then((lock) => {
        if (!live() || text !== drawn) return;
        // an interview keeps its gen on the second drawing: a remount would drop unsent words
        const g = !S.cards ? gen : st.step.kind === "interview" ? S.cards.gen : ++S.gen;
        S.cards = { kind: "stage", gen: g, build: b, step: st.step, cur: cur, at: at, d: d, lock: lock, sig: stageSig(cur, lock, st.step) };
        rerender();
      });
    });
  }

  // ── data load ────────────────────────────────────────────────────────────

  /* The lists, side by side. The first load draws this browser's last copies as soon as it has them all, then
     brings the open build in line once every live answer is in; later loads take live answers only. A failed
     one keeps what loaded before (empty on the first load) and is named in the status bar, so a half-loaded
     page says so. */
  /* quiet: the background refresh, which leaves the status bar alone unless a read failed */
  function loadAll(quiet) {
    if (!quiet) setStatus("loading builds…");
    const src = [["specs", `${API}/docs?kind=spec`], ["plans", `${API}/docs?kind=plan`],
      ["interviews", `${API}/interviews`], ["options", `${API}/options`], ["history", `${API}/history`], ["marks", "/marks/api/walk/sessions"], ["checklists", `${API}/checklists`]];
    const first = !S.loaded, got = {}, ended = {};
    let shown = false;
    return new Promise((ready) => {
      src.forEach(([name, url]) => {
        hubRead(url, (d, { kept, failed }) => {
          if (d && (first || !kept)) got[name] = d;
          if (failed || !kept) ended[name] = failed ? "failed" : "live";
          if (Object.keys(ended).length === src.length) {
            const was = shown && openNow();
            take(got, src.map((s) => s[0]).filter((n) => ended[n] === "failed"), quiet);
            if (shown) catchUp(was); else ready();
          } else if (first && !shown && src.every((s) => got[s[0]] || ended[s[0]])) {
            shown = true;
            take(got, [], quiet);
            ready();
          }
        });
      });
    });
  }
  function take(got, missing, quiet) {
    Object.assign(S, got);
    // a failed history read leaves S.history stale: the next stage open fetches it itself (run 6, finding 56)
    S.ledgerOk = !missing.includes("history");
    if (got.history) S.history = got.history.concat(S.pend);
    S.failed = missing;
    S.loaded = true; // the floater's count pill shows no number before this
    UI.groupBuilds();
    rerender();
    loadNames();
    if (missing.length) {
      // a quiet refresh keeps what the bar already says (a refusal shown by reopen) beside its own failure (leg 51)
      const was = quiet ? document.getElementById("statusMsg").textContent.split(" · failed to load")[0] : "";
      const f = `failed to load ${missing.join(", ")}`;
      setStatus(was && !was.startsWith("failed to load") ? `${was} · ${f}` : f);
    } else if (!quiet) setStatus("");
  }

  // asks only for titles it has not been answered on
  function loadNames() {
    const ask = S.builds.map((b) => b.title).filter((t) => !(t in S.names));
    if (!ask.length) return;
    ask.forEach((t) => { S.names[t] = S.names[t] || null; });
    fetch(`${API}/short-titles`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ titles: ask }) })
      .then((r) => (r.ok ? r.json() : {})).catch(() => ({})).then((got) => {
        Object.assign(S.names, got);
        const b = S.cur && UI.buildOf(S.cur.slug);
        if (b) S.head.title = UI.nameOf(b);
        rerender();
      });
  }

  // ── selection ────────────────────────────────────────────────────────────

  // the top inbox row, so the page opens on what the list shows first
  function firstWaiting() { return UI.inboxRows()[0]; }

  /* push: true = new history entry (row click), false = replaceState (arrows, previous/next),
     null = leave the URL alone (popstate, first load). */
  function selectBuild(slug, stepKey, push) {
    const b = UI.buildOf(slug);
    if (!b) {
      clearSelection(); showEmpty(`not found: ${slug}`); setStatus(`not found: ${slug}`);
      if (isPhone()) shellEl().classList.add("is-detail");
      return;
    }
    const stages = UI.stagesOf(b).filter((x) => !x.disabled);
    if (S.hist) setHist(false, true);
    const key = stages.some((x) => x.key === stepKey) ? stepKey : UI.defaultStage(stages);
    const url = `?build=${encodeURIComponent(slug)}&step=${encodeURIComponent(key)}`;
    // wbFromList marks an entry pushed over the list, so the phone back can pop to it
    if (push && url !== location.search) history.pushState({ wbFromList: !new URLSearchParams(location.search).get("build") }, "", url);
    else if (push === false && url !== location.search) history.replaceState(history.state, "", url);
    S.cur = { slug: slug, key: key };
    S.idle = false;
    S.walk = null;
    S.head = { sub: "", title: UI.nameOf(b), tip: b.title };
    renderRail();
    renderStage(b, key);
    S.empty.shown = false;
    if (isPhone() && !shellEl().classList.contains("is-detail")) {
      S.listScroll = window.scrollY;
      shellEl().classList.add("is-detail");
      window.scrollTo(0, 0);
      if (refs.headWrap) refs.headWrap.focus({ preventScroll: true });
    }
    rerender();
  }

  function clearSelection() {
    S.cur = null;
    S.walk = null;
    S.head = { sub: "", title: "", tip: S.head.tip };
    S.gen++;
    S.track = null;
    S.rail = null;
    S.cards = null;
    S.idle = false;
    rerender();
  }

  function showEmpty(text, sub) {
    S.empty = { text: text, sub: sub || "", shown: true };
    rerender();
  }

  // nothing selected (and nothing waiting to auto-open): one general placeholder card fills the main
  // column, with no head plate and no stage names, since what opens depends on the row he picks
  // (mark 224744 #2). The decision log keeps its placeholder slot. selectBuild repaints both.
  function showIdle() {
    clearSelection();
    S.idle = true;
    S.cards = { kind: "idle" };
    S.rail = { kind: "idle" };
    rerender();
  }

  // ── phone bar: back, N of M, previous / next over the list as drawn ───────

  /* A row key (see visibleKeys) to its page: an inbox row opens its build at its step, a marks session
     opens the walk-through, a build row opens the build at its default stage. */
  function selectRow(key, push) {
    const walk = /^mark:(.+):walk$/.exec(key), r = UI.inboxRows().filter((x) => x.key === key)[0];
    S.rowKey = r ? key : null;
    if (walk) {
      const url = `?walk=${encodeURIComponent(walk[1])}`;
      if (S.hist) setHist(false, true);
      if (push && url !== location.search) history.pushState({ wbFromList: !new URLSearchParams(location.search).get("build") }, "", url);
      else if (push !== true && url !== location.search) history.replaceState(history.state, "", url); // BuildList reads ?walk= for the active row
      showWalk(walk[1]);
    } else if (r) selectBuild(r.open.build, r.open.step, push);
    else selectBuild(key.replace(/^build:/, ""), null, push);
  }

  /* A press on a row: the row lights in this frame, its page is drawn in the next. Opening a page takes
     the browser 50 to 1,000 ms, and until then nothing showed that the press was taken (2026-12-22). */
  function pressRow(key, push = true) {
    S.pressed = key;
    UI.redrawList();
    requestAnimationFrame(() => setTimeout(() => {
      if (S.pressed !== key) return;   // he pressed another row since
      S.pressed = null;
      selectRow(key, push);
    }));
  }

  function stepBy(d) {
    const i = S.visible.indexOf(S.active);
    if (i >= 0 && S.visible[i + d] != null) selectRow(S.visible[i + d], false);
  }

  // phone back: leave the detail view, keep the open build, restore the list and its scroll
  function leaveDetail() {
    if (!shellEl().classList.contains("is-detail")) return;
    if (S.hist) setHist(false, true);
    shellEl().classList.remove("is-detail");
    requestAnimationFrame(() => {
      window.scrollTo(0, S.listScroll || 0);
      const row = S.active && $("entries").querySelector(`[data-key="${CSS.escape(S.active)}"]`);
      if (row) { row.focus({ preventScroll: true }); row.scrollIntoView({ block: "nearest" }); }
    });
  }

  function barBack() {
    // only pop when the entry behind this one is the list; a direct ?build= load has none
    if (history.state?.wbFromList) history.back();
    else { history.replaceState(null, "", location.pathname); leaveDetail(); }
  }

  // arrow keys on the list only, so the search box keeps its caret keys. A move selects
  // without a history entry; Enter/Space selects like a click.
  function onListKey(e) {
    const row = e.target.closest?.(".hub-e3p-entry");
    const ids = S.visible;
    if (!row || !ids.length) return;
    const cur = ids.indexOf(row.dataset.key);
    let n;
    if (e.key === "ArrowDown") n = Math.min(cur + 1, ids.length - 1);
    else if (e.key === "ArrowUp") n = Math.max(cur - 1, 0);
    else if (e.key === "Home") n = 0;
    else if (e.key === "End") n = ids.length - 1;
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pressRow(ids[cur]); return; }
    else return;
    e.preventDefault();
    if (n === cur) return;
    pressRow(ids[n], false);
    const next = $("entries").querySelector(`[data-key="${CSS.escape(ids[n])}"]`);
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: "nearest" });
  }

  // ── marks walk-through: ?walk=<session>, one card per fixed mark, his Close / Send back ──

  /* The live refresh for an open walk: the sidebar moved a mark to Waiting while its card still said
     "not fixed yet", drawn before Claude set it (mark 024104 #1). Re-reads the marks in place, keeping
     their order; only a card whose state changed remounts (its key carries walkSig), so a typed answer elsewhere stays. */
  function refreshWalk(got) {
    const c = S.cards;
    if (c?.kind !== "walk") return;
    (got ? Promise.resolve(got) : readNow(`/marks/api/walk?session=${encodeURIComponent(c.session)}`)).then((d) => {
      if (S.cards !== c || !d || d.error) return;
      const by = {};
      d.marks.forEach((m) => { by[m.n] = m; });
      const ms = c.marks.filter((m) => by[m.n]).map((m) => by[m.n]).concat(d.marks.filter((m) => !c.marks.some((o) => o.n === m.n)));
      if (ms.map(walkSig).join("\n") === c.marks.map(walkSig).join("\n")) return;
      S.walk = d; S.cards = { ...c, marks: ms };
      rerender();
      walkStatus(c.session, d.marks);
    });
  }
  function walkStatus(session, marks) {
    const n = marks.filter((m) => m.waits && !S.markHeld[`${session}:${m.n}`]).length;   // server rule: store.waiting_on_him
    setStatus(n ? `${n} marks waiting on you` : "not fixed yet, nothing to check");
  }
  const walkSig = (m) => [m.n, m.status, m.fix_note, m.reply, m.options].join("\u0001");

  function showWalk(session) {
    clearSelection();
    const gen = S.gen;
    S.head = { sub: "Marks walk-through", title: session.slice(0, 10), tip: S.head.tip };
    rerender();
    if (isPhone()) {
      if (!shellEl().classList.contains("is-detail")) S.listScroll = window.scrollY;
      shellEl().classList.add("is-detail");
    }
    const url = `/marks/api/walk?session=${encodeURIComponent(session)}`;
    hubRead(url, (d, { kept, failed }) => {
      if (gen !== S.gen) return;
      if (S.cards?.kind === "walk") { if (!failed) refreshWalk(d); return; }   // drawn from the last copy
      if (!d) {   // refused or no answer: the Hub's own words when it gave some
        fetch(url).then((r) => r.json()).catch(() => ({})).then((e) => { if (gen === S.gen) showEmpty(e.error || "couldn't load the walk-through"); });
        return;
      }
      if (kept && !failed && (d.error || !d.marks.length)) return;
      if (d.error) { showEmpty(d.error); return; }
      if (!d.marks.length) { showEmpty("nothing left to look at", "every mark in this round is closed"); return; }
      S.walk = d; S.walkF = "all";
      // waiting on him first, sorted once at load so a card he just answered does not jump away
      const ms = d.marks.slice().sort((a, b) => UI.WALK_RANK[UI.walkState(a)] - UI.WALK_RANK[UI.walkState(b)] || a.n - b.n);
      S.cards = { kind: "walk", gen: gen, session: session, marks: ms };
      // the head names the page(s) the marks are on; the date moves to the head's bottom strip
      S.head = { sub: "Marks walk-through", title: UI.walkPages(d.marks).join(", "), tip: session };
      rerender();
      walkStatus(session, d.marks);
    });
  }

  function fromUrl() {
    const q = new URLSearchParams(location.search), slug = q.get("build");
    if (q.get("walk")) { showWalk(q.get("walk")); return; }
    if (slug) { selectBuild(slug, q.get("step"), null); return; }
    if (isPhone()) { leaveDetail(); return; }
    const first = firstWaiting();
    if (first) selectRow(first.key, null); else showIdle();
  }

  /* Old links (?tab=spec&doc=, ?tab=plan&doc=, ?tab=options&set=) become ?build=&step= once the
     data is in. Returns true when the query named something and it was handled. */
  function oldLink(q) {
    const tab = q.get("tab"), doc = q.get("doc"), set = q.get("set");
    let hit = null, name = doc || set;
    if (doc && (tab === "spec" || tab === "plan")) {
      const rel = doc.replace(/^\//, "");
      const d = S[`${tab}s`].filter((x) => x.path === doc || x.path.endsWith(`/${rel}`))[0];
      hit = d && S.builds.filter((b) => b.steps.some((s) => s.path === d.path))[0];
      if (hit) selectBuild(hit.slug, tab, false);
      name = doc.split("/").pop();
    } else if (set && tab === "options") {
      hit = S.builds.filter((b) => b.steps.some((s) => s.kind === "design" && s.key === set))[0];
      if (hit) selectBuild(hit.slug, set, false);
    } else return false;
    if (!hit) { clearSelection(); showEmpty(`not found: ${name}`); setStatus(`not found: ${name}`); }
    return true;
  }

  Object.assign(UI, { isAt, reopen, refresh, redraw, reloadInterview, patchTopic, selectBuild, selectRow, pressRow });

  // ── the page ─────────────────────────────────────────────────────────────

  function Cards() {
    const c = S.cards;
    if (!c) return null;
    if (c.kind === "history") return <UI.HistoryView rows={c.rows} />;
    if (c.kind === "idle") return <UI.IdleCards />;
    if (c.kind === "walk") {
      const shown = c.marks.filter(UI.walkShown);
      return shown.length ? shown.map((m) => <UI.WalkCard key={`${c.gen}-${walkSig(m)}`} session={c.session} m={m} />)
        : <p className="wb-walk-none">{`none ${S.walkF === "fixing" ? "fixing" : S.walkF === "closed" ? "closed" : "to check"}`}</p>;
    }
    return <UI.StageCards key={c.gen} stage={c} />;
  }

  // the phone bar; drawn after UI.BuildList, which sets the S.visible it reads
  function PhoneBar() {
    const i = S.visible.indexOf(S.active);
    return (
      <div className="hub-e3p-bar">
        <button type="button" className="hub-e3p-back" id="barBack" onClick={barBack}><span aria-hidden="true">‹</span> all builds</button>
        <span className="hub-e3p-pos" id="barPos">{i < 0 ? "–" : `${i + 1} / ${S.visible.length}`}</span>
        <button type="button" className="hub-e3p-nav" id="barPrev" aria-label="previous build" disabled={i <= 0} onClick={() => { stepBy(-1); }}>‹</button>
        <button type="button" className="hub-e3p-nav" id="barNext" aria-label="next build" disabled={i < 0 || i >= S.visible.length - 1} onClick={() => { stepBy(1); }}>›</button>
      </div>
    );
  }

  function App() {
    UI.useStore();
    const stages = S.track ? S.track.stages : [];
    const done = stages.filter((x) => x.done).length;

    useEffect(() => {
      $("wb-root").setAttribute("data-react-mounted", "workbench");
      document.addEventListener("visibilitychange", onVisible);
      window.addEventListener("focus", onVisible);
      document.addEventListener("hub:notify", onVisible);
      // his theme, saved for headless stills; a failed post is silent (convenience only)
      const ls = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
      // posts only a change: any storage write (topbar's hub.wb.last on every page load) used to rewrite the file (run 7, finding 64)
      let lastTheme = null;
      const postTheme = () => {
        const theme = ls("hub.theme"), surface = ls("hub.surface");
        if (!theme || !surface) return;
        const body = JSON.stringify({ theme, surface, glass: ls("hub.glass") || "frost" });
        if (body === lastTheme) return;
        lastTheme = body;
        // a refusal (409 without the wheel, a 5xx) is sent again on the next event, like a network error (run 20)
        fetch("/workbench/api/viewer-theme", { method: "POST", headers: { "Content-Type": "application/json" }, body })
          .then((r) => { if (!r.ok) lastTheme = null; }, () => { lastTheme = null; });
      };
      const onThemeVis = () => { if (document.visibilityState === "visible") postTheme(); };
      postTheme();
      window.addEventListener("storage", postTheme);
      document.addEventListener("hub:themechange", postTheme);
      document.addEventListener("hub:surfacechange", postTheme);
      document.addEventListener("hub:glasschange", postTheme);
      document.addEventListener("visibilitychange", onThemeVis);
      const iv = setInterval(onVisible, 15000);
      window.addEventListener("popstate", fromUrl);
      Promise.all([loadAll(), UI.drafts.ready]).then(() => {
        const q = new URLSearchParams(location.search);
        if (q.get("build") || q.get("walk")) fromUrl();
        else if (!oldLink(q)) {
          // no query: the top inbox row on desktop, the list alone on a phone
          const first = firstWaiting();
          if (first && !isPhone()) selectRow(first.key, null);
          else if (!isPhone()) showIdle();
          // a bare ?tab=spec|plan|options is the default view at a clean URL
          if (q.get("tab") && q.get("tab") !== "history") history.replaceState(null, "", location.pathname);
        }
        if (q.get("tab") === "history") setHist(true);
      });
      return () => {
        document.removeEventListener("visibilitychange", onVisible);
        window.removeEventListener("focus", onVisible);
        document.removeEventListener("hub:notify", onVisible);
        window.removeEventListener("storage", postTheme);
        document.removeEventListener("hub:themechange", postTheme);
        document.removeEventListener("hub:surfacechange", postTheme);
        document.removeEventListener("hub:glasschange", postTheme);
        document.removeEventListener("visibilitychange", onThemeVis);
        clearInterval(iv);
        window.removeEventListener("popstate", fromUrl);
      };
    }, []);

    return (
      <React.Fragment>
        <section className={`col hub-e3p-list-col${S.hist ? " wb-dim" : ""}`}>
          <div className="hub-e3p-tools">
            <div className="hub-lf"><div className="hub-lf-bar"><input type="search" id="search" className="hub-lf-search" placeholder="search builds" aria-label="search builds"
              onChange={(e) => { S.q = e.target.value; rerender(); }} /></div></div>
            <button type="button" className="hub-btn" id="historyToggle" aria-pressed={String(S.hist)} onClick={() => { setHist(!S.hist); }}><span>history</span></button>
          </div>
          {/* data-sb-out: the liquid scroll bar sits in the gap past the list, not over its counts (mark 224744 #1) */}
          <div className="hub-e3p-entries" id="entries" role="listbox" aria-label="builds" data-sb-out="" onKeyDown={onListKey}><UI.BuildList /></div>
        </section>

        <section className="col hub-e3p-pane">
          <PhoneBar />

          <div className="hub-split hub-e3p-split">
            <div className="hub-e3p-main">

              <div className="hub-e3p-head hub-plate-card">
                <div className="hub-e3p-head-row">
                  <span tabIndex={-1} ref={(el) => { refs.headWrap = el; }}><span className="hub-e3p-head-sub" id="headSub">{S.head.sub}</span><span className="hub-e3p-head-sep" aria-hidden="true"></span><span className="hub-e3p-head-t" id="headTitle" title={S.head.tip || undefined}>{S.head.title}</span></span>
                  <div className="hub-e3p-head-acts" id="headActs">
                    {S.track ? <span className={`hub-pill${done === stages.length ? " is-good" : ""}`}><em>{done}</em>{` of ${stages.length} approved`}</span> : null}
                  </div>
                </div>
                {S.walk && !S.hist ? <UI.WalkHead walk={S.walk} /> : null}
                {S.track && !S.walk && !S.hist ? <UI.BuildHead track={S.track} name={S.head.title} /> : null}
                {S.rail && S.rail.kind === "log" && !S.hist ? <UI.HeadLog rows={S.rail.rows} step={openStep()} key={S.cur?.slug} /> : null}
              </div>

              <div className="hub-e3p-cards" id="cards">
                <Cards />
                <div className="hub-e3p-empty" id="empty" hidden={!S.empty.shown}>
                  {S.empty.text || S.empty.sub ? <React.Fragment><div className="wb-empty-t">{S.empty.text}</div><div className="wb-empty-x">{S.empty.sub}</div></React.Fragment> : null}
                </div>
              </div>
            </div>

            <section className="col hub-detail-rail hub-e3p-rail" id="rail">
              {S.rail ? (S.rail.kind === "idle" ? <UI.IdleRail /> : <UI.DecisionLog rows={S.rail.rows} step={S.hist ? undefined : openStep()} />) : null}
            </section>
          </div>
        </section>
      </React.Fragment>
    );
  }

  // a render error leaves the template's own fallback visible instead of a blank page
  class Boundary extends React.Component {
    constructor(p) { super(p); this.state = { failed: false }; }
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch(e) { console.error("workbench render failed", e); }
    render() { return this.state.failed ? <div className="hub-error">page failed to load</div> : this.props.children; }
  }

  ReactDOM.createRoot($("wb-root")).render(<Boundary><App /></Boundary>);
})();
