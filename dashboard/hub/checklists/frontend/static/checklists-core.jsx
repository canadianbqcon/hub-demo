/* Checklists · 1 of 4 (React): the shared state, how the page saves and reads, storage keys, the undo toast and the
   themed confirm. Creates window.ChecklistsUI; the other three files assign into it and declare nothing at top level.
   Every press changes S at once and goes to the Hub through save() below (hubSave, CLAUDE-hub-offline.md), and
   bump() asks the App to draw again. The toast and the confirm dialog stay imperative on the template's #cl-toast /
   #confirmScrim, which sit outside the React root. */
window.ChecklistsUI = window.ChecklistsUI || {};
(() => {
  const { useState, useEffect, useRef } = React;
  const U = window.ChecklistsUI;
  const BASE = "/checklists/api";

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // Group identity is stored in the DB as the checklist's `category` (the key).
  // Derive that key from the name the user types so the vault holds a real word
  // ("retired") instead of a throwaway "g-<timestamp>". Empty/symbol-only names
  // fall back to a timestamp key so creation never silently fails.
  function slugifyGroup(name) {
    const slug = String(name ?? "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return slug || `g-${Date.now()}`;
  }

  // Turn a db-stored key ("winter-gear") into a display label ("Winter Gear")
  // so groups read correctly on any machine without relying on localStorage.
  function prettifyKey(key) {
    return String(key ?? "")
      .split("-")
      .filter(Boolean)
      .map(w => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
  }

  // ── Shared state ──────────────────────────────────────────────────────────────
  // `boot` and `main` are the loading / ready / failed states of the two panes. lists holds every checklist opened so
  // far, so going back to one shows it at once; active is the one that is picked, null while it is not here yet.
  const S = {
    boot: "loading",
    all: [],
    lists: {},
    activeId: null,
    get active() { return S.lists[S.activeId] || null; },
    main: "empty", emptyMsg: "Select a checklist to get started.",
    // sidebar persistent state (localStorage)
    sidebar: { groupOrder: [], groupLabels: {}, itemOrder: {}, collapsed: {} },
    // section order per checklist (localStorage): { [checklistId]: { order: string[], collapsed: {} } }
    sections: {},
  };

  // ── New rows ──────────────────────────────────────────────────────────────────
  // A list or an item added here is called "new-..." until the Hub has numbered it. An id a press held on to can be
  // either name, so rows are looked up through real(), and React keys use keyOf(), which never changes.
  const made = {}, born = {};               // "new-..." -> number, and back
  const real = id => made[id] ?? id;
  const keyOf = id => born[id] ?? id;
  const isNew = id => String(real(id)).startsWith("new-");
  function numbered(tmp, id) { made[tmp] = id; born[id] = tmp; }

  const entryOf = cid => S.all.find(c => c.id === real(cid));
  const rowsOf = cid => S.lists[real(cid)]?.items || [];
  const rowOf = (cid, id) => rowsOf(cid).find(i => i.id === real(id));

  // ── Saving ────────────────────────────────────────────────────────────────────
  // Saves of one list go in order. A tick, a new text or a delete of an item the Hub already knew has an order of its
  // own, so ticking down a list sends all of them at once and one refusal does not undo the others.
  const itemLane = (cid, id) => (isNew(id) || born[id] ? {} : { item: `checklist-item:${id}` });

  // url is the part after the list's own address; the sidebar's count and the page are redrawn after each step
  function save(cid, { url = "", apply, undo, done, ...o }) {
    const then = fn => data => { fn?.(data); recount(cid); };
    return hubSave({
      item: `checklist:${keyOf(cid)}`, method: "PATCH", ...o,
      url: `${BASE}/checklists${o.makes === cid ? "" : `/${real(cid)}`}${url}`,
      apply: then(apply), undo: then(undo), done: then(done),
    });
  }

  // keep the sidebar pill's counts in step with the list, and draw
  function recount(cid) {
    const entry = entryOf(cid), cl = S.lists[real(cid)];
    if (entry && cl) { entry.total = cl.items.length; entry.checked = cl.items.filter(i => i.checked).length; }
    bump();
  }

  function renameList(cid, name) {
    const was = entryOf(cid)?.name;
    if (was === undefined || !name || name === was) return;
    const set = v => { [entryOf(cid), S.lists[real(cid)]].forEach(c => { if (c) c.name = v; }); };
    save(cid, { label: `Rename ${was}`, body: { name }, again: true, apply: () => set(name), undo: () => set(was) });
  }

  // drag state
  const D = { clId: null, groupKey: null, sectionName: null, itemId: null };

  const listeners = new Set();
  function bump() { listeners.forEach(fn => { fn(); }); }
  // the App calls this once; every other component reads S during the App's render
  function useStore() {
    const [, setN] = useState(0);
    useEffect(() => {
      const fn = () => setN(n => n + 1);
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    }, []);
  }

  // ── Undo toast + themed confirm ───────────────────────────────────────────────

  // an undo offer: a line with one button, open for five seconds
  // anchor (hubAnchor, taken in the click handler): the toast opens at the click, else at the bottom
  let toastTimer = null;
  function hideToast() {
    clearTimeout(toastTimer);
    document.getElementById("cl-toast").hidden = true;
  }
  function toastAction(msg, label, fn, anchor) {
    const t = document.getElementById("cl-toast"), t0 = Date.now();
    t.innerHTML = `${esc(msg)} <button class="hub-btn cl-toast-undo" id="cl-toast-action">${esc(label)}</button>`;
    t.hidden = false;
    if (window.hubPlace) window.hubPlace(t, anchor || null);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 5000);
    document.getElementById("cl-toast-action").onclick = () => {
      if (Date.now() - t0 < 350) return;  // the tail of a double-click on the delete
      hideToast();
      fn();
    };
  }

  // themed confirm modal (replaces native confirm()); closeConfirmActive is the
  // cancel-resolver of whichever dialog is open, so the global Escape can close it
  U.closeConfirmActive = null;
  function confirmDialog(title, body, opts = {}) {
    return new Promise(resolve => {
      const scrim = document.getElementById("confirmScrim");
      const modal = document.getElementById("confirmModal");
      const trigger = document.activeElement; // restore focus here on close
      const done = v => {
        scrim.hidden = true;
        U.closeConfirmActive = null;
        document.removeEventListener("keydown", trapTab);
        if (trigger?.focus) trigger.focus();
        resolve(v);
      };
      // Tab/Shift+Tab cycles only among the modal's own focusable controls so
      // keyboard focus can't escape into the (still-present) page behind the scrim.
      const trapTab = e => {
        if (e.key !== "Tab") return;
        const focusable = [...modal.querySelectorAll("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")]
          .filter(el => !el.disabled);
        if (!focusable.length) return;
        const first = focusable[0];
        const last  = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault(); last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault(); first.focus();
        }
      };
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      modal.setAttribute("aria-labelledby", "cfTitle");
      modal.innerHTML = `
      <div class="hub-modal-title" id="cfTitle">${esc(title)}</div>
      <div class="hub-modal-body">${esc(body)}</div>
      <div class="hub-modal-actions">
        <button class="hub-modal-btn" id="cfCancel">cancel</button>
        <button class="hub-modal-btn${opts.danger ? " hub-modal-btn--danger" : ""}" id="cfOk">${esc(opts.confirmLabel || "confirm")}</button>
      </div>`;
      scrim.hidden = false;
      U.closeConfirmActive = () => done(false);
      document.getElementById("cfCancel").onclick = () => done(false);
      document.getElementById("cfOk").onclick = () => done(true);
      scrim.onclick = e => { if (e.target === scrim) done(false); };
      document.addEventListener("keydown", trapTab);
      document.getElementById("cfCancel").focus();
    });
  }

  // ── Reading ───────────────────────────────────────────────────────────────────
  // Both reads draw the browser's last copy first, then the live answer (hubRead). A last copy never replaces what is
  // already here, and an answer never undoes a press: hubRead holds it until the page's saves have landed.
  // (promise chains and callbacks throughout this surface, not async/await: babel's async helper would be a second
  // top-level global in every file that uses it, which jsx_globals_check refuses)
  let stopAll = null, stopOne = null;
  function readAll() {
    stopAll?.();
    stopAll = hubRead(`${BASE}/checklists`, (all, { kept, failed }) => {
      const first = S.boot !== "ready";
      if (!first && (kept || failed)) return;
      if (!all) S.boot = "failed";
      else {
        S.all = all;
        S.boot = "ready";
        if (first || !entryOf(S.activeId)) U.pickStart();   // or the open list was deleted on the phone
      }
      bump();
    });
  }
  function readList(cid) {
    stopOne?.();
    if (isNew(cid)) return;
    stopOne = hubRead(`${BASE}/checklists/${cid}`, (cl, { kept, failed }) => {
      if (cl && !((kept || failed) && S.lists[cid])) S.lists[cid] = cl;
      if (!S.lists[cid]) S.main = "failed";
      recount(cid);
    });
  }
  // the page stays alive behind others, and the phone or a trip page may have changed a list since
  function refresh() {
    if (document.hidden || S.boot === "loading") return;
    readAll();
    if (S.activeId !== null) readList(real(S.activeId));
  }

  // The inline editor every rename and add-row shares: focus + select on mount, Enter commits
  // through blur, Escape cancels, and a blur after either is ignored. onCommit gets the trimmed text.
  function InlineEdit({ className, initial, placeholder, onCommit, onCancel }) {
    const ref = useRef(null);
    const done = useRef(false);
    useEffect(() => { ref.current.focus(); ref.current.select(); }, []);
    return (
      <input ref={ref} type="text" className={className} defaultValue={initial} placeholder={placeholder}
             autoComplete={placeholder ? "off" : undefined}
             onKeyDown={e => {
               if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
               if (e.key === "Escape") { done.current = true; onCancel(); }
             }}
             onBlur={e => {
               if (done.current) return;
               done.current = true;
               onCommit(e.currentTarget.value.trim());
             }} />
    );
  }

  Object.assign(U, {
    InlineEdit,
    STORAGE_KEY: "cl_sidebar_state", SECTION_STORAGE_KEY: "cl_section_state", ACTIVE_KEY: "cl_active_id",
    esc, slugifyGroup, prettifyKey, S, D, bump, useStore,
    real, keyOf, isNew, numbered, entryOf, rowsOf, rowOf, itemLane, save, renameList, readAll, readList, refresh,
    toastAction, hideToast, confirmDialog,
  });
})();