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
  // a write tells hubRead, so no read undoes it; the two previews (POSTs that write nothing) do not
  const save = method !== "GET" && !body?.preview && !url.endsWith("/queue/plan");
  if (save) hubRead.saving(true);
  return fetch(url, { method, headers: body && !form ? { "Content-Type": "application/json" } : undefined,
    body: form ? body : body ? JSON.stringify(body) : undefined })
    .then((r) => r.json().catch(() => ({})).then((j) => (r.ok ? j : Promise.reject(new Error(j.error || j.reason || `HTTP ${r.status}`)))))
    .finally(() => save && hubRead.saving(false));  // runs before the caller's reload, which would otherwise wait on it
}

/* A kept copy brought up to now: the server's clock and the data's age moved on by the copy's own age.
   _kept marks it, so nothing writes back on its own from an old copy. */
function wpAged(j, at) {
  if (!j || Array.isArray(j)) return j;
  const s = (Date.now() - at) / 1000;
  return { ...j, _kept: true, ...(j.now && { now: new Date(Date.parse(j.now) + s * 1000).toISOString() }), ...(j.age_secs != null && { age_secs: j.age_secs + s }) };
}

// a row added here is called "new-..." until the Hub has numbered it; real() finds it by either name
const made = {};
const real = (id) => made[id] ?? id;

/* One read that opens from the copy this browser kept: the copy draws first, the live answer replaces it, and
   coming back to the page reads again. load() reads again quietly and ends when that answer is drawn; a read under
   way is shared, since hubRead asks again by itself when a save lands meanwhile. address() is asked at call time,
   so a reload from an old render asks for what is picked now. err: nothing to draw; failed: not live.
   save() is hubSave with change(d) => d in place of apply and undo: what is on screen is the last answer (base) with
   the presses it does not hold yet (mine) made on it in order, so taking one back leaves the others. A live answer
   holds them all: hubRead gives none while a save is on its way. */
function useKept(address, age = wpAged) {
  const at = React.useRef(address); at.current = address;
  const url = address();
  const put = (base, mine) => ({ base, mine, d: mine.reduce((v, m) => (v && v.account?.tag === m.tag ? m.change(v) : v), base) });
  const [s, set] = React.useState(() => { const c = hubRead.last(url); return put(c && age(c.data, c.at), []); });
  const d = s.d;
  const setD = (fn) => set((o) => put(typeof fn === "function" ? fn(o.base) : fn, o.mine));
  const [err, setErr] = React.useState("");
  const [failed, setFailed] = React.useState(false);
  const seq = React.useRef(0);    // only the newest request may set state: fast tab clicks can answer out of order
  const live = React.useRef("");  // the address whose live answer is on screen; its copy never replaces it
  const read = React.useRef(null);  // the read under way: { u, p, stop }
  const load = React.useCallback(() => {
    const u = at.current();
    if (read.current?.u === u) return read.current.p;
    read.current?.stop();
    const n = ++seq.current, me = { u };
    read.current = me;
    me.p = new Promise((ok) => {
      const end = () => { if (read.current === me) read.current = null; ok(); };
      const off = hubRead(u, (j, o) => {
        if (n !== seq.current) return end();
        if (!o.kept) { live.current = u; set(put(j, [])); setErr(""); setFailed(false); return end(); }
        if (o.failed) { setFailed(true); if (!j && live.current !== u) setErr(o.error); }
        if (j && live.current !== u) { live.current = ""; set((x) => put(age(j, o.at), x.mine)); setErr(""); }
        if (o.failed) end();
      });
      me.stop = () => { off(); end(); };
    });
    return me.p;
  }, []);
  const save = ({ change, apply, undo, done, ...o }) => {
    const m = { change, tag: d?.account?.tag };
    const mine = (fn) => set((x) => put(x.base, fn(x.mine)));
    return hubSave({ method: "POST", ...o,
      apply: () => { mine((l) => [...l, m]); apply?.(); },
      undo: () => { mine((l) => l.filter((x) => x !== m)); undo?.(); },
      done: (r) => { if (o.makes && r?.id != null) made[o.makes] = r.id; mine((l) => [...l]); done?.(r); load(); },
    }).then((r) => { if (!r.ok) load(); return r; });
  };
  React.useEffect(() => {
    load();
    const off = hubRead.back(load);
    globalThis.addEventListener?.("hub-reread", load);
    return () => { off(); globalThis.removeEventListener?.("hub-reread", load); read.current?.stop(); };
  }, [load, url]);
  const drop = () => { seq.current++; read.current?.stop(); };  // an answer still on its way is for something no longer picked
  return { d, setD, err, setErr, failed, load, save, drop };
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

// one picture per Town Hall level, icons/i-town-hall-N.png; raise 19 when the next hall's art is added
const wpTh = (n) => `/clash/static/icons/i-town-hall${n >= 1 && n <= 19 ? `-${n}` : ""}.png`;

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
// biome-ignore lint/correctness/noUnusedVariables: shared global; clash/compare/ores/meta/war/guide/zapquake/profile.jsx call it
function useWp(url) {
  const [tag, setTagRaw] = React.useState(tag0);
  // the chosen village lives in a ref too, so a reload called from an old render (a save that resolves after a
  // switch) asks for the village on screen now, and a switch drops the answers still on their way
  const cur = React.useRef(tag0);
  const { d, setD, err, setErr, load, save, drop } = useKept(() => `${url + (url.includes("?") ? "&" : "?")}tag=${encodeURIComponent(cur.current)}`);
  const setTag = (t) => { if (t !== cur.current) drop(); cur.current = t; pickTag(t); setTagRaw(t); };
  const [busy, setBusy] = React.useState(false);
  const [live, setLive] = React.useState(null);
  const refresh = () => {
    if (!d?.account) return;
    setBusy(true);
    api("POST", `/clash/api/refresh?tag=${encodeURIComponent(d.account.tag)}`)
      .then((j) => {
        setLive(j.banner || null);
        // the game's API down or busy comes back as errors on a 200; "not_in_war" is an answer, and a banner says its own
        const bad = !j.banner && Object.values(j.errors || {}).find((x) => x !== "not_in_war");
        return load().then(() => bad && setErr(`the game's API: ${bad}`));
      })
      .catch((e) => setErr(String(e.message || e))).finally(() => setBusy(false));
  };
  return { d, setD, err, tag, setTag, busy, refresh, load, save, banner: live || (d?.banner) };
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
