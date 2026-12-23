/* layouts.jsx: /clash/layouts. Saved base layouts per Town Hall: link, image, notes.
   2026-11-16 ("cant do anything with the saved layouts? theres no copy button? theres no access to link?"): every
   village's layouts, grouped by Town Hall; each card opens the layout in the game or copies its link.
   2026-11-17: layouts belong to no village, and carry tags (shape, anti-star, spell towers, anti army, use, his own). */

const LY_KIND = { HV: "Home village", WB: "War base", BB: "Builder base" };

// 2026-11-17 tags. Stored as "group:value"; anything without a known group prefix is his own free tag.
const LY_GROUPS = [
  { k: "stars", label: "Defends against", opts: ["Anti-3 star", "Anti-2 star"] },
  { k: "use", label: "Used for", opts: ["War", "CWL", "Legend League", "Trophy push", "Farming"] },
  { k: "shape", label: "Base shape", opts: ["Box", "Diamond", "Ring", "Island", "Compact", "Spread", "Hybrid", "Asymmetric", "Offset Town Hall"] },
  { k: "anti", label: "Anti army", opts: ["Root Rider", "Fireball", "Electro Dragon", "Dragon", "Lalo", "Super Archer Blimp",
    "Queen Charge", "Hybrid", "Yeti smash", "Meteor Golem", "Thrower", "Druid", "Air", "Ground"] },
];
// two Spell Towers per base, each set to one mode (game data: rage, poison, invisibility, earthquake)
const LY_SPELLS = ["Rage", "Poison", "Invisibility", "Earthquake"];
// 2026-11-19 setup (migration 024): one Guardian defends at a time; one Hero; Clan Castle troops as free text
const LY_GUARDIANS = ["Longshot", "Smasher", "Logger"];
const LY_HEROES = ["Barbarian King", "Archer Queen", "Minion Prince", "Grand Warden", "Royal Champion", "Dragon Duke"];
const lyIcon = (n) => `/clash/static/icons/i-${n.toLowerCase().replace(/ /g, "-")}.png`;
// the card's setup rows (Workbench clash-layout-card pick "Split card"); blank fields are left out
function lySetup(l) {
  const sp = ((l.tags.find((t) => lySplit(t)[0] === "spell") || "").slice(6)).split(" + ").filter(Boolean);
  return [
    l.guardian && { k: "Guardian", v: l.guardian, img: [lyIcon(l.guardian)] },
    l.hero && { k: "Hero", v: l.hero, img: [lyIcon(l.hero)] },
    l.cc && { k: "Clan Castle", v: l.cc, img: [lyIcon("clan-castle")] },
    sp.length && { k: "Spell Towers", v: sp.join(" + "), img: sp.map((x) => lyIcon(`${x}-spell`)) },
  ].filter(Boolean);
}
const lySplit = (t) => { const i = t.indexOf(":"); return i > 0 ? [t.slice(0, i), t.slice(i + 1)] : ["", t]; };
const lyGroupLabel = (g) => g === "spell" ? "Spell towers" : LY_GROUPS.find((x) => x.k === g)?.label;
function lyShow(t) {
  const [g, v] = lySplit(t);
  return lyGroupLabel(g) ? { g, v: g === "anti" ? `Anti ${v}` : g === "spell" ? `${v} towers` : v } : { g: "", v: t };
}

// a share link carries id=TH18:WB:<code>: the hall it was built for and the base kind
function lyParse(link) {
  try {
    const [th, kind] = (new URL(link).searchParams.get("id") || "").split(":");
    const n = /^TH(\d+)$/.exec(th || "");
    return { th: n ? +n[1] : null, kind: kind ? LY_KIND[kind] || kind : null };
  } catch { return { th: null, kind: null }; }
}

// the Hub is also served over plain http on the tailnet, where navigator.clipboard is missing
function lyCopy(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const t = document.createElement("textarea");
  t.value = text; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
  document.body.appendChild(t); t.select();
  const ok = document.execCommand("copy");
  t.remove();
  return ok ? Promise.resolve() : Promise.reject(new Error("copy blocked"));
}

// init: the layout he edits. draft: an add the Hub refused, with what he had typed.
function Form({ th, init: old, draft, save: send, onDone, onCancel }) {
  const init = old || draft;
  const [lv, setLv] = React.useState(init ? init.th_level : th || 10);
  const [link, setLink] = React.useState(init ? init.link : "");
  const [notes, setNotes] = React.useState(init ? init.notes : "");
  const [guardian, setGuardian] = React.useState(init ? init.guardian : "");
  const [hero, setHero] = React.useState(init ? init.hero : "");
  const [cc, setCc] = React.useState(init ? init.cc : "");
  const [file, setFile] = React.useState(null);
  const t0 = init ? init.tags : [];
  const [picked, setPicked] = React.useState(t0.filter((t) => LY_GROUPS.some((g) => lySplit(t)[0] === g.k)));
  const sp0 = (t0.find((t) => lySplit(t)[0] === "spell") || "").slice(6).split(" + ");
  const [spells, setSpells] = React.useState([sp0[0] || "", sp0[1] || ""]);
  const [own, setOwn] = React.useState(t0.filter((t) => !lyGroupLabel(lySplit(t)[0])).join(", "));
  const flip = (t) => setPicked((p) => p.includes(t) ? p.filter((x) => x !== t) : [...p, t]);
  const [err, setErr] = React.useState("");
  const save = (e) => {
    e.preventDefault();
    const f = new FormData();
    f.append("th_level", lv); f.append("link", link.trim()); f.append("notes", notes);
    f.append("guardian", guardian); f.append("hero", hero); f.append("cc", cc.trim());
    if (old) f.append("id", old.id);
    const sp = spells.filter(Boolean).sort((a, b) => LY_SPELLS.indexOf(a) - LY_SPELLS.indexOf(b));
    const tags = [...new Set([...picked, ...(sp.length ? [`spell:${sp.join(" + ")}`] : []),
      ...own.split(",").map((x) => x.trim()).filter(Boolean)])];
    if (!file) return send({ ...Object.fromEntries(f), th_level: +lv, notes: notes.trim(), tags }, old);
    f.append("tags", JSON.stringify(tags)); f.append("image", file); // a picture goes up as a file: the form stays until it is there
    api(old ? "PUT" : "POST", "/clash/api/layouts", f).then(onDone).catch((x) => setErr(String(x.message || x)));
  };
  const got = lyParse(link);
  return (
    <form className="cx-slab ly-form" onSubmit={save}>
      <h3>{old ? `Edit Town Hall ${init.th_level} layout` : "Add a layout"}</h3>
      <label className="ly-th">Town Hall <input type="number" min="1" max="30" value={lv} onChange={(e) => setLv(e.target.value)} required /></label>
      <label className="ly-link">Layout link
        <input type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://link.clashofclans.com/en?action=OpenLayout&id=..." />
        {got.th && <small>{`${got.kind ? `${got.kind}, ` : ""}built for Town Hall ${got.th}`}</small>}
      </label>
      <label className="ly-img">Image <small>PNG, JPEG or WebP, up to 10 MB</small>
        <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files[0] || null)} />
      </label>
      <fieldset className="ly-setup"><legend>Defense setup <small>blank ones stay off the card</small></legend>
        <label>Guardian <select value={guardian} onChange={(e) => setGuardian(e.target.value)}>
          <option value="">Not set</option>{LY_GUARDIANS.map((m) => <option key={m} value={m}>{m}</option>)}</select></label>
        <label>Hero <select value={hero} onChange={(e) => setHero(e.target.value)}>
          <option value="">Not set</option>{LY_HEROES.map((m) => <option key={m} value={m}>{m}</option>)}</select></label>
        {/* biome-ignore lint/a11y/noLabelWithoutControl: wraps two selects, each with its own aria-label */}
        <label>Spell Towers <span className="ly-two">
          {[0, 1].map((i) => (
            <select key={i} value={spells[i]} aria-label={`Spell Tower ${i + 1}`}
              onChange={(e) => setSpells((s) => s.map((x, j) => j === i ? e.target.value : x))}>
              <option value="">Tower {i + 1}: not set</option>
              {LY_SPELLS.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>))}</span></label>
        <label>Clan Castle troops <input value={cc} maxLength={200} onChange={(e) => setCc(e.target.value)} placeholder="Dragon, Headhunter, Super Minion" /></label>
      </fieldset>
      <div className="ly-tags">
        {LY_GROUPS.map((g) => {
          const chips = g.opts.map((o) => { const t = `${g.k}:${o}`; return (
            <button type="button" key={o} className={`hub-pill ly-chip pick${picked.includes(t) ? " on" : ""}`} aria-pressed={picked.includes(t)}
              onClick={() => flip(t)}>{o}</button>); });
          const on = picked.filter((t) => lySplit(t)[0] === g.k).map((t) => lySplit(t)[1]);
          // over a dozen options folds away (dashboard CLAUDE-blueprints "No chip floods")
          return g.opts.length > 12
            ? <details key={g.k} className="ly-tg" data-g={g.k}><summary>{g.label}<small>{on.length ? on.join(", ") : "none picked"}</small></summary>
                <div className="ly-tg">{chips}</div></details>
            : <fieldset key={g.k} className="ly-tg" data-g={g.k}><legend>{g.label}</legend>{chips}</fieldset>;
        })}
        <label className="ly-own">Other tags <small>comma separated</small>
          <input value={own} onChange={(e) => setOwn(e.target.value)} placeholder="Firecracker core, from Klaus" /></label>
      </div>
      <label className="ly-notes">Notes <textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anti-3 star, war only, from ..." /></label>
      {err && <p className="err">{err}</p>}
      <div className="row"><button className="hub-btn hub-btn--accent pri" type="submit">{old ? "Save changes" : "Save layout"}</button>
        {onCancel && <button type="button" className="hub-btn" onClick={onCancel}>Cancel</button>}</div>
    </form>
  );
}

function Card({ l, onEdit, onDelete, filter, onTag }) {
  const [copied, setCopied] = React.useState("");
  const got = lyParse(l.link);
  const copy = () => lyCopy(l.link).then(() => setCopied("Copied"), () => setCopied("Copy failed"))
    .then(() => setTimeout(() => setCopied(""), 1800));
  const setup = lySetup(l);
  return (
    <article className="hub-card cx-slab ly-card">
      <div className={`ly-top${setup.length ? "" : " solo"}`}>
      {l.image_file
        ? <a className="ly-pic" href={`/clash/layouts/img/${l.image_file}`} target="_blank" rel="noopener">
            <img src={`/clash/layouts/img/${l.image_file}`} alt={`Town Hall ${l.th_level} layout`} /></a>
        : <div className="ly-pic ly-none"><img src={wpTh(l.th_level)} alt="" /><span>No image</span></div>}
      {setup.length > 0 && <ul className="ly-setup-list">{setup.map((it) => (
        <li key={it.k}><span className="ic">{it.img.map((s) => <img key={s} src={s} alt="" />)}</span>
          <span><small>{it.k}</small><b>{it.v}</b></span></li>))}</ul>}
      </div>
      <div className="ly-meta">
        {got.kind && <span className="ly-chip">{got.kind}</span>}
        {got.th && got.th !== l.th_level && <span className="ly-chip warn" title="The link's own Town Hall differs from the one it is saved under">Link is for TH{got.th}</span>}
        {l.tags.filter((t) => lySplit(t)[0] !== "spell").map((t) => { const s = lyShow(t); return (
          <button type="button" key={t} data-g={s.g} className={`hub-pill ly-chip tag${filter.includes(t) ? " on" : ""}`}
            title="Show only layouts with this tag" onClick={() => onTag(t)}>{s.v}</button>); })}
      </div>
      {l.notes && <p className="notes">{l.notes}</p>}
      <div className="ly-go">
        {l.link
          ? <><a className="hub-btn hub-btn--accent ly-btn pri" href={l.link} target="_blank" rel="noopener">Open in Clash</a>
              <button type="button" className="hub-btn" onClick={copy} aria-live="polite">{copied || "Copy"}</button></>
          : <p className="ly-nolink">no link</p>}
        <button type="button" className="hub-btn" onClick={() => onEdit(l)}>Edit</button>
        <button type="button" className="hub-btn" onClick={() => onDelete(l)}>Delete</button>
      </div>
    </article>
  );
}

function LayoutsApp() {
  const { d, err: loadErr, load, save } = useKept(() => `/clash/api/layouts?tag=${encodeURIComponent(tag0)}`);
  const [edit, setEdit] = React.useState(null);
  const [adding, setAdding] = React.useState(false); // or the add that was refused, as typed
  const [filter, setFilter] = React.useState([]);
  const onTag = (t) => setFilter((f) => f.includes(t) ? f.filter((x) => x !== t) : [...f, t]);
  const del = (l) => {
    if (!confirm(`Delete the Town Hall ${l.th_level} layout and its image?`)) return;
    save({ item: "clash-layouts", label: `Delete Town Hall ${l.th_level} Layout`, method: "DELETE", url: `/clash/api/layouts?id=${l.id}`,
      change: (o) => ({ ...o, layouts: o.layouts.filter((x) => x.id !== real(l.id)) }) });
  };
  // a layout with no new picture, added or edited: on the page at once, the form back as typed if it is refused
  const keep = (f, old) => {
    const id = old ? old.id : hubSave.newId();
    save({ item: "clash-layouts", label: `${old ? "Edit" : "Add"} Town Hall ${f.th_level} Layout`, method: old ? "PUT" : "POST", url: "/clash/api/layouts", body: f, makes: old ? undefined : id,
      change: (o) => { const was = o.layouts.find((x) => x.id === real(id));
        if (old && !was) return o;
        const row = { image_file: "", ...was, ...f, id: real(id) };
        return { ...o, layouts: (was ? o.layouts.map((x) => (x === was ? row : x)) : [row, ...o.layouts]).sort((a, b) => b.th_level - a.th_level) }; },
      apply: () => { setEdit(null); setAdding(false); },
      undo: () => (old ? setEdit({ ...old, ...f }) : setAdding(f)) });
  };
  const done = () => { setEdit(null); setAdding(false); load(); };
  const groups = [];
  (d ? d.layouts : []).filter((l) => filter.every((t) => l.tags.includes(t))).forEach((l) => {
    const g = groups.find((x) => x.th === l.th_level);
    g ? g.items.push(l) : groups.push({ th: l.th_level, items: [l] });
  });
  const showForm = d && (adding || d.layouts.length === 0);
  return (
    <div className="hub-shell gaming-shell" data-screen-label="clash layouts">
      <Topbar crumb="clash layouts" />
      <main className="gaming-body">
        <ClashTabs on="layouts" />
        <div className="gx cx cp g-clash">
        <header className="gx-page ly-head"><div><h1>Layouts</h1><p>saved bases by Town Hall</p></div>
          {d && !showForm && <button className="hub-btn hub-btn--accent ly-btn pri" type="button" onClick={() => setAdding(true)}>Add layout</button>}</header>
        {loadErr && <p className="err">{`Could not load layouts (${loadErr})`}</p>}
        {filter.length > 0 && <div className="ly-filter"><span>Showing layouts tagged</span>
          {filter.map((t) => <button type="button" key={t} data-g={lyShow(t).g} className="hub-pill ly-chip tag on" onClick={() => onTag(t)}>{lyShow(t).v} ×</button>)}
          <button type="button" className="hub-btn ly-clear" onClick={() => setFilter([])}>Clear</button></div>}
        {showForm && <Form key={adding.th_level ? "again" : "new"} th={d.th} draft={adding.th_level ? adding : null} save={keep} onDone={done} onCancel={d.layouts.length ? () => setAdding(false) : null} />}
        {groups.map((g) => (
          <section key={g.th} className="ly-group">
            <h2><img src={wpTh(g.th)} alt="" />Town Hall {g.th}<span>{g.items.length}</span></h2>
            <div className="ly-grid">
              {g.items.map((l) => edit && edit.id === l.id
                ? <Form key={l.id} init={edit} save={keep} onDone={done} onCancel={() => setEdit(null)} />
                : <Card key={l.id} l={l} onEdit={setEdit} onDelete={del} filter={filter} onTag={onTag} />)}
            </div>
          </section>
        ))}
        </div>
      </main>
      <StatusStrip />
    </div>
  );
}
ReactDOM.createRoot(document.getElementById("root")).render(<LayoutsApp />);
