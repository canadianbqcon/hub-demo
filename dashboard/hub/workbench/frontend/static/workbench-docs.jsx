/* workbench body, part 1 (React): shared state, the build grouping, the doc cards, the history and
   decision-log views and the build list. Ported from workbench.js lines 1-500 plus the list/grouping helpers
   they lean on: same DOM, ids, classes and request bodies as the plain page.
   One store (UI.S) holds what the plain page kept in `state`; code outside React mutates it and calls
   UI.rerender(), and workbench.jsx's App re-draws from it. Components below are pure over their props.
   The topbar, the footer status bar and the shell's is-detail class stay in the template and are touched
   by id, as the plain page did. See workbench-decide.jsx (stages, options, walk) and workbench.jsx (mount). */
window.WorkbenchUI = window.WorkbenchUI || {};
(() => {
  const UI = window.WorkbenchUI;
  const { memo, useState, useEffect, useLayoutEffect, useRef, useReducer } = React;

  UI.API = "/workbench/api";
  const $ = (id) => document.getElementById(id);

  /* options = /api/options as sent (newest first); builds = grouped, see groupBuilds.
     The rest is what the plain page painted by hand: head (title block), track (painted stage list),
     rail (decision log rows), cards (what #cards holds), idle, empty. */
  const S = {
    specs: [], plans: [], interviews: [], checklists: [], options: [], history: [], pend: [], builds: [], visible: [], cur: null, hist: false, gen: 0, memo: {},
    names: {}, failed: [], rowKey: null, active: null, busy: 0, missed: false, q: "", listScroll: 0,
    head: { sub: "", title: "", tip: "" }, track: null, rail: null, cards: null, idle: false,
    empty: { text: "", sub: "", shown: false },
    // "<session>:<n>" -> verdict for a mark answer still inside its 5 s hold: the server still says
    // fixed, so without this the inbox row kept its count and a reopened walk drew Close again (2026-11-03)
    markHeld: {},
    // address -> the last data this page had for it, his unsent and unlanded answers included: a stage opened
    // before draws from here while a save is on its way, when hubRead holds every copy back
    docs: {},
  };
  UI.S = S;

  const subs = new Set();
  UI.rerender = () => { subs.forEach((f) => { f(); }); };
  UI.useStore = () => {
    const [, tick] = useReducer((x) => x + 1, 0);
    useEffect(() => { subs.add(tick); return () => { subs.delete(tick); }; }, []);
  };

  UI.setStatus = (msg) => { $("statusMsg").textContent = msg; };
  const setStatus = UI.setStatus;
  /* Every write waits 5 s behind its own Undo toast, so a misclick costs nothing (spec
     docs/specs/2026-12-07-workbench-drawer-design.md section 6, amendment h). The click pushes the
     write to the Hub (workbench/holds.py via topbar.jsx hubHolds) and draws the result in the same
     tick. The Hub runs every check at once: a refusal takes the drawing back and says why; otherwise
     it writes at 5 s unless he undoes it, so leaving the page changes nothing.
     label: toast text. cmd(): the write as {url, body, meta?}, or null for nothing to send.
     draw(): draws the click's result; returns the function that takes it back.
     then(msg): the after-answer code once it was written (msg.answer is the Hub's check answer); returns
     the result, null for "nothing recorded" (takes the drawing back).
     at: the item, so a write refused in the 5 s reopens it with why.
     Resolves to then()'s result, or null when it was refused or undone; S.busy counts writes not yet
     settled (the tab-return reload waits on it, and runs once the last one is over: gates row 214). */
  const idle = UI.idle = () => { if (!--S.busy && S.missed) { S.missed = false; document.dispatchEvent(new Event("hub:notify")); } };
  const own = new Map();  // Hub row id -> this page's clicks waiting on it (a joined delete shares one row)
  const ownAdd = (id, e) => { own.set(id, (own.get(id) || []).concat([e])); };
  const ownDrop = (id, e) => { const l = (own.get(id) || []).filter((x) => x !== e); if (l.length) own.set(id, l); else own.delete(id); };
  function finish(e, m) {
    if (e.over) return;
    e.over = true; idle();
    if (m.state === "sent") {
      let r = null;
      try { r = e.then(m); } catch (err) { setStatus(msgOf(err)); }
      if (!r && e.revert) e.revert();
      e.done(r || null);
      return;
    }
    if (e.revert) e.revert();
    if (m.state === "undone") setStatus(`${e.label} undone`);
    else {
      const why = `Not sent: ${m.why || "refused"}`;
      if (e.at && UI.isAt?.(e.at)) UI.reopen(e.at, why); else setStatus(why);
    }
    e.done(null);
  }
  UI.hold = (label, cmd, draw, then, at) => new Promise((done) => {
    let c = null;
    try { c = cmd(); } catch (err) { setStatus(`Not sent: ${msgOf(err)}`); }
    if (!c) { done(null); return; }
    if (!window.hubHolds) { setStatus("Not sent: the top bar did not load"); done(null); return; }
    S.busy++;
    // keyed before the push: the settle of a push a retry finds already landed fires inside its answer
    const e = { label, then, at, done, id: window.hubHolds.newId(), revert: null, over: false };
    ownAdd(e.id, e);
    try { e.revert = draw ? draw() : null; } catch (err) { setStatus(msgOf(err)); }
    const refused = (why) => {
      if (e.over) return;
      ownDrop(e.id, e); e.over = true; idle();
      if (e.revert) e.revert();
      setStatus(`Not sent: ${why}`);
      window.hubFail?.(`${label} not sent: ${why}`);   // the drawing springs back, so it is said where he looks
      done(null);
    };
    window.hubHolds.push({ id: e.id, label, url: c.url, body: c.body, meta: c.meta }).then((h) => {
      if (h.status) { refused(h.why); return; }   // the click's own refusal: the card is live again
      if (h.id !== e.id) { ownDrop(e.id, e); e.id = h.id; ownAdd(h.id, e); }   // joined a waiting delete
      if (h.state && h.state !== "waiting") { ownDrop(e.id, e); finish(e, h); }
    }).catch((err) => { refused(msgOf(err)); });
  });
  const msgOf = (e) => (e?.message) || String(e);
  // a back/forward restore: read the ledger again
  window.addEventListener("pageshow", (e) => { if (e.persisted) document.dispatchEvent(new Event("hub:notify")); });
  /* A Hub row settled: this page's own clicks on it finish; another page's (or the drawer's) lets go
     of its mark and reloads, the way a hub:notify does. */
  UI.islandDone = (msg) => {
    if (!msg) return;
    const es = own.get(msg.done);
    if (es) {
      own.delete(msg.done);
      es.forEach((e) => { finish(e, msg); });
      return;
    }
    if (msg.markKey) { delete S.markHeld[msg.markKey]; UI.rerender(); }
    document.dispatchEvent(new Event("hub:notify"));
  };
  /* What another page or the drawer holds (server `targets`, holds.py): a set pick, a doc Approve, a
     topic answer or a mark it already answers is locked here until the hold settles, so nothing is
     answered twice (run 10 finding 88). This page's own holds are not counted: they show their own
     result. A mark answer held elsewhere is also drawn as given (S.markHeld; islandDone lets it go). */
  let heldSig = "";
  const heldFrom = (rows) => {
    const t = {};
    rows.forEach((h) => {
      if (h.state === "waiting" && !own.has(h.id)) {
        (h.targets || []).forEach((x) => { t[x] = true; });
        const m = h.meta || {};
        if (m.markKey) S.markHeld[m.markKey] = m.markVerdict;
      }
    });
    const sig = Object.keys(t).sort().join("|");
    S.held = t;
    if (sig !== heldSig) { heldSig = sig; UI.rerender(); }
  };
  UI.heldBy = (target) => !!(S.held?.[target]);
  document.addEventListener("hub:holds", () => { if (window.hubHolds?.list) heldFrom(window.hubHolds.list()); });
  // what is held at load, from the top bar's copy (one reader of the listing, Reframe (f))
  if (window.hubHolds) window.hubHolds.refresh().then(() => heldFrom(window.hubHolds.list()));

  // ── ledger helpers ───────────────────────────────────────────────────────

  // ledger decided_at is SQLite UTC with no zone; a bare spec date already parses as UTC
  function stamp(s) { return s ? (Date.parse(String(s).replace(" ", "T") + (String(s).length > 10 ? "Z" : "")) || 0) : 0; }

  // "Oct 12, 9:27 PM" in local time; the ledger stores UTC
  function when(s) {
    const t = stamp(s);
    return t ? new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
  }

  function newestFirst(rows) {
    return rows.slice().sort((a, b) => stamp(b.decided_at) - stamp(a.decided_at) || (b.seq || 0) - (a.seq || 0));
  }

  /* The ledger read once per S.history (always replaced, never added to in place): the latest row per
     kind and path, and the newest time per path and per build. Asking the whole ledger for every build
     took 0.15 s each time the page drew its list (2026-12-22). */
  function ledger() {
    if (ledger.of === S.history) return ledger.m;
    const m = { row: new Map(), path: new Map(), slug: new Map() };
    const later = (map, k, t) => { if (k && t > (map.get(k) || 0)) map.set(k, t); };
    S.history.forEach((r) => {
      const k = `${r.kind} ${r.doc_path}`, had = m.row.get(k), t = stamp(r.decided_at);
      if (!had || (r.seq || 0) > (had.seq || 0)) m.row.set(k, r);
      later(m.path, r.doc_path, t); later(m.slug, r.build_slug, t);
    });
    ledger.of = S.history;
    return (ledger.m = m);
  }

  function latestRow(kind, path) { return ledger().row.get(`${kind} ${path}`) || null; }

  /* Latest row (highest seq) for this kind+path. An approval is final: later edits to the
     files are his own, made in session, so they never reopen it; new work is a new set. */
  function badgeFor(kind, path) {
    const row = latestRow(kind, path);
    return row ? row.verdict : null;
  }

  /* Nothing more to do on this step: approved, abandoned or not needed. */
  function isFinished(v) { return v === "approved" || v === "abandoned" || v === "not_applicable"; }
  UI.isFinished = isFinished;

  /* A step the order lock lets past: an approved one, one marked not needed, or an option set closed with
     nothing to pick (api.py _SET_DONE). 2026-11-16: an abandoned set held clash-th19-coverage's plan out of
     Waiting on you; an abandoned spec must still hold its plan, a not-needed one must not. */
  function isClosed(v, kind) { return v === "approved" || v === "not_applicable" || (kind === "design" && v === "abandoned"); }
  UI.isClosed = isClosed;

  /* The only test of the interview step: topics left, never the ledger (an old interview row outlives a reopen).
     null (malformed file) is not closed. */
  function interviewClosed(step) { return step.open === 0; }
  UI.interviewClosed = interviewClosed;
  /* The background refresh rule: the open interview is refetched when its file changed (sha256) or its topics
     left changed (open), on the same path. A different path is a different stage, not a refresh. */
  function interviewChanged(a, b) { return !!a && !!b && a.path === b.path && (a.sha256 !== b.sha256 || a.open !== b.open || a.points_open !== b.points_open); }
  UI.interviewChanged = interviewChanged;
  // a step's verdict for counts and pips: the interview's comes from its topics
  function stepV(s) { return s.kind === "interview" ? (interviewClosed(s) ? "approved" : "none") : s.verdict; }

  // he reads "dropped"; the ledger keeps `abandoned` (his words 2026-12-22: "abandoned" read as his click failing)
  function whyDropped(r) { return r && r.verdict === "abandoned" && r.comment || ""; }

  function VerdictPill({ v }) {
    if (!v) return <span className="hub-pill hub-pill--dashed">none</span>;
    if (v === "approved") return <span className="hub-pill is-good">approved</span>;
    if (v === "sent_back") return <span className="hub-pill is-warn">sent back</span>;
    if (v === "abandoned") return <span className="hub-pill is-alert">dropped</span>;
    if (v === "not_applicable") return <span className="hub-pill hub-pill--dashed">not needed</span>;
    return <span className="hub-pill hub-pill--dashed">{v}</span>;
  }

  // ── action helpers ───────────────────────────────────────────────────────

  // icon: a 24-grid stroke path; the label then rides as hover title and aria-label (mark 053022 #7)
  // solid where the shape allows (squares, bubble), heavy strokes otherwise (his 053022 #7 send-back: "too skinny, not full enough")
  const ICONS = {
    check: "M4.5 12.5l5 5L19.5 6.5",
    back: "M9 15L3.5 9.5 9 4M3.5 9.5H15a5.5 5.5 0 0 1 0 11h-4",
    // a stack of sheets, versions of one thing; the 2x2 grid is his modules launcher glyph (053022 #7 second send-back)
    options: [["M12 2.8l9 4.7-9 4.7-9-4.7z", 1], ["M3 12.2l9 4.7 9-4.7M3 16.6l9 4.7 9-4.7", 0]],
    answer: "M21.5 11.5a9.5 8.5 0 0 1-13.4 7.7L3 20.5l1.4-4.3A9.5 8.5 0 1 1 21.5 11.5z",
  };
  const SOLID = { answer: 1 };
  function ActBtn({ label, cls, onClick, disabled, icon }) {
    const c = `hub-btn${cls ? ` ${cls}` : ""}${icon ? " wb-ic-btn" : ""}`;
    if (!icon) return <button type="button" className={c} onClick={onClick} disabled={disabled}>{label}</button>;
    return (
      <button type="button" className={c} onClick={onClick} disabled={disabled} aria-label={label} title={label}>
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={SOLID[icon] ? "is-solid" : ""}>{Array.isArray(ICONS[icon])
          ? ICONS[icon].map(([d, solid], i) => <path key={i} d={d} style={solid ? { fill: "currentColor" } : null} />)
          : <path d={ICONS[icon]} />}</svg>
      </button>
    );
  }

  /* A card's comment strip: one box per card, one panel shown at a time. show() opens a panel and
     cancel hands focus back to the opener. Field ids run wb-cmt-1.. in card order, as the plain page's. */
  let fieldSeq = 0;
  const drafts = UI.drafts = window.hubDrafts || { ready: Promise.resolve(), get: () => "", set: () => {}, sent: () => {} };
  /* target: the item's hold target; its boxes start from the words he left there (wb-drafts.js) and save as he types.
     canBack: a send-back can be sent now, so a card with one half written opens with the box showing. */
  function useStrip(names, target, canBack) {
    const [active, setActive] = useState(() => (canBack && names.includes("back") && !UI.heldBy(target) && drafts.get(target, "back") ? "back" : null));
    const [nonce, setNonce] = useState(0);
    const [vals, setVals] = useState(() => Object.fromEntries(names.map((n) => [n, drafts.get(target, n)])));
    useEffect(() => {
      const f = (e) => { if (e.detail.target === target) setVals((s) => Object.assign({}, s, { [e.detail.box]: "" })); };
      document.addEventListener("hub:draftsent", f);
      return () => { document.removeEventListener("hub:draftsent", f); };
    }, [target]);
    const [labels, setLabels] = useState({});
    const opener = useRef(null);
    const ids = useRef(null);
    const el = useRef(null);
    const closing = useRef(false);   // the strip stays mounted while it shrinks: its send must not fire twice (run 9, finding 75)
    if (!ids.current) { ids.current = {}; names.forEach((n) => { ids.current[n] = `wb-cmt-${++fieldSeq}`; }); }
    // the strip shrinks back the way it grew, then hides (hubCloseMirror, hub-boot.js)
    const close = (then) => {
      closing.current = true;
      return hubCloseMirror(el.current).then((ok) => { if (ok) { closing.current = false; setActive(null); then?.(); } });
    };
    return {
      active, nonce, vals, labels, ids: ids.current, el, closing: () => closing.current,
      setVal: (k, v) => { drafts.set(target, k, v); setVals((s) => Object.assign({}, s, { [k]: v })); },
      show: (k, o, label) => {
        hubCloseMirror.abort(el.current);
        closing.current = false;
        opener.current = o;
        if (label != null) setLabels((s) => Object.assign({}, s, { [k]: label }));
        setActive(k); setNonce((n) => n + 1);
      },
      // the words stay, so an undo inside the 5 s hold can reopen and edit them; then runs only on a
      // completed close, never when a reopen aborted the shrink (run 8, finding 72)
      hide: (then) => close(then),
      cancel: () => close(() => {
        const o = opener.current;
        if (o?.isConnected) o.focus();
      }),
    };
  }
  UI.useStrip = useStrip;

  // defs: { panel: { label, placeholder, confirmLabel, onConfirm(text) } }
  function CardStrip({ strip, defs }) {
    const ta = useRef(null);
    // nonce 0: open since the card was drawn, not by his click, so it takes no focus
    useEffect(() => { if (strip.nonce && strip.active && ta.current) ta.current.focus(); }, [strip.nonce]);
    const k = strip.active, p = k && defs[k];
    return (
      <div className="wb-strip" hidden={!k} ref={strip.el}>
        {p && (
          <React.Fragment>
            <div className="hub-field">
              <label htmlFor={strip.ids[k]}>{strip.labels[k] != null ? strip.labels[k] : p.label}</label>
              <textarea className="wb-textarea" id={strip.ids[k]} placeholder={p.placeholder || undefined} ref={ta}
                        value={strip.vals[k] || ""} onChange={(e) => strip.setVal(k, e.target.value)} />
            </div>
            <div className="hub-btn-row">
              <ActBtn label={p.confirmLabel} cls="hub-btn--accent" onClick={() => { if (!strip.closing()) p.onConfirm((strip.vals[k] || "").trim()); }} />
              <ActBtn label="cancel" onClick={strip.cancel} />
            </div>
          </React.Fragment>
        )}
      </div>
    );
  }

  // ── stage cards ──────────────────────────────────────────────────────────

  /* One plate card in #cards: title and state on the plate, sign-off buttons in acts,
     the comment strip under the plate, content in the body (html = trusted markup from the server). */
  // why: a dropped step's reason; the word and the reason then share one line under the title
  function PlateCard({ title, sum, why, acts, strip, bodyClass, html, bodyRef, extra, children }) {
    return (
      <section className={`hub-plate-card${extra ? ` ${extra}` : ""}`}>
        <div className="hub-section-head">
          <span className="hub-section-head-t">{title}</span>
          {why ? null : <span className="hub-section-head-sum">{sum || ""}</span>}
          <div className="hub-section-head-act wb-acts">{acts}</div>
        </div>
        {why ? <p className="wb-why"><b>{sum}</b> {why}</p> : null}
        {strip || <div className="wb-strip" hidden></div>}
        {html != null
          ? <div className={bodyClass || "wb-card-body"} ref={bodyRef} dangerouslySetInnerHTML={{ __html: html }} />
          : <div className={bodyClass || "wb-card-body"} ref={bodyRef}>{children}</div>}
      </section>
    );
  }

  // a wide table scrolls in its own box, so the table keeps its semantics and full width
  function wrapTables(root) {
    if (!root) return;
    Array.prototype.forEach.call(root.querySelectorAll("table"), (t) => {
      if (t.parentNode.classList.contains("wb-table")) return;
      const box = document.createElement("div");
      box.className = "wb-table";
      t.parentNode.insertBefore(box, t);
      box.appendChild(t);
    });
  }

  /* A spec or plan: the rendered doc (and a plan's quality gates) with approve / send back.
     locked = the order lock: every sign-off control reads it, so a retry that flips it just re-renders. */
  function DocCards({ d, step, st, at, locked }) {
    const strip = useStrip(["back"], `doc:${step.path}`, !locked && !!d && !st.done);
    const docRef = useRef(null), gatesRef = useRef(null);
    useLayoutEffect(() => { wrapTables(docRef.current); wrapTables(gatesRef.current); }, [d]);
    const defs = {
      back: {
        label: "reason", placeholder: "what should change…", confirmLabel: "send",
        onConfirm: (cmt) => {
          if (!cmt) { setStatus("a comment is required to send back"); return; }
          // close on send: an open box with his words still in it read as refused, and he sent twice
          strip.hide();
          UI.decide(d, step, at, "sent_back", cmt);
        },
      },
    };
    // an approval is final: no send back on an approved doc, new work is a new build
    const held = UI.heldBy(`doc:${step.path}`);   // answered in the drawer or another tab, sending
    const backOff = locked || !d || !!st.done || held;
    // the server refuses an approval the build has not registered (api.signoff_block): no button to press
    const blocked = !st.done && d?.blocked;
    // one sign-off per build: the spec is read and sent back here, approved by the plan's click (api_decide)
    // both read the server's answer (api.riding_spec): a spec that does not ride has its own Approve
    const withSpec = step.kind === "plan" && !!step.also;
    const specWaits = step.kind === "spec" && step.rides;
    const approveLabel = st.done ? "approved" : withSpec ? "approve spec and plan" : "approve";
    return (
      <React.Fragment>
        <PlateCard title={step.title || step.slug} sum={held ? "answered on another page, sending" : blocked ? `not approvable: ${blocked}` : st.sub} why={held || blocked ? "" : st.why} bodyClass="wb-card-body wb-doc" bodyRef={docRef}
                   html={d ? d.html : undefined}
                   strip={<CardStrip strip={strip} defs={defs} />}
                   acts={[
                     specWaits ? null : <ActBtn key="a" label={approveLabel} cls="hub-btn--accent" disabled={backOff || !!blocked}
                             onClick={() => { UI.decide(d, step, at, "approved"); }} />,
                     <ActBtn key="b" label="send back" cls="hub-btn--danger" disabled={backOff}
                             onClick={(e) => { strip.show("back", e.currentTarget); }} />,
                   ]}>
          {d ? null : "couldn't load this document"}
        </PlateCard>
        {d?.gates_html
          ? <PlateCard title="quality gates" sum="" bodyClass="wb-card-body wb-doc wb-gates" bodyRef={gatesRef} html={d.gates_html} />
          : null}
      </React.Fragment>
    );
  }

  // ── history toggle and context rail ──────────────────────────────────────

  // a ledger row's detail: path, decided, choice, comment, snapshot
  // the list leaves doc snapshots out (they were ~1.9 MB); this fetches one when its row opens
  function Snapshot({ row }) {
    const [text, setText] = useState(row.snapshot);
    useEffect(() => {
      if (text != null || !row.id) return;
      fetch(`${UI.API}/history/snapshot?id=${encodeURIComponent(row.id)}`)
        .then((r) => (r.ok ? r.json() : { snapshot: "(snapshot unavailable)" }))
        .then((d) => setText(d.snapshot || ""), () => setText("(snapshot unavailable)"));
    }, [row.id]);
    return (
      <div className="hub-trd-measure">
        <div className="hub-meta-strip">
          <span><b>path</b> {row.doc_path || ""}</span>
          <span><b>decided</b> {row.decided_at || ""}</span>
          {row.choice ? <span><b>choice</b> {row.choice}</span> : null}
        </div>
        {row.comment ? <div><div className="hub-block-label">comment</div><div className="hub-block-text">{row.comment}</div></div> : null}
        <div><div className="hub-block-label">snapshot</div><div className="hub-block-text">{text == null ? (row.id ? "loading…" : "") : text}</div></div>
      </div>
    );
  }

  /* A mark row has no doc: build_slug is the marks session, choice the mark number, comment his words
     and snapshot the JSON of the mark as it stood. It reads "mark N" under the session name. */
  function markOf(r) {
    try { return JSON.parse(r.snapshot) || {}; } catch (_e) { return {}; }
  }

  function MarkSnapshot({ row }) {
    const m = markOf(row);
    return (
      <div className="hub-trd-measure">
        <div className="hub-meta-strip">
          <span><b>decided</b> {row.decided_at || ""}</span>
          {m.status_before ? <span><b>was</b> {m.status_before}</span> : null}
        </div>
        {m.comment ? <div><div className="hub-block-label">mark</div><div className="hub-block-text">{m.comment}</div></div> : null}
        {row.comment ? <div><div className="hub-block-label">his words</div><div className="hub-block-text">{row.comment}</div></div> : null}
      </div>
    );
  }

  // the body mounts on first open: a closed <details> still renders its children, which would fetch every snapshot
  function HistRow({ r }) {
    const [seen, setSeen] = useState(false);
    return (
      <details className="wb-hist" onToggle={(e) => { if (e.currentTarget.open) setSeen(true); }}>
        {r.kind === "mark"
          ? <summary>{r.build_slug}<span className="wb-hist-sub">{`mark ${r.choice || ""}`}</span><VerdictPill v={r.verdict} />{" "}<span>{r.decided_at || ""}</span></summary>
          : <summary>{`${r.kind} · ${r.build_slug} `}<VerdictPill v={r.verdict} />{" "}<span>{r.decided_at || ""}</span>{whyDropped(r) ? <span className="wb-hist-sub">{whyDropped(r)}</span> : null}</summary>}
        {seen ? (r.kind === "mark" ? <MarkSnapshot row={r} /> : <Snapshot row={r} />) : null}
      </details>
    );
  }

  // global history: every ledger row newest first, each expandable to its snapshot
  function HistoryView({ rows }) {
    return (
      <PlateCard title="history" sum={`${rows.length} decisions`}>
        {rows.length ? rows.map((r) => <HistRow r={r} key={r.id || r.seq + r.build_slug + r.decided_at} />) : "no decisions yet"}
      </PlateCard>
    );
  }

  // the rows about the open step. An interview with answers still owed counts his answers only: a sign-off
  // from an earlier round read "approved" over the question it was asking
  function aboutStep(rows, step) {
    if (!step) return rows;
    const kinds = step.kind !== "interview" ? [step.kind] : interviewClosed(step) ? ["topic", "interview"] : ["topic"];
    return rows.filter((x) => kinds.includes(x.kind) && x.doc_path === step.path);
  }

  // this build's decision log: ledger rows naming the build, one of its steps' slugs or paths
  // collapsed it shows only the newest decision about the open step (rows arrive newest first); the head toggles the rest
  function DecisionLog({ rows, step }) {
    const [open, setOpen] = React.useState(false);
    const top = aboutStep(rows, step)[0], rest = rows.filter((r) => r !== top);
    const more = rest.length > 0;
    return (
      <section className={`hub-plate-card wb-log${more && !open ? " is-short" : ""}`}>
        <div className="hub-section-head">
          <span className="hub-section-head-t">Decision log</span>
          {more ? (
            <button type="button" className="hub-btn wb-log-toggle" aria-expanded={String(open)} onClick={() => setOpen(!open)}>
              {open ? "latest only" : `show all ${rows.length}`}
            </button>
          ) : <span className="hub-section-head-sum">{rows.length || ""}</span>}
        </div>
        {top ? <LogRow r={top} /> : <div className="wb-rail-row hub-block-text">{rows.length ? "nothing decided here yet" : "nothing decided yet"}</div>}
        <HubCollapse open={open}>{rest.map((r, i) => <LogRow r={r} key={i} />)}</HubCollapse>
      </section>
    );
  }

  // which set a build log row is about: the log holds every set's clicks side by side
  function setName(r) {
    if (r.kind !== "design") return "";
    const s = (S.cur && buildOf(S.cur.slug)?.steps || []).filter((d) => d.path === r.doc_path)[0];
    return s ? s.title || s.slug : r.build_slug;
  }

  // what he picked: an option's letter, or an interview answer by its topic's title (the ledger holds its key)
  function chosen(r) {
    if (!r.choice || r.kind === "mark" || r.kind === "checklist") return "";
    if (r.kind !== "topic") return ` · picked ${r.choice}`;
    const t = (S.docs[UI.interviewUrl(r.build_slug)]?.topics || []).find((x) => x.key === r.choice);
    return t ? ` · ${t.title}` : "";
  }

  function LogRow({ r }) {
    return (
      <div className="wb-rail-row">
        <div className="wb-rail-head"><span className="wb-rail-kind">{r.kind === "mark" ? `mark ${r.choice || ""}` : r.kind}</span><VerdictPill v={r.verdict} /></div>
        {setName(r) ? <div className="wb-rail-when">{setName(r)}</div> : null}
        <div className="wb-rail-when">{when(r.decided_at) + chosen(r)}</div>
        {r.comment ? <div className="wb-rail-said">{r.comment.replace(/^title: /, "")}</div> : null}
      </div>
    );
  }

  // half-browser form of the log: the newest decision as the header card's bottom strip, opening into a
  // dropdown over the cards with every decision (CSS shows it only where the rail column is gone)
  // the strip speaks for the open step only: it once showed the build's newest click with no set named, so a
  // set waiting for his pick read "abandoned" from its neighbour (his 2026-12-22 send-back)
  function HeadLog({ rows, step }) {
    if (!rows.length) return null;
    const mine = aboutStep(rows, step);
    const r = mine[0];
    if (!r) return null;
    return (
      <details className="wb-head-log">
        <summary>
          <span className="wb-head-log-l">Last decision</span>
          <span className="wb-rail-kind">{r.kind}</span>
          <VerdictPill v={r.verdict} />
          <span className="wb-head-log-when">{when(r.decided_at) + chosen(r) + (whyDropped(r) ? ` · ${whyDropped(r)}` : "")}</span>
          {mine.length > 1 ? <span className="wb-head-log-n">{`all ${mine.length}`}</span> : null}
        </summary>
        <div className="wb-head-log-list">{mine.map((x, i) => <LogRow r={x} key={i} />)}</div>
      </details>
    );
  }

  const Bars = ({ n }) => Array.from({ length: n }, (_, i) => <span className="wb-skel-bar" key={i}></span>);

  // nothing selected: a general placeholder that fills the column (mark 224744 #2)
  function IdleCards() {
    return (
      <section className="hub-plate-card wb-idle">
        <svg className="wb-idle-g" viewBox="0 0 48 48" aria-hidden="true"><rect x="8" y="8" width="32" height="32" rx="6" /><path d="M16 18 H32 M16 24 H32 M16 30 H25" /></svg>
        <div className="wb-empty-t">Nothing open</div>
        <div className="wb-empty-x">Pick a build, a walk-through or a history entry from the list to open it here.</div>
      </section>
    );
  }
  function IdleRail() {
    return (
      <section className="hub-plate-card wb-log">
        <div className="hub-section-head"><span className="hub-section-head-t">Decision log</span></div>
        {[0, 1, 2].map((i) => <div className="wb-rail-row wb-skel" key={i}><Bars n={2} /></div>)}
      </section>
    );
  }

  // ── stage track model and order lock ─────────────────────────────────────

  /* One stage per step in build order, plus a hollow disabled plan stage when a spec has no
     plan file yet (the plan is still owed). */
  function stagesOf(b) {
    const out = []; let clear = true;
    b.steps.forEach((s) => {
      if (s.kind === "interview") {
        const c = interviewClosed(s);
        out.push({ key: "interview", label: "interview", step: s, done: c, closed: c,
          sub: c ? "approved" : s.error ? "malformed" : `${s.open} left` });
        clear = clear && c;
        return;
      }
      if (s.kind === "checklist") {
        const a = s.verdict === "approved";
        out.push({ key: "checklist", label: "checklist", step: s, done: a, closed: a, sub: a ? "approved" : clear ? "waiting on you" : "locked" });
        clear = clear && a;
        return;
      }
      const lastRow = latestRow(s.kind, s.path), last = lastRow?.verdict;
      // sent back and reworked since: his again, by the same rule as the Waiting on you list
      const v = last === "sent_back" && waitsOnHim(s.kind, s) ? null : last;
      // a riding spec is no stop of its own: the plan's click approves it (one sign-off per build)
      const rides = s.rides;
      // not closed (no tick until the click), but never a stop: it neither locks later steps nor is "now"
      const done = v === "approved", closed = isClosed(v, s.kind);
      const sub = done ? "approved"
        : rides ? "approve it on the plan"
        : v === "sent_back" ? "sent back" : v === "abandoned" ? "dropped" : v === "not_applicable" ? "not needed"
        : s.blocked || s.ready === false ? "not ready" : clear ? "waiting on you" : "locked";
      clear = clear && (closed || rides);
      out.push({ key: s.key, label: s.kind === "design" ? (s.title || s.slug) : s.key, step: s, done: done, closed: closed, rides: rides, sub: sub, why: whyDropped(lastRow) });
    });
    if (b.steps.some((s) => s.kind === "spec") && !b.steps.some((s) => s.kind === "plan")) {
      out.push({ key: "plan", label: "plan", disabled: true, done: false, sub: "not written yet" });
    }
    if (b.steps.some((s) => s.kind === "interview" && s.ikind !== "grading") && !b.steps.some((s) => s.kind === "spec")) {
      out.push({ key: "spec", label: "spec", disabled: true, done: false, sub: "not written yet" });
    }
    const now = out.filter((x) => !x.closed && !x.rides)[0];
    if (now) now.now = true;
    return out;
  }

  function defaultStage(stages) {
    const open = stages.filter((x) => !x.disabled);
    return (open.filter((x) => !x.closed && !x.rides)[0] || open[open.length - 1])?.key;
  }

  /* The track is spec, options, plan, minus any the build has none of. Every option set sits
     under options, and the build head's arrows step through them. */
  const GROUPS = [["interview", "Interview"], ["checklist", "Checklist"], ["options", "Options"], ["spec", "Spec"], ["plan", "Plan"]];  // options before spec (2026-12-07)
  function groupOf(st) { return st.key === "interview" || st.key === "checklist" || st.key === "spec" || st.key === "plan" ? st.key : "options"; }

  function groupSummary(members) {
    const open = members.filter((x) => !x.disabled), n = open.length;
    if (!n) return { disabled: true, sub: members.length ? members[0].sub : "none" };
    const done = open.filter((x) => x.done).length, closed = open.filter((x) => x.closed).length;
    // the stage a click opens: the one already open, else the first still waiting, else the first
    const to = open.filter((x) => !x.closed)[0] || open[0];
    const sub = n === 1 ? open[0].sub : done === n ? `${n} sets approved` : closed === n ? `${n} sets closed` : `${n} sets, ${n - closed} open`;
    return { to: to.key, done: closed === n, closed: closed, n: n, now: members.some((x) => x.now), sub: sub };
  }

  /* The build head's chips: approved steps, the one step waiting on him, and send-backs with Claude. */
  function headCounts(open) {
    return { done: open.filter((x) => x.done).length, waiting: open.filter((x) => x.sub === "waiting on you").length,
      back: open.filter((x) => x.sub === "sent back").length };
  }

  // ── grouping ─────────────────────────────────────────────────────────────

  // finished-ness of a step's verdict; the lowest-ranked step gives the row's pip
  const RANK = { none: 0, sent_back: 1, abandoned: 2, approved: 3, not_applicable: 3 };
  const PIP = { none: "is-waiting", sent_back: "is-sent-back", abandoned: "is-abandoned", approved: "is-approved", not_applicable: "is-approved" };

  // waiting on him: nothing decided yet
  // biome-ignore lint/correctness/noUnusedVariables: tests/inbox.selftest.js and test_workbench_live.py lift it by name
  function isWaiting(v) { return !v; }

  /* An inbox doc waits on him when it has no verdict, or it was sent back (a fork included) and
     its files changed since: the rework is done and the next round is his. */
  function waitsOnHim(kind, d) {
    const row = latestRow(kind, d.path);
    if (!row) return true;
    return row.verdict === "sent_back" && !!d.sha256 && !!row.doc_sha256 && d.sha256 !== row.doc_sha256;
  }

  function groupBuilds() {
    const by = {}, order = [];
    function get(slug) {
      if (!by[slug]) { by[slug] = { slug: slug, title: "", spec: null, plan: null, interview: null, checklist: null, sets: [], times: [] }; order.push(slug); }
      return by[slug];
    }
    function step(key, kind, d) {
      // rides and also are the server's answer (api.riding_spec): the page never works out which spec rides
      return { key: key, kind: kind, path: d.path, slug: d.slug, title: d.title, verdict: badgeFor(kind, d.path), blocked: d.blocked || null,
        sha256: d.sha256 || null, ready: d.ready !== false,
        rides: !!d.rides, also: d.also || null };
    }
    // a malformed file lists with open null and an error string; it stays a step so the build shows it
    (S.interviews || []).forEach((d) => {
      const b = get(d.slug);
      b.interview = { key: "interview", kind: "interview", path: d.path, slug: d.slug, title: d.title, open: d.open == null ? null : d.open,
        total: d.total, sha256: d.sha256 || null, points_open: d.points_open == null ? null : d.points_open, error: d.error || null, ikind: d.kind || null };
      b.times.push((d.mtime || 0) * 1000);
    });
    // a move checklist is a build of one step; approved = the ledger holds an Approve of the list's current hash (server `approved`)
    (S.checklists || []).forEach((d) => {
      const b = get(d.slug);
      b.checklist = { key: "checklist", kind: "checklist", path: d.path, slug: d.slug, title: d.title, verdict: d.approved ? "approved" : null };
      b.times.push((d.mtime || 0) * 1000);
    });
    // newest first: the first doc per slug is the build's (a re-dated spec)
    S.specs.forEach((d) => { const b = get(d.slug); b.spec = b.spec || step("spec", "spec", d); b.times.push(stamp(d.date)); });
    S.plans.forEach((d) => { const b = get(d.slug); b.plan = b.plan || step("plan", "plan", d); b.times.push(stamp(d.date)); });
    // the chain reads oldest first by when each set joined the build (its build.txt time), so a rebuild,
    // which rewrites the cards and not build.txt, no longer sends a set to the end and locks it
    S.options.slice().sort((a, z) => (a.joined || a.mtime) - (z.joined || z.mtime))
      .forEach((d) => { get(d.build || d.slug).sets.push(step(d.slug, "design", d)); });
    // a numbered slug (liquid-03-pills) keeps its place by number, after the unnumbered sets
    function setNo(s) { const m = /-(\d+)-/.exec(s.slug); return m ? +m[1] : -1; }
    order.forEach((slug) => { by[slug].sets.sort((a, z) => setNo(a) - setNo(z)); });

    S.builds = order.map((slug) => {
      const b = by[slug];
      // options come before the spec: the spec is written from the picks and signed off with the plan (his order, 2026-12-07)
      const steps = [].concat(b.interview || [], b.checklist || [], b.sets, b.spec || [], b.plan || []);
      const title = (b.spec || b.plan || b.sets[0] || b.interview || b.checklist)?.title || slug;
      const slugs = {}, paths = {};
      slugs[slug] = 1;
      steps.forEach((s) => { slugs[s.slug] = 1; paths[s.path] = 1; });
      // newest = latest of the build's doc dates and any ledger time touching it: options carry no date of their own
      Object.keys(paths).forEach((p) => { b.times.push(ledger().path.get(p) || 0); });
      Object.keys(slugs).forEach((s) => { b.times.push(ledger().slug.get(s) || 0); });
      // a spec with no plan file yet still owes one: count it so the row reads 1/2, not a finished 1/1
      return { slug: slug, title: title, steps: steps, planDue: !!b.spec && !b.plan, specDue: !!b.interview && b.interview.ikind !== "grading" && !b.spec,
        newest: Math.max.apply(null, b.times.concat(0)) };
    }).filter((b) => b.steps.length);
  }

  function buildOf(slug) { return S.builds.filter((x) => x.slug === slug)[0]; }

  // ── build list ───────────────────────────────────────────────────────────

  function pipOf(b) {
    let worst = b.planDue || b.specDue ? "none" : "approved";
    // an abandoned step that a later approved step replaced is history, not a failure (his call 2026-11-19)
    const last = b.steps.map(stepV).lastIndexOf("approved");
    b.steps.forEach((s, i) => { const v = stepV(s) || "none"; if (v === "abandoned" && i < last) return; if ((RANK[v] == null ? 0 : RANK[v]) < RANK[worst]) worst = RANK[v] == null ? "none" : v; });
    return PIP[worst];
  }

  // the doc kind is already the stage track's job: "Hub mark mode — design" reads "Hub mark mode"
  function shortTitle(t) {
    return String(t || "").replace(/\s*(?:[—–:-]\s*)?(?:design(?: spec)?|spec|implementation plan|plan|interview)$/i, "").trim() || t;
  }

  /* Haiku's 2-4 word name for a build (names.py, cached server-side); the trimmed title
     until it lands or when there is no key. */
  function nameOf(b) { return S.names[b.title] || shortTitle(b.title); }

  /* The inbox: one row per thing waiting on him, newest first. Pure over S (specs, plans, options,
     marks, names, history) so inbox.selftest.js can lift it. Spec and plan rows read the build name
     off S.builds; an option set with no build.txt is a one-off and opens as its own build. */
  function inboxRows() {
    const rows = [];
    function name(slug) {
      const b = S.builds.filter((x) => x.slug === slug)[0];
      return b ? nameOf(b) : slug;
    }
    // the order lock keeps a step shut until every earlier one is closed: one row per chain, its first open step
    // a riding spec (the server's `rides`, api.riding_spec) is no stop and has no row of its own
    function isNext(slug, path) {
      const b = S.builds.filter((x) => x.slug === slug)[0];
      const first = b && (b.steps || []).filter((s) => s.kind === "interview" ? !interviewClosed(s) : !isClosed(badgeFor(s.kind, s.path), s.kind) && !s.rides)[0];
      return !first || first.path === path;
    }
    (S.interviews || []).forEach((d) => {
      if (!(d.open > 0)) return;
      const n = name(d.slug);
      rows.push({ key: `build:${d.slug}:interview`, source: "build", kind: "answer", verb: "Answer",
        object: `the ${n} interview, ${d.open} left`, tag: n, time: (d.mtime || 0) * 1000, open: { build: d.slug, step: "interview" } });
    });
    (S.checklists || []).forEach((d) => {
      if (d.approved) return;
      rows.push({ key: `build:${d.slug}:checklist`, source: "build", kind: "check", verb: "Approve", object: `the ${d.title}, ${d.n} items`,
        tag: name(d.slug), time: (d.mtime || 0) * 1000, open: { build: d.slug, step: "checklist" } });
    });
    [["spec", S.specs], ["plan", S.plans]].forEach((g) => {
      g[1].forEach((d, i) => {
        // groupBuilds keeps the newest doc per slug (a re-dated spec); only that one is a row
        if (g[1].some((o, j) => j < i && o.slug === d.slug)) return;
        if (d.blocked || d.rides || !waitsOnHim(g[0], d) || !isNext(d.slug, d.path)) return;
        const n = name(d.slug);
        rows.push({ key: `build:${d.slug}:${g[0]}`, source: "build", kind: "sign-off", verb: "Sign off",
          object: `the ${n} ${d.also ? "spec and plan" : g[0]}`, tag: n, time: d.mtime ? d.mtime * 1000 : stamp(d.date), open: { build: d.slug, step: g[0] } });
      });
    });
    S.options.forEach((d) => {
      const one = d.cards === 1, oneoff = !d.build, slug = d.build || d.slug;
      // a set Claude is still building has no ready stamp yet: no row until it does
      if (d.ready === false || !waitsOnHim("design", d) || !isNext(slug, d.path)) return;
      rows.push({ key: `${oneoff ? "oneoff" : "build"}:${slug}:${d.slug}`, source: oneoff ? "oneoff" : "build",
        kind: one ? "check" : "pick", verb: one ? "Check" : "Pick", object: shortTitle(d.title),
        tag: oneoff ? "One-off" : name(slug), time: (d.mtime || 0) * 1000, open: { build: slug, step: d.slug } });
    });
    (S.marks || []).forEach((m) => {
      const w = waitingOf(m);
      if (!(w > 0)) return;
      const s = m.session, t = new Date(sessionStart(s));
      const h = t.getHours();
      rows.push({ key: `mark:${s}:walk`, source: "mark", kind: "check", verb: "Check",
        object: `${w} mark${w === 1 ? "" : "s"}`,
        tag: `Marks, ${h % 12 || 12}:${String(t.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`,
        time: t.getTime(), open: { walk: s } });
    });
    return rows.sort((a, z) => z.time - a.time || (a.key < z.key ? -1 : a.key > z.key ? 1 : 0));
  }

  // the empty inbox says so, unless a load failed: then the list may be short and the line says that instead
  function inboxEmptyLine(failed) {
    return failed.length ? `couldn't load ${failed.join(", ")}, list may be incomplete` : "nothing waiting on you";
  }

  /* Row keys: `<source>:<slug>:<step>` for inbox rows, `build:<slug>` for build rows, `mark:<session>:walk`
     for a marks session. S.visible holds them in draw order: the inbox first, then the rest, each key once. */
  function visibleKeys(rows, rest) {
    const seen = new Set();
    return rows.map((r) => r.key).concat(rest.map((o) => (o.session ? `mark:${o.session}:walk` : `build:${o.slug}`)))
      .filter((k) => !seen.has(k) && seen.add(k));
  }

  // "40m", "3h", "yest.", then the date
  function ageOf(t) {
    if (!t) return "";
    const m = Math.round((Date.now() - t) / 6e4);
    if (m < 1) return "now";
    if (m < 60) return `${m}m`;
    if (m < 1440) return `${Math.floor(m / 60)}h`;
    const d = dayOf(t);
    return d === "Yesterday" ? "yest." : d;
  }

  // treatment B: the verb carries the kind, source and age sit under it
  // the rows are memo and take plain values only: a redraw touches the rows that changed, not all 240
  const InboxRow = memo(function InboxRow({ k, verb, object, meta, active, stop }) {
    return (
      <div className={`hub-e3p-entry wb-ask${active ? " active" : ""}`} role="option" aria-selected={String(active)}
           tabIndex={stop ? 0 : -1} data-key={k} title={`${verb} ${object}`}
           onClick={() => { UI.pressRow(k); }}>
        <span className="hub-e3p-entry-mark"><span className="wb-pip is-waiting"></span></span>
        <span className="wb-ask-2l">
          <span className="hub-e3p-entry-t"><b className="wb-ask-verb">{verb}</b>{` ${object}`}</span>
          <span className="wb-ask-meta">{meta}</span>
        </span>
      </div>
    );
  });

  const BuildRow = memo(function BuildRow({ slug, title, name, pip, signed, total, active, stop }) {
    return (
      <div className={`hub-e3p-entry${active ? " active" : ""}`} role="option" aria-selected={String(active)}
           tabIndex={stop ? 0 : -1} data-key={`build:${slug}`} title={title}
           onClick={() => { UI.pressRow(`build:${slug}`); }}>
        {/* a build row is never waiting on him (that is an inbox row), so an undecided step is pending: its own pip, not the inbox blue (mark 053022 #3) */}
        <span className="hub-e3p-entry-mark"><span className={`wb-pip ${pip === "is-waiting" ? "is-pending" : pip}`}></span></span>
        <span className="hub-e3p-entry-t">{name}</span>
        <span className="hub-e3p-entry-v"><span className={`hub-pill${signed < total ? " hub-pill--filled" : ""}`}>{`${signed}/${total}`}</span></span>
      </div>
    );
  });

  // fixed marks still to answer: the server's count less the answers held in their undo window
  function waitingOf(m) { return Math.max(0, (m.waiting || 0) - Object.keys(S.markHeld || {}).filter((k) => k.startsWith(`${m.session}:`)).length); }

  // session names start YYYY-MM-DD-HHMMSS, read as local time
  function sessionStart(s) { return new Date(`${s.slice(0, 10)}T${s.slice(11, 13)}:${s.slice(13, 15)}`).getTime(); }

  // a marks session whose marks are all still on Claude; the ones with something to check are inbox rows
  const MarksRow = memo(function MarksRow({ s, day, open, active, stop }) {
    const when = `${day}, ${new Date(sessionStart(s)).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
    return (
      // opens in place like the other rows; a link here reloaded the whole page (every build, set and the ledger)
      <div className={`hub-e3p-entry${active ? " active" : ""}`} role="option" aria-selected={String(active)} title={s}
           tabIndex={stop ? 0 : -1} data-key={`mark:${s}:walk`}
           onClick={() => { UI.pressRow(`mark:${s}:walk`); }}>
        <span className="hub-e3p-entry-mark"><span className="wb-pip is-pending"></span></span>
        <span className="hub-e3p-entry-t">{when}</span>
        <span className="hub-e3p-entry-v"><span className="hub-pill">{`${open} open`}</span></span>
      </div>
    );
  });

  /* "Waiting on you" first and always (one row per waiting item), then "Pending": marks sessions and
     unfinished builds that are on Claude, then "Completed": fully signed builds, newest first with day
     dividers. Sets S.visible (arrow keys and the phone bar walk it) and S.active (the drawn row: the inbox
     row he opened while that step is open, else the build's row); the active row is the one tab stop, else the first. */
  function BuildList() {
    const [, tick] = useReducer((x) => x + 1, 0);   // the list by itself, for a press; App redraws it with the rest
    UI.redrawList = tick;
    const q = S.q.trim().toLowerCase();
    const hit = (t) => !q || t.toLowerCase().indexOf(q) >= 0;
    const inbox = inboxRows().filter((r) => hit(`${r.object} ${r.tag}`));
    const asked = new Set(inbox.map((r) => r.open.build).filter(Boolean));
    const marks = q ? [] : (S.marks || []).filter((m) => !waitingOf(m) && m.open > 0).map((m) => ({ session: m.session, newest: sessionStart(m.session), m: m }));
    const builds = S.builds.filter((b) => hit(b.title) || hit(b.slug));
    // finished steps count (api.py _SET_DONE): an abandoned set sat in Pending forever
    const done = (b) => !b.planDue && !b.specDue && b.steps.every((s) => isFinished(stepV(s)));
    // a build with a step waiting on him already has its inbox row
    const pending = builds.filter((b) => !done(b) && !asked.has(b.slug)).concat(marks).sort((a, b) => b.newest - a.newest);
    const completed = builds.filter(done).sort((a, b) => b.newest - a.newest);
    const rest = pending.concat(completed);
    S.visible = visibleKeys(inbox, rest);
    const cur = S.cur, walking = new URLSearchParams(location.search).get("walk");
    const opened = inbox.filter((r) => r.key === S.rowKey && cur && r.open.build === cur.slug && r.open.step === cur.key)[0];
    S.active = walking ? `mark:${walking}:walk` : opened ? opened.key : cur ? `build:${cur.slug}` : null;
    // the row he just pressed is lit a frame before its page is drawn (UI.pressRow)
    if (S.pressed) S.active = S.pressed;
    const stop = S.visible.indexOf(S.active) >= 0 ? S.active : S.visible[0];
    const out = [{ head: "Waiting on you", n: inbox.length }];
    // before the first load lands an empty inbox means "not read yet", never "nothing waiting" (sweep 2026-12-07, C8)
    if (!inbox.length && !q && S.loaded) out.push({ quiet: inboxEmptyLine(S.failed || []) });
    inbox.forEach((r) => { out.push({ r }); });
    if (pending.length) out.push({ head: "Pending", n: pending.length });
    pending.forEach((o) => { out.push(o.session ? { m: o.m } : { b: o }); });
    if (completed.length) out.push({ head: "Completed" });
    let last = null;
    completed.forEach((o) => {
      const d = dayOf(o.newest);
      if (d !== last) { out.push({ day: d, key: d }); last = d; }
      out.push(o.session ? { m: o.m } : { b: o });
    });
    return out.map((o) => o.head
      ? <div className="hub-e3p-group" role="presentation" key={`g${o.head}`}><span className="hub-e3p-group-n">{o.head}</span>{o.n ? <span className="wb-ask-n">{o.n}</span> : null}</div>
      : o.quiet ? <div className="wb-ask-none" role="presentation" key="quiet">{o.quiet}</div>
      : o.day ? <div className="wb-day" role="presentation" key={`d${o.key}`}>{o.day}</div>
      : o.r ? <InboxRow key={o.r.key} k={o.r.key} verb={o.r.verb} object={o.r.object} meta={`${o.r.tag} · ${ageOf(o.r.time)}`} active={o.r.key === S.active} stop={o.r.key === stop} />
      : o.m ? <MarksRow key={`m${o.m.session}`} s={o.m.session} day={dayOf(sessionStart(o.m.session))} open={o.m.open} active={`mark:${o.m.session}:walk` === S.active} stop={`mark:${o.m.session}:walk` === stop} />
      : <BuildRow key={`b${o.b.slug}`} slug={o.b.slug} title={o.b.title} name={nameOf(o.b)} pip={pipOf(o.b)} signed={o.b.steps.filter((s) => stepV(s) === "approved").length}
          total={o.b.steps.length + (o.b.planDue ? 1 : 0) + (o.b.specDue ? 1 : 0)} active={`build:${o.b.slug}` === S.active} stop={`build:${o.b.slug}` === stop} />);
  }

  // the list's date divider: Today, Yesterday, then "Oct 10" (with the year once it is not this year's)
  function dayOf(t) {
    if (!t) return "Undated";
    const d = new Date(t), now = new Date(), day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const ago = Math.round((day(now) - day(d)) / 864e5);
    if (ago === 0) return "Today";
    if (ago === 1) return "Yesterday";
    // one formatter each, kept: toLocaleDateString makes a new one per call
    dayOf.f = dayOf.f || [undefined, "numeric"].map((year) => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year }));
    return dayOf.f[d.getFullYear() === now.getFullYear() ? 0 : 1].format(d);
  }

  Object.assign(UI, {
    stamp, when, newestFirst, latestRow, badgeFor, VerdictPill, ActBtn, CardStrip, PlateCard, DocCards, HistoryView,
    DecisionLog, HeadLog, IdleCards, IdleRail, stagesOf, defaultStage, GROUPS, groupOf, groupSummary, headCounts, groupBuilds, buildOf, inboxRows,
    nameOf, BuildList, wrapTables,
  });
})();
