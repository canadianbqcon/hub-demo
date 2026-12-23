/* Orders.jsx: the Orders half of /purchases. Every parcel across every decision.
   Open orders (ordered, shipped, out for delivery) are cards on a parcel track;
   finished ones (delivered, returned, cancelled) are a table. Opening a card or a
   row expands it in place: the order's editable cards, its dates, the delivery map
   and the charge the book matched to it, with a Change control to fix a wrong match.

   The state filters live in the left rail (OrdersRail, drawn by purchases.jsx under
   the half switch); the rail and this pane share one tiny store so a filter click
   reaches the pane without lifting the order list into purchases.jsx. */
(() => {
const U = window.PurchasesUI;
const { papi, fmtMoney, Editable, EditableSelect, real, keyOf, same, edited, save, dropRow, addRow } = U;


const { useState: oUseState, useEffect: oUseEffect, useCallback: oUseCallback,
        useRef: oUseRef, useLayoutEffect: oUseLayoutEffect } = React;

const ORDER_STATUSES = ["ordered", "shipped", "out for delivery", "delivered", "returned", "cancelled"];
const OPEN_STATUSES = ["ordered", "shipped", "out for delivery"];
// orders_mail.UNMATCHED_LINE, held in step by tests/test_order_alerts.py
const UNMATCHED_LINE = "Check: carrier email matched no order, confirm the item and store";
const STEP_LABELS = ["Ordered", "Shipped", "Out for delivery", "Delivered"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const isoOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
const dnum = (iso) => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
const daysBetween = (a, b) => Math.round(dnum(b) - dnum(a));
const dayLabel = (iso) => `${MONTHS[+iso.slice(5, 7) - 1]}\u00a0${+iso.slice(8, 10)}`;
const dayOrRaw = (s) => (isoOk(s) ? dayLabel(s) : s);
const nDays = (n) => `${n} day${n === 1 ? "" : "s"}`;

/* One order, read once: where it is on the four steps, its ETA window and whether
   it is late. Late means still open AND the last ETA date has passed; a delivered,
   returned or cancelled order is never late, whatever its ETA says. */
function orderModel(o, today) {
  let step = OPEN_STATUSES.includes(o.ship_status) ? OPEN_STATUSES.indexOf(o.ship_status) + 1
    : o.ship_status === "delivered" ? 4 : 0;
  // the carrier's word beats the store's: a label UPS never scanned has not shipped (BR pant, 2026-12-07)
  if (o.carrier_status === "Label Created" && step === 2) step = 1;
  const open = step >= 1 && step <= 3;
  const dd = String(o.eta || "").match(/\d{4}-\d{2}-\d{2}/g) || [];
  const etaA = dd[0] || "", etaB = dd[dd.length - 1] || "";
  const late = open && etaB && etaB < today ? daysBetween(etaB, today) : 0;
  const range = etaA ? (etaB && etaB !== etaA ? `${dayLabel(etaA)} to ${dayLabel(etaB)}` : dayLabel(etaA)) : "";
  // The bell's own trouble list (notify/sources.py order_trouble, sent on /api/orders), so the card and
  // the bell never disagree: the BR pant sat 11 days as a UPS label with the bell ringing and the card
  // calm (mark 2026-12-09-143921 #2). "noword" is the no-delivery-email ask (marks 095430 #3, #4); every
  // other kind is trouble and turns the card red.
  // a closed row is only ever sent the unmatched-mail kind
  const trouble = o.trouble || [];
  const noWord = trouble.some(t => t.kind === "noword");
  const alarms = trouble.filter(t => t.kind !== "noword");
  return { o, id: o.id, step, open, etaA, etaB, late, range, noWord, alarms, hot: !!late || alarms.length > 0,
    ordered: isoOk(o.ordered_on) ? o.ordered_on : "" };
}
// the card's lead for each trouble kind; the bell's title names the item, which the card already shows
const ALARM_LEAD = { label: "UPS never picked it up", ups: "UPS reports trouble", slip: "Running late",
  missed: "Missed its UPS date", unmatched: "Carrier mail matched no order" };  // store: the bell's title, which carries what the store said

/* The return window in words. A number of days is not the thing you want to
   read at a glance - "6 days left" is, and "closed" is, and a delivered item
   with no window recorded needs to say so rather than render an empty cell. */
function returnLine(o) {
  if (o.returned_on) return { text: `Returned ${o.returned_on}`, tone: "done" };
  // the window is known but its clock starts at delivery (mark 100649 #2: "No return window" over a 30-day policy)
  if (!o.return_by_effective && o.return_days) return { text: `${o.return_days}-day return, starts when it arrives`, tone: "none" };
  if (!o.return_by_effective) return { text: "No return window", tone: "none" };
  const left = o.return_days_left;
  if (left == null) return { text: `Return by ${o.return_by_effective}`, tone: "open" };
  if (left < 0) return { text: `Return window closed ${o.return_by_effective}`, tone: "closed" };
  if (left === 0) return { text: "Last day to return", tone: "urgent" };
  return { text: `${left} day${left === 1 ? "" : "s"} left to return`, tone: left <= 3 ? "urgent" : "open" };
}

const isOpenReturn = (o) => !o.returned_on && o.return_days_left != null && o.return_days_left >= 0;

const closesSoon = (o) => isOpenReturn(o) && o.return_days_left <= 7;

/* ── the store the rail and the pane share ─────────────────────────────── */
const OrdersStore = {
  s: { orders: hubRead.last("/purchases/api/orders")?.data || [], filter: "all", scanning: false },
  subs: new Set(),
  actions: {},
  set(p) { this.s = { ...this.s, ...p }; this.subs.forEach(f => { f(); }); },
};
function useOrdersStore() {
  const [, tick] = oUseState(0);
  oUseEffect(() => {
    const f = () => tick(n => n + 1);
    OrdersStore.subs.add(f);
    return () => { OrdersStore.subs.delete(f); };
  }, []);
  return { ...OrdersStore.s, orders: edited("orders", OrdersStore.s.orders) };
}
U.watchEdits(() => OrdersStore.set({}));

// the last copy first, then the live list; the read before it is dropped
let stopOrders = () => {};
function readOrders() {
  stopOrders();
  stopOrders = hubRead("/purchases/api/orders", (list, { kept, error }) => {
    if (list && !(kept && OrdersStore.s.orders.length)) OrdersStore.set({ orders: list });
    OrdersStore.set({ err: list ? null : error });
  });
}

/* ── the order saves ── */
// an order that hangs off a decision waits in that decision's line
const orderLane = (o) => (o.decision_id ? `decision:${keyOf(o.decision_id)}` : `order:${keyOf(o.id)}`);
// a row with a press in it, plus the server's own rules the page can know: the arrival date and which warnings end
function patched(o, fields) {
  const n = { ...o, ...fields };
  const stamp = { delivered: "delivered_on", returned: "returned_on" }[fields.ship_status];
  if (stamp && !String(n[stamp] || "").trim()) n[stamp] = todayIso();
  if (n.trouble) n.trouble = n.trouble.filter(t => t.kind === "unmatched"
    ? !("notes" in fields) || String(n.notes || "").includes(UNMATCHED_LINE)
    : !("ship_status" in fields) || OPEN_STATUSES.includes(n.ship_status));
  return n;
}
const orderChanges = (id, change) => ({
  orders: (list) => list.map(r => (same(r.id, id) ? change(r) : r)),
  decision: (d) => (d.order && same(d.order.id, id) ? { ...d, order: change(d.order) } : d),
});
// shown: what only the screen takes (the picked charge); more: other changes, such as the rail's row
function patchOrder(o, body, shown, more) {
  save({ item: orderLane(o), label: `Change ${o.item}`, method: "PATCH", url: `/api/orders/${o.id}`, body, again: true,
    changes: { ...orderChanges(o.id, r => patched(r, { ...body, ...shown })), ...more } });
}
// a new order, in the list at once and, when it comes from a decision, on that decision
function addOrder(body, d) {
  const makes = hubSave.newId();
  const row = patched({ vendor: "", url: "", image_url: "", order_number: "", ordered_on: "", total: null, currency: "USD",
    carrier: "", tracking_number: "", eta: "", delivered_on: "", delivery_address: "", return_days: null, return_by: "",
    returned_on: "", return_policy: "", notes: "", ...body, id: makes, created: todayIso(), decision_name: d?.name,
    return_by_effective: body.return_by || "", return_days_left: null, charge_uid: null, charge: { status: "wait" },
    trouble: [] }, { ship_status: body.ship_status });
  const changes = { orders: (list) => addRow(list, row, true) };
  if (d) changes.decision = (x) => (same(x.id, d.id) ? { ...x, order: row } : x);
  save({ item: d ? `decision:${keyOf(d.id)}` : `order:${makes}`, label: `Add ${body.item}`, method: "POST",
    url: "/api/orders", body, makes, changes });
}
function removeOrder(o) {
  save({ item: orderLane(o), label: `Delete ${o.item}`, method: "DELETE", url: `/api/orders/${o.id}`, changes: {
    orders: (list) => dropRow(list, o.id),
    decision: (d) => (d.order && same(d.order.id, o.id) ? { ...d, order: null } : d),
  } });
}

const FILTERS = [
  { key: "transit", label: "In transit", match: (o) => OPEN_STATUSES.includes(o.ship_status) },
  { key: "returns", label: "Return open", match: (o) => !OPEN_STATUSES.includes(o.ship_status) && isOpenReturn(o) },
  { key: "delivered", label: "Delivered", match: (o) => o.ship_status === "delivered" },
  { key: "all", label: "All", match: () => true },
];

/* ── LEFT RAIL: four state filters with counts, then the two actions ───── */
function OrdersRail({ setModal }) {
  const { orders, filter, scanning } = useOrdersStore();
  return (
    <>
      <div className="pe-rail-list">
        {FILTERS.map(f => (
          <button key={f.key} type="button" aria-pressed={filter === f.key}
            className={`pe-proj-row ord-filter${filter === f.key ? " active" : ""}`}
            onClick={() => OrdersStore.set({ filter: f.key })}>
            <span className="pe-proj-name">{f.label}</span>
            <span className="pe-proj-budget">{orders.filter(f.match).length}</span>
          </button>
        ))}
      </div>
      <div className="pe-rail-actions">
        <button type="button" className="hub-btn hub-btn--accent sidebar-btn" onClick={() => setModal({ type: "new-order" })}>+ New order</button>
        <button type="button" className="hub-btn sidebar-btn" disabled={scanning} onClick={() => OrdersStore.actions.scan?.()}>
          {scanning ? "Reading email…" : "Scan email"}
        </button>
      </div>
    </>
  );
}

/* ── the order's editable cards (parcel, order, return, origin) ────────── */
function OrderCards({ o, onPatch, setModal, onDelete }) {
  const patch = (field) => (nv) => onPatch(o.id, { [field]: nv });
  const track = window.trackingUrl ? window.trackingUrl(o.carrier, o.tracking_number) : null;
  const trackLabel = window.trackingLabel ? window.trackingLabel(o.carrier, o.tracking_number) : "Track ↗";

  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Parcel</h2>
          {track ? <a className="hub-btn icon-btn ord-track-link" href={track} target="_blank" rel="noopener">{trackLabel}</a> : null}
        </div>
        <div className="panel-body panel-pad ord-fields">
          <div className="ord-field">
            <span className="ord-field-k">Status</span>
            <EditableSelect value={o.ship_status} options={ORDER_STATUSES} onSave={patch("ship_status")} />
          </div>
          <div className="ord-field">
            <span className="ord-field-k">Carrier</span>
            <EditableSelect value={o.carrier} placeholder="Not set"
              options={["", ...(window.CARRIER_OPTIONS || []).filter(Boolean)]} onSave={patch("carrier")} />
          </div>
          <div className={`ord-field${o.tracking_number ? "" : " is-missing"}`}>
            <span className="ord-field-k">Tracking</span>
            <Editable value={o.tracking_number} placeholder="+ Add tracking number" onSave={patch("tracking_number")} />
          </div>
          <div className="ord-field">
            <span className="ord-field-k">Delivering to</span>
            <Editable value={o.delivery_address} placeholder="+ Add the address" onSave={patch("delivery_address")} />
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2 className="panel-title">Order</h2></div>
        <div className="panel-body panel-pad ord-fields">
          <div className="ord-field">
            <span className="ord-field-k">Paid</span>
            <Editable value={o.total} number displayFn={v => (v == null || v === "" ? "No total" : fmtMoney(v, o.currency))} onSave={patch("total")} />
          </div>
          <div className="ord-field">
            <span className="ord-field-k">Vendor</span>
            <Editable value={o.vendor} placeholder="Not set" onSave={patch("vendor")} />
          </div>
          <div className="ord-field">
            <span className="ord-field-k">Order no.</span>
            <Editable value={o.order_number} placeholder="Not set" displayFn={v => (v ? `#${v}` : "Not set")} onSave={patch("order_number")} />
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2 className="panel-title">Return</h2></div>
        <div className="panel-body panel-pad ord-fields">
          <div className="ord-field">
            <span className="ord-field-k">Window</span>
            <Editable value={o.return_days} number placeholder="Not set"
              displayFn={v => (v == null || v === "" ? "Not set" : `${v} days`)} onSave={patch("return_days")} />
          </div>
          <div className="ord-field">
            <span className="ord-field-k">Return by</span>
            <Editable value={o.return_by} placeholder={o.return_by_effective || "Not set"} onSave={patch("return_by")} />
          </div>
          <div className="ord-field">
            <span className="ord-field-k">Returned</span>
            <Editable value={o.returned_on} placeholder="Not set" onSave={patch("returned_on")} />
          </div>
          <div className="ord-field is-wide">
            <span className="ord-field-k">Policy</span>
            <Editable value={o.return_policy} multiline placeholder="+ What the vendor's policy actually says" onSave={patch("return_policy")} />
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Origin</h2>
          {o.source === "email" ? <span className="panel-meta">Lifted from email</span> : null}
          {o.source === "decision" ? <span className="panel-meta">From a decision</span> : null}
        </div>
        <div className="panel-body panel-pad ord-fields">
          {o.decision_name ? (
            <div className="ord-field">
              <span className="ord-field-k">Decision</span>
              <span className="ord-field-v">{o.decision_name}</span>
            </div>
          ) : null}
          <div className="ord-field is-wide">
            <span className="ord-field-k">Product</span>
            <Editable value={o.url} placeholder="+ Product URL" onSave={patch("url")} />
          </div>
          <div className="ord-field is-wide">
            <span className="ord-field-k">Notes</span>
            <Editable value={o.notes} multiline placeholder="+ Anything worth remembering" onSave={patch("notes")} />
          </div>
        </div>
        <div className="panel-body panel-pad card-actions">
          <button type="button" className="hub-btn" onClick={() => setModal({ type: "edit-order", order: o })}>Edit every field</button>
          <button type="button" className="hub-btn hub-btn--danger icon-btn" onClick={() => onDelete(o)}>Delete order</button>
        </div>
      </section>
    </>
  );
}

/* Where it lands. One pin, on the Hub's own basemap - the same ground the trip
   maps and the food board draw on, so a map on this page is not a second kind
   of map. There is only ever one point, so there is nothing to fit: it opens
   at street zoom on the address itself.

   No pin without coordinates, and the panel says which of the two reasons it
   is - no address typed yet, or an address the geocoder could not place -
   because those need different things done about them. */
function OrderMap({ o }) {
  const host = oUseRef(null);
  const lat = o.delivery_lat, lng = o.delivery_lng;

  oUseEffect(() => {
    if (lat == null || lng == null || !host.current || !window.L) return;
    const map = L.map(host.current, { scrollWheelZoom: false, attributionControl: false })
      .setView([lat, lng], 15);
    if (window.hubBasemap) hubBasemap(map);
    L.circleMarker([lat, lng], { radius: 7, weight: 2, color: "#fff", fillOpacity: 1 })
      .addTo(map);
    // Leaflet measures the container at construction, and this one is inside a
    // pane that is still laying out. Without the recount the map paints one
    // tile in the corner of a box it thinks is 0x0.
    const t = setTimeout(() => map.invalidateSize(), 60);
    return () => { clearTimeout(t); map.remove(); };
  }, [lat, lng]);

  return (
    <div className="panel">
      <div className="panel-head"><h2 className="panel-title">Delivering to</h2></div>
      <div className="panel-body">
        {lat != null && lng != null
          ? <div className="ord-map" ref={host} />
          : <div className="panel-pad ord-map-null">
              {(o.delivery_address || "").trim()
                ? "Address not placed"
                : "No delivery address"}
            </div>}
      </div>
    </div>
  );
}



/* ── dates: ETA, delivered, the return line, mark delivered ────────────── */
function OrderDates({ m, onPatch }) {
  const o = m.o;
  const patch = (field) => (nv) => onPatch(o.id, { [field]: nv });
  const ret = returnLine(o);
  return (
    <section className="panel">
      <div className="panel-head"><h2 className="panel-title">Dates</h2></div>
      <div className="panel-body panel-pad ord-fields">
        <div className="ord-field">
          <span className="ord-field-k">Ordered</span>
          <Editable value={o.ordered_on} placeholder="Not set" onSave={patch("ordered_on")} />
        </div>
        <div className={`ord-field${m.late ? " is-late" : ""}`}>
          <span className="ord-field-k">ETA</span>
          <Editable value={o.eta} placeholder="Not set" displayFn={v => (v ? (m.range || v) : "Not set")} onSave={patch("eta")} />
        </div>
        <div className="ord-field">
          <span className="ord-field-k">Delivered</span>
          <Editable value={o.delivered_on} placeholder="Not set" onSave={patch("delivered_on")} />
        </div>
        {ret.tone !== "none" ? <div className={`ord-return tone-${ret.tone}`}>{ret.text}</div> : null}
        {m.open ? (
          <button type="button" className="hub-btn ord-mark-btn" onClick={() => onPatch(o.id, { ship_status: "delivered" })}>
            Mark delivered
          </button>
        ) : null}
      </div>
    </section>
  );
}

/* ── the charge the book matched, and the control that fixes it ────────── */
const centsLabel = (c) => fmtMoney(Math.abs(c) / 100);
function chargeLine(o) {
  const ch = o.charge || { status: "unavailable" };
  switch (ch.status) {
    case "auto": case "pinned":
      return { mark: "ok", short: `${ch.account}${ch.pending ? " (pending)" : ""}`, quiet: false };
    case "possible": return { mark: "warn", short: `${ch.candidates} possible charge${ch.candidates === 1 ? "" : "s"}`, quiet: true };
    case "pinned-missing": return { mark: "bad", short: "Pinned charge missing", quiet: true };
    case "none": return { mark: o.charge_uid === "" ? "off" : "bad", short: o.charge_uid === "" ? "Marked no charge" : "No charge found", quiet: true };
    case "nothing-to-match": return { mark: "off", short: "Nothing to match", quiet: true };
    case "wait": return { mark: "off", short: "", quiet: true };   // saved, the book has not been asked yet
    default: return { mark: "off", short: "Book unavailable", quiet: true };
  }
}
const MARK_SVG = {
  ok: <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8.5 7 11l5-6" /></svg>,
  warn: <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 4v5M8 11.5v.5" /></svg>,
  bad: <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 5l6 6M11 5l-6 6" /></svg>,
  off: <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 8h6" /></svg>,
};

function ChargeCard({ o, onPatch }) {
  const ch = o.charge || { status: "unavailable" };
  const [picking, setPicking] = oUseState(false);
  const [choices, setChoices] = oUseState(null);
  const [cerr, setCerr] = oUseState(null);
  const line = chargeLine(o);
  const hasCharge = ch.status === "auto" || ch.status === "pinned";
  const togglePick = async () => {
    if (picking) { setPicking(false); return; }
    setPicking(true); setChoices(null); setCerr(null);
    try { setChoices(await papi("GET", `/api/orders/${o.id}/charges`)); }
    catch (e) { console.error("[orders] charge list failed", e); setCerr("Couldn't list charges from the book."); }
  };
  const choose = (uid) => {
    const c = choices?.find(x => x.uid === uid);
    // "use automatic" keeps what is shown until the book answers
    const charge = uid === "" ? { status: "none" } : c ? { ...c, status: "pinned" } : null;
    onPatch(o.id, { charge_uid: uid }, charge ? { charge } : undefined);
    setPicking(false);
  };
  const kv = (k, v) => (v ? <div className="ord-field"><span className="ord-field-k">{k}</span><span className="ord-field-v">{v}</span></div> : null);
  const r = ch.refund;
  return (
    <section className="panel ord-charge">
      <div className="panel-head"><h2 className="panel-title">Money</h2></div>
      <div className="panel-body panel-pad">
        {hasCharge ? (
          <div className="ord-fields">
            {kv("Account", ch.account)}
            {kv(ch.pending ? "Pending since" : "Charged", dayLabel(ch.date))}
            {o.total != null && Math.abs(Math.abs(ch.amount_cents) / 100 - Number(o.total)) < 0.005 ? null : kv("Amount", centsLabel(ch.amount_cents))}
            {kv("Statement", ch.payee)}
            {r ? <div className="ord-refund ord-field is-wide">Refunded {centsLabel(r.amount_cents)} on {dayLabel(r.date)}</div> : null}
            {ch.status === "pinned" ? <div className="ord-charge-note ord-field is-wide">Pinned by you</div> : null}
          </div>
        ) : (
          <div className={`ord-charge-state is-${line.mark}`}>
            <span className={`ord-mark is-${line.mark}`}>{MARK_SVG[line.mark]}</span>
            <span>{ch.status !== "nothing-to-match" ? line.short
              : String(o.currency || "USD").toUpperCase() !== "USD" ? "Only USD orders match"
              : o.total == null ? "Needs a total" : "Needs an order date"}</span>
          </div>
        )}
        {ch.status !== "unavailable" && ch.status !== "wait" ? (
          <div className="ord-charge-actions">
            <button type="button" className="hub-btn" aria-expanded={picking} onClick={togglePick}>{picking ? "Close" : "Change"}</button>
          </div>
        ) : null}
        {picking ? (
          <div className="ord-pick">
            {cerr ? <div className="ord-charge-note">{cerr}</div> : null}
            {!cerr && !choices ? <div className="ord-charge-note">Loading charges…</div> : null}
            {choices && !choices.length ? <div className="ord-charge-note">No outflows in this order's window.</div> : null}
            {choices?.length ? (
              <ul className="ord-pick-list">
                {choices.map(c => (
                  <li key={c.uid}>
                    <button type="button" className={`ord-pick-row${c.uid === ch.uid ? " is-current" : ""}`} onClick={() => choose(c.uid)}>
                      <span className="ord-pick-when">{dayLabel(c.date)}{c.pending ? " (pending)" : ""}</span>
                      <span className="ord-pick-who">{c.account}{c.payee ? `, ${c.payee}` : ""}</span>
                      <b className="hub-num">{centsLabel(c.amount_cents)}</b>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="ord-charge-actions">
              <button type="button" className="hub-btn" onClick={() => choose("")}>No charge</button>
              {o.charge_uid != null ? <button type="button" className="hub-btn" onClick={() => choose(null)}>Use automatic</button> : null}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/* ── an opened order: dates, money and map, then the editable cards ────── */
function OrderOpen({ m, onPatch, setModal, onDelete }) {
  return (
    <div className="ord-open">
      <OrderDates m={m} onPatch={onPatch} />
      <ChargeCard o={m.o} onPatch={onPatch} />
      {(m.o.delivery_address || "").trim() || m.o.delivery_lat != null ? <OrderMap o={m.o} /> : null}
      <OrderCards o={m.o} onPatch={onPatch} setModal={setModal} onDelete={onDelete} />
    </div>
  );
}

const toggleKey = (fn) => (e) => {
  if (e.target !== e.currentTarget) return;
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn(); }
};

/* one trouble strip. Looks right drops the one flag line from the notes, which clears the strip and its bell row */
function AlarmStrip({ t, o, onPatch }) {
  const looksRight = (e) => {
    e.stopPropagation();
    const lines = String(o.notes || "").split("\n");
    const i = lines.findIndex(l => l.trim() === UNMATCHED_LINE);
    if (i >= 0) lines.splice(i, 1);
    onPatch(o.id, { notes: lines.join("\n") });
  };
  return (
    <div className="ord-alarm" role="status">
      <div className="ord-alarm-text">
        <b>{ALARM_LEAD[t.kind.split(":")[0]] || t.title}</b>
        <span>{t.body}</span>
      </div>
      {t.kind === "unmatched"
        ? <button type="button" className="hub-btn" onClick={looksRight} onKeyDown={(e) => e.stopPropagation()}>Looks right</button>
        : null}
    </div>
  );
}

/* ── an open order: a card on the parcel track ─────────────────────────── */
function OpenCard({ m, today, isOpen, onToggle, openProps }) {
  const o = m.o;
  const url = window.trackingUrl ? window.trackingUrl(o.carrier, o.tracking_number) : null;
  const label = window.trackingLabel ? window.trackingLabel(o.carrier, o.tracking_number) : "Track ↗";
  const OrderTrack = window.HubCharts.OrderTrack;
  let big = "", sub;
  if (!m.ordered) sub = "No order date on file";
  else if (m.late) { big = m.late; sub = `${m.late === 1 ? "day" : "days"} late, was due ${m.range}`; }
  else {
    big = daysBetween(m.ordered, today);
    sub = `${big === 1 ? "day" : "days"} since ordered${m.etaA ? `, due ${m.range}` : ", no arrival date yet"}`;
  }
  return (
    <div className={`hub-detail-card ord-card${m.hot ? " is-late" : ""}${isOpen ? " is-open" : ""}`} data-id={o.id}>
      <div className="ord-card-main" role="button" tabIndex={0} aria-expanded={isOpen}
        onClick={onToggle} onKeyDown={toggleKey(onToggle)}>
        <div className="ord-top">
          <span className="ord-item" title={o.item}>{o.item}</span>
          <span className="ord-seller" title={o.vendor}>{o.vendor}</span>
          <b className={`ord-paid hub-num${o.total == null ? " is-nopaid" : ""}`}>{o.total == null ? "No total" : fmtMoney(o.total, o.currency)}</b>
          {url ? <a className="ord-track" href={url} target="_blank" rel="noopener" onClick={(e) => e.stopPropagation()}>{label}</a> : null}
        </div>
        <div className={`ord-head${m.hot ? " is-late" : ""}${m.ordered ? "" : " is-quiet"}`}>
          {big !== "" ? <b className="ord-big hub-num">{big}</b> : null}
          <span>{sub}</span>
        </div>
        <OrderTrack ordered={m.ordered} etaA={m.etaA} etaB={m.etaB} today={today} late={!!m.late} motion="first-paint" />
        <ol className="ord-steps" aria-label="Order steps">
          {STEP_LABELS.map((t, j) => {
            const s = j < m.step ? "done" : j === m.step ? "next" : "todo";
            return <li key={t} className={`ord-step is-${s}${m.hot && s === "next" ? " is-late" : ""}`}><i aria-hidden="true" />{t}</li>;
          })}
        </ol>
        {m.alarms.map(t => <AlarmStrip key={t.kind} t={t} o={o} onPatch={openProps.onPatch} />)}
        {o.carrier_status ? (
          <div className="ord-carrier">
            {(o.carrier === "ups" ? "UPS" : o.carrier || "Carrier") + ": " + o.carrier_status
              + (isoOk(o.carrier_checked) ? `, read ${dayLabel(o.carrier_checked)}` : "")}
          </div>
        ) : null}
        {m.noWord ? (
          <div className="ord-ask">
            <span>No delivery email {m.etaB ? `since due ${dayLabel(m.etaB)}` : `in ${nDays(daysBetween(o.ordered_on || o.created, today))}`}</span>
            {/* the arrival day is unknown this late, so he picks it (the store's due date to start); the server would stamp today */}
            <span className="ord-ask-go" onClick={(e) => e.stopPropagation()}>
              <input type="date" className="hub-input" max={today} defaultValue={m.etaB && m.etaB < today ? m.etaB : today}
                aria-label="Arrived on" id={`arr-${o.id}`} />
              <button type="button" className="hub-btn" onClick={() => openProps.onPatch(o.id,
                { ship_status: "delivered", delivered_on: document.getElementById(`arr-${o.id}`).value || today })}>It arrived</button>
            </span>
          </div>
        ) : null}
      </div>
      {isOpen ? <OrderOpen m={m} {...openProps} /> : null}
    </div>
  );
}

/* ── a finished order: a table row that expands in place ───────────────── */
function FinishedRow({ m, isOpen, onToggle, openProps }) {
  const o = m.o;
  const done = m.step === 4;
  const took = done && m.ordered && isoOk(o.delivered_on) ? daysBetween(m.ordered, o.delivered_on) : null;
  const arrived = done ? (isoOk(o.delivered_on) ? dayLabel(o.delivered_on) + (took != null ? ` · ${took}d` : "") : "Delivered")
    : o.ship_status === "returned" ? "Returned" : "Cancelled";
  const ret = returnLine(o);
  const retText = o.returned_on ? `Returned ${dayOrRaw(o.returned_on)}` : !o.return_by_effective ? "No return window"
    : o.return_days_left == null ? `Return by ${dayOrRaw(o.return_by_effective)}`
    : o.return_days_left < 0 ? `Closed ${dayOrRaw(o.return_by_effective)}`
    : o.return_days_left === 0 ? "Last day" : `${nDays(o.return_days_left)} left`;
  const rd = o.return_days || (o.return_by_effective && isoOk(o.delivered_on) ? daysBetween(o.delivered_on, o.return_by_effective) : 0);
  const open = isOpenReturn(o);
  const pct = open && rd ? Math.max(4, Math.min(100, Math.round(o.return_days_left / rd * 100))) : 0;
  const cl = chargeLine(o);
  return (
    <div className={`ord-rowwrap${isOpen ? " is-open" : ""}`} data-id={o.id}>
      <div className="hub-rank-row ord-row" role="button" tabIndex={0} aria-expanded={isOpen}
        onClick={onToggle} onKeyDown={toggleKey(onToggle)}>
        <span className={`ord-icon is-${done ? "done" : "off"}`}>{MARK_SVG[done ? "ok" : "bad"]}</span>
        <span className="ord-nw c-item" title={o.item}>{o.item}</span>
        <span className="ord-nw c-sel" title={o.vendor}>{o.vendor}</span>
        <span className={`ord-nw c-when${done ? "" : " is-quiet"}`}>{arrived}</span>
        <span className="ord-ret">
          {open || ret.tone === "closed" ? <HubCharts.BarTrack value={pct} max={100} className="ord-meter" decorative /> : null}
          <span className={`ord-nw c-ret${open ? (o.return_days_left <= 7 ? " is-soon" : "") : " is-quiet"}`}>{retText}</span>
        </span>
        <b className={`ord-nw c-paid hub-num${o.total == null ? " is-nopaid" : ""}`}>{o.total == null ? "No total" : fmtMoney(o.total, o.currency)}</b>
        <span className="ord-ch">
          <span className={`ord-mark is-${cl.mark}`}>{MARK_SVG[cl.mark]}</span>
          <span className={`ord-nw c-ch${cl.quiet ? " is-quiet" : ""}`} title={cl.short}>{cl.short}</span>
        </span>
      </div>
      {m.alarms.map(t => <AlarmStrip key={t.kind} t={t} o={o} onPatch={openProps.onPatch} />)}
      {isOpen ? <OrderOpen m={m} {...openProps} /> : null}
    </div>
  );
}

// card open/close: one 560ms move on a soft ease-in-out with no overshoot (a size that moves neighbours
// must settle without passing its end), the same curve both ways
// 640ms (was 560): the card and the Nike card travel ~700px, and the shorter run peaked at ~85px per frame
const ORD_MOVE = 640, ORD_EASE = "cubic-bezier(.4, 0, .2, 1)";

function OrdersTab({ setModal }) {
  const { orders, filter, err } = useOrdersStore();
  const [openId, setOpenId] = oUseState(null);
  const today = todayIso();

  // opened, or come back to
  oUseEffect(() => { readOrders(); return hubRead.back(readOrders); }, []);

  const patch = (id, body, shown) => {
    const o = orders.find(x => same(x.id, id));
    if (o) patchOrder(o, body, shown);
  };

  const remove = (o) => setModal({
    type: "confirm", title: `Delete "${o.item}"?`,
    body: "This removes the order and its email links. The decision it came from is untouched.",
    confirmLabel: "Delete order",
    onConfirm: () => { removeOrder(o); setOpenId(null); },
  });

  const scan = async () => {
    OrdersStore.set({ scanning: true });
    try {
      const r = await papi("POST", "/api/orders/scan", { days: 45 });
      readOrders();
      window.__pToast?.(r.failed && r.failed === r.scanned ? "err" : "ok", r.outcome);
    } catch (e) {
      console.error("[orders] scan failed", e);
      window.__pToast?.("err", e.reply || "Couldn't read your order email.");
    } finally { OrdersStore.set({ scanning: false }); }
  };
  oUseEffect(() => { OrdersStore.actions.scan = scan; });

  const models = orders.map(o => orderModel(o, today));
  const pass = FILTERS.find(f => f.key === filter).match;
  const shown = models.filter(m => pass(m.o));
  // the opened card goes first: it spans the lane, so left in place it dropped below its row-mates (mark 100649 #1)
  const cards = shown.filter(m => m.open)
    .sort((a, b) => same(b.id, openId) - same(a.id, openId) || (b.ordered || "").localeCompare(a.ordered || ""));
  const finished = shown.filter(m => !m.open)
    .sort((a, b) => (b.o.delivered_on || b.o.ordered_on || b.o.created || "").localeCompare(a.o.delivered_on || a.o.ordered_on || a.o.created || ""));
  const inTransit = models.filter(m => m.open).length;
  const closing = orders.filter(closesSoon).length;

  const openProps = { onPatch: patch, setModal, onDelete: remove };

  /* Open and close mirror each other (wiki/patterns/apple-liquid-glass-pattern.md "Motion") and run
     as one move (mark 100649 #1 send-backs: "not sectioned", then "ballooning not sliding"). Animating
     width and height re-wrapped the details every frame, so the text slid along with the left edge.
     Now the big card is laid out once at its final size and unfolds: it travels from the small
     card's corner while a clip opens it right and down, nothing scaled, so the title never changes
     size (a uniform scale grew it from half size: "the title size change still throws me"). Its
     insides swap with the small card in one cross-fade from the first frame: no hold, so the box is
     never empty ("the insides just flash appear"). Close plays it backwards. */
  const lanesRef = oUseRef(null);
  const flipFrom = oUseRef(null);
  const live = oUseRef([]);
  const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const realCards = (host) => [...host.children].filter(el => !el.classList.contains("ord-ghost"));
  const toggle = (id) => () => {
    const host = lanesRef.current;
    live.current.forEach(a => { a.cancel(); });  // a click mid-move starts from the settled layout
    live.current = [];
    if (host) {
      host.querySelectorAll(":scope > .ord-ghost").forEach(g => { g.remove(); });
      host.classList.remove("is-morphing");
      realCards(host).forEach(el => { el.classList.remove("is-sizing"); el.style.zIndex = el.style.transformOrigin = ""; });
    }
    const motion = host && !still();
    // the cards about to change size are copied now: after the render only the new layout exists
    flipFrom.current = motion ? new Map(realCards(host).map(el => [el.dataset.id, {
      rect: el.getBoundingClientRect(),
      copy: el.dataset.id === String(id) || el.classList.contains("is-open") ? el.cloneNode(true) : null }])
      .concat([["lanes", { rect: host.getBoundingClientRect() }]])) : null;
    setOpenId(cur => (same(cur, id) ? null : id));
  };
  oUseLayoutEffect(() => {
    const from = flipFrom.current, host = lanesRef.current;
    flipFrom.current = null;
    if (!from || !host) return;
    const opened = host.querySelector(":scope > .ord-card.is-open:not(.ord-ghost)");
    const pane = host.closest(".pe-focus-body");
    if (opened && pane) {  // it moved to the top of the lane: bring that into view before measuring
      const over = pane.getBoundingClientRect().top - opened.getBoundingClientRect().top + 12;
      if (over > 0) pane.scrollTop -= over;
    }
    const cardsNow = realCards(host);
    const to = new Map(cardsNow.map(el => [el, el.getBoundingClientRect()]));
    const opt = { duration: ORD_MOVE, easing: ORD_EASE };
    const hostBox = host.getBoundingClientRect();
    const anims = [];
    const run = (el, frames, o = opt) => { const a = el.animate(frames, o); anims.push(a); return a; };
    host.classList.add("is-morphing");
    // Chrome does not resize the grid's rows to an animated card, so the lanes box gets the same curve
    // itself, or the Finished table below snaps at the end instead of travelling with it
    run(host, [{ height: `${from.get("lanes").rect.height}px` }, { height: `${hostBox.height}px` }]);
    const ghosts = [];
    const ghost = (copy, r, z) => {  // a copy of a card's old look, pinned where it sat
      copy.classList.add("ord-ghost");
      copy.removeAttribute("data-id");
      copy.setAttribute("aria-hidden", "true");
      // opacity 0 at rest: between the last frame and the clean-up it must not flash back in
      Object.assign(copy.style, { position: "absolute", margin: "0", pointerEvents: "none", zIndex: z, opacity: "0",
        top: `${r.top - hostBox.top - host.clientTop}px`, left: `${r.left - hostBox.left - host.clientLeft}px`,
        width: `${r.width}px`, height: `${r.height}px`, boxSizing: "border-box" });
      host.appendChild(copy);
      ghosts.push(copy);
      return copy;
    };
    const sized = cardsNow.filter(el => { const a = from.get(el.dataset.id)?.rect, b = to.get(el);
      return a && from.get(el.dataset.id).copy && (Math.abs(a.width - b.width) > 1 || Math.abs(a.height - b.height) > 1); });
    sized.forEach(el => {
      const was = from.get(el.dataset.id), a = was.rect, b = to.get(el);
      const opening = b.width * b.height > a.width * a.height;
      // big = the open layout, small = the closed card; whichever is not on the page now is a copy
      const [L, S] = opening ? [b, a] : [a, b];
      const big = opening ? el : ghost(was.copy, a, 1);
      const small = opening ? ghost(was.copy, a, 2) : el;
      el.classList.add("is-sizing");
      // the changing card rides above the neighbours sliding past it, both ways (on open the Nike card
      // used to cross over the growing card's left half)
      el.style.zIndex = opening ? "1" : "2";
      const R = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
      const dx = S.left - L.left, dy = S.top - L.top;
      // frames run small -> big; close plays the same list backwards so the two mirror exactly
      const way = (f) => (opening ? f : f.slice().reverse().map(x => ({ ...x, offset: 1 - x.offset })));
      // nothing scales: the big card travels with the small card's corner and its clip opens right and down,
      // so the title is the same size and in the same place on every frame (send-back "the title size change
      // still throws me"; a uniform scale grew it from half size)
      run(big, way([
        // opacity 1 in the frames: on close the big card is a copy that rests at opacity 0
        { offset: 0, opacity: 1, transform: `translate(${dx}px, ${dy}px)`,
          clipPath: `inset(0 ${Math.max(0, L.width - S.width)}px ${Math.max(0, L.height - S.height)}px 0 round ${R}px)` },
        { offset: 1, opacity: 1, transform: "none", clipPath: `inset(0 0 0 0 round ${R}px)` }]));
      // the two heads print the title and the day count on the same pixels, so they cross-fade unseen; the parts
      // that differ in width (date bar, steps) blur as they swap, and the details blur in under the opening clip.
      // The new insides are solid by 0.22 while the old card leaves by 0.3, so the translucent glass never reads faint.
      const blurIn = [{ offset: 0, filter: "blur(6px)" }, { offset: 0.3, filter: "none" }, { offset: 1, filter: "none" }];
      [...big.children].filter(c => !c.classList.contains("ord-ghost")).forEach(c => {
        const head = c.classList.contains("ord-card-main");
        run(c, way([{ offset: 0, opacity: 0, ...(head ? {} : { filter: "blur(8px)" }) }, { offset: 0.22, opacity: 1 },
          { offset: 0.3, ...(head ? {} : { filter: "none" }) }, { offset: 1, opacity: 1, ...(head ? {} : { filter: "none" }) }]));
        if (head) c.querySelectorAll(".hub-ot-tl, .ord-steps").forEach(p => { run(p, way(blurIn)); });
      });
      run(small, way([
        { offset: 0, transform: "none", opacity: 1 },
        { offset: 0.3, opacity: 0 },
        { offset: 1, transform: `translate(${-dx}px, ${-dy}px)`, opacity: 0 }]));
      small.querySelectorAll(".hub-ot-tl, .ord-steps").forEach(p => { run(p, way([{ offset: 0, filter: "none" },
        { offset: 0.3, filter: "blur(6px)" }, { offset: 1, filter: "blur(6px)" }])); });
    });
    // neighbours slide to their new places on the same curve, under the growing card
    cardsNow.filter(el => !sized.includes(el)).forEach(el => {
      const a = from.get(el.dataset.id)?.rect, b = to.get(el);
      if (!a || (Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1)) return;
      run(el, [{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)` }, { transform: "none" }]);
    });
    live.current = anims;
    const done = () => {
      ghosts.forEach(g => { g.remove(); });
      if (live.current !== anims) return;  // a newer click owns the classes now
      host.classList.remove("is-morphing");
      sized.forEach(el => { el.classList.remove("is-sizing"); el.style.zIndex = el.style.transformOrigin = ""; });
    };
    Promise.allSettled(anims.map(a => a.finished)).then(done);
  }, [openId]);

  return (
    <main className="pe-arena">
      <div className="pe-focus-head">
        <div className="pe-focus-top"><h2 className="pe-focus-title">Orders</h2></div>
        <div className="pe-facts">
          {inTransit ? <div className="pfact"><span className="pfact-n">{inTransit}</span><span className="pfact-l">in transit</span></div> : null}
          {closing ? <div className="pfact"><span className="pfact-n">{closing}</span><span className="pfact-l">returns closing ≤7d</span></div> : null}
        </div>
      </div>
      <div className="pe-split hub-t3p-split" data-split="orders">
        {/* data-sb-out: the liquid scroll bar sits in the gap past the cards, not over their right column (mark 095430 #1) */}
        <div className="pe-focus-body hub-t3p-list-col hub-t3p-list" data-sb-out="">
          {err ? <div className="empty-hint">Couldn't load your orders. <button type="button" className="hub-btn" onClick={readOrders}>Retry</button></div> : null}
          {!err && !shown.length ? (
            <div className="research-null">
              <div className="research-null-what">{orders.length ? "Nothing in this filter" : "No orders yet"}</div>
              <div className="research-null-how">New order or scan email</div>
            </div>
          ) : null}
          {cards.length ? (
            <>
              <p className="ord-cap">On the way <b className="hub-num">{cards.length}</b></p>
              <div className="ord-lanes" ref={lanesRef} data-own-motion="">
                {cards.map(m => <OpenCard key={keyOf(m.id)} m={m} today={today} isOpen={same(openId, m.id)}
                  onToggle={toggle(m.id)} openProps={openProps} />)}
              </div>
            </>
          ) : null}
          {finished.length ? (
            <>
              <p className="ord-cap">Finished <b className="hub-num">{finished.length}</b></p>
              <div className="hub-rank ord-table">
                <div className="hub-rank-head">
                  <span /><span>Item</span><span>Seller</span><span>Arrived</span><span>Return window</span>
                  <span className="hub-num">Paid</span><span>Charge</span>
                </div>
                {finished.map(m => <FinishedRow key={keyOf(m.id)} m={m} isOpen={same(openId, m.id)} onToggle={toggle(m.id)} openProps={openProps} />)}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </main>
  );
}

Object.assign(U, { ORDER_STATUSES, returnLine, OrdersRail, OrdersTab, OrdersStore, readOrders, patchOrder, addOrder });
})();
