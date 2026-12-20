/* workbench body, part 2 (React): the sign-off writes (decide, option pick/fork/delete), the option-set
   cards, the stage track and carousel, the order lock and the marks walk-through. Ported from
   workbench.js lines 144-370 and 479-612 and 912-963: same DOM, classes and request bodies.
   The doc hash rides every write as rendered_sha256, exactly as the plain page sent it (the server
   passes it to store.record as expected_sha256). Needs workbench-docs.jsx first (UI.S, the cards) and
   workbench.jsx after it (UI.refresh, UI.reopen, UI.selectBuild, the mount). */
(() => {
  const UI = window.WorkbenchUI;
  const { useState, useRef, useLayoutEffect } = React;
  const { S, API, setStatus, hold, PlateCard, ActBtn, CardStrip, VerdictPill, DocCards } = UI;

  const JSON_HEADERS = { "Content-Type": "application/json" };
  const msgOf = (e) => String((e?.message) || e);

  /* mark 053022 #1: a fix note is lines, not a paragraph. "+ " gained, "- " lost or a cost, "~ " neutral (moved,
     unchanged, how it works); any other line is plain prose above the list. Drawn as one tile split in three,
     one column per kind with a count chip (his pick on Workbench set wb-what-changed, "One split tile"). */
  const NOTE_MARK = { "+": ["wb-note--pos", "gained"], "-": ["wb-note--neg", "lost"], "~": ["wb-note--neu", "neutral"] };
  // a URL in a note is a link (an option set's "pick one" link, 2026-11-13)
  const linked = (s) => s.split(/(https?:\/\/[^\s<>"]*[^\s<>".,;:!?)])/).map((p, i) =>
    i % 2 ? <a key={i} href={p} target="_blank" rel="noopener">{p}</a> : p);
  /* asks: a held mark's question is prose, not a change list, so its lines drop any +/-/~ marker and read
     as paragraphs (mark 091751 #1: a question drawn as "0 gained / 0 lost / 3 neutral"). A change list
     shows only the kinds it has. The li text sits in one span: bare text plus an <a> were two grid items,
     which pushed the link into the 12px bullet column, one character per line. */
  /* mark 054558 #1: a question whose lines are numbered "1. ..." is a pick, not prose. Those lines
     leave the note and draw as choice buttons with a note box (AskChoices); "(my pick)" or
     "(Recommended)" marks Claude's pick. The server reads them once (dashboard/numbered_choices.py) and
     sends `choices` [{n, label, text, full, rec}] with the topic or mark; nothing here parses them. */

  function AskChoices({ choices, onSend }) {
    const [pick, setPick] = useState(null);
    const [note, setNote] = useState("");
    const t = note.trim();
    return <div className="wb-pick">
      <div className="wb-pick-list" role="radiogroup" aria-label="your answer">
        {choices.map((c) => <button key={c.n} type="button" role="radio" aria-checked={pick === c.n}
          className={`hub-btn wb-pick-opt${c.rec ? " is-rec" : ""}`} onClick={() => { setPick(pick === c.n ? null : c.n); }}>
          <span className="wb-pick-n">{c.n}</span>
          <span className="wb-pick-t">{c.rec ? <span className="wb-pick-rec">Claude's pick</span> : null}{c.label ? <strong>{c.label} </strong> : null}{linked(c.text)}</span>
        </button>)}
      </div>
      <textarea className="hub-input wb-pick-note" rows={2} placeholder="notes (optional)…" value={note}
        onChange={(e) => { setNote(e.target.value); }} />
      <div className="hub-btn-row"><button type="button" className="hub-btn hub-btn--accent" disabled={pick == null && !t}
        onClick={() => { onSend(pick == null ? t : `${pick}${t ? `, ${t}` : ""}`); }}>send answer</button></div>
    </div>;
  }

  // asks: a held mark's question lines (the walk API's `ask`: choices and the "Answer 1 or 2." line gone)
  function FixNote({ label, text, asks }) {
    const lines = asks || String(text).split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const lead = [], items = { "+": [], "-": [], "~": [] };
    lines.forEach((l, i) => {
      const k = l[1] === " " ? (l[0] === "\u2212" ? "-" : l[0]) : null;
      if (items[k] && !asks) items[k].push(<li key={i}><span>{linked(l.slice(2))}</span></li>);
      else lead.push(<p key={i} className="wb-note-lead">{linked(items[k] ? l.slice(2) : l)}</p>);
    });
    const kinds = Object.entries(items).filter(([, li]) => li.length);
    return <div className="wb-fixnote"><p className="wb-note-label">{label}</p>{lead}
      {kinds.length ? <div className="wb-note">{kinds.map(([k, li]) =>
        <section key={k} className={NOTE_MARK[k][0]}>
          <p className="wb-note-chip">{`${k === "-" ? "\u2212" : k} ${li.length} ${NOTE_MARK[k][1]}`}</p>
          <ul>{li}</ul>
        </section>)}</div> : null}</div>;
  }

  /* POST an interview answer (those send at once; every other write is a server hold, UI.hold).
     fetch rejects only when no response came back: on this box that is the Hub
     restarting (other sessions restart it often; it takes ~10 s to listen again). A write that hit
     that gap used to revert with one line in the status bar, which read as the pick resetting
     (2026-11-11, league-overlay-card F). So it retries every 2 s for a minute before giving up.
     An HTTP error is an answer, never retried. */
  const RETRY_MS = 2000, RETRY_FOR_MS = 60000;

  function post(url, body, label) {
    const t0 = Date.now();
    const once = () => fetch(url, { method: "POST", headers: JSON_HEADERS, keepalive: new Blob([JSON.stringify(body)]).size < 60000, body: JSON.stringify(body) })   // Chrome refuses a keepalive over 64 KiB (198)
      .catch(() => {
        if (Date.now() - t0 >= RETRY_FOR_MS) throw new Error(`the Hub did not answer for a minute; ${label} not recorded`);
        setStatus(`the Hub is restarting; ${label} will send when it is back…`);
        return new Promise((ok) => { setTimeout(ok, RETRY_MS); }).then(once);
      });
    return once();
  }

  // ── writes ───────────────────────────────────────────────────────────────

  /* The ledger row a write will record, drawn once the Hub took it. It sits in S.pend, which every
     ledger load re-appends, until its write settles: the server's row then replaces it.
     Returns [settle, revert]; revert takes it back after an undo or a refused write. */
  function provisional(row) {
    const r = Object.assign({ seq: Number.MAX_SAFE_INTEGER, decided_at: new Date().toISOString().slice(0, 19).replace("T", " ") }, row);
    S.pend.push(r);
    S.history = S.history.concat([r]);
    UI.redraw();
    const settle = () => { S.pend = S.pend.filter((x) => x !== r); };
    return [settle, () => { settle(); S.history = S.history.filter((x) => x !== r); UI.redraw(); }];
  }

  /* A held write that draws a provisional ledger row: written -> the refresh's ledger load replaces it
     (settle runs first, so the server row takes over cleanly). */
  function holdRow(label, at, row, cmd) {
    let pv = null;
    return hold(label, cmd, () => { pv = provisional(row); return pv[1]; },
      (m) => { pv[0](); UI.refresh(at, `${label} recorded`); return m.answer || true; }, at);
  }

  function decide(doc, step, at, verdict, comment) {
    if (!doc) return;
    holdRow(verdict, at, { kind: step.kind, doc_path: step.path, build_slug: at.slug, verdict: verdict, comment: comment || null },
      () => ({ url: `${API}/decide`, body: decideBody(doc, step, verdict, comment) }));
  }

  const decideBody = (doc, step, verdict, comment) => {
    const b = { slug: step.slug, kind: step.kind, path: step.path, rendered_sha256: doc.sha256, verdict: verdict, comment: comment };
    // the spec riding on the plan (the server's `also`, api.riding_spec), named at the hash he was shown
    if (step.kind === "plan" && verdict === "approved" && step.also) b.also = step.also;
    return b;
  };

  // the cards a delete or fork drops leave the grid once the Hub took it; the returned function puts them back
  function hideCards(letters) {
    const els = letters.map((L) => document.getElementById(`opt-${L.toLowerCase()}`)).filter(Boolean);
    els.forEach((el) => { el.hidden = true; });
    return () => { els.forEach((el) => { el.hidden = false; }); };
  }

  function idxOf(L) { return /^\d+$/.test(L) ? +L - 1 : L.charCodeAt(0) - 65; }
  /* letters are positions in the render he clicked on, and every check runs against that render's hash
     (set.sha256): a landed delete or fork reopens the set, so a click never carries stale letters. The
     titles let the Hub refuse a letter that no longer names the card he clicked. */
  const titlesOf = (set, letters) => (set.titles ? letters.map((L) => set.titles[idxOf(L)] || "") : null);

  /* Resolves to the folder's new hash, or null when refused or undone. A second delete on this set while
     one waits joins it on the Hub: one row, settling both. drawn() runs after the cards are hidden. */
  function deleteCards(set, at, letters, drawn) {
    set.pending = (set.pending || 0) + 1;
    return hold(`delete ${letters.join(", ")}`,
      () => ({ url: `${API}/option/delete`, body: { set: set.slug, letters, titles: titlesOf(set, letters), sha256: set.sha256 } }),
      () => { const back = hideCards(letters); if (drawn) drawn(); return back; },
      (m) => { set.sha256 = m.answer.after; return m.answer.after; }, at)
      .then((sha) => { set.pending--; return sha; });
  }

  function decideSet(set, at, verdict, comment, choice) {
    const t = choice && titlesOf(set, [choice]);
    holdRow(choice ? `pick ${choice}` : verdict, at,
      { kind: "design", doc_path: set.path, build_slug: at.slug, verdict: verdict, comment: comment || null, choice: choice || null },
      () => ({ url: `${API}/decide`, body: Object.assign(setBody(set, verdict, comment, choice), t?.[0] ? { title: t[0] } : {}) }));
  }

  const setBody = (set, verdict, comment, choice) => ({ slug: set.slug, kind: "design", path: set.path,
    rendered_sha256: set.sha256, verdict: verdict, comment: comment, choice: choice });

  // ── step fetches and the order lock ──────────────────────────────────────

  /* A step's current document or option set, memoised per stage open so the track,
     the lock and the card share one request each. A failure is not kept, so retry refetches. */
  function fetchStep(s) {
    const memo = S.memo;
    if (s.kind === "interview" && s.error) return Promise.resolve(null);  // malformed: the card names s.error
    if (memo[s.key]) return memo[s.key];
    const url = s.kind === "interview" ? `${API}/interview?build=${encodeURIComponent(s.slug)}` : s.kind === "checklist" ? `${API}/checklist?slug=${encodeURIComponent(s.slug)}` : s.kind === "design" ? `${API}/option?set=${encodeURIComponent(s.key)}` : `${API}/doc?path=${encodeURIComponent(s.path)}`;
    return (memo[s.key] = fetch(url).then((r) => {
      if (!r.ok) throw new Error(s.key);
      return r.json();
    }).catch((e) => { delete memo[s.key]; throw e; }));
  }

  function fetchLedger() {
    const memo = S.memo;
    return memo["#ledger"] || (memo["#ledger"] = fetch(`${API}/history`).then((r) => {
      if (!r.ok) throw new Error("history");
      return r.json();
    }).then((rows) => { S.history = (rows || []).concat(S.pend); }).catch((e) => { delete memo["#ledger"]; throw e; }));
  }

  /* Order lock: unlocked only when every earlier step is closed, picked or abandoned (an approval is final, edits
     after it do not relock). A ledger fetch that fails keeps it locked (the server never checks
     earlier steps, so missing data must not open it). */
  function lockFor(b, step) {
    // by path, not identity: a reload (loadAll, every 15 s and after each click) rebuilds b.steps, so a stage's
    // older step object is not in it; indexOf gave -1, slice(0, -1) took the step itself, and the set read
    // "pick an option on <this set> first" with every button grey (2026-12-09, home-modules)
    const at = b.steps.findIndex((s) => s.path === step.path);
    if (at < 0) return Promise.resolve({ locked: true, note: "step gone · reload" });
    const before = b.steps.slice(0, at);
    return fetchLedger().then(() => {
      for (const s of before) {
        if (s.kind === "interview") { if (!UI.interviewClosed(s)) return { locked: true, note: "answer the interview first" }; continue; }
        if (s.kind === "spec" && s.rides) continue;  // the server says it rides on the plan's click (api.riding_spec)
        const note = s.kind === "design" ? `pick an option on "${s.title || s.slug}" first` : `approve the ${s.key} first`;
        if (!UI.isClosed(UI.latestRow(s.kind, s.path)?.verdict, s.kind)) return { locked: true, note: note };
      }
      return { locked: false, note: "" };
    }, () => ({ locked: true, failed: true, note: "couldn't check the earlier steps" }));
  }

  // ── option-set cards ─────────────────────────────────────────────────────

  function letter(i) { return i < 26 ? String.fromCharCode(65 + i) : String(i + 1); }

  /* The rig chassis: a set's options.html carries bare cards; the page letters
     them in document order and adds the Focus and Pick buttons, so a run never
     hand-writes them. A Pick is a design row with choice = the letter, bound to
     the manifest hash of the whole folder the server sent with this render.
     The cards are server markup, so they are decorated in place after mount and wired with native
     listeners, as the plain page did; React owns the plate, the buttons and the strip. */
  /* a preview tab bar sits right before its .lgx-row; each tab names its frame's kind (desk, full,
     phone), never its place, since live cards carry a Desktop full copy that still cards lack.
     Shows that frame and marks its tab; false when this bar has no such frame. */
  function showFrame(bar, kind) {
    const tabs = Array.prototype.slice.call(bar.children), k = tabs.findIndex((b) => b.dataset.lgx === kind);
    if (k < 0) return false;
    const frames = Array.prototype.filter.call(bar.nextElementSibling.children, (c) => c.matches(".lgx-desk, .lgx-full, .lgx-phone"));
    frames.forEach((f, i) => { f.hidden = i !== k; });
    tabs.forEach((b, i) => { b.setAttribute("aria-selected", String(i === k)); });
    return true;
  }

  // state tabs: one .lgx-row[data-state] at a time; a name the card lacks falls back to its first state.
  // Returns false when it fell back. Buttons carry data-st, never data-state (the rows hold stills a click must not match).
  function setState(opt, name) {
    const rows = Array.prototype.slice.call(opt.querySelectorAll(".lgx-row[data-state]"));
    if (rows.length < 2) return true;
    const hit = rows.some((r) => r.dataset.state === name);
    const use = hit ? name : rows[0].dataset.state;
    rows.forEach((r) => {
      r.hidden = r.dataset.state !== use;
      const b = r.previousElementSibling;
      if (b?.matches(".wb-lgx-tabs")) b.hidden = r.hidden;
    });
    Array.prototype.forEach.call(opt.querySelectorAll(".wb-state-tabs [data-st]"), (b) => { b.setAttribute("aria-selected", String(b.dataset.st === use)); });
    return hit;
  }
  const stateOf = (opt) => { const t = opt.querySelector(".wb-state-tabs [aria-selected=true]"); return t ? t.dataset.st : ""; };

  // Changes only: the frame view lives in wb-stage.js (shared with the drawer); see focusFrame there
  function focusFrame(fr) { window.WBStage.focusFrame(fr); }

  function OptionCards({ set, step, st, at, locked: orderLocked, lockNote }) {
    const strip = UI.useStrip(["back"]);
    const bodyRef = useRef(null);
    const totalRef = useRef(0);
    const pickedRef = useRef(undefined);
    if (pickedRef.current === undefined) {
      let picked = null;
      S.history.forEach((r) => {
        // only an approval is a pick: a send-back on a review card read "approved" and locked it
        if (r.kind === "design" && r.verdict === "approved" && r.doc_path === set.path &&
            (!picked || r.seq > picked.seq)) picked = r;
      });
      pickedRef.current = picked;
    }
    const picked = pickedRef.current;
    // an approval is final: a picked set takes no fork, delete, send back or second pick
    // a closed set is finished too: a send-back there reaches no one (2026-11-13, hub-notify-stacks)
    const closed = !!UI.latestRow && UI.isClosed(UI.latestRow("design", set.path)?.verdict, "design");
    // picked in the drawer or another tab, still held: no second pick here (run 10 finding 88)
    const heldHere = UI.heldBy(`set:${set.slug}`);
    const locked = orderLocked || !!picked || closed || heldHere;
    const lockRef = useRef(locked);
    lockRef.current = locked;
    // one card is a before/after review, not a choice: no letters, ticks, fork or delete, just approve / send back
    const review = (set.options.match(/<article class="opt\b/g) || []).length === 1;
    const htmlRef = useRef(null);
    if (htmlRef.current === null) {
      htmlRef.current = "<style>" + set.styles + "</style>" +
        '<div class="wb-rig' + (review ? " wb-review" : " wb-focus-set") + '">' + set.head + (set.mark || "") + '<div class="wb-grid" id="optGrid">' + set.options + "</div></div>";
    }
    const pickA = () => {
      const h = grid().querySelector(".opt h2");
      if (!lockRef.current) decideSet(set, at, "approved", h ? `title: ${h.textContent.replace(/\s+/g, " ").trim()}` : null, "A");
    };

    const grid = () => bodyRef.current.querySelector("#optGrid");
    // the letters still in the set (a card a held delete hides is gone), by letter, never DOM order
    const kept = () => Array.prototype.filter.call(grid().querySelectorAll(".opt"), (o) => !o.hidden && !o.dataset.aside)
      .map((o) => o.dataset.letter).sort((a, b) => idxOf(a) - idxOf(b));
    const curRef = useRef(null);     // letter on screen
    const recentRef = useRef([]);    // letters shown, most recent first: the frame budget
    const asset = (p) => `${API}/option/asset?set=${encodeURIComponent(set.slug)}&path=${encodeURIComponent(p)}&v=${encodeURIComponent(set.v || "")}`;
    const cardOf = (L) => grid().querySelector(`.opt[data-letter="${L}"]`);
    const blankFrames = (o) => {
      Array.prototype.forEach.call(o.querySelectorAll("iframe.wb-live"), (fr) => {
        if (fr.dataset.on) { delete fr.dataset.on; fr.src = "about:blank"; }
      });
    };
    const syncPend = () => {
      Array.prototype.forEach.call(grid().querySelectorAll("[data-pick]"), (b) => { b.disabled = lockRef.current || set.pending > 0; });
    };

    /* Show one card, hide the rest. The new card takes the Desktop/Phone tab and Changes/Full view of the
       one left, and nothing scrolls. Frames of the 3 latest shown cards stay alive while hidden; a 4th
       shown card blanks the oldest one's frames (the lazy observer reloads them on a revisit). */
    function show(L) {
      const k = kept();
      if (!k.length) return;
      if (k.indexOf(L) < 0) L = k[0];
      const prev = curRef.current && curRef.current !== L ? cardOf(curRef.current) : null;
      Array.prototype.forEach.call(grid().querySelectorAll(".opt"), (o) => { o.classList.toggle("is-shown", o.dataset.letter === L); });
      const now = cardOf(L);
      if (prev && !prev.hidden) {
        const tab = prev.querySelector(".wb-lgx-tabs [aria-selected=true]");
        const full = prev.classList.contains("wb-full");
        if (tab) Array.prototype.forEach.call(now.querySelectorAll(".wb-lgx-tabs"), (bar) => { showFrame(bar, tab.dataset.lgx); });
        if (stateOf(prev)) setState(now, stateOf(prev));
        if (full !== now.classList.contains("wb-full")) {
          now.classList.toggle("wb-full", full);
          Array.prototype.forEach.call(now.querySelectorAll(".wb-view-tabs [data-view]"), (b) => { b.setAttribute("aria-selected", String((b.dataset.view === "full") === full)); });
          Array.prototype.forEach.call(now.querySelectorAll("iframe.wb-live"), focusFrame);
        }
      }
      curRef.current = L;
      const rec = recentRef.current;
      recentRef.current = [L].concat(rec.filter((x) => x !== L));
      recentRef.current.splice(3).forEach((x) => { blankFrames(cardOf(x)); });
      const t = now.querySelector(".opt-title");
      const lab = bodyRef.current.querySelector(".wb-optbar-t");
      if (lab) lab.textContent = `${L}${t ? ` · ${t.textContent.replace(/\s+/g, " ").trim()}` : ""} · ${k.indexOf(L) + 1} / ${k.length}`;      syncStrip();
    }
    /* Set aside: a card he is not weighing leaves the flip order (data-aside), its chip dims and moves to
       the end of the strip. Nothing is sent; titles persist in localStorage "wb-aside:<slug>" (a title no
       longer in the set is ignored; no storage means it lasts the visit). Task 5 reads kept() and
       asideLetters(). */
    const asideKey = `wb-aside:${set.slug}`;
    const asideLetters = () => Array.prototype.filter.call(grid().querySelectorAll(".opt"), (o) => o.dataset.aside && !o.hidden).map((o) => o.dataset.letter);
    function syncStrip() {
      const w = bodyRef.current?.querySelector(".wb-optstrip");
      if (!w) return;
      const n = grid().querySelectorAll(".opt").length;
      Array.prototype.forEach.call(w.children, (c) => {
        const o = cardOf(c.dataset.letter), off = !!o.dataset.aside;
        c.hidden = o.hidden;
        c.classList.toggle("is-aside", off);
        c.style.order = (off ? n : 0) + idxOf(c.dataset.letter);
        const b = c.firstChild;
        if (c.dataset.letter === curRef.current) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current");
      });
      syncBar();
    }

    /* Compare and fork-from-kept. Compare lays the kept cards (2 to 4) side by side with CSS alone on the
       existing grid (class wb-compare, kept cards get is-cmp): an iframe moved in the DOM reloads, so no
       card is ever moved. One shared view row drives every column; Task 6's check flip can reuse it
       (.wb-cmpview, applyCmpView). */
    const inCmp = () => grid().classList.contains("wb-compare");
    function syncBar() {
      const bar = bodyRef.current?.querySelector(".wb-optbar");
      if (!bar) return;
      const n = kept().length, cmp = inCmp();
      bar.querySelector("[data-cmp]").disabled = !cmp && (n < 2 || n > 4);
      bar.querySelector("[data-cmp]").setAttribute("aria-pressed", String(cmp));
      const fk = bar.querySelector("[data-forkkept]"), fp = forkPanel();
      fk.disabled = lockRef.current || !asideLetters().length || n < 1;
      if (fp && !fp.hidden) { if (fk.disabled) fp.hidden = true; else fillForkLists(fp); }
      fk.setAttribute("aria-expanded", String(!!fp && !fp.hidden));
      Array.prototype.forEach.call(bar.querySelectorAll("[data-flip]"), (b) => { b.disabled = cmp; });
    }
    function applyCmpView(lgx, full, st) {
      const cards = Array.prototype.filter.call(grid().querySelectorAll(".opt.is-cmp"), (o) => !o.hidden);
      const anyView = cards.some((o) => o.querySelector(".wb-view-tabs"));
      cards.forEach((o) => {
        let lacks = false;
        const bars = o.querySelectorAll(".wb-lgx-tabs");
        Array.prototype.forEach.call(bars, (b) => {
          if (!showFrame(b, lgx)) { showFrame(b, b.firstChild.dataset.lgx); lacks = true; }
        });
        if (!bars.length && lgx && lgx !== "desk") lacks = true;
        if (st && o.querySelector(".wb-state-tabs") && !setState(o, st)) lacks = true;
        const vt = o.querySelector(".wb-view-tabs");
        if (vt) {
          o.classList.toggle("wb-full", full);
          Array.prototype.forEach.call(vt.querySelectorAll("[data-view]"), (b) => { b.setAttribute("aria-selected", String((b.dataset.view === "full") === full)); });
          Array.prototype.forEach.call(o.querySelectorAll("iframe.wb-live"), focusFrame);
        } else if (anyView && !full) lacks = true;
        const chip = o.querySelector(".opt-cap-na");
        if (chip) chip.hidden = !lacks;
      });
      const row = bodyRef.current.querySelector(".wb-cmpview");
      Array.prototype.forEach.call(row.querySelectorAll("[data-cv]"), (b) => {
        const [k, v] = b.dataset.cv.split(":");
        b.setAttribute("aria-selected", String(k === "lgx" ? v === lgx : k === "st" ? b.dataset.cv.slice(3) === st : (v === "full") === full));
      });
    }
    function enterCompare() {
      const k = kept();
      if (k.length < 2 || k.length > 4) return;
      const g = grid(), cur = cardOf(curRef.current);
      const sel = cur.querySelector(".wb-lgx-tabs [aria-selected=true]");
      k.forEach((L) => { cardOf(L).classList.add("is-cmp"); });
      g.dataset.n = String(k.length);
      g.classList.add("wb-compare");
      const cards = k.map(cardOf);
      // one device button per frame kind any kept card has, labelled as that card's own tab
      const kinds = [];
      cards.forEach((o) => { Array.prototype.forEach.call(o.querySelectorAll(".wb-lgx-tabs [data-lgx]"), (b) => { if (!kinds.some((x) => x[0] === b.dataset.lgx)) kinds.push([b.dataset.lgx, b.textContent]); }); });
      const lgx = sel ? sel.dataset.lgx : (kinds[0] || [""])[0], full = cur.classList.contains("wb-full"), st = stateOf(cur);
      const names = [];
      cards.forEach((o) => { Array.prototype.forEach.call(o.querySelectorAll(".wb-state-tabs [data-st]"), (b) => { if (names.indexOf(b.dataset.st) < 0) names.push(b.dataset.st); }); });
      const row = bodyRef.current.querySelector(".wb-cmpview");
      row.innerHTML = (kinds.length ? '<div class="hub-tabs hub-tabs--segmented" role="tablist" aria-label="device"></div>' : "") +
        (cards.some((o) => o.querySelector(".wb-view-tabs"))
          ? '<div class="hub-tabs hub-tabs--segmented" role="tablist" aria-label="preview view"><button type="button" class="hub-tab" role="tab" data-cv="view:focus">Changes only</button><button type="button" class="hub-tab" role="tab" data-cv="view:full">Full page</button></div>' : "") +
        (names.length ? '<div class="hub-tabs hub-tabs--segmented" role="tablist" aria-label="state"></div>' : "");
      kinds.forEach(([kd, label]) => {
        const b = document.createElement("button");
        b.type = "button"; b.className = "hub-tab"; b.setAttribute("role", "tab"); b.dataset.cv = `lgx:${kd}`; b.textContent = label;
        row.firstChild.appendChild(b);
      });
      names.forEach((n) => {
        const b = document.createElement("button");
        b.type = "button"; b.className = "hub-tab"; b.setAttribute("role", "tab"); b.dataset.cv = `st:${n}`; b.textContent = n;
        row.lastChild.appendChild(b);
      });
      row.hidden = !row.firstChild;
      applyCmpView(lgx, full, st);
      bodyRef.current.querySelector(".wb-optbar-t").textContent = `compare · ${k.join(" ")}`;
      syncBar();
    }
    function exitCompare() {
      const g = grid();
      g.classList.remove("wb-compare");
      delete g.dataset.n;
      Array.prototype.forEach.call(g.querySelectorAll(".is-cmp"), (o) => { o.classList.remove("is-cmp"); });
      const row = bodyRef.current.querySelector(".wb-cmpview");
      row.hidden = true;
      row.innerHTML = "";
      show(curRef.current);
      // compared cards loaded frames outside show()'s budget: blank all but the 3 latest shown (run 7, finding 63)
      Array.prototype.forEach.call(g.querySelectorAll(".opt"), (o) => { if (recentRef.current.indexOf(o.dataset.letter) < 0) blankFrames(o); });
    }
    /* fork from kept opens a panel under the bar (kept, dropped, a note) instead of a bare confirm:
       compare mode hides every card's own note box, so this is the only place to write one. It
       starts with the kept cards' notes, letter-prefixed, so nothing typed on a card is lost. */
    const forkPanel = () => bodyRef.current?.querySelector(".wb-forkpanel");
    const nm = (L) => `${L} "${(set.titles || [])[idxOf(L)] || L}"`;
    function fillForkLists(p) {
      p.querySelector(".wb-forkpanel-k").textContent = `Keeps ${kept().map(nm).join(", ")}`;
      p.querySelector(".wb-forkpanel-d").textContent = `Deletes ${asideLetters().map(nm).join(", ")} from disk`;
    }
    function forkKept() {
      const p = forkPanel();
      if (lockRef.current || !kept().length || !asideLetters().length) return;
      if (!p.hidden) { p.hidden = true; return; }
      fillForkLists(p);
      const ta = p.querySelector("textarea");
      ta.value = kept().map((L) => {
        const v = cardOf(L).querySelector("[data-note]").value.replace(/\s+/g, " ").trim();
        return v ? `${L}: ${v}` : "";
      }).filter(Boolean).join("\n");
      p.hidden = false;
      ta.focus();
    }
    function forkKeptGo() {
      const p = forkPanel(), k = kept();
      if (lockRef.current || !k.length || !asideLetters().length) return;
      const note = p.querySelector("textarea").value.replace(/\s+/g, " ").trim();
      p.hidden = true;
      if (inCmp()) exitCompare();
      forkFrom(k, note);
      syncStrip();
    }
    function setAside(L, on) {
      const o = cardOf(L);
      if (on) {
        if (kept().filter((x) => x !== L).length < 1) { setStatus("last option stays"); return; }
        o.dataset.aside = "1";
      } else delete o.dataset.aside;
      try {
        const t = Array.prototype.filter.call(grid().querySelectorAll(".opt"), (x) => x.dataset.aside).map((x) => (set.titles || [])[idxOf(x.dataset.letter)]);
        localStorage.setItem(asideKey, JSON.stringify(t));
      } catch { /* no storage: lasts the visit */ }
      if (on && curRef.current === L) { const k = kept(); show(k.find((x) => idxOf(x) > idxOf(L)) || k[0]); }
      else if (!on) show(L);
      else syncStrip();
    }
    const step1 = (d) => { const k = kept(), i = k.indexOf(curRef.current); show(k[(i + d + k.length) % k.length]); };

    /* keep these letters, drop every other card of this render, send back for 4 branches: one decide on
       the Hub that drops the cards and records the send-back together */
    function forkFrom(keep, note) {
      const titles = keep.map((L) => (set.titles || [])[idxOf(L)] || L);
      const drop = [];
      for (let i = 0; i < totalRef.current; i++) if (keep.indexOf(letter(i)) < 0) drop.push(letter(i));
      const comment = `fork: add 4 new options that branch from the kept ones (${titles.join("; ")})${note ? `. Note: ${note}` : ""}`;
      // a held fork, like a held delete, keeps Pick disabled until it settles; an undo redraws the chips (run 8, finding 70)
      set.pending = (set.pending || 0) + 1;
      syncPend();
      return hold(`fork ${keep.join(", ")}`,
        () => ({ url: `${API}/decide`, body: Object.assign(setBody(set, "sent_back", comment, null), { drop: { letters: drop, titles: titlesOf(set, drop) } }) }),
        () => { const back = hideCards(drop); if (bodyRef.current) { show(keep[0]); syncStrip(); } return back; },
        (m) => { set.sha256 = m.answer.drop.after; UI.reopen(at, `fork ${keep.join(", ")} recorded`); return true; }, at)
        .then((r) => {
          set.pending--;
          if (!r && bodyRef.current) { syncPend(); syncStrip(); }
          return r;
        });
    }

    useLayoutEffect(() => {
      const g = grid(), observers = [];
      // the title at each letter of this render, read the way the server reads it (api.py card_title)
      set.titles = Array.prototype.map.call(g.querySelectorAll(".opt"), (opt) => {
        const h = opt.querySelector("h2");
        return h ? h.textContent.replace(/\s+/g, " ").trim() : "";
      });
      const wrapStage = (opt) => {
        const stage = opt.querySelector(".stage");
        if (!stage) return;
        const wrap = document.createElement("div");
        wrap.className = "stage-wrap";
        stage.parentNode.insertBefore(wrap, stage);
        wrap.appendChild(stage);
        const meta = document.createElement("div");
        meta.className = "stage-meta";
        wrap.appendChild(meta);
        const ro = new ResizeObserver((en) => {
          // the caption names what the stage shows (data-zoom: Page, Section, Element) and its width; it used to be a
          // bordered chip in the controls row, a third control shape beside the round badge and the pill tracks (mark 2026-12-10)
          meta.textContent = `${stage.dataset.zoom || "stage"} · ${Math.round(en[0].contentRect.width)}px`;
        });
        ro.observe(stage);
        observers.push(ro);
      };
      Array.prototype.forEach.call(g.querySelectorAll(".opt"), (opt, i) => {
        const L = letter(i);
        opt.id = `opt-${L.toLowerCase()}`;
        opt.dataset.letter = L;
        if (picked && picked.choice === L) opt.classList.add("picked");
        if (review) { wrapStage(opt); return; }
        const head = document.createElement("div");
        head.className = "opt-head";
        head.innerHTML = `<span class="wb-badge">${L}</span>`;
        // title reads as the first line of the description, not the header
        const h2 = opt.querySelector("h2"), spec = opt.querySelector(".spec");
        // tagged: once moved below the stage, a bare querySelector("h2") finds a preview heading first
        if (h2) h2.classList.add("opt-title");
        if (h2 && spec) spec.insertBefore(h2, spec.firstChild);
        opt.insertBefore(head, opt.firstChild);
        // compare-mode caption: letter, title, not-in-this-option chip, open, pick (pick = the foot's, same handler)
        const cap = document.createElement("div");
        cap.className = "opt-cap";
        cap.innerHTML = `<span class="wb-badge">${L}</span><span class="opt-cap-t"></span><span class="opt-cap-na" hidden>not in this option</span>` +
          `<button type="button" class="hub-btn" data-open="${L}">open</button><button type="button" class="hub-btn hub-btn--accent" data-pick="${L}">pick</button>`;
        cap.querySelector(".opt-cap-t").textContent = (set.titles || [])[i] || "";
        opt.insertBefore(cap, head.nextSibling);
        // the card's own submission row at its foot: a note box that is always there, then the pick
        const foot = document.createElement("div");
        foot.className = "opt-submit";
        foot.innerHTML = `<textarea class="wb-textarea" data-note="${L}" placeholder="optional note for the build or the fork" aria-label="note for option ${L}"></textarea>` +
          `<div class="opt-acts"><button type="button" class="hub-btn hub-btn--danger" data-del="${L}">delete ${L}</button>` +
          `<button type="button" class="hub-btn" data-fork="${L}">fork ${L}</button>` +
          `<button type="button" class="hub-btn hub-btn--accent" data-pick="${L}">pick ${L}</button></div>`;
        opt.appendChild(foot);
        wrapStage(opt);
      });
      // the Hub's three widths: a live desktop frame is the half-snapped window (1280), and a copy of it at
      // 2560 is the maximised one. Stills hold 1280 pixels only, so a still set gets that frame from its own markup.
      Array.prototype.forEach.call(g.querySelectorAll(".lgx-row"), (row) => {
        const desks = row.querySelectorAll(":scope > .lgx-desk");
        if (desks.length !== 1 || row.querySelector(":scope > .lgx-full") || !desks[0].querySelector(":scope > iframe.wb-live")) return;
        const full = desks[0].cloneNode(true);
        full.className = "lgx-full";
        const cap = desks[0].querySelector(".lgx-cap"), fcap = full.querySelector(".lgx-cap");
        if (cap && cap.textContent.trim() === "Desktop") cap.textContent = "Desktop half";
        if (fcap) fcap.textContent = "Desktop full";
        full.querySelectorAll("iframe.wb-live").forEach((fr) => { fr.title += " full"; });
        desks[0].after(full);
      });
      // multi-frame previews become Desktop half / Desktop full / Phone tabs: one frame at a time, at the card's full width
      Array.prototype.forEach.call(g.querySelectorAll(".lgx-row"), (row) => {
        const frames = Array.prototype.filter.call(row.children, (c) => c.matches(".lgx-desk, .lgx-full, .lgx-phone"));
        if (frames.length < 2) return;
        const bar = document.createElement("div");
        bar.className = "hub-tabs hub-tabs--segmented wb-lgx-tabs";
        bar.setAttribute("role", "tablist");
        frames.forEach((f, k) => {
          const cap = f.querySelector(".lgx-cap");
          const b = document.createElement("button");
          b.type = "button";
          b.className = "hub-tab";
          b.setAttribute("role", "tab");
          b.textContent = cap ? cap.textContent.trim() : (f.matches(".lgx-phone") ? "Phone" : f.matches(".lgx-full") ? "Desktop full" : "Desktop");
          b.dataset.lgx = f.className.match(/lgx-(desk|full|phone)/)[1] + (frames.slice(0, k).some((x) => x.className === f.className) ? k : "");
          bar.appendChild(b);
        });
        row.classList.add("wb-tabbed");
        row.parentNode.insertBefore(bar, row);
        showFrame(bar, bar.firstChild.dataset.lgx);
      });
      // live previews: the real Hub page in an iframe (same origin), with the set's own css and js from
      // its assets/ folder added once it loads. src goes on last: moving an iframe in the DOM reloads it.
      // Each frame boots a whole Hub page (~42 requests), so src waits until the frame is near the
      // viewport and on its open tab (a hidden tab is display:none, which never intersects): all 12 at
      // once was 22 s and 664 requests on 2026-11-03.
      // the frame wiring lives in wb-stage.js, shared with the drawer
      const { previewSrc, waitParsed } = window.WBStage;
      const lazy = new IntersectionObserver((en) => {
        en.forEach((e) => {
          if (e.isIntersecting && !e.target.dataset.on) { e.target.dataset.on = "1"; e.target.src = previewSrc(e.target.dataset.src); waitParsed(e.target); }
        });
      }, { rootMargin: "400px 0px" });
      // and unloads it once it is far off screen or on a closed tab (display:none never intersects): only the
      // frames near the view keep a Hub page running. Coming back reloads it, so what was tried there resets.
      // the focus view never attaches it: show() runs the 3-card frame budget instead; only a one-card review does
      const far = review ? new IntersectionObserver((en) => {
        en.forEach((e) => {
          if (!e.isIntersecting && e.target.dataset.on) { delete e.target.dataset.on; e.target.src = "about:blank"; }
        });
      }, { rootMargin: "1600px 0px" }) : null;
      observers.push(lazy);
      if (far) observers.push(far);
      Array.prototype.forEach.call(g.querySelectorAll("iframe.wb-live[data-src]"), (fr) => {
        window.WBStage.wire(fr, set.slug, set.v);
        lazy.observe(fr);
        if (far) far.observe(fr);
      });
      // one controls row above the stage, and it is the card head: the letter badge, then Changes / Full page (live
      // frames naming data-focus, or a still pair, both drive wb-full), then state tabs (several .lgx-row[data-state]),
      // all round pills at one height. A review card has no head, so it gets a bare row. A card opens on Changes.
      Array.prototype.forEach.call(g.querySelectorAll(".opt"), (opt) => {
        const wrap = opt.querySelector(".stage-wrap");
        if (!wrap) return;
        const head = opt.querySelector(".opt-head");
        const row = head || document.createElement("div");
        if (!head) row.className = "wb-vrow";
        if (opt.querySelector("iframe.wb-live[data-focus]") || opt.querySelector("img.wb-still[data-shot=focus]") && opt.querySelector("img.wb-still[data-shot=full]")) {
          const bar = document.createElement("div");
          bar.className = "hub-tabs hub-tabs--segmented wb-view-tabs";
          bar.setAttribute("role", "tablist");
          bar.setAttribute("aria-label", "preview view");
          bar.innerHTML = `<button type="button" class="hub-tab" role="tab" data-view="focus" aria-selected="true">Changes only</button>` +
            `<button type="button" class="hub-tab" role="tab" data-view="full" aria-selected="false">Full page</button>`;
          row.appendChild(bar);
        }
        // a check repeats its states under before and after: one tab per name
        const states = [...new Set(Array.prototype.map.call(opt.querySelectorAll(".lgx-row[data-state]"), (r) => r.dataset.state))];
        if (states.length > 1) {
          const bar = document.createElement("div");
          bar.className = "hub-tabs hub-tabs--segmented wb-state-tabs";
          bar.setAttribute("role", "tablist");
          bar.setAttribute("aria-label", "state");
          states.forEach((n) => {
            const b = document.createElement("button");
            b.type = "button"; b.className = "hub-tab"; b.setAttribute("role", "tab"); b.dataset.st = n; b.textContent = n;
            bar.appendChild(b);
          });
          row.appendChild(bar);
          setState(opt, states[0]);
        }
        if (!head && row.firstChild) wrap.parentNode.insertBefore(row, wrap);
      });
      // a check with exactly one before and one after section: one side at a time, or both (spec item 8).
      // data-side-view on the card is the shown side ("before" | "after" | "both"); Task 7 hangs more controls on the row.
      let setSide = null;
      if (review) {
        const opt = g.querySelector(".opt"), wrap = opt?.querySelector(".stage-wrap");
        const secs = opt ? opt.querySelectorAll(".stage section[data-side]") : [];
        const n = (v) => opt.querySelectorAll(`.stage section[data-side="${v}"]`).length;
        if (wrap && secs.length === 2 && n("before") === 1 && n("after") === 1) {
          const bar = document.createElement("div");
          bar.className = "hub-tabs hub-tabs--segmented wb-sides";
          bar.setAttribute("role", "tablist");
          bar.setAttribute("aria-label", "before and after");
          bar.innerHTML = '<button type="button" class="hub-tab" role="tab" data-sv="before">Before</button>' +
            '<button type="button" class="hub-tab" role="tab" data-sv="after">After</button>' +
            '<button type="button" class="hub-tab" role="tab" data-sv="both">Side by side</button>';
          wrap.parentNode.insertBefore(bar, wrap);
          setSide = (v) => {
            opt.dataset.sideView = v;
            Array.prototype.forEach.call(bar.children, (b) => { b.setAttribute("aria-selected", String(b.dataset.sv === v)); });
          };
          // opens on After: he judges the first picture he sees, and Before read as "not fixed"
          // (food-prefs-answers-layout, 2026-12-12: "you showed me old thing before")
          setSide("after");
        }
      }
      totalRef.current = g.querySelectorAll(".opt").length;

      const onClick = (e) => {
        const op = e.target.closest("[data-open]");
        if (op) { if (inCmp()) { curRef.current = op.dataset.open; exitCompare(); } return; }
        const sv = e.target.closest("[data-sv]");
        if (sv && setSide) { setSide(sv.dataset.sv); return; }
        const t = e.target.closest("[data-lgx]");
        if (t) {
          // a two-side check: the tab applies to both sections
          const bars = t.closest(".opt[data-side-view]") ? t.closest(".opt").querySelectorAll(".wb-lgx-tabs") : [t.parentNode];
          Array.prototype.forEach.call(bars, (b) => { showFrame(b, t.dataset.lgx); });
          return;
        }
        const st = e.target.closest("[data-st]");
        if (st) { setState(st.closest(".opt"), st.dataset.st); return; }
        const v = e.target.closest("[data-view]");
        if (v) {
          const opt = v.closest(".opt");
          Array.prototype.forEach.call(v.parentNode.children, (b) => { b.setAttribute("aria-selected", String(b === v)); });
          opt.classList.toggle("wb-full", v.dataset.view === "full");
          Array.prototype.forEach.call(opt.querySelectorAll("iframe.wb-live"), focusFrame);
          return;
        }
        // per-card delete and fork: the letter is the one stamped on this card at this render, the
        // same render the set's hash and titles came from, so it names the card under the click
        const dl = e.target.closest("[data-del]");
        if (dl) {
          if (lockRef.current) return;
          const L = dl.dataset.del, t = (set.titles || [])[idxOf(L)] || L;
          if (g.querySelectorAll(".opt:not([hidden])").length < 2) {
            setStatus("the last option in a set can't be deleted; send it back instead");
            return;
          }
          if (!confirm(`Delete option ${L} "${t}"? The rest re-letter.`)) return;
          // a landed delete reopens (the rest re-letter); an undo or a refusal unhides the card: redraw its
          // chip and the count (run 6, finding 55)
          deleteCards(set, at, [L], () => {
            if (!bodyRef.current) return;
            // the held delete hid a card: its chip and the count follow, and the shown card moves on if it was this one.
            // The rest all set aside leaves nothing to flip to: bring them back, as the mount does (run 7, finding 62)
            if (!kept().length) Array.prototype.forEach.call(g.querySelectorAll(".opt:not([hidden])"), (o) => { delete o.dataset.aside; });
            const k = kept();
            show(curRef.current === L ? k.find((x) => idxOf(x) > idxOf(L)) || k[k.length - 1] : curRef.current);
          }).then((sha) => { if (bodyRef.current) syncPend(); if (sha && !set.pending) UI.reopen(at, `deleted ${L} "${t}"`); else if (!sha && bodyRef.current) show(curRef.current); });
          syncPend();
          return;
        }
        const fk = e.target.closest("[data-fork]");
        if (fk) {
          if (lockRef.current) return;
          const L = fk.dataset.fork, t = (set.titles || [])[idxOf(L)] || L;
          const others = g.querySelectorAll(".opt:not([hidden])").length - 1;
          if (!confirm(`Fork from option ${L} "${t}"? Keeps ${L}, drops the other ${others}, and asks for 4 new options that branch from it. The note box on ${L} rides along.`)) return;
          forkFrom([L], fk.closest(".opt").querySelector("[data-note]").value.replace(/\s+/g, " ").trim());
          return;
        }
        const p = e.target.closest("[data-pick]");
        // letters are positions and re-letter after a delete or fork, so the pick also
        // records the card's title: that is what /workbench builds from (workbench cli.py)
        const h = p?.closest(".opt").querySelector(".opt-title");
        // prefixed lines, so the CLI can tell them from other writers' comments (import_rig);
        // the note box beside the button rides along as one line
        if (p && !lockRef.current && !set.pending) {
          const note = p.closest(".opt").querySelector("[data-note]").value.replace(/\s+/g, " ").trim();
          const lines = [];
          if (h) lines.push(`title: ${h.textContent.replace(/\s+/g, " ").trim()}`);
          if (note) lines.push(`note: ${note}`);
          decideSet(set, at, "approved", lines.length ? lines.join("\n") : null, p.dataset.pick);
        }
      };
      g.addEventListener("click", onClick);
      const off = [() => g.removeEventListener("click", onClick)];
      if (setSide) {
        const onSideKey = (e) => {
          if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
          if (e.target.closest?.("textarea, input, select, [contenteditable]")) return;
          const cur = g.querySelector(".opt").dataset.sideView;
          if (e.key === "b" || e.key === "B") setSide(cur === "before" ? "after" : "before");
          else if (e.key === "ArrowLeft") setSide("before");
          else if (e.key === "ArrowRight") setSide("after");
          else return;
          e.preventDefault();
        };
        document.addEventListener("keydown", onSideKey);
        off.push(() => { document.removeEventListener("keydown", onSideKey); });
      }
      if (!review) {
        // optbar above the card: prev, which card, next; keys and swipe flip too
        const rig = g.parentNode;
        const bar = document.createElement("div");
        bar.className = "wb-optbar";
        bar.innerHTML = '<button type="button" class="hub-btn" data-flip="-1" aria-label="previous option">‹ prev</button>' +
          '<span class="wb-optbar-t" aria-live="polite"></span>' +
          '<button type="button" class="hub-btn" data-flip="1" aria-label="next option">next ›</button>' +
          '<button type="button" class="hub-btn" data-cmp aria-pressed="false">Compare</button>' +
          '<button type="button" class="hub-btn hub-btn--danger" data-forkkept aria-expanded="false" aria-controls="wb-forkpanel">fork from kept</button>';
        bar.addEventListener("click", (e) => {
          const b = e.target.closest("[data-flip]");
          if (b) step1(+b.dataset.flip);
          else if (e.target.closest("[data-cmp]")) { if (inCmp()) exitCompare(); else enterCompare(); }
          else if (e.target.closest("[data-forkkept]")) { forkKept(); syncBar(); }
        });
        rig.insertBefore(bar, g);
        const fp = document.createElement("div");
        fp.className = "wb-forkpanel";
        fp.id = "wb-forkpanel";
        fp.hidden = true;
        fp.innerHTML = '<div class="wb-forkpanel-h">Fork from kept</div>' +
          '<div class="wb-forkpanel-k"></div><div class="wb-forkpanel-d"></div>' +
          '<textarea class="wb-textarea" placeholder="optional note for the new options" aria-label="note for the fork"></textarea>' +
          '<div class="wb-forkpanel-acts"><span class="wb-forkpanel-tip">Ctrl+Enter forks · Esc cancels</span>' +
          '<button type="button" class="hub-btn" data-forkcancel>cancel</button>' +
          '<button type="button" class="hub-btn hub-btn--danger" data-forkgo>fork</button></div>';
        const fpClose = () => { fp.hidden = true; syncBar(); bar.querySelector("[data-forkkept]").focus(); };
        fp.addEventListener("click", (e) => {
          if (e.target.closest("[data-forkgo]")) { forkKeptGo(); syncBar(); }
          else if (e.target.closest("[data-forkcancel]")) fpClose();
        });
        fp.addEventListener("keydown", (e) => {
          if (e.key === "Escape") { e.preventDefault(); fpClose(); }
          else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); forkKeptGo(); syncBar(); }
        });
        bar.after(fp);
        const cv = document.createElement("div");
        cv.className = "wb-cmpview";
        cv.hidden = true;
        cv.addEventListener("click", (e) => {
          const b = e.target.closest("[data-cv]");
          if (!b) return;
          const cur = cv.querySelector("[data-cv^='lgx'][aria-selected=true]"), vw = cv.querySelector("[data-cv^='view'][aria-selected=true]"), sw = cv.querySelector("[data-cv^='st:'][aria-selected=true]");
          let lgx = cur ? cur.dataset.cv.split(":")[1] : "", full = vw ? vw.dataset.cv === "view:full" : false, st = sw ? sw.dataset.cv.slice(3) : "";
          const [k, v] = b.dataset.cv.split(":");
          if (k === "lgx") lgx = v; else if (k === "st") st = b.dataset.cv.slice(3); else full = v === "full";
          applyCmpView(lgx, full, st);
        });
        rig.insertBefore(cv, g);
        // strip under the bar: one chip per option (letter, picture, title) and a sibling X to set it aside
        const sp = document.createElement("div");
        sp.className = "wb-optstrip";
        sp.setAttribute("aria-label", "options");
        Array.prototype.forEach.call(g.querySelectorAll(".opt"), (opt) => {
          const L = opt.dataset.letter, t = (set.titles || [])[idxOf(L)] || "";
          const pic = opt.querySelector("[data-poster]");
          const still = opt.querySelector("img.wb-still");
          const src = pic ? asset(pic.dataset.poster) : still ? still.getAttribute("src") : "";
          const w = document.createElement("div");
          w.className = "wb-chipw";
          w.dataset.letter = L;
          w.innerHTML = '<button type="button" class="hub-btn wb-chip" data-letter="' + L + '"><span class="wb-chip-l"></span>' +
            (src ? '<img class="wb-chip-i" alt="">' : "") + '<span class="wb-chip-t"></span></button>' +
            '<button type="button" class="hub-btn wb-chip-x"></button>';
          w.querySelector(".wb-chip-l").textContent = L;
          w.querySelector(".wb-chip-t").textContent = t;
          w.querySelector(".wb-chip-x").textContent = "×";
          w.querySelector(".wb-chip-x").setAttribute("aria-label", `set aside ${L} ${t}`);
          w.firstChild.title = t;
          const im = w.querySelector("img");
          if (im) { im.addEventListener("error", () => { im.remove(); }); im.src = src; }
          sp.appendChild(w);
        });
        sp.addEventListener("click", (e) => {
          const x = e.target.closest(".wb-chip-x"), c = e.target.closest(".wb-chip");
          if ((x || c) && inCmp()) exitCompare();
          if (x) setAside(x.parentNode.dataset.letter, true);
          else if (c) { if (cardOf(c.dataset.letter).dataset.aside) setAside(c.dataset.letter, false); else show(c.dataset.letter); }
        });
        rig.insertBefore(sp, g);
        try {
          const saved = JSON.parse(localStorage.getItem(asideKey) || "[]");
          if (Array.isArray(saved)) Array.prototype.forEach.call(g.querySelectorAll(".opt"), (o) => {
            if (saved.indexOf((set.titles || [])[idxOf(o.dataset.letter)]) >= 0) o.dataset.aside = "1";
          });
        } catch { /* unreadable: nothing set aside */ }
        if (!kept().length) Array.prototype.forEach.call(g.querySelectorAll(".opt"), (o) => { delete o.dataset.aside; });
        // arrows flip only when focus is on this document and not in a field
        const onKey = (e) => {
          if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
          if (inCmp()) { if (e.key === "Escape") { exitCompare(); e.preventDefault(); } return; }
          if (e.target.closest?.("textarea, input, select, [contenteditable]")) return;
          if (e.key === "ArrowLeft") step1(-1);
          else if (e.key === "ArrowRight") step1(1);
          else return;
          e.preventDefault();
        };
        /* swipe: a mostly-sideways drag of 60px flips. A drag that starts on something that scrolls
           sideways (a wide stage) scrolls it instead; touches inside a live preview stay in its iframe. */
        let x0 = null, y0 = 0;
        const scrollsX = (el) => {
          for (; el && el !== rig; el = el.parentElement) if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
          return false;
        };
        const onStart = (e) => {
          x0 = e.touches.length === 1 && !scrollsX(e.target) ? e.touches[0].clientX : null;
          y0 = e.touches[0].clientY;
        };
        const onEnd = (e) => {
          // Compare shows every kept card: a swipe there flips nothing, as the arrow keys (run 9, finding 80)
          if (x0 === null || inCmp()) return;
          const t = e.changedTouches[0], dx = t.clientX - x0, dy = t.clientY - y0;
          x0 = null;
          if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) step1(dx < 0 ? 1 : -1);
        };
        document.addEventListener("keydown", onKey);
        rig.addEventListener("touchstart", onStart, { passive: true });
        rig.addEventListener("touchend", onEnd);
        off.push(() => { document.removeEventListener("keydown", onKey); rig.removeEventListener("touchstart", onStart); rig.removeEventListener("touchend", onEnd); bar.remove(); fp.remove(); sp.remove(); cv.remove(); });
        show(picked && cardOf(picked.choice) ? picked.choice : "A");
      }
      return () => {
        off.forEach((f) => { f(); });
        observers.forEach((o) => { o.disconnect(); });
      };
    }, []);

    // the order lock also gates the Pick buttons and note boxes the decoration added
    useLayoutEffect(() => {
      // the reason rides in every card (note box placeholder, button tooltip): the set-top note is
      // out of sight once he scrolls (mark 030000 #1, "why is this greyed out")
      const why = !locked ? "" : picked ? `locked: ${picked.choice || "an option"} is picked, the set is final`
        : closed ? "locked: this set is closed" : heldHere ? "locked: answered on another page, sending" : `locked: ${lockNote || "an earlier step isn't approved"}`;
      Array.prototype.forEach.call(grid().querySelectorAll("[data-pick], [data-note], [data-del], [data-fork]"), (p) => {
        p.disabled = locked || (p.matches("[data-pick]") && set.pending > 0);
        if (p.matches("[data-note]")) {
          if (p.dataset.ph === undefined) p.dataset.ph = p.placeholder;
          p.placeholder = why || p.dataset.ph;
        } else p.title = why;
      });
      // the bar's fork from kept is greyed by the same lock: say why there too, in sight, since the
      // chips' x still sets cards aside and a silent grey button reads as broken (2026-11-27)
      const bar = bodyRef.current?.querySelector(".wb-optbar");
      if (bar) {
        bar.querySelector("[data-forkkept]").title = why;
        let n = bar.querySelector(".wb-optbar-lock");
        if (!n && why) { n = document.createElement("div"); n.className = "wb-optbar-lock"; bar.appendChild(n); }
        if (n) { n.textContent = why; n.hidden = !why; }
      }
    }, [locked, lockNote]);

    const defs = {
      back: {
        label: "reason", placeholder: "what should change…", confirmLabel: "send",
        onConfirm: (cmt) => {
          if (!cmt) { setStatus("a comment is required to send back"); return; }
          // close on send: the box left open with his words in it read as refused (2026-11-13, sent twice)
          strip.hide();
          decideSet(set, at, "sent_back", cmt, null);
        },
      },
    };

    return (
      <PlateCard title={step.title || step.slug} sum={st.sub + (picked?.choice ? ` · picked ${picked.choice}` : "")}
                 html={htmlRef.current} bodyRef={bodyRef}
                 strip={<CardStrip strip={strip} defs={defs} />}
                 acts={review ? [
                   <ActBtn key="a" label={picked ? "approved" : "approve"} cls="hub-btn--accent" disabled={locked || !!picked} onClick={pickA} />,
                   <ActBtn key="b" label="send back" cls="hub-btn--danger" disabled={locked}
                           onClick={(e) => { strip.show("back", e.currentTarget); }} />,
                 ] : [
                   <ActBtn key="b" label="send back" cls="hub-btn--danger" disabled={locked}
                           onClick={(e) => { strip.show("back", e.currentTarget); }} />,
                 ]} />
    );
  }

  // ── interview cards ──────────────────────────────────────────────────────

  const TAGS = { you: ["You", "you said it"], disk: ["Disk", "read from files on disk"], proposed: ["Proposed", "Claude's proposal, not yet decided"] };
  const TagPill = ({ t }) => <span className={`wb-tag wb-tag--${t}`}>{TAGS[t] ? TAGS[t][0] : t}</span>;
  const IV_STATE = { open: ["open", "hub-pill hub-pill--dashed"], confirmed: ["confirmed", "hub-pill is-good"],
    answered: ["answered", "hub-pill is-good"], waived: ["skipped", "hub-pill is-warn"] };
  const StatePill = ({ s }) => { const p = IV_STATE[s] || [s, "hub-pill hub-pill--dashed"]; return <span className={p[1]}>{p[0]}</span>; };

  /* One topic: Confirm / Answer / Skip (or choice buttons + Skip), each posting once to /interview/answer. The draft lives in this
     card (keyed by topic key), so a reload of the interview never touches the other cards' boxes. */
  function TopicCard({ t, build, reload }) {
    const strip = UI.useStrip(["answer"]);
    const [busy, setBusy] = useState(false);
    const [changed, setChanged] = useState(false);
    const [editing, setEditing] = useState(false);
    const held = UI.heldBy(`topic:${build}:${t.key}`);   // answered in the drawer or another tab, sending (finding 88)
    function send(action, words) {
      if (busy || held) return;
      setBusy(true); setChanged(false);
      setStatus(`recording ${t.title}…`);
      // seen: off an open card, so the Hub refuses it if another tab answered first; a Change on a settled card sends none (run 24, 177)
      post(`${API}/interview/answer`, { build: build, key: t.key, sha256: t.sha256, action: action, words: words || "", seen: t.state === "open" ? "open" : undefined }, t.title).then(landed409).then((r) => {
        if (r.status === 409) return why409(r).then((why) => {
          if (why) return reload(`${t.title} not recorded: ${why}`);
          // the topic moved under him: his words stay in the box, the card reloads to the new text
          setChanged(true);
          if (action === "answer") strip.show("answer", null);
          return reload(`${t.title} changed; reloaded, nothing recorded`);
        });
        if (!r.ok) return r.json().catch(() => ({})).then((e) => { throw new Error(e.error || "failed"); });
        return r.json().then(() => {
          if (action === "answer") strip.hide(() => strip.setVal("answer", ""));   // emptied once the strip has shrunk shut
          setEditing(false);
          return reload(`${t.title} recorded`);
        });
      }).catch((e) => { setStatus(msgOf(e)); }).then(() => { setBusy(false); });
    }
    const defs = {
      answer: {
        label: "your answer", placeholder: "what is right instead…", confirmLabel: "send my answer",
        onConfirm: (w) => { if (!w) { setStatus("write your answer first"); return; } send("answer", w); },
      },
    };
    /* A settled card (confirmed, answered, waived) shows its answer and one Change; the live buttons
       come back only after Change. Numbered "1. ..." answer lines make a pick-one topic: they draw as
       AskChoices buttons in place of Right as is / Answer, and record "N. <choice>[, note]". */
    const choices = t.choices || [];
    const facts = choices.length ? t.facts || [] : t.answer || [];
    const rounds = saidRounds(t.earlier || [], facts);
    const settled = t.state !== "open" && !editing;
    const pickWords = (w) => {
      const s = String(w), i = s.indexOf(","), c = choices.find((x) => x.n === (i < 0 ? s : s.slice(0, i)));
      return c ? `${c.n}. ${c.full}${i < 0 ? "" : s.slice(i)}` : s;
    };
    const waive = <ActBtn key="w" label="Skip" disabled={busy || held || t.state === "waived"} onClick={() => { send("waive"); }} />;
    const acts = settled ? [<ActBtn key="e" label="Change" disabled={busy} onClick={() => { setEditing(true); }} />]
      : choices.length ? [waive]
      : [
          <ActBtn key="c" label="Confirm" cls="hub-btn--accent" disabled={busy || held || t.state === "confirmed"} onClick={() => { send("confirm"); }} />,
          <ActBtn key="a" label="Answer" disabled={busy || held} onClick={(e) => {
            if (!strip.vals.answer && t.words) strip.setVal("answer", t.words);
            strip.show("answer", e.currentTarget);
          }} />,
          waive,
        ];
    return (
      <PlateCard title={t.title} sum={<StatePill s={t.state} />} bodyClass="wb-card-body wb-doc" strip={<CardStrip strip={strip} defs={defs} />}
                 acts={acts}>
        {changed ? <p className="wb-lock-note">changed while open · reloaded</p> : null}
        {held ? <p className="wb-lock-note">answered on another page · sending</p> : null}
        <p className="wb-iv-tags">{(t.tags || []).map((g) => <TagPill key={g} t={g} />)}</p>
        {/* his words lead the card as the same quote box a mark walk card has: the live round quoted, an "N earlier" chip
            on it, and the earlier rounds as stacked sheets that drop out below on a click (marks 184732 #1 and 150747 #1:
            "this quote collapse box is exactly what I'm talking about"); a rewrite inside an earlier round keeps its blocks as sheets */}
        {rounds.quote ? <SaidStack quote={rounds.quote} earlier={rounds.sheets} count={rounds.count} /> : null}
        {/* a pick-one card's rewritten line splits like a point card's: the old point, the answer, the proposal
            (his "where is my cards for quotes", 2026-12-10); his words are the quote above, so they are not printed twice */}
        {facts.map(reworded).map((rw, i) => rw ? <Rewrite key={i} rw={rw.said === rounds.quote ? { ...rw, said: null } : rw} /> : null)}
        {facts.some((a) => !reworded(a)) ? <ul className="wb-iv-ans">{facts.filter((a) => !reworded(a)).map((a, i) => <li key={i}>{linked(a)}</li>)}</ul> : null}
        {choices.length && !settled ? <AskChoices choices={choices} onSend={(w) => { send("answer", pickWords(w)); }} /> : null}
        {t.state === "answered" && t.words ? <figure className="wb-said ivx-ans"><figcaption>Your answer</figcaption><blockquote>{t.words}</blockquote></figure> : null}
      </PlateCard>
    );
  }

  /* Shape B: plain by-points topics draw as one points map plus one focus card (one point at a time);
     everything else (by: card, pick-one) keeps its TopicCard. */
  // any plain topic with points, card-decided ones too: the API refuses a card-level change on it
  const isPts = (t) => (t.points || []).length > 0 && !(t.choices || []).length;
  const PT_STATE = { open: "open", confirmed: "confirmed", answered: "answered" };
  const ptSum = (t) => {
    if (t.state === "waived") return <span className="hub-pill is-warn">skipped</span>;
    const o = t.points.filter((p) => p.state === "open").length, ch = t.points.filter((p) => p.state === "answered" && p.words).length;
    return o ? <span className="hub-pill hub-pill--dashed">{o} of {t.points.length} open</span>
      : <span className="hub-pill is-good">{ch ? `${ch} changed` : t.state === "answered" && t.words ? "answered" : "confirmed"}</span>;
  };

  /* A point rewritten after his typed words is one string in four labelled parts (build/references/interview.md
     "Live answers"). Split it so the card quotes his words like a mark walk card instead of printing one
     paragraph (mark 134836 #1). null = a plain point. */
  /* The four blocks of a rewritten line. Every surface that has one draws these; none prints the string
     (mark 184732 #1: the card's earlier-answers list still did). prior: his words from the round before,
     when an earlier answer re-sent the whole rewrite in quotes with his new words after it. */
  /* in time order (mark 233124 #1): the point as it read, the words it answers, the answer, the proposal; on a
     re-sent rewrite the answered words are his earlier ones and his new words come last. said is null when
     the live line already quotes those words right under this round, so they are not printed twice. */
  /* His words as the quote box that leads a card, with the earlier rounds under it as stacked sheets and an
     "N earlier" chip; a click drops them out below, newest first (pick wb-said-history A, "open downwards"). One
     component for the mark walk card and the interview card (mark 150747 #1: "this quote collapse box is exactly
     what I'm talking about"). earlier: [{label, text, at?}], newest first. */
  function SaidStack({ quote, earlier, by, count }) {
    const [open, setOpen] = useState(false);
    const n = count || (earlier || []).length;  // rounds, not sheets: an interview round can be several sheets
    const whenOf = (at) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };
    const byPill = by ? <span className="wb-said-by">{by}</span> : null;
    if (!(earlier || []).length) return <figure className="wb-said"><figcaption>You said{byPill}</figcaption><blockquote>{quote}</blockquote></figure>;
    return <div className={`wb-said-stack${open ? " is-open" : ""}`}>
      <figure className="wb-said is-expandable" role="button" tabIndex={0} aria-expanded={open}
        onClick={() => { setOpen((v) => !v); }}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen((v) => !v); } }}>
        <figcaption>You said{byPill}<span className="wb-said-more"><svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>{n} earlier</span></figcaption>
        <blockquote>{quote}</blockquote>
      </figure>
      {open
        ? <div className="wb-said-prev">{earlier.map((x, i) => (
            <div key={i} className="wb-said-old"><p className="wb-said-lab">{x.label}{x.at ? <time>{whenOf(x.at)}</time> : null}</p><p>{x.text}</p></div>))}</div>
        : <>
            <span className="wb-said-sheet" aria-hidden="true"></span>
            {earlier.length > 1 ? <span className="wb-said-sheet is-back" aria-hidden="true"></span> : null}
          </>}
    </div>;
  }
  /* An interview card's rounds for SaidStack: the quote is his words of the live round (the rewrite in facts), else
     his last earlier words; every other round becomes sheets, newest round first, each round's blocks in time order. */
  function saidRounds(earlier, facts) {
    const live = facts.map(reworded).find((r) => r?.said);
    const rounds = earlier.map((w) => ({ w: w, rw: reworded(w) }));
    let quote = live ? live.said : null;
    if (!quote && rounds.length) { const r = rounds.pop(); quote = r.rw ? r.rw.said : r.w; if (r.rw) rounds.push({ w: r.w, rw: { ...r.rw, said: null } }); }
    const sheets = rounds.reverse().flatMap(({ w, rw }) => {
      if (!rw) return [{ label: "You said", text: w }];
      return [rw.was && { label: "The point said", text: rw.was }, rw.prior && { label: "You said", text: rw.prior },
              rw.answer && { label: "Claude's answer", text: rw.answer }, rw.proposal && { label: "Now proposed", text: rw.proposal },
              rw.said && rw.said !== quote && { label: "You said", text: rw.said }].filter(Boolean);
    });
    return { quote: quote, sheets: sheets, count: rounds.length };
  }
  function Rewrite({ rw }) {
    const said = rw.said ? <figure className="wb-said"><figcaption>You said</figcaption><blockquote>{rw.said}</blockquote></figure> : null;
    // the old point is a sheet only beside a quote of his words; with his words quoted in the stack above, it is a
    // labelled line like the answer and the proposal, so the live round does not read as one more history sheet
    return <div className="ivx-rw">
      {rw.was ? (said || rw.prior ? <div className="wb-said-old"><p className="wb-said-lab">The point said</p><p>{rw.was}</p></div> : <FixNote label="The point said" text={rw.was} />) : null}
      {rw.prior ? <div className="wb-said-old"><p className="wb-said-lab">You said earlier</p><p>{rw.prior}</p></div> : said}
      {rw.answer ? <FixNote label="Claude's answer" text={rw.answer} /> : null}
      {rw.proposal ? <FixNote label="Now proposed" text={rw.proposal} /> : null}
      {rw.prior ? said : null}
    </div>;
  }
  function reworded(text) {
    const parts = String(text).split(/(The point said|You wrote|Plain answer|Proposal):\s*/);
    if (!parts.includes("You wrote")) return null;
    const o = {};
    const cap = (s) => s && s.charAt(0).toUpperCase() + s.slice(1);  // Claude's own sentences only; his words stay as typed
    const unq = (s) => s.trim().replace(/^['"“]([\s\S]*?)['"”]\.?$/, "$1");  // the writer's quote marks: the block is the quote
    for (let i = 1; i < parts.length; i += 2) o[parts[i]] = unq(parts[i + 1]);
    /* An earlier answer that opens with a quote mark and carries words after the rewrite's closing quote
       ("\"The point said: ... fixed.\" again where is my cards") is his new words on a re-sent rewrite: those
       words are what he said this round, the quoted You wrote is the round before. */
    let prior;
    const last = parts[parts.length - 1], after = /^['"“]/.test(parts[0].trim()) && /["”]\.?\s+(\S[\s\S]*)$/.exec(last);
    if (after) { o[parts[parts.length - 2]] = unq(last.slice(0, after.index)); prior = o["You wrote"]; o["You wrote"] = after[1].trim(); }
    /* A writer that drifts off the four labels ("You wrote: '...'. Reworded: ...") leaves the rewrite glued to his
       words, and Now proposed fell back to the whole string, repeating both quotes (mark 102040 #1). Whatever follows
       his closing quote is the proposal, minus any short label of its own.
       ponytail: his words ending in "'. " mid-quote would split early; exact labels avoid it */
    const tail = !o.Proposal && !o["Plain answer"] && /^'([\s\S]*?)'\.?\s+(?:[A-Z][\w ]{0,24}:\s*)?([\s\S]+)$/.exec(o["You wrote"] || "");
    if (tail) { o["You wrote"] = tail[1]; o.Proposal = tail[2]; }
    return { was: o["The point said"], said: o["You wrote"], prior: prior, answer: cap(o["Plain answer"]), proposal: cap(o.Proposal) };
  }
  const ptText = (t) => { const r = reworded(t); return r ? r.proposal || r.answer || t : t; };
  /* a point is its topic plus its text: the same line on two topics ("Counters: none" on 11 keystones) is two points.
     Keyed on the hash alone, every copy opened the first one and the rest could never be answered (2026-12-07). */
  const ptId = (t, p) => `${t.key}\n${p.sha256}`;

  /* A 409 is the topic moving under him only when the server says it changed; any other (held on another
     page, answered per point) reads the server's reason and refreshes the holds so the lock shows (run 16).
     Resolves null for a change, else the reason. */
  // a retried post whose first try landed answers "already recorded": his answer is in, so it takes
  // the success path (run 28 finding 200)
  const landed409 = (r) => (r.status !== 409 ? r : r.clone().json().catch(() => ({}))
    .then((e) => (/ is already recorded; nothing new to send$/.test(e.error || "") ? new Response("{}", { status: 200 }) : r)));
  // only the route's two stale texts reload as "changed"; a key or reason that merely contains
  // "changed" stays a refusal with its reason (run 28 finding 200)
  const STALE = /^this topic changed, reload$| changed since it was rendered, reload the page$/;
  const why409 = (r) => r.json().catch(() => ({})).then((e) => {
    if (STALE.test(e.error || "")) return null;
    if (window.hubHolds) window.hubHolds.refresh().catch(() => {});
    return e.error || "refused";
  });
  /* words live in InterviewCards so a 409 reload (new point hash) keeps them in the box */
  function FocusCard({ t, p, i, flat, build, reload, go, words, setWords }) {
    const [busy, setBusy] = useState(false);
    const n = t.points.length, k = flat.findIndex((x) => ptId(x.t, x.p) === ptId(t, p)), rw = reworded(p.text);
    const held = UI.heldBy(`topic:${build}:${t.key}`);   // as TopicCard (finding 88)
    function send(action) {
      if (busy || held) return;
      if (action === "answer" && !words.trim()) { setStatus("write your words first, or press Confirm"); return; }
      setBusy(true);
      setStatus(`recording ${t.title}…`);
      post(`${API}/interview/answer`, { build: build, key: t.key, points: [{ sha256: p.sha256, action: action, words: words.trim() }], seen: p.state === "open" ? "open" : undefined }, t.title).then(landed409).then((r) => {
        if (r.status === 409) return why409(r).then((why) => reload(why ? `${t.title} not recorded: ${why}` : `${t.title} changed; reloaded, nothing recorded`));
        if (!r.ok) return r.json().catch(() => ({})).then((e) => { throw new Error(e.error || "failed"); });
        return r.json().then(() => {
          const nx = flat.slice(k + 1).concat(flat.slice(0, k)).find((x) => x.p.state === "open");
          go(nx ? ptId(nx.t, nx.p) : null);
          return reload(`${t.title} recorded`);
        });
      }).catch((e) => { setStatus(msgOf(e)); }).then(() => { setBusy(false); });
    }
    const arrow = (lbl, label, d) => <button type="button" className="hub-btn" aria-label={label} disabled={flat.length < 2}
      onClick={() => { const x = flat[(k + d + flat.length) % flat.length]; go(ptId(x.t, x.p)); }}>{lbl}</button>;
    const waive = () => {
      if (busy || held) return;
      setBusy(true);
      // seen only off an untouched card: a Skip over points already answered is a choice made over them, like a Change (run 25, 180)
      post(`${API}/interview/answer`, { build: build, key: t.key, sha256: t.sha256, action: "waive", seen: t.state === "open" && t.points.every((q) => q.state === "open") ? "open" : undefined }, t.title)
        .then(landed409).then((r) => {
          if (r.status === 409) return why409(r).then((why) => reload(why ? `${t.title} not recorded: ${why}` : `${t.title} changed; reloaded, nothing recorded`));  // as send() does
          if (!r.ok) return r.json().catch(() => ({})).then((e) => { throw new Error(e.error || "failed"); });
          return reload(`${t.title} skipped`);
        })
        .catch((e) => { setStatus(msgOf(e)); }).then(() => { setBusy(false); });
    };
    return (
      <PlateCard title={t.title} sum={ptSum(t)} extra="ivx-one" bodyClass="wb-card-body wb-doc"
                 acts={[<React.Fragment key="a">{arrow("‹", "previous point", -1)}{arrow("›", "next point", 1)}</React.Fragment>]}>
        <p className="wb-iv-tags">{(t.tags || []).map((g) => <TagPill key={g} t={g} />)}</p>
        {t.note ? <p className="ivx-note">{t.note}</p> : null}
        <p className="ivx-pos">Point {i + 1} of {n}</p>
        {rw ? <div className="ivx-rw">
            <figure className="wb-said"><figcaption>You said</figcaption><blockquote>{rw.said}</blockquote></figure>
            {rw.was ? <div className="wb-said-old"><p className="wb-said-lab">The point said</p><p>{rw.was}</p></div> : null}
          </div> : null}
        {rw?.proposal && rw.answer ? <FixNote label="Claude's answer" text={rw.answer} /> : null}
        {rw ? <p className="wb-note-label ivx-lab">Now proposed</p> : null}
        <p className="ivx-big">{rw ? ptText(p.text) : p.text}</p>
        {p.state === "answered" && (p.words || t.words) ? <figure className="wb-said ivx-ans"><figcaption>Your answer</figcaption><blockquote>{p.words || t.words}</blockquote></figure> : null}
        <textarea className="wb-textarea" rows={2} value={words} placeholder="what is right instead…"
                  onChange={(e) => { setWords(e.target.value); }} />
        {/* Confirm / Send back / Skip (marks 134836 #2-4; his "just say skip" on #3): Skip records the whole topic as not
            applying to this build; it deletes nothing, and Change on the settled card reopens it */}
        <div className="hub-btn-row">
          <button type="button" className="hub-btn hub-btn--accent" disabled={busy || held} onClick={() => { send("confirm"); }}>Confirm</button>
          <button type="button" className="hub-btn" disabled={busy || held} onClick={() => { send("answer"); }}>Send back</button>
          <button type="button" className="hub-btn" disabled={busy || held || t.state === "waived"} onClick={waive}>Skip</button>
        </div>
        {held ? <p className="wb-lock-note">answered on another page · sending</p> : null}
      </PlateCard>
    );
  }

  /* d = GET /interview for this build; null = malformed or unreadable, so the card names the problem
     (the fresh step, since a reload may have found the file broken after this stage opened). */
  function InterviewCards({ d, step, at }) {
    const [focus, setFocus] = useState(undefined);  // undefined = first open point, null = none, else a ptId
    const [draft, setDraft] = useState("");
    const go = (id) => { setDraft(""); setFocus(id); };  // moving to another point clears the box; a 409 reload does not
    if (!d) {
      const fresh = (UI.buildOf(step.slug)?.steps || []).find((x) => x.kind === "interview") || step;
      return (
        <PlateCard title="This interview can't be read" sum={<span className="hub-pill is-alert">error</span>} extra="wb-iv-err" bodyClass="wb-card-body wb-doc">
          <p>{fresh.error || "The interview file could not be loaded."}</p>
          <p className="wb-note-label">Fix the file in data/workbench/interviews, then this page picks it up.</p>
        </PlateCard>
      );
    }
    const reload = (msg) => UI.reloadInterview(at).then(() => UI.refresh(at, msg));
    const pts = d.topics.filter(isPts);
    const flat = [];
    pts.forEach((t) => { t.points.forEach((p, i) => { flat.push({ t, p, i }); }); });
    // a stale focus (point text changed under a 409) falls back to the first open point
    const cur = focus === null ? null : (flat.find((x) => ptId(x.t, x.p) === focus) || flat.find((x) => x.p.state === "open") || null);
    const ptOpen = flat.filter((x) => x.p.state === "open").length;
    const sum = d.points_total > 0 ? `${d.points_open} of ${d.points_total} points open` : `${d.open} of ${d.total} open`;
    return (
      <React.Fragment>
        <PlateCard title={d.title || step.title} sum={sum} extra="ivx-head" bodyClass="wb-card-body wb-doc">
          {d.context ? <p>{d.context}</p> : null}
          <p className="wb-iv-tags">{Object.keys(TAGS).map((g) => <span key={g} className="wb-iv-key"><TagPill t={g} />{TAGS[g][1]}</span>)}</p>
        </PlateCard>
        {pts.length ? (
          <PlateCard title="Points" sum={ptOpen ? <span className="hub-pill hub-pill--dashed">{ptOpen} of {flat.length} open</span> : <span className="hub-pill is-good">all settled</span>} extra="ivx-map" bodyClass="wb-card-body wb-doc">
            <ul className="ivx-mapl">
              {pts.map((t) => (
                <li key={t.key} className={`ivx-maprow${cur && cur.t.key === t.key ? " is-cur" : ""}`}>
                  <span className="ivx-mapt">{t.title}</span>
                  <span className="ivx-dots">
                    {t.points.map((p, i) => (
                      <button key={p.sha256} type="button" aria-label={`${t.title} point ${i + 1}, ${PT_STATE[p.state] || p.state}`}
                              className={`ivx-dot is-${p.state}${cur && ptId(cur.t, cur.p) === ptId(t, p) ? " is-on" : ""}`} onClick={() => { go(ptId(t, p)); }} />
                    ))}
                  </span>
                  {t.state === "waived" ? ptSum(t) : null}
                </li>
              ))}
            </ul>
          </PlateCard>
        ) : null}
        {cur ? <FocusCard key={cur.t.key} t={cur.t} p={cur.p} i={cur.i} flat={flat} build={d.build} reload={reload} go={go} words={draft} setWords={setDraft} /> : null}
        {d.topics.map((t) => {
          if (!isPts(t)) return <TopicCard key={t.key} t={t} build={d.build} reload={reload} />;
          if (t.points.some((p) => p.state === "open") && t.state !== "waived") return null;
          return (
            <PlateCard key={t.key} title={t.title} sum={ptSum(t)} bodyClass="wb-card-body wb-doc"
                       acts={[<ActBtn key="e" label="Change" onClick={() => { go(ptId(t, t.points[0])); }} />]}>
              <ul className="ivx-pts">
                {t.points.map((p) => p.state === "answered" && p.words
                  ? <li key={p.sha256} className="ivx-pt is-changed"><span className="ivx-said">{p.words}</span><span className="ivx-was">was: {ptText(p.text)}</span></li>
                  // skipped, or answered by the topic's own words (no words of its own; they show once below, run 7 finding 60)
                  : p.state === "waived" || p.state === "answered" ? <li key={p.sha256} className="ivx-pt"><span>{ptText(p.text)}</span></li>
                  : <li key={p.sha256} className="ivx-pt is-right"><span className="ivx-tick" aria-hidden="true">✓</span><span>{ptText(p.text)}</span></li>)}
              </ul>
              {t.state === "answered" && t.words ? <figure className="wb-said ivx-ans"><figcaption>Your answer</figcaption><blockquote>{t.words}</blockquote></figure> : null}
            </PlateCard>
          );
        })}
      </React.Fragment>
    );
  }

  /* A move checklist (data/workbench/checklists/<slug>.json): one card, groups of round tick boxes (all ticked),
     one Approve that records the unticked keys and the hash of the list shown (api _check_checklist). Once the
     ledger holds an Approve of this hash the card is read-only and shows what was recorded. */
  function ChecklistCard({ d, step, at, locked }) {
    const row = UI.latestRow("checklist", step.path);
    const done = !!d && !!row && row.verdict === "approved" && row.choice === d.list_hash;
    const rec = done ? (row.comment || "").split("\n").filter(Boolean) : [];
    const [off, setOff] = useState({});
    if (!d) {
      return (
        <PlateCard title="This checklist can't be read" sum={<span className="hub-pill is-alert">error</span>} extra="wb-iv-err" bodyClass="wb-card-body wb-doc">
          <p>The list file is missing or broken. Fix it in data/workbench/checklists, then this page picks it up.</p>
        </PlateCard>
      );
    }
    const held = UI.heldBy(`checklist:${d.slug}`);
    const items = d.groups.flatMap((g) => g.items || []);
    const isOff = (k) => (done ? rec.includes(k) : !!off[k]);
    const nOn = items.filter((i) => !isOff(i.key)).length;
    const approve = () => {
      const unticked = items.filter((i) => off[i.key]).map((i) => i.key);
      holdRow("approve", at, { kind: "checklist", doc_path: step.path, build_slug: at.slug, verdict: "approved", choice: d.list_hash, comment: unticked.join("\n") || null },
        () => ({ url: `${API}/decide`, body: { slug: d.slug, kind: "checklist", verdict: "approved", unticked: unticked, list_hash: d.list_hash } }));
    };
    return (
      <PlateCard title={d.title || step.title} sum={done ? <span className="hub-pill is-good">approved</span> : <span className="hub-pill hub-pill--dashed">{nOn} of {items.length} ticked</span>}
                 extra="wb-ck" bodyClass="wb-card-body">
        {d.groups.map((g) => {
          const its = g.items || [], on = its.filter((i) => !isOff(i.key)).length;
          return (
            <section key={g.name} className="wb-ck-group">
              <div className="wb-ck-gh"><span>{g.name}</span><span>{on} of {its.length}</span></div>
              {its.map((i) => (
                <label key={i.key} className="wb-ck-row">
                  <input type="checkbox" checked={!isOff(i.key)} disabled={done || held || locked}
                         onChange={(e) => { const k = i.key, on2 = e.target.checked; setOff((o) => Object.assign({}, o, { [k]: !on2 })); }} />
                  <span className="wb-ck-t">{i.label}</span>
                  {i.needs_admin ? <span className="wb-ck-s">you run it</span> : null}
                </label>
              ))}
            </section>
          );
        })}
        {done ? null : (
          <div className="wb-ck-foot">
            <button type="button" className="hub-btn hub-btn--accent" disabled={held || locked} onClick={approve}>Approve</button>
          </div>)}
        {held ? <p className="wb-lock-note">answered on another page · sending</p> : null}
      </PlateCard>
    );
  }

  /* The cards of a drawn stage: the order-lock note first, then the doc cards or the option set.
     lock is local so a retry that flips it only re-renders this stage. */
  function StageCards({ stage }) {
    const [lock, setLock] = useState(stage.lock);
    const { step, cur, at, d } = stage;
    return (
      <React.Fragment>
        <div className="wb-lock-note" hidden={!lock.locked}>
          {lock.note}
          {lock.failed ? <React.Fragment>{" "}<ActBtn label="retry" onClick={() => {
            lockFor(stage.build, step).then((l2) => { if (stage.gen === S.gen) setLock(l2); });
          }} /></React.Fragment> : null}
        </div>
        {step.kind === "interview" ? <InterviewCards d={d} step={step} at={at} />
          : step.kind === "checklist" ? <ChecklistCard d={d} step={step} at={at} locked={lock.locked} />
          : step.kind === "design" && d
          ? <OptionCards set={d} step={step} st={cur} at={at} locked={lock.locked} lockNote={lock.note} />
          : <DocCards d={d} step={step} st={cur} at={at} locked={lock.locked} />}
      </React.Fragment>
    );
  }

  // ── stage track and carousel ─────────────────────────────────────────────

  function StageTrack({ track }) {
    const { stages, key, slug } = track;
    return (
      <React.Fragment>
        {UI.GROUPS.map(([g, label]) => {
          const members = stages.filter((x) => UI.groupOf(x) === g);
          if (!members.length) return null;
          const s = UI.groupSummary(members), active = members.some((x) => x.key === key && !x.disabled);
          return (
            <button type="button" key={g} data-key={g} disabled={!!s.disabled}
                    className={["hub-tab", s.done && "is-done", s.now && "is-now", active && "active"].filter(Boolean).join(" ")}
                    onClick={s.to ? () => { UI.selectBuild(slug, members.some((x) => x.key === key) ? key : s.to, true); } : undefined}>
              <span className="hub-e3p-stage-dot" aria-hidden="true"></span>
              <span className="wb-stage-t">{label}</span>
              <span className="hub-e3p-stage-sub wb-stage-sub">{s.sub}</span>
            </button>
          );
        })}
      </React.Fragment>
    );
  }

  // options with more than one set: step through them here
  function Carousel({ track, hist }) {
    const sets = track ? track.stages.filter((x) => UI.groupOf(x) === "options" && !x.disabled) : [];
    const at = track ? sets.findIndex((x) => x.key === track.key) : -1;
    const hidden = hist || at < 0 || sets.length < 2;
    if (at < 0 || sets.length < 2) return <div className="wb-opt-car" id="optCar" hidden></div>;
    const cur = sets[at];
    const go = (to) => (to ? () => { UI.selectBuild(track.slug, to.key, true); } : undefined);
    return (
      <div className="wb-opt-car" id="optCar" hidden={hidden}>
        <button type="button" className="hub-btn wb-car-arrow" aria-label="previous option set" disabled={!sets[at - 1]} onClick={go(sets[at - 1])}>‹</button>
        <span className="wb-car-t"><span className={`wb-pip ${cur.done ? "is-approved" : "is-waiting"}`}></span><span className="wb-car-name" title={cur.label}>{cur.label}</span></span>
        <span className="wb-car-count">{`${at + 1} of ${sets.length}`}</span>
        <button type="button" className="hub-btn wb-car-arrow" aria-label="next option set" disabled={!sets[at + 1]} onClick={go(sets[at + 1])}>›</button>
      </div>
    );
  }

  // ── marks walk-through: ?walk=<session>, one card per fixed mark, his Close / Send back ──

  // the view each mark was made on, from its url: /workbench/?walk=... -> "Workbench walk-through"
  const WALK_VIEWS = { walk: "walk-through", build: "option sets", history: "history" };
  function walkPages(marks) {
    const names = marks.map((m) => {
      const [path, query] = (m.url || "/").split(/[?#]/), seg = path.split("/")[1] || (m.title || "").split("·").pop().trim() || "home";
      const v = Object.keys(WALK_VIEWS).find((k) => new URLSearchParams(query || "").has(k));
      return seg.charAt(0).toUpperCase() + seg.slice(1) + (v ? ` ${WALK_VIEWS[v]}` : "");
    });
    return names.filter((x, i) => names.indexOf(x) === i);
  }
  // one state per mark: check waits on him (an answer in its undo window counts as given), closed is done, the rest is on Claude
  function walkState(m) {
    const held = S.markHeld[`${S.walk?.session}:${m.n}`];
    if (held) return held === "close" ? "closed" : "fixing";
    if (m.status === "closed" || m.status === "done") return "closed";
    return m.waits ? "check" : "fixing";   // the server's waiting_on_him, sent on every walk row
  }
  const WALK_RANK = { check: 0, fixing: 1, closed: 2 };
  const WALK_F = [["all", "All", "All"], ["check", "To check", "Check"], ["fixing", "Fixing", "Fixing"], ["closed", "Closed", "Closed"]];
  const walkShown = (m) => !S.walkF || S.walkF === "all" || walkState(m) === S.walkF;
  const ICON = {
    clock: <React.Fragment><circle cx="8" cy="8" r="6.2" /><path d="M8 4.6V8l2.3 1.5" /></React.Fragment>,
    pc: <React.Fragment><rect x="2" y="3" width="12" height="8" rx="1.5" /><path d="M6 13.5h4" /></React.Fragment>,
    code: <path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5" />,
    pin: <React.Fragment><circle cx="8" cy="7" r="2.2" /><path d="M8 14s-4.5-4-4.5-7a4.5 4.5 0 0 1 9 0c0 3-4.5 7-4.5 7z" /></React.Fragment>,
    flag: <path d="M3.5 14V2.5h8l-1.6 3 1.6 3h-8" />,
    stack: <React.Fragment><path d="M8 2 14 5 8 8 2 5z" /><path d="m2 8 6 3 6-3M2 11l6 3 6-3" /></React.Fragment>,
    check: <React.Fragment><circle cx="8" cy="8" r="6.2" /><path d="m5.4 8.2 1.8 1.8 3.4-3.6" /></React.Fragment>,
    you: <React.Fragment><circle cx="8" cy="5.5" r="2.6" /><path d="M3 14c.6-2.8 2.6-4.2 5-4.2s4.4 1.4 5 4.2" /></React.Fragment>,
  };
  const Chips = ({ rows }) => (
    <ul className="wb-wh-chips">
      {rows.map((r) => (
        <li key={r[0]} title={`${r[1]}: ${r[2]}`}>
          <svg className="wb-wh-ic" viewBox="0 0 16 16" aria-hidden="true">{ICON[r[0]]}</svg>
          <span className="wb-wh-k">{r[1]}</span><span className="wb-wh-v">{r[2]}</span>
        </li>))}
    </ul>
  );

  /* The option-set page's head (wb-build-head pick, Question as the title): the open step's question is the title,
     the build and the step's place in it sit in the eyebrow with step arrows, the meta as the walk head's chips,
     and Spec / Options / Plan as its full-width bar. It stands in for the stage tiles and the set carousel. */
  function BuildHead({ track, name }) {
    const { stages, key, slug } = track, open = stages.filter((x) => !x.disabled);
    const i = open.findIndex((x) => x.key === key), cur = open[i];
    if (!cur) return null;
    const sets = open.filter((x) => UI.groupOf(x) === "options"), at = sets.indexOf(cur), g = UI.groupOf(cur);
    const pos = g === "options" ? (sets.length > 1 ? `Set ${at + 1} of ${sets.length}` : "Option set") : g === "interview" ? "Interview" : g === "checklist" ? "Checklist" : g === "spec" ? "Spec" : "Plan";
    const { done, waiting, back } = UI.headCounts(open);
    const groups = UI.GROUPS.map(([k, label]) => ({ k, label, ms: stages.filter((x) => UI.groupOf(x) === k) })).filter((x) => x.ms.length);
    const meta = [["flag", "Stage", groups.filter((x) => x.k === g)[0]?.label + (g === "options" && sets.length > 1 ? ` ${at + 1} of ${sets.length}` : "")],
      ["stack", "Sets", sets.length ? `${sets.length} ${sets.length === 1 ? "set" : "sets"}` : ""], ["check", "Approved", `${done} of ${open.length}`],
      ["you", "Waiting", waiting ? `${waiting} on you` : back ? `${back} with Claude` : ""]].filter((r) => r[2]);
    const go = (s) => (s ? () => { UI.selectBuild(slug, s.key, true); } : undefined);
    return (
      <div className="wb-wh wb-bh">
        <div className="wb-wh-eyebrow wb-bh-eyebrow">
          <span className="wb-bh-b">{name}</span><span aria-hidden="true">·</span><span>{pos}</span>
          <span className="wb-bh-arrs">
            <button type="button" className="wb-bh-arr" aria-label="previous step" disabled={!open[i - 1]} onClick={go(open[i - 1])}>‹</button>
            <button type="button" className="wb-bh-arr" aria-label="next step" disabled={!open[i + 1]} onClick={go(open[i + 1])}>›</button>
          </span>
        </div>
        <div className="wb-wh-t wb-bh-t">{cur.step?.title || cur.label}</div>
        <Chips rows={meta} />
        {groups.length > 1 ? (
          <div className="wb-wh-seg" role="tablist" aria-label="stages" style={{ gridTemplateColumns: `repeat(${groups.length}, minmax(0, 1fr))` }}>
            {groups.map((x) => {
              const s = UI.groupSummary(x.ms);
              return (
                <button key={x.k} type="button" role="tab" aria-selected={x.k === g} disabled={!!s.disabled} onClick={s.to ? go({ key: x.ms.some((m) => m.key === key) ? key : s.to }) : undefined}>
                  <span>{x.label}</span><em>{s.disabled ? "–" : s.done ? "✓" : x.k === "interview" ? s.sub : `${s.closed}/${s.n}`}</em>
                </button>);
            })}
          </div>) : null}
      </div>
    );
  }
  function walkWhen(started) {
    const t = started && new Date(started); if (!t) return "";
    const h = Math.round((Date.now() - t) / 36e5), clock = t.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    const day = new Date().toDateString() === t.toDateString() ? "today" : t.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    return `${day} at ${clock}${h >= 1 && h < 48 ? ` (${h} h ago)` : ""}`;
  }

  /* The walk page's head (wb-walk-head pick, Large title and scope bar): the page the marks are on as the title,
     the meta as icon chips, and a full-width filter over the cards; the cards below sort waiting-on-him first. */
  function WalkHead({ walk }) {
    const ms = walk.marks, n = { all: ms.length, check: 0, fixing: 0, closed: 0 };
    ms.forEach((m) => { n[walkState(m)]++; });
    const meta = [["clock", "Marked", walkWhen(walk.started)], ["pc", "Machine", walk.machine], ["code", "Code", walk.code_commit],
      ["pin", "Marks", `${ms.length} ${ms.length === 1 ? "mark" : "marks"}`]].filter((r) => r[2]);
    const f = S.walkF || "all";
    return (
      <div className="wb-wh">
        <div className="wb-wh-t" title={walk.session}>{walkPages(ms).join(", ")}</div>
        <Chips rows={meta} />
        <div className="wb-wh-seg" role="tablist" aria-label="filter marks">
          {WALK_F.map((g) => (
            <button key={g[0]} type="button" role="tab" aria-selected={f === g[0]} onClick={() => { S.walkF = g[0]; UI.rerender(); }}>
              <span className="wb-wh-l1">{g[1]}</span><span className="wb-wh-l2">{g[2]}</span><em>{n[g[0]]}</em>
            </button>))}
        </div>
      </div>
    );
  }

  function WalkCard({ session, m }) {
    const strip = UI.useStrip(["back", "opts"]);
    // once answered the plate shows the result in place of its buttons
    // fixed: his buttons; sent back: his words; still open: nothing to answer until Claude fixes it
    const asked = <span className="hub-pill">options requested</span>;
    const hk = `${session}:${m.n}`;
    // answered in the drawer or another tab, still sending: locked here as TopicCard is (run 12 finding 105)
    const elsewhere = UI.heldBy(`mark:${hk}`);
    const pillOf = (verdict) => (verdict === "close" ? <span className="hub-pill is-good">closed</span>
      : verdict === "options" ? asked
      : <VerdictPill v="sent_back" />);
    // the head carries only the pill; his words go in the body as You said (a long reply in the head ran three lines)
    // an answer held in its undo window (he left and came back) draws as given, not as Close again
    // held: Claude set it aside with a question (fix_note) and waits on his answer here, not in the terminal
    // it is answered by clicking a numbered answer, never typed (his 223241 #2; `marks/cli.py set fixing` refuses a note without them)
    const choices = m.choices || [];   // the walk API's held_choices: [] unless Claude holds it with a question
    const held = choices.length > 0;
    // only this page's own held answer seeds the card; one held elsewhere is drawn live from `elsewhere`
    // below, so its Undo brings the buttons back (a page loaded mid-hold froze on "closed", run 13)
    const [result, setResult] = useState(S.markHeld[hk] && !elsewhere ? pillOf(S.markHeld[hk])
      : m.status === "fixed" || held ? null
      : m.options ? asked
      : m.reply ? <VerdictPill v="sent_back" />
      : <span className="hub-pill">not fixed yet</span>);
    const [said, setSaid] = useState(m.reply || m.answered || m.comment);
    // every round of his words (api: first comment + ledger send-backs), minus the one quoted as You said; newest first
    // a bare Make options click is a button, not words: quote the last words he wrote instead
    const quote = /^make options:?\s*$/i.test(said || "") && m.notes?.length ? m.notes[m.notes.length - 1].text : said;
    const earlier = (m.notes?.length ? m.notes : [{ label: "First mark", text: m.comment }])
      .filter((x) => x.text && x.text !== quote).reverse();
    // the options rig's three preview kinds: a still, the live page he drives, the live page playing the fix's motion
    const hub = /^\/(?!\/)/.test(m.url || "");
    const views = [["still", "Static"]].concat(hub ? [["live", "Motion interaction"]] : [], hub && m.play ? [["play", "Motion play"]] : []);
    const [view, setView] = useState("still");
    // the live views at his three real windows, the same tabs the option cards use
    const sizes = [["half", "Desktop half"], ["full", "Desktop full"], ["phone", "Phone"]];
    const [size, setSize] = useState("half");
    // after first, full width; the glass toggle flips to the before crop in place
    const [before, setBefore] = useState(!m.after);
    const flip = (b, label) => <button type="button" className="hub-tab" role="tab" aria-selected={before === b} onClick={() => { setBefore(b); }}>{label}</button>;
    const still = (m.after || m.crop) ? (
      <figure className="wb-walk-pic">
        <img src={before ? m.crop : m.after} alt={`${before ? "before" : "after"} mark ${m.n}`} />
        {m.after && m.crop ? <span className="hub-tabs hub-tabs--segmented wb-walk-flip" role="tablist" aria-label="after or before">{flip(false, "After")}{flip(true, "Before")}</span> : null}
      </figure>)
      // an essay mark has no picture: the passage he highlighted stands in for the crop
      : m.quote ? <blockquote className="wb-walk-quote">{m.quote}</blockquote> : null;
    // play: the mark's NN-play.js added to the page once it loads, as the rig adds a set's data-js
    const onPlay = (e) => {
      const d = e.currentTarget.contentDocument;
      if (!d) return;
      const s = d.createElement("script");
      s.src = m.play;
      d.body.appendChild(s);
    };
    // the answer shows on the card once the Hub took it; undo or a refused write puts the buttons back
    const send = (verdict, reply) => {
      const was = [result, said];
      hold(`mark ${m.n} ${{ close: "close", options: "make options" }[verdict] || "send back"}`,
        () => ({ url: "/marks/api/walk/decide", body: { session: session, n: m.n, verdict: verdict, reply: reply }, meta: { markKey: hk, markVerdict: verdict } }),
        () => {
          strip.hide();
          setResult(pillOf(verdict));
          if (verdict === "send_back" || (verdict === "options" && reply)) setSaid(reply);
          // the list row drops this mark from its count now, not when the hold sends
          S.markHeld[hk] = verdict;
          UI.rerender();
          return () => { delete S.markHeld[hk]; UI.rerender(); setResult(was[0]); setSaid(was[1]); };
        },
        () => {
          // the server has it now; the refresh's counts replace the held one (no redraw in between)
          delete S.markHeld[hk];
          // reload so the inbox row's count (or the row itself) follows the answer
          UI.refresh({}, `mark ${m.n} ${{ close: "closed", options: "sent for options" }[verdict] || "sent back"}`);
          return true;
        });
    };
    const defs = {
      back: {
        label: "still off", placeholder: "what is still off…", confirmLabel: "send",
        onConfirm: (t) => {
          if (!t) { setStatus("say what is still off"); return; }
          send("send_back", t);
        },
      },
      // his note rides along to the option set; empty is fine
      opts: {
        label: "note", placeholder: "optional note for the options…", confirmLabel: "make options",
        onConfirm: (t) => { send("options", t); },
      },
    };
    return (
      <PlateCard title={`Mark ${m.n}`} sum={result || (elsewhere && S.markHeld[hk] ? pillOf(S.markHeld[hk]) : null)} bodyClass="wb-card-body wb-doc"
                 strip={<CardStrip strip={strip} defs={defs} />}
                 acts={result || held || elsewhere ? null : [
                   <ActBtn key="c" label="close" icon="check" cls="hub-btn--accent" onClick={() => { send("close"); }} />,
                   <ActBtn key="s" label="send back" icon="back" cls="hub-btn--danger" onClick={(e) => { strip.show("back", e.currentTarget); }} />,
                   // a full Workbench option set for this element instead of one fix; /marks runs it in its own tab
                   <ActBtn key="o" label="make options" icon="options" onClick={(e) => { strip.show("opts", e.currentTarget); }} />,
                 ]}>
        {/* after a send-back, what he said is his latest words; the first comment stays below for context */}
        {/* his words as a quote box that leads the card like a header without being one (mark 053022 #4) */}
        {/* earlier rounds sit under the quote as stacked sheets with an "N earlier" chip (SaidStack, shared with the interview card) */}
        <SaidStack quote={quote || "(no comment)"} earlier={earlier} by={m.by === "claude" ? "Claude marked" : null} />
        {m.fix_note ? <FixNote label={held ? "Claude asks:" : "What changed:"} text={m.fix_note} asks={held ? m.ask || [] : null} /> : null}
        {held && !result && !elsewhere && choices.length ? <AskChoices choices={choices} onSend={(t) => { send("send_back", t); }} /> : null}
        {elsewhere && !result ? <p className="wb-lock-note">answered on another page · sending</p> : null}
        {views.length > 1 ? (
          <div className="hub-tabs hub-tabs--segmented wb-walk-tabs" role="tablist">
            {views.map(([k, label]) => <button key={k} type="button" className="hub-tab" role="tab" aria-selected={view === k} onClick={() => { setView(k); }}>{label}</button>)}
          </div>) : null}
        {view === "still" ? still
          : <>
              <div className="hub-tabs hub-tabs--segmented wb-walk-sizes" role="tablist" aria-label="window size">
                {sizes.map(([k, label]) => <button key={k} type="button" className="hub-tab" role="tab" aria-selected={size === k} onClick={() => { setSize(k); }}>{label}</button>)}
              </div>
              <div className={`wb-walk-live is-${size}`}><iframe key={view} src={m.url} title={`mark ${m.n} live page`} onLoad={view === "play" ? onPlay : undefined}></iframe></div>
            </>}
        {/* a Hub path only: the url came from the browser that saved the mark */}
        {hub ? <p><a href={m.url} target="_blank" rel="noopener">open the live page</a></p> : null}
      </PlateCard>
    );
  }

  Object.assign(UI, {
    decide, decideSet, deleteCards, fetchStep, fetchLedger, lockFor, StageCards, StageTrack, Carousel, WalkCard, WalkHead, BuildHead, walkPages, walkState, walkShown, WALK_RANK,
  });
})();
