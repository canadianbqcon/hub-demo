/* compare.jsx - Clash Compare tab (build clash-hub-sources). Data: GET /clash/api/compare.
   Layout: Workbench clash-compare-page option B (one card per village, main first). */

const CP_RES = [["Gold", "i-gold-storage.png"], ["Elixir", "i-elixir-storage.png"], ["Dark Elixir", "i-dark-elixir-storage.png"]];
const CP_ORE = [["shiny", "Shiny"], ["glowy", "Glowy"], ["starry", "Starry"]];
const CP_TIME = [["builder_secs", "Builder time", "i-builder.png"], ["lab_secs", "Lab time", "i-laboratory.png"], ["pet_secs", "Pet time", "i-pet-house.png"]];
const cpBig = (x) => x >= 1e9 ? (x / 1e9).toFixed(2) + "B" : x >= 1e6 ? (x / 1e6).toFixed(1) + "M" : x >= 1e3 ? (x / 1e3).toFixed(1) + "k" : String(x);
const cpDays = (s) => s <= 0 ? "done" : s < 86400 ? "<1 d" : `${Math.round(s / 86400).toLocaleString("en-US")} d`;
const CpIc = ({ f, c }) => <img className={"cp-ic " + (c || "")} src={"/clash/static/icons/" + f} alt="" />;
const CpGem = ({ i }) => <i className={"or-gem sm o" + i} aria-hidden="true"></i>;  // ponytail: Ores gem class, tools.css
const CpBar = ({ f, c }) => <span className={"cp-bar " + (c || "")}><i style={{ width: Math.max(0, Math.min(100, f * 100)) + "%" }}></i></span>;

function CpCard({ v }) {
  const hs = v.heroes.reduce((a, h) => [a[0] + h.lv, a[1] + h.mx], [0, 0]);
  const n = (x) => x.toLocaleString("en-US");
  return (
    <div className="cp-card">
      <span className="cp-vh"><CpIc f={v.th_icon} /><b>{v.name}</b><small>TH{v.th} · {v.builders} builders · {v.export_age_secs == null ? "never exported" : wpAge(v.export_age_secs)}</small></span>
      <div className="cp-card-top">
        <span className="cp-ring" style={{ "--p": v.pct_max }}><b>{v.pct_max >= 99.5 && v.pct_max < 100 ? v.pct_max.toFixed(1) : Math.round(v.pct_max)}%</b></span>
        <p><small>to max</small><b>{n(v.gained)} of {n(v.avail)} levels</b></p>
      </div>
      <dl className="cp-dl">
        {CP_RES.map(([r, f]) => <React.Fragment key={r}><dt><CpIc f={f} c="sm" />{r}</dt><dd>{cpBig(v.remaining[r])}</dd></React.Fragment>)}
        {CP_ORE.map(([k, l], i) => <React.Fragment key={k}><dt><CpGem i={i} />{l} ore</dt><dd>{cpBig(v.remaining[k])}{v.remaining.partial ? "+" : ""}</dd></React.Fragment>)}
        {CP_TIME.map(([k, l, f]) => <React.Fragment key={k}><dt><CpIc f={f} c="sm" />{l}</dt><dd>{cpDays(v[k])}</dd></React.Fragment>)}
      </dl>
      {hs[1] > 0 && <p className="cp-mini">Heroes {hs[0]}/{hs[1]} <CpBar f={hs[0] / hs[1]} /></p>}
      {v.equipment.total > 0 && <p className="cp-mini">Equipment {v.equipment.done}/{v.equipment.total} maxed <CpBar f={v.equipment.done / v.equipment.total} c="ep" /></p>}
    </div>
  );
}

function CompareApp() {
  const w = useWp("/clash/api/compare");
  const V = (w.d && w.d.villages) || [];
  const partial = V.some((v) => v.remaining.partial);
  return (
    <WpPage crumb="clash compare" title="Compare" sub="What each village has left to max at its own Town Hall" w={w}>
      {V.length > 0 && (
        <section className="gx-slab g-clash cp">
          <div className="gx-hd"><p className="k">{V.length === 1 ? "One village" : `${V.length} villages`}</p><p className="k">one card each</p></div>
          <div className="cp-cards">{V.map((v) => <CpCard key={v.tag} v={v} />)}</div>
          <div className="cp-chips">
            <span className="cp-chip">Percent to max: {V[0].pct_denominator.replace(/Town Hall \d+/, "each village's Town Hall")}</span>
            <span className="cp-chip">Times are summed upgrade work left, not a finish date</span>
            <span className="cp-chip">Times and costs take the Gold Pass cut, no event</span>
            <span className="cp-chip">Running upgrades count only their time left</span>
            {partial && <span className="cp-chip">Ore with + is a floor: some equipment levels are unknown</span>}
          </div>
          <p className="cp-src">Your villages from their last exports, measured together at {new Date(w.d.as_of).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · costs, times and caps: Hub gamedata</p>
        </section>
      )}
    </WpPage>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<CompareApp />);
