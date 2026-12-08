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
     "(Recommended)" marks Claude's pick. A closing "Answer 1, 2 or 3." line goes with them. */
  const CHOICE = /^(\d+)[.)]\s+(.*)$/, PICK = /\s*\((?:my pick|recommended)\)\s*/i;
  /* A leading "**Label**" (the strip's `1. **Label (Recommended)** upside, downside` form) becomes
     label, drawn bold; full is the plain line a recorded answer carries. */
  const choicesOf = (text) => String(text || "").split(/\n+/).map((l) => l.trim().match(CHOICE)).filter(Boolean)
    .map((m) => {
      const t = m[2].replace(PICK, " ").replace(/\s+\*\*/, "**").trim(), b = t.match(/^\*\*(.+?)\*\*\s*(.*)$/);
      const label = b ? b[1].trim() : null, rest = b ? b[2] : t;
      return { n: m[1], label: label, text: rest, full: label ? `${label}${rest ? ": " + rest : ""}` : rest, rec: PICK.test(m[2]) };
    });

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
        onClick={() => { onSend(pick == null ? t : `${pick}${t ? ", " + t : ""}`); }}>send answer</button></div>
    </div>;
  }

  function FixNote({ label, text, asks }) {
    let lines = String(text).split(/\n+/).map((l) => l.trim()).filter(Boolean);
    if (asks && lines.some((l) => CHOICE.test(l))) lines = lines.filter((l) => !CHOICE.test(l) && !/^answer\s+\d/i.test(l));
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
          <p className="wb-note-chip">{(k === "-" ? "\u2212" : k) + " " + li.length + " " + NOTE_MARK[k][1]}</p>
          <ul>{li}</ul>
        </section>)}</div> : null}</div>;
  }

  /* POST a held write. fetch rejects only when no response came back: on this box that is the Hub
     restarting (other sessions restart it often; it takes ~10 s to listen again). A write that hit
     that gap used to revert with one line in the status bar, which read as the pick resetting
     (2026-11-11, league-overlay-card F). So it retries every 2 s for a minute before giving up.
     An HTTP error is an answer, never retried. */
  const RETRY_MS = 2000, RETRY_FOR_MS = 60000;

  function post(url, body, label) {
    const t0 = Date.now();
    const once = () => fetch(url, { method: "POST", headers: JSON_HEADERS, keepalive: true, body: JSON.stringify(body) })
      .catch((e) => {
        if (Date.now() - t0 >= RETRY_FOR_MS) throw new Error(`the Hub did not answer for a minute; ${label} not recorded`);
        setStatus(`the Hub is restarting; ${label} will send when it is back…`);
        return new Promise((ok) => { setTimeout(ok, RETRY_MS); }).then(once);
      });
    return once();
  }

  // ── writes ───────────────────────────────────────────────────────────────

  /* The ledger row a write will record, drawn now so the click lands at once. It sits in S.pend,
     which every ledger load re-appends, until its write settles: the server's row then replaces it.
     Returns [settle, revert]; revert takes it back after an undo or a failed write. */
  function provisional(row) {
    const r = Object.assign({ seq: Number.MAX_SAFE_INTEGER, decided_at: new Date().toISOString().slice(0, 19).replace("T", " ") }, row);
    S.pend.push(r);
    S.history = S.history.concat([r]);
    UI.redraw();
    const settle = () => { S.pend = S.pend.filter((x) => x !== r); };
    return [settle, () => { settle(); S.history = S.history.filter((x) => x !== r); UI.redraw(); }];
  }

  // runs before the success refresh's ledger load lands, so the server row takes over cleanly
  const settled = (settle, p) => p.then((row) => { settle(); return row; });

  function decide(doc, step, at, verdict, comment) {
    if (!doc) return;
    const [settle, back] = provisional({ kind: step.kind, doc_path: step.path, build_slug: at.slug, verdict: verdict, comment: comment || null });
    hold(verdict, () => settled(settle, decideNow(doc, step, at, verdict, comment)), back);
  }

  /* Resolves to the recorded row, or null after reporting the failure. */
  function decideNow(doc, step, at, verdict, comment) {
    setStatus(`recording ${verdict}…`);
    // keepalive (in post): a held write sent as the tab closes must outlive it
    return post(`${API}/decide`, {
      slug: step.slug, kind: step.kind, path: step.path,
      rendered_sha256: doc.sha256, verdict: verdict, comment: comment,
    }, verdict).then((r) => {
      if (r.status === 409) {
        // stale page: the doc changed, or it is already approved at this version
        return r.json().catch(() => ({})).then((e) => {
          const why = `${e.error || "this document changed since it was rendered"}; nothing recorded`;
          // reopen refetches the doc and the ledger; a redraw would keep the stale copy
          if (UI.isAt(at)) UI.reopen(at, why); else setStatus(why);
          return null;
        });
      }
      if (!r.ok) return r.json().then((e) => { throw new Error(e.error || "failed"); });
      return r.json();
    }).then((row) => {
      if (row) UI.refresh(at, `${verdict} recorded`);
      return row;
    }).catch((e) => { setStatus(msgOf(e)); return null; });
  }

  // the cards a delete or fork drops leave the grid at the click; the returned function puts them back
  function hideCards(letters) {
    const els = letters.map((L) => document.getElementById(`opt-${L.toLowerCase()}`)).filter(Boolean);
    els.forEach((el) => { el.hidden = true; });
    return () => { els.forEach((el) => { el.hidden = false; }); };
  }

  /* Resolves to the folder's new hash, or null after reporting the failure or his undo. */
  function deleteCards(set, at, letters) {
    set.pending = (set.pending || 0) + 1;
    return hold(`delete ${letters.join(", ")}`, () => deleteNow(set, at, letters), hideCards(letters))
      .then((sha) => { set.pending--; return sha; });
  }

  function idxOf(L) { return /^\d+$/.test(L) ? +L - 1 : L.charCodeAt(0) - 65; }

  /* letters are positions in the render he clicked on. Writes from that render run one after another
     (UI.hold queues them), and each removed card shifts the later ones left, so a second delete is
     mapped through set.gone to where its card sits now, and carries each card's title so the server
     refuses a letter that no longer names that card. */
  function deleteNow(set, at, letters) {
    const gone = set.gone || (set.gone = []);
    const live = letters.filter((L) => gone.indexOf(L) < 0);
    if (!live.length) return Promise.resolve(set.sha256);
    const now = live.map((L) => letter(idxOf(L) - gone.filter((G) => idxOf(G) < idxOf(L)).length));
    setStatus(`deleting ${live.join(", ")}…`);
    return post(`${API}/option/delete`,
      { set: set.slug, letters: now, titles: live.map((L) => (set.titles || [])[idxOf(L)] || ""), sha256: set.sha256 },
      `delete ${live.join(", ")}`).then((r) => {
      if (r.status === 409) { staleSet(at); return null; }
      return r.json().then((b) => {
        if (!r.ok) throw new Error(b.error || "failed");
        gone.push(...live);
        set.sha256 = b.sha256;
        setStatus(`deleted ${live.join(", ")}`);
        return b.sha256;
      });
    }).catch((e) => { setStatus(msgOf(e)); return null; });
  }

  function staleSet(at) {
    if (UI.isAt(at)) UI.reopen(at, "this option set changed since it was rendered; reloaded, nothing recorded");
    else setStatus("that option set changed since it was rendered; nothing recorded");
  }

  function decideSet(set, at, verdict, comment, choice) {
    const [settle, back] = provisional({ kind: "design", doc_path: set.path, build_slug: at.slug, verdict: verdict, comment: comment || null, choice: choice || null });
    hold(choice ? `pick ${choice}` : verdict, () => settled(settle, decideSetNow(set, at, verdict, comment, choice)), back);
  }

  /* Resolves to the recorded row, or null after reporting the failure. */
  function decideSetNow(set, at, verdict, comment, choice) {
    setStatus(`recording ${choice ? `pick ${choice}` : verdict}…`);
    return post(`${API}/decide`, { slug: set.slug, kind: "design", path: set.path,
      rendered_sha256: set.sha256, verdict: verdict, comment: comment, choice: choice },
      choice ? `pick ${choice}` : verdict).then((r) => {
      if (r.status === 409) {
        // the same pick again is "already approved", not a changed set
        return r.json().catch(() => ({})).then((e) => {
          if (/already approved/.test(e.error || "")) setStatus(`pick ${choice} is already recorded`);
          else if (/already recorded|sent back at this version|abandoned/.test(e.error || "")) setStatus(e.error);
          else staleSet(at);
          return null;
        });
      }
      if (!r.ok) return r.json().then((e) => { throw new Error(e.error || "failed"); });
      return r.json();
    }).then((row) => {
      if (row) UI.refresh(at, `${choice ? `pick ${choice}` : verdict} recorded`);
      return row;
    }).catch((e) => { setStatus(msgOf(e)); return null; });
  }

  // ── step fetches and the order lock ──────────────────────────────────────

  /* A step's current document or option set, memoised per stage open so the track,
     the lock and the card share one request each. A failure is not kept, so retry refetches. */
  function fetchStep(s) {
    const memo = S.memo;
    if (s.kind === "interview" && s.error) return Promise.resolve(null);  // malformed: the card names s.error
    if (memo[s.key]) return memo[s.key];
    const url = s.kind === "interview" ? `${API}/interview?build=${encodeURIComponent(s.slug)}` : s.kind === "design" ? `${API}/option?set=${encodeURIComponent(s.key)}` : `${API}/doc?path=${encodeURIComponent(s.path)}`;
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
    const before = b.steps.slice(0, b.steps.indexOf(step));
    return fetchLedger().then(() => {
      for (const s of before) {
        if (s.kind === "interview") { if (!UI.interviewClosed(s)) return { locked: true, note: "answer the interview first" }; continue; }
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
  // a preview tab bar sits right before its .lgx-row; show frame k, mark tab k selected
  function showFrame(bar, k) {
    const frames = Array.prototype.filter.call(bar.nextElementSibling.children, (c) => c.matches(".lgx-desk, .lgx-phone"));
    frames.forEach((f, i) => { f.hidden = i !== k; });
    Array.prototype.forEach.call(bar.children, (b, i) => { b.setAttribute("aria-selected", String(i === k)); });
  }

  // Changes only (his pick 2026-11-16, the default view): inside a live frame, keep what the option names in
  // data-focus (a CSS selector list) plus the chain of boxes holding it, and hide every sibling along that chain.
  // CSS hides siblings a re-render adds; the observer re-marks when the named part itself is re-rendered.
  // Nothing found yet (the page still loading) shows the full page, never a blank frame.
  const FOCUS_CSS = "html.wb-focus .wb-fp>:not(.wb-fp):not(.wb-fx):not(#wb-guard-note):not([class*=toast]){display:none!important}";
  function focusFrame(fr) {
    const sel = fr.dataset.focus, doc = fr.contentDocument;
    if (!sel || !doc || !doc.documentElement || doc.location.href === "about:blank") return;
    const html = doc.documentElement, on = !fr.closest(".opt")?.classList.contains("wb-full");
    if (!doc.getElementById("wb-focus-css")) {
      const s = doc.createElement("style");
      s.id = "wb-focus-css";
      s.textContent = FOCUS_CSS;
      (doc.head || html).appendChild(s);
    }
    let queued = false;
    const mark = () => {
      queued = false;
      let hits;
      try { hits = doc.querySelectorAll(sel); } catch (e) { return; } // a bad selector leaves the full page
      doc.querySelectorAll(".wb-fp, .wb-fx").forEach((el) => { el.classList.remove("wb-fp", "wb-fx"); });
      hits.forEach((el) => {
        el.classList.add("wb-fx");
        for (let p = el.parentElement; p; p = p.parentElement) p.classList.add("wb-fp");
      });
      const was = html.classList.contains("wb-focus");
      html.classList.toggle("wb-focus", on && hits.length > 0);
      if (!was && html.classList.contains("wb-focus") && doc.scrollingElement) doc.scrollingElement.scrollTop = 0;
    };
    if (fr.__wbMo) fr.__wbMo.disconnect();
    fr.__wbMo = new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(mark); } });
    fr.__wbMo.observe(html, { childList: true, subtree: true });
    mark();
  }

  function OptionCards({ set, step, st, at, locked: orderLocked, lockNote }) {
    const [n, setN] = useState(0);
    const strip = UI.useStrip(["fork", "back"]);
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
    const locked = orderLocked || !!picked || closed;
    const lockRef = useRef(locked);
    lockRef.current = locked;
    // one card is a before/after review, not a choice: no letters, ticks, fork or delete, just approve / send back
    const review = (set.options.match(/<article class="opt\b/g) || []).length === 1;
    const htmlRef = useRef(null);
    if (htmlRef.current === null) {
      htmlRef.current = "<style>" + set.styles + "</style>" +
        '<div class="wb-rig' + (review ? " wb-review" : "") + '">' + set.head + (set.mark || "") + '<div class="wb-grid" id="optGrid">' + set.options + "</div></div>";
    }
    const pickA = () => {
      const h = grid().querySelector(".opt h2");
      if (!lockRef.current) decideSet(set, at, "approved", h ? `title: ${h.textContent.replace(/\s+/g, " ").trim()}` : null, "A");
    };

    const grid = () => bodyRef.current.querySelector("#optGrid");
    // a card hidden by a held delete is gone as far as the ticks go
    const sel = () => Array.prototype.map.call(grid().querySelectorAll(".opt:not([hidden]) [data-sel]:checked"), (c) => c.dataset.sel);
    // what a fork keeps is fixed at the click that opened it, not read again at confirm
    const keepRef = useRef([]);

    /* keep these letters, drop every other card of this render, send back for 4 branches */
    function forkFrom(keep, note) {
      const titles = keep.map((L) => (set.titles || [])[idxOf(L)] || L);
      const drop = [];
      for (let i = 0; i < totalRef.current; i++) if (keep.indexOf(letter(i)) < 0) drop.push(letter(i));
      const comment = `fork: add 4 new options that branch from the kept ones (${titles.join("; ")})${note ? `. Note: ${note}` : ""}`;
      hold(`fork ${keep.join(", ")}`, () => deleteNow(set, at, drop).then((sha) => (
        sha ? decideSetNow(Object.assign({}, set, { sha256: sha }), at, "sent_back", comment, null) : null
      )), hideCards(drop));
    }

    useLayoutEffect(() => {
      const g = grid(), observers = [];
      // the title at each letter of this render, read the way the server reads it (api.py card_title)
      set.titles = Array.prototype.map.call(g.querySelectorAll(".opt"), (opt) => {
        const h = opt.querySelector("h2");
        return h ? h.textContent.replace(/\s+/g, " ").trim() : "";
      });
      Array.prototype.forEach.call(g.querySelectorAll(".opt"), (opt, i) => {
        const L = letter(i);
        opt.id = `opt-${L.toLowerCase()}`;
        opt.dataset.letter = L;
        if (picked && picked.choice === L) opt.classList.add("picked");
        if (review) return;
        const head = document.createElement("div");
        head.className = "opt-head";
        head.innerHTML = `<label class="wb-sel" title="select ${L}"><input type="checkbox" data-sel="${L}" aria-label="select option ${L}"></label><span class="wb-badge">${L}</span>`;
        // title reads as the first line of the description, not the header
        const h2 = opt.querySelector("h2"), spec = opt.querySelector(".spec");
        // collapsed, the card is just this head, so the title rides in it to say which option is folded
        const ft = document.createElement("span");
        ft.className = "wb-fold-t";
        ft.textContent = h2 ? h2.textContent.replace(/\s+/g, " ").trim() : "";
        head.appendChild(ft);
        head.insertAdjacentHTML("beforeend", `<button type="button" class="hub-btn wb-fold" data-fold aria-expanded="true" aria-label="collapse option ${L}" title="collapse ${L}">▾</button>`);
        // tagged: once moved below the stage, a bare querySelector("h2") finds a preview heading first
        if (h2) h2.classList.add("opt-title");
        if (h2 && spec) spec.insertBefore(h2, spec.firstChild);
        opt.insertBefore(head, opt.firstChild);
        // the card's own submission row at its foot: a note box that is always there, then the pick
        const foot = document.createElement("div");
        foot.className = "opt-submit";
        foot.innerHTML = `<textarea class="wb-textarea" data-note="${L}" placeholder="optional note for the build or the fork" aria-label="note for option ${L}"></textarea>` +
          `<div class="opt-acts"><button type="button" class="hub-btn hub-btn--danger" data-del="${L}">delete ${L}</button>` +
          `<button type="button" class="hub-btn" data-fork="${L}">fork ${L}</button>` +
          `<button type="button" class="hub-btn hub-btn--accent" data-pick="${L}">pick ${L}</button></div>`;
        opt.appendChild(foot);
        const stage = opt.querySelector(".stage");
        if (stage) {
          const wrap = document.createElement("div");
          wrap.className = "stage-wrap";
          stage.parentNode.insertBefore(wrap, stage);
          wrap.appendChild(stage);
          const meta = document.createElement("div");
          meta.className = "stage-meta";
          wrap.appendChild(meta);
          const ro = new ResizeObserver((en) => {
            meta.textContent = `stage · ${Math.round(en[0].contentRect.width)}px`;
          });
          ro.observe(stage);
          observers.push(ro);
        }
      });
      // two-frame previews become Desktop / Phone tabs: one frame at a time, at the card's full width
      Array.prototype.forEach.call(g.querySelectorAll(".lgx-row"), (row) => {
        const frames = Array.prototype.filter.call(row.children, (c) => c.matches(".lgx-desk, .lgx-phone"));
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
          b.textContent = cap ? cap.textContent.trim() : (f.matches(".lgx-phone") ? "Phone" : "Desktop");
          b.dataset.lgx = String(k);
          bar.appendChild(b);
        });
        row.classList.add("wb-tabbed");
        row.parentNode.insertBefore(bar, row);
        showFrame(bar, 0);
      });
      // the pick leads the grid; letters stay in document order, so C still reads C
      const pickedOpt = g.querySelector(".opt.picked");
      if (pickedOpt) g.prepend(pickedOpt);
      // live previews: the real Hub page in an iframe (same origin), with the set's own css and js from
      // its assets/ folder added once it loads. src goes on last: moving an iframe in the DOM reloads it.
      // Each frame boots a whole Hub page (~42 requests), so src waits until the frame is near the
      // viewport and on its open tab (a hidden tab is display:none, which never intersects): all 12 at
      // once was 22 s and 664 requests on 2026-11-03.
      // wb_preview=1 makes the Hub put its save blocker first in the frame's <head> (workbench/preview_guard.py)
      const previewSrc = (u) => { const [p, h] = u.split("#"); return p + (p.includes("?") ? "&" : "?") + "wb_preview=1" + (h !== undefined ? "#" + h : ""); };
      const lazy = new IntersectionObserver((en) => {
        en.forEach((e) => {
          if (e.isIntersecting && !e.target.dataset.on) { e.target.dataset.on = "1"; e.target.src = previewSrc(e.target.dataset.src); }
        });
      }, { rootMargin: "400px 0px" });
      // and unloads it once it is far off screen or on a closed tab (display:none never intersects): only the
      // frames near the view keep a Hub page running. Coming back reloads it, so what was tried there resets.
      const far = new IntersectionObserver((en) => {
        en.forEach((e) => {
          if (!e.isIntersecting && e.target.dataset.on) { delete e.target.dataset.on; e.target.src = "about:blank"; }
        });
      }, { rootMargin: "1600px 0px" });
      observers.push(lazy, far);
      Array.prototype.forEach.call(g.querySelectorAll("iframe.wb-live[data-src]"), (fr) => {
        const asset = (p) => `${API}/option/asset?set=${encodeURIComponent(set.slug)}&path=${encodeURIComponent(p)}`;
        const list = (a) => (fr.dataset[a] || "").split(/\s+/).filter(Boolean);
        fr.addEventListener("load", () => {
          const doc = fr.contentDocument;
          if (!doc || !fr.dataset.on || doc.location.href === "about:blank") return;
          focusFrame(fr);
          list("css").forEach((p) => {
            const l = doc.createElement("link");
            l.rel = "stylesheet";
            l.href = asset(p);
            doc.head.appendChild(l);
          });
          list("js").forEach((p) => {
            const s = doc.createElement("script");
            s.src = asset(p);
            s.async = false; // run in listed order: a shared prototype before the option's own script
            doc.body.appendChild(s);
          });
        });
        lazy.observe(fr);
        far.observe(fr);
      });
      // Changes / Full page: a card whose frames name the part they change (data-focus) opens on Changes
      Array.prototype.forEach.call(g.querySelectorAll(".opt"), (opt) => {
        const wrap = opt.querySelector(".stage-wrap");
        if (!wrap || !opt.querySelector("iframe.wb-live[data-focus]")) return;
        const bar = document.createElement("div");
        bar.className = "hub-tabs hub-tabs--segmented wb-view-tabs";
        bar.setAttribute("role", "tablist");
        bar.setAttribute("aria-label", "preview view");
        bar.innerHTML = `<button type="button" class="hub-tab" role="tab" data-view="focus" aria-selected="true">Changes only</button>` +
          `<button type="button" class="hub-tab" role="tab" data-view="full" aria-selected="false">Full page</button>`;
        wrap.parentNode.insertBefore(bar, wrap);
      });
      totalRef.current = g.querySelectorAll(".opt").length;

      const onChange = (e) => {
        if (!e.target.matches("[data-sel]")) return;
        e.target.closest(".opt").classList.toggle("selected", e.target.checked);
        setN(sel().length);
      };
      const onClick = (e) => {
        const t = e.target.closest("[data-lgx]");
        if (t) { showFrame(t.parentNode, +t.dataset.lgx); return; }
        const v = e.target.closest("[data-view]");
        if (v) {
          const opt = v.closest(".opt");
          Array.prototype.forEach.call(v.parentNode.children, (b) => { b.setAttribute("aria-selected", String(b === v)); });
          opt.classList.toggle("wb-full", v.dataset.view === "full");
          Array.prototype.forEach.call(opt.querySelectorAll("iframe.wb-live"), focusFrame);
          return;
        }
        const f = e.target.closest("[data-fold]");
        if (f) {
          const opt = f.closest(".opt"), L = opt.id.slice(4).toUpperCase(), folded = opt.classList.toggle("folded");
          f.setAttribute("aria-expanded", String(!folded));
          f.setAttribute("aria-label", `${folded ? "expand" : "collapse"} option ${L}`);
          f.title = `${folded ? "expand" : "collapse"} ${L}`;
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
          deleteCards(set, at, [L]).then((sha) => { if (sha && !set.pending) UI.reopen(at, `deleted ${L} "${t}"`); });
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
        if (p && !lockRef.current) {
          const note = p.closest(".opt").querySelector("[data-note]").value.replace(/\s+/g, " ").trim();
          const lines = [];
          if (h) lines.push(`title: ${h.textContent.replace(/\s+/g, " ").trim()}`);
          if (note) lines.push(`note: ${note}`);
          decideSet(set, at, "approved", lines.length ? lines.join("\n") : null, p.dataset.pick);
        }
      };
      g.addEventListener("change", onChange);
      g.addEventListener("click", onClick);
      return () => {
        g.removeEventListener("change", onChange);
        g.removeEventListener("click", onClick);
        observers.forEach((o) => { o.disconnect(); });
      };
    }, []);

    // the order lock also gates the Pick buttons and note boxes the decoration added
    useLayoutEffect(() => {
      // the reason rides in every card (note box placeholder, button tooltip): the set-top note is
      // out of sight once he scrolls (mark 030000 #1, "why is this greyed out")
      const why = !locked ? "" : picked ? `locked: ${picked.choice || "an option"} is picked, the set is final`
        : closed ? "locked: this set is closed" : `locked: ${lockNote || "an earlier step isn't approved"}`;
      Array.prototype.forEach.call(grid().querySelectorAll("[data-pick], [data-note], [data-del], [data-fork]"), (p) => {
        p.disabled = locked;
        if (p.matches("[data-note]")) {
          if (p.dataset.ph === undefined) p.dataset.ph = p.placeholder;
          p.placeholder = why || p.dataset.ph;
        } else p.title = why;
      });
    }, [locked, lockNote]);

    /* Carousel: one card at a time, full screen. The rig itself goes to the top layer as a popover,
       so no card moves in the DOM: moving an iframe reloads it, and the card listeners stay wired. */
    function carousel() {
      const rig = bodyRef.current.querySelector(".wb-rig");
      const cards = () => Array.prototype.filter.call(grid().querySelectorAll(".opt"), (o) => !o.hidden);
      let i = 0;
      const bar = document.createElement("div");
      bar.className = "wb-car-bar";
      bar.innerHTML = '<button type="button" class="hub-btn" data-car="-1" aria-label="previous option">‹ prev</button>' +
        '<span class="wb-car-t" aria-live="polite"></span>' +
        '<button type="button" class="hub-btn" data-car="1" aria-label="next option">next ›</button>' +
        '<button type="button" class="hub-btn" data-car="x" aria-label="close carousel">close</button>';
      const show = (k) => {
        const c = cards();
        i = (k + c.length) % c.length;
        c.forEach((o, j) => { o.classList.toggle("wb-cur", j === i); });
        const t = c[i].querySelector(".opt-title");
        bar.querySelector(".wb-car-t").textContent = `${c[i].dataset.letter}${t ? ` · ${t.textContent.replace(/\s+/g, " ").trim()}` : ""} · ${i + 1} / ${c.length}`;
        rig.scrollTop = 0;
      };
      const onBar = (e) => {
        const b = e.target.closest("[data-car]");
        if (!b) return;
        if (b.dataset.car === "x") rig.hidePopover(); else show(i + +b.dataset.car);
      };
      // arrows step, Escape closes; typing in a note box keeps its own keys
      const onKey = (e) => {
        if (e.target.closest("textarea, input")) return;
        if (e.key === "ArrowLeft") show(i - 1);
        else if (e.key === "ArrowRight") show(i + 1);
        else if (e.key === "Escape") rig.hidePopover();
        else return;
        e.preventDefault();
      };
      /* swipe: a mostly-sideways drag of 60px steps. A drag that starts on something that scrolls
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
        if (x0 === null) return;
        const t = e.changedTouches[0], dx = t.clientX - x0, dy = t.clientY - y0;
        x0 = null;
        if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) show(i + (dx < 0 ? 1 : -1));
      };
      const onToggle = (e) => {
        if (e.newState !== "closed") return;
        rig.removeEventListener("toggle", onToggle);
        rig.removeEventListener("touchstart", onStart);
        rig.removeEventListener("touchend", onEnd);
        document.removeEventListener("keydown", onKey);
        bar.remove();
        rig.classList.remove("wb-carousel");
        cards().forEach((o) => { o.classList.remove("wb-cur"); });
        rig.removeAttribute("popover");
      };
      bar.addEventListener("click", onBar);
      rig.prepend(bar);
      rig.setAttribute("popover", "manual");
      rig.classList.add("wb-carousel");
      rig.addEventListener("toggle", onToggle);
      rig.addEventListener("touchstart", onStart, { passive: true });
      rig.addEventListener("touchend", onEnd);
      document.addEventListener("keydown", onKey);
      show(0);
      rig.showPopover();
      bar.querySelector('[data-car="1"]').focus();
    }

    const total = totalRef.current;
    const defs = {
      fork: {
        label: "", placeholder: "optional note for the new options", confirmLabel: "confirm fork",
        onConfirm: (note) => {
          const s = keepRef.current;
          // a fork keeps the ticked cards; nothing ticked would drop every card
          if (!s.length) { setStatus("tick at least one option to keep"); return; }
          strip.hide();
          forkFrom(s, note);
        },
      },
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
                   <ActBtn key="c" label="carousel" onClick={carousel} />,
                   <ActBtn key="f" label={n ? `fork ${n} selected` : "fork selected"} disabled={locked || !n}
                           onClick={(e) => {
                             const s = sel();
                             keepRef.current = s;
                             strip.show("fork", e.currentTarget, `keep ${s.join(", ")}, drop the other ${total - s.length}, and get 4 new options that branch from them`);
                           }} />,
                   <ActBtn key="d" label={n ? `delete ${n} selected` : "delete selected"} disabled={locked || !n || n === total}
                           onClick={() => {
                             const s = sel();
                             if (!confirm(`Delete option${s.length > 1 ? "s" : ""} ${s.join(", ")}? The rest re-letter.`)) return;
                             deleteCards(set, at, s).then((sha) => { if (sha && !set.pending) UI.reopen(at, `deleted ${s.join(", ")}`); });
                           }} />,
                   <ActBtn key="b" label="send back" cls="hub-btn--danger" disabled={locked}
                           onClick={(e) => { strip.show("back", e.currentTarget); }} />,
                 ]} />
    );
  }

  // ── interview cards ──────────────────────────────────────────────────────

  const TAGS = { you: ["You", "you said it"], disk: ["Disk", "read from files on disk"], proposed: ["Proposed", "Claude's proposal, not yet decided"] };
  const TagPill = ({ t }) => <span className={`wb-tag wb-tag--${t}`}>{TAGS[t] ? TAGS[t][0] : t}</span>;
  const IV_STATE = { open: ["open", "hub-pill hub-pill--dashed"], confirmed: ["right as is", "hub-pill is-good"],
    answered: ["answered", "hub-pill is-good"], waived: ["waived", "hub-pill is-warn"] };
  const StatePill = ({ s }) => { const p = IV_STATE[s] || [s, "hub-pill hub-pill--dashed"]; return <span className={p[1]}>{p[0]}</span>; };

  /* One topic: Right as is / Answer / Waive (or choice buttons + Waive), each posting once to /interview/answer. The draft lives in this
     card (keyed by topic key), so a reload of the interview never touches the other cards' boxes. */
  function TopicCard({ t, build, reload }) {
    const strip = UI.useStrip(["answer"]);
    const [busy, setBusy] = useState(false);
    const [changed, setChanged] = useState(false);
    const [editing, setEditing] = useState(false);
    function send(action, words) {
      if (busy) return;
      setBusy(true); setChanged(false);
      setStatus(`recording ${t.title}…`);
      post(`${API}/interview/answer`, { build: build, key: t.key, sha256: t.sha256, action: action, words: words || "" }, t.title).then((r) => {
        if (r.status === 409) {
          // the topic moved under him: his words stay in the box, the card reloads to the new text
          setChanged(true);
          if (action === "answer") strip.show("answer", null);
          return reload(`${t.title} changed; reloaded, nothing recorded`);
        }
        if (!r.ok) return r.json().catch(() => ({})).then((e) => { throw new Error(e.error || "failed"); });
        return r.json().then(() => {
          if (action === "answer") { strip.hide(); strip.setVal("answer", ""); }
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
    const lines = t.answer || [];
    const choices = choicesOf(lines.join("\n"));
    const facts = choices.length ? lines.filter((a) => !CHOICE.test(a.trim())) : lines;
    const settled = t.state !== "open" && !editing;
    const pickWords = (w) => {
      const s = String(w), i = s.indexOf(","), c = choices.find((x) => x.n === (i < 0 ? s : s.slice(0, i)));
      return c ? `${c.n}. ${c.full}${i < 0 ? "" : s.slice(i)}` : s;
    };
    const waive = <ActBtn key="w" label="Waive" disabled={busy || t.state === "waived"} onClick={() => { send("waive"); }} />;
    const acts = settled ? [<ActBtn key="e" label="Change" disabled={busy} onClick={() => { setEditing(true); }} />]
      : choices.length ? [waive]
      : [
          <ActBtn key="c" label="Right as is" cls="hub-btn--accent" disabled={busy || t.state === "confirmed"} onClick={() => { send("confirm"); }} />,
          <ActBtn key="a" label="Answer" disabled={busy} onClick={(e) => {
            if (!strip.vals.answer && t.words) strip.setVal("answer", t.words);
            strip.show("answer", e.currentTarget);
          }} />,
          waive,
        ];
    return (
      <PlateCard title={t.title} sum={<StatePill s={t.state} />} bodyClass="wb-card-body wb-doc" strip={<CardStrip strip={strip} defs={defs} />}
                 acts={acts}>
        {changed ? <p className="wb-lock-note">This topic changed while you were reading it. The card is reloaded; your words are kept in the box above, send them again if they still fit.</p> : null}
        <p className="wb-iv-tags">{(t.tags || []).map((g) => <TagPill key={g} t={g} />)}</p>
        {facts.length ? <ul className="wb-iv-ans">{facts.map((a, i) => <li key={i}>{a}</li>)}</ul> : null}
        {choices.length && !settled ? <AskChoices choices={choices} onSend={(w) => { send("answer", pickWords(w)); }} /> : null}
        {t.state === "answered" && t.words ? <div className="wb-iv-said"><p className="wb-note-label">Your answer</p><p>{t.words}</p></div> : null}
        {(t.earlier || []).length ? <div className="wb-iv-earlier"><p className="wb-note-label">You said before</p>
          <ul>{t.earlier.map((w, i) => <li key={i}>{w}</li>)}</ul></div> : null}
      </PlateCard>
    );
  }

  /* d = GET /interview for this build; null = malformed or unreadable, so the card names the problem
     (the fresh step, since a reload may have found the file broken after this stage opened). */
  function InterviewCards({ d, step, at }) {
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
    return (
      <React.Fragment>
        <PlateCard title={d.title || step.title} sum={`${d.open} of ${d.total} open`} bodyClass="wb-card-body wb-doc">
          {d.context ? <p>{d.context}</p> : null}
          <p className="wb-iv-tags">{Object.keys(TAGS).map((g) => <span key={g} className="wb-iv-key"><TagPill t={g} />{TAGS[g][1]}</span>)}</p>
        </PlateCard>
        {d.topics.map((t) => <TopicCard key={t.key} t={t} build={d.build} reload={reload} />)}
      </React.Fragment>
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
    const held = S.markHeld[`${S.walk && S.walk.session}:${m.n}`];
    if (held) return held === "close" ? "closed" : "fixing";
    if (m.status === "closed" || m.status === "done") return "closed";
    return m.status === "fixed" || (m.status === "fixing" && m.fix_note && !m.reply && !m.options) ? "check" : "fixing";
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
    const pos = g === "options" ? (sets.length > 1 ? `Set ${at + 1} of ${sets.length}` : "Option set") : g === "interview" ? "Interview" : g === "spec" ? "Spec" : "Plan";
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
        <div className="wb-wh-eyebrow">Marks on</div>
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
    const strip = UI.useStrip(["back", "opts", "answer"]);
    // once answered the plate shows the result in place of its buttons
    // fixed: his buttons; sent back: his words; still open: nothing to answer until Claude fixes it
    const asked = <span className="hub-pill">options requested</span>;
    const hk = `${session}:${m.n}`;
    const pillOf = (verdict) => (verdict === "close" ? <span className="hub-pill is-good">closed</span>
      : verdict === "options" ? asked
      : <VerdictPill v="sent_back" />);
    // the head carries only the pill; his words go in the body as You said (a long reply in the head ran three lines)
    // an answer held in its undo window (he left and came back) draws as given, not as Close again
    // held: Claude set it aside with a question (fix_note) and waits on his answer here, not in the terminal
    const held = m.status === "fixing" && m.fix_note && !m.reply && !m.options;
    const choices = held ? choicesOf(m.fix_note) : [];
    const [result, setResult] = useState(S.markHeld[hk] ? pillOf(S.markHeld[hk])
      : m.status === "fixed" || held ? null
      : m.options ? asked
      : m.reply ? <VerdictPill v="sent_back" />
      : <span className="hub-pill">not fixed yet</span>);
    const [said, setSaid] = useState(m.reply || m.answered || m.comment);
    const [showPrev, setShowPrev] = useState(false);
    // every round of his words (api: first comment + ledger send-backs), minus the one quoted as You said; newest first
    // a bare Make options click is a button, not words: quote the last words he wrote instead
    const quote = /^make options:?\s*$/i.test(said || "") && m.notes && m.notes.length ? m.notes[m.notes.length - 1].text : said;
    const earlier = (m.notes && m.notes.length ? m.notes : [{ label: "First mark", text: m.comment }])
      .filter((x) => x.text && x.text !== quote).reverse();
    const whenOf = (at) => { const d = new Date(at); return isNaN(d) ? "" : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };
    // the options rig's three preview kinds: a still, the live page he drives, the live page playing the fix's motion
    const hub = /^\/(?!\/)/.test(m.url || "");
    const views = [["still", "Static"]].concat(hub ? [["live", "Motion interaction"]] : [], hub && m.play ? [["play", "Motion play"]] : []);
    const [view, setView] = useState("still");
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
    // the answer shows on the card at the click; undo or a failed write puts the buttons back
    const send = (verdict, reply) => {
      const was = [result, said];
      strip.hide();
      setResult(pillOf(verdict));
      if (verdict === "send_back" || (verdict === "options" && reply)) setSaid(reply);
      // the list row drops this mark from its count now, not when the hold sends
      S.markHeld[hk] = verdict;
      UI.rerender();
      hold(`mark ${m.n} ${{ close: "close", options: "make options" }[verdict] || "send back"}`, () => sendNow(verdict, reply),
        () => { delete S.markHeld[hk]; UI.rerender(); setResult(was[0]); setSaid(was[1]); });
    };
    const sendNow = (verdict, reply) => post("/marks/api/walk/decide",
      { session: session, n: m.n, verdict: verdict, reply: reply }, `mark ${m.n}`).then((r) => r.json().then((e) => { if (!r.ok) throw new Error(e.error || "failed"); }))
      .then(() => {
        // the server has it now; the refresh's counts replace the held one (no redraw in between)
        delete S.markHeld[hk];
        // reload so the inbox row's count (or the row itself) follows the answer
        UI.refresh({},`mark ${m.n} ${{ close: "closed", options: "sent for options" }[verdict] || "sent back"}`);
        return true;
      })
      .catch((e) => { setStatus(msgOf(e)); return null; });
    const defs = {
      back: {
        label: "still off", placeholder: "what is still off…", confirmLabel: "send",
        onConfirm: (t) => {
          if (!t) { setStatus("say what is still off"); return; }
          send("send_back", t);
        },
      },
      answer: {
        label: "answer", placeholder: "your answer…", confirmLabel: "send",
        onConfirm: (t) => {
          if (!t) { setStatus("type your answer"); return; }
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
      <PlateCard title={`Mark ${m.n}`} sum={result} bodyClass="wb-card-body wb-doc"
                 strip={<CardStrip strip={strip} defs={defs} />}
                 acts={result ? null : held ? (choices.length ? null : [
                   <ActBtn key="a" label="answer" icon="answer" cls="hub-btn--accent" onClick={(e) => { strip.show("answer", e.currentTarget); }} />,
                 ]) : [
                   <ActBtn key="c" label="close" icon="check" cls="hub-btn--accent" onClick={() => { send("close"); }} />,
                   <ActBtn key="s" label="send back" icon="back" cls="hub-btn--danger" onClick={(e) => { strip.show("back", e.currentTarget); }} />,
                   // a full Workbench option set for this element instead of one fix; /marks runs it in its own tab
                   <ActBtn key="o" label="make options" icon="options" onClick={(e) => { strip.show("opts", e.currentTarget); }} />,
                 ]}>
        {/* after a send-back, what he said is his latest words; the first comment stays below for context */}
        {/* his words as a quote box that leads the card like a header without being one (mark 053022 #4) */}
        {/* earlier rounds sit under the quote as stacked sheets with an "N earlier" chip; a click drops them out below, newest first (pick wb-said-history A, "open downwards") */}
        {earlier.length
          ? <div className={`wb-said-stack${showPrev ? " is-open" : ""}`}>
              <figure className="wb-said is-expandable" role="button" tabIndex={0} aria-expanded={showPrev}
                onClick={() => { setShowPrev(v => !v); }}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setShowPrev(v => !v); } }}>
                <figcaption>You said<span className="wb-said-more"><svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>{earlier.length} earlier</span></figcaption>
                <blockquote>{quote || "(no comment)"}</blockquote>
              </figure>
              {showPrev
                ? <div className="wb-said-prev">{earlier.map((x, i) => (
                    <div key={i} className="wb-said-old"><p className="wb-said-lab">{x.label}{x.at ? <time>{whenOf(x.at)}</time> : null}</p><p>{x.text}</p></div>))}</div>
                : <>
                    <span className="wb-said-sheet" aria-hidden="true"></span>
                    {earlier.length > 1 ? <span className="wb-said-sheet is-back" aria-hidden="true"></span> : null}
                  </>}
            </div>
          : <figure className="wb-said"><figcaption>You said</figcaption><blockquote>{quote || "(no comment)"}</blockquote></figure>}
        {m.fix_note ? <FixNote label={held ? "Claude asks:" : "What changed:"} text={m.fix_note} asks={held} /> : null}
        {held && !result && choices.length ? <AskChoices choices={choices} onSend={(t) => { send("send_back", t); }} /> : null}
        {views.length > 1 ? (
          <div className="hub-tabs hub-tabs--segmented wb-walk-tabs" role="tablist">
            {views.map(([k, label]) => <button key={k} type="button" className="hub-tab" role="tab" aria-selected={view === k} onClick={() => { setView(k); }}>{label}</button>)}
          </div>) : null}
        {view === "still" ? still
          : <div className="wb-walk-live"><iframe key={view} src={m.url} title={`mark ${m.n} live page`} onLoad={view === "play" ? onPlay : undefined}></iframe></div>}
        {/* a Hub path only: the url came from the browser that saved the mark */}
        {hub ? <p><a href={m.url} target="_blank" rel="noopener">open the live page</a></p> : null}
      </PlateCard>
    );
  }

  Object.assign(UI, {
    decide, decideSet, deleteCards, staleSet, fetchStep, fetchLedger, lockFor, StageCards, StageTrack, Carousel, WalkCard, WalkHead, BuildHead, walkPages, walkState, walkShown, WALK_RANK,
  });
})();
