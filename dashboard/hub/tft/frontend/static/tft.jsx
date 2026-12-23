/* /tft/ page: option A of Workbench set tft-hub-page ("Holding tray on top, list below").
   One IIFE, no top-level names (tests/jsx_globals_check.py). Ranking lives in lookup.js (window.TftLookup). */
(() => {
  window.TftUI = window.TftUI || {};
  const { useState, useEffect, useRef, useMemo } = React;

  const POLL_MS = 60000;
  const SOURCES = [["meta", "OP.GG"], ["academy", "TFT Academy"], ["me", "tactics.tools"], ["gamedata", "Game data"]];
  const SORTS = [["tier", "Tier"], ["top4", "Top 4"], ["avg", "Avg place"], ["you", "You"]];

  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  const two = (x) => (x == null ? "-" : x.toFixed(2));
  const unitName = (k, gd) => window.TftLookup.name(k, gd);
  const cost = (k, gd) => gd.champs?.[k]?.c || 0;

  function ago(t, now) {
    const m = Math.max(0, Math.round((now - t) / 60));
    if (m < 1) return "just now";
    return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
  }
  function clock(t, now) {
    const d = new Date(t * 1000);
    const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return now - t < 86400 ? time : `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
  }

  /* ---- pieces ---- */

  // initials for a tile with no portrait: two words give both initials (Mama Beak, MB), one word its first three letters
  const unitCode = (name) => { const w = String(name).replace(/[^A-Za-z' ]/g, "").split(" ").filter(Boolean); return (w.length > 1 ? w.map((x) => x[0]).join("").slice(0, 3) : (w[0] || "").slice(0, 3)); };

  // A champion tile. A missing or failed icon falls back to a short code (the full name is the title).
  function Unit({ k, gd, size, extra }) {
    const [bad, setBad] = useState(false);
    if (k == null) return null;
    const g = gd.champs?.[k];
    const name = unitName(k, gd);
    return (
      <span className={`tv-u c${g ? g.c : 0}${size ? ` ${size}` : ""}`} title={name}>
        {g?.icon && !bad ? <img src={g.icon} alt={name} loading="lazy" onError={() => setBad(true)} /> : <em>{unitCode(name)}</em>}
        {extra}
      </span>
    );
  }

  function Item({ k, gd, cls }) {
    const g = gd.items?.[k] || gd.augs?.[k] || { n: unitName(k, gd) }; // not in the game data: named from its key
    const [bad, setBad] = useState(false);
    if (!g.icon || bad) return <span className={`tv-i tv-ifb ${cls || ""}`} title={g.n}>{g.n.slice(0, 2)}</span>;
    return <img className={`tv-i ${cls || ""}`} src={g.icon} alt={g.n} title={g.n} loading="lazy" onError={() => setBad(true)} />;
  }

  function UnitWithItems({ u, gd }) {
    return (
      <span className="tv-ui">
        <Unit k={u.k} gd={gd} extra={u.s > 1 ? <b className="st">{"★".repeat(u.s)}</b> : null} />
        <span className="tv-its">{(u.i || []).map((x, i) => <Item key={i} k={x} gd={gd} />)}</span>
      </span>
    );
  }

  const TierChip = ({ t }) => (t
    ? <span className={`tv-t t-${t}`}>{t}</span>
    : <span className="tv-t t-none" title="no TFT Academy guide">-</span>);

  function Hex({ units, gd }) {
    const cells = Array(28).fill(null);
    units.forEach((u) => {
      let i = u.b; // 0 to 27, front row first
      if (i == null || i < 0 || i > 27 || cells[i]) i = cells.indexOf(null); // no usable place given: any free hex
      if (i >= 0) cells[i] = u;
    });
    return (
      <div className="tv-hex">
        {[0, 1, 2, 3].map((y) => (
          <div key={y} className={`hr${y % 2 ? " odd" : ""}`}>
            {cells.slice(y * 7, y * 7 + 7).map((u, x) => <div key={x} className="hx">{u ? <UnitWithItems u={u} gd={gd} /> : null}</div>)}
          </div>
        ))}
      </div>
    );
  }

  const Head = ({ t, s }) => <div className="gx-hd"><p className="b">{t}</p>{s ? <p className="k">{s}</p> : null}</div>;
  const Slab = ({ children, cls }) => <section className={`gx-slab g-tft ${cls || ""}`}>{children}</section>;

  function Stamps({ status, d, now }) {
    const count = { meta: `${d.comps.filter((r) => r.top4 != null).length} comps`, academy: `${d.comps.filter((r) => r.tier).length} guides` };
    return (
      <p className="tv-stamps">
        {SOURCES.map(([k, label]) => {
          const s = status[k] || {};
          let cls = "", txt;
          if (!s.last_attempt_at && !s.last_success_at) { cls = "load"; txt = "loading"; }
          else if (s.error && !s.last_success_at) { cls = "err"; txt = `couldn't reach ${label}`; }
          else {
            txt = `${count[k] ? `${count[k]} · ` : ""}updated ${ago(s.last_success_at, now)}`;
            if (s.error) { cls = "stale"; txt += ` · stale since ${clock(s.last_success_at, now)}`; }
          }
          return <span key={k} className={cls} title={s.error || ""}>{label} · {txt}</span>;
        })}
      </p>
    );
  }

  function Tray({ held, gd, pool, add, rm, clear }) {
    const n = held.units.length + held.comps.length;
    return (
      <div className="tv-tray wide">
        <div className="tv-held">
          {n ? (
            <React.Fragment>
              {held.units.map((k, i) => <button type="button" key={`u${k}`} className="tv-x" onClick={() => rm("units", i)} aria-label={`Remove ${unitName(k, gd)}`}><Unit k={k} gd={gd} size="sm" /></button>)}
              {held.comps.map((k, i) => <button type="button" key={`c${i}${k}`} className="tv-x" onClick={() => rm("comps", i)} aria-label={`Remove ${gd.items[k]?.n || k}`}><Item k={k} gd={gd} cls="sm" /></button>)}
              <button type="button" className="tv-clear" onClick={clear}>Clear</button>
            </React.Fragment>
          ) : <p className="k">nothing held</p>}
        </div>
        {[1, 2, 3, 4, 5, 0].map((c) => { const ks = pool.filter((k) => cost(k, gd) === c); return ks.length ? (
          <div className="tv-cost" key={c}>
            <span className="tv-cl">{c || "?"}</span>
            <div className="tv-pool">
              {ks.map((k) => <button type="button" key={k} onClick={() => add("units", k)} aria-label={`Hold ${unitName(k, gd)}`}><Unit k={k} gd={gd} size="sm" /></button>)}
            </div>
          </div>) : null; })}
        <div className="tv-pool comps">
          {(gd.components || []).map((k) => <button type="button" key={k} onClick={() => add("comps", k)} aria-label={`Hold ${gd.items[k]?.n || k}`}><Item k={k} gd={gd} cls="sm" /></button>)}
        </div>
      </div>
    );
  }

  const Nums = ({ r }) => (r.top4 != null
    ? <React.Fragment><span className="tv-n"><b>{pct(r.top4)}</b> top 4</span><span className="tv-n"><b>{r.avg.toFixed(2)}</b> avg</span></React.Fragment>
    : <span className="tv-n dim" role="img" aria-label="no OP.GG numbers">&ndash;</span>);
  const You = ({ r }) => (r.my ? <span className="tv-me">You {r.my.avg.toFixed(1)} · {r.my.n}g</span> : null);

  function Detail({ r, gd }) {
    const op = r.opName || !r.tier ? r.final : null, ac = r.acFinal;
    const sub = [
      ["Early", r.early.length && <div className="tv-row">{r.early.map((k) => <Unit key={k} k={k} gd={gd} size="sm" />)}</div>],
      ["Augments", r.aug.length && <div className="tv-row">{r.aug.map((k) => <Item key={k} k={k} gd={gd} cls="aug" />)}</div>],
      ["Carousel", r.carousel.length && <div className="tv-row">{r.carousel.map((k) => <Item key={k} k={k} gd={gd} />)}</div>],
    ].filter((x) => x[1]);
    const sub1 = [r.tier && `Academy tier ${r.tier}`, r.opTier && `OP.GG ${r.opTier}`, r.style, r.diff && String(r.diff).toLowerCase()].filter(Boolean).join(" · ");
    return (
      <div className="tv-det">
        <div className="tv-det-hd">
          <Unit k={r.carry} gd={gd} size="lg" />
          <div>
            <p className="t">{r.title}</p>
            <p className="k">{sub1}{r.opName && r.opName !== r.title ? ` · OP.GG calls it ${r.opName}` : ""}</p>
          </div>
          <Nums r={r} /><You r={r} />
        </div>
        {op || ac ? (
          <div className="tv-boards">
            {ac ? <div><p className="k">Final board · TFT Academy</p><Hex units={ac} gd={gd} /></div> : null}
            {op ? <div><p className="k">Final board · OP.GG</p><div className="tv-row">{op.map((u, i) => <UnitWithItems key={i} u={u} gd={gd} />)}</div></div> : null}
          </div>
        ) : null}
        {sub.length ? <div className="tv-sub">{sub.map(([t, body]) => <div key={t}><p className="k">{t}</p>{body}</div>)}</div> : null}
        {r.tips.length ? <ul className="tv-tips">{r.tips.map((t, i) => <li key={i}><b>{t.stage}</b>{t.tip}</li>)}</ul> : null}
      </div>
    );
  }

  function RowLine({ x, gd, open, toggle }) {
    const r = x.r, o = open === r.id;
    return (
      <li className={`tv-r${o ? " open" : ""}`} id={`tft-r-${r.id}`}>
        <button type="button" className="tv-rb" onClick={() => toggle(r.id)} aria-expanded={o}>
          <TierChip t={r.tier} />
          <Unit k={r.carry} gd={gd} />
          <span className="tv-tt">
            <b>{r.title}</b>
            <span className="tv-mini">{r.board.filter((k) => k !== r.carry).slice(0, 7).map((k) => <Unit key={k} k={k} gd={gd} size="xs" />)}</span>
            {x.sc?.why.length ? <p className="tv-why">{x.sc.why.slice(0, 3).join(" · ")}</p> : null}
          </span>
          <span className="tv-cits">{r.carryItems.map((k, i) => <Item key={i} k={k} gd={gd} />)}</span>
          <Nums r={r} /><You r={r} />
        </button>
        {o ? <Detail r={r} gd={gd} /> : null}
      </li>
    );
  }

  function YourGames({ me, rows, gd, open }) {
    const games = me.games || [], P = games.map((g) => g.place);
    if (!games.length) return <Slab><Head t="Your games" s="last 50 ranked" /><p className="k">No ranked games loaded yet.</p></Slab>;
    const ranked = !!(me.rank?.tier);
    const rank = ranked ? me.rank.tier : "Unranked"; // formatted by tft/sources.py _rank
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    return (
      <Slab>
        <Head t="Your games" s={`last ${games.length} ranked`} />
        <div className="tv-kpis">
          <p><b>{rank}</b><span>{ranked ? `${me.rank.lp || 0} LP` : ""}</span></p>
          <p><b>{two(me.avg20)}</b><span>avg, last 20</span></p>
          <p><b>{two(me.avg50)}</b><span>avg, last 50</span></p>
          <p><b>{me.top4}/{games.length}</b><span>top 4</span></p>
        </div>
        <div className="tv-heat hub-heat" style={{ "--n": P.length }} role="img" aria-label="placements, newest first, darker is a better place">{P.map((p, i) => <span key={i} className="hub-heat-cell" style={{ "--a": (9 - p) / 8 }} title={p} />)}</div>
        <table className="tv-mine">
          <thead><tr><th>Comp</th><th>Games</th><th>You</th><th>Meta</th></tr></thead>
          <tbody>
            {me.byComp.filter((m) => byId[m.id]).map((m) => {
              const r = byId[m.id];
              return (
                <tr key={m.id} onClick={() => open(m.id)}>
                  <td><span className="tv-cell"><Unit k={r.carry} gd={gd} size="sm" />{r.title}</span></td>
                  <td>{m.n}</td>
                  <td className={r.avg ? (m.avg > r.avg ? "bad" : "good") : ""}>{two(m.avg)}</td>
                  <td>{r.avg ? r.avg.toFixed(2) : "-"}</td>
                </tr>
              );
            })}
            <tr className="oth"><td>Other boards</td><td>{me.other.n}</td><td>{two(me.other.avg)}</td><td></td></tr>
          </tbody>
        </table>
      </Slab>
    );
  }

  /* ---- page ---- */

  function TftApp() {
    const [d, setD] = useState(() => hubRead.last("/tft/api/data")?.data ?? null);
    const [err, setErr] = useState("");
    const [now, setNow] = useState(Date.now() / 1000);
    const [held, setHeld] = useState({ units: [], comps: [] });
    const [sort, setSort] = useState({ k: "tier", dir: 1 });
    const [openId, setOpenId] = useState(null);
    const scrollTo = useRef(null);

    useEffect(() => {
      let dead = false;
      const load = () => fetch("/tft/api/data")
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((j) => { if (!dead) { setD(j); setErr(""); } })
        .catch((e) => { if (!dead) setErr(String(e.message || e)); });
      // the first draw and each return: the last copy, then the live answer (kept so the next open has it)
      const open = () => hubRead("/tft/api/data", (got, { kept, failed, error }) => {
        if (got) setD((old) => (kept && old ? old : got));
        if (!kept) setErr(failed ? error : "");
        setNow(Date.now() / 1000);
      });
      const stop = open();
      const back = hubRead.back(open);
      const poll = setInterval(() => { if (document.visibilityState === "visible") load(); }, POLL_MS);
      const tick = setInterval(() => setNow(Date.now() / 1000), 30000);
      return () => { dead = true; stop(); back(); clearInterval(poll); clearInterval(tick); };
    }, []);

    useEffect(() => {
      if (scrollTo.current) {
        const el = document.getElementById(`tft-r-${scrollTo.current}`);
        scrollTo.current = null;
        if (el) el.scrollIntoView({ block: "start", behavior: "smooth" });
      }
    });

    const gd = d ? d.gd : { champs: {}, items: {}, augs: {}, components: [] };
    const rows = d ? d.comps : [];
    const ranked = useMemo(() => window.TftLookup.rank(rows, held, gd, sort.k, sort.dir), [d, held, sort]);
    // an opened row the tray filter hides (a jump from Your games) stays shown at the end
    const hidden = openId && !ranked.some((x) => x.r.id === openId) && rows.find((r) => r.id === openId);
    const list = hidden ? ranked.concat([{ r: hidden, sc: { s: 0, why: ["not a fit for what you hold"] } }]) : ranked;
    const pool = useMemo(() => [...new Set(rows.flatMap((r) => r.board))]
      .sort((a, b) => cost(a, gd) - cost(b, gd) || unitName(a, gd).localeCompare(unitName(b, gd))), [d]);

    const nHeld = held.units.length + held.comps.length;
    const add = (kind, k) => setHeld((h) => (kind === "units" && h.units.includes(k) ? h : Object.assign({}, h, { [kind]: h[kind].concat([k]) })));
    const rm = (kind, i) => setHeld((h) => Object.assign({}, h, { [kind]: h[kind].filter((_, j) => j !== i) }));
    const clear = () => setHeld({ units: [], comps: [] });
    const toggle = (id) => setOpenId((o) => (o === id ? null : id));
    const jump = (id) => { scrollTo.current = id; setOpenId(id); };
    const pickSort = (k) => setSort((s) => ({ k: k, dir: s.k === k ? -s.dir : 1 }));

    let body;
    if (!d) {
      body = err ? <p className="gx-err">Could not load TFT data ({err})</p> : <p className="gx-err">Loading TFT data</p>;
    } else {
      body = (
        <React.Fragment>
          <header className="gx-page"><div><h1>Teamfight Tactics</h1><p>{[d.patch && `Patch ${d.patch}`, "CanadianBacon#PORK"].filter(Boolean).join(" · ")}</p></div></header>
          <Stamps status={d.status} d={d} now={now} />
          <Slab cls="tv-a-tray">
            <Head t="Holding" s="filters comps" />
            <Tray held={held} gd={gd} pool={pool} add={add} rm={rm} clear={clear} />
          </Slab>
          <Slab>
            <Head t="Comps" s={nHeld ? `${ranked.length} comps fit what you hold` : `${rows.length} comps · ${rows.filter((r) => r.top4 != null).length} with OP.GG numbers`} />
            {nHeld ? null : (
              <div className="tv-sorts"><span className="k">Sort</span>
                <div className="hub-tabs hub-tabs--segmented" role="tablist">
                  {SORTS.map(([k, l]) => <button type="button" key={k} role="tab" aria-selected={sort.k === k} className={`hub-tab${sort.k === k ? " active" : ""}`} onClick={() => pickSort(k)}>{l}</button>)}
                </div>
              </div>
            )}
            {rows.length ? <ul className="tv-list">{list.map((x) => <RowLine key={x.r.id} x={x} gd={gd} open={openId} toggle={toggle} />)}</ul>
              : <p className="k">No comps yet. The sources have not answered.</p>}
          </Slab>
          <YourGames me={d.me} rows={rows} gd={gd} open={jump} />
        </React.Fragment>
      );
    }

    return (
      <div className="hub-shell gaming-shell" data-screen-label="tft">
        <Topbar crumb="tft" />
        <main className="gaming-body"><div className="gx tft">{body}</div></main>
        <StatusStrip />
      </div>
    );
  }

  window.TftUI.App = TftApp;
  ReactDOM.createRoot(document.getElementById("root")).render(<TftApp />);
})();
