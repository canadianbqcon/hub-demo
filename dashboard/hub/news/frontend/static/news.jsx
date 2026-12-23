/* news page body (React). Ported from news.js: same DOM, ids, classes and request bodies.
   Two mount points: the pane (#pane, the React root) and the tab rail (#newsCol, via a portal).
   The topbar extras, the nav drawer's toggle and scrim, the crumb and the footer status bar
   stay in the template and are touched by id, as the plain page did. */
window.NewsUI = window.NewsUI || {};
(() => {
  const { useState, useEffect, useRef } = React;

  const API = "/news/api";
  const CLUSTER_TABS = ["today", "economy", "politics", "world", "nyc", "tech", "opinion", "audience", "community"];
  const TOPIC_KINDS = ["keyword", "ticker", "repo", "pypi", "subreddit"];
  const TAB_PAGE = 150; // api.py _TAB_LIMIT: an older page shorter than this is the last one
  const $ = (id) => document.getElementById(id);

  // The API hands back a python isoformat() string, which already carries an
  // explicit offset for anything written by the poll; only a bare, offset-less
  // timestamp needs "Z" assumed.
  function ago(iso) {
    if (!iso) return "";
    let s = String(iso).replace(" ", "T");
    if (!/(Z|[+-]\d\d:?\d\d)$/.test(s)) s += "Z";
    const then = new Date(s);
    if (Number.isNaN(then.getTime())) return "";
    const mins = Math.max(0, Math.round((Date.now() - then.getTime()) / 60000));
    if (mins < 60) return `${mins}m`;
    if (mins < 1440) return `${Math.round(mins / 60)}h`;
    return `${Math.round(mins / 1440)}d`;
  }

  function setStatus(l, r) {
    if (l != null) $("statusMsg").textContent = l;
    if (r != null) $("statusMeta").textContent = r;
  }

  // fetch helper: never throws, never surfaces a raw error to the caller.
  // A non-2xx or a body that is not JSON both come back as null.
  const getJSON = (url) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);

  const EmptyRow = ({ text }) => <div className="hub-empty-state">{text}</div>;

  // ── lean tokens ────────────────────────────────────────────────────────────

  const LEAN_BUCKET = { left: "l", lean_left: "l", center: "c", lean_right: "r", right: "r", primary: "p" };
  const LEAN_LABEL = { left: "left", lean_left: "lean left", center: "center", lean_right: "lean right", right: "right", primary: "primary" };
  const leanLabel = (lean) => LEAN_LABEL[lean] || lean || "";
  const Lean = ({ lean }) => <span className="news-lean" style={{ color: `var(--lean-${LEAN_BUCKET[lean] || "c"})` }}>{leanLabel(lean)}</span>;

  // ── coverage card ──────────────────────────────────────────────────────────

  const BucketRow = ({ label, count }) => (
    <span className={`coverage-ct${count ? "" : " zero"}`}><b>{count}</b>{` ${label}`}</span>
  );

  function CoverageBar({ buckets }) {
    return (
      <window.HubCharts.ShareStrip className="news-lean-strip" parts={[["L", "left"], ["C", "center"], ["R", "right"]].map(([key, label]) => (
        { label: `${label} outlets`, value: buckets[key] || 0, tone: `lean-${key.toLowerCase()}` }))} />
    );
  }

  function Card({ c, selected, onSelect }) {
    const buckets = c.buckets || { L: 0, C: 0, R: 0 };
    const outlets = (buckets.L || 0) + (buckets.C || 0) + (buckets.R || 0);
    return (
      <div className={`hub-t3p-card news-card${selected ? " selected" : ""}`} data-id={c.id} role="button" tabIndex={0}
        id={`cluster-${c.id}`} onClick={() => onSelect(c.id)}
        onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); onSelect(c.id); } }}>
        <div className="news-card-title">{c.title}</div>
        <div className="news-card-meta">{`${c.section || ""} · ${ago(c.last_seen)} · ${outlets} outlet${outlets === 1 ? "" : "s"}`}</div>
        <CoverageBar buckets={buckets} />
        <div className="coverage-counts">
          <BucketRow label="left" count={buckets.L || 0} />
          <BucketRow label="center" count={buckets.C || 0} />
          <BucketRow label="right" count={buckets.R || 0} />
          {c.primary?.length ? <span className="coverage-prim">{`+ primary: ${c.primary.join(", ")}`}</span> : null}
        </div>
        {c.names?.length ? <p className="coverage-names">{c.names.join(", ")}</p> : null}
      </div>
    );
  }

  // ── context rail: members, Read, Move to ───────────────────────────────────

  function MemberBody({ item }) {
    const [phase, setPhase] = useState("idle"); // idle | loading | done
    const [paras, setParas] = useState(null);
    const read = () => {
      setPhase("loading");
      getJSON(`${API}/items/${item.item_id}/read`).then((res) => {
        if (res && res.status === "ok" && res.paragraphs?.length) { setParas(res.paragraphs); setPhase("done"); }
        else setPhase("idle");
      });
    };
    return (
      <div className="news-member-body">
        <a className="news-member-link" href={item.url} target="_blank" rel="noopener">{item.title}</a>
        {item.readable && phase !== "done"
          ? <button type="button" className="hub-btn news-read-btn" disabled={phase === "loading"} onClick={read}>{phase === "loading" ? "loading…" : "Read"}</button>
          : null}
        {paras ? <div className="news-reader">{paras.map((p, i) => <p key={i} className="news-reader-p">{p}</p>)}</div> : null}
      </div>
    );
  }

  // ponytail: the picker's candidates are whatever's already loaded for the
  // active tab, not a dedicated per-section query -- the visible card list IS
  // the plausible move target. Upgrade to a section-scoped fetch if a move
  // across tabs turns out to be common.
  // always shows "choose": the pick takes the row out of this story at the press
  function MoveControl({ item, clusterId, candidates, onMove }) {
    return (
      <div className="news-member-move">
        <span className="news-move-label">Move to</span>
        <select className="news-select" value="" onChange={(e) => { if (e.target.value) onMove(item, e.target.value); }}>
          <option value="">choose</option>
          {candidates.filter((c) => c.id !== clusterId).map((c) => <option key={c.id} value={String(c.id)}>{c.title}</option>)}
          <option value="new">New cluster</option>
        </select>
      </div>
    );
  }

  function Member({ m, clusterId, candidates, onMove }) {
    const metaParts = [m.factual, m.owner, m.state_affiliation].filter(Boolean);
    return (
      <div className="news-member">
        <div className="news-member-head">
          <b className="news-member-name">{m.name}</b>
          <Lean lean={m.lean} />
          {m.paywall ? <span className="hub-pill is-warn">paywall</span> : null}
        </div>
        {metaParts.length ? <div className="news-member-meta">{metaParts.join(" · ")}</div> : null}
        <MemberBody item={m} />
        <MoveControl item={m} clusterId={clusterId} candidates={candidates} onMove={onMove} />
      </div>
    );
  }

  function Context({ ctx, onMove }) {
    if (!ctx) return <div className="hub-empty-state">Select a story.</div>;
    const c = ctx.c;
    if (!c || c.error) return <EmptyRow text="Story not found." />;
    return (
      <React.Fragment key={ctx.gen}>
        <div className="hub-detail-title">{c.title}</div>
        {c.gap ? <p className="coverage-gap">{c.gap}</p> : null}
        {!c.members?.length
          ? <EmptyRow text="No members left in this story." />
          : c.members.slice().sort((a, b) => (b.published_at || "").localeCompare(a.published_at || ""))
            .map((m) => <Member key={m.item_id} m={m} clusterId={c.id} candidates={ctx.candidates} onMove={onMove} />)}
      </React.Fragment>
    );
  }

  // ── digest (Today only) ────────────────────────────────────────────────────

  // Line-by-line render, not a markdown parser: the skill writes only `## `
  // section headings and `- ` bullets, and a [#id] citation becomes a link to its
  // card. ponytail: add a real renderer if the digest ever grows nested lists.
  function DigestLine({ line, onCite }) {
    const head = /^#{1,6}\s+(.*)$/.exec(line.trim());
    if (head) return <div className="news-digest-head">{head[1]}</div>;
    const bullet = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line);
    if (bullet) line = bullet[1];
    const parts = [];
    const re = /\[#(\d+)\]/g;
    let last = 0, m;
    while ((m = re.exec(line))) {
      if (m.index > last) parts.push(line.slice(last, m.index));
      const id = m[1];
      // The cited story may not be among the loaded cards; the rail fetches any id.
      parts.push(<a key={m.index} className="news-digest-cite" href={`#cluster-${id}`}
        onClick={(ev) => { ev.preventDefault(); onCite(id); }}>{`#${id}`}</a>);
      last = m.index + m[0].length;
    }
    if (last < line.length) parts.push(line.slice(last));
    return <p className={bullet ? "news-digest-line is-bullet" : "news-digest-line"}>{parts}</p>;
  }

  function Digest({ onCite }) {
    const url = `${API}/digest?date=`;
    const today = (x) => !x?.date || x.date === new Date().toLocaleDateString("en-CA");   // the copy may hold yesterday's summary
    const [d, setD] = useState(() => { const c = hubRead.last(url)?.data; return c && today(c) ? { done: true, data: c } : { done: false, data: null }; });
    useEffect(() => {
      const read = () => hubRead(url, (data, { kept }) => {
        if (!kept) setD((was) => (data || !was.data ? { done: true, data } : was));
        else if (today(data)) setD((was) => (was.done ? was : { done: true, data }));
      });
      read();
      return hubRead.back(read);
    }, []);
    let body = null;
    if (d.done) {
      body = !d.data?.markdown
        ? <EmptyRow text={(d.data?.status) || "No summary yet today"} />
        : String(d.data.markdown).split("\n").filter((l) => l.trim()).map((l, i) => <DigestLine key={i} line={l} onCite={onCite} />);
    }
    return (
      <div className="news-digest">
        <div className="news-digest-label">claude summary</div>
        <div className="news-digest-body">{body}</div>
      </div>
    );
  }

  // ── sources and topics ─────────────────────────────────────────────────────

  // Fixed thin spots from research (spec "Coverage note" + Sam's economy
  // addition) -- these never come from the API, they are known gaps in the
  // seed list itself.
  const COVERAGE_NOTES = [
    "nyc right: NY Post only",
    "tech right: none",
    "left opinion: The Atlantic only",
    "economy left: none",
  ];

  // enabled/disabled (or on/off) checkbox
  function Toggle({ enabled, onText, offText, url, item, name, onSet }) {
    const change = (e) => {
      const on = e.target.checked;
      hubSave({ item, label: `${on ? "Turn on" : "Turn off"} ${name}`, url, method: "PATCH", body: { enabled: on ? 1 : 0 }, again: true,
        apply: () => onSet(on ? 1 : 0), undo: () => onSet(on ? 0 : 1) });
    };
    return (
      <label className="hub-chip-toggle">
        <input type="checkbox" checked={!!enabled} onChange={change} />
        <span>{enabled ? onText : offText}</span>
      </label>
    );
  }

  // a topic added here keeps its "new-..." name as its row key and save lane until the list is read again
  const keyOf = (r) => r.tmp || r.id;

  function SourceRow({ s, onSet }) {
    const metaParts = [s.section, s.lane !== s.lean && s.lane, s.factual, s.owner, s.state_affiliation].filter(Boolean);
    return (
      <div className="news-source-row">
        <div className="news-member-head">
          <b className="news-member-name">{s.name}</b>
          <Lean lean={s.lean} />
          {s.stale ? <span className="hub-pill is-warn">stale</span> : null}
          {s.paywall ? <span className="hub-pill is-warn">paywall</span> : null}
          <Toggle enabled={s.enabled} onText="enabled" offText="disabled" url={`${API}/sources/${s.id}`} item={`news-source:${s.id}`} name={s.name} onSet={(v) => onSet(s.id, v)} />
        </div>
        <div className="news-member-meta">{metaParts.join(" · ")}</div>
        {s.rating_note ? <p className="news-source-note">{s.rating_note}</p> : null}
      </div>
    );
  }

  function TopicRow({ t, onSet, onRemove }) {
    return (
      <div className="news-topic-row">
        <span className="news-topic-query">{t.query}</span>
        <Toggle enabled={t.enabled} onText="on" offText="off" url={`${API}/topics/${t.id}`} item={`news-topic:${keyOf(t)}`} name={t.query} onSet={(v) => onSet(keyOf(t), v)} />
        <button type="button" className="hub-btn hub-btn--danger" onClick={() => onRemove(t)}>remove</button>
      </div>
    );
  }

  function AddTopicForm({ onAdd }) {
    const kind = useRef(null), input = useRef(null);
    const submit = (ev) => {
      ev.preventDefault();
      const query = input.current.value.trim();
      if (query) onAdd(kind.current.value, query, ev.target);
    };
    return (
      <form className="news-add-topic" onSubmit={submit}>
        <select className="news-select" ref={kind}>{TOPIC_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select>
        <input className="news-topic-input" type="text" placeholder="keyword, ticker, owner/repo, package, subreddit" required ref={input} />
        <button type="submit" className="hub-btn hub-btn--accent">add</button>
      </form>
    );
  }

  // ── tab rail ───────────────────────────────────────────────────────────────

  const TABS = [
    ["today", <React.Fragment><circle cx="12" cy="12" r="8.4" /><path d="M12 7.2 V12 L15.6 14.4" /></React.Fragment>],
    ["economy", <path d="M4.8 20.4 V13.2 M12 20.4 V8.4 M19.2 20.4 V4.8" />],
    ["politics", <path d="M4.8 20.4 H19.2 M6.6 20.4 V9.6 M17.4 20.4 V9.6 M12 9.6 V20.4 M4.2 9.6 L12 4.2 L19.8 9.6" />],
    ["world", <React.Fragment><circle cx="12" cy="12" r="8.4" /><path d="M3.6 12 H20.4 M12 3.6 C8.4 7.2 8.4 16.8 12 20.4 C15.6 16.8 15.6 7.2 12 3.6 Z" /></React.Fragment>],
    ["nyc", <path d="M4.2 20.4 V9.6 H8.4 V20.4 M9.6 20.4 V6 H14.4 V20.4 M15.6 20.4 V12 H19.8 V20.4" />],
    ["tech", <React.Fragment><rect x="4.8" y="4.8" width="14.4" height="14.4" rx="1.2" /><path d="M9 4.8 V2.4 M15 4.8 V2.4 M9 21.6 V19.2 M15 21.6 V19.2 M4.8 9 H2.4 M4.8 15 H2.4 M21.6 9 H19.2 M21.6 15 H19.2" /></React.Fragment>],
    ["topics", <React.Fragment><path d="M3.6 12 L12 3.6 H18 A2.4 2.4 0 0 1 20.4 6 V12 L12 20.4 Z" /><circle cx="8.4" cy="8.4" r="1.2" /></React.Fragment>],
    ["opinion", <path d="M3.6 5.4 H20.4 V15 H9.6 L5.4 18.6 V15 H3.6 Z" />],
    ["audience", <React.Fragment><path d="M2.4 12 C5.4 6.6 18.6 6.6 21.6 12 C18.6 17.4 5.4 17.4 2.4 12 Z" /><circle cx="12" cy="12" r="2.7" /></React.Fragment>],
    ["community", <React.Fragment><circle cx="8.4" cy="9" r="3" /><circle cx="16.2" cy="9.6" r="2.4" /><path d="M3 19.2 C3 15.6 5.4 13.8 8.4 13.8 C11.4 13.8 13.8 15.6 13.8 19.2 M13.8 15.6 C15.6 15.6 18.6 16.8 18.6 19.2" /></React.Fragment>],
    ["sources", <React.Fragment><path d="M5.4 4.2 H15 L18.6 7.8 V19.8 H5.4 Z M15 4.2 V7.8 H18.6" /><path d="M8.4 12 H15.6 M8.4 15.6 H15.6" /></React.Fragment>],
  ];

  function Nav({ tab, onTab }) {
    return (
      <nav className="hub-nav-rail news-nav" id="newsNav">
        {TABS.map(([t, glyph]) => (
          <button key={t} type="button" className={`hub-t3p-tab hub-nav-item${t === tab ? " active" : ""}`} data-tab={t} onClick={() => onTab(t)}>
            <span className="hub-t3p-tab-label hub-nav-label"><svg className="hub-t3p-tab-glyph" viewBox="0 0 24 24" aria-hidden="true">{glyph}</svg>{t}</span>
          </button>
        ))}
      </nav>
    );
  }

  // phone nav drawer, same idiom as workbench/trips: toggle is-open on the rail.
  function closeDrawer() {
    const rail = $("newsCol"), scrim = $("newsScrim"), toggle = $("navToggle");
    if (!rail) return;
    rail.classList.remove("is-open");
    if (scrim) scrim.hidden = true;
    if (toggle) toggle.setAttribute("aria-expanded", "false");
  }

  // ── page ───────────────────────────────────────────────────────────────────

  const STATUS = `${API}/status`;
  const listUrl = (tab) => `${API}/clusters?tab=${encodeURIComponent(tab)}`;
  const staleOf = (status) => {
    const old = status?.stale || [];
    return { hidden: !old.length, text: `${old.length} stale source${old.length === 1 ? "" : "s"}`, names: old.map((s) => s.name || s.id).join(", ") };
  };

  function News() {
    // the last copy this browser kept, for the very first draw
    const [opened] = useState(() => ({ list: hubRead.last(listUrl("today"))?.data, status: hubRead.last(STATUS)?.data }));
    // the plain page's mutable `state`, kept off React state: handlers read it at call time.
    // shown: the tab whose own data is on screen. paged: older stories were loaded under the first page.
    const st = useRef({ tab: "today", shown: opened.list ? "today" : null, paged: false, clusters: opened.list || [], status: opened.status || null, gen: 0, listReq: 0, olderReq: 0, ctxReq: 0 }).current;
    const [tab, setTab] = useState("today");
    const [view, setView] = useState(() => (opened.list ? { mode: "clusters", gen: 0, tab: "today", clusters: opened.list, more: false } : { mode: "blank" }));
    const [stale, setStale] = useState(() => staleOf(opened.status));
    const [ctx, setCtx] = useState(null);
    const [selected, setSelected] = useState(null);
    const [open, setOpen] = useState(false);

    function renderStatusBar(status, count) {
      setStatus(`${st.tab} · ${count} stor${count === 1 ? "y" : "ies"}`, status?.last_run ? `updated ${ago(status.last_run)}` : "");
    }

    // Only the newest request may draw: a slow reply for the last tab or story is dropped.
    const latest = (slot, promise, draw) => {
      const n = ++st[slot];
      promise.then((r) => { if (n === st[slot]) draw(r); });
    };
    // The same for what a tab opens with: its last copy, then the live answer.
    const read = (url, draw) => {
      const n = ++st.listReq;
      st.stop?.();
      st.stop = hubRead(url, (d, how) => { if (n === st.listReq) draw(d, how); });
    };

    // `movedTo`: moving a story's only article deletes the story, so show the one it went to
    function renderContext(id, movedTo) {
      st.ctxId = String(id);
      const story = (i) => getJSON(`${API}/clusters/${i}`);
      latest("ctxReq", story(id).then((c) => c || (movedTo ? story(movedTo) : c)),
        (c) => setCtx({ gen: ++st.gen, c, candidates: st.clusters }));
    }

    function selectCard(id) {
      setSelected(String(id));
      renderContext(id);
      document.dispatchEvent(new CustomEvent("news:cluster-selected", { detail: { id } }));
      setOpen(true);
    }

    function loadSources() {
      setView((v) => (v.mode === "sources" ? v : { mode: "sources", rows: undefined }));
      read(`${API}/sources`, (rows, { kept }) => {
        if (kept && st.shown === "sources") return;
        st.shown = rows && "sources";
        setView(rows ? { mode: "sources", rows } : { mode: "error" });
      });
      setStatus(st.tab, "");
    }

    function loadTopics() {
      const gen = ++st.gen; // a fresh form after each add or remove, as the plain page rebuilt it
      setView((v) => ({ mode: "topics", gen, rows: v.mode === "topics" ? v.rows : undefined }));
      readTopics();
    }
    function readTopics() {
      read(`${API}/topics`, (rows, { kept }) => {
        if (kept && st.shown === "topics") return;
        st.shown = rows && "topics";
        setView(rows ? { mode: "topics", gen: st.gen, rows } : { mode: "error" });
      });
      setStatus(st.tab, "");
    }

    function loadTab() {
      $("crumbSection").textContent = st.tab;
      if (st.tab === "sources") { loadSources(); return; }
      if (st.tab === "topics") { loadTopics(); return; }
      read(listUrl(st.tab), (clusters, { kept, failed }) => {
        const up = st.shown === st.tab;
        if (!clusters) { st.shown = null; setView({ mode: "error" }); return; }
        if (up && !kept) {
          // the same tab, newer: the chosen story, the open form and any older stories he loaded stay
          const ids = new Set(clusters.map((c) => c.id)), edge = clusters.reduce((m, c) => (c.last_seen < m ? c.last_seen : m), "9");
          st.clusters = st.paged ? clusters.concat(st.clusters.filter((c) => c.last_seen < edge && !ids.has(c.id))) : clusters;
          setView((v) => ({ ...v, clusters: st.clusters, more: st.paged ? v.more : st.tab !== "today" }));
        } else if (!up) {
          st.shown = st.tab;
          st.paged = false;
          st.clusters = clusters;
          setSelected(null); // another list, so no card is selected any more
          setView({ mode: "clusters", gen: ++st.gen, tab: st.tab, clusters,
            more: st.tab !== "today" }); // the first page is the last 48 hours; older stories sit behind it
        }
        renderStatusBar(st.status, st.clusters.length);
        // A push opens /news/#cluster-<id>: open that story once. A last copy may not have it yet; the live list then does.
        if (st.deep && (!kept || failed || st.clusters.some((c) => String(c.id) === st.deep))) {
          const id = st.deep; st.deep = null;
          selectCard(id);
          setTimeout(() => $(`cluster-${id}`)?.scrollIntoView({ block: "center" }), 50);
        }
      });
    }

    // Older page: the oldest card shown is the cursor; a short page means the cache ran out.
    // ponytail: last_seen is the whole cursor, so a story sharing the exact second of the
    // oldest shown card can be skipped; add the id to the cursor if that ever shows.
    function loadOlder() {
      const oldest = st.clusters.reduce((m, c) => (c.last_seen < m ? c.last_seen : m), new Date().toISOString());
      setView((v) => ({ ...v, loading: true }));
      latest("olderReq", getJSON(`${API}/clusters?tab=${encodeURIComponent(st.tab)}&before=${encodeURIComponent(oldest)}`), (page) => {
        if (page === null) { setView((v) => ({ ...v, loading: false })); return; }
        const ids = new Set(st.clusters.map((c) => c.id));   // the list may have been read again meanwhile
        st.paged = true;
        st.clusters = st.clusters.concat(page.filter((c) => !ids.has(c.id)));
        setView((v) => ({ ...v, clusters: st.clusters, loading: false, more: page.length >= TAB_PAGE }));
        renderStatusBar(st.status, st.clusters.length);
      });
    }

    function selectTab(t) {
      if (st.tab === t) return;
      st.tab = t;
      st.shown = null;
      st.olderReq++;
      setTab(t);
      setOpen(false); // a phone sheet left open would cover the new tab
      loadTab();
    }

    useEffect(() => {
      $("pane").setAttribute("data-react-mounted", "news");
      const deep = () => { st.deep = (location.hash.match(/^#cluster-(\d+)$/) || [])[1] || null; return st.deep; };
      deep();
      const onHash = () => { if (deep()) loadTab(); };   // the page is open already and a link names a story
      const toggle = $("navToggle"), rail = $("newsCol"), scrim = $("newsScrim");
      const flip = () => {
        const isOpen = !rail.classList.contains("is-open");
        rail.classList.toggle("is-open", isOpen);
        scrim.hidden = !isOpen;
        toggle.setAttribute("aria-expanded", String(isOpen));
      };
      if (toggle && rail && scrim) { toggle.addEventListener("click", flip); scrim.addEventListener("click", closeDrawer); }
      const readStatus = () => hubRead(STATUS, (status, { kept }) => {
        if (st.status && (kept || !status)) return;
        st.status = status;
        setStale(staleOf(status));
        if (CLUSTER_TABS.indexOf(st.tab) >= 0) renderStatusBar(status, st.clusters.length);
      });
      readStatus();
      loadTab();
      addEventListener("hashchange", onHash);
      const offBack = hubRead.back(() => { readStatus(); if (st.tab === "topics") readTopics(); else loadTab(); });
      return () => {
        offBack();
        removeEventListener("hashchange", onHash); if (toggle) toggle.removeEventListener("click", flip); if (scrim) scrim.removeEventListener("click", closeDrawer); };
    }, []);

    // ── saves ────────────────────────────────────────────────────────────────
    const setRows = (mode, fn) => setView((v) => (v.mode === mode ? { ...v, rows: fn(v.rows || []) } : v));
    const setEnabled = (mode) => (key, enabled) => setRows(mode, (rows) => rows.map((r) => (keyOf(r) === key ? { ...r, enabled } : r)));
    const rereadTopics = () => { if (st.tab === "topics") readTopics(); };

    function addTopic(kind, query, form) {
      const tmp = hubSave.newId(), body = { kind, query, enabled: 1 };
      hubSave({ item: `news-topic:${tmp}`, label: `Add topic ${query}`, url: `${API}/topics`, method: "POST", body, makes: tmp,
        apply: () => { form.reset(); setRows("topics", (rows) => [...rows, { ...body, id: tmp, tmp }]); },
        undo: () => setRows("topics", (rows) => rows.filter((r) => r.tmp !== tmp)),
        done: (d) => { setRows("topics", (rows) => rows.map((r) => (r.tmp === tmp ? { ...r, id: d.id } : r))); rereadTopics(); } });
    }

    function removeTopic(t) {
      let at = 0;
      hubSave({ item: `news-topic:${keyOf(t)}`, label: `Remove ${t.query}`, url: `${API}/topics/${t.id}`, method: "DELETE",
        apply: () => setRows("topics", (rows) => { at = rows.findIndex((r) => keyOf(r) === keyOf(t)); return rows.filter((r) => keyOf(r) !== keyOf(t)); }),
        undo: () => setRows("topics", (rows) => (rows.some((r) => keyOf(r) === keyOf(t)) ? rows : rows.toSpliced(Math.max(at, 0), 0, t))),
        done: rereadTopics });
    }

    // the story he picked loses the article at the press; a story with no other article leaves the list
    function moveMember(item, value) {
      const c = ctx.c, id = item.item_id, card = c.members.length === 1 && st.clusters.find((x) => x.id === c.id);
      const members = (fn) => setCtx((x) => (x?.c?.id === c.id ? { ...x, c: { ...x.c, members: fn(x.c.members) } } : x));
      const cards = (next) => { st.clusters = next; setView((v) => (v.mode === "clusters" ? { ...v, clusters: next } : v)); };
      hubSave({ item: `news-item:${id}`, label: `Move ${item.title}`, url: `${API}/items/${id}/move`, method: "POST",
        body: { cluster_id: value === "new" ? null : Number(value) },
        apply: () => {
          members((list) => list.filter((m) => m.item_id !== id));
          setSelected(null);
          if (card) cards(st.clusters.filter((x) => x.id !== c.id));
        },
        undo: () => {
          members((list) => (list.some((m) => m.item_id === id) ? list : [...list, item]));
          if (card && !st.clusters.some((x) => x.id === c.id)) cards([...st.clusters, card]);
        },
        done: (d) => {
          if (CLUSTER_TABS.includes(st.tab)) loadTab();
          if (st.ctxId === String(c.id)) renderContext(c.id, d.cluster_id);
        } });
    }

    let list = null;
    if (view.mode === "error") {
      list = (
        <div className="hub-error">
          <span>Could not reach the news API.</span>
          <button type="button" className="hub-btn hub-error-retry" onClick={loadTab}>retry</button>
        </div>
      );
    } else if (view.mode === "clusters") {
      const note = view.tab === "audience" ? <p className="news-audience-note">audience view · not a fact source</p> : null;
      if (st.status?.empty) {
        list = <React.Fragment>{note}<EmptyRow text={`polling runs on ${st.status.polling_machine || "the other machine"}`} /></React.Fragment>;
      } else {
        const cards = view.clusters.slice().sort((a, b) => (b.last_seen || "").localeCompare(a.last_seen || ""));
        list = (
          <React.Fragment>
            {note}
            {view.tab === "today" ? <Digest key={view.gen} onCite={(id) => { $(`cluster-${id}`)?.scrollIntoView({ block: "center" }); selectCard(id); }} /> : null}
            {cards.length
              ? cards.map((c) => <Card key={c.id} c={c} selected={selected === String(c.id)} onSelect={selectCard} />)
              : <EmptyRow text="no stories yet" />}
            {view.more
              ? <button type="button" className="hub-btn news-older" disabled={view.loading} onClick={loadOlder}>{view.loading ? "loading…" : "load older"}</button>
              : null}
          </React.Fragment>
        );
      }
    } else if (view.mode === "sources") {
      list = (
        <React.Fragment>
          <div className="news-coverage-note">
            <div className="hub-block-label">known coverage gaps</div>
            {COVERAGE_NOTES.map((line) => <p key={line} className="news-coverage-line">{line}</p>)}
          </div>
          {view.rows && !view.rows.length ? <EmptyRow text="no sources" /> : null}
          {(view.rows || []).map((s) => <SourceRow key={s.id} s={s} onSet={setEnabled("sources")} />)}
        </React.Fragment>
      );
    } else if (view.mode === "topics") {
      list = (
        <React.Fragment>
          <AddTopicForm key={view.gen} onAdd={addTopic} />
          {view.rows && !view.rows.length ? <EmptyRow text="no topics" /> : null}
          {/* one kind header per group, not a caption on every row */}
          {Object.entries(Object.groupBy(view.rows || [], (t) => t.kind)).map(([kind, rows]) => (
            <React.Fragment key={kind}>
              <div className="news-topic-kind">{`${kind} · ${rows.length}`}</div>
              {rows.map((t) => <TopicRow key={keyOf(t)} t={t} onSet={setEnabled("topics")} onRemove={removeTopic} />)}
            </React.Fragment>))}
        </React.Fragment>
      );
    }

    return (
      <React.Fragment>
        {ReactDOM.createPortal(<Nav tab={tab} onTab={(t) => { selectTab(t); closeDrawer(); }} />, $("newsCol"))}
        <div className="hub-pane-head news-head hub-t3p-head" id="paneHead">
          <button type="button" className="hub-btn news-stale" id="staleBanner" hidden={stale.hidden} title={stale.names}
            onClick={() => selectTab("sources")}>
            <span id="staleBannerText">{stale.text}</span>
          </button>
        </div>
        <div className={`hub-split news-split hub-t3p-split${tab === "sources" || tab === "topics" ? " is-full" : ""}`} id="focusSplit">
          <div className="hub-pane-col news-col hub-t3p-list-col" id="focusCol">
            <div className="hub-pane-list news-list hub-t3p-list" id="cardList">{list}</div>
          </div>
          <div className="side-pane hub-t3p-side" id="sidePane">
            <section className={`hub-detail-rail hub-slide-over context${open ? " is-open" : ""}`} id="contextCol">
              <button type="button" className="hub-slide-over-close" id="contextMobileClose" aria-label="back to list" onClick={() => setOpen(false)}>← back</button>
              <div className="hub-detail-rail-inner context-inner hub-t3p-context" id="contextDetail">
                <Context ctx={ctx} onMove={moveMember} />
              </div>
            </section>
          </div>
        </div>
      </React.Fragment>
    );
  }

  // Render errors land here; async/handler errors are caught where they happen (getJSON).
  class Boundary extends React.Component {
    constructor(p) { super(p); this.state = { err: null }; }
    static getDerivedStateFromError(err) { return { err }; }
    componentDidCatch(err) { console.error("[news] render failed", err); }
    render() { return this.state.err ? <div className="hub-error">page failed to load</div> : this.props.children; }
  }

  $("newsCol").textContent = ""; // the template's static rail would sit above the portal's live one
  ReactDOM.createRoot($("pane")).render(<Boundary><News /></Boundary>);
})();
