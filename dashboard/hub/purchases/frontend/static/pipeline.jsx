/* pipeline.jsx: the three new research tabs (landscape / priorities / market)
   plus shared evidence rendering. Classic-runtime globals like the rest. */
(() => {
const U = window.PurchasesUI;
const { PRIORITIES, fmtMoney, Editable, EditableSelect, keyOf, patchRow, dropRow, saveDecision } = U;


const { useState: plUseState } = React;

/* EvidenceList: graded claims, one line each: grade badge, claim, source. */
function EvidenceList({ items }) {
  if (!items.length) return <div className="empty-hint">No graded evidence.</div>;
  return (
    <div className="evidence-list">
      {items.map(ev => (
        <div key={ev.id} className="evidence-row">
          <span className={`evidence-grade eg-${ev.grade || "ungraded"}`}>{ev.grade ? ev.grade[0].toUpperCase() + ev.grade.slice(1) : "Ungraded"}</span>
          <span className="evidence-claim">{ev.claim}</span>
          <span className="evidence-src">
            {ev.longevity || ""}{ev.source_type ? ` · ${ev.source_type}` : ""}
            {ev.source_url ? <> · <a href={ev.source_url} target="_blank" rel="noopener">src ↗</a></> : null}
          </span>
          {ev.grade_reason ? <div className="evidence-why">{ev.grade_reason}</div> : null}
        </div>
      ))}
    </div>
  );
}

/* DimensionRow: the function map row: teaches the spec (what it is, the
   options and their tradeoffs, what you're deciding, the call for you). Every
   field is click-to-edit; options add/edit/delete; the spec itself deletes.
   Evidence collapsed behind the caret. */
function DimensionRow({ d, dim, setModal }) {
  const [open, setOpen] = plUseState(false);
  const evidence = (d.evidence || []).filter(e => e.subject_type === "dimension" && e.subject === dim.name);
  let options = [];
  try { const p = JSON.parse(dim.options || "[]"); if (Array.isArray(p)) options = p; } catch {}
  const patch = (field, val) => saveDecision(d, x => ({ ...x, dimensions: patchRow(x.dimensions, dim.id, { [field]: val }) }),
    { label: `Change ${dim.name}`, method: "PATCH", url: `/api/decisions/${d.id}/dimensions/${dim.id}`, body: { [field]: val }, again: true });
  const patchOptions = (arr) => patch("options", JSON.stringify(arr));
  const setOpt = (i, key, val) => patchOptions(options.map((o, j) => j === i ? { ...o, [key]: val } : o));
  const addOpt = () => patchOptions([...options, { label: "new option", note: "" }]);
  const delOpt = (i) => patchOptions(options.filter((_, j) => j !== i));
  const del = () => {
    setModal({
      type: "confirm", title: `Remove spec "${dim.name}"?`, body: "This deletes the spec and its evidence.",
      onConfirm: () => saveDecision(d, x => ({ ...x, dimensions: dropRow(x.dimensions, dim.id) }),
        { label: `Delete ${dim.name}`, method: "DELETE", url: `/api/decisions/${d.id}/dimensions/${dim.id}` }),
    });
  };
  return (
    <>
      <tr className={`dim-tr${open ? " is-open" : ""}`}>
        <td className="dim-c-name"><Editable value={dim.name} onSave={nv => nv && patch("name", nv)} /></td>
        <td className="dim-c-target">{dim.fit_zone || ""}</td>
        <td className="dim-c-why"><div className="dim-clamp">{dim.fit_reasoning || ""}</div></td>
        <td className="dim-c-act">
          <button type="button" className="dim-caret-btn" aria-expanded={open}
            aria-label={open ? `Collapse ${dim.name}` : `Expand ${dim.name}`}
            onClick={() => setOpen(o => !o)}>{open ? "▾" : "▸"}{evidence.length ? ` ${evidence.length}` : ""}</button>
        </td>
      </tr>
      {open ? <tr className="dim-tr-body"><td colSpan={4}>
        <HubCollapse open={open}>
          <div className="dim-body">
            <div className="dim-block">
              <div className="dim-label">What it is</div>
              <div className="dim-explainer"><Editable value={dim.explainer} multiline onSave={nv => patch("explainer", nv)} placeholder="What is this spec?" /></div>
            </div>
            <div className="dim-block">
              <div className="dim-label">Your options</div>
              <div className="dim-opts">
                {options.map((o, i) => (
                  <div className="dim-opt" key={i}>
                    <span className="dim-opt-label"><Editable value={o.label} onSave={v => setOpt(i, "label", v)} placeholder="Option" /></span>
                    <span className="dim-opt-note"><Editable value={o.note} multiline onSave={v => setOpt(i, "note", v)} placeholder="What it is, the tradeoff" /></span>
                    <button type="button" className="hub-btn hub-btn--danger icon-btn dim-opt-del" title="Remove option" aria-label="Remove option" onClick={() => delOpt(i)}>×</button>
                  </div>
                ))}
                <button type="button" className="dim-add-opt" onClick={addOpt}>+ Option</button>
              </div>
            </div>
            <div className="dim-block">
              <div className="dim-label">You're deciding</div>
              <div className="dim-explainer"><Editable value={dim.deciding} multiline onSave={nv => patch("deciding", nv)} placeholder="What decision does this spec ask of you?" /></div>
            </div>
            <div className="dim-block">
              <div className="dim-label">For you</div>
              <div className="dim-foryou"><span className="dim-foryou-v"><Editable value={dim.fit_zone} onSave={nv => patch("fit_zone", nv)} placeholder="Which option fits you" /></span></div>
              <div className="dim-why"><Editable value={dim.fit_reasoning} multiline onSave={nv => patch("fit_reasoning", nv)} placeholder="Why" /></div>
            </div>
            <EvidenceList items={evidence} />
            <div className="dim-block"><button type="button" className="hub-btn hub-btn--danger" onClick={del}>Delete spec</button></div>
          </div>
        </HubCollapse>
      </td></tr> : null}
    </>
  );
}

function BrandRow({ d, brand }) {
  const [open, setOpen] = plUseState(false);
  const evidence = (d.evidence || []).filter(e => e.subject_type === "brand" && e.subject === brand.name);
  return (
    <div className="dim-row">
      <div className="dim-head" role="button" tabIndex={0} aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        onKeyDown={e => { if (e.key === "Enter") setOpen(o => !o); else if (e.key === " ") { e.preventDefault(); setOpen(o => !o); } }}>
        <span className="dim-name">{brand.name}</span>
        <span className="dim-range">{brand.summary || "No summary yet"}</span>
        <span className="dim-caret">{open ? "▾" : "▸"}{evidence.length ? ` ${evidence.length}` : ""}</span>
      </div>
      <HubCollapse open={open}><EvidenceList items={evidence} /></HubCollapse>
    </div>
  );
}

function LandscapeTab({ d, setModal }) {
  const [brandsOpen, setBrandsOpen] = plUseState(false);
  return (
    <div className="pe-tab pr-sec">
      <div className="pe-section-head">
        <h2 className="section-title">Landscape ({d.dimensions.length})</h2>
        <button type="button" className="hub-btn" onClick={() => setModal({ type: "dimension" })}>+ Add spec</button>
      </div>
      {d.dimensions.length === 0
        ? <U.ResearchNull what="landscape" name={d.name} />
        : <div className="hub-plate-card pr-dims"><table className="hub-table specs dim-table">
          <thead><tr><th>Spec</th><th>Target</th><th>Why</th><th><span className="mh-sr">Open</span></th></tr></thead>
          <tbody>{d.dimensions.map(dim => <DimensionRow key={keyOf(dim.id)} d={d} dim={dim} setModal={setModal} />)}</tbody>
        </table></div>}
      {d.brands.length > 0 && (
        <div className={`hub-band pr-brands${brandsOpen ? " is-open" : ""}`}>
          <div className="hub-band-row">
            <button type="button" className="hub-band-toggle" aria-expanded={brandsOpen} onClick={() => setBrandsOpen(o => !o)}>
              <span className={`hub-band-caret${brandsOpen ? " is-open" : ""}`}>›</span>
              <span className="pr-brands-t">Brands</span>
              <span className="pr-brands-n">{d.brands.length}</span>
            </button>
          </div>
          <HubCollapse open={brandsOpen}><div className="hub-band-body pr-brands-body">
            {d.brands.map(b => <BrandRow key={b.id} d={d} brand={b} />)}
          </div></HubCollapse>
        </div>
      )}
    </div>
  );
}

/* PrioritiesTab: proposed weights, inline-editable; the confirm button is THE
   checkpoint and stays disabled (with the reason) until awaiting-you. */
function PrioritiesTab({ d, setModal }) {
  const status = d.section_state?.priorities || "pending";
  const dimName = (id) => d.dimensions.find(x => x.id === id)?.name || null;
  // the stage only ever moves forward, to price steps
  const confirm = () => {
    const to = (x) => ({ section_state: { ...x.section_state, priorities: "done" },
      ...(U.STAGES.indexOf(x.stage) < U.STAGES.indexOf("market") ? { stage: "market" } : {}) });
    saveDecision(d, x => ({ ...x, ...to(x) }),
      { label: `Confirm priorities for ${d.name}`, method: "POST", url: `/api/decisions/${d.id}/confirm-priorities` }, to);
  };
  const patchCriterion = (c, field, nv) => saveDecision(d, x => ({ ...x, criteria: patchRow(x.criteria, c.id, { [field]: nv }) }),
    { label: `Change ${c.name}`, method: "PATCH", url: `/api/decisions/${d.id}/criteria/${c.id}`, body: { [field]: nv }, again: true });
  return (
    <div className="pe-tab pr-sec">
      <div className="pe-section-head">
        <h2 className="section-title">Priorities ({d.criteria.length})</h2>
        <button type="button" className="hub-btn" onClick={() => setModal({ type: "criterion" })}>+ Add criterion</button>
      </div>
      {!d.criteria.length ? <U.ResearchNull what="priorities" name={d.name} /> : <>
      <table className="hub-table specs prio-table">
        <thead><tr><th>Criterion</th><th>Dimension</th><th>Priority</th><th>Weight</th><th>Notes</th></tr></thead>
        <tbody>{d.criteria.map(c => (
          <tr key={keyOf(c.id)}>
            <td>{c.name}</td>
            <td className="dim">{dimName(c.dimension_id) || "Need-derived"}</td>
            <td><EditableSelect value={c.priority} options={PRIORITIES}
              onSave={nv => patchCriterion(c, "priority", nv)} /></td>
            <td className="numeric"><Editable value={c.weight} number
              onSave={nv => patchCriterion(c, "weight", nv)} /></td>
            <td className="dim">{c.notes || ""}</td>
          </tr>
        ))}</tbody>
      </table>
      {status === "done"
        ? <div className="checkpoint-done">✓ Priorities confirmed. Later stages are built on these weights.</div>
        : <button type="button" className="hub-btn hub-btn--accent checkpoint-btn" disabled={status !== "awaiting-you"}
            title={status !== "awaiting-you" ? `Research is ${status}; confirm unlocks when it's your turn` : ""}
            onClick={confirm}>
            {status === "awaiting-you" ? "Confirm priorities"
              : `Confirm priorities (research ${status})`}
          </button>}
      </>}
    </div>
  );
}

/* MarketTab: price rungs grouped by dimension. Every rung shown at equal
   weight; the knee is a marker + note, never a de-emphasis. */
function MarketTab({ d }) {
  const byDim = {};
  d.price_steps.forEach(ps => {
    const k = ps.dimension_id || 0;
    (byDim[k] = byDim[k] || []).push(ps);
  });
  const dimName = (id) => d.dimensions.find(x => x.id === Number(id))?.name || "General";
  return (
    <div className="pe-tab pr-sec">
      <div className="pe-section-head">
        <h2 className="section-title">Price steps</h2>
      </div>
      {!d.price_steps.length ? <U.ResearchNull what="price steps" name={d.name} /> : (
        <div className="pr-stack">
          {Object.entries(byDim).map(([dimId, steps]) => (
            <section key={dimId} className="hub-plate-card pr-steps">
              <div className="hub-section-head">
                <span className="hub-section-head-t">{dimName(dimId)}</span>
                <span className="hub-section-head-sum">{steps.length} {steps.length === 1 ? "rung" : "rungs"}</span>
              </div>
              <table className="hub-table specs price-steps">
                <thead><tr><th>Rung</th><th>Spec</th><th className="numeric">Price</th><th>Why</th><th><span className="mh-sr">Note</span></th></tr></thead>
                <tbody>{steps.map(ps => (
                  <tr key={ps.id}>
                    <td>{ps.label}</td>
                    <td>{ps.spec_value || "Not set"}</td>
                    <td className="numeric">{fmtMoney(ps.price) || "No price"}</td>
                    <td className="dim">{ps.per_unit_note || "Not set"}</td>
                    <td>{ps.knee ? <span className="knee-flag" title={ps.note || "Diminishing returns past here"}>⌁ Knee</span>
                      : (ps.note || null)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

/* failsFor: the locked/proposed constraints a candidate FAILS, for flag chips. */
function failsFor(d, candidateId) {
  const byId = {};
  (d.constraints || []).forEach(c => { byId[c.id] = c; });
  return (d.candidate_constraints || [])
    .filter(cc => cc.candidate_id === candidateId && cc.status === "fail" && byId[cc.constraint_id])
    .map(cc => ({ name: byId[cc.constraint_id].name, req: byId[cc.constraint_id].requirement, note: cc.note }));
}

/* ReviewCard: one review, drawn in the Decide detail. */

function ReviewCard({ r, onDelete }) {
  return (
    <div className="card">
      <div className="card-header">
        <div>
          <div className="card-title">{r.title || "(untitled)"}</div>
          <div className="card-meta">{r.source_type}{r.author ? ` · ${r.author}` : ""}
            {!r.is_current_version ? " · ⚠ pre-update version" : ""}</div>
        </div>
        <span className="hub-btn-row">
          <span className={`sentiment sentiment-${r.sentiment}`}>{r.sentiment}</span>
          <button type="button" className="hub-btn hub-btn--danger icon-btn" title="delete review" aria-label="delete review" onClick={onDelete}>×</button>
        </span>
      </div>
      {r.takeaway ? <div className="card-meta card-takeaway">{r.takeaway}</div> : null}
      {r.notes ? <div className="card-caveat">{r.notes}</div> : null}
      {r.url ? <div className="card-meta"><a href={r.url} target="_blank" rel="noopener">open ↗</a></div> : null}
    </div>
  );
}


Object.assign(U, { failsFor, ReviewCard, LandscapeTab, PrioritiesTab, MarketTab });
})();
