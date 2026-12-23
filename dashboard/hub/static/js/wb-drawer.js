/* Workbench drawer: what waits on him, as cards he acts on in place, over the Hub page he is on.
   Spec docs/specs/2026-12-07-workbench-drawer-design.md (section 2). Loaded on first open by the top bar's
   hubDrawer(hero); plain JS so it needs no JSX build. Reads /workbench/api/live plus each card's detail
   (/api/option, /api/interview, /marks/api/walk); every write is a server hold pushed through the top
   bar (window.hubHolds), so its 5 s Undo follows him across page switches and nothing is lost on leaving.
   Server strings always go in as text nodes. */
(() => {
  // biome-ignore lint/suspicious/noRedundantUseStrict: topbar loads this as a classic script, not a module, so strict mode is not implied
  "use strict";
  var API = "/workbench/api", LAST = "hub.wbd.last", DISMISSED = "hub.holds.dismissed";
  // the drawer's own hold page: on /workbench the page's Undo refuses its later holds on the same keys
  // from the same meta.page, since the page re-pushes them; the drawer never does (run 22, 165)
  var PAGE = `drawer-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  // the page's letter(): A to Z, then numbers (workbench-decide.jsx)
  function letter(i) { return i < 26 ? String.fromCharCode(65 + i) : String(i + 1); }

  /* ---- request bodies: the Workbench page's own, field for field ----
     sets: workbench-decide.jsx setBody (slug is the SET's slug); docs: decideBody (the build's slug);
     interview topics: TopicCard send (the topic's own sha256), per point: FocusCard send; marks: walk decide. */
  function body(kind, item, a) {
    a = a || {};
    if (kind === "pick" || kind === "check") {
      const lines = [];
      if (a.verdict !== "sent_back") {
        if (a.title) lines.push(`title: ${a.title}`);
        if (a.note) lines.push(`note: ${a.note}`);
      }
      return { slug: item.set, kind: "design", path: item.path, rendered_sha256: item.sha256,
        verdict: a.verdict || "approved",
        comment: a.verdict === "sent_back" ? a.note : (lines.length ? lines.join("\n") : null),
        choice: a.verdict === "sent_back" ? null : (kind === "check" ? "A" : a.choice) };
    }
    if (kind === "sign-off") {
      const b = { slug: item.build, kind: item.step, path: item.path, rendered_sha256: item.sha256, verdict: a.verdict || "approved", comment: a.note };
      if (item.also && b.verdict === "approved") b.also = item.also; // the spec riding on the plan, named with its shown hash
      return b;
    }
    if (kind === "answer") {
      // seen: the drawer shows only open topics and points, so the Hub refuses a click another tab beat (run 24, 177)
      if (a.points) return { build: item.build, key: item.key, seen: "open", points: a.points.map((p) => ({ sha256: p.sha256, action: p.action, words: String(p.words || "").trim() })) };
      return { build: item.build, key: item.key, sha256: item.sha256, action: a.action, words: a.words || "", seen: "open" };
    }
    if (kind === "mark") return { session: item.session, n: parseInt(item.n, 10), verdict: a.verdict, reply: a.reply };
    throw new Error(`no body for ${kind}`);
  }
  function stepOf(kind, item, a) {
    var b = body(kind, item, a);
    if (kind === "pick" || kind === "check" || kind === "sign-off") return { url: `${API}/decide`, body: b };
    if (kind === "answer") return { url: `${API}/interview/answer`, body: b };
    return { url: "/marks/api/walk/decide", body: b };
  }

  // answer buttons come parsed from the server (`choices` on a topic or mark, dashboard/numbered_choices.py)
  // the words a pick-one answer records: "N. <choice>[, note]", or his note alone (the page's pickWords)
  function choiceOf(choices, n) { return choices.filter((x) => x.n === n)[0]; }
  function pickWords(choices, n, note) {
    var c = choiceOf(choices, n);
    return c ? `${c.n}. ${c.full}${note ? `, ${note}` : ""}` : note;
  }
  // node test hook: no DOM below this line runs at load
  if (typeof document === "undefined") { (typeof module !== "undefined" ? module : {}).exports = { body: body, pickWords: pickWords }; return; }

  /* ---- small DOM helpers ---- */
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  }
  function btn(label, cls, on) {
    var b = el("button", `wbd-btn${cls ? ` ${cls}` : ""}`, label);
    b.type = "button";
    if (on) b.addEventListener("click", on);
    return b;
  }
  var ICON = {
    pick: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
    check: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M12 5v14M7 12l1.5 1.5L10 11M14.5 12h3"/>',
    answer: '<path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3.5V16H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"/><path d="M8.5 9.5h7M8.5 12.5h4"/>',
    "sign-off": '<path d="M6 3.5h8l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 20z"/><path d="M9 13.5l2 2 4-4"/>',
    build: '<path d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5"/><path d="M12 8v4l2.5 2.5"/>',
    wb: '<rect x="3" y="4.5" width="18" height="15" rx="3"/><path d="M14 4.5v15M16.5 8.5h2M16.5 11.5h2"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>', ext: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    prev: '<path d="M15 5l-7 7 7 7"/>', next: '<path d="M9 5l7 7-7 7"/>', ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/>',
  };
  function icon(k, cls) {
    var s = el("span", `wbd-ic${cls ? ` ${cls}` : ""}`);
    s.innerHTML = `<svg class="wbd-i" viewBox="0 0 24 24" aria-hidden="true">${ICON[k] || ICON.wb}</svg>`;  // fixed markup, no server text
    return s;
  }
  function sget(k, d) { try { const v = sessionStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } }
  function sset(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked: the list is just not cached */ } }
  function getJSON(url) {
    return fetch(url, { headers: { Accept: "application/json" } }).then((r) => r.json().catch(() => ({})).then((b) => {
        if (!r.ok) throw new Error(b.error || `HTTP ${r.status}`);
        return b;
      }));
  }
  // ver: the set's v, so a round that rewrites a file under its old name is fetched again (2026-12-10)
  function assetUrl(set, p, ver) { return `${API}/option/asset?set=${encodeURIComponent(set)}&path=${encodeURIComponent(p)}${ver ? `&v=${encodeURIComponent(ver)}` : ""}`; }

  /* ---- state ---- */
  var S = {
    root: null, sheet: null, bodyEl: null, statusEl: null, countEl: null,
    data: null,          // {waiting, claude, failed, at}
    error: null,         // last refresh failure
    hero: null, opener: null,
    detail: {},          // row key -> {state: "loading"|"ok"|"err", v, err, at: request number it answers}
    cards: {},           // item key -> {sig, node}
    folded: {},          // item key -> {id, text, title, why}: an answer the Hub took (or refused in the 5 s)
    sending: {},         // item key -> true while its push is on its way (a second click waits for it)
    notSent: {},         // item key -> why the Hub refused the click; the card stays live with it
    held: {},            // target (server `targets`) -> live hold, whoever pushed it (run 10 finding 88)
    gone: {},            // item key -> {after, row}: sent this open, hidden until a list (and the row's detail) requested after it lands
    req: 0, openReq: 0, liveAt: 0,   // request counter; the number of the list on show, 0 until this open's first list lands (reframe b: no guessing at a list's age)
    carousel: {},        // item key -> slide index
    lines: {}, nextLines: {},   // non-card lines by key -> {sig, node} (render's keep)
    heroSeen: false,     // the deep link's item showed up in a fresh list
    refreshT: 0,
  };
  var openNow = false;

  /* ---- live list ---- */
  function load() {
    var n = ++S.req;
    S.error = null;
    drawStatus();
    return getJSON(`${API}/live`).then((d) => {
      if (n <= S.openReq || n < S.liveAt) return;   // an earlier open's list (run 7, finding 65), or a newer list already landed
      S.data = d; S.liveAt = n;
      sset(LAST, d);
      // details are re-read with each fresh list; the old one stays up meanwhile so a card he is typing in or
      // has a choice picked on is not redrawn unless its content changed (the server refuses an old hash anyway)
      Object.keys(S.detail).forEach((k) => { S.detail[k].stale = true; });
      render();
    }).catch((e) => { if (n <= S.openReq || n < S.liveAt) return; S.error = e.message || String(e); drawStatus(); render(); });
  }
  function refreshSoon() {
    clearTimeout(S.refreshT);
    S.refreshT = setTimeout(() => { if (openNow) load(); }, 800);
  }
  function detailOf(row) {
    var d = S.detail[row.key];
    // closed: no fetch (islandDone reads items while shut, run 6 finding 59); open() clears S.detail and refetches
    if (!S.liveAt || !openNow || (d && !d.stale)) return d || null;
    var url = row.source === "mark" ? `/marks/api/walk?session=${encodeURIComponent(row.open.walk)}`
      : row.kind === "answer" ? `${API}/interview?build=${encodeURIComponent(row.open.build)}`
      : row.set ? `${API}/option?set=${encodeURIComponent(row.set)}` : null;
    if (!url) return (S.detail[row.key] = { state: "ok", v: null });
    if (!d) S.detail[row.key] = d = { state: "loading" };
    d.stale = false;
    var n = ++S.req;
    getJSON(url).then((v) => { if (d.at > n) return; d.state = "ok"; d.v = v; d.err = null; d.at = n; },
      (e) => {
        if (d.state !== "ok") { d.state = "err"; d.err = e.message; }   // a failed refetch keeps the old detail
        /* and is asked again in 2 s: an item hidden after its answer landed (S.gone) waits on a detail newer
           than the answer, and nothing else refetches until the next settle (run 18 finding 145).
           ponytail: one GET every 2 s per failing source while the drawer is open */
        setTimeout(() => { if (openNow && !d.stale && !(d.at >= n)) { d.stale = true; render(); } }, 2000);
      })
      .then(() => { if (openNow) render(); });
    return d;
  }

  // rows to items: a marks session row becomes one item per fixed mark (mark number order)
  function itemsOf() {
    var out = [];
    ((S.data?.waiting) || []).forEach((row) => {
      var d = detailOf(row);
      if (row.source === "mark" && d && d.state === "ok" && d.v) {
        (d.v.marks || []).filter((m) => m.waits)   // marks/store.py waiting_on_him, sent by the walk API
          .sort((a, b) => a.n - b.n)
          .forEach((m) => { out.push({ key: `mark:${row.open.walk}:${m.n}`, row: row, kind: "mark", mark: m, session: row.open.walk }); });
        return;
      }
      out.push({ key: row.key, row: row, kind: row.source === "mark" ? "mark-wait" : row.kind });
    });
    return out;
  }
  function heroMatch(it) {
    var h = S.hero;
    if (!h) return false;
    if (h.walk) return it.row.source === "mark" && it.row.open && it.row.open.walk === h.walk;
    var o = it.row.open;
    if (!o || o.build !== h.build) return false;
    // an unsigned spec rides on its plan's row ("the X spec and plan"), so a spec link finds that row
    return !h.step || o.step === h.step || (h.step === "spec" && o.step === "plan" && !!it.row.also);
  }

  /* ---- the frame ---- */
  function build() {
    var r = el("div", "wbd");
    r.hidden = true;
    var scrim = el("div", "wbd-scrim");
    scrim.addEventListener("click", close);
    var sheet = el("aside", "wbd-sheet");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-label", "Workbench: what waits on you");
    sheet.tabIndex = -1;
    var head = el("header", "wbd-head");
    head.appendChild(icon("wb", "wbd-hg"));
    head.appendChild(el("span", "wbd-ht", "Workbench"));
    S.countEl = el("span", "wbd-hn");
    head.appendChild(S.countEl);
    var full = el("a", "wbd-b");
    full.href = "/workbench/"; full.target = "_blank"; full.rel = "noopener";
    full.setAttribute("aria-label", "open the full Workbench in a new tab");
    full.title = "Open the full Workbench";
    full.appendChild(icon("ext"));
    head.appendChild(full);
    var x = el("button", "wbd-b");
    x.type = "button"; x.setAttribute("aria-label", "close"); x.setAttribute("data-close", "");
    x.appendChild(icon("x"));
    x.addEventListener("click", close);
    head.appendChild(x);
    S.statusEl = el("div", "wbd-status");
    S.bodyEl = el("div", "wbd-body");
    sheet.appendChild(head); sheet.appendChild(S.statusEl); sheet.appendChild(S.bodyEl);
    r.appendChild(scrim); r.appendChild(sheet);
    document.body.appendChild(r);
    sheet.addEventListener("keydown", onKey);
    S.root = r; S.sheet = sheet;
  }
  function focusables() {
    return Array.prototype.filter.call(S.sheet.querySelectorAll("a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])"),
      (e) => e.offsetParent !== null || e === document.activeElement);
  }
  function onKey(e) {
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    if (e.key === "Tab") {
      const f = focusables();
      if (!f.length) { e.preventDefault(); S.sheet.focus(); return; }
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && (i <= 0)) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && (i === f.length - 1 || i < 0)) { e.preventDefault(); f[0].focus(); }
      return;
    }
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !(e.target.closest?.("input, textarea"))) {
      const card = e.target.closest?.("[data-carousel]");
      if (card?.__flip) { e.preventDefault(); card.__flip(e.key === "ArrowLeft" ? -1 : 1); }
    }
  }
  // focus goes back to the gear (the gear's menu closes when the drawer opens, taking the row with it)
  function gear() { return document.getElementById("controlPaneBtn"); }
  function open(hero) {
    if (!S.root) build();
    S.hero = hero || null;
    S.opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    S.detail = {}; S.cards = {}; S.gone = {}; S.notSent = {}; S.carousel = {}; S.lines = {}; S.heroSeen = false;
    S.liveAt = 0; S.openReq = S.req;   // S.req keeps counting: a list asked for before this open never lands in it
    S.data = sget(LAST, null);
    readHolds();
    openNow = true;
    clearTimeout(S.closeT);   // a reopen inside close's 260 ms must not be hidden by it
    document.documentElement.classList.add("wbd-open");
    S.root.hidden = false;
    render();
    requestAnimationFrame(() => { requestAnimationFrame(() => { S.root.classList.add("is-on"); }); });
    setTimeout(() => { S.sheet.focus(); }, 30);   // the sheet itself, so no button wears a ring it was not tabbed to
    loadStage();
    load();
  }
  function close() {
    if (!S.root || S.root.hidden) return;
    openNow = false;
    S.root.classList.remove("is-on");
    document.documentElement.classList.remove("wbd-open");
    S.closeT = setTimeout(() => {
      S.root.hidden = true;
      S.bodyEl.textContent = ""; S.cards = {}; S.lines = {};   // drops the slides' frames, so no live preview keeps running
      LIVE.length = 0;
    }, 260);
    var back = S.opener?.isConnected ? S.opener : gear();
    if (back?.focus) back.focus();
  }

  // the page's stage wiring (wb-stage.js) and stylesheet list, both needed only by slides drawn from set HTML
  var stageLoad = null, pageCss = null;
  function loadStage() {
    if (!stageLoad) {
      stageLoad = window.WBStage ? Promise.resolve() : new Promise((ok, no) => {
        var s = document.createElement("script");
        s.src = "/static/js/wb-stage.js?v=1";   // the same ?v as workbench.html: one cache entry, bumped together (run 7, finding 67)
        s.onload = ok; s.onerror = () => { stageLoad = null; no(new Error("wb-stage.js did not load")); };
        document.head.appendChild(s);
      });
    }
    if (!pageCss) {
      // the Workbench page's own stylesheet list (spec: never the host page's), read off workbench.html so versions follow it
      pageCss = fetch("/workbench/").then((r) => r.text()).then((t) => {
        var d = new DOMParser().parseFromString(t, "text/html");
        return Array.prototype.map.call(d.querySelectorAll('link[rel="stylesheet"]'), (l) => l.getAttribute("href"));
      }).catch(() => { pageCss = null; return []; });
    }
    // a frame needs only the stylesheet list; without wb-stage.js it still draws, its wb-live frames stay unarmed
    return Promise.all([stageLoad.catch(() => {}), pageCss]).then((x) => x[1]);
  }

  /* ---- held writes: the server holds them (workbench/holds.py); a held item folds to one line ---- */
  // the drawer's holds still waiting, or refused and not dismissed, from the server's listing
  function readHolds() {
    // the top bar's dismissals, its in-memory ones included, so blocked storage never brings a fold back (run 22, 167)
    var hh = window.hubHolds, gone = hh?.dismissed ? hh.dismissed() : sget(DISMISSED, []);
    function fold(rows) {
      var out = {};
      heldFrom(rows);
      rows.forEach((h) => {
        var m = h.meta || {}, live = h.state === "waiting";
        if (m.item && (live || (h.state === "refused" && gone.indexOf(h.id) < 0))) {
          out[m.item] = { id: h.id, text: h.label, title: m.itemTitle || "", why: live ? null : h.why };
        }
      });
      return out;
    }
    // the top bar's copy at once, so no card shows answerable before the fresh listing lands (run 15
    // finding 125), then refreshed: one reader of the listing, so the drawer never disagrees with it (Reframe (f))
    var mine = S.folded = fold(hh ? hh.list() : []);
    if (!hh) return;
    hh.refresh().then(() => {
      if (S.folded !== mine) return;   // a later open started its own read
      mine = S.folded = fold(hh.list());
      if (openNow) render();
    }).catch(() => { /* the Hub restarting: the top bar's copy stands until the next open */ });
  }
  /* A hold the page (or another tab) pushed answers a card here too: render folds that card to the
     hold's line, so Undo and islandDone work on it as on the drawer's own. Matched by what the hold
     answers (server `targets`, holds.py), never by who pushed it (run 10 finding 88). */
  function heldFrom(rows) {
    S.held = {};
    rows.forEach((h) => {
      if (h.state === "waiting") (h.targets || []).forEach((t) => { S.held[t] = h; });
    });
  }
  function targetOf(it) {
    if (it.kind === "pick" || it.kind === "check") return it.row.set ? `set:${it.row.set}` : null;
    if (it.kind === "sign-off") return `doc:${it.row.path}`;
    if (it.kind === "answer") { const t = nextTopic(it); return t && it.row.open ? `topic:${it.row.open.build}:${t.key}` : null; }
    return it.kind === "mark" ? it.key : null;   // mark:<session>:<n>, the server's form
  }
  document.addEventListener("hub:holds", () => {
    if (!openNow || !window.hubHolds?.list) return;
    heldFrom(window.hubHolds.list());
    render();
  });
  /* The card folds only once the Hub took the answer (201); the Hub's check refusing it leaves the card
     live with "Not sent: <why>" on it (spec section 6, amendment h). False when the top bar's hold
     client is missing (the card keeps its form). */
  function push(it, kind, item, a, label) {
    if (!window.hubHolds) return false;
    if (S.sending[it.key]) return true;   // a double click: the first push is still on its way
    var meta = { item: it.key, itemTitle: titleOf(it), page: PAGE };
    if (kind === "mark") { meta.markKey = `${item.session}:${item.n}`; meta.markVerdict = a.verdict; }
    var step = stepOf(kind, item, a);
    S.sending[it.key] = true;
    window.hubHolds.push({ id: window.hubHolds.newId(), label: label, url: step.url, body: step.body, meta: meta }).then((h) => {
      delete S.sending[it.key];
      if (h.status) { notSent(it.key, h.why); return; }
      delete S.notSent[it.key];
      S.folded[it.key] = { id: h.id, text: label, title: titleOf(it), why: null };
      // a retry that found its first try already settled: its settle went by before this fold existed
      if (h.state && h.state !== "waiting") islandDone({ done: h.id, ok: h.state === "sent", why: h.why });
      else if (openNow) render();
    });
    return true;
  }
  // the click's refusal, on the card itself (kept for a redraw of the card)
  function notSent(key, why) {
    S.notSent[key] = why || "refused";
    var c = S.cards[key], n = c?.node.querySelector(".wbd-notsent");
    if (n) n.textContent = `Not sent: ${S.notSent[key]}`;
    else if (c) c.node.querySelector(".wbd-t").after(el("p", "wbd-what wbd-notsent", `Not sent: ${S.notSent[key]}`));
  }
  function islandDone(msg) {
    if (!msg) return;
    // settled: no longer held, so render must not fold its card again
    Object.keys(S.held).forEach((t) => { if (S.held[t].id === msg.done) delete S.held[t]; });
    var key = Object.keys(S.folded).filter((k) => S.folded[k].id === msg.done)[0];
    if (!key) return;
    if (msg.ok) {
      delete S.folded[key];
      const it = itemsOf().filter((x) => x.key === key)[0];
      // hidden until a list requested after now lands, and for a mark or topic its row's detail too (render)
      S.gone[key] = { after: S.req, row: it && (it.kind === "mark" || it.kind === "answer") ? it.row.key : null };
      refreshSoon();
    }
    else if (msg.why) S.folded[key].why = msg.why;
    else delete S.folded[key];   // undone: the card comes back
    if (openNow) render();
  }

  /* ---- render ---- */
  function drawStatus() {
    if (!S.statusEl) return;
    var s = S.statusEl;
    s.textContent = "";
    s.className = "wbd-status";
    if (S.error) {
      s.classList.add("is-err");
      s.appendChild(el("span", null, (S.data ? "Could not refresh: " : "Could not load: ") + S.error));
      const r = el("button", "hub-btn wbd-link", "Retry");
      r.type = "button"; r.addEventListener("click", load);
      s.appendChild(r);
    } else if (!S.liveAt) s.appendChild(el("span", null, S.data ? "Updating…" : "Loading…"));
    else if (S.data && (S.data.failed || []).length) {
      s.classList.add("is-err");
      s.appendChild(el("span", null, `list incomplete · ${S.data.failed.join(", ")} failed`));   // a label (run 19)
    }
    s.hidden = !s.childNodes.length;
  }
  function titleOf(it) {
    if (it.kind === "mark") return it.mark.title || it.mark.comment || `Mark ${it.mark.n}`;
    if (it.kind === "answer") {
      const t = nextTopic(it);
      if (t) return t.title;
    }
    return it.row.object;
  }
  function metaOf(it) {
    if (it.kind === "mark") return `Mark ${it.mark.n}${it.row.tag ? `, ${it.row.tag}` : ""}`;
    if (it.kind === "answer") {
      const d = S.detail[it.row.key];
      if (d?.v?.total) return `${it.row.tag} interview, ${d.v.open} of ${d.v.total} left`;
    }
    return it.row.tag || "";
  }
  function nextTopic(it) {
    var d = S.detail[it.row.key];
    return d?.v ? (d.v.topics || []).filter((t) => t.state === "open")[0] || null : null;
  }

  function render() {
    if (!S.bodyEl || !openNow) return;   // a list landing after close must not rebuild hidden cards and frames
    drawStatus();
    var items = itemsOf().filter((it) => {
      var g = S.gone[it.key];
      return !g || (S.liveAt > g.after && (!g.row || (S.detail[g.row]?.at || 0) > g.after));
    });
    items.forEach((it) => {
      var h = !S.folded[it.key] && S.held[targetOf(it)];
      if (h) S.folded[it.key] = { id: h.id, text: h.label, title: titleOf(it), why: null };
    });
    var live = items.filter((it) => !S.folded[it.key]);
    var hi = live.findIndex(heroMatch);
    if (hi > 0) live.unshift(live.splice(hi, 1)[0]);
    var count = live.length;
    // an empty list is "all clear" only when this open's list landed whole; a cached, failed or partial one may hide items
    var whole = S.liveAt > 0 && !S.error && !((S.data?.failed) || []).length;
    S.countEl.textContent = !S.data ? "" : count ? `${count} waiting on you` : whole ? "all clear" : "";
    // a deep link's item, once seen in a fresh list, is never "no longer waiting" (acting on it folds it away)
    if (S.hero && S.liveAt > 0 && items.some(heroMatch)) S.heroSeen = true;
    var y = S.bodyEl.scrollTop, kids = [];
    // folded results first, each with its Undo (or the refusal and Dismiss)
    Object.keys(S.folded).forEach((k) => {
      var f = S.folded[k];
      kids.push(keep(`f:${k}`, [f.id, f.text, f.title, f.why].join("|"), () => foldedLine(k)));
    });
    if (S.hero && whole && !S.heroSeen) kids.push(keep("gone", "", goneLine));
    if (S.data && !live.length) {
      kids.push(keep("clear", String(whole), () => {
        var clear = el("section", "wbd-clear");
        clear.appendChild(el("h2", "wbd-t", whole ? "Nothing waiting on you" : "Nothing listed"));
        if (!whole) clear.appendChild(el("p", "wbd-what", "List incomplete"));
        return clear;
      }));
    } else if (S.data) {
      live.forEach((it, i) => {
        if (i === 1) kids.push(keep("then", "", () => secHead("Then")));
        kids.push(cardFor(it, i === 0));
      });
    }
    var cl = (S.data?.claude) || [];
    if (cl.length) {
      kids.push(keep("claude", "", () => secHead("With Claude")));
      cl.forEach((c) => {
        kids.push(keep(`cl:${c.slug}`, String(c.step), () => {
          var row = el("div", "wbd-cl");
          row.appendChild(icon("build"));
          var s = el("span");
          s.appendChild(el("b", null, c.name)); s.appendChild(document.createTextNode(` ${String(c.step || "").toLowerCase()}`));
          row.appendChild(s);
          return row;
        }));
      });
    }
    // reuse nodes in place: a card keeps its typed note, its slide and its frames across a redraw. Leavers go
    // first, so a kept node is never moved past one about to go (a move blurs it and reloads its frames)
    var b = S.bodyEl, want = new Set(kids), idx = 0;
    Array.prototype.slice.call(b.childNodes).forEach((n) => { if (!want.has(n)) b.removeChild(n); });
    kids.forEach((k) => { if (b.childNodes[idx] !== k) b.insertBefore(k, b.childNodes[idx] || null); idx++; });
    S.lines = S.nextLines; S.nextLines = {};
    b.scrollTop = y;
    // a fold took the focused button with it: back to the sheet, so Esc and the Tab trap still hear keys
    if (openNow && !S.sheet.contains(document.activeElement)) S.sheet.focus();
  }
  // the non-card lines, kept by key while their content (sig) is the same
  function keep(key, sig, make) {
    var o = S.lines[key];
    if (!o || o.sig !== sig) o = { sig: sig, node: make() };
    S.nextLines[key] = o;
    return o.node;
  }
  function secHead(t) { var sec = el("div", "wbd-sec"); sec.appendChild(el("b", null, t)); return sec; }
  function foldedLine(k) {
    var f = S.folded[k], line = el("div", `wbd-done${f.why ? " is-refused" : ""}`);
    line.appendChild(icon(f.why ? "warn" : "ok"));
    var s = el("span");
    s.appendChild(el("b", null, f.why ? `Not sent: ${f.why}` : f.text));
    if (f.title) s.appendChild(el("span", null, f.title));
    line.appendChild(s);
    var u = el("button", "hub-btn wbd-undo", f.why ? "Dismiss" : "Undo");
    u.type = "button";
    u.addEventListener("click", () => {
      if (f.why) {
        if (f.id && window.hubHolds) window.hubHolds.drop(f.id);
        delete S.folded[k]; refreshSoon(); render();
        return;
      }
      if (!window.hubHolds) return;
      u.disabled = true;
      // undone: the top bar's islandDone unfolds the card; false: too late, it is already sending;
      // a string: it will never send (already undone or refused), shown as the line's reason;
      // null: the Hub did not answer, so it may still be undoable
      window.hubHolds.undo(f.id).then((ok) => {
        if (ok === true) { if (S.folded[k] === f) { delete S.folded[k]; render(); } }
        else if (ok === null) u.disabled = false;
        else if (typeof ok === "string") { if (S.folded[k] === f) { f.why = ok; render(); } }
        else u.textContent = "Sending";
      });
    });
    line.appendChild(u);
    return line;
  }
  function goneLine() {
    var line = el("div", "wbd-gone");
    line.appendChild(el("span", null, "No longer waiting"));
    var q = new URLSearchParams(S.hero.q || "");
    q.delete("panel");
    var a = el("a", "hub-btn wbd-link", "Open it on Workbench");
    a.href = `/workbench/${q.toString() ? `?${q.toString()}` : ""}`;
    line.appendChild(a);
    return line;
  }

  /* ---- cards ---- */
  function cardFor(it, hero) {
    var c = S.cards[it.key], sig = sigOf(it);
    if (!c || c.sig !== sig) {
      const node = drawCard(it);
      if (c?.node.parentNode) c.node.parentNode.replaceChild(node, c.node);
      S.cards[it.key] = c = { sig: sig, node: node };
    }
    c.node.classList.toggle("is-hero", !!hero);
    var h = c.node.querySelector(".wbd-t");
    if (h) h.setAttribute("aria-level", hero ? "2" : "3");
    return c.node;
  }
  // what a card is drawn from: it is redrawn only when this changes, so a refetch with the same content keeps it
  function sigOf(it) {
    var d = it.kind === "mark" || it.kind === "sign-off" ? null : S.detail[it.row.key];
    var v = d && d.state === "ok" ? d.v : null, t = it.kind === "answer" && v ? nextTopic(it) : null;
    var m = it.mark;
    // a topic's open points go in too: answering one point leaves the topic's hash as it was
    var content = m ? [m.status, m.fix_note, m.crop, m.after].join("~")
      : t ? [t.key, t.sha256].concat((t.points || []).filter((p) => p.state === "open").map((p) => p.sha256)).join("~")
      : v ? String(v.sha256 || "") : d ? d.state : "";
    // a sign-off's riding spec too: Approve sends its hash, and it can change while the plan's stays
    var also = it.kind === "sign-off" && it.row.also ? [it.row.also.path, it.row.also.rendered_sha256].join("~") : "";
    return [it.row.sha256, S.liveAt > 0, d ? d.state : "", content, also].join("|");
  }
  function drawCard(it) {
    var card = el("section", "wbd-card");
    card.setAttribute("data-item", it.key);
    var ey = el("div", "wbd-ey");
    ey.appendChild(icon(it.kind === "mark" || it.kind === "mark-wait" ? "check" : it.kind));
    ey.appendChild(el("span", null, it.row.verb));
    ey.appendChild(el("span", "wbd-meta", metaOf(it)));
    card.appendChild(ey);
    var t = el("div", "wbd-t", titleOf(it));
    t.setAttribute("role", "heading");
    card.appendChild(t);
    if (S.notSent[it.key]) card.appendChild(el("p", "wbd-what wbd-notsent", `Not sent: ${S.notSent[it.key]}`));
    var live = S.liveAt > 0, d = it.kind === "mark" || it.kind === "sign-off" ? { state: "ok" } : S.detail[it.row.key];
    if (live && d && d.state === "err") {
      card.appendChild(el("p", "wbd-what", `Load failed · ${d.err}`));
      card.appendChild(readLink(it));
      return card;
    }
    var ready = live && d && d.state === "ok";
    var act = el("div", "wa");
    card.appendChild(act);
    if (it.row.open && it.row.open.step === "checklist") {   // tick boxes live on the page, not in the drawer
      act.appendChild(el("p", "wbd-what", "Tick what to install, then Approve, on the Workbench page"));
      act.appendChild(readLink(it));
    }
    else if (it.kind === "pick" || it.kind === "check") setCard(it, act, ready ? d.v : null);
    else if (it.kind === "sign-off") signCard(it, act, ready);
    else if (it.kind === "answer") answerCard(it, act, ready ? d.v : null);
    else if (it.kind === "mark") markCard(it, act, ready);
    else act.appendChild(el("p", "wbd-what", "Loading the marks…"));
    return card;
  }
  function readLink(it) {
    var a = el("a", "hub-btn wbd-link", "Read on Workbench");
    var o = it.row.open || {};
    a.href = `/workbench/?${o.walk ? `walk=${encodeURIComponent(o.walk)}` : `build=${encodeURIComponent(o.build)}&step=${encodeURIComponent(o.step || "")}`}`;
    a.target = "_blank"; a.rel = "noopener";
    return a;
  }
  // the half-typed words kept per item (wb-drafts.js, shared with the Workbench page); null when it did not load
  var draftsLoad = null;
  function drafts() {
    if (!draftsLoad) {
      draftsLoad = (window.hubDrafts ? Promise.resolve() : new Promise((ok, no) => {
        var s = document.createElement("script");
        s.src = "/static/js/wb-drafts.js?v=1";   // the same ?v as workbench.html
        s.onload = ok; s.onerror = no;
        document.head.appendChild(s);
      })).then(() => window.hubDrafts.ready).then(() => window.hubDrafts).catch(() => { draftsLoad = null; return null; });
    }
    return draftsLoad;
  }
  // it, box: where its words are kept; "back" and "note" are the page's own boxes for the same item
  function noteBox(ph, it, box) {
    var n = el("input", "wa-note");
    n.type = "text"; n.placeholder = ph || "Note for Claude (optional)";
    n.setAttribute("aria-label", ph || "note for Claude");
    var at = targetOf(it);
    if (at) {
      drafts().then((d) => { if (d && !n.value) n.value = d.get(at, box); });
      n.addEventListener("input", () => { drafts().then((d) => { if (d) d.set(at, box, n.value); }); });
    }
    return n;
  }
  function needNote(n, ph) {
    n.placeholder = ph || "Say what to change, then Send back";
    n.classList.add("is-need");
    n.focus();
  }
  function foot(kids) { var f = el("div", "wa-foot"); kids.forEach((k) => { if (k) f.appendChild(k); }); return f; }

  // option sets: a carousel (several cards) or one stage (a one-card check)
  function setCard(it, act, v) {
    var row = it.row, opts = [];
    if (v) {
      const tpl = document.createElement("template");
      tpl.innerHTML = v.options || "";   // inert: a template's content never runs scripts or loads images
      opts = Array.prototype.slice.call(tpl.content.querySelectorAll("article.opt"));
    }
    // titles from the same fetch as the letter and hash sent, never the list's older read (run 18 finding 141)
    var titles = opts.map((o) => {
      var h = o.querySelector("h2");
      return h ? h.textContent.replace(/\s+/g, " ").trim() : "";
    });
    var item = { set: row.set, path: (v?.path) || row.path, sha256: v ? v.sha256 : row.sha256 };
    var check = it.kind === "check";
    var view = el("div", "wbd-car");
    view.setAttribute("data-carousel", "");
    act.appendChild(view);
    if (!v) view.appendChild(el("div", "wbd-slide is-empty", S.liveAt > 0 ? "Loading options…" : ""));
    else if (!opts.length) view.appendChild(el("div", "wbd-slide is-empty", "No options yet"));
    else carousel(it, view, opts, titles, v);
    var note = noteBox(null, it, check ? "back" : "note");
    var go = btn(check ? "Approve" : "Pick", "", () => {
      var k = S.carousel[it.key] || 0, nt = note.value.replace(/\s+/g, " ").trim();
      var a = { verdict: "approved", choice: letter(k), title: titles[k], note: nt };
      push(it, it.kind, item, a, check ? "Approved" : `Picked ${letter(k)} ${titles[k]}`);
    });
    var back = btn("Send back", "wbd-btn--quiet", () => {
      var nt = note.value.trim();
      if (!nt) { needNote(note); return; }
      push(it, it.kind, item, { verdict: "sent_back", note: nt }, `Sent back: ${nt}`);
    });
    var on = !!v && opts.length > 0 && !!item.sha256;
    go.disabled = back.disabled = !on;
    if (v && !item.sha256) act.appendChild(el("p", "wbd-what", "Being rewritten"));
    view.__label = (k) => { if (!check) go.textContent = `Pick ${letter(k)}`; };
    if (opts.length) view.__label(S.carousel[it.key] || 0);
    act.appendChild(foot([note, back, go]));
  }

  // one option at a time at the card's full width: arrows, dots, the letter and title; keys and swipe flip it
  function carousel(it, view, opts, titles, v) {
    var n = opts.length, many = n > 1;
    var stage = el("div", "wbd-stage"), cap = el("div", "wbd-cap"), dots = el("div", "wbd-dots");
    var prev = el("button", "wbd-b wbd-arrow"), next = el("button", "wbd-b wbd-arrow");
    prev.type = next.type = "button";
    prev.setAttribute("aria-label", "previous option"); next.setAttribute("aria-label", "next option");
    prev.appendChild(icon("prev")); next.appendChild(icon("next"));
    var dotBtns = [];
    function show(k) {
      k = (k + n) % n;
      S.carousel[it.key] = k;
      stage.textContent = "";
      stage.appendChild(slide(v, opts[k], titles[k], it));
      cap.textContent = "";
      if (many) cap.appendChild(el("b", "wbd-letter", letter(k)));
      cap.appendChild(el("span", null, titles[k] || `Option ${letter(k)}`));
      if (many) cap.appendChild(el("span", "wbd-meta", `${k + 1} of ${n}`));
      dotBtns.forEach((b, i) => { b.setAttribute("aria-current", i === k ? "true" : "false"); });
      if (view.__label) view.__label(k);
    }
    view.__flip = (d) => { if (many) show((S.carousel[it.key] || 0) + d); };
    prev.addEventListener("click", () => { view.__flip(-1); });
    next.addEventListener("click", () => { view.__flip(1); });
    for (let i = 0; i < n && many; i++) {
      const b = el("button", "wbd-dot");
      b.type = "button"; b.setAttribute("aria-label", `option ${letter(i)}`);
      b.addEventListener("click", show.bind(null, i));
      dotBtns.push(b); dots.appendChild(b);
    }
    // swipe: a horizontal drag past 40px flips
    var x0 = null;
    stage.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse") x0 = e.clientX; });
    stage.addEventListener("pointerup", (e) => { if (x0 != null && Math.abs(e.clientX - x0) > 40) view.__flip(e.clientX < x0 ? 1 : -1); x0 = null; });
    view.tabIndex = 0;
    view.setAttribute("aria-roledescription", "carousel");
    view.setAttribute("aria-label", "options, left and right arrows flip");
    var top = el("div", "wbd-car-top");
    top.appendChild(cap);
    if (many) { const nav = el("div", "wbd-nav"); nav.appendChild(prev); nav.appendChild(dots); nav.appendChild(next); top.appendChild(nav); }
    view.appendChild(top);
    view.appendChild(stage);
    show(S.carousel[it.key] || 0);
  }

  // a slide's picture: the option's poster, else its still, else the card itself in a srcdoc frame
  function slide(v, opt, title, it) {
    var box = el("div", "wbd-slide");
    try {
      const pic = opt.querySelector("[data-poster]") || (opt.hasAttribute("data-poster") ? opt : null);
      const still = opt.querySelector("img.wb-still[data-shot=focus]") || opt.querySelector("img.wb-still");
      const src = pic ? assetUrl(v.slug, pic.getAttribute("data-poster"), v.v) : still ? still.getAttribute("src") : null;
      if (src) {
        const img = el("img", "wbd-pic");
        img.alt = title || ""; img.loading = "lazy"; img.src = src;
        img.addEventListener("error", () => { fail(box, it); });
        box.appendChild(img);
        return box;
      }
      box.appendChild(frameFor(v, opt));
    } catch { fail(box, it); }
    return box;
  }
  function fail(box, it) {
    box.textContent = "";
    box.classList.add("is-empty");
    box.appendChild(el("span", null, "Preview unavailable"));
    var a = readLink(it);
    a.textContent = "Read";
    box.appendChild(a);
  }

  /* The card in a same-origin srcdoc frame built like the page's stage (workbench-decide.jsx htmlRef): the
     Workbench page's stylesheets, the set's styles, head and mark, and this one card in .wb-rig > .wb-grid.
     A frame gets its own :root, html and body, so the set's CSS matches as on the page. Script tags are
     dropped (the page inserts set HTML as innerHTML, which never runs them); inline on* handlers in the
     Claude-written option HTML still run, as they do on the page. No sandbox: it would also stop the wb-live
     frames' own scripts. */
  var LIVE = [];   // armed wb-live frames, oldest first: at most three keep a Hub page running
  function frameFor(v, opt) {
    var fr = el("iframe", "wbd-frame");
    fr.title = "option preview";
    var card = opt.cloneNode(true);
    card.classList.add("is-shown");
    Array.prototype.forEach.call(card.querySelectorAll("script"), (s) => { s.remove(); });
    var strip = (h) => { var t = document.createElement("template"); t.innerHTML = h || ""; Array.prototype.forEach.call(t.content.querySelectorAll("script"), (s) => { s.remove(); }); return t.innerHTML; };
    var de = document.documentElement, attrs = "";
    Array.prototype.forEach.call(de.attributes, (a) => { if (a.name !== "style") attrs += ` ${a.name}="${a.value.replace(/"/g, "&quot;")}"`; });
    loadStage().then((css) => {
      fr.srcdoc = "<!doctype html><html" + attrs + "><head><base href=\"/workbench/\">" +
        css.map((h) => `<link rel="stylesheet" href="${String(h).replace(/"/g, "&quot;")}">`).join("") +
        "<style>html,body{margin:0;background:transparent}.wb-rig{padding:0}</style><style>" + (v.styles || "").replace(/<\/style/gi, "<\\/style") + "</style></head>" +
        '<body class="' + document.body.className.replace(/"/g, "") + '"><div class="wb-rig wb-focus-set">' + strip(v.head) + strip(v.mark) +
        '<div class="wb-grid">' + card.outerHTML + "</div></div></body></html>";
    });
    fr.addEventListener("load", () => {
      var doc = fr.contentDocument;
      if (!doc?.body) return;
      var fit = () => { fr.style.height = `${Math.min(Math.max(doc.documentElement.scrollHeight, 240), Math.round(window.innerHeight * 0.7))}px`; };
      fit(); setTimeout(fit, 1500);
      armWhenSeen(fr, doc, v.slug, v.v);
    });
    return fr;
  }
  function armWhenSeen(fr, doc, slug, ver) {
    var lives = doc.querySelectorAll("iframe.wb-live[data-src]");
    if (!lives.length || !window.WBStage) return;
    var io = new IntersectionObserver((en) => {
      if (!en[0].isIntersecting) return;
      io.disconnect();
      Array.prototype.forEach.call(lives, (lf) => {
        window.WBStage.wire(lf, slug, ver);
        lf.dataset.on = "1";
        lf.src = window.WBStage.previewSrc(lf.dataset.src);
        window.WBStage.waitParsed(lf);
        LIVE.push(lf);
      });
      // the budget: drop frames whose slide is gone, then blank the oldest past three, never one this slide
      // just armed (an option with four live frames keeps all four; the budget only stops older slides running)
      for (let i = LIVE.length - 1; i >= 0; i--) if (!LIVE[i].isConnected || !LIVE[i].ownerDocument.defaultView) LIVE.splice(i, 1);
      while (LIVE.length > Math.max(3, lives.length)) { const old = LIVE.shift(); delete old.dataset.on; old.src = "about:blank"; }
    });
    io.observe(fr);
  }

  function signCard(it, act, ready) {
    var row = it.row, o = row.open || {};
    if (row.doc_title) act.appendChild(el("p", "wbd-what", row.doc_title));
    var item = { build: o.build, step: o.step, path: row.path, sha256: row.sha256, also: row.also || null };
    var both = !!row.also;
    var note = noteBox(null, it, "back");
    var go = btn(both ? "Approve spec and plan" : "Approve", "", () => {
      // a note typed before Approve rides along as the comment, as the page's decideBody carries it
      push(it, "sign-off", item, { verdict: "approved", note: note.value.trim() || null }, both ? "Approved spec and plan" : "Approved");
    });
    var back = btn("Send back", "wbd-btn--quiet", () => {
      var nt = note.value.trim();
      if (!nt) { needNote(note); return; }
      push(it, "sign-off", item, { verdict: "sent_back", note: nt }, `Sent back: ${nt}`);
    });
    go.disabled = back.disabled = !ready || !row.sha256;
    var read = readLink(it);
    read.textContent = "Read";
    act.appendChild(foot([read, note, back, go]));
  }

  function answerCard(it, act, v) {
    var row = it.row, t = v ? nextTopic(it) : null;
    if (!v) { act.appendChild(el("p", "wbd-what", S.liveAt > 0 ? "Loading question…" : "")); return; }
    if (!t) { act.appendChild(el("p", "wbd-what", "No open question left")); act.appendChild(readLink(it)); return; }
    var choices = t.choices || [];
    var pts = (t.points || []).length > 0;   // [] on a pick-one topic; card-decided plain topics answer per point too
    var send = (a, label) => push(it, "answer", { build: row.open.build, key: t.key, sha256: t.sha256 }, a, label);
    if (t.note && !/^Sources:/.test(t.note)) act.appendChild(el("p", "wbd-what", t.note));
    if (pts) {
      const open = t.points.filter((p) => p.state === "open");
      const list = el("div", "wa-pts");
      open.forEach((p) => {
        var r = el("div", "wa-pt");
        r.appendChild(el("p", null, p.text));
        var n = noteBox("Change it", it, `p:${p.sha256}`);
        var ag = btn("Agree", "wbd-btn--quiet", () => { send({ points: [{ sha256: p.sha256, action: "confirm", words: "" }] }, "Agreed to one point"); });
        var ch = btn("Change", "wbd-btn--quiet", () => {
          var w = n.value.trim();
          if (!w) { needNote(n, "Say what is right instead"); return; }
          send({ points: [{ sha256: p.sha256, action: "answer", words: w }] }, "Changed one point");
        });
        r.appendChild(foot([n, ch, ag]));
        list.appendChild(r);
      });
      act.appendChild(list);
      if (open.length > 1) {
        const all = btn(`Agree to all ${open.length}`, "", () => {
          send({ points: open.map((p) => ({ sha256: p.sha256, action: "confirm", words: "" })) }, `Agreed to ${open.length} points`);
        });
        const f = foot([all]);
        f.classList.add("is-end");
        act.appendChild(f);
      }
      return;
    }
    if (choices.length) {
      choiceBlock(it, act, t.facts || [], choices, null, true, (n, nt) => {
        var c = choiceOf(choices, n);
        return send({ action: "answer", words: pickWords(choices, n, nt) }, c ? `Answered ${c.n}. ${c.label || c.text}` : "Sent your answer");
      });
      return;
    }
    factsInto(act, t.facts || []);
    var cn = noteBox("Change it (optional)", it, "answer");
    var change = btn("Change", "wbd-btn--quiet", () => {
      var w = cn.value.trim();
      if (!w) { needNote(cn, "Say what is right instead"); return; }
      send({ action: "answer", words: w }, "Sent your answer");
    });
    var agree = btn("Agree", "", () => { send({ action: "confirm", words: "" }, "Agreed"); });
    act.appendChild(foot([cn, change, agree]));
  }

  /* A topic line rewritten after his typed words carries four labelled parts (build interview.md "Live answers").
     Split them into his quoted words, the old point, the answer and the proposal, as the Workbench page does
     (his "where is my cards for quotes", 2026-12-10); plain lines stay one list. */
  function factsInto(act, facts) {
    var plain = [];
    facts.forEach((l) => {
      var parts = String(l).split(/(The point said|You wrote|Plain answer|Proposal):\s*/);
      if (parts.indexOf("You wrote") < 0) { plain.push(l); return; }
      var o = {};
      for (let i = 1; i < parts.length; i += 2) o[parts[i]] = parts[i + 1].trim();
      var box = el("div", "wa-rw");
      [["You said", "You wrote", "wa-said"], ["The point said", "The point said", "wa-old"],
       ["Claude's answer", "Plain answer", "wa-old"], ["Now proposed", "Proposal", "wa-old"]].forEach((r) => {
        if (!o[r[1]]) return;
        var b = el("div", r[2]);
        b.appendChild(el("p", "wa-rw-lab", r[0]));
        b.appendChild(el("p", null, o[r[1]]));
        box.appendChild(b);
      });
      act.appendChild(box);
    });
    if (plain.length) {
      const ul = el("ul", "wa-prop");
      plain.forEach((l) => { ul.appendChild(el("li", null, l)); });
      act.appendChild(ul);
    }
  }

  /* A pick-one question: its other lines (a topic's `facts`, a held mark's `ask`) above the server's
     choices as radio buttons, then a note and Send. onSend(number or null, note). */
  function choiceBlock(it, act, facts, choices, label, ready, onSend) {
    if (label) act.appendChild(el("p", "wbd-meta", label));
    factsInto(act, facts);
    var picked = null, chs = el("div", "wa-choices");
    chs.setAttribute("role", "radiogroup");
    choices.forEach((c) => {
      var b = el("button", `wa-ch${c.rec ? " is-rec" : ""}`);
      b.type = "button"; b.setAttribute("role", "radio"); b.setAttribute("aria-checked", "false");
      b.disabled = !ready;
      var top = el("span", "wa-ch-top");
      top.appendChild(el("b", null, `${c.n}. ${c.label || c.text}`));
      if (c.rec) top.appendChild(el("span", "wa-rec", "Recommended"));
      b.appendChild(top);
      if (c.label && c.text) b.appendChild(el("span", "wa-why", c.text));
      b.addEventListener("click", () => {
        picked = picked === c.n ? null : c.n;
        Array.prototype.forEach.call(chs.children, (x) => { x.setAttribute("aria-checked", String(x === b && picked != null)); });
      });
      chs.appendChild(b);
    });
    act.appendChild(chs);
    var note = noteBox("Note, or say it your way", it, "note");
    var go = btn("Send", "", () => {
      var nt = note.value.trim();
      if (picked == null && !nt) { needNote(note, "Pick one, or say it your way"); return; }
      onSend(picked, nt);
    });
    go.disabled = !ready;
    act.appendChild(foot([note, go]));
  }

  function markCard(it, act, ready) {
    var m = it.mark, item = { session: it.session, n: m.n };
    if (m.comment) act.appendChild(el("p", "wbd-what", (m.by === "claude" ? "You asked (Claude marked): " : "You marked: ") + m.comment));
    var pair = el("div", "wa-ba");
    [["crop", "Before"], ["after", "After"]].forEach((x) => {
      if (!m[x[0]]) return;
      var f = el("figure"), img = el("img");
      img.alt = x[1]; img.loading = "lazy"; img.src = m[x[0]];
      f.appendChild(img); f.appendChild(el("figcaption", null, x[1]));
      pair.appendChild(f);
    });
    if (pair.childNodes.length) act.appendChild(pair);
    if ((m.choices || []).length) {
      // Claude set it aside with a question: a numbered pick, recorded as a send-back (the walk card's AskChoices words)
      return choiceBlock(it, act, m.ask || [], m.choices, "Claude asks", ready, (n, nt) => push(it, "mark", item, { verdict: "send_back", reply: n == null ? nt : n + (nt ? `, ${nt}` : "") }, `Answered mark ${m.n}`));
    }
    if (m.fix_note) act.appendChild(el("p", "wbd-fix", m.fix_note));
    var note = noteBox("What is still off", it, "back");
    var shut = btn("Close", "", () => { push(it, "mark", item, { verdict: "close", reply: "" }, `Closed mark ${m.n}`); });
    var back = btn("Send back", "wbd-btn--quiet", () => {
      var nt = note.value.trim();
      if (!nt) { needNote(note, "Say what is still off, then Send back"); return; }
      push(it, "mark", item, { verdict: "send_back", reply: nt }, `Sent back mark ${m.n}: ${nt}`);
    });
    shut.disabled = back.disabled = !ready;
    act.appendChild(foot([note, back, shut]));
    act.appendChild(el("p", "wbd-meta wbd-right", "Close · removes its files"));
  }

  window.WBDrawer = { open: open, close: close, islandDone: islandDone };
})();
