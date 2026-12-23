/* recipes.jsx: index (browse/search/select) and detail (cook mode) of /recipes/.

   The gaming liquid shell, same build as /clash/ and /armory/: Topbar + StatusStrip
   from topbar.jsx / chrome.jsx, a .gb band on top, content on .gx-slab slabs, tinted
   blue by .g-rx in recipes.css. One body, two views chosen by data-view on
   #recipes-root, exactly as the plain page did. */
window.RecipesUI = window.RecipesUI || {};

(() => {
const { useState, useEffect, useRef } = React;

function post(url, body) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  }).then((r) => r.json());
}
function store(key, val) {
  try {
    if (val === undefined) return JSON.parse(localStorage.getItem(key) || "null");
    localStorage.setItem(key, JSON.stringify(val));
  } catch { /* private window, blocked storage: the page still works */ }
  return null;
}

/* Times arrive as Paprika typed them ("10", "6 mins", "about 45 minutes", "1 hour"):
   one unit, "45 min" / "1 h 30 min". A bare number has no unit, so it is dropped. */
function fmtTime(t) {
  if (!t) return "";
  const s = String(t).toLowerCase();
  if (/[\/\u00bc-\u00be\u2150-\u215e]/.test(s)) return String(t);  // "1 1/2 hrs": already how a cook says it
  const h = /(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/.exec(s);
  const m = /(\d+)\s*(?:m|min|mins|minute|minutes)\b/.exec(s);
  const out = [];
  if (h) out.push(`${h[1]} h`);
  if (m) out.push(`${m[1]} min`);
  return out.join(" ");
}

/* The note's Notes block is markdown with Paprika's import footer on the end. The footer
   becomes one meta line, a rule is dropped, and **bold** / *italic* render as themselves. */
function splitNotes(raw) {
  let meta = "";
  const body = String(raw || "").split("\n").filter((ln) => {
    const t = ln.trim();
    if (/^-{3,}$/.test(t)) return false;
    if (/^\*?\s*Imported from Paprika/i.test(t)) {
      const d = /Created in Paprika (\d{4}-\d{2}-\d{2})/i.exec(t);
      meta = d ? `Paprika \u00b7 ${d[1]}` : "Paprika";
      return false;
    }
    return true;
  }).join("\n").trim();
  return { body, meta };
}
function inline(text) {
  return text.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/).map((p, i) =>
    p.startsWith("**") && p.endsWith("**") && p.length > 4 ? <strong key={i}>{p.slice(2, -2)}</strong>
    : p.startsWith("*") && p.endsWith("*") && p.length > 2 ? <em key={i}>{p.slice(1, -1)}</em> : p);
}

/* Card head: the photo tile, or an empty tile when there is no photo. The title
   belongs in the body on BOTH branches; putting it in the thumb slot made
   photoless cards a second, louder card design. */
function CardHead({ r }) {
  return (
    <React.Fragment>
      {r.photo ? <img className="rx-thumb" src={r.photo} alt="" loading="lazy" /> : null}
    </React.Fragment>
  );
}

/* ── index ─────────────────────────────────────────────────────────── */

function Card({ r, picked, onPick }) {
  const meta = [];
  /* At-a-glance rule: show the scale behind the value, never a bare label. */
  if (r.servings) meta.push(<span key="s">{r.servings + (r.servings === 1 ? " serving" : " servings")}</span>);
  else if (r.servings_raw) meta.push(<span key="s">{r.servings_raw}</span>);
  const tm = fmtTime(r.total_time || r.cook_time);
  if (tm) meta.push(<span key="t">{tm}</span>);
  if (r.difficulty) meta.push(<span key="d">{r.difficulty}</span>);
  return (
    <a className="rx-card" href={`/recipes/${r.slug}`} {...(r.photo ? {} : { "data-bare": "true" })} {...(picked ? { "data-selected": "true" } : {})}>
      <CardHead r={r} />
      <div className="rx-card-body">
        <div className="rx-card-title">{r.dish || r.title}</div>
        <div className="rx-card-meta">{meta}</div>
      </div>
      <button type="button" className="rx-pick" aria-pressed={picked ? "true" : "false"}
              aria-label={`select ${r.dish || r.title} for the grocery list`}
              onClick={(ev) => { ev.preventDefault(); ev.stopPropagation(); onPick(r.slug); }}>
        {picked ? "✓" : "+"}
      </button>
    </a>
  );
}

/* fridge matching: ad-hoc, nothing stored. A pantry you maintain by hand goes
   stale and then lies to you. */
function Pantry({ hidden }) {
  const ta = useRef(null);
  const [hits, setHits] = useState([]);
  const [empty, setEmpty] = useState(false);
  const match = () => {
    setHits([]); setEmpty(false);
    post("/recipes/api/pantry", { have: ta.current.value }).then((res) => {
      const h = (res.matches || []).filter((m) => m.coverage > 0);
      if (!h.length) { setEmpty(true); return; }
      setHits(h.slice(0, 24));
    });
  };
  return (
    <div className="rx-pantry" hidden={hidden}>
      <textarea ref={ta} placeholder={"what's in the fridge \u2014 one per line, or comma separated"}></textarea>
      <div className="rx-bar"><button type="button" className="hub-btn hub-btn--accent rx-btn" onClick={match}>match</button></div>
      <div className="rx-grid">
        {empty ? <div className="rx-empty">No recipe uses any of those.</div> : null}
        {hits.map((m) => (
          <a className="rx-card" key={m.slug} href={`/recipes/${m.slug}`}>
            <CardHead r={m} />
            <div className="rx-card-body">
              <div className="rx-card-title">{m.dish || m.title}</div>
              <div className="rx-card-meta">
                <span className="rx-cov">{`${Math.round(m.coverage * 100)}% of ingredients`}</span>
                <span>{`${m.missing.length} missing`}</span>
              </div>
            </div>
          </a>
        ))}
      </div>
    </div>
  );
}

function Tray({ slugs, onClear, onRestore }) {
  const add = () => window.hubSave({
    item: "grocery",
    label: `Add ${slugs.length} Recipe${slugs.length === 1 ? "" : "s"} to Groceries`,
    url: "/recipes/api/grocery/add",
    method: "POST",
    body: { recipes: slugs.map((s) => ({ slug: s })) },
    apply: onClear,
    undo: () => onRestore(slugs)
  });
  return (
    <div className="rx-tray" hidden={slugs.length === 0}>
      {slugs.length ? (
        <React.Fragment>
          <span><strong>{String(slugs.length)}</strong>{slugs.length === 1 ? " recipe selected" : " recipes selected"}</span>
          <button type="button" className="hub-btn hub-btn--accent rx-btn" onClick={add}>add to grocery list</button>
          <button type="button" className="hub-btn rx-btn" onClick={onClear}>clear</button>
        </React.Fragment>
      ) : null}
    </div>
  );
}

function Index() {
  const [data, setData] = useState(() => window.hubRead.last("/recipes/api/index")?.data || null);
  const all = data?.recipes || [], cats = data?.categories || [], loaded = !!data;
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [picked, setPicked] = useState({});
  const [pantryOpen, setPantryOpen] = useState(false);
  const timer = useRef(null);

  useEffect(() => {
    let stop;
    const read = () => {
      stop?.();
      stop = window.hubRead("/recipes/api/index", (got, { kept, failed: bad }) => {
        setData((old) => (got && !(kept && old) ? got : old));
        if (!kept) setFailed(bad && !got);
      });
    };
    read();
    const off = window.hubRead.back(read);
    return () => { stop?.(); off(); };
  }, []);

  const needle = q.trim().toLowerCase();
  const list = all.filter((r) => {
    if (cat && r.categories.indexOf(cat) < 0) return false;
    return !needle || r.haystack.indexOf(needle) >= 0;
  });
  const slugs = Object.keys(picked);
  const togglePick = (slug) => setPicked((p) => {
    const n = Object.assign({}, p);
    if (n[slug]) delete n[slug]; else n[slug] = true;
    return n;
  });

  const photos = all.filter((r) => r.photo).length;
  return (
    <React.Fragment>
      <section className="gb g-rx rx-band">
        <div className="gb-id"><h2>Recipes</h2><p>Paprika · 5★</p></div>
        {/* counts as a quiet readout (Workbench set recipes-counts-band); the only
            sub line left is "N showing" while a search or category is on */}
        <dl className="rx-rd">
          <div><dt>Recipes</dt><dd>{loaded ? String(all.length) : "\u2026"}</dd>{loaded && (q || cat) ? <dd className="rx-rd-sub">{list.length} showing</dd> : null}</div>
          <div><dt>Categories</dt><dd>{loaded ? String(cats.length) : "\u2026"}</dd></div>
          <div><dt>With a photo</dt><dd>{loaded ? String(photos) : "\u2026"}</dd></div>
        </dl>
      </section>
      <section className="gx-slab g-rx rx-tools">
      <div className="rx-bar">
        <input className="rx-search" type="search" placeholder="search recipes"
               aria-label="search recipes"
               onInput={(e) => {
                 const v = e.target.value;
                 clearTimeout(timer.current);
                 timer.current = setTimeout(() => setQ(v), 90);
               }} />
        <span className="rx-count" hidden={pantryOpen}>{loaded ? `${list.length} of ${all.length}` : ""}</span>
        <button type="button" className="hub-btn rx-btn" onClick={() => setPantryOpen(!pantryOpen)}>
          {pantryOpen ? "back to browsing" : "what can I make?"}
        </button>
      </div>
      <div className="rx-chips" hidden={pantryOpen}>
        {/* the 8 most-used as chips, the rest in one dropdown: 21 chips was a flood
            (CLAUDE-blueprints.md "No chip floods, ever"); the API sends them by count */}
        {cats.slice(0, 8).map((c) => (
          <button type="button" className={`hub-btn rx-chip${cat === c.name ? " hub-btn--accent" : ""}`} key={c.name} aria-pressed={cat === c.name ? "true" : "false"}
                  onClick={() => setCat(cat === c.name ? "" : c.name)}>
            {c.name}<span className="n">{c.count}</span>
          </button>
        ))}
        {cats.length > 8 ? (() => {
          const rest = cats.slice(8), on = rest.some((c) => c.name === cat);
          return (
            <select className={`hub-btn rx-more${on ? " hub-btn--accent" : ""}`} aria-label="more categories"
                    value={on ? cat : ""} onChange={(e) => setCat(e.target.value)}>
              <option value="">{`${rest.length} more\u2026`}</option>
              {rest.map((c) => <option key={c.name} value={c.name}>{`${c.name} (${c.count})`}</option>)}
            </select>
          );
        })() : null}
      </div>
      </section>
      <Pantry hidden={!pantryOpen} />
      <div className="rx-grid" hidden={pantryOpen}>
        {!loaded ? null : !list.length
          ? <div className="rx-empty">{`Nothing matches that. ${all.length} recipes are loaded.`}</div>
          : list.map((r) => <Card key={r.slug} r={r} picked={!!picked[r.slug]} onPick={togglePick} />)}
      </div>
      <Tray slugs={slugs} onClear={() => setPicked({})}
            onRestore={(back) => setPicked((p) => ({ ...p, ...Object.fromEntries(back.map((s) => [s, true])) }))} />
      {failed && !loaded ? <div className="rx-empty">Could not load the recipe index.</div> : null}
    </React.Fragment>
  );
}

/* ── detail / cook mode ────────────────────────────────────────────── */

/* A checkbox row whose state persists in localStorage; clicking anywhere on the
   row toggles it. Remounted on every draw (key), so it re-reads storage. */
function Check({ k, children }) {
  const [done, setDone] = useState(() => !!store(k));
  const cb = useRef(null);
  const set = (v) => { setDone(v); store(k, v); };
  return (
    <li className="rx-item" data-done={done ? "true" : "false"}
        onClick={(ev) => { if (ev.target !== cb.current) set(!done); }}>
      <input type="checkbox" ref={cb} checked={done} onChange={(e) => set(e.target.checked)} />
      {children}
    </li>
  );
}

/* Native "change" (commit on blur or Enter), not React's per-keystroke onChange:
   the plain page only reloaded the scaled recipe on commit. */
function ServingsInput({ value, onCommit }) {
  const ref = useRef(null);
  useEffect(() => {
    const n = ref.current;
    const h = () => onCommit(n.value);
    n.addEventListener("change", h);
    return () => n.removeEventListener("change", h);
  });
  return <input type="number" min="1" max="100" defaultValue={value} aria-label="target servings" id="rx-servings" ref={ref} />;
}

function Body({ r, load, err }) {
  const sub = [];
  if (r.servings_raw) sub.push(["Serves", r.servings_raw]);
  const tf = (t) => fmtTime(t) || t;
  if (r.prep_time) sub.push(["Prep", tf(r.prep_time)]);
  if (r.cook_time) sub.push(["Cook", tf(r.cook_time)]);
  if (r.total_time) sub.push(["Total", tf(r.total_time)]);
  if (r.difficulty) sub.push(["Difficulty", r.difficulty]);

  const notes = splitNotes(r.notes);
  const lines = r.scaled_ingredients || [];
  const flagged = lines.filter((l) => l.flagged).length;
  const steps = (r.directions || "").split(/\n{2,}/).map((para, i) => [i, para.replace(/^\s*\d+[.)]\s*/, "").trim()])
    .filter(([, text]) => text);

  return (
    <React.Fragment>
      <section className={`gb g-rx rx-band rx-dband${r.photo ? "" : " no-photo"}`}>
        {r.photo ? <img className="rx-hero" src={r.photo} alt="" /> : null}
        <div className="gb-id">
          <h1 className="rx-title">{r.dish || r.title}</h1>
          {/* The note's own title, kept alive under the dish name: it carries the source,
              the original-language name and whatever else the capture came with. */}
          {r.title && r.title.trim().toLowerCase() !== (r.dish || r.title).trim().toLowerCase() ? <div className="rx-origtitle">{r.title}</div> : null}
          {sub.length ? (
            <div className="gb-n rx-sub">{sub.map(([k, v]) => <div key={k}><p>{k}</p><b>{v}</b></div>)}</div>
          ) : null}
        </div>
      </section>

      {/* Scaler. A note with a parseable base gets a servings target; the ones
          without one get a plain multiplier, which needs no base at all. */}
      <div className="gx-slab g-rx rx-scaler">
        {r.servings ? (
          <React.Fragment>
            <label htmlFor="rx-servings">Servings</label>
            <ServingsInput value={String(Math.round(r.servings * parseFloat(r.factor || 1)))}
                           onCommit={(v) => load(`?servings=${encodeURIComponent(v)}`)} />
            <label htmlFor="rx-servings">{`of ${r.servings}`}</label>
          </React.Fragment>
        ) : (
          <React.Fragment>
            {/* biome-ignore lint/a11y/noLabelWithoutControl: heading for a group of buttons, there is no single control to bind */}
            <label>Scale ×</label>
            {[0.5, 1, 1.5, 2, 3].map((f) => (
              <button type="button" className={`hub-btn rx-btn${parseFloat(r.factor) === f ? " hub-btn--accent" : ""}`} key={f} onClick={() => load(`?factor=${f}`)}>{`×${f}`}</button>
            ))}
            <div className="rx-note">
              {r.servings_raw ? `Yield: ${r.servings_raw}` : "No serving count"}
            </div>
          </React.Fragment>
        )}
        {err ? <div className="rx-note" role="alert">{err}</div> : null}
      </div>

      <div className="rx-cols">
        <section className="gx-slab g-rx">
          <h2 className="rx-h">Ingredients</h2>
          {lines.length ? (
            <ul className="rx-list">
              {lines.map((line, i) => (
                <Check key={i} k={`recipes.check.${r.slug}.i${i}`}>
                  <span>{line.text}</span>
                  {line.flagged ? <sup className="rx-flag"
                    title="A second quantity on this line was not scaled">unscaled</sup> : null}
                </Check>
              ))}
            </ul>
          ) : <div className="rx-empty">No ingredient list</div>}
          {flagged ? (
            <div className="rx-note">{`${flagged} unscaled`}</div>
          ) : null}
        </section>
        <section className="gx-slab g-rx">
          <h2 className="rx-h">Directions</h2>
          <ol className="rx-list rx-steps">
            {steps.map(([i, text]) => (
              <Check key={i} k={`recipes.step.${r.slug}.s${i}`}><span>{text}</span></Check>
            ))}
          </ol>
        </section>
      </div>

      {notes.body || notes.meta || r.source ? (
      <section className="gx-slab g-rx rx-tail">
      {notes.body ? (
        <div className="rx-notes">
          <h2 className="rx-h">Notes</h2>
          {notes.body.split(/\n{2,}/).map((para, i) => <p key={i}>{inline(para)}</p>)}
        </div>
      ) : null}
      {notes.meta ? <div className="rx-src">{notes.meta}</div> : null}
      {r.source ? (
        <div className="rx-src">
          Source: {r.source_url
            ? <a href={r.source_url} rel="noopener noreferrer" target="_blank">{r.source}</a>
            : r.source}
        </div>
      ) : null}
      </section>
      ) : null}
    </React.Fragment>
  );
}

function Detail({ slug }) {
  const base = `/recipes/api/recipe/${encodeURIComponent(slug)}`;
  const [state, setState] = useState(() => ({ r: window.hubRead.last(base)?.data || null, n: 0, err: "" }));
  const wake = useRef(null);
  const scale = useRef("");     // the scale on screen, "" for as written
  const reading = useRef(null);

  function holdScreen() {
    /* Wake Lock needs a secure context. Over plain http:// on the tailnet the API is
       simply absent, so this no-ops rather than throwing. */
    if (!navigator.wakeLock || document.visibilityState !== "visible") return;
    if (wake.current && !wake.current.released) return; // already held: one lock, not one per rescale
    navigator.wakeLock.request("screen").then((s) => { wake.current = s; }, () => {});
  }
  // fresh: he asked for a scale, so n goes up to put the servings box back to what is shown
  function load(query, fresh = true) {
    reading.current?.();
    let bump = fresh;
    reading.current = window.hubRead(base + (query || ""), (r, { kept, failed, error }) => {
      if (r) scale.current = query || "";
      const up = bump && (!!r || failed);
      if (up) bump = false;
      setState((p) => {
        const n = up ? p.n + 1 : p.n;
        if (r && !(kept && !fresh && p.r)) return { r, n, err: "" };
        // the recipe he is cooking from stays on screen
        if (!failed) return p;
        return { r: p.r, n, err: p.r ? (fresh ? "Could not rescale. Try again." : "") : String(error).includes("HTTP 404") ? "No recipe by that name." : "Could not load the recipe. Try again." };
      });
    });
  }

  useEffect(() => {
    const vis = () => { if (document.visibilityState === "visible") holdScreen(); };
    const hide = () => { if (wake.current) { wake.current.release(); wake.current = null; } };
    document.addEventListener("visibilitychange", vis);
    window.addEventListener("pagehide", hide);
    load("", false);
    const off = window.hubRead.back(() => load(scale.current, false));
    return () => {
      off(); reading.current?.();
      document.removeEventListener("visibilitychange", vis);
      window.removeEventListener("pagehide", hide);
    };
  }, []);

  useEffect(() => {
    if (!state.r) return;
    document.title = `HUB · ${state.r.dish || state.r.title}`;
    holdScreen();
  }, [state.r]);

  return (
    <div className="rx-detail">
      {state.r ? <Body key={state.n} r={state.r} load={load} err={state.err} /> : null}
      {state.err && !state.r ? <div className="rx-empty">{state.err}</div> : null}
    </div>
  );
}

class ErrorBoundary extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  render() {
    if (this.state.err) return <div className="hub-error">page failed to load: {String(this.state.err.message || this.state.err)}</div>;
    return this.props.children;
  }
}

function RecipesApp({ root }) {
  useEffect(() => { root.setAttribute("data-react-mounted", "recipes"); }, []);
  const detail = root.getAttribute("data-view") === "detail";
  return (
    <div className="hub-shell gaming-shell shell" data-screen-label="recipes">
      <Topbar crumb={detail ? <a href="/recipes/">recipes</a> : "recipes"} />
      <main className="gaming-body">
        <div className="gx g-rx rx">
          <ErrorBoundary>{detail ? <Detail slug={root.getAttribute("data-slug")} /> : <Index />}</ErrorBoundary>
        </div>
      </main>
      <StatusStrip />
    </div>
  );
}

window.RecipesUI.App = RecipesApp;
const root = document.getElementById("recipes-root");
if (root) ReactDOM.createRoot(root).render(<RecipesApp root={root} />);
})();
