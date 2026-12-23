/* war.jsx - Clash war page: current war with the who-hits-whom plan, CWL rounds, war log.
   Data: /clash/api/war; plan saves via PUT /clash/api/war-plan (one target per member per war). */

// Face-off layout picked on Workbench set clash-war-page (option A, mark 2026-11-14-020826 #2).
const wvDate = (s) => s ? new Date(s.replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/, "$1-$2-$3T$4:$5:$6")) : null;
const wvLeft = (s) => { const m = Math.max(0, Math.round((wvDate(s) - Date.now()) / 6e4)); return `${Math.floor(m / 60)}h ${m % 60}m`; };
const wvDay = (s) => s ? wvDate(s).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
const WV_STATE = { preparation: "Preparation", inWar: "Battle day", warEnded: "War ended" };
const WV_RES = { win: "W", lose: "L", tie: "T" };  // a league week has no result: "–", counted in none of the three

function WvStars({ n }) {
  return <span className="wv-stars" role="img" aria-label={`${n} stars`}>{[0, 1, 2].map((i) => <i key={i} className={i < n ? "on" : ""}>★</i>)}</span>;
}
function WvDots({ left, per }) {
  return <span className="wv-dots" role="img" aria-label={`${left} of ${per} attacks left`}>
    {Array.from({ length: per }, (_, i) => <i key={i} className={i < per - left ? "used" : ""} />)}</span>;
}
function WvSide({ s }) {
  return <div className="wv-side">{s.badge && <img className="wv-badge" src={s.badge} alt="" />}
    <p className="n">{s.name}</p>{s.level != null && <p className="l">Clan level {s.level}</p>}</div>;
}

// mine: his own villages. The server keeps a plan only for those, so only they get a target picker.
function WarFace({ v, mine, save }) {
  const pick = (m, tag) => {
    const t = v.targets.find((x) => x.tag === tag);
    const plan = t ? { target_tag: tag, note: "", gone: false, target_name: t.name, target_pos: t.pos } : null;
    const set = (w) => (w?.key === v.key ? { ...w, members: w.members.map((x) => (x.tag === m.tag ? { ...x, plan } : x)) } : w);
    save({ item: `clash-war:${v.key}:${m.tag}`, label: `War Target for ${m.name}`, method: "PUT", url: "/clash/api/war-plan", again: true,
      body: { war_key: v.key, attacker_tag: m.tag, target_tag: tag || null, target_pos: t ? t.pos : null },
      change: (d) => ({ ...d, current: set(d.current), cwl: d.cwl.map(set) }) });
  };
  const per = v.per;
  const clock = v.state === "preparation" && v.start ? `Battle starts in ${wvLeft(v.start)}`
    : v.state === "inWar" && v.end ? `Ends in ${wvLeft(v.end)}` : v.end ? `Ended ${wvDay(v.end)}` : "";
  const pct = (s) => Math.min(100, s.destructionPercentage || 0);
  return (
    <>
      <div className="wv-hero">
        <WvSide s={v.us} />
        <div className="mid">
          <p className="st">{WV_STATE[v.state] || v.state}</p>
          <p className="sc"><b>{v.us.stars ?? 0}</b><span>★</span><b>{v.them.stars ?? 0}</b></p>
          {clock && <p className="ck">{clock}</p>}
          <div className="pc"><span>{pct(v.us).toFixed(0)}%</span>
            <span className="wv-bar us"><window.HubCharts.BarTrack value={pct(v.us)} max={100} /></span>
            <span className="wv-bar"><window.HubCharts.BarTrack value={pct(v.them)} max={100} /></span><span>{pct(v.them).toFixed(0)}%</span></div>
        </div>
        <WvSide s={v.them} />
      </div>
      <div className="gx-hd wv-sub"><p className="k">Your lineup</p><p className="k">{v.size} v {v.size} · {per} attack{per === 1 ? "" : "s"} each</p></div>
      <div className="wv-cards">
        {v.members.map((m) => (
          <div className="wv-card" key={m.tag}>
            <img className="wv-th" src={wpTh(m.th)} alt={`TH ${m.th}`} />
            <p className="n"><span>#{m.pos}</span> {m.name}</p>
            <p className="s"><WvStars n={m.stars} /><WvDots left={m.attacks_left} per={per} /></p>
            {v.state !== "warEnded" && mine.has(m.tag) && <select className="wp-pick" aria-label={`Target for ${m.name}`} value={m.plan && !m.plan.gone ? m.plan.target_tag : ""}
              onChange={(e) => pick(m, e.target.value)}>
              <option value="">No target</option>
              {v.targets.map((t) => <option key={t.tag} value={t.tag}>#{t.pos} {t.name} (TH {t.th})</option>)}
            </select>}
            {v.state !== "warEnded" && m.plan && m.plan.gone && <p className="wp-gone">target left the roster</p>}
          </div>
        ))}
      </div>
    </>
  );
}

const WP_NOTE = {
  not_in_war: "not in war", no_clan: "no clan", no_data: "no data",
  error: "fetch failed",
};

function WarBody({ d, save }) {
  if (!d.account) return <p className="wp-note">No account yet. Paste an export on the village page first.</p>;
  const mine = new Set(d.accounts.map((a) => a.tag));
  return (
    <>
      <section className="gx-slab g-clash">
        {d.current ? <WarFace v={d.current} mine={mine} save={save} /> : <><div className="gx-hd"><p className="k">Current war</p></div><p className="wp-note">{WP_NOTE[d.status]}</p></>}
      </section>
      {d.cwl.length > 0 && (
        <section className="gx-slab g-clash">
          <div className="gx-hd"><p className="k">Clan War League</p><p className="k">{d.cwl.length} rounds</p></div>
          {d.cwl.map((r) => (
            <details key={r.war_tag} className="hub-band wv-rd" open={r.state !== "warEnded"}>
              <summary className="hub-band-row wv-round">Round {r.round}<span className="k">{WV_STATE[r.state] || r.state} · {r.us.stars ?? 0} ★ {r.them.stars ?? 0}</span></summary>
              <div className="hub-band-body"><WarFace v={r} mine={mine} save={save} /></div>
            </details>
          ))}
        </section>
      )}
      <section className="gx-slab g-clash">
        <div className="gx-hd"><p className="k">War log</p><p className="k">last {d.log.length}</p></div>
        {d.log.length > 0 ? (
          <>
            <div className="wv-a-sum">
              <div className="wv-form" role="group" aria-label="Results, oldest first">{d.log.slice().reverse().map((w, i) => <span key={i} className={`wv-res lg ${w.result || "tie"}`}>{WV_RES[w.result] || "–"}</span>)}</div>
              <p className="wv-rec">{["win", "lose", "tie"].map((r) => <React.Fragment key={r}><b>{d.log.filter((w) => w.result === r).length}</b>{{ win: "won", lose: "lost", tie: "tied" }[r]} </React.Fragment>)}</p>
            </div>
            <ul className="wv-log">
              {d.log.map((w, i) => (
                <li key={i}><span className={`wv-res ${w.result || "tie"}`}>{WV_RES[w.result] || "–"}</span>
                  {w.badge ? <img className="wv-badge sm" src={w.badge} alt="" /> : <span className="wv-badge sm" />}
                  <span className="o">{w.opponent || "League week"}<small>{w.size} v {w.size} · {wvDay(w.end)}</small></span>
                  <b>{w.us}<span>–</span>{w.them}</b></li>
              ))}
            </ul>
          </>
        ) : <p className="wp-note">{d.log_status === "private" ? "War log private." : d.log_status === "error" ? "War log failed to load." : "No war log yet."}</p>}
      </section>
    </>
  );
}

function WarApp() {
  const w = useWp("/clash/api/war");
  return <WpPage crumb="clash war" title="War" sub="war, league, log" w={w}>
    <WarBody d={w.d} save={w.save} />
  </WpPage>;
}
ReactDOM.createRoot(document.getElementById("root")).render(<WarApp />);
