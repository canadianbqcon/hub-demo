/* Home's trip card, news card and "x ago" label. Only templates/index.html needs them.
   The top bar, the status strip and useDialogA11y live in topbar.jsx, which every
   page loads. */

/* ---------------- relAgo ----------------
   honest relative-time label off an epoch-ms timestamp (e.g. window.GENERATED_AT).
   pass the ticking `now` Date so the label updates live as time passes. */
function relAgo(thenMs, now) {
  if (!thenMs) return "—";
  const secs = Math.max(0, Math.floor((now.getTime() - thenMs) / 1000));
  if (secs < 60) return "just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

/* ---------------- TripCard ---------------- */
const tripDate = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d); };
const tripDay = (iso) => {
  const t = tripDate(iso);
  return `${t.toLocaleDateString("en-US", { weekday: "short" }).toLowerCase()} ${t.getDate()}`;
};
// one sunday-first grid per month the trip touches (nearly always one)
function tripMonths(startIso, endIso) {
  const s = tripDate(startIso), e = tripDate(endIso || startIso), out = [];
  for (let m = new Date(s.getFullYear(), s.getMonth(), 1); m <= e; m = new Date(m.getFullYear(), m.getMonth() + 1, 1)) {
    const lead = m.getDay(), n = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate(), cells = [];
    for (let i = 0; i < lead; i++) cells.push(<span key={`b${i}`} />);
    for (let d = 1; d <= n; d++) {
      const t = new Date(m.getFullYear(), m.getMonth(), d), on = t >= s && t <= e;
      const fly = on && (+t === +s || +t === +e);
      cells.push(<span key={d} className={fly ? "is-fly" : on ? "is-in" : undefined}>{d}</span>);
    }
    out.push(
      <div className="trip-cal" key={m.getMonth()}>
        <div className="trip-cal-m">{m.toLocaleDateString("en-US", { month: "long" }).toLowerCase()}</div>
        <div className="trip-cal-g">
          {"smtwtfs".split("").map((w, i) => <span key={`h${i}`} className="trip-cal-h">{w}</span>)}
          {cells}
        </div>
      </div>
    );
  }
  return out;
}

function TripCard({ trip }) {
  return (
    <div className="panel fixed">
      <div className="panel-head">
        {/* h3 — nested under the "schedule" column head, not a peer section */}
        <h3 className="panel-title">next trip</h3>
        <span className="panel-meta">→ trips</span>
      </div>
      <div className="panel-body">
        {trip ? (
          <a className="trip" href={trip.url || "/trips/"}>
            <div>
              <div className="trip-days">{trip.days}<span className="trip-days-unit">days</span></div>
            </div>
            <div>
              <div className="trip-dest">{trip.dest}</div>
              <div className="trip-window">
                {trip.window}{trip.nights ? ` · ${trip.nights} night${trip.nights === 1 ? "" : "s"}` : ""}
                {trip.with?.length ? ` · with ${trip.with.join(", ")}` : ""}
              </div>
            </div>
            <span className="trip-arrow" aria-hidden="true">→</span>
            {trip.window && trip.start ? (
              /* the trip's month(s) with its days filled, legs named beside it
                 (mark 2026-11-11 "options", Workbench pick "December calendar") */
              <div className="trip-facts">
                <div className="trip-cals">{tripMonths(trip.start, trip.end)}</div>
                <div className="trip-legs">
                  <div className={`trip-fact${trip.flight ? "" : " is-open"}`}><span className="trip-fact-k">{tripDay(trip.start)}</span>{trip.flight || "flight not booked"}</div>
                  <div className={`trip-fact${trip.stay ? "" : " is-open"}`}><span className="trip-fact-k">{trip.nights} night{trip.nights === 1 ? "" : "s"}</span>{trip.stay || "stay not booked"}</div>
                  <div className={`trip-fact${trip.ret ? "" : " is-open"}`}><span className="trip-fact-k">{tripDay(trip.end)}</span>{trip.ret || "flight home not booked"}</div>
                </div>
              </div>
            ) : null}
          </a>
        ) : null}
      </div>
    </div>
  );
}

/* ---------------- NewsCard ----------------
   Same shape as TripCard: a headline count on the left, the digest's first
   line on the right, the whole row a link to /news/. news is null until
   /api/home resolves (see App.jsx's progressive fetch), same as trip. */
function NewsCard({ news }) {
  return (
    <div className="panel fixed">
      <div className="panel-head">
        <h3 className="panel-title">news</h3>
        <a className="panel-meta" href="/news/">{news ? `${news.clusters_today} stories → news` : "→ news"}</a>
      </div>
      <div className="panel-body">
        {/* 2026-11-10 mark "looks shit": one raw digest line under a giant count. Now the
            lead story of the digest's first three sections, a headline each. */}
        {news ? (
          <a className="news-summary" href="/news/">
            {(news.digest_leads || []).length ? news.digest_leads.map((x, i) => (
              <div className="news-lead" key={i}>
                {x.section ? <span className="news-lead-k">{x.section}</span> : null}
                <span className="news-line">{x.text}</span>
              </div>
            )) : <div className="news-line">{news.digest_line || "no digest yet"}</div>}
          </a>
        ) : null}
      </div>
    </div>
  );
}

Object.assign(window, { relAgo, TripCard, NewsCard });
