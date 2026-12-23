/* cal-core.jsx: dates in New York time, state and fetching, column packing, keyboard.
   Shares names through window.CalUI only; calendar.jsx and the view files read them at render time. */
window.CalUI = window.CalUI || {};

(() => {
const { useState, useEffect, useRef, useMemo, useCallback } = React;
const U = window.CalUI;
const TZ = window.CAL_TZ || "America/New_York";

/* ── colour: his Workbench pick F, Apple system colours, [dark, light] per Google label hex ── */
const APPLE = {
  "#d50000": ["#ff453a", "#ff3b30"], "#e67c73": ["#ff375f", "#ff2d55"], "#f4511e": ["#ff9f0a", "#ff9500"],
  "#f64f00": ["#ff9f0a", "#ff9500"], "#ef6c00": ["#ff9f0a", "#ff9500"], "#f09300": ["#ff9f0a", "#ff9500"],
  "#f6bf26": ["#ffd60a", "#ffcc00"], "#e4c441": ["#ffd60a", "#ffcc00"], "#c0ca33": ["#30d158", "#34c759"],
  "#7cb342": ["#63e6e2", "#00c7be"], "#009688": ["#40c8e0", "#30b0c7"], "#0b8043": ["#30d158", "#34c759"],
  "#33b679": ["#30d158", "#34c759"], "#039be5": ["#64d2ff", "#32ade6"], "#4285f4": ["#0a84ff", "#007aff"],
  "#3f51b5": ["#0a84ff", "#007aff"], "#7986cb": ["#5e5ce6", "#5856d6"], "#b39ddb": ["#bf5af2", "#af52de"],
  "#9e69af": ["#bf5af2", "#af52de"], "#8e24aa": ["#bf5af2", "#af52de"], "#ad1457": ["#ff375f", "#ff2d55"],
  "#d81b60": ["#ff375f", "#ff2d55"], "#a79b8e": ["#98989d", "#8e8e93"], "#795548": ["#ac8e68", "#a2845e"],
  "#616161": ["#98989d", "#8e8e93"]
};
// ponytail: an unmapped hex (a calendar default colour) is drawn as itself.
function appleHex(hex, light) {
  const m = APPLE[String(hex || "").toLowerCase()];
  return m ? m[light ? 1 : 0] : hex || "#32ade6";
}
function eventColor(row, light) { return appleHex(row?.color, light); }

/* the live theme: theme-switch.js owns data-surface on <html> */
function useLight() {
  const read = () => document.documentElement.getAttribute("data-surface") === "light";
  const [light, set] = useState(read);
  useEffect(() => {
    const mo = new MutationObserver(() => set(read()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-surface"] });
    return () => mo.disconnect();
  }, []);
  return light;
}

/* ── New York calendar dates: "YYYY-MM-DD" strings, arithmetic at UTC noon so DST never shifts a day ── */
const fmtNY = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function nyParts(d) {
  const p = {};
  fmtNY.formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, minute: +p.minute, min: +p.hour * 60 + +p.minute };
}
const noon = (s) => new Date(`${s}T12:00:00Z`);
const dstr = (d) => d.toISOString().slice(0, 10);
const ny = {
  today: () => nyParts(new Date()).date,
  // "YYYY-MM-DD" or a naive NY wall clock "YYYY-MM-DDTHH:MM:SS" is read as written; anything with an offset or Z is converted to NY
  parts(iso) {
    if (/^\d{4}-\d\d-\d\d$/.test(iso)) return { date: iso, hour: 0, minute: 0, min: 0 };
    const w = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d)(?::\d\d)?$/.exec(iso);
    if (w) return { date: w[1], hour: +w[2], minute: +w[3], min: +w[2] * 60 + +w[3] };
    return nyParts(new Date(iso));
  },
  addDays(s, n) { const d = noon(s); d.setUTCDate(d.getUTCDate() + n); return dstr(d); },
  startOfWeek(s) { return ny.addDays(s, -noon(s).getUTCDay()); },
  // m is 1 to 12; six Sunday-first weeks, each an array of seven date strings
  monthGrid(y, m) {
    const first = ny.startOfWeek(`${y}-${String(m).padStart(2, "0")}-01`);
    return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, d) => ny.addDays(first, w * 7 + d)));
  },
  addMonths(s, n) {
    const d = noon(s), day = d.getUTCDate();
    d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
    return dstr(d);
  }
};

/* visible start and end (inclusive) per view; weekFrom "today" makes the week the seven days from the anchor */
function viewRange(view, anchor, weekFrom) {
  if (view === "day") return { start: anchor, end: anchor };
  if (view === "week") { const s = weekFrom === "today" ? anchor : ny.startOfWeek(anchor); return { start: s, end: ny.addDays(s, 6) }; }
  if (view === "month") {
    const g = ny.monthGrid(+anchor.slice(0, 4), +anchor.slice(5, 7));
    return { start: g[0][0], end: g[5][6] };
  }
  return { start: anchor, end: ny.addDays(anchor, 29) };   // schedule
}
const dfmt = (o) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...o });
function rangeLabel(view, anchor, weekFrom) {
  if (view === "month") return dfmt({ month: "long", year: "numeric" }).format(noon(anchor));
  if (view === "day") return dfmt({ month: "long", day: "numeric", year: "numeric" }).format(noon(anchor));
  const { start, end } = viewRange(view, anchor, weekFrom), a = noon(start), b = noon(end);
  const sameY = a.getUTCFullYear() === b.getUTCFullYear(), sameM = sameY && a.getUTCMonth() === b.getUTCMonth();
  const md = dfmt({ month: "short", day: "numeric" });
  if (!sameY) return `${md.format(a)}, ${a.getUTCFullYear()} - ${md.format(b)}, ${b.getUTCFullYear()}`;
  return `${md.format(a)} - ${sameM ? b.getUTCDate() : md.format(b)}, ${b.getUTCFullYear()}`;
}
/* The date sits after the "#", and only when it is not today: a pin keeps the query and drops the "#", so a pinned
   calendar opens on today (2026-12-22: a pin saved ?date=2026-12-07 and opened there for two weeks).
   ?date= is still read, for links that name a day. ?event= and ?cal= open one event once (openLinked) and leave. */
const DAY_RE = /^\d{4}-\d\d-\d\d$/;
function urlDay(search, hash, today) {
  return [hash.slice(1), new URLSearchParams(search).get("date") || ""].find((d) => DAY_RE.test(d)) || today;
}
function dayUrl(path, search, view, anchor, today) {
  const p = new URLSearchParams(search);
  p.delete("date"); p.delete("event"); p.delete("cal"); p.set("view", view);
  return `${path}?${p.toString()}${anchor === today ? "" : `#${anchor}`}`;
}
function stepAnchor(view, anchor, dir) {
  if (view === "month") return ny.addMonths(anchor, dir);
  return ny.addDays(anchor, dir * (view === "day" ? 1 : view === "week" ? 7 : 30));
}

/* ── layout math ── */
/* Google's column layout. Items are {s, e} in minutes. Sort by start, cluster events that overlap
   transitively, give each the first free column, then widen it across free columns to its right.
   Returns [{col, cols, span}] in input order. A zero-length event is drawn 15 minutes tall. */
function packColumns(items) {
  const MIN = 15;
  const ev = items.map((x, i) => ({ i, s: x.s, e: Math.max(x.e, x.s + MIN) }))
    .sort((a, b) => a.s - b.s || b.e - a.e);
  const out = new Array(items.length);
  let cluster = [], end = -Infinity;
  const flush = () => {
    const cols = [];
    cluster.forEach((x) => {
      let c = cols.findIndex((last) => last <= x.s);
      if (c < 0) { c = cols.length; cols.push(0); }
      cols[c] = x.e; x.col = c;
    });
    cluster.forEach((x) => {
      let span = 1;
      while (x.col + span < cols.length &&
        !cluster.some((y) => y.col === x.col + span && y.s < x.e && y.e > x.s)) span++;
      out[x.i] = { col: x.col, cols: cols.length, span };
    });
    cluster = [];
  };
  ev.forEach((x) => {
    if (cluster.length && x.s >= end) { flush(); end = -Infinity; }
    cluster.push(x); end = Math.max(end, x.e);
  });
  if (cluster.length) flush();
  return out;
}
// nearest 15 minutes, ties up: 37 -> 30, 38 -> 45, 37.5 -> 45
const snap15 = (m) => Math.floor(m / 15 + 0.5) * 15;

/* ── state ── */
const VIEWS = ["day", "week", "month", "schedule"];
const get = (url) => fetch(url, { headers: { Accept: "application/json" } }).then(async (r) => {
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || `The calendar could not be read (HTTP ${r.status}).`);
  return j;
});
function store(key, val) {
  try {
    if (val === undefined) return JSON.parse(localStorage.getItem(key) || "null");
    localStorage.setItem(key, JSON.stringify(val));
  } catch { /* private window, blocked storage: the page still works */ }
  return null;
}

/* ── shared helpers, read by the other calendar files as U.name ── */
const pad = (n) => String(n).padStart(2, "0");
const key = (r) => `${r.calendar_id}|${r.id}`;
const fine = (e) => e.pointerType === "mouse" && window.matchMedia("(pointer: fine)").matches;
const dayNum = (s) => Math.floor(Date.parse(`${s}T12:00:00Z`) / 86400000);
const clk = (iso) => { const p = ny.parts(iso), h = p.hour % 12 || 12; return h + (p.minute ? `:${pad(p.minute)}` : "") + (p.hour < 12 ? "am" : "pm"); };
const fmtDay = (d, o) => dfmt(o).format(noon(d));
const dedupe = (list) => { const seen = new Set(); return list.filter((r) => !seen.has(r.id) && seen.add(r.id)); };
function toast(msg) {
  document.querySelectorAll(".cal-toast").forEach((x) => { x.remove(); });
  const el = document.createElement("div");
  el.className = "cal-toast"; el.setAttribute("role", "status"); el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 6000);
}
/* one pointer gesture: onMove(e, dx, dy) while held, onUp(e, moved) on release, Esc or cancel calls onCancel.
   A moved gesture sets sup.on for one tick so the click that follows is ignored. */
const sup = { on: false };
function gesture(e, onMove, onUp, onCancel) {
  const x0 = e.clientX, y0 = e.clientY;
  let moved = false;
  const off = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel); document.removeEventListener("keydown", esc); };
  const mv = (ev) => { if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return; moved = true; onMove(ev, ev.clientX - x0, ev.clientY - y0); };
  const up = (ev) => { off(); if (moved) { sup.on = true; setTimeout(() => { sup.on = false; }, 0); } onUp(ev, moved); };
  const cancel = () => { off(); if (onCancel) onCancel(); };
  const esc = (ev) => { if (ev.key === "Escape") cancel(); };
  window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel); document.addEventListener("keydown", esc);
}

/* phone: under 700px only Day and Schedule are offered, and a stored week or month falls back to Day */
const PHONE_Q = "(max-width: 700px)";
function usePhone() {
  const [p, set] = useState(() => window.matchMedia(PHONE_Q).matches);
  useEffect(() => {
    const mq = window.matchMedia(PHONE_Q), on = () => set(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return p;
}

/* what the charges tied to an event keep about it: { title, start, color }, or { gone: true }. A background correction,
   nothing he pressed: on the machine without the wheel it is refused and nothing shows; the next open sends it again. */
const eventSeen = (cal, id, said) => fetch("/finances/api/book/event-seen", { method: "POST", headers: { "Content-Type": "application/json", "X-Hub-Background": "1" },
  body: JSON.stringify({ calendar_id: cal, event_id: id, ...said }) }).catch(() => {});

/* a charge's link to its event. Only Google saying the event is not there marks it gone. */
async function openLinked(id, cal, setAnchor) {
  try {
    const r = await fetch(`/calendar/api/events/${encodeURIComponent(id)}?calendar_id=${encodeURIComponent(cal)}&anywhere=1`), e = await r.json();
    if (r.status === 404) {                            // on none of his calendars; an outage is another number
      toast("That event is no longer on the calendar");
      return eventSeen(cal, id, { gone: true });
    }
    if (!r.ok || !e._row) throw new Error(e.error);
    if (U.layers.st.main) return;                      // he has opened something else meanwhile
    setAnchor(e._row.ny_start.slice(0, 10));
    U.openCard(e._row);                                // on the calendar it is on now: he may have moved it since the charge was tied
  } catch { toast("That event could not be opened"); }
}

const evUrl = (r) => `/calendar/api/events?start=${r.start}&end=${r.end}`;
const META = "/calendar/api/meta?refresh=1";

function useCalendar() {
  const q = new URLSearchParams(location.search);
  const phone = usePhone();
  const [viewS, setViewS] = useState(() => (VIEWS.includes(q.get("view")) ? q.get("view") : "week"));
  const view = phone && (viewS === "week" || viewS === "month") ? "day" : viewS;
  const [anchor, setAnchor] = useState(() => urlDay(location.search, location.hash, ny.today()));
  const [day, setDay] = useState(ny.today);   // today, as this page last saw it
  // week start: "sunday" (Sun to Sat) or "today" (the seven days from the anchor); kept across visits
  const [weekFrom, setWeekFromS] = useState(() => (store("cal.weekFrom") === "today" ? "today" : "sunday"));
  const [first] = useState(() => { const r = viewRange(view, anchor, weekFrom), c = hubRead.last(evUrl(r)); return c && { k: `${r.start}/${r.end}`, events: c.data.events || [] }; });
  const [events, setEvents] = useState(() => first?.events || []);
  const [meta, setMeta] = useState(() => hubRead.last(META)?.data || null);
  const [hidden, setHidden] = useState(() => new Set(store("cal.hidden") || []));
  const [evError, setEvError] = useState("");
  const [metaError, setMetaError] = useState("");
  const [pending, setPending] = useState(true);
  const link = useRef(q.get("event") && { id: q.get("event"), cal: q.get("cal") });
  const gen = useRef(0), rng = useRef(null), flying = useRef(""), stop = useRef(null);
  const drawn = useRef(first?.k);             // the range whose events are on screen
  const { start, end } = viewRange(view, anchor, weekFrom);
  rng.current = { start, end };

  // soft = a focus or timer refresh: it never supersedes a fetch already flying for the same range, or a slow
  // server restarts the wait on every click back into the window and the grid stays blank (2026-12-14, ~1 min)
  // while a save is on its way hubRead waits, so a read never undoes a press (R13)
  const load = useCallback((soft) => {
    const r = rng.current, k = `${r.start}/${r.end}`;
    if (soft === true && flying.current === k) return;
    const mine = ++gen.current;
    flying.current = k;
    setPending(true);
    stop.current?.();
    stop.current = hubRead(evUrl(r), (j, { kept, failed, error }) => {
      if (mine !== gen.current) return;                         // a newer request owns the screen
      if (j && !(kept && drawn.current === k)) { setEvents(j.events || []); drawn.current = k; }   // a last copy never replaces what is here
      if (kept && !failed) return;
      if (failed && drawn.current !== k) setEvents([]);         // nothing for these days: never another range's events
      setEvError(failed ? error : ""); setPending(false); flying.current = "";
    });
  }, []);

  useEffect(() => { load(); }, [start, end]);
  useEffect(() => {
    const readMeta = () => hubRead(META, (j, { kept, failed, error }) => {
      if (j) setMeta((was) => (kept && was ? was : j));
      if (!kept || failed) setMetaError(failed ? error : "");
    });
    readMeta();
    const offBack = hubRead.back(() => { load(true); readMeta(); });
    const onFocus = () => load(true);
    const tick = setInterval(() => { if (document.visibilityState === "visible") load(true); }, 5 * 60 * 1000);
    window.addEventListener("focus", onFocus);
    return () => { offBack(); window.removeEventListener("focus", onFocus); clearInterval(tick); };
  }, []);
  useEffect(() => {
    history.replaceState(null, "", dayUrl(location.pathname, location.search, view, anchor, day));
  }, [view, anchor, day]);
  useEffect(() => {
    const l = link.current;
    if (!meta || !l) return;
    link.current = null;
    openLinked(l.id, l.cal || meta.calendars.find((c) => c.primary)?.id, setAnchor);
  }, [meta]);
  // a page left open past midnight, still on what was today, moves to the new today when he comes back to it
  useEffect(() => {
    const roll = () => {
      const t = ny.today();
      if (t === day) return;
      setAnchor((a) => (a === day ? t : a)); setDay(t);
    };
    const tick = setInterval(roll, 60 * 1000);
    window.addEventListener("focus", roll);
    document.addEventListener("visibilitychange", roll);
    return () => { clearInterval(tick); window.removeEventListener("focus", roll); document.removeEventListener("visibilitychange", roll); };
  }, [day]);

  const toggleCal = useCallback((id) => setHidden((h) => {
    const n = new Set(h);
    n.has(id) ? n.delete(id) : n.add(id);
    store("cal.hidden", [...n]);
    return n;
  }), []);
  const shown = useMemo(() => events.filter((e) => !hidden.has(e.calendar_id)), [events, hidden]);
  // switching to "today" also jumps to today, which is the week he asked to see; back to Sunday keeps the anchor
  const setWeekFrom = useCallback((w) => { store("cal.weekFrom", w); setWeekFromS(w); if (w === "today") setAnchor(ny.today()); }, []);

  return {
    view, phone, views: phone ? ["day", "schedule"] : VIEWS, anchor, events: shown, read: events, meta, hidden, pending, range: { start, end },
    weekFrom, setWeekFrom,
    error: evError || metaError, drawn: drawn.current === `${start}/${end}`,
    setView: setViewS, setAnchor, toggleCal, refetch: load,
    today: () => setAnchor(ny.today()),
    step: (dir) => setAnchor((a) => stepAnchor(view, a, dir))
  };
}

/* keyboard: t today, d/w/m/a view, j/k and left/right step, c create, Esc close; never while typing */
function useKeys(cal, extra) {
  const ref = useRef();
  ref.current = { cal, extra };
  useEffect(() => {
    const onKey = (e) => {
      const t = e.target, tag = t?.tagName;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (t?.isContentEditable)) return;
      const { cal: c, extra: x } = ref.current;
      const k = e.key, st = U.layers?.st;
      if (st && (st.main || st.scope) && k !== "Escape") return;   // a popup is open: only Esc acts
      if (c.phone && (k === "w" || k === "m")) return;
      const act = {
        t: () => c.today(), d: () => c.setView("day"), w: () => c.setView("week"), m: () => c.setView("month"),
        a: () => c.setView("schedule"), j: () => c.step(1), k: () => c.step(-1),
        ArrowRight: () => c.step(1), ArrowLeft: () => c.step(-1),
        c: () => x?.create?.(), Escape: () => x?.close?.()
      }[k];
      if (act) { e.preventDefault(); act(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}

Object.assign(window.CalUI, {
  appleHex, eventColor, useLight, ny, viewRange, urlDay, dayUrl, rangeLabel, stepAnchor, packColumns, snap15,
  useCalendar, useKeys, VIEWS, store, pad, key, fine, dayNum, clk, fmtDay, get, dedupe, gesture, sup, toast, eventSeen
});
})();
