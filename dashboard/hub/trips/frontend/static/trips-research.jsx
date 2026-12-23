/* Travel Research page body (React), on the tabbed 3-pane origin. Picked on Workbench as
   "A ribbon per month, price at the end" (set trips-research-year-view, option D).
   Left rail: saved routes. Middle: From / To / Days / Scan, the cost line, the year ribbon
   (HubCharts.MonthRibbon, static/js/charts.jsx) and the Price a day card. Right: award findings
   Claude recorded (python3 -m trips.db_research award) and the scan history.
   Endpoints: /trips/research/api/* (trips/api_research.py). The mirror never serves this page.
   The form is the source of truth: the open route is the saved route matching From, To and Days,
   so picking a route in the rail fills the form and typing a saved route's codes opens it. Until he
   picks (and again after he deletes the open route) the newest route is open and fills the form. */
(() => {
  const { useState, useEffect, useRef, useCallback } = React;
  const API = "/trips/research/api";
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const CODES = /^[A-Za-z]{3}(,[A-Za-z]{3})*$/;
  const EMPTY = { from: "", to: "", days: "14" };  // the New route form
  const PAGE = Math.random().toString(36).slice(2);  // this page's day clicks; another tab's never overtake them

  const usd = (n) => "$" + Math.round(n).toLocaleString("en-US");
  const ms = (d) => Date.parse(d + "T00:00:00Z");
  const add = (d, n) => new Date(ms(d) + n * 864e5).toISOString().slice(0, 10);
  const short = (d) => MON[+d.slice(5, 7) - 1] + " " + +d.slice(8, 10);
  const wshort = (d) => WD[new Date(ms(d)).getUTCDay()] + " " + short(d);
  const nn = (s) => s.replace(/ /g, " "); // newer ICU puts a narrow no-break space before AM/PM
  const clock = (iso) => nn(new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }));
  const when = (iso) => nn(new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }));
  const sday = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const since = (iso, ref) => (sday(iso) === sday(ref) ? clock(iso) : sday(iso)); // same day as the shown scan: the time tells them apart
  const cents = (n) => (+n).toLocaleString("en-US", { style: "currency", currency: "USD" });
  const localISO = (t) => new Date(t.getTime() - t.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const pair = (p) => String(p || "").replace("-", "–");
  const active = (s) => !!s && (s.status === "scanning" || s.status === "pricing");
  // the routes list's order (api_list_routes): latest scan's start newest first, never-scanned last, then id
  const startOf = (r) => (r.latest_scan && r.latest_scan.started_at) || "";
  const byRecent = (a, b) => (startOf(a) < startOf(b) ? 1 : startOf(a) > startOf(b) ? -1 : b.id - a.id);
  // the server cuts the ribbon steps from the days on or after this viewer's today, the same days the ribbon draws
  const scanPath = (id) => "/scans/" + id + "?today=" + localISO(new Date());

  async function api(method, path, body) {
    const opt = { method, headers: {} };
    if (body !== undefined) { opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(body); }
    const r = await fetch(API + path, opt);
    // a started scan or a made trip leaves the kept copies old
    if (method !== "GET" && path !== "/price-day") { hubRead.saving(true); hubRead.saving(false); }
    let j = null;
    try { j = await r.json(); } catch (_e) { /* keep null */ }
    if (!r.ok) {
      const e = new Error((j && (j.error || (j.errors && j.errors[0]))) || "request failed (" + r.status + ")");
      e.status = r.status;
      throw e;
    }
    return j;
  }

  // A live read that also keeps this browser's copy for the next open. The 2 s poll of a running scan reads plainly.
  let polls = false;
  const read = (path) => (polls ? api("GET", path) : new Promise((ok, no) => {
    hubRead(API + path, (d, m) => {
      if (m.kept && !m.failed) return;
      if (!m.failed) { ok(d); return; }
      const e = new Error(m.error);
      if (m.error === "not found") e.status = 404;
      no(e);
    });
  }));
  // what the last copies say about one route, in the shape a pass writes; {} when a part is missing
  function drawOf(route) {
    const last = (path) => hubRead.last(API + path)?.data, scan = (s) => s && last(scanPath(s.id));
    const detail = route && last("/routes/" + route.id), scans = detail?.scans || [], cur = scan(scans[0]) || null;
    if (!detail || scans.length && !cur) return {};
    const done = scans.filter((s) => s.status === "done");
    const meta = cur && (cur.status === "done" || cur.status === "pricing") ? scans[0] : done[0];
    const shown = meta === scans[0] ? cur : scan(meta);
    if (meta && !shown) return {};
    const pv = meta && done.find((s) => s.id < meta.id), pvScan = scan(pv);
    return { detail, cur, shown: shown || null, at: meta ? meta.started_at : "", prev: pvScan ? { scan: pvScan, at: pv.started_at } : null };
  }

  /* One cell per day from the scan's first day to the end of the 12th month. A priced day is "p"; an
     unpriced one is "ns" (no window covering it succeeded: failed, or "not run" when the scan stopped
     first), "yet" (past the last day any call searched) or "nf" (searched, nothing returned), in that
     order. An "nf" day some other pair never searched names that pair in its tip. */
  // last day any call searched: past it is the sales horizon, or windows still to run
  const searchedThrough = (scan) => Object.keys(scan.coverage || {}).reduce((a, k) => {
    const hi = scan.coverage[k] === "not run" ? "" : k.split("|")[2] || ""; return hi > a ? hi : a; }, "");

  function buildDays(scan, startedAt, tripDays) {
    const priced = {};
    scan.days.forEach((x) => { priced[x[0]] = { p: x[1], pair: x[2] }; });
    const dates = scan.days.map((x) => x[0]).sort();
    const last = searchedThrough(scan) || dates[dates.length - 1] || "";
    // the first day the scan planned (its earliest window), not "tomorrow" in the viewer's zone
    const lo = Object.keys(scan.coverage || {}).map((k) => k.split("|")[1] || "").filter(Boolean).sort()[0];
    const day1 = lo || add(localISO(new Date(startedAt)), 1);
    const today = localISO(new Date());  // an aged scan's past days are gone: no cell to pick
    const start = dates.length && dates[0] < day1 ? dates[0] : day1;
    const first = start < today ? today : start;
    const end = new Date(Date.UTC(+first.slice(0, 4), +first.slice(5, 7) - 1 + 12, 0)).toISOString().slice(0, 10);
    const cov = Object.keys(scan.coverage || {}).map((k) => k.split("|").concat(scan.coverage[k]));
    const out = [];
    for (let d = first; d <= end; d = add(d, 1)) {
      const lead = wshort(d) + " → " + short(add(d, tripDays));
      const over = cov.filter((w) => w[1] <= d && d <= w[2]);  // one window per pair that searched d
      if (priced[d]) out.push({ d, kind: "p", price: priced[d].p, pair: priced[d].pair, tip: lead + ": " + usd(priced[d].p) + " · " + pair(priced[d].pair) + " · no bags" });
      else if (over.length && over.every((w) => w[3] !== "ok")) out.push({ d, kind: "ns", tip: short(d) + ": not searched (" + (over.some((w) => w[3] === "error") ? "window failed" : "scan stopped first") + ")" });
      else if (d > last) out.push({ d, kind: "yet", tip: short(d) + ": no fares yet" });
      else {
        const miss = over.filter((w) => w[3] !== "ok").map((w) => pair(w[0]));
        out.push({ d, kind: "nf", tip: short(d) + ": no fare returned" + (miss.length ? " · " + miss.join(", ") + " not searched" : "") });
      }
    }
    return out;
  }

  const priceOf = (m) => (m && typeof m.effective === "number" ? m.effective : null);
  const gone = (m) => !!(m && m.date && m.date < localISO(new Date()));  // the month's cheapest day has passed
  const bestOf = (scan) => {
    const v = Object.keys(scan.months || {}).filter((k) => !gone(scan.months[k]))
      .map((k) => priceOf(scan.months[k])).filter((x) => x != null);
    return v.length ? Math.min.apply(null, v) : null;
  };
  const stopsText = (n, via) => (n == null ? "" : n === 0 ? "nonstop"
    : n + " stop" + (n > 1 ? "s" : "") + (via && via.length ? " via " + via.join(", ") : ""));

  // ── Price a day ─────────────────────────────────────────────────────────

  // mk (the make-trip state) lives in App: this card is keyed by route and unmounts on a switch
  function DayCard({ route, scan, pick, mk, setMk }) {
    const [res, setRes] = useState(null);
    const tok = useRef(0);
    const asked = useRef("");  // route|day last priced
    const [again, setAgain] = useState(0);  // "Search again" after a failed search: a click on the same cell changes nothing
    const info = pick ? scan.days.find((x) => x[0] === pick) : null;
    const ret = pick ? add(pick, route.trip_days) : "";
    const p = info ? info[2].split("-") : [route.origin, route.dest];
    useEffect(() => {
      const key = pick ? route.id + "|" + pick : "";
      if (key && !info && asked.current === key) return;  // a rescan dropped this day's fare: keep its answer, no group-wide search
      asked.current = key;
      setMk((m) => (m && (m.busy || m.trip) ? m : null));  // a trip made or being made stays shown: never made unseen
      if (!pick) { setRes(null); return; }
      const t = ++tok.current;
      setRes({ loading: true });
      api("POST", "/price-day", { origin: p[0], dest: p[1], depart: pick, return: ret, page: PAGE, today: localISO(new Date()) })
        .then((j) => { if (tok.current === t) setRes({ fares: j.fares || [], errors: j.errors || [], pair: [p[0], p[1]] }); })
        .catch((e) => { if (tok.current === t) setRes({ err: e.message }); });
    }, [pick, route.id, p[0], p[1], again]);  // a newer scan can move the day's cheapest pair
    const eff = (f) => (f.effective != null ? f.effective : f.price);
    const best = res && res.fares && res.fares.length ? res.fares.reduce((a, f) => (eff(f) < eff(a) ? f : a)) : null;
    const makeTrip = () => {
      const day = pick;  // the answer is kept with its day, whatever is picked meanwhile
      const rid = route.id;
      const q = (res && res.pair) || p;  // the pair the shown price came from, even after a rescan dropped the day
      setMk({ busy: true, day, rid });
      api("POST", "/routes/" + rid + "/trip", { origin: q[0], dest: q[1], depart: pick, return: ret, today: localISO(new Date()) })
        .then((j) => setMk({ trip: j.trip, day, rid }))
        .catch((e) => setMk({ err: e.message, day, rid }));
    };
    const here = !!(mk && mk.day === pick && mk.rid === route.id);  // a made trip or error belongs to its route's day
    const blocked = !!(mk && (mk.busy || (mk.trip && here)));
    const o = (best && best.outbound) || {};
    return (
      <div className="hub-t3p-card hub-plate-card">
        <div className="hub-section-head">
          <span className="hub-section-head-t">Price a day</span>
          <span className="hub-section-head-sum">free, with a carry-on both ways</span>
        </div>
        <div className="rx-day">
          {!pick ? <p className="hub-text-muted">no day picked</p> : (
            <React.Fragment>
              <div className="rx-day-h">
                <b>{wshort(pick)} {"→"} {wshort(ret)}</b>
                {info ? <span className="hub-text-muted">calendar fare {usd(info[1])} {"·"} {pair(info[2])}</span> : null}
              </div>
              {res && res.loading ? <p className="hub-text-muted">pricing</p> : null}
              {res && res.err ? <p className="rx-bad">{res.err}</p> : null}
              {res && res.fares && !best ? <p className="hub-text-muted">{(res.errors && res.errors[0]) || "no fares returned"}</p> : null}
              {res && (res.err || (res.fares && !best)) ? (
                <div className="rx-day-r"><button type="button" className="hub-btn" onClick={() => { asked.current = ""; setAgain((n) => n + 1); }}>Search again</button></div>
              ) : null}
              {best ? (
                <div className="rx-day-r">
                  <b className="rx-day-p">{usd(eff(best))}</b>
                  <span>{(best.airlines || []).join(", ")} {"·"} {stopsText(o.stops, o.via)}{o.duration_min ? " · " + Math.floor(o.duration_min / 60) + "h " + (o.duration_min % 60) + "m out" : ""}</span>
                  <span className="hub-text-muted">carry-on included {"·"} base fare {usd(best.price)}</span>
                  <button type="button" className="hub-btn hub-btn--accent" disabled={blocked} onClick={makeTrip}>Make trip from this day</button>
                </div>
              ) : null}
              {mk && mk.err && here ? <p className="rx-bad">{mk.err}</p> : null}
            </React.Fragment>
          )}
        </div>
      </div>
    );
  }

  // ── the page ────────────────────────────────────────────────────────────

  function App() {
    const { BarTrack, MonthRibbon } = window.HubCharts;
    // the first draw: the newest route as its last copies have it. form stays null, so a newer route still opens itself
    const [kept] = useState(() => { const rs = hubRead.last(API + "/routes")?.data?.routes; return rs ? { routes: rs, ...drawOf(rs[0]) } : {}; });
    const [routes, setRoutes] = useState(kept.routes || null);
    const [form, setForm] = useState(null);  // null: not picked yet, the newest route is open
    const [quote, setQuote] = useState(null); // {total, left} | {error}
    const [left, setLeft] = useState(null);
    const [plan, setPlan] = useState(null); // searches a month on the SerpApi plan, from the same account read
    const [detail, setDetail] = useState(kept.detail || null);
    const [cur, setCur] = useState(kept.cur || null);
    const [shown, setShown] = useState(kept.shown || null);
    const [shownAt, setShownAt] = useState(kept.at || "");
    const [prev, setPrev] = useState(kept.prev || null);
    const [pick, setPick] = useState(null);
    const [msg, setMsg] = useState("");
    const [starting, setStarting] = useState(false);
    const [confirmDel, setConfirmDel] = useState(false);
    const [from$, setFrom$] = useState({}); // route id -> lowest month fare, "from $X" in the rail
    const [qTick, setQTick] = useState(0);
    const [drawer, setDrawer] = useState(false);
    const [mk, setMk] = useState(null); // make trip: {busy | trip | err, day, rid}
    const fares = useRef({});

    const code = (s) => s.trim().toUpperCase();
    const sameAs = (f) => (r) => r.origin === code(f.from) && r.dest === code(f.to) && r.trip_days === +f.days.trim();  // "07" is saved as 7
    const formOf = (r) => ({ from: r.origin, to: r.dest, days: String(r.trip_days) });
    const openOf = (rs, fm) => (rs ? (fm ? rs.find(sameAs(fm)) : rs[0]) : null) || null;  // his pick, else the newest
    const route = openOf(routes, form);
    const f = form || (route ? formOf(route) : EMPTY);  // what the form shows
    const same = sameAs(f);
    const curActive = active(cur);
    const anyActive = (!!routes && routes.some((r) => active(r.latest_scan))) || curActive;

    // Every read is a pass: the routes (written before the open route's state is read, so the poll starts even
    // when that read fails; an open route missing from the list is checked first, so the rail never drops it),
    // then the open route, its current scan and the done scans the ribbon and deltas need, written together.
    // Passes are numbered as they start; a pass writes a part only when no later-started pass has written it,
    // so a slow or stale read never overwrites a newer one. A pass never changes his pick: it only fills an
    // empty form with the newest route, and deleted routes stay out of every routes write (deleted).
    const formRef = useRef(form);
    formRef.current = form;
    const openId = useRef(null), routesRef = useRef(null);
    openId.current = route ? route.id : null;
    routesRef.current = routes;
    const doneScans = useRef({}), deleted = useRef(new Set()), inFlight = useRef(0);
    const seq = useRef(0), wroteRoutes = useRef(0), wroteRoute = useRef(0), wroteErr = useRef(0);
    const [readErr, setReadErr] = useState("");  // the newest finished pass failed; a later one that lands clears it
    // one read per scan: done and failed scans never change, so their read is kept; a running scan's read
    // is shared only while in flight (the pass and the rail's "from $X" can ask at once)
    const readScan = useCallback((id) => {
      const k = id + "|" + localISO(new Date());  // the ribbon cuts move with the viewer's day
      if (!doneScans.current[k]) {
        doneScans.current[k] = read(scanPath(id)).then(
          (j) => { if (active(j)) delete doneScans.current[k]; return j; },
          (e) => { delete doneScans.current[k]; throw e; });
      }
      return doneScans.current[k];
    }, []);
    // a route deleted here or in another tab: kept out of every later routes write; if it is open, the
    // newest route left opens (a route he picked meanwhile stays)
    const dropRoute = useCallback((id) => {
      deleted.current.add(id);
      setRoutes((o) => o && o.filter((x) => x.id !== id));
      if (openId.current === id) setForm(null);
    }, []);
    // resolves to the routes this pass wrote, or null (it failed, and readErr says why, or a newer pass
    // had written already); never rejects
    const refresh = useCallback(async () => {
      const n = ++seq.current;
      inFlight.current += 1;
      let rs = null, err = "", r = null;
      try {
        const all = (await read("/routes")).routes;
        // the open route missing from the list: deleted in another tab, a reply read before it existed, or
        // older than the list's 500 newest ids. Only its own 404 drops it; a 200 keeps it as that reply says
        // (and is the pass's route read); any other answer keeps its last row, so a stale list never closes it.
        const was = openId.current;
        let keep = null, got = null;
        if (was && n > wroteRoutes.current && !deleted.current.has(was) && !all.some((x) => x.id === was)) {
          keep = (routesRef.current || []).find((x) => x.id === was) || null;
          await read("/routes/" + was).then(
            (j) => { got = j; const { scans, awards, ...row } = j; keep = { ...row, latest_scan: (scans || [])[0] || null }; },
            (e) => { if (e.status === 404) { dropRoute(was); keep = null; } });
        }
        if (n > wroteRoutes.current) {
          wroteRoutes.current = n;
          rs = all.filter((x) => !deleted.current.has(x.id));
          if (keep && !deleted.current.has(keep.id)) rs = [...rs, keep].sort(byRecent);  // the list's own order
          setRoutes(rs);  // the rail and the poll's on/off: written now, so a failed route read still polls
          if (rs.length) setForm((fm) => fm || formOf(rs[0]));  // pin the newest, so another tab's scan never moves him
          r = openOf(rs, formRef.current);
          if (r && openId.current === r.id) {  // not open yet (a route a Scan just made, the newest after a delete): its switch effect reads it
            // a check that failed (not 404) is read again here: a one-off blip shows no error (run 27 #2)
            const d = got && got.id === r.id ? got : await read("/routes/" + r.id);
            const scans = d.scans || [];
            const c = scans.length ? await readScan(scans[0].id) : null;
            const done = scans.filter((s) => s.status === "done");
            let sh = null, shMeta = null;  // the ribbon keeps the last done scan until a new one reaches pricing
            if (c && (c.status === "done" || c.status === "pricing")) { sh = c; shMeta = scans[0]; }
            else if (done.length) { shMeta = done[0]; sh = await readScan(shMeta.id); }
            const pv = shMeta ? done.find((s) => s.id < shMeta.id) : null;
            const pvScan = pv ? await readScan(pv.id) : null;
            if (openId.current === r.id && n > wroteRoute.current) {  // he moved on: the switch effect's pass reads the new one
              wroteRoute.current = n;
              setDetail(d); setCur(c); setShown(sh); setShownAt(shMeta ? shMeta.started_at : "");
              setPrev(pvScan ? { scan: pvScan, at: pv.started_at } : null);
            }
          }
        }
      } catch (e) {  // a 404 reading the open route: it was deleted meanwhile, not a read failure
        if (e.status === 404 && r) { dropRoute(r.id); rs = rs && rs.filter((x) => x.id !== r.id); } else { rs = null; err = e.message; }
      }
      inFlight.current -= 1;
      if (n > wroteErr.current) { wroteErr.current = n; setReadErr(err); }  // the newest finished pass's outcome shows
      return rs;
    }, []);

    // first load (the pass pins the newest route); a failed one leaves "loading" and the poll retries it
    useEffect(() => { refresh(); }, []);

    // polling runs only while a scan runs, so an idle tab refreshes when he comes back to it:
    // a scan another tab started or finished then shows, and polling picks it up.
    // Coming back fires visibilitychange and focus together: one pass for both.
    // ponytail: no idle timer; add one if two tabs side by side need it
    const lastBack = useRef(0);
    useEffect(() => {
      const back = () => {
        if (document.hidden || Date.now() - lastBack.current < 1000) return;
        lastBack.current = Date.now();
        refresh();
      };
      document.addEventListener("visibilitychange", back);
      window.addEventListener("focus", back);
      window.addEventListener("hub-reread", refresh);
      return () => { document.removeEventListener("visibilitychange", back); window.removeEventListener("focus", back); window.removeEventListener("hub-reread", refresh); };
    }, []);

    // "from $X" for each route whose latest scan is done; one read per scan, kept
    useEffect(() => {
      (routes || []).forEach((r) => {
        const s = r.latest_scan;
        if (!s || s.status !== "done" || fares.current[s.id] !== undefined) return;
        fares.current[s.id] = null;
        readScan(s.id).then((j) => {
          fares.current[s.id] = true;
          setFrom$((o) => ({ ...o, [r.id]: j }));  // the scan, not its best: bestOf runs at render, so a day passing drops its fare
        }).catch(() => { delete fares.current[s.id]; });
      });
    }, [routes]);

    // another route opened (a typed "14" opens the 1-day route, then the 14-day one): clear, then refresh
    // what its last copies hold shows meanwhile; the route the page opened on is drawn already
    const drawn = useRef(route ? route.id : null);
    useEffect(() => {
      const id = route ? route.id : null;
      if (drawn.current === id) return;
      drawn.current = id;
      const c = drawOf(route);
      setDetail(c.detail || null); setCur(c.cur || null); setShown(c.shown || null); setShownAt(c.at || ""); setPrev(c.prev || null);
      setPick(null); setConfirmDel(false);
      if (route) refresh();
    }, [route ? route.id : null]);

    // the cost line: what this scan would spend
    useEffect(() => {
      setQuote(null);
      if (!CODES.test(code(f.from)) || !CODES.test(code(f.to)) || !/^\d{1,2}$/.test(f.days.trim())) return undefined;
      let live = true;  // a reply for codes no longer in the form is dropped, whatever order replies land in
      const t = setTimeout(() => {
        api("GET", "/quote?origin=" + encodeURIComponent(code(f.from)) + "&dest=" + encodeURIComponent(code(f.to)) + "&days=" + f.days.trim())
          .then((q) => { if (live) { setQuote(q); setLeft(q.left); if (q.plan) setPlan(q.plan); } })  // null hides a balance that went unreadable
          .catch((e) => { if (live) setQuote({ error: e.message }); });
      }, 300);
      return () => { live = false; clearTimeout(t); };
    }, [f.from, f.to, f.days, qTick]);

    // the balance is re-read once scans end
    const wasActive = useRef(false);
    useEffect(() => {
      if (anyActive) wasActive.current = true;
      else if (wasActive.current) { wasActive.current = false; setQTick((n) => n + 1); }
    }, [anyActive]);
    // refresh every 2 s while any scan runs (the pass that sees one end draws its result), and after a
    // failed pass until one lands; a tick while a pass is out skips, so slow reads never pile up
    const polling = anyActive || !!readErr;
    polls = polling;
    useEffect(() => {
      if (!polling) return undefined;
      const t = setInterval(() => { if (!inFlight.current) refresh(); }, 2000);
      return () => clearInterval(t);
    }, [polling]);

    const scan = () => {
      setMsg(""); setStarting(true);
      api("POST", "/scans", { origin: code(f.from), dest: code(f.to), days: +f.days })
        .then(() => refresh().then((rs) => {  // a failed read after a started scan shows as a read error, never a refusal
          const r = rs && rs.find(same);
          if (!r || !active(r.latest_scan)) setQTick((n) => n + 1);  // ended before the poll saw it run: re-read the balance here
        }), (e) => { setMsg(e.message); setQTick((n) => n + 1); return refresh(); })  // a refusal read a fresh balance; a 409 means a scan runs somewhere
        .then(() => setStarting(false));
    };
    const remove = () => {
      const row = route, id = row.id;
      hubSave({
        item: "research-route:" + id, label: "Delete " + row.origin + " to " + row.dest, url: API + "/routes/" + id, method: "DELETE",
        apply() { setConfirmDel(false); dropRoute(id); },
        undo() {
          deleted.current.delete(id);
          setRoutes((o) => [...(o || []), row].sort(byRecent));
          if (!formRef.current) setForm(formOf(row));  // he picked nothing else meanwhile
        },
      }).then(refresh);  // a refusal re-reads too: it can mean a scan runs somewhere
    };

    // drawer (phone): the rail, the scrim and the top-bar toggle
    useEffect(() => {
      const rail = document.getElementById("rxRail"), scrim = document.getElementById("rxScrim");
      rail.classList.toggle("is-open", drawer);
      if (scrim) scrim.hidden = !drawer;
      const tg = document.querySelector(".hub-t3p-nav-toggle");
      if (tg) tg.setAttribute("aria-expanded", String(drawer));
      const onClick = (e) => {
        if (e.target.closest(".hub-t3p-nav-toggle")) setDrawer((o) => !o);
        else if (drawer && e.target === scrim) setDrawer(false);
      };
      const onKey = (e) => { if (drawer && e.key === "Escape") setDrawer(false); };
      document.addEventListener("click", onClick);
      document.addEventListener("keydown", onKey);
      return () => { document.removeEventListener("click", onClick); document.removeEventListener("keydown", onKey); };
    }, [drawer]);

    // ── pieces ──
    const setF = (k) => (e) => setForm({ ...f, [k]: e.target.value });
    const q = quote && !quote.error ? quote : null;
    // "up to": SerpApi repeats within 1 h are free but unflagged, so the page never claims a scan is free
    const label = !q ? "Scan" : "Scan · up to " + q.total + (q.total === 1 ? " search" : " searches");
    const costBits = [];
    if (quote && quote.error) costBits.push(<span key="e" className="rx-bad">{quote.error}</span>);
    if (left != null) costBits.push(<span key="l" className="hub-text-muted">{left}{plan ? " of " + plan : ""} left this month</span>);
    const best = shown ? bestOf(shown) : null;
    const months = {};
    if (shown) Object.keys(shown.months || {}).forEach((k) => { const m = shown.months[k]; if (m && m.date && !gone(m)) months[k] = { markDate: m.date }; });
    const pricingMonth = cur && cur.status === "pricing"
      ? Object.keys(cur.months || {}).find((k) => cur.months[k].date && priceOf(cur.months[k]) == null && !(cur.errors || []).some((e) => e.indexOf(k + " not priced") === 0))
      : null;
    const days = shown && route && shownAt ? buildDays(shown, shownAt, route.trip_days) : [];
    const searchedTo = shown ? searchedThrough(shown).slice(0, 7) : "";

    const endOf = (k) => {
      const m = shown.months && shown.months[k];
      if (!m) return <span className="hub-text-muted">{k > searchedTo ? "no fares yet" : "no fares"}</span>;
      if (!m.date) {  // no priced day: "not searched" when no window reached any of its days
        const md = days.filter((x) => x.d.slice(0, 7) === k);
        return <span className="rx-mk"><span className="hub-text-muted">{md.length && md.every((x) => x.kind === "ns") ? "not searched" : "partial"}</span></span>;
      }
      if (gone(m)) return <span className="hub-text-muted">cheapest day passed</span>;
      const eff = priceOf(m);
      if (eff == null) return <span className="hub-text-muted">{shown.status === "pricing" ? "pricing" : "not priced"}</span>;
      const pm = prev && prev.scan.months && prev.scan.months[k];
      const was = pm && !pm.partial && !m.partial ? priceOf(pm) : null;
      const diff = was != null ? Math.round(eff - was) : 0;
      const stops = m.stops == null ? "" : ", " + stopsText(m.stops);
      const air = (m.airline || "").split(",")[0].trim();
      return (
        <span className={"rx-mk" + (eff === best ? " is-best" : "")} title={diff ? (diff < 0 ? "-" : "+") + usd(Math.abs(diff)) + " since " + since(prev.at, shownAt) : undefined}>
          <b>{usd(eff)}</b>
          {diff ? <span className={"rx-d " + (diff < 0 ? "is-down" : "is-up")}>{(diff < 0 ? "-" : "+") + usd(Math.abs(diff))}</span> : null}
          {" "}{short(m.date)}{m.partial ? <em> partial</em> : null}{/* before the airline: the ellipsis may cut that, never this */}
          <span className="hub-text-muted"> {"·"} {air}{stops}</span>
        </span>
      );
    };
    const badWin = shown ? Object.keys(shown.coverage || {}).filter((k) => shown.coverage[k] === "error").length : 0;
    const awards = (detail && detail.awards) || [];
    const failedMsg = detail && !curActive && cur && cur.status === "failed" ? (cur.errors || [])[0] || "scan failed" : "";

    const rail = (
      <nav className="hub-nav-rail">
        {(routes || []).map((r) => {
          const s = r.latest_scan;
          const sub = active(s) ? "scanning" : s && s.status === "done" && from$[r.id] && bestOf(from$[r.id]) != null ? "from " + usd(bestOf(from$[r.id])) : s && s.status === "failed" ? "scan failed" : s ? "" : "not scanned";
          return (
            <button type="button" key={r.id} className={"hub-t3p-tab hub-nav-item" + (route && route.id === r.id ? " active" : "")}
              onClick={() => { setForm(formOf(r)); setDrawer(false); }}>
              <span className="hub-t3p-tab-label hub-nav-label">{r.origin} {"→"} {r.dest}</span>
              <span className="rx-rail-sub">{r.trip_days} days{sub ? " · " + sub : ""}</span>
            </button>
          );
        })}
        <button type="button" className={"hub-t3p-tab hub-nav-item" + (!route && (routes !== null || !!form) ? " active" : "")}
          onClick={() => { setForm(EMPTY); setDrawer(false); }}>
          <span className="hub-t3p-tab-label hub-nav-label">New route</span>
          <span className="rx-rail-sub">scan a city pair</span>
        </button>
      </nav>
    );

    const pane = (
      <React.Fragment>
        <div className="hub-pane-head hub-t3p-head rx-head">
          <div className="rx-title">
            <h1>{route ? route.origin + " → " + route.dest : "New route"}</h1>
            <span className="hub-text-muted">{(route ? route.trip_days : f.days.trim() || "?")}-day round trip {"·"} economy, 1 adult</span>
            {route ? (confirmDel
              ? <span className="rx-del"><button type="button" className="hub-btn hub-btn--danger" disabled={anyActive} onClick={remove}>Delete route and its scans</button><button type="button" className="hub-btn" onClick={() => { setConfirmDel(false); }}>Keep</button></span>
              : <span className="rx-del"><button type="button" className="hub-btn" disabled={anyActive} onClick={() => { setConfirmDel(true); }}>Delete route</button></span>) : null}
          </div>
          <div className="rx-form">
            <label className="hub-field"><span>From</span><input className="hub-input" value={f.from} placeholder="NYC" onChange={setF("from")} /></label>
            <label className="hub-field"><span>To</span><input className="hub-input" value={f.to} placeholder="TYO" onChange={setF("to")} /></label>
            <label className="hub-field"><span>Days</span><input className="hub-input" value={f.days} inputMode="numeric" onChange={setF("days")} /></label>
            <button type="button" className="hub-btn hub-btn--accent rx-scan" disabled={!q || starting || anyActive} onClick={scan}>{label}</button>
          </div>
          <p className="rx-cost">{costBits.map((b, i) => <React.Fragment key={i}>{i ? " · " : ""}{b}</React.Fragment>)}</p>
          {curActive ? (
            <div className="rx-prog">
              <span>{cur.status === "pricing" ? "pricing" + (pricingMonth ? " " + MON[+pricingMonth.slice(5, 7) - 1] : "") : "search " + cur.progress + " of " + cur.searches}</span>
              <BarTrack value={cur.status === "pricing" ? cur.searches : cur.progress} max={cur.searches || 1} decorative />
            </div>
          ) : null}
          {msg ? <p className="rx-bad">{msg}</p> : null}
          {readErr ? <p className="rx-bad">{readErr}</p> : null}
          {mk && mk.trip ? <p className="rx-day-m">Made {mk.trip.name || "trip " + mk.trip.id} <a className="hub-btn" href={"/trips/" + mk.trip.id}>Open trip</a></p> : null}
          {failedMsg ? <p className="rx-bad">last scan failed: {failedMsg}</p> : null}
        </div>
        <div className="hub-split hub-t3p-split">
          <div className="hub-pane-col hub-t3p-list-col">
            <div className="hub-pane-list hub-t3p-list">
              <div className="hub-t3p-card hub-plate-card">
                <div className="hub-section-head">
                  <span className="hub-section-head-t">Next 12 months</span>
                  <span className="hub-section-head-sum">
                    {shown && shownAt ? "lowest fare per departure day, no bags · scanned " + when(shownAt) + (badWin ? " · " + badWin + (badWin === 1 ? " window" : " windows") + " failed" : "") + (prev ? " · changes since " + since(prev.at, shownAt) : "") : "lowest fare per departure day"}
                  </span>
                </div>
                <div className="rx-body">
                  {shown && route && days.length ? (
                    <MonthRibbon days={days} months={months} steps={shown.steps} selected={pick} onPick={setPick}
                      label="Fare by departure day" endHead="cheapest day, with carry-on" end={endOf} />
                  ) : <p className="hub-text-muted">{routes === null && !form ? "loading" : !route ? "no route yet" : curActive ? "scanning" : !detail ? "loading" : "no scan yet"}</p>}
                </div>
              </div>
              {/* on a route switch the old scan is still in state for one render: no DayCard (and no search) for it */}
              {shown && route && shown.route_id === route.id ? <DayCard key={route.id} route={route} scan={shown} pick={pick} mk={mk} setMk={setMk} /> : null}
            </div>
          </div>
          <div className="hub-t3p-side">
            <section className="hub-detail-rail">
              <div className="hub-detail-rail-inner hub-t3p-context">
                <div className="hub-detail-card">
                  <div className="hub-detail-card-head">Award findings</div>
                  {awards.length ? awards.map((a) => (
                    <div className="rx-aw" key={a.id}>
                      <div className="hub-kv-row"><span>{a.program} {"·"} {MON[+a.month.slice(5, 7) - 1]} {a.month.slice(0, 4)}{a.direction === "oneway" ? " · one way" : ""}</span><b>{a.points.toLocaleString("en-US")} pts</b></div>
                      <div className="hub-kv-row"><span>+ {cents(a.taxes)} taxes</span><span>{a.cpp == null ? "no comparable cash" : a.cpp > 0 ? (+a.cpp).toFixed(1) + " cpp" : "cash is cheaper"}</span></div>
                    </div>
                  )) : <p className="hub-text-muted rx-side-p">none recorded</p>}
                </div>
                <div className="hub-detail-card">
                  <div className="hub-detail-card-head">Scans</div>
                  {detail && detail.scans.length ? detail.scans.slice(0, 8).map((s) => (
                    <div className="hub-kv-row" key={s.id}>
                      <span>{when(s.started_at)}</span>
                      <b className={s.status === "failed" ? "rx-bad" : undefined}>{s.progress < s.searches ? s.progress + " of " + s.searches : s.searches} {s.searches === 1 ? "search" : "searches"} {"·"} {s.status === "done" ? "ok" : s.status === "failed" ? "failed" : s.status}</b>
                    </div>
                  )) : <p className="hub-text-muted rx-side-p">none yet</p>}
                </div>
              </div>
            </section>
          </div>
        </div>
      </React.Fragment>
    );

    const status = <React.Fragment><span className="status-l">research {"·"} {routes === null ? "loading" : routes.length + " saved " + (routes.length === 1 ? "route" : "routes")}</span>{left != null ? <span className="status-r">SerpApi {left}{plan ? " of " + plan : ""} left</span> : null}</React.Fragment>;
    const P = ReactDOM.createPortal, $ = (id) => document.getElementById(id);
    return (
      <React.Fragment>
        {P(rail, $("rxRail"))}
        {P(pane, $("rxPane"))}
        {P(status, $("rxStatus"))}
      </React.Fragment>
    );
  }

  class Boundary extends React.Component {
    constructor(p) { super(p); this.state = { failed: false }; }
    static getDerivedStateFromError() { return { failed: true }; }
    render() {  // the load fallback in trips-research.html never fires once mounted: say it here
      return this.state.failed ? ReactDOM.createPortal(<div className="hub-error">page failed to load</div>, document.getElementById("rxPane")) : this.props.children;
    }
  }

  function mount() {
    if (!window.HubCharts || !window.HubCharts.MonthRibbon) { setTimeout(mount, 50); return; }
    document.getElementById("rxPane").setAttribute("data-react-mounted", "research");
    ReactDOM.createRoot(document.getElementById("root")).render(<Boundary><App /></Boundary>);
  }
  mount();
})();
