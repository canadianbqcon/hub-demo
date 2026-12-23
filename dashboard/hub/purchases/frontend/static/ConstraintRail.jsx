/* ConstraintRail.jsx: the Brief's must-haves table: every constraint the
   candidates are held to, locked ones first, with how many candidates fail it.
   Nothing here filters candidates; it is the contract they are measured against.
   It appears only in the Brief segment (data-part="must-haves" is how the
   check script counts it), drawn as a plate card around one table. */
(() => {
const U = window.PurchasesUI;
const { keyOf, patchRow, dropRow, saveDecision } = U;


function SpecContract({ decision, setModal }) {
  const d = decision;
  const total = d.candidates.length;
  const failCount = (conId) =>
    (d.candidate_constraints || []).filter(cc => cc.constraint_id === conId && cc.status === "fail").length;
  const toggle = (con) => {
    const body = { status: con.status === "locked" ? "proposed" : "locked" };
    saveDecision(d, x => ({ ...x, constraints: patchRow(x.constraints, con.id, body) }),
      { label: `${body.status === "locked" ? "Confirm" : "Unconfirm"} ${con.name}`, method: "PATCH",
        url: `/api/decisions/${d.id}/constraints/${con.id}`, body, again: true });
  };
  const del = (con) => {
    setModal({
      type: "confirm", title: `Remove constraint "${con.name}"?`,
      onConfirm: () => saveDecision(d, x => ({ ...x, constraints: dropRow(x.constraints, con.id) }),
        { label: `Delete ${con.name}`, method: "DELETE", url: `/api/decisions/${d.id}/constraints/${con.id}` }),
    });
  };
  const rows = [...d.constraints].sort((a, b) => (b.status === "locked") - (a.status === "locked"));
  const nLocked = rows.filter(c => c.status === "locked").length;

  return (
      <section className="hub-plate-card mh-card" data-part="must-haves">
        <div className="hub-section-head">
          <span className="hub-section-head-t">Must-haves</span>
          <span className="hub-section-head-sum">{rows.length ? `${nLocked} of ${rows.length} confirmed` : ""}</span>
          <button type="button" className="hub-section-head-act" onClick={() => setModal({ type: "constraint" })}>+ Add constraint</button>
        </div>
        {!rows.length
          ? <div className="empty-hint mh-empty">No must-haves yet: /purchase {d.name}</div>
          : <table className="hub-table mh-table">
              <thead><tr>
                <th>Requirement</th><th className="mh-n" title="Candidates that fail it">Fails</th><th><span className="mh-sr">Confirmed</span></th><th><span className="mh-sr">Remove</span></th>
              </tr></thead>
              <tbody>{rows.map(con => {
                const n = failCount(con.id);
                return (
                  <tr key={keyOf(con.id)} className={con.status === "locked" ? "locked" : ""}>
                    <td><div className="mh-req">
                      <span className="con-name">{con.name}</span>
                      <span className="con-req">{con.requirement}</span>
                      {con.origin ? <span className="con-origin">{con.origin}</span> : null}
                    </div></td>
                    <td className="mh-n">{total > 0 ? <span className={`con-fails${n ? " some" : ""}`}>{n}/{total}</span> : "None"}</td>
                    <td><button type="button" className={`con-lock${con.status === "locked" ? " on" : ""}`}
                      title={con.status === "locked" ? "Confirmed by you, click to set back to proposed" : "Proposed by Claude, click to confirm"}
                      aria-label={con.status === "locked" ? "Set must-have back to proposed" : "Confirm must-have"}
                      onClick={() => toggle(con)}>{con.status === "locked" ? "●" : "○"}</button></td>
                    <td><button type="button" className="hub-btn hub-btn--danger icon-btn" title="Delete constraint" aria-label="Delete constraint" onClick={() => del(con)}>×</button></td>
                  </tr>
                );
              })}</tbody>
            </table>}
      </section>
  );
}
Object.assign(U, { SpecContract });
})();
