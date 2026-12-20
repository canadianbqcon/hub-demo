/* meta.jsx - Clash Meta tab (build clash-meta). Data: GET /clash/api/meta?th=N (one Town Hall, never mixed).
   Layout: Workbench clash-meta-page option A (movers board, ranked rows, creator grid). */

// first substring match wins, so a longer name sits before any name it contains (electro dragon before dragon)
const MD_IC = [["lavaloon", "lava-hound"], ["lava loon", "lava-hound"], ["lalo", "lava-hound"], ["minion loon", "balloon"], ["loon", "balloon"],
  ["dragon rider", "dragon-rider"], ["e-drag", "electro-dragon"], ["edrag", "electro-dragon"],
  ["electro dragon", "electro-dragon"], ["dragon", "dragon"],
  ["thrower", "thrower"], ["ruin witch", "ruin-witch"], ["witch", "witch"], ["bowler", "bowler"], ["yeti", "yeti"], ["root rider", "root-rider"],
  ["meteor golem", "meteor-golem"], ["valkyrie", "valkyrie"], ["electro titan", "electro-titan"], ["miner", "miner"], ["archer queen", "archer-queen"], ["archer", "archer"],
  ["furnace", "furnace"], ["goblin", "goblin"], ["p.e.k.k.a", "pekka"], ["pekka", "pekka"], ["hog", "hog-rider"], ["lava", "lava-hound"]];
const MdIc = ({ n, c }) => {
  const l = (n || "").toLowerCase(), m = MD_IC.find(([k]) => l.includes(k));
  return m ? <img className={`md-ic ${c || ""}`} src={`/clash/static/icons/i-${m[1]}.png`} alt="" /> : <span className={`md-ic md-noic ${c || ""}`} aria-hidden="true"></span>;
};
const mdPts = (d) => (d > 0 ? "+" : d < 0 ? "-" : "") + Math.abs(d).toFixed(1);
const mdCls = (d) => (d > 0 ? "up" : d < 0 ? "dn" : "");
const mdExt = { target: "_blank", rel: "noopener noreferrer" };
const mdMd = (s) => (s ? s.slice(5, 10).replace("-", "/") : "");
const mdN = (v, f) => (v == null ? "-" : f(v));  // a source can leave a stat blank for a sparse army

function MdThTabs({ d, pick }) {
  const mine = {};
  (d.accounts || []).forEach((a) => { (mine[a.th_level] = mine[a.th_level] || []).push(a.name || a.tag); });
  return (
    <div className="md-ths" role="tablist" aria-label="Town Hall">
      {[...new Set([...d.ths, d.th])].sort((a, b) => b - a).map((t) => (
        <button type="button" key={t} role="tab" aria-selected={t === d.th} className={`hub-tab${t === d.th ? " sel" : ""}${mine[t] ? " mine" : ""}`} onClick={() => pick(t)}>
          TH{t}{mine[t] && <small>{mine[t][0]}</small>}
        </button>))}
    </div>
  );
}

function MdInfo({ d }) {
  const c = d.source === "clasher", n = d.rows.length;
  const sub = c ? `${(d.attacks || 0).toLocaleString()} armies, top ${d.army_count || n} strategies`
    : `${n} arm${n === 1 ? "y" : "ies"}${d.baseline != null ? `, baseline ${d.baseline}% 3★ over ${(d.attacks || 0).toLocaleString()} attacks` : ""}`;
  return (
    <div className="md-info">
      <span className="md-chip">{c ? "clasher.app" : "TrophyCoach"}</span><span>{d.window_label /* clasher's carries the measured TH19 share */}</span><span>{sub}</span>
      <span className={`md-asof${d.stale ? " md-stale" : ""}`}>{d.stale ? "stale, last good " : "as of "}{d.last_good}</span>
    </div>
  );
}

function MdStrip({ d }) {
  const m = d.movers;
  // gone: armies in the comparison but not the latest pull; they have no number, so a chip, never a zero
  const col = (label, cls, xs, gone = []) => (
    <div className={`md-mv ${cls}`}><p className="md-mvh">{label}</p>
      {xs.length || gone.length ? <ol>{xs.map((x) => <li key={x.slug}><MdIc n={x.army} c="sm" /><span>{x.army}</span><b>{mdPts(x.change)}</b></li>)}
        {gone.map((x) => <li key={x.slug}><MdIc n={x.army} c="sm" /><span>{x.army}</span><b className="md-new">dropped</b></li>)}</ol>
        : <p className="md-empty">None</p>}
    </div>);
  return (
    <section className="gx-slab g-clash">
      <div className="gx-hd"><p className="k">Change in share{m.since ? ` since ${m.since}, points` : ""}</p>
        {!m.since && <p className="k md-note">{(m.history_days || 0) >= 7 ? "No 7-day comparison" : `History day ${(m.history_days || 0) + 1} of 7`}</p>}</div>
      {m.since && <div className="md-mvs">{col("Rising", "up", m.up)}{col("Falling", "dn", m.down, m.dropped || [])}</div>}
    </section>
  );
}

function MdRows({ d }) {
  const c = d.source === "clasher", mx = Math.max(1, ...d.rows.map((r) => r.share));
  const all = (r) => c
    ? [["usage", `${r.share.toFixed(1)}%`],["avg destr.", `${r.avg_destruction.toFixed(1)}%`], ["armies", mdN(r.battles, (v) => v.toLocaleString())]]
    : [["share", `${r.share.toFixed(1)}%`], ["3★", mdN(r.three_star, (v) => `${v.toFixed(1)}%`)], ["vs base", mdN(r.vs_baseline, mdPts)], ["avg ★", mdN(r.avg_stars, (v) => v.toFixed(2))]];
  const live = d.rows.length ? all(d.rows[0]).map((_, i) => d.rows.some((r) => all(r)[i][1] !== "-")) : [];  // a stat blank on every row loses its column
  const metrics = (r) => all(r).filter((_, i) => live[i]);
  return (
    <section className="gx-slab g-clash">
      <div className="gx-hd"><p className="k">{c ? "Top strategies" : "Armies by share"}</p><p className="k">change{d.movers.since ? ` since ${d.movers.since}` : ""}</p></div>
      <ol className="md-rows">{d.rows.length > 0 && <li className="md-hdr" aria-hidden="true"><span /><span /><span /><div className="md-ms">{metrics(d.rows[0]).map(([k]) => <span key={k}>{k}</span>)}</div></li>}{d.rows.map((r) => (
        <li key={r.slug}>
          <span className="md-pos">{r.pos}</span><MdIc n={r.army} />
          <div className="md-nm"><a className="md-name" href={r.page_url} {...mdExt}>{r.army}</a><span className="md-bar"><window.HubCharts.BarTrack value={r.share} max={mx} /></span></div>
          <div className="md-ms">{metrics(r).map(([k, v]) => <span key={k}><small>{k}</small>{v}</span>)}</div>
          <span className={`md-d ${mdCls(r.change)}`}>{r.mark === "new" ? <span className="md-new">new</span> : r.change != null && r.change !== 0 ? mdPts(r.change) : ""}</span>
          {r.army_link && <a className="md-copy" href={r.army_link} {...mdExt}>Copy{r.army_link_attacks ? <small>{r.army_link_attacks} attacks</small> : null}</a>}
        </li>))}</ol>
    </section>
  );
}

function MdCreators({ d }) {
  const vids = [], by = {};  // one card per video: a video can carry several army links, often all labelled with its title
  d.creators.forEach((x) => { if (!by[x.video_id]) vids.push(by[x.video_id] = { ...x, armies: [] }); by[x.video_id].armies.push(x); });
  return (
    <section className="gx-slab g-clash">
      <div className="gx-hd"><p className="k">Creator armies</p><p className="k">TH{d.th}, newest first</p></div>
      {vids.length ? (
        <div className="md-crg">{vids.map((v) => (
          <div key={v.video_id} className="md-cr">
            <p className="md-crn">{v.creator}<small>{mdMd(v.published)}</small></p>
            <p className="md-cra"><a href={`https://www.youtube.com/watch?v=${encodeURIComponent(v.video_id)}`} {...mdExt}>{v.video_title}</a></p>
            {v.armies.map((x, i) => (
              <div key={x.link} className="md-crx">
                <span>{x.army !== v.video_title ? x.army : v.armies.length > 1 ? `Army ${i + 1}` : ""}</span>
                <a className="md-copy" href={x.link} {...mdExt}>Copy army</a>
              </div>))}
          </div>))}</div>
      ) : <p className="md-empty">No TH{d.th} creator armies · 60 days</p>}
    </section>
  );
}

function MetaApp() {
  const [th, setTh] = React.useState(null);
  const w = useWp(`/clash/api/meta${th ? `?th=${th}` : ""}`);
  const d = w.d;
  // no Refresh here: it re-pulls the village, while this page's age is the meta pull's (job clash-meta, daily)
  const wv = { ...w, refresh: null, setTag: (t) => { setTh(null); w.setTag(t); } };
  return (
    <WpPage crumb="clash meta" title="Meta" sub="army share movers" w={wv}>
      {d && (
        <div className="md">
          {d.ths.length ? <MdThTabs d={d} pick={setTh} /> : null}
          {d.rows.length ? <><MdInfo d={d} /><MdStrip d={d} /><MdRows d={d} /></>
            : d.last_good ? <><MdInfo d={d} /><p className="md-empty">TH{d.th} · 0 armies over the battle floor</p></>
            : <p className="md-empty">{d.ths.length ? `No TH${d.th} data` : "No meta pulled yet, job clash-meta"}</p>}
          <MdCreators d={d} />
        </div>)}
    </WpPage>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<MetaApp />);
