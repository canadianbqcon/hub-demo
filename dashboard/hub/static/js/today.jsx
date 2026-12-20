/* Home today-briefing · 4 of 4: the view model (computeTodayView) and the week strip; the hero (today-hero.jsx) draws the rest.

   Split from today.jsx 2026-07-29 (1065 lines), which was itself split out of
   chrome.jsx the same day. index.html loads the four in this order and each is
   its own Babel script with its own scope, so every name another file needs is
   handed over explicitly through the Object.assign at the bottom, the same
   pattern chrome.jsx uses.
*/

function computeTodayView({ now, schedule, wx, tasks, cards, snapshots, selectedIso, todayIso }) {
  const BL = window.BriefingLogic;
  const localDay = (dt) => `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,"0")}-${String(dt.getDate()).padStart(2,"0")}`;
  const tIso = todayIso || localDay(now);
  const selIso = selectedIso || tIso;
  const isToday = selIso === tIso;

  const events = eventsForDay(schedule, selIso);
  const agg = BL ? BL.aggregateLabels(events) : { bring: [], prep: [], leave: [], note: [] };
  const due = BL ? BL.selectDueItemsForDay(tasks, cards, selIso, tIso) : { tasks: [], cards: [] };
  // the week after the selected day, so the due card shows what is coming and not one row in a big box
  const soon = !BL ? [] : [
    ...(tasks || []).filter((t) => !t.done && t.due_target).map((t) => ({ key: `t${t.id}`, label: t.title || t.name, desc: t.description || "", d: BL.dayOffset(selIso, BL.taskDay(t)) })),
    ...(cards || []).filter((c) => c.due_in_days != null).map((c) => ({ key: `c${c.name}`, label: c.name, d: c.due_in_days - BL.dayOffset(tIso, selIso) })),
  ].filter((x) => x.d >= 1 && x.d <= 14).sort((a, b) => a.d - b.d);
  // the next day in the coming week with prep on its calendar, and the next place to be
  const ahead = BL ? Array.from({ length: 7 }, (_, i) => {
    const iso = BL.addDays(selIso, i + 1), evs = eventsForDay(schedule, iso);
    return { d: i + 1, prep: BL.aggregateLabels(evs).prep, out: evs.find((e) => (e.location || "").trim() && !e.rolled) };
  }) : [];
  const nextPrep = ahead.find((a) => a.prep.length) || null;
  const nextOutDay = ahead.find((a) => a.out) || null;
  const snap = (snapshots?.[selIso]) || null;
  const dayWx = ((wx?.byDate?.[selIso]) || snap) || null;
  const wlabel = dayWx ? (WMO_LABEL[dayWx.code] || "") : "";
  // 24-hour rail: the selected day's own slice of the flat hourly series plus
  // that day's rain ceiling, and (on today only) where "now" falls across the
  // day as a 0-1 fraction. Derived here because only this function sees the
  // whole wx. A past day uses its snapshot's stored hours (31 days back).
  // A past day reads the hourly row its snapshot stored (kept 31 days).
  const liveRail = BL ? BL.dayRail(wx?.hours, selIso) : { hours: [], max: 0 };
  const rail = !liveRail.hours.length && BL && snap?.hours ? BL.dayRail(snap.hours, selIso) : liveRail;
  const nowFrac = isToday ? (now.getHours() + now.getMinutes() / 60) / 24 : null;
  const bringItems = mergedBringWithSnapshot(agg.bring, dayWx, snap);
  const prepItems = unionLabels(agg.prep, snap ? snap.prep : null);

  // Rain in words, and the forecast at the two moments that matter: when the
  // first timed event starts (leaving) and when the last one ends (coming back).
  // Rolled events belong to the prior night, so they set neither.
  const precip = BL ? BL.precipWords(rail.hours) : { kind: "dry", text: "" };
  let leaveMin = null, returnMin = null;
  for (const e of events) {
    if (e.rolled) continue;
    const t = dayEvMin(e);
    if (!t) continue;
    if (leaveMin == null || t.start < leaveMin) leaveMin = t.start;
    if (returnMin == null || t.end > returnMin) returnMin = t.end;
  }
  const leaveRead = BL && leaveMin != null ? BL.readingAt(rail.hours, leaveMin) : null;
  const returnRead = BL && returnMin != null ? BL.readingAt(rail.hours, returnMin) : null;
  // the week ahead, today first, straight off the daily forecast
  const week = [];
  // a past day shows only its own weather, not the week ahead (2026-11-03 mark)
  if (BL && wx?.byDate && selIso >= tIso) {
    for (let i = 0; i < 7; i++) {
      const iso = BL.addDays(tIso, i);
      const d = wx.byDate[iso];
      if (d) week.push({ iso, ...d });
    }
  }

  // header date fields derive from the selected day; the %-of-day bar uses the
  // live clock and only renders on today (see useBriefingSnapshot in today-hero.jsx).
  const weekdays = ["sunday","monday","tuesday","wednesday","thursday","friday","saturday"];
  const months = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
  const selDate = new Date(`${selIso}T00:00:00`);
  const { doy, daysInYear } = BL ? BL.dayOfYear(selDate) : { doy: 0, daysInYear: 0 };

  // Day navigation. Forward stops at the +7 forecast horizon; backward is
  // unbounded over the durable record (any earlier day with a frozen snapshot).
  const offset = BL ? BL.dayOffset(tIso, selIso) : 0;
  const prevHasSnap = !!(snapshots && BL && snapshots[BL.addDays(selIso, -1)]);
  const canPrev = offset > -7 || prevHasSnap;
  const canNext = offset < 7;
  const navLabel =
    offset === 0 ? "today" :
    offset === -1 ? "yesterday" :
    offset === 1 ? "tomorrow" :
    weekdays[selDate.getDay()];

  return {
    BL, tIso, selIso, isToday, events, agg, due, snap, dayWx, wlabel, rail, nowFrac,
    bringItems, prepItems, soon, nextPrep, nextOutDay,
    precip, leaveMin, returnMin, leaveRead, returnRead, week, wx,
    weekdays, months, selDate, doy, daysInYear, canPrev, canNext, navLabel,
    hasSnap: (d) => !!(snapshots?.[d]),
  };
}

/* Week strip at the top of the today panel: seven day chips between two arrows
   that roll the week back or forward. Forward stops at the week holding today;
   a chip past the +7 forecast horizon, or older than a week with no frozen
   snapshot, is disabled (the canPrev / canNext bounds). Today's chip reads
   "today" and keeps its accent dot. */
function WeekStrip({ view, onSelectDay }) {
  const BL = view?.BL;
  const { tIso, selIso, weekdays, months, hasSnap } = view || {};
  // The strip shows the week holding the selected day: page 0 starts on today.
  const page = BL ? Math.floor(BL.dayOffset(tIso, selIso) / 7) : 0;
  if (!BL) return null;
  const start = BL.addDays(tIso, page * 7);
  const days = Array.from({ length: 7 }, (_, i) => BL.addDays(start, i));
  // Same bounds as computeTodayView's canPrev / canNext.
  const reachable = (d) => { const o = BL.dayOffset(tIso, d); return o <= 7 && (o >= -7 || hasSnap(d)); };
  // The arrows step the selected day, not the week (2026-10-20 mark); the strip
  // follows the selection into the next week through the effect above.
  const prevD = BL.addDays(selIso, -1), nextD = BL.addDays(selIso, 1);
  const dn = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  // Off today, a where-you-are line under the strip carries the way back
  // (2026-11-03 Workbench pick A, snap-to-today; replaced the in-strip chip).
  const off = BL.dayOffset(tIso, selIso);
  const sd = new Date(`${selIso}T00:00:00`);
  const ago = off === -1 ? "yesterday" : off === 1 ? "tomorrow" : off < 0 ? `${-off} days ago` : `in ${off} days`;
  return (
    <>
    <nav className="week-strip" aria-label="day">
      <button type="button" className="hub-btn ws-step" aria-label="previous day" disabled={!reachable(prevD)}
        onClick={() => onSelectDay(prevD)}>‹</button>
      {days.map((d) => {
        const dt = new Date(`${d}T00:00:00`);
        const isT = d === tIso;
        return (
          <button key={d} type="button" className={`ws-chip${isT ? " is-today" : ""}`} aria-pressed={d === selIso}
            disabled={!reachable(d)}
            aria-label={`${isT ? "today, " : ""}${weekdays[dt.getDay()]} ${months[dt.getMonth()]} ${dt.getDate()}`}
            onClick={() => onSelectDay(d)}>
            <span className="ws-d">{isT ? <><span className="ws-today">today</span><span className="ws-wd">{dn[dt.getDay()]}</span></> : dn[dt.getDay()]}</span>
            <span className="ws-n">{dt.getDate()}</span>
          </button>
        );
      })}
      <button type="button" className="hub-btn ws-step" aria-label="next day" disabled={!reachable(nextD)}
        onClick={() => onSelectDay(nextD)}>›</button>
    </nav>
    {off !== 0 ? (
      <div className="ws-where">
        <span className="ws-where-at">viewing {weekdays[sd.getDay()].slice(0, 3)} {months[sd.getMonth()]} {sd.getDate()} · {ago}</span>
        <button type="button" className="hub-btn ws-back" onClick={() => onSelectDay(tIso)}>back to today <span aria-hidden="true">›</span></button>
      </div>
    ) : null}
    </>
  );
}

Object.assign(window, { useNycWeather, todayBriefingSummary, computeTodayView, WeekStrip });
