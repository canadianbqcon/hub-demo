/* guide.jsx - Clash Guide tab (build clash-hub-sources). Data: GET /clash/api/guide (rush_bible.json + picked village's TH).
   Layout: Workbench clash-guide-page option E (contents rail, chapters on the right). Each section draws by its kind. */

const GdIc = ({ f, c }) => f ? <img className={"gd-ic " + (c || "")} src={"/clash/static/icons/" + f} alt="" /> : null;
const GdTags = ({ t, c }) => t && t.length > 0 ? <span className="gd-tags">{t.map((x) => <span key={x} className={"gd-tag " + (c || "")}>{x}</span>)}</span> : null;
const GdTxt = ({ e }) => <p><b>{e.label}</b>{e.note && <small>{e.note}</small>}</p>;
// A row: rank badge and icon only when the entry has them; c0/c1/c2 counts the lead columns so text and chips line up
const GdRow = ({ e }) => (
  <li className={"c" + ((e.rank ? 1 : 0) + (e.icon ? 1 : 0))}>
    {e.rank && <span className="gd-rk">{e.rank}</span>}<GdIc f={e.icon} /><GdTxt e={e} /><GdTags t={e.chips} c="cond" />
  </li>
);
const GD_VERDICT = { yes: "Yes", no: "No", maybe: "Maybe" };

function GdBand({ e, you }) {
  const mine = you && you.th >= e.lo && you.th <= e.hi;
  return (
    <div className={"gd-band" + (mine ? " mine" : "")}>
      <GdIc f={e.icon} c="lg" />
      <div>
        <p className="gd-bt">{e.label}{mine && <span className="gd-tag you">{you.name}</span>}</p>
        {e.note && <p className="gd-bh">{e.note}</p>}
        {e.go.length > 0 && <ul>{e.go.map((x) => <li key={x}>{x}</li>)}</ul>}
        {e.wait.length > 0 && <><p className="gd-sub">While the TH upgrades</p><ul className="gd-wait">{e.wait.map((x) => <li key={x}>{x}</li>)}</ul></>}
        <GdTags t={e.chips} c="cond" />
      </div>
    </div>
  );
}

const GD_KIND = {
  rules: (s) => <div className="gd-rules">{s.entries.map((e) => <div key={e.id} className="gd-rule"><p><b>{e.label}</b><span><span className="gt">&gt;</span>{e.over}</span></p><small>{e.note}</small></div>)}</div>,
  ranked: (s) => <ol className="gd-prio">{s.entries.map((e) => <GdRow key={e.id} e={e} />)}</ol>,
  list: (s) => <ul className="gd-prio">{s.entries.map((e) => <GdRow key={e.id} e={e} />)}</ul>,
  bands: (s, you) => <div className="gd-bands">{s.entries.map((e) => <GdBand key={e.id} e={e} you={you} />)}</div>,
  chips: (s) => <div className="gd-chiprow">{s.entries.map((e) => <span key={e.id} className={"gd-chip" + (s.id === "stop" ? " warn" : "")}>{e.icon && <GdIc f={e.icon} c="sm" />}{e.label}{e.chips.map((c) => <small key={c}>{c}</small>)}</span>)}</div>,
  table: (s) => (
    <table className="gd-tbl"><tbody>{s.entries.map((e) => <tr key={e.id}><td>{e.label}</td><td className="num">{e.value}</td><td><small>{e.note}</small></td></tr>)}</tbody></table>
  ),
  verdict: (s) => <div className="gd-cwl">{s.entries.map((e) => <div key={e.id} className={"gd-cw " + (e.verdict || "note")}><b>{GD_VERDICT[e.verdict] || "Note"}</b>{e.icon && <GdIc f={e.icon} />}<div><GdTxt e={e} /><GdTags t={e.chips} c="cond" /></div></div>)}</div>,
  tiers: (s) => (
    <div className="gd-tiers">{s.entries.map((e) => (
      <div key={e.id} className={"gd-tier t-" + String(e.tier).toLowerCase()}>
        <span className={"gd-tl" + (e.tier.length > 2 ? " long" : "")}><b>{e.tier.length > 2 ? e.tier : (/^\d/.test(e.tier) ? "P" : "") + e.tier}</b></span>
        <div className="gd-tb">
          {e.note && <small>{e.note}</small>}
          {e.items.length > 0 && <div className="gd-items">{e.items.map(([n, f]) => <span key={n} className="gd-it">{f ? <GdIc f={f} c="md" /> : <span className="gd-ic md gd-noic" aria-hidden="true"></span>}<small>{n}</small></span>)}</div>}
          <GdTags t={e.chips} c="cond" />
        </div>
      </div>))}
    </div>
  ),
};

function GuideApp() {
  const w = useWp("/clash/api/guide");
  const G = w.d && w.d.guide;
  const [on, setOn] = React.useState("rules");
  if (!G) return <WpPage crumb="clash guide" title="Guide" sub="" w={w} />;
  const src = G.source, by = Object.fromEntries(G.sections.map((s) => [s.id, s]));
  const you = w.d.account && { name: w.d.account.name, th: w.d.th };
  const go = (ev, id) => { ev.preventDefault(); setOn(id); document.getElementById("gd-" + id)?.scrollIntoView({ behavior: "smooth", block: "start" }); };
  return (
    <WpPage crumb="clash guide" title="Guide" sub={`${src.author}'s Rush Bible v${src.version}, updated ${src.updated}: what to upgrade, in what order`} w={w}>
      <div className="gd gd-e">
        <nav className="gd-toc gx-slab g-clash" aria-label="Guide chapters">
          {G.chapters.map((ch) => <a key={ch.id} href={"#gd-" + ch.id} className={on === ch.id ? "on" : ""} aria-current={on === ch.id ? "true" : undefined} onClick={(ev) => go(ev, ch.id)}>{ch.title}</a>)}
        </nav>
        <div className="gd-e-main">
          {G.chapters.map((ch) => (
            <section key={ch.id} id={"gd-" + ch.id} className="gx-slab g-clash">
              <div className="gx-hd"><p className="k">{ch.title}</p></div>
              {ch.sections.map((id) => { const s = by[id]; return (
                <div key={id} className="gd-sec">
                  {s.title !== ch.title && <p className="gd-sub">{s.title}</p>}
                  {GD_KIND[s.kind](s, you)}
                  {s.callout && <p className="gd-callout">{s.callout}</p>}
                </div>); })}
            </section>
          ))}
          <p className="gd-src">Source: {src.title} by {src.author}, v{src.version} (Google Doc, updated {src.updated}, read {src.read_at}). Rebuilt as short entries; every heading of the Doc is covered or skipped with a reason.</p>
        </div>
      </div>
    </WpPage>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<GuideApp />);
