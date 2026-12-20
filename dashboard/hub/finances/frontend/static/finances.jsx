/* Finances · the page shell (React): the rail, the title row, the sub-tab row, the #hash, the phone
   drawer and the mount. The React root is the template's <main id="body"> inside the tabbed hero
   3-pane pane; the rail section, top bar and footer are the template's. Each tab body sits in its own
   TabBoundary, so one broken tab shows "failed to load" with Retry and the rest of the page keeps
   working; the page-wide Boundary only catches the shell itself. */
(() => {
  const { useState, useEffect } = React;
  const U = window.FinancesUI;
  const root = document.getElementById("body");

  // Hash grammar: "#<tab>" or "#<tab>/<sub>" (U.parseHash). A pick sets location.hash, which pushes
  // history; a normalization (#debt, an unknown tab or sub, a bare tab with sub-tabs) replaces it.
  const settle = accounts => {
    const loc = U.parseHash(location.hash, accounts);
    const h = U.hashOf(loc);
    if (location.hash !== h) history.replaceState(null, "", h);
    return loc;
  };

  // window.__FIN_THROW = "<tab>" makes that tab's body throw (finances_page_check.py's hook).
  function Throw({ tab }) {
    if (window.__FIN_THROW === tab) throw new Error(`__FIN_THROW ${tab}`);
    return null;
  }

  // One per tab. Retry clears the error and remounts the tab's body (a new key), so it reloads its data.
  class TabBoundary extends React.Component {
    constructor(p) { super(p); this.state = { err: null, n: 0 }; }
    static getDerivedStateFromError(err) { return { err }; }
    componentDidCatch(err) { console.error(`[finances] ${this.props.tab} tab failed`, err); }
    render() {
      const { tab, active, children } = this.props;
      if (this.state.err) return (
        <div className="hub-error fin-tab-error" role="alert" hidden={!active}>
          {U.LABEL[tab]} failed to load{" "}
          <button className="hub-btn" type="button" onClick={() => this.setState(s => ({ err: null, n: s.n + 1 }))}>Retry</button>
        </div>);
      return <React.Fragment key={this.state.n}><Throw tab={tab} />{children}</React.Fragment>;
    }
  }

  function App() {
    const [accounts, setAccounts] = useState(null);   // open book accounts, for Transactions' sub-tabs
    const [loc, setLoc] = useState(() => settle(null));
    const [open, setOpen] = useState(false);           // the phone drawer
    const { tab, sub } = loc;

    useEffect(() => {
      root.setAttribute("data-react-mounted", "finances");
      fetch("/finances/api/book/accounts").then(r => r.json())
        .then(d => setAccounts(Array.isArray(d) ? d : (d.accounts || [])))
        .catch(err => { console.error("[finances] accounts failed", err); setAccounts([]); });
    }, []);

    useEffect(() => {
      const onHash = () => setLoc(settle(accounts));
      onHash();   // accounts just loaded: a numeric Transactions sub is checked now
      window.addEventListener("hashchange", onHash);
      window.addEventListener("popstate", onHash);
      return () => { window.removeEventListener("hashchange", onHash); window.removeEventListener("popstate", onHash); };
    }, [accounts]);

    const go = (t, s) => {
      setOpen(false);
      const h = U.hashOf(U.parseHash(U.hashOf({ tab: t, sub: s }), accounts));
      if (location.hash !== h) location.hash = h;
    };

    // The drawer: the template's rail, scrim and top-bar toggle, driven from here.
    useEffect(() => {
      const rail = document.getElementById("finRail"), scrim = document.getElementById("funnelScrim");
      const toggle = () => document.querySelector(".hub-t3p-nav-toggle");
      rail.classList.toggle("is-open", open);
      if (scrim) scrim.hidden = !open;
      toggle()?.setAttribute("aria-expanded", String(open));
      // ponytail: after the origin's 180ms visibility transition; a hidden rail refuses focus until it ends
      const t = open && setTimeout(() => (rail.querySelector(".hub-t3p-tab.active") || rail.querySelector("button"))?.focus(), 200);
      const onClick = e => {
        if (e.target.closest(".hub-t3p-nav-toggle")) setOpen(o => !o);
        else if (open && e.target === scrim) setOpen(false);
      };
      const onKey = e => { if (open && e.key === "Escape") { setOpen(false); toggle()?.focus(); } };
      document.addEventListener("click", onClick);
      document.addEventListener("keydown", onKey);
      return () => { clearTimeout(t); document.removeEventListener("click", onClick); document.removeEventListener("keydown", onKey); };
    }, [open]);

    const subs = U.subsFor(tab, accounts);
    const body = (t, el) => <TabBoundary tab={t} active={tab === t}>{el}</TabBoundary>;

    return (
      <React.Fragment>
        <U.Rail tab={tab} go={t => go(t)} />
        <div className="hub-th3p-head fin-head">
          <h1 className="hub-th3p-title">{U.LABEL[tab]}</h1>
          <U.ReloadButton />
        </div>
        <U.SubTabs subs={subs} sub={sub} pick={s => go(tab, s)} />
        {body("overview", <U.OverviewPanel active={tab === "overview"} go={go} />)}
        {body("transactions", <U.TransactionsPanel active={tab === "transactions"} sub={tab === "transactions" ? sub : null} />)}
        {body("earnings", <U.EarningsPanel active={tab === "earnings"} sub={tab === "earnings" ? sub : null} />)}
        {body("spending", <U.SpendingPanel active={tab === "spending"} sub={tab === "spending" ? sub : null} />)}
        {body("plan", <React.Fragment>
          <U.PlanPanel active={tab === "plan" && sub === "plan"} />
          <U.DebtPanel active={tab === "plan" && sub === "debt"} />
        </React.Fragment>)}
        {body("owed", <U.OwedPanel active={tab === "owed"} />)}
        {body("stocks", <U.StocksPanel active={tab === "stocks"} />)}
      </React.Fragment>
    );
  }

  // The shell's own render errors land here; a tab's land in its TabBoundary.
  class Boundary extends React.Component {
    constructor(p) { super(p); this.state = { err: null }; }
    static getDerivedStateFromError(err) { return { err }; }
    componentDidCatch(err) { console.error("[finances] render failed", err); }
    render() { return this.state.err ? <div className="hub-error">page failed to load</div> : this.props.children; }
  }

  ReactDOM.createRoot(root).render(<Boundary><App /></Boundary>);
})();
