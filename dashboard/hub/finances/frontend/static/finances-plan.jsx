/* Finances · the Plan tab (React): the money waterfall over /finances/api/plan (finances/plan.py).
   Five ordered steps; the current one is the first not done. Every step names its source and as-of
   time, and "needs review" is its own state: a missing input never reads as done. The approved plan
   comes from session obsidian-vault-07 (2026-11-23); Debt is the tab's other sub-tab. */
(() => {
  const { useState, useEffect } = React;
  const U = window.FinancesUI;
  const { moneyC, fmtShortDate, sourceLabel } = U;

  const STATE = { done: "done", current: "now", todo: "next", needs_review: "needs review", ongoing: "ongoing" };
  const longDate = iso => `${fmtShortDate(iso)}, ${iso.slice(0, 4)}`;
  const asOf = at => !at ? "no as-of time" : at.length > 10
    ? `as of ${fmtShortDate(at.slice(0, 10))} ${at.slice(11, 16)}` : `as of ${longDate(at)}`;
  const pct = u => `${Math.round(u * 100)}%`;
  const money = v => v == null ? "not read" : moneyC(v);

  function Fig({ label, children }) {
    return <div className="fin-plan-fig"><dt>{label}</dt><dd>{children}</dd></div>;
  }

  // A filled bar with its two numbers beside it, never on its own.
  function Toward({ have, want }) {
    const w = want ? Math.max(0, Math.min(1, have / want)) : 0;
    return <HubCharts.BarTrack className="fin-plan-bar" decorative tone="series-1" value={w} max={1} />;
  }

  function Amounts({ s }) {
    const a = s.amounts || {};
    switch (s.key) {
      case "apr_debt": return (
        <React.Fragment>
          {a.accounts?.length ? <table className="hub-table fin-plan-tbl"><tbody>{a.accounts.map(x => (
            <tr key={x.name}><td>{x.name}</td><td>{x.apr}% APR</td><td>{moneyC(x.balance)}</td></tr>))}</tbody></table>
            : <p className="fin-plan-line">No balance carrying an APR.</p>}
          {a.no_terms?.length ? <p className="fin-plan-line">No card terms on file: {a.no_terms.join(", ")}</p> : null}
          {a.total != null ? <dl className="fin-plan-figs"><Fig label="Total">{moneyC(a.total)}</Fig></dl> : null}
        </React.Fragment>);
      case "emergency": return (
        <dl className="fin-plan-figs">
          <Fig label="EverBank savings">{money(a.balance)}</Fig>
          <Fig label="Target">{money(a.target)}</Fig>
          {a.target ? <Toward have={a.balance || 0} want={a.target} /> : null}
          <Fig label="Typical month, estimate">{money(a.typical_spend)}</Fig>
        </dl>);
      case "citi_promo": return (
        <dl className="fin-plan-figs">
          <Fig label="Citi balance">{money(a.balance)}</Fig>
          <Fig label="Used">{a.utilization == null ? "no limit on file" : `${pct(a.utilization)} of ${moneyC(a.limit)}`}</Fig>
          {a.pay_by ? <Fig label="Pay by">{longDate(a.pay_by)}</Fig> : null}
          {a.promo_end ? <Fig label="0% ends">{longDate(a.promo_end)}</Fig> : null}
          {a.hold_target != null ? <Fig label="Hold in EverBank">{moneyC(a.hold_target)}</Fig> : null}
        </dl>);
      case "roth": return (
        <dl className="fin-plan-figs">
          <Fig label="Roth IRA">{a.opened ? money(a.balance) : "not opened"}</Fig>
          {a.target ? <Fig label="2026 target (IRS max)">{money(a.target)}</Fig> : null}
          {a.target && a.opened ? <Fig label="To go">{money(a.to_go)}</Fig> : null}
          {a.deadline ? <Fig label="Deadline for 2026">{longDate(a.deadline)}</Fig> : null}
        </dl>);
      case "brokerage": return (
        <dl className="fin-plan-figs">
          <Fig label="Brokerage">{a.opened ? money(a.balance) : "after the Roth"}</Fig>
        </dl>);
      default: return null;
    }
  }

  // The split's cash walk, one column per Monday week: money in and out, the balance at the week's end.
  // Picked on Workbench (fin-plan-cash-look, option d, 2026-11-26).
  function WeekColumns({ walk }) {
    const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const weeks = [];
    walk.forEach((w, i) => {
      const d = new Date(`${w.date.slice(0, 10)}T00:00:00`);
      d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      const k = iso(d);
      let wk = weeks[weeks.length - 1];
      if (!wk || wk.k !== k) weeks.push(wk = { k, mon: d, items: [] });
      wk.items.push({ ...w, i });
    });
    return (
      <div className="fin-plan-weeks">{weeks.map((wk, n) => {
        const sun = new Date(wk.mon); sun.setDate(sun.getDate() + 6);
        const due = wk.items.some(w => w.amount < 0);
        const end = wk.items[wk.items.length - 1].after;
        return (
          <section key={wk.k} className={`fin-plan-wk${due ? " is-due" : ""}`}>
            <p className="fin-plan-wk-h"><span>{n === 0 ? "This week" : `Week of ${fmtShortDate(wk.k)}`}</span>
              <small>{fmtShortDate(wk.k)} to {wk.mon.getMonth() === sun.getMonth() ? sun.getDate() : fmtShortDate(iso(sun))}</small></p>
            <ul>{wk.items.map(w => (
              <li key={w.i}>
                <span>{w.amount == null ? "Checking now" : w.amount > 0 ? `Paycheck ${fmtShortDate(w.date)}` : U.acctLabel({ name: w.what })}
                  {w.amount < 0 ? <small>{fmtShortDate(w.date)}{w.detail ? `, ${w.detail}` : ""}</small> : null}</span>
                <span className={`fin-plan-num${w.amount > 0 ? " is-held" : w.amount < 0 ? " is-owed" : ""}`}>
                  {w.amount == null ? moneyC(w.after) : `${w.amount < 0 ? "−" : "+"}${moneyC(Math.abs(w.amount))}`}</span>
              </li>))}</ul>
            <p className="fin-plan-wk-end"><small>{due ? "left after paying" : "end of week"}</small>
              <b className={`fin-plan-num${end < 0 ? " is-owed" : ""}`}>{moneyC(end)}</b></p>
          </section>);
      })}</div>);
  }

  // A card whose 0% ends within 60 days: paid in full first, APR debt the day cash allows, the rest to savings.
  function SplitCard({ sp }) {
    if (!sp) return null;
    const head = (
      <div className="fin-plan-head">
        <span className="fin-plan-n" aria-hidden="true">!</span>
        <h3>{sp.card} 0% ends {longDate(sp.promo_end)}</h3>
        <span className="fin-plan-state">{sp.status === "ok" ? "covered" : sp.status === "short" ? "short" : "needs review"}</span>
      </div>);
    if (sp.status === "needs_review") return (
      <section className={`hub-th3p-surface fin-plan-step fin-plan-split is-needs_review`} data-key="split">
        {head}<p className="fin-plan-line">Could not read checking balances or the paycheck forecast.</p>
      </section>);
    return (
      <section className={`hub-th3p-surface fin-plan-step fin-plan-split is-${sp.status === "ok" ? "current" : "needs_review"}`} data-key="split">
        {head}
        {sp.status === "short" ? <p className="fin-plan-alert" role="status">Short {moneyC(sp.short)} by {longDate(sp.pay_by)}</p> : null}
        <WeekColumns walk={sp.walk} />
        <p className="fin-plan-src">{asOf(sp.cash_as_of)}</p>
      </section>);
  }

  // Step 0 of the plan, earning power: GROSS pay this year against last, per source.
  function GrowIncome({ inc }) {
    if (!inc) return (
      <section className="hub-th3p-surface fin-plan-step fin-plan-income">
        <div className="fin-plan-head"><span className="fin-plan-n" aria-hidden="true">+</span><h3>Grow income</h3></div><p className="fin-plan-line">Could not read earnings.db.</p>
      </section>);
    const { years: y, to_date: t } = inc;
    const ch = t.change == null ? null : `${t.change >= 0 ? "+" : "-"}${pct(Math.abs(t.change))}`;
    return (
      <section className="hub-th3p-surface fin-plan-step fin-plan-income" data-key="income">
        <div className="fin-plan-head">
          <span className="fin-plan-n" aria-hidden="true">+</span>
          <h3>Grow income</h3>
          <span className="fin-plan-state">ongoing</span>
        </div>
        <dl className="fin-plan-figs">
          <Fig label={`${y.this} so far`}>{moneyC(t.this)}</Fig>
          <Fig label={`${y.last} to ${fmtShortDate(t.through)}`}>{moneyC(t.last)}</Fig>
          {ch ? <Fig label="Change">{ch}</Fig> : null}
        </dl>
        <table className="hub-table fin-plan-tbl fin-plan-inc-tbl">
          <thead><tr><th>Source</th><th>{y.last}</th><th>{y.this}</th></tr></thead>
          <tbody>{inc.sources.map(s => (
            <tr key={s.source}><td>{sourceLabel(s.source)}</td><td>{moneyC(s.last)}</td><td>{moneyC(s.this)}</td></tr>))}
            <tr className="is-total"><td>Total</td><td>{moneyC(inc.totals.last)}</td><td>{moneyC(inc.totals.this)}</td></tr>
          </tbody>
        </table>
        {!t.comparable && inc.first ? <p className="fin-plan-line">{y.last} data from {longDate(inc.first)}</p> : null}
        <p className="fin-plan-src">Gross pay · {inc.as_of ? `through ${longDate(inc.as_of)}` : "no pay on file"}</p>
      </section>);
  }

  function Step({ s, current }) {
    const cur = s.n === current;
    return (
      <li className={`hub-th3p-surface fin-plan-step is-${s.status}${cur ? " is-current" : ""}`}
          data-key={s.key} data-n={s.n} data-status={s.status} aria-current={cur ? "step" : undefined}>
        <div className="fin-plan-head">
          <span className="fin-plan-n" aria-hidden="true">{s.n}</span>
          <h3>{s.title}</h3>
          <span className="fin-plan-state">{STATE[s.status] || s.status}</span>
        </div>
        {s.alert ? <p className="fin-plan-alert" role="status">{s.alert}</p> : null}
        <Amounts s={s} />
        <p className="fin-plan-src">{asOf(s.as_of)}</p>
      </li>
    );
  }

  function PlanPanel({ active }) {
    const [d, setD] = useState(null);
    const [err, setErr] = useState(null);
    const [started, setStarted] = useState(false);

    useEffect(() => {
      if (!active || started) return;
      setStarted(true);
      fetch("/finances/api/plan").then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(x => { setD(x); setErr(null); })
        .catch(e => { console.error("[plan] fetch failed", e); setStarted(false); setErr("could not load the plan; reopen the tab to retry."); });
    }, [active]);

    // Order on the page: APR debt (27% now), then the 0% card with a deadline, then income, then the rest.
    const steps = d ? d.steps : [];
    const first = steps.filter(s => s.key === "apr_debt"), rest = steps.filter(s => s.key !== "apr_debt");
    const list = xs => <ol className="hub-th3p-stack fin-plan-steps">{xs.map(s => <Step s={s} current={d.current} key={s.key} />)}</ol>;
    return (
      <div className="fin-panel fin-plan" role="tabpanel" id="panel-plan" aria-labelledby="tab-plan" tabIndex={0} hidden={!active}>
        {err ? <div className="hub-error" role="alert">{err}</div> : null}
        {!d ? (err ? null : <p className="figs-loading">loading...</p>) : (
          <div className="hub-th3p-stack fin-plan-col">
            {list(first)}
            <SplitCard sp={d.split} />
            <GrowIncome inc={d.income} />
            {list(rest)}
          </div>)}
      </div>
    );
  }
  U.PlanPanel = PlanPanel;
})();
