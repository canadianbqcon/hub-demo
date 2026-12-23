// One way to open a page from its last copy: draw what this browser kept, then the live answer.
//
//   const stop = hubRead("/checklists/api/checklists", (data, { kept, at, failed }) => ...)
//
// onData is called with the copy sw.js kept (kept: true, at: when it was asked for) and again with
// the live answer (kept: false). If the live read fails it is called once more with failed: true,
// the copy it has, or null, and error: why, in the server's own words when it gave any.
// stop() ends it; a React effect can return it as it is.
//
// - Money is never old. A field named for that path in money_fields.json arrives as null in a copy,
//   and the page draws a null as a shimmer (hub-money), or a dash once failed is true. A page that adds its
//   figures up sets hubRead.fill = (v) => stand-in once, as Finances does (finances-core.jsx).
// - He leaves a page the outer page keeps alive: it gets a "hub-leave" event and puts hubRead.hold(url, data) on
//   screen, the same data with its money null, until the live read it makes when he comes back.
// - A read never undoes a press. The save queue calls hubRead.saving(true) when a save leaves and
//   saving(false) when it ends. An answer asked for before that is dropped and read again, and a copy
//   older than the section's last save is not drawn.
// - Something he has not opened yet does not wait for that: with nothing to draw and no answer seen on this page
//   there is no press to undo, so it is asked for at once (or said to be out of reach) and read again when the saves land.
// - An answer that carries X-Hub-Kept came from the store, not from the Hub, so it is not live.
//
// hubRead.back(fn) runs fn each time he comes back to this page from another one: a page kept alive reads
// again there. It returns its own stop.
//
// hubRead.state() is { updating, kept }: how many reads show a copy that is still being replaced, and
// the time of the oldest copy whose live read failed. Every change fires "hub-read" on the window.
//
// ponytail: two reads of one address at once are not put in order; the later answer wins, as with fetch.
(() => {
  if (window.hubRead) return;
  const LANDED = `hub-landed:${location.pathname.split("/")[1]}`;
  const FRESHEN = 8;                        // addresses read again after a save, so a busy page cannot fan out
  let saves = 0, moves = 0, ended = 0, timer = 0;
  let waiting = [];
  const asked = new Map();                  // address -> when this page last asked for it, oldest first
  const seen = new Set();                   // addresses the Hub has answered on this page
  const marks = new Map();                  // address -> "updating", or the time of the copy standing in

  // the shared store, so a save in another tab counts too; memory when it is refused (private window)
  const landed = () => { try { return Math.max(ended, +localStorage[LANDED] || 0); } catch { return ended; } };
  const quiet = () => (saves ? new Promise((r) => waiting.push(r)) : Promise.resolve());

  const state = () => {
    const old = [...marks.values()].filter((v) => v !== "updating");
    return { updating: marks.size - old.length, kept: old.length ? Math.min(...old) : null };
  };
  function note(id, v) {
    if (marks.get(id) === v) return;
    if (v === undefined) marks.delete(id); else marks.set(id, v);
    dispatchEvent(new CustomEvent("hub-read", { detail: state() }));
  }

  const heldFields = (path) => (window.HUB_HELD || []).find(([re]) => new RegExp(re).test(path))?.[1];
  // The same value with one field null. "cards.balance" goes through a list by itself; "*" is every key or item.
  // fill turns the value into what stands in for it.
  function blank(v, [key, ...rest], fill) {
    if (!v || typeof v !== "object") return v;
    if (Array.isArray(v) && key !== "*") return v.map((x) => blank(x, [key, ...rest], fill));
    const c = Array.isArray(v) ? [...v] : { ...v };
    for (const k of key === "*" ? Object.keys(v) : [key]) if (Object.hasOwn(v, k)) c[k] = rest.length ? blank(v[k], rest, fill) : fill(v[k]);
    return c;
  }
  const hold = (path, data, fill = hubRead.fill || (() => null)) => (heldFields(path) || []).reduce((d, f) => blank(d, f.split("."), fill), data);
  // In localStorage a figure is 1 or -1 and a text is empty: a page can still tell a minus from a plus and a missing figure from a held one.
  const bare = (v) => (typeof v === "number" ? (v < 0 ? -1 : 1) : typeof v === "string" ? "" : null);
  async function lastCopy(id) {
    try {
      const r = await caches.match(id, { ignoreVary: true });
      if (!r) return null;
      const data = await r.json();
      return { data, at: +r.headers.get("X-Hub-Kept") || Date.parse(r.headers.get("Date")) || 0 };
    } catch { return null; }                // no store on a plain http address, or a copy that is not JSON
  }
  // The worker's store takes 0.1 to 0.3 s to hand a copy over while a page opens, so what a page opens with is
  // kept in localStorage too, money already blank: that answers at once. Only what the worker also keeps.
  const NEAR = "hub-copy:", OPENING = 5000, ONE = 3e5, ALL = 25e5;       // characters; the browser allows 5 million in all
  const near = (id) => {
    try {
      const s = localStorage[NEAR + id], cut = s.indexOf("|");
      return { data: JSON.parse(s.slice(cut + 1)), at: +s.slice(0, cut) };
    } catch { return null; }
  };
  const handed = new Map();                  // address -> what last() gave the page's first draw, so hubRead need not parse and blank it again
  async function keepNear(id, text, at) {
    handed.delete(id);
    try {
      if (!(await caches.match(id, { ignoreVary: true }))) return;
      const path = id.split("?")[0], s = `${at}|${heldFields(path) ? JSON.stringify(hold(path, JSON.parse(text), bare)) : text}`;
      delete localStorage[NEAR + id];
      if (s.length > ONE) return;
      const old = Object.keys(localStorage).filter((k) => k.startsWith(NEAR)).sort((a, b) => parseInt(localStorage[a], 10) - parseInt(localStorage[b], 10));
      let sum = old.reduce((n, k) => n + localStorage[k].length, s.length);
      while (sum > ALL && old.length) { const k = old.shift(); sum -= localStorage[k].length; delete localStorage[k]; }
      localStorage[NEAR + id] = s;
    } catch {}                              // full or refused: the worker's store still has it
  }
  async function live(id, say) {
    const at = Date.now();
    asked.delete(id);
    asked.set(id, at);
    try {
      const r = await fetch(id);
      if (r.headers.get("X-Hub-Kept")) return null;
      if (!r.ok) { say?.((await r.json().catch(() => null))?.error || `The Hub answered with an error (HTTP ${r.status}).`); return null; }
      const text = await r.text(), data = JSON.parse(text);
      seen.add(id);
      if (performance.now() < OPENING || near(id)) setTimeout(keepNear, 1000, id, text, at);
      return { data };
    } catch { return null; }
  }

  function hubRead(url, onData) {
    const u = new URL(url, document.baseURI), id = u.pathname + u.search;
    const fields = heldFields(u.pathname) || [];
    let over = false, drawn = false, copy = null, error = "The Hub could not be reached.";
    const had = handed.get(id);
    handed.delete(id);
    const first = Promise.resolve(had || near(id) || lastCopy(id)).then((c) => {
      if (c && c !== had) c.data = hold(u.pathname, c.data);
      copy = c;
      if (!c || over || c.at < landed()) return;
      note(id, "updating");
      drawn = true;
      onData(c.data, { kept: true, at: c.at, failed: false });
      window.hubTiming?.live();
    });
    (async () => {
      let got, from;
      if (saves && !seen.has(id)) {
        await first;
        if (!drawn && !over) {
          let why = "";
          got = await live(id, (w) => { why = w; });
          // an error in the Hub's own words can be about a thing whose save is still on its way: that one waits
          if (!over && (got || !why)) onData(got && got.data, { kept: false, at: null, failed: !got, ...(got ? {} : { error }) });
          if (!over && got) window.hubTiming?.live();
        }
      }
      do {
        await quiet();
        if (over) return;                   // given up while it waited: nobody wants the answer
        from = moves;
        got = await live(id, (why) => { error = why; });
      } while (!over && got && (saves || from !== moves));
      if (!got) {
        await first;                        // the copy may still be on its way out of the store
        const c = await lastCopy(id);       // and the worker's may be newer: it also keeps what the page's polls read
        if (c && c.at > (copy?.at || 0)) copy = { ...c, data: hold(u.pathname, c.data) };
      }
      if (over) return;
      over = true;
      if (got) {
        note(id, undefined);
        onData(got.data, { kept: false, at: null, failed: false });
        window.hubTiming?.live();
        if (fields.length) window.hubTiming?.money();
        return;
      }
      // an old copy still beats an empty page, but not one this page has saved over
      const usable = copy && (!moves || copy.at >= landed()) ? copy : null;
      note(id, usable ? usable.at : undefined);
      onData(usable && usable.data, { kept: !!usable, at: usable && usable.at, failed: true, error });
    })();
    return () => { if (!over) note(id, undefined); over = true; };
  }

  // The kept copies still show the list as it was before the save. Read them again, or the next
  // open finds nothing it may draw and waits for the server.
  function freshen() {
    if (!navigator.serviceWorker?.controller) return;
    [...asked].filter(([, at]) => at < ended).slice(-FRESHEN).forEach(([id]) => live(id));
  }
  hubRead.saving = (on) => {
    moves++;
    clearTimeout(timer);
    saves = Math.max(0, saves + (on ? 1 : -1));
    if (on) return;
    ended = Date.now();
    try { localStorage[LANDED] = ended; } catch {}
    if (saves) return;
    waiting.splice(0).forEach((go) => go());
    timer = setTimeout(freshen, 1000);
  };
  // The copy a page can put in its very first draw, or null: { data, at }. hubRead still has to be called.
  hubRead.last = (url) => {
    const u = new URL(url, document.baseURI), id = u.pathname + u.search, c = near(id);
    if (!c || c.at < landed()) return null;
    c.data = hold(u.pathname, c.data);
    handed.set(id, c);
    return { ...c };
  };
  hubRead.back = (fn) => {
    let left = false;
    const leave = () => { left = true; };
    const seen = () => { if (left && !document.hidden) { left = false; fn(); } };
    document.addEventListener("hub-leave", leave);
    document.addEventListener("visibilitychange", seen);
    return () => { document.removeEventListener("hub-leave", leave); document.removeEventListener("visibilitychange", seen); };
  };
  hubRead.state = state;
  hubRead.hold = (url, data) => hold(new URL(url, document.baseURI).pathname, data);
  window.hubRead = hubRead;
})();
