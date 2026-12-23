/* App — owns the clock tick and the home panels. The top bar (surface toggle,
   theme picker, module launcher) is the shared <Topbar> from topbar.jsx. */

const { useState: appUseState, useEffect: appUseEffect, useRef: appUseRef } = React;

// Stable empty defaults so every panel renders an instant skeleton while /api/home
// is in flight — and so a referentially-new array isn't handed down on each 1s
// clock tick (which would make Tasks' sync effect re-fire).
const EMPTY_SCHEDULE = [];
const EMPTY_CARDS = [];
const EMPTY_SUBS = [];
const EMPTY_TASKS = [];
const isTask = (i) => i.kind === "task";   // the out-of-sync notice shows Home its own kind
const EMPTY_SNAPSHOTS = {};
const EMPTY_DONE = {};

// One titled home panel. A title is optional: most components draw their own head.
function Panel({ section, title, children, className = "" }) {
  return (
    <section className={`lp ${className}`} data-section={section}>
      {title ? <header className="lp-head"><h2 className="lp-title">{title}</h2></header> : null}
      {children}
    </section>
  );
}

// Phone Home is a row of swipe pages (mark 2026-11-11 050234: "like a home screen on
// iphone"); layout.css makes .lh-main the pager at <=640px. These dots show which page
// is up and jump on tap. Hidden above 640px, where .lh-main is the normal grid.
const PAGE_SEL = ".lh-main .lp";
function PageDots() {
  const [state, setState] = appUseState({ i: 0, n: 0 });
  appUseEffect(() => {
    const main = document.querySelector(".lh-main");
    if (!main) return;
    const read = () => {
      const w = main.clientWidth || 1;
      setState({ i: Math.round(main.scrollLeft / w), n: main.querySelectorAll(".lp").length });
    };
    read();
    main.addEventListener("scroll", read, { passive: true });
    window.addEventListener("resize", read);
    return () => { main.removeEventListener("scroll", read); window.removeEventListener("resize", read); };
  }, []);
  const go = (k) => {
    // pages in screen order: CSS order moves trip and news after the money pages
    const page = [...document.querySelectorAll(PAGE_SEL)].sort((a, b) => a.offsetLeft - b.offsetLeft)[k];
    if (page) page.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "start" });
  };
  return (
    <nav className="lh-dots" aria-label="home pages">
      {Array.from({ length: state.n }, (_, k) => (
        <button key={k} type="button" className={k === state.i ? "on" : ""} aria-label={`page ${k + 1}`}
          aria-current={k === state.i ? "page" : undefined} onClick={() => go(k)} />
      ))}
    </nav>
  );
}

const localDayStr = (d) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
// StatusStrip reads these off the window; set before a render so the connector dots update too.
const forStrip = (d) => { window.GENERATED_AT = d.GENERATED_AT; window.CONNECTORS = d.CONNECTORS; };
const dateCopy = (d) => { const today = localDayStr(new Date()); d.SCHEDULE.forEach((x) => { x.isToday = x.isoDate === today; }); }; // the copy may be from yesterday
// The copy this browser kept, for the very first draw: the page never draws empty and then again.
function lastHome() {
  const c = hubRead.last("/api/home");
  if (!c) return null;
  forStrip(c.data);
  dateCopy(c.data);
  return { ...c.data, KEPT: true };
}

function App() {
  const [now, setNow] = appUseState(() => new Date());
  // Set whenever /api/home fails so a dead endpoint reads as broken instead of
  // silently rendering the same empty skeleton as a genuinely-empty day.
  const [apiError, setApiError] = appUseState(false);
  // Which day the today zone is focused on (YYYY-MM-DD). Defaults to today; the
  // header's arrows and the forward Schedule both drive it. Ephemeral — resets to
  // today on reload.
  const [selectedIso, setSelectedIso] = appUseState(() => localDayStr(new Date()));

  // Progressive load. The shell document inlines null data (see _shell_data in
  // app.py), so this starts null and fetches /api/home after first paint. If a
  // build ever inlines live data again (window.SCHEDULE set), we adopt it directly
  // and skip the fetch.
  const [home, setHome] = appUseState(() =>
    window.SCHEDULE != null
      ? {
          SCHEDULE: window.SCHEDULE, TRIP: window.TRIP, NEWS: window.NEWS,
          CARDS: window.CARDS, SUBS: window.SUBS, TASKS: window.TASKS,
          TASKS_DONE: window.TASKS_DONE,
        }
      : lastHome()
  );

  // Re-fetch /api/home and re-render (used after a task completes in the today zone,
  // and as the retry action on the error banner). A non-2xx or a dropped network both
  // land in .catch — either one means the panels below may be stale/empty, not truly
  // empty, so apiError flips on and the banner (rendered in the JSX below) tells the
  // truth instead of leaving every panel's skeleton looking like a genuinely quiet day.
  const loads = appUseRef({ n: 0, at: 0, left: false, drawn: !!home }); // newest request, when live data last landed, and whether he is on another page
  const refresh = (again) => {
    if (loads.current.left) return;   // not on screen: coming back asks again
    const n = ++loads.current.n;
    hubRead("/api/home", (d, { kept, failed }) => {
      if (n !== loads.current.n) return; // a newer request is out: an older answer must not land over it
      if (failed) setHome((was) => (was && !was.KEPT ? { ...was, FAILED: true } : d && { ...d, KEPT: true, FAILED: true }));
      if (failed && (!d || loads.current.at)) { setApiError(true); return; }
      setApiError(false);
      if (kept && loads.current.drawn && !failed) return; // a last copy never replaces what is on screen
      forStrip(d);
      if (kept) dateCopy(d);
      loads.current.drawn = true;
      if (failed) return;
      setHome({ ...d, KEPT: kept });
      if (kept) return;
      loads.current.at = Date.now();
      // served from a recent copy while the server fetches a fresh one (home_data
      // _last_good): ask once more when that has landed. Once, never a loop.
      if (d.REFRESHING && again !== "last") setTimeout(() => refresh("last"), 1200);
    });
  };

  appUseEffect(() => { if (!home || home.KEPT) refresh(); }, []);

  // a tab he comes back to: the minute clock may have slept, and the data is as old as his absence
  appUseEffect(() => {
    const seen = () => {
      if (document.visibilityState !== "visible") return;
      const left = loads.current.left;
      loads.current.left = false;
      setNow(new Date());
      if (left || (loads.current.at && Date.now() - loads.current.at > 5 * 60000)) refresh();
    };
    // he goes to another page and this one stays loaded: no old balance may show when he is back
    const leave = () => {
      loads.current.left = true;
      loads.current.n++;
      setHome((h) => h && { ...hubRead.hold("/api/home", h), FAILED: false });
    };
    document.addEventListener("visibilitychange", seen);
    document.addEventListener("hub-leave", leave);
    return () => { document.removeEventListener("visibilitychange", seen); document.removeEventListener("hub-leave", leave); };
  }, []);

  // tick on each minute boundary: nothing fed by `now` shows seconds (Tasks and the
  // status bar run their own clocks), and a 1s tick re-rendered the whole hero.
  appUseEffect(() => {
    let id;
    const tick = () => { const d = new Date(); if (!document.hidden) setNow(d); id = setTimeout(tick, 60000 - d.getSeconds() * 1000 - d.getMilliseconds() + 50); };
    id = setTimeout(tick, 60000 - Date.now() % 60000 + 50);
    return () => clearTimeout(id);
  }, []);

  // NYC weather fetched once here; shared by the today zone + footer strip.
  const wx = useNycWeather();

  const h = home || {};
  const todayIso = localDayStr(now);
  // past midnight in an open tab: today moves on, and so do the data and a selection that was on today
  const shownToday = appUseRef(todayIso);
  appUseEffect(() => {
    const was = shownToday.current;
    if (was === todayIso) return;
    shownToday.current = todayIso;
    setSelectedIso((s) => (s === was ? todayIso : s));
    refresh();
  }, [todayIso]);

  // Two different things can put something other than live data on this page, and
  // they are not the same sentence to the reader.
  //
  // 1. The live read failed and the page stands on the browser's own last copy (KEPT and
  //    FAILED), because the Hub is unreachable (phone off the tailnet). hubSave keeps a tick
  //    and sends it later; a calendar change goes out once at most, so it does not wait.
  // 2. The Hub answered normally, but the machine it runs on has no route out, so
  //    only the outward-facing panels (calendar, subscriptions, card balances) are
  //    the saved copy. CACHED_AT says when they were taken; everything else on the
  //    page is live off local disk and IS still editable. See _last_good/_cached_at
  //    in home_data.py.
  const savedPage = !!(h.KEPT && h.FAILED);
  const offlineNote = savedPage
    ? `offline — this is the saved copy from ${relAgo(h.GENERATED_AT, now)}. ticks are sent when the Hub is back, calendar changes are not.`
    : h.CACHED_AT
      ? `no internet — calendar and money are from ${relAgo(h.CACHED_AT, now)}. everything else is current.`
      : null;

  // Derive the whole today zone once (pure); the hero consumes it. selectedIso drives which day the zone shows.
  const view = computeTodayView({
    now,
    schedule: h.SCHEDULE || EMPTY_SCHEDULE,
    wx,
    tasks: h.TASKS || EMPTY_TASKS,
    cards: h.CARDS || EMPTY_CARDS,
    snapshots: h.BRIEFING_SNAPSHOTS || EMPTY_SNAPSHOTS,
    selectedIso,
    todayIso,
  });

  return (
    <div className="hub-shell shell" data-screen-label="home dashboard">
      <Topbar />

      {/* Home: the today hero (the first screen) then three columns of titled panels.
          Each Panel carries data-section so the layout tests can name it. */}
      <div className="scroll-region">
        {apiError && (
          <div className="hub-error hub-error-home" role="alert">
            couldn't reach /api/home — panels below may be stale or empty, not actually clear.
            <button type="button" className="hub-btn hub-error-retry" onClick={refresh}>retry</button>
          </div>
        )}
        {!apiError && offlineNote && (
          <div className="hub-error hub-error-home" role="status">
            {offlineNote}
            <button type="button" className="hub-btn hub-error-retry" onClick={refresh}>retry</button>
          </div>
        )}
        {window.OutOfSync && <OutOfSync show={isTask} card />}
        <main className="lh-main hx-main">
          {/* the today hero (Split screen, picked on Workbench 2026-12-09): the first screen exactly */}
          <Panel section="today" className="lp-hero">
            {view.BL ? (
              <TodayHero view={view} now={now} schedule={h.SCHEDULE || EMPTY_SCHEDULE} ready={home != null && !home.KEPT} wx={wx} todayIso={todayIso}
                onSelectDay={setSelectedIso} onRefresh={refresh} />
            ) : null}
          </Panel>
          {/* the modules as inset grouped lists (picked on Workbench 2026-12-09): week | planner, trip |
              cards, subs, news. Phone and one-column widths read week, planner, money, trip, news (layout.css order). */}
          <div className="lh-three">
            <div className="lh-stack">
              <Panel section="week" title="week ahead" className="lp-week">
                <Schedule schedule={h.SCHEDULE || EMPTY_SCHEDULE} selectedIso={selectedIso} onSelectDay={setSelectedIso} onRefresh={refresh} view="forward" />
              </Panel>
            </div>
            <div className="lh-stack">
              <Panel section="planner" className="lp-planner">
                <Planner tasks={h.TASKS || EMPTY_TASKS} done={h.TASKS_DONE || EMPTY_DONE} todayIso={todayIso} showingToday={selectedIso === todayIso} onRefresh={refresh} />
              </Panel>
              <Panel section="trip" className="lp-trip"><TripCard trip={h.TRIP || null} /></Panel>
            </div>
            <div className="lh-stack">
              <Panel section="cards"><CreditCards cards={h.CARDS || EMPTY_CARDS} now={now} syncedAt={h.CARDS_SYNCED_AT} failed={h.FAILED} /></Panel>
              <Panel section="subs" className="lp-subs"><Subscriptions subs={h.SUBS || EMPTY_SUBS} failed={h.FAILED} /></Panel>
              <Panel section="news" className="lp-news"><NewsCard news={h.NEWS || null} /></Panel>
            </div>
          </div>
        </main>
        <PageDots />
      </div>

      <StatusStrip />
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
