// The Hub's outer page: keeps each page alive in its own frame, switches between them, and owns the
// address bar and Back and Forward. templates/shell.html loads it; shell.py says who gets that page.
//
// Every page in a frame calls hubShellAdopt(window) first thing in its <head> (app.py's shared head
// scripts), before any of its own code. From then on:
//   pushState and replaceState change the frame's own address in place, and the step is added out here.
//     A frame's own steps would stay in the browser's list after the frame is dropped: a dead Back press.
//   a link, location.href = or location.hash = is caught by the browser's "navigate" event, so no page
//     had to be rewritten. A browser without that event (Safari before 26.2) gets plain pages.
//   a frame not on screen says it is hidden, and its repeating timers wait until it is shown.
//   a reload fetches the page live first and swaps it in once it has drawn, so the old one stays up meanwhile.
(() => {
  const PAGES = window.HUB_SHELL_PAGES.map((p) => new RegExp(p));
  const PHONE = /iPhone|iPod|Android.*Mobile/.test(navigator.userAgent);
  const KEEP = PHONE ? 2 : 8;
  const MAPS = /^\/(food|trips)\//;       // maps hold the most memory: on the phone they go when left
  const AHEAD_MS = 80;
  const line = document.getElementById("line"), icon = document.getElementById("icon");

  // {el, w, doc, url, st, t0, shown, ready, broken, over, saves, holds, typed, due, used, old, last}, least recently
  // shown first. used: he has pressed, typed or scrolled in it since it came up. old: the Hub has a newer version.
  // doc names one loaded page: steps made by the same page carry the same doc, so Back moves it in place.
  const frames = [];
  let active = null;                      // on screen
  let pending = null;                     // asked for, not drawn yet; the address bar already names it
  let ahead = null;                       // loaded on a hunch, not asked for yet
  let fresh = null;                       // a newer version of the page on screen, loading behind it

  const clock = () => performance.timeOrigin + performance.now();
  // One leading slash: "//other.site/" as a frame's address is another host, not a page of the Hub.
  const rel = (u) => u.pathname.replace(/^\/\/+/, "/") + u.search + u.hash;
  const pathOf = (url) => url.split(/[?#]/)[0];
  const listed = (u) => u.origin === location.origin && PAGES.some((re) => re.test(u.pathname));
  // The pins say "/workbench", which the Hub would answer by sending the browser to "/workbench/".
  const page = (url) => {
    const u = new URL(url, location.href), whole = new URL(u);
    whole.pathname += "/";
    return !listed(u) && listed(whole) ? whole : u;
  };
  const current = () => pending || active;
  const find = (path) => frames.findLast((f) => pathOf(f.url) === path && !f.broken);
  const tell = (f, type) => f.w?.document.dispatchEvent(new f.w.Event(type));

  // ---- the address bar and the browser's list of steps
  function record(f, replace) {
    history[replace ? "replaceState" : "pushState"]({ hub: 1, doc: f.doc, st: f.st }, "", f.url);
  }
  // the page's own address, without adding a step to the browser's list
  const setAddress = (f, st, url) => f.w.History.prototype.replaceState.call(f.w.history, st, "", url);
  function step(f, url, st, replace) {
    setAddress(f, st, url ?? f.w.location.href);
    f.url = rel(f.w.location);
    f.st = st;
    if (f === current()) record(f, replace);
  }
  // Back or Forward to a step this very page made
  function place(f, url, st) {
    f.st = st;
    if (!f.w) { f.url = url; f.el.src = url; return; }
    const from = f.w.location.href, hash = f.w.location.hash;
    setAddress(f, st, url);
    f.url = url;
    f.w.dispatchEvent(new f.w.PopStateEvent("popstate", { state: f.w.history.state }));
    if (f.w.location.hash !== hash) f.w.dispatchEvent(new f.w.HashChangeEvent("hashchange", { oldURL: from, newURL: f.w.location.href }));
  }

  function onNavigate(f, e) {
    const to = e.destination, replace = e.navigationType === "replace";
    if (e.navigationType === "reload" && e.cancelable && f === active) {
      e.preventDefault();
      return reload(f);
    }
    if ((!replace && e.navigationType !== "push") || !e.cancelable || e.downloadRequest != null || e.formData) return;
    if (to.sameDocument) {
      if (replace) return;                // its own replaceState, or a # that adds no step: see hashchange
      e.preventDefault();
      f.w.location.replace(to.url);
      f.url = rel(f.w.location);
      f.st = null;
      if (f === current()) record(f, false);
      return;
    }
    // A page nobody is looking at may not take the screen, nor may the one still up move itself
    // while the next loads. A press on that one is a change of mind, and wins.
    if (f !== pending && (f !== active || (pending && replace))) return e.preventDefault();
    e.preventDefault();
    // Mark mode rides on real page loads: it reopens itself on the next page (marks.js).
    if (f.w.document.documentElement.classList.contains("mk-inpage")) return location.assign(to.url);
    go(to.url, replace);
  }

  // ---- frames
  function build(url, { st = null, doc = Math.random().toString(36).slice(2), over = null } = {}) {
    const el = document.createElement("iframe");
    const f = { el, w: null, doc, url, st, over, t0: clock(), shown: true, ready: false, broken: false, saves: 0, holds: new Set(), typed: new Map(), due: new Set(), used: false, old: false, last: null };
    el.allowFullscreen = true;
    el.referrerPolicy = "origin";                       // how sw.js knows this frame from a preview of the same page
    el.className = "under";
    el.addEventListener("load", () => {
      let w = null;
      try { w = el.contentWindow.document && el.contentWindow; } catch {}
      if (!w) { f.w = null; f.broken = true; }          // the browser's own error page
      else if (!w.hubShell) adopt(w);                   // a page without the shared head scripts
      drawn(f);
    });
    frames.push(f);
    el.src = url;
    document.body.append(el);
    return f;
  }
  function drop(f) {
    const i = frames.indexOf(f);
    if (i < 0) return;
    frames.splice(i, 1);
    if (f === ahead) ahead = null;
    if (f === pending) pending = null;
    if (f === fresh) fresh = null;
    f.el.remove();
  }
  const value = (el) => el.value ?? el.textContent;
  // unsaved typing, or a save still on its way: never dropped
  const busy = (f) => f.saves > 0 || f.holds.size > 0 || [...f.typed].some(([el, was]) => el.isConnected && value(el) !== was);
  function prune() {
    const spare = frames.filter((f) => f !== active && f !== pending && f !== ahead && f !== fresh && !busy(f));
    for (let n = frames.length - (ahead ? 1 : 0) - (fresh ? 1 : 0) - KEEP; n > 0 && spare.length; n--) drop(spare.shift());
  }

  function hide(f) {
    if (f.broken || (PHONE && MAPS.test(f.url) && !busy(f))) return drop(f);
    f.shown = f.used = false;
    f.el.className = "";
    f.last?.removeAttribute("data-going");
    // No old balance may flash when it comes back; the page's next live read fills each figure again.
    f.w?.document.querySelectorAll(".hub-money").forEach((m) => { m.dataset.held = "wait"; });
    tell(f, "hub-leave");
    tell(f, "visibilitychange");
  }
  function wake(f) {
    if (f.shown) return;
    f.shown = true;
    tell(f, "visibilitychange");
    const due = [...f.due];
    f.due.clear();
    for (const run of due) run();
  }
  function show(f) {
    const old = active, over = f.over;
    if (fresh && fresh !== f) drop(fresh);
    pending = fresh = null;
    f.over = null;
    active = f;
    frames.push(frames.splice(frames.indexOf(f), 1)[0]);
    f.el.className = "on";
    wake(f);
    if (over && over !== f) drop(over);
    if (old && old !== f && old !== over) hide(old);
    if (line.className === "go") line.className = "done";
    face(f);
    f.w?.focus();
    prune();
    if (f.old) renew(f);
  }
  // tab title and icon follow the page on screen
  function face(f) {
    if (f !== active || !f.w) return;
    document.title = f.w.document.title;
    const link = f.w.document.querySelector('link[rel~="icon"]');
    if (link && icon.href !== link.href) icon.href = link.href;
  }
  function drawn(f) {
    if (f.ready) return;
    f.ready = true;
    if (f === pending) show(f);
    else if (f === fresh) {
      const now = f.over;
      if (now !== active || now.used || busy(now) || pending || f.url !== now.url) return drop(f);
      [f.doc, f.st] = [now.doc, now.st];                // the same step in the browser's list
      show(f);
    }
  }
  // The Hub has a newer version of this page: load it behind and switch, unless he has started using this one.
  // Then it waits for the next time he opens the page (go).
  function renew(f) {
    f.old = true;
    if (f !== active || fresh || pending || f.used || busy(f)) return;
    fresh = build(f.url, { st: f.st, over: f });
    fresh.shown = false;
    fresh.el.className = "";
  }
  // Ask for the page live, which also replaces its kept copy, then load it over the old one.
  // With the Hub out of reach the kept copy comes back instead.
  const live = (url) => fetch(url, { cache: "no-cache" }).then((r) => r.arrayBuffer()).catch(() => {});
  async function reload(f) {
    const t0 = clock();
    run();
    await live(f.url);
    if (f !== active || pending) return;
    const n = build(f.url, { st: f.st, doc: f.doc, over: f });
    n.t0 = t0;
    settle(n, true);
  }
  navigator.serviceWorker?.addEventListener("message", (e) => {
    if (!e.data?.hubNewer) return;
    for (const f of [...frames]) if (f !== fresh && f.url.split("#")[0] === rel(new URL(e.data.hubNewer))) {
      if (e.data.moved) f.used = false;                 // signed out: the frame that comes next says so
      renew(f);
    }
  });

  // the thin line, from its start for a second press
  function run() {
    line.className = "";
    void line.offsetWidth;
    line.className = "go";
    if (performance.now() - (active?.pressed ?? -1e9) < 1000) active.last?.setAttribute("data-going", "");
  }

  // make f the page he asked for: at once if it is ready, else the old page stays up under the line
  function settle(f, replace) {
    if (pending && pending !== f) drop(pending);
    if (f === ahead) ahead = null;
    pending = f;
    record(f, replace);
    if (!f.ready) {
      f.el.className = "under";
      wake(f);
      run();
      return;
    }
    const timing = f === active ? null : f.w?.hubTiming;
    show(f);
    timing?.open(pathOf(f.url), f.t0 - f.w.performance.timeOrigin);
    timing?.live();
  }

  // ---- going somewhere
  function go(url, replace = false) {
    const t0 = clock(), u = page(url), want = rel(u);
    if (!listed(u)) return replace ? location.replace(u) : location.assign(u);
    let f = find(u.pathname);
    if (f && f === pending && f.url === want) return;
    // A page he left comes back as he left it. The page he is on, or an address that asks for
    // something else on it, loads fresh, as a browser would.
    // One loaded ahead is only for the very address it was loaded for: the Calendar opens the event a link names
    // and then drops it from its address.
    const bare = !u.search && !u.hash, early = f && f === ahead;
    if (f?.old && f !== current() && !busy(f)) f = build(bare && !early ? f.url : want, { over: f });
    else if (f && f !== current() && (early ? f.asked === want : bare || f.url === want)) f.t0 = t0;
    else if (f && !early && f !== current() && f.w && u.hash && u.pathname + u.search === f.url.split("#")[0]) {
      f.t0 = t0;
      f.url = want;                       // before the page hears of it, so hashchange below adds nothing
      f.st = null;
      f.w.location.replace(want);
    } else f = build(want, { over: f });
    settle(f, replace);
  }
  function loadAhead(url) {
    const u = page(url);
    if (!listed(u) || find(u.pathname)) return;
    if (ahead) drop(ahead);
    ahead = build(rel(u));
    ahead.asked = rel(u);
    ahead.shown = false;
    ahead.el.className = "";
  }
  addEventListener("popstate", (e) => {
    const url = rel(location), s = e.state?.hub ? e.state : { doc: undefined, st: null };
    if (fresh) drop(fresh);
    let f = frames.find((x) => x.doc === s.doc);
    if (f) { if (f.url !== url || JSON.stringify(f.st) !== JSON.stringify(s.st)) place(f, url, s.st); }
    else f = frames.findLast((x) => x.url === url && x !== ahead && !x.broken) || build(url, { st: s.st, doc: s.doc, over: find(location.pathname) });
    f.t0 = clock();
    settle(f, true);
  });

  // ---- inside each frame, before its page's own code
  function adopt(w) {
    const f = frames.find((x) => x.el === w.frameElement);
    if (!f) return;                       // a preview or a page saving itself for the phone
    if (w.location.pathname === "/login") return location.replace("/login");
    f.w = w;
    if (f.ready) f.t0 = w.performance.timeOrigin;       // a second page in the same frame starts its own clock
    f.used = false;
    f.last = null;
    f.typed.clear();
    f.holds.clear();
    f.due.clear();
    f.saves = 0;
    if (f.st !== null && w.history.state === null) setAddress(f, f.st, w.location.href);
    if (f.url !== rel(w.location)) {      // the server sent it somewhere else
      f.url = rel(w.location);
      if (f === current()) record(f, true);
    }

    w.history.pushState = (st, _, url) => step(f, url, st, false);
    w.history.replaceState = (st, _, url) => step(f, url, st, true);
    w.navigation.addEventListener("navigate", (e) => onNavigate(f, e));
    // a # that changed without asking: a script moving it before any press, which adds no step
    w.addEventListener("hashchange", () => {
      if (f.url === rel(w.location)) return;
      f.url = rel(w.location);
      f.st = w.history.state;
      if (f === current()) record(f, true);
    });

    const D = w.Document.prototype, tabHidden = Object.getOwnPropertyDescriptor(D, "hidden").get;
    Object.defineProperty(w.document, "hidden", { configurable: true, get: () => !f.shown || tabHidden.call(w.document) });
    Object.defineProperty(w.document, "visibilityState", { configurable: true, get: () => (w.document.hidden ? "hidden" : "visible") });
    const repeat = w.setInterval;
    w.setInterval = (fn, ms, ...args) => {
      if (typeof fn !== "function") return repeat.call(w, fn, ms);
      const run = () => fn.apply(w, args);
      return repeat.call(w, () => (f.shown ? run() : f.due.add(run)), ms);
    };

    w.document.addEventListener("beforeinput", (e) => {
      const t = e.target;
      if (t instanceof w.Element && !f.typed.has(t)) f.typed.set(t, value(t));
    }, true);

    for (const type of ["pointerdown", "keydown", "wheel", "touchmove"]) w.addEventListener(type, () => { f.used = true; }, { capture: true, passive: true });
    w.addEventListener("click", (e) => {
      f.last?.removeAttribute("data-going");
      f.last = e.target.closest?.("a,button,[role=link]");
      f.pressed = performance.now();
    }, true);

    let rest;
    const link = (e) => e.target.closest?.("a[href]");
    w.document.addEventListener("pointerover", (e) => {
      clearTimeout(rest);
      const a = e.pointerType === "mouse" && link(e);
      if (a) rest = setTimeout(() => loadAhead(a.href), AHEAD_MS);
    }, { passive: true });
    w.document.addEventListener("touchstart", (e) => { const a = link(e); if (a) loadAhead(a.href); }, { passive: true });

    w.hubShell = {
      go: (url) => go(new URL(url, w.document.baseURI).href),
      step: (url, st = null, replace = false) => step(f, url, st, replace),
      ahead: (url) => loadAhead(new URL(url, w.document.baseURI).href),
      state: (saves) => { f.saves = saves; },                          // how many saves are on their way
      hold: (reason) => { f.holds.add(reason); return () => f.holds.delete(reason); },
      t0: () => (f.shown ? Math.min(0, f.t0 - w.performance.timeOrigin) : 0),   // when he asked for it, on the page's own clock
    };
    // Its scripts have run and one frame has passed: the page's layout is up, so the switch shows no blank.
    w.document.addEventListener("DOMContentLoaded", () => {
      face(f);
      new w.MutationObserver(() => face(f)).observe(w.document.head, { childList: true, subtree: true, characterData: true, attributes: true });
      w.requestAnimationFrame(() => w.requestAnimationFrame(() => drawn(f)));
    });
  }
  window.hubShellAdopt = adopt;

  // ---- start on the page this address names
  const first = new URL(location.href);
  if (first.pathname === "/shell") first.pathname = "/";
  first.searchParams.delete("shell");
  const was = history.state?.hub ? history.state : null;
  const start = () => {
    const f = build(rel(first), was ? { st: was.st, doc: was.doc } : {});
    f.t0 = performance.timeOrigin;
    settle(f, true);
  };
  if (performance.getEntriesByType("navigation")[0]?.type === "reload") { run(); live(rel(first)).then(start); }
  else start();
  window.hubShellUp = true;
  // light or dark chosen in a page
  addEventListener("storage", (e) => { if (e.key === "hub.surface" && e.newValue) document.documentElement.dataset.surface = e.newValue; });
})();
