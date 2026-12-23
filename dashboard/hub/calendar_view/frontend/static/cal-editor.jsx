/* cal-editor.jsx: the opened event as a form, quick create popup, new event editor. Shares names through window.CalUI only.
   Reads the repeat dialog and presets from cal-repeat.jsx at call time. Everything is New York wall clock. */
window.CalUI = window.CalUI || {};

(() => {
const { useState, useEffect, useLayoutEffect, useRef } = React;
const U = window.CalUI;
const TZ = window.CAL_TZ || "America/New_York";
const { pad, get } = U;
const hm = (iso) => { const p = U.ny.parts(iso); return `${pad(p.hour)}:${pad(p.minute)}`; };
const mins = (d, t) => Date.parse(`${d}T${t}:00Z`) / 60000;   // wall clock on one axis; never read as a real instant

/* the calendar state lives in calendar.jsx's hook; keep its latest value so popups can save and read meta */
const hub = { cal: null };
const useCal = U.useCalendar;
// ponytail: wrapping the hook is the only way to reach cal from here without editing calendar.jsx
U.useCalendar = () => {
  const c = useCal();
  hub.cal = c;
  useEffect(() => { U.layers.set("main", U.layers.st.main); }, [c.meta]);   // a window opened before the calendars arrived draws them now
  return c;
};
const cals = () => (hub.cal?.meta?.calendars) || [];
const primaryId = () => cals().find((c) => c.primary)?.id || "primary";
const labelsOf = (id) => (hub.cal?.meta?.labels)?.[id] || [];
const calOf = (id) => cals().find((c) => c.id === id) || {};
const hexOf = (cal, label) => labelsOf(cal).find((l) => l.id === label)?.hex || calOf(cal).color;
let pt = { x: 200, y: 200 }, listOpen = false;     // listOpen: this press found a menu or the place list open, and closes it (read here, before liquid-select.js does)
window.addEventListener("pointerdown", (e) => {
  pt = { x: e.clientX, y: e.clientY };
  listOpen = !!document.querySelector('.cal-evf :is(select, [role="combobox"])[aria-expanded="true"]');
}, true);
const place = (w, h) => ({ left: Math.max(8, Math.min(pt.x + 12, window.innerWidth - w - 8)), top: Math.max(8, Math.min(pt.y - 24, window.innerHeight - h - 8)) });

/* ── the form: one shape for the quick popup and the editor ── */
const cid = () => Array.from(crypto.getRandomValues(new Uint8Array(26)), (b) => "0123456789abcdefghijklmnopqrstuv"[b & 31]).join("");
const slots = (f) => (f.allDay
  ? { start: { date: f.sd }, end: { date: U.ny.addDays(f.ed, 1) } }
  : { start: { dateTime: `${f.sd}T${f.st}:00`, timeZone: TZ }, end: { dateTime: `${f.ed}T${f.et}:00`, timeZone: TZ } });
const wallOf = (f) => (f.allDay ? [f.sd, U.ny.addDays(f.ed, 1)] : [`${f.sd}T${f.st}:00`, `${f.ed}T${f.et}:00`]);
const reminders = (n) => (n === "default" ? { useDefault: true } : { useDefault: false, overrides: [] });
const blank = (slot) => {
  const a = U.ny.parts(slot.start), b = U.ny.parts(slot.end), end = b.min <= a.min && b.date === a.date ? U.ny.addDays(a.date, 1) : b.date;
  return { title: "", allDay: false, sd: a.date, st: hm(slot.start), ed: end, et: hm(slot.end), cal: !slot.calendar_id || slot.calendar_id === "primary" ? primaryId() : slot.calendar_id,
    desc: "", loc: "", repeat: "none", notif: "none", label: "" };
};
const whole = (x) => /^(\d{4}-|\d\d:)/.test(x || "");             // a date or time box with a full value in it
function useForm(init) {
  const [f, set] = useState(init);
  // an end box moves by as much as its start box has since either was last set; one he emptied stays empty
  const up = (k, v) => set((o) => {
    const n = { ...o, [k]: v, was: { ...o.was } }, D = "2000-01-01";
    for (const s of ["sd", "st"]) if (whole(o[s])) n.was[s] = o[s];  // the last whole start, so an emptied box does not lose it
    if (k === "ed") n.was.sd = n.sd;                                 // an end he sets while the start is empty stays
    if (k === "et") n.was.st = n.st;
    const end = k === "sd" ? "ed" : k === "st" ? "et" : "";
    if (!end || !whole(v) || !whole(n.was[k]) || !whole(n[end])) return n;
    const day = whole(n.ed) ? n.ed : D, at = (x) => (k === "sd" ? mins(x, "00:00") : mins(D, x));
    const e = new Date((mins(day, k === "sd" ? "00:00" : n.et) + at(v) - at(n.was[k])) * 60000).toISOString();
    if (whole(n.ed)) n.ed = e.slice(0, 10);                          // a time that passes midnight takes the date along
    if (k === "st") n.et = e.slice(11, 16);
    return n;
  });
  return [f, up, set];
}

function create(f) {
  const id = cid(), fields = { summary: f.title.trim(), ...slots(f), reminders: reminders(f.notif) };
  if (f.desc) fields.description = f.desc;
  if (f.loc) fields.location = f.loc;
  if (f.repeat !== "none") fields.recurrence = U.rep.build(f.repeat, f.sd, []);
  const body = { calendar_id: f.cal, client_id: id, fields };
  if (f.label) body.label_id = f.label;
  const [s, e] = wallOf(f);
  const row = { id, calendar_id: f.cal, summary: f.title.trim(), raw_summary: f.title.trim(), ny_start: s, ny_end: e, all_day: f.allDay,
    color: hexOf(f.cal, f.label), location: f.loc, description: f.desc,
    recurring_event_id: "", can_edit: true, can_time: true, can_color: true, can_calendar: true };
  U.save(hub.cal, { row, label: "Add", fresh: true, method: "POST", url: "/calendar/api/events", body, change: (l) => l.concat([row]) });
}

const hostOf = (u) => { try { return /google\.com\/calendar/.test(u) ? "Open in Google Calendar" : new URL(u).hostname; } catch { return u; } };
const closeKeys = (e) => { if (e.key === "Escape") U.closePopup(); e.stopPropagation(); };

/* ── shared field parts ── */
// biome-ignore lint/a11y/noLabelWithoutControl: the control is passed in as children, inside the label
const Field = ({ label, wide, children }) => <label className={`cal-field${wide ? " wide" : ""}`}><span className="cal-fl">{label}</span>{children}</label>;
const Calendars = ({ f, up, id, cls = "hub-input" }) => (
  <select className={cls} id={id} name="cal" value={f.cal} onChange={(e) => up("cal", e.target.value)} aria-label="Calendar">
    {cals().filter((c) => c.access_role === "owner" || c.access_role === "writer" || c.id === f.cal).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
  </select>
);
function When({ f, up, cls = "hub-input" }) {
  const inp = (k, type, extra) => <input className={cls} name={k} type={type} value={f[k]} onChange={(e) => up(k, e.target.value)} aria-label={extra} />;
  return (
    <div className="cal-when">
      {inp("sd", "date", "Start date")}{!f.allDay && inp("st", "time", "Start time")}
      {inp("ed", "date", "End date")}{!f.allDay && inp("et", "time", "End time")}
    </div>
  );
}
const AllDay = ({ f, up }) => <label className="cal-check"><input type="checkbox" name="all" checked={f.allDay} onChange={(e) => up("allDay", e.target.checked)} /><span>All day</span></label>;
// children: the option for a rule or reminder these lists cannot make
const Repeat = ({ f, up, id, cls = "hub-input", children }) => (
  <select className={cls} id={id} name="repeat" value={f.repeat} onChange={(e) => up("repeat", e.target.value)}>
    {U.rep.options(f.sd || U.ny.today()).map(([k, t]) => <option key={k} value={k}>{t}</option>)}{children}
  </select>
);
const Reminder = ({ f, up, id, cls = "hub-input", children }) => (
  <select className={cls} id={id} name="notif" value={f.notif} onChange={(e) => up("notif", e.target.value)}>
    <option value="default">Default</option><option value="none">None</option>{children}
  </select>
);
const swName = (l) => l.category || l.google_name || l.hex;
function Swatches({ f, up }) {
  const light = U.useLight();
  const sw = (id, name, hex, cls) => <button key={id} type="button" className={`hub-btn cal-sw${cls}`} data-label={id} aria-pressed={f.label === id} aria-label={name} title={name}
    style={{ "--c": U.appleHex(hex, light) }} onClick={() => up("label", id)} />;
  return <div className="cal-sws">{sw("", "Calendar default", calOf(f.cal).color, " cal-sw-default")}{labelsOf(f.cal).map((l) => sw(l.id, swName(l), l.hex, ""))}</div>;
}

/* Location: Google's place search, as in Google Calendar. A row is a pin, the place name with the typed part
   bold, and its area under it; a pick writes what Google writes ("Joe's Pizza, 7 Carmine St, ..."). One
   session token runs from first keystroke to pick, so Google bills it as one search. Typing freely still works. */
const tok = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
const bold = (s, ms) => {
  const out = [];
  let at = 0;
  (ms || []).forEach(([a, b], i) => { if (a > at) out.push(s.slice(at, a)); out.push(<b key={i}>{s.slice(a, b)}</b>); at = b; });
  return [...out, s.slice(at)];
};
const PIN = <svg className="cal-pl-pin" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z" /></svg>;
function Where({ f, up, id, cls = "hub-input", placeholder = "Add location" }) {
  const sess = useRef(tok()), enc = encodeURIComponent;
  const source = (q) => fetch(`/calendar/api/places?q=${enc(q)}&session=${sess.current}`).then((r) => r.json()).then((o) => o.results || []);
  const resolve = (it) => fetch(`/calendar/api/places/${enc(it.id)}?session=${sess.current}`).then((r) => r.json())
    .then((o) => o.label || it.text, () => it.text).finally(() => { sess.current = tok(); });
  const row = (it) => <>{PIN}<span className="cal-pl-txt"><span className="cal-pl-main">{bold(it.main, it.match)}</span><span className="cal-pl-sub">{it.sub}</span></span></>;
  return <HubUI.AddrCombo id={id} name="loc" className={cls} placeholder={placeholder} value={f.loc} onChange={(v) => up("loc", v)}
    source={source} resolve={resolve} render={row} wait={150} min={1} listClass="cal-places" />;
}

/* ── quick create ── */
function Quick({ slot }) {
  const [f, up] = useForm(() => blank(slot));
  const go = () => { U.dismiss("main"); create(f); };
  return (
    <div className="cal-scrim" data-layer="main" onKeyDown={closeKeys}>
      <div className="cal-pop cal-quick cal-anim" role="dialog" aria-label="Create event" style={place(380, 280)}>
        <div className="cal-pop-head">
          <input className="hub-input cal-title" name="title" placeholder="Add title" aria-label="Title" autoFocus value={f.title}
            onChange={(e) => up("title", e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") go(); }} />
          <button type="button" className="hub-btn cal-ico" aria-label="Close" onClick={() => U.dismiss("main")}>&times;</button>
        </div>
        <When f={f} up={up} />
        <Field label="Calendar"><Calendars f={f} up={up} /></Field>
        <div className="hub-modal-actions">
          <button type="button" className="hub-btn cal-opts" onClick={() => U.openEditor(f)}>More options</button>
          <button type="button" className="hub-btn hub-btn--accent cal-save" onClick={go}>Create</button>
        </div>
      </div>
    </div>
  );
}

/* ── the opened event ── */
const until = (m) => (!m ? "When it starts" : m % 1440 === 0 ? `${m / 1440} ${m === 1440 ? "day" : "days"} before` : m % 60 === 0 ? `${m / 60} hr before` : `${m} min before`);
/* Google keeps notes as HTML; he reads and types plain text. Breaks and block ends are line breaks, and a link whose
   text is not its address keeps both. A "<" that starts no whole HTML tag ("<name@host>", "<https://...>", "x<y") and a
   "&" that starts no whole entity are text he or a sender typed, so the browser's reader never sees them as code. The
   browser says which names are tags; the ones in HIDES would take their text with them, so they show as typed. */
// ponytail: a whole tag he types as text, like <b>, is still read as a tag; escape what is sent if he ever needs that
const TYPED = /<(?=(\/?(html-blob|[a-z][a-z0-9]*)(?:\s(?:"[^"]*"|'[^']*'|[^<>"'])*)?\/?>|!--[^]*?-->)?)|&(?!(?:[a-z][a-z0-9]*|#\d+|#x[\da-f]+);)/gi;
const HIDES = /^(script|style|template|title|noscript)$/i;
const isTag = (name) => !HIDES.test(name) && !(document.createElement(name) instanceof HTMLUnknownElement);
const typed = (c, tag, name) => (c === "&" ? "&amp;" : tag && (!name || isTag(name)) ? c : "&lt;");
const BLOCK = /^(P|DIV|UL|OL|LI|H[1-6]|BLOCKQUOTE|PRE|TABLE|TR)$/;
const bare = (u) => u.trim().replace(/^(https?:\/\/|mailto:)/i, "").replace(/\/$/, "");
function plain(html) {
  let out = "";
  const nl = () => { if (out && !out.endsWith("\n")) out += "\n"; };
  const walk = (n) => {
    if (n.nodeType === 3) out += n.data;
    if (n.nodeType !== 1) return;
    const at = out.length, block = BLOCK.test(n.nodeName), href = n.nodeName === "A" && n.getAttribute("href");
    if (n.nodeName === "BR") out += "\n";
    if (block) nl();
    n.childNodes.forEach(walk);
    if (block) nl();
    const text = out.slice(at);
    if (href && bare(text) !== bare(href)) out = text.trim() ? `${out} (${href})` : out + href;
  };
  new DOMParser().parseFromString((html || "").replace(TYPED, typed), "text/html").body.childNodes.forEach(walk);
  return out.trim();
}
function fromRaw(r, m, cal) {
  const s = r.start || {}, e = r.end || {}, all = !!s.date, rm = r.reminders || {}, own = rm.overrides || [];
  return { title: r.summary || "", allDay: all, cal,
    sd: all ? s.date : U.ny.parts(s.dateTime).date, st: all ? "09:00" : hm(s.dateTime),
    ed: all ? U.ny.addDays(e.date, -1) : U.ny.parts(e.dateTime).date, et: all ? "10:00" : hm(e.dateTime),      // R8: all-day end shown inclusive
    desc: plain(r.description), loc: r.location || "", label: r.eventLabelId || "",
    repeat: U.rep.keyOf((m || r).recurrence, all ? s.date : U.ny.parts(s.dateTime).date),
    notif: rm.useDefault ? "default" : own.length ? "custom" : "none", bell: own.map((o) => until(o.minutes) + (o.method === "email" ? " by email" : "")).join(", ") };
}
/* what the calendar row already says, until the raw event is here */
function fromRow(r) {
  const slot = (v) => (r.all_day ? { date: v } : { dateTime: v });
  return { ...fromRaw({ summary: r.raw_summary ?? r.summary, start: slot(r.ny_start), end: slot(r.ny_end), location: r.location, description: r.description }, null, r.calendar_id),
    label: (r.color !== calOf(r.calendar_id).color && labelsOf(r.calendar_id).find((l) => l.hex === r.color)?.id) || "", repeat: "", notif: "" };
}

/* The one save. was: the opened event, { row, init, master }; nothing for a new one. Answers true once the window is
   closing, a reason when it cannot save, "" when he cancelled the repeat question. */
async function save(f, was) {
  if ([f.sd, f.ed, ...(f.allDay ? [] : [f.st, f.et])].includes("")) return "Pick a date and time.";
  if (f.allDay ? f.ed < f.sd : `${f.ed}T${f.et}` < `${f.sd}T${f.st}`) return "The end is before the start.";
  if (!was) { U.dismiss("main"); create(f); return true; }
  const { row, init: i, master } = was, ch = (k) => f[k] !== i[k], rec = !!row.recurring_event_id;
  const sCh = ch("sd") || ch("st") || ch("allDay"), eCh = ch("ed") || ch("et") || ch("allDay"), moved = ch("cal"), sl = slots(f);
  const fields = {};
  if (ch("title")) fields.summary = f.title;
  if (ch("desc")) fields.description = f.desc;
  if (ch("loc")) fields.location = f.loc;
  if (sCh) fields.start = sl.start;
  if (eCh) fields.end = sl.end;
  if (ch("repeat") && f.repeat !== "custom") fields.recurrence = U.rep.build(f.repeat, f.sd, master?.recurrence);
  if (ch("notif") && f.notif !== "custom") fields.reminders = reminders(f.notif);
  const label = ch("label") ? f.label : undefined;          // R10: an untouched reminder or colour is never sent
  if (!Object.keys(fields).length && label === undefined && !moved) { U.dismiss("main"); return true; }
  let scope = "this";
  if (rec) { scope = await U.askScope("edit"); if (!scope) return ""; }
  if (moved && rec && scope !== "all") return "The calendar can change only for all events.";   // R5
  if (fields.recurrence && rec && scope === "this") return "The repeat rule can change only for this and following events, or all events.";
  if (moved && (label !== undefined || (rec && (sCh || eCh)))) return `Change the calendar and the ${label !== undefined ? "colour" : "time"} in separate saves.`;
  const base = { calendar_id: row.calendar_id, scope, fields };
  if (label !== undefined) base.label_id = label;
  if (rec && scope !== "this") {
    base.master_id = row.recurring_event_id;
    const dl = (a, b) => [Math.floor(b / 1440) - Math.floor(a / 1440), f.allDay ? 0 : (b % 1440) - (a % 1440)];   // F7: start and end shift apart
    [base.delta_days, base.delta_minutes] = dl(mins(i.sd, i.st), mins(f.sd, f.st));
    [base.end_delta_days, base.end_delta_minutes] = dl(mins(i.ed, i.et), mins(f.ed, f.et));
  }
  const [ns, ne] = wallOf(f), [os, oe] = wallOf(i), enc = encodeURIComponent, hit = U.hits(row, scope), calWas = calOf(row.calendar_id).color;
  // the same shift of days and the new time for each event it changes
  const shift = (v, a, b) => U.ny.addDays(v.slice(0, 10), U.dayNum(b.slice(0, 10)) - U.dayNum(a.slice(0, 10))) + b.slice(10);
  const op = moved
    ? { method: "POST", url: `/calendar/api/events/${enc(rec ? row.recurring_event_id : row.id)}/move`, body: { src: row.calendar_id, dest: f.cal, fields } }
    : { method: "PATCH", url: `/calendar/api/events/${enc(row.id)}`, body: base };
  const to = { calendar_id: f.cal, ...(ch("title") && { summary: f.title, raw_summary: f.title }), ...(ch("desc") && { description: f.desc }), ...(ch("loc") && { location: f.loc }), ...(ch("allDay") && { all_day: f.allDay }) };
  const color = (x) => (label !== undefined ? hexOf(f.cal, label) : moved && x.color === calWas ? calOf(f.cal).color : x.color);
  const id = hubSave.newId().slice(4), shut = U.dismiss("main");
  const sent = U.save(hub.cal, { ...op, id, row, label: "Edit", change: (l) => l.map((x) => (!hit(x) ? x
    : { ...x, ...to, color: color(x), ny_start: sCh ? shift(x.ny_start, os, ns) : x.ny_start, ny_end: eCh ? shift(x.ny_end, oe, ne) : x.ny_end })) });
  // refused: the form comes back with his text, in place of the "Not saved" card, unless he has opened something else
  Promise.all([sent, shut]).then(([r]) => {
    const { main, scope: asking } = U.layers.st;
    if (r.ok || r.unclear || !r.why || main || asking) return;
    hubSave.act("drop", [id]);
    open({ kind: "card", row, back: { was, f, why: `Not saved. ${r.why}` } });
  });
  return true;
}

async function remove(row) {
  const scope = row.recurring_event_id ? await U.askScope("delete") : "this";
  if (!scope) return "";
  U.dismiss("main");
  const q = new URLSearchParams({ calendar_id: row.calendar_id, scope }), hit = U.hits(row, scope);
  if (row.recurring_event_id) q.set("master_id", row.recurring_event_id);
  U.save(hub.cal, { row, label: "Delete", method: "DELETE", url: `/calendar/api/events/${encodeURIComponent(row.id)}?${q}`, change: (l) => l.filter((x) => !hit(x)) });
  return true;
}

/* a text box as tall as its text, measured again whenever its width changes */
function Grow({ value, ...p }) {
  const ref = useRef();
  const fit = () => {
    const t = ref.current, pane = t.closest(".cal-evf-body"), y = pane?.scrollTop;
    t.style.height = "auto"; t.style.height = `${t.scrollHeight}px`;
    if (pane) pane.scrollTop = y;
  };
  useLayoutEffect(fit, [value]);
  useEffect(() => {
    let w = 0;
    const ro = new ResizeObserver(() => { const n = ref.current?.clientWidth; if (n && n !== w) { w = n; fit(); } });
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return <textarea ref={ref} rows={1} value={value} {...p} />;
}
const Line = ({ label, id, lock, children }) => (
  <fieldset className="cal-evf-line" disabled={lock} aria-label={id ? undefined : label}>
    {id ? <label className="cal-evf-l" htmlFor={id}>{label}</label> : <span className="cal-evf-l">{label}</span>}
    <div className="cal-evf-v">{children}</div>
  </fieldset>
);
/* the address, and in full under its box when it is wider than the box */
function Place({ f, up, id }) {
  const ref = useRef(), [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const i = ref.current.querySelector("input"), fit = () => setLong(i.scrollWidth > i.clientWidth), ro = new ResizeObserver(fit);
    ro.observe(i); fit();
    return () => ro.disconnect();
  }, [f.loc]);
  return (
    <>
      <div className="cal-evf-loc" ref={ref}>
        <Where f={f} up={up} id={id} cls="cal-evf-in" placeholder="Add a place" />
        {f.loc.trim() && !/^https?:/.test(f.loc) && <a className="hub-link-chip" target="_blank" rel="noopener noreferrer"
          href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(f.loc)}`}>Directions</a>}
      </div>
      {long && <p className="cal-evf-full">{f.loc}</p>}
    </>
  );
}

/* a raw start as the charges keep it: New York time, whatever zone the calendar shows while he is away */
const nyStart = (s) => s.date || new Date(s.dateTime).toLocaleString("sv-SE", { timeZone: "America/New_York" }).replace(" ", "T");
/* the charges tied to this event. current: its start at Google once the calendar row says what Google says, so they may correct their saved copy */
const usd = (c) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
function Spending({ row, current, leave }) {
  const [d, setD] = useState(null), [on, setOn] = useState(false), id = React.useId();
  const list = d?.charges || [], many = list.length > 1;
  useEffect(() => { get(`/finances/api/book/event-charges?${new URLSearchParams({ event_id: row.id })}`).then(setD, () => {}); }, []);
  useEffect(() => {
    if (!current || !list.length) return;
    const now = { title: row.summary || "", start: current, color: row.color || "", calendar_id: row.calendar_id };
    if (list.some((c) => c.gone || Object.keys(now).some((k) => (c[k] || "") !== now[k]))) U.eventSeen(row.calendar_id, row.id, now);
  }, [current, d]);
  if (!list.length) return null;
  const shop = (c) => c.payee || c.memo || "Charge", count = `${list.length} ${many ? "charges" : "charge"}`, name = many ? count : shop(list[0]);
  const tot = (label, c) => <div className="cal-evf-tot"><span className="cal-evf-shop">{label}</span><strong className="cal-evf-amt">{usd(c)}</strong></div>;
  return (
    <Line label="Spending">
      <button type="button" className="hub-btn cal-evf-sum" aria-expanded={on} aria-controls={id} aria-label={`Spending, ${name}, ${usd(d.total_cents)}`} onClick={() => setOn(!on)}>
        <span className="cal-evf-shop">{on ? count : name}</span>{!on && <span className="cal-evf-amt">{usd(d.total_cents)}</span>}<span className="cal-evf-chev" aria-hidden="true" />
      </button>
      <div id={id} hidden={!on}>
        {list.map((c) => (
          <a key={c.uid} className="cal-evf-charge" href={`/finances/?txn=${encodeURIComponent(c.uid)}#transactions`} onClick={leave}>
            <span className="cal-evf-shop">{shop(c)}{c.memo && c.memo !== shop(c) && <small>{c.memo}</small>}</span><span className="cal-evf-amt">{usd(c.amount_cents)}</span>
          </a>
        ))}
        {(many || d.mine_cents !== d.total_cents) && <div className="cal-evf-tots">{many && tot("Total", d.total_cents)}{d.mine_cents !== d.total_cents && tot("Your part", d.mine_cents)}</div>}
      </div>
    </Line>
  );
}

function EventForm({ row, back }) {
  const light = U.useLight(), box = useRef(), picking = useRef(false), busy = useRef(false), uid = React.useId();
  const [was, setWas] = useState(() => back?.was || { row, init: fromRow(row) });
  const [f, up, setF] = useForm(back?.f || was.init);
  const [err, setErr] = useState(back?.why || ""), [failed, setFailed] = useState(false);
  const i = was.init, lock = !row.can_edit, wait = !was.ready, labels = labelsOf(f.cal), id = (k) => `${uid}${k}`;
  useEffect(() => {
    box.current.focus({ preventScroll: true });
    return () => document.querySelector(`.cal-view [data-ev="${CSS.escape(row.id)}"]`)?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (was.ready) return;
    const q = (x) => `/calendar/api/events/${encodeURIComponent(x)}?calendar_id=${encodeURIComponent(row.calendar_id)}`;
    U.rawAhead(row).then((r) => (r ? [r, null] : Promise.all([get(q(row.id)), row.recurring_event_id ? get(q(row.recurring_event_id)) : null]))).then(([r, m]) => {   // R7: the raw event, never the display row
      const x = fromRaw(r, m, row.calendar_id), kept = (o, ks) => (ks.some((k) => o[k] !== i[k]) ? Object.fromEntries(ks.map((k) => [k, o[k]])) : {});
      setF((o) => ({ ...x, was: o.was, ...kept(o, ["title"]), ...kept(o, ["loc"]), ...kept(o, ["cal"]), ...kept(o, ["allDay", "sd", "st", "ed", "et"]) }));   // what he typed meanwhile stays
      setWas({ row, init: x, master: m, ready: true, current: ["title", "allDay", "sd", "st"].every((k) => x[k] === i[k]) && nyStart(r.start) });
    }).catch(() => setFailed(true));
  }, []);
  const settle = async (act) => {
    if (busy.current) return false;
    busy.current = true;
    const r = await act();
    if (r === true) return true;
    busy.current = false;
    setErr(r || "");
    if (!box.current?.contains(document.activeElement)) box.current?.focus({ preventScroll: true });
    return false;
  };
  const done = () => settle(() => (lock ? U.dismiss("main") : save(f, was)));
  const pickerOpen = () => { try { return !!box.current.querySelector("select:open, input:open"); } catch { return false; } };   // :open is not known to every browser
  const keys = (e) => {
    if (e.key === "Tab") {
      const all = [...box.current.querySelectorAll("a[href], button, input, select, textarea")].filter((x) => !x.matches(":disabled")), at = all.indexOf(document.activeElement);
      const to = e.shiftKey ? at <= 0 && all.at(-1) : at === all.length - 1 && all[0];
      if (to) { e.preventDefault(); to.focus(); }
    }
    closeKeys(e);
  };
  // a charge opens on Finances: what he typed here is saved first, and a refused save, which opens the form again, keeps him here
  const leave = (e) => {
    const to = e.currentTarget.href;
    if (lock || Object.keys(i).every((k) => f[k] === i[k])) return;
    e.preventDefault();
    done().then((ok) => ok && Promise.all([U.dismiss("main"), U.rawAhead(row)]).then(() => setTimeout(() => { if (!U.layers.st.main) location.assign(to); })));
  };
  const same = f.label === i.label && f.cal === row.calendar_id, on = labels.find((l) => l.id === f.label);
  const blankOpt = wait && <option value="">{failed ? "Not loaded" : "Loading"}</option>;
  return (
    <div className="cal-scrim cal-evf-scrim" data-layer="main" onPointerMove={(e) => { if (e.target === e.currentTarget) picking.current = pickerOpen(); }}
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (!picking.current && !listOpen) done();         // else this press only closed the browser's date picker or a list
        picking.current = false;
      }}>
      <div className="cal-evf cal-anim" role="dialog" aria-modal="true" aria-label="Event" tabIndex={-1} ref={box} onKeyDown={keys}
        style={{ "--c": U.appleHex(same ? row.color : hexOf(f.cal, f.label), light) }}>
        <div className="cal-evf-head">
          <span className="cal-evf-dot" aria-hidden="true" />
          <Grow className="cal-evf-in cal-evf-title" name="title" aria-label="Title" placeholder="Add title" value={f.title} disabled={lock}
            onChange={(e) => up("title", e.target.value.replace(/\n/g, " "))} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); done(); } }} />
          <button type="button" className="hub-btn cal-ico" aria-label="Close" onClick={done}>&times;</button>
        </div>
        <div className="cal-evf-body">
          <Line label="When" lock={lock || !row.can_time}><When f={f} up={up} cls="cal-evf-in" /><AllDay f={f} up={up} /></Line>
          <Line label="Where" id={id("loc")} lock={lock}><Place f={f} up={up} id={id("loc")} /></Line>
          {row.link && <Line label="Link"><a className="hub-link-chip" data-f="link" href={row.link} target="_blank" rel="noopener noreferrer">{hostOf(row.link)}</a></Line>}
          <Line label="Calendar" id={id("cal")} lock={lock || !row.can_calendar}><Calendars f={f} up={up} id={id("cal")} cls="cal-evf-in" /></Line>
          <Line label="Repeat" id={id("rep")} lock={lock || wait}>
            <Repeat f={f} up={up} id={id("rep")} cls="cal-evf-in">{blankOpt}{i.repeat === "custom" && <option value="custom">Custom (kept)</option>}</Repeat>
          </Line>
          <Line label="Reminder" id={id("bell")} lock={lock || wait}>
            <Reminder f={f} up={up} id={id("bell")} cls="cal-evf-in">{blankOpt}{i.notif === "custom" && <option value="custom">{i.bell}</option>}</Reminder>
          </Line>
          {labels.length > 0 && <Line label="Colour" lock={lock || wait || !row.can_color}><p className="cal-evf-t">{on ? swName(on) : "Calendar default"}</p><Swatches f={f} up={up} /></Line>}
          <Spending row={row} current={was.current} leave={leave} />
          <Line label="Notes" id={id("desc")} lock={lock || wait}>
            <Grow className="cal-evf-in cal-evf-area" id={id("desc")} name="desc" placeholder="Add notes" value={f.desc} onChange={(e) => up("desc", e.target.value)} />
          </Line>
        </div>
        {(err || failed) && <p className="cal-ed-err cal-evf-err" role="alert">{err || "Repeat, reminder, colour and notes could not be loaded."}</p>}
        <div className="cal-evf-foot">
          {!lock && <button type="button" className="hub-btn hub-btn--danger cal-del" onClick={() => settle(() => remove(row))}>Delete</button>}
          <button type="button" className="hub-btn hub-btn--accent cal-done" onClick={done}>Done</button>
        </div>
      </div>
    </div>
  );
}

/* ── a new event with every field ── */
function Editor({ draft }) {
  const [f, up] = useForm(draft), [err, setErr] = useState("");
  const labels = labelsOf(f.cal), on = labels.find((l) => l.id === f.label);
  const go = () => save(f).then((r) => { if (r !== true) setErr(r); });
  return (
    <div className="hub-modal-scrim" data-layer="main" onPointerDown={(e) => { if (e.target === e.currentTarget) U.dismiss("main"); }} onKeyDown={closeKeys}>
      <div className="hub-modal hub-modal--wide cal-ed cal-anim" role="dialog" aria-modal="true" aria-label="New event">
        <h2 className="hub-modal-title">New event</h2>
        <div className="cal-ed-grid">
          <Field label="Title" wide><input className="hub-input" name="title" autoFocus value={f.title} onChange={(e) => up("title", e.target.value)} /></Field>
          <div className="cal-field wide"><span className="cal-fl">When</span><When f={f} up={up} /><AllDay f={f} up={up} /></div>
          <Field label="Calendar"><Calendars f={f} up={up} /></Field>
          <Field label="Repeat"><Repeat f={f} up={up} /></Field>
          <Field label="Notification"><Reminder f={f} up={up} /></Field>
          <Field label="Location"><Where f={f} up={up} /></Field>
          <Field label="Description" wide><textarea className="hub-input" name="desc" rows={3} value={f.desc} onChange={(e) => up("desc", e.target.value)} /></Field>
          {labels.length > 0 && <div className="cal-field wide" role="group" aria-label="Colour"><span className="cal-fl">Colour{on ? `: ${swName(on)}` : ""}</span><Swatches f={f} up={up} /></div>}
        </div>
        {err && <p className="cal-ed-err" role="alert">{err}</p>}
        <div className="hub-modal-actions">
          <button type="button" className="hub-btn cal-cancel" onClick={() => U.dismiss("main")}>Cancel</button>
          <button type="button" className="hub-btn hub-btn--accent cal-save" onClick={go}>Save</button>
        </div>
      </div>
    </div>
  );
}

/* ── the layer: one React root of its own, so calendar.jsx stays as it is ── */
function Layer() {
  const [, tick] = useState(0);
  useEffect(() => U.layers.sub(() => tick((n) => n + 1)), []);
  const { main, scope } = U.layers.st;
  return (
    <>
      {main && main.kind === "card" && <EventForm key={main.k} row={main.row} back={main.back} />}
      {main && main.kind === "quick" && <Quick key={main.k} slot={main.slot} />}
      {main && main.kind === "editor" && <Editor key={main.k} draft={main.draft} />}
      {scope && <U.ScopeDialog key={scope.k} kind={scope.kind} res={scope.res} />}
    </>
  );
}
const open = (m) => {
  if (window.hubCloseMirror) window.hubCloseMirror.abort(document.querySelector('[data-layer="main"]'));
  U.layers.set("main", { ...m, k: Date.now() });
};
Object.assign(U, {
  openCard: (row) => open({ kind: "card", row }),
  openQuick: (slot) => open({ kind: "quick", slot }),
  openEditor: (draft) => open({ kind: "editor", draft }),
  openCreate: () => { const d = U.ny.addDays(U.ny.today(), 1); U.openQuick({ start: `${d}T09:00:00`, end: `${d}T10:00:00`, calendar_id: "primary" }); },   // R14
  closePopup: () => { const st = U.layers.st; if (st.scope) { st.scope.res(null); U.dismiss("scope"); } else if (st.main) U.dismiss("main"); }
});
const host = document.createElement("div");
host.id = "cal-layer";
document.body.appendChild(host);
ReactDOM.createRoot(host).render(<Layer />);
})();
