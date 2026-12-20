/* cal-grid.jsx: Day and Week time grid, all-day row, now-line, mouse drag, and the optimistic save.
   Shares names through window.CalUI only. Everything is New York wall clock. */
window.CalUI = window.CalUI || {};

(() => {
const { useState, useEffect, useRef, useMemo } = React;
const U = window.CalUI;
const { pad, key, fine, dayNum, toast } = U;
const TZ = window.CAL_TZ || "America/New_York";
const HH = 68;          // pixels per hour (48 until 2026-12-12 mark "40% less condensed")
const MINH = 18;        // shortest chip, so a 15 minute event still shows its title
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ── minutes on one absolute axis: days since 1970-01-01 times 1440, plus minute of day ── */
const dateOf = (dn) => U.ny.addDays("1970-01-01", dn);
const absOf = (iso) => { const p = U.ny.parts(iso); return dayNum(p.date) * 1440 + p.min; };
const wallOf = (abs) => { const dn = Math.floor(abs / 1440), m = abs - dn * 1440; return `${dateOf(dn)}T${pad(Math.floor(m / 60))}:${pad(m % 60)}:00`; };

/* Google's chip time: "9 - 10am", "9:30am - 1pm" */
function clock(m, withAp) {
  const h = Math.floor(m / 60) % 24, mm = m % 60, ap = h < 12 ? "am" : "pm";
  return (h % 12 || 12) + (mm ? `:${pad(mm)}` : "") + (withAp ? ap : "");
}
function range(s, e) {
  const same = (Math.floor(s / 60) % 24 < 12) === (Math.floor(e / 60) % 24 < 12) && e - s < 720;
  return `${clock(s, !same)} - ${clock(e, true)}`;
}

/* ── optimistic writes (R6): ok, failed, unknown ── */
let ops = [];
const subs = new Set();
const notify = () => subs.forEach((f) => { f(); });
/* op = {method, url, body, optimistic(events) -> events, rollback?}. Resolves "ok" | "failed" | "unknown".
   A create carries body.client_id (R6), so an unknown create stays drawn as unsaved until a refetch shows it, and a click retries it. */
async function save(cal, op) {
  const o = { fn: op.optimistic || ((x) => x), settled: false, pending: false, cal, op, cid: op.method === "POST" && op.body && op.body.client_id };
  ops.push(o); notify();
  const end = cal.beginWrite();
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), op.body && op.body.scope === "following" ? 60000 : 15000);
  let outcome = "ok", msg = "";
  try {
    const r = await fetch(op.url, { method: op.method, signal: ctl.signal,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: op.body ? JSON.stringify(op.body) : undefined });
    const j = await r.json().catch(() => null);
    if (r.status >= 500) { outcome = "unknown"; msg = (j?.error) || ""; }  // a 5xx, even with an error body: Google may or may not have the change
    else if (j && (j.partial || j.label_error)) msg = j.error || j.label_error || "Saved only in part.";
    else if ((j?.error) || !r.ok) { outcome = "failed"; msg = (j?.error) || `The change was not saved (HTTP ${r.status}).`; }
  } catch { outcome = "unknown"; }
  clearTimeout(timer);
  if (outcome === "failed") {
    ops = ops.filter((x) => x !== o); notify();
    if (op.rollback) op.rollback();
    if (op.inline) op.msg = msg; else toast(msg);   // the full editor shows a refusal in its own error line, not under its buttons
  } else {
    o.settled = true; o.pending = outcome === "unknown"; notify();   // dropped when the refetch lands
    const why = msg ? msg.replace(/\.?$/, ". ") : "";
    if (outcome === "unknown") toast(why + (o.cid ? "Could not confirm the new event. It is marked unsaved: click it to retry." : "Could not confirm the change. Showing what Google has."));
    else if (msg) toast(msg);
  }
  cal.refetch(); end();   // a refetch put off by an open write runs once, from end()
  return outcome;
}
const lost = (o, events) => o.pending && o.cid && !events.some((r) => r.id === o.cid);   // an unconfirmed create the refetch did not show
function retry(o) { ops = ops.filter((x) => x !== o); notify(); return save(o.cal, o.op); }
/* the events as drawn: each live op applied in order; an unconfirmed op marks what it touched as pending */
function useOptimistic(events) {
  const [, tick] = useState(0);
  useEffect(() => { const f = () => tick((n) => n + 1); subs.add(f); return () => subs.delete(f); }, []);
  useEffect(() => { if (ops.some((o) => o.settled && !lost(o, events))) { ops = ops.filter((o) => !o.settled || lost(o, events)); notify(); } }, [events]);
  // F19: a settled op is applied only to the events it settled against; once the refetch lands the server rows already hold its change
  return U.dedupe(ops.reduce((evs, o) => {
    if (o.settled) { o.seen = o.seen || events; if (o.seen !== events && !lost(o, events)) return evs; }
    const next = o.fn(evs);
    const was = new Set(evs);   // rows the op touched or added are the ones not in the list it started from (a delete shortens the list)
    return o.pending ? next.map((r) => (was.has(r) ? r : { ...r, _pending: true, _retry: o.cid ? o : undefined })) : next;
  }, events));
}

/* ── layout of events into the visible days ── */
function layout(evs, days) {
  const d0 = dayNum(days[0]), n = days.length, bars = [], segs = days.map(() => []);
  evs.forEach((r) => {
    const S = absOf(r.ny_start), allDay = r.ny_start.length === 10;
    let E = absOf(r.ny_end);
    if (E < S) E = S;
    if (allDay || E - S >= 1440) {                       // R8: all-day, and timed events of 24 h or more
      const sd = Math.floor(S / 1440);
      let ed = allDay ? Math.floor(E / 1440) - 1 : Math.floor(E / 1440) - (E % 1440 === 0 ? 1 : 0);
      ed = Math.max(sd, ed);
      const lo = Math.max(sd, d0), hi = Math.min(ed, d0 + n - 1);
      if (lo <= hi) bars.push({ r, S, E, allDay, lo: lo - d0, hi: hi - d0 });
      return;
    }
    for (let i = 0; i < n; i++) {                         // R8: a timed event past midnight is split across its days
      const a = (d0 + i) * 1440, b = a + 1440;
      if (S < b && Math.max(E, S + 1) > a) segs[i].push({ r, S, E, s: Math.max(S, a) - a, e: Math.min(Math.max(E, S + 15), b) - a, last: E <= b });
    }
  });
  segs.forEach((list) => {
    const p = U.packColumns(list.map((x) => ({ s: x.s, e: x.e })));
    list.forEach((x, i) => { Object.assign(x, p[i]); });
  });
  bars.sort((a, b) => a.lo - b.lo || b.hi - a.hi);
  const lanes = [];
  bars.forEach((b) => {
    let l = lanes.findIndex((end) => end < b.lo);
    if (l < 0) { l = lanes.length; lanes.push(-1); }
    lanes[l] = b.hi; b.lane = l;
  });
  return { bars, segs };
}

function WeekView({ cal, light, days: count }) {
  const today = U.ny.today();
  // the columns are the core's range: the anchor day, the Sunday week, or the seven days from the anchor (cal.weekFrom)
  const s0 = cal.range.start;
  const days = useMemo(() => Array.from({ length: count }, (_, i) => U.ny.addDays(s0, i)), [s0, count]);
  const [drag, setDrag] = useState(null);     // {k: key, S, E}: the event being moved or resized
  const [draft, setDraft] = useState(null);   // {date, s, e}: the box drawn on empty grid
  const [now, setNow] = useState(() => U.ny.parts(new Date().toISOString()));
  const colsRef = useRef(), scroller = useRef();
  const live = useRef();

  // dedup events shared between calendars (R4), then apply the optimistic overlay and the drag ghost
  const base = useMemo(() => U.dedupe(cal.events), [cal.events]);
  const shown = useOptimistic(base);
  const evs = useMemo(() => shown.map((r) => (drag && drag.k === key(r)
    ? { ...r, ny_start: r.ny_start.length === 10 ? dateOf(Math.floor(drag.S / 1440)) : wallOf(drag.S),
        ny_end: r.ny_end.length === 10 ? dateOf(Math.floor(drag.E / 1440)) : wallOf(drag.E) } : r)), [shown, drag]);
  const { bars, segs } = useMemo(() => layout(evs, days), [evs, days]);
  live.current = { cal, days, evs: shown };

  useEffect(() => { const t = setInterval(() => setNow(U.ny.parts(new Date().toISOString())), 60000); return () => clearInterval(t); }, []);
  // R14: first scroll is 8:00, or an hour before now when today is in view
  const first = days[0] + days.length;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const y = (days.includes(today) ? Math.max(0, now.min - 60) : 480) / 60 * HH;
    // ponytail: this jump is the grid's rest, not a scroll; theme-switch.js turns the liquid bar into an
    // island on any big-pane scroll past 24px, so clear the mark once after this one programmatic scroll
    if (Math.abs(el.scrollTop - y) > 1) el.addEventListener("scroll", () => {
      const bar = document.querySelector(".topbar"); if (bar) bar.removeAttribute("data-scrolled");
    }, { once: true });
    el.scrollTop = y;
  }, [first]);
  useEffect(() => { setDraft(null); }, [cal.events, first]);
  // F18: the draft box goes when any popup closes (Esc inside the editor never reaches a document listener) and on Esc
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") setDraft(null); };
    document.addEventListener("keydown", onKey);
    const unsub = U.layers.sub(() => { const s = U.layers.st; if (!s.main && !s.scope) setDraft(null); });
    return () => { document.removeEventListener("keydown", onKey); unsub(); };
  }, []);

  function slotAt(e) {
    const r = colsRef.current.getBoundingClientRect(), n = live.current.days.length;
    return { di: clamp(Math.floor((e.clientX - r.left) / (r.width / n)), 0, n - 1), m: clamp((e.clientY - r.top) / HH * 60, 0, 1440) };
  }
  const gesture = (e, mv, up) => U.gesture(e, mv, up, () => { setDrag(null); setDraft(null); });

  function createDown(e) {
    if (e.button !== 0 || !fine(e) || e.target.closest(".cal-chip")) return;
    const p = slotAt(e), date = live.current.days[p.di], s0 = Math.min(1425, Math.floor(p.m / 15) * 15);
    setDraft({ date, s: s0, e: s0 + 15 });
    let box = { s: s0, e: s0 + 15 };
    gesture(e, (ev) => {
      const c = Math.min(1425, Math.floor(slotAt(ev).m / 15) * 15);
      box = { s: Math.min(s0, c), e: Math.max(s0, c) + 15 };
      setDraft({ date, ...box });
    }, (_ev, moved) => {
      if (!moved) { const s = Math.min(s0, 1380); box = { s, e: s + 60 }; setDraft({ date, ...box }); }   // a click is an hour, as in Google
      quick(date, box);
    });
  }

  function quick(date, box) {
    if (!U.openQuick) return;
    const pr = (live.current.cal.meta?.calendars || []).find((c) => c.primary);
    U.openQuick({ start: `${date}T${pad(Math.floor(box.s / 60))}:${pad(box.s % 60)}:00`,
      end: wallOf(dayNum(date) * 1440 + box.e), calendar_id: pr ? pr.id : "primary" });
  }
  // touch and pen: a tap on an empty slot opens the quick popup on that hour (a mouse is handled by createDown)
  function tapCreate(e) {
    if (e.nativeEvent.pointerType === "mouse" || e.target.closest(".cal-chip")) return;   // React's synthetic click has no pointerType
    const p = slotAt(e), s = Math.min(1380, Math.floor(p.m / 15) * 15);
    quick(live.current.days[p.di], { s, e: s + 60 });
  }

  /* mode: "move" (start snaps, duration kept, R12), "resize" (only the end snaps), "bar" (whole days) */
  function eventDown(e, item, mode, di0) {
    const r = item.r;
    if (e.button !== 0 || !fine(e) || !r.can_time) return;
    e.stopPropagation();
    const { S, E } = item, k = key(r);
    const dayEnd = (dayNum(live.current.days[di0]) + 1) * 1440;
    let to = { S, E };
    gesture(e, (ev, _dx, dy) => {
      const p = slotAt(ev);
      if (mode === "move") { const S2 = U.snap15(S + (p.di - di0) * 1440 + dy / HH * 60); to = { S: S2, E: S2 + (E - S) }; }
      else if (mode === "bar") to = { S: S + (p.di - di0) * 1440, E: E + (p.di - di0) * 1440 };
      else to = { S, E: clamp(U.snap15(E + dy / HH * 60), S + 15, dayEnd) };
      setDrag({ k, ...to });
    }, async (_ev, moved) => {
      if (!moved || (to.S === S && to.E === E)) { setDrag(null); return; }
      await commit(item, to, mode);
      setDrag(null);
    });
  }

  async function commit(item, to, mode) {
    const { r, S, E } = item, c = live.current.cal;
    const recurring = !!r.recurring_event_id;
    let scope = "this";
    if (recurring && U.askScope) { scope = await U.askScope("edit"); if (!scope) return; }
    const allDay = r.ny_start.length === 10, ds = to.S - S;
    const slot = (abs) => (allDay ? { date: dateOf(Math.floor(abs / 1440)) } : { dateTime: wallOf(abs), timeZone: TZ });
    const fields = mode === "resize" ? { end: slot(to.E) } : { start: slot(to.S), end: slot(to.E) };
    const body = { calendar_id: r.calendar_id, scope, fields };
    if (scope !== "this" && recurring) {
      body.master_id = r.recurring_event_id;
      const dl = (a, b) => [Math.floor(b / 1440) - Math.floor(a / 1440), allDay ? 0 : (b % 1440) - (a % 1440)];
      [body.delta_days, body.delta_minutes] = mode === "resize" ? [0, 0] : dl(S, to.S);   // F7: start and end shift apart
      [body.end_delta_days, body.end_delta_minutes] = dl(E, to.E);
    }
    const hits = (x) => (scope === "this" || !recurring ? key(x) === key(r)
      : x.calendar_id === r.calendar_id && x.recurring_event_id === r.recurring_event_id && (scope === "all" || x.ny_start >= r.ny_start));
    const fmt = (x, abs) => (x.ny_start.length === 10 ? dateOf(Math.floor(abs / 1440)) : wallOf(abs));
    await save(c, { method: "PATCH", url: `/calendar/api/events/${encodeURIComponent(r.id)}`, body,
      optimistic: (list) => list.map((x) => {
        if (!hits(x)) return x;
        const xs = absOf(x.ny_start), xe = absOf(x.ny_end);
        return mode === "resize" ? { ...x, ny_end: fmt(x, xe + (to.E - E)) } : { ...x, ny_start: fmt(x, xs + ds), ny_end: fmt(x, xe + ds) };
      }) });
  }

  const open = (r) => { if (U.sup.on) return; if (r._retry) { retry(r._retry); return; } if (U.openCard) U.openCard(r); };
  const evStyle = (r) => ({ "--c": U.eventColor(r, light) });
  const evCls = (r, extra) => `cal-ev ${extra}${r._pending ? " pending" : ""}${drag && drag.k === key(r) ? " dragging" : ""}`;
  const title = (r) => r.summary || "(No title)";
  const nowTop = now.min / 60 * HH;

  return (
    <div className="cal-wk" style={{ "--n": days.length, "--hh": `${HH}px` }}>
      {/* the head sits above the scroller, not sticky inside it: nothing scrolls under it, so it needs no
          opaque fill (2026-12-12 mark: the --bg-elev bar read as a black band on the glass pane) */}
      <div className="cal-wk-head">
        <div className="cal-dh-row">
          <span />
          {days.map((d) => (
            <button key={d} type="button" className={`hub-btn cal-dh${d === today ? " today" : ""}`} aria-label={d}
              onClick={() => { cal.setAnchor(d); cal.setView("day"); }}>
              <span className="cal-dh-w">{U.fmtDay(d, { weekday: "short" })}</span>
              <span className="cal-dh-n">{+d.slice(8)}</span>
            </button>
          ))}
        </div>
        {/* always drawn, as Google does: the head keeps one height when events load, so nothing re-scrolls the grid */}
          <div className="cal-ad" data-allday>
            <span className="cal-ad-lab">All day</span>
            {bars.map((b) => {
              const r = b.r;
              return (
                <div key={key(r)} className={evCls(r, "cal-bar")} style={{ ...evStyle(r), gridColumn: `${b.lo + 2} / ${b.hi + 3}`, gridRow: b.lane + 1 }}
                  role="button" tabIndex={0} data-ev={r.id} data-can-time={r.can_time ? 1 : 0}
                  onPointerDown={(e) => eventDown(e, b, "bar", b.lo)} onClick={() => open(r)}
                  onKeyDown={(e) => { if (e.key === "Enter") open(r); }}>
                  <span className="cal-ev-t">{title(r)}</span>
                </div>
              );
            })}
          </div>
      </div>
      <div className="cal-wk-scroll sb-host" ref={scroller}>
      <div className="cal-body">
        <div className="cal-gut" aria-hidden="true">
          {Array.from({ length: 23 }, (_, i) => (
            <span key={i} style={{ top: (i + 1) * HH }}>{(i + 1) % 12 || 12} {i + 1 < 12 ? "AM" : "PM"}</span>
          ))}
        </div>
        <div className="cal-cols" ref={colsRef}>
          {days.map((d, i) => (
            <div key={d} className="cal-col" data-date={d} onPointerDown={createDown} onClick={tapCreate}>
              {segs[i].map((x) => {
                const r = x.r, h = Math.max((x.e - x.s) / 60 * HH, MINH), short = h < 40;
                const lines = Math.max(1, Math.floor((h - 8 - 14) / 15));
                return (
                  <div key={key(r) + d} className={evCls(r, `cal-chip${short ? " short" : ""}`)}
                    style={{ ...evStyle(r), top: x.s / 60 * HH, height: h, left: `calc(${x.col / x.cols * 100}% + 1px)`, width: `calc(${x.span / x.cols * 100}% - 2px)` }}
                    role="button" tabIndex={0} data-ev={r.id} data-can-time={r.can_time ? 1 : 0}
                    onPointerDown={(e) => eventDown(e, x, "move", i)} onClick={() => open(r)}
                    onKeyDown={(e) => { if (e.key === "Enter") open(r); }}>
                    {short
                      ? <span className="cal-ev-t cal-one">{title(r)}<span className="cal-ev-time">, {clock(x.S % 1440, true)}</span></span>
                      : <><span className="cal-ev-t" style={{ WebkitLineClamp: lines }}>{title(r)}</span>
                        <span className="cal-ev-time">{range(x.S % 1440, x.S % 1440 + (x.E - x.S))}</span></>}
                    {r.can_time && x.last && <span className="cal-rs" data-handle="resize" onPointerDown={(e) => eventDown(e, x, "resize", i)} />}
                  </div>
                );
              })}
              {draft && draft.date === d && (
                <div className="cal-draft" style={{ top: draft.s / 60 * HH, height: (draft.e - draft.s) / 60 * HH }}>
                  <span className="cal-ev-t">(No title)</span>
                  <span className="cal-ev-time">{range(draft.s, draft.e)}</span>
                </div>
              )}
              {d === today && <div className="cal-now" style={{ top: nowTop }} data-now />}
            </div>
          ))}
        </div>
      </div>
      </div>
    </div>
  );
}

Object.assign(U, { WeekView, save, useOptimistic, retry });
})();
