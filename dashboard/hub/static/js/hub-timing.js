// Time every page open and every press as Sam uses the Hub, and send the figures to the slow list
// (speed/api.py), which keeps the ones over his limits with where the time went.
//
// A press runs from the click to the frame after the first screen change. A page open runs from the
// navigation to the frame after the first data answer reached the page. The split comes from the
// browser's own request timings plus the Server-Timing header on every Hub answer (app.py):
//   hub  how long the Hub worked on it
//   up   how long that Hub had been listening; shorter than the wait means the wait began before a restart
//   boot which run of the Hub answered; a run seen before with an older `up` is a kept copy's old header
// Clocks on the two machines are never compared. Time nobody accounts for is stored as "unknown".
//
// Loads after early-fetch.js, so it sees the page's own requests and not the replayed ones.
//
// ponytail: any screen change after a press is taken for the press's own, so a clock ticking in the same
// instant can hide a slow press. Tag the pressed element's own region if that ever shows up in practice.
(() => {
  const path = location.pathname;
  // A page in a frame of the Hub's outer page is timed too, from the press that asked for it.
  if (window.hubTiming || (top !== self && !window.hubShell) || path === "/login" || path.startsWith("/public/")) return;
  // Driven browsers (checks, screenshots) would fill his list with their own timings; a check that wants
  // them sets __hubTimingOn before the page loads.
  if (navigator.webdriver && !window.__hubTimingOn) return;

  const QUEUE = "hub-timing-queue", SEEN = "hub-timing-seen", BOOTS = "hub-timing-boots";
  const EMPTY_MS = 2000;      // a press with no change and no request by then did nothing
  const GIVE_UP_MS = 120000;
  const device = /iPhone|iPod|Android.*Mobile/.test(navigator.userAgent) ? "phone" : "pc";
  const now = () => performance.now();
  const load = (key, empty) => { try { return JSON.parse(localStorage[key]) || empty; } catch { return empty; } };
  const store = (key, v) => { try { localStorage[key] = JSON.stringify(v); } catch {} };
  try { performance.setResourceTimingBufferSize(1500); } catch {}

  // ---- the queue: written first, sent after, so a record made while the Hub is down waits for the next load
  function add(rec) {
    const q = load(QUEUE, []);
    if (q.length < 200) { q.push({ device, page: path, ...rec }); store(QUEUE, q); }
    clearTimeout(add.timer);
    add.timer = setTimeout(flush, 3000);
  }
  // XMLHttpRequest, because early-fetch.js reads any fetch() POST as the page saving something
  const post = (records) => new Promise((done) => {
    const x = new XMLHttpRequest();
    x.open("POST", "/speed/api/record");
    x.setRequestHeader("Content-Type", "application/json");
    x.onloadend = () => done(x.status);
    x.send(JSON.stringify({ records }));
  });
  async function send() {
    const q = load(QUEUE, []);
    if (!q.length) return;
    const status = await post(q);
    // 400 means the Hub will never take it; anything else unsent waits
    if (status === 200 || status === 400) store(QUEUE, load(QUEUE, []).slice(q.length));
  }
  // one tab at a time, or two tabs send the same queue
  const flush = () => (navigator.locks ? navigator.locks.request("hub-timing", send) : send()).catch(() => {});

  // ---- the Server-Timing header
  const boots = load(BOOTS, {});            // run of the Hub -> the largest `up` seen from it, before this page
  const latest = { ...boots };
  function header(list) {                   // [{name, duration, description}] or the raw header text
    if (typeof list === "string") {
      list = list.split(",").map((p) => ({ name: p.trim().split(";")[0], duration: +(/dur=([\d.]+)/.exec(p) || [])[1],
        description: (/desc="([^"]*)"/.exec(p) || [])[1] }));
    }
    const by = Object.fromEntries((list || []).map((t) => [t.name, t]));
    return by.hub && by.boot && by.up ? { hub: by.hub.duration, boot: by.boot.description, up: by.up.duration } : null;
  }
  function note(h) {
    if (!h || h.up <= (latest[h.boot] || 0)) return;
    latest[h.boot] = h.up;
    const all = { ...load(BOOTS, {}) };
    all[h.boot] = Math.max(h.up, all[h.boot] || 0);
    store(BOOTS, Object.fromEntries(Object.entries(all).slice(-10)));
  }

  // One request as stretches of time: waited out a restart, then the Hub worked, then the network.
  function stretches({ start, head, end, h }, before, isFile) {
    if (!h) return [[start, end, "network"]];
    // the browser's own store handed it over: a script costs nothing worth naming, a page or answer is a mystery
    if (h.up <= (before[h.boot] || 0)) return isFile ? [] : [[start, end, "unknown"]];
    const restart = h.up < head - start ? head - start - h.up : 0;
    const work = Math.min(h.hub, head - start - restart);
    const a = start + restart;
    return [[start, a, "restart"], [a, a + work, "server"], [a + work, end, "network"]];
  }
  const ORDER = ["restart", "server", "network", "unknown"];
  // Every moment from t0 to t1 goes to the first cause in ORDER that covers it, else to the browser.
  function split(t0, t1, pieces) {
    const live = pieces.filter(([a, b]) => b > t0 && a < t1 && b > a);
    const cuts = [t0, t1, ...live.flatMap(([a, b]) => [a, b]).filter((x) => x > t0 && x < t1)].sort((x, y) => x - y);
    const parts = { restart: 0, server: 0, network: 0, browser: 0, unknown: 0 };
    for (let i = 1; i < cuts.length; i++) {
      const mid = (cuts[i - 1] + cuts[i]) / 2;
      const on = live.filter(([a, b]) => a <= mid && mid < b).map((p) => p[2]);
      parts[ORDER.find((c) => on.includes(c)) || "browser"] += cuts[i] - cuts[i - 1];
    }
    delete parts.unknown;                   // the Hub works it out from the total
    return parts;
  }

  // ---- the page's own requests
  const reqs = [];                          // {url, start, head, h, api}
  const BAR = /^\/(notify|wheel|workbench|speed|marks)\/|^\/api\/pins/;   // the top bar's, on every page
  const home = path.split("/")[1];
  const inner = window.fetch;
  window.fetch = function (input, init) {
    let u;
    try { u = new URL(input?.url || input, document.baseURI); } catch {}
    if (!u || u.origin !== location.origin) return inner.apply(this, arguments);
    const method = (init?.method || input?.method || "GET").toUpperCase();
    const bar = BAR.test(u.pathname) && u.pathname.split("/")[1] !== home;
    const r = { url: u.href, start: now(), head: 0, before: { ...latest }, get: method === "GET", api: !bar && u.pathname.includes("/api/") };
    // A press's requests are the ones it started, the bar's polls included if it was the bar that was pressed.
    reqs.push(r);
    if (reqs.length > 300) reqs.shift();
    const p = inner.apply(this, arguments);
    p.then((resp) => {
      r.head = now();
      r.h = header(resp.headers.get("Server-Timing") || "");
      note(r.h);
      if (r.get && r.api && resp.ok) dataAnswered(r);
    }, () => { r.head = now(); });
    return p;
  };
  // The browser's own figures when it has them: script timings run late when the page is busy.
  function settle(r) {
    const e = performance.getEntriesByName(r.url, "resource").filter((x) => x.startTime <= r.start + 50 && x.responseEnd).pop();
    return e ? { start: e.startTime, head: e.responseStart || e.responseEnd, end: e.responseEnd, h: r.h } : { ...r, end: r.head };
  }

  const drawn = (fn) => requestAnimationFrame(() => {
    const c = new MessageChannel();
    c.port1.onmessage = () => fn(now());
    c.port2.postMessage(0);
  });
  const watch = (fn) => {
    const o = new MutationObserver(fn);
    o.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    return o;
  };

  // ---- page opens
  let cur = null;                           // the open being timed
  function open(page, t0) {
    cur?.watch?.disconnect();
    const seen = load(SEEN, []);
    cur = { page, t0, kind: seen.includes(page) ? "open" : "first", hidden: document.hidden };
    if (cur.kind === "first") store(SEEN, [...seen, page].slice(-500));
  }
  function finish(kind, t1) {
    const c = cur;
    if (!c || c[kind] || c.hidden || document.hidden || t1 - c.t0 > GIVE_UP_MS) return;
    c[kind] = true;
    const pieces = [];
    const nav = performance.getEntriesByType("navigation")[0];
    if (nav && c.t0 <= 0) {
      const h = header(nav.serverTiming);
      pieces.push(...stretches({ start: 0, head: nav.responseStart, end: nav.responseEnd, h }, boots, false));
    }
    for (const e of performance.getEntriesByType("resource")) {
      if ((e.initiatorType === "script" || e.initiatorType === "link") && e.startTime >= c.t0 && e.responseEnd && e.responseEnd <= t1) {
        pieces.push(...stretches({ start: e.startTime, head: e.responseStart || e.responseEnd, end: e.responseEnd, h: header(e.serverTiming) }, boots, true));
      }
    }
    if (c.data) pieces.push(...stretches(settle(c.data), boots, false));
    add({ page: c.page, kind: kind === "money" ? "money" : c.kind, total: t1 - c.t0, parts: split(c.t0, t1, pieces) });
  }
  const live = () => drawn((t) => finish("live", t));
  const money = () => drawn((t) => finish("money", t));

  // On a plain page nobody calls live(), so the first change after the first data answer stands for it.
  function dataAnswered(r) {
    const c = cur;
    if (!c || c.data) return;
    c.data = r;
    let done = false;
    const end = (fn) => { if (!done) { done = true; c.watch.disconnect(); fn(); } };
    c.watch = watch(() => end(live));
    setTimeout(() => end(() => finish("live", now())), 1000);   // the answer changed nothing on screen
  }

  // ---- presses
  const PRESSABLE = "button,a[href],summary,select,label,[role=button],[role=tab],[role=menuitem],[role=switch],[role=checkbox],[role=option],input:not([type=text],[type=search],[type=number],[type=email],[type=password],[type=url],[type=tel])";
  const pending = new Set();
  const tick = (el) => (el?.matches?.("label") ? el.control : el);
  function what(el) {
    const box = tick(el);
    if (box?.matches?.("input[type=checkbox],input[type=radio],[role=checkbox],[role=switch]")) return "tick box";
    if (box?.matches?.("select")) return "menu";
    const text = el.getAttribute("aria-label") || el.title || el.textContent || el.value || el.className || el.tagName;
    return String(text).replace(/\s+/g, " ").trim().replace(/\d+/g, "#").slice(0, 60);
  }
  function press(el, t0) {
    const box = tick(el);
    const p = { page: cur?.page || path, action: what(el), t0, from: { ...latest } };
    const flips = box?.matches?.("input[type=checkbox],input[type=radio],select");
    const was = flips && (box.type === "checkbox" || box.type === "radio" ? box.checked : box.value);
    let ended = false;
    p.drop = () => { ended = true; o.disconnect(); removeEventListener("scroll", hit, true); clearInterval(timer); pending.delete(p); };
    const done = () => {
      if (ended) return;
      p.drop();
      drawn((t1) => {
        if (document.hidden) return;
        const mine = reqs.filter((r) => r.start >= t0 - 1 && r.head);
        add({ page: p.page, kind: "press", action: p.action, total: t1 - t0,
          parts: split(t0, t1, mine.flatMap((r) => stretches(settle(r), r.before, false))) });
      });
    };
    const hit = () => done();
    const o = watch(hit);
    addEventListener("scroll", hit, { capture: true, passive: true });
    let quiet = t0;                         // the last moment one of its requests was still running
    const timer = setInterval(() => {
      const mine = reqs.filter((r) => r.start >= t0 - 1 && r.start < t0 + EMPTY_MS);
      if (mine.some((r) => !r.head)) quiet = now();
      if (now() - quiet < EMPTY_MS && now() - t0 < GIVE_UP_MS) return;
      p.drop();
      if (now() - t0 < GIVE_UP_MS) add({ page: p.page, kind: "empty", action: p.action, total: 0 });
    }, 250);
    pending.add(p);
    // A box that flips itself is its own answer; one a page puts back until the save lands is not.
    if (flips) requestAnimationFrame(() => {
      if ((box.type === "checkbox" || box.type === "radio" ? box.checked : box.value) === was) done();
    });
  }
  let lastPress = -1;
  function onPress(e) {
    if (!e.isTrusted || e.timeStamp - lastPress < 5) return;    // a label's click arrives twice
    let el = e.target?.closest?.(PRESSABLE);
    if (e.type === "change") { if (!e.target?.matches?.("select")) return; }
    else if (el?.matches("select")) return;                     // opening the menu; its change is the press
    if (!el && e.target instanceof Element && getComputedStyle(e.target).cursor === "pointer") el = e.target;
    if (!el || el.disabled) return;
    lastPress = e.timeStamp;
    press(el, e.timeStamp);
  }
  addEventListener("click", onPress, true);
  addEventListener("change", onPress, true);
  // Leaving the page or hiding it ends the timing: the next page's open covers a link's wait.
  const dropAll = () => { for (const p of [...pending]) p.drop(); };
  addEventListener("beforeunload", dropAll);
  addEventListener("pagehide", dropAll);
  document.addEventListener("visibilitychange", () => { if (document.hidden) { dropAll(); if (cur) cur.hidden = true; } });

  // ---- a plain page times itself
  open(path, window.hubShell?.t0() ?? 0);
  addEventListener("load", () => setTimeout(() => {
    note(header(performance.getEntriesByType("navigation")[0]?.serverTiming));
    // no data requests: the page came complete, so its first paint is the open
    const paint = performance.getEntriesByName("first-contentful-paint")[0];
    if (cur && !cur.data && !reqs.some((r) => r.get && r.api) && paint) finish("live", paint.startTime);
    flush();
  }, 1500));

  window.hubTiming = { open, live, money, press, add };
})();
