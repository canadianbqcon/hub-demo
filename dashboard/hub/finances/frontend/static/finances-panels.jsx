/* Finances · 3 of 5 (React): the read-only panels, spending, debt (with its SVG payoff chart) and
   stocks. Ported from finances.js (stocks 731-872, debt 915-1374, spending 1376-1647). Each panel
   loads once, the first time its tab is shown (the `active` prop), and keeps the plain page's
   failure behaviour: spending retries when the tab is reopened after a failed read, debt and
   stocks do not. A response that answers a request no longer current (an older debt payment, an
   older stock) is dropped. Assigns into window.FinancesUI; declares nothing else at top level. */
(() => {
  const { useState, useEffect, useRef, useLayoutEffect, useMemo } = React;
  const U = window.FinancesUI;
  const { moneyC, money0, fmtShortDate, fmtMonth, ordinal, pct, pct0, daysUntil, share, plural, dateRange,
          Payee } = U;

  const catTag = (t) => <React.Fragment>{" "}<span className="cat-tag">{t}</span></React.Fragment>;

  // ── Spending ────────────────────────────────────────────────────────────────
  // consumes: /finances/api/spending
  // Sister to earnings. YNAB is the ledger, so there is no local store to read ,
  // one fetch carries the whole tab and nothing here refetches on interaction.

  // The charges behind one row. Every band, and every category, opens to this.
  function SpendTxns({ txns }) {
    return (
      <table className="dow-table sp-txns"><tbody>{txns.map((t, i) => (
        <tr key={i}><td className="sp-t-date">{fmtShortDate(t.date)}</td>
          <td><Payee name={t.payee} /></td>
          <td className="sp-t-cat">{t.category || "(uncategorized)"}</td>
          <td className="num">{moneyC(t.amount)}</td></tr>
      ))}</tbody></table>
    );
  }

  // One expandable row: name + headline figure + the line of context under it.
  // `<details>` rather than a click handler and an open-set, the browser already
  // owns this widget, keyboard and all, and every band on the page needs it.
  function SpendRow({ r }) {
    return (
      <details className={`sp-row${r.dim ? " sp-dim" : ""}`}><summary>
        <span className="pw-caret"></span>
        <span className="sp-name"><Payee name={r.name} />{r.tag}</span>
        <span className="sp-fig">{r.fig}</span>
        <span className="sp-sub">{r.sub}</span>
      </summary><SpendTxns txns={r.txns} /></details>
    );
  }

  // Rows carrying `group` + `amt` are shown under one head per group, biggest group
  // first, its subtotal beside it (mark 2026-11-03 "group by category").
  function groupRows(rows, unitText) {
    const by = new Map();
    rows.forEach(r => { if (!by.has(r.group)) by.set(r.group, []); by.get(r.group).push(r); });
    const sum = rs => rs.reduce((a, r) => a + r.amt, 0);
    return [...by.entries()].sort((a, b) => sum(b[1]) - sum(a[1])).map(([g, rs]) => (
      <div className="sp-group" key={g}>
        <div className="sp-group-head"><span>{g}</span>
          <span className="sp-group-fig">{moneyC(sum(rs))}{unitText ? unit(unitText) : null}</span></div>
        {rs.map((r, i) => <SpendRow r={r} key={i} />)}
      </div>));
  }

  function Band({ id, title, note, fig, rows, empty, rest, groupUnit }) {
    return (
      <section className="by-source sp-band" id={id}>
        <div className="cat-head">
          <h3>{title}</h3>
          <span className="sp-band-fig">{fig}</span>
        </div>
        <p className="sp-band-note">{note}</p>
        <div className="sp-rows">{!rows ? null : rows.length
          ? (rows[0].group !== undefined ? groupRows(rows, groupUnit) : rows.map((r, i) => <SpendRow r={r} key={i} />))
          : <p className="by-source-empty">{empty}</p>}</div>
        {rest !== undefined ? <p className="sp-rest">{rest}</p> : null}
      </section>
    );
  }

  const unit = (v) => <span className="sp-band-unit">{v}</span>;

  // ── Spending overview top: the Heat strip (hero, week cells, week panel, drawer, chips, Committed) ──
  // One reply per year: today's reply serves the current year, a past year is fetched from ?year= once and
  // kept. Replies are keyed by year, so a late answer for a year he stepped away from lands in its own slot
  // and can never replace the year on screen (stepping 2026, 2025, 2026 ends on 2026 whatever order they return).
  // The hook is the shared per-year state: Task 6's Where it goes, Upcoming and ledger read the same `model`.
  const reducedMotion = () => !!(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  const DOW3 = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const addDays = (s, n) => { const x = new Date(`${s}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const dowOf = (s) => new Date(`${s}T00:00:00Z`).getUTCDay();
  const weekSpan = (a, b) => a.slice(5, 7) === b.slice(5, 7) ? `${fmtShortDate(a)} – ${Number(b.slice(8))}` : `${fmtShortDate(a)} – ${fmtShortDate(b)}`;
  const pc = (v) => `${(Math.max(0, Math.min(1, v || 0)) * 100).toFixed(2)}%`;
  const OTHER_C = "var(--series-4)";
  const hxOf = (c) => c === OTHER_C ? " fin-h-hx" : "";

  // Returns { cyear, year, setYear, years, firstYear, earn, reply, status, model }.
  // status: "loading" | "failed" | "ready". model is U.esr.spendModel for the shown year (null until ready).
  function useSpendYear(d, active) {
    const [earn, setEarn] = useState(null);
    const [yr, setYr] = useState(null);
    const [byYear, setByYear] = useState({});      // past year -> reply | "failed"
    const cyear = d ? d.today.slice(0, 4) : null;
    const year = yr || cyear;

    useEffect(() => {
      if (!active) return;
      let live = true;
      fetch("/finances/api/earnings").then(r => r.json()).then(e => { if (live) setEarn(e.earnings || []); })
        .catch(err => { console.error("[spending] earnings fetch failed", err); if (live) setEarn([]); });
      return () => { live = false; };
    }, [active]);

    useEffect(() => {
      if (!d || !year || year === cyear) return;
      if (byYear[year] && byYear[year] !== "failed") return;     // kept; a failed year retries when stepped to again
      fetch(`/finances/api/spending?year=${year}`).then(r => r.ok ? r.json() : Promise.reject(new Error(String(r.status)))).then(r => {
        if (!r.configured || !Array.isArray(r.transactions)) throw new Error("no data");
        setByYear(p => Object.assign({}, p, { [year]: r }));
      }).catch(err => {
        console.error("[spending] year fetch failed", year, err);
        setByYear(p => Object.assign({}, p, { [year]: "failed" }));
      });
    }, [d, year]);

    // every Earnings year from the book's first year on, newest first: a year before the book has no spending record
    const bookYear = d?.book_from ? d.book_from.slice(0, 4) : null;
    const years = useMemo(() => {
      const ys = earn?.length ? U.esr.earnYears(earn).map(y => y.year).filter(y => !bookYear || y >= bookYear) : [];
      if (cyear && !ys.includes(cyear)) ys.unshift(cyear);
      return ys.sort().reverse();
    }, [earn, cyear, bookYear]);
    const firstYear = bookYear || years[years.length - 1];
    const reply = !d ? null : year === cyear ? d : byYear[year];
    const model = useMemo(() => reply && reply !== "failed" ? U.esr.spendModel(reply, d.today, earn || [], firstYear) : null,
      [reply, earn, firstYear]);
    const status = !reply ? "loading" : reply === "failed" ? "failed" : "ready";
    return { cyear, year, setYear: setYr, years, firstYear, earn, reply, status, model };
  }

  // A money figure that counts to its new value (300 ms), except under prefers-reduced-motion.
  function CountUp({ v }) {
    const [shown, setShown] = useState(v);
    const prev = useRef(v);
    useEffect(() => {
      const from = prev.current; prev.current = v;
      if (from === v || reducedMotion()) { setShown(v); return; }
      let raf; const t0 = performance.now();
      const step = (t) => {
        const p = Math.min(1, (t - t0) / 300);
        setShown(p >= 1 ? v : from + (v - from) * (1 - (1 - p) ** 3));
        if (p < 1) raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
      return () => cancelAnimationFrame(raf);
    }, [v]);
    return <b className="hub-num">{moneyC(reducedMotion() ? v : shown)}</b>;
  }

  const Chev = ({ d }) => <svg className="fin-h-g" viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;

  function WeekPanel({ m, w, j, onGo }) {
    const keys = [...m.top4, "other"], colorOf = m.colorOf;
    const scale = Math.max(w.pay, w.spent, 1), lf = w.pay - w.spent;
    const ranked = m.weeks.filter(x => x.spent > 0).map(x => x.spent).sort((a, b) => b - a);
    const rank = ranked.indexOf(w.spent) + 1, pays = new Set(w.tx.map(t => t.payee)).size;
    const meta = !w.tx.length ? "No charges this week"
      : `${plural(w.tx.length, "charge")} · ${plural(pays, "payee")}${rank ? ` · ${ordinal(rank)} biggest of ${ranked.length} weeks` : ""}`;
    let at = 0;
    return (
      <div className="fin-sp-wbig" id="spend-inspector" aria-live="polite">
        <div className="fin-h-ih">
          <button type="button" className="hub-btn fin-h-step" aria-label="Earlier week" disabled={j === 0} onClick={() => onGo(j - 1)}><Chev d="M15 5l-7 7 7 7" /></button>
          <span className="fin-h-when">{weekSpan(w.start, w.end)}</span>
          <button type="button" className="hub-btn fin-h-step" aria-label="Later week" disabled={j === m.weeks.length - 1} onClick={() => onGo(j + 1)}><Chev d="M9 5l7 7-7 7" /></button>
        </div>
        <p className="fin-h-big"><CountUp v={w.spent} /> <span>spent</span></p>
        <p className="fin-h-meta">{meta}</p>
        <div className="fin-h-wf">
          {keys.map(k => {
            const v = w.by[k] || 0, c = colorOf(k), x = at / scale; at += v;
            return (
              <div className={`fin-h-r${v ? "" : " is-zero"}`} key={k}>
                <span className="fin-h-rl">{k}</span>
                <span className="fin-h-rt"><span className="fin-h-rb" style={{ "--x": pc(x), "--w": pc(v / scale) }}>
                  <i className={`fin-h-sg${hxOf(c)}`} style={{ "--c": c, flexGrow: 1 }} /></span></span>
                <b className="hub-num">{v ? moneyC(v) : "none"}</b>
              </div>);
          })}
          <div className="fin-h-r is-wh">
            <span className="fin-h-rl">pay</span>
            <span className="fin-h-rt"><span className="fin-h-rb" style={{ "--x": "0%", "--w": pc(w.pay / scale) }}>
              <i className="fin-h-sg" style={{ "--c": "var(--good)", flexGrow: 1 }} /></span></span>
            <b className="hub-num">{w.pay ? moneyC(w.pay) : "none"}</b>
          </div>
          <div className="fin-h-r is-net" title="that week's take-home minus what went out">
            <span className="fin-h-rl">{lf < 0 ? "over" : "left"}</span>
            <span className="fin-h-rt"><span className="fin-h-rb" style={{ "--x": pc(Math.min(w.pay, w.spent) / scale), "--w": pc(Math.abs(lf) / scale) }}>
              <i className="fin-h-sg" style={{ "--c": lf < 0 ? "var(--alert)" : "var(--good)", flexGrow: 1 }} /></span></span>
            <b className={`hub-num ${lf < 0 ? "fin-sp-neg" : "fin-sp-pos"}`}>{moneyC(Math.abs(lf))}</b>
          </div>
        </div>
        {w.pay ? null : <p className="fin-h-gross">no pay this week</p>}
      </div>
    );
  }

  function WeekDrawer({ m, w }) {
    const byDay = [0, 0, 0, 0, 0, 0, 0], max = Math.max(...w.tx.map(t => t.amount), 1);
    for (const t of w.tx) byDay[(dowOf(t.date) + 6) % 7] += t.amount;
    const dmax = Math.max(...byDay, 1);
    const rows = [...w.tx].sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
    return (
      <div className="fin-h-o-dr" id="spend-drawer" aria-live="polite">
        <div className="fin-h-o-hd">
          <p className="fin-h-o-t">{`${w.tx.length ? plural(w.tx.length, "charge") : "No charges"}, ${weekSpan(w.start, w.end)}`}</p>
          <p className="fin-h-o-s" title="banks post weekend charges on Monday">by posting date · Mon to Sun</p>
        </div>
        <div className="fin-sp-days">{byDay.map((v, i) => (
          <div className={`fin-sp-day${v ? "" : " is-zero"}`} key={i}>
            <span>{DOW3[(i + 1) % 7]}<small>{Number(addDays(w.start, i).slice(8))}</small></span>
            <i className="fin-sp-dbar"><i style={{ "--p": pc(v / dmax) }} /></i>
            <b className="hub-num">{v ? moneyC(v) : "none"}</b>
          </div>))}</div>
        {rows.length ? <div className="fin-sp-crs">{rows.map((t, i) => {
          const c = m.colorOf(t.g);
          return (
            <div className="fin-sp-cr" style={{ "--i": i }} key={i}>
              <span className="fin-sp-cd">{`${DOW3[dowOf(t.date)]} ${Number(t.date.slice(8))}`}</span>
              <span className="fin-sp-cp"><Payee name={t.payee} /></span>
              <span className="fin-sp-cc"><i className={`fin-h-dot${hxOf(c)}`} style={{ "--c": c }} />{t.category || "Uncategorized"}</span>
              <span className="fin-sp-ca"><i style={{ "--p": pc(t.amount / max), "--c": c }} /></span>
              <b className="hub-num">{moneyC(t.amount)}</b>
            </div>);
        })}</div> : null}
      </div>
    );
  }

  // sy: the useSpendYear() result. d: today's reply (committed and movers are current-year only).
  function SpendTop({ d, sy, children }) {
    const { year, cyear, years, status, model: m, reply } = sy;
    const [pick, setPick] = useState(null);                // { year, j }
    const [enter, setEnter] = useState(true);              // the entrance plays once, on first draw
    const focusJ = useRef(null);
    useEffect(() => { const t = setTimeout(() => setEnter(false), 1600); return () => clearTimeout(t); }, []);
    useEffect(() => {
      if (focusJ.current == null) return;
      const el = document.querySelector(`#spend-weeks [data-i="${focusJ.current}"]`);
      focusJ.current = null;
      if (el) el.focus();
    }, [pick]);

    const isCur = year === cyear;
    let body;
    if (status !== "ready") {
      body = <section className="hub-th3p-surface hub-th3p-hero fin-h-hero fin-sp-hero" id="spend-hero">
        {status === "failed" ? <p className="fin-sp-err" title="step to another year and back to retry">{`${year} could not load`}</p> : <p className="figs-loading">loading...</p>}</section>;
    } else {
      const W = m.weeks, n = W.length, max = Math.max(...W.map(w => w.spent), 1);
      let def = n - 1;
      // an empty week (the current one, early) opens the latest week with charges instead
      if (W[def].spent <= 0) { const k = W.map(w => w.spent > 0).lastIndexOf(true); if (k >= 0) def = k; }
      const j = Math.max(0, Math.min(n - 1, pick && pick.year === year ? pick.j : def)), w = W[j];
      const go = (k) => { if (k >= 0 && k < n) setPick({ year, j: k }); };
      const ax = [];
      for (let mo = 0; mo < 12; mo++) {
        const at = W.findIndex(x => Number(x.end.slice(5, 7)) === mo + 1);
        if (at >= 0) ax.push(<span className="fin-h-wk-m" key={mo} style={{ gridColumn: `${at + 1} / span 4` }}>{U.MONTH_ABBR[mo]}</span>);
      }
      const onKey = (e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        const k = j + (e.key === "ArrowLeft" ? -1 : 1);
        if (k < 0 || k >= n) return;
        e.preventDefault(); focusJ.current = k; go(k);
      };
      const movers = isCur && d.trend ? (d.trend.movers || []).slice(0, 3) : [];
      const closedMo = d.trend?.latest_closed ? U.MONTH_ABBR[Number(d.trend.latest_closed.slice(5, 7)) - 1] : "";
      const toUpcoming = (e) => { const el = document.getElementById("spend-upcoming"); if (el) { e.preventDefault(); el.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" }); } };
      body = (
        <section className={`hub-th3p-surface hub-th3p-hero fin-h-hero fin-sp-hero${enter ? " is-enter" : ""}`} id="spend-hero">
          <div className="fin-h-top">
            <p className="fin-h-y"><CountUp v={m.spent} /> <span>{`spent in ${year} · `}<span className="hub-num">{m.tx.length}</span>{" charges · "}
              <span className={m.left < 0 ? "fin-sp-neg" : "fin-sp-pos"}>{`${moneyC(Math.abs(m.left))} ${m.left < 0 ? "over" : "left"}`}</span>{` of ${moneyC(m.earned)} earned`}</span></p>
            {isCur ? (
              // biome-ignore lint/a11y/useValidAnchor: a real in-page link (href="#spend-upcoming"); onClick only smooths the jump
              <a className="fin-sp-commit is-slim" id="spend-committed" href="#spend-upcoming" onClick={toUpcoming}>
              <span>committed</span><b className="hub-num">{moneyC(d.committed_monthly)}</b>
              <small>{`/mo · ${moneyC(d.subscriptions.monthly)} subscriptions + ${moneyC(d.recurring.monthly)} recurring`}</small></a>
            ) : null}
          </div>
          <div className="fin-sp-heat hub-heat" id="spend-weeks" style={{ "--n": n }} role="group" aria-label={`${year} spending weeks, darker is more`} onKeyDown={onKey}>
            {W.map((x, i) => (
              <button type="button" className={`fin-sp-cell hub-heat-cell${i === j ? " is-sel" : ""}`} key={x.start} data-start={x.start} data-end={x.end} data-i={i}
                      style={{ "--i": i, "--a": (0.08 + 0.92 * x.spent / max).toFixed(3) }} aria-pressed={i === j} tabIndex={i === j ? 0 : -1}
                      aria-label={`${weekSpan(x.start, x.end)}, ${moneyC(x.spent)} spent`} title={`${weekSpan(x.start, x.end)} · ${moneyC(x.spent)}`}
                      onClick={() => go(i)} />))}
          </div>
          <div className="fin-h-wk-x" style={{ "--n": n }}>{ax}</div>
          <div className="fin-sp-heatk hub-heat-key"><span>less</span><i /><span>more spent</span></div>
          <div className="fin-sp-wide">
            <WeekPanel m={m} w={w} j={j} onGo={go} />
            <WeekDrawer m={m} w={w} />
          </div>
          <div className="fin-sp-reads">
            {movers.length ? <ul className="fin-sp-movers" id="spend-movers" aria-label={`${closedMo} against your usual month`}>{movers.map((v, i) => (
              <li key={i} title={`${closedMo} against your usual month: ${moneyC(v.now)} vs ${moneyC(v.baseline)}`}>
                <span>{v.group}</span>
                <span className={`hub-delta ${v.delta > 0 ? "is-alert" : "is-good"}`}>{`${v.delta > 0 ? "+" : "−"}${moneyC(Math.abs(v.delta))} vs usual`}</span></li>))}</ul> : null}
            <dl className="fin-sp-rd">
              <div id="spend-fees" title="categories Fees & Interest and Sapphire Pref. Fee"><dt>Interest and fees</dt>
                <dd className="hub-num">{`${moneyC(m.fees.total)} · ${plural(m.fees.n, "charge")}`}</dd></div>
              {m.uncategorized > 0.004 ? <div><dt>Uncategorized</dt>
                <dd className="hub-num"><a id="spend-unc" href="#transactions">{`${moneyC(m.uncategorized)} to sort · ${m.spent ? Math.round(m.uncategorized / m.spent * 100) : 0}%`}</a></dd></div> : null}
            </dl>
          </div>
        </section>);
    }
    return (
      <div className="fin-sp" id="spend-top">
        <div className="fin-sp-title">
          <div id="spend-year" style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
            <U.YearStepper years={years} year={year} all={false} onStep={sy.setYear} partialFrom={status === "ready" ? m.partialFrom : null}
                           tip="the book's first charge in that year" />
          </div>
          <span className="fin-sp-note">{reply && reply !== "failed" ? `from your bank book · since ${fmtShortDate(reply.since)}` : ""}</span>
        </div>
        {body}
        {status === "ready" ? children : null}
      </div>
    );
  }

  // ── Where it goes: every payee (or category) of the shown year, ranked, with what it costs in hours of work ──
  function HoursTag({ v, rate }) {
    const t = U.esr.hoursTag(v, rate);
    const tip = t ? `at ${moneyC(rate)}/h, what you took home per hour at your current job over the last 8 weeks` : "no hours in the last 8 weeks";
    return <span className={`fin-sp-hr hub-num${t ? "" : " none"}`} role="img" title={tip} aria-label={`${t || "--"}, ${tip}`}>{t || "--"}</span>;
  }

  function SpendWhere({ m, year, rate }) {
    const [mode, setMode] = useState("payee");
    const [all, setAll] = useState(false);
    const [fade, setFade] = useState(false);
    useEffect(() => { if (!fade) return; const t = setTimeout(() => setFade(false), 900); return () => clearTimeout(t); }, [fade]);
    const pick = (k) => { if (k === mode) return; setMode(k); if (!reducedMotion()) setFade(true); };
    const isP = mode === "payee", list = isP ? m.payees : m.cats, N = 10;
    const shown = all ? list : list.slice(0, N), max = list[0] ? list[0].total : 1;
    const keys = [...m.top4, "other"];
    const kv = (k) => m.groups.filter(g => (m.top4.includes(g.name) ? g.name : "other") === k).reduce((a, g) => a + g.total, 0);
    const kc = m.colorOf;
    return (
      <section className="hub-th3p-surface fin-sp-sec" id="spend-where">
        <div className="fin-sp-sh">
          <h3>Where it goes</h3>
          <div className="hub-tabs hub-tabs--segmented" role="group" aria-label="where it goes by">
            <button type="button" className={`hub-tab${isP ? " active" : ""}`} aria-pressed={isP} onClick={() => pick("payee")}>payees</button>
            <button type="button" className={`hub-tab${isP ? "" : " active"}`} aria-pressed={!isP} onClick={() => pick("cat")}>categories</button>
          </div>
        </div>
        <div className="fin-sp-share hub-share" role="group" aria-label={`${year} by group`}>{keys.filter(k => kv(k) > 0).map(k => (
          <i className={hxOf(kc(k)).trim() || undefined} key={k} style={{ "--c": kc(k), flexGrow: kv(k).toFixed(2) }} title={`${k} ${moneyC(kv(k))}`}>
            <span>{`${k} ${m.spent ? Math.round(kv(k) / m.spent * 100) : 0}%`}</span></i>))}</div>
        <div className={`fin-sp-rk hub-rank${fade ? " fin-sp-fade" : ""}`} key={mode}>
          <div className="fin-sp-rkh hub-rank-head"><span></span><span>{isP ? "payee" : "category"}</span><span></span><span>charges</span>
            <span>{isP ? "per charge" : "share"}</span><span>a month</span><span>work</span><span>total</span></div>
          {shown.map((r, j) => (
            <div className="fin-sp-rr hub-rank-row hub-stagger-item" style={{ "--i": j }} key={r.name}>
              <span className="fin-sp-rn hub-rank-n">{j + 1}</span>
              <span className="fin-sp-rl hub-rank-label"><b>{isP ? <Payee name={r.name} /> : r.name}</b>
                <small><i className={`fin-h-dot${hxOf(r.color)}`} style={{ "--c": r.color }} />{isP ? r.category : r.group}</small></span>
              <HubCharts.BarTrack className="fin-sp-track" barClass={hxOf(r.color).trim() || undefined} color={hxOf(r.color) ? undefined : r.color} value={r.total} max={max} />
              <span className="hub-num" data-l="charges">{r.n}</span>
              <span className="hub-num" data-l={isP ? "per charge" : "share"}>{isP ? moneyC(r.avg) : `${Math.round(r.share * 1000) / 10}%`}</span>
              <span className="hub-num" data-l="a month" title={`${moneyC(r.total)} over ${plural(r.months, "month")} with a charge`}>{moneyC(r.perMonth)}</span>
              <HoursTag v={r.perMonth} rate={rate} />
              <b className="hub-num">{moneyC(r.total)}</b>
            </div>))}
        </div>
        {list.length > N ? <button type="button" className="hub-btn fin-sp-more" onClick={() => setAll(!all)}>
          {all ? `show the top ${N}` : `show all ${list.length} ${isP ? "payees" : "categories"}`}</button> : null}
      </section>
    );
  }

  // ── Upcoming: five Monday-first weeks from this week, each live plan on its next-charge day ──
  function SpendUpcoming({ d, rate }) {
    const up = useMemo(() => U.esr.upcoming(d, d.today), [d]);
    const days = up.weeks5.flatMap(w => w.days);
    const nSubs = d.subscriptions.lines.filter(l => l.live).length;
    const rec = d.recurring.rows;
    return (
      <section className="hub-th3p-surface fin-sp-sec" id="spend-upcoming">
        <div className="fin-sp-sh">
          <h3>Upcoming</h3>
          <span className="fin-sp-note">{`${plural(nSubs, "subscription")} · ${plural(up.paced.length, "recurring payee")}`}</span>
        </div>
        <div className="fin-sp-cal">
          <div className="fin-sp-cal-h">{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(x => <span key={x}>{x}</span>)}</div>
          {days.map((x, k) => (
            <div className={`fin-sp-cal-d${x.date === d.today ? " is-today" : ""}${x.date < d.today ? " is-past" : ""}`} key={x.date}>
              <span>{x.date.endsWith("-01") || k === 0 ? fmtShortDate(x.date) : Number(x.date.slice(8))}</span>
              {x.subs.map(s => <b className={s.overdue ? "is-late" : undefined} key={s.name} title={s.overdue ? `overdue since ${fmtShortDate(s.next)}` : undefined}>
                {s.name}<small>{moneyC(s.charge)}</small></b>)}
            </div>))}
        </div>
        {up.later.length ? <React.Fragment>
          <p className="fin-sp-uh">later</p>
          <div className="fin-sp-ups">{up.later.map(s => (
            <div className="fin-sp-ur is-und" key={s.name}>
              <span className="fin-sp-ul"><b>{s.name}</b><small>{`${s.cadence} · ${fmtShortDate(s.next)}, in ${plural(s.days, "day")}`}</small></span>
              <b className="hub-num">{moneyC(s.charge)}</b>
            </div>))}</div>
        </React.Fragment> : null}
        <p className="fin-sp-uh">recurring, paced not dated</p>
        <div className="fin-sp-ups">{up.paced.map((r, i) => (
          <div className="fin-sp-ur is-und is-undated" key={r.name}>
            <span className="fin-sp-ul"><b>{r.name}</b><small>{rec[i] ? `${r.category} · ${plural(rec[i].count, "charge")} over ${plural(rec[i].months, "month")}` : r.category}</small></span>
            <span className="fin-sp-pace"><HoursTag v={r.monthly} rate={rate} /></span>
            <b className="hub-num">{moneyC(r.monthly)}<small>/mo</small></b>
          </div>))}</div>
      </section>
    );
  }

  // ── Ledger: month > group > payee > charges for the shown year, the Spending twin of the Earnings bands ──
  const hxe = (c) => c === OTHER_C ? " fin-eh-hx" : "";
  const rowKeys = (go) => (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } };
  const toggled = (set, k) => { const n = new Set(set); n.has(k) ? n.delete(k) : n.add(k); return n; };
  const ECaret = ({ o }) => <span className={`fin-eh-caret hub-band-caret${o ? " o is-open" : ""}`}><Chev d="M9 5l7 7-7 7" /></span>;

  function SpendLedger({ sy }) {
    const { reply, model: m, year } = sy;
    const [openM, setOpenM] = useState({});               // year -> Set of month keys the user has set
    const [openG, setOpenG] = useState(() => new Set());   // "month|group"
    const [openP, setOpenP] = useState(() => new Set());   // "month|group|payee"
    const months = useMemo(() => {
      if (!m || !reply) return [];
      const ex = new Set(reply.not_spend || []);
      return [...reply.months].filter(x => x.month.startsWith(year)).sort((a, b) => b.month.localeCompare(a.month)).map(x => {
        const gs = {};
        for (const t of m.tx) {
          if (t.date.slice(0, 7) !== x.month) continue;
          const g = gs[t.g] || (gs[t.g] = { name: t.g, color: m.colorOf(t.g), total: 0, n: 0, pay: {} });
          g.total += t.amount; g.n++;
          (g.pay[t.payee] || (g.pay[t.payee] = { name: t.payee, total: 0, tx: [] })).tx.push(t);
          g.pay[t.payee].total += t.amount;
        }
        const groups = Object.values(gs).sort((a, b) => b.total - a.total)
          .map(g => Object.assign(g, { pay: Object.values(g.pay).sort((a, b) => b.total - a.total) }));
        const out = reply.transactions.filter(t => t.date.slice(0, 7) === x.month && ex.has(t.category));
        return { k: x.month, spend: x.spend, earned: x.earnings, net: x.net, complete: x.complete,
          kept: x.earnings > 0 ? x.net / x.earnings : null, groups, out };
      });
    }, [reply, m, year]);

    if (!m) return null;
    const open = openM[year] || new Set(months[0] ? [months[0].k] : []);
    const flip = (k) => setOpenM(p => Object.assign({}, p, { [year]: toggled(open, k) }));
    const best = Math.max(...months.map(x => x.spend), 1), left = m.left;
    return (
      <section className="periods fin-eh fin-eh-spend" id="spend-ledger">
        <div className="fin-eh-yband">
          <div className="fin-eh-ybig"><b>{moneyC(m.spent)}</b><span>{`spent in ${year} · earned ${moneyC(m.earned)}`}</span></div>
          <div className="fin-eh-ystats"><span className={`fin-eh-left hub-delta ${left < 0 ? "neg is-alert" : "pos is-good"}`}>{left < 0 ? `over ${moneyC(-left)}` : `left ${moneyC(left)}`}</span></div>
        </div>
        {months.length ? null : <p className="fin-eh-note">no months in range</p>}
        {months.map(x => {
          const o = open.has(x.k), gmax = x.groups[0] ? x.groups[0].total : 1;
          return (
            <div className={`fin-eh-band hub-band${o ? " o is-open" : ""}`} key={x.k}>
              <div className="fin-eh-brow hub-band-row sp" data-month={x.k} role="button" tabIndex={0} aria-expanded={o}
                   onClick={() => flip(x.k)} onKeyDown={rowKeys(() => flip(x.k))}>
                <ECaret o={o} /><span className="fin-eh-lab" title={x.complete ? undefined : "month not finished"}>{U.MONTH_FULL[Number(x.k.slice(5)) - 1]}</span>
                <HubCharts.BarTrack className="fin-eh-track" tone="warn" value={x.spend} max={best} />
                <span className="fin-eh-n" data-l="earned">{moneyC(x.earned)}</span>
                <span className="fin-eh-n fin-eh-net" data-l="spent">{moneyC(x.spend)}</span>
                <span className={`fin-eh-n ${x.net < 0 ? "neg" : "pos"}`} data-l={x.net < 0 ? "over" : "left"}>{moneyC(Math.abs(x.net))}</span>
                {x.kept == null ? null : <span className={`fin-eh-kept hub-delta ${x.net < 0 ? "neg is-alert" : "pos is-good"}`}>{x.net < 0 ? "over" : `${Math.round(x.kept * 100)}% kept`}</span>}
              </div>
              {o ? <div className="fin-eh-bbody hub-band-body">
                {x.groups.map(g => {
                  const gk = `${x.k}|${g.name}`, go = openG.has(gk);
                  return (
                    <React.Fragment key={gk}>
                      <div className="fin-eh-prow sp" role="button" tabIndex={0} aria-expanded={go}
                           onClick={() => setOpenG(toggled(openG, gk))} onKeyDown={rowKeys(() => setOpenG(toggled(openG, gk)))}>
                        <ECaret o={go} />
                        <span className="fin-eh-src"><i className={`fin-eh-sw${hxe(g.color)}`} style={{ "--c": g.color }} />{g.name}</span>
                        <HubCharts.BarTrack className="fin-eh-track" barClass={hxe(g.color).trim() || undefined} color={hxe(g.color) ? undefined : g.color} value={g.total} max={gmax} />
                        <span className="dim">{plural(g.n, "charge")}</span>
                        <span className="fin-eh-n fin-eh-net" data-l="spent">{moneyC(g.total)}</span>
                      </div>
                      {go ? <div className="fin-eh-pays">{g.pay.map(p => {
                        const pk = `${gk}|${p.name}`, po = openP.has(pk);
                        return (
                          <React.Fragment key={pk}>
                            <div className="fin-eh-pay" role="button" tabIndex={0} aria-expanded={po}
                                 onClick={() => setOpenP(toggled(openP, pk))} onKeyDown={rowKeys(() => setOpenP(toggled(openP, pk)))}>
                              <ECaret o={po} /><span className="fin-eh-lab"><Payee name={p.name} /></span>
                              <span className="dim">{plural(p.tx.length, "charge")}</span><b>{moneyC(p.total)}</b>
                            </div>
                            {po ? <ul className="fin-eh-list fin-eh-charges">{[...p.tx].sort((a, b) => a.date.localeCompare(b.date)).map((t, i) => (
                              <li key={i}><span>{fmtShortDate(t.date)}</span><span className="dim">{t.category || "Uncategorized"}</span><b>{moneyC(t.amount)}</b></li>))}</ul> : null}
                          </React.Fragment>);
                      })}</div> : null}
                    </React.Fragment>);
                })}
                {x.out.length ? <div className="fin-eh-out">{`not spending: ${plural(x.out.length, "row")}, ${moneyC(x.out.reduce((a, t) => a + t.amount, 0))} (${[...new Set(x.out.map(t => t.category))].join(", ")})`}</div> : null}
              </div> : null}
            </div>);
        })}
      </section>
    );
  }

  function SpendTrend({ d }) {
    const t = d ? d.trend : null;
    return (
      <section className="periods" id="spend-trend">
        <div className="periods-head">
          <h3>trend</h3>
          <span className="pay-note" id="spend-trend-note">{t ? (t.latest_closed
            ? `${fmtMonth(t.latest_closed)} against the months before it` +
              (t.vs_peak != null ? ` · ${share(Math.abs(t.vs_peak))} ${t.vs_peak < 0 ? "below" : "above"} the ${fmtMonth(t.peak_month)} peak` : "")
            : "not enough closed months to compare yet") : ""}</span>
        </div>
        {/* Movers compare the latest CLOSED month against the months before it, the
            current month is excluded from both sides, or every category reads as a
            collapse for the first week of a month. */}
        <div className="sp-movers">{t ? t.movers.map((m, i) => (
          <span className={`sp-mover ${m.delta > 0 ? "sp-up" : "sp-down"}`} key={i}>
            {`${m.group} ${m.delta > 0 ? "+" : "−"}${moneyC(Math.abs(m.delta))}`}
            <span className="sp-mover-sub">{`${moneyC(m.now)} vs ${moneyC(m.baseline)} usual`}</span>
          </span>)) : null}</div>
        <div className="sp-trend-scroll">
          <table className="dow-table" id="spend-trend-table">
            <thead><tr>{t ? <React.Fragment><th>group</th>
              {t.months.map(m => <th className="hub-num" key={m}>{fmtMonth(m)}</th>)}</React.Fragment> : null}</tr></thead>
            <tbody>{t ? t.rows.map((r, i) => (
              <tr key={i}><td>{r.group}</td>
                {t.months.map(m => <td className="hub-num" key={m}>{r.by_month[m] ? moneyC(r.by_month[m]) : "--"}</td>)}
              </tr>)) : null}</tbody>
            <tfoot><tr>{t ? <React.Fragment><td>total</td>
              {t.months.map(m => <td className="hub-num" key={m}>{moneyC(t.totals[m])}</td>)}</React.Fragment> : null}</tr></tfoot>
          </table>
        </div>
      </section>
    );
  }

  // sub (the shell's sub-tab row): overview, subs, recurring or episodes; each band is its own sub-tab.
  function SpendingPanel({ active, sub }) {
    const [d, setD] = useState(null);
    const [err, setErr] = useState(null);
    const started = useRef(false);
    const sy = useSpendYear(d, active);

    useEffect(() => {
      if (!active || started.current) return;
      started.current = true;
      fetch("/finances/api/spending").then(r => r.json()).then(data => {
        if (!data.configured) {
          setErr(data.error
            ? "could not read the book \u2014 see the server log."
            : "The book is not set up, so spending is unavailable. Sync the book and reload.");
          return;
        }
        setErr(null);
        setD(data);
      }).catch(e => {
        console.error("[spending] fetch failed", e);
        started.current = false;   // a network blip should not brick the tab until reload
        setErr("could not load spending \u2014 reopen the tab to retry.");
      });
    }, [active]);

    const rate = useMemo(() => d && sy.earn ? U.esr.hoursRate(sy.earn, d.today) : null, [d, sy.earn]);
    const ov = !sub || sub === "overview";
    return (
      <div className="spending-main fin-panel" role="tabpanel" id="panel-spending" aria-labelledby="tab-spending" tabIndex={0} hidden={!active}>

        <div className="hub-error" id="spend-error" aria-live="polite" hidden={!err}>{err}</div>

        <div className="fin-sub" hidden={!ov}>
        {/* ─── HEAT STRIP: hero, weeks, the picked week, chips, Committed; one reply per year ─── */}
        {d ? <SpendTop d={d} sy={sy}>
          {sy.model ? <SpendWhere m={sy.model} year={sy.year} rate={rate} /> : null}
          {sy.model && sy.year === sy.cyear ? <SpendUpcoming d={d} rate={rate} /> : null}
        </SpendTop> : null}
        {d ? <SpendLedger sy={sy} /> : null}
        </div>

        {/* ─── THE THREE BANDS: descending order of how little say he has ───
            Each row opens to the charges behind it: no figure on this page is one
            he has to take on faith. */}
        <div className="fin-sub" hidden={sub !== "subs"}>
        <Band id="spend-subs" title="subscriptions"
              note="YNAB Subscriptions · last charge"
              fig={d ? <React.Fragment>{moneyC(d.subscriptions.monthly)}{unit("/mo")}</React.Fragment> : null}
              empty={d ? `nothing in the ${d.floor_group} group yet` : ""}
              rows={d ? d.subscriptions.lines.map(r => ({
                name: r.name,
                // A plan the ledger thinks stopped stays on the page, what he stopped
                // paying for is part of how he spends, but it stops counting toward the
                // monthly figure. A plan he has CONFIRMED cancelled never gets here.
                tag: <React.Fragment>{r.live ? null : catTag("stopped")}{r.cadence === "yearly" ? catTag("yearly") : null}</React.Fragment>,
                dim: !r.live,
                fig: <React.Fragment>{moneyC(r.monthly)}{unit("/mo")}</React.Fragment>,
                // A yearly plan's real charge is the number he recognizes on the card;
                // the /mo figure beside it is the twelfth that lets the floor add up.
                sub: `${r.cadence === "yearly" ? `${moneyC(r.charge)}/yr · ` : ""}` +
                     `${plural(r.count, "charge")} · ${moneyC(r.total)} so far · last ${fmtShortDate(r.last)}`,
                txns: r.txns,
              })) : null} />
        </div>

        <div className="fin-sub" hidden={sub !== "recurring"}>
        <Band id="spend-recurring" title="recurring"
              note="3+ months · still charging"
              fig={d ? <React.Fragment>{moneyC(d.recurring.monthly)}{unit("/mo")}</React.Fragment> : null}
              empty="no payee has charged in three separate months yet"
              groupUnit="/mo"
              rows={d ? d.recurring.rows.map(r => ({
                name: r.name,
                group: r.category, amt: r.monthly,
                fig: <React.Fragment>{moneyC(r.monthly)}{unit("/mo")}</React.Fragment>,
                sub: `${plural(r.count, "charge")} over ${plural(r.months, "month")} · ` +
                     `${moneyC(r.total)} total` +
                     (r.categories.length > 1 ? ` · also ${r.categories.filter(c => c !== r.category).join(", ")}` : ""),
                txns: r.txns,
              })) : null} />
        </div>

        <div className="fin-sub" hidden={sub !== "episodes"}>
        <Band id="spend-episodes" title="episodes" note="one-offs · by payee"
              fig={d ? <React.Fragment>{moneyC(d.episodes.total)}
                {d.episodes.share != null ? <span className="sp-band-unit sp-band-share"><span className="sp-sep"> · </span>{share(d.episodes.share)} of everything chosen</span> : null}</React.Fragment> : null}
              empty="no single decision big enough to name yet"
              rows={d ? d.episodes.rows.map(r => ({
                name: r.name,
                group: r.category, amt: r.total,
                tag: r.merged ? <React.Fragment>{" "}<span className="cat-tag">{r.payees.map((p, i) => (
                  <React.Fragment key={i}>{i ? " + " : null}<Payee name={p} /></React.Fragment>))}</span></React.Fragment> : null,
                fig: moneyC(r.total),
                sub: `${dateRange(r.first, r.last)} · ${plural(r.count, "charge")}` +
                     (r.categories.length > 1 ? ` · also ${r.categories.filter(c => c !== r.category).join(", ")}` : ""),
                txns: r.txns,
              })) : null}
              // The tail is a number, not a list: 200-odd payees below the threshold say
              // nothing individually and everything in aggregate.
              rest={d?.rest.payees ? `plus ${moneyC(d.rest.total)} spread across ${plural(d.rest.payees, "smaller payee")}` : ""} />
        </div>

        <div className="fin-sub" hidden={!ov}>

        {/* ─── TREND: group by month, plus what moved against his own baseline ─── */}
        <SpendTrend d={d} />
        </div>

      </div>
    );
  }
  U.SpendingPanel = SpendingPanel;

  // ── Debt ────────────────────────────────────────────────────────────────────
  // consumes: /finances/api/debt, /finances/api/budget, /finances/api/debt/scenarios
  // Live YNAB balances merged with the terms in cards.db, projected by finances/debt.py.

  // The monthly payment he types sticks across reloads. Per browser, not per
  // device, localStorage is the whole store; a settings table would be a database
  // for one number.
  const BUDGET_KEY = "hub.debt.budget";

  function savedBudget() {
    try {
      const v = parseFloat(localStorage.getItem(BUDGET_KEY));
      return Number.isFinite(v) && v >= 0 ? v : null;
    } catch { return null; }   // private mode / storage disabled
  }

  function saveBudget(v) {
    try {
      if (v == null) localStorage.removeItem(BUDGET_KEY);
      else localStorage.setItem(BUDGET_KEY, String(v));
    } catch { /* not worth breaking the tab over */ }
  }

  // Card names are long; cliff labels are not wide. Drop the issuer, keep what tells
  // the cards apart. The loan is named first so the generic issuer strip can't reduce
  // "My Chase Loan" to a bare "Loan".
  function shortName(n) {
    if (/^my chase loan$/i.test(n)) return "Chase Loan";
    return n.replace(/^(Chase|CitiBank|Citi|Discover It|Discover|Amex|American Express)\s+/i, "").trim() || n;
  }

  // ── Payoff timeline ─────────────────────────────────────────────────────────
  // One lane per card carrying a balance: a bar from this month to the month the
  // card clears, so "which card dies when" is read off lane order and bar length,
  // and raising the payment visibly shortens the bars. A promo cliff is a dashed
  // line across every lane; the part of a bar past it is drawn in the alert colour,
  // because that is money still owed at the full rate. A thin total-owed line
  // underneath keeps the debt-free date on the same axis.

  const PAD = { t: 24, r: 76, b: 26 };
  const LANE = 34, TOTAL_H = 44;
  const GAP = 6;

  function DebtChart({ d }) {
    const wrapRef = useRef(null);
    const svgRef = useRef(null);
    const [cw, setCw] = useState(0);
    const [hover, setHover] = useState(null);   // { i, px, boxW } while the pointer is on the chart
    // The SVG scales to its container, so draw at the container's width: measure after
    // every render, and again (debounced) when the window resizes. A hidden tab measures 0;
    // it keeps the last real width and re-measures when it is shown again.
    useLayoutEffect(() => {
      const w = wrapRef.current ? wrapRef.current.clientWidth : 0;
      if (w && w !== cw) setCw(w);
    });
    useEffect(() => {
      let t;
      const onResize = () => {
        clearTimeout(t);
        t = setTimeout(() => { if (wrapRef.current?.clientWidth) setCw(wrapRef.current.clientWidth); }, 150);
      };
      window.addEventListener("resize", onResize);
      return () => { window.removeEventListener("resize", onResize); clearTimeout(t); };
    }, []);

    const timeline = d ? (d.timeline || []) : [];
    // Earliest payoff on top: the lanes read in the order the cards die.
    const cards = d ? (d.cards || []).filter(c => c.balance > 0.005)
      .sort((a, b) => (a.payoff_date || "9999") < (b.payoff_date || "9999") ? -1 : 1) : [];
    const empty = !!d && (!timeline.length || !cards.length);

    let svgProps = { id: "debt-chart", role: "img", "aria-labelledby": "debt-chart-title" };
    let kids = null;
    let tip = null;
    if (d && !empty) {
      const W = Math.max(320, cw || 720);
      // phone: the card name sits over its bar (full width), not in a side column that clips it
      const narrow = W < 640;
      const labelW = narrow ? 4 : 230;
      const padR = narrow ? 100 : PAD.r;
      const LN = narrow ? 52 : LANE;
      const n = timeline.length;
      const iw = W - labelW - padR;
      // Month i occupies the column [x(i), x(i+1)); the plot spans the whole projection.
      const x = (i) => labelW + i / n * iw;
      const monthIdx = (iso) => timeline.findIndex(m => m.month.slice(0, 7) === iso.slice(0, 7));
      const cliffX = (c) => {
        if (!c.promo_end || c.promo_apr == null) return null;
        const i = monthIdx(c.promo_end);
        if (i < 0) return null;
        const day = Number(c.promo_end.slice(8, 10)) || 1;
        return x(i) + (x(i + 1) - x(i)) * (day - 1) / 30;
      };
      // The bar ends part-way through its payoff month, by the share of that month's
      // money the card needed, so a $50 change moves it instead of snapping a column.
      const endX = (c) => {
        const pi = c.payoff_date ? monthIdx(c.payoff_date) : -1;
        if (c.never_pays_off || pi < 0) return x(n);
        return x(pi) + (x(pi + 1) - x(pi)) * (c.payoff_frac ?? 1);
      };
      // Two promos ending a few months apart put their labels on top of each other, so
      // each label takes the first row up where it clears the ones already placed and the
      // plot moves down a row for every extra row used. Width is estimated, not measured
      // (10px text runs about 5.8px a character).
      const cliffLabels = cards.map((c) => {
        const cx = cliffX(c);
        if (cx == null) return null;
        const owed = endX(c) > cx + 0.5;
        const text = `${shortName(c.name)} ${pct0(c.promo_apr)} ends ${fmtShortDate(c.promo_end)}` +
          `${owed ? `, ${pct0(c.apr)} after` : ", cleared before"}`;
        const w = text.length * 5.8;
        const flip = cx > W - padR - 190;
        // On a phone the flipped label would start left of the chart; slide it back in.
        const x0 = Math.max(0, Math.min(flip ? cx - 6 - w : cx + 6, W - w));
        return { cx, owed, text, x0, x1: x0 + w };
      });
      const rowEnds = [];
      cliffLabels.filter(Boolean).sort((a, b) => a.x0 - b.x0).forEach((l) => {
        let r = rowEnds.findIndex(end => l.x0 > end + 8);
        if (r < 0) { r = rowEnds.length; rowEnds.push(0); }
        rowEnds[r] = l.x1;
        l.row = r;
      });
      const top = PAD.t + Math.max(0, rowEnds.length - 1) * 13;
      const laneY = (li) => top + li * (LN + GAP);
      const totalY = laneY(cards.length) + 12;
      const plotBottom = totalY + TOTAL_H;
      const H = plotBottom + PAD.b;

      const parts = [
        <title id="debt-chart-title" key="title">{`Payoff timeline: one bar per card from ` +
          `${fmtMonth(timeline[0].month)} to the month it is paid off, with the total owed ` +
          `underneath. Payoff dates and balances are also in the cards table below.`}</title>,
      ];

      // Month columns: a light rule at each boundary, the label at the column start.
      // At most 8 labels, and never closer than 60px ("Aug 2039" is about 50px wide).
      const step = n <= 9 && iw / n >= 60 ? 1 : Math.max(Math.ceil(n / 8), Math.ceil(60 / (iw / n)));
      for (let i = 0; i <= n; i++) {
        parts.push(<line className="grid" x1={x(i)} x2={x(i)} y1={top - 4} y2={plotBottom} key={`g${i}`} />);
        if (i < n && i % step === 0 && x(i) + 54 < W) {
          parts.push(<text className="axis-x" x={x(i) + 4} y={H - PAD.b + 16} key={`ax${i}`}>{fmtMonth(timeline[i].month)}</text>);
        }
      }

      cards.forEach((c, li) => {
        const y0 = laneY(li);
        const xEnd = endX(c);
        const cx = cliffX(c);
        const crosses = cx != null && xEnd > cx + 0.5;
        const barY = narrow ? y0 + 20 : y0 + 4, barH = narrow ? 24 : LANE - 8;

        const balTxt = `${moneyC(c.balance)}${c.kind === "loan" ? " · loan" : ""}`;
        parts.push(<text className="lane-name" x="0" y={y0 + 14} key={`ln${li}`}>{c.name}</text>);
        parts.push(narrow
          ? <text className="lane-bal" x={W} y={y0 + 14} textAnchor="end" key={`lb${li}`}>{balTxt}</text>
          : <text className="lane-bal" x="0" y={y0 + 28} key={`lb${li}`}>{balTxt}</text>);
        parts.push(<rect className="bar" x={x(0)} y={barY} width={(crosses ? cx : xEnd) - x(0)} height={barH} rx="2" key={`b${li}`} />);
        if (crosses) {
          parts.push(<rect className="bar after-cliff" x={cx} y={barY} width={xEnd - cx} height={barH} rx="2" key={`ac${li}`} />);
        }
        const end = c.never_pays_off ? "never"
          : `${fmtMonth(c.payoff_date)}${c.months_to_payoff ? ` · ${c.months_to_payoff} mo` : ""}`;
        if (xEnd - x(0) >= 120) {
          parts.push(<text className="bar-end" x={xEnd - 8} y={barY + barH / 2 + 4} textAnchor="end" key={`be${li}`}>{end}</text>);
        } else {
          parts.push(<text className="bar-end-out" x={xEnd + 8} y={barY + barH / 2 + 4} key={`bo${li}`}>{end}</text>);
        }
      });

      // Cliffs across every lane. The label says whether the card is still owed there.
      cliffLabels.forEach((l, li) => {
        if (!l) return;
        const { cx, owed } = l;
        const ly = top - 10 - (rowEnds.length - 1 - l.row) * 13;
        parts.push(<line className={`cliff-line${owed ? " owed" : ""}`} x1={cx} x2={cx} y1={ly + 4} y2={plotBottom} key={`cl${li}`} />);
        parts.push(<text className={`cliff-label${owed ? " owed" : ""}`} x={l.x0} y={ly} key={`ct${li}`}>{l.text}</text>);
      });

      // Total owed: the balance at the end of each month, from today's total down to zero.
      const maxT = Math.max(d.totals.debt, ...timeline.map(m => m.total));
      const base = plotBottom - 3;
      const ty = (v) => base - (v / maxT) * (TOTAL_H - 8);
      const pts = [[x(0), ty(d.totals.debt)], ...timeline.map((m, i) => [x(i + 1), ty(m.total)])];
      // The line reaches zero where the last card actually clears, not at the column edge.
      if (timeline[n - 1].total <= 0.005 && d.totals.debt_free_frac != null) {
        pts[n][0] = x(n - 1) + (x(n) - x(n - 1)) * d.totals.debt_free_frac;
      }
      const line = pts.map(([px, py]) => `${px},${py}`).join("L");
      parts.push(<path className="total-area" d={`M${line}L${x(n)},${base}L${x(0)},${base}Z`} key="ta" />);
      parts.push(<path className="total-line" d={`M${line}`} key="tl" />);
      parts.push(<text className="lane-name" x="0" y={narrow ? totalY - 2 : totalY + 18} key="tn">total owed</text>);
      parts.push(narrow
        ? <text className="lane-bal" x={W} y={totalY - 2} textAnchor="end" key="tb">{moneyC(d.totals.debt)}</text>
        : <text className="lane-bal" x="0" y={totalY + 32} key="tb">{moneyC(d.totals.debt)}</text>);

      // Hover layer: a crosshair on the month under the pointer plus a capture rect.
      const at = (evt) => {
        const box = svgRef.current.getBoundingClientRect();
        // The SVG scales to its container, so client px must be mapped back to viewBox px.
        const vx = (evt.clientX - box.left) * (W / box.width);
        return Math.min(n - 1, Math.max(0, Math.floor((vx - labelW) / iw * n)));
      };
      const show = (evt) => {
        const box = wrapRef.current.getBoundingClientRect();
        setHover({ i: at(evt), px: evt.clientX - box.left, boxW: box.width });
      };
      const mid = hover ? (x(hover.i) + x(hover.i + 1)) / 2 : 0;
      parts.push(<line className="crosshair" id="debt-crosshair" y1={top - 4} y2={plotBottom} x1={mid} x2={mid}
                       style={hover ? undefined : { display: "none" }} key="ch" />);
      parts.push(<rect id="debt-capture" x={x(0)} y={top - 4} width={iw} height={plotBottom - top + 4} fill="transparent"
                       onPointerMove={show} onPointerDown={show} onPointerLeave={() => setHover(null)} key="cap" />);

      svgProps = Object.assign(svgProps, { viewBox: `0 0 ${W} ${H}`, width: "100%", height: String(H) });
      kids = parts;

      if (hover) {
        const m = timeline[hover.i];
        const rows = cards.map(c => c.name)
          .map(nm => [nm, m.by_card[nm] || 0])
          .filter(([, v]) => v > 0.005);
        // Flip the tooltip to the other side near the right edge so it never clips.
        tip = {
          left: `${hover.px > hover.boxW - 220 ? hover.px - 200 : hover.px + 16}px`,
          body: (
            <React.Fragment>
              <div className="tip-head">{`end of ${fmtMonth(m.month)}`}</div>
              {rows.map(([nm, v]) => <div className="tip-row" key={nm}><span>{nm}</span><b>{moneyC(v)}</b></div>)}
              <div className="tip-row total"><span>total owed</span><b>{moneyC(m.total)}</b></div>
              <div className="tip-row"><span>interest that month</span><b>{moneyC(m.interest)}</b></div>
              <div className="tip-row"><span>paid that month</span><b>{moneyC(m.paid)}</b></div>
            </React.Fragment>),
        };
      }
    }

    return (
      <div className={`chart-wrap${empty ? " chart-empty" : ""}`} id="debt-chart-wrap" ref={wrapRef}
           data-empty={empty ? "nothing owed \u2014 no trajectory to plot" : undefined}>
        {/* the <title> lives INSIDE the svg to name it for a screen reader */}
        {React.createElement("svg", Object.assign({ ref: svgRef }, svgProps), kids)}
        <div className="chart-tip" id="debt-tip" hidden={!tip} style={tip ? { left: tip.left } : undefined}>{tip ? tip.body : null}</div>
      </div>
    );
  }

  const PAY_KIND = {
    payment: ["payment", "paid down from cash"],
    balance_transfer: ["balance transfer", "moved between cards \u2014 total debt unchanged"],
    credit: ["credit", "refund or reversal"],
  };

  function DebtPanel({ active }) {
    const [data, setData] = useState(null);
    const [err, setErr] = useState(null);
    const [text, setText] = useState("");          // the monthly-payment box
    const [scen, setScen] = useState(null);
    const [derived, setDerived] = useState(null);  // /api/budget, the chain behind the seeded figure
    const D = useRef({ budget: null, derived: null, data: null, loaded: false, seq: 0, scenSeq: 0 }).current;
    const textRef = useRef("");
    const timer = useRef(null);

    function loadScenarios() {
      const base = D.data?.totals;
      if (!base) return Promise.resolve();
      // Row one is the exact figure in the box, so its interest ties to the headline;
      // the steps above it are round numbers he can actually decide to pay.
      const now = D.budget || D.data.minimums_total;
      const floor = Math.ceil(now / 50) * 50;
      const budgets = [now, ...[100, 200, 400, 700, 1000].map(x => floor + x)];
      const url = `/finances/api/debt/scenarios?budgets=${budgets.join(",")}`;
      const seq = ++D.scenSeq;
      return fetch(url).then(x => x.json()).then(r => {
        if (seq !== D.scenSeq) return;   // a newer payment already answered
        setScen(r.scenarios || []);
      }).catch(e => { console.error("[debt] scenarios fetch failed", e); });
    }

    function loadDebt() {
      const seq = ++D.seq;
      const q = new URLSearchParams();
      if (D.budget != null) q.set("budget", String(D.budget));
      return fetch(`/finances/api/debt?${q}`).then(r => r.json()).then(d => {
        if (seq !== D.seq) return;   // a newer request already answered
        if (d.error) { setErr(d.error); return; }
        if (!d.configured) {
          setErr("The book is not set up, so balances are unavailable. Sync the book and reload.");
          return;
        }
        setErr(null);
        D.data = d;
        // First load only. What he last typed wins, a monthly payment he set is a
        // decision, not a default to be overwritten every visit. Absent a saved
        // figure, seed the DERIVED capacity (projected earnings minus what he
        // actually spends); never a rounded or invented one, because the old
        // round-up-to-$10 seed produced $250, a number nobody chose, which then got
        // read back as his real capacity. If the derivation fails too, fall back to
        // the summed minimums, which is at least a true number.
        if (D.budget == null) {
          return fetch("/finances/api/budget")
            .then(r => (r.ok ? r.json() : null))
            .catch(() => null)
            .then(dv => {
              D.derived = dv;
              setDerived(dv);
              D.budget = savedBudget() ?? D.derived?.budget ?? d.minimums_total;
              textRef.current = String(D.budget);
              setText(String(D.budget));
              return loadDebt();
            });
        }
        setData(d);
        return loadScenarios();
      }).catch(e => {
        if (seq !== D.seq) return;
        console.error("[debt] fetch failed", e);
        setErr("could not load debt data \u2014 see the console.");
      });
    }

    useEffect(() => {
      if (!active || D.loaded) return;
      D.loaded = true;
      loadDebt();
    }, [active]);

    function onBudget(e) {
      const v = e.target.value;
      textRef.current = v;
      setText(v);
      clearTimeout(timer.current);
      // Each keystroke would otherwise fire a full multi-scenario simulation.
      timer.current = setTimeout(() => {
        const raw = textRef.current.trim();
        if (!raw) {
          // Emptying the field is how he gets back to the derived figure. The
          // input is deliberately NOT refilled here, rewriting the box while he
          // is mid-edit would fight his typing; the seed returns on next load.
          saveBudget(null);
          D.budget = D.derived?.budget ?? D.data?.minimums_total ?? 0;
        } else {
          const n = parseFloat(raw);
          D.budget = Number.isFinite(n) && n >= 0 ? n : 0;
          saveBudget(D.budget);
        }
        loadDebt();
      }, 250);
    }
    useEffect(() => () => clearTimeout(timer.current), []);

    const d = data;
    const t = d ? d.totals : null;
    // Total debt leads; the other three sit beside it as a quiet readout
    // (Workbench set debt-headline-figures, option A, 2026-12-07).
    const debtSub = d ? `${(d.cards || []).filter(c => c.balance > 0.005).length} accounts carrying a balance` : "";
    const READOUT = [
      ["interest", "Interest this month", d ? moneyC(t.monthly_interest) : "--"],
      ["apr", "Blended apr", d ? pct(t.blended_apr) : "--"],
      ["free", "Debt free", !d ? "--" : t.debt_free ? fmtMonth(t.debt_free) : "never"],
    ];

    // Show the chain, not just the number. A seeded figure with no visible
    // derivation is how $250 and $1,200 both got mistaken for his real capacity.
    const dv = derived;
    const mins = d ? `min ${money0(d.minimums_total)}` : "";
    const minsLine = !d ? "" : dv?.budget != null
      ? `${mins} · budget ${moneyC(dv.budget)} = ${money0(dv.projection[0].earnings)} earned − ${money0(dv.typical_spend)} spent`
      : mins;
    // the full derivation lives in the hover title, not on the page
    const minsWhy = dv?.budget != null
      ? `${dv.budget_month}: ${dv.typical_spend_source}; ${dv.assumed_shifts_per_week} shifts/wk assumed past ${dv.roster_horizon}` : undefined;

    const cliffs = d ? (d.cards || []).filter(c => c.promo_end && c.balance > 0.005 && c.promo_monthly_needed != null) : [];
    // Cards table, highest rate first, which is also the order to attack them in.
    const rows = d ? [...(d.cards || [])].sort((a, b) => b.current_apr - a.current_apr || b.balance - a.balance) : [];
    // Anything the projection had to assume or reconcile is stated, not buried.
    const notes = d ? (d.cards || []).flatMap(c => (c.notes || []).map(n => [c.name, n])) : [];
    const payments = d ? (d.payments || []) : [];
    const baseInt = scen?.[0] ? scen[0].total_interest : 0;

    return (
      <div className="debt-main fin-panel" role="tabpanel" id="panel-debt" aria-labelledby="tab-debt" tabIndex={0} hidden={!active}>

        <div className="hub-error" id="debt-error" aria-live="polite" hidden={!err}>{err}</div>

        {/* ─── HEADLINE FIGURES: the four numbers worth knowing without reading anything else ─── */}
        <section className="debt-stats" id="debt-stats">
          <div className="dx-lead" data-k="debt">
            <h3>Total debt</h3>
            <div className="dx-big hub-stat-v">{d ? moneyC(t.debt) : "--"}</div>
            <div className="dx-sub">{debtSub}</div>
          </div>
          <dl className="dx-rd">
            {READOUT.map(([k, label, v]) => (
              <div className={`dx-p${k === "free" && d && !t.debt_free ? " bad" : ""}`} data-k={k} key={k}>
                <dt>{label}</dt><dd className="hub-stat-v">{v}</dd>
              </div>))}
          </dl>
        </section>

        {/* promo cards that revert to full APR on a fixed date; empty when none are close */}
        <section className="cliffs" id="debt-cliffs" hidden={!cliffs.length}>{cliffs.map(c => {
          const days = daysUntil(c.promo_end);
          // Under a year out is when the monthly number starts to hurt; flag it louder.
          const sev = days < 180 ? "serious" : "warn";
          return (
            <div className={`cliff ${sev}`} key={c.name}>
              <div className="cliff-h">{`${c.name}: ${pct0(c.promo_apr)} ends in ${days} days`}{" "}
                <span className="then">{`${fmtShortDate(c.promo_end)}, then ${pct0(c.apr)}`}</span></div>
              <div className="cliff-b">{`${moneyC(c.balance)} outstanding · `}
                <b>{`${moneyC(c.promo_monthly_needed)}/mo`}</b>{" clears it before the rate flips"}
              </div></div>);
        })}</section>

        {/* ─── TRAJECTORY: controls sit above the chart they drive ─── */}
        <section className="traj">
          <div className="traj-head">
            <h3>trajectory</h3>
            <div className="traj-controls">
              <label htmlFor="debt-budget">monthly payment</label>
              <input id="debt-budget" type="number" min="0" step="10" inputMode="decimal" aria-describedby="debt-mins"
                     value={text} onChange={onBudget} />
            </div>
          </div>
          {/* where the seeded figure came from: its own line, so the chain is readable
              instead of wrapping around the input it explains */}
          <p className="traj-basis" id="debt-mins" title={minsWhy}>{minsLine}</p>

          <figure className="chart-figure">
            <DebtChart d={d} />
            {/* bar = months until the card is paid off at this payment; red past the dashed line = still owed after its 0% ends */}
          </figure>
        </section>

        {/* ─── PER-CARD DETAIL: also the chart's table view ─── */}
        <section className="debt-cards">
          <h3>cards</h3>
          <table id="debt-table">
            <thead><tr>
              <th>card</th>
              <th className="hub-num">balance</th>
              <th className="hub-num">APR</th>
              <th className="hub-num">used</th>
              <th className="hub-num">min</th>
              <th className="hub-num">interest/mo</th>
              <th className="hub-num">total interest</th>
              <th>paid off</th>
            </tr></thead>
            <tbody>{rows.map(c => {
              // While a promo holds, current_apr IS the promo rate, printing both reads as
              // "0.00% 0.00% until Dec 25". Show the live rate once, and what it becomes.
              const inPromo = c.promo_end && c.promo_apr != null && daysUntil(c.promo_end) > 0;
              const zero = c.balance <= 0.005;
              return (
                <tr className={zero ? "zeroed" : ""} key={c.name}>
                  <td className="dt-first">{c.name}{c.kind === "loan" ? <span className="tag">loan</span> : null}
                    {c.due_day ? <div className="then">{`due the ${ordinal(c.due_day)}`}</div> : null}</td>
                  <td className="hub-num" data-label="balance">{c.balance < -0.005
                    ? <React.Fragment>{moneyC(-c.balance)}<div className="then">credit</div></React.Fragment> : moneyC(c.balance)}</td>
                  <td className="hub-num" data-label="APR"><span className={`rate${inPromo ? " promo" : ""}`}>{pct(c.current_apr)}</span>
                    {inPromo ? <div className="then">{`until ${fmtShortDate(c.promo_end)}, then ${pct(c.apr)}`}</div> : null}</td>
                  <td className="hub-num" data-label="used">{c.utilization != null
                    ? <React.Fragment>{`${zero ? 0 : c.utilization}%`}<div className="then">{`of ${money0(c.credit_limit)}`}</div></React.Fragment> : "--"}</td>
                  <td className="hub-num" data-label="min">{moneyC(c.min_payment)}</td>
                  <td className="hub-num" data-label="interest/mo">{moneyC(c.monthly_interest)}</td>
                  <td className="hub-num" data-label="total interest">{moneyC(c.total_interest)}</td>
                  <td data-label="paid off">{zero ? <span className="good">clear</span>
                    : c.never_pays_off ? <span className="bad">never</span>
                    : c.payoff_date ? <React.Fragment>{fmtMonth(c.payoff_date)}<div className="then">{`${c.months_to_payoff} mo`}</div></React.Fragment> : "--"}</td>
                </tr>);
            })}</tbody>
          </table>
          <ul className="card-notes" id="debt-notes">{notes.map(([n, txt], i) => (
            <li key={i}><b>{n}</b>{` \u2014 ${txt}`}</li>))}</ul>
        </section>

        {/* ─── WHAT-IF: the same debt at several payment levels ─── */}
        <section className="scenarios">
          <h3>at a higher monthly payment</h3>
          <table id="scenario-table">
            <thead><tr>
              <th className="hub-num">monthly payment</th>
              <th>debt free</th>
              <th className="hub-num">months</th>
              <th className="hub-num">total interest</th>
              <th className="hub-num">vs. now</th>
            </tr></thead>
            <tbody>{(scen || []).map((s, i) => {
              const saved = baseInt - s.total_interest;
              return (
                <tr className={i === 0 ? "current" : ""} key={i}>
                  <td className="hub-num dt-first">{moneyC(s.monthly_budget)}{i === 0 ? <span className="tag">now</span> : null}</td>
                  <td data-label="debt free">{s.debt_free ? fmtMonth(s.debt_free) : "never"}</td>
                  <td className="hub-num" data-label="months">{s.months != null ? s.months : "--"}</td>
                  <td className="hub-num" data-label="total interest">{moneyC(s.total_interest)}</td>
                  <td data-label="vs. now" className={`hub-num ${saved > 0 ? "good" : ""}`}>{i === 0 ? "--" : `saves ${moneyC(saved)}`}</td>
                </tr>);
            })}</tbody>
          </table>
        </section>

        {/* ─── PAYMENTS: what actually went out, and to which card ─── */}
        <section className="payments">
          <div className="payments-head">
            <h3>payments</h3>
            <span className="pay-note">last 180 days, from YNAB</span>
          </div>
          <table id="payments-table">
            <thead><tr>
              <th>date</th>
              <th>to card</th>
              <th className="hub-num">amount</th>
              <th>from</th>
              <th>kind</th>
            </tr></thead>
            <tbody>{!d ? null : !payments.length
              ? <tr><td colSpan="5" className="empty-row">no card payments in the last 180 days</td></tr>
              : payments.map((p, i) => {
                const [label, why] = PAY_KIND[p.kind] || [p.kind, ""];
                return (
                  <tr className={`pk-${p.kind}`} key={i}>
                    <td data-label="date">{fmtShortDate(p.date)}</td>
                    <td className="dt-first">{p.card}</td>
                    <td className="hub-num" data-label="amount">{moneyC(p.amount)}</td>
                    <td data-label="from"><Payee name={p.source || p.payee} /></td>
                    <td data-label="kind"><span className="kind">{label}</span>{p.kind === "payment" ? "" : <div className="then">{why}</div>}</td>
                  </tr>);
              })}</tbody>
          </table>
        </section>

      </div>
    );
  }
  U.DebtPanel = DebtPanel;

  // ── Stocks ──────────────────────────────────────────────────────────────────
  // Reads /stocks/api/* (stocks.db stays its own file). Ported from the standalone /stocks page into
  // the finances umbrella.

  const sMoney = (n) => (n == null) ? "\u2014" : `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const sPct = (n) => {
    if (n == null) return "\u2014";
    const cls = n >= 0 ? "pct-pos" : "pct-neg";
    return <span className={cls}>{`${n >= 0 ? "+" : ""}${n.toFixed(2)}%`}</span>;
  };
  const sDate = (s) => s ? s.slice(0, 10) : "\u2014";

  function sortRows(list, key) {
    const arr = list.slice();
    if (key === "score") {
      arr.sort((a, b) => (b.latest_viability_score || 0) - (a.latest_viability_score || 0));
    } else if (key === "distance") {
      // stale rows sink: a game plan predating known-changed facts shouldn't rank
      // as "close to entry" beside a fresh one.
      const live = arr.filter(r => !r.stale && r.distance_to_entry_pct !== null);
      const rest = arr.filter(r => r.stale || r.distance_to_entry_pct === null);
      live.sort((a, b) => Math.abs(a.distance_to_entry_pct) - Math.abs(b.distance_to_entry_pct));
      return live.concat(rest);
    } else if (key === "ticker") {
      arr.sort((a, b) => a.ticker.localeCompare(b.ticker));
    } else {
      arr.sort((a, b) => new Date(b.last_analyzed) - new Date(a.last_analyzed));
    }
    return arr;
  }

  // fixed direction per sort key, there's no ascending/descending toggle, each
  // key always sorts the same way (see sortRows above), so aria-sort just states it.
  const SORT_DIR = { score: "descending", distance: "ascending", ticker: "ascending", recency: "descending" };
  const enterSpace = (go) => (ev) => {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    ev.preventDefault();
    go();
  };

  function StocksPanel({ active }) {
    const [rows, setRows] = useState(null);
    const [sortKey, setSortKey] = useState("recency");
    const [inited, setInited] = useState(false);
    const [detail, setDetail] = useState(null);     // the last stock opened
    const [open, setOpen] = useState(false);
    const [tick, setTick] = useState(0);            // bumps on each open, to scroll to it
    const started = useRef(false);
    const asked = useRef(0);                         // newest detail request
    const detailRef = useRef(null);

    useEffect(() => {
      if (!active || started.current) return;
      started.current = true;
      setInited(true);
      fetch("/stocks/api/stocks").then(r => r.json()).then(data => {
        setRows(data);
      }).catch(e => console.error("[stocks] watchlist fetch failed", e));
    }, [active]);

    useEffect(() => {
      if (tick && detailRef.current) detailRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
    }, [tick]);

    function openDetail(ticker) {
      const mine = ++asked.current;
      fetch(`/stocks/api/stocks/${encodeURIComponent(ticker)}`).then(r => {
        if (!r.ok) throw new Error("not found");
        return r.json();
      }).then(s => {
        if (mine !== asked.current) return;   // another stock was picked while this loaded
        setDetail(s);
        setOpen(true);
        setTick(t => t + 1);
      }).catch(e => console.error("[stocks] detail fetch failed", e));
    }

    // one analysis date and one stale state for every row is said once, in a stamp, not per row
    const dates = rows?.length ? [...new Set(rows.map(r => sDate(r.last_analyzed)))] : [];
    const oneDate = dates.length === 1;
    const allStale = !!rows?.length && rows.every(r => r.stale);
    const s = detail;
    const latest = (s?.history?.[0]) || {};
    const v = (x) => x || "\u2014";
    // a plain function, not a component: a component declared here would remount each header on every
    // render and drop the focus a keyboard sort just gave it
    const th = (k, label, num) => {
      const on = inited && sortKey === k;
      return (
        <th className={`hub-sortable${num ? " hub-num" : ""}${on ? " hub-sorted" : ""}`} data-sort={k} key={k}
            tabIndex={inited ? 0 : undefined} aria-sort={inited ? (on ? SORT_DIR[sortKey] : "none") : undefined}
            onClick={inited ? () => setSortKey(k) : undefined}
            onKeyDown={inited ? enterSpace(() => setSortKey(k)) : undefined}>{label}</th>);
    };

    return (
      <div className="stocks-main fin-panel" role="tabpanel" id="panel-stocks" aria-labelledby="tab-stocks" tabIndex={0} hidden={!active}>

        {oneDate ? <p className="fin-wl-stamp">{`analyzed ${fmtShortDate(dates[0])}${allStale ? " · all stale" : ""}`}</p> : null}
        <div className="watchlist-scroll">
        <table className="hub-table watchlist" id="watchlist-table">
          <thead>
            <tr>
              {th("ticker", "ticker")}
              <th>company</th>
              {th("score", "score")}
              <th>verdict</th>
              <th className="hub-num">price</th>
              <th className="hub-num">entry</th>
              <th className="hub-num">target</th>
              <th className="hub-num">stop</th>
              {th("distance", "dist. to entry", true)}
              {oneDate ? null : th("recency", "last analyzed")}
            </tr>
          </thead>
          <tbody id="watchlist-body">{rows?.length ? sortRows(rows, sortKey).map(r => {
            const verdict = r.latest_verdict_summary || "";
            return (
              <tr data-ticker={r.ticker} tabIndex={0} className={r.stale ? "row-stale" : ""} key={r.ticker}
                  onClick={() => openDetail(r.ticker)} onKeyDown={enterSpace(() => openDetail(r.ticker))}>
                <td>{r.ticker}{r.stale && !allStale ? <span className="stale-flag" title="stale &mdash; 30d+ since last analysis, or earnings has passed">⚠</span> : null}
                  <small className="wl-co-m">{r.company}</small></td>
                <td className="wl-co" title={r.company}>{r.company}</td>
                <td><span className="score-badge">{r.latest_viability_score ?? "\u2014"}</span></td>
                <td className="verdict-cell" title={verdict}>{verdict}</td>
                <td className="hub-num">{sMoney(r.current_price)}{r.price_stale ? " *" : ""}</td>
                <td className="hub-num">{sMoney(r.trade_entry_num)}</td>
                <td className="hub-num">{sMoney(r.trade_target_num)}</td>
                <td className="hub-num">{sMoney(r.trade_stop_num)}</td>
                <td className="hub-num">{sPct(r.distance_to_entry_pct)}</td>
                {oneDate ? null : <td>{sDate(r.last_analyzed)}</td>}
              </tr>);
          }) : null}</tbody>
        </table>
        </div>
        <div className="hub-empty-state empty" id="watchlist-empty" style={{ display: rows && !rows.length ? "block" : "none" }}>no tickers analyzed yet &mdash; run <code>/stock &lt;TICKER&gt;</code> to add one.</div>

        <div className={`detail${open ? " open" : ""}`} id="detail" ref={detailRef}>
          <div className="detail-head">
            <div>
              <h2 id="d-ticker">{s ? s.ticker : ""}</h2>
              <div className="sub" id="d-sub">{s ? `${s.company} · ${s.sector} · score ${s.latest_viability_score ?? "\u2014"}` : ""}</div>
            </div>
            <button className="detail-close" id="d-close" type="button" onClick={() => setOpen(false)}>close</button>
          </div>

          <div className="case-grid">
            <div className="case-card bull"><h4>bull case</h4>
            <div id="d-bull">{s ? v(latest.bull_case) : ""}</div></div>
            <div className="case-card base"><h4>base case</h4>
            <div id="d-base">{s ? v(latest.base_case) : ""}</div></div>
            <div className="case-card bear"><h4>bear case</h4>
            <div id="d-bear">{s ? v(latest.bear_case) : ""}</div></div>
          </div>

          <div className="block-grid">
            <div className="block">
              <h3>long-term thesis</h3>
              <dl>
                <dt>thesis</dt><dd id="d-lt-thesis">{s ? v(latest.lt_thesis) : ""}</dd>
                <dt>fair value</dt><dd id="d-lt-fair">{s ? v(latest.lt_fair_value) : ""}</dd>
                <dt>allocation</dt><dd id="d-lt-alloc">{s ? v(latest.lt_allocation) : ""}</dd>
                <dt>exit triggers</dt><dd id="d-lt-exit">{s ? v(latest.lt_exit_triggers) : ""}</dd>
              </dl>
            </div>
            <div className="block">
              <h3>trade setup</h3>
              <dl>
                <dt>entry</dt><dd id="d-tr-entry">{s ? v(latest.trade_entry) : ""}</dd>
                <dt>targets</dt><dd id="d-tr-targets">{s ? v(latest.trade_targets) : ""}</dd>
                <dt>stop</dt><dd id="d-tr-stop">{s ? v(latest.trade_stop) : ""}</dd>
                <dt>timeframe</dt><dd id="d-tr-timeframe">{s ? v(latest.trade_timeframe) : ""}</dd>
                <dt>risk:reward</dt><dd id="d-tr-rr">{s ? v(latest.trade_risk_reward) : ""}</dd>
              </dl>
            </div>
          </div>

          <h3 className="hist-head">run history</h3>
          <ul className="history-list" id="d-history">{s ? ((s.history || []).length ? s.history.map((h, i) => (
            <li key={i}><span className="h-date">{sDate(h.run_date)}</span>
              <span className="h-score">{h.viability_score ?? "\u2014"}</span>
              <span className="h-verdict">{h.verdict_summary || ""}</span></li>))
            : <li>no runs recorded.</li>) : null}</ul>
        </div>

        <div className="not-advice">not financial advice &mdash; personal research notes only.</div>

      </div>
    );
  }
  U.StocksPanel = StocksPanel;
})();
