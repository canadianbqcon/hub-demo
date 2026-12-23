/* patch.jsx - Clash patch page: Patch (balance notes), Blog (every post), Leaks (r/ClashOfClansLeaks).
   Data: GET /clash/api/patch; POST /clash/api/patch/refresh. Every source string is set as text, never HTML.
   Ported from Workbench set clash-patch-page-2, pick A: one floating glass bar (tabs, patch stepper, Refresh) over solid grouped notes. */

const PX_HOSTS = ["supercell.com", "www.reddit.com", "i.redd.it", "clashofclans.inbox.supercell.com", "github.com"];
const pxSafe = (u) => { try { const x = new URL(u); return x.protocol === "https:" && PX_HOSTS.includes(x.host) ? u : null; } catch { return null; } };
const PX_EFF = { buff: "Buff", nerf: "Nerf", neutral: "Adjusted" };
const PX_DONE = { buff: "buffed", nerf: "nerfed", neutral: "adjusted" };
const PX_SECTIONS = ["Heroes", "Troops", "Equipment", "Defenses", "Fixes"];

function pxDay(iso, short) {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", short ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}
function pxAgo(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  return wpAge(Number.isNaN(s) ? null : s);
}

// the server's majority rule (patch._group), so the tag and the "Buff." lead-in never disagree
const pxEffOf = (e) => ({ Buff: "buff", Nerf: "nerf" })[e.group] || "neutral";
function pxCounts(es) {
  const k = { buff: 0, nerf: 0, neutral: 0 };
  es.forEach((e) => { k[pxEffOf(e)]++; });
  return k;
}
const pxSum = (k) => ["buff", "nerf", "neutral"].filter((f) => k[f]).map((f) => `${k[f]} ${PX_DONE[f]}`).join(", ");
const pxEid = (p, i) => `u-${p.slug.slice(0, 12)}-${i}`;

/* "goes from 20 to 18" -> "20 => 18" with the new value bold; the rest of the sentence is the post's own words. */
function PxVals({ text }) {
  const re = /(?:go(?:es|ing) )?from (\d[\d.,]*[\d%]|\d) to (\d[\d.,]*[\d%]|\d)/g;
  const out = [];
  let last = 0, m, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(<span className="pr-v" key={i++}><s>{m[1]}</s> {"⇒"} <b>{m[2]}</b></span>);
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}

function PxLink({ href, children }) {
  return pxSafe(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : children;
}

function PxIcon({ icon, unit, small }) {
  const [bad, setBad] = React.useState(false);
  const cls = `pr-ic${small ? " pr-ic-s" : ""}`;
  if (icon && !bad) return <img className={cls} src={`/clash/static/icons/${icon}`} alt="" onError={() => setBad(true)} />;
  return <span className={`${cls} pr-ph`} aria-hidden="true">{(unit || "?").charAt(0).toUpperCase()}</span>;
}

function PxTag({ f }) { return <span className={`pr-tag pr-${f}`}>{PX_EFF[f]}</span>; }

function PxBanner({ p }) {
  const [bad, setBad] = React.useState(false);
  const src = pxSafe(p.banner_url);
  return (
    <header className="pr-ban a-ban">
      {src && !bad && <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setBad(true)} />}
      <div>
        <p className="pr-kick">{`${p.kind === "balance" ? "Balance update" : "Update"} · ${pxDay(p.date)}`}</p>
        <h2>{p.title}</h2>
        {p.entries.length > 0 && <p className="pr-sum">{pxSum(pxCounts(p.entries))}</p>}
      </div>
    </header>
  );
}

// one solid tile per effect: the count, then every unit as a button that jumps to its note
function PxGlance({ p, jump }) {
  const k = pxCounts(p.entries);
  const fs = ["buff", "nerf", "neutral"].filter((f) => k[f]);
  if (!fs.length) return null;
  return (
    <div className="a-glance">
      {fs.map((f) => (
        <div className={`a-gt pr-${f}`} key={f}>
          <p><b>{k[f]}</b> {PX_DONE[f]}</p>
          <div className="a-gis">
            {p.entries.map((e, i) => [e, i]).filter(([e]) => pxEffOf(e) === f).map(([e, i]) => (
              <button type="button" className="pr-gi" key={i} onClick={() => jump(pxEid(p, i))}>
                <PxIcon icon={e.icon} unit={e.unit} /><span>{e.unit}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function PxEntry({ p, e, i }) {
  return (
    <div className="pr-e" id={pxEid(p, i)}>
      <PxIcon icon={e.icon} unit={e.unit} />
      <div className="pr-eb">
        <div className="pr-eh"><b className="pr-name">{e.unit}</b>{e.of && <small>{e.of}</small>}<PxTag f={pxEffOf(e)} /></div>
        {e.why && <p className="pr-why">{e.why}</p>}
        <ul className="pr-ch">{e.changes.map((c, j) => <li className={`pr-${c.effect}`} key={j}><PxVals text={c.text} /></li>)}</ul>
      </div>
    </div>
  );
}

function PxWatching({ w }) {
  if (!w) return null;
  return (
    <div className="gx-slab">
      <div className="pr-watch">
        <h3>Watching, not changed</h3>
        <div className="pr-wic">
          {(w.names || []).map((n, i) => <span key={i}><PxIcon icon={(w.icons || [])[i]} unit={n} small />{n}</span>)}
        </div>
        {w.text && <p>{w.text}</p>}
      </div>
    </div>
  );
}

function PxArticle({ p, jump }) {
  const idx = p.entries.map((e, i) => [e, i]);
  const sections = PX_SECTIONS.map((s) => [s, idx.filter(([e]) => e.section === s)]).filter(([, l]) => l.length);
  return (
    <>
      <PxBanner p={p} />
      <PxGlance p={p} jump={jump} />
      <div className="gx-slab a-intro">
        <div className="pr-intro">
          {p.intro.map((t, i) => <p key={i}>{t}</p>)}
          {p.entries.length === 0 && <p>No balance changes in this post.</p>}
          <p className="pr-src"><PxLink href={p.url}>Read the post on Supercell {"↗"}</PxLink></p>
        </div>
      </div>
      {sections.map(([s, l]) => (
        <section className="a-grp" key={s}>
          <h3 className="a-gh">{s}<small>{pxSum(pxCounts(l.map(([e]) => e)))}</small></h3>
          <div className="gx-slab a-list">{l.map(([e, i]) => <PxEntry key={i} p={p} e={e} i={i} />)}</div>
        </section>
      ))}
      <PxWatching w={p.watching} />
    </>
  );
}

/* "In the game data": installed package version, last good check and last error kept apart, changes per version. */
const PX_KINDS = { new_item: "New item", new_level: "New level", changed: "Changed", retired: "Retired" };
const PX_CAP = 8;
const pxNum = (n) => (n == null ? "—" : Number(n).toLocaleString("en-US"));
function pxDur(s) {
  if (s == null) return "—";
  if (s === 0) return "0s";
  const p = [[86400, "d"], [3600, "h"], [60, "m"], [1, "s"]];
  const out = [];
  p.forEach(([n, u]) => { if (s >= n && out.length < 2) { out.push(Math.floor(s / n) + u); s %= n; } });
  return out.join(" ");
}
// one old => new pair per stat, old shown only when the value actually changed
function PxStat({ label, o, n, f }) {
  const same = o && n && o[label] === n[label];
  const nv = n ? f(n[label]) : "—";
  return (
    <span className="gd-st"><em>{{ cost: "Cost", time: "Time", th: "TH" }[label]}</em>
      {o && !same ? <span className="pr-v"><s>{f(o[label])}</s> {"⇒"} <b>{nv}</b></span> : <b>{nv}</b>}
    </span>
  );
}
function PxGdRow({ r }) {
  const n = r.new, o = r.old;
  return (
    <li className="gd-row">
      <PxIcon icon={r.icon} unit={r.name} small />
      <div className="gd-main">
        <h3 className="pr-name">{r.name}{r.level != null && <small> Level {r.level}</small>}</h3>
        <div className="gd-tags">
          <span className="pr-tag pr-neutral">{PX_KINDS[r.kind] || r.kind}</span>
          {!r.confirmed && <span className="pr-tag gd-unc">Not yet confirmed</span>}
        </div>
      </div>
      <div className="gd-nums">
        <PxStat label="cost" o={o} n={n} f={(v) => pxNum(v) + (n?.resource ? ` ${n.resource}` : "")} />
        <PxStat label="time" o={o} n={n} f={pxDur} />
        <PxStat label="th" o={o} n={n} f={(v) => (v == null ? "—" : v)} />
      </div>
    </li>
  );
}
/* Stat changes from the datamine report for one build (report rows: section, unit, levels, field, old, new, icon). */
const PX_FIELDS = { DPS: "Damage per second", Hitpoints: "Hit points", HitPoints: "Hit points", MinRadius: "Minimum radius", Pushback: "Pushback" };
const PX_REPO = "https://github.com/NotAmti/Clash-of-Clans-Datamine";
function pxField(f) {
  if (PX_FIELDS[f]) return PX_FIELDS[f];
  const s = f.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
const pxVal = (v) => (v == null ? "none" : v);
function PxGdReportRow({ r }) {
  return (
    <li className="gd-row">
      <PxIcon icon={r.icon} unit={r.unit} small />
      <div className="gd-main">
        <h3 className="pr-name">{r.unit}<small> {/[–,-]/.test(r.levels) ? "Levels " : "Level "}{r.levels}</small></h3>
      </div>
      <div className="gd-nums">
        <span className="gd-st"><em>{pxField(r.field)}</em><span className="pr-v"><s>{pxVal(r.old)}</s> {"⇒"} <b>{pxVal(r.new)}</b></span></span>
      </div>
    </li>
  );
}
function PxGdReport({ rep }) {
  const [all, setAll] = React.useState(false);
  if (!rep) return null;
  const shown = all ? rep.rows : rep.rows.slice(0, PX_CAP);
  const src = pxSafe(`${PX_REPO}/blob/main/reports/${encodeURIComponent(rep.name)}`);
  return (
    <div className="gd-rep">
      <h4 className="a-gh">Stat changes<small>{rep.kept}</small></h4>
      <p className="gd-note">From the datamine report for this build (<a href={src} target="_blank" rel="noopener noreferrer">github.com/NotAmti/Clash-of-Clans-Datamine</a>).</p>
      {rep.partial && <p className="gd-note">This report covers only the last of several game updates since the previous version.</p>}
      {rep.rows.length === 0 ? <p className="gd-note">No stat changes listed in the report for this build.</p> : (
        <ul className="gd-list">{shown.map((r, i) => <PxGdReportRow key={i} r={r} />)}</ul>
      )}
      {rep.rows.length > PX_CAP && <button type="button" className="pr-refresh gd-more" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${rep.rows.length}`}</button>}
    </div>
  );
}
function PxGdGroup({ g }) {
  const [all, setAll] = React.useState(false);
  const shown = all ? g.rows : g.rows.slice(0, PX_CAP);
  return (
    <section className="gd-grp">
      <h3 className="a-gh">{g.version ? `Version ${g.version}` : "From release notes"}{(g.rows.length > 0 || !g.report) && <small>{g.rows.length} {g.rows.length === 1 ? "change" : "changes"}</small>}</h3>
      {!g.version && <p className="gd-note">Named in a Supercell post, not in the game data package yet. Numbers are only what the post states.</p>}
      {g.rows.length > 0 && <ul className="gd-list">{shown.map((r, i) => <PxGdRow key={`${r.data_id}-${r.level}-${i}`} r={r} />)}</ul>}
      {g.rows.length > PX_CAP && <button type="button" className="pr-refresh gd-more" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${g.rows.length}`}</button>}
      <PxGdReport rep={g.report} />
    </section>
  );
}
function PxGameData({ g }) {
  if (!g) return null;
  if (g.failed) return <section className="gx-slab gd"><h3 className="a-gh">In the game data</h3><p className="gx-err">Could not load ({g.failed})</p></section>;
  const e = g.last_error;
  return (
    <section className="gx-slab gd">
      <h3 className="a-gh">In the game data<small>package {g.version}</small></h3>
      <dl className="gd-meta">
        <div><dt>Installed package</dt><dd>{g.version}</dd></div>
        <div><dt>Last successful check</dt><dd>{g.last_check_ok_at ? pxAgo(g.last_check_ok_at) : "never"}</dd></div>
        <div><dt>Last error</dt><dd className={e ? "gd-bad" : ""}>{e ? `${(e.kind === "rejected" ? `Version ${e.version} rejected: ` : "Fetch failed: ") + e.reason} (${pxAgo(e.at)})` : "none"}</dd></div>
      </dl>
      <p className="gd-note">The package can be newer than a release that is only partly covered; rows marked not yet confirmed come from release notes.</p>
      {g.changes.length === 0 ? <p className="gd-note">No game data changes recorded yet.</p> : g.changes.map((c) => <PxGdGroup key={c.version || "rn"} g={c} />)}
    </section>
  );
}

// blog grouped by month, each month one solid list
function PxBlogTab({ d }) {
  if (!d.blog.length) return <p className="pr-note">No posts yet. Press Refresh.</p>;
  const months = new Map();
  d.blog.forEach((b) => {
    const k = new Date(`${b.date}T12:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });
    if (!months.has(k)) months.set(k, []);
    months.get(k).push(b);
  });
  return (
    <>
      {[...months].map(([m, rows]) => (
        <section className="a-grp" key={m}>
          <h3 className="a-gh">{m}<small>{rows.length} {rows.length === 1 ? "post" : "posts"}</small></h3>
          <ul className="gx-slab a-list pr-blog">
            {rows.map((b) => (
              <li className="pr-brow" key={b.slug}>
                <PxLink href={b.url}>{b.title}</PxLink>
                <span className="pr-d">{pxDay(b.date)}</span>
                {b.kind ? <span className={`pr-kind pr-k-${b.kind}`}>{b.kind === "balance" ? "Balance" : "Update"}</span>
                  : <span className="pr-kind pr-k-none">{b.classify_state === "failed" ? "could not sort" : "not sorted"}</span>}
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className="pr-note">
        {d.blog.length < d.blog_total ? `Newest ${d.blog.length} of ${d.blog_total} posts` : `${d.blog_total} posts`}; {d.unsorted} not sorted yet{d.failed ? `, ${d.failed} could not be sorted` : ""}{d.backfill_done ? "" : ". Older posts still loading"}.
      </p>
    </>
  );
}

function PxLeakCard({ l }) {
  const [bad, setBad] = React.useState(false);
  const src = pxSafe(l.image_url);
  const credit = l.credit && l.credit.trim() !== (l.title || "").trim() ? l.credit : "";   // some posts carry their title as flair
  return (
    <article className="gx-slab pr-leak">
      {src && !bad && <img className="pr-limg" loading="lazy" referrerPolicy="no-referrer" src={src} alt="" onError={() => setBad(true)} />}
      <div className="pr-lb">
        <h3><PxLink href={l.url}>{l.title}</PxLink></h3>
        <p className="pr-meta">
          {credit ? <span className="pr-credit">{credit}</span> : <span className="pr-credit pr-none">no credit</span>}
          <span>{l.score} pts</span><span>{l.comments} comments</span><span>{pxAgo(l.posted_at)}</span>
        </p>
      </div>
    </article>
  );
}

const PX_TABS = [["patch", "Patch"], ["blog", "Blog"], ["leaks", "Leaks"]];
const pxHashTab = () => { const t = location.hash.slice(1).split("/")[0]; return PX_TABS.some(([k]) => k === t) ? t : "patch"; };

// the floating glass bar: page tabs, the patch stepper (Patch tab only), refresh state and the one tinted action
function PxBar({ d, tab, setTab, p, setCur, busy, refresh, msg }) {
  const counts = { patch: d.posts.length, blog: d.blog_total, leaks: d.leaks.length };
  const f = d.fetch[tab === "patch" ? "classify" : tab];
  const i = p ? d.posts.indexOf(p) : -1;
  const older = d.posts[i + 1], newer = i > 0 ? d.posts[i - 1] : null;
  return (
    <div className="a-bar pr-glass">
      <div className="hub-tabs hub-tabs--segmented a-seg" role="tablist">
        {PX_TABS.map(([k, l]) => (
          <button type="button" role="tab" className="hub-tab" key={k} aria-selected={k === tab} onClick={() => { location.hash = k; setTab(k); }}>{l}<small>{counts[k]}</small></button>
        ))}
      </div>
      {tab === "patch" && p && (
        <div className="hub-stepper a-step">
          <button type="button" className="hub-stepper-btn" disabled={!older} aria-label="Older patch" onClick={() => setCur(older.slug)}>{"‹"}</button>
          <select aria-label="Patch" value={p.slug} onChange={(ev) => setCur(ev.target.value)}>
            {d.posts.map((x) => <option key={x.slug} value={x.slug}>{`${x.title} · ${pxDay(x.date, true)}`}</option>)}
          </select>
          <button type="button" className="hub-stepper-btn" disabled={!newer} aria-label="Newer patch" onClick={() => setCur(newer.slug)}>{"›"}</button>
        </div>
      )}
      <span className="a-upd" role="status">
        {msg || <>Updated {f && f.age_secs != null ? wpAge(f.age_secs) : "never"}{f?.last_error && <span className="pr-err" title={f.last_error}> {"·"} fetch failed</span>}</>}
      </span>
      <button type="button" className="pr-refresh pr-tint" disabled={busy} onClick={refresh}>{busy ? "Refreshing…" : "Refresh"}</button>
    </div>
  );
}

// a kept copy's "Updated" ages move on by the copy's own age
const pxAged = (j, at) => ({ ...j, fetch: Object.fromEntries(Object.entries(j.fetch || {}).map(([k, f]) => [k, f?.age_secs == null ? f : { ...f, age_secs: f.age_secs + (Date.now() - at) / 1000 }])) });

function PatchApp() {
  const { d, err, load } = useKept(() => "/clash/api/patch", pxAged);
  const [tab, setTab] = React.useState(pxHashTab());
  const [cur, setCur] = React.useState("");
  const gameData = useKept(() => "/clash/api/gamedata"), loadGd = gameData.load;
  const gd = gameData.d || (gameData.err ? { failed: gameData.err } : null);
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState("");
  React.useEffect(() => {
    const on = () => setTab(pxHashTab());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const refresh = () => {
    setBusy(true); setMsg("Refreshing, this can take a minute");
    api("POST", "/clash/api/patch/refresh")
      .then((j) => {  // each step reports its own error inside a 200; the game-data check says status and reason
        const why = (v) => v?.error || (["error", "rejected"].includes(v?.status) && v.reason);
        const errs = Object.entries(j).filter(([, v]) => why(v)).map(([k, v]) => `${k}: ${why(v)}`);
        setMsg(errs.length ? `Refresh finished with errors (${errs.join("; ")})` : "");
        return Promise.all([load(), loadGd()]);
      })
      .catch((e) => setMsg(`Refresh failed: ${String(e.message || e)}`))
      .finally(() => setBusy(false));
  };
  const jump = (id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ block: "start", behavior: "smooth" });
    el.classList.add("pr-hit");
    setTimeout(() => el.classList.remove("pr-hit"), 1200);
  };
  const p = d?.posts.length ? (d.posts.find((x) => x.slug === cur) || d.posts[0]) : null;
  return (
    <div className="hub-shell gaming-shell" data-screen-label="clash patch">
      <Topbar crumb="clash patch" />
      <main className="gaming-body">
        <ClashTabs on="patch" />
        <div className="gx g-clash px">
          <header className="gx-page"><div><h1>Patch</h1><p>Balance changes, every Supercell post, and what is leaking</p></div></header>
          {err && <p className="gx-err">Could not load ({err})</p>}
          {d && (
            <>
              <PxBar d={d} tab={tab} setTab={setTab} p={p} setCur={setCur} busy={busy} refresh={refresh} msg={msg} />
              <div className="a-body" role="tabpanel">
                {tab === "patch" && (p ? <PxArticle key={p.slug} p={p} jump={jump} /> : <p className="pr-note">No sorted posts yet. Press Refresh.</p>)}
                {tab === "patch" && <PxGameData g={gd} />}
                {tab === "patch" && (d.unsorted > 0 || d.failed > 0 || !d.backfill_done) && (
                  <p className="pr-note">
                    {[d.unsorted > 0 && `${d.unsorted} unsorted`, d.failed > 0 && `${d.failed} failed`, !d.backfill_done && "loading older"].filter(Boolean).join(" · ")}
                  </p>
                )}
                {tab === "blog" && <PxBlogTab d={d} />}
                {tab === "leaks" && (d.leaks.length ? <div className="a-leaks">{d.leaks.map((l) => <PxLeakCard key={l.id} l={l} />)}</div> : <p className="pr-note">No leaks yet. Press Refresh.</p>)}
              </div>
            </>
          )}
        </div>
      </main>
      <StatusStrip />
    </div>
  );
}
ReactDOM.createRoot(document.getElementById("root")).render(<PatchApp />);
