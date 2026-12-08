/* profile.jsx - Clash player profile: heroes, troops, spells and equipment as level over the
   Town Hall max. Data: /clash/api/profile (last good official-API answer). */

const WP_SECTIONS = [["heroes", "Heroes"], ["troops", "Troops, siege and pets"], ["spells", "Spells"], ["equipment", "Hero equipment"]];

function ItemGrid({ rows }) {
  return (
    <div className="wp-grid">
      {rows.map((it) => (
        <div key={it.name} className={"wp-item" + (it.level >= it.max ? " maxed" : "")}>
          {it.icon ? <img src={"/clash/static/icons/" + it.icon} alt="" /> : <span className="ph" />}
          <span className="n" title={it.name}>{it.name}</span>
          <span className="l">{it.level} / {it.max}</span>
        </div>
      ))}
    </div>
  );
}

function ProfileBody({ d }) {
  if (!d.account) return <p className="wp-note">No account yet. Paste an export on the village page first.</p>;
  if (!d.player) return <p className="wp-note">{d.error ? "No data yet (" + d.error + ")." : "No data yet."} Press Refresh.</p>;
  const p = d.player;
  return (
    <>
      {WP_SECTIONS.map(([k, label]) => d.items[k].length > 0 && (
        <section key={k} className="gx-slab g-clash">
          <div className="gx-hd"><p className="k">{label}</p><p className="k">level / Town Hall {p.townHallLevel} max</p></div>
          <ItemGrid rows={d.items[k]} />
        </section>
      ))}
    </>
  );
}

// The account's own header: Town Hall, name, tag, level and clan, then its numbers (mark 2026-11-14-020826 #1).
function ProfileHero(d) {
  const p = d.player;
  if (!p) return null;
  const facts = [["Trophies", p.trophies], ["Best", p.bestTrophies], ["War stars", p.warStars], ["Donations", p.donations], ["Attack wins", p.attackWins]];
  return (
    <header className="wp-hero">
      <img className="th" src={wpTh(p.townHallLevel)} alt={"Town Hall " + p.townHallLevel} />
      <div className="who">
        <h1>{p.name}</h1>
        <p className="meta"><span>{p.tag}</span><span>Town Hall {p.townHallLevel}</span>{p.expLevel != null && <span>Level {p.expLevel}</span>}</p>
        <p className="clan">{p.clan ? <>{p.clan.badgeUrls && <img src={p.clan.badgeUrls.small} alt="" />}<b>{p.clan.name}</b><span>Clan level {p.clan.clanLevel}</span></> : <span>No clan</span>}</p>
      </div>
      <div className="wp-facts">
        {facts.map(([k, v]) => v != null && <p key={k}><span className="k">{k}</span><b>{Number(v).toLocaleString("en-US")}</b></p>)}
      </div>
    </header>
  );
}

function ProfileApp() {
  const w = useWp("/clash/api/profile");
  return <WpPage crumb="clash profile" title="Profile" sub="Heroes, troops, spells and equipment against your Town Hall max" w={w} hero={ProfileHero}>
    <ProfileBody d={w.d} />
  </WpPage>;
}
ReactDOM.createRoot(document.getElementById("root")).render(<ProfileApp />);
