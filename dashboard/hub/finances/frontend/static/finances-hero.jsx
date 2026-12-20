/* finances-hero.jsx: the Earnings Overview hero, "Every week, down to its shifts".
   A React port of heroShifts / fillShifts and the L helpers from the approved Workbench
   preview (data/workbench/options/finance-hub-hero/assets/render.js, read only). The year
   line, one column per Sunday-ending pay week stacked by source, the picked week's stub
   inspector, and the week opened down to its shift lines. Shifts ride on /api/earnings
   (row.shifts), so the hero needs no second request. Assigns U.EarningsHero. */
(() => {
  const { useState, useEffect, useRef } = React;
  const U = window.FinancesUI;

  // fixed series order (finances.css --series-1..3 validated palette); unemployment is the hatched neutral
  const SRC = [
    { k: "juniper-and-co", t: "Juniper & Co", c: "var(--series-1)" },
    { k: "isshiki-loulou", t: "Isshiki LouLou", c: "var(--series-2)" },
    { k: "isshiki-salud-soho", t: "Isshiki Salud SoHo", c: "var(--series-3)" },
    { k: "nys-unemployment", t: "NYS unemployment", c: "var(--series-4)" },
  ];
  const isHx = k => k === "nys-unemployment";
  const MON = U.MONTH_ABBR;
  const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const money = U.moneyC;
  const sum = a => a.reduce((x, y) => x + y, 0);
  const pct = v => `${(+v).toFixed(2)}%`;
  const day = iso => { const p = String(iso).slice(0, 10).split("-"); return `${MON[+p[1] - 1]} ${+p[2]}`; };
  const span = (a, b) => { const x = day(a), y = day(b); return x.split(" ")[0] === y.split(" ")[0] ? `${x} to ${y.split(" ")[1]}` : `${x} to ${y}`; };
  const addDays = (s, n) => { const d = new Date(`${s}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const dow = d => DOW[new Date(`${d}T12:00:00Z`).getUTCDay()];
  const ord = k => k + (k % 10 === 1 && k % 100 !== 11 ? "st" : k % 10 === 2 && k % 100 !== 12 ? "nd" : k % 10 === 3 && k % 100 !== 13 ? "rd" : "th");

  // One slot per Sunday-ending week from the year's first Sunday to the last pay week;
  // a stub lands on the week its period_end rounds to (Isshiki's two-week stubs on their end week).
  function weeks(earnings, lastEnd) {
    const year = lastEnd.slice(0, 4), jan1 = new Date(`${year}-01-01T12:00:00Z`);
    const first = addDays(`${year}-01-01`, (7 - jan1.getUTCDay()) % 7), t0 = Date.parse(`${first}T12:00:00Z`);
    const at = iso => Math.round((Date.parse(`${iso}T12:00:00Z`) - t0) / 864e5 / 7);
    const n = at(lastEnd) + 1, w = [];
    for (let i = 0; i < n; i++) w.push({ end: addDays(first, i * 7), parts: [], net: 0, hours: 0 });
    earnings.filter(e => e.period_end >= `${year}-01-01` && e.net > 0).forEach(e => {
      const i = at(e.period_end);
      if (i < 0 || i >= n) return;
      w[i].parts.push(e); w[i].net += e.net; w[i].hours += e.hours || 0;
    });
    return w;
  }
  const bySrc = (parts, f) => { const o = {}; parts.forEach(e => { const v = f(e); if (v) o[e.source] = (o[e.source] || 0) + v; }); return o; };

  const LROWS = [{ k: "wages", t: "Wages" }, { k: "benefit", t: "Benefit" }, { k: "card", t: "Card tips" },
    { k: "cash", t: "Cash tips" }, { k: "withheld", t: "Withheld" }, { k: "net", t: "Take-home" }];
  function stubParts(e) {
    const ben = e.source_type === "benefits", cc = e.cc_tips_net || 0, cash = e.cash_tips || 0;
    return { wages: ben ? 0 : (e.wages != null ? e.wages : e.gross - cc - cash), benefit: ben ? e.gross : 0,
      card: cc, cash, withheld: e.tax_withheld || 0, net: e.net, gross: e.gross };
  }
  // per row: total, split by source, and where its bar starts (the stub as a running sum, then withheld off the gross)
  function inspRows(x) {
    const tot = {}, by = {};
    LROWS.concat([{ k: "gross" }]).forEach(r => { tot[r.k] = 0; by[r.k] = {}; });
    x.parts.forEach(e => { const p = stubParts(e); Object.keys(p).forEach(k => { tot[k] += p[k]; if (p[k]) by[k][e.source] = (by[k][e.source] || 0) + p[k]; }); });
    let at = 0; const start = {};
    ["wages", "benefit", "card", "cash"].forEach(k => { start[k] = at; at += tot[k]; });
    start.withheld = tot.gross - tot.withheld; start.net = 0;
    return { tot, by, start };
  }
  const shiftsOf = x => x.parts.flatMap(e => e.shifts || [])
    .sort((a, b) => ((a.clock_in || a.shift_date) < (b.clock_in || b.shift_date) ? -1 : 1));
  function clock(s) {
    if (!s) return null;
    const h = +s.slice(11, 13), m = s.slice(14, 16);
    return { h: h + +m / 60, d: s.slice(0, 10), t: `${h % 12 || 12}:${m}${h < 12 ? "a" : "p"}` };
  }
  function shiftSpan(x) {
    const a = clock(x.clock_in), b = clock(x.clock_out);
    if (!a || !b) return null;
    let a0 = a.h, b0 = b.h + (b.d > a.d ? 24 : 0);
    if (a0 < 6) { a0 += 24; b0 += 24; }   // a start after midnight belongs at the right end of the night
    return { a: a0, b: b0, t: `${a.t} to ${b.t}` };
  }

  const Segs = ({ by, total, row }) => SRC.filter(s => by[s.k]).map(s => (
    <i key={s.k} className={`fin-h-sg${isHx(s.k) ? " fin-h-hx" : ""}`}
       style={row ? { "--c": s.c, flexGrow: by[s.k].toFixed(2) } : { "--c": s.c, "--p": pct(by[s.k] / total * 100) }} />
  ));
  const Chev = ({ d }) => <svg className="fin-h-g" viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;

  function EarningsHero({ earnings, totals }) {
    const ready = earnings && totals?.pay?.period_end;
    const W = ready ? weeks(earnings, totals.pay.period_end) : [];
    const n = W.length;
    const [sel, setSel] = useState(null);
    const [enter, setEnter] = useState(true);
    const [tip, setTip] = useState(null);
    const colsRef = useRef(null), focusNext = useRef(false);
    const i = sel == null ? n - 1 : Math.max(0, Math.min(n - 1, sel));

    // one entrance on first draw only; dropped after it plays so re-showing the tab never replays it
    useEffect(() => { if (!ready) return; const t = setTimeout(() => setEnter(false), 1600); return () => clearTimeout(t); }, [ready]);
    useEffect(() => {
      if (!focusNext.current) return;
      focusNext.current = false;
      colsRef.current?.querySelector(`[data-wk="${i}"]`)?.focus();
    }, [i]);

    if (!ready) return <section className="hub-th3p-surface hub-th3p-hero fin-h-hero is-loading"><p className="figs-loading">loading...</p></section>;
    if (!n) return <section className="hub-th3p-surface hub-th3p-hero fin-h-hero"><p className="fin-h-hint">No pay weeks this year yet.</p></section>;

    const pick = (j, focus) => { focusNext.current = !!focus; setSel(Math.max(0, Math.min(n - 1, j))); };
    const onKey = e => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      pick(i + (e.key === "ArrowLeft" ? -1 : 1), true);
    };
    const onOver = e => {
      const m = e.target.closest?.("[data-tip]");
      if (!m) return setTip(null);
      const r = m.getBoundingClientRect();
      setTip({ text: m.dataset.tip, x: r.left + r.width / 2, y: r.top });
    };

    const max = Math.max(...W.map(x => x.net), 1);
    const best = W.reduce((b, x, j) => (x.net > W[b].net ? j : b), 0);
    const scale = Math.max(...W.map(x => sum(x.parts.map(e => e.gross))), 1);
    const ytd = totals.ytd || {};
    const year = totals.pay.period_end.slice(0, 4);

    // the picked week: stub inspector
    const x = W[i], R = inspRows(x);
    const ranked = W.filter(y => y.net > 0).map(y => y.net).sort((a, b) => b - a);
    const rank = ranked.indexOf(x.net) + 1;
    const workG = sum(x.parts.filter(e => e.hours).map(e => e.gross));
    const names = SRC.filter(s => x.parts.some(e => e.source === s.k)).map(s => s.t).join(" and ");
    const meta = !x.parts.length ? "No stub this week" :
      names + (x.hours ? ` · ${x.hours.toFixed(2)} h · $${(workG / x.hours).toFixed(2)}/hr gross` : "") +
      (rank ? ` · ${ord(rank)} best of ${ranked.length} weeks` : "");

    // ... and its shifts on one clock axis shared by the whole year
    const all = W.flatMap(shiftsOf), sp = all.map(shiftSpan).filter(Boolean);
    const OX = sp.length ? { a: Math.floor(Math.min(...sp.map(s => s.a)) / 3) * 3, b: Math.ceil(Math.max(...sp.map(s => s.b)) / 3) * 3 } : { a: 12, b: 28 };
    const OXmax = Math.max(...all.map(s => s.shift_total || 0), 1);
    const ticks = [];
    for (let h = OX.a; h <= OX.b; h += 3) { const hh = h % 24; ticks.push(<span key={h} style={{ left: pct((h - OX.a) / (OX.b - OX.a) * 100) }}>{`${hh % 12 || 12}${hh < 12 ? "a" : "p"}`}</span>); }
    const sh = shiftsOf(x), when = span(addDays(x.end, -6), x.end);
    const stubG = sum(x.parts.filter(e => e.shifts?.length).map(e => e.gross));
    const shG = sum(sh.map(s => s.shift_total || 0));
    const drTitle = sh.length ? `${U.plural(sh.length, "shift")}, ${when}` : `No shifts, ${when}`;
    const drSub = sh.length ? (Math.abs(shG - stubG) > .005 ? `shifts ${money(shG)} · stub ${money(stubG)}` : `shifts = stub ${money(stubG)}`) :
      !x.parts.length ? "No pay" :
      x.parts.every(e => isHx(e.source)) ? "Weekly benefit · no shifts" :
      `${names} · totals only`;

    const months = [];
    for (let m = 0; m < 12; m++) {
      const j = W.findIndex(w => +w.end.slice(5, 7) === m + 1);
      if (j >= 0) months.push(<span key={m} className="fin-h-wk-m" style={{ gridColumn: `${j + 1} / span 3` }} data-s={MON[m][0]}><span>{MON[m]}</span></span>);
    }
    const ySrc = SRC.filter(s => earnings.some(e => e.source === s.k && e.period_end >= `${year}-01-01` && e.net > 0));

    return (
      // biome-ignore lint/a11y/useKeyWithMouseEvents: delegated hover tooltip; the section and its marks take no focus, so onFocus would never fire
      <section className={`hub-th3p-surface hub-th3p-hero fin-h-hero${enter ? " is-enter" : ""}`}
               onMouseOver={onOver} onMouseLeave={() => setTip(null)}>
        <div className="fin-h-top">
          <p className="fin-h-y"><b className="hub-num">{money(ytd.net)}</b> <span>taken home in {year} · by end date · <span className="hub-num">{U.hrs(ytd.hours)}</span> h · <span className="hub-num">{money(ytd.withheld)}</span> withheld</span></p>
        </div>
        <div className="fin-h-grid">
          <div className="fin-h-chart">
            <div className="fin-h-cols" style={{ "--n": n }} role="group" aria-label={`${year} pay weeks`} ref={colsRef} onKeyDown={onKey}>
              {W.map((w, j) => (
                <button type="button" key={w.end} className={`fin-h-c${j === i ? " is-sel" : ""}`} data-wk={j} data-end={w.end}
                        style={{ "--i": j }} aria-pressed={j === i} aria-label={`${span(addDays(w.end, -6), w.end)}, ${money(w.net)}`}
                        onClick={() => pick(j)}>
                  <span className="fin-h-stk" style={{ "--p": pct(w.net / max * 100) }}><Segs by={bySrc(w.parts, e => e.net)} total={w.net} /></span>
                  {/* near an edge the centred label would run off the card, so it hangs from the column's outer side */}
                  {j === best ? <b className={`fin-h-best hub-num${j < 3 ? " is-l" : j > n - 4 ? " is-r" : ""}`} style={{ bottom: `calc(${pct(w.net / max * 100)} + 6px)` }}>best {money(w.net)}</b> : null}
                </button>
              ))}
            </div>
            <div className="fin-h-wk-x" style={{ "--n": n }}>{months}</div>
            <div className="fin-h-legend">{ySrc.map(s => <span key={s.k} className="fin-h-legend-i"><i className={`fin-h-dot${isHx(s.k) ? " fin-h-hx" : ""}`} style={{ "--c": s.c }} />{s.t}</span>)}</div>
          </div>
          <div className="fin-h-insp" aria-live="polite">
            <div className="fin-h-ih">
              <button type="button" className="hub-btn fin-h-step" aria-label="Earlier week" disabled={i === 0} onClick={() => pick(i - 1)} onKeyDown={onKey}><Chev d="M15 5l-7 7 7 7" /></button>
              <span className="fin-h-when">{when}</span>
              <button type="button" className="hub-btn fin-h-step" aria-label="Later week" disabled={i === n - 1} onClick={() => pick(i + 1)} onKeyDown={onKey}><Chev d="M9 5l7 7-7 7" /></button>
            </div>
            <p className="fin-h-big"><b className="hub-num">{money(x.net)}</b> <span>taken home</span></p>
            <p className="fin-h-meta">{meta}</p>
            <div className="fin-h-wf">
              {LROWS.map(r => {
                const v = R.tot[r.k];
                return (
                  <div key={r.k} className={`fin-h-r${r.k === "net" ? " is-net" : r.k === "withheld" ? " is-wh" : ""}${v ? "" : " is-zero"}`} data-r={r.k}>
                    <span className="fin-h-rl">{r.t}</span>
                    <span className="fin-h-rt"><span className="fin-h-rb" style={{ "--x": pct(R.start[r.k] / scale * 100), "--w": pct(v / scale * 100) }}><Segs by={R.by[r.k]} total={v} row /></span></span>
                    <b className="hub-num">{v ? `${r.k === "withheld" ? "−" : ""}${money(v)}` : "none"}</b>
                  </div>
                );
              })}
            </div>
            <p className="fin-h-gross">Gross <b className="hub-num">{money(R.tot.gross)}</b></p>
          </div>
        </div>
        <div className="fin-h-o-dr" aria-live="polite">
          <div className="fin-h-o-hd"><p className="fin-h-o-t">{drTitle}</p><p className="fin-h-o-s">{drSub}</p></div>
          {sh.length ? (
            <div className="fin-h-o-tab">
              <div className="fin-h-o-r is-head"><span>Day</span><span className="fin-h-o-ax">{ticks}</span><span>Hours</span><span>Wages</span><span>Card tips</span><span>Cash tips</span><span>Shift total</span><span>Per hour</span></div>
              <div className="fin-h-o-body">
                {sh.map((s, j) => {
                  const t = shiftSpan(s), tips = (s.cc_tips_net || 0) + (s.cash_tips || 0);
                  return (
                    <div key={`${x.end}-${s.id}`} className="fin-h-o-r" style={{ "--i": j }}
                         data-tip={`${dow(s.shift_date)} ${day(s.shift_date)} · ${money(s.shift_total)} · ${money(tips)} in tips${s.note ? ` · ${s.note}` : ""}`}>
                      <span className="fin-h-o-d">{dow(s.shift_date)}<small>{day(s.shift_date)}</small></span>
                      <span className="fin-h-o-tl">{t
                        ? <i style={{ left: pct((t.a - OX.a) / (OX.b - OX.a) * 100), width: pct((t.b - t.a) / (OX.b - OX.a) * 100) }}><span className="fin-h-o-tm">{t.t}</span></i>
                        : <span className="fin-h-o-tm is-none">times not on the stub</span>}</span>
                      <span className="fin-h-o-tx" data-l="Shift">{t ? t.t : "times not on the stub"}</span>
                      <span className="hub-num" data-l="Hours">{(s.hours || 0).toFixed(2)}</span>
                      <span className="hub-num" data-l="Wages">{money(s.wage_pay)}</span>
                      <span className="hub-num" data-l="Card tips">{money(s.cc_tips_net)}</span>
                      <span className="hub-num" data-l="Cash tips">{money(s.cash_tips)}</span>
                      <b className="hub-num fin-h-o-tot"><i style={{ "--w": pct((s.shift_total || 0) / OXmax * 100) }} /><span>{money(s.shift_total)}</span></b>
                      <span className="hub-num" data-l="Per hour">{s.hours ? `$${(s.shift_total / s.hours).toFixed(2)}` : "none"}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
        {/* portalled: the liquid surface's clip-path would cut a fixed child */}
        {tip ? ReactDOM.createPortal(<div className="fin-h-tip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div>, document.body) : null}
      </section>
    );
  }
  U.EarningsHero = EarningsHero;
})();
