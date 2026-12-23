/* /chess/ page (option A of the chess-page-look set, ported from its render.js): two ranked cards,
   what decided your losses and where you lose more than usual, from /chess/api/summary. Picking a row
   shows its games in the side rail (a slide-over under 900px); each game opens the board at its
   deciding move. The shell (ids cxNav, cxHead, cxList, cxSide) stays in chess.html; React renders
   into it through portals. */
(() => {
const { useState, useEffect } = React;
const $ = id => document.getElementById(id);
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pc = x => `${Math.round(x * 100)}%`;
const day = d => `${MON[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}, ${d.slice(0, 4)}`;
const mon = d => d ? `${MON[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}` : "";
const KIND = { phase: "phase", allowed: "allowed", missed: "missed", "hung-piece": "hung piece", clock: "clock",
               opening: "opening family", colour: "colour", "time-class": "time control" };
const board = (u, g) => `/chess/board/?game=${encodeURIComponent(u)}${g.ply ? `&ply=${g.ply}` : ""}`;
const mv = g => g.ply && g.san ? ((g.ply + 1) >> 1) + (g.ply % 2 ? ". " : "... ") + g.san : "";

function drawer(open) {
  $("cxRail").classList.toggle("is-open", open);
  $("cxScrim").hidden = !open;
  $("navToggle").setAttribute("aria-expanded", String(open));
}

function Ivl({ r, p }) {
  const { IntervalTrack } = window.HubCharts;
  return <IntervalTrack value={r.r} lo={r.lo} hi={r.hi} mark={p} title={`${pc(r.r)} lost, 95% range ${pc(r.lo)} to ${pc(r.hi)}`} />;
}

function RankRow({ r, i, sel, onPick, p }) {
  const key = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(r.id); } };
  const where = r.l != null;
  return (
    <div className={`hub-rank-row ${where ? "cx-r2" : "cx-r1"}${sel ? " is-sel" : ""}`} role="button" tabIndex={0}
         aria-pressed={sel} onClick={() => onPick(r.id)} onKeyDown={key}>
      <span className="hub-rank-n">{i + 1}</span>
      <span className="hub-rank-label"><b>{r.name}</b><small>{KIND[r.kind] || r.kind}</small></span>
      {where ? <Ivl r={r} p={p} /> : <window.HubCharts.BarTrack value={Math.min(1, r.share)} max={1} decorative />}
      {where ? <span className="hub-num"><b>{r.l}</b><small> of {r.n}</small></span> : <span className="hub-num"><b>{r.n}</b></span>}
      {where ? <span className={`hub-num${r.r - p > 0.04 ? " hub-text-alert" : ""}`}>{pc(r.r)}</span>
             : <span className="hub-num hub-text-muted">{pc(r.share)}</span>}
    </div>
  );
}

function Ranked({ rows, gate, head, sel, onPick, p }) {
  const ok = rows.filter(r => !r.fold), few = rows.filter(r => r.fold);
  return (
    <React.Fragment>
      <div className="hub-rank">
        {ok.length ? head : null}
        {ok.map((r, i) => <RankRow key={r.id} r={r} i={i} sel={r.id === sel} onPick={onPick} p={p} />)}
      </div>
      {few.length ? (
        <details className="cx-fold">
          <summary>Not enough games ({few.length}): under {gate} each</summary>
          <div className="hub-rank">{few.map((r, i) => <RankRow key={r.id} r={r} i={ok.length + i} sel={r.id === sel} onPick={onPick} p={p} />)}</div>
        </details>
      ) : null}
    </React.Fragment>
  );
}

const HEAD1 = <div className="hub-rank-head cx-r1"><span /><span>what decided it</span><span>share of decided losses</span><span className="hub-num">games</span><span className="hub-num">share</span></div>;
const HEAD2 = <div className="hub-rank-head cx-r2"><span /><span>where</span><span>loss rate, 95% range · line = your overall</span><span className="hub-num">lost</span><span className="hub-num">rate</span></div>;

function Card({ id, t, s, children }) {
  return (
    <div className="hub-t3p-card hub-plate-card" id={id}>
      <div className="hub-section-head"><span className="hub-section-head-t">{t}</span><span className="hub-section-head-sum">{s}</span></div>
      {children}
    </div>
  );
}

function GameRows({ r, games }) {
  const [all, setAll] = useState(false);
  useEffect(() => { setAll(false); }, [r.id]);
  const gs = r.games.filter(u => games[u]).sort((a, b) => games[b].d.localeCompare(games[a].d));
  const shown = all ? gs : gs.slice(0, 8);
  return (
    <div className="cx-glist">
      {shown.map(u => {
        const g = games[u];
        return (
          <a key={u} className="hub-row cx-g" href={board(u, g)}>
            <div className="hub-row-meat">
              <div className="hub-row-title"><i className={`cx-col cx-col-${g.c}`} title={g.c === "W" ? "White" : "Black"} />{day(g.d)} <span className="hub-text-muted">vs {g.op == null ? "?" : g.op}</span></div>
              <div className="hub-row-sub">{g.f} · {mv(g) ? <React.Fragment><b>{mv(g)}</b> {g.why}</React.Fragment> : g.why}</div>
            </div>
            <div className="hub-row-right"><span className="hub-link-chip" title={`open the board${g.ply ? ` at move ${(g.ply + 1) >> 1}` : ""}`}>↗</span></div>
          </a>
        );
      })}
      {gs.length > 8 && !all ? <button type="button" className="hub-btn cx-more" onClick={() => setAll(true)}>{gs.length - 8} more · show all</button> : null}
    </div>
  );
}

function GamesCard({ r, games }) {
  const head = r.l != null ? `${r.l} of ${r.n} games lost · ${pc(r.r)}`
                           : `${r.n} losses · ${pc(r.share)}${r.id === "clock:timeout" ? " of all losses" : " of decided losses"}`;
  return (
    <div className="hub-detail-card cx-games">
      <div className="hub-detail-card-head">{r.name}</div>
      <p className="cx-gh hub-text-muted">{head}</p>
      <GameRows r={r} games={games} />
    </div>
  );
}

function App() {
  const [D, setD] = useState(() => hubRead.last("/chess/api/summary")?.data ?? null);
  const [err, setErr] = useState("");
  const [sel, setSel] = useState(null);
  const [slide, setSlide] = useState(false);
  useEffect(() => {
    document.querySelector(".body").setAttribute("data-react-mounted", "chess");
    $("navToggle").addEventListener("click", () => drawer(!$("cxRail").classList.contains("is-open")));
    $("cxScrim").addEventListener("click", () => drawer(false));
    const open = () => hubRead("/chess/api/summary", (got, { kept, error }) => {
      if (got) setD(old => kept && old ? old : got);
      else setErr(error);
    });
    const stop = open(), back = hubRead.back(open);
    return () => { stop(); back(); };
  }, []);
  useEffect(() => {
    if (!D || D.empty) { $("statusMsg").textContent = err ? "could not load" : D ? "no games pulled yet" : "loading"; return; }
    $("statusMsg").textContent = `chess · ${D.N} games · ${D.L} losses`;
  }, [D, err]);

  if (!D) return err ? ReactDOM.createPortal(<div className="hub-error">{`page failed to load: ${err}`}</div>, $("cxList")) : null;
  if (D.empty) return ReactDOM.createPortal(<p className="hub-empty-state">no games pulled</p>, $("cxList"));

  const st = D.status, RUN = st.pending > 0;
  const okWhere = D.where.filter(r => !r.fold), okDec = D.decided.filter(r => !r.fold);
  const all = D.decided.concat(D.where);
  const pick = all.find(r => r.id === sel) || okDec[0] || okWhere[0] || all[0];
  const onPick = id => { setSel(id); if (innerWidth < 900) setSlide(true); };
  const sum1 = RUN && !D.decided_base ? "fills in when the engine pass ends" : D.decided_base ? `${D.decided_base} losses with a deciding move` : "";
  const pulled = D.pulled_at ? new Date(D.pulled_at) : null;
  const pulledTxt = pulled ? `pulled ${MON[pulled.getMonth()]} ${pulled.getDate()}, ${pulled.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "";
  const runTxt = `engine pass ${st.analyzed} of ${D.N}${st.failed ? ` · ${st.failed} failed` : ""}`;
  const empty = txt => <p className="hub-empty-state">{txt}</p>;

  // a running pass only adds a note: the list ranks the games analysed so far
  const list1 = (
    <React.Fragment>
      {RUN ? <p className="hub-empty-state cx-run">Engine pass running: {st.analyzed} of {D.N} games analysed so far.</p> : null}
      {D.decided.length ? <Ranked rows={D.decided} gate={D.gate} head={HEAD1} sel={pick?.id} onPick={onPick} p={D.overall} />
        : empty("no deciding moves yet")}
    </React.Fragment>
  );
  const list2 = D.where.length ? <Ranked rows={D.where} gate={D.gate} head={HEAD2} sel={pick?.id} onPick={onPick} p={D.overall} />
    : empty("no tags yet");

  return (
    <React.Fragment>
      {ReactDOM.createPortal(
        <React.Fragment>
          <button type="button" className="hub-t3p-tab hub-nav-item active" aria-current="page">
            <span className="hub-t3p-tab-label hub-nav-label">Weak spots</span><span className="cx-rail-sub">{D.L} losses</span>
          </button>
          <div className="hub-t3p-tab hub-nav-item cx-tab-later" title="comes with the research loop">
            <span className="hub-t3p-tab-label hub-nav-label">All games</span>
          </div>
          <div className="hub-t3p-tab hub-nav-item cx-tab-later" title="comes with the research loop">
            <span className="hub-t3p-tab-label hub-nav-label">Research</span>
          </div>
        </React.Fragment>, $("cxNav"))}
      {ReactDOM.createPortal(
        <React.Fragment>
          <div className="cx-title">
            <h1>Chess</h1>
            <span className="hub-text-muted">sam_quan2 · {D.N} games, {mon(D.first)} to {mon(D.last)}{D.rating ? ` · ${D.rating} rapid now` : ""}</span>
          </div>
          <span className="cx-pull hub-text-muted">{RUN || st.failed ? runTxt : `${pulledTxt} · all analysed`}</span>
        </React.Fragment>, $("cxHead"))}
      {ReactDOM.createPortal(
        <React.Fragment>
          <Card id="cx-l1" t="What decided your losses" s={sum1}>{list1}</Card>
          <Card id="cx-l2" t="Where you lose more than usual" s={`loss rate against your ${pc(D.overall)} overall`}>{list2}</Card>
        </React.Fragment>, $("cxList"))}
      {ReactDOM.createPortal(
        <section className={`hub-detail-rail hub-slide-over${slide ? " is-open" : ""}`}>
          <button type="button" className="hub-slide-over-close" aria-label="back to the lists" onClick={() => setSlide(false)}>← back</button>
          <div className="hub-detail-rail-inner hub-t3p-context">
            {pick ? <GamesCard r={pick} games={D.games} /> : null}
          </div>
        </section>, $("cxSide"))}
    </React.Fragment>
  );
}

const host = document.createElement("div");
host.id = "chess-root";
host.hidden = true;
document.body.appendChild(host);
ReactDOM.createRoot(host).render(<App />);
})();
