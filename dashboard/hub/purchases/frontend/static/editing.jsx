/* editing.jsx: shared primitives for the purchases React redesign:
   API helper, GET-hydrated inline-edit controls, modal + prompt, formatting,
   constants, error boundary. Loaded before the pane components. Classic-runtime
   globals (window.*), matching the Hub's chrome.jsx pattern. */
window.PurchasesUI = window.PurchasesUI || {};
(() => {
const U = window.PurchasesUI;


const { useState: eUseState, useEffect: eUseEffect, useRef: eUseRef, useId: eUseId, useMemo: eUseMemo } = React;

// Seven pipeline sections; decisions.stage uses the first six live keys plus
// the terminal decided/cancelled ("verdict" the section == "decided" the stage).
const PIPELINE_STAGES = ["need", "landscape", "market", "priorities", "candidates", "compare", "verdict"];
const STAGES = ["need", "landscape", "market", "priorities", "candidates", "compare", "decided", "cancelled"];
const CANDIDATE_STATUSES = ["considering", "shortlisted", "finalist", "chosen", "rejected", "purchased"];
const PRIORITIES = ["dealbreaker", "must-have", "nice-to-have"];

// friendlyError: maps a fetch/HTTP failure to plain language for the toast
// and modal error surfaces. status 0/undefined = network-level failure.
function friendlyError(status) {
  if (!status) return "Couldn't reach the server. Check your connection and try again.";
  if (status >= 500) return "Server error. Try again in a moment.";
  if (status === 404) return "That item is gone. Refresh and try again.";
  if (status >= 400) return "That didn't save. Check the values and try again.";
  return "Something went wrong. Try again.";
}

// pToast: optional hook the root (PurchasesApp) registers on window so this
// shared fetch helper can drive the single #toast element without every
// caller threading state through. No-op until the root mounts.
function pToast(kind, msg) { if (window.__pToast) window.__pToast(kind, msg); }

// Mirrors vanilla api(): base /purchases, JSON body only when provided, 204 -> null,
// non-ok -> throw with method+path+status+text (preserved error handling). Also
// drives the shared toast: "saving…/loading…" while in flight, "saved" or a
// plain-language error on completion, the one place every mutation funnels
// through, so this single change covers every save/add/lock/delete at once.
const PAPI_BASE = "/purchases";
async function papi(method, path, body) {
  const opts = { method, headers: { "Content-Type": "application/json" } };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const isWrite = method !== "GET";
  pToast("pending", isWrite ? "saving…" : "loading…");
  let r;
  if (isWrite) hubRead.saving(true);
  try { r = await fetch(PAPI_BASE + path, opts); }
  catch (netErr) { pToast("err", friendlyError(0)); netErr.status = 0; throw netErr; }
  finally { if (isWrite) hubRead.saving(false); }
  if (r.status === 204) { pToast(isWrite ? "ok" : null, "saved"); return null; }
  if (!r.ok) {
    const err = await r.text();
    pToast("err", friendlyError(r.status));
    const e = new Error(`${method} ${path}: ${r.status} ${err}`);
    e.status = r.status;
    try { e.reply = JSON.parse(err).error; } catch { /* not a JSON answer */ }
    throw e;
  }
  const data = await r.json();
  pToast(isWrite ? "ok" : null, "saved");
  return data;
}

const fmtMoney = (v, ccy = "USD") => {
  if (v == null || v === "") return ""; // callers label the empty case
  if (v === Infinity) return <window.HubMoney v={null} />; // the server works it out: not in yet
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency: ccy }).format(v); }
  catch { return `${ccy} ${v}`; }
};
const truncate = (s, n) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s || "");

// bulletList: returns a React node. Splits on newline, else on ". " (matches vanilla).
function bulletList(str) {
  if (!str) return "Not written yet";
  const items = (str.includes("\n") ? str.split("\n") : str.split(/\.\s+/))
    .map(s => s.trim().replace(/\.$/, "")).filter(Boolean);
  if (!items.length) return str;
  return <ul className="bullet-list">{items.map((s, i) => <li key={i}>{s}</li>)}</ul>;
}

/* Saving. What he pressed and the Hub has not confirmed lies over what the Hub last said, by kind:
   "decision", "projects", "orders". A save's changes are { kind: data -> data with the press in it }. */
const edits = [], watchers = new Set(), made = {}, born = {};
// A row added here is "new-..." until the Hub numbers it. keyOf never changes: React keys and save items.
const real = (id) => made[id] ?? id;
const keyOf = (id) => born[id] ?? id;
const same = (a, b) => real(a) === real(b);
const edited = (kind, data) => (data == null ? data : edits.reduce((d, x) => (x[kind] ? x[kind](d) : d), data));
const redraw = () => watchers.forEach((f) => { f(); });
const watchEdits = (f) => { watchers.add(f); return () => { watchers.delete(f); }; };
const page = {};   // set by the app: fold(kind, change) keeps a landed change, reread() asks the Hub again
function save({ changes = {}, url, apply, undo, done, ...o }) {
  const lift = () => { const i = edits.indexOf(changes); if (i >= 0) edits.splice(i, 1); redraw(); };
  return hubSave({
    ...o,
    url: PAPI_BASE + url,
    apply: () => { edits.push(changes); apply?.(); redraw(); },
    undo: () => { lift(); undo?.(); },
    done: (data) => {
      if (o.makes) { made[o.makes] = data.id; born[data.id] = o.makes; }
      lift();
      for (const kind in changes) page.fold?.(kind, changes[kind]);
      done?.(data);
      page.reread?.(changes);
    },
    unclear: lift, // the "hub-reread" that follows brings what the Hub holds
  });
}
const patchRow = (list, id, fields) => list.map((r) => (same(r.id, id) ? { ...r, ...fields } : r));
const dropRow = (list, id) => list.filter((r) => !same(r.id, id));
const addRow = (list, row, first) => (list.some((r) => same(r.id, row.id)) ? list : first ? [row, ...list] : [...list, row]);
// One save on a decision; everything in it goes in one line, in press order. rail(row): what its rail row takes.
function saveDecision(d, change, o, rail) {
  const changes = { decision: (x) => (same(x.id, d.id) ? change(x) : x) };
  if (rail) changes.projects = (list) => list.map((p) => (same(p.id, d.project_id) ? { ...p, ...rail(p) } : p));
  return save({ item: `decision:${keyOf(d.id)}`, ...o, changes });
}

/* Editable: click-to-edit text/number/multiline. `value` is hydrated from the
   server GET payload by the parent. onSave(nv) fires ONLY when the trimmed value
   actually changed; the parent issues the single-field PATCH. This is the core of
   the GET-hydration invariant: an unedited or reverted field never sends a write,
   so no unhydrated blank can wipe a column. Escape reverts. */
function Editable({ value, number = false, multiline = false, displayFn = null, onSave, placeholder = "Not set" }) {
  const [editing, setEditing] = eUseState(false);
  const cur = (value === "" || value == null) ? null : value;
  const display = displayFn ? displayFn(cur) : (cur != null ? String(cur) : placeholder);

  if (!editing) {
    // already a fully accessible custom control (role="button", tabIndex, onClick, onKeyDown for Enter/Space), swapping to <button> would need a CSS reset for this inline value display.
    return <div className={`editable-value${cur == null ? " editable-empty" : ""}`}
                role="button" tabIndex={0}
                onClick={() => setEditing(true)}
                onKeyDown={e => { if (e.key === "Enter") setEditing(true); else if (e.key === " ") { e.preventDefault(); setEditing(true); } }}>{display}</div>;
  }
  const commit = (e) => {
    const raw = e.target.value.trim();
    const nv = number && raw === "" ? null : number ? parseFloat(raw) : raw; // a cleared text is "", a cleared number null
    setEditing(false);
    if ((nv === "" ? null : nv) !== cur) onSave(nv);
  };
  const onKey = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !multiline) { e.preventDefault(); e.target.blur(); }
    if (e.key === "Escape") { e.target.value = cur != null ? String(cur) : ""; setEditing(false); }
  };
  const common = {
    className: "editable-input", autoFocus: true, defaultValue: cur != null ? String(cur) : "",
    onBlur: commit, onKeyDown: onKey,
  };
  return multiline ? <textarea {...common} /> : <input type={number ? "number" : "text"} {...common} />;
}

function EditableSelect({ value, options, onSave, placeholder = "Not set", labels }) {
  const lab = (v) => (labels?.[v]) || (v ? v[0].toUpperCase() + v.slice(1) : v);
  const [editing, setEditing] = eUseState(false);
  // already a fully accessible custom control (role="button", tabIndex, onClick, onKeyDown for Enter/Space), swapping to <button> would need a CSS reset for this inline value display.
  if (!editing) return <div className="editable-value" role="button" tabIndex={0}
    onClick={() => setEditing(true)}
    onKeyDown={e => { if (e.key === "Enter") setEditing(true); else if (e.key === " ") { e.preventDefault(); setEditing(true); } }}>{value ? lab(value) : placeholder}</div>;
  return (
    <select className="editable-input editable-select" autoFocus defaultValue={value || ""}
      onChange={(e) => { setEditing(false); if (e.target.value !== value) onSave(e.target.value); }}
      onBlur={() => setEditing(false)}>
      {options.map(o => <option key={o} value={o}>{lab(o)}</option>)}
    </select>
  );
}

// inline status dropdown (always visible, not click-to-edit), matches vanilla statusSelect
// stored keys are lowercase; labels are sentence case ("market" is the price steps)
const keyLabel = (k) => (k === "market" ? "Price steps" : k ? k[0].toUpperCase() + k.slice(1) : "");

function StatusSelect({ value, options, onChange }) {
  return (
    <select className="inline-select" value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map(o => <option key={o} value={o}>{keyLabel(o)}</option>)}
    </select>
  );
}

/* useListFilter: the purchases-side host for the shared HubListFilter
   control (static/js/list-filter.js). Mounts once into `ref.current`, keeps
   it fed with `rows` on every change, and holds the filtered/sorted result
   plus state in React state, so a caller that needs to know the active sort
   (ProjectRail's grouping) never calls apply() itself. `cfg` is read once at
   mount (a module-level object, never rebuilt per render, is what every
   caller passes); mirrors mount()'s own "cfg doesn't change" assumption.
   list-filter.js missing (failed to load) -> rows pass through unfiltered,
   per the spec's failure-mode table. */
function useListFilter(ref, cfg, rows) {
  const cfgRef = eUseRef(cfg);
  const ctrlRef = eUseRef(null);
  const [result, setResult] = eUseState({ rows: [], counts: {} });
  const [state, setState] = eUseState(null);

  eUseEffect(() => {
    if (!window.HubListFilter || !ref.current) return;
    const ctrl = window.HubListFilter.mount(ref.current, Object.assign({}, cfgRef.current, {
      onChange: (st, res) => { setState(st); setResult(res); },
    }));
    ctrlRef.current = ctrl;
    return () => { ctrl.destroy(); ctrlRef.current = null; };
  }, []); // mount once; the DOM node and the cfg are both stable for the component's life

  eUseEffect(() => { if (ctrlRef.current) ctrlRef.current.update(rows); }, [rows]);

  // filter `rows` in render rather than trusting result.rows, which lags one
  // render behind a rows change; a caller effect reading it could pick a row
  // that was just deleted.
  const fresh = eUseMemo(
    () => (window.HubListFilter && state ? window.HubListFilter.apply(rows, cfgRef.current, state) : null),
    [rows, state]);
  if (!window.HubListFilter) return { rows, counts: {}, state: null };
  if (fresh) return { rows: fresh.rows, counts: fresh.counts, state };
  return { rows: result.rows, counts: result.counts, state };
}

// useDialogKeydown: shared Escape-to-close + Tab focus-trap for Modal/ConfirmModal.
// Tab past the last focusable in panelRef wraps to the first; Shift+Tab past the
// first wraps to the last. Keeps keyboard focus from ever reaching the page
// behind the (visually) modal scrim.
function useDialogKeydown(panelRef, onClose) {
  eUseEffect(() => {
    const fn = (e) => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key !== "Tab" || !panelRef.current) return;
      const focusables = panelRef.current.querySelectorAll(
        'input, textarea, select, button, [href], [tabindex]:not([tabindex="-1"])'
      );
      if (!focusables.length) return;
      const first = focusables[0], last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", fn); return () => window.removeEventListener("keydown", fn);
  }, [onClose]);
}

/* Modal: the form dialog's frame. The hub's .hub-modal (base.css), same as
   ConfirmModal below: one scrim, one panel, one title face across the page. */
function Modal({ title, children, onClose }) {
  const titleId = eUseId();
  const panelRef = eUseRef(null);
  useDialogKeydown(panelRef, onClose);
  // mount-only: focus the first field, restore focus to whatever opened the
  // modal on close. Deliberately NOT in the escape-key effect above (that one
  // re-runs whenever onClose's identity changes), re-running this would steal
  // focus back to the first field mid-edit.
  eUseEffect(() => {
    const prevFocused = document.activeElement;
    const first = panelRef.current?.querySelector("input, textarea, select, button");
    if (first) first.focus();
    return () => { if (prevFocused?.focus) prevFocused.focus(); };
  }, []);
  return (
    <div className="hub-modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="hub-modal hub-modal--wide" ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h3 id={titleId} className="hub-modal-title">{title}</h3>{children}
      </div>
    </div>
  );
}

/* PromptModal: replaces vanilla openPrompt. Controlled inputs built from a fields
   spec; submits via <form onSubmit> with preventDefault; calls onSave(values). A
   thrown Error (a check of what he typed) is shown inline (.hub-error).
   fields: [{name, label, type?:'text'|'number'|'textarea'|'select'|'date', options?, value?, placeholder?, rows?}] */
function PromptModal({ title, fields, saveLabel = "Save", onSave, onClose }) {
  const init = {};
  fields.forEach(f => { init[f.name] = f.value != null ? String(f.value) : ""; });
  const [vals, setVals] = eUseState(init);
  const [err, setErr] = eUseState(null);
  const set = (k, v) => setVals(s => ({ ...s, [k]: v }));
  // onSave puts the change on screen in the press; all it can throw is a check of what he typed
  const submit = (e) => {
    e.preventDefault();
    setErr(null);
    try { onSave({ ...vals }); onClose(); }
    catch (err) { setErr(err.message); }
  };
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="modal-fields">
          {fields.map(f => {
            const fid = `pm-field-${f.name}`;
            return (
              <div key={f.name} className="hub-field form-field">
                <label htmlFor={fid}>{f.label}</label>
                {f.type === "textarea"
                  ? <textarea id={fid} className="form-input" rows={f.rows || 2} placeholder={f.placeholder || ""}
                      value={vals[f.name]} onChange={e => set(f.name, e.target.value)} />
                  : f.type === "select"
                  ? <select id={fid} className="form-input" value={vals[f.name]} onChange={e => set(f.name, e.target.value)}>
                      {f.options.map(o => <option key={o} value={o}>{o}</option>)}
                    </select>
                  : <input id={fid} className="form-input" type={f.type || "text"} placeholder={f.placeholder || ""}
                      value={vals[f.name]} onChange={e => set(f.name, e.target.value)} />}
              </div>
            );
          })}
        </div>
        {err && <div className="hub-error">{err}</div>}
        <div className="hub-modal-actions">
          <button type="button" className="hub-modal-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="hub-modal-btn hub-modal-btn--primary">{saveLabel}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ConfirmModal: replaces native confirm() for destructive actions. Uses the
   shared hub-modal-* classes (base.css), per the cross-page themed-dialog
   convention. */
function ConfirmModal({ title, body, danger = true, confirmLabel = "Delete", onConfirm, onClose }) {
  const titleId = eUseId();
  const panelRef = eUseRef(null);
  useDialogKeydown(panelRef, onClose);
  // mount-only focus-in / focus-restore-on-close, see Modal's identical comment.
  eUseEffect(() => {
    const prevFocused = document.activeElement;
    const first = panelRef.current?.querySelector("button");
    if (first) first.focus();
    return () => { if (prevFocused?.focus) prevFocused.focus(); };
  }, []);
  return (
    <div className="hub-modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="hub-modal" ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h3 id={titleId} className="hub-modal-title">{title}</h3>
        {body ? <p className="hub-modal-body">{body}</p> : null}
        <div className="hub-modal-actions">
          <button type="button" className="hub-modal-btn" onClick={onClose}>Cancel</button>
          <button type="button" className={`hub-modal-btn${danger ? " hub-modal-btn--danger" : ""}`}
            onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

class PErrorBoundary extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err, info) { console.error("[purchases] render error", err, info); }
  render() {
    if (this.state.err) {
      return <div className="pe-crash">
        <h3>Something broke in the purchases UI.</h3>
        <pre>{String(this.state.err)}</pre>
      </div>;
    }
    return this.props.children;
  }
}

Object.assign(window, {
  papi, fmtMoney, truncate, bulletList, friendlyError,
  Editable, EditableSelect, StatusSelect, Modal, PromptModal, ConfirmModal, PErrorBoundary,
  STAGES, CANDIDATE_STATUSES, PRIORITIES, PIPELINE_STAGES, useListFilter,
});

Object.assign(U, { real, keyOf, same, edited, watchEdits, page, save, patchRow, dropRow, addRow, saveDecision, keyLabel, fmtMoney, useListFilter, CANDIDATE_STATUSES, PRIORITIES, papi, Editable, EditableSelect, StatusSelect, truncate, bulletList, PIPELINE_STAGES, STAGES, PromptModal, ConfirmModal, PErrorBoundary });
})();
