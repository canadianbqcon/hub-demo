/* ProjectRail.jsx: the decisions rail, drawn into the tabbed-3-pane shell's
   rail slot (purchases.html #pRail). The half switch (Decisions, Orders) sits
   at its top, then search with sort and filters behind one button, then three
   groups from each project's primary decision: Your call, In research, Decided.
   One right-aligned fact per row; no money total at the foot (the reader header
   carries budget against cost). */
(() => {
const U = window.PurchasesUI;
const { fmtMoney, useListFilter } = U;


const { useRef: rUseRef } = React;

const CLOSED_STAGES = ["decided", "cancelled"];
const _isClosed = (stage) => CLOSED_STAGES.includes(stage);

/* The price the decision resolves to. While it is open that is the leading
   candidate (the price ladder's pick), what the decision is currently asking of you, as opposed to the
   ceiling you set. Once it is closed the leader is the wrong number: you may
   not have bought it, and a settled decision quoting a stranger's list price
   reads as what the thing cost when it did not (carry-on luggage showed $299
   for a Bellroy against $198.40 actually paid for a Monos). So a closed
   decision reads its own verdict, and prefers the real all-in order total
   over any list price. Prefers the newest price point over the candidate's
   base price otherwise, same as the candidate rows do. */
function leadPrice(d) {
  if (!d) return null;
  const closed = _isClosed(d.stage);
  const cands = d.candidates || [];
  // an open decision asks for the price ladder's pick, not the best match:
  // the best match can be the one a step up too expensive to earn its price
  const ranked = d.ladder_pick != null ? [d.ladder_pick] : (d.candidates_ranked || []);
  const verdict = cands.find(c => c.id === d.verdict_candidate_id) || null;
  const lead = closed
    ? (verdict || (ranked.length && cands.find(c => c.id === ranked[0])) || null)
    : ((ranked.length && cands.find(c => c.id === ranked[0])) || verdict || null);
  if (!lead) return null;
  // The order total is what left his account, shipping and tax included , 
  // so it outranks every list price once it exists.
  // the orders row, not decisions.order_total (dead since migration 007)
  const paid = d.order?.total ?? d.order_total;
  if (closed && verdict && lead.id === verdict.id && paid != null) {
    return { price: paid, ccy: d.order?.currency || d.currency, name: lead.name, label: "paid" };
  }
  const pp = (d.price_points || []).filter(p => p.candidate_id === lead.id);
  const price = pp.length ? pp[0].price : lead.base_price;
  if (price == null) return null;
  return { price, ccy: (pp.length ? pp[0].currency : lead.currency), name: lead.name,
           label: closed && verdict && lead.id === verdict.id ? "paid" : "ask" };
}

/* Which group a project's primary decision sits in. Tested in this order:
   a closed decision is Decided whatever its sections say; any awaiting-you
   section is Your call; everything else is In research. Stage alone never
   makes a row Your call. */
const _awaitsYou = (p) => Object.values(p.section_state || {}).includes("awaiting-you");
function railGroupOf(p) {
  if (_isClosed(p.stage)) return "decided";
  return _awaitsYou(p) ? "call" : "research";
}
// display order: what waits on you first, then what is moving, then what is settled
const GROUPS = [
  { key: "call", label: "Your call" },
  { key: "research", label: "In research" },
  { key: "decided", label: "Decided" },
].map(g => ({ ...g, match: (p) => railGroupOf(p) === g.key }));

/* The earliest stale step names where the redo starts: an edit to an earlier
   step after later ones were done leaves those later ones built on old answers. */
const STEP_ORDER = ["need", "landscape", "priorities", "market", "candidates", "compare", "verdict"];  // db.PIPELINE_SECTIONS
const STEP_LABEL = { market: "price steps" };
const _redoFrom = (p) => {
  const ss = p.section_state || {};
  const k = STEP_ORDER.find(s => ss[s] === "stale");
  return k ? (STEP_LABEL[k] || k) : null;
};

const DECISIONS_LF_CFG = {
  key: "purchases.decisions.v2",  // v2: facet keys changed (live/decided/cancelled to call/research/decided); old saved state would hide open groups
  search: { placeholder: "Search decisions", fields: (p) => p.name || "" },
  // short labels: the filter cells are narrow and must not cut them
  facet: { label: "group", allLabel: "groups", defaultOn: GROUPS.map(g => g.key),
    options: GROUPS.map(g => ({ ...g, label: { call: "Call", research: "Open", decided: "Decided" }[g.key] })) },
  sorts: [
    { key: "updated", label: "updated", dir: "desc",
      cmp: (a, b) => (a.updated || "").localeCompare(b.updated || "") },
    { key: "name", label: "name", cmp: (a, b) => (a.name || "").localeCompare(b.name || "") },
    { key: "budget", label: "budget", dir: "desc",
      cmp: (a, b) => (a.budget_max ?? -Infinity) - (b.budget_max ?? -Infinity) },
  ],
  defaultSort: "updated",
};

// Sort and filters start folded behind the one button; seeded once, then his choice stands.
try {
  if (window.HubListFilter && !localStorage.getItem("purchases.rail.seeded")) {
    const st = window.HubListFilter.readState(DECISIONS_LF_CFG);
    window.HubListFilter.writeState(DECISIONS_LF_CFG, { ...st, folded: true });
    localStorage.setItem("purchases.rail.seeded", "1");
  }
} catch { /* storage blocked: the control opens unfolded, which still works */ }

/* The half switch: two halves of one page, so one segmented pair, not two pages. */
function HalfSwitch({ mode, onMode }) {
  return (
    <div className="pe-half" role="tablist" aria-label="Purchases view">
      {[["decisions", "Decisions"], ["orders", "Orders"]].map(([k, label]) => (
        <button type="button" key={k} role="tab" aria-selected={mode === k}
          className={`pe-half-btn${mode === k ? " active" : ""}`} onClick={() => onMode(k)}>{label}</button>
      ))}
    </div>
  );
}

function ProjectRail({ projects, selectedProjectId, onSelect, onNewProject }) {
  const lfRef = rUseRef(null);
  const { rows: items } = useListFilter(lfRef, DECISIONS_LF_CFG, projects);
  const groups = GROUPS.map(g => ({ ...g, rows: items.filter(g.match) })).filter(g => g.rows.length);

  const renderRow = (p) => {
    const closed = _isClosed(p.stage);
    const redo = _redoFrom(p);
    const unresearched = !closed && !_awaitsYou(p) && p.criteria_count === 0;
    // one fact: options while undecided, the amount paid once decided
    const fact = closed
      ? (p.stage === "decided" && p.paid != null ? fmtMoney(p.paid, p.paid_currency || "USD") : null)
      : (p.candidate_count ? `${p.candidate_count} option${p.candidate_count === 1 ? "" : "s"}` : null);
    return (
      <button key={p.id} type="button"
        className={`pe-proj-row${p.id === selectedProjectId ? " active" : ""}${p.stage === "cancelled" ? " is-cancelled" : ""}`}
        onClick={() => onSelect(p.id)}>
        <span className="pe-proj-name">{p.name}</span>
        {fact ? <span className="pe-proj-budget">{fact}</span> : null}
        {unresearched || redo ? (
          <span className="pe-proj-sub">
            {unresearched ? <span className="pr-mark">not researched</span> : null}
            {redo ? <span className="pr-mark is-stale"
              title="You changed an earlier step after the later ones were done, so from this step on they were built on the old answers">redo {redo}</span> : null}
          </span>
        ) : null}
      </button>
    );
  };

  return (
    <>
      <div className="pe-rail-summary"><div ref={lfRef} /></div>
      <div className="pe-rail-list">
        {!projects.length
          ? <div className="empty-hint">No decisions yet</div>
          : !items.length
          ? <div className="empty-hint">No matches.</div>
          : groups.map(g => (
            <div className="pe-group" key={g.key}>
              <div className="pe-group-head">
                <span className="pe-group-l">{g.label}</span>
                <span className="pe-group-n">{g.rows.length}</span>
              </div>
              {g.rows.map(renderRow)}
            </div>
          ))}
      </div>
      <div className="pe-rail-actions">
        <button type="button" className="hub-btn hub-btn--accent sidebar-btn" onClick={onNewProject}>+ New decision</button>
      </div>
    </>
  );
}
Object.assign(U, { leadPrice, HalfSwitch, ProjectRail });
})();
