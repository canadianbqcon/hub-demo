/* compare.jsx - Clash Compare tab (build clash-hub-sources). Data: GET /clash/api/compare.
   Layout: one table, villages as columns, main first (was Workbench clash-compare-page option B cards; UI rules sweep 2026-12-07). */

const CP_RES = [["Gold", "i-gold-storage.png"], ["Elixir", "i-elixir-storage.png"], ["Dark Elixir", "i-dark-elixir-storage.png"]];
const CP_ORE = [["shiny", "Shiny"], ["glowy", "Glowy"], ["starry", "Starry"]];
const CP_TIME = [["builder_secs", "Builder time", "i-builder.png"], ["lab_secs", "Lab time", "i-laboratory.png"], ["pet_secs", "Pet time", "i-pet-house.png"]];
const cpBig = (x) => x >= 1e9 ? `${(x / 1e9).toFixed(2)}B` : x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `${(x / 1e3).toFixed(1)}k` : String(x);
const cpDays = (s) => s <= 0 ? "done" : s < 86400 ? "<1 d" : `${Math.round(s / 86400).toLocaleString("en-US")} d`;
const CpIc = ({ f, c }) => <img className={`cp-ic ${c || ""}`} src={`/clash/static/icons/${f}`} alt="" />;
const CpGem = ({ i }) => <i className={`or-gem sm o${i}`} aria-hidden="true"></i>;  // ponytail: Ores gem class, tools.css
const CpBar = ({ f, c }) => <span className="cp-bar"><window.HubCharts.BarTrack value={f * 100} max={100} tone={c || "ga"} /></span>;

// ponytail: one table, metric rows x village columns (finding: comparisons are tables). Caveats live here, not on the page:
// percent = levels available at each village's own Town Hall, walls excluded; times = summed upgrade work left, not a
// finish date; times and costs take the Gold Pass cut, no event; running upgrades count only their time left.
const cpN = (x) => x.toLocaleString("en-US");
const CP_ROWS = [
  ["Levels", null, (v) => `${cpN(v.gained)} / ${cpN(v.avail)}`],
  ...CP_RES.map(([r, f]) => [r, <CpIc f={f} c="sm" />, (v) => cpBig(v.remaining[r])]),
  ...CP_ORE.map(([k, l], i) => [`${l} ore`, <CpGem i={i} />, (v) => cpBig(v.remaining[k]) + (v.remaining.partial ? "+" : "")]),
  ...CP_TIME.map(([k, l, f]) => [l, <CpIc f={f} c="sm" />, (v) => cpDays(v[k])]),
  ["Heroes", null, (v) => { const h = v.heroes.reduce((a, x) => [a[0] + x.lv, a[1] + x.mx], [0, 0]); return h[1] > 0 && <>{h[0]} / {h[1]}<CpBar f={h[0] / h[1]} /></>; }],
  ["Equipment maxed", null, (v) => v.equipment.total > 0 && <>{v.equipment.done} / {v.equipment.total}<CpBar f={v.equipment.done / v.equipment.total} c="ep" /></>],
];

function CompareApp() {
  const w = useWp("/clash/api/compare");
  const V = (w.d?.villages) || [];
  const partial = V.some((v) => v.remaining.partial);
  const pct = (p) => p >= 99.5 && p < 100 ? p.toFixed(1) : Math.round(p);
  return (
    <WpPage crumb="clash compare" title="Compare" sub="left to max, per village" w={w} noBar>
      {V.length > 0 && (
        <section className="gx-slab g-clash cp">
          <div className="gx-hd"><p className="k">{V.length === 1 ? "One village" : `${V.length} villages`}</p></div>
          <div className="cp-scroll">
            <table className="hub-table cp-t">
              <thead><tr><td></td>
                {V.map((v) => <th key={v.tag} scope="col">
                  <span className="cp-ring" style={{ "--p": v.pct_max }}><b>{pct(v.pct_max)}%</b></span>
                  <span className="cp-vh"><CpIc f={v.th_icon} /><b>{v.name}</b><small>TH{v.th} · {v.builders} builders · {v.export_age_secs == null ? "never" : wpAge(v.export_age_secs)}</small></span>
                </th>)}</tr></thead>
              <tbody>{CP_ROWS.map(([l, ic, f]) => <tr key={l}><th scope="row">{ic}{l}</th>{V.map((v) => <td key={v.tag} className="hub-num">{f(v)}</td>)}</tr>)}</tbody>
            </table>
          </div>
          <p className="cp-src">as of {new Date(w.d.as_of).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · walls excluded · Gold Pass cut{partial ? " · + = floor" : ""}</p>
        </section>
      )}
    </WpPage>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<CompareApp />);
