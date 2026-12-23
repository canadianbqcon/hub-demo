/* hub · trips landing body (2026-10-13): React port of trips-landing.js. Same DOM and classes
   as the plain page. One fetch (/trips/api/trips/summary), one vertical spine, one job: pick
   a trip. "next up" is picked here, not in SQL (scheduled_time holds mixed formats SQLite
   can't order chronologically). Template globals: TRIP_VIEWER (read by trips-cost.js). The
   cost stat is TripsUI.TripsCost from trips-cost.jsx. */
window.TripsUI = window.TripsUI || {};
(() => {
const { useState, useEffect, useRef } = React;
const T = window.TripTime;
const { TripsCost } = window.TripsUI;

function status(msg, meta) {
  document.getElementById("statusMsg").textContent = msg;
  if (meta !== undefined) document.getElementById("statusMeta").textContent = meta;
}

/* Today as YYYY-MM-DD in the viewer's own calendar. Trip dates are bare local dates with no
   zone, so "today" has to be local too: Date#toISOString would hand back the UTC day and roll
   over at 8pm here. */
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  return m ? `${MON[Number(m[2]) - 1]} ${Number(m[3])}` : "";
}
/* "Sep 10 - 14" when one month, "Dec 30 - Jan 2" when it straddles. */
function fmtRange(start, end) {
  if (!start) return "dates not set";
  if (!end || end === start) return fmtDay(start);
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  return `${fmtDay(start)} – ${sameMonth ? String(Number(end.slice(8, 10))) : fmtDay(end)}`;
}

/* The spine label. Returns {n, u}, a big number and its unit, so past, upcoming and
   in-progress all render through the same two slots. */
function countdown(trip, today) {
  const start = trip.start_date, end = trip.end_date || trip.start_date;
  if (!start) return { n: "—", u: "no dates", cls: "" };
  if (today >= start && today <= end) {
    const span = daysBetween(start, end) + 1;
    return { n: `day ${daysBetween(start, today) + 1}`, u: `of ${span}`, cls: "is-now" };
  }
  /* Days, always, never months: the spine exists to compare one trip's distance against
     another's at a glance. */
  const d = daysBetween(today, start);
  if (d > 0) return { n: String(d), u: d === 1 ? "day out" : "days out", cls: "" };
  const ago = daysBetween(end, today);
  if (ago < 60) return { n: String(ago), u: "days ago", cls: "is-past" };
  return { n: String(Math.round(ago / 30.44)), u: "months ago", cls: "is-past" };
}

function nextUp(trip, today) {
  const rows = (trip.scheduled || []).slice().sort(T.byDateTime);
  for (let i = 0; i < rows.length; i++) if (rows[i].scheduled_date >= today) return rows[i];
  return null;   // nothing left to come
}

function nightCount(trip) {
  if (!trip.start_date || !trip.end_date) return null;
  const n = daysBetween(trip.start_date, trip.end_date);
  return n > 0 ? n : null;
}

function Stat({ n, label }) {
  return (
    <span className={`stat${n ? "" : " is-zero"}`}>
      <span className="stat-n">{n}</span><span className="stat-l">{label}</span>
    </span>
  );
}

/* booked / not-yet / none-added are three different states, so the pip says which one
   rather than just going dark. */
function Pip({ label, one, booked, total }) {
  if (!total) return <span className="pip">no {label}</span>;
  if (booked) return <span className="pip on">{label} booked</span>;
  return <span className="pip">{total} {one} option{total === 1 ? "" : "s"}</span>;
}

function Card({ trip, today }) {
  const nights = nightCount(trip);
  // a finished trip has no "first up": the line answers nothing there
  const over = trip.end_date && trip.end_date < today;
  const next = over ? null : nextUp(trip, today);
  const nextTime = next ? T.fmtClock(T.parseClock(next.scheduled_time)) : "";
  const name = String(trip.name || "untitled").replace(/\s+trip$/i, "");
  const where = String(trip.destination || "");
  const showWhere = where && where.toLowerCase().indexOf(name.toLowerCase()) !== 0;
  return (
    <a className="node-card" href={`/trips/${trip.id}`}>
      <div className="card-name">{name}</div>
      {showWhere && <div className="card-where">{where}</div>}
      <div className="card-dates"><b>{fmtRange(trip.start_date, trip.end_date)}</b>
        {nights ? ` · ${nights}${nights === 1 ? " night" : " nights"}` : ""}</div>
      {next && <div className="card-next"><span className="card-next-l">first up</span>
        <span><b>{next.name}</b> {`· ${fmtDay(next.scheduled_date)}${nextTime ? ` ${nextTime}` : ""}`}</span></div>}
      <div className="card-stats">
        <Stat n={trip.n_scheduled} label="scheduled" />
        <Stat n={trip.n_ideas} label="ideas" />
        <Stat n={trip.n_crew} label="crew" />
        <TripsCost trip={trip} />
        <span className="card-pips">
          <Pip label="stay" one="stay" booked={trip.n_housing_booked} total={trip.n_housing} />
          <Pip label="flights" one="flight" booked={trip.n_flights_booked} total={trip.n_flights} />
        </span>
      </div>
      {trip.cal_status === "deleted" && <div className="card-warn">calendar event was deleted outside the dashboard</div>}
    </a>
  );
}

function Node({ trip, today, isNext }) {
  const c = countdown(trip, today);
  const cls = ["node", c.cls, isNext ? "is-next" : ""].filter(Boolean).join(" ");
  return (
    <article className={cls}>
      <div className="node-when"><span className="when-n">{c.n}</span><span className="when-u">{c.u}</span></div>
      <div className="node-rail" aria-hidden="true"></div>
      <Card trip={trip} today={today} />
    </article>
  );
}

const SUMMARY = "/trips/api/trips/summary";
// The Hub's own page opens from its last copy. The public site and "view as" do not: a guest's list would open as his.
const onHub = () => !!window.hubRead && !document.body.classList.contains("guest");
/* The trip list, fetched at most once per page. Cleared on failure so a retry really retries. */
function tripSummary() {
  if (!window.__hubTripSummary) {
    window.__hubTripSummary = fetch("/trips/api/trips/summary").then((r) => {
      if (!r.ok) throw new Error(`${r.status}`);
      return r.json();
    }).catch((e) => { window.__hubTripSummary = null; throw e; });
  }
  return window.__hubTripSummary;
}

/* A render error shows the same words the load fallback does. */
class Boundary extends React.Component {
  constructor(p) { super(p); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e) { console.error("trips-landing", e); }
  render() { return this.state.failed ? <div className="hub-error">page failed to load</div> : this.props.children; }
}

function Body() {
  // trips: null while loading, else the summary rows; err: the message when the load failed
  const [trips, setTrips] = useState(() => (onHub() && hubRead.last(SUMMARY)?.data) || null);
  const [err, setErr] = useState(null);
  // null until he clicks: then the default applies, past open when 3 or fewer trips are active
  const [pastOpen, setPastOpen] = useState(null);

  const boot = () => {
    tripSummary().then((rows) => { setErr(null); setTrips(rows); }).catch((e) => {
      status(`couldn't load trips — ${e.message || e}`);
      setErr(true);
    });
  };
  const stop = useRef(null);
  // on the Hub: the copy this browser kept first, then the live answer
  const load = () => {
    if (!onHub()) return boot();
    stop.current?.();
    stop.current = hubRead(SUMMARY, (rows, { kept, failed, error }) => {
      if (rows) { setErr(null); setTrips((old) => (kept && old ? old : rows)); }
      else if (failed) { status(`couldn't load trips — ${error}`); setErr(true); }
    });
  };
  useEffect(() => {
    document.getElementById("landing").setAttribute("data-react-mounted", "trips-landing");
    load();
    if (!onHub()) return undefined;
    const back = hubRead.back(load);
    addEventListener("hub-reread", load);
    return () => { back(); stop.current?.(); removeEventListener("hub-reread", load); };
  }, []);
  useEffect(() => {
    if (!trips) return;
    status(trips.length ? "loaded" : "no trips", trips.length ? `${trips.length} trip${trips.length === 1 ? "" : "s"}` : undefined);
  }, [trips]);

  if (trips && !trips.length) return <div className="spine-empty">no trips yet</div>;
  if (trips) {
    const today = todayISO();
    const upcoming = [], past = [];
    trips.forEach((t) => {
      const end = t.end_date || t.start_date;
      (end && end < today ? past : upcoming).push(t);
    });
    upcoming.sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)));
    past.sort((a, b) => String(b.start_date).localeCompare(String(a.start_date)));
    const open = pastOpen === null ? upcoming.length <= 3 : pastOpen;
    return (
      <div className="spine">
        {/* the first upcoming trip is the one the page is really about */}
        {upcoming.map((t, i) => <Node key={t.id} trip={t} today={today} isNext={i === 0} />)}
        {past.length > 0 && <>
          <button type="button" className="past-toggle" id="pastToggle" aria-expanded={open ? "true" : "false"}
            aria-controls="pastList" onClick={() => setPastOpen(!open)}>
            <span className="past-caret">{"›"}</span> past · {past.length}</button>
          <div id="pastList"><HubCollapse open={open}>{past.map((t) => <Node key={t.id} trip={t} today={today} isNext={false} />)}</HubCollapse></div>
        </>}
        {/* the phone dock has no room for these two words, so they sit under the list there (Hub only: a crew viewer has a key) */}
        {!window.TRIP_VIEWER && <div className="phone-links hub-text-act"><a className="hub-link-chip" href="/trips/crew">crew</a><a className="hub-link-chip" href="/trips/research">research</a></div>}
      </div>
    );
  }
  if (err) return (
    <div className="spine-empty">couldn't load trips
      <div><button type="button" className="spine-empty-cta" id="retry" onClick={load}>retry</button></div></div>
  );
  return <div className="spine-loading">loading trips…</div>;
}

/* Welcome page (save to home): guest on a phone browser only, until Continue is tapped. */
const SEEN = "qt.welcome.seen";
const store = {
  get() { try { return localStorage.getItem(SEEN); } catch (e) { return null; } },
  set() { try { localStorage.setItem(SEEN, "1"); } catch (e) {} },
};
function welcomeWanted() {
  try {
    const mm = (q) => !!(window.matchMedia && window.matchMedia(q).matches);
    return document.body.classList.contains("guest") && mm("(pointer: coarse)") && mm("(max-width: 600px)")
      && !mm("(display-mode: standalone)") && navigator.standalone !== true && !store.get();
  } catch (e) { return false; }
}
const SV = { fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round" };
const Glyph = ({ children, w = 20 }) => <svg className="sx-g" viewBox="0 0 24 24" width={w} height={w} aria-hidden="true">{children}</svg>;
const G = {
  more: <Glyph><circle cx="12" cy="12" r="9.2" {...SV} /><circle cx="7.8" cy="12" r="1.15" fill="currentColor" /><circle cx="12" cy="12" r="1.15" fill="currentColor" /><circle cx="16.2" cy="12" r="1.15" fill="currentColor" /></Glyph>,
  kebab: <Glyph><circle cx="12" cy="5.6" r="1.4" fill="currentColor" /><circle cx="12" cy="12" r="1.4" fill="currentColor" /><circle cx="12" cy="18.4" r="1.4" fill="currentColor" /></Glyph>,
  book: <Glyph><path d="M12 6.6C10.2 5.1 7.5 4.5 4.2 4.8v13.2c3.3-.3 6 .3 7.8 1.8 1.8-1.5 4.5-2.1 7.8-1.8V4.8c-3.3-.3-6 .3-7.8 1.8Z M12 6.6v13.2" {...SV} /></Glyph>,
  star: <Glyph><path d="m12 3.9 2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8Z" {...SV} /></Glyph>,
  share: <Glyph><path d="M8.4 9.6H7.2a1.8 1.8 0 0 0-1.8 1.8v7.2a1.8 1.8 0 0 0 1.8 1.8h9.6a1.8 1.8 0 0 0 1.8-1.8v-7.2a1.8 1.8 0 0 0-1.8-1.8h-1.2 M12 3.6v10.2 M8.7 6.9 12 3.6l3.3 3.3" {...SV} /></Glyph>,
  add: <Glyph><rect x="4.2" y="4.2" width="15.6" height="15.6" rx="4" {...SV} /><path d="M12 8.4v7.2 M8.4 12h7.2" {...SV} /></Glyph>,
  toggle: <Glyph><rect x="3" y="7.2" width="18" height="9.6" rx="4.8" {...SV} /><circle cx="16.2" cy="12" r="3" fill="currentColor" /></Glyph>,
  install: <Glyph w={18}><rect x="6.6" y="2.4" width="10.8" height="19.2" rx="2.4" {...SV} /><path d="M12 7.8v6 M9.6 11.6 12 14l2.4-2.4 M10.2 18.6h3.6" {...SV} /></Glyph>,
};
const APPLE = {
  book: [[G.more, <>Tap <b>•••</b> next to the address</>], [G.book, <>Tap <b>Add Bookmark</b>, then <b>Save</b></>]],
  home: [[G.more, <>Tap <b>•••</b>, then <b>Share</b></>], [G.add, <>Tap <b>Add to Home Screen</b></>], [G.toggle, <>Leave <b>Open as Web App</b> on, tap <b>Add</b></>]],
};
const ANDROID = {
  book: [[G.kebab, <>Tap <b>⋮</b> at the top right</>], [G.star, <>Tap the <b>star</b></>]],
  home: [[G.kebab, <>Tap <b>⋮</b> at the top right</>], [G.add, <>Tap <b>Add to home screen</b> or <b>Install app</b></>]],
};

function Steps({ rows }) {
  return (
    <ol className="sx-steps">
      {rows.map(([g, t], i) => <li key={i}><span className="sx-n">{i + 1}</span><span className="sx-key">{g}</span><span className="sx-t">{t}</span></li>)}
    </ol>
  );
}

function Welcome() {
  const [open, setOpen] = useState(welcomeWanted);
  const [tab, setTab] = useState("book");
  const android = /Android/i.test(navigator.userAgent);
  // Android home tab: Install button while a prompt event is held; menu steps once it is used, dismissed or absent
  const [, bump] = useState(0);
  useEffect(() => {
    // the head script stored the event first (its listener is older); this only redraws on a late one
    const f = () => bump((n) => n + 1);
    window.addEventListener("beforeinstallprompt", f);
    return () => window.removeEventListener("beforeinstallprompt", f);
  }, []);
  if (!open) return null;
  const install = () => {
    const ev = window.__qtInstall;
    window.__qtInstall = null;   // a prompt event fires once
    bump((n) => n + 1);
    if (!ev) return;
    ev.prompt();
    Promise.resolve(ev.userChoice).then(() => bump((n) => n + 1), () => bump((n) => n + 1));
  };
  const rows = (android ? ANDROID : APPLE)[tab];
  const showInstall = android && tab === "home" && !!window.__qtInstall;
  return (
    <div className="hub-modal-scrim sx sx-f">
      <div className="sx-full">
        <section className="hub-card sx-card sx-welcome" role="dialog" aria-label="Welcome to Rivera Trips">
          <div className="sx-hero">
            <span className="sx-app" style={{ "--sz": "72px" }}><img src="/static/assets/apple-touch-icon.png" alt="" /></span>
            <h2 className="sx-big">Rivera Trips</h2>
            <p className="sx-sub">Keep the board one tap away, so the link never gets lost in your texts.</p>
          </div>
          <div className="hub-tabs hub-tabs--segmented sx-tabs" role="tablist">
            <button type="button" className="hub-tab" role="tab" aria-selected={tab === "book"} onClick={() => setTab("book")}>Bookmark</button>
            <button type="button" className="hub-tab" role="tab" aria-selected={tab === "home"} onClick={() => setTab("home")}>Home screen app</button>
          </div>
          {showInstall
            ? <div className="sx-inst"><button type="button" className="hub-btn hub-btn--accent sx-go" onClick={install}>{G.install}<span>Install</span></button>
                <p className="sx-note">Chrome adds Rivera Trips to your home screen.</p></div>
            : <Steps rows={rows} />}
          {!android && tab === "home" && <p className="sx-note">These steps are for Safari. The new icon asks for your code once more.</p>}
          <button type="button" className="hub-btn sx-wide" onClick={() => { store.set(); setOpen(false); }}>Continue to the board</button>
        </section>
      </div>
    </div>
  );
}

// a delete made on a board lands him here, so the event it left behind is listed here too
const tripThings = (i) => i.kind === "trip" || i.kind === "activity" || i.kind === "event";

const host = document.getElementById("landing");
host.textContent = "";  // the template's static copy is only the load fallback
ReactDOM.createRoot(host).render(<Boundary><Welcome />{window.OutOfSync && <OutOfSync show={tripThings} card />}<Body /></Boundary>);
})();
