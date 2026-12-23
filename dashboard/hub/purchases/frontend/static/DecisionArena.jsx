/* DecisionArena.jsx: the Brief need fields (DefineTab), the Decide segment
   (CandidatesSection: lead plate, ranked rows, detail, score editor) and the
   owned item once decided (VerdictTab). purchases.jsx mounts each in its
   segment. Inline edits call onPatchDecision(field, nv), one hydrated field. */
(() => {
const U = window.PurchasesUI;
const { fmtMoney, bulletList, Editable, EditableSelect, failsFor, ReviewCard, keyOf, same, dropRow, saveDecision } = U;


const { useState: aUseState } = React;

/* The price a candidate actually carries: newest price point, else its base.
   Used by the plate, the rows and the owned item, so they agree. */
function candPrice(d, c) {
  const pp = (d.price_points || []).filter(p => p.candidate_id === c.id);
  return {
    price: pp.length ? pp[0].price : c.base_price,
    ccy: pp.length ? pp[0].currency : c.currency,
    vendor: (pp.length && pp[0].vendor) || c.vendor,
    count: pp.length,
  };
}

/* ResearchNull: one line naming the missing step ("No landscape yet: /purchase Wallet"). */
function ResearchNull({ what, name }) {
  return <div className="empty-hint pr-null">No {what} yet: /purchase {name}</div>;
}

/* ── define: the decision scope (intake) ─────────────────────────────────────── */

function DefineTab({ d, onPatchDecision }) {
  // A label-over-value fact card, not a row of pills (his mark 173634:8, "a sea
  // of chips"). Time horizon is a sentence, so it takes the card's full width.
  const meta = [
    { field: "category", k: "Category", display: v => v ? v[0].toUpperCase() + v.slice(1) : "Not set" },
    { field: "budget_max", k: "Budget", number: true, display: v => v != null ? `≤ ${fmtMoney(v, d.currency)}` : "Not set" },
    { field: "purchase_type", k: "Type", select: ["one-time-product", "recurring-service", "saas", "service-contract"], labels: { "one-time-product": "One-time", "recurring-service": "Recurring", saas: "SaaS", "service-contract": "Contract" } },
    { field: "depth", k: "Depth", select: ["triage", "standard", "deep-dive"] },
    { field: "time_horizon", k: "Time horizon", wide: true, display: v => v || "Not set" },
  ];
  // Hard constraints is the free-text intake; once the must-haves table holds
  // rows it says the same thing, so the field shows only while that is empty.
  const fields = [
    { label: "Use case", field: "use_context", multiline: true },
    { label: "Pain point", field: "pain_point", multiline: true, bullets: true },
    ...((d.constraints || []).length ? [] : [{ label: "Hard constraints", field: "hard_constraints", multiline: true, bullets: true }]),
    { label: "Soft preferences", field: "soft_preferences", multiline: true, bullets: true },
    { label: "Notes", field: "notes", multiline: true, bullets: true },
  ];
  return (
    <div className="pe-tab">
      <div className="pe-meta-strip pe-brief-facts">
        {meta.map(m => (
          <span key={m.field} className={`pe-meta-cell${m.wide ? " is-wide" : ""}`}>
            <span className="reflect-k">{m.k}</span>
            {m.select
              ? <EditableSelect value={d[m.field]} options={m.select} labels={m.labels} onSave={nv => onPatchDecision(m.field, nv)} />
              : <Editable value={d[m.field]} number={m.number} displayFn={m.display}
                  onSave={nv => onPatchDecision(m.field, nv)} />}
          </span>
        ))}
      </div>
      <div className="pe-fieldset">
        {fields.map(f => (
          <div key={f.field} className="pe-field">
            <div className="pe-field-label">{f.label}</div>
            <div className="pe-field-value">
              <Editable value={d[f.field]} multiline={f.multiline}
                displayFn={f.bullets ? (v => bulletList(v)) : null}
                onSave={nv => onPatchDecision(f.field, nv)} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── decide: the picked plate beside the other candidates ─────────────────────
   The lead candidate gets a plate: match, all-in and must-haves as figures, one
   strip splitting the match number into a piece per priority, then every
   priority with the points it adds. The others are ranked rows beside it and a
   tap makes one the lead. Pick lives on the plate only. The lead's detail
   (assessment, sub-scores, failed must-haves, prices, pros and cons, reviews)
   sits under the pair, and Edit scores swaps the whole block for the score grid.
   The lead is local state, so the side pane in purchases.jsx stays closed. */

const pts1 = (n) => (Math.round(n * 10) / 10).toFixed(1);
const shortCrit = (s) => String(s || "").replace(/\s*\(.*\)\s*$/, "");

/* The priorities that make the match, heaviest first, each with the points it
   adds: weight x score over the sum of weight x 10, which is how match_score is
   built, so the pieces add up to the match number. */
function matchParts(d, c) {
  const crit = (d.criteria || []).filter(k => k.in_match)
    .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0));
  // a cleared weight counts 0, as the server's _attach_scores does
  const whole = crit.reduce((s, k) => s + (Number(k.weight) || 0) * 10, 0);
  return crit.map(k => {
    const row = (d.candidate_scores || []).find(x => x.candidate_id === c.id && x.criterion_id === k.id);
    const s = row ? row.score : null;
    return { k, s, note: row?.notes, pts: s != null && whole > 0 ? (Number(k.weight) || 0) * s / whole * 100 : null };
  });
}

function mustStats(d, c) {
  const by = {};
  (d.candidate_constraints || []).filter(x => x.candidate_id === c.id).forEach(x => { by[x.constraint_id] = x.status; });
  const cons = d.constraints || [];
  let fail = 0, unk = 0;
  cons.forEach(k => { if (by[k.id] === "fail") fail++; else if (by[k.id] !== "pass") unk++; });
  return { n: cons.length, fail, unk, met: cons.length - fail - unk };
}

/* Rank among the scored candidates, 1-based; null when unscored. */
function rankOf(d, cid) {
  const i = (d.candidates_ranked || []).indexOf(cid);
  const c = d.candidates.find(x => x.id === cid);
  return (i >= 0 && c && c.match_score != null) ? i + 1 : null;
}

const overBudget = (d, c) => d.budget_max != null && Number.isFinite(c.all_in_price) && c.all_in_price > d.budget_max;

function DecidePlate({ d, c, rank, setModal }) {
  const { BarTrack, ShareStrip } = window.HubCharts;
  const money = (v) => fmtMoney(v, d.currency);
  const parts = matchParts(d, c);
  const lit = parts.filter(p => p.pts > 0);
  const m = mustStats(d, c);
  const over = overBudget(d, c);
  const chosen = d.verdict_candidate_id === c.id;
  const tag = chosen ? "Chosen" : c.id === d.ladder_pick ? "Ladder pick" : rank ? `Rank ${rank}` : "Unscored";
  const { vendor } = candPrice(d, c);
  return (
    <div className="hub-plate-card dc-plate">
      <div className="hub-section-head">
        <span className="hub-section-head-t" title={c.name}>{c.name}</span>
        <span className="hub-section-head-sum">{tag}</span>
      </div>
      <div className="dc-plate-b">
        <div className="dc-figs">
          <div className="dc-fig">
            <span className="dc-fig-l">Match</span>
            <b className="dc-fig-n">{c.match_score != null ? pts1(c.match_score) : "n/a"}</b>
            {c.match_score != null ? <BarTrack value={c.match_score} max={100} decorative className="dc-fig-bar" /> : <span className="dc-fig-s">Not scored</span>}
          </div>
          <div className="dc-fig">
            <span className="dc-fig-l">All-in</span>
            <b className={`dc-fig-n${over ? " is-over" : ""}`}>{c.all_in_price != null ? money(c.all_in_price) : "n/a"}</b>
            {d.budget_max != null && Number.isFinite(c.all_in_price)
              ? <span className={`dc-fig-s${over ? " is-over" : ""}`}>{money(Math.abs(c.all_in_price - d.budget_max))}{over ? " over budget" : " under budget"}</span>
              : null}
          </div>
          <div className="dc-fig">
            <span className="dc-fig-l">Must-haves</span>
            <b className={`dc-fig-n${m.fail ? " is-over" : ""}`}>{m.n ? `${m.met} of ${m.n}` : "None"}</b>
            <span className="dc-fig-s">{!m.n ? "None set" : m.fail ? `${m.fail} failed` : m.unk ? `${m.unk} unknown` : "All met"}</span>
          </div>
        </div>
        {c.match_score != null ? (
          <div className="dc-strip-box">
            <div className="dc-strip-h">
              <span>Where the {pts1(c.match_score)} comes from</span>
              <span>{pts1(100 - c.match_score)} points short of 100</span>
            </div>
            <ShareStrip max={100} className="dc-strip"
              parts={lit.map(p => ({ label: shortCrit(p.k.name), value: Math.round(p.pts * 100) / 100 }))} />
          </div>
        ) : null}
        <div className="dc-prs">
          {parts.map(p => {
            const i = lit.indexOf(p);
            return (
              <div key={p.k.id} className="dc-pr">
                <span className="dc-pr-k" title={p.k.name}>
                  <i className={`dc-sw${i < 0 ? " is-off" : ""}`} style={i < 0 ? undefined : { "--o": Math.max(0.25, 1 - i * 0.11).toFixed(2) }} />
                  <span className="dc-pr-n">{shortCrit(p.k.name)}</span>
                </span>
                <BarTrack value={(p.s || 0) * 10} max={100} decorative />
                <b className="dc-pr-s">{p.s != null ? p.s : "·"}</b>
                <span className="dc-pr-pts">{p.pts != null ? `+${pts1(p.pts)} pts` : "No score"}</span>
              </div>
            );
          })}
        </div>
        <div className="dc-plate-foot">
          <span className="dc-dim">{vendor || "No vendor"} · {c.status}</span>
          <span className="hub-btn-row">
            <a className="hub-btn" href={`https://www.google.com/search?udm=28&q=${encodeURIComponent(c.name)}`}
              target="_blank" rel="noopener">Google Shopping</a>
            {chosen
              ? <span className="hub-pill is-good">Chosen</span>
              : <button type="button" className="hub-btn hub-btn--accent dc-pick"
                  onClick={() => setModal({ type: "verdict-reason", candidateId: c.id, currentReason: d.verdict_reason })}>Pick</button>}
          </span>
        </div>
      </div>
    </div>
  );
}

function DecideRows({ d, rows, rankOf, onLead }) {
  const { BarTrack } = window.HubCharts;
  return (
    <div className="hub-rank dc-rows">
      <div className="hub-rank-head dc-row-g">
        <span>#</span>
        <span>{`Other candidates · ${rows.length}`}</span>
        <span>Match</span>
        <span className="dc-r">All-in</span>
      </div>
      {rows.map(x => {
        const { vendor } = candPrice(d, x);
        return (
          <button type="button" key={x.id} className={`hub-rank-row dc-row-g dc-row${x.status === "rejected" ? " is-rejected" : ""}`}
            aria-label={`Lead with ${x.name}`} onClick={() => onLead(x.id)}>
            <span className="hub-rank-n">{rankOf(x.id) || "·"}</span>
            <span className="hub-rank-label"><b title={x.name}>{x.name}</b><small>{vendor || "No vendor"} · {x.status}</small></span>
            <span className="dc-match">
              {x.match_score != null ? <BarTrack value={x.match_score} max={100} decorative /> : <span />}
              <b>{x.match_score != null ? pts1(x.match_score) : "n/a"}</b>
            </span>
            <span className={`dc-allin${overBudget(d, x) ? " is-over" : ""}`}>{x.all_in_price != null ? fmtMoney(x.all_in_price, d.currency) : "n/a"}</span>
          </button>
        );
      })}
    </div>
  );
}

function DecideDetail({ d, c, setModal }) {
  const pc = (d.pros_cons || []).filter(p => p.candidate_id === c.id);
  const prices = (d.price_points || []).filter(p => p.candidate_id === c.id);
  const reviews = (d.reviews || []).filter(r => r.candidate_id === c.id);
  const fails = failsFor(d, c.id);
  const parts = matchParts(d, c);
  const delCand = () => setModal({
    type: "confirm", title: "Delete this candidate?",
    body: "This removes the candidate along with its scores, prices, specs, and reviews.",
    onConfirm: () => saveDecision(d, x => ({ ...x, candidates: dropRow(x.candidates, c.id) }),
      { label: `Delete ${c.name}`, method: "DELETE", url: `/api/decisions/${d.id}/candidates/${c.id}` },
      (p) => ({ candidate_count: p.candidate_count - 1 })),
  });
  const delReview = (rid) => saveDecision(d, x => ({ ...x, reviews: dropRow(x.reviews, rid) }),
    { label: `Delete a review of ${c.name}`, method: "DELETE", url: `/api/decisions/${d.id}/reviews/${rid}` });
  const head = (title, action) => (
    <div className="dc-dh"><h3 className="dc-dt">{title}</h3>{action}</div>
  );
  return (
    <section className="dc-detail" aria-label={`Details for ${c.name}`}>
      <div className="dc-dh is-top">
        <h3 className="dc-dt is-big">{c.name}</h3>
        <span className="hub-btn-row">
          {c.url ? <a className="hub-btn" href={c.url} target="_blank" rel="noopener">Open link</a> : null}
          <button type="button" className="hub-btn" onClick={() => setModal({ type: "edit-candidate", candidate: c })}>Edit candidate</button>
          <button type="button" className="hub-btn hub-btn--danger" onClick={delCand}>Delete candidate</button>
        </span>
      </div>
      {head("Assessment")}
      <p className="dc-assess">{c.assessment || "No assessment yet"}</p>
      <div className="dc-dgrid">
        <div>
          {parts.some(p => p.note) ? <>
            {head("Score notes", <span className="dc-dim">{c.score_coverage ? `${c.score_coverage} scored` : ""}</span>)}
            <table className="hub-table specs dc-table"><tbody>
              {parts.filter(p => p.note).map(p => (
                <tr key={p.k.id}><td>{shortCrit(p.k.name)}</td><td className="dc-why">{p.note}</td></tr>
              ))}
            </tbody></table>
          </> : null}
          {head("Failed must-haves")}
          {fails.length === 0 ? <div className="empty-hint">None failed</div>
            : <ul className="dc-fails">{fails.map(f => (
                <li key={f.name}><span className="fail-flag">{f.name}</span><span className="dc-why">{f.req}{f.note ? `: ${f.note}` : ""}</span></li>
              ))}</ul>}
        </div>
        <div>
          {head("Price points", <button type="button" className="hub-btn" onClick={() => setModal({ type: "price", cid: c.id })}>Add price</button>)}
          {prices.length === 0 ? <div className="empty-hint">None yet</div>
            : <table className="hub-table specs dc-table">
                <thead><tr><th>Vendor</th><th className="numeric">Price</th><th>Notes</th></tr></thead>
                <tbody>{prices.map(p => (
                  <tr key={p.id}><td>{p.vendor || "No vendor"}</td><td className="numeric">{fmtMoney(p.price, p.currency) || "No price"}</td><td className="dc-why">{p.channel_notes || p.notes || ""}</td></tr>
                ))}</tbody>
              </table>}
          {head("Pros and cons", <button type="button" className="hub-btn" onClick={() => setModal({ type: "proscon", cid: c.id })}>Add pro or con</button>)}
          {pc.length === 0 ? <div className="empty-hint">None yet</div>
            : <div className="procon-col">{pc.map(p => <ProConPill key={p.id} p={p} />)}</div>}
        </div>
      </div>
      {reviews.length > 0 ? (
        <>
          {head("Reviews", <span className="dc-dim">{reviews.length}</span>)}
          <div className="dc-reviews">{reviews.map(r => <ReviewCard key={r.id} r={r} onDelete={() => delReview(r.id)} />)}</div>
        </>
      ) : null}
    </section>
  );
}

function CandidatesSection({ d, setModal }) {
  const [sel, setSel] = aUseState({ did: null, id: null });
  const [editFor, setEditFor] = aUseState(null);
  const rank = (cid) => rankOf(d, cid);
  // scored candidates in rank order first, then the unscored in their own order
  const order = d.candidates.slice().sort((a, b) => {
    const ra = rank(a.id), rb = rank(b.id);
    if (ra && rb) return ra - rb;
    if (ra) return -1;
    if (rb) return 1;
    return 0;
  });
  const winner = d.verdict_candidate_id ? d.candidates.find(c => c.id === d.verdict_candidate_id) : null;
  const picked = sel.did != null && same(sel.did, d.id) ? d.candidates.find(c => same(c.id, sel.id)) : null;
  const lead = picked || winner || d.candidates.find(c => c.id === d.ladder_pick) || order[0] || null;
  const onLead = (id) => setSel({ did: d.id, id });

  if (editFor != null && same(editFor, d.id)) {
    return (
      <div className="pe-tab dc-edit">
        <div className="dc-tools">
          <span className="dc-dim">Edit scores</span>
          <button type="button" className="hub-btn" onClick={() => setEditFor(null)}>Back to candidates</button>
        </div>
        <ScoreEditor d={d} setModal={setModal} />
      </div>
    );
  }

  const critN = (d.criteria || []).filter(k => k.in_match).length;
  const body = !lead
    ? <div className="empty-hint">No candidates yet</div>
    : (
      <>
        <div className="dc-box">
          <div className="dc-cols">
            <DecidePlate d={d} c={lead} rank={rank(lead.id)} setModal={setModal} />
            {order.length > 1 ? <DecideRows d={d} rows={order.filter(x => x.id !== lead.id)} rankOf={rank} onLead={onLead} /> : null}
          </div>
        </div>
        <DecideDetail d={d} c={lead} setModal={setModal} />
      </>
    );
  const tools = (
    <div className="dc-tools">
      <span className="dc-dim">{d.candidates.length} {d.candidates.length === 1 ? "candidate" : "candidates"}, ranked by match · {critN} {critN === 1 ? "priority" : "priorities"}</span>
      <span className="hub-btn-row">
        <button type="button" className="hub-btn" onClick={() => setModal({ type: "new-candidate" })}>Add candidate</button>
        <button type="button" className="hub-btn" disabled={!d.candidates.length} onClick={() => setEditFor(d.id)}>Edit scores</button>
      </span>
    </div>
  );
  return (
    <div className="pe-tab dc-decide">
      {winner ? (
        <details className="dc-fold">
          <summary>Candidates considered ({d.candidates.length})</summary>
          {tools}{body}
        </details>
      ) : <>{tools}{body}</>}
    </div>
  );
}

/* pros/cons as jobs-style dot + text (semantic green/red kept via the dot, fill
   dropped) instead of a filled pill. */
function ProConPill({ p }) {
  const sym = { pro: "+", con: "−", failure_mode: "!", regret: "~" }[p.kind] || "·";
  return <span className={`procon procon-${p.kind}`} title={p.text}>
    <span className="procon-dot">{sym}</span>{p.text}</span>;
}

/* ── compare: the match scoring grid + specs matrix ──────────────────────────── */

function ScoreEditor({ d, setModal }) {
  if (!d.candidates.length || !d.criteria.length) {
    return <div className="pe-tab"><div className="empty-hint">Needs a candidate and a priority</div></div>;
  }
  const cellFor = (cid, crid) => (d.candidate_scores || []).find(x => x.candidate_id === cid && x.criterion_id === crid) || {};
  // match, rank and ladder are the server's: they keep the old figure until the re-read
  const setScore = (cand, cr, val) => {
    const mine = (s) => same(s.candidate_id, cand.id) && same(s.criterion_id, cr.id);
    // the note goes along: a score sent without it clears it
    const notes = cellFor(cand.id, cr.id).notes || "";
    saveDecision(d, x => {
      const rest = x.candidate_scores.filter(s => !mine(s)), was = x.candidate_scores.find(mine);
      return { ...x, candidate_scores: val == null ? rest : [...rest, { notes, ...was, candidate_id: cand.id, criterion_id: cr.id, score: val }] };
    }, val == null
      ? { label: `Clear ${cand.name} on ${cr.name}`, method: "DELETE", url: `/api/candidates/${cand.id}/scores/${cr.id}` }
      : { label: `Score ${cand.name} on ${cr.name}`, method: "POST", url: `/api/candidates/${cand.id}/scores`,
          body: { criterion_id: cr.id, score: val, notes }, again: true });
  };
  return (
    <div className="pe-tab">
      <div className="pe-section-head">
        <h2 className="section-title">Score grid</h2>
        <div className="section-meta">0 to 10 per cell, weighted by priority</div>
      </div>
      <div className="hub-scroll-table">
        <table className="hub-table score-grid">
          <thead>
            <tr>
              <th className="sg-corner">Priority <span className="sg-w">· weight</span></th>
              {d.candidates.map(c => (
                <th key={keyOf(c.id)} className="sg-cand">
                  {c.name}
                  {/* name only: in a 130px column head the "fails:" prefix
                      pushed the chip past the last column's edge, and the red
                      border already says which way it failed. */}
                  {failsFor(d, c.id).map(f => <span key={f.name} className="fail-flag" title={`fails: ${f.req || f.name}${f.note ? `: ${f.note}` : ""}`}>{f.name}</span>)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.criteria.map(cr => (
              <tr key={keyOf(cr.id)}>
                <td className="sg-crit">
                  <span className={`crit-dot prio-${cr.priority}`} />
                  {cr.name}<span className="sg-w"> ·{cr.weight ?? 3}</span>
                </td>
                {d.candidates.map(c => (
                  <td key={keyOf(c.id)} className="sg-cell">
                    <ScoreCell value={cellFor(c.id, cr.id).score ?? null} onSave={v => setScore(c, cr, v)}
                      cand={c.name} crit={cr.name} note={cellFor(c.id, cr.id).notes || null} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="sg-foot-score">
              <td className="sg-crit">Match out of 100</td>
              {/* Only the winning column is accent. Every total used to be,
                  which made the row a band of blue with no leader in it. */}
              {d.candidates.map(c => (
                <td key={c.id} className="sg-cell">
                  {c.match_score != null
                    ? <span className={`sg-weighted${rankOf(d, c.id) === 1 ? " is-lead" : ""}`}>{c.match_score}</span>
                    : <span className="sg-weighted empty">Unscored</span>}
                </td>
              ))}
            </tr>
            <tr className="sg-foot-rank">
              <td className="sg-crit">Rank and scored</td>
              {d.candidates.map(c => {
                const r = rankOf(d, c.id);
                return <td key={c.id} className="sg-cell">
                  {r ? <span className={`rank-badge${r === 1 ? " lead" : ""}`}>#{r}</span> : null}
                  <span className="sg-cov"> {c.score_coverage}</span>
                </td>;
              })}
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="pe-section-head is-second">
        <h2 className="section-title">Specs</h2>
        <button type="button" className="hub-btn" disabled={!d.candidates.length}
          title={!d.candidates.length ? "Add a candidate first" : ""}
          onClick={() => setModal({ type: "spec" })}>Add spec</button>
      </div>
      <SpecsMatrix d={d} />

    </div>
  );
}

/* ScoreCell: click-to-edit 0–10 score. Empty input clears the score (delete).
   aria-label carries the candidate/criterion pair + current value since the
   visible glyph is just a number or "·", meaningless read out of context. */
function ScoreCell({ value, onSave, cand, crit, note }) {
  const [editing, setEditing] = aUseState(false);
  const label = `score ${cand} on ${crit}` + (value == null ? ", not scored" : `, currently ${value}`)
    + (note ? `. Rationale: ${note}` : "");
  if (!editing) {
    // ponytail: native title tooltip carries the rationale, 241 of these exist and had no
    // render path at all. A popover would need positioning, focus and dismiss logic for zero gain.
    return <button type="button" className={`score-cell${value == null ? " empty" : ""}${note ? " has-note" : ""}`}
      aria-label={label} title={note || undefined}
      onClick={() => setEditing(true)}>{value == null ? "·" : value}</button>;
  }
  const commit = (e) => {
    const raw = e.target.value.trim();
    setEditing(false);
    if (raw === "") { if (value != null) onSave(null); return; }
    let n = parseFloat(raw);
    if (Number.isNaN(n)) return;
    n = Math.max(0, Math.min(10, n));
    if (n !== value) onSave(n);
  };
  return <input className="score-cell-input" type="number" min="0" max="10" step="0.5" autoFocus
    aria-label={label}
    defaultValue={value == null ? "" : value} onBlur={commit}
    onKeyDown={e => { if (e.key === "Enter") e.target.blur(); if (e.key === "Escape") { e.target.value = value == null ? "" : value; setEditing(false); } }} />;
}

function SpecsMatrix({ d }) {
  const keys = [...new Set(d.specs.map(s => s.key))];
  if (keys.length === 0) return <div className="empty-hint">No specs yet.</div>;
  return (
    <div className="hub-scroll-table"><table className="specs">
      <thead><tr><th>Spec</th>{d.candidates.map(c => <th key={c.id}>{c.name}</th>)}</tr></thead>
      <tbody>{keys.map(k => (
        <tr key={k}><td>{k}</td>{d.candidates.map(c => {
          const s = d.specs.find(x => x.candidate_id === c.id && x.key === k);
          return <td key={c.id} className="numeric">{s?.value || "Not recorded"}</td>;
        })}</tr>
      ))}</tbody>
    </table></div>
  );
}

/* ── the item: what you actually bought ──────────────────────────────────────
   Once a winner exists the decision stops being a comparison and becomes an
   object in transit, then an object you own. This block is that object: the
   product itself, where the parcel is, and the specs it shipped with. Tracking
   lives on the decision (one decision buys one thing), specs on the winning
   candidate, so nothing here is re-entered, it is the research row surfacing
   as the receipt. */

/* Carrier → tracking URL. A plain string join, not an API: the point is one
   click to the carrier's own page, and every carrier below takes the number as
   a query param. Amazon is deliberately absent, its tracking needs an order id
   plus a shipment index, so an Amazon order shows its number as text. */
const CARRIERS = {
  ups: "https://www.ups.com/track?tracknum=",
  fedex: "https://www.fedex.com/fedextrack/?trknbr=",
  usps: "https://tools.usps.com/go/TrackConfirmAction?tLabels=",
  dhl: "https://www.dhl.com/us-en/home/tracking.html?tracking-id=",
  ontrac: "https://www.ontrac.com/tracking/?number=",
  "canada post": "https://www.canadapost-postescanada.ca/track-reperage/en#/resultList?searchFor=",
};
const CARRIER_OPTIONS = ["", "ups", "fedex", "usps", "dhl", "ontrac", "canada post", "amazon", "freight", "pickup"];

/* A tracking number he typed in himself arrives with no carrier beside it, and
   without a carrier there is nothing to link to, which is the whole reason a
   number could sit on a row with no way to click through to the carrier's own
   page. These shapes are self-identifying, so the carrier does not have to be
   asked for. Only unambiguous ones are here: a bare 10- or 20-digit number is
   several carriers at once, so it stays unguessed rather than linking wrong.
   Order matters, a USPS number is 20 digits and so is one FedEx format. */
const TRACK_SHAPES = [
  ["ups", /^1Z[0-9A-Z]{16}$/i],
  ["usps", /^9[2345]\d{20}$/],
  ["usps", /^[A-Z]{2}\d{9}US$/i],
  ["ontrac", /^[CD]\d{14}$/i],
  ["fedex", /^\d{12}$/],
];

function carrierFor(number) {
  const n = (number || "").replace(/[\s-]/g, "");
  const hit = TRACK_SHAPES.find(([, re]) => re.test(n));
  return hit ? hit[0] : "";
}

function trackingUrl(carrier, number) {
  const n = (number || "").trim();
  if (!n) return null;
  const base = CARRIERS[(carrier || "").trim().toLowerCase() || carrierFor(n)];
  return base ? base + encodeURIComponent(n.replace(/\s/g, "")) : null;
}

/* What the link should say. "track on ups" beats "track": it names the site the
   click lands on, which is the difference between a link you trust and one you
   hover over first. */
function trackingLabel(carrier, number) {
  const c = (carrier || "").trim().toLowerCase() || carrierFor(number);
  const name = { ups: "UPS", usps: "USPS", dhl: "DHL", fedex: "FedEx", ontrac: "OnTrac" }[c] || (c && c[0].toUpperCase() + c.slice(1));
  return c ? `Track on ${name} ↗` : "Track ↗";
}
/* What an order row takes from the picked candidate. */
const pickOrderFields = (c) => ({ item: c.name, vendor: c.vendor || "", url: c.url || "",
  image_url: c.image_url || "", return_policy: c.return_policy || "" });
Object.assign(window, { trackingUrl, trackingLabel, CARRIER_OPTIONS, pickOrderFields });

function OwnedItem({ d, winner, setModal }) {
  const specs = (d.specs || []).filter(s => s.candidate_id === winner.id);
  const { price, ccy, vendor } = candPrice(d, winner);
  // The parcel's facts live on the decision's order row, not on the decision , 
  // one store, so this block and the orders tab can never disagree about where
  // the thing is. Migration 007 moved them; the old decision columns are dead.
  const o = d.order;
  const track = o ? trackingUrl(o.carrier, o.tracking_number) : null;
  // the total is also the amount paid on the rail row
  const patchOrder = (field, nv) => U.patchOrder(o, { [field]: nv }, undefined, field === "total"
    ? { projects: (l) => l.map(p => (same(p.id, d.project_id) ? { ...p, paid: nv } : p)) } : undefined);
  const openOrder = () => U.addOrder({
    decision_id: d.id, ...pickOrderFields(winner), source: "decision", ship_status: "ordered",
  }, d);
  // Warranty and returns are prose here, not values, a paragraph of Trustpilot
  // caveat in the identity line pushed the vendor and the price off their own
  // row. They are facts about the object, so they go in the fact table.
  const rows = [
    ...specs.map(s => [s.key, s.value]),
    ...(winner.warranty ? [["warranty", winner.warranty]] : []),
    ...(winner.return_policy ? [["returns", winner.return_policy]] : []),
  ];
  const delivered = o && (o.ship_status === "delivered" || o.ship_status === "returned");
  const tracking = [
    { field: "ship_status", k: "Status", select: U.ORDER_STATUSES },
    { field: "carrier", k: "Carrier", select: CARRIER_OPTIONS },
    { field: "order_number", k: "Order number" },
    { field: "ordered_on", k: "Ordered" },
    delivered ? { field: "delivered_on", k: "Delivered" } : { field: "eta", k: "ETA" },
  ];
  const ret = delivered ? U.returnLine(o) : null;
  return (
    <>
      <div className="pe-section-head">
        <h2 className="section-title">The item</h2>
        {o?.ship_status
          ? <div className={`ship-chip is-${o.ship_status.replace(/ /g, "-")}`}>{o.ship_status}</div>
          : <div className="section-meta">what you bought · where it is</div>}
      </div>

      <div className="owned">
        {winner.image_url
          ? <img className="owned-shot" src={winner.image_url} alt="" loading="lazy"
              onError={e => { e.target.style.display = "none"; }} />
          : <div className="owned-shot is-empty" aria-hidden="true">◆</div>}
        <div className="owned-meat">
          <div className="owned-name">{winner.name}</div>
          {/* The price here IS the order total's editor, paid beats quoted, and
              until an order total is entered it shows the researched price so the
              line is never blank. One number, one editor, no second copy in the
              strip below. */}
          <div className="owned-sub">
            <span>{(o?.vendor) || vendor || "Vendor not set"}</span>
            <span>·</span>
            <span className="owned-paid" title="what you actually paid">
              {o
                ? <Editable value={o.total} number
                    displayFn={v => fmtMoney(v != null ? v : price, v != null ? o.currency : ccy) || "Not set"}
                    onSave={nv => patchOrder("total", nv)} />
                : fmtMoney(price, ccy) || "Not set"}
            </span>
          </div>
          {d.verdict_reason ? <div className="owned-why">{d.verdict_reason}</div> : null}
          <div className="card-actions">
            {winner.url ? <a className="hub-btn" href={winner.url} target="_blank" rel="noopener">Product page ↗</a> : null}
            {track ? <a className="hub-btn" href={track} target="_blank" rel="noopener">{trackingLabel(o.carrier, o.tracking_number)}</a> : null}
            <button type="button" className="hub-btn" onClick={() => setModal({ type: "edit-candidate", candidate: winner })}>Edit item</button>
          </div>
        </div>
      </div>

      {o ? (
        <>
          <div className="pe-meta-strip owned-tracking">
            {tracking.map(t => (
              <span key={t.field} className="pe-meta-cell">
                <span className="reflect-k">{t.k}</span>
                {t.select
                  ? <EditableSelect value={o[t.field]} options={t.select} onSave={nv => patchOrder(t.field, nv)} />
                  : <Editable value={o[t.field]} onSave={nv => patchOrder(t.field, nv)} />}
              </span>
            ))}
            <span className={`pe-meta-cell${o.tracking_number ? "" : " is-missing"}`}>
              <span className="reflect-k">Tracking</span>
              <Editable value={o.tracking_number} placeholder="+ Add tracking number"
                onSave={nv => patchOrder("tracking_number", nv)} />
            </span>
          </div>
          {delivered ? (
            <div className="pe-meta-strip owned-returns">
              <span className="pe-meta-cell">
                <span className="reflect-k">Return window</span>
                <Editable value={o.return_days} number displayFn={v => v != null ? `${v} days` : "Not set"}
                  onSave={nv => patchOrder("return_days", nv)} />
              </span>
              <span className={`pe-meta-cell ord-return tone-${ret.tone}`}>{ret.text}</span>
            </div>
          ) : null}
        </>
      ) : (
        <div className="empty-hint">
          No order recorded for this one.{" "}
          <button type="button" className="hub-btn" onClick={openOrder}>Record the order</button>
        </div>
      )}

      <div className="pe-section-head is-second">
        <h2 className="section-title">Specs</h2>
        <div className="section-meta">{rows.length ? `${rows.length} recorded` : "none recorded"}</div>
      </div>
      {rows.length === 0
        ? <div className="empty-hint">No specs</div>
        : <table className="hub-table specs owned-specs"><tbody>{rows.map(([k, v]) => (
            <tr key={k}><td>{k}</td><td className="numeric">{v || "Not recorded"}</td></tr>
          ))}</tbody></table>}
    </>
  );
}

/* ── decided: the owned item leads, then the reflection ──────────────────────
   Undecided, the plate's Pick button is the verdict control and this draws
   nothing. Once a winner exists (or the stage is decided) the owned item leads
   the segment and the reflection shows. */

function VerdictTab({ d, onPatchDecision, setModal }) {
  const winner = d.verdict_candidate_id ? d.candidates.find(c => c.id === d.verdict_candidate_id) : null;
  if (!winner && d.stage !== "decided") return null;
  const reflection = [
    { label: "What it got right", field: "outcome_well" },
    { label: "What disappointed", field: "outcome_regret" },
  ];
  return (
    <div className="pe-tab">
      {winner && <OwnedItem d={d} winner={winner} setModal={setModal} />}
      <div className={`pe-section-head${winner ? " is-second" : ""}`}>
        <h2 className="section-title">Reflection</h2>
        <div className="section-meta">Fill in once you have lived with it</div>
      </div>
      <div className="pe-meta-strip owned-returns">
        <span className="pe-meta-cell">
          <span className="reflect-k">Satisfaction</span>
          <Editable value={d.outcome_rating} number displayFn={v => v != null ? `${v}/5` : "Rate 1 to 5"}
            onSave={nv => onPatchDecision("outcome_rating", nv == null ? null : Math.max(1, Math.min(5, Math.round(nv))))} />
        </span>
        <span className="pe-meta-cell">
          <span className="reflect-k">Would buy again</span>
          <EditableSelect value={d.would_repurchase} options={["", "yes", "no", "maybe"]}
            onSave={nv => onPatchDecision("would_repurchase", nv)} />
        </span>
        <span className="pe-meta-cell">
          <span className="reflect-k">Decided</span>
          <Editable value={d.decided_date} displayFn={v => v || "Not set"}
            onSave={nv => onPatchDecision("decided_date", nv)} />
        </span>
      </div>
      <div className="pe-fieldset">
        {reflection.map(f => (
          <div key={f.field} className="pe-field">
            <div className="pe-field-label">{f.label}</div>
            <div className="pe-field-value">
              <Editable value={d[f.field]} multiline displayFn={v => bulletList(v)}
                onSave={nv => onPatchDecision(f.field, nv)} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

Object.assign(U, { ResearchNull, ProConPill, DefineTab, CandidatesSection, VerdictTab });
})();
