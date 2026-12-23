/* purchases.jsx: root of the purchases React 3-pane redesign. Owns all data
   state, the fetch/refresh layer, the modal dispatcher, and the shared
   Hub chrome (Topbar and StatusStrip from topbar.jsx). Data
   model matches the vanilla page: fetch projects -> project -> full decision; every
   mutation shows at once through U.save (editing.jsx), then re-fetch. /purchases/api/* endpoints unchanged. */

(() => {
const U = window.PurchasesUI;
const { keyLabel, PIPELINE_STAGES, STAGES, CANDIDATE_STATUSES, PRIORITIES, fmtMoney, Editable, StatusSelect, PromptModal, ConfirmModal, PErrorBoundary, leadPrice, HalfSwitch, ProjectRail, LandscapeTab, PrioritiesTab, MarketTab, DefineTab, CandidatesSection, VerdictTab, SpecContract, ORDER_STATUSES, OrdersRail, OrdersTab, OrdersStore, readOrders, patchOrder, addOrder, real, keyOf, same, edited, save, patchRow, dropRow, addRow, saveDecision } = U;
const { useState: pUseState, useEffect: pUseEffect, useCallback: pUseCallback, useRef: pUseRef, useMemo: pUseMemo } = React;

/* Which segment a decision opens on: the segment of its first awaiting-you
   section (price-first order), else the segment of its stage. Never the segment
   the last decision was left on. */
const SEG_OF = { need: "brief", landscape: "research", market: "research", priorities: "research",
  candidates: "decide", compare: "decide", verdict: "decide", decided: "decide", cancelled: "decide" };
const SEGS = [["brief", "Brief"], ["research", "Research"], ["decide", "Decide"]];
const SEG_SECTIONS = { brief: ["need"], research: ["landscape", "market", "priorities"], decide: ["candidates", "compare", "verdict"] };
function landingSeg(d) {
  const ss = d.section_state || {};
  const first = PIPELINE_STAGES.find(k => ss[k] === "awaiting-you");
  return SEG_OF[first || d.stage] || "decide";
}

/* The reader: header (name, budget delta, stage select, seven stage dots), the
   Brief | Research | Decide switch, and the open segment. */
function DecisionReader({ decision, loading, seg, onSeg, onPatchDecision, onDelete, setModal }) {
  if (loading) {
    return <main className="pe-arena"><div className="pe-skel" role="status" aria-busy="true" aria-label="Loading decision">
      <div className="pe-skel-line is-title" /><div className="pe-skel-line" /><div className="pe-skel-line" />
    </div></main>;
  }
  if (!decision) {
    return <main className="pe-arena"><div className="empty-state-main"><div>
      <div className="empty-state-glyph" aria-hidden="true">◆</div>
      <div>No decision open</div>
    </div></div></main>;
  }
  const d = decision;
  const ss = d.section_state || {};
  const lead = leadPrice(d);
  const gap = lead && d.budget_max != null ? d.budget_max - lead.price : null;
  const deleteDecision = () => setModal({
    type: "confirm", title: "Delete this decision?",
    body: "This removes the decision and everything under it: candidates, scores, evidence, constraints. This cannot be undone.",
    confirmLabel: "Delete decision",
    onConfirm: () => onDelete(d),
  });
  const dotClass = (k) => ss[k] === "done" ? "is-done" : ss[k] === "stale" ? "is-stale" : ss[k] === "awaiting-you" ? "is-wait" : "";
  // scroll only the pane that holds the section; scrollIntoView also scrolled the window
  const jump = (id) => {
    const el = document.getElementById(id);
    let box = el?.parentElement;
    while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    if (!box) return;
    const bar = box.querySelector(".pe-jump");
    const top = box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - (bar ? bar.offsetHeight : 0);
    box.scrollTo({ top, behavior: "smooth" });
  };
  const decidedFirst = d.stage === "decided";
  const split = seg === "brief" ? "brief" : "compare";

  return (
    <main className="pe-arena">
      <div className="pe-focus-head hub-t3p-head">
        <div className="pe-focus-top">
          <h2 className="pe-focus-title"><Editable value={d.name} onSave={(nv) => nv && onPatchDecision("name", nv)} /></h2>
          {gap != null ? (
            <span className={`hub-delta ${gap < 0 ? "is-alert" : "is-good"}`}
              title={`${lead.label === "paid" ? "Paid" : "Top candidate"} ${fmtMoney(lead.price, lead.ccy)} against a ${fmtMoney(d.budget_max, d.currency)} budget`}>
              {gap < 0 ? `Over by ${fmtMoney(-gap, d.currency)}` : `Under by ${fmtMoney(gap, d.currency)}`}
            </span>
          ) : null}
          {/* biome-ignore lint/a11y/noLabelWithoutControl: StatusSelect renders a native <select>, an implicit label. */}
          <label className="pe-stage-control">
            <span className="pe-stage-label">Stage</span>
            <StatusSelect value={d.stage} options={STAGES} onChange={(nv) => onPatchDecision("stage", nv)} />
          </label>
          <button type="button" className="hub-btn hub-btn--danger" onClick={deleteDecision}>Delete</button>
        </div>
        <ol className="pe-dots" aria-label="Stages">
          {PIPELINE_STAGES.map(k => (
            <li key={k} className={`pe-dot ${dotClass(k)}`} title={`${keyLabel(k)}: ${ss[k] || "pending"}`}>
              <span className="pe-dot-i" aria-hidden="true" /><span className="pe-dot-l">{keyLabel(k)}</span>
            </li>
          ))}
        </ol>
        <div className="hub-tabs surface-tabs" role="tablist">
          {SEGS.map(([k, label]) => (
            <button type="button" key={k} role="tab" aria-selected={seg === k}
              className={`hub-tab surface-tab${seg === k ? " active" : ""}`} onClick={() => onSeg(k)}>
              {label}
              {SEG_SECTIONS[k].some(s => ss[s] === "awaiting-you") ? <span className="pe-seg-dot" title="Waiting on you" /> : null}
            </button>
          ))}
        </div>
      </div>

      <div className="pe-split hub-t3p-split" data-split={split}>
        <div className="pe-focus-body hub-t3p-list-col hub-t3p-list">
          {seg === "brief" && <DefineTab d={d} onPatchDecision={onPatchDecision} />}
          {seg === "research" && (
            <>
              <div className="pe-jump">
                {[["pr-landscape", "Landscape"], ["pr-market", "Price steps"], ["pr-priorities", "Priorities"]].map(([id, l]) => (
                  <button type="button" key={id} className="hub-btn pe-jump-btn" onClick={() => jump(id)}>{l}</button>
                ))}
              </div>
              <section id="pr-landscape"><LandscapeTab d={d} setModal={setModal} /></section>
              <section id="pr-market"><MarketTab d={d} /></section>
              <section id="pr-priorities"><PrioritiesTab d={d} setModal={setModal} /></section>
            </>
          )}
          {seg === "decide" && (
            <>
              {decidedFirst && <VerdictTab d={d} onPatchDecision={onPatchDecision} setModal={setModal} />}
              <CandidatesSection d={d} setModal={setModal} />
              {!decidedFirst && <VerdictTab d={d} onPatchDecision={onPatchDecision} setModal={setModal} />}
            </>
          )}
        </div>
        {seg === "brief" ? <aside className="pe-context hub-t3p-side hub-t3p-context"><SpecContract decision={d} setModal={setModal} /></aside> : null}
      </div>
    </main>
  );
}

const lastOf = (path) => hubRead.last(`/purchases${path}`)?.data ?? null;
const isPhone = () => window.matchMedia("(max-width: 900px)").matches;
const isNew = (id) => String(real(id)).startsWith("new-");   // added here, not numbered by the Hub yet
// what a new decision holds before the Hub has been asked about it
const BLANK = () => ({ currency: "USD", depth: "standard", section_state: {}, candidates: [], criteria: [], reviews: [],
  budget_entries: [], dimensions: [], brands: [], evidence: [], price_steps: [], constraints: [], specs: [], pros_cons: [],
  price_points: [], candidate_scores: [], candidate_constraints: [], candidates_ranked: [], ladder: [], ladder_pick: null, order: null });
// the decision a project opens on, from the last copies; null when one is missing
function lastDecision(pid) {
  const did = lastOf(`/api/projects/${pid}`)?.decisions?.[0]?.id;
  return did ? lastOf(`/api/decisions/${did}`) : null;
}

function PurchasesApp() {
  // Two halves, not two pages: "decisions" is the research pipeline, "orders" is
  // what came of it. They share the chrome and the modal dispatcher.
  // ?half=orders opens the Orders half (the bell's "did it arrive?" rows link there)
  const [mode, setMode] = pUseState(() => (new URLSearchParams(location.search).get("half") === "orders" ? "orders" : "decisions"));
  const [first] = pUseState(() => {       // what the last copies can draw at once
    const list = lastOf("/api/projects") || [], pid = !isPhone() && list.length ? list[0].id : null;
    return { list, pid, d: pid && lastDecision(pid) };
  });
  const [projects, setProjects] = pUseState(first.list);
  const [selectedProjectId, setSelectedProjectId] = pUseState(first.pid);
  const [decision, setDecision] = pUseState(first.d);
  const [seg, setSeg] = pUseState(first.d ? landingSeg(first.d) : "brief");
  const [drawer, setDrawer] = pUseState(false); // phone: the rail as a drawer
  const [modal, setModal] = pUseState(null); // {type, ...} | null
  const [loadErr, setLoadErr] = pUseState(null);
  const [loading, setLoading] = pUseState(false); // a decision switch is in flight
  const [toast, setToast] = pUseState(null); // {kind: 'pending'|'ok'|'err', msg} | null
  const toastTimer = pUseRef(null);

  // papi() (editing.jsx) drives this via window.__pToast for the email scan, the one long run he waits for.
  pUseEffect(() => {
    window.__pToast = (kind, msg) => {
      if (toastTimer.current) { clearTimeout(toastTimer.current); toastTimer.current = null; }
      if (kind == null) { setToast(null); return; }
      setToast({ kind, msg });
      if (kind !== "pending") toastTimer.current = setTimeout(() => setToast(null), kind === "err" ? 4000 : 1600);
    };
    return () => { window.__pToast = null; };
  }, []);

  // The drawer: the shell's rail, scrim and top-bar toggle, driven from here.
  pUseEffect(() => {
    const rail = document.getElementById("pRail"), scrim = document.getElementById("pScrim");
    rail.classList.toggle("is-open", drawer);
    if (scrim) scrim.hidden = !drawer;
    document.querySelector(".hub-t3p-nav-toggle")?.setAttribute("aria-expanded", String(drawer));
    const onClick = (e) => {
      if (e.target.closest(".hub-t3p-nav-toggle")) setDrawer(o => !o);
      else if (drawer && e.target === scrim) setDrawer(false);
    };
    const onKey = (e) => { if (drawer && e.key === "Escape") setDrawer(false); };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("click", onClick); document.removeEventListener("keydown", onKey); };
  }, [drawer]);

  // the latest click wins: a slow answer for an earlier click is dropped
  const wantPid = pUseRef(null);
  const opened = pUseRef(false);          // the live list has been drawn once, so nothing opens by itself again
  const drawn = pUseRef(first.d ? first.pid : null);   // the project whose decision is on screen
  const drafts = pUseRef({});             // new decisions, for a row he comes back to before it is numbered
  const onScreen = pUseRef(decision);
  onScreen.current = decision;

  // A project's decision, the last copy first. up: it is on screen already, so only live data replaces it.
  const stopRead = pUseRef(() => {});
  const readDecision = pUseCallback((pid, up) => {
    stopRead.current();
    const d0 = onScreen.current;
    if (isNew(pid) || (d0 && same(d0.project_id, pid) && isNew(d0.id))) return;
    let did = null, stopD = () => {};
    const stopP = hubRead(`/purchases/api/projects/${real(pid)}`, (proj, { kept, failed, error }) => {
      if (!proj) { setLoadErr(error); setLoading(false); return; }
      const next = proj.decisions?.[0]?.id ?? null;
      if (next == null) { if (!kept || failed) { setDecision(null); setLoading(false); } return; }
      if (next === did) return;
      did = next;
      stopD();
      stopD = hubRead(`/purchases/api/decisions/${did}`, (d, how) => {
        if (!d) setLoadErr(how.error);
        else if (!(how.kept && up)) {
          setDecision(d);
          if (!up) setSeg(landingSeg(d));
          up = true;
          drawn.current = pid;
        }
        if (d || how.failed) setLoading(false);
      });
    });
    stopRead.current = () => { stopP(); stopD(); };
  }, []);

  // Opening a decision lands on its own segment; the last one's is never kept.
  const selectProject = pUseCallback((pid) => {
    const draft = drafts.current[pid];
    const d = draft && isNew(draft.id) ? draft : lastDecision(real(pid));
    wantPid.current = pid;
    drawn.current = d ? pid : null;
    setSelectedProjectId(pid);
    setDrawer(false);
    setLoading(!d);
    if (d) { setDecision(d); setSeg(landingSeg(d)); }
    readDecision(pid, !!d);
  }, [readDecision]);

  // a decision put on screen without a read (a new one, or one a refused delete brings back), or none
  const show = (pid, d) => {
    stopRead.current();
    wantPid.current = pid;
    drawn.current = d ? pid : null;
    setSelectedProjectId(pid);
    setDecision(d);
    if (d) setSeg(landingSeg(d));
    setLoading(false);
    setDrawer(false);
  };

  const stopList = pUseRef(() => {});
  const readList = pUseCallback(() => {
    stopList.current();
    stopList.current = hubRead("/purchases/api/projects", (list, { kept }) => { if (list && !kept) setProjects(list); });
  }, []);

  // ask the Hub again after a save (or hub-reread); hubRead waits for any save still on its way
  const refresh = (changes) => {
    readList();
    if (wantPid.current) readDecision(wantPid.current, drawn.current === wantPid.current);
    if (!changes || changes.orders) readOrders();
  };

  // his presses lie over what the Hub last said until it confirms them
  const [edits, setEdits] = pUseState(0);
  pUseEffect(() => U.watchEdits(() => setEdits(n => n + 1)), []);
  const shownProjects = pUseMemo(() => edited("projects", projects), [projects, edits]);
  const shown = pUseMemo(() => edited("decision", decision), [decision, edits]);
  U.page.fold = (kind, change) => {
    if (kind === "decision") setDecision(d => d && change(d));
    else if (kind === "projects") setProjects(change);
    else OrdersStore.set({ orders: change(OrdersStore.s.orders) });
  };
  U.page.reread = refresh;
  pUseEffect(() => {
    const again = () => U.page.reread();
    addEventListener("hub-reread", again);
    return () => removeEventListener("hub-reread", again);
  }, []);

  // opened, or come back to
  pUseEffect(() => {
    let up = first.list.length > 0;
    // phone: decisions lands on its list (the drawer), nothing opened; orders shows its own page.
    // desktop opens the first decision
    if (isPhone()) setDrawer(mode === "decisions");
    else if (first.pid) selectProject(first.pid);
    const open = () => hubRead("/purchases/api/projects", (list, { kept, error }) => {
      if (!list) { setLoadErr(error); return; }
      if (kept && up) return;
      up = true;
      setProjects(list);
      if (!isPhone() && !wantPid.current && !opened.current && list.length) selectProject(list[0].id);
      opened.current = true;
    });
    const stop = open();
    const offBack = hubRead.back(() => { open(); if (wantPid.current) readDecision(wantPid.current, true); });
    return () => { stop(); offBack(); stopRead.current(); };
  }, []); // eslint-disable-line

  // retry affordance for the .hub-error banner
  const retryLoad = () => {
    setLoadErr(null);
    if (selectedProjectId) { refresh(); return; }
    stopList.current();
    stopList.current = hubRead("/purchases/api/projects", (list, { kept, error }) => {
      if (!list) setLoadErr(error);
      else if (!kept) { setProjects(list); if (list.length) selectProject(list[0].id); }
    });
  };

  // single-field decision PATCH: the only path inline-edits use, so exactly one
  // hydrated field is ever sent (GET-hydration invariant).
  const patchDecision = (field, nv) => {
    const d = shown;
    if (!d) return;
    const body = { [field]: nv };
    const closing = (x) => (field === "stage" && nv === "decided" ? { section_state: { ...x.section_state, verdict: "done" } } : {});
    saveDecision(d, x => ({ ...x, ...body, ...closing(x) }),
      { label: `Change ${d.name}`, method: "PATCH", url: `/api/decisions/${d.id}`, body, again: true },
      field === "stage" || field === "budget_max" ? (p) => ({ ...body, ...closing(p) }) : null);
  };

  // two adds in one line: the project, then its decision
  const newProject = (v) => {
    const name = v.name.trim(), category = (v.category || "").trim();
    const pid = hubSave.newId(), did = hubSave.newId();
    const project = { name, category, status: "active" };
    const body = {
      project_id: pid, name, category,
      purchase_type: v.purchase_type,
      budget_max: v.budget_max ? parseFloat(v.budget_max) : null,
      time_horizon: (v.time_horizon || "").trim(),
      use_context: (v.use_context || "").trim(),
      pain_point: (v.pain_point || "").trim(),
      stage: "need",
    };
    const d = { ...BLANK(), ...body, id: did };
    const row = { ...project, id: pid, stage: "need", budget_max: body.budget_max, section_state: {}, candidate_count: 0,
      criteria_count: 0, decision_count: 1, updated: new Date().toISOString().slice(0, 10) };
    const was = { pid: wantPid.current, d: decision };
    drafts.current[pid] = d;
    save({ item: `decision:${did}`, label: `Add ${name}`, method: "POST", url: "/api/projects", body: project, makes: pid,
      changes: { projects: (l) => addRow(l, row, true) },
      apply: () => show(pid, d),
      undo: () => { delete drafts.current[pid]; if (wantPid.current === pid) show(was.pid, was.d); } });
    save({ item: `decision:${did}`, label: `Add ${name}`, method: "POST", url: "/api/decisions", body, makes: did });
  };

  const deleteDecision = (d) => {
    const pid = d.project_id, was = wantPid.current, lane = `decision:${keyOf(d.id)}`, label = `Delete ${d.name}`;
    save({
      item: lane, label, method: "DELETE", url: `/api/decisions/${d.id}`,
      // the project goes only with its last decision; a sibling keeps it
      changes: { projects: (l) => l.filter(p => !(same(p.id, pid) && p.decision_count <= 1)) },
      apply: () => show(null, null),
      undo: () => { if (wantPid.current == null) show(was, d); },
      // asked between the two deletes: deleting the project first would leave the decision without one
      done: async () => {
        if (!pid) return;
        hubRead.saving(true);      // the re-reads wait until the second delete is in the queue
        try {
          const left = await fetch(`/purchases/api/projects/${real(pid)}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
          if (left && !(left.decisions || []).length) {
            save({ item: lane, label, method: "DELETE", url: `/api/projects/${real(pid)}`, changes: { projects: (l) => dropRow(l, pid) } });
          }
        } finally { hubRead.saving(false); }
      },
    });
  };

  return (
    <PErrorBoundary>
      {ReactDOM.createPortal(
        <aside className="pe-rail">
          <HalfSwitch mode={mode} onMode={(m) => { setMode(m); if (m === "orders") setDrawer(false); }} />
          {mode === "decisions" ? (
            <ProjectRail projects={shownProjects} selectedProjectId={real(selectedProjectId)}
              onSelect={selectProject} onNewProject={() => setModal({ type: "new-project" })} />
          ) : <OrdersRail setModal={setModal} />}
        </aside>, document.getElementById("pRail"))}
      {ReactDOM.createPortal(
        mode === "orders" ? (
          <OrdersTab setModal={setModal} />
        ) : (
          <DecisionReader
            decision={shown} loading={loading} seg={seg} onSeg={setSeg}
            onPatchDecision={patchDecision}
            onDelete={deleteDecision} setModal={setModal}
          />
        ), document.getElementById("pPane"))}
      {modal && <PurchaseModals modal={modal} decision={shown}
        onClose={() => setModal(null)} newProject={newProject} />}
      {loadErr && (
        <div className="hub-error pe-loaderr" role="alert">
          Couldn't load your purchase data.
          <button type="button" className="hub-btn hub-error-retry" onClick={retryLoad}>Retry</button>
          <button type="button" className="hub-btn hub-error-retry" onClick={() => setLoadErr(null)}>Dismiss</button>
        </div>
      )}
      {toast && <div id="toast" className={`show ${toast.kind}`}>{toast.msg}</div>}
    </PErrorBoundary>
  );
}


/* The fields an order carries. Shared by the add and edit modals so the two can
   never drift, an order you typed and one you corrected answer the same
   questions. */
const ORDER_MODAL_FIELDS = (o = {}) => ([
  { name: "item", label: "What did you buy?", value: o.item, placeholder: "Monos Hybrid Carry-On" },
  { name: "vendor", label: "Vendor", value: o.vendor, placeholder: "Amazon / Best Buy / direct" },
  { name: "order_number", label: "Order number", value: o.order_number },
  { name: "ordered_on", label: "Ordered on", value: o.ordered_on, placeholder: "2026-09-05" },
  { name: "total", label: "Total paid", type: "number", value: o.total ?? "" },
  { name: "ship_status", label: "Status", type: "select", options: ORDER_STATUSES, value: o.ship_status || "ordered" },
  { name: "carrier", label: "Carrier", type: "select", options: window.CARRIER_OPTIONS || [""], value: o.carrier || "" },
  { name: "tracking_number", label: "Tracking number", value: o.tracking_number, placeholder: "1Z999AA10123456784" },
  { name: "eta", label: "ETA", value: o.eta, placeholder: "2026-09-12" },
  { name: "delivered_on", label: "Delivered on", value: o.delivered_on, placeholder: "left blank until it lands" },
  { name: "delivery_address", label: "Delivering to", value: o.delivery_address, placeholder: "Street, city, state zip: this is what the map pins" },
  { name: "return_days", label: "Return window (days)", type: "number", value: o.return_days ?? "", placeholder: "30" },
  { name: "return_by", label: "Return by (overrides the window)", value: o.return_by },
  { name: "return_policy", label: "Return policy", type: "textarea", value: o.return_policy },
  { name: "url", label: "Product URL", value: o.url },
  { name: "notes", label: "Notes", type: "textarea", value: o.notes },
]);

const orderPayload = (v) => ({
  ...v,
  total: v.total === "" ? null : parseFloat(v.total),
  return_days: v.return_days === "" ? null : parseInt(v.return_days, 10),
});

/* PurchaseModals: modal dispatcher. Each branch renders a PromptModal with the
   EXACT payload shapes from payload-baselines.md Surface 3. */
function PurchaseModals({ modal, decision, onClose, newProject }) {
  const did = decision?.id;
  const t = modal.type;
  // one add to the open decision, on screen with every column the page can know. rail: what its rail row takes
  const add = (key, url, body, label, extra, rail, first) => {
    const makes = hubSave.newId();
    saveDecision(decision, x => ({ ...x, [key]: addRow(x[key], { ...body, ...extra, id: makes }, first) }),
      { label: `Add ${label}`, method: "POST", url, body, makes }, rail);
  };

  if (t === "new-project") {
    return <PromptModal title="New Project" saveLabel="Create Decision" onClose={onClose}
      fields={[
        { name: "name", label: "What are you deciding?", placeholder: "Pick noise-cancelling headphones" },
        { name: "category", label: "Category", placeholder: "audio" },
        { name: "purchase_type", label: "Purchase type", type: "select",
          options: ["one-time-product","recurring-service","saas","service-contract"], value: "one-time-product" },
        { name: "budget_max", label: "Budget max", type: "number", placeholder: "500" },
        { name: "time_horizon", label: "Time horizon", placeholder: "this week / Q3 / later" },
        { name: "use_context", label: "Use", type: "textarea", placeholder: "What will you use this for?" },
        { name: "pain_point", label: "Pain point", type: "textarea" },
      ]}
      onSave={(v) => {
        if (!(v.name || "").trim()) throw new Error("Name required");
        newProject(v);
      }} />;
  }

  if (t === "new-order") {
    return <PromptModal title="Add an order" saveLabel="Add order" onClose={onClose}
      fields={ORDER_MODAL_FIELDS()}
      onSave={(v) => {
        if (!v.item.trim()) throw new Error("Name the thing you bought");
        addOrder(orderPayload(v));
      }} />;
  }

  if (t === "edit-order") {
    const o = modal.order;
    return <PromptModal title={`Edit order: ${o.item}`} onClose={onClose}
      fields={ORDER_MODAL_FIELDS(o)}
      onSave={(v) => patchOrder(o, orderPayload(v))} />;
  }

  if (t === "new-candidate") {
    return <PromptModal title="Add Candidate" saveLabel="Add Candidate" onClose={onClose}
      fields={[
        { name: "name", label: "Product / service name", placeholder: "Sony WH-1000XM5" },
        { name: "vendor", label: "Vendor", placeholder: "Amazon / Best Buy / direct" },
        { name: "base_price", label: "Base price", type: "number", placeholder: "399" },
        { name: "url", label: "URL", placeholder: "https://..." },
        { name: "status", label: "Status", type: "select", options: CANDIDATE_STATUSES, value: "considering" },
      ]}
      onSave={(v) => {
        if (!v.name.trim()) throw new Error("Name required");
        const body = {
          name: v.name.trim(), vendor: v.vendor.trim(),
          base_price: v.base_price ? parseFloat(v.base_price) : null,
          url: v.url.trim(), status: v.status,
        };
        add("candidates", `/api/decisions/${did}/candidates`, body, body.name, {
          decision_id: did, currency: "USD", image_url: "", ecosystem_notes: "", return_policy: "", warranty: "", notes: "",
          assessment: "", match_score: null, score_coverage: `0/${decision.criteria.filter(k => k.in_match).length}`,
          all_in_price: body.base_price == null ? null : Infinity,
        }, (p) => ({ candidate_count: p.candidate_count + 1 }));
      }} />;
  }

  if (t === "edit-candidate") {
    const c = modal.candidate;
    return <PromptModal title={`Edit candidate: ${c.name}`} onClose={onClose}
      fields={[
        { name: "name", label: "Name", value: c.name },
        { name: "vendor", label: "Vendor", value: c.vendor },
        { name: "status", label: "Status", type: "select", options: CANDIDATE_STATUSES, value: c.status || "considering" },
        { name: "base_price", label: "Base price", type: "number", value: c.base_price ?? "" },
        { name: "url", label: "URL", value: c.url },
        { name: "image_url", label: "Product image URL", value: c.image_url, placeholder: "https://... (shown on the verdict tab)" },
        { name: "ecosystem_notes", label: "Ecosystem / lock-in", type: "textarea", value: c.ecosystem_notes },
        { name: "return_policy", label: "Return policy", value: c.return_policy },
        { name: "warranty", label: "Warranty", value: c.warranty },
        { name: "notes", label: "Notes", type: "textarea", value: c.notes },
      ]}
      onSave={(v) => {
        v.base_price = v.base_price === "" ? null : parseFloat(v.base_price);
        // the all-in price is the server's to work out, so a changed price shows as not in yet
        const allIn = v.base_price === (c.base_price ?? null) ? c.all_in_price : v.base_price == null ? null : Infinity;
        saveDecision(decision, x => ({ ...x, candidates: patchRow(x.candidates, c.id, { ...v, all_in_price: allIn }) }),
          { label: `Change ${c.name}`, method: "PATCH", url: `/api/decisions/${did}/candidates/${c.id}`, body: v, again: true });
      }} />;
  }

  if (t === "dimension") {
    return <PromptModal title="Add spec" saveLabel="Add spec" onClose={onClose}
      fields={[
        { name: "name", label: "Spec name", placeholder: "Drive type (SSD vs HDD)" },
        { name: "explainer", label: "What it is", type: "textarea", placeholder: "plain-language: what this spec is" },
        { name: "deciding", label: "You're deciding", type: "textarea", placeholder: "what decision this spec asks of you" },
        { name: "fit_zone", label: "For you (which option)", placeholder: "the option that fits you" },
        { name: "fit_reasoning", label: "For you (why)", type: "textarea" },
      ]}
      onSave={(v) => {
        if (!v.name.trim()) throw new Error("Spec name required");
        const body = {
          name: v.name.trim(), explainer: v.explainer.trim(), deciding: v.deciding.trim(),
          fit_zone: v.fit_zone.trim(), fit_reasoning: v.fit_reasoning.trim(),
          sort: (decision.dimensions?.length || 0) + 1, options: "[]",
        };
        add("dimensions", `/api/decisions/${did}/dimensions`, body, body.name);
      }} />;
  }

  if (t === "criterion") {
    return <PromptModal title="Add criterion" onClose={onClose}
      fields={[
        { name: "name", label: "Name", placeholder: "battery life" },
        { name: "priority", label: "Priority", type: "select", options: PRIORITIES, value: "nice-to-have" },
        { name: "weight", label: "Weight (1-5)", type: "number", value: 3 },
        { name: "notes", label: "Notes", type: "textarea" },
      ]}
      onSave={(v) => { v.weight = parseInt(v.weight, 10) || 3;
        add("criteria", `/api/decisions/${did}/criteria`, v, v.name, { dimension_id: null, in_match: !/\b(price|cost|value)\b/i.test(v.name) },
          (p) => ({ criteria_count: p.criteria_count + 1 })); }} />;
  }

  if (t === "proscon") {
    return <PromptModal title="Add pro / con / failure mode" onClose={onClose}
      fields={[
        { name: "kind", label: "Kind", type: "select", options: ["pro","con","failure_mode","regret"], value: "pro" },
        { name: "text", label: "Text", type: "textarea" },
      ]}
      onSave={(v) => { if (!v.text.trim()) return;
        add("pros_cons", `/api/candidates/${modal.cid}/pros-cons`, v, v.text, { candidate_id: modal.cid }); }} />;
  }

  if (t === "price") {
    return <PromptModal title="Add price point" onClose={onClose}
      fields={[
        { name: "vendor", label: "Vendor", placeholder: "Amazon / Best Buy / direct" },
        { name: "price", label: "Price", type: "number" },
        { name: "currency", label: "Currency", value: "USD" },
        { name: "url", label: "URL" },
        { name: "channel_notes", label: "Channel notes", type: "textarea", placeholder: "5% CC cashback, $30 Rakuten" },
        { name: "notes", label: "Notes", type: "textarea" },
      ]}
      onSave={(v) => { if (!v.price) throw new Error("Price required");
        v.price = parseFloat(v.price);
        // newest first: it is the price the rows show
        add("price_points", `/api/candidates/${modal.cid}/prices`, v, "price point", { candidate_id: modal.cid }, null, true); }} />;
  }

  if (t === "spec") {
    const cands = decision.candidates;
    // Add-spec button is disabled with zero candidates (ScoreEditor), so this is
    // just a defensive no-op, never a user-visible dead end.
    if (!cands.length) { onClose(); return null; }
    return <PromptModal title="Add spec value" onClose={onClose}
      fields={[
        { name: "candidate", label: "Candidate", type: "select", options: cands.map(c => c.name), value: cands[0].name },
        { name: "key", label: "Spec key", placeholder: "weight, battery, warranty" },
        { name: "value", label: "Value", placeholder: "250g / 30hr / 2yr" },
      ]}
      onSave={(v) => { const cand = cands.find(c => c.name === v.candidate); if (!cand) return;
        add("specs", `/api/candidates/${cand.id}/specs`, { key: v.key, value: v.value }, v.key || "spec value", { candidate_id: cand.id }); }} />;
  }

  if (t === "constraint") {
    return <PromptModal title="Add constraint" onClose={onClose}
      fields={[
        { name: "name", label: "Name", placeholder: "drive type" },
        { name: "requirement", label: "Requirement", placeholder: "SSD, not HDD" },
        { name: "origin", label: "Origin", placeholder: "landscape: reliability evidence" },
        { name: "status", label: "Status", type: "select", options: ["proposed", "locked"], value: "proposed" },
      ]}
      onSave={(v) => { if (!v.name.trim()) throw new Error("Name required");
        add("constraints", `/api/decisions/${did}/constraints`, v, v.name, { note: "" }); }} />;
  }

  // Themed replacement for window.confirm(), every destructive action routes
  // here with its own title/body/onConfirm instead of a native dialog.
  if (t === "confirm") {
    return <ConfirmModal title={modal.title} body={modal.body} danger={modal.danger !== false}
      confirmLabel={modal.confirmLabel || "Delete"} onClose={onClose}
      onConfirm={() => { modal.onConfirm(); onClose(); }} />;
  }

  // Themed replacement for window.prompt(), both "pick a winner" entry points
  // (candidate deep-dive ★ pick, verdict-tab pick) route here.
  if (t === "verdict-reason") {
    return <PromptModal title="Pick this as the winner" saveLabel="Confirm pick" onClose={onClose}
      fields={[{ name: "reason", label: "Why does this win? (one line)", value: modal.currentReason || "" }]}
      onSave={(v) => {
        const body = { verdict_candidate_id: modal.candidateId, verdict_reason: v.reason.trim(), stage: "decided" };
        const done = (x) => ({ section_state: { ...x.section_state, verdict: "done" } });
        const o = decision.order;
        const cand = decision.candidates.find(x => same(x.id, modal.candidateId));
        saveDecision(decision, x => ({ ...x, ...body, ...done(x) }),
          { label: `Pick ${cand?.name || decision.name}`, method: "PATCH", url: `/api/decisions/${did}`, body, again: true },
          (p) => ({ stage: "decided", ...done(p) }));
        // A pick is a purchase in waiting. Opening its order row here is what
        // keeps the orders tab complete without a second thing to remember.
        const picked = window.pickOrderFields(cand || { name: decision.name });
        if (!o) {
          addOrder({ decision_id: did, ...picked, source: "decision", ship_status: "ordered" }, decision);
        } else if (!same(modal.candidateId, decision.verdict_candidate_id) && o.source === "decision"
            && o.ship_status === "ordered" && !o.order_number && !o.tracking_number && o.total == null) {
          // he changed his mind before buying: the row still describes the first pick
          patchOrder(o, picked);
        }
      }} />;
  }
  return null;
}

ReactDOM.createRoot(document.getElementById("root")).render(<PurchasesApp />);
})();
