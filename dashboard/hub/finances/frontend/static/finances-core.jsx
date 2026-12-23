/* Finances · 1 of 5 (React): formatters, API helpers, the payee flip, the earnings tab (totals strip,
   expected forecast, grouped periods table) and the tab shell. Ported from finances.js lines 1-600
   and the template's body markup. Creates window.FinancesUI; the other four files assign into it and
   declare nothing else at top level. The plain page painted by hand with innerHTML; here each panel
   keeps its data in state and draws the same DOM and classes. The footer is the shared
   StatusStrip (topbar.jsx), which keeps its own clock. Every read
   keeps the plain page's failure behaviour (a failed totals read stays "loading...", a failed
   period list says so); a response that arrives after the table was rebuilt is dropped. */
window.FinancesUI = window.FinancesUI || {};
(() => {
  const { useState, useEffect, useRef } = React;
  const U = window.FinancesUI;

  const money = (v) => v == null ? "--" : `$${Number(v).toFixed(2)}`;
  // Exact cents, always (never rounded, see the money-shows-exact-cents rule), but
  // with thousands separators: "$8,250.40" reads at a glance where "$8250.40" does not.
  const moneyC = (v) => v == null ? "--" : (v < 0 ? "-$" : "$") +
    Math.abs(Number(v)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const hrs   = (v) => v == null ? "--" : Number(v).toFixed(2);

  const MONTH_FULL = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];
  const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const DOW_NAME = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  // dates drop the year (it's the enclosing group) but keep month, since a period/shift can fall in another month.
  function fmtShortDate(iso) {
    const [, m, d] = iso.split("-");
    return `${MONTH_ABBR[Number(m) - 1]} ${Number(d)}`;
  }
  function fmtPeriod(start, end) {
    return `${fmtShortDate(start)} – ${fmtShortDate(end)}`;
  }

  // source is stored as a slug (data); display wants a proper name.
  // known exceptions (real names that aren't a plain title-case of their slug) go here,
  // everything else falls back to the generic hyphen->title-case conversion.
  const SOURCE_DISPLAY = {
    "juniper-and-co": "Juniper & Co",
    "isshiki-loulou": "Isshiki \u2014 LOULOU",
    "isshiki-salud-soho": "Isshiki \u2014 Salud SoHo",
    "nys-unemployment": "NYS Unemployment",
  };
  const TITLE_CASE_MINOR = new Set(["and", "of", "the", "or", "a", "an", "in"]);
  function sourceLabel(slug) {
    if (SOURCE_DISPLAY[slug]) return SOURCE_DISPLAY[slug];
    return slug.split("-")
      .map((w, i) => (i > 0 && TITLE_CASE_MINOR.has(w)) ? w : w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
  }

  // "16:00" -> "4:00p". The hub's one clock shape (lowercase a/p, no space).
  // Anything that is not HH:MM passes through untouched, so a blank or free-text
  // window still prints itself instead of "NaN:NaNa".
  function fmtHM(hm) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(hm || "").trim());
    if (!m) return String(hm || "");
    const h = Number(m[1]);
    if (h > 23 || Number(m[2]) > 59) return String(hm);
    return `${h % 12 || 12}:${m[2]}${h < 12 ? "a" : "p"}`;
  }

  // "2026-12" -> "December 2026", the full name, for section headers (fmtMonth
  // is the abbreviated one used everywhere else).
  function fmtMonthFull(ym) {
    const [y, m] = ym.split("-");
    return `${MONTH_FULL[Number(m) - 1]} ${y}`;
  }
  // "2026-12-01" -> "Dec 2026". Projection months are always the 1st, so the day is noise.
  function fmtMonth(iso) {
    if (!iso) return "--";
    const [y, m] = iso.split("-");
    return `${MONTH_ABBR[Number(m) - 1]} ${y}`;
  }
  const money0 = (v) => v == null ? "--" : (v < 0 ? "-$" : "$") + Math.abs(Math.round(Number(v))).toLocaleString("en-US");
  // 1st 2nd 3rd 4th ... 11th 12th 13th ... 21st 22nd 23rd
  const ordinal = (n) => n + (["th", "st", "nd", "rd"][(n % 100 - 20) % 10] || ["th", "st", "nd", "rd"][n % 100] || "th");
  const pct = (v) => v == null ? "--" : `${Number(v).toFixed(2)}%`;
  const pct0 = (v) => v == null ? "--" : `${Number.isInteger(Number(v)) ? String(v) : Number(v).toFixed(2)}%`;
  function daysUntil(iso) {
    return Math.ceil((new Date(`${iso}T00:00:00`) - Date.now()) / 86400000);
  }
  // Fractions come off the API as 0..1; the page shows whole-ish percents.
  const share = (v) => v == null ? "--" : `${(v * 100).toFixed(1)}%`;
  // `many` covers the irregulars (person/people); everything else takes the "s".
  const plural = (n, word, many) => `${n} ${n === 1 ? word : (many || `${word}s`)}`;
  const dateRange = (a, b) => a === b ? fmtShortDate(a)
                                      : `${fmtShortDate(a)} – ${fmtShortDate(b)}`;
  function owedDate(iso) {
    if (!iso) return "";
    const [y, m, d] = iso.split("-");
    return `${MONTH_ABBR[Number(m) - 1]} ${Number(d)} ${y.slice(2)}`;
  }

  // ── Last copy first, money held ─────────────────────────────────────────────
  // A figure in a kept copy is Infinity (or -Infinity), not null: it stays visible through every sum, where
  // "x || 0" would turn a null into a wrong total. The watcher below covers any text that shows one.
  hubRead.fill = (v) => typeof v === "number" ? (v < 0 ? -Infinity : Infinity) : typeof v === "string" ? "\u2060" : v;
  // A waiting payment's money is held here and not in money_fields.json: with nothing waiting the answer has no such
  // field, and tests/hub_read_check.py wants every field named there to be in the real answer.
  (window.HUB_HELD || []).find(([re]) => new RegExp(re).test("/finances/api/owed"))?.[1].push("incoming.amount", "incoming.left", "incoming.candidates.due");
  const HELD = /\u2060|\bNaN\b|∞|\$-?Infinity|Infinity%/;
  const body = document.getElementById("body");
  const reads = new Map();                  // what is on screen: name -> { url, data, live, out, run, stop }
  const heldState = () => edits.length || [...reads.values()].some(e => e.out) ? "wait" : "none";
  const ownerOf = (n) => { let el = n.nodeType === 1 ? n : n.parentElement, s; while ((s = el?.closest("svg"))) { el = s; if (!s.parentElement?.closest("svg")) break; el = s.parentElement; } return el; };
  function cover(el) {
    const held = el.tagName === "svg" ? HELD.test(el.textContent) : [...el.childNodes].some(n => n.nodeType === 3 && HELD.test(n.data));
    if (held) el.dataset.held = heldState();
    else if (el.dataset.held && !el.classList.contains("hub-money")) delete el.dataset.held;
  }
  // runs before the browser paints, so a held figure is never seen bare
  new MutationObserver(list => {
    const els = new Set();
    for (const m of list) {
      els.add(ownerOf(m.target));
      for (const n of m.addedNodes) {
        const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
        for (let t = n.nodeType === 3 ? n : w.nextNode(); t; t = w.nextNode()) els.add(ownerOf(t));
      }
    }
    els.forEach(el => el && cover(el));
  }).observe(body, { childList: true, characterData: true, subtree: true });
  const recover = () => body.querySelectorAll("[data-held]").forEach(cover);

  // What he pressed and the Hub has not confirmed: { on: read names, change(data, name) -> the data with the press in it }.
  // They lie on top of what the Hub last said, so every redraw still shows them and a refusal only has to drop its own.
  const edits = [];
  const edited = (name, data) => edits.reduce((d, x) => (x.on.includes(name) ? x.change(d, name) : d), data);

  // The last copy for a part's very first draw; read() then goes straight on to the live answer.
  const first = new Map();
  const last = (url) => { const d = hubRead.last(url)?.data ?? null; if (d) first.set(url, d); return d; };

  // One read of the page, by name: the last copy, then the live answer; a new read of the same name replaces it.
  // onData(data, { kept, again }): again is a read he did not ask for (he left the page or came back).
  // onFail(why) runs only when there is nothing to draw. Resolves once something is drawn, failed, or replaced.
  function read(name, url, onData, onFail) {
    const old = reads.get(name);
    old?.stop();
    old?.done();
    return new Promise(done => {
      const same = old?.url === url && old.data;      // asked again (he came back to the tab): it is drawn at once, not when his saves are through
      const e = { url, done, data: same || (first.get(url) ?? null), live: !!same && old.live, out: false };
      first.delete(url);
      e.prev = old;                           // still what is on screen until this one draws (another filter, his saves not through)
      e.draw = (data, how) => {
        e.data = data;
        e.prev = null;
        try { onData(edited(name, data), how); } catch (err) { console.error(`[finances] ${name}`, err); onFail?.("the answer could not be read"); }
      };
      e.show = () => { if (e.data) e.draw(e.data, { kept: !e.live, again: true }); else e.prev?.show(); };
      e.run = again => {
        e.out = true;
        e.stop?.();
        e.stop = hubRead(url, (data, { kept, failed, error }) => {
          if (!kept || failed) { e.out = false; setTimeout(recover); }
          if (kept && (e.live || e.data)) return done();      // an old copy never replaces what is drawn
          if (!data) { if (!e.data) { console.error(`[finances] ${name}: ${error}`); onFail?.(error); } return done(); }
          e.live = !kept;
          e.draw(data, { kept, again });
          done();
        });
      };
      reads.set(name, e);
      if (same) e.draw(same, { kept: !e.live, again: false });
      e.run(false);
    });
  }
  document.addEventListener("hub-leave", () => reads.forEach(e => {
    if (!e.data) return;
    e.live = false;
    e.draw(hubRead.hold(e.url, e.data), { kept: true, again: true });
  }));
  const readAll = () => { reads.forEach(e => e.run(true)); recover(); };
  hubRead.back(readAll);
  addEventListener("hub-reread", readAll);

  // ── Saving ──────────────────────────────────────────────────────────────────
  // A row added here is called "new-..." until the Hub has numbered it. An id a press held on to can be either name:
  // rows are looked up through real(), and React keys use keyOf(), which never changes.
  const made = {}, born = {};
  const real = id => made[id] ?? id;
  const keyOf = id => born[id] ?? id;

  // Every save. on: the reads that show it, change: what it does to their data (a new object, never the old one edited).
  // They are read again once it has landed, unless reread is false. A form opened on a held figure is refused here
  // (null, and say gets the reason), so a missing figure is never saved over a real one.
  const unreal = (v) => typeof v === "number" ? !Number.isFinite(v) : typeof v === "string" ? /^-?Infinity$|^\u2060$/.test(v)
    : !!v && typeof v === "object" && Object.values(v).some(unreal);
  function save({ on, change, reread = true, say, done, ...o }) {
    if (unreal(o.body)) { say?.("the live figures are not in yet, try again in a moment"); return null; }
    const x = { on, change }, shown = () => on.map(n => reads.get(n)).filter(Boolean);
    const lift = () => { const i = edits.indexOf(x); if (i >= 0) edits.splice(i, 1); };
    return hubSave({
      ...o,
      apply: () => { edits.push(x); shown().forEach(e => e.show()); },
      undo: () => { lift(); shown().forEach(e => e.show()); },
      done: d => {
        if (o.makes) { made[o.makes] = d.id; born[d.id] = o.makes; }
        lift();
        on.forEach(n => { for (let e = reads.get(n); e; e = e.prev) if (e.data) e.data = change(e.data, n); });
        if (o.makes) shown().forEach(e => e.show());
        if (reread) shown().forEach(e => e.run(true));
        done?.(d);
      },
      unclear: lift,   // the "hub-reread" that follows brings what the Hub holds
    });
  }
  const post = (url, data) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data || {}) });
  // A question sent as POST: it changes nothing, so nothing waits for it.
  const postJSON = (url, data) => post(url, data).then(res => res.json().catch(() => ({ error: "server said nothing" })));
  // A pull from the bank or the mailbox: a long run he waits for, not a save. Reads do not wait for it, they only go stale when it lands.
  const pull = (url, data) => post(url, data).finally(() => { hubRead.saving(true); hubRead.saving(false); });
  const getJSON = (url) => fetch(url).then(r => r.json());

  Object.assign(U, { money, moneyC, hrs, MONTH_FULL, MONTH_ABBR, DOW_NAME, fmtShortDate, fmtPeriod, sourceLabel,
    fmtHM, fmtMonthFull, fmtMonth, money0, ordinal, pct, pct0, daysUntil, share, plural, dateRange, owedDate,
    postJSON, getJSON, read, last, save, pull, real, keyOf });

  // ── Earnings history + Spending overview model ──────────────────────────────
  // Pure functions over the /finances/api/earnings rows and a /finances/api/spending reply.
  // No React, no DOM, nothing outside this block: tests/esr-model.selftest.js lifts it by the
  // markers and runs it in node. Money is never rounded here; the views format it.
  /* esr-model:start */
  U.esr = (() => {
    const GROUP_COLORS = ["var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-5)"];
    const OTHER_COLOR = "var(--series-4)";
    const D = (s) => new Date(`${s}T00:00:00Z`);
    const iso = (d) => d.toISOString().slice(0, 10);
    const addDays = (s, n) => { const d = D(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
    const diffDays = (a, b) => Math.round((D(a) - D(b)) / 864e5);
    const dow = (s) => D(s).getUTCDay();
    const addMonths = (s, k) => {
      let y = +s.slice(0, 4), m = +s.slice(5, 7) - 1 + k;
      y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
      const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      return iso(new Date(Date.UTC(y, m, Math.min(+s.slice(8, 10), last))));
    };
    const newestFirst = (a, b) => b.period_start.localeCompare(a.period_start) || b.period_end.localeCompare(a.period_end);

    function sums(list) {
      const o = { hours: 0, tax: 0, gross: 0, net: 0, wages: 0, card: 0, cash: 0, n: list.length };
      for (const e of list) {
        o.hours += e.hours || 0; o.tax += e.tax_withheld || 0; o.gross += e.gross || 0; o.net += e.net || 0;
        o.wages += e.wages || 0; o.card += e.cc_tips_net || 0; o.cash += e.cash_tips || 0;
      }
      return o;
    }

    // Year and month come from period_start, the key Earnings history groups by.
    function earnYears(list) {
      const years = new Map();
      for (const e of [...list].sort(newestFirst)) {
        const y = e.period_start.slice(0, 4), k = e.period_start.slice(0, 7);
        if (!years.has(y)) years.set(y, new Map());
        const ms = years.get(y);
        if (!ms.has(k)) ms.set(k, []);
        ms.get(k).push(e);
      }
      const keys = [...years.keys()].sort().reverse();
      const earliest = keys[keys.length - 1];
      return keys.map(y => {
        const ms = years.get(y);
        const all = [...ms.values()].flat();
        const first = all.map(e => e.period_start).sort()[0];
        return { year: y, partialFrom: y === earliest ? first : null,
          months: [...ms.keys()].sort().reverse().map(k => ({ key: k, periods: ms.get(k), sums: sums(ms.get(k)) })),
          sums: sums(all) };
      });
    }

    // The 12 newest pay periods over all years, never within the shown year.
    function openMonths(list) {
      return new Set([...list].sort(newestFirst).slice(0, 12).map(e => e.period_start.slice(0, 7)));
    }

    // One row per source for a year ("all" for every year). Shift lines are merged per
    // (source, day) first, as the earnings_shift_days view does, so a shift split over
    // two paychecks counts once. weekday is null for a source with no shift lines.
    function sourceYear(list, year) {
      const rows = new Map();
      for (const e of list) {
        if (year !== "all" && e.period_start.slice(0, 4) !== String(year)) continue;
        if (!rows.has(e.source)) rows.set(e.source, []);
        rows.get(e.source).push(e);
      }
      const out = [...rows].map(([source, ps]) => {
        const s = sums(ps);
        const benefit = ps.every(e => e.source_type === "benefits");
        const missing = !benefit && ps.some(e => e.source_type !== "benefits" && e.cc_tips_net == null);
        const tipKind = benefit ? "none" : missing ? "missing" : "ok";
        const tips = s.cash + s.card;
        const days = new Map();
        for (const e of ps) for (const sh of e.shifts || []) {
          if (sh.shift_total == null) continue;
          const d = days.get(sh.shift_date) || { pay: 0, hours: 0 };
          d.pay += sh.shift_total; d.hours += sh.hours || 0;
          days.set(sh.shift_date, d);
        }
        let weekday = null;
        if (days.size) {
          weekday = Array.from({ length: 7 }, () => ({ pay: 0, hours: 0, days: 0, rate: null }));
          for (const [date, d] of days) { const w = weekday[dow(date)]; w.pay += d.pay; w.hours += d.hours; w.days++; }
          for (const w of weekday) w.rate = w.hours > 0 ? w.pay / w.hours : null;
        }
        return { source, n: ps.length, hours: s.hours, rate: s.hours ? s.gross / s.hours : null, tax: s.tax,
          gross: s.gross, net: s.net, tipKind,
          tipShare: tipKind === "ok" && s.gross ? tips / s.gross : null,
          tipsPerHour: tipKind === "ok" && s.hours ? tips / s.hours : null, weekday };
      });
      return out.sort((a, b) => b.net - a.net);
    }

    // Current job = source of the newest period with hours; its net over its hours across periods
    // ending in the 56 days before today (hours > 0 and net > 0), or null.
    function hoursRate(list, today) {
      const cur = [...list].filter(e => e.hours > 0)
        .sort((a, b) => b.period_end.localeCompare(a.period_end) || b.period_start.localeCompare(a.period_start))[0];
      if (!cur) return null;
      const from = addDays(today, -56);
      const win = list.filter(e => e.source === cur.source && e.hours > 0 && e.net > 0 && e.period_end < today && e.period_end >= from);
      if (!win.length) return null;
      return win.reduce((a, e) => a + e.net, 0) / win.reduce((a, e) => a + e.hours, 0);
    }
    function hoursTag(amount, rate) {
      if (rate == null || !(rate > 0)) return null;
      const n = amount / rate;
      let t = n < 10 ? n.toFixed(1) : String(Math.round(n));
      if (t === "10.0") t = "10";
      return `${t} hours`;
    }

    function nextCharge(last, cadence) { return addMonths(last, cadence === "yearly" ? 12 : 1); }

    // firstYear (optional): the book's first charge year. A current-year reply holds only its own
    // year, so it cannot tell whether an earlier year exists; without firstYear a year counts as
    // partial only when its first charge is not Jan 1.
    function spendModel(reply, today, earnList, firstYear) {
      const year = reply.since.slice(0, 4);
      const ex = new Set(reply.not_spend || []);
      const cat = reply.by_category || {};
      const catRows = cat.year || cat.ytd || [];
      const gmap = {};
      for (const r of catRows) gmap[r.category] = r.group || r.category;
      const grp = (t) => !t.category || t.category === "Uncategorized" ? "Uncategorized" : (gmap[t.category] || t.category);
      const inYear = reply.transactions.filter(t => t.date.slice(0, 4) === year);
      const tx = inYear.filter(t => !ex.has(t.category)).map(t => Object.assign({ g: grp(t) }, t));
      const spent = tx.reduce((a, t) => a + t.amount, 0);

      const gt = {}, gn = {};
      for (const t of tx) { gt[t.g] = (gt[t.g] || 0) + t.amount; gn[t.g] = (gn[t.g] || 0) + 1; }
      const top4 = Object.entries(gt).filter(([g]) => g !== "Uncategorized").sort((a, b) => b[1] - a[1]).slice(0, 4).map(x => x[0]);
      const colorOf = (g) => top4.includes(g) ? GROUP_COLORS[top4.indexOf(g)] : OTHER_COLOR;
      const keyOf = (g) => top4.includes(g) ? g : "other";
      const groups = Object.entries(gt).sort((a, b) => b[1] - a[1])
        .map(([name, total]) => ({ name, total, n: gn[name], color: colorOf(name) }));

      // Sunday-ending weeks: the year's first Sunday to the Sunday on or after today / Dec 31
      const isCurrent = year === today.slice(0, 4);
      const j1 = `${year}-01-01`, firstSun = addDays(j1, (7 - dow(j1)) % 7);
      const stop = isCurrent ? today : `${year}-12-31`, lastSun = addDays(stop, (7 - dow(stop)) % 7);
      const weeks = [];
      for (let e = firstSun; e <= lastSun; e = addDays(e, 7)) weeks.push({ start: addDays(e, -6), end: e, spent: 0, by: {}, pay: 0, tx: [] });
      for (const t of tx) {
        const w = weeks[t.date <= firstSun ? 0 : Math.ceil(diffDays(t.date, firstSun) / 7)];
        if (!w) continue;
        w.tx.push(t); w.spent += t.amount;
        const k = keyOf(t.g); w.by[k] = (w.by[k] || 0) + t.amount;
      }
      // the edge weeks reach into the next and last year; their pay counts only inside this one, as their charges do
      for (const e of earnList || []) {
        if (!e.period_end || e.period_end.slice(0, 4) !== year) continue;
        const w = weeks.find(x => e.period_end >= x.start && e.period_end <= x.end);
        if (w) w.pay += e.net || 0;
      }

      const agg = (key) => {
        const o = {};
        for (const t of tx) {
          const k = key(t), r = o[k] || (o[k] = { name: k, total: 0, n: 0, mo: new Set(), g: t.g, cat: t.category || "Uncategorized" });
          r.total += t.amount; r.n++; r.mo.add(t.date.slice(0, 7));
        }
        return Object.values(o).map(r => ({ name: r.name, group: r.g, category: r.cat, color: colorOf(r.g), total: r.total, n: r.n,
          avg: r.total / r.n, months: r.mo.size, perMonth: r.total / r.mo.size, share: spent ? r.total / spent : 0 }))
          .sort((a, b) => b.total - a.total);
      };
      const feeRows = catRows.filter(r => r.category === "Fees & Interest" || r.category === "Sapphire Pref. Fee");
      const firstCharge = inYear.map(t => t.date).sort()[0] || null;
      const partial = firstCharge && (firstYear != null ? year === String(firstYear) : !firstCharge.endsWith("-01-01"));
      return { tx, groups, top4, colorOf, weeks, spent,
        earned: reply.months.reduce((a, m) => a + (m.earnings || 0), 0),
        left: reply.months.reduce((a, m) => a + (m.net || 0), 0),
        partialFrom: partial ? firstCharge : null,
        payees: agg(t => t.payee), cats: agg(t => t.category || "Uncategorized"),
        fees: { total: feeRows.reduce((a, r) => a + r.amount, 0), n: feeRows.reduce((a, r) => a + r.count, 0) },
        uncategorized: gt.Uncategorized || 0 };
    }

    // Five Monday-first weeks from this week's Monday; a live plan lands on its next-charge day.
    // An overdue plan whose date is before this Monday is shown on today (its own `next` stays true).
    function upcoming(reply, today) {
      const live = ((reply.subscriptions?.lines) || []).filter(l => l.live).map(l => {
        const next = nextCharge(l.last, l.cadence);
        return Object.assign({}, l, { next, days: diffDays(next, today), overdue: next < today });
      }).sort((a, b) => a.next.localeCompare(b.next));
      const monday = addDays(today, -((dow(today) + 6) % 7)), end = addDays(monday, 34);
      const weeks5 = Array.from({ length: 5 }, (_, w) => {
        const start = addDays(monday, w * 7);
        return { start, end: addDays(start, 6), days: Array.from({ length: 7 }, (_, d) => {
          const date = addDays(start, d);
          return { date, subs: live.filter(s => (s.next < monday && date === today) || (s.next >= monday && s.next === date)) };
        }) };
      });
      return { weeks5, later: live.filter(s => s.next > end),
        paced: ((reply.recurring?.rows) || []).map(r => ({ name: r.name, category: r.category, monthly: r.monthly })) };
    }

    return { earnYears, openMonths, sourceYear, spendModel, hoursRate, hoursTag, nextCharge, upcoming, sums };
  })();
  /* esr-model:end */


  // ── Payee ───────────────────────────────────────────────────────────────────
  // A payee shows its human title (PAYEE_SHORT, set in the template from book.db);
  // a click flips to the bank's own name and back.

  function Payee({ name }) {
    const [flipped, setFlipped] = useState(false);
    const short = PAYEE_SHORT[name];
    if (!short) return name || "--";
    return (
      <span className="payee-flip" data-alt={flipped ? short : name} title={name}
            onClick={e => { e.preventDefault(); setFlipped(f => !f); }}>{flipped ? name : short}</span>
    );   // preventDefault: a payee inside a <summary> flips without opening the row
  }
  U.Payee = Payee;

  // Per source for the stepper's year (or all years): the figures, tip share, tips per hour, and for a
  // source with shift lines the $/hr by weekday. Tip share reads "not on stub" where a stub never listed
  // tips, a dash where the source has none (benefits).
  const WEEK = [["Mon", 1], ["Tue", 2], ["Wed", 3], ["Thu", 4], ["Fri", 5], ["Sat", 6], ["Sun", 0]];
  function BySource({ list, year }) {
    const rows = list?.length ? U.esr.sourceYear(list, year) : [];
    const strips = rows.filter(r => r.weekday);
    return (
      <section className="by-source" id="by-source">
        <h3>{`by source · ${year === "all" ? "all years" : year}`}</h3>
        {!list ? null : rows.length ? (
          <div className="by-source-scroll">
            <table id="by-source-table">
              <thead><tr><th>source</th><th>hrs</th><th>eff $/hr</th><th>tax</th><th>gross</th><th>net</th><th>tip share</th><th>tips/hr</th></tr></thead>
              <tbody>{rows.map(r => (
                <tr key={r.source} data-source={r.source}>
                  <td><span className="fin-eh-src"><Swatch k={r.source} />{srcName(r.source)}</span></td>
                  <td data-l="hrs">{r.hours ? hrs(r.hours) : "--"}</td>
                  <td data-l="$/hr">{r.rate != null ? `$${r.rate.toFixed(2)}` : "--"}</td>
                  <td data-l="tax">{moneyC(r.tax)}</td>
                  <td data-l="gross">{moneyC(r.gross)}</td>
                  <td className="col-net" data-l="net">{moneyC(r.net)}</td>
                  <td data-l="tips">{r.tipKind === "missing" ? "not on stub" : r.tipKind === "none" ? "--" : r.tipShare == null ? "--" : `${(r.tipShare * 100).toFixed(1)}%`}</td>
                  <td data-l="tips/hr">{r.tipsPerHour != null ? `$${r.tipsPerHour.toFixed(2)}` : "--"}</td>
                </tr>))}</tbody>
            </table>
          </div>
        ) : <p className="by-source-empty">no earnings recorded yet</p>}
        {strips.map(r => {
          const top = Math.max(...r.weekday.map(w => w.rate || 0), 1);
          return (
            <div className="by-source-wk-wrap" key={r.source}>
              <h4>{`${srcName(r.source)}, $/hr by weekday`}</h4>
              <div className="by-source-wk">{WEEK.map(([n, d]) => { const w = r.weekday[d]; return (
                <div key={n} title={w.days ? `${w.days} shifts, ${hrs(w.hours)} h, ${moneyC(w.pay)}` : "no shifts"}>
                  <b>{w.rate != null ? `$${w.rate.toFixed(2)}` : "--"}</b>
                  <i style={{ "--h": w.rate != null ? w.rate / top : 0 }} /><span>{n}</span></div>); })}</div>
            </div>);
        })}
      </section>
    );
  }

  // ── Expected (scheduled shifts × historical day-of-week average) ────────────
  // The forecast is one payload rendered at a chosen buyout multiple. A buyout tips
  // out on actual sales, so its pool is the one input nobody can measure ahead of
  // time, the slider rescales it client-side rather than asking the server, since
  // tips move linearly with it and every other input is fixed.

  // Only the buyout shift moves. Everything downstream is re-derived from the
  // shift list so the month cards and the paychecks can never disagree.
  function shiftsAt(week, mult, base) {
    const k = base ? mult / base : 1;
    return week.shifts.map(s => {
      if (s.shift_kind !== "buyout" || k === 1) return s;
      const tips = s.expected_tips * k;
      return Object.assign({}, s, { expected_tips: tips, expected_total: s.expected_wages + tips });
    });
  }

  function crewLabel(s) {
    const m = /(\d+) tipped coworker/.exec(s.pricing_note || "");
    if (s.shift_kind === "buyout") return "buyout";
    if (!m) return "--";
    const n = Number(m[1]);
    return n === 0 ? "alone" : `${n} on`;
  }

  // Same `assumed` vocabulary as the pricing-inputs table: a shift Sam
  // projected from a recurring pattern must not read like one J&Co actually posted.
  // roster_source is null on a row synced before migration 006, no chip, as before.
  function ShiftRows({ shifts }) {
    return shifts.map((s, i) => (
      <tr className={s.roster_source === "assumed" ? "assumed" : ""} key={i}>
        <td>{fmtShortDate(s.shift_date)}<span className="sr-dow"> {DOW_NAME[s.dow].slice(0, 3)}</span>
          {s.roster_source === "assumed"
            ? <React.Fragment>{" "}<span className="tag-assumed" title="projected from a recurring pattern &mdash; no posted roster covers this date">assumed</span></React.Fragment>
            : null}</td>
        <td className="win">{fmtHM(s.start_at)}&ndash;{fmtHM(s.end_at)}</td>
        <td className="num">{hrs(s.expected_hours)}</td>
        <td><span className={`crew${s.shift_kind === "buyout" ? " crew-buyout" : ""}`}
                  title={s.pricing_note || ""}>{crewLabel(s)}</span></td>
        <td className="num">{`${(s.model_share * 100).toFixed(1)}%`}</td>
        <td className="num dim">{moneyC(s.expected_wages)}</td>
        <td className="num dim">{moneyC(s.expected_tips)}</td>
        <td className="num strong">{moneyC(s.expected_total)}</td>
      </tr>));
  }

  // A week can be entirely projection, the per-row chips say which shifts, this says how much of the money it is.
  function AssumedNote({ w }) {
    const a = w.shifts.filter(s => s.roster_source === "assumed");
    if (!a.length) return null;
    const gross = a.reduce((t, s) => t + s.expected_total, 0);
    const all = a.length === w.shifts.length;
    return <p className="pw-assumed">{`${all ? "This whole paycheck is" : `${moneyC(gross)} of this paycheck is`}` +
      ` projected: ${a.length} ${a.length === 1 ? "shift is" : "shifts are"}` +
      ` a recurring-pattern guess, not a posted roster.`}</p>;
  }

  function Paychecks({ d, mult, base, openWeeks }) {
    const pay = d?.pay;
    if (!pay?.weeks?.length) {
      return (
        <div className="paychecks" hidden>
          <div className="paychecks-head">
            <h4>paychecks</h4>
            <span className="expected-note">Mon–Sun · paid Thu</span>
          </div>
          <ol className="pay-weeks"></ol>
        </div>
      );
    }
    const weeks = pay.weeks.map(w => {
      const shifts     = shiftsAt(w, mult, base);
      const shiftGross = shifts.reduce((a, s) => a + s.expected_total, 0);
      const shiftNet   = shiftGross * pay.withholding_ratio;
      // UI benefit tracks hours, not money, so it rides through the rescale untouched.
      const uiGross    = w.total_gross - w.shift_gross;
      const uiNet      = w.total_net   - w.shift_net;
      return Object.assign({}, w, { shifts, shiftGross, shiftNet, uiGross, uiNet,
               totalNet: shiftNet + uiNet, totalGross: shiftGross + uiGross });
    });
    const peak = Math.max(...weeks.map(w => w.totalNet), 1);
    return (
      <div className="paychecks">
        <div className="paychecks-head">
          <h4>paychecks</h4>
          <span className="expected-note">Mon–Sun · paid Thu</span>
        </div>
        <ol className="pay-weeks">
          {weeks.map(w => {
            const hours = w.shifts.reduce((a, s) => a + s.expected_hours, 0);
            const bits  = [`${w.shifts.length} ${w.shifts.length === 1 ? "shift" : "shifts"}`, `${hrs(hours)}h`];
            if (w.ui_effective_days) {
              bits.push(`${w.ui_effective_days} benefit ${w.ui_effective_days === 1 ? "day" : "days"}`);
            }
            return (
              <li className="pay-week" key={w.pay_date}>
                <details data-week={w.pay_date} open={openWeeks.has(w.pay_date)}
                         onToggle={e => { e.currentTarget.open ? openWeeks.add(w.pay_date) : openWeeks.delete(w.pay_date); }}>
                  <summary>
                    <span className="pw-caret" aria-hidden="true"></span>
                    <span className="pw-date">{fmtShortDate(w.pay_date)}</span>
                    <HubCharts.BarTrack className="pw-track" barClass="pw-bar" decorative value={w.totalNet} max={peak} />
                    <span className="pw-net">{moneyC(w.totalNet)}</span>
                    <span className="pw-sub">{`${fmtPeriod(w.week_start, w.week_end)} · ${bits.join(" · ")}`}</span>
                  </summary>
                  <table className="dow-table shift-table">
                    <thead><tr><th>shift</th><th>window</th><th className="num">hrs</th><th>crew</th>
                      <th className="num">share</th><th className="num">wages</th><th className="num">tips</th>
                      <th className="num">total</th></tr></thead>
                    <tbody><ShiftRows shifts={w.shifts} /></tbody>
                  </table>
                  <p className="pw-split">{`shifts ${moneyC(w.shiftGross)} gross → ${moneyC(w.shiftNet)} net` +
                    (w.uiGross ? ` · unemployment ${moneyC(w.uiGross)} → ${moneyC(w.uiNet)} net` : "")}</p>
                  <AssumedNote w={w} />
                </details>
              </li>
            );
          })}
        </ol>
      </div>
    );
  }

  // Month cards are summed from the same rescaled shift list, not from the
  // server's month totals, so the slider can never leave the two disagreeing.
  function monthTotals(d, mult, base) {
    const out = {};
    for (const w of d.pay?.weeks || []) {
      for (const s of shiftsAt(w, mult, base)) {
        const k = `${s.month}|${s.source}`;
        out[k] = (out[k] || 0) + s.expected_total;
      }
    }
    return out;
  }

  function ExpMonths({ d, mult, base }) {
    const sums = monthTotals(d, mult, base);
    return d.months.map(m0 => {
      const sources = m0.sources.map(s => Object.assign({}, s, {
        expected_total: sums[`${m0.month}|${s.source}`] ?? s.expected_total }));
      const shiftTotal = sources.reduce((a, s) => a + s.expected_total, 0);
      const m = Object.assign({}, m0, { sources, shift_total: shiftTotal,
                  expected_total: shiftTotal + (m0.ui ? m0.ui.gross : 0) });
      // Shift income splits per job; UI is its own line. With one job and no UI the
      // breakdown just restates the total, so it only renders when there's a split.
      const parts = m.sources.filter(s => s.expected_total > 0.005 || s.scheduled_shifts).map(s => [sourceLabel(s.source),
        `${s.scheduled_shifts} ${s.scheduled_shifts === 1 ? "shift" : "shifts"} · ${moneyC(s.expected_total)}`]);
      if (m.ui && m.ui.gross > 0.005) {
        parts.push(["Unemployment",
          `${m.ui.effective_days} eff ${m.ui.effective_days === 1 ? "day" : "days"} · ${moneyC(m.ui.gross)}`]);
      }
      const missed = (d.sync_audit?.missed || []).filter(x => x.date.startsWith(m.month));
      return (
        <div className="exp-month" key={m.month}>
          <div className="exp-month-head"><h4>{fmtMonthFull(m.month)}</h4>
            {missed.length
              ? <span className="exp-flag exp-flag-warn" title={`on the calendar but not counted here \u2014 ` +
                  `${missed.map(x => `${x.date} ${x.summary}`).join(", ")}`}>{`${missed.length} missed?`}</span>
              : null}
            {m.shifts_assumed
              ? <span className="exp-flag" title="projected from a recurring pattern &mdash; no posted roster covers those dates">{`${m.shifts_assumed} projected`}</span>
              : null}
            {m.shifts_priced_by_fallback
              ? <span className="exp-flag" title="no history for that day of week &mdash; priced at the job's overall average">{`${m.shifts_priced_by_fallback} estimated`}</span>
              : null}</div>
          <div className="exp-total">{moneyC(m.expected_total)}</div>
          <div className="exp-sub">{`${m.scheduled_shifts} scheduled ${m.scheduled_shifts === 1 ? "shift" : "shifts"}` +
            (m.jobs > 1 ? ` · ${m.jobs} jobs` : "") +
            (m.ui ? ` · ${m.ui.weeks} benefit ${m.ui.weeks === 1 ? "week" : "weeks"}` : "")}</div>
          <div className="exp-srcs">{parts.length < 2 ? null : parts.map(([name, figs]) => (
            <span className="exp-src" key={name}>
              <span className="exp-src-name">{name}</span>
              <span className="exp-src-figs">{figs}</span>
            </span>))}</div>
        </div>
      );
    });
  }

  function Expected({ data }) {
    const d = data?.d;
    const pricing = data?.pricing;
    const base = data ? data.base : null;
    // the slider rests at the stored multiple until he moves it
    const [dragged, setMult] = useState(null);
    const mult = dragged != null ? dragged : (base || 1);
    const openWeeks = useRef(new Set()).current;

    const buyout = d ? (d.pay?.weeks || []).flatMap(w => shiftsAt(w, mult, base)).find(s => s.shift_kind === "buyout") : null;

    // Assumed inputs ship with verified=0 specifically so they can be labelled here;
    // a back-solved density must never read with the same authority as a paid rate.
    const pRows = d ? [
      ...(pricing?.points || []).map(p => [`${p.role.replace(/_/g, " ")} points`,
        String(p.points), p.verified, p.note]),
      // buyout_multiple is deliberately absent: it has its own labelled slider
      // right above, and listing a stored 2.5× beside a slider the user has
      // dragged to 3.5× reads as the page contradicting itself.
      ...(pricing?.params || []).filter(p => p.key !== "buyout_multiple")
        .map(p => [p.key.replace(/_/g, " "), `${moneyC(p.value)}/h`, p.verified, p.note]),
    ] : [];
    // avg / hr is the figure the fallback actually multiplies by (migration 007);
    // avg / shift stays visible beside it because it is what the sample really is.
    const perHr = r => (r.avg_hours ? moneyC(r.avg_shift_total / r.avg_hours) : "--");
    const uiShown = !!(d?.ui_claim && d.ui_weeks?.length);
    const c = uiShown ? d.ui_claim : null;

    return (
      <section className="expected" id="expected" hidden={!d}>
        <div className="expected-head">
          <h3>expected</h3>
          <span className="expected-note">shifts + unemployment</span>
        </div>
        <div className="expected-months">{d ? <ExpMonths d={d} mult={mult} base={base} /> : null}</div>

        <Paychecks d={d} mult={mult} base={base} openWeeks={openWeeks} />

        <div className="buyout-knob" hidden={!buyout}>
          <div className="knob-line">
            <label htmlFor="buyout-mult">buyout sales</label>
            {base
              ? <input type="range" id="buyout-mult" min="1.5" max="3.5" step="0.1"
                       aria-describedby="buyout-readout" value={mult}
                       onChange={e => setMult(Number(e.target.value))} />
              : <input type="range" id="buyout-mult" min="1.5" max="3.5" step="0.1"
                       aria-describedby="buyout-readout" />}
            <output id="buyout-readout" htmlFor="buyout-mult">{buyout ? `${fmtShortDate(buyout.shift_date)} pays ${moneyC(buyout.expected_total)}` : ""}</output>
          </div>
          <p className="knob-note">{buyout ? `${mult.toFixed(1)}× Sunday pool · ${moneyC(buyout.expected_tips)} tips · ${moneyC(buyout.expected_wages)} wages` : ""}</p>
        </div>

        <details className="expected-basis expected-inputs" hidden={!pRows.length}>
          <summary>inputs</summary>
          <table className="dow-table">
            <thead><tr><th>input</th><th className="hub-num">value</th><th>basis</th></tr></thead>
            <tbody>{pRows.map(([name, val, ok, note], i) => (
              <tr className={ok ? "" : "assumed"} key={i}>
                <td>{name}{ok ? null : <React.Fragment>{" "}<span className="tag-assumed">assumed</span></React.Fragment>}</td>
                <td className="hub-num">{val}</td>
                <td className="win">{note || ""}</td>
              </tr>))}</tbody>
          </table>
        </details>
        <details className="expected-basis expected-dow">
          <summary>day-of-week averages</summary>
          <p className="expected-note">unmodelled shift: hours × day avg / hr</p>
          <table className="dow-table">
            <thead><tr><th>job</th><th>day</th><th>avg / shift</th><th>avg / hr</th><th>shifts</th><th>sample window</th></tr></thead>
            <tbody>{d ? [
              ...d.dow_avg.map((r, i) => (
                <tr key={`d${i}`}>
                  <td>{sourceLabel(r.source)}</td>
                  <td>{DOW_NAME[r.dow]}</td>
                  <td className="hub-num">{moneyC(r.avg_shift_total)}</td>
                  <td className="hub-num strong">{perHr(r)}</td>
                  <td className="hub-num">{r.sample_shifts}</td>
                  <td className="win">{`${fmtShortDate(r.first_shift)} – ${fmtShortDate(r.last_shift)}`}</td>
                </tr>)),
              ...d.fallback_avg.map((r, i) => (
                <tr className="fb-row" key={`f${i}`}>
                  <td>{sourceLabel(r.source)}</td>
                  <td>any day</td>
                  <td className="hub-num">{moneyC(r.avg_shift_total)}</td>
                  <td className="hub-num strong">{perHr(r)}</td>
                  <td className="hub-num">{r.sample_shifts}</td>
                  <td className="win">used when that day has no history</td>
                </tr>)),
            ] : null}</tbody>
          </table>
        </details>
        <details className="expected-basis expected-ui" hidden={!uiShown}>
          <summary>unemployment, week by week</summary>
          <p className="ui-note">{c ? `${c.days_remaining} of ${Math.round(c.max_payable / c.day_rate)} effective days left` +
            ` · ${moneyC(c.day_rate)} each · claim ends ${c.benefit_year_end}` +
            ` · forecast stops at the last rostered shift (${c.horizon}), since an empty` +
            ` calendar past that means not-yet-scheduled, not a week off` : ""}</p>
          <table className="dow-table">
            <thead><tr><th>week ending</th><th className="hub-num">shifts</th><th className="hub-num">hours</th><th className="hub-num">eff. days</th><th className="hub-num">benefit</th><th></th></tr></thead>
            <tbody>{uiShown ? d.ui_weeks.map((w, i) => (
              <tr key={i}>
                <td>{fmtShortDate(w.week_end)}</td>
                <td className="hub-num">{w.shifts}</td>
                <td className="hub-num">{w.hours.toFixed(2)}</td>
                <td className="hub-num">{w.effective_days}</td>
                <td className="hub-num">{moneyC(w.gross)}</td>
                <td className="win">{w.capped_by_claim ? "claim exhausted mid-week" : ""}</td>
              </tr>)) : null}</tbody>
          </table>
        </details>
      </section>
    );
  }

  // ── Earnings history (Glass bands): year band > month bands > pay-period rows ───────────────
  // Year and month group by period_start (U.esr.earnYears). Open months are kept per month key.

  const Chev = ({ d }) => <svg className="fin-h-g" viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;

  // Year stepper shared with Spending. years: year strings, newest first. year: one of them or "all".
  // onStep(target): target is a year string or "all". partialFrom (ISO date) draws "partial: from <Mon D>"
  // beside it, tip is that label's tooltip. all={false} drops the All years control. id goes on the pill.
  function YearStepper({ years, year, onStep, partialFrom, tip, all = true, id }) {
    const i = years.indexOf(year), isAll = year === "all";
    return (
      <React.Fragment>
        <div className="fin-eh-step hub-stepper" role="group" aria-label="year" id={id}>
          <button type="button" className="fin-eh-sbtn hub-stepper-btn" aria-label="earlier year" disabled={isAll || i < 0 || i >= years.length - 1}
                  onClick={() => onStep(years[i + 1])}><Chev d="M15 5l-7 7 7 7" /></button>
          <span className="fin-eh-yr hub-stepper-val">{isAll ? "All years" : year}</span>
          <button type="button" className="fin-eh-sbtn hub-stepper-btn" aria-label="later year" disabled={isAll || i <= 0}
                  onClick={() => onStep(years[i - 1])}><Chev d="M9 5l7 7-7 7" /></button>
          {all ? <button type="button" className={`fin-eh-all hub-stepper-all${isAll ? " on is-on" : ""}`} aria-pressed={isAll}
                         onClick={() => onStep(isAll ? years[0] : "all")}>All years</button> : null}
        </div>
        {partialFrom ? <span className="fin-eh-partial" title={tip || undefined}>{`partial: from ${fmtShortDate(partialFrom)}`}</span> : null}
      </React.Fragment>
    );
  }
  U.YearStepper = YearStepper;

  // names and colours of the pay sources; an unknown source falls back to the hatched "other" colour
  const SRC = {
    "juniper-and-co": ["Juniper & Co", "var(--series-1)"],
    "isshiki-loulou": ["Isshiki LouLou", "var(--series-2)"],
    "isshiki-salud-soho": ["Isshiki Salud SoHo", "var(--series-3)"],
    "nys-unemployment": ["NYS unemployment", "var(--series-4)"],
  };
  const srcName = (k) => (SRC[k] || [sourceLabel(k)])[0];
  const srcColor = (k) => (SRC[k] || [null, "var(--series-4)"])[1];
  const Swatch = ({ k }) => <i className={`fin-eh-sw${srcColor(k) === "var(--series-4)" ? " fin-eh-hx" : ""}`} style={{ "--c": srcColor(k) }} />;

  // ponytail: twin of finances.css @keyframes fin-eh-open; change both together
  const FIN_OPEN = { duration: 240, keyframes: [{ opacity: 0, transform: "translateY(-6px)", filter: "blur(3px)" }, { opacity: 1, transform: "none", filter: "none" }] };

  // Enter and Space do the click on every role=button row
  const rowKeys = (go) => (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault(); // Space otherwise scrolls the page
    go(e);
  };

  const Figs = ({ s }) => (
    <React.Fragment>
      <span className="fin-eh-n" data-l="hrs">{s.hours ? `${hrs(s.hours)} h` : "--"}</span>
      <span className="fin-eh-n" data-l="$/hr">{s.hours > 0 && s.gross != null ? `$${(s.gross / s.hours).toFixed(2)}` : "--"}</span>
      <span className="fin-eh-n" data-l="tax">{moneyC(s.tax)}</span>
      <span className="fin-eh-n" data-l="gross">{moneyC(s.gross)}</span>
      <span className="fin-eh-n fin-eh-net" data-l="net">{moneyC(s.net)}</span>
    </React.Fragment>
  );
  const Caret = ({ o }) => <span className={`fin-eh-caret hub-band-caret${o ? " o is-open" : ""}`}><Chev d="M9 5l7 7-7 7" /></span>;
  const span = (a, b) => `${fmtShortDate(a)} – ${fmtShortDate(b)}`;

  // "left $x" from that year's Spending months[].net; a dash before the book's first month or on a failed fetch
  function LeftChip({ spYear, month }) {
    if (spYear === "failed") return <span className="fin-eh-left hub-delta none" title="spending could not be loaded">left --</span>;
    if (!spYear) return <span className="fin-eh-left hub-delta none" title="loading spending">left --</span>;
    const m = spYear.get(month);
    if (!m) return <span className="fin-eh-left hub-delta none" title="no bank-book spending for this month (the book starts later)">left --</span>;
    const over = m.net < 0;
    return <span className={`fin-eh-left hub-delta ${over ? "neg is-alert" : "pos is-good"}`}
                 title={`earned ${moneyC(m.earnings)} (pay by period end) minus spent ${moneyC(m.spend)}${m.complete === false ? ", month not finished" : ""}`}>
      {over ? `over ${moneyC(-m.net)}` : `left ${moneyC(m.net)}`}</span>;
  }

  function Waterfall({ e }) {
    const g = e.gross || 1;
    const bar = (l, w, c, hx) => <i className="fin-eh-wt"><i className={hx ? "fin-eh-hx" : undefined} style={{ "--l": l, "--w": w, "--c": c }} /></i>;
    const rows = [];
    if (e.source_type === "benefits") {
      rows.push(<div className="fin-eh-wf" key="b"><span>benefit</span>{bar(0, 1, "var(--series-4)", true)}<b>{moneyC(e.gross)}</b></div>);
    } else {
      let at = 0;
      for (const [t, v, c] of [["wages", e.wages, "var(--series-1)"], ["card tips", e.cc_tips_net, "var(--series-2)"], ["cash tips", e.cash_tips, "var(--series-3)"]]) {
        if (v == null) { rows.push(<div className="fin-eh-wf" key={t}><span>{t}</span><i className="fin-eh-wt" /><b className="dim">not on stub</b></div>); continue; }
        rows.push(<div className="fin-eh-wf" key={t}><span>{t}</span>{bar(at / g, v / g, c)}<b>{moneyC(v)}</b></div>);
        at += v;
      }
    }
    const tax = e.tax_withheld || 0;
    rows.push(<div className="fin-eh-wf neg" key="w"><span>withheld</span>{bar((e.gross - tax) / g, tax / g, "var(--alert)")}<b>{`-${moneyC(tax)}`}</b></div>);
    rows.push(<div className="fin-eh-wf tot" key="n"><span>take-home</span>{bar(0, (e.net || 0) / g, "var(--good)")}<b>{moneyC(e.net)}</b></div>);
    return <div className="fin-eh-wfall">{rows}</div>;
  }

  // d: the /api/earnings/<id> payload (withholding lines), undefined while it loads, {failed} when it did not
  function PeriodCard({ e, d, fresh }) {
    const shifts = e.shifts || [];
    const lines = !d ? <li className="dim">loading withholding...</li>
      : d.failed ? <li className="dim">withholding could not be loaded</li>
      : (d.deductions || []).length ? d.deductions.map((x, i) => <li key={i}><span>{x.label}</span><b>{moneyC(x.amount)}</b></li>)
      : <li className="dim">no lines on this stub</li>;
    return (
      <div className={`fin-eh-period${fresh ? " fin-eh-in" : ""}`}><div className="fin-eh-card-in">
        <div className="fin-eh-cc"><h4>{`${span(e.period_start, e.period_end)} · ${srcName(e.source)}`}</h4><Waterfall e={e} />
          <p className="fin-eh-cfig">{`${e.hours ? `${hrs(e.hours)} h` : "--"} · ${e.hours > 0 && e.gross != null ? `$${(e.gross / e.hours).toFixed(2)}` : "--"}/h gross · ${moneyC(e.gross)} gross`}</p></div>
        {shifts.length ? <div className="fin-eh-cc"><h5>shifts</h5><ul className="fin-eh-list">{shifts.map((s, i) => (
          <li key={i} title={s.note || undefined}>
            <span>{fmtShortDate(s.shift_date)}{s.clock_in && s.clock_out ? <React.Fragment> <em>{`${fmtHM(s.clock_in.slice(11, 16))}–${fmtHM(s.clock_out.slice(11, 16))}`}</em></React.Fragment> : null}</span>
            <span>{s.hours ? `${hrs(s.hours)} h` : "--"}</span>
            <span>{s.hours > 0 && s.shift_total != null ? `$${(s.shift_total / s.hours).toFixed(2)}/h` : "--"}</span>
            <b>{moneyC(s.shift_total)}</b></li>))}</ul></div> : null}
        <div className="fin-eh-cc"><h5>withholding</h5><ul className="fin-eh-list">{lines}</ul>
          {e.notes ? <React.Fragment><h5>note</h5><p className="fin-eh-note">{e.notes}</p></React.Fragment> : null}</div>
      </div></div>
    );
  }

  // shown: earnYears() entries to draw. Keyed by load: every (re)load of the list is a fresh table.
  function PeriodsTable({ pstate, shown, onAdd }) {
    const [openM, setOpenM] = useState(() => U.esr.openMonths(pstate.list));   // 12 newest periods over ALL years
    const [openP, setOpenP] = useState(() => new Set());
    const [details, setDetails] = useState({});                                // period id -> withholding payload
    const [fresh, setFresh] = useState(null);
    const [sp, setSp] = useState({});                                          // year -> Map(month -> spending month) | "failed"
    const asked = useRef(new Set());

    // A close plays the open backwards before the body unmounts (hubCloseMirror, hub-boot.js): the caret
    // turns at once, the body stays in `closing` until its fade ends. A body open since load never ran
    // fin-eh-open, so FIN_OPEN stands in. row: the clicked band row, its body follows it.
    const [closing, setClosing] = useState(() => new Set());
    const drop = (key) => (s) => { const n = new Set(s); n.delete(key); return n; };
    const toggle = (set, setter, key, row) => {
      const body = row?.nextElementSibling;
      if (set.has(key)) {
        setter(drop(key)); setClosing((s) => new Set(s).add(key));
        hubCloseMirror(body, FIN_OPEN).then((ok) => {
          if (ok) { setClosing(drop(key)); setFresh((f) => (f === key ? null : f)); }
        });
        return false;
      }
      if (closing.has(key)) { hubCloseMirror.abort(body); setClosing(drop(key)); }   // turned around mid-close
      else setFresh(key);
      setter((s) => new Set(s).add(key)); return true;
    };
    const toggleP = (id, row) => {
      // a failed load shows its message while open and is fetched again on the next open
      if (!toggle(openP, setOpenP, `p${id}`, row) || (details[id] && !details[id].failed) || asked.current.has(`d${id}`)) return;
      asked.current.add(`d${id}`);
      if (details[id]) setDetails(p => { const n = Object.assign({}, p); delete n[id]; return n; });   // back to loading
      read(`period${id}`, `/finances/api/earnings/${id}`, d => setDetails(p => Object.assign({}, p, { [id]: d })), () => {
        asked.current.delete(`d${id}`);
        setDetails(p => Object.assign({}, p, { [id]: { failed: true } }));
      });
    };

    // that year's Spending months, for the "left" chips: today's reply for this year, ?year= for past ones
    const yearsKey = shown.map(y => y.year).join();
    useEffect(() => {
      for (const { year } of shown) {
        if (asked.current.has(`s${year}`)) continue;
        asked.current.add(`s${year}`);
        const cur = year === String(new Date().getFullYear());
        const failed = () => setSp(p => Object.assign({}, p, { [year]: "failed" }));
        read(`left${year}`, `/finances/api/spending${cur ? "" : `?year=${year}`}`, d => {
          if (!Array.isArray(d.months)) { failed(); return; }
          setSp(p => Object.assign({}, p, { [year]: new Map(d.months.map(m => [m.month, m])) }));
        }, failed);
      }
    }, [yearsKey]);

    let body;
    if (pstate.status === "loading") body = <p className="fin-eh-note">loading...</p>;
    else if (pstate.status === "failed") body = <p className="fin-eh-err">failed to load earnings</p>;
    else if (!pstate.list.length) body = <p className="fin-eh-note">no earnings recorded yet &mdash; <button type="button" id="empty-add-cta" className="hub-btn table-empty-cta" onClick={onAdd}>add your first entry</button></p>;
    else {
      body = [];
      for (const y of shown) {
        const best = Math.max(...y.months.map(m => m.sums.net), 0);
        body.push(
          <div className="fin-eh-yband" key={`y${y.year}`}>
            <div className="fin-eh-ybig"><b>{moneyC(y.sums.net)}</b>
              <span title="pay periods by start date; the hero above counts by end date">{`taken home in ${y.year} · by start date${y.partialFrom ? " · " : ""}`}{y.partialFrom ? <span className="fin-eh-partial">{`partial: from ${fmtShortDate(y.partialFrom)}`}</span> : null}</span></div>
            <div className="fin-eh-ystats"><Figs s={y.sums} /></div>
          </div>);
        for (const m of y.months) {
          const o = openM.has(m.key), mm = Number(m.key.slice(5, 7)) - 1;
          body.push(
            <div className={`fin-eh-band hub-band${o ? " o is-open" : ""}`} key={m.key}>
              <div className="fin-eh-brow hub-band-row" data-month={m.key} role="button" tabIndex={0} aria-expanded={o}
                   onClick={(ev) => toggle(openM, setOpenM, m.key, ev.currentTarget)} onKeyDown={rowKeys((ev) => toggle(openM, setOpenM, m.key, ev.currentTarget))}>
                <Caret o={o} /><span className="fin-eh-lab">{MONTH_FULL[mm]}</span>
                <HubCharts.BarTrack className="fin-eh-track" value={Math.max(0, m.sums.net)} max={best} />
                <Figs s={m.sums} /><LeftChip spYear={sp[y.year]} month={m.key} />
              </div>
              {o || closing.has(m.key) ? <div className={`fin-eh-bbody hub-band-body${fresh === m.key ? " fin-eh-in" : ""}`}>{m.periods.map(e => {
                const po = openP.has(`p${e.id}`);
                return (
                  <React.Fragment key={e.id}>
                    <div className="fin-eh-prow" data-id={e.id} role="button" tabIndex={0} aria-expanded={po}
                         onClick={(ev) => toggleP(e.id, ev.currentTarget)} onKeyDown={rowKeys((ev) => toggleP(e.id, ev.currentTarget))}>
                      <Caret o={po} /><span className="fin-eh-lab">{span(e.period_start, e.period_end)}</span>
                      <span className="fin-eh-src"><Swatch k={e.source} />{srcName(e.source)}</span>
                      <Figs s={{ hours: e.hours, gross: e.gross, tax: e.tax_withheld, net: e.net }} />
                    </div>
                    {po || closing.has(`p${e.id}`) ? <PeriodCard e={e} d={details[e.id]} fresh={fresh === `p${e.id}`} /> : null}
                  </React.Fragment>);
              })}</div> : null}
            </div>);
        }
      }
    }
    return <div id="periods-table" className="fin-eh-body">{body}</div>;
  }

  // ── Earnings panel ──────────────────────────────────────────────────────────

  function EarningsPanel({ active, sub }) {
    const [totals, setTotals] = useState({ data: null, loading: true });
    const [expected, setExpected] = useState(null);
    const [pstate, setPstate] = useState({ id: 0, status: "loading", list: [] });
    const loads = useRef(0);
    const [manualOpen, setManualOpen] = useState(false);
    const [added, setAdded] = useState(0);         // a pay added by hand draws the table afresh, so its month is open
    const [pickYear, setYear] = useState(null);                      // null = the newest year
    const ready = pstate.status === "ready";
    const ys = ready ? U.esr.earnYears(pstate.list) : [];
    const year = pickYear && (pickYear === "all" || ys.some(y => y.year === pickYear)) ? pickYear : ys[0] ? ys[0].year : "all";
    const shown = year === "all" ? ys : ys.filter(y => y.year === year);

    function loadTotals() {
      // Scoped to #totals: the spending panel reuses the same .total-card markup.
      setTotals(prev => ({ data: prev.data, loading: true }));
      return read("totals", "/finances/api/totals", t => setTotals({ data: t, loading: false }));
    }

    function loadExpected() {
      const got = {};
      const draw = () => {
        const { d, pricing } = got;
        if (!d?.months?.length || pricing === undefined) return;   // no shifts on the calendar: stay hidden
        const param = (pricing?.params || []).find(p => p.key === "buyout_multiple");
        setExpected({ d, pricing, base: param ? param.value : null });
      };
      return Promise.all([
        read("expected", "/finances/api/expected", d => { got.d = d; draw(); }),
        read("pricing", "/finances/api/pricing", p => { got.pricing = p; draw(); }, () => { got.pricing = null; draw(); }),
      ]);
    }

    function loadPeriods() {
      const id = ++loads.current;             // the same table for the copy and the live answer, so an open row stays open
      return read("periods", "/finances/api/earnings", ({ earnings }) => setPstate({ id, status: "ready", list: earnings || [] }),
        () => setPstate({ id, status: "failed", list: [] }));
    }

    useEffect(() => { loadTotals(); loadExpected(); loadPeriods(); }, []);

    return (
      <div className="finances-main fin-panel" role="tabpanel" id="panel-earnings" aria-labelledby="tab-earnings" tabIndex={0} hidden={!active}>

        {/* ─── EXPECTED: its own sub-tab, so nothing sits between the hero and his actual pay ─── */}
        {sub === "expected" ? <Expected data={expected} /> : null}

        <div className="fin-earn-body" hidden={sub === "expected"}>
        {/* ─── HERO: every week, down to its shifts ─── */}
        <U.EarningsHero earnings={pstate.status === "ready" ? pstate.list : null} totals={totals.data} />

        {/* ─── BY SOURCE: scoped to the stepper's year ─── */}
        <BySource list={ready ? pstate.list : null} year={year} />

        {/* ─── EARNINGS HISTORY: year band > month bands > pay periods ─── */}
        <section className="periods fin-eh fin-eh-boot">
          <div className="fin-eh-head">
            <h3>earnings history</h3>
            <U.YearStepper id="earn-year" years={ys.map(y => y.year)} year={year} onStep={setYear} />
            <button id="add-toggle" type="button" className="hub-btn" aria-expanded={manualOpen} aria-controls="manual-wrap"
                    onClick={() => setManualOpen(o => !o)}>{`${manualOpen ? "− " : "+ "}manual entry`}</button>
          </div>

          <div className="hub-legend fin-eh-legend">
            {[...new Set(pstate.list.map(e => e.source))].map(k => <span className="fin-eh-key" key={k}><Swatch k={k} />{srcName(k)}</span>)}
          </div>

          <U.ManualForm open={manualOpen}
                        onSaved={() => { setManualOpen(false); setAdded(n => n + 1); }} />

          <PeriodsTable key={`${pstate.id}:${added}`} pstate={pstate} shown={shown} onAdd={() => setManualOpen(o => !o)} />
        </section>
        </div>

      </div>
    );
  }
  U.EarningsPanel = EarningsPanel;

  // ── Overview: the landing page ──────────────────────────────────────────────
  // Six blocks, one endpoint each, so a failed endpoint blanks only its block. Each block links to its
  // tab and names its as-of time: the data's own time where the API gives one, else the time it was read.
  const OV = { money: "/finances/api/book/accounts", earned: "/finances/api/totals", spent: "/finances/api/spending",
               plan: "/finances/api/plan", due: "/finances/api/debt", latest: "/finances/api/book/transactions?limit=5" };
  const OV_WHAT = { money: "balances", earned: "earnings", spent: "spending", plan: "the plan", due: "card due dates",
                    latest: "transactions" };
  const PLAN_STATE = { done: "done", current: "now", todo: "next", needs_review: "needs review", ongoing: "ongoing" };
  const atLabel = at => at.length > 10 ? `${fmtShortDate(at.slice(0, 10))} ${at.slice(11, 16)}` : `${fmtShortDate(at)}, ${at.slice(0, 4)}`;
  const isoNow = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };

  // The next calendar date on day `dd` of a month, today counting; day 31 in a 30-day month is its last day.
  function nextDue(dd, today) {
    const at = (y, m) => new Date(y, m, Math.min(dd, new Date(y, m + 1, 0).getDate()));
    const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const d = at(t.getFullYear(), t.getMonth());
    return d >= t ? d : at(t.getFullYear(), t.getMonth() + 1);
  }
  const isoDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  function OvBlock({ k, title, href, go, s, children }) {
    return (
      <section className="hub-th3p-surface fin-tx-card fin-ov" id={`ov-${k}`}>
        <div className="fin-ov-head"><h3>{title}</h3><a className="hub-btn fin-ov-go" href={href}>{go}</a></div>
        {!s ? <p className="figs-loading">loading...</p>
          : s.err ? <p className="hub-error fin-ov-err" role="alert">could not load {OV_WHAT[k]}.</p>
          : children(s.x, s.at)}
      </section>
    );
  }
  const OvAsOf = ({ at, pre }) => <span className="fin-tx-asof">{pre || "as of"} {atLabel(at)}</span>;

  // Money now: one tile per card (balance, limit bar, due, APR and promo) and a slimmer tile per bank account,
  // the two totals at the head of each group. A tile opens that account's transactions; a balance a day or more
  // behind the newest shows its time in red. Cards owe (orange), bank accounts hold (green).
  const ovPct = u => `${u > 0 && u < .01 ? (u * 100).toFixed(1) : Math.round(u * 100)}%`;
  const ovShort = (d, year) => d.toLocaleDateString("en-US", year ? { month: "short", day: "numeric", year: "numeric" } : { month: "short", day: "numeric" });
  function AcctTiles({ accts, sums }) {
    const list = U.sortAccounts(accts);
    const newest = list.reduce((t, a) => a.balance_at > t ? a.balance_at : t, "");
    const stale = a => !!(newest && a.balance_at && Date.parse(newest) - Date.parse(a.balance_at) > 864e5);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const days = d => Math.round((d - today) / 864e5);
    const na = <span className="fin-ov-na">n/a</span>;
    const cards = list.filter(a => a.owed), banks = list.filter(a => !a.owed);
    const total = xs => Math.round(xs.reduce((t, a) => t + a.balance, 0) * 100) / 100;
    const props = a => ({ className: "fin-ov-tile", role: "link", tabIndex: 0, "aria-label": `${U.acctLabel(a)}, open its transactions`,
      onClick: () => { location.hash = `#transactions/${a.id}`; }, onKeyDown: e => { if (e.key === "Enter") location.hash = `#transactions/${a.id}`; } });
    const upd = a => stale(a) ? <span className="fin-ov-upd is-stale">{atLabel(a.balance_at)}</span> : null;
    const card = a => {
      const s = sums[a.id], t = s && s !== "err" ? s.terms : null;
      const util = t && s.utilization != null ? s.utilization : null, hot = util != null && util >= .8;
      const due = t?.due_day ? nextDue(t.due_day, today) : null, dueIn = due ? days(due) : null;
      const pe = t?.promo_end ? new Date(`${t.promo_end}T00:00:00`) : null, peIn = pe ? days(pe) : null;
      const dueWords = dueIn === 0 ? "today" : dueIn === 1 ? "tomorrow" : `in ${dueIn} days`;
      return (
        <div key={a.id} {...props(a)}>
          <div className="fin-ov-ttop"><span className="fin-ov-tname">{U.acctLabel(a)}</span>{upd(a)}</div>
          <b className={`fin-ov-tbal${a.balance > 0 ? " is-owed" : ""}`}>{a.balance < 0 ? `${moneyC(-a.balance)} credit` : moneyC(a.balance)}</b>
          {t && t.credit_limit != null ? <div className="fin-ov-tlim">
            <HubCharts.BarTrack className="fin-ov-track" decorative value={util || 0} max={1} tone={hot ? "alert" : "series-3"} />
            <span className={`fin-ov-tlimtx${hot ? " is-soon" : ""}`}>{ovPct(util || 0)} of {moneyC(t.credit_limit)}</span></div>
            : <span className="fin-ov-na">{t ? "no limit on file" : ""}</span>}
          <dl className="fin-ov-tterms">
            <div><dt>Due</dt><dd className={dueIn != null && dueIn <= 3 ? "is-soon" : ""}>{due ? `${ovShort(due)}, ${dueWords}` : na}</dd></div>
            <div><dt>APR</dt><dd>{t && t.apr != null ? (pe ? `${t.promo_apr ?? 0}% to ${ovShort(pe, true)}` : `${t.apr}%`) : na}</dd></div>
            {pe ? <div><dt>Then</dt><dd className={peIn <= 45 ? "is-soon" : ""}>{t.apr}%{peIn <= 45 ? `, in ${peIn} days` : ""}</dd></div> : null}
          </dl>
        </div>);
    };
    const bank = a => (
      <div key={a.id} {...props(a)} className="fin-ov-tile is-bank">
        <span className="fin-ov-tname">{U.acctLabel(a)}</span>
        <b className={`fin-ov-tbal ${a.balance < 0 ? "is-owed" : "is-held"}`}>{moneyC(a.balance)}</b>
        {upd(a)}
      </div>);
    return (
      <div className="fin-ov-tiles">
        <div className="fin-ov-tgroup">
          <p className="fin-ov-tsum"><span>Cards owe</span><b className="is-owed">{moneyC(total(cards))}</b></p>
          <div className="fin-ov-tgrid">{cards.map(card)}</div>
        </div>
        <div className="fin-ov-tgroup">
          <p className="fin-ov-tsum"><span>Bank holds</span><b className="is-held">{moneyC(total(banks))}</b></p>
          <div className="fin-ov-tgrid is-banks">{banks.map(bank)}</div>
        </div>
      </div>
    );
  }

  function OverviewPanel({ active }) {
    const [d, setD] = useState(() => Object.fromEntries(Object.entries(OV).map(([k, url]) => [k, last(url)]).filter(([, x]) => x).map(([k, x]) => [k, { x, at: isoNow() }])));
    const started = useRef(false);
    useEffect(() => {
      if (!active || started.current) return;
      started.current = true;
      Object.entries(OV).forEach(([k, url]) => read(`ov-${k}`, url, x => setD(p => Object.assign({}, p, { [k]: { x, at: isoNow() } })),
        () => setD(p => Object.assign({}, p, { [k]: { err: true } }))));
    }, [active]);
    // each account's terms and limit use, for the account tiles; one read per account once the list lands
    const [sums, setSums] = useState({});
    const ids = (d.money?.x?.accounts || []).map(a => a.id).join();
    useEffect(() => {
      const put = (id, s) => setSums(p => Object.assign({}, p, { [id]: s }));
      ids.split(",").filter(Boolean).forEach(id => read(`sum${id}`, `/finances/api/book/account-summary?account=${id}`,
        s => put(id, s.account ? s : "err"), () => put(id, "err")));
    }, [ids]);

    return (
      <div className="fin-panel fin-overview" role="tabpanel" id="panel-overview" aria-labelledby="tab-overview" tabIndex={0} hidden={!active}>
        <OvBlock k="money" title="Accounts" href="#transactions/all" go="Transactions" s={d.money}>{x => (
          <AcctTiles accts={x.accounts || []} sums={sums} />)}</OvBlock>
        <div className="hub-th3p-grid">
          <div className="hub-th3p-stack">

            <div className="fin-ov-pair">
              <OvBlock k="earned" title="Earned, past month" href="#earnings/overview" go="Earnings" s={d.earned}>{x => {
                const m = x.month || {};
                return <React.Fragment>
                  <p className="fin-ov-fig">{moneyC(m.net)}</p>
                  <dl className="fin-tx-dl">
                    <div className="fin-tx-row"><dt>Gross</dt><dd>{moneyC(m.gross)}</dd></div>
                    <div className="fin-tx-row"><dt>Hours</dt><dd>{m.hours == null ? "--" : m.hours.toFixed(1)}</dd></div>
                  </dl>
                  {x.pay?.period_end ? <OvAsOf at={x.pay.period_end} pre="pay through" /> : null}
                </React.Fragment>;
              }}</OvBlock>
              <OvBlock k="spent" title="Spent, past month" href="#spending/overview" go="Spending" s={d.spent}>{(x, at) => {
                const m = x.scopes?.month || {};
                return <React.Fragment>
                  <p className="fin-ov-fig">{moneyC(m.spent)}</p>
                  <dl className="fin-tx-dl">
                    <div className="fin-tx-row"><dt>Since</dt><dd>{m.start ? fmtShortDate(m.start) : "--"}</dd></div>
                    <div className="fin-tx-row"><dt>Left of earnings</dt><dd><span className={`hub-delta ${m.net < 0 ? "is-alert" : "is-good"}`}>{m.net < 0 ? `over ${moneyC(-m.net)}` : `left ${moneyC(m.net || 0)}`}</span></dd></div>
                  </dl>
                  <OvAsOf at={at} />
                </React.Fragment>;
              }}</OvBlock>
            </div>

            <OvBlock k="latest" title="Latest transactions" href="#transactions/all" go="Transactions" s={d.latest}>{(x, at) => (
              <React.Fragment>
                <table className="hub-table fin-ov-txs"><tbody>{(x.transactions || []).map(t => (
                  <tr className="fin-ov-tx" key={t.uid} data-uid={t.uid}>
                    <td className="fin-ov-date">{fmtShortDate(t.date)}</td>
                    <td><span className="fin-ov-payee">{t.payee}</span><span className="fin-tx-asof">{U.acctLabel({ name: t.account })}{t.pending ? ", pending" : ""}</span></td>
                    <td className="fin-ov-amt">{moneyC(t.amount)}</td>
                  </tr>))}</tbody></table>
                <OvAsOf at={at} />
              </React.Fragment>)}</OvBlock>
          </div>

          <aside className="hub-th3p-stack" aria-label="plan and due dates">
            <OvBlock k="plan" title="Plan" href="#plan/plan" go="Plan" s={d.plan}>{x => {
              const now = (x.steps || []).find(s => s.n === x.current);
              const alerts = (x.steps || []).filter(s => s.alert);
              const review = (x.steps || []).filter(s => s.status === "needs_review");
              return <React.Fragment>
                {now ? <p className="fin-ov-step"><span className="fin-plan-n">{now.n}</span>{now.title}
                  <span className="fin-plan-state">{PLAN_STATE[now.status] || now.status}</span></p>
                  : <p className="fin-plan-line">all steps done</p>}
                {alerts.map(s => <p className="fin-plan-alert" key={s.key}>{s.alert}</p>)}
                {review.length ? <p className="fin-plan-line">Needs review: {review.map(s => s.title).join(", ")}</p> : null}
                {now?.as_of ? <OvAsOf at={now.as_of} /> : null}
              </React.Fragment>;
            }}</OvBlock>

            <OvBlock k="due" title="Due next" href="#plan/debt" go="Debt" s={d.due}>{(x, at) => {
              const today = new Date();
              const due = (x.cards || []).filter(c => c.balance > 0 && c.due_day)
                .map(c => Object.assign({}, c, { next: c.next_due || isoDate(nextDue(c.due_day, today)) }))
                .sort((a, b) => a.next.localeCompare(b.next) || a.name.localeCompare(b.name));
              return <React.Fragment>
                {due.length ? <dl className="fin-tx-dl">{due.map(c => (
                  <div className="fin-tx-row fin-ov-due" key={c.name} data-next={c.next}>
                    <dt><time>{fmtShortDate(c.next)}</time><span>{U.acctLabel(c)}</span></dt>
                    <dd>{moneyC(c.min_payment)} min</dd></div>))}</dl>
                  : <p className="fin-plan-line">no card balances</p>}
                <OvAsOf at={at} />
              </React.Fragment>;
            }}</OvBlock>
          </aside>
        </div>
      </div>
    );
  }
  U.OverviewPanel = OverviewPanel;

  // ── Section tabs ────────────────────────────────────────────────────────────
  // Accessible tablist: click + arrow-key nav, deep-linkable via #earnings / #stocks.
  // Earnings loads on boot; each other tab loads the first time it is shown.

  const TABS = ["overview", "transactions", "earnings", "spending", "plan", "owed", "stocks"];
  U.TABS = TABS;
  const LABEL = { overview: "Overview", transactions: "Transactions", earnings: "Earnings", spending: "Spending",
                  plan: "Plan", owed: "Owed", stocks: "Stocks", all: "All", expected: "Expected", subs: "Subscriptions",
                  recurring: "Recurring", episodes: "Episodes", debt: "Debt" };
  U.LABEL = LABEL;
  const SUBS = { earnings: ["overview", "expected"], spending: ["overview", "subs", "recurring", "episodes"], plan: ["plan", "debt"] };
  U.SUBS = SUBS;
  // Transactions: All, then one per open book account (the accounts endpoint already leaves closed ones out),
  // cards first, then checking, savings, anything else; a newly linked account gets its tab with no code change
  const TYPE_RANK = { credit: 0, checking: 1, savings: 2 };
  const SHORT = { "Chase Freedom Unlimited": "Freedom Unlimited", "Chase Sapphire Preferred": "Sapphire Preferred",
                  "Discover It Chrome": "Discover it", "CitiBank Diamond Preferred": "Citi Diamond",
                  "Chase Total Checking": "Checking", "EverBank Performance Savings": "EverBank Savings" };
  U.acctLabel = a => SHORT[a.name] || a.name;
  U.sortAccounts = accts => accts.slice().sort((a, b) =>
    ((TYPE_RANK[a.type] ?? 3) - (TYPE_RANK[b.type] ?? 3)) || a.name.localeCompare(b.name));
  // [{k, t}] for a tab; [] for a tab with no sub-tabs. accounts null = not loaded yet.
  // Transactions' subs also carry fig (the balance, or All's account count), kind (owed or held) and
  // stale (the short date of a balance more than a day behind the newest one; "" when current).
  U.subsFor = (tab, accounts) => {
    if (tab !== "transactions") return (SUBS[tab] || []).map(k => ({ k, t: LABEL[k] }));
    const list = U.sortAccounts(accounts || []);
    const newest = list.reduce((t, a) => a.balance_at > t ? a.balance_at : t, "");
    const behind = a => a.balance_at && Date.parse(newest) - Date.parse(a.balance_at) > 864e5;
    return [{ k: "all", t: "All", fig: accounts ? `${list.length} accounts` : "" }].concat(list.map(a => ({
      // an overdrawn bank account keeps its minus and the owed colour, never a green "held" figure
      k: String(a.id), t: U.acctLabel(a), kind: a.owed || a.balance < 0 ? "owed" : "held",
      fig: `${!a.owed && a.balance < 0 ? "−" : ""}${moneyC(Math.abs(a.balance))}${a.owed && a.balance < 0 ? " credit" : ""}`,
      stale: behind(a) ? fmtShortDate(a.balance_at.slice(0, 10)) : "",
      title: a.balance_at ? `${a.name}, as of ${fmtShortDate(a.balance_at.slice(0, 10))} ${a.balance_at.slice(11, 16)}` : a.name })));
  };
  // "#<tab>" or "#<tab>/<sub>". Old hashes keep working (#debt is now Plan > Debt); an unknown tab opens
  // Overview, an unknown sub opens the tab's first. Before accounts load, a numeric Transactions sub is kept.
  U.parseHash = (hash, accounts) => {
    let [tab, sub] = String(hash || "").replace(/^#/, "").split("/");
    if (tab === "debt") { tab = "plan"; sub = "debt"; }
    if (!TABS.includes(tab)) return { tab: "overview", sub: null };
    const subs = U.subsFor(tab, accounts);
    if (!subs.length) return { tab, sub: null };
    const ok = subs.some(s => s.k === sub) || (tab === "transactions" && accounts === null && /^\d+$/.test(sub || ""));
    return { tab, sub: ok ? sub : subs[0].k };
  };
  U.hashOf = ({ tab, sub }) => `#${tab}${sub ? `/${sub}` : ""}`;

  // Reload on every tab: one SimpleFIN pull (one an hour, server-enforced), then a full page reload
  // so every panel reads the fresh book. The caption beside it is the last sync's time and result.
  function ReloadButton() {
    const [msg, setMsg] = useState("");
    const [sync, setSync] = useState(null);
    useEffect(() => {
      read("sync", "/finances/api/book/sync", setSync);
    }, []);
    const stamp = at => `${fmtShortDate(at.slice(0, 10))} ${at.slice(11, 16)}`;
    const l = sync?.last;
    const line = !sync ? "" : !l ? "never synced" : `synced ${stamp(l.at)}${l.status === "ok" ? "" : ` · ${l.status}`}`;
    const hhmm = iso => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const reload = () => {
      setMsg("pulling…");
      pull("/finances/api/book/sync").then(r => r.json().then(d => {
        if (r.ok) { location.reload(); return; }
        if (r.status === 429) setMsg(`pulled under an hour ago; next at ${hhmm(Date.now() + d.retry_after * 1000)}`);
        else setMsg(d.error || `pull failed (${r.status})`);
      })).catch(e => { console.error("[finances] reload pull failed", e); setMsg("pull failed"); });
    };
    return (
      <React.Fragment>
        <button className="hub-btn fin-reload" type="button" id="fin-reload" disabled={msg === "pulling…"}
                title={sync && !sync.can_sync && sync.next_sync_at ? `one pull an hour; next at ${stamp(sync.next_sync_at)}`
                  : "pull new bank transactions from SimpleFIN, then reload"} onClick={reload}>reload</button>
        {line ? <span className="fin-sync-line" id="book-sync-line"
                      title={l ? `${l.added} new, ${l.updated} updated` : ""}>{line}</span> : null}
        {msg ? <p className="pay-note fin-reload-msg" role="status">{msg}</p> : null}
      </React.Fragment>
    );
  }

  U.ReloadButton = ReloadButton;

  const GLYPH = {
    overview: "M3 11 12 4l9 7M5 10v10h14V10", transactions: "M4 6h16M4 12h16M4 18h10",
    earnings: "M12 3v18M17 7H9.5a3 3 0 0 0 0 6h5a3 3 0 0 1 0 6H6", spending: "M3 7h18v12H3zM3 11h18M7 15h3",
    plan: "M4 20 10 13l4 4 6-9M20 8v5M20 8h-5", owed: "M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7",
    stocks: "M3 20h18M6 16V9M11 16V5M16 16v-6M21 16v-3"
  };

  // The left rail's tabs (a slide-out drawer on a phone). The rail section and its nav are the template's
  // (#finRail, outside the React root), so these buttons are portalled into that nav. Tabs are links in a
  // nav, not a tablist: each one is a page.
  function Rail({ tab, go }) {
    const nav = document.querySelector("#finRail .hub-nav-rail");
    if (!nav) return null;
    return ReactDOM.createPortal(TABS.map(t => (
      <button type="button" key={t} id={`tab-${t}`} className={`hub-t3p-tab hub-nav-item${t === tab ? " active" : ""}`}
              aria-current={t === tab ? "page" : undefined} onClick={() => go(t)}>
        <span className="hub-t3p-tab-label hub-nav-label">
          <svg className="hub-t3p-tab-glyph fin-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d={GLYPH[t]} /></svg>
          {LABEL[t]}
        </span>
      </button>)), nav);
  }
  U.Rail = Rail;

  // The sub-tab row under the title; arrow keys move along it. Subs with a fig (Transactions' accounts)
  // draw as figure tabs: the name over the balance, the row itself being the account display.
  function SubTabs({ subs, sub, pick }) {
    // a phone scrolls the row sideways: keep the active one in view (a deep link to the last account)
    useEffect(() => { document.getElementById(`sub-${sub}`)?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [sub, subs.length]);
    if (!subs.length) return null;
    const fig = subs.some(s => s.fig != null);
    return (
      <div className={fig ? "fin-acct-tabs hub-th3p-subtabs" : "hub-tabs hub-tabs--segmented hub-th3p-subtabs"} role="tablist"
           aria-label={fig ? "accounts" : "sub-sections"}
           onKeyDown={e => {
             if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
             e.preventDefault();
             const i = subs.findIndex(s => s.k === sub), n = subs.length;
             const next = subs[(i + (e.key === "ArrowRight" ? 1 : -1) + n) % n].k;
             pick(next);
             requestAnimationFrame(() => document.getElementById(`sub-${next}`)?.focus());
           }}>
        {subs.map(s => (
          <button type="button" role="tab" key={s.k} id={`sub-${s.k}`} title={s.title}
                  className={`${fig ? `fin-acct-tab${s.kind ? ` is-${s.kind}` : ""}` : "hub-tab"} hub-th3p-subtab${s.k === sub ? " active" : ""}`}
                  aria-selected={s.k === sub} tabIndex={s.k === sub ? 0 : -1} onClick={() => pick(s.k)}>
            {fig ? <React.Fragment>
              <span className="fin-acct-name">{s.t}</span>
              <span className="fin-acct-fig"><b>{s.fig}</b>{s.stale ? <span className="fin-acct-stale">{s.stale}</span> : null}</span>
            </React.Fragment> : s.t}</button>))}
      </div>
    );
  }
  U.SubTabs = SubTabs;
})();
