// One way to save: the screen changes in the same tick, the Hub confirms behind.
//
//   hubSave({ item, label, url, method, body, apply, undo, done, unclear, again, leaves, makes }) -> Promise<{ ok, data, status }>
//
// item    what is being changed ("checklist-item:12"). Saves of one item go one at a time, in the order pressed,
//         across tabs too; different items go side by side.
// label   its name in plain words, for the card and for the list after a closed tab.
// body    an object (sent as JSON), a string, or a Blob.
// apply   changes the screen; called before hubSave returns. undo puts it back.
// done    called with the server's data at every success, a Retry's included (the promise ends at the first answer).
// unclear called when no clear answer came, a Retry's included: it may or may not be saved, so read again.
// again   true for a save that sets a value (a tick, a title): safe to run twice, so a cut-off one is simply sent
//         again. Never for an add, a delete, a move, a count or points spent.
// leaves  true for a thing that leaves the Hub (a calendar event, an application). Never sent a second time by itself.
// makes   on an add: a name from hubSave.newId() ("new-...") that stands for the new row until the Hub has numbered
//         it. Any later save may use that name in its address or as a value in its body; the queue puts the number in
//         just before it is sent. The add and everything that uses its name must share one `item`, or they can cross.
//
// Every save carries an id (saves.py), so one that is sent twice is written once. What the promise can also carry:
// unclear (the Hub stopped half way: it may or may not be saved, and was not sent again), stopped (an earlier save
// of the item was refused), why (the reason of a refusal, in words), reread (saved, but read the data again). After an unclear save, and after one left over
// from a closed tab goes through, the page gets a "hub-reread" event on its window.
//
// The queue lives in the Hub's outer page when there is one (hub-shell.js), so it outlives a page change, and in
// this page when there is not. IndexedDB keeps what is on its way, so a closed tab's saves are listed at the next
// open. The bar draws it: hubSave.watch(fn) gets { state, count, cards } at once and at every change, and
// hubSave.act(what, ids) is a press on a card.
//
// ponytail: ten presses of one tick are ten requests. Dropping the ones a later press replaces needs to know that
// two bodies set the same field; add it if a page turns out to queue long rows of them.
(() => {
  if (window.hubSave) return;
  const SMALL = 60 * 1024;                  // the browser finishes at most 64 KB of these after a tab is closed
  const LATE = 30000, HUNG = 60000, WEEK = 7 * 864e5, SHOWN = 1800, SENT = 2600;
  const ORDER = ["failed", "unsure", "waiting", "sending", "saving", "sent", "saved"];
  const HEAD = { failed: "Not saved", unsure: "Not confirmed", waiting: "Waiting for the Hub", sending: "Sending", saving: "Saving", sent: "Sent", saved: "Saved" };
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const NEW = /new-([0-9a-f]{24})/g, NEW_VALUE = /"new-([0-9a-f]{24})"/g;
  const uid = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const quietly = (fn, ...a) => { try { return fn?.(...a); } catch (e) { console.error("hubSave:", e); } };   // a page that has gone, or a fault in it, must not stop the queue

  function queue() {
    const native = window.hubFetch?.native || window.fetch.bind(window);
    const locks = navigator.locks, TAB = uid();
    const watchers = new Set(), chains = {};
    const made = new Map();                   // the id of an add -> the number the Hub gave the row
    let list = [], seq = 0, flying = 0, letGo = null;

    // ---- the browser's own store: what is on its way, for the tab that is closed before it lands
    let base;
    const store = () => base ||= new Promise((ok) => {
      if (window.__wbGuard) return ok(null);      // a Workbench preview saves nothing, so it must leave nothing to send later
      try {
        const r = indexedDB.open("hub-saves", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("saves", { keyPath: "n", autoIncrement: true });
        r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); ok(r.result); };
        r.onerror = r.onblocked = () => ok(null);
      } catch { ok(null); }
    });
    // undefined when there is no store (a private window that refuses it) or it would not take the value
    const kept = async (fn) => {
      const db = await store();
      return db ? new Promise((ok) => {
        try {
          const t = db.transaction("saves", "readwrite"), q = fn(t.objectStore("saves"));
          t.oncomplete = () => ok(q?.result);
          t.onerror = t.onabort = () => ok(undefined);
        } catch { ok(undefined); }
      }) : undefined;
    };
    const forget = (e) => e.put?.then(() => e.n !== undefined && kept((s) => s.delete(e.n)));

    // ---- one save at a time per item, first pressed first sent. Without locks (plain http) only within this tab.
    const inOrder = (item, fn) => {
      if (locks) return locks.request(`hub-save:${item}`, fn);
      return (chains[item] = (chains[item] || Promise.resolve()).then(fn, fn));
    };
    // held while anything of this tab is in the store, so another tab can tell a closed tab's saves from a busy one's
    const alive = () => {
      if (!locks) return;
      if (list.length && !letGo) locks.request(`hub-save-tab:${TAB}`, () => new Promise((r) => { letGo = r; if (!list.length) alive(); }));
      else if (!list.length && letGo) { letGo(); letGo = null; }
    };

    // ---- what the bar draws
    function view() {
      const state = ORDER.find((s) => list.some((e) => e.state === s)) || "idle";
      const cards = ORDER.slice(0, 3).map((s) => {
        const of = list.filter((e) => e.state === s && !e.quiet);
        if (!of.length) return null;
        const names = [...new Set(of.map((e) => e.label))], last = of.at(-1);
        return {
          state: s, ids: of.map((e) => e.id),
          head: s === "unsure" && !last.leaves ? "Check this one" : HEAD[s],
          label: names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : ""),
          why: last.why || "", act: s === "failed" ? (of.length > 1 && names.length > 1 ? "Retry all" : "Retry") : s === "unsure" && last.leaves ? "Check" : "",
          drop: s === "waiting" ? "" : last.left ? "Discard" : "Dismiss",
        };
      }).filter(Boolean);
      return { state, count: list.filter((e) => e.state === state).length, cards };
    }
    const tell = () => { const v = view(); watchers.forEach((w) => quietly(w.draw, v)); alive(); };
    const count = (page) => page && quietly(page.count, list.filter((e) => e.page === page && !["saved", "sent"].includes(e.state)).length);
    function set(e, state, why) {
      if (!list.includes(e)) return;
      e.state = state;
      e.why = why;
      count(e.page);
      tell();
    }
    function drop(e) {
      list = list.filter((x) => x !== e);
      forget(e);
      count(e.page);
      tell();
    }
    // the save is no longer on its way: the page may read again
    function landed(e) {
      if (e.landed) return;
      e.landed = true;
      quietly(e.page?.reading, false);
    }
    const reread = (e) => quietly((e.page || [...watchers].at(-1))?.reread);

    // ---- sending
    // The address and body with the numbers of rows added a moment ago. null: not known yet. false: the add did not land.
    async function numbered(e) {
      const text = typeof e.body === "string" ? e.body : "";
      for (const [, id] of [...e.url.matchAll(NEW), ...text.matchAll(NEW_VALUE)]) {
        if (made.has(id)) continue;
        const got = await asked(id);          // the add was sent by a page that has gone
        if (got?.made == null) return !got || got.state === "running" ? null : false;
        made.set(id, got.made);
      }
      return { url: e.url.replace(NEW, (_, id) => encodeURIComponent(made.get(id))), body: text ? text.replace(NEW_VALUE, (_, id) => JSON.stringify(made.get(id))) : e.body };
    }
    // An answer, or null when none came: the Hub is down, the line was cut, or the reply broke off half way.
    async function ask(e, { url, body }) {
      const head = { "X-Hub-Save": e.id };
      if (e.type) head["Content-Type"] = e.type;
      if (e.tries++) head["X-Hub-Retry"] = "1";
      if (e.again) head["X-Hub-Again"] = "1";
      const size = body?.size ?? (body ? body.length * 3 : 0), small = flying + size <= SMALL;
      if (small) flying += size;
      try {
        const r = await native(url, { method: e.method, headers: head, body, keepalive: small, credentials: "same-origin", signal: e.leaves ? undefined : AbortSignal.timeout(HUNG) });
        const text = await r.text();
        // the proxy in front of the Hub (tailscale serve) says 502 while the Hub is down; the Hub's own answers are timed
        if ((r.status === 502 || r.status === 504) && !r.headers.get("Server-Timing")) return null;
        let data = text;
        try { data = JSON.parse(text); } catch {}
        const out = r.redirected && new URL(r.url).pathname === "/login";
        return { ok: r.ok && !out, status: out ? 401 : r.status, data, here: !!r.headers.get("X-Hub-Waiting") };
      } catch { return null; } finally { if (small) flying -= size; }
    }
    async function answer(e) {
      const late = e.leaves ? 0 : setTimeout(() => set(e, "waiting", "Your change is kept. It is sent as soon as the Hub answers."), LATE);
      try {
        for (let miss = 0; ;) {
          const to = await numbered(e);
          if (to === false) return { ok: false, status: 0, data: { error: "What it belongs to was not saved" } };
          const a = to && await ask(e, to);
          if (a?.status === 409 && a.data?.running) { await pause(300); continue; }
          if (a) return a;
          if (e.leaves && to) return { ok: false, status: 0, data: { unclear: true } };
          await pause(Math.min(3000, 150 * 2 ** miss++));
        }
      } finally { clearTimeout(late); }
    }

    // Refused: this save and every later one of the item are undone, newest first, and share one card. Called while
    // the item's lock is held, so the marks are down before another tab's next save can start.
    async function refuse(e, res, why, quiet) {
      if (!e.stopped) await kept((s) => { s.openCursor().onsuccess = (ev) => {
        const c = ev.target.result;
        if (!c) return;
        if (c.value.item === e.item && c.value.n > e.n) c.update({ ...c.value, stopped: true });
        c.continue();
      }; });
      const chain = list.filter((x) => x.item === e.item && x.seq >= e.seq && !x.over).reverse();
      for (const x of chain) {
        x.over = true;
        quietly(x.undo);
        landed(x);
        x.end(x === e ? res : { ok: false, status: 0, data: null, stopped: true, why: res.why });
        if (quiet) drop(x); else set(x, "failed", why);
      }
    }

    async function run(e) {
      if (e.over) return;
      await e.put;
      if (e.n !== undefined && (await kept((s) => s.get(e.n)))?.stopped) {
        e.stopped = true;
        const why = "An earlier change to it was refused in another tab.";
        return refuse(e, { ok: false, status: 0, data: null, stopped: true, why }, `${why} This one is undone.`);
      }
      if (e.over) return;                   // refused while this one read the store
      const a = await answer(e);
      const why = a.data?.error ?? a.data?.conflict;      // conflict: changed since, by something else
      const said = typeof why === "string" && why.length < 160 ? why.charAt(0).toUpperCase() + why.slice(1) : "";
      if (a.ok) {
        e.over = true;
        landed(e);
        if (e.makes && a.data?.id != null) made.set(e.makes.slice(4), a.data.id);
        quietly(e.done, a.data);
        e.end({ ok: true, status: a.status, data: a.data, reread: a.data?.reread === true });
        if (e.left) reread(e);
        if (a.here) { e.quiet = true; notice("waiting"); }      // saved on this machine, not on the one that keeps the data
        set(e, a.here ? "waiting" : e.leaves ? "sent" : "saved");
        forget(e);
        setTimeout(() => drop(e), e.leaves ? SENT : SHOWN);
      } else if (a.data?.unclear) {
        e.over = true;
        landed(e);
        quietly(e.unclear);
        e.end({ ok: false, status: a.status, data: a.data, unclear: true });
        set(e, "unsure", e.leaves ? "No clear answer came back. It was not sent again." : "The Hub stopped while saving it. It was not sent again.");
        if (!e.leaves) reread(e);
      } else if (a.data?.wheel) {
        notice("wheel", said);
        await refuse(e, { ok: false, status: a.status, data: a.data, why: said }, "", true);
      } else {
        const why = a.status === 401 ? "You are signed out." : said ? said.replace(/[.\s]*$/, ".") : "The Hub refused it.";
        await refuse(e, { ok: false, status: a.status, data: a.data, why }, `${why} Your change is undone.`);
      }
    }
    const notice = (kind, text) => watchers.forEach((w) => quietly(w.notice, kind, text));

    // ---- adding
    function push(o, page) {
      const plain = o.body && typeof o.body === "object" && !(o.body instanceof Blob) && Object.prototype.toString.call(o.body) !== "[object Blob]" && Object.prototype.toString.call(o.body) !== "[object File]";
      const e = {
        page, o, seq: ++seq, id: o.id || uid(), item: String(o.item ?? o.url), label: String(o.label || "A change"), url: o.url,
        method: (o.method || "POST").toUpperCase(), body: plain ? JSON.stringify(o.body) : o.body, type: plain ? "application/json" : o.type || o.body?.type || "",
        apply: o.apply, undo: o.undo, done: o.done, unclear: o.unclear, again: !!o.again, leaves: !!o.leaves, makes: o.makes || "", left: !!o.left, tries: o.left ? 1 : 0, state: o.leaves ? "sending" : "saving", over: false,
      };
      const ends = new Promise((r) => { e.end = r; });
      quietly(e.apply);
      quietly(page?.reading, true);
      list.push(e);
      e.put = o.left ? Promise.resolve(e.n = o.n) : kept((s) => s.add(record(e))).then((n) => { e.n = n; });
      count(page);
      tell();
      inOrder(e.item, () => run(e));
      return ends;
    }
    const record = ({ id, item, label, url, method, body, type, again, leaves, makes }) => ({ id, item, label, url, method, body, type, again, leaves, makes, at: Date.now(), tab: TAB });

    // ---- presses on a card
    async function check(e) {
      set(e, "sending");
      const got = await asked(e.id);
      if (got?.state === "running") { await pause(500); return check(e); }
      if (got?.state === "done" && got.status < 400) { set(e, "sent"); forget(e); setTimeout(() => drop(e), SENT); return; }
      if (got?.state === "done") return set(e, "failed", "It was refused, so it did not go out.");
      if (got?.state === "unknown") return set(e, "failed", "It never reached the Hub, so it did not go out.");
      set(e, "unsure", got ? "The Hub cannot tell whether it went out. Look there before sending it again." : "The Hub does not answer yet. It was not sent again.");
    }
    function act(what, ids) {
      const of = list.filter((e) => ids.includes(e.id));
      if (what === "drop") of.forEach(drop);
      if (what === "check") of.forEach(check);
      if (what !== "retry") return;
      of.forEach((e) => { list = list.filter((x) => x !== e); });
      // A refusal is stored under its id, so a Retry is a new save. One a closed tab left behind keeps its id: it may have landed since.
      of.forEach((e) => {
        if (e.left && !e.refused) push({ ...e.o, left: true, n: e.n, id: e.id }, e.page);
        else { forget(e); push({ ...e.o, left: false, id: undefined }, e.page); }
      });
    }

    // ---- saves a closed tab left behind
    async function asked(id) {
      try {
        const r = await native(`/saves/${id}`, { credentials: "same-origin" });
        return r.ok ? await r.json() : null;
      } catch { return null; }
    }
    async function leftovers() {
      const rows = await kept((s) => s.getAll());
      if (!rows?.length) return;
      const held = locks ? (await locks.query()).held.map((l) => l.name) : [];
      for (const row of rows) {
        if (row.tab === TAB || (locks ? held.includes(`hub-save-tab:${row.tab}`) : Date.now() - row.at < 120000)) continue;
        const e = { page: null, o: row, seq: ++seq, ...row, left: true, over: true, tries: 1, state: "saving", quiet: true, end() {}, put: Promise.resolve() };
        list.push(e);
        alive();
        await kept((s) => s.put({ ...row, tab: TAB }));     // this tab's now, so a second one does not list it too
        settle(e);
      }
    }
    async function settle(e) {
      for (;;) {
        const got = await asked(e.id);
        // sent as the tab closed, it may still be on its way: nothing is said until it has had time to arrive
        if (!got || got.state === "running" || (got.state === "unknown" && Date.now() - e.at < 8000)) { await pause(got ? 700 : 3000); continue; }
        if (!list.includes(e)) return;
        if (got.state === "done" && got.status < 400) { drop(e); return; }
        e.quiet = false;
        e.refused = got.state === "done";
        if (got.state === "unclear") return set(e, "unsure", "The page was closed while the Hub was saving it. It was not sent again.");
        return set(e, "failed", e.refused ? "The page was closed, and the Hub refused it." : Date.now() - e.at > WEEK ? "Left from more than a week ago. Look before sending it again." : "The page was closed before it was sent.");
      }
    }
    if (window.top === window) setTimeout(() => (locks ? locks.request("hub-save-leftovers", leftovers) : leftovers()), 300);

    // Only where the store refused it: then closing the tab loses the change.
    addEventListener("beforeunload", (ev) => { if (list.some((e) => !e.over && e.n === undefined)) ev.preventDefault(); });

    return { push, act, view, watchers };
  }

  // ---- what a page calls. In the Hub's outer page the queue is the outer page's own.
  const core = () => { try { if (window.hubShell && parent.hubSaves) return parent.hubSaves; } catch {} return (window.hubSaves ||= queue()); };
  const page = {
    reading: (on) => window.hubRead?.saving(on),
    count: (n) => window.hubShell?.state(n),
    reread: () => dispatchEvent(new CustomEvent("hub-reread")),
  };
  window.hubSave = (o) => {
    const u = new URL(o.url, document.baseURI);
    window.hubFetch?.wrote();
    return core().push({ id: o.makes?.slice(4), ...o, url: u.pathname + u.search }, page);   // the add's id is the row's name, so /saves/<id> knows its number
  };
  window.hubSave.newId = () => `new-${uid()}`;
  window.hubSave.act = (what, ids) => core().act(what, ids);
  window.hubSave.watch = (draw) => {
    const c = core(), w = { draw, reread: page.reread, notice: (kind, text) => { if (!document.hidden) window.hubFetch?.[kind]?.(text); } };
    c.watchers.add(w);
    const stop = () => c.watchers.delete(w);
    addEventListener("pagehide", stop);
    draw(c.view());
    return () => { stop(); removeEventListener("pagehide", stop); };
  };
  core();
})();
