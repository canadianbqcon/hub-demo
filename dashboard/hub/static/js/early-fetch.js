// Start a page's data requests while its HTML is still parsing.
//
// Every Hub page asks for its data from deferred JSX, so the "loading…" state
// waited on the scripts first: 100 to 960 ms on localhost (home was the worst)
// before the first /api/ request even left. This script runs from the <head>,
// replays the same-origin JSON GETs this page made during its last load, and
// hands each in-flight request to the page's own fetch() of the same URL.
//
// This is a live request started earlier, never a saved copy, so it keeps the
// network-first rule in CLAUDE-hub-offline.md: the page only ever sees an answer
// the server gave on this load. A replayed request nobody claims is closed;
// a failed one makes the page's fetch go to the network as it always did.
//
// ponytail: learns the list from the last load instead of a per-page manifest,
// so no list drifts out of step with the pages. Ceiling: a URL that changes
// every load is replayed once for nothing; add an exclusion if one ever does.
(() => {
  // True for a page he is looking at in its own right: a browser tab, or a frame of the Hub's outer page
  // (hub-shell.js). False in a preview, the phone view and a page saving itself for the phone.
  window.hubTop = () => window.top === window || !!window.hubShell;
  if (!window.fetch || !window.Promise || window.__hubEarly) return;
  window.__hubEarly = true;
  // the hash too: a tabbed page (/finances/#earnings) asks for different data per tab, so a
  // path-only key replayed Overview's reads into an Earnings load. ponytail: one list per hash
  // seen; a hash that changes every load (an anchor id) leaves a stale key of at most 8 URLs
  var KEY = `hub-early:${location.pathname}${location.search}${location.hash || ""}`;
  var MAX = 8;              // replays per page, so a chatty page cannot fan out
  var LEARN_MS = 15000;     // only fetches made this soon after load are "load" fetches
  var ADOPT_MS = 6000;      // a replay unclaimed by then is not this load's request
  var t0 = Date.now();
  var native = window.fetch.bind(window);
  var inflight = {};        // path -> { answer, ac }; a claimed one leaves the list, so closing never touches it
  // closed, not only forgotten: an answer nobody reads stays open in the browser for as long as the page does
  function dropReplays() {
    Object.keys(inflight).forEach((path) => { inflight[path].ac.abort(); });
    inflight = {};
  }
  var learned = [];
  var wrote = false;
  var quiet = !!window.hubShell && document.hidden;   // loaded ahead and maybe thrown away: use the list, leave it as it is

  function sameOriginPath(input) {
    var raw = typeof input === "string" ? input : input?.url;
    if (!raw) return null;
    try {
      // baseURI, not location: Forge pages set <base href="/forge/"> and fetch
      // "api/stats" from /forge/c/X/role/build, so location learned a URL that 404s
      const u = new URL(raw, document.baseURI || location.href);
      if (u.origin !== location.origin || u.pathname.indexOf("/api/") < 0) return null;
      return u.pathname + u.search;
    } catch { return null; }
  }

  function plainGet(input, init) {
    var method = (init?.method) || (typeof input === "object" && input.method) || "GET";
    return method.toUpperCase() === "GET" && !(init?.body);
  }

  function remember(path, resp) {
    if (quiet || wrote || Date.now() - t0 > LEARN_MS || learned.length >= MAX || learned.indexOf(path) >= 0) return;
    var ctype = (resp.headers.get("Content-Type") || "").split(";")[0];
    if (!resp.ok || ctype !== "application/json") return;
    learned.push(path);
    try { localStorage[KEY] = JSON.stringify(learned); } catch {}
  }

  var list = [];
  // Read then cleared: the list is rebuilt from this load alone, so a URL the
  // page stopped asking for falls out the next time round.
  try {
    list = JSON.parse(localStorage[KEY] || "[]").slice(0, MAX);
    if (!quiet) localStorage.removeItem(KEY);
  } catch {}
  list.filter((p) => typeof p === "string" && p.charAt(0) === "/" && p.charAt(1) !== "/").forEach((path) => {
    var ac = new AbortController();
    inflight[path] = { ac: ac, answer: native(path, { credentials: "same-origin", signal: ac.signal }).catch(() => null) };
  });
  if (Object.keys(inflight).length) setTimeout(dropReplays, ADOPT_MS);

  // A 409 carrying {wheel, error} means this machine lacks the wheel (wheel/routes.py):
  // one shared toast says so, on every page. Reads a clone so the page still gets its body.
  var toastTimer;
  function wheelToast(text) {
    if (!document.body) return;
    var old = document.querySelector(".hub-toast[data-wheel]");
    if (old) old.remove();
    clearTimeout(toastTimer);
    var el = document.createElement("div");
    el.className = "hub-toast";
    el.setAttribute("data-wheel", "");
    el.setAttribute("role", "alert");
    el.textContent = text;
    document.body.appendChild(el);
    toastTimer = setTimeout(() => { el.remove(); }, 6000);
  }
  // A save that waits (header X-Hub-Waiting, wheel/offline.py) says where it is; names from the wheel state.
  function waitToast() {
    var s = window.hubWheel && window.hubWheel.state;
    var me = s && s.me_label ? "this " + s.me_label : "this machine";
    var holder = s && s.holder_label ? "the " + s.holder_label : "the machine with the wheel";
    wheelToast("Saved on " + me + ". It goes to " + holder + " when it is reachable.");
  }
  function watch409(p) {
    return p.then((r) => {
      if (r && r.ok && r.headers && r.headers.get("X-Hub-Waiting")) waitToast();
      if (r && r.status === 409) {
        try {
          r.clone().json().then((b) => {
            if (b?.wheel && typeof b.error === "string") wheelToast(b.error);
          }).catch(() => {});
        } catch {}
      }
      return r;
    });
  }

  // For the save queue (hub-save.js): it sends through the browser's own fetch, so it asks for the notices itself.
  window.hubFetch = { native: native, wheel: wheelToast, waiting: waitToast, wrote: () => { wrote = true; dropReplays(); } };

  window.fetch = (input, init) => {
    var get = plainGet(input, init);
    // A write means any later read must see it, so a replay still waiting would
    // be an answer from before the edit. Same for one claimed long after load.
    // Reads after a write depend on it, so they are not learned either (the jc
    // sweep follows a run POST and would be replayed for nothing every load).
    if (!get) wrote = true;
    if (!get || Date.now() - t0 > ADOPT_MS) dropReplays();
    var path = get && sameOriginPath(input);
    // A background write (header X-Hub-Background) refused for the wheel stays quiet: nobody pressed save.
    if (!path) return init?.headers?.["X-Hub-Background"] ? native(input, init) : watch409(native(input, init));
    var early = inflight[path];
    delete inflight[path];
    var p = early
      ? early.answer.then((r) => r || native(input, init))
      : native(input, init);
    return watch409(p.then((r) => { remember(path, r); return r; }));
  };
})();
