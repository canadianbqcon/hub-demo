/* purchases.jsx: root of the purchases React 3-pane redesign. Owns all data
   state, the fetch/refresh layer, the modal dispatcher, and the shared
   Hub chrome (Topbar and StatusStrip from topbar.jsx). Data
   model matches the vanilla page: fetch projects -> project -> full decision; every
   mutation PATCH/POST/DELETE then re-fetch. /purchases/api/* endpoints unchanged. */

(() => {
const U = window.PurchasesUI;
const { keyLabel, PIPELINE_STAGES, STAGES, CANDIDATE_STATUSES, PRIORITIES, papi, fmtMoney, Editable, StatusSelect, PromptModal, ConfirmModal, PErrorBoundary, leadPrice, HalfSwitch, ProjectRail, LandscapeTab, PrioritiesTab, MarketTab, DefineTab, CandidatesSection, VerdictTab, SpecContract, ORDER_STATUSES, OrdersRail, OrdersTab } = U;
const { useState: pUseState, useEffect: pUseEffect, useCallback: pUseCallback, useRef: pUseRef } = React;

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
function DecisionReader({ decision, loading, seg, onSeg, onPatchDecision, refresh, onDeleted, setModal }) {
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
    onConfirm: async () => {
      await papi("DELETE", `/api/decisions/${d.id}`);
      // the project goes only with its last decision; a sibling keeps it
      if (d.project_id) {
        const left = await papi("GET", `/api/projects/${d.project_id}`).catch(() => null);
        if (left && !(left.decisions || []).length) await papi("DELETE", `/api/projects/${d.project_id}`).catch(() => {});
      }
      await onDeleted(); // refresh() would reload the deleted project and 404
    },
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
          <h2 className="pe-focus-title"><Editable value={d.name} onSave={(nv) => onPatchDecision("name", nv)} /></h2>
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
              <section id="pr-landscape"><LandscapeTab d={d} refresh={refresh} setModal={setModal} /></section>
              <section id="pr-market"><MarketTab d={d} refresh={refresh} setModal={setModal} /></section>
              <section id="pr-priorities"><PrioritiesTab d={d} refresh={refresh} setModal={setModal} /></section>
            </>
          )}
          {seg === "decide" && (
            <>
              {decidedFirst && <VerdictTab d={d} onPatchDecision={onPatchDecision} refresh={refresh} setModal={setModal} />}
              <CandidatesSection d={d} refresh={refresh} setModal={setModal} />
              {!decidedFirst && <VerdictTab d={d} onPatchDecision={onPatchDecision} refresh={refresh} setModal={setModal} />}
            </>
          )}
        </div>
        {seg === "brief" ? <aside className="pe-context hub-t3p-side hub-t3p-context"><SpecContract decision={d} refresh={refresh} setModal={setModal} /></aside> : null}
      </div>
    </main>
  );
}

function PurchasesApp() {
  // Two halves, not two pages: "decisions" is the research pipeline, "orders" is
  // what came of it. They share the chrome and the modal dispatcher.
  // ?half=orders opens the Orders half (the bell's "did it arrive?" rows link there)
  const [mode, setMode] = pUseState(() => (new URLSearchParams(location.search).get("half") === "orders" ? "orders" : "decisions"));
  const [ordersKey, setOrdersKey] = pUseState(0);
  const [projects, setProjects] = pUseState([]);
  const [selectedProjectId, setSelectedProjectId] = pUseState(null);
  const [decision, setDecision] = pUseState(null);
  const [seg, setSeg] = pUseState("brief");
  const [drawer, setDrawer] = pUseState(false); // phone: the rail as a drawer
  const [modal, setModal] = pUseState(null); // {type, ...} | null
  const [loadErr, setLoadErr] = pUseState(null);
  const [loading, setLoading] = pUseState(false); // a decision switch is in flight
  const [toast, setToast] = pUseState(null); // {kind: 'pending'|'ok'|'err', msg} | null
  const toastTimer = pUseRef(null);

  // papi() (editing.jsx) drives this via window.__pToast so every mutation gets
  // pending/success/error feedback without threading state through every caller.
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
  const loadDecisionFor = pUseCallback(async (pid) => {
    const proj = await papi("GET", `/api/projects/${pid}`);
    if (wantPid.current !== pid) return null;
    if (proj.decisions && proj.decisions.length > 0) {
      const d = await papi("GET", `/api/decisions/${proj.decisions[0].id}`);
      if (wantPid.current !== pid) return null;
      setDecision(d);
      return d;
    }
    setDecision(null);
    return null;
  }, []);

  const refreshProjects = pUseCallback(async () => {
    const list = await papi("GET", "/api/projects");
    setProjects(list);
    return list;
  }, []);

  // Opening a decision lands on its own segment; the last one's is never kept.
  const selectProject = pUseCallback(async (pid) => {
    wantPid.current = pid;
    setSelectedProjectId(pid);
    setDrawer(false);
    setLoading(true);
    try {
      const d = await loadDecisionFor(pid);
      if (d) setSeg(landingSeg(d));
    } catch (e) { console.error("[purchases] load failed", e); setLoadErr(String(e)); }
    finally { setLoading(false); }
  }, [loadDecisionFor]);

  // re-fetch current decision after a mutation (keeps the segment)
  const refresh = pUseCallback(async () => {
    await refreshProjects();
    if (selectedProjectId) { try { await loadDecisionFor(selectedProjectId); } catch (e) { console.error("[purchases] load failed", e); setLoadErr(String(e)); } }
  }, [refreshProjects, selectedProjectId, loadDecisionFor]);

  // initial load
  pUseEffect(() => {
    (async () => {
      try {
        const list = await refreshProjects();
        // phone: decisions lands on its list (the drawer), nothing opened; orders shows its own page.
        // desktop opens the first decision
        if (window.matchMedia("(max-width: 900px)").matches) setDrawer(mode === "decisions");
        else if (list.length > 0) await selectProject(list[0].id);
      } catch (e) { console.error("[purchases] load failed", e); setLoadErr(String(e)); }
    })();
  }, []); // eslint-disable-line

  // retry affordance for the .hub-error banner
  const retryLoad = pUseCallback(async () => {
    setLoadErr(null);
    try {
      if (selectedProjectId) await refresh();
      else { const list = await refreshProjects(); if (list.length > 0) await selectProject(list[0].id); }
    } catch (e) { console.error("[purchases] retry failed", e); setLoadErr(String(e)); }
  }, [selectedProjectId, refresh, refreshProjects, selectProject]);

  // single-field decision PATCH: the only path inline-edits use, so exactly one
  // hydrated field is ever sent (GET-hydration invariant).
  const patchDecision = pUseCallback(async (field, nv) => {
    if (!decision) return;
    await papi("PATCH", `/api/decisions/${decision.id}`, { [field]: nv });
    await refresh();
  }, [decision, refresh]);

  return (
    <PErrorBoundary>
      {ReactDOM.createPortal(
        <aside className="pe-rail">
          <HalfSwitch mode={mode} onMode={(m) => { setMode(m); if (m === "orders") setDrawer(false); }} />
          {mode === "decisions" ? (
            <ProjectRail projects={projects} selectedProjectId={selectedProjectId}
              onSelect={selectProject} onNewProject={() => setModal({ type: "new-project" })} />
          ) : <OrdersRail setModal={setModal} />}
        </aside>, document.getElementById("pRail"))}
      {ReactDOM.createPortal(
        mode === "orders" ? (
          <OrdersTab setModal={setModal} reloadKey={ordersKey} />
        ) : (
          <DecisionReader
            decision={decision} loading={loading} seg={seg} onSeg={setSeg}
            onPatchDecision={patchDecision}
            refresh={refresh} setModal={setModal}
            onDeleted={async () => { wantPid.current = null; setSelectedProjectId(null); setDecision(null); await refreshProjects(); }}
          />
        ), document.getElementById("pPane"))}
      {modal && <PurchaseModals modal={modal} decision={decision} selectedProjectId={selectedProjectId}
        onClose={() => setModal(null)} refresh={refresh} selectProject={selectProject}
        refreshProjects={refreshProjects} bumpOrders={() => setOrdersKey(k => k + 1)} />}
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
function PurchaseModals({ modal, decision, onClose, refresh, selectProject, refreshProjects, bumpOrders }) {
  const did = decision?.id;
  const t = modal.type;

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
      onSave={async (v) => {
        const name = (v.name || "").trim();
        if (!name) throw new Error("Name required");
        const category = (v.category || "").trim();
        const project = await papi("POST", "/api/projects", { name, category, status: "active" });
        await papi("POST", "/api/decisions", {
          project_id: project.id, name, category,
          purchase_type: v.purchase_type,
          budget_max: v.budget_max ? parseFloat(v.budget_max) : null,
          time_horizon: (v.time_horizon || "").trim(),
          use_context: (v.use_context || "").trim(),
          pain_point: (v.pain_point || "").trim(),
          stage: "need",
        });
        await refreshProjects();
        await selectProject(project.id);
      }} />;
  }

  if (t === "new-order") {
    return <PromptModal title="Add an order" saveLabel="Add order" onClose={onClose}
      fields={ORDER_MODAL_FIELDS()}
      onSave={async (v) => {
        if (!v.item.trim()) throw new Error("Name the thing you bought");
        await papi("POST", "/api/orders", orderPayload(v));
        bumpOrders?.();
      }} />;
  }

  if (t === "edit-order") {
    const o = modal.order;
    return <PromptModal title={`Edit order: ${o.item}`} onClose={onClose}
      fields={ORDER_MODAL_FIELDS(o)}
      onSave={async (v) => {
        await papi("PATCH", `/api/orders/${o.id}`, orderPayload(v));
        bumpOrders?.();
        await refresh();
      }} />;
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
      onSave={async (v) => {
        if (!v.name.trim()) throw new Error("Name required");
        await papi("POST", `/api/decisions/${did}/candidates`, {
          name: v.name.trim(), vendor: v.vendor.trim(),
          base_price: v.base_price ? parseFloat(v.base_price) : null,
          url: v.url.trim(), status: v.status,
        });
        await refresh();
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
      onSave={async (v) => {
        v.base_price = v.base_price === "" ? null : parseFloat(v.base_price);
        await papi("PATCH", `/api/decisions/${did}/candidates/${c.id}`, v);
        await refresh();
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
      onSave={async (v) => {
        if (!v.name.trim()) throw new Error("Spec name required");
        await papi("POST", `/api/decisions/${did}/dimensions`, {
          name: v.name.trim(), explainer: v.explainer.trim(), deciding: v.deciding.trim(),
          fit_zone: v.fit_zone.trim(), fit_reasoning: v.fit_reasoning.trim(),
          sort: (decision.dimensions?.length || 0) + 1, options: "[]",
        });
        await refresh();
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
      onSave={async (v) => { v.weight = parseInt(v.weight, 10) || 3;
        await papi("POST", `/api/decisions/${did}/criteria`, v); await refresh(); }} />;
  }

  if (t === "proscon") {
    return <PromptModal title="Add pro / con / failure mode" onClose={onClose}
      fields={[
        { name: "kind", label: "Kind", type: "select", options: ["pro","con","failure_mode","regret"], value: "pro" },
        { name: "text", label: "Text", type: "textarea" },
      ]}
      onSave={async (v) => { if (!v.text.trim()) return;
        await papi("POST", `/api/candidates/${modal.cid}/pros-cons`, v); await refresh(); }} />;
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
      onSave={async (v) => { if (!v.price) throw new Error("Price required");
        v.price = parseFloat(v.price);
        await papi("POST", `/api/candidates/${modal.cid}/prices`, v); await refresh(); }} />;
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
      onSave={async (v) => { const cand = cands.find(c => c.name === v.candidate); if (!cand) return;
        await papi("POST", `/api/candidates/${cand.id}/specs`, { key: v.key, value: v.value }); await refresh(); }} />;
  }

  if (t === "constraint") {
    return <PromptModal title="Add constraint" onClose={onClose}
      fields={[
        { name: "name", label: "Name", placeholder: "drive type" },
        { name: "requirement", label: "Requirement", placeholder: "SSD, not HDD" },
        { name: "origin", label: "Origin", placeholder: "landscape: reliability evidence" },
        { name: "status", label: "Status", type: "select", options: ["proposed", "locked"], value: "proposed" },
      ]}
      onSave={async (v) => { if (!v.name.trim()) throw new Error("Name required");
        await papi("POST", `/api/decisions/${did}/constraints`, v); await refresh(); }} />;
  }

  // Themed replacement for window.confirm(), every destructive action routes
  // here with its own title/body/onConfirm instead of a native dialog.
  if (t === "confirm") {
    return <ConfirmModal title={modal.title} body={modal.body} danger={modal.danger !== false}
      confirmLabel={modal.confirmLabel || "Delete"} onClose={onClose}
      onConfirm={async () => { await modal.onConfirm(); onClose(); }} />;
  }

  // Themed replacement for window.prompt(), both "pick a winner" entry points
  // (candidate deep-dive ★ pick, verdict-tab pick) route here.
  if (t === "verdict-reason") {
    return <PromptModal title="Pick this as the winner" saveLabel="Confirm pick" onClose={onClose}
      fields={[{ name: "reason", label: "Why does this win? (one line)", value: modal.currentReason || "" }]}
      onSave={async (v) => {
        await papi("PATCH", `/api/decisions/${did}`, {
          verdict_candidate_id: modal.candidateId, verdict_reason: v.reason.trim(), stage: "decided",
        });
        // A pick is a purchase in waiting. Opening its order row here is what
        // keeps the orders tab complete without a second thing to remember.
        if (!decision.order) {
          const c = decision.candidates.find(x => x.id === modal.candidateId);
          await papi("POST", "/api/orders", {
            decision_id: did, item: c ? c.name : decision.name,
            vendor: (c?.vendor) || "", url: (c?.url) || "",
            image_url: (c?.image_url) || "",
            return_policy: (c?.return_policy) || "",
            source: "decision", ship_status: "ordered",
          });
          bumpOrders?.();
        }
        await refresh();
      }} />;
  }
  return null;
}

ReactDOM.createRoot(document.getElementById("root")).render(<PurchasesApp />);
})();
