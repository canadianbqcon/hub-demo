/* subscriptions panel, center bottom */

function Subscriptions({ subs, failed }) {
  // Monthly total across every shown sub. amt is a display string ("$100.00"),
  // so strip $ and commas before summing. Exact cents — never round (see
  // feedback_money_show_cents). Derived from the same list the rows render, so it
  // always matches what's on screen.
  const held = subs.some((s) => s.amt == null);
  const total = subs.reduce((sum, s) => {
    const v = parseFloat(String(s.amt).replace(/[$,]/g, ""));
    return sum + (Number.isFinite(v) ? v : 0);
  }, 0);

  return (
    <div className="panel fixed">
      <div className="panel-head">
        {/* h3 — nested under the "recap" column head, not a peer section */}
        <h3 className="panel-title">subscriptions</h3>
      </div>
      <div className="panel-body">
        <div className="sub-list">
          {subs.map((s, i) => (
            <div className="sub-row" key={i}>
              <span className="sub-name">{s.name}</span>
              <span className="sub-cycle">{s.days != null ? window.daysLabel(s.days) : (s.next_billing || s.cycle)}</span>
              <window.HubMoney className="sub-amt" v={s.amt} failed={failed} />
            </div>
          ))}
        </div>
        {subs.length > 0 && (
          <div className="sub-total-row">
            <span className="sub-total-label">total</span>
            <window.HubMoney className="sub-total-amt" v={held ? null : total} failed={failed}>{`$${total.toFixed(2)} / mo`}</window.HubMoney>
          </div>
        )}
      </div>
    </div>
  );
}

Object.assign(window, { Subscriptions });
