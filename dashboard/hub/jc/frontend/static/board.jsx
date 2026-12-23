/* board.jsx: the J&Co barback board (/jc/), React port of the inline app script in barback.html.
   Data lives in window.JC (embedded in the template). The painters keep the old imperative DOM build
   so markup, requests and localStorage jc:* keys match the recorded baseline; React mounts the
   #panel root (data-react-mounted="jc") and wraps it in an error boundary.
   Needs map.jsx loaded first (JcUI.Map, mountMap, mapReady, mapGrabSpot). */
window.JcUI = window.JcUI || {};

(() => {
  const JC = window.JC;
  const OZ = 29.5735;
  const FILL_MAX = 99;

  // ---------- tiny DOM helpers ----------
  const $ = (s, r) => (r || document).querySelector(s);
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k === "html") n.innerHTML = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k === "dataset") Object.assign(n.dataset, v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  }
  const fmtNum = (x) => (Math.round(x * 10) / 10).toLocaleString("en-US", { maximumFractionDigits: 1 });
  const pad = (n) => String(n).padStart(2, "0");

  // ---------- bar-day: 05:00 local to 04:59 next day ----------
  function barDate(d) {
    d = d ? new Date(d) : new Date();
    d = new Date(d.getTime() - 5 * 3600 * 1000);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function prettyDay(iso) {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  }
  function timeAgo(iso) {
    if (!iso) return "";
    const s = (Date.now() - Date.parse(iso)) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} hr ago`;
    return `${Math.floor(s / 86400)} d ago`;
  }

  // /jc/#<tab> opens that tab (Work page links, bookmarks). barback and batch are
  // the hashes the old /barback and /batch-prep redirects still send.
  const hashTab = () => {
    const h = location.hash.slice(1);
    return ({ barback: "open", batch: "prep" })[h] || (["open", "close", "prep", "cocktails", "map", "stock"].includes(h) ? h : "open");
  };

  // ---------- state ----------
  const state = {
    tab: hashTab(),
    today: barDate(),
    day: barDate(),           // day being viewed on Open / Close
    run: { open: {}, fill: {}, close: {}, wk: {}, by: {} },
    stock: {},                // key -> {s, at}
    prep: { sel: [], checks: {} },
    days: [],                 // recent run docs [{id, open, fill, close}]
    db: null,
    dbStatus: "local",        // local | live | offline
    unsub: {},
    openRecipe: null,
    factor: {},               // recipe id -> scale factor
    oz: false,
    stockFilter: "", stockOnlyLow: false,
    cocktailFilter: "", recipeFilter: "", recipeKind: "batch",
    prepView: "recipes",      // recipes | plan
    picker: false, pickerSel: new Set(),
    fillOpen: false,
    shifts: {}, shiftWeek: null, shiftErr: false, // date -> [start, end] for the week bar
    who: "BQ",                // personal Hub copy: no initials gate, every write is his
  };
  const isToday = () => state.day === state.today;

  // ---------- persistence: shared db with a local fallback ----------
  const LS = {
    get(k) { try { return JSON.parse(localStorage.getItem(`jc:${k}`) || "null"); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(`jc:${k}`, JSON.stringify(v)); } catch { } },
  };
  function stampSync() {
    const n = $("#syncDot");
    if (!n) return;
    n.className = `sync ${state.dbStatus}`;
    n.title = state.dbStatus === "live" ? "Shared live with everyone on this page" : state.dbStatus === "offline" ? "Shared board unreachable, saving on this device only" : "Saving on this device only";
    n.textContent = state.dbStatus === "live" ? "shared" : state.dbStatus === "offline" ? "offline" : "this device";
  }
  // promise chains, not async/await: the ES5 transform would hoist a top-level asyncGeneratorStep helper
  function write(path, patch) {
    // patch is a nested object; nested objects merge, scalars replace.
    if (!state.db) { LS.set(path, deepMerge(LS.get(path) || {}, patch)); return Promise.resolve(); }
    const ref = state.db.doc(path);
    return Promise.resolve().then(() => ref.update(patch)).catch((e) => {
      if (e && e.code === "invalid_argument") return Promise.resolve().then(() => ref.set(patch)).catch((e2) => { console.warn(e2); });
      else if (e && (e.code === "unavailable")) { setTimeout(() => ref.update(patch).catch(() => { }), 500 + Math.random() * 800); }
      else console.warn(e);
    });
  }
  // Snapshot data() is frozen and shared across deliveries; copy anything we mutate in place.
  const thaw = (o) => Object.assign({}, o && typeof o === "object" ? o : null);
  function deepMerge(a, b) { for (const k in b) { if (b[k] && typeof b[k] === "object" && !Array.isArray(b[k])) a[k] = deepMerge(a[k] && typeof a[k] === "object" ? a[k] : {}, b[k]); else a[k] = b[k]; } return a; }

  // Every action, one row, nothing derived: who, when, what, and the value written. The tabs
  // read the current-state docs; this collection is the tape behind them, for Claude to read back.
  // ponytail: append-only and unbounded - trim by date from the vault side if it ever gets heavy
  function logEvent(kind, key, value) {
    const row = { at: new Date().toISOString(), by: state.who || "??", day: state.today, kind: kind, key: key, value: value === undefined ? null : value };
    if (!state.db) { const log = LS.get("events") || []; log.push(row); LS.set("events", log.slice(-300)); return; }
    state.db.collection("events").add(row).catch((e) => console.warn(e));
  }

  function subscribeDay(day) {
    if (state.unsub.run) state.unsub.run();
    if (state.unsub.prep) state.unsub.prep();
    state.run = { open: {}, fill: {}, close: {}, wk: {}, by: {} };
    state.prep = { sel: [], checks: {}, by: {} };
    if (!state.db) {
      const r = LS.get(`runs/${day}`) || {}; state.run = { open: thaw(r.open), fill: thaw(r.fill), close: thaw(r.close), wk: thaw(r.wk), by: thaw(r.by) };
      // the nights the weekly prep carries over from; the shared board gets these from its own listener
      state.days = [];
      for (let i = 0; i < 14; i++) { const id = isoShift(state.today, -i), rec = LS.get(`runs/${id}`); if (rec) state.days.push(Object.assign({}, rec, { id })); }
      const p = LS.get(`prep/${day}`) || {}; state.prep = { sel: Array.isArray(p.sel) ? p.sel.slice() : [], checks: thaw(p.checks), by: thaw(p.by) };
      render(); return;
    }
    state.unsub.run = state.db.doc(`runs/${day}`).onSnapshot((snap) => {
      const r = snap.exists ? snap.data() : {};
      state.run = { open: thaw(r.open), fill: thaw(r.fill), close: thaw(r.close), wk: thaw(r.wk), by: thaw(r.by) };
      render();
    }, (e) => { console.warn(e); state.dbStatus = "offline"; stampSync(); });
    state.unsub.prep = state.db.doc(`prep/${day}`).onSnapshot((snap) => {
      const p = snap.exists ? snap.data() : {};
      state.prep = { sel: Array.isArray(p.sel) ? p.sel.slice() : [], checks: thaw(p.checks), by: thaw(p.by) };
      render();
    }, (e) => console.warn(e));
  }
  function subscribeShared() {
    if (!state.db) { state.stock = thaw(LS.get("stock/current")?.items); return; }
    state.db.doc("stock/current").onSnapshot((snap) => {
      state.stock = thaw(snap.exists && snap.data().items); render();
    }, (e) => console.warn(e));
    state.db.collection("runs").orderBy("day", "desc").limit(14).onSnapshot((qs) => {
      state.days = qs.docs.map((d) => Object.assign({ id: d.id }, d.data())); render();
    }, (e) => console.warn(e));
  }
  function connect() {
    stampSync();
    if (!window.claude || typeof window.claude.use !== "function") { subscribeShared(); subscribeDay(state.day); return; }
    Promise.resolve().then(() => window.claude.use("db")).catch(() => null).then((db) => {
      if (db) { state.db = db; state.dbStatus = "live"; }
      stampSync();
      subscribeShared();
      subscribeDay(state.day);
    });
  }

  // ---------- run mutations ----------
  function setRunItem(kind, key, value) {
    if (!isToday()) return;
    state.run[kind][key] = value;
    const patch = {}; patch[kind] = {}; patch[kind][key] = value; patch.day = state.day; patch.at = new Date().toISOString();
    // the fill is a running count, not a thing one person owns; the checklists are
    if (kind !== "fill") { const bk = `${kind}:${key}`; state.run.by[bk] = state.who; patch.by = {}; patch.by[bk] = state.who; }
    write(`runs/${state.day}`, patch);
    logEvent(kind, key, value);
    render();
  }
  function clearFill() {
    if (!isToday()) return;
    const patch = { fill: {}, day: state.day, at: new Date().toISOString() };
    for (const s of [...JC.fill, ...JC.restock]) for (const { k } of s.items) if (k in state.run.fill) { patch.fill[k] = 0; state.run.fill[k] = 0; }
    write(`runs/${state.day}`, patch); logEvent("fill", "*cleared*", 0); render();
  }
  function setStock(key, s) {
    const cur = state.stock[key] || {};
    const next = cur.s === s ? null : s;  // tapping the active state clears it
    state.stock[key] = { s: next, at: new Date().toISOString(), day: state.today, by: state.who };
    const patch = { items: {} }; patch.items[key] = state.stock[key];
    write("stock/current", patch); logEvent("stock", key, next); render();
  }
  function setPrep(patch) {
    const p = {}; if (patch.sel) p.sel = patch.sel;
    // a save only merges, so a check that is gone has to be sent as 0
    if (patch.checks) { p.checks = {}; for (const k in state.prep.checks) p.checks[k] = 0; Object.assign(p.checks, patch.checks); }
    Object.assign(state.prep, patch); p.day = state.day;
    write(`prep/${state.day}`, p); if (patch.sel) logEvent("prep-plan", "selection", patch.sel); render();
  }
  function togglePrepCheck(k) {
    const checks = Object.assign({}, state.prep.checks); checks[k] = checks[k] ? 0 : 1;
    state.prep.checks = checks; state.prep.by[k] = state.who;
    const p = { checks: {}, by: {} }; p.checks[k] = checks[k]; p.by[k] = state.who; p.day = state.day;
    write(`prep/${state.day}`, p); logEvent("prep", k, checks[k]); render();
  }

  // ---------- recipes index ----------
  const R = {}; JC.recipes.forEach((r) => { (R[r.id] = r); });
  const byKind = (k) => JC.recipes.filter((r) => r.kind === k);
  // ponytail: cocktail specs live on their own tab only; a spec id must never be planned or made
  const makeable = (id) => !!R[id] && R[id].kind !== "cocktail";
  // Discontinued / Retired rows (work.db category prefix) sit in one collapsed bucket at the bottom.
  const isDead = (r) => /discontinued|retired/i.test((r?.cat) || "");
  const liveCat = (c) => (c || "").replace(/^(discontinued|retired)\s*\u2014\s*/i, "");
  const deadLast = (a, b) => isDead(a) - isDead(b) || (isDead(a) ? 0 : a.cat.localeCompare(b.cat)) || a.name.localeCompare(b.name);
  function deadBucket(items) {
    return el("details", { class: "bucket dead", open: state.deadOpen || items.some((r) => isDead(r) && r.id === state.openRecipe) ? true : null, ontoggle: (e) => { state.deadOpen = e.target.open; } },
      el("summary", {}, el("span", { text: "Discontinued" }), el("span", { class: "sec-count", text: items.filter(isDead).length })));
  }
  const tierName = ["Fresh", "Pantry", "Alcohol", "Refrigerated"];
  const tierOf = (name) => { const t = JC.tiers[name.toLowerCase()]; return t == null ? 1 : t; };

  // ---------- prep-day engine (raw -> build-up -> assemble) ----------
  function plan(selIds) {
    const raws = new Map();   // name -> {name, g, extra:{unit: qty}, tier}
    const subs = new Map();   // rid -> depth
    const seen = new Set(selIds); // a picked prep is walked once, as itself, not again under its drink
    function addRaw(ing, mult) {
      const key = ing.n.toLowerCase();
      let row = raws.get(key); if (!row) { row = { name: ing.n, g: 0, extra: {}, tier: tierOf(ing.n) }; raws.set(key, row); }
      if (ing.q == null) return;
      if (ing.u === "g") row.g += ing.q * mult;
      else row.extra[ing.u] = (row.extra[ing.u] || 0) + ing.q * mult;
    }
    function walk(rid, depth, mult) {
      const r = R[rid]; if (!r) return;
      for (const ing of r.ings) {
        if (ing.p && R[ing.p]) {
          const d = Math.max(subs.get(ing.p) || 0, depth + 1);
          subs.set(ing.p, d);
          if (!seen.has(ing.p)) { seen.add(ing.p); walk(ing.p, d, 1); } // preps are made as whole card batches
        } else addRaw(ing, mult);
      }
    }
    selIds.filter(makeable).forEach((id) => { walk(id, 0, 1); });
    const raw = [...raws.values()].sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name));
    const build = [...subs.entries()].map(([rid, depth]) => ({ rid, depth, lead: R[rid].lead || 0 }))
      .filter((b) => !selIds.includes(b.rid))
      .sort((a, b) => b.depth - a.depth || b.lead - a.lead || R[a.rid].name.localeCompare(R[b.rid].name));
    const memo = {};
    function cp(rid, stack) {
      if (memo[rid] != null) return memo[rid];
      if (stack.has(rid)) return 0;
      stack.add(rid);
      let best = 0;
      for (const ing of R[rid].ings) if (ing.p && R[ing.p]) best = Math.max(best, (R[ing.p].lead || 0) + cp(ing.p, stack));
      stack.delete(rid); memo[rid] = best; return best;
    }
    const assemble = selIds.filter(makeable).map((id) => ({ rid: id, eta: cp(id, new Set()) }));
    return { raw, build, assemble };
  }
  function humanEta(min) {
    if (!min) return ""; if (min < 60) return `~${min} min`; if (min < 1440) return `~${Math.round(min / 60)} hr`;
    if (min < 10080) { const d = Math.round(min / 1440); return `~${d} day${d > 1 ? "s" : ""}`; }
    const w = Math.round(min / 10080); return `~${w} week${w > 1 ? "s" : ""}`;
  }

  // ---------- who is on shift ----------
  const byOf = (kind, key) => (state.run.by?.[`${kind}:${key}`]) || "";
  const prepBy = (k) => (state.prep.by?.[k]) || "";
  // ---------- rendering ----------
  const TABS = [
    ["open", "Open"], ["close", "Close"], ["prep", "Batch prep"], ["cocktails", "Cocktails"], ["map", "Map"], ["stock", "Stock"],
  ];
  function needsMaking() {
    return JC.stock.filter((it) => it.r && makeable(it.r) && !isDead(R[it.r]) && state.stock[it.k] && (state.stock[it.k].s === "low" || state.stock[it.k].s === "out"))
      .map((it) => Object.assign({}, it, { st: state.stock[it.k] }))
      .sort((a, b) => (a.st.s === "out" ? 0 : 1) - (b.st.s === "out" ? 0 : 1) || a.t.localeCompare(b.t));
  }
  function lowOut() {
    return JC.stock.filter((it) => state.stock[it.k] && (state.stock[it.k].s === "low" || state.stock[it.k].s === "out"))
      .map((it) => Object.assign({}, it, { st: state.stock[it.k] }));
  }

  function renderTabs() {
    const bar = $("#tabs"); bar.replaceChildren();
    const nm = needsMaking().length + carryOver().length, lo = lowOut().length;
    for (const [id, label] of TABS) {
      const badge = id === "prep" && nm ? el("span", { class: "badge", text: nm }) : id === "stock" && lo ? el("span", { class: "badge", text: lo }) : null;
      bar.append(el("button", { class: `tab${state.tab === id ? " is-on" : ""}`, role: "tab", "aria-label": label, "aria-selected": state.tab === id ? "true" : "false", onclick: () => { state.tab = id; history.replaceState(null, "", `#${id}`); render(); window.scrollTo(0, 0); } }, id === "prep" ? [el("span", { class: "tab-pre", text: "Batch " }), "prep"] : label, badge));
    }
  }

  // scheduled J&Co shifts (calendar sync -> earnings.db), the last copy first, read again when he comes back to the page
  function loadShifts(from, to) {
    state.shiftWeek = from;
    if (window.JC_SHIFTS) { state.shifts = window.JC_SHIFTS; return; } // Artifact export: embedded week, nothing fetched
    const url = `/jc/api/shifts?from=${from}&to=${to}`;
    const last = window.hubRead.last(url);
    if (last) state.shifts = last.data || {};
    if (state.unsub.shifts) state.unsub.shifts();
    state.unsub.shifts = window.hubRead(url, (j, { kept, failed }) => {
      const was = JSON.stringify([state.shifts, state.shiftErr]);
      if (j && !(kept && last)) state.shifts = j;
      state.shiftErr = failed;
      if (failed) setTimeout(() => { if (state.shiftWeek === from) loadShifts(from, to); }, 15000);
      if (JSON.stringify([state.shifts, state.shiftErr]) !== was) render();
    });
  }
  // hour grid: each day a column running 2pm (top) to 4am (bottom), shifts as brass blocks
  const W0 = 14, SPAN = 14;
  // a shift that starts before the grid is drawn from its top; one that ends past it stops at the bottom
  function shiftBox(sh) {
    const hr = (s) => { let [h, m] = s.split(":").map(Number); if (h < 8) h += 24; return h + m / 60; };
    const start = hr(sh[0]) - W0, len = (hr(sh[1]) - hr(sh[0]) + 24) % 24 || 24;
    const top = Math.min(Math.max(start, 0), SPAN - 2);
    return { top: top / SPAN * 100, height: Math.max(Math.min(start + len, SPAN) - top, 2) / SPAN * 100 };
  }
  function dayStrip() {
    const wrap = el("div", { class: "daystrip" });
    const label = isToday() ? `Tonight · ${prettyDay(state.day)}` : `${prettyDay(state.day)} · read only`;
    wrap.append(el("span", { class: "daylabel", text: state.shiftErr ? `${label} · shifts did not load` : label }));
    // ponytail: Mon-Sun of the week holding today; earlier weeks' run days are not reachable
    const dow = (() => { const [y, m, d] = state.today.split("-").map(Number); return (new Date(y, m - 1, d).getDay() + 6) % 7; })();
    const mon = isoShift(state.today, -dow), sun = isoShift(mon, 6);
    if (state.shiftWeek !== mon) loadShifts(mon, sun);
    const ampm = (s) => { const [h, m] = s.split(":").map(Number); return ((h % 12) || 12) + (m ? `:${pad(m)}` : "") + (h >= 12 ? "p" : "a"); };
    const week = el("div", { class: "weekbar", role: "group", "aria-label": "Bar day" });
    const days = [...Array(7)].map((_, i) => isoShift(mon, i));
    week.append(el("span"));
    days.forEach((d) => { const [y, m, dd] = d.split("-").map(Number);
      week.append(el("span", { class: `wk-head${d === state.today ? " is-today" : ""}${d === state.day ? " is-on" : ""}`, text: `${new Date(y, m - 1, dd).toLocaleDateString("en-US", { weekday: "short" })} ${dd}` })); });
    week.append(el("div", { class: "wk-axis", "aria-hidden": "true" }, ...["2p", "6p", "10p", "2a"].map((t, i) => el("span", { text: t, style: `top:${i * 4 / SPAN * 100}%` }))));
    days.forEach((d) => {
      const on = d === state.day, sh = state.shifts[d];
      let blk = el("span", { class: "wk-off", text: state.shiftErr ? "?" : "off" });
      if (sh) { const box = shiftBox(sh);
        blk = el("span", { class: "wk-blk", style: `top:${box.top}%;height:${box.height}%` }, el("span", { text: ampm(sh[0]) }), el("span", { text: ampm(sh[1]) })); }
      week.append(el("button", { type: "button", class: `wk-col${on ? " is-on" : ""}${d < state.today ? " is-past" : ""}`, "aria-pressed": on ? "true" : "false", "aria-label": prettyDay(d) + (sh ? `, shift ${ampm(sh[0])} to ${ampm(sh[1])}` : state.shiftErr ? ", shifts did not load" : ", off"), onclick: () => { state.day = d; subscribeDay(d); render(); } }, blk));
    });
    wrap.append(week);
    return wrap;
  }

  function checklist(kind, sections) {
    const list = el("div", { class: "checklist" });
    let step = 0;
    sections.forEach((sec) => {
      const done = sec.items.filter((i) => state.run[kind][i.k]).length;
      list.append(el("h3", { class: "sec-head" }, el("span", { text: sec.name }), el("span", { class: "sec-count", text: `${done}/${sec.items.length}` })));
      sec.items.forEach((it) => {
        step++;
        const on = !!state.run[kind][it.k];
        const row = el("button", {
          class: `row duty${on ? " is-done" : ""}${it.pr === "red" ? " is-red" : ""}`, type: "button", "aria-pressed": on ? "true" : "false",
          disabled: isToday() ? null : true,
          onclick: () => setRunItem(kind, it.k, on ? 0 : 1),
        },
          el("span", { class: "tick", "aria-hidden": "true" }),
          el("span", { class: "row-body" }, el("span", { class: "row-title" }, el("span", { class: "stepno", text: step }), it.t, on && byOf(kind, it.k) ? el("span", { class: "by", text: byOf(kind, it.k) }) : null), it.d ? el("span", { class: "row-detail", text: it.d }) : null),
          it.dl ? el("span", { class: "deadline", text: `by ${it.dl.replace(/^(\d+):(\d+)$/, (_, h, mm) => ((+h % 12) || 12) + (mm !== "00" ? `:${mm}` : "") + (+h >= 12 ? "pm" : "am"))}` }) : null,
        );
        list.append(row);
      });
    });
    return list;
  }

  // Repaint one fill row in place. render() is coalesced to the next animation frame, which
  // is fine for the tally but reads as lag on the thing your finger just hit.
  function paintFillRow(row, n) {
    row.classList.toggle("is-counted", !!n);
    row.querySelector(".count").textContent = n || "";
    row.querySelector(".row-clear").classList.toggle("is-idle", !n);
  }

  // restock=true draws "Other restocks" (JC.restock) with the same tap-to-count rows; its
  // counts share run.fill under their own keys, and only the low boy gets the grab list.
  function fillSection(restock) {
    const secs = restock ? JC.restock : JC.fill, openKey = restock ? "restockOpen" : "fillOpen";
    const tally = secs.reduce((a, s) => { s.items.forEach((i) => { const n = +state.run.fill[i.k] || 0; if (n) { a.rows++; a.units += n; } }); return a; }, { rows: 0, units: 0 });
    const det = el("details", { class: "fill", open: state[openKey] ? true : null, ontoggle: (e) => (state[openKey] = e.target.open) });
    det.append(el("summary", {}, el("span", { class: "fill-title", text: restock ? "Other restocks" : "Low boy fill" }), el("span", { class: "fill-tally", text: tally.units ? `${tally.units} to grab · ${tally.rows}${tally.rows === 1 ? " product" : " products"}` : "0 to grab" })));
    const body = el("div", { class: "fill-body" });
    secs.forEach((sec) => {
      body.append(el("h4", { class: "shelf-head" }, el("span", { text: sec.name }), sec.tag ? el("span", { class: "shelf-tag", text: sec.tag }) : null));
      sec.items.forEach((it) => {
        const n = +state.run.fill[it.k] || 0;
        const row = el("div", { class: `row fillrow${n ? " is-counted" : ""}` });
        row.append(el("button", {
          class: "fill-main", type: "button", disabled: isToday() ? null : true, "aria-label": `${it.t + (it.d ? ` (${it.d})` : "")}, ${n} to grab, add one`,
          onclick: () => {
            // read the live count, not the one captured at render: two taps inside one
            // animation frame would otherwise both write the same number and swallow one
            const next = Math.min(FILL_MAX, (+state.run.fill[it.k] || 0) + 1);
            paintFillRow(row, next);   // the tap lands now; the full render follows on the next frame
            setRunItem("fill", it.k, next);
          },
        }, el("span", { class: "row-title", text: it.t }), it.d ? el("span", { class: "row-detail", text: it.d }) : null, el("span", { class: "count", text: n || "" })));
        row.append(el("button", { class: `row-clear${n ? "" : " is-idle"}`, type: "button", "aria-label": "Back to zero", onclick: (e) => { e.stopPropagation(); paintFillRow(row, 0); setRunItem("fill", it.k, 0); } }, "✕"));
        body.append(row);
      });
    });
    det.append(body);
    return det;
  }

  // grab sweep for both counted areas (low boy fill + other restocks), grouped by where you
  // collect it from; sits under Other restocks (mark 2026-11-15-054208 #1)
  function grabList() {
    const groups = new Map();
    [...JC.fill, ...JC.restock].forEach((sec) => { sec.items.forEach((it) => {
      const n = +state.run.fill[it.k] || 0; if (!n) return;
      // it.m is the product's map item (work.db); the embedded JC.loc is the fallback
      const loc = window.JcUI.mapGrabSpot(it.m) || JC.loc[it.t.toLowerCase()] || "Unsorted";
      const area = loc === "Unsorted" ? "Unsorted" : loc.split(" · ")[0];
      if (!groups.has(area)) groups.set(area, []);
      groups.get(area).push({ it, n, loc });
    }); });
    if (!groups.size) return null;
    const sweep = el("section", { class: "sweep" }, el("h4", { class: "sweep-head", text: "Grab list" }));
    // his walk order (mark 2026-11-11-081909 #1); any metal shelf counts as the metal shelf stop,
    // spots off this list follow alphabetically, Unsorted last
    const WALK = ["right fridge", "left fridge", "keg fridge", "lowboy", "back rack", "metal shelf"];
    const rank = (a) => { const s = a.toLowerCase(); if (a === "Unsorted") return 99; const i = WALK.findIndex((w) => s === w || s.endsWith(w)); return i < 0 ? 50 : i; };
    const order = [...groups.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    for (const area of order) {
      sweep.append(el("h5", { class: "sweep-area", text: area }));
      groups.get(area).sort((a, b) => a.loc.localeCompare(b.loc)).forEach(({ it, n, loc }) => {
        sweep.append(el("div", { class: "sweep-line" }, el("span", { class: "sweep-n", text: `${n}×` }), el("span", { class: "sweep-name", text: it.t }), el("span", { class: "sweep-loc", text: loc === "Unsorted" ? "no shelf on file" : loc.split(" · ").slice(1).join(" · ") }),
          el("button", { class: "row-clear", type: "button", "aria-label": `Clear ${it.t}`, onclick: () => setRunItem("fill", it.k, 0) }, "✕")));
      });
    }
    sweep.append(el("button", { class: "btn ghost sweep-clear", type: "button", onclick: () => { if (confirm("Clear every count on the low boy fill and other restocks?")) clearFill(); } }, "Clear all counts"));
    return sweep;
  }

  function renderOpen(root) {
    // grab list spots come from the map tree; repaint once it has loaded
    if (!state.mapReady) window.JcUI.mapReady().then(() => { if (!state.mapReady) { state.mapReady = true; render(); } });
    root.append(el("header", { class: "tab-head" }, el("h2", { text: "Opening" }), dayStrip()));
    root.append(fillSection());
    root.append(fillSection(true));
    const grab = grabList(); if (grab) root.append(grab);
    root.append(checklist("open", JC.open));
  }
  function renderClose(root) {
    root.append(el("header", { class: "tab-head" }, el("h2", { text: "Closing" }), dayStrip()));
    root.append(checklist("close", JC.close));
  }

  // ----- recipe card -----
  function amountText(ing, factor) {
    if (ing.q == null || ing.ns) return ing.a || "";
    const q = ing.q * factor;
    if (ing.u === "g") return state.oz ? `${fmtNum(q / OZ)} oz` : `${fmtNum(q)} g`;
    return `${fmtNum(q)} ${ing.u}`;
  }
  function recipeCard(r, opts) {
    opts = opts || {};
    const factor = state.factor[r.id] || 1;
    const card = el("div", { class: "recipe-panel" });
    const meta = [];
    if (r.yq) meta.push(`yields ${r.yu === "g" ? (r.yq * factor >= 1000 ? `${fmtNum(r.yq * factor / 1000)} kg` : `${fmtNum(r.yq * factor)} g`) : `${fmtNum(r.yq * factor)} ${r.yu}`}`);
    if (r.leadl) meta.push(r.leadl);
    if (meta.length) card.append(el("p", { class: "recipe-meta", text: meta.join(" · ") }));
    if (!opts.readonly) {
      const ctl = el("div", { class: "scaler" });
      ctl.append(el("span", { class: "scaler-label", text: factor === 1 ? "Full batch" : `Scaled ×${fmtNum(factor)}` }));
      if (factor !== 1) ctl.append(el("button", { class: "btn ghost small", type: "button", onclick: () => { delete state.factor[r.id]; render(); } }, "Reset to full"));
      if (r.ings.some((i) => i.u === "g")) ctl.append(el("button", { class: "btn ghost small", type: "button", onclick: () => { state.oz = !state.oz; render(); } }, state.oz ? "Show grams" : "Show oz"));
      card.append(ctl);
    }
    const list = el("div", { class: "ings" });
    r.ings.forEach((ing) => {
      const sub = ing.p && R[ing.p];
      const row = el("div", { class: `ing${sub ? " has-sub" : ""}` });
      const name = el("span", { class: "ing-name", text: ing.n });
      if (sub) {
        row.classList.add("is-expandable");
        name.append(" ", el("span", { class: "chip", text: "made in house" }));
      }
      row.append(name, el("span", { class: "leader" }));
      if (!opts.readonly && ing.q != null && !ing.ns) {
        const base = ing.u === "g" && state.oz ? ing.q / OZ : ing.q;
        const inp = el("input", { class: "ing-qty", type: "number", inputmode: "decimal", step: "any", value: fmtNum(base * factor).replace(/,/g, ""), "aria-label": `${ing.n} amount` });
        inp.addEventListener("change", () => { const v = parseFloat(inp.value); if (v > 0) { state.factor[r.id] = v / base; render(); } });
        row.append(el("span", { class: "ing-amt" }, inp, el("span", { class: "unit", text: ing.u === "g" ? (state.oz ? "oz" : "g") : ing.u })));
      } else row.append(el("span", { class: "ing-amt", text: amountText(ing, factor) }));
      list.append(row);
      if (sub) {
        const det = el("details", { class: "sub" });
        det.append(el("summary", { text: `Card for ${sub.name}` }));
        det.append(recipeCard(sub, { readonly: true }));
        list.append(det);
      }
    });
    card.append(list);
    if (r.method) card.append(el("details", { class: "method" }, el("summary", { text: "Method" }), el("p", { text: r.method })));
    if (r.notes) card.append(el("p", { class: "note", text: r.notes }));
    return card;
  }
  function recipeList(kind, filter) {
    const list = el("div", { class: "rlist" });
    const q = filter.trim().toLowerCase();
    const items = byKind(kind).filter((r) => !q || r.name.toLowerCase().includes(q) || (r.cat || "").toLowerCase().includes(q));
    items.sort(deadLast);
    const dead = deadBucket(items);
    let lastCat = null;
    items.forEach((r) => {
      const gone = isDead(r), into = gone ? dead : list;
      if (!gone && r.cat !== lastCat) { lastCat = r.cat; list.append(el("h3", { class: "cat-head", text: r.cat || "Other" })); }
      const open = state.openRecipe === r.id;
      const subs = r.ings.filter((i) => i.p).length;
      const meta = gone ? [liveCat(r.cat)] : [];
      if (r.yq) meta.push(r.yu === "g" && r.yq >= 1000 ? `${fmtNum(r.yq / 1000)} kg` : `${fmtNum(r.yq)} ${r.yu}`);
      meta.push(`${r.ings.length} ingredients`);
      if (r.leadl) meta.push(r.leadl);
      const row = el("button", { class: `row rrow${open ? " is-open" : ""}`, type: "button", "aria-expanded": open ? "true" : "false", onclick: () => { state.openRecipe = open ? null : r.id; render(); } },
        el("span", { class: "row-body" }, el("span", { class: "row-title", text: r.name }), el("span", { class: "row-detail", text: meta.join(" · ") })),
        el("span", { class: `chip ${subs ? "multi" : "direct"}`, text: subs ? "multi-step" : "direct" }), el("span", { class: "chev", "aria-hidden": "true" }));
      into.append(row);
      if (open) into.append(recipeCard(r));
    });
    if (items.some(isDead)) list.append(dead);
    if (!items.length) list.append(el("p", { class: "empty", text: "Nothing matches." }));
    return list;
  }

  // ----- weekly prep rotation -----
  // Ticks live in runs/<day>.wk, so the last-14-days subscription already carries the
  // history carryover needs - no second collection, no second subscription.
  function isoWeekday(iso) { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d).getDay(); }
  function isoShift(iso, n) { const [y, m, d] = iso.split("-").map(Number); const t = new Date(y, m - 1, d + n); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; }
  function dayName(iso) { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "long" }); }
  const weekTasks = (iso) => JC.week[isoWeekday(iso)] || [];
  function wkDone(day, k) {
    if (day === state.day) return !!state.run.wk[k];
    const rec = state.days.find((x) => x.id === day);
    return !!(rec?.wk?.[k]);
  }
  // A day with no run doc means nobody worked the board that night, so there is no
  // evidence anything was missed. Only days that were actually run can leave a debt.
  function carryOver() {
    const out = [];
    for (let i = 6; i >= 1; i--) {
      const d = isoShift(state.day, -i);
      if (!state.days.some((x) => x.id === d)) continue;
      weekTasks(d).forEach((it) => { if (!wkDone(d, it.k)) out.push({ day: d, it }); });
    }
    return out;
  }
  function setWeekItem(day, key, value) {
    if (!isToday()) return;
    if (day === state.day) state.run.wk[key] = value;
    else { const rec = state.days.find((x) => x.id === day); if (rec) rec.wk = Object.assign({}, rec.wk, { [key]: value }); }
    write(`runs/${day}`, { wk: { [key]: value }, day: day, at: new Date().toISOString() });
    render();
  }
  function wkRow(day, it, tag) {
    const on = wkDone(day, it.k);
    return el("button", {
      class: `row duty${on ? " is-done" : ""}`, type: "button", "aria-pressed": on ? "true" : "false",
      disabled: isToday() ? null : true, onclick: () => setWeekItem(day, it.k, on ? 0 : 1),
    },
      el("span", { class: "tick", "aria-hidden": "true" }),
      el("span", { class: "row-body" }, el("span", { class: "row-title" }, it.t), it.d ? el("span", { class: "row-detail", text: it.d }) : null),
      tag ? el("span", { class: "deadline", text: tag }) : null);
  }
  function weekSection() {
    const today = weekTasks(state.day), carry = carryOver();
    const done = today.filter((it) => wkDone(state.day, it.k)).length;
    const sec = el("section", { class: `need${carry.length ? " has-items" : ""}` });
    sec.append(el("h3", { class: "need-head" }, el("span", { text: `Weekly prep · ${dayName(state.day)}` }),
      el("span", { class: `sec-count${carry.length ? " warn" : ""}`, text: today.length ? `${done} of ${today.length} done` : "nothing scheduled" })));
    today.forEach((it) => { sec.append(wkRow(state.day, it, null)); });
    if (carry.length) {
      sec.append(el("h4", { class: "sec-head" }, el("span", { text: "Carried over" }), el("span", { class: "sec-count warn", text: `${carry.length} still owed` })));
      carry.forEach(({ day, it }) => { sec.append(wkRow(day, it, prettyDay(day).replace(/,.*$/, ""))); });
    }
    return sec;
  }

  function renderPrep(root) {
    const nm = needsMaking();
    root.append(el("header", { class: "tab-head" }, el("h2", { text: "Batch prep" })));
    // needs-making table
    const need = el("section", { class: `need${nm.length ? " has-items" : ""}` });
    need.append(el("h3", { class: "need-head" }, el("span", { text: "Needs making" }), el("span", { class: "sec-count", text: nm.length ? `${nm.length} flagged on stock` : "nothing flagged" })));
    if (nm.length) {
      const tbl = el("table", { class: "need-table" });
      tbl.append(el("thead", {}, el("tr", {}, el("th", { text: "Item" }), el("th", { text: "Level" }), el("th", { text: "Where" }), el("th", { text: "Flagged" }), el("th", { text: "" }))));
      const tb = el("tbody");
      nm.forEach((it) => {
        const inPlan = state.prep.sel.includes(it.r);
        tb.append(el("tr", {},
          el("td", {}, el("span", { class: "need-name", text: R[it.r].name }), it.t !== R[it.r].name ? el("span", { class: "row-detail", text: `on shelf as ${it.t}` }) : null),
          el("td", {}, el("span", { class: `lvl ${it.st.s}`, text: it.st.s })),
          el("td", { text: it.unit ? `${it.area} · ${it.unit}` : it.area }),
          el("td", { text: timeAgo(it.st.at) + (it.st.by ? ` · ${it.st.by}` : "") }),
          el("td", {}, el("button", { class: `btn small${inPlan ? " ghost" : ""}`, type: "button", disabled: inPlan ? true : null, onclick: () => setPrep({ sel: [...state.prep.sel, it.r] }) }, inPlan ? "In plan" : "Plan it")),
        ));
      });
      tbl.append(tb);
      need.append(el("div", { class: "scroll-x" }, tbl));
      const missing = nm.filter((it) => !state.prep.sel.includes(it.r)).map((it) => it.r);
      if (missing.length > 1) need.append(el("button", { class: "btn", type: "button", onclick: () => { setPrep({ sel: [...new Set([...state.prep.sel, ...missing])] }); state.prepView = "plan"; render(); } }, `Plan all ${missing.length}`));
    }
    root.append(need);
    root.append(weekSection());
    // sub-tabs
    const sub = el("div", { class: "subtabs", role: "tablist" });
    [["recipes", "Recipes"], ["plan", `Prep day${state.prep.sel.length ? ` · ${state.prep.sel.length}` : ""}`]].forEach(([id, label]) => { sub.append(el("button", { class: `subtab${state.prepView === id ? " is-on" : ""}`, role: "tab", type: "button", onclick: () => { state.prepView = id; render(); } }, label)); });
    root.append(sub);
    if (state.prepView === "recipes") {
      const ctl = el("div", { class: "controls" });
      const kinds = el("div", { class: "seg" });
      [["batch", "Drinks"], ["prep", "Preps"]].forEach(([k, l]) => { kinds.append(el("button", { class: `seg-btn${state.recipeKind === k ? " is-on" : ""}`, type: "button", onclick: () => { state.recipeKind = k; render(); } }, l)); });
      ctl.append(kinds, el("input", { class: "search", type: "search", placeholder: "Search recipes", value: state.recipeFilter, oninput: (e) => { state.recipeFilter = e.target.value; renderBody(); } }));
      root.append(ctl, recipeList(state.recipeKind, state.recipeFilter));
    } else renderPlan(root);
  }
  function renderPlan(root) {
    const sel = state.prep.sel.filter(makeable);
    const tray = el("div", { class: "tray" });
    sel.forEach((id) => { tray.append(el("span", { class: "chip sel" }, R[id].name, el("button", { class: "chip-x", type: "button", "aria-label": `Remove ${R[id].name}`, onclick: () => setPrep({ sel: sel.filter((x) => x !== id) }) }, "✕"))); });
    tray.append(el("button", { class: "btn small", type: "button", onclick: () => { state.picker = !state.picker; render(); } }, state.picker ? "Done picking" : "+ Add drinks or preps"));
    if (sel.length) tray.append(el("button", { class: "btn small ghost", type: "button", onclick: () => { if (confirm("Reset this prep day? All checks are cleared.")) setPrep({ sel: [], checks: {} }); } }, "Reset day"));
    root.append(tray);
    if (state.picker) {
      const pick = el("div", { class: "picker" });
      ["batch", "prep"].forEach((kind) => {
        pick.append(el("h3", { class: "cat-head", text: kind === "batch" ? "Drinks" : "Preps" }));
        const cats = {};
        byKind(kind).forEach((r) => { const c = isDead(r) ? "Discontinued" : r.cat; (cats[c] = cats[c] || []).push(r); });
        Object.keys(cats).sort((a, b) => (a === "Discontinued") - (b === "Discontinued") || (a < b ? -1 : a > b ? 1 : 0)).forEach((cat) => {
          const det = el("details", { class: "bucket" });
          const n = cats[cat].filter((r) => sel.includes(r.id)).length;
          det.append(el("summary", {}, el("span", { text: cat }), el("span", { class: "sec-count", text: `${n}/${cats[cat].length}` })));
          const wall = el("div", { class: "chipwall" });
          cats[cat].sort((a, b) => a.name.localeCompare(b.name)).forEach((r) => {
            const on = sel.includes(r.id);
            wall.append(el("button", { class: `pick-chip${on ? " is-on" : ""}`, type: "button", "aria-pressed": on ? "true" : "false", onclick: () => setPrep({ sel: on ? sel.filter((x) => x !== r.id) : [...sel, r.id] }) }, r.name));
          });
          det.append(wall); pick.append(det);
        });
      });
      root.append(pick);
    }
    if (!sel.length) { root.append(el("p", { class: "empty", text: "No batches picked" })); return; }
    const P = plan(sel);
    const wrap = el("div", { class: "plan" });
    const ck = (k) => !!state.prep.checks[k];
    // raw
    let done = 0, total = 0;
    const rawSec = el("section", { class: "phase" });
    const rawRows = [];
    let lastTier = -1;
    P.raw.forEach((row) => {
      const key = `raw:${row.name.toLowerCase()}`;
      total++; if (ck(key)) done++;
      if (row.tier !== lastTier) { lastTier = row.tier; rawRows.push(el("h4", { class: "tier-head", text: tierName[row.tier] })); }
      const parts = [];
      if (row.g) parts.push(state.oz ? `${fmtNum(row.g / OZ)} oz` : `${fmtNum(row.g)} g`);
      for (const u in row.extra) parts.push(`${fmtNum(row.extra[u])} ${u}`);
      rawRows.push(el("button", { class: `row duty small${ck(key) ? " is-done" : ""}`, type: "button", "aria-pressed": ck(key) ? "true" : "false", onclick: () => togglePrepCheck(key) },
        el("span", { class: "tick", "aria-hidden": "true" }), el("span", { class: "row-body" }, el("span", { class: "row-title" }, row.name, ck(key) && prepBy(key) ? el("span", { class: "by", text: prepBy(key) }) : null)), el("span", { class: "ing-amt", text: parts.join(" + ") || "as needed" })));
    });
    rawSec.append(el("h3", { class: "phase-head" }, el("span", { text: "1 · Gather raw" }), el("span", { class: "sec-count", text: `${done}/${total}` })), ...rawRows);
    wrap.append(rawSec);
    // build-up
    function stepBlock(rid, prefix, extraLabel) {
      const r = R[rid];
      const rows = []; let d = 0, t = 0;
      r.ings.forEach((ing, i) => {
        const key = `${prefix + rid}:${i}`; t++; if (ck(key)) d++;
        const label = ing.p && R[ing.p] ? R[ing.p].name : ing.n;
        rows.push(el("button", { class: `row duty small${ck(key) ? " is-done" : ""}`, type: "button", "aria-pressed": ck(key) ? "true" : "false", onclick: () => togglePrepCheck(key) },
          el("span", { class: "tick", "aria-hidden": "true" }), el("span", { class: "row-body" }, el("span", { class: "row-title" }, label, ck(key) && prepBy(key) ? el("span", { class: "by", text: prepBy(key) }) : null)), el("span", { class: "ing-amt", text: ing.a || "" })));
      });
      const block = el("div", { class: `step${d === t && t ? " is-done" : ""}` });
      block.append(el("div", { class: "step-head" }, el("span", { class: "step-name", text: (prefix === "b:" ? "Make " : "Assemble ") + r.name }), el("span", { class: "sec-count", text: `${d}/${t}` })));
      if (extraLabel) block.append(el("p", { class: "lead", text: extraLabel }));
      block.append(...rows);
      if (r.method) block.append(el("p", { class: "method-line", text: r.method }));
      return block;
    }
    if (P.build.length) {
      const b = el("section", { class: "phase" }, el("h3", { class: "phase-head" }, el("span", { text: "2 · Build up" }), el("span", { class: "sec-count", text: "longest brew first" })));
      P.build.forEach((s) => { b.append(stepBlock(s.rid, "b:", R[s.rid].leadl || "")); });
      wrap.append(b);
    }
    const a = el("section", { class: "phase" }, el("h3", { class: "phase-head" }, el("span", { text: `${P.build.length ? "3" : "2"} · Assemble` })));
    P.assemble.forEach((s) => { a.append(stepBlock(s.rid, "a:", s.eta ? `earliest ready ${humanEta(s.eta)}` : "")); });
    wrap.append(a);
    root.append(wrap);
  }

  function renderCocktails(root) {
    root.append(el("header", { class: "tab-head" }, el("h2", { text: "Cocktails" })));
    root.append(el("div", { class: "controls" }, el("input", { class: "search", type: "search", placeholder: "Search drinks", value: state.cocktailFilter, oninput: (e) => { state.cocktailFilter = e.target.value; renderBody(); } })));
    const q = state.cocktailFilter.trim().toLowerCase();
    const list = el("div", { class: "rlist" });
    const items = byKind("cocktail").filter((r) => !q || r.name.toLowerCase().includes(q) || (r.cat || "").toLowerCase().includes(q) || r.ings.some((i) => i.n.toLowerCase().includes(q)))
      .sort(deadLast);
    const dead = deadBucket(items);
    let lastCat = null;
    items.forEach((r) => {
      const gone = isDead(r), into = gone ? dead : list;
      if (!gone && r.cat !== lastCat) { lastCat = r.cat; list.append(el("h3", { class: "cat-head", text: r.cat })); }
      const open = state.openRecipe === r.id;
      into.append(el("button", { class: `row rrow${open ? " is-open" : ""}`, type: "button", "aria-expanded": open ? "true" : "false", onclick: () => { state.openRecipe = open ? null : r.id; render(); } },
        el("span", { class: "row-body" }, el("span", { class: "row-title", text: r.name }), el("span", { class: "row-detail", text: [gone ? liveCat(r.cat) : null, r.glass, r.garnish].filter(Boolean).join(" · ") })), el("span", { class: "chev", "aria-hidden": "true" })));
      if (open) {
        const card = el("div", { class: "recipe-panel spec" });
        const dl = el("dl", { class: "spec-grid" });
        if (r.glass) dl.append(el("dt", { text: "Glass" }), el("dd", { text: r.glass }));
        if (r.garnish) dl.append(el("dt", { text: "Garnish" }), el("dd", { text: r.garnish }));
        if (r.desc) dl.append(el("dt", { text: "Build" }), el("dd", { text: r.desc }));
        if (r.allergy) dl.append(el("dt", { text: "Allergy" }), el("dd", { text: r.allergy }));
        if (r.notes) dl.append(el("dt", { text: "Notes" }), el("dd", { text: r.notes }));
        card.append(dl);
        if (r.ings.length) {
          const ings = el("div", { class: "ings" });
          r.ings.forEach((ing) => { ings.append(el("div", { class: "ing" }, el("span", { class: "ing-name", text: ing.n }), el("span", { class: "leader" }), el("span", { class: `ing-amt${ing.a === "in batch" ? " muted" : ""}`, text: ing.a || "" }))); });
          card.append(el("h4", { class: "spec-h", text: "What is in it" }), ings);
        }
        if (r.batch && R[r.batch]) card.append(el("button", { class: "btn ghost small", type: "button", onclick: () => { state.tab = "prep"; state.prepView = "recipes"; state.recipeKind = "batch"; state.recipeFilter = ""; state.openRecipe = r.batch; render(); window.scrollTo(0, 0); } }, `Open the ${R[r.batch].name} batch card`));
        into.append(card);
      }
    });
    if (items.some(isDead)) list.append(dead);
    if (!items.length) list.append(el("p", { class: "empty", text: "Nothing matches." }));
    root.append(list);
  }

  // the map lives in work.db and is drawn and edited by static/map.jsx (Workbench pick 2026-11-12)
  function renderMap(root) { window.JcUI.mountMap(root); }

  function renderStock(root) {
    const lo = lowOut();
    root.append(el("header", { class: "tab-head" }, el("h2", { text: "Stock" })));
    const sum = el("section", { class: `lowout${lo.length ? " has-items" : ""}` });
    sum.append(el("h3", { class: "need-head" }, el("span", { text: "Low and out" }), el("span", { class: "sec-count", text: lo.length ? `${lo.length} items` : "all clear" })));
    if (lo.length) {
      const w = el("div", { class: "lowrows" });
      lo.sort((a, b) => (a.st.s === "out" ? 0 : 1) - (b.st.s === "out" ? 0 : 1) || a.t.localeCompare(b.t)).forEach((it) => { w.append(el("div", { class: "row lorow" },
        el("span", { class: "row-body" }, el("span", { class: "row-title", text: it.t }), el("span", { class: "row-detail", text: `${it.area + (it.unit ? ` \u00b7 ${it.unit}` : "")} \u00b7 ${timeAgo(it.st.at)}${it.st.by ? ` \u00b7 ${it.st.by}` : ""}` })),
        el("span", { class: `lvl ${it.st.s}`, text: it.st.s }))); });
      sum.append(w);
    }
    root.append(sum);
    const ctl = el("div", { class: "controls" });
    ctl.append(el("input", { class: "search", type: "search", placeholder: "Find an item", value: state.stockFilter, oninput: (e) => { state.stockFilter = e.target.value; renderBody(); } }));
    ctl.append(el("button", { class: `btn small${state.stockOnlyLow ? "" : " ghost"}`, type: "button", "aria-pressed": state.stockOnlyLow ? "true" : "false", onclick: () => { state.stockOnlyLow = !state.stockOnlyLow; render(); } }, "Only low / out"));
    root.append(ctl);
    const q = state.stockFilter.trim().toLowerCase();
    const groups = new Map();
    JC.stock.forEach((it) => {
      const st = state.stock[it.k];
      if (q && !it.t.toLowerCase().includes(q)) return;
      if (state.stockOnlyLow && !(st && (st.s === "low" || st.s === "out"))) return;
      const g = it.area + (it.unit ? ` · ${it.unit}` : "");
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(it);
    });
    if (!groups.size) root.append(el("p", { class: "empty", text: state.stockOnlyLow ? "Nothing is flagged." : "Nothing matches." }));
    for (const [g, items] of groups) {
      const det = el("details", { class: "unit", open: q || state.stockOnlyLow || g.startsWith("Bar Room") ? true : null });
      const flagged = items.filter((it) => state.stock[it.k] && state.stock[it.k].s && state.stock[it.k].s !== "good").length;
      det.append(el("summary", {}, el("span", { class: "unit-name", text: g }), el("span", { class: `sec-count${flagged ? " warn" : ""}`, text: flagged ? `${flagged} flagged` : items.length })));
      let lastSec = null;
      items.forEach((it) => {
        if (it.sec !== lastSec) { lastSec = it.sec; if (it.sec) det.append(el("h5", { class: "shelf-name", text: it.sec })); }
        const st = state.stock[it.k] || {};
        const row = el("div", { class: `row stockrow${st.s ? ` is-${st.s}` : ""}` });
        row.append(el("span", { class: "row-body" }, el("span", { class: "row-title", text: it.t }), st.at && st.s ? el("span", { class: "row-detail", text: timeAgo(st.at) + (st.by ? ` · ${st.by}` : "") }) : null));
        const seg = el("div", { class: "seg lvlseg", role: "group", "aria-label": `${it.t} level` });
        ["good", "low", "out"].forEach((s) => { seg.append(el("button", { class: `seg-btn ${s}${st.s === s ? " is-on" : ""}`, type: "button", "aria-pressed": st.s === s ? "true" : "false", onclick: () => setStock(it.k, s) }, s)); });
        row.append(seg);
        det.append(row);
      });
      root.append(det);
    }
  }

  // ---------- root render ----------
  let raf = 0;
  function render() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; renderTabs(); renderBody(); stampSync(); }); }
  function renderBody() {
    const root = $("#panel");
    const active = document.activeElement; const keep = active?.classList?.contains("search") ? { sel: active.selectionStart } : null;
    root.replaceChildren();
    ({ open: renderOpen, close: renderClose, prep: renderPrep, cocktails: renderCocktails, map: renderMap, stock: renderStock })[state.tab](root);
    if (keep) { const s = $(".search", root); if (s) { s.focus(); try { s.setSelectionRange(keep.sel, keep.sel); } catch { } } }
  }

  // ---------- boot ----------
  function boot() {
    state.today = barDate(); state.day = state.today;
    render();
    connect();
    if (window.hubRead && !window.JC_SHIFTS) window.hubRead.back(() => { if (state.shiftWeek) loadShifts(state.shiftWeek, isoShift(state.shiftWeek, 6)); });
    // roll the day over at 05:00 if the page is left open
    setInterval(() => { const t = barDate(); if (t !== state.today) { const wasToday = isToday(); state.today = t; if (wasToday) { state.day = t; subscribeDay(t); } render(); } }, 60 * 1000);
  }
  // iOS Safari pinch-zooms straight through touch-action, so refuse the gesture itself.
  ["gesturestart", "gesturechange", "gestureend"].forEach((g) => { document.addEventListener(g, (e) => e.preventDefault(), { passive: false }); });
  // trackpad pinch and ctrl+wheel arrive as a wheel event, not a gesture
  document.addEventListener("wheel", (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
  // and a second finger landing anywhere is a pinch, never a scroll on this page
  document.addEventListener("touchmove", (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });

  // ---------- React mount ----------
  // The board paints #tabs and #panel imperatively (identical markup to the old inline script);
  // React owns the #panel root, the error boundary and the data-react-mounted marker. Board renders
  // nothing itself, so React never touches the children the painters manage.
  function Board() {
    React.useEffect(() => {
      $("#panel").setAttribute("data-react-mounted", "jc");
      boot();
    }, []);
    return null;
  }
  class ErrorBoundary extends React.Component {
    constructor(p) { super(p); this.state = { err: null }; }
    static getDerivedStateFromError(err) { return { err }; }
    render() {
      if (this.state.err) return <div className="hub-error">page failed to load: {String(this.state.err.message || this.state.err)}</div>;
      return this.props.children;
    }
  }
  window.JcUI.Board = Board;
  ReactDOM.createRoot($("#panel")).render(<ErrorBoundary><Board /></ErrorBoundary>);
})();
