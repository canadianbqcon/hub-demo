/* wp-common.jsx - loaded first on every Clash page: api() and the ?tag= value; then the pieces
   the profile and war pages share: account picker, Refresh button with the data's age, key and IP banner. */

/* One chosen village for every Clash page. A ?tag= link picks it (and is remembered); otherwise the last one picked.
   Picking rewrites the address bar too: the URL kept the village a link had opened, so a reload went back to it
   after he switched (2026-11-16, reloads landing on japanesebqcon). */
function storedTag() { try { return localStorage.getItem("clash-tag") || ""; } catch { return ""; } }
function pickTag(t) {
  if (!t) return;
  try { localStorage.setItem("clash-tag", t); } catch {}
  const u = new URL(location.href);
  u.searchParams.set("tag", t);
  history.replaceState(history.state, "", u);
}
const tagQ = new URLSearchParams(location.search).get("tag") || "";
if (tagQ) pickTag(tagQ);
const tag0 = tagQ || storedTag();

/* JSON in and out (FormData goes as is); a non-2xx answer rejects with the server's error text. */
function api(method, url, body) {
  const form = body instanceof FormData;
  return fetch(url, { method, headers: body && !form ? { "Content-Type": "application/json" } : undefined,
    body: form ? body : body ? JSON.stringify(body) : undefined })
    .then((r) => r.json().catch(() => ({})).then((j) => (r.ok ? j : Promise.reject(new Error(j.error || j.reason || `HTTP ${r.status}`)))));
}

function wpAge(secs) {
  if (secs == null) return "never";
  if (secs < 90) return "just now";
  if (secs < 5400) return `${Math.round(secs / 60)} min ago`;
  if (secs < 129600) return `${Math.round(secs / 3600)} h ago`;
  return `${Math.round(secs / 86400)} d ago`;
}

function WpBanner({ b }) {
  if (!b) return null;
  if (b.kind === "no_key") return (
    <div className="wp-banner" role="alert"><b>Add an API key.</b> Create a key at developer.clashofclans.com, then add the line
      {" "}<code>COC_API_KEY=your-key</code> to <code>~/.config/vault-api/.env</code> and press Refresh.</div>);
  if (b.kind === "invalid_ip") return (
    <div className="wp-banner" role="alert"><b>The key rejects this PC's address{b.ip ? ` (${b.ip})` : ""}.</b> Open the key at
      {" "}developer.clashofclans.com and add {b.ip ? <code>{b.ip}</code> : "the PC's current public IP"} to its allowed IP addresses, then press Refresh.</div>);
  return <div className="wp-banner" role="alert"><b>The API refused the key.</b> Check that the key is current and not revoked, then press Refresh.</div>;
}

const wpTh = (n) => `/clash/static/icons/i-town-hall${n >= 1 && n <= 18 ? `-${n}` : ""}.png`;

// Account switcher: one card per village with its Town Hall, the same look as the village page's cards (mark 2026-11-14-020826 #1).
function WpBar({ d, setTag, onRefresh, busy }) {
  const on = d.account ? d.account.tag : "";
  return (
    <div className="wp-bar">
      {d.accounts.length > 1 && (
        <div className="wp-accts" role="tablist" aria-label="Account">
          {d.accounts.map((a) => (
            <button type="button" key={a.tag} role="tab" aria-selected={a.tag === on} className={a.tag === on ? "sel" : ""} onClick={() => setTag(a.tag)}>
              <img src={wpTh(a.th_level)} alt="" />
              <span className="n">{a.name || a.tag}</span>
              <span className="th">Town Hall {a.th_level}</span>
            </button>
          ))}
        </div>)}
      <div className="wp-sync">
        {onRefresh && <button type="button" className="wp-btn" disabled={busy || !d.account} onClick={onRefresh}>{busy ? "Refreshing" : "Refresh"}</button>}
        <span className="wp-age">Data from {d.ok_at ? wpAge(d.age_secs) : "never"}</span>
      </div>
    </div>
  );
}

/* Loads url (with ?tag=), exposes refresh(); the refresh answer's banner (it carries the live IP) wins over the stored one. */
// biome-ignore lint/correctness/noUnusedVariables: shared global; compare/ores/meta/war/guide/zapquake/profile.jsx call it
function useWp(url) {
  const [tag, setTagRaw] = React.useState(tag0);
  const setTag = (t) => { pickTag(t); setTagRaw(t); };
  const [d, setD] = React.useState(null);
  const [err, setErr] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [live, setLive] = React.useState(null);
  const seq = React.useRef(0);  // only the newest request may set state: fast tab clicks can answer out of order
  const load = React.useCallback(() => {
    const n = ++seq.current;
    return api("GET", `${url + (url.includes("?") ? "&" : "?")}tag=${encodeURIComponent(tag)}`)
      .then((j) => { if (n === seq.current) { setD(j); setErr(""); } })
      .catch((e) => { if (n === seq.current) setErr(String(e.message || e)); });
  }, [url, tag]);
  React.useEffect(() => { load(); }, [load]);
  const refresh = () => {
    if (!d?.account) return;
    setBusy(true);
    fetch(`/clash/api/refresh?tag=${encodeURIComponent(d.account.tag)}`, { method: "POST" })
      .then((r) => r.json()).then((j) => { setLive(j.banner || null); return load(); })
      .catch((e) => setErr(String(e.message || e))).finally(() => setBusy(false));
  };
  return { d, err, tag, setTag, busy, refresh, load, banner: live || (d?.banner) };
}

// The village's tabs: every Clash page is one tab of the Village (mark 2026-11-13-032000 #1).
const CX_TABS = [["village", "Village", "/clash/"], ["profile", "Profile", "/clash/profile"], ["war", "War", "/clash/war"],
  ["ores", "Ores", "/clash/ores"], ["zapquake", "ZapQuake", "/clash/zapquake"], ["compare", "Compare", "/clash/compare"],
  ["guide", "Guide", "/clash/guide"], ["meta", "Meta", "/clash/meta"], ["layouts", "Layouts", "/clash/layouts"], ["patch", "Patch", "/clash/patch"]];
function ClashTabs({ on }) {
  const t = storedTag(), q = t ? `?tag=${encodeURIComponent(t)}` : "";
  return (
    <nav className="hub-tabs cxn g-clash" aria-label="Village tabs">
      {CX_TABS.map(([id, label, url]) => (
        <a key={id} href={url + (id === "patch" ? "" : q)} className={`hub-tab${id === on ? " active" : ""}`} aria-current={id === on ? "page" : undefined}>{label}</a>
      ))}
    </nav>
  );
}

// hero: optional (d) => header; a page about one account (profile) puts the account itself where the title would be.
// biome-ignore lint/correctness/noUnusedVariables: shared global; the sibling clash pages render <WpPage>
function WpPage({ crumb, title, sub, w, hero, noBar, children }) {
  const top = hero && w.d && hero(w.d);
  return (
    <div className="hub-shell gaming-shell" data-screen-label={crumb}>
      <Topbar crumb={crumb} />
      <main className="gaming-body">
        <ClashTabs on={crumb.replace("clash ", "")} />
        <div className="gx g-clash">
          {!top && <header className="gx-page"><div><h1>{title}</h1><p>{sub}</p></div></header>}
          {w.err && <p className="gx-err">Could not load ({w.err})</p>}
          {w.d && !noBar && <WpBar d={w.d} tag={w.tag} setTag={w.setTag} onRefresh={w.refresh} busy={w.busy} />}
          {top}
          {w.d && <WpBanner b={w.banner} />}
          {w.d && children}
        </div>
      </main>
      <StatusStrip />
    </div>
  );
}
