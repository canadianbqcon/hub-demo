/* schedule panel — left column. 8-day window (yesterday → today → next 6),
   today-anchored: yesterday collapses into a thin clickable strip at the top
   (expand to reveal its events) so today is the first full block. today/tomorrow
   keep the primary visual weight. */

const { useState: scheduleUseState, useEffect: scheduleUseEffect, useRef: scheduleUseRef } = React;

// Fixed 15-minute time grid for the start/end dropdowns. A <select> is inherently
// a scroll list with hard top/bottom stops (no carousel wrap like the native
// time spinner). Values are 24h "HH:MM" (what buildEventBody expects); labels
// are the hub's 12-hour a/p shape for reading — never the value itself, which
// Google's API wants in 24h.
const TIME_OPTIONS = (() => {
  const out = [];
  for (let h = 0; h < 24; h++) {
    for (let m = 0; m < 60; m += 15) {
      const value = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      const h12 = h % 12 || 12;
      const label = `${h12}:${String(m).padStart(2, '0')}${h < 12 ? 'a' : 'p'}`;
      out.push({ value, label });
    }
  }
  return out;
})();

// Build the full options list for a given value — splices in off-grid times.
function buildTimeOpts(value) {
  if (value && !TIME_OPTIONS.some(o => o.value === value)) {
    const [h, m] = value.split(':').map(Number);
    const h12 = h % 12 || 12;
    const label = `${h12}:${String(m).padStart(2, '0')}${h < 12 ? 'a' : 'p'}`;
    return [...TIME_OPTIONS, { value, label }].sort((a, b) => a.value.localeCompare(b.value));
  }
  return TIME_OPTIONS;
}

// Custom time picker. Opens a scrollable list positioned so the current value
// is at the TOP of the visible area — scroll down for later times, scroll up
// for earlier times. Falls back to "— time —" placeholder when empty.
function TimeDropdown({ value, onChange, placeholder }) {
  const [open, setOpen] = scheduleUseState(false);
  const containerRef = scheduleUseRef(null);
  const listRef = scheduleUseRef(null);
  const ITEM_H = 34;
  const VISIBLE = 7;

  const opts = buildTimeOpts(value);
  const displayLabel = value
    ? (opts.find(o => o.value === value)?.label || value)
    : (placeholder || '— time —');

  // Close on outside click
  scheduleUseEffect(() => {
    if (!open) return;
    const handler = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  // Escape closes the list only: captured and stopped, or the dialog's own Escape closes the editor too
  scheduleUseEffect(() => {
    if (!open) return;
    const handler = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); } };
    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
  }, [open]);

  // Scroll so the current time is the first visible item
  scheduleUseEffect(() => {
    if (!open || !listRef.current) return;
    const i = value ? opts.findIndex(o => o.value === value) : 0;
    listRef.current.scrollTop = Math.max(0, i) * ITEM_H;
  }, [open]);

  return (
    <div ref={containerRef} className="time-dropdown-wrap">
      <div
        className={`ep-select time-dropdown-trigger${open ? ' open' : ''}${!value ? ' placeholder' : ''}`}
        role="button" tabIndex={0} aria-haspopup="listbox" aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen(o => !o); } }}
      >
        {displayLabel}
      </div>
      <HubCollapse open={open} float>
        <div
          ref={listRef}
          className="time-dropdown-list"
          role="listbox"
          style={{ height: `${ITEM_H * VISIBLE}px` }}
        >
          {opts.map(o => (
            <div
              key={o.value}
              className={`time-dropdown-item${o.value === value ? ' active' : ''}`}
              style={{ height: `${ITEM_H}px`, lineHeight: `${ITEM_H}px` }}
              role="option" aria-selected={o.value === value} tabIndex={-1}
              onMouseDown={(e) => { e.preventDefault(); onChange(o.value); setOpen(false); }}
              onKeyDown={(e) => { if (e.key === "Enter") { onChange(o.value); setOpen(false); } }}
            >
              {o.label}
            </div>
          ))}
        </div>
      </HubCollapse>
    </div>
  );
}

/* ---- saves on Home ----
   A press is drawn at once in every panel that shows it: draw = { days, tasks, counts, completed }, each a function from
   the list the Hub last sent to the list as it is now. It goes once the read made after the save is on screen. */
let homeOps = [], homeTurn = 0;
const homeSubs = new Set(), homeFrom = {}, homeMade = {};
const homeTell = () => { homeTurn++; homeSubs.forEach((f) => { f(homeTurn); }); };
const homeReal = (id) => homeMade[id] ?? id;      // an event added here is "new-..." until Google has numbered it
function homeSave({ draw, onRefresh, done, apply, undo, ...send }) {
  const o = { draw };
  const out = () => { homeOps = homeOps.filter((x) => x !== o); };
  const again = () => { if (homeOps.every((x) => x.over)) onRefresh?.(); };    // one read when the last of them has landed
  hubSave({ ...send,
    apply: () => { out(); o.over = false; o.seen = {}; homeOps.push(o); apply?.(); homeTell(); },
    // refused or not confirmed: show what is there. After undo, not in it: one refusal undoes the item's later presses too.
    undo: () => { out(); undo?.(); homeTell(); queueMicrotask(again); },
    unclear: () => { o.over = true; homeTell(); again(); },
    done: (d) => { o.over = true; done?.(d); homeTell(); again(); } });
}
// one of those lists as it is drawn; the same array as given when no press is waiting
function useHomeList(list, from) {
  const [turn, setTurn] = scheduleUseState(homeTurn);
  homeFrom[list] = from;
  scheduleUseEffect(() => { homeSubs.add(setTurn); setTurn(homeTurn); return () => homeSubs.delete(setTurn); }, []);
  scheduleUseEffect(() => { homeOps = homeOps.filter((o) => { const k = Object.keys(o.seen); return !o.over || !k.length || k.some((n) => o.seen[n] === homeFrom[n]); }); }, [from]);
  return React.useMemo(() => (from ? homeOps.reduce((now, o) => {
    if (o.over) { o.seen[list] ||= from; if (o.seen[list] !== from) return now; }
    return o.draw[list] ? o.draw[list](now) : now;
  }, from) : from), [from, turn]);
}
// the waiting presses laid over some other rows of tasks, as long as the page still stands on the answer that holds these days
const homeOver = (tasks, days) => homeOps.reduce((now, o) => (o.draw.tasks && (!o.over || !o.seen.days || o.seen.days === days) ? o.draw.tasks(now) : now), tasks);
// a task beside the ones of its own section and group, so a group stays in one piece
function homePut(tasks, t) {
  const at = tasks.findLastIndex((x) => x.section === t.section && (x.group_label || "") === (t.group_label || ""));
  return at < 0 && !t.group_label ? [t, ...tasks] : tasks.toSpliced(at < 0 ? tasks.length : at + 1, 0, t);
}
// tick or untick a task, from the planner, the week or the hero. task is its row where the caller has it.
function homeTick(id, isDone, { task, name, ...more }) {
  const t = task || (homeFrom.tasks || []).find((x) => x.id === id);
  const to = (rows) => { const rest = rows.filter((x) => x.id !== id); return t ? homePut(rest, { ...t, done: isDone }) : rest; };
  const off = (rows) => rows.filter((x) => x.id !== id);
  const count = (c) => (t ? [t.section, ...(t.group_label ? [`${t.section}::${t.group_label}`] : [])].reduce((n, k) => ({ ...n, [k]: Math.max(0, (n[k] || 0) + (isDone ? 1 : -1)) }), c) : c);
  homeSave({
    item: `task:${id}`, label: `${isDone ? "Finish" : "Reopen"} ${name || t?.name || "a task"}`, url: `/api/tasks/${isDone ? "complete" : "reopen"}`, body: { id }, again: true, ...more,
    draw: { tasks: isDone ? off : to, completed: isDone ? to : off, counts: count,
      days: (days) => days.map((d) => (d.events.some((e) => e.taskId === id) ? { ...d, events: d.events.map((e) => (e.taskId === id ? { ...e, done: isDone } : e)) } : d)) },
  });
}
// an event on the days it covers, in the order home_data.py sorts them. ponytail: one after midnight is drawn on its own date
// until the Hub says which night it belongs to.
function homeEvent(days, id, e) {
  const { addDays } = window.BriefingLogic, same = (x) => x.id && homeReal(x.id) === homeReal(id);
  const first = e?.startDt.slice(0, 10), last = e?.allDay ? addDays(e.endDt.slice(0, 10), -1) : first;
  const rank = (x) => (x.allDay || x.time === "all day" ? -1 : dayEvMin(x)?.start ?? 0);
  return days.map((d) => {
    const on = e && d.isoDate >= first && d.isoDate <= last;
    if (!on && !d.events.some(same)) return d;
    const rest = d.events.filter((x) => !same(x));
    return { ...d, events: on ? [...rest, { ...e, rolled: false, cont: d.isoDate !== first }].sort((a, b) => rank(a) - rank(b)) : rest };
  });
}

function Schedule({ schedule: sent, selectedIso, onSelectDay, onRefresh, view }) {
  const schedule = useHomeList("days", sent);
  // Ticking writes through to the task store, which also updates the planner and the linked calendar event or wiki node.
  const toggle = (e, done) => homeTick(e.taskId, !done, { name: e.name, onRefresh });

  const [modal, setModal] = scheduleUseState(null);

  const openModal = (event, date) => {
    if (event) {
      setModal({ mode: 'edit', event });
    } else {
      setModal({ mode: 'create', date: date || new Date().toISOString().slice(0, 10) });
    }
  };
  const closeModal = () => setModal(null);

  // The backend sends a -7..+7 window for the today zone. On home the today zone
  // owns today's calendar, so this panel runs FORWARD-only (tomorrow → +7) and the
  // panel's day blocks never include today. Without view="forward" it keeps the
  // original yesterday → +6 band (standalone-safe default).
  const forward = view === "forward";
  const todayIdx = schedule.findIndex((d) => d.isToday);
  const band = todayIdx >= 0
    ? (forward
        ? schedule.slice(todayIdx + 1, todayIdx + 8)
        : schedule.slice(Math.max(0, todayIdx - 1), todayIdx + 7))
    : schedule.slice(forward ? 1 : 0, 8);
  const metaLabel = forward ? "next 7 days" : "8 days";

  return (
    <>
      <div className={forward ? "panel fixed" : "panel flex"}>
        {forward ? (
          // Home view: the today zone above already owns today's calendar, so this
          // forward panel is just tomorrow → +7 flowing under it as one continuous
          // schedule column. It renders NO "schedule" panel-head — a header wedged
          // between today and the following days reads as a disconnect. No standalone
          // add affordance either — creating an event happens via the per-day "add
          // event" ghost row below.
          null
        ) : (
          <div className="panel-head">
            <div className="panel-head-l">
              <h2 className="panel-title">schedule</h2>
              <span className="panel-meta">{metaLabel}</span>
            </div>
            <button type="button" className="add-btn" onClick={() => openModal(null, null)} title="new event">+</button>
          </div>
        )}
        <div className={forward ? "panel-body" : "panel-body scroll"}>
          {band.map((d, di) => (
            <DayBlock key={d.isoDate || di} day={d} dayIdx={di} toggle={toggle} openModal={openModal} selectedIso={selectedIso} onSelectDay={onSelectDay} />
          ))}
        </div>
      </div>

      {modal && (
        <EventModal modalState={modal} onClose={closeModal} onRefresh={onRefresh} />
      )}
    </>
  );
}

function DayBlock({ day, toggle, openModal, selectedIso, onSelectDay }) {
  // Yesterday is the one past day: it renders as a collapsed strip (header only)
  // and expands on click. Today stays the first full block.
  const isPast = day.label === "yesterday";
  const [expanded, setExpanded] = scheduleUseState(false);
  const collapsed = isPast && !expanded;
  const n = day.events.length;
  const isSelected = !!onSelectDay && day.isoDate === selectedIso;

  const dayClass = `day${day.isToday ? " is-today" : ""}${isPast ? " is-past" : ""}${isSelected ? " is-selected" : ""}`;
  const labelClass =
    isPast ? "past" :
    day.label === "today" ? "today" :
    day.label === "tomorrow" ? "tomorrow" : "future";
  // Clicking a day-head focuses the daily briefing on that day; a past day also
  // toggles its inline expansion.
  const headClickable = !!onSelectDay || isPast;
  const onHeadClick = () => {
    if (onSelectDay) onSelectDay(day.isoDate);
    if (isPast) setExpanded(e => !e);
  };
  return (
    <div className={dayClass}>
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-expanded is only set when isPast, and headClickable is `!!onSelectDay || isPast` — so isPast true implies headClickable true implies role="button". Two ternaries biome can't correlate, but the condition below is a strict subset. */}
      <div
        className={`day-head${isPast ? " day-head-toggle" : ""}${headClickable ? " day-head-clickable" : ""}`}
        onClick={headClickable ? onHeadClick : undefined}
        role={headClickable ? "button" : undefined}
        tabIndex={headClickable ? 0 : undefined}
        aria-expanded={isPast ? expanded : undefined}
        onKeyDown={headClickable ? (e) => {
          if (e.key === "Enter") onHeadClick();
          else if (e.key === " ") { e.preventDefault(); onHeadClick(); }
        } : undefined}
        title={onSelectDay ? "show this day in the briefing" : undefined}
      >
        <span className={`day-label ${labelClass}`}>
          {isPast && <span className="day-caret">{expanded ? "▾" : "▸"}</span>}
          {day.label}
        </span>
        <span className="day-date">
          {collapsed ? (n ? `${n} event${n === 1 ? "" : "s"}` : "no events") : day.date}
        </span>
      </div>
      <HubCollapse open={!collapsed}>
      {day.events.map((e, ei) => {
        const done = !!e.done;
        return (
          <EventRow
            key={ei}
            event={e}
            done={done}
            completable={!!e.taskId}
            onToggle={() => toggle(e, done)}
            onEdit={() => e.sub === 'cal' && openModal(e)}
          />
        );
      })}
      <button
        type="button"
        className="event-row-ghost"
        onClick={() => openModal(null, day.isoDate)}
      >
        <span className="ghost-time">—</span>
        <span className="ghost-pip"></span>
        <span className="ghost-label">add event</span>
      </button>
      </HubCollapse>
    </div>
  );
}

// Text on a box in the event's Google colour: black wherever black holds 3.5:1,
// white only on the dark ones (Blueberry, Grape, Graphite). 2026-10-20: white on
// Banana, Sage, Flamingo, Peacock, Tangerine, Lavender fell under 4.5:1 and he asked
// for black; then he picked black on Tomato too (3.8:1) so every box matches.
// WCAG relative luminance of a #rrggbb colour, null when it is not one
function hexLuminance(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return null;
  return [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    .reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
}
function eventInk(hex) {
  const L = hexLuminance(hex);
  if (L == null) return '#fff';
  return (L + 0.05) / 0.05 >= 3.5 ? '#000' : '#fff';
}

function EventRow({ event, done, completable, onToggle, onEdit }) {
  const tint = event.color ? ' tinted' : '';
  const tintStyle = event.color ? { '--ev-c': event.color, '--ev-ink': eventInk(event.color) } : {};
  if (event.task) {
    // Every Tomato event is completable — all-day and timed alike get a taskId
    // from sync_event, so the pip is interactive in both cases (a timed task
    // sits in its own time slot). The static-pip branch below is defensive only,
    // for the rare task event that somehow lacks a linked row.
    return (
      <div
        className={`event-row task cal-editable${done ? ' done' : ''}${tint}`}
        style={{ cursor: 'pointer', ...tintStyle }}
        onClick={onEdit}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter") onEdit();
          else if (e.key === " ") { e.preventDefault(); onEdit(); }
        }}
      >
        <span className="event-time">{event.time}</span>
        {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: role and aria-checked below both key off the same `completable` condition, so aria-checked is only set when role="checkbox" — biome can't correlate the two ternaries even though the conditions match. */}
        <span
          className={`event-pip${completable ? '' : ' event-pip-static'}`}
          title={completable ? (done ? 'mark undone' : 'mark done') : 'scheduled task'}
          onClick={completable ? (ev) => { ev.stopPropagation(); onToggle(); } : undefined}
          role={completable ? "checkbox" : undefined}
          aria-checked={completable ? done : undefined}
          tabIndex={completable ? 0 : undefined}
          onKeyDown={completable ? (ev) => {
            if (ev.key === "Enter") { ev.stopPropagation(); onToggle(); }
            else if (ev.key === " ") { ev.preventDefault(); ev.stopPropagation(); onToggle(); }
          } : undefined}
        ></span>
        <span className="event-name">{event.name}{event.rolled && <sup className="event-rolled" title="after midnight — counts to this night">+1</sup>}</span>
        <span className="task-flag">task</span>
      </div>
    );
  }
  const isEditable = event.sub === 'cal';
  // "cal" is just "this is a calendar event, not a task" — wasted space, so drop
  // it. Any other sub (e.g. "trip") still renders under the name.
  const sub = event.sub && event.sub !== 'cal' ? event.sub : '';
  // Show the end time only when it's real and different from the start. It stacks
  // under the start time as a transit-style timeline: a dot at each time joined
  // by a vertical line, like a train route to the next station.
  const hasEnd = event.timeEnd && event.timeEnd !== event.time;
  return (
    <div
      className={`event-row${hasEnd ? ' has-end' : ''}${isEditable ? ' cal-editable' : ''}${tint}`}
      onClick={isEditable ? onEdit : undefined}
      style={{ cursor: isEditable ? 'pointer' : 'default', ...tintStyle }}
      role={isEditable ? "button" : undefined}
      tabIndex={isEditable ? 0 : undefined}
      onKeyDown={isEditable ? (e) => {
        if (e.key === "Enter") onEdit();
        else if (e.key === " ") { e.preventDefault(); onEdit(); }
      } : undefined}
    >
      <span className="event-time">{event.time}</span>
      {hasEnd
        ? <span className="event-pipline">
            <span className="event-pip"></span>
            <span className="event-line"></span>
            <span className="event-pip event-pip-end"></span>
          </span>
        : <span className="event-pip"></span>}
      <span className="event-name-cell">
        <div className="event-name">{event.name}{event.rolled && <sup className="event-rolled" title="after midnight — counts to this night">+1</sup>}</div>
        {sub && <div className="event-sub">{sub}</div>}
      </span>
      {hasEnd && <span className="event-time event-time-end">{event.timeEnd}</span>}
    </div>
  );
}

function EventModal({ modalState, onClose, onRefresh }) {
  const isEdit = modalState.mode === 'edit';
  const ev = modalState.event || {};

  const parseDate = (dtStr) => dtStr ? dtStr.slice(0, 10) : '';
  const parseTime = (dtStr) => {
    if (!dtStr || dtStr.length < 16) return '';
    return dtStr.slice(11, 16);
  };
  const addOneHour = (t) => {
    if (!t) return '';
    try {
      const [h, m] = t.split(':').map(Number);
      return `${String((h + 1) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    } catch { return ''; }
  };
  const { addDays, dayOffset, localDayString } = window.BriefingLogic;

  const initStartDate = isEdit ? (parseDate(ev.startDt) || ev.date || '') : (modalState.date || localDayString(new Date()));
  const initStartTime = isEdit ? parseTime(ev.startDt) : '';
  // Google's all-day end is the day after the last one; the field holds the last day
  const evEndDate     = parseDate(ev.endDt) && ev.allDay ? addDays(parseDate(ev.endDt), -1) : parseDate(ev.endDt);
  const initEndDate   = isEdit ? (evEndDate || ev.date || '') : initStartDate;
  const initEndTime   = isEdit ? parseTime(ev.endDt) : '';

  const [title, setTitle]             = scheduleUseState(isEdit ? (ev.name || '') : '');
  const [allDay, setAllDay]           = scheduleUseState(isEdit ? (ev.allDay || false) : false);
  const [startDate, setStartDate]     = scheduleUseState(initStartDate);
  const [startTime, setStartTime]     = scheduleUseState(initStartTime);
  const [endDate, setEndDate]         = scheduleUseState(initEndDate);
  const [endTime, setEndTime]         = scheduleUseState(initEndTime);
  const [description, setDescription] = scheduleUseState(isEdit ? (ev.description || '') : '');
  const [calendarId, setCalendarId]   = scheduleUseState(isEdit ? (ev.calendarId || 'primary') : 'primary');
  const [calendars, setCalendars]     = scheduleUseState([]);

  // ── date/time helpers: auto-fill so the end never lags the start ──
  // setting the start date pulls a stale/empty end forward to match, keeping the
  // days between them (an event past midnight still ends the day after)
  const applyStartDate = (d) => {
    setStartDate(d);
    if (!endDate) setEndDate(d);
    else if (d && endDate < d) setEndDate(addDays(d, startDate ? Math.max(0, dayOffset(startDate, endDate)) : 0));
  };
  // setting the start time seeds an empty end time with start + 1h (from 11p on
  // that is the next day), and on the same day pulls a now-too-early end up to at least the start ("HH:MM" 24h
  // strings sort lexicographically, so a string compare is the time compare)
  const applyStartTime = (t) => {
    setStartTime(t);
    const sameDay = !endDate || endDate === startDate;
    if (!endTime) {
      const end = addOneHour(t);
      setEndTime(end);
      if (sameDay && startDate && end < t) setEndDate(addDays(startDate, 1));
    } else if (sameDay && t && endTime < t) setEndTime(t);
  };

  scheduleUseEffect(() => {
    fetch('/api/calendar/calendars')
      .then(r => r.json())
      .then(data => { if (Array.isArray(data)) setCalendars(data); })
      .catch(() => {});
  }, []);

  const dref = useDialogA11y(close);
  // the panel and scrim fade back out the way they came in before the parent unmounts them
  function close() { hubCloseMirror(dref.current && dref.current.parentElement).then((ok) => ok && onClose()); }

  // editing patches the event, so the other form's fields are cleared: Google refuses
  // a start or end that holds both a date and a time
  const buildEventBody = () => {
    const off = isEdit ? null : undefined;
    if (allDay) {
      return {
        summary: title.trim(),
        start: { date: startDate, dateTime: off, timeZone: off },
        end: { date: addDays(endDate || startDate, 1), dateTime: off, timeZone: off },
        description,
      };
    }
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return {
      summary: title.trim(),
      start: { date: off, dateTime: `${startDate}T${startTime || '09:00'}:00`, timeZone: tz },
      end:   { date: off, dateTime: `${endDate || startDate}T${endTime || addOneHour(startTime) || '10:00'}:00`, timeZone: tz },
      description,
    };
  };

  // the event is drawn and the dialog leaves at once; Google answers behind
  const clock = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')}${h < 12 ? 'a' : 'p'}`; };
  const handleSave = () => {
    const name = title.trim();
    if (!name) return;
    const body = buildEventBody(), tmp = isEdit ? null : hubSave.newId(), id = isEdit ? ev.id : tmp;
    const startDt = body.start.date || body.start.dateTime, endDt = body.end.date || body.end.dateTime;
    const said = { name, description, calendarId };
    const sameTime = isEdit && allDay === !!ev.allDay && startDt.slice(0, 16) === (ev.startDt || '').slice(0, 16) && endDt.slice(0, 16) === (ev.endDt || '').slice(0, 16);
    const now = { sub: 'cal', task: false, taskId: null, done: false, color: '', location: '', link: '', ...ev, ...said, id, allDay, startDt, endDt,
      time: allDay ? 'all day' : clock(startDt.slice(11, 16)), timeEnd: allDay ? '' : clock(endDt.slice(11, 16)) };
    homeSave({
      item: `calendar:${id}`, label: `${isEdit ? 'Edit' : 'Add'} ${name}`, leaves: true, onRefresh,
      ...(isEdit
        ? { url: `/api/calendar/events/${ev.id}`, method: 'PUT', body: { calendar_id: calendarId, from_calendar_id: ev.calendarId, event: body } }
        : { url: '/api/calendar/events', body: { calendar_id: calendarId, event: body }, makes: tmp, done: (d) => { homeMade[tmp] = d.id; } }),
      draw: { days: (days) => (sameTime
        ? days.map((d) => ({ ...d, events: d.events.map((x) => (x.id && homeReal(x.id) === homeReal(id) ? { ...x, ...said } : x)) }))
        : homeEvent(days, id, now)) },
    });
    close();
  };

  const handleDelete = () => {
    homeSave({
      item: `calendar:${ev.id}`, label: `Delete ${ev.name}`, leaves: true, onRefresh, method: 'DELETE',
      url: `/api/calendar/events/${ev.id}?calendar_id=${encodeURIComponent(ev.calendarId || 'primary')}`,
      draw: { days: (days) => homeEvent(days, ev.id, null) },
    });
    close();
  };

  const calName = calendars.find(c => c.id === calendarId)?.summary || '';

  // on <body>: a parent's CSS must not move it (hero.css's .hx > * beat position: fixed, 2026-12-22)
  return ReactDOM.createPortal(
    <div className="hub-modal-scrim event-scrim" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="event-panel" ref={dref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={isEdit ? 'edit event' : 'new event'}>
        <div className="ep-head">
          <span className="ep-title">{isEdit ? 'edit event' : 'new event'}</span>
          {isEdit && calName && <span className="ep-cal-name">{calName}</span>}
        </div>
        <div className="ep-body">
          <div className="ep-field">
            <label className="ep-label" htmlFor="ep-title-input">title</label>
            {/* no autoFocus here — it's the first focusable control in the dialog,
                so useDialogA11y's own mount effect (dref, above) already focuses it */}
            <input
              id="ep-title-input"
              className="ep-input"
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="event title"
            />
          </div>

          <div
            className="ep-allday-row"
            role="checkbox"
            aria-checked={allDay}
            tabIndex={0}
            onClick={() => setAllDay(a => !a)}
            onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setAllDay(a => !a); } }}
          >
            <div className={`ep-toggle${allDay ? ' on' : ''}`}></div>
            <span className="ep-allday-label">all day</span>
          </div>

          <div className="ep-field">
            {/* not a control label — "date & time" groups four separate inputs below,
                so it's a section heading, not associable with one field */}
            <span className="ep-label">date &amp; time</span>
            <div className="ep-sublabel">start</div>
            <div className="ep-row-2">
              <input className="ep-input ep-dt" type="date" value={startDate} onChange={e => applyStartDate(e.target.value)} />
              {!allDay
                ? <TimeDropdown value={startTime} onChange={applyStartTime} />
                : <div />}
            </div>
            <div className="ep-dt-sep" />
            <div className="ep-sublabel">end</div>
            <div className="ep-row-2">
              <input className="ep-input ep-dt" type="date" value={endDate} min={startDate || undefined} onChange={e => setEndDate(e.target.value)} />
              {!allDay
                ? <TimeDropdown value={endTime} onChange={setEndTime} />
                : <div />}
            </div>
          </div>

          <div className="ep-divider" />

          <div className="ep-field">
            <label className="ep-label" htmlFor="ep-description-input">description</label>
            <textarea id="ep-description-input" className="ep-textarea" value={description} onChange={e => setDescription(e.target.value)} placeholder="optional notes" />
          </div>

          <div className="ep-field">
            <label className="ep-label" htmlFor="ep-calendar-select">calendar</label>
            <select id="ep-calendar-select" className="ep-select" value={calendarId} onChange={e => setCalendarId(e.target.value)}>
              {calendars.length === 0
                ? <option value="primary">primary</option>
                : calendars.map(c => <option key={c.id} value={c.id}>{c.summary}</option>)}
            </select>
          </div>
        </div>

        <div className="ep-foot">
          <div>
            {isEdit && (
              <button type="button" className="ep-btn-delete" onClick={handleDelete}>delete</button>
            )}
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button type="button" className="ep-btn-cancel" onClick={close}>cancel</button>
            <button type="button"
              className="ep-btn-save"
              onClick={handleSave}
              disabled={!title.trim()}
            >save</button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

Object.assign(window, { Schedule, EventModal, homeSave, useHomeList, homeOver, homeTick, homePut, eventInk, hexLuminance });
