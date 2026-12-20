/* cal-month.jsx: Month grid (six weeks, bars for multi-day events, "N more", day drag) and the Schedule list
   (30-day pages, Load more). Shares names through window.CalUI only. Everything is New York wall clock. */
window.CalUI = window.CalUI || {};

(() => {
const { useState, useEffect, useRef, useMemo } = React;
const U = window.CalUI;
const TZ = window.CAL_TZ || "America/New_York";
const HEAD = 28;        // day-number row, px
const LINE = 22;        // one event row, px
const AUTO_PAGES = 6;   // pages loaded without a click when the list is short
const { pad, dayNum, key, fine, clk, fmtDay, dedupe, get } = U;
const title = (r) => r.summary || "(No title)";
const shiftIso = (iso, dd) => {
  const p = U.ny.parts(iso), d = U.ny.addDays(p.date, dd);
  return iso.length === 10 ? d : `${d}T${pad(p.hour)}:${pad(p.minute)}:00`;
};

/* an event as days: all-day and 24 h or longer are bars (first to last day, inclusive); the rest sit on their start day */
function span(r) {
  const allDay = r.ny_start.length === 10, a = U.ny.parts(r.ny_start), b = U.ny.parts(r.ny_end);
  const long = allDay || (dayNum(b.date) * 1440 + b.min) - (dayNum(a.date) * 1440 + a.min) >= 1440;
  let last = dayNum(b.date) - (allDay || b.min === 0 ? 1 : 0);
  last = Math.max(dayNum(a.date), last);
  return { bar: long, lo: dayNum(a.date), hi: last };
}

/* ── one gesture shared by both views: a mouse drag from an event to another day ── */
function useDayDrag(cal, setGhost, doneRef) {
  const start = (e, r, fromDate, root) => {
    if (e.button !== 0 || !fine(e) || !r.can_time) return;
    let moved = false, over = fromDate;
    const mark = (d) => root.querySelectorAll(".cal-mday").forEach((c) => { c.classList.toggle("drop", c.dataset.date === d && d !== fromDate); });
    const end = () => { root.classList.remove("moving"); mark(fromDate); };
    U.gesture(e, (ev) => {
      if (!moved) { moved = true; root.classList.add("moving"); }
      const el = document.elementFromPoint(ev.clientX, ev.clientY), c = el?.closest(".cal-mday");
      over = c ? c.dataset.date : fromDate;
      mark(over);
    }, (_ev, m) => { end(); if (m && over !== fromDate) commit(r, dayNum(over) - dayNum(fromDate)); }, end);
  };
  async function commit(r, dd) {
    const recurring = !!r.recurring_event_id;
    let scope = "this";
    if (recurring && U.askScope) { scope = await U.askScope("edit"); if (!scope) return; }
    const slot = (iso) => (iso.length === 10 ? { date: shiftIso(iso, dd) } : { dateTime: shiftIso(iso, dd), timeZone: TZ });
    const body = { calendar_id: r.calendar_id, scope, fields: { start: slot(r.ny_start), end: slot(r.ny_end) } };
    if (scope !== "this" && recurring) {
      body.master_id = r.recurring_event_id; body.delta_days = dd; body.delta_minutes = 0;
    }
    setGhost({ k: key(r), dd });
    const out = await U.save(cal, { method: "PATCH", url: `/calendar/api/events/${encodeURIComponent(r.id)}`, body,
      rollback: () => setGhost(null) });
    if (out === "failed") setGhost(null); else doneRef.current = true;   // a settled save keeps the ghost until the refetch lands
  }
  const open = (r) => { if (r._retry) U.retry(r._retry); else if (!U.sup.on && U.openCard) U.openCard(r); };
  return { start, open };
}

/* ── Month ── */
function MonthView({ cal, light }) {
  const anchor = cal.anchor, today = U.ny.today();
  const grid = useMemo(() => U.ny.monthGrid(+anchor.slice(0, 4), +anchor.slice(5, 7)), [anchor]);
  const month = anchor.slice(0, 7);
  const [cap, setCap] = useState(4);
  const [ghost, setGhost] = useState(null);     // {k, dd}: an event just dropped on another day, until the refetch lands
  const [more, setMore] = useState(null);       // {date, x, y}: the open "N more" list
  const root = useRef(), doneRef = useRef(false);
  const dd = useDayDrag(cal, setGhost, doneRef);
  useEffect(() => { if (doneRef.current) { doneRef.current = false; setGhost(null); } }, [cal.events]);
  useEffect(() => { setMore(null); }, [anchor, cal.view]);

  useEffect(() => {
    const el = root.current;
    const fit = () => setCap(Math.max(1, Math.floor(((el.clientHeight - HEAD) / 6 - HEAD) / LINE)));
    fit();
    const ro = new ResizeObserver(fit); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (!more) return;
    const onKey = (e) => { if (e.key === "Escape") setMore(null); };
    const onDown = (e) => { if (!e.target.closest(".cal-daylist, .cal-more")) setMore(null); };
    document.addEventListener("keydown", onKey); document.addEventListener("pointerdown", onDown);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("pointerdown", onDown); };
  }, [more]);

  const base = useMemo(() => dedupe(cal.events), [cal.events]);
  const shown = U.useOptimistic(base);   // pending ops, so an unconfirmed create is drawn and clickable to retry
  const evs = useMemo(() => shown.map((r) => (ghost && ghost.k === key(r)
    ? { ...r, ny_start: shiftIso(r.ny_start, ghost.dd), ny_end: shiftIso(r.ny_end, ghost.dd) } : r)), [shown, ghost]);
  const info = useMemo(() => evs.map((r) => ({ r, ...span(r) })), [evs]);
  const dowDays = grid[0];
  const style = (r) => ({ "--c": U.eventColor(r, light) });
  const cls = (r, x) => `cal-mev ${x}${r._pending ? " pending" : ""}`;
  const down = (e, r, d) => dd.start(e, r, d, root.current);

  const week = (days, wi) => {
    const d0 = dayNum(days[0]), d6 = d0 + 6;
    const bars = info.filter((x) => x.bar && x.lo <= d6 && x.hi >= d0)
      .sort((a, b) => a.lo - b.lo || b.hi - a.hi || (a.r.summary || "").localeCompare(b.r.summary || ""));
    const lanes = [];
    bars.forEach((b) => {
      const lo = Math.max(b.lo, d0), hi = Math.min(b.hi, d6);
      let l = lanes.findIndex((end) => end < lo);
      if (l < 0) { l = lanes.length; lanes.push(-1); }
      lanes[l] = hi; b.lane = l; b.slo = lo - d0; b.shi = hi - d0;
    });
    const room = Math.max(0, cap - 1);                          // the last row is kept for "N more"
    const L = Math.min(lanes.length, room);
    const cells = days.map((d, i) => {
      const timed = info.filter((x) => !x.bar && x.lo === d0 + i).sort((a, b) => (a.r.ny_start < b.r.ny_start ? -1 : 1));
      const hiddenBars = bars.filter((b) => b.lane >= room && b.slo <= i && b.shi >= i).length;
      const all = timed.length > cap - L || hiddenBars > 0;
      const shown = all ? timed.slice(0, Math.max(0, cap - L - 1)) : timed;
      return { d, timed, shown, hidden: all ? hiddenBars + timed.length - shown.length : 0 };
    });
    return (
      <div key={wi} className="cal-mw" style={{ gridTemplateRows: `${HEAD}px repeat(${cap - 1}, ${LINE}px) minmax(${LINE}px, 1fr)` }}>
        {cells.map((c, i) => (
          <div key={c.d} className={`cal-mday${c.d.slice(0, 7) !== month ? " out" : ""}${c.d === today ? " today" : ""}`}
            data-date={c.d} style={{ gridColumn: i + 1, gridRow: "1 / -1" }}
            onClick={(e) => { if (e.target === e.currentTarget && U.openQuick) U.openQuick({ start: `${c.d}T09:00:00`, end: `${c.d}T10:00:00`, calendar_id: "primary" }); }}>
            <button type="button" className="hub-btn cal-mnum" aria-label={c.d}
              onClick={() => { cal.setAnchor(c.d); cal.setView("day"); }}>
              {+c.d.slice(8) === 1 ? fmtDay(c.d, { month: "short", day: "numeric" }) : +c.d.slice(8)}
            </button>
          </div>
        ))}
        {bars.filter((b) => b.lane < room).map((b) => (
          <div key={key(b.r) + wi} className={cls(b.r, "cal-ev cal-mbar")} style={{ ...style(b.r), gridColumn: `${b.slo + 1} / ${b.shi + 2}`, gridRow: b.lane + 2 }}
            role="button" tabIndex={0} data-ev={b.r.id} data-can-time={b.r.can_time ? 1 : 0}
            onPointerDown={(e) => down(e, b.r, days[Math.min(6, Math.max(0, Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left) / (e.currentTarget.getBoundingClientRect().width / (b.shi - b.slo + 1))) + b.slo))])}
            onClick={() => dd.open(b.r)} onKeyDown={(e) => { if (e.key === "Enter") dd.open(b.r); }}>
            <span className="cal-ev-t">{title(b.r)}</span>
          </div>
        ))}
        {cells.map((c, i) => c.shown.map((x, j) => (
          <div key={key(x.r) + c.d} className={cls(x.r, "cal-mtimed")} style={{ ...style(x.r), gridColumn: i + 1, gridRow: L + j + 2 }}
            role="button" tabIndex={0} data-ev={x.r.id} data-can-time={x.r.can_time ? 1 : 0}
            onPointerDown={(e) => down(e, x.r, c.d)} onClick={() => dd.open(x.r)} onKeyDown={(e) => { if (e.key === "Enter") dd.open(x.r); }}>
            <span className="cal-dot" aria-hidden="true" />
            <span className="cal-mtime">{clk(x.r.ny_start)}</span>
            <span className="cal-mt">{title(x.r)}</span>
          </div>
        )))}
        {cells.map((c, i) => c.hidden > 0 && (
          <button key={`m${c.d}`} type="button" className="hub-btn cal-more" data-more={c.d} style={{ gridColumn: i + 1, gridRow: cap + 1 }}
            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMore({ date: c.d, x: r.left, y: r.top }); }}>
            {c.hidden} more
          </button>
        ))}
      </div>
    );
  };

  const list = more ? info.filter((x) => x.lo <= dayNum(more.date) && x.hi >= dayNum(more.date))
    .sort((a, b) => (a.bar === b.bar ? (a.r.ny_start < b.r.ny_start ? -1 : 1) : a.bar ? -1 : 1)) : [];
  return (
    <div className="cal-month" ref={root} style={{ "--cap": cap }}>
      <div className="cal-mdow">{dowDays.map((d) => <span key={d}>{fmtDay(d, { weekday: "short" })}</span>)}</div>
      <div className="cal-mweeks">{grid.map(week)}</div>
      {more && (
        <div className="cal-daylist" role="dialog" aria-label="Events on this day"
          style={{ left: Math.max(8, Math.min(more.x - 40, window.innerWidth - 280)), top: Math.max(8, Math.min(more.y - 40, window.innerHeight - 340)) }}>
          <h2 className="cal-h">{fmtDay(more.date, { weekday: "long", month: "long", day: "numeric" })}</h2>
          {list.map((x) => (
            <div key={key(x.r)} className="cal-dl-row" style={style(x.r)} role="button" tabIndex={0} data-ev={x.r.id}
              onClick={() => { setMore(null); if (U.openCard) U.openCard(x.r); }}
              onKeyDown={(e) => { if (e.key === "Enter") { setMore(null); if (U.openCard) U.openCard(x.r); } }}>
              <span className="cal-dot" aria-hidden="true" />
              <span className="cal-mtime">{x.bar ? "All day" : clk(x.r.ny_start)}</span>
              <span className="cal-mt">{title(x.r)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── Schedule: grouped by day, the first page from the core, later pages fetched here ── */
function ScheduleView({ cal, light }) {
  const anchor = cal.anchor, today = U.ny.today();
  const [pages, setPages] = useState(0);        // extra 30-day pages beyond the core's first
  const [extra, setExtra] = useState([]);
  const [busy, setBusy] = useState(false);
  const box = useRef(), gen = useRef(0);
  useEffect(() => { setPages(0); setExtra([]); }, [anchor]);
  useEffect(() => {
    if (!pages) return;
    const mine = ++gen.current;
    setBusy(true);
    Promise.all(Array.from({ length: pages }, (_, i) => {
      const s = U.ny.addDays(anchor, 30 * (i + 1)), e = U.ny.addDays(s, 29);
      return get(`/calendar/api/events?start=${s}&end=${e}`).then((j) => j.events || []);
    })).then((all) => { if (mine === gen.current) setExtra(all.flat()); })
      .catch((e) => { if (mine === gen.current) U.toast?.(e.message); })
      .finally(() => { if (mine === gen.current) setBusy(false); });
  }, [pages, anchor, cal.events]);

  const names = useMemo(() => Object.fromEntries(((cal.meta?.calendars) || []).map((c) => [c.id, c.name])), [cal.meta]);
  const base = useMemo(() => dedupe(cal.events), [cal.events]);
  const shown = U.useOptimistic(base);   // pending ops, so an unconfirmed create is drawn and clickable to retry
  const lastDay = U.ny.addDays(anchor, 30 * (pages + 1) - 1);
  const days = useMemo(() => {
    const m = new Map(), lo = dayNum(anchor), hi = dayNum(lastDay);
    dedupe(shown.concat(extra.filter((r) => !cal.hidden.has(r.calendar_id)))).forEach((r) => {
      const s = span(r), a = Math.max(s.lo, lo), b = Math.min(s.bar ? s.hi : s.lo, hi);
      for (let n = a; n <= b; n++) { const d = U.ny.addDays("1970-01-01", n); (m.get(d) || m.set(d, []).get(d)).push({ r, bar: s.bar }); }
    });
    return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([d, list]) => [d, list.sort((a, b) => (a.bar === b.bar ? (a.r.ny_start < b.r.ny_start ? -1 : 1) : a.bar ? -1 : 1))]);
  }, [shown, extra, anchor, pages]);

  // R14: a page too short to scroll loads the next one at once, a few pages deep
  useEffect(() => {
    const el = box.current;
    if (!el || cal.pending || busy || pages >= AUTO_PAGES) return;
    if (el.scrollHeight <= el.clientHeight + 2) setPages((n) => n + 1);
  }, [days, cal.pending, busy, pages]);

  const style = (r) => ({ "--c": U.eventColor(r, light) });
  return (
    <div className="cal-sched" ref={box}>
      {days.length === 0 && !cal.pending && !busy && <p className="cal-quiet cal-sempty">Nothing scheduled through {fmtDay(lastDay, { month: "short", day: "numeric", year: "numeric" })}.</p>}
      {days.map(([d, list]) => (
        <section key={d} className={`cal-sday${d === today ? " today" : ""}`} data-date={d}>
          <h2 className="cal-sdate">
            <span className="cal-sdn">{+d.slice(8)}</span>
            <span className="cal-sdw">{fmtDay(d, { month: "short", weekday: "short" })}</span>
          </h2>
          <div className="cal-srows">
            {list.map((x) => (
              <div key={key(x.r) + d} className={`cal-srow${x.r._pending ? " pending" : ""}`} style={style(x.r)} role="button" tabIndex={0} data-ev={x.r.id}
                onClick={() => (x.r._retry ? U.retry(x.r._retry) : U.openCard?.(x.r))} onKeyDown={(e) => { if (e.key === "Enter") { if (x.r._retry) U.retry(x.r._retry); else if (U.openCard) U.openCard(x.r); } }}>
                <span className="cal-dot" aria-hidden="true" />
                <span className="cal-stime">{x.bar ? "All day" : `${clk(x.r.ny_start)} - ${clk(x.r.ny_end)}`}</span>
                <span className="cal-st">{title(x.r)}</span>
                <span className="cal-scal">{names[x.r.calendar_id] || ""}</span>
              </div>
            ))}
          </div>
        </section>
      ))}
      <div className="cal-sfoot">
        <button type="button" className="hub-btn cal-loadmore" disabled={busy} onClick={() => setPages((n) => n + 1)}>{busy ? "Loading" : "Load more"}</button>
      </div>
    </div>
  );
}

Object.assign(U, { MonthView, ScheduleView });
})();
