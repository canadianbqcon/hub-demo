/* cal-editor.jsx: event card, quick create popup, full editor, toast. Shares names through window.CalUI only.
   Reads the repeat dialog and presets from cal-repeat.jsx at call time. Everything is New York wall clock. */
window.CalUI = window.CalUI || {};

(() => {
const { useState, useEffect, useRef } = React;
const U = window.CalUI;
const TZ = window.CAL_TZ || "America/New_York";
const { pad, key, get } = U;
const hm = (iso) => { const p = U.ny.parts(iso); return `${pad(p.hour)}:${pad(p.minute)}`; };
const mins = (d, t) => Date.parse(`${d}T${t}:00Z`) / 60000;   // wall clock on one axis; never read as a real instant
const D = U.fmtDay;
const LONG = { weekday: "long", month: "long", day: "numeric" }, SHORT = { weekday: "short", month: "short", day: "numeric" };
const t12 = (iso) => { const p = U.ny.parts(iso), h = p.hour % 12 || 12; return h + (p.minute ? `:${pad(p.minute)}` : "") + (p.hour < 12 ? "am" : "pm"); };

/* the calendar state lives in calendar.jsx's hook; keep its latest value so popups can save and read meta */
const hub = { cal: null };
const useCal = U.useCalendar;
// ponytail: wrapping the hook is the only way to reach cal from here without editing calendar.jsx
U.useCalendar = () => { const c = useCal(); hub.cal = c; return c; };
const cals = () => (hub.cal?.meta?.calendars) || [];
const primaryId = () => cals().find((c) => c.primary)?.id || "primary";
const calOf = (id) => cals().find((c) => c.id === id) || {};
let pt = { x: 200, y: 200 };
window.addEventListener("pointerdown", (e) => { pt = { x: e.clientX, y: e.clientY }; }, true);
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
function useForm(init) {
  const [f, set] = useState(init);
  const up = (k, v) => set((o) => {
    const n = { ...o, [k]: v };
    if ((k === "sd" || k === "st") && v) {          // the end follows the start, as in Google
      const e = new Date((mins(o.ed, o.et) + mins(n.sd, n.st) - mins(o.sd, o.st)) * 60000).toISOString();
      n.ed = e.slice(0, 10); n.et = e.slice(11, 16);
    }
    return n;
  });
  return [f, up, set];
}

async function create(f) {
  const id = cid(), fields = { summary: f.title.trim(), ...slots(f), reminders: reminders(f.notif) };
  if (f.desc) fields.description = f.desc;
  if (f.loc) fields.location = f.loc;
  if (f.repeat !== "none") fields.recurrence = U.rep.build(f.repeat, f.sd, []);
  const body = { calendar_id: f.cal, client_id: id, fields };
  if (f.label) body.label_id = f.label;
  const [s, e] = wallOf(f), c = calOf(f.cal);
  const row = { id, calendar_id: f.cal, summary: f.title.trim(), raw_summary: f.title.trim(), ny_start: s, ny_end: e, all_day: f.allDay, color: c.color, location: f.loc, description: f.desc,
    recurring_event_id: "", can_edit: true, can_time: true, can_color: true, can_calendar: true };
  return U.save(hub.cal, { method: "POST", url: "/calendar/api/events", body, optimistic: (l) => l.concat([row]) });
}

function when(r) {
  const a = r.ny_start, b = r.ny_end;
  if (a.length === 10) { const last = U.ny.addDays(b, -1); return last > a ? [`${D(a, SHORT)} - ${D(last, SHORT)}`] : [D(a, LONG), "All day"]; }
  const da = a.slice(0, 10), db = b.slice(0, 10);
  return da === db ? [D(da, LONG), `${t12(a)} - ${t12(b)}`] : [`${D(da, SHORT)}, ${t12(a)} - ${D(db, SHORT)}, ${t12(b)}`];
}
const hostOf = (u) => { try { return /google\.com\/calendar/.test(u) ? "Open in Google Calendar" : new URL(u).hostname; } catch { return u; } };
const closeKeys = (e) => { if (e.key === "Escape") U.closePopup(); e.stopPropagation(); };

/* ── the click card ── */
function Card({ row }) {
  const light = U.useLight(), box = useRef();
  useEffect(() => { if (box.current) box.current.focus(); }, []);
  const [d1, d2] = when(row), loc = row.location, c = calOf(row.calendar_id);
  async function del() {
    const rec = !!row.recurring_event_id;
    let scope = "this";
    if (rec) { scope = await U.askScope("delete"); if (!scope) return; }
    U.dismiss("main");
    const q = new URLSearchParams({ calendar_id: row.calendar_id, scope });
    if (rec) { q.set("master_id", row.recurring_event_id); }
    const hits = (x) => (scope === "this" || !rec ? key(x) === key(row)
      : x.calendar_id === row.calendar_id && x.recurring_event_id === row.recurring_event_id && (scope === "all" || x.ny_start >= row.ny_start));
    U.save(hub.cal, { method: "DELETE", url: `/calendar/api/events/${encodeURIComponent(row.id)}?${q}`, optimistic: (l) => l.filter((x) => !hits(x)) });
  }
  return (
    <div className="cal-scrim" data-layer="main" onPointerDown={(e) => { if (e.target === e.currentTarget) U.dismiss("main"); }}>
      <div className="cal-pop cal-peek cal-anim" role="dialog" aria-label="Event details" tabIndex={-1} ref={box} onKeyDown={closeKeys}
        style={{ ...place(340, 260), "--c": U.eventColor(row, light) }}>
        <div className="cal-pop-head">
          <span className="cal-dot" aria-hidden="true" />
          <h2 className="cal-pop-title" data-f="title">{row.summary || "(No title)"}</h2>
          <button type="button" className="hub-btn cal-ico" aria-label="Close" onClick={() => U.dismiss("main")}>&times;</button>
        </div>
        <p className="cal-pop-line" data-f="when">{d1}{d2 ? <span className="cal-quiet">{`, ${d2}`}</span> : null}</p>
        <p className="cal-pop-line" data-f="cal">{c.name || ""}</p>
        {loc && <p className="cal-pop-line" data-f="loc">{loc}</p>}
        {row.link && <a className="cal-pop-link" data-f="link" href={row.link} target="_blank" rel="noopener noreferrer">{hostOf(row.link)}</a>}
        {row.can_edit && (
          <div className="hub-modal-actions">
            <button type="button" className="hub-btn cal-del" onClick={del}>Delete</button>
            <button type="button" className="hub-btn hub-btn--accent cal-edit" onClick={() => U.openEditor(row)}>Edit</button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── shared field parts ── */
// biome-ignore lint/a11y/noLabelWithoutControl: the control is passed in as children, inside the label
const Field = ({ label, wide, children }) => <label className={`cal-field${wide ? " wide" : ""}`}><span className="cal-fl">{label}</span>{children}</label>;
const Calendars = ({ f, up, disabled }) => (
  <select className="hub-input" name="cal" value={f.cal} disabled={disabled} onChange={(e) => up("cal", e.target.value)} aria-label="Calendar">
    {cals().filter((c) => c.access_role === "owner" || c.access_role === "writer" || c.id === f.cal).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
  </select>
);
function When({ f, up }) {
  const inp = (k, type, extra) => <input className="hub-input" name={k} type={type} value={f[k]} onChange={(e) => up(k, e.target.value)} aria-label={extra} />;
  return (
    <div className="cal-when">
      {inp("sd", "date", "Start date")}{!f.allDay && inp("st", "time", "Start time")}
      {inp("ed", "date", "End date")}{!f.allDay && inp("et", "time", "End time")}
    </div>
  );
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
function Where({ f, up }) {
  const sess = useRef(tok()), enc = encodeURIComponent;
  const source = (q) => fetch(`/calendar/api/places?q=${enc(q)}&session=${sess.current}`).then((r) => r.json()).then((o) => o.results || []);
  const resolve = (it) => fetch(`/calendar/api/places/${enc(it.id)}?session=${sess.current}`).then((r) => r.json())
    .then((o) => o.label || it.text, () => it.text).finally(() => { sess.current = tok(); });
  const row = (it) => <>{PIN}<span className="cal-pl-txt"><span className="cal-pl-main">{bold(it.main, it.match)}</span><span className="cal-pl-sub">{it.sub}</span></span></>;
  return <HubUI.AddrCombo name="loc" className="hub-input" placeholder="Add location" value={f.loc} onChange={(v) => up("loc", v)}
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
          <button type="button" className="hub-btn cal-opts" onClick={() => U.openEditor({ draft: f })}>More options</button>
          <button type="button" className="hub-btn hub-btn--accent cal-save" onClick={go}>Create</button>
        </div>
      </div>
    </div>
  );
}

/* ── full editor ── */
function fromRaw(r, m) {
  const s = r.start || {}, e = r.end || {}, all = !!s.date, rm = r.reminders || {};
  return { title: r.summary || "", allDay: all,
    sd: all ? s.date : U.ny.parts(s.dateTime).date, st: all ? "09:00" : hm(s.dateTime),
    ed: all ? U.ny.addDays(e.date, -1) : U.ny.parts(e.dateTime).date, et: all ? "10:00" : hm(e.dateTime),      // R8: all-day end shown inclusive
    desc: r.description || "", loc: r.location || "", label: r.eventLabelId || "", cal: "",
    repeat: U.rep.keyOf((m || r).recurrence, all ? s.date : U.ny.parts(s.dateTime).date),
    notif: rm.useDefault ? "default" : (rm.overrides || []).length ? "custom" : "none" };
}

function Editor({ src }) {
  const row = src.row, light = U.useLight();
  const [f, up, setF] = useForm(src.draft || null);
  const init = useRef(src.draft || null), master = useRef(null);
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!row) return;
    const q = (id) => `/calendar/api/events/${encodeURIComponent(id)}?calendar_id=${encodeURIComponent(row.calendar_id)}`;
    Promise.all([get(q(row.id)), row.recurring_event_id ? get(q(row.recurring_event_id)) : null]).then(([r, m]) => {   // R7: the raw event, never the display row
      const x = { ...fromRaw(r, m), cal: row.calendar_id };
      init.current = x; master.current = m; setF(x);
    }).catch((e) => setErr(e.message));
  }, []);
  if (!f || !init.current) return <Shell err={err} />;
  const i = init.current, ch = (k) => f[k] !== i[k], rec = !!(row?.recurring_event_id);
  const labels = (hub.cal.meta?.labels)?.[f.cal] || [];
  const swName = (l) => l.category || l.google_name || l.hex;

  async function save() {
    if (f.allDay ? f.ed < f.sd : `${f.ed}T${f.et}` < `${f.sd}T${f.st}`) return setErr("The end is before the start.");
    if (!row) { U.dismiss("main"); create(f); return; }
    const sCh = ch("sd") || ch("st") || ch("allDay"), eCh = ch("ed") || ch("et") || ch("allDay"), moved = ch("cal"), sl = slots(f);
    const fields = {};
    if (ch("title")) fields.summary = f.title;
    if (ch("desc")) fields.description = f.desc;
    if (ch("loc")) fields.location = f.loc;
    if (sCh) fields.start = sl.start;
    if (eCh) fields.end = sl.end;
    if (ch("repeat") && f.repeat !== "custom") fields.recurrence = U.rep.build(f.repeat, f.sd, master.current?.recurrence);
    if (ch("notif") && f.notif !== "custom") fields.reminders = reminders(f.notif);
    const label = ch("label") ? f.label : undefined;          // R10: an untouched reminder or colour is never sent
    if (!Object.keys(fields).length && label === undefined && !moved) return U.dismiss("main");
    let scope = "this";
    if (rec) { scope = await U.askScope("edit"); if (!scope) return; }
    if (moved && rec && scope !== "all") return setErr("The calendar can change only for all events.");   // R5
    if (fields.recurrence && scope === "this") return setErr("The repeat rule can change only for this and following events, or all events.");
    if (moved && (label !== undefined || (rec && (sCh || eCh)))) return setErr(`Change the calendar and the ${label !== undefined ? "colour" : "time"} in separate saves.`);
    const base = { calendar_id: row.calendar_id, scope, fields };
    if (label !== undefined) base.label_id = label;
    if (rec && scope !== "this") {
      base.master_id = row.recurring_event_id;
      const dl = (a, b) => [Math.floor(b / 1440) - Math.floor(a / 1440), f.allDay ? 0 : (b % 1440) - (a % 1440)];   // F7: start and end shift apart
      [base.delta_days, base.delta_minutes] = dl(mins(i.sd, i.st), mins(f.sd, f.st));
      [base.end_delta_days, base.end_delta_minutes] = dl(mins(i.ed, i.et), mins(f.ed, f.et));
    }
    const [ns, ne] = wallOf(f), enc = encodeURIComponent;
    const op = moved
      ? { method: "POST", url: `/calendar/api/events/${enc(rec ? row.recurring_event_id : row.id)}/move`, body: { src: row.calendar_id, dest: f.cal, fields } }
      : { method: "PATCH", url: `/calendar/api/events/${enc(row.id)}`, body: base,
          optimistic: (l) => (scope !== "this" && rec ? l : l.map((x) => (key(x) !== key(row) ? x
            : { ...x, summary: ch("title") ? f.title : x.summary, ny_start: sCh ? ns : x.ny_start, ny_end: eCh ? ne : x.ny_end }))) };
    op.inline = true;
    setBusy(true);
    const out = await U.save(hub.cal, op);
    setBusy(false);
    if (out !== "failed") U.dismiss("main");
    else setErr(op.msg);
  }
  return (
    <Shell err={err} title={row ? "Edit event" : "New event"} onSave={save} busy={busy}>
      <Field label="Title" wide><input className="hub-input" name="title" autoFocus value={f.title} onChange={(e) => up("title", e.target.value)} /></Field>
      <div className="cal-field wide">
        <span className="cal-fl">When</span>
        <When f={f} up={up} />
        <label className="cal-check"><input type="checkbox" name="all" checked={f.allDay} onChange={(e) => up("allDay", e.target.checked)} /><span>All day</span></label>
      </div>
      <Field label="Calendar"><Calendars f={f} up={up} disabled={!!row && !row.can_calendar} /></Field>
      <Field label="Repeat">
        <select className="hub-input" name="repeat" value={f.repeat} onChange={(e) => up("repeat", e.target.value)}>
          {U.rep.options(f.sd).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          {i.repeat === "custom" && <option value="custom">Custom (kept)</option>}
        </select>
      </Field>
      <Field label="Notification">
        <select className="hub-input" name="notif" value={f.notif} onChange={(e) => up("notif", e.target.value)}>
          <option value="default">Default</option><option value="none">None</option>
          {i.notif === "custom" && <option value="custom">Custom (kept)</option>}
        </select>
      </Field>
      <Field label="Location"><Where f={f} up={up} /></Field>
      <Field label="Description" wide><textarea className="hub-input" name="desc" rows={3} value={f.desc} onChange={(e) => up("desc", e.target.value)} /></Field>
      {(!row || row.can_color) && labels.length > 0 && (
        <div className="cal-field wide" role="group" aria-label="Colour">
          <span className="cal-fl">Colour{f.label ? `: ${swName(labels.find((l) => l.id === f.label) || { hex: "" })}` : ""}</span>
          <div className="cal-sws">
            <button type="button" className="hub-btn cal-sw cal-sw-default" data-label="" aria-pressed={f.label === ""} aria-label="Calendar default" title="Calendar default"
              style={{ "--c": U.appleHex(calOf(f.cal).color, light) }} onClick={() => up("label", "")} />
            {labels.map((l) => (
              <button key={l.id} type="button" className="hub-btn cal-sw" data-label={l.id} aria-pressed={f.label === l.id} aria-label={swName(l)} title={swName(l)}
                style={{ "--c": U.appleHex(l.hex, light) }} onClick={() => up("label", l.id)} />
            ))}
          </div>
        </div>
      )}
    </Shell>
  );
}
function Shell({ title, err, onSave, busy, children }) {
  return (
    <div className="hub-modal-scrim" data-layer="main" onPointerDown={(e) => { if (e.target === e.currentTarget && !busy) U.dismiss("main"); }} onKeyDown={closeKeys}>
      <div className="hub-modal hub-modal--wide cal-ed cal-anim" role="dialog" aria-modal="true" aria-label="Edit event">
        <h2 className="hub-modal-title">{title || "Event"}</h2>
        {children ? <div className="cal-ed-grid">{children}</div> : !err && <p className="cal-quiet">Loading the event</p>}
        {err && <p className="cal-ed-err" role="alert">{err}</p>}
        <div className="hub-modal-actions">
          <button type="button" className="hub-btn cal-cancel" onClick={() => U.dismiss("main")}>Cancel</button>
          {children && <button type="button" className="hub-btn hub-btn--accent cal-save" disabled={busy} onClick={onSave}>{busy ? "Saving" : "Save"}</button>}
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
      {main && main.kind === "card" && <Card key={main.k} row={main.row} />}
      {main && main.kind === "quick" && <Quick key={main.k} slot={main.slot} />}
      {main && main.kind === "editor" && <Editor key={main.k} src={main.src} />}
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
  openEditor: (x) => open({ kind: "editor", src: x?.draft ? { draft: x.draft } : { row: x } }),
  openCreate: () => { const d = U.ny.addDays(U.ny.today(), 1); U.openQuick({ start: `${d}T09:00:00`, end: `${d}T10:00:00`, calendar_id: "primary" }); },   // R14
  closePopup: () => { const st = U.layers.st; if (st.scope) { st.scope.res(null); U.dismiss("scope"); } else if (st.main) U.dismiss("main"); }
});
const host = document.createElement("div");
host.id = "cal-layer";
document.body.appendChild(host);
ReactDOM.createRoot(host).render(<Layer />);
})();
