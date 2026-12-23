/* calendar.jsx: /calendar/ shell. Left rail (Create, mini month, calendar list), the pane's top bar,
   and the active view chosen by name at render time. Views (WeekView, MonthView, ScheduleView) live in
   later files and are read from window.CalUI when drawn, never destructured at load. */
window.CalUI = window.CalUI || {};

(() => {
const { useState, useEffect } = React;
const U = window.CalUI;

const LABELS = { day: "Day", week: "Week", month: "Month", schedule: "Schedule" };
const DOW = ["S", "M", "T", "W", "T", "F", "S"];
const monthName = (s) => U.fmtDay(s, { month: "long", year: "numeric" });

function MiniMonth({ cal }) {
  const { ny } = U;
  const [shown, setShown] = useState(`${cal.anchor.slice(0, 7)}-01`);
  useEffect(() => { setShown(`${cal.anchor.slice(0, 7)}-01`); }, [cal.anchor.slice(0, 7)]);
  const grid = ny.monthGrid(+shown.slice(0, 4), +shown.slice(5, 7)), today = ny.today();
  const { start, end } = cal.range;
  return (
    <div className="cal-mini" role="group" aria-label="Mini month">
      <div className="cal-mini-head">
        <strong>{monthName(shown)}</strong>
        <button type="button" className="hub-btn cal-ico" aria-label="Previous month" onClick={() => setShown(ny.addMonths(shown, -1))}>&#8249;</button>
        <button type="button" className="hub-btn cal-ico" aria-label="Next month" onClick={() => setShown(ny.addMonths(shown, 1))}>&#8250;</button>
      </div>
      <div className="cal-mini-grid">
        {DOW.map((d, i) => <span key={i} className="cal-mini-dow">{d}</span>)}
        {grid.flat().map((d) => (
          <button key={d} type="button"
            className={"hub-btn cal-mini-day" + (d.slice(0, 7) !== shown.slice(0, 7) ? " out" : "") + (d === today ? " today" : "") +
              (d >= start && d <= end ? " in-range" : "")}
            aria-label={d} aria-current={d === today ? "date" : undefined} onClick={() => cal.setAnchor(d)}>
            {+d.slice(8)}
          </button>
        ))}
      </div>
    </div>
  );
}

function CalList({ cal, light }) {
  const list = (cal.meta?.calendars) || [];
  return (
    <div className="cal-list" role="group" aria-label="My calendars">
      <h2 className="cal-h">My calendars</h2>
      {!cal.meta && !cal.error && <p className="cal-quiet">Loading calendars</p>}
      {list.map((c) => (
        <label key={c.id} className="cal-list-row" style={{ "--c": U.appleHex(c.color, light) }}>
          <input type="checkbox" checked={!cal.hidden.has(c.id)} onChange={() => cal.toggleCal(c.id)} />
          <span>{c.name}</span>
        </label>
      ))}
    </div>
  );
}

function TopBar({ cal, drawer, setDrawer }) {
  return (
    <header className="cal-top">
      {cal.phone && <button type="button" className="hub-btn cal-ico cal-menu" aria-label="Calendars and mini month" aria-expanded={drawer}
        aria-controls="cal-rail" onClick={() => setDrawer(!drawer)}>&#9776;</button>}
      <button type="button" className="hub-btn" onClick={cal.today}>Today</button>
      <div className="cal-nav">
        <button type="button" className="hub-btn cal-ico" aria-label="Previous" onClick={() => cal.step(-1)}>&#8249;</button>
        <button type="button" className="hub-btn cal-ico" aria-label="Next" onClick={() => cal.step(1)}>&#8250;</button>
      </div>
      <h1 className="cal-range">{U.rangeLabel(cal.view, cal.anchor, cal.weekFrom)}</h1>
      {cal.view === "week" && (
        <div className="cal-seg" role="group" aria-label="Week starts">
          {[["sunday", "Sun - Sat"], ["today", "From today"]].map(([w, t]) => (
            <button key={w} type="button" className="hub-btn" aria-pressed={cal.weekFrom === w} onClick={() => cal.setWeekFrom(w)}>{t}</button>
          ))}
        </div>
      )}
      <div className="cal-seg" role="group" aria-label="View">
        {cal.views.map((v) => (
          <button key={v} type="button" className="hub-btn" aria-pressed={cal.view === v} onClick={() => cal.setView(v)}>{LABELS[v]}</button>
        ))}
      </div>
    </header>
  );
}

const LoadError = ({ cal }) => (
  <div className="cal-error" role="alert"><strong>{cal.drawn ? "Could not update the calendar." : "Could not load the calendar."}</strong> {cal.error}
    <button type="button" className="hub-btn" onClick={cal.refetch}>Try again</button></div>
);

function Body({ cal, light }) {
  if (cal.error && !cal.drawn) return <LoadError cal={cal} />;
  const V = { day: U.WeekView, week: U.WeekView, month: U.MonthView, schedule: U.ScheduleView }[cal.view];
  if (!V) return <p className="cal-quiet cal-placeholder">The {LABELS[cal.view].toLowerCase()} view is not available yet.</p>;
  return <V cal={cal} light={light} days={cal.view === "day" ? 1 : 7} />;
}

function App({ root }) {
  const cal = U.useCalendar(), light = U.useLight();
  useEffect(() => { root.setAttribute("data-react-mounted", "calendar"); }, []);
  const [drawer, setDrawer] = useState(false);
  const create = () => { setDrawer(false); U.openCreate?.(cal); };
  const close = () => { if (U.layers.st.main || U.layers.st.scope) U.closePopup(); else setDrawer(false); };
  U.useKeys(cal, { create, close });
  useEffect(() => { if (!cal.phone) setDrawer(false); }, [cal.phone]);
  const pick = { ...cal, setAnchor: (d) => { cal.setAnchor(d); setDrawer(false); } };
  return (
    <div className="hub-shell cal-shell shell" data-screen-label="calendar">
      <Topbar crumb="calendar" />
      <main className="cal-main">
        <aside className={`cal-rail${drawer ? " open" : ""}`} id="cal-rail">
          <button type="button" className="hub-btn cal-create" onClick={create}><span aria-hidden="true">+</span> Create</button>
          <MiniMonth cal={pick} />
          <CalList cal={cal} light={light} />
        </aside>
        <section className="cal-pane" aria-busy={cal.pending}>
          <TopBar cal={cal} drawer={drawer} setDrawer={setDrawer} />
          {window.OutOfSync && <OutOfSync />}
          {cal.error && cal.drawn && <LoadError cal={cal} />}
          <div className="cal-view"><Body cal={cal} light={light} /></div>
        </section>
      </main>
      {drawer && <div className="cal-drawer-scrim" onClick={() => setDrawer(false)} />}
      <StatusStrip />
    </div>
  );
}

U.App = App;
const root = document.getElementById("calendar-root");
if (root) ReactDOM.createRoot(root).render(<App root={root} />);
})();
