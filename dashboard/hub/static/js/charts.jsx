// Shared Hub charts: one component per chart type, used by every page that shows that type.
// Contract (how a chart type gets here and how pages use it): dashboard/CLAUDE-blueprints.md "Charts".
// A chart type with no component yet gets one in the job that first designs or redesigns it on any page.
(() => {
  window.HubCharts = window.HubCharts || {};

  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const DAY_MS = 864e5;
  const ms = d => Date.parse(`${d}T00:00:00Z`);
  const addDays = (d, n) => new Date(ms(d) + n * DAY_MS).toISOString().slice(0, 10);
  const dayNum = (a, b) => Math.round((ms(b) - ms(a)) / DAY_MS);
  const say = d => `${MON[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}`;
  const clamp = n => Math.max(0, Math.min(100, n));
  const todayISO = () => { const t = new Date(); return new Date(t.getTime() - t.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };

  /* Bar track: a length read against a full width. The track is the scale, the bar is the amount.
     tone: a colour token name (good, warn, alert); default is the accent.
     color: any CSS colour for one bar (a row's own colour); beats tone. barClass adds the page's own class to the bar.
     end: the bar grows from the right edge, for the left half of a two-sided (mirrored) pair.
     className: extra class on the track, for a page's own height or ground.
     decorative: the track is hidden from assistive tech (its number is written beside it).
     start: the bar begins at this value instead of 0, so it spans start to value (a range, as a day's low to high).
     open: a hatched piece after the bar, sized against max, for the still-open part of an amount. */
  function BarTrack({ value, max, tone, end, className, decorative, start, open, color, barClass }) {
    const at = v => max > 0 && Number.isFinite(v) ? clamp((v / max) * 100 || 0) : 0;   // a held figure is Infinity: no bar, not a full one
    const from = start > 0 ? at(start) : 0;
    const hasOpen = open > 0;
    return (
      <div className={`hub-track${end ? " is-end" : ""}${className ? ` ${className}` : ""}`} aria-hidden={decorative ? "true" : undefined}>
        {value > 0 || !hasOpen ? (
          <span className={`hub-bar${barClass ? ` ${barClass}` : ""}`} style={{ ...(from ? { marginLeft: `${from}%` } : null), width: `${Math.max(0, at(value) - from)}%`, ...(color ? { background: color } : tone ? { background: `var(--${tone})` } : null) }} />
        ) : null}
        {hasOpen ? <span className="hub-bar hub-bar-open" style={{ width: `${at(open)}%` }} /> : null}
      </div>
    );
  }
  window.HubCharts.BarTrack = BarTrack;

  /* Share strip: one strip split into a piece per part. Pieces are sized against max (default: their
     own sum, so the strip is full); a max above the sum leaves the remainder empty, as "points short of 100".
     A part with a tone wears that colour token; one without steps down in strength from the accent.
     className: extra class on the strip, for a page's own height or marker.
     A part with open: true is drawn hatched, for time or amount that is cut or still open. */
  function ShareStrip({ parts, max, className }) {
    const sum = parts.reduce((s, p) => s + (p.value || 0), 0);
    const whole = max > 0 ? max : sum;
    const label = parts.map(p => `${p.label} ${p.value}`).join(", ");
    return (
      <div className={`hub-parts${className ? ` ${className}` : ""}`} role="img" aria-label={label}>
        {parts.filter(p => p.value > 0).map((p, i) => (
          <i key={p.label + i} className={`hub-parts-seg${p.open ? " is-open" : ""}`} title={`${p.label}: ${p.value}`}
            style={{ width: `${whole > 0 ? clamp((p.value / whole) * 100) : 0}%`,
              ...(p.tone ? { background: `var(--${p.tone})` } : { "--o": Math.max(0.25, 1 - i * 0.11).toFixed(2) }) }} />
        ))}
      </div>
    );
  }
  window.HubCharts.ShareStrip = ShareStrip;

  /* Interval track: one estimate with its range on a shared scale, and a reference tick every row shares.
     value: the dot (the estimate). lo, hi: the band around it (a 95% range). mark: a thin full-height tick
     (the overall rate the rows are read against). All against max (default 1).
     title: the hover text, which carries the numbers. className: the page's own class on the track. */
  function IntervalTrack({ value, lo, hi, mark, max = 1, title, className }) {
    const at = v => max > 0 && Number.isFinite(v) ? clamp((v / max) * 100 || 0) : 0;   // a held figure is Infinity: no bar, not a full one
    return (
      <span className={`hub-iv${className ? ` ${className}` : ""}`} title={title}>
        {mark != null ? <i className="hub-iv-mark" style={{ left: `${at(mark)}%` }} /> : null}
        <i className="hub-iv-band" style={{ left: `${at(lo)}%`, width: `${Math.max(0, at(hi) - at(lo))}%` }} />
        <i className="hub-iv-dot" style={{ left: `${at(value)}%` }} />
      </span>
    );
  }
  window.HubCharts.IntervalTrack = IntervalTrack;

  const BOX = (
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5zM3.5 7.5 12 12l8.5-4.5M12 12v9" /></svg>
  );

  /* Order track: one open order on a date rail. ordered, etaA, etaB, today are YYYY-MM-DD strings
     (etaA and etaB may be missing); late is the page's call. axis {from, to} is shared by every track on a
     page so they line up; default is ordered minus 4 days to today plus 14.
     motion "first-paint": the fill grows and the parcel slides from Ordered to today once, then bobs;
     anything else draws it still. Reduced motion turns it all off in CSS. */
  function OrderTrack({ ordered, etaA, etaB, today, late, axis, motion }) {
    today = today || todayISO();
    // The Ordered pill and the Today label share the lower lane; a few days apart they overlap, and where
    // depends on the track's width. Measure after layout and drop the Today label (the parcel marks today).
    const ref = React.useRef(null);
    // once the draw-in has played it stays played: a parent that reorders its cards moves this node, and a moved
    // node restarts its CSS animations, so every card open redrew the bar for a second after the card settled
    const [played, setPlayed] = React.useState(false);
    React.useLayoutEffect(() => {
      const el = ref.current;
      if (!el) return;
      const fit = () => {
        const o = el.querySelector(".hub-ot-pill.is-below"), n = el.querySelector(".hub-ot-pill.is-now");
        if (!o || !n) return;
        n.style.visibility = "";
        const a = o.getBoundingClientRect(), b = n.getBoundingClientRect();
        const hit = a.left < b.right + 4 && b.left < a.right + 4 && a.top < b.bottom && b.top < a.bottom;
        n.style.visibility = hit ? "hidden" : "";
      };
      fit();
      const ro = new ResizeObserver(fit);
      ro.observe(el);
      return () => ro.disconnect();
    });
    if (!ordered) {
      return (
        <div className="hub-ot-tl">
          <span className="hub-ot-rail is-empty" />
          <span className="hub-ot-pill is-mid">No order date on file</span>
        </div>
      );
    }
    // the track starts on the order day (mark 2026-11-30-095430 #2: a shared axis put a 1-day-old order in the last 10%)
    // and ends two days past the later of today and the due date; with no due date, two weeks past today
    const a0 = axis ? axis.from : ordered;
    const a1 = axis ? axis.to : etaB && etaB > today ? addDays(etaB, 2) : addDays(today, etaB ? 2 : 14);
    const span = Math.max(1, dayNum(a0, a1));
    const x = d => `${clamp((dayNum(a0, d) / span) * 100)}%`;
    const w = (d1, d2) => `${clamp((Math.max(dayNum(d1, d2), 0.6) / span) * 100)}%`;
    const tone = late ? " is-late" : "";
    const fillEnd = late && etaB ? etaB : today;
    const range = etaA ? (etaB && etaB !== etaA ? `${say(etaA)} to ${say(etaB)}` : say(etaA)) : "";
    return (
      <div ref={ref} className={`hub-ot-tl${motion === "first-paint" ? " is-motion" : ""}${played ? " is-played" : ""}`}
        onAnimationEnd={played ? undefined : (e) => { if (e.animationName === "hub-ot-grow") setPlayed(true); }}>
        <span className="hub-ot-rail" />
        {etaA ? <i className={`hub-ot-due${tone}`} style={{ left: x(etaA), width: w(etaA, etaB || etaA) }} /> : null}
        <i className="hub-ot-fill" style={{ left: x(ordered), width: w(ordered, fillEnd) }} />
        {late && etaB ? <i className="hub-ot-over" style={{ left: x(etaB), width: w(etaB, today) }} /> : null}
        <i className="hub-ot-start" style={{ left: x(ordered) }} />
        <span className={`hub-ot-puck${tone}`} style={{ left: x(today), "--from": x(ordered) }}>{BOX}</span>
        <span className="hub-ot-pill is-below" style={{ left: x(ordered), transform: parseFloat(x(ordered)) > 50 ? "translateX(calc(-100% + 6px))" : undefined }}>{`Ordered ${say(ordered)}`}</span>
        {etaA ? <span className={`hub-ot-pill${tone}`} style={{ left: x(etaA) }}>{`Due ${range}`}</span> : null}
        {/* near the start the label sits right of the parcel, or it runs off the track's left edge */}
        <span className={`hub-ot-pill is-now${tone}${etaA ? "" : " is-top"}`} style={{ left: x(today), transform: parseFloat(x(today)) < 15 ? "translateX(16px)" : undefined }}>Today</span>
      </div>
    );
  }
  window.HubCharts.OrderTrack = OrderTrack;

  /* Month ribbon: a day-by-month calendar heatmap, one row per month, one cell per day, the month's answer at the row end.
     days: [{d: "YYYY-MM-DD", kind, price, tip}] for every day shown. kind "p" is priced and tinted by its step; the three
     empty fills are "nf" (searched, nothing returned: outlined), "ns" (not searched: dashed warn outline) and "yet"
     (beyond what can be priced yet: hatched, not pickable).
     months: {"YYYY-MM": {markDate, partial}}; markDate is that month's cheapest day and wears the ring.
     steps: five ascending cut points; a price at or below steps[0] is step 0 (strongest), above steps[4] step 5 (faintest).
     An empty steps array puts every priced day on step 0. The legend prints the cut points.
     end(monthKey): the row-end node, which the page fills with its own text. endHead: its column heading.
     selected: a date; onPick(date): click or Enter. label: the group's accessible name.
     Each Monday-start week's cheapest priced day wears a dot. Arrows move across days (left, right) and months (up, down). */
  const STEP_A = [1, 0.76, 0.56, 0.38, 0.22, 0.1];
  const usd0 = n => `$${Math.round(n).toLocaleString("en-US")}`;
  const MON_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function MonthRibbon({ days, months, steps, end, endHead, selected, onPick, label }) {
    const cuts = steps || [];
    const stepOf = p => cuts.filter(c => p > c).length; // strict: repeated cuts at the minimum keep it on step 0
    const rows = [];
    days.forEach(x => {
      const k = x.d.slice(0, 7);
      if (!rows.length || rows[rows.length - 1].k !== k) rows.push({ k, days: [] });
      rows[rows.length - 1].days.push(x);
    });
    const wkMin = {};
    days.forEach(x => {
      if (x.kind !== "p") return;
      const w = addDays(x.d, -((new Date(ms(x.d)).getUTCDay() + 6) % 7));
      if (!wkMin[w] || x.price < wkMin[w].price) wkMin[w] = x;
    });
    const wk = new Set(Object.keys(wkMin).map(w => wkMin[w].d));
    const nav = days.filter(x => x.kind !== "yet").map(x => x.d);
    const [cur, setCur] = React.useState(null);
    const ref = React.useRef(null);
    const focusD = React.useRef(null);
    const here = nav.includes(cur) ? cur : nav.includes(selected) ? selected : nav[0];
    React.useEffect(() => {
      if (focusD.current && ref.current) {
        const b = ref.current.querySelector(`[data-d="${focusD.current}"]`);
        focusD.current = null;
        if (b) b.focus();
      }
    });
    const onKey = e => {
      const i = nav.indexOf(e.target.dataset.d);
      let to = null;
      if (i < 0) return;
      if (e.key === "ArrowLeft") to = nav[i - 1];
      else if (e.key === "ArrowRight") to = nav[i + 1];
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        const r = rows.findIndex(m => m.k === nav[i].slice(0, 7)) + (e.key === "ArrowUp" ? -1 : 1);
        const m = rows[r];
        if (m) {
          const want = nav[i].slice(8);
          const ok = m.days.filter(x => x.kind !== "yet");
          // no such day: a month that starts later lands on its first day, one that ends sooner on its last
          to = (ok.find(x => x.d.slice(8) === want) || (ok.length && want < ok[0].d.slice(8) ? ok[0] : ok[ok.length - 1]))?.d;
        }
      } else return;
      e.preventDefault();
      if (to) { focusD.current = to; setCur(to); }
    };
    const legendItems = cuts.length === 5  // [step, label]: each swatch names its top; a repeated cut is a step no price lands on
      ? cuts.map((c, i) => [i, (i === 0 ? "up to " : "") + usd0(c)]).filter(([i]) => i === 0 || cuts[i - 1] < cuts[i]).concat([[5, `over ${usd0(cuts[4])}`]])
      : [[0, "priced"]];
    return (
      <div className="hub-mr" ref={ref}>
        <div className="hub-mr-row is-head" aria-hidden="true">
          <span />
          <span className="hub-mr-days">{[1, 8, 15, 22, 29].map(n => <i key={n} style={{ gridColumn: n }}>{n}</i>)}</span>
          <span className="hub-mr-end">{endHead || ""}</span>
        </div>
        <div role="group" aria-label={label || "Price by day"} onKeyDown={onKey}>
          {rows.map((m, ri) => {
            const mo = +m.k.slice(5, 7) - 1;
            const info = (months?.[m.k]) || {};
            return (
              <div className="hub-mr-row" key={m.k}>
                <span className="hub-mr-n" title={`${MON_LONG[mo]} ${m.k.slice(0, 4)}`}>{MON[mo]}{ri === 0 || mo === 0 ? <small>{m.k.slice(0, 4)}</small> : null}</span>
                <span className="hub-mr-days">
                  {m.days.map(x => {
                    const kind = x.kind || "yet";
                    const mark = kind === "p" && info.markDate === x.d;
                    const mods = (kind === "p" ? "" : ` is-${kind}`) + (mark ? " is-mon" : wk.has(x.d) ? " is-wk" : "") + (x.d === selected ? " is-sel" : "");
                    const st = { gridColumn: +x.d.slice(8) };
                    if (kind === "p") st["--a"] = STEP_A[Math.min(5, stepOf(x.price))];
                    return (
                      <button type="button" className={`hub-heat-cell hub-mr-cell${mods}`} key={x.d} data-d={x.d} style={st} title={x.tip} aria-label={x.tip}
                        aria-pressed={x.d === selected} disabled={kind === "yet"} tabIndex={x.d === here ? 0 : -1}
                        onClick={() => { setCur(x.d); if (onPick) onPick(x.d); }} />
                    );
                  })}
                </span>
                <span className="hub-mr-end">{end ? end(m.k) : null}</span>
              </div>
            );
          })}
        </div>
        <div className="hub-mr-key">
          <span className="hub-mr-ramp">
            {legendItems.map(([i, t]) => <span className="hub-mr-k" key={i}><i className="hub-mr-sw" style={{ "--a": STEP_A[i] }} />{t}</span>)}
          </span>
          <span className="hub-mr-ramp">
            <span className="hub-mr-k"><i className="hub-mr-sw is-nf" />no fare returned</span>
            <span className="hub-mr-k"><i className="hub-mr-sw is-ns" />not searched</span>
            <span className="hub-mr-k"><i className="hub-mr-sw is-yet" />no fares yet</span>
            <span className="hub-mr-k"><i className="hub-mr-sw is-mon" style={{ "--a": 1 }} />cheapest of month</span>
            <span className="hub-mr-k"><i className="hub-mr-sw is-wk" style={{ "--a": 0.56 }} />cheapest of week</span>
          </span>
        </div>
      </div>
    );
  }
  window.HubCharts.MonthRibbon = MonthRibbon;
})();
