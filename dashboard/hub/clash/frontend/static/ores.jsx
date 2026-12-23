/* ores.jsx - Clash Ores tab (build clash-hub-sources). Data: GET /clash/api/ores, inputs saved with PUT.
   Layout: Workbench clash-ores-page option C (hero cards with equipment tiles), with option A's time estimate on top. */

const OR_ORE = [["shiny", "Shiny"], ["glowy", "Glowy"], ["starry", "Starry"]];
const orN = (x) => Math.round(x).toLocaleString("en-US");
const orD = (x) => x.toLocaleString("en-US", { maximumFractionDigits: 2 });
const OrGem = ({ i, c }) => <i className={`or-gem o${i}${c ? ` ${c}` : ""}`} aria-hidden="true"></i>;
const orDate = (d) => new Date(Date.now() + d * 864e5).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

const OR_FIELDS = [
  ["Ore in storage", [["stock_shiny", "Shiny", 0], ["stock_glowy", "Glowy", 1], ["stock_starry", "Starry", 2]]],
  ["Income", [["event_pass", "Event pass"], ["passes_per_year", "Event passes a year"], ["league", "League"],
    ["war_win_pct", "War win %"], ["war_tie_pct", "War tie %"], ["boost_days_4x", "4x star days a year"], ["extra_cwl_wars", "Extra wars during CWL"]]],
  ["Prospector, days a month", [["prosp_orange_blue", "Starry to Shiny"], ["prosp_orange_purple", "Starry to Glowy"], ["prosp_purple_blue", "Glowy to Shiny"]]],
  ["Raid medal packs a week", [["raid_shiny", "Shiny", 0], ["raid_glowy", "Glowy", 1], ["raid_starry", "Starry", 2]]],
  ["Gem packs a week", [["gem_shiny", "Shiny", 0], ["gem_glowy", "Glowy", 1], ["gem_starry", "Starry", 2]]],
  ["Shop packs a month", [["shop_blue", "Shiny 6k"], ["shop_blue_12k", "Shiny 12k"], ["shop_purple", "Glowy 750"], ["shop_orange", "Starry 75"]]],
];
const OR_PASSES = ["Paid, Max Ore", "Paid, No Extra", "Free, Max Ore", "Free, No Extra"];

function OrForm({ tag, s, gold, save }) {
  const [edit, setEdit] = React.useState({});  // typed, not saved yet; everything else shows the saved value
  const v = { ...s, ...edit };
  // a save shows in the settings at once, and a read after it brings them all: drop only the edits they hold, keep the field he is typing in
  React.useEffect(() => setEdit((o) => Object.fromEntries(Object.entries(o).filter(([k, x]) => String(x) !== String(s[k])))), [s]);
  // the days and totals are the server's sums: they keep the last figure until its answer. Win and tie are checked together, so they go in order
  const put = (k, val) => save({ item: `clash-ores:${tag}:${k.startsWith("war_") ? "war" : k}`, label: `Ores ${OR_FIELDS.flatMap((f) => f[1]).find((f) => f[0] === k)[1]}`,
    method: "PUT", url: "/clash/api/ores", body: { tag, [k]: val }, again: true, change: (d) => ({ ...d, settings: { ...d.settings, [k]: val, unconfirmed: false } }) });
  const type = (k, val) => setEdit((o) => ({ ...o, [k]: val }));
  const num = (k) => (e) => type(k, e.target.value);
  const commit = (k) => () => {
    const n = Number(v[k]), val = Number.isInteger(n) ? n : v[k];
    if (k in edit) type(k, val);
    if (String(val) !== String(s[k])) put(k, val);
  };
  return (
    <div className="or-form">
      {OR_FIELDS.map(([legend, fs]) => (
        <fieldset key={legend}><legend>{legend}</legend>
          {fs.map(([k, label, gi]) => k === "event_pass" ? (
            <label key={k}>{label}<select value={v[k]} onChange={(e) => { type(k, e.target.value); put(k, e.target.value); }}>
              {OR_PASSES.map((o) => <option key={o}>{o}</option>)}</select></label>
          ) : k === "extra_cwl_wars" ? (
            <label key={k} className="ck"><input type="checkbox" checked={!!v[k]} onChange={(e) => put(k, e.target.checked ? 1 : 0)} />{label}</label>
          ) : (
            <label key={k}>{gi != null && <OrGem i={gi} />}{label}
              <input inputMode="numeric" value={v[k]} onChange={num(k)} onBlur={commit(k)} onKeyDown={(e) => e.key === "Enter" && e.target.blur()} /></label>
          ))}
        </fieldset>))}
      <p className="or-gp">Gold Pass: <b>{gold ? "on" : "off"}</b> <small>from the village banner; turns the prospector on</small></p>
    </div>
  );
}

function OrEstimate({ p, s }) {
  const chips = (
    <div className="or-chips">{s.unconfirmed && <span className="or-chip warn">sample inputs, not saved</span>}</div>);   // estimate assumes constant daily average income
  if (p.th18_only) return (
    <section className="gx-slab g-clash">
      <div className="or-c-sum">{OR_ORE.map(([k, l], i) => (
        <div key={k} className="or-c-s"><OrGem i={i} c="lg" /><p><b>{orN(p.remaining.totals[k])}</b><small>{l} left to max</small></p></div>))}</div>
      <p className="or-note" title="the source income model covers Town Hall 18 only">days to max: Town Hall 18 only</p>
    </section>);
  const days = p.days.days, neck = p.days.bottleneck;
  const top = p.days.days_left, never = top == null;
  const width = (d) => never ? (d == null ? 100 : 0) : top ? Math.round(100 * (d || 0) / top) : 0;
  return (
    <section className="gx-slab g-clash">
      <div className="or-a-top">
        <div className="or-a-big">
          {never ? <p className="d">Never<small>to max equipment at this income</small></p> : <p className="d">{Math.ceil(top)} days<small>to max equipment</small></p>}
          {neck.length > 0 && <p className="lim">{neck.map((k) => <OrGem key={k} i={OR_ORE.findIndex((o) => o[0] === k)} />)}
            {neck.map((k) => OR_ORE.find((o) => o[0] === k)[1]).join(" and ")} ore limits you{!never && ` · around ${orDate(top)}`}</p>}
        </div>
        <div className="or-a-lanes">{OR_ORE.map(([k, l], i) => (
          <div key={k} className={`or-lane${neck.includes(k) ? " lim" : ""}`}>
            <p className="h"><OrGem i={i} /><b>{l}</b><span>{days[k] == null ? "never" : `${Math.ceil(days[k])} d`}</span></p>
            <span className="or-bar"><window.HubCharts.BarTrack value={width(days[k])} max={100} tone={`o${i}`} /></span>
            <p className="m"><span>{orN(p.remaining.totals[k])} left</span><span>{orN(s[`stock_${k}`])} stored</span><span>+{orD(p.daily[k])}/day</span></p>
          </div>))}</div>
      </div>
      {chips}
    </section>);
}

function OrHeroes({ pieces }) {
  const g = {};
  pieces.filter((x) => x.state === "owned" || x.state === "above cap").forEach((x) => { (g[x.hero] = g[x.hero] || []).push(x); });
  return (
    <div className="or-c-grid">{Object.entries(g).map(([h, ps]) => {
      const t = OR_ORE.map(([k]) => ps.reduce((a, x) => a + x.cost[k], 0));
      return (
        <section key={h} className="gx-slab g-clash or-c-card">
          <div className="or-c-h"><img className="or-hero lg" src={`/clash/static/icons/i-${h}.png`} alt="" />
            <p><b>{ps[0].hero_name || h}</b><small>{t.every((x) => !x) ? "Maxed" : OR_ORE.map(([k], i) => t[i] ? <span key={k}><OrGem i={i} c="sm" />{orN(t[i])}</span> : null)}</small></p></div>
          <div className="or-tiles">{ps.map((x) => {
            const max = x.level >= x.cap;
            return (
              <div key={x.data_id} className={`or-tile${max ? " max" : ""}${x.state === "above cap" ? " over" : ""}`}
                title={`${x.name} ${x.level}/${x.cap}${x.state === "above cap" ? ", above the bundled cap" : ""}`}>
                {x.icon ? <img className="or-ic" src={`/clash/static/icons/${x.icon}`} alt="" /> : <span className="or-ic or-noic" aria-hidden="true">{(x.name || "?")[0]}</span>}
                <span className="lv">{x.level}</span>
                <span className="or-prog"><window.HubCharts.BarTrack value={Math.round(100 * x.level / (x.cap || x.level))} max={100} /></span>
              </div>);
          })}</div>
        </section>);
    })}</div>);
}

function OresApp() {
  const w = useWp("/clash/api/ores");
  const d = w.d, p = d?.plan;
  const pieces = p ? p.remaining.pieces : [];
  const locked = pieces.filter((x) => x.state === "not unlocked");
  const over = pieces.filter((x) => x.state === "above cap");
  const unknown = pieces.filter((x) => x.state === "unknown");
  return (
    <WpPage crumb="clash ores" title="Ores" sub="ore to max equipment" w={w}>
      {p && <>
        <OrEstimate p={p} s={d.settings} />
        <OrHeroes pieces={pieces} />
        <section className="gx-slab g-clash">
          <details className="or-det"><summary>Income settings</summary>
            <OrForm key={d.account.tag} tag={d.account.tag} s={d.settings} gold={p.gold_pass} save={w.save} /></details>
          {locked.length > 0 && <p className="or-note"><b>Not unlocked, counted from level 1:</b> {locked.map((x) => x.name).join(", ")}</p>}
          {over.length > 0 && <p className="or-note"><b>Above the game data's cap, counted as 0:</b> {over.map((x) => x.name + (x.cap ? ` ${x.level}/${x.cap}` : " (hero not open at this Town Hall)")).join(", ")}</p>}
          {unknown.length > 0 && <p className="or-note"><b>Totals are partial:</b> {unknown.length} piece(s) not in the game data yet</p>}
          {!p.th18_only && <p className="or-note"><b>One piece from scratch:</b> Common {orD(p.one_piece.Common.days)} d, Epic {orD(p.one_piece.Epic.days)} d</p>}
          <p className="or-src">Income model: {p.source.title.replace(" - Public", "")} · costs and caps: game data</p>
        </section>
      </>}
    </WpPage>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<OresApp />);
