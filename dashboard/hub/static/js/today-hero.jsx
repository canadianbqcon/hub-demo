/* Home today hero: the Split screen hero picked on Workbench 2026-12-09 (home-hero set,
   layout e), ported from data/workbench/options/home-hero/src/hero.jsx with the preview
   machinery dropped (option letters, the replayed day, the sky). Plan:
   docs/plans/2026-12-09-home-today-rework.md.

   Desktop (900px and up): one surface exactly the first screen tall (fitHero), the day
   calendar on the left, everything else on the right. Phone: PhoneStack at natural height.
   Own Babel scope like the other today-*.jsx files; window.TodayHero is handed over at the
   bottom. Meteocons 2.0 filled (Bas Milius, MIT) in static/img/meteocons. */

const { useState, useEffect, useLayoutEffect, useRef } = React;

/* ---- Meteocons: <img>, not inline, since every file reuses the ids a and b ---- */
function wxName(code, night) {
  const c = Number(code), dn = night ? "night" : "day";
  if (c === 0) return `clear-${dn}`;
  if (c <= 2) return `partly-cloudy-${dn}`;
  if (c === 3) return "overcast";
  if (c <= 48) return `fog-${dn}`;
  if (c <= 55) return "drizzle";
  if (c === 56 || c === 57 || c === 66 || c === 67) return "sleet";
  if (c <= 65) return "rain";
  if (c <= 77 || c === 85 || c === 86) return c >= 85 ? `partly-cloudy-${dn}-snow` : "snow";
  if (c <= 82) return `partly-cloudy-${dn}-rain`;
  if (c === 95) return `thunderstorms-${dn}`;
  return `thunderstorms-${dn}-rain`;
}
function Meteocon({ code, night, className = "" }) {
  if (code == null) return null;
  return <img className={`wxg wxm ${className}`} src={`/static/img/meteocons/${wxName(code, night)}.svg`} alt="" aria-hidden="true" draggable="false" />;
}


/* ---- subway line colours and their ink, for the transit rows ---- */
const LINE_COLORS = {
  "1": "#EE352E", "2": "#EE352E", "3": "#EE352E", "4": "#00933C", "5": "#00933C", "6": "#00933C",
  "7": "#B933AD", A: "#0039A6", C: "#0039A6", E: "#0039A6", B: "#FF6319", D: "#FF6319", F: "#FF6319", M: "#FF6319",
  G: "#6CBE45", J: "#996633", Z: "#996633", L: "#A7A9AC", N: "#FCCC0A", Q: "#FCCC0A", R: "#FCCC0A", W: "#FCCC0A", S: "#808183",
};
function lineInk(bg) {
  const L = window.hexLuminance(bg);
  if (L == null) return "#fff";
  return 1.05 / (L + 0.05) >= 4.5 ? "#fff" : "#000";
}
// Google names a train in full when it could be either of two ("Lexington Avenue Express" is the 4 or the 5);
// the names are the MTA's own (gtfs_subway routes.txt), so the badge and the alert lookup get the lines
const LINE_NAMES = {
  "Lexington Avenue Express": ["4", "5"], "7 Avenue Express": ["2", "3"], "6 Avenue Express": ["B", "D"], "8 Avenue Local": ["C", "E"],
  "Lexington Avenue Local": ["6"], "Broadway - 7 Avenue Local": ["1"], "8 Avenue Express": ["A"], "Broadway Express": ["Q"], "Flushing Local": ["7"],
  "Pelham Bay Park Express": ["6X"], "Flushing Express": ["7X"], "Brooklyn F Express": ["FX"],
};
const linesOf = (line) => LINE_NAMES[line] || [line];
// the MTA signs only these expresses with a diamond; every other express (4, 5, A, 2, 3...) wears a circle
const DIAMOND = /^[67F]X$/;
function LineBullet({ line, hit, title }) {
  if (DIAMOND.test(line)) {
    const c = LINE_COLORS[line[0]];
    return <span className={`gt-line is-diamond${hit ? " is-hit" : ""}`} style={{ "--ln": c, color: lineInk(c) }} title={title} aria-label={`${line[0]} express`}>{line[0]}</span>;
  }
  const bg = LINE_COLORS[line] || "#808183";
  const wide = (line || "").length > 2; // Google names some trains in full ("Lexington Avenue Express"): a pill, never an 18px circle
  return <span className={`gt-line${wide ? " is-wide" : ""}${hit ? " is-hit" : ""}`} style={{ background: bg, color: lineInk(bg) }} title={title}>{line}</span>;
}
const mins = (s) => Math.round((s || 0) / 60);
// a leg worth a row: any ride, or a walk of a minute or more
const shownLegs = (it) => it.legs.filter((l) => l.transit || mins(l.dur) > 0);
const WALK_D = "M13.5 5.5c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zM9.8 8.9L7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3C14.8 12 16.8 13 19 13v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6c-.4-.6-1-1-1.7-1-.3 0-.5.1-.8.1L6 8.3V13h2V9.6l1.8-.7";
function LegChip({ leg, icon }) {
  const m = mins(leg.dur);
  if (!leg.transit) return (
    <span className="gt-leg-walk t-num" role="img" title={`walk ${m} min`} aria-label={`walk ${m} minutes`}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={WALK_D} fill="currentColor" /></svg>{icon ? null : `${m}m`}
    </span>
  );
  const names = linesOf(leg.line);
  if (leg.mode === "SUBWAY" && names.every((n) => LINE_COLORS[n] || DIAMOND.test(n))) {
    const tip = `${names.map((n) => n[0]).join(" or ")} ${leg.headsign ? `→ ${leg.headsign}` : ""} · ${leg.from} → ${leg.to} · ${m} min`;
    return <span className="gt-lines">{names.map((n) => <LineBullet key={n} line={n} title={tip} />)}</span>;
  }
  const wide = (leg.line || "").length > 2;
  return (
    <span className={`gt-line${wide ? " is-wide" : ""}`} style={{ background: leg.color || "#808183", color: lineInk(leg.color || "#808183") }}
          title={`${leg.line} ${leg.headsign ? `→ ${leg.headsign}` : ""} · ${leg.from} → ${leg.to} · ${m} min`}>
      {leg.line || leg.mode.toLowerCase()}
    </span>
  );
}
function RouteSteps({ it, place }) {
  const legs = shownLegs(it);
  return (
    <div className="gt-steps">
      <ol className="gt-steps-list">
        {legs.map((l, j) => {
          const to = legs.slice(j + 1).find((x) => x.transit);
          return (
            <li className="gt-step" key={j}>
              <span className="gt-step-ic"><LegChip leg={l} icon /></span>
              <span className="gt-step-tx">
                {l.transit ? `${l.from} → ${l.to}` : `walk to ${to ? to.from : place}`}
                {l.transit && (l.start_min != null || l.headsign) ? (
                  <span className="gt-step-sub t-num">{l.start_min != null ? ` ${dayFmtMin(l.start_min)}` : ""}{l.headsign ? `, toward ${l.headsign}` : ""}</span>
                ) : null}
              </span>
              <span className="gt-step-m t-num">{mins(l.dur)}m</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/* ---- the next outing's transit, one fetch shared by the leave-by readout and the event row ---- */
function useOuting(view, now) {
  const isToday = view.isToday;
  const events = view.events || [];
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const dests = [];
  for (const e of events) { const loc = (e.location || "").trim(); if (loc && !dests.includes(loc) && !e.rolled) dests.push(loc); }
  const key = dests.join("|");
  const [tr, setTr] = useState(null);
  const [routes, setRoutes] = useState(null);
  const [feedsEnded, setFeedsEnded] = useState(null);
  const riding = routes && isToday ? Array.from(new Set(routes.flatMap((it) =>
    it.legs.filter((l) => l.transit && l.mode === "SUBWAY" && l.line).flatMap((l) => linesOf(l.line).map((n) => (l.from && l.to ? `${n}|${l.from}|${l.to}` : n)))))) : [];
  const ridingKey = riding.join(",");
  const past = !isToday && !(view.selIso > view.tIso);
  useEffect(() => {
    if (past || !dests.length) return;
    let cancelled = false;
    const q = dests.map((d) => `dest=${encodeURIComponent(d)}`).concat(riding.map((l) => `line=${encodeURIComponent(l)}`))
      .concat(isToday ? [] : [`day=${view.selIso}`]).join("&");
    const load = () => fetch(`/api/transit?${q}`).then((r) => (r.ok ? r.json() : null)).then((d) => { if (!cancelled && d) setTr(d); }).catch(() => {});
    load();
    const id = isToday ? setInterval(load, 5 * 60 * 1000) : null;
    return () => { cancelled = true; clearInterval(id); };
  }, [key, ridingKey, isToday, past, view.selIso]);
  const next = events.find((e) => {
    if (e.rolled || !(e.location || "").trim()) return false;
    const t = dayEvMin(e);
    return t && (isToday ? t.start > nowMin : view.selIso > view.tIso); // one already under way needs no leave-by
  }) || null;
  const geoOf = (e) => (tr && e ? tr.destinations.find((d) => d.query === (e.location || "").trim()) : null);
  const geo = geoOf(next);
  const nextT = next ? dayEvMin(next) : null;
  const org = past ? null : tr?.origin;
  const routeKey = org && org.lat != null && geo && geo.lat != null && next ? `${org.lat},${org.lng}|${geo.lat},${geo.lng}|${next.startDt || ""}` : "";
  useEffect(() => {
    setRoutes(null); setFeedsEnded(null); // a new outing never shows the last one's route while its fetch runs
    if (!routeKey) return;
    let cancelled = false;
    const [frm, to, when] = routeKey.split("|");
    const q = `from=${frm}&to=${to}&arriveBy=1${when ? `&time=${encodeURIComponent(when)}` : ""}`;
    fetch(`/api/transit/routes?${q}`).then((r) => (r.ok ? r.json() : null))
      .then((g) => g?.itineraries?.length ? g : fetch(`/trips/api/transit?${q}`).then((r) => (r.ok ? r.json() : null)))
      .then((d) => {
        if (cancelled) return;
        setFeedsEnded(d?.feeds_ended?.length ? d.feeds_ended : null);
        setRoutes(d?.itineraries && !d.stale_for && !d.feeds_ended ? d.itineraries : []);
      })
      .catch(() => { if (!cancelled) setRoutes([]); });
    return () => { cancelled = true; };
  }, [routeKey]);
  const hasOrg = org && org.lat != null;
  const links = (e) => {
    const g = geoOf(e);
    const ok = g && g.lat != null;
    return {
      uber: ok ? `https://m.uber.com/looking?pickup=${hasOrg ? encodeURIComponent(JSON.stringify({ latitude: org.lat, longitude: org.lng, addressLine1: org.address || org.label })) : "my_location"}&drop%5B0%5D=${encodeURIComponent(JSON.stringify({ latitude: g.lat, longitude: g.lng, addressLine1: e.location }))}` : null,
      lyft: ok ? `https://lyft.com/ride?id=lyft${hasOrg ? `&pickup[latitude]=${org.lat}&pickup[longitude]=${org.lng}` : ""}&destination[latitude]=${g.lat}&destination[longitude]=${g.lng}` : null,
      empower: ok ? "https://rideempower.app.link/websiterider" : null,
      transit: `${dayMapsUrl(e.location)}&travelmode=transit${hasOrg ? `&origin=${encodeURIComponent(org.address || `${org.lat},${org.lng}`)}` : ""}`,
    };
  };
  // alerts judged against his ride, as GettingThere does
  const watched = tr ? tr.watched : ["F", "G", "4", "5"];
  const rideFrom = nextT ? Math.max(isToday ? nowMin : 0, routes?.length ? Math.min(...routes.map((it) => it.start_min)) : nextT.start - 60) : null;
  const toTs = (m) => new Date(now).setHours(0, m, 0, 0) / 1000; // by the clock: a clock-change day is not 24 hours
  const onRide = (a) => !a.periods?.length || a.periods.some(([s, e]) => s <= toTs(nextT.start) && (e == null || e >= toTs(rideFrom)));
  const all = (tr && isToday && next ? tr.alerts : []).slice().sort((a, b) => (a.starts || 0) - (b.starts || 0));
  const ride = nextT ? all.filter(onRide) : [];
  const later = all.filter((a) => !ride.includes(a));
  return {
    next, nextT, org, routes, feedsEnded, links, watched, ride, alerts: ride.concat(later),
    rideLabel: nextT ? `${dayFmtMin(rideFrom)}–${dayFmtMin(nextT.start)}` : "",
    startLabel: (ts) => { const d = new Date(ts * 1000); return dayFmtMin(d.getHours() * 60 + d.getMinutes()); },
    loaded: !!tr, alertsDown: tr?.alerts_ok === false,
  };
}

/* ---- small helpers ---- */
const isTimed = (e) => !e.allDay && !!dayEvMin(e);
// one click for an event, on the day grid and the next-event name: its link (Calendar page or invite),
// else the editor for a calendar event; trips and tasks have no calendar id to save. Google events nearly
// always carry a link (htmlLink), so editing goes through the pencil on the event's grid block
const evAct = (ev, onEdit) => (ev.link ? () => window.open(ev.link, "_blank", "noreferrer") : ev.sub === "cal" && onEdit ? () => onEdit(ev) : null);
const span = (m) => { const h = Math.floor(m / 60), n = Math.round(m % 60); return h && n ? `${h}h ${n}m` : h ? `${h}h` : `${n}m`; };
const countdown = (m) => m < 60 ? `in ${Math.max(1, Math.round(m))}m` : m < 1440 ? `in ${span(m)}` : `in ${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
const DOW = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const shortDay = (iso) => { const d = new Date(`${iso}T00:00:00`); return `${DOW[d.getDay()]} ${MON[d.getMonth()]} ${d.getDate()}`; };
const shortLoc = (loc) => (loc || "").split(",").slice(0, 2).join(",").trim();
const readKey = (k, dflt) => { try { const a = JSON.parse(localStorage.getItem(k)); return Array.isArray(a) ? a : dflt; } catch { return dflt; } };
const writeKey = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

/* The next n timed events after a day, from the loaded schedule (the empty-day "next up"). */
function upcoming(schedule, afterIso, n) {
  const out = [];
  for (const day of schedule || []) {
    if (day.isoDate <= afterIso) continue;
    for (const e of day.events.filter((x) => isTimed(x) && !x.rolled).sort((a, b) => dayEvMin(a).start - dayEvMin(b).start)) {
      out.push({ e, iso: day.isoDate, t: dayEvMin(e) });
      if (out.length >= n) return out;
    }
  }
  return out;
}

// the phone / desktop split; range syntax, so a fractional width (zoom, display scaling) lands on one side
const HX_NARROW = "(width < 900px)";
/* The fit engine. Desktop (900px and up): the hero's height is the first screen, from its
   top to 16px above the status strip, never more or less. The day grid stretches to take any
   slack (flex), so the hero is never short. When content would pass the bottom, the density
   attribute data-hx-d steps 1..5 (CSS changes forms: tighter gaps, lists in columns, compact
   weather rows, smaller hours) until nothing does. A window too short even for step 5 gets the
   normal spacing back and the hero runs past the first screen; it never adds a column (his mark
   2026-12-22). DOM only, no React state, so no render loop. Under 900px the height is cleared and the hero scrolls with the page. */
const HX_D_MAX = 5;
// The climb measures the hero up to twelve times. While the page opens, the steps it ended on last time in this
// window size are used as they are; the forced fit 0.4 s later runs the whole climb and stores its answer.
const HX_LAST = "hub-hero-fit";
let hxOpening = true;
function fitHero(force) {
  const el = document.querySelector("#root .lp-hero");
  const hx = el?.querySelector(".hx");
  if (!el || !hx) return;
  // the hero's top and the strip's top are in the key: the top bar arriving or leaving moves them with no resize
  const st = document.querySelector("footer.status");
  const sr = document.querySelector("#root .scroll-region");
  const sy = sr ? sr.scrollTop : 0;
  const top = el.getBoundingClientRect().top + sy;
  const sig = `${innerWidth}x${innerHeight}|${Math.round(top)}|${st?.getClientRects().length ? Math.round(st.getBoundingClientRect().top) : "-"}|${hx.textContent.length}|${hx.querySelectorAll("*").length}`;
  if (!force && hx.dataset.hxSig === sig) return;
  hx.dataset.hxSig = sig;
  if (matchMedia(HX_NARROW).matches) { el.style.height = ""; el.style.marginBottom = ""; hx.dataset.hxD = "0"; return; }
  const stTop = st?.getBoundingClientRect().height ? st.getBoundingClientRect().top : innerHeight;
  el.style.height = `${Math.max(420, Math.round(stTop - 16 - top))}px`;
  const over = () => {
    const box = el.getBoundingClientRect();
    const lim = box.bottom - parseFloat(getComputedStyle(el).paddingBottom) + 1;
    if (hx.scrollHeight > hx.clientHeight + 1) return true;
    for (const n of hx.querySelectorAll("*")) {
      if (n.closest(".hx-pop, .hx-blk, .hx-tl-in")) continue;
      const b = n.getBoundingClientRect();
      // leaves only: the column boxes reach the hero's edge by design and inset their content with their own padding
      if (!n.childElementCount && b.height > 0 && b.bottom > lim) return true;
      // a part taller than its box spills over its neighbour inside the hero, which the bottom check never sees
      if (n.clientHeight > 0 && n.scrollHeight > n.clientHeight + 1 && !/inline|contents/.test(getComputedStyle(n).display)) return true;
    }
    return false;
  };
  // the status strip floats; the modules start at the window's bottom edge, never behind it
  const seat = () => {
    el.style.marginBottom = "";
    const nx = el.nextElementSibling;
    if (nx?.getClientRects().length) {
      const gap = Math.ceil((sr ? sr.getBoundingClientRect().bottom : innerHeight) - (nx.getBoundingClientRect().top + sy));
      if (gap > 0) el.style.marginBottom = `${gap + parseFloat(getComputedStyle(el).marginBottom || 0)}px`;
    }
  };
  // returns whether it is still over after the last step
  const climb = () => {
    hx.dataset.hxD = "0";
    // every step reached is listed ("1 2 3"), so CSS for step n is [data-hx-d~="n"]
    for (let d = 1; d <= HX_D_MAX; d += 1) {
      if (!over()) return false;
      hx.dataset.hxD = Array.from({ length: d }, (_, i) => i + 1).join(" ");
    }
    return over();
  };
  // the day grid's hours and events are placed in px from a height React measures after render, so mid-climb
  // they still sit at the old height and read as overflow at every step; out of the layout while the climb runs
  // (the grid's own min-height per hour still counts)
  const tin = hx.querySelector(".hx-tl-in");
  // while the page opens, last time's fit is taken as it is: checking it costs a walk of the whole panel per draw,
  // and the forced fit 0.4 s later checks it anyway
  const win = `${innerWidth}x${innerHeight}`;
  let last = null;
  if (hxOpening && !force) try { last = JSON.parse(localStorage[HX_LAST] || "null"); } catch {}
  if (last?.win === win) { hx.dataset.hxD = last.d; if (last.h) el.style.height = last.h; seat(); return; }
  if (tin) tin.style.display = "none";
  const grown = climb();
  if (grown) {
    hx.dataset.hxD = "0";
    const side = hx.querySelector(".hx-e-side");
    for (let i = 0; i < 3 && over(); i += 1) {
      const lim = el.getBoundingClientRect().bottom - parseFloat(getComputedStyle(el).paddingBottom);
      const low = Math.max(0, ...[...(side ? side.children : [])].map((n) => n.getBoundingClientRect().bottom));
      const more = Math.ceil(Math.max(hx.scrollHeight - hx.clientHeight, side ? side.scrollHeight - side.clientHeight : 0, low - lim));
      if (more <= 0) break;
      el.style.height = `${el.offsetHeight + more}px`;
    }
  }
  seat();
  if (force) {
    hxOpening = false;
    try { localStorage[HX_LAST] = JSON.stringify({ win, d: hx.dataset.hxD, h: grown ? el.style.height : null }); } catch {}
  }
  if (tin) tin.style.display = "";
}
function useHeroFit() {
  useLayoutEffect(() => fitHero(false));
  useEffect(() => {
    // one forced fit per frame, however many resize or theme events land in it
    let raf = 0;
    const go = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => fitHero(true)); };
    // fonts, the top bar, the forecast and transit land after the first paint
    const ids = [400, 2000, 9000, 35000].map((t) => setTimeout(go, t));
    window.addEventListener("resize", go);
    // the top bar or the status strip showing, hiding or changing height (Workbench's Changes only view
    // toggles them by class, no resize) moves the hero's room: refit on any size change of either
    const ro = new ResizeObserver(() => fitHero(false));
    ["header.topbar", "footer.status", "#root .scroll-region"].forEach((q) => { const n = document.querySelector(q); if (n) ro.observe(n); });
    const mo = new MutationObserver(go); // the signature cannot see a theme
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "data-surface", "data-glass"] }); // theme-switch.js sets the data-*
    return () => { ids.forEach(clearTimeout); cancelAnimationFrame(raf); window.removeEventListener("resize", go); ro.disconnect(); mo.disconnect(); };
  }, []);
}

/* a detail view over the hero (alerts, route steps, other routes): opening it never
   changes the hero's height. Esc or a click outside closes it. */
function Pop({ title, onClose, wide = false, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const key = (e) => { if (e.key === "Escape") onClose(); };
    const click = (e) => { if (ref.current && !ref.current.contains(e.target) && !e.target.closest(".hx-pop-open")) onClose(); };
    document.addEventListener("keydown", key);
    document.addEventListener("mousedown", click);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("mousedown", click); };
  }, []);
  // under 900px the hero runs past the screen and the scroll region (container-type: size) would
  // be a fixed box's containing block, so the pop goes to <body> as a sheet over the screen's foot
  const sheet = useNarrow();
  const el = (
    <div className={`hx-pop${wide ? " is-wide" : ""}${sheet ? " is-sheet" : ""}`} role="dialog" aria-label={title} ref={ref}>
      <div className="hx-pop-head"><h3 className="hx-h">{title}</h3><button type="button" className="hub-btn" onClick={onClose}>close</button></div>
      {children}
    </div>
  );
  return sheet ? ReactDOM.createPortal(el, document.body) : el;
}
// an alert's one-line summary in the hero (direction + what happens); the whole text is in the popover.
// ponytail: keyword read of MTA wording, falls back to the first clause, then "service change"
const alertShort = (t) => {
  const s = t || "";
  const m = s.replace(/^(in [\w ]+,\s*)?(no\s+)?/i, "").match(/([A-Z][\w .']*?)(?:-[\w .']+)?-bound/);
  const dir = m ? `${m[1].trim()}-bound` : "";
  const k = /^(in [\w ]+,\s*)?no\b|suspend/i.test(s) ? "part suspended" : /\bskips?\b/i.test(s) ? "skips stops"
    : /\bexpress\b/i.test(s) ? "runs express" : /\blocal\b/i.test(s) ? "runs local" : /delay/i.test(s) ? "delays"
    : /rerout|detour/i.test(s) ? "rerouted" : /shuttle bus/i.test(s) ? "shuttle buses" : "";
  if (k) return dir ? `${dir}, ${k}` : k;
  const c = s.split(/[.;]\s|\s[-–—]\s|:\s/)[0].replace(/[.;]$/, "");
  return c && c.length <= 48 ? c : "service change";
};
function useNarrow() {
  const q = HX_NARROW;
  const [n, setN] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q), f = () => setN(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  return n;
}

/* an element's inner size, kept current */
function useSize(ref) {
  const [s, setS] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setS((p) => (p.w === el.clientWidth && p.h === el.clientHeight ? p : { w: el.clientWidth, h: el.clientHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return s;
}

/* greedy lanes, so overlapping events sit side by side */
function laneOut(items) {
  const ends = [];
  for (const it of items) {
    let l = ends.findIndex((x) => x <= it.start);
    if (l < 0) { l = ends.length; ends.push(0); }
    ends[l] = it.end;
    it.lane = l;
  }
  return Math.max(1, ends.length);
}

/* The waking day, 7a to 1a, widened to cover every event and the current hour. */
function gridRange(tm, nowMin) {
  const first = tm.length ? Math.min(...tm.map((t) => t.start)) : 420;
  const last = tm.length ? Math.max(...tm.map((t) => t.end)) : 0;
  const s = Math.min(420, Math.floor(first / 60) * 60, nowMin != null ? Math.floor(nowMin / 60) * 60 : 420);
  const e = Math.max(1500, Math.ceil(last / 60) * 60);
  return [Math.max(0, s), Math.min(1680, e)];
}

/* The day as a calendar: hours down the side, the grid takes the height it is given (at
   least --hx-hmin per hour); a long enough block carries its hour's weather. */
function DayGrid({ items, range, isToday, nowMin, travel, leaveAt, onEdit, empty, night }) {
  const ref = useRef(null);
  const { h } = useSize(ref);
  const [s, e] = range;
  const ppm = h / (e - s);
  const at = (m) => (Math.min(Math.max(m, s), e) - s) * ppm;
  const vis = items.filter((it) => it.end > s && it.start < e).map((it) => ({ ...it }));
  const lanes = laneOut(vis);
  const step = 60 * ppm >= 22 ? 60 : 120;
  const hours = [];
  for (let m = Math.ceil(s / 60) * 60; m <= e; m += 60) hours.push(m);
  const evW = "(100% - var(--hx-gut))";
  const pos = (a, b, lane, ht = Math.max(b - a - 2, 16)) => ({ top: Math.max(0, Math.min(a, h - ht)), height: ht, left: `calc(var(--hx-gut) + ${evW} * ${lane} / ${lanes})`, width: `calc(${evW} / ${lanes} - 4px)` });
  const tierOf = (len) => (len < 30 ? "xs" : len < 56 ? "s" : len < 100 ? "m" : "l");
  const tv = travel ? vis.find((it) => it.e === travel.e) : null;
  return (
    <div className="hx-tl" style={{ "--hrs": (e - s) / 60 }}>
      <div className="hx-tl-box">
        <div className="hx-tl-in" ref={ref}>
          {ppm > 0 ? (
            <>
              {hours.map((m, i) => (
                <div className="hx-hr" key={m} style={{ top: at(m) }}>
                  {/* an hour label inside the now pill's 18px would peek out from under it */}
                  {i % (step / 60) || m === e || (isToday && nowMin > s && Math.abs(at(m) - at(nowMin)) < 18) ? null : <span className="hx-hr-l t-num">{dayFmtHour(m)}</span>}
                </div>
              ))}
              {isToday && nowMin > s ? <div className="hx-gone" style={{ height: at(nowMin) }} /> : null}
              {tv && travel.from < tv.start ? (
                <div className="hx-travel t-num" style={pos(at(travel.from), at(tv.start), tv.lane)}
                  title={`leave ${dayFmtMin(travel.from)} · ${span(tv.start - travel.from)} to get there`}>
                  {at(tv.start) - at(travel.from) < 20 ? null :<span>{span(tv.start - travel.from)} travel</span>}
                </div>
              ) : null}
              {vis.map((it) => {
                const a = at(it.start), b = at(it.end), tier = tierOf(b - a);
                const nt = it.read && night ? night(Math.floor(it.start / 60)) : false;
                const ev = it.e, canEdit = ev.sub === "cal" && onEdit; // trips and tasks have no calendar id to save
                const act = evAct(ev, onEdit); // the pencil edits when the click opens a link
                return (
                  <div key={`${ev.id || ev.name}${it.start}`}
                    className={`hx-blk t-${tier}${it.past ? " is-past" : ""}${it.live ? " is-live" : ""}${ev.color ? " tinted" : ""}${ev.done ? " done" : ""}${ev.task ? " is-task" : ""}${act ? " is-act" : ""}`}
                    style={{ ...pos(a, b, it.lane), ...(ev.color ? { "--ev-c": ev.color, "--ev-ink": window.eventInk(ev.color) } : {}) }}
                    title={`${dayFmtMin(it.start)} to ${dayFmtMin(it.end)} · ${ev.name}${ev.location ? ` · ${shortLoc(ev.location)}` : ""}${ev.link ? " · open" : ""}`}
                    role={act ? "button" : undefined} tabIndex={act ? 0 : undefined} onClick={act || undefined}
                    onKeyDown={act ? (k) => { if (k.target === k.currentTarget && (k.key === "Enter" || k.key === " ")) { k.preventDefault(); act(); } } : undefined}>
                    <span className="hx-blk-t t-num">{tier === "xs" ? dayFmtMin(it.start) : `${dayFmtMin(it.start)} – ${dayFmtMin(it.end)}`}</span>
                    <span className="hx-blk-n">{ev.name}</span>
                    {tier !== "xs" && tier !== "s" && ev.location ? (
                      <a className="hx-blk-p" href={dayMapsUrl(ev.location)} target="_blank" rel="noreferrer" title={`directions to ${ev.location}`} onClick={(k) => k.stopPropagation()}>{shortLoc(ev.location)}</a>
                    ) : null}
                    {tier === "l" && it.read ? (
                      <span className="hx-blk-wx t-num"><Meteocon code={it.read.code} night={nt} />{it.read.temp != null ? `${it.read.temp}°` : ""}{(it.read.precip || 0) >= 30 ? ` · ${it.read.precip}% rain` : ""}</span>
                    ) : null}
                    {canEdit && ev.link ? (
                      <button type="button" className="hx-blk-edit" title="edit event" aria-label={`edit ${ev.name}`} onClick={(k) => { k.stopPropagation(); onEdit(ev); }}>
                        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
                      </button>
                    ) : null}
                  </div>
                );
              })}
              {leaveAt != null && leaveAt >= s && leaveAt <= e ? (
                <div className="hx-leaveln" style={{ top: at(leaveAt) }}><span className="t-num">leave {dayFmtMin(leaveAt)}</span></div>
              ) : null}
              {isToday && nowMin >= s && nowMin <= e ? (
                <div className="hx-nowln" style={{ top: at(nowMin) }}><span className="t-num">{dayFmtMin(nowMin)}</span></div>
              ) : null}
              {empty ? <div className="hx-tl-empty">{empty}</div> : null}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/* ---- weather, split into parts each layout places on its own (DayWeather's data, every detail kept) ---- */
function wxData(view, now) {
  const BL = view.BL;
  const { dayWx, wlabel, isToday, rail, nowFrac, precip, leaveMin, returnMin, leaveRead, returnRead, week, wx } = view;
  const hourOf = (iso, dflt) => { const m = /T(\d{2})/.exec(iso || ""); return m ? +m[1] : dflt; };
  const sunUpH = hourOf(dayWx?.sunrise, 7), sunDownH = hourOf(dayWx?.sunset, 19);
  const night = (h) => h < sunUpH || h >= sunDownH;
  if (!dayWx) return { dayWx: null, isToday, night, week: [], cond: [], cells: [], trips: [] };
  const feelsOff = dayWx.feels != null && dayWx.temp != null && Math.abs(dayWx.feels - dayWx.temp) >= 3;
  const hasRail = !!(rail && rail.hours.length > 1);
  const isWet = precip && (precip.kind === "rain" || precip.kind === "snow");
  const precipText = hasRail ? precip?.text : dayWx.precip ? `${dayWx.precip}% chance of rain` : "";
  const noon = hasRail ? rail.hours.find((h) => h.hour === 12) || {} : {};
  const hum = dayWx.hum != null ? dayWx.hum : noon.hum;
  const cond = [];
  if (hum != null) cond.push(["humidity", `${hum}%`]);
  if (isToday && wx && wx.aqi != null) cond.push(["air", `${wx.aqi} ${BL.aqiWords(wx.aqi)}`]);
  if (isToday && wx?.pollen) {
    const pl = wx.pollen;
    const trig = pl.triggers?.length ? ` (${pl.triggers.slice(0, 2).join(", ").toLowerCase()})` : "";
    cond.push(["pollen", `${pl.index} ${pl.level}${trig}`]);
  }
  if (dayWx.wind != null) cond.push(["wind", `${dayWx.wind} mph`]);
  if (dayWx.uv != null) cond.push(["uv", String(dayWx.uv)]);
  const sunrise = BL.clockLabel(dayWx.sunrise), sunset = BL.clockLabel(dayWx.sunset);
  if (sunrise && sunset) cond.push(["sun", `${sunrise}–${sunset}`]);
  // twelve two-hour cells: today from the current slot 24 hours ahead, other days midnight to midnight
  const nowH = nowFrac != null ? Math.floor((nowFrac * 24) / 2) * 2 : null;
  const all = wx?.hours || [];
  const from = isToday && nowH != null ? all.findIndex((h) => h.iso.slice(0, 10) === rail.hours[0]?.iso.slice(0, 10) && h.hour === nowH) : -1;
  const cells = !hasRail ? [] : from >= 0 ? all.slice(from).filter((h) => h.hour % 2 === 0).slice(0, 12) : rail.hours.filter((h) => h.hour % 2 === 0);
  const tripOf = (k, read, m) => {
    if (!read) return null;
    const bits = [];
    if (read.temp != null) bits.push(`${read.temp}°`);
    if ((read.precip || 0) >= 30) bits.push(`${read.precip}% rain`);
    else if (read.code != null && WMO_LABEL[read.code]) bits.push(WMO_LABEL[read.code]);
    return { k, m, text: bits.join(", ") };
  };
  const trips = [tripOf("leave", leaveRead, leaveMin), tripOf("back", returnRead, returnMin)].filter(Boolean);
  const wk = week || [];
  const weekLo = wk.length ? Math.min(...wk.map((d) => d.lo)) : 0, weekHi = wk.length ? Math.max(...wk.map((d) => d.hi)) : 0;
  const nowNight = isToday ? night(now.getHours()) : false;
  return { dayWx, wlabel, isToday, feelsOff, precipText, isWet, cond, cells, from, trips, week: wk, weekLo, weekSpan: Math.max(1, weekHi - weekLo), night, nowNight, BL };
}
function WxNow({ W, className = "" }) { // only WxNow takes a class ("is-big" on desktop)
  if (!W.dayWx) return <p className="hx-quiet">{W.isToday ? "weather unavailable" : "no forecast"}</p>;
  const d = W.dayWx;
  return (
    <div className={`hx-wnow ${className}`}>
      <Meteocon code={d.code} night={W.nowNight} className="hx-wnow-ic" />
      <span className="hx-wnow-t t-num">{d.temp}°</span>
      <span className="hx-wnow-side">
        <span className="hx-wnow-c">{W.wlabel}{W.openHours ? <button type="button" className="hub-btn hx-wnow-more hx-pop-open" aria-expanded={W.hoursOpen} onClick={W.openHours}>by the hour</button> : null}</span>
        <span className="hx-wnow-hl t-num">
          {d.hi != null ? <span>H {d.hi}°</span> : null}{d.lo != null ? <span>L {d.lo}°</span> : null}
          {W.feelsOff ? <span>feels {d.feels}°</span> : null}
        </span>
        {W.precipText ? <span className={`hx-wnow-p${W.isWet ? " is-wet" : ""}`}>{W.precipText}</span> : null}
      </span>
    </div>
  );
}
function WxCond({ W }) {
  if (!W.dayWx || (!W.cond.length && !W.trips.length)) return null;
  return (
    <dl className="hx-wcond t-num">
      {W.cond.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      {W.trips.map((t) => <div key={t.k} className="is-trip"><dt>{t.k} {dayFmtMin(t.m)}</dt><dd>{t.text}</dd></div>)}
    </dl>
  );
}
function WxHours({ W }) {
  if (!W.cells.length) return null;
  return (
    <ol className="hx-whrs t-num" aria-label={W.from >= 0 ? "the next 24 hours, every two hours" : "the day every two hours"}>
      {W.cells.map((h, i) => (
        <li key={h.iso} className={W.from >= 0 && i === 0 ? "is-now" : ""} title={`${W.BL.hourLabel(h.hour)}: ${h.temp}°, ${h.precip || 0}% chance of rain`}>
          <span className="hx-whrs-h">{W.from >= 0 && i === 0 ? "now" : W.BL.hourLabel(h.hour)}</span>
          <Meteocon code={h.code} night={W.night(h.hour)} />
          <span className="hx-whrs-t">{h.temp}°</span>
          <span className="hx-whrs-r">{(h.precip || 0) >= 20 ? `${h.precip}%` : ""}</span>
        </li>
      ))}
    </ol>
  );
}
/* every hour of the chosen day, in two columns of twelve (the popover from "by the hour") */
function WxDay({ W, hours, nowH }) {
  const head = (k) => <li className="hx-wday-k" key={k} aria-hidden="true"><span /><span /><span>temp</span><span>rain</span><span>humid</span></li>;
  const row = (h) => (
    <li key={h.iso} className={nowH == null ? "" : h.hour < nowH ? "is-past" : h.hour === nowH ? "is-now" : ""} title={WMO_LABEL[h.code] || ""}>
      <span className="hx-wday-h">{h.hour === nowH ? "now" : W.BL.hourLabel(h.hour)}</span>
      <Meteocon code={h.code} night={W.night(h.hour)} />
      <span className="hx-wday-t">{h.temp}°</span>
      <span className={`hx-wday-r${(h.precip || 0) >= 30 ? " is-wet" : ""}`}>{h.precip != null ? `${h.precip}%` : ""}{h.inches >= 0.01 ? ` · ${h.inches.toFixed(2)} in` : ""}</span>
      <span className="hx-wday-u">{h.hum != null ? `${h.hum}%` : ""}</span>
    </li>
  );
  const half = Math.ceil(hours.length / 2);
  return <ol className="hx-wday t-num" style={{ "--rows": half + 1 }} aria-label="every hour">{[head("a"), ...hours.slice(0, half).map(row), head("b"), ...hours.slice(half).map(row)]}</ol>;
}
function WxWeek({ W, onSelectDay }) {
  if (W.week.length < 2) return null;
  return (
    <ol className="hx-wweek t-num" aria-label="the week ahead">
      {W.week.map((d, i) => (
        <li key={d.iso} className={i === 0 ? "is-today" : ""} title={WMO_LABEL[d.code] || ""}>
          <button type="button" className="hx-wweek-b" onClick={() => onSelectDay?.(d.iso)}>
            <span className="hx-wweek-d">{i === 0 ? "today" : DOW[new Date(`${d.iso}T00:00:00`).getDay()]}</span>
            <Meteocon code={d.code} />
            <span className="hx-wweek-r">{d.precip >= 30 ? `${d.precip}%` : ""}</span>
            <span className="hx-wweek-lo">{d.lo}°</span>
            <window.HubCharts.BarTrack value={d.hi - W.weekLo} start={d.lo - W.weekLo} max={W.weekSpan} className="hx-wweek-bar" decorative />
            <span className="hx-wweek-hi">{d.hi}°</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

/* ---- the hero: shared data, then one layout per option ---- */

/* Freeze today's briefing once the forecast and events are loaded, so a past day keeps its
   forecast and bring/prep after rollover. Only today is ever sent (the server keys on its own
   day too). Moved here from TodayHeader, which left Home with the hero. */
function useBriefingSnapshot({ schedule, ready, wx, todayIso, now }) {
  const BL = window.BriefingLogic;
  // wx is rebuilt when air quality and pollen land, with today's forecast unchanged: post a body once
  const sent = useRef("");
  useEffect(() => {
    if (!BL || !ready) return; // before /api/home lands the schedule is empty: a post now would save no prep
    const tIsoNow = todayIso || BL.localDayString(now);
    const fwx = (wx?.byDate?.[tIsoNow]) || null;
    if (!fwx) return; // wait for the first weather response
    const a = BL.aggregateLabels(eventsForDay(schedule, tIsoNow));
    const bring = mergedBring(a.bring, fwx).map((b) => b.label);
    const body = JSON.stringify({ forecast: { ...fwx, hours: BL.dayRail(wx.hours, tIsoNow).hours }, bring, prep: a.prep });
    if (body === sent.current) return;
    sent.current = body;
    fetch("/api/briefing/snapshot", {
      method: "POST",
      // background: on the machine without the wheel the guard refuses it and no toast shows
      headers: { "Content-Type": "application/json", "X-Hub-Background": "1" },
      body,
    }).then((res) => { if (!res.ok) sent.current = ""; }).catch(() => { sent.current = ""; }); // a failed post retries on the next change
  }, [BL, ready, schedule, wx, todayIso]);
}

/* What App worked out for the day, with the presses the Hub has not answered yet (homeSave in Schedule.jsx) laid over it. */
function pressedView(view, { now, schedule, days, wx }) {
  const { BL, selIso, tIso } = view, id = (x) => x.key.slice(1), task = (x) => x.key[0] === "t";
  const tasks = homeOver(view.due.tasks, schedule);
  const soon = view.soon.filter(task).map((x) => ({ id: id(x), name: x.label, description: x.desc })), now2 = homeOver(soon, schedule);
  const left = new Map(now2.map((t) => [t.id, t]));
  const day = days === schedule ? view : computeTodayView({ now, schedule: days, wx, tasks: [], cards: [], snapshots: { [selIso]: view.snap }, selectedIso: selIso, todayIso: tIso });
  return { ...day, hasSnap: view.hasSnap,
    due: tasks === view.due.tasks ? view.due : { ...view.due, tasks: BL.selectDueItemsForDay(tasks, [], selIso, tIso).tasks },
    soon: now2 === soon ? view.soon : view.soon.flatMap((x) => { const t = left.get(id(x)); return !task(x) ? [x] : t ? [{ ...x, label: t.name, desc: t.description }] : []; }) };
}

function TodayHero({ view: sentView, now, schedule, ready, wx, todayIso, onSelectDay, onRefresh }) {
  const days = useHomeList("days", schedule), view = pressedView(sentView, { now, schedule, days, wx });
  useHeroFit();
  useBriefingSnapshot({ schedule, ready, wx, todayIso, now });
  const narrow = useNarrow();
  const BL = view.BL;
  const dayStr = view.selIso;
  const doneKey = `hub.tb.done.${dayStr}`, keptKey = `hub.tb.kept.${dayStr}`;
  const [done, setDone] = useState(() => new Set(readKey(doneKey, [])));
  const [keptDone, setKeptDone] = useState(() => readKey(keptKey, []));
  useLayoutEffect(() => { setDone(new Set(readKey(doneKey, []))); setKeptDone(readKey(keptKey, [])); }, [dayStr]); // before paint: no frame of the last day's ticks
  const toggle = (k) => { const cur = new Set(readKey(doneKey, [])); cur.has(k) ? cur.delete(k) : cur.add(k); writeKey(doneKey, [...cur]); setDone(cur); };
  const [modal, setModal] = useState(null);
  const [pop, setPop] = useState(null); // "alerts" | "steps" | "routes" | "hours"
  const togglePop = (k) => setPop((p) => (p === k ? null : k));
  const clNames = ["Daily", ...(view.agg.checklists || [])];
  const [lists, setLists] = useState({});
  useEffect(() => {
    const want = clNames.filter((n) => !lists[n]);
    if (!want.length) return;
    const json = (r) => { if (!r.ok) throw new Error(r.status); return r.json(); };
    // a failed fetch stores nothing, so the next /api/home refresh (a new schedule) asks again
    fetch("/checklists/api/checklists").then(json).then((all) => Promise.all(want.map((n) => {
      const c = all.find((x) => x.name === n);
      return !c ? [n, { id: null, items: [] }] : fetch(`/checklists/api/checklists/${c.id}`).then(json).then((d) => [n, { id: c.id, items: (d.items || []).map((i) => i.text) }]);
    }))).then((pairs) => setLists((p) => ({ ...p, ...Object.fromEntries(pairs) }))).catch(() => {});
  }, [clNames.join("|"), schedule]);
  const out = useOuting(view, now);
  const setKept = (fn) => { const kept = fn(readKey(keptKey, [])); writeKey(keptKey, kept); setKeptDone(kept); };
  const completeTask = (t) => {
    if (t.id == null) return;
    const rest = (rows) => rows.filter((k) => k.id !== t.id);
    homeTick(t.id, true, { task: t, onRefresh,
      apply: () => setKept((rows) => [...rest(rows), { id: t.id, title: t.title || t.name }]), undo: () => setKept(rest) });
  };

  const nowMin = now.getHours() * 60 + now.getMinutes();
  const { isToday, events, due, tIso, selIso } = view;
  const past = selIso < tIso;
  const W = wxData(view, now);
  W.openHours = view.rail.hours.length ? () => togglePop("hours") : null;
  W.hoursOpen = pop === "hours";
  const edit = (e) => setModal({ mode: "edit", event: e });

  /* the day's events */
  const allDay = events.filter((e) => !isTimed(e));
  const timed = events.filter(isTimed).sort((a, b) => dayEvMin(a).start - dayEvMin(b).start);
  const ended = isToday ? timed.filter((e) => dayEvMin(e).end <= nowMin) : past ? timed : [];
  const ahead = timed.filter((e) => !ended.includes(e));
  const perEv = new Map(timed.map((e) => [e, BL.aggregateLabels([e])]));
  const evPrep = new Set(), evBring = new Set();
  perEv.forEach((a) => { a.prep.forEach((p) => { evPrep.add(p.toLowerCase()); }); a.bring.forEach((b) => { evBring.add(b.toLowerCase()); }); });
  // what belongs to no one event: weather bring, snapshot extras, the Daily checklist
  const dayPrep = view.prepItems.filter((p) => !evPrep.has(p.toLowerCase()));
  const dayBring = view.bringItems.filter((b) => !evBring.has(b.label.toLowerCase()));
  const clItems = (n) => (lists[n]?.id ? lists[n].items : []);
  const leaveAt = out.next && out.routes?.length ? out.routes[0].start_min : null;
  const items = timed.map((e) => {
    const t = dayEvMin(e);
    return { e, start: t.start, end: t.end, past: ended.includes(e), live: isToday && t.start <= nowMin && t.end > nowMin, read: BL.readingAt(view.rail.hours, t.start) };
  });
  const range = gridRange(items, isToday ? nowMin : null);
  const later = past ? [] : upcoming(days, selIso, 3);
  const dayLabel = isToday ? "today" : view.weekdays[view.selDate.getDay()];
  const empty = past ? (timed.length ? null : "nothing timed")
    : ahead.length ? null
    : isToday ? `${timed.length ? "nothing else today" : "nothing on today"} · free until midnight, ${span(1440 - nowMin)}`
    : `nothing on ${dayLabel}`;
  const travel = leaveAt != null && out.next ? { e: out.next, from: leaveAt } : null;

  /* the next event, in parts */
  const focus = past ? null : ahead[0] || null; // the next event, located or not (spec: first not ended)
  const fa = focus ? perEv.get(focus) : null;
  const ft = focus ? dayEvMin(focus) : null;
  const isOut = focus && out.next === focus;
  const lk = focus && (focus.location || "").trim() ? out.links(focus) : null;
  const when = focus ? (isToday ? (ft.start <= nowMin ? `now · until ${dayFmtMin(ft.end)}` : countdown(ft.start - nowMin)) : shortDay(selIso)) : "";
  // alerts on his ride lead, one row per line (up to 3); the rest wait behind "+N more today"
  const rideLines = isOut ? out.watched.map((l) => [l, out.ride.filter((al) => al.lines.includes(l))]).filter(([, als]) => als.length) : [];
  const alertLines = rideLines.slice(0, 3);
  const moreAlerts = isOut ? out.alerts.filter((al) => al.lines.some((l) => out.watched.includes(l)) && !alertLines.some(([, als]) => als.includes(al))) : [];
  const evChecks = (a) => [
    ...a.prep.map((it) => <CheckItem key={`p${it}`} itemKey={`prep:${it}`} label={it} done={done.has(`prep:${it}`)} onToggle={toggle} />),
    ...a.bring.map((it) => <CheckItem key={`b${it}`} itemKey={`bring:${it}`} label={it} done={done.has(`bring:${it}`)} onToggle={toggle} />),
    ...a.checklists.flatMap((n) => clItems(n).map((x) => <CheckItem key={`c${n}${x}`} itemKey={`cl:${n}:${x}`} label={x} done={done.has(`cl:${n}:${x}`)} onToggle={toggle} />)),
  ];
  const evNotes = (a) => [
    ...a.leave.map((it) => <div className="hx-ev-line" key={`l${it.text}`}><span className="hx-k">leave</span>{it.text}</div>),
    ...a.note.map((it) => <div className="hx-ev-line" key={`n${it.text}`}><span className="hx-k">note</span>{it.text}</div>),
  ];
  const fAct = focus ? evAct(focus, edit) : null;
  const hasRoute = isOut && out.routes?.length > 0;
  const fChecks = fa ? evChecks(fa) : [];
  const P = !focus ? null : {
    t: dayFmtMin(ft.start), when,
    name: fAct ? <button type="button" className="hx-ne-n" onClick={fAct}>{focus.name}</button> : <span className="hx-ne-n">{focus.name}</span>,
    place: lk ? <a className="hx-ne-p" href={dayMapsUrl(focus.location)} target="_blank" rel="noreferrer">{shortLoc(focus.location)}</a> : null,
    leave: hasRoute ? (
      <div className="hx-tr-row hx-tr-leave t-num">
        <span className="hx-leave-k">leave by</span>
        <span className="hx-leave-v">{dayFmtMin(out.routes[0].start_min)}</span>
        <span className="hx-leave-legs">{shownLegs(out.routes[0]).map((l, j) => <LegChip key={j} leg={l} />)}</span>
        <span className="hx-leave-d">{mins(out.routes[0].dur)}m{out.org ? ` from ${out.org.label}${out.org.trip ? ` · ${out.org.trip}` : ""}` : ""}</span>
      </div>
    ) : isOut && out.routes ? (
      <div className="hx-tr-row gt-routes-none">{out.feedsEnded ? `${out.feedsEnded.map((f) => f.feed.replace("gtfs_", "")).join(", ")} timetable ran out ${out.feedsEnded[0].ended}, router needs a re-import` : out.org?.trip ? "no timetable loaded for this trip" : "no train or bus times for this one"}</div>
    ) : null,
    checks: fChecks.length ? <div className="hx-rows hx-ne-checks">{fChecks}</div> : null,
    notes: evNotes(fa),
    // one row per affected line (bullet, short alert text); the whole text opens over the hero
    lines: isOut && isToday && out.loaded ? (
      <>
        {alertLines.length ? alertLines.map(([l, als]) => (
          <button type="button" className="hx-tr-row hx-tr-alert hx-pop-open" key={l} aria-expanded={pop === `alerts:${l}`} onClick={() => togglePop(`alerts:${l}`)}>
            <LineBullet line={l} hit />
            <span>{[...new Set(als.map((al) => alertShort(al.text)))].join(" · ")}</span>
          </button>
        )) : null}
        {out.alertsDown || !alertLines.length ? (
          <div className="hx-tr-row hx-tr-ok">
            <span className="hx-tr-bullets">{out.watched.map((l) => <LineBullet key={l} line={l} />)}</span>
            <span>{out.alertsDown ? "subway alerts are not loading" : `good service ${out.rideLabel}`}</span>
          </div>
        ) : null}
        {moreAlerts.length ? (
          <div className="hx-tr-row">
            <button type="button" className="hub-btn gt-more hx-pop-open" aria-expanded={pop === "morealerts"} onClick={() => togglePop("morealerts")}>
              {`+${moreAlerts.length} more today${alertLines.length === rideLines.length ? ", not on your ride" : ""}`}
            </button>
          </div>
        ) : null}
      </>
    ) : null,
    acts: hasRoute || lk ? (
      <div className="hx-tr-row hx-tr-acts">
        {hasRoute ? <button type="button" className="hub-btn gt-more hx-pop-open" aria-expanded={pop === "steps"} onClick={() => togglePop("steps")}>steps</button> : null}
        {isOut && out.routes?.length > 1 ? (
          <button type="button" className="hub-btn gt-more hx-pop-open" aria-expanded={pop === "routes"} onClick={() => togglePop("routes")}>
            {`other routes (${out.routes.length - 1})`}
          </button>
        ) : null}
        {lk ? (
          <span className="gt-btns">
            {lk.uber ? <a className="gt-btn" href={lk.uber} target="_blank" rel="noreferrer">uber</a> : null}
            {lk.lyft ? <a className="gt-btn" href={lk.lyft} target="_blank" rel="noreferrer">lyft</a> : null}
            {lk.empower ? <a className="gt-btn" href={lk.empower} target="_blank" rel="noreferrer">empower</a> : null}
            <a className="gt-btn" href={lk.transit} target="_blank" rel="noreferrer">transit</a>
          </span>
        ) : null}
      </div>
    ) : null,
  };
  const nextUp = later.length ? (
    <div className="hx-nextup">
      <h3 className="hx-h">next up</h3>
      {later.map((x) => (
        <button type="button" className="hx-nextup-li" key={`${x.iso}${x.e.name}${x.t.start}`} onClick={() => onSelectDay(x.iso)}>
          <span className="hx-nextup-d t-num">{shortDay(x.iso)}</span>
          <span className="hx-nextup-t t-num">{dayFmtMin(x.t.start)}</span>
          <span className="hx-nextup-n">{x.e.name}</span>
          <span className="hx-nextup-p">{shortLoc(x.e.location).split(",")[0]}</span>
        </button>
      ))}
    </div>
  ) : null;
  const detail = P ? (
    <div className="hx-next-ev hx-tr">
      <div className="hx-tr-row hx-tr-ev">
        <span className="hx-ne-t t-num">{P.t}</span>
        {P.name}
        {P.place}
        <span className="hx-ne-c t-num">{P.when}</span>
      </div>
      {P.leave}{P.lines}{P.acts}{P.notes}{P.checks}
    </div>
  ) : nextUp;

  /* prep, and to do: every row shown */
  const kept = keptDone.filter((k) => !due.tasks.some((t) => t.id === k.id));
  const overdueT = (t) => !t.done && t.due_target && BL.taskDay(t) < tIso;
  const nOver = due.tasks.filter(overdueT).length + due.cards.filter((c) => c.status === "overdue").length;
  const nDue = due.tasks.length + due.cards.length;
  const overduePill = (t) => {
    const days = BL.dayOffset(BL.taskDay(t), tIso);
    return days >= 30 ? <span className="hub-pill">{days}d overdue</span> : <span className="hub-pill is-alert">overdue</span>;
  };
  // grouped under small heads (prep, for the weather, pack, daily) instead of a source pill per row
  const bringRow = (it) => <CheckItem key={`b${it.label}`} itemKey={`bring:${it.label}`} label={it.label} done={done.has(`bring:${it.label}`)} onToggle={toggle} />;
  const group = (k, head, rows) => (rows.length ? [<div className="hx-grp" key={k}><h4 className="hx-sub">{head}</h4>{rows}</div>] : []);
  // a past day reads back what was saved for it, every event's items, nothing to tick
  const keptRow = (it) => <div className="tb-li" key={it}><span className="tb-check-text">{it}</span></div>;
  const prepRows = past ? [
    ...group("prep", "prep", view.prepItems.map(keptRow)),
    ...group("pack", "pack", view.bringItems.map((b) => keptRow(b.label))),
  ] : [
    ...group("prep", "prep", dayPrep.map((it) => <CheckItem key={`p${it}`} itemKey={`prep:${it}`} label={it} done={done.has(`prep:${it}`)} onToggle={toggle} />)),
    ...group("wx", "for the weather", dayBring.filter((it) => it.weather).map(bringRow)),
    ...group("pack", "pack", dayBring.filter((it) => !it.weather).map(bringRow)),
    ...group("daily", "daily", clItems("Daily").map((t) => <CheckItem key={`d${t}`} itemKey={`cl:Daily:${t}`} label={t} done={done.has(`cl:Daily:${t}`)} onToggle={toggle} />)),
  ];
  // later events' leave / note lines and ticks: one entry in the prep heading row (a busy day has
  // no spare row at 1280x768), each event's group in a pop
  const laterEvs = past ? [] : ahead.filter((e) => e !== focus).map((e) => {
    const a = perEv.get(e);
    return { e, head: `${dayFmtMin(dayEvMin(e).start)} ${e.name}`, rows: [...evNotes(a), ...evChecks(a)] };
  }).filter((x) => x.rows.length);
  const dueTasks = due.tasks.slice().sort((a, b) => Number(overdueT(b)) - Number(overdueT(a)));
  const todoRows = [
    ...dueTasks.map((t, i) => (
      <DueRow key={t.id != null ? `t${t.id}` : `t${i}`} label={t.title || t.name} done={t.done}
        pill={!t.done && overdueT(t) ? overduePill(t) : null} onToggle={t.done ? undefined : () => completeTask(t)} />
    )),
    ...due.cards.map((c, i) => (
      <DueRow key={`c${i}`} label={c.name} done={done.has(`due-card:${c.name}`)} onToggle={() => toggle(`due-card:${c.name}`)}
        pill={<span className={`hub-pill ${c.status === "overdue" ? "is-alert" : "is-warn"}`}>{c.status === "overdue" ? "overdue" : "today"}</span>} />
    )),
    ...kept.map((k) => <DueRow key={`k${k.id}`} label={k.title} done />),
  ];
  const prepTitle = out.next ? "before you leave" : isToday ? "before you go out" : "prep";
  const prepBy = leaveAt != null ? `by ${dayFmtMin(leaveAt)}` : "";
  const evHas = evPrep.size + evBring.size > 0; // some event today carries prep, shown in its own row
  const np = past || evHas ? null : view.nextPrep; // the next day this week with prep on its calendar
  const npDay = np ? (isToday && np.d === 1 ? "tomorrow" : shortDay(view.BL.addDays(selIso, np.d))) : "";
  const prepBody = prepRows.length ? prepRows
    : <div className="hx-quiet">{past ? "nothing was saved" : evHas ? "nothing else to prep or pack" : "nothing to prep or pack"}{np ? ` · ${npDay}: ${np.prep.join(", ")}` : ""}</div>;
  const todoCount = <span className={`hx-n t-num${nOver ? " is-alert" : ""}`}>{!nDue ? "" : nOver === nDue ? `${nOver} overdue` : `${nDue}${nOver ? ` · ${nOver} overdue` : ""}`}</span>;
  // tasks and card payments due in the next 14 days: one line in the hero (the nearest, so a busy
  // day still fits the first screen), the whole list with descriptions in a pop
  const soonWhen = (x) => (!isToday ? shortDay(view.BL.addDays(selIso, x.d)) : x.d === 1 ? "tomorrow" : `in ${x.d}d`);
  const soonRows = view.soon.map((x) => {
    const head = <><span className="tb-check-text">{x.label}</span><span className="hx-soon-d t-num">{soonWhen(x)}</span></>;
    return x.desc ? (
      <details className="hx-soon" key={x.key}><summary className="tb-li hx-soon-li">{head}</summary><div className="hx-soon-desc">{x.desc}</div></details>
    ) : <div className="tb-li hx-soon-li" key={x.key}>{head}</div>;
  });
  // a heading row's one-line entry: label, the first item, then '+N more' / 'details' opening pop k
  const headLine = (k, label, name, n, open, when) => (
    <div className="hx-soon-line">
      <span className="hx-sub">{label}</span>
      <span className="hx-soon-n">{name}</span>
      {when ? <span className="hx-soon-d t-num">{when}</span> : null}
      {open ? (
        <button type="button" className="hub-btn hx-sub-more hx-pop-open" aria-expanded={pop === k} onClick={() => togglePop(k)}>
          {n > 1 ? `+${n - 1} more` : "details"}
        </button>
      ) : null}
    </div>
  );
  const laterLine = laterEvs.length ? headLine("later", "later", laterEvs[0].head, laterEvs.length, true) : null;
  const s0 = past ? null : view.soon[0];
  const soonOpen = s0 && (view.soon.length > 1 || s0.desc);
  const soonLine = s0 ? headLine("soon", "coming up", s0.label, view.soon.length, soonOpen, soonWhen(s0)) : null;
  const todoBody = todoRows.length ? todoRows : <div className="hx-quiet">nothing due{isToday ? " today" : ""}</div>;
  const prepSec = (
    <section className="hx-part hx-prep" aria-label={prepTitle}>
      <div className="hx-part-head"><h3 className="hx-h">{prepTitle}<span className="hx-n t-num">{prepBy}</span></h3>{laterLine}</div>
      <div className="hx-rows is-list">{prepBody}</div>
    </section>
  );
  const todoSec = (
    <section className="hx-part hx-todo" aria-label="to do">
      <div className="hx-part-head"><h3 className="hx-h">to do{todoCount}</h3>{soonLine}</div>
      <div className="hx-rows is-list">{todoBody}</div>
    </section>
  );

  /* head pieces */
  const wd = view.weekdays[view.selDate.getDay()];
  const off = BL.dayOffset(tIso, selIso);
  const title = (
    <div className="hx-title">
      <h2 className="hx-wd">{wd}</h2>
      <span className="hx-date t-num">
        {view.months[view.selDate.getMonth()]} {view.selDate.getDate()}
        <span className="hx-clock">{isToday ? dayFmtMin(nowMin) : off > 0 ? (off === 1 ? "tomorrow" : `in ${off} days`) : off === -1 ? "yesterday" : `${-off} days ago`}</span>
      </span>
    </div>
  );
  const strip = <div className="hx-strip"><WeekStrip view={view} onSelectDay={onSelectDay} /></div>;
  const dayTools = (
    <div className="hx-daytools">
      <span className="hx-n t-num">{timed.length ? `${timed.length} ${timed.length === 1 ? "event" : "events"}${ended.length && isToday ? `, ${ended.length} done` : ""}` : "no timed events"}</span>
      {allDay.map((e, i) => {
        const st = e.color ? { "--ev-c": e.color, "--ev-ink": window.eventInk(e.color) } : undefined;
        // only calendar events open the editor (as Schedule.jsx); a trip chip is a label
        return e.sub === "cal"
          ? <button type="button" key={i} className={`hx-chip${e.color ? " tinted" : ""}${e.done ? " done" : ""}`} style={st} onClick={() => edit(e)}>{e.name}</button>
          : <span key={i} className={`hx-chip is-label${e.color ? " tinted" : ""}${e.done ? " done" : ""}`} style={st}>{e.name}</span>;
      })}
      <button type="button" className="hub-btn hx-add" onClick={() => setModal({ mode: "create", date: selIso })}>+ add</button>
    </div>
  );
  const grid = <DayGrid items={items} range={range} isToday={isToday} nowMin={nowMin} onEdit={edit} empty={empty} travel={travel} night={W.night} leaveAt={leaveAt} />;
  const popLine = pop?.startsWith("alerts:") ? pop.slice(7) : null;
  const alertRow = (al, i) => (
    <div className="gt-alert" key={i}>
      <span className="gt-alert-lines">{al.lines.filter((l) => out.watched.includes(l)).map((l) => <LineBullet key={l} line={l} hit={out.ride.includes(al)} />)}</span>
      <span className="gt-alert-text">{al.starts ? <span className="gt-alert-when">from {out.startLabel(al.starts)}: </span> : null}{al.text}</span>
    </div>
  );
  const D = { title, strip, dayTools, grid, detail, prepSec, todoSec, onSelectDay, W };

  // the open pop's title and body, or null when its content has gone (then it closes)
  const popFor = (k) => {
    const hit = popLine && isOut ? alertLines.find(([l]) => l === popLine) : null;
    if (hit) return { title: `${popLine} alerts, during your ride ${out.rideLabel}`, body: hit[1].map(alertRow) };
    if (k === "hours" && view.rail.hours.length) return { title: `by the hour, ${isToday ? "today" : shortDay(selIso)}`, wide: true,
      body: <WxDay W={W} hours={view.rail.hours} nowH={isToday ? now.getHours() : null} /> };
    if (k === "morealerts" && isOut && moreAlerts.length) return { title: "more alerts today", body: moreAlerts.map(alertRow) };
    if (k === "soon" && soonOpen) return { title: "coming up, next 14 days", body: <div className="hx-soon-list">{soonRows}</div> };
    if (k === "later" && laterEvs.length) return { title: isToday ? "later today" : `later, ${shortDay(selIso)}`,
      body: <div className="hx-soon-list">{laterEvs.flatMap((x, i) => group(`ev${i}`, x.head, x.rows))}</div> };
    if (k === "steps" && hasRoute) return { title: `steps, leave ${dayFmtMin(out.routes[0].start_min)}`,
      body: <RouteSteps it={out.routes[0]} place={shortLoc(focus.location).split(",")[0]} /> };
    if (k === "routes" && isOut && out.routes?.length > 1) return { title: "other routes",
      body: <div className="gt-routes-more">{out.routes.slice(1).map((it, i) => (
        <div className="gt-route" key={i}>
          <span className="gt-route-t t-num">{dayFmtMin(it.start_min)}</span>
          <span className="gt-route-legs">{shownLegs(it).map((l, j) => <LegChip key={j} leg={l} />)}</span>
          <span className="gt-route-dur t-num">{it.end_min != null ? `arrive ${dayFmtMin(it.end_min)} · ` : ""}{mins(it.dur)}m</span>
        </div>
      ))}</div> };
    return null;
  };
  const pp = pop ? popFor(pop) : null;
  useEffect(() => { if (pop && !pp) setPop(null); }, [pop, !pp]);
  const EventModalCmp = window.EventModal;
  return (
    <div className="hx hx-o-e">
      {narrow ? <PhoneStack D={D} /> : <LayoutE D={D} />}
      {pp ? <Pop key={pop} title={pp.title} wide={pp.wide} onClose={() => setPop(null)}>{pp.body}</Pop> : null}
      {modal && EventModalCmp ? <EventModalCmp modalState={modal} onClose={() => setModal(null)} onRefresh={onRefresh} /> : null}
    </div>
  );
}

function LayoutE({ D }) {
  const { W } = D;
  return (
    <div className="hx-e">
      <section className="hx-e-day" aria-label="the day">
        <header className="hx-head">{D.title}{D.strip}</header>
        {D.dayTools}
        {D.grid}
      </section>
      <section className="hx-e-side" aria-label="weather, next event, prep and to do">
        <WxNow W={W} className="is-big" />
        <WxCond W={W} />
        <WxHours W={W} />
        <WxWeek W={W} onSelectDay={D.onSelectDay} />
        {D.detail}
        {D.prepSec}
        {D.todoSec}
      </section>
    </div>
  );
}

function PhoneStack({ D }) {
  const { W } = D;
  return (
    <>
      {/* now-conditions in the head, so the weather is on the first phone screen beside the day */}
      <header className="hx-head">{D.title}<WxNow W={W} /><WxCond W={W} />{D.strip}</header>
      <section className="hx-ph-day" aria-label="the day">
        {D.dayTools}
        {D.grid}
        {D.detail}
      </section>
      <section className="hx-ph-wx" aria-label="weather">
        <WxHours W={W} />
        <WxWeek W={W} onSelectDay={D.onSelectDay} />
      </section>
      {D.prepSec}
      {D.todoSec}
    </>
  );
}

window.TodayHero = TodayHero;
