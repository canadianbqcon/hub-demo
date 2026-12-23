/* Checklists · 3 of 4 (React): picking a checklist, the detail pane, and every item and section action. Each press
   changes S at once and is confirmed behind (U.save); its undo is what a refusal puts back. The inline editors
   (rename a title / section / item, add a section) are components, so a redraw cannot drop one mid-edit. */
(() => {
  const { useState, useRef } = React;
  const U = window.ChecklistsUI;
  const { S, D, InlineEdit, bump, toastAction, confirmDialog, real, keyOf, isNew, rowsOf, rowOf, itemLane, save } = U;

  // ── Picking a checklist ───────────────────────────────────────────────────────

  function selectChecklist(id) {
    S.activeId = real(id);
    if (!isNew(id)) localStorage.setItem(U.ACTIVE_KEY, String(S.activeId));
    S.main = "loading"; // drawn only when the list was not opened before
    U.readList(S.activeId);
    bump();
  }

  // ── Order and sections ────────────────────────────────────────────────────────

  const secOf = i => i.section || "";
  const idsIn = (cid, section) => rowsOf(cid).filter(i => secOf(i) === section).map(i => i.id);

  // Puts one section's rows in this order, in the places its rows have in the list.
  function arrange(cid, section, ids) {
    const rows = ids.map(id => rowOf(cid, id)).filter(i => i && secOf(i) === section);
    const cl = S.lists[real(cid)];
    if (cl) cl.items = cl.items.map(i => (rows.includes(i) ? null : i)).map(i => i || rows.shift());
  }
  function setSection(cid, ids, section) {
    ids.forEach(id => { const row = rowOf(cid, id); if (row) row.section = section; });
  }

  // Moves a row into a section, in the order given (ids, the row among them): its section, the new section's order,
  // then the order of the section it left.
  function moveRow(cid, id, section, ids) {
    const row = rowOf(cid, id);
    if (!row) return;
    const from = secOf(row), label = `Move ${row.text}`;
    const reorder = (list, more) => save(cid, { label, method: "POST", url: "/items/reorder", body: { ids: list }, ...more });
    if (section !== from) {
      save(cid, { label, url: `/items/${row.id}`, body: { section }, apply: () => setSection(cid, [id], section), undo: () => setSection(cid, [id], from) });
    }
    const was = idsIn(cid, section);
    reorder(ids, { apply: () => arrange(cid, section, ids), undo: () => arrange(cid, section, was) });
    const left = idsIn(cid, from);
    if (section !== from && left.length) reorder(left);
  }

  // Swaps an item with its neighbor within its own section (the keyboard-reachable reorder step).
  function stepItem(cid, id, dir) {
    const section = secOf(rowOf(cid, id)), ids = idsIn(cid, section), at = ids.indexOf(real(id));
    if (ids[at + dir] === undefined) return; // already at the edge
    [ids[at], ids[at + dir]] = [ids[at + dir], ids[at]];
    moveRow(cid, id, section, ids);
  }

  // ── Items ─────────────────────────────────────────────────────────────────────

  function setField(cid, item, field, value, label) {
    const id = item.id, was = item[field];
    const set = v => { const row = rowOf(cid, id); if (row) row[field] = v; };
    save(cid, { ...itemLane(cid, id), label, url: `/items/${id}`, body: { [field]: value }, again: true, apply: () => set(value), undo: () => set(was) });
  }
  const tick = (cid, item, on) => setField(cid, item, "checked", on ? 1 : 0, `${on ? "Tick" : "Untick"} ${item.text}`);

  function addItem(cid, { text, section = "", qty = "", note = "" }) {
    const id = hubSave.newId();
    save(cid, {
      label: `Add ${text}`, method: "POST", url: "/items", body: { text, section, qty, note }, makes: id,
      apply: () => { rowsOf(cid).push({ id, text, section, qty, note, checked: 0 }); },
      undo: () => dropRow(cid, id),
      done: d => { const row = rowOf(cid, id); U.numbered(id, d.id); if (row) row.id = d.id; },
    });
    return rowOf(cid, id);
  }
  function dropRow(cid, id) {
    const items = rowsOf(cid), at = items.indexOf(rowOf(cid, id));
    if (at >= 0) items.splice(at, 1);
    return at;
  }

  // Delete: no confirm dialog (cheaper on the happy path); the toast at the click offers to put it back.
  function delItem(cid, item, anchor) {
    let at = -1;
    toastAction(`"${item.text}" deleted`, "undo", () => {
      // ponytail: it lands at the end of its section, not its original position; full position
      // restore needs an extra reorder call; upgrade if that's ever missed.
      const back = addItem(cid, item);
      if (item.checked && back) tick(cid, back, true);
    }, anchor);
    save(cid, {
      ...itemLane(cid, item.id), label: `Delete ${item.text}`, method: "DELETE", url: `/items/${item.id}`,
      apply: () => { at = dropRow(cid, item.id); },
      undo: () => { if (at >= 0) rowsOf(cid).splice(at, 0, item); U.hideToast(); },
    });
  }

  // ── One item row ──────────────────────────────────────────────────────────────

  // perf: same last-target tracking as the sidebar drag; skip the sweep
  // when the highlighted row+side hasn't changed since the last dragover.
  const itemDragLast = { cur: null }; // { el, before }
  const clearItemDrop = () => {
    document.querySelectorAll(".cl-item-drop-above, .cl-item-drop-below")
      .forEach(n => { n.classList.remove("cl-item-drop-above", "cl-item-drop-below"); });
  };

  function ItemRow({ item, idx, count, cid }) {
    const [editing, setEditing] = useState(false);

    // where he clicked, taken now: the undo toast opens there
    const del = e => delItem(cid, item, window.hubAnchor?.(e.nativeEvent) || null);

    // empty or unchanged sends nothing
    const commit = text => {
      setEditing(false);
      if (text && text !== item.text) setField(cid, item, "text", text, `Rename ${item.text}`);
    };

    const onDragStart = e => {
      const el = e.currentTarget;
      D.itemId = item.id;
      D.sectionName = null;
      e.dataTransfer.effectAllowed = "move";
      e.stopPropagation();
      setTimeout(() => el.classList.add("cl-dragging"), 0);
    };
    const onDragEnd = e => {
      e.currentTarget.classList.remove("cl-dragging");
      clearItemDrop();
      D.itemId = null;
      itemDragLast.cur = null;
    };
    const onDragOver = e => {
      if (D.itemId === null || real(D.itemId) === item.id) return;
      e.preventDefault();
      e.stopPropagation();
      const el = e.currentTarget;
      const rect = el.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      if (itemDragLast.cur && itemDragLast.cur.el === el && itemDragLast.cur.before === before) return;
      itemDragLast.cur = { el, before };
      clearItemDrop();
      el.classList.add(before ? "cl-item-drop-above" : "cl-item-drop-below");
    };
    const onDragLeave = e => {
      const el = e.currentTarget;
      if (!el.contains(e.relatedTarget)) {
        el.classList.remove("cl-item-drop-above", "cl-item-drop-below");
        if (itemDragLast.cur && itemDragLast.cur.el === el) itemDragLast.cur = null;
      }
    };
    const onDrop = e => {
      e.preventDefault();
      e.stopPropagation();
      const el = e.currentTarget;
      const insertBefore = el.classList.contains("cl-item-drop-above");
      el.classList.remove("cl-item-drop-above", "cl-item-drop-below");
      itemDragLast.cur = null;

      if (D.itemId === null || real(D.itemId) === item.id) return;
      const dragId = real(D.itemId);
      D.itemId = null; // a move to another section remounts the row, so its dragend would never reach this root
      const section = secOf(item), ids = idsIn(cid, section).filter(id => id !== dragId);
      ids.splice(ids.indexOf(item.id) + (insertBefore ? 0 : 1), 0, dragId);
      moveRow(cid, dragId, section, ids);
    };

    return (
      <div className={`hub-checklist-item cl-item${item.checked ? " checked" : ""}`} data-id={item.id} data-section={item.section || ""} draggable="true"
           onDragStart={onDragStart} onDragEnd={onDragEnd} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
        <span className="cl-drag-handle cl-item-drag" title="Drag to reorder">⠿</span>
        <input type="checkbox" checked={!!item.checked} data-id={item.id} aria-labelledby={`cl-item-text-${item.id}`} onChange={e => tick(cid, item, e.target.checked)} />
        {editing
          ? <InlineEdit className="cl-item-rename-input" initial={item.text} onCommit={commit} onCancel={() => setEditing(false)} />
          : <span className="hub-checklist-text cl-item-text" id={`cl-item-text-${item.id}`} title="Double-click to rename"
                  onDoubleClick={e => { e.stopPropagation(); setEditing(true); }}>{item.text}</span>}
        <div className="cl-item-move-group">
          <button type="button" className="cl-item-move cl-item-move-up" data-id={item.id} aria-label="Move up" title="Move up" disabled={idx === 0} onClick={() => stepItem(cid, item.id, -1)}>↑</button>
          <button type="button" className="cl-item-move cl-item-move-down" data-id={item.id} aria-label="Move down" title="Move down" disabled={idx === count - 1} onClick={() => stepItem(cid, item.id, 1)}>↓</button>
        </div>
        <button type="button" className="cl-item-del" data-id={item.id} title="Remove" onClick={del}>✕</button>
      </div>
    );
  }

  // ── The add-item row of one section ───────────────────────────────────────────

  function AddItemRow({ name, cid }) {
    const [text, setText] = useState("");
    const ref = useRef(null);
    const submit = () => {
      const t = text.trim();
      if (!t) return;
      addItem(cid, { text: t, section: name });
      setText("");
      ref.current?.focus();
    };
    return (
      <div className="cl-item cl-add-item-row">
        <span className="cl-drag-handle cl-item-drag" aria-hidden="true">⠿</span>
        <span className="cl-add-item-ghost" aria-hidden="true"></span>
        <input ref={ref} type="text" className="cl-add-item-input" placeholder="Add item…" data-section={name}
               value={text} onChange={e => setText(e.target.value)}
               onKeyDown={e => { if (e.key === "Enter") submit(); }} />
        <button type="button" className="cl-add-item-submit" data-section={name} onClick={submit}>Add</button>
      </div>
    );
  }

  // ── One section ───────────────────────────────────────────────────────────────

  function Section({ name, items, cid }) {
    const [editing, setEditing] = useState(false);
    const collapsed = name ? U.isSectionCollapsed(cid, name) : false;

    const toggleCollapse = e => {
      e.stopPropagation();
      if (!S.sections[cid]) S.sections[cid] = {};
      if (!S.sections[cid].collapsed) S.sections[cid].collapsed = {};
      S.sections[cid].collapsed[name] = !S.sections[cid].collapsed[name];
      U.saveSectionState();
      bump();
    };

    // the section's place in the kept order; a refusal puts the order back as it was
    const order = change => {
      const st = (S.sections[real(cid)] ||= {}), was = st.order || [];
      st.order = change(was);
      U.saveSectionState();
      return () => { (S.sections[real(cid)] ||= {}).order = was; U.saveSectionState(); };
    };

    const delSection = () => {
      const without = o => o.filter(s => s !== name);
      if (!idsIn(cid, name).length) { order(without); bump(); return; }
      confirmDialog("delete section", `Delete "${name}" section? ${idsIn(cid, name).length} item(s) will be moved to unsectioned.`, { danger: true, confirmLabel: "delete" }).then(ok => {
        if (!ok) return;
        const ids = idsIn(cid, name);
        let back;
        save(cid, {
          label: `Delete the section ${name}`, method: "POST", url: "/sections/delete", body: { name, keep_items: true },
          apply: () => { setSection(cid, ids, ""); back = order(without); },
          undo: () => { setSection(cid, ids, name); back(); },
        });
      });
    };

    // empty or unchanged sends nothing
    const commit = to => {
      setEditing(false);
      if (!to || to === name) return;
      const ids = idsIn(cid, name);
      let back;
      save(cid, {
        label: `Rename the section ${name}`, method: "POST", url: "/sections/rename", body: { from: name, to },
        apply: () => { setSection(cid, ids, to); back = order(o => o.map(s => (s === name ? to : s))); },
        undo: () => { setSection(cid, ids, name); back(); },
      });
    };

    // ── section header drag: reorder sections ──
    const onHeadDragStart = e => {
      if (D.itemId !== null) return;
      const el = e.currentTarget;
      D.sectionName = name;
      e.dataTransfer.effectAllowed = "move";
      setTimeout(() => el.closest(".cl-section").classList.add("cl-dragging"), 0);
    };
    const onHeadDragEnd = e => {
      e.currentTarget.closest(".cl-section")?.classList.remove("cl-dragging");
      D.sectionName = null;
    };
    const onHeadDragOver = e => {
      if (!D.sectionName || D.sectionName === name) return;
      e.preventDefault();
      e.currentTarget.classList.add("cl-section-drop-target");
    };
    const onHeadDragLeave = e => {
      const el = e.currentTarget;
      if (!el.contains(e.relatedTarget)) el.classList.remove("cl-section-drop-target");
    };
    const onHeadDrop = e => {
      e.preventDefault();
      e.currentTarget.classList.remove("cl-section-drop-target");
      if (!D.sectionName || D.sectionName === name) return;
      const moved = D.sectionName;
      D.sectionName = null;
      const order = S.sections[cid]?.order || [];
      const from = order.indexOf(moved);
      const to   = order.indexOf(name);
      if (from < 0 || to < 0) return;
      order.splice(from, 1);
      order.splice(to, 0, moved);
      U.saveSectionState();
      bump();
    };

    // ── body drop zone: catches items dropped on empty space or an empty section ──
    const onBodyDragOver = e => {
      if (D.itemId === null) return;
      if (e.target.closest(".cl-item")) return; // item handles its own dragover
      e.preventDefault();
      e.currentTarget.classList.add("cl-section-body-drop");
    };
    const onBodyDragLeave = e => {
      const el = e.currentTarget;
      if (!el.contains(e.relatedTarget)) el.classList.remove("cl-section-body-drop");
    };
    const onBodyDrop = e => {
      if (D.itemId === null) return;
      if (e.target.closest(".cl-item")) return; // item handled it
      e.preventDefault();
      e.currentTarget.classList.remove("cl-section-body-drop");

      const dragId = real(D.itemId);
      D.itemId = null; // see ItemRow's onDrop
      moveRow(cid, dragId, name, [...idsIn(cid, name).filter(id => id !== dragId), dragId]);
    };

    return (
      <div className="cl-section" data-section={name}>
        {name && (
          <div className="cl-section-header" data-section={name} draggable="true"
               onDragStart={onHeadDragStart} onDragEnd={onHeadDragEnd} onDragOver={onHeadDragOver}
               onDragLeave={onHeadDragLeave} onDrop={onHeadDrop}>
            <span className="cl-drag-handle" title="Drag to reorder section">⠿</span>
            <button type="button" className="cl-section-collapse" data-section={name} title={collapsed ? "Expand" : "Collapse"} aria-expanded={!collapsed} onClick={toggleCollapse}>{collapsed ? "▶" : "▼"}</button>
            {editing
              ? <InlineEdit className="cl-rename-input" initial={name} onCommit={commit} onCancel={() => setEditing(false)} />
              : <span className="cl-section-title" onDoubleClick={e => { e.stopPropagation(); setEditing(true); }}>{name}</span>}
            <div className="cl-section-actions">
              <button type="button" className="cl-section-del" data-section={name} title="Delete section" onClick={delSection}>✕</button>
            </div>
          </div>
        )}
        <div className={`cl-section-body${collapsed ? " collapsed" : ""}`}
             onDragOver={onBodyDragOver} onDragLeave={onBodyDragLeave} onDrop={onBodyDrop}>
          {/* Move-up/down are the keyboard-reachable reorder path (drag-drop is mouse-only).
              Scoped to items only; groups/sections stay drag-only, per audit finding P3. */}
          <HubCollapse open={!collapsed}>
            {items.map((item, idx) => <ItemRow key={keyOf(item.id)} item={item} idx={idx} count={items.length} cid={cid} />)}
            <AddItemRow name={name} cid={cid} />
          </HubCollapse>
        </div>
      </div>
    );
  }

  // "+ Add section" turns into an inline input; a name adds a client-side section (no request)
  // that stays until an item is added to it
  function AddSectionRow({ cid }) {
    const [adding, setAdding] = useState(false);
    const commit = name => {
      if (name) {
        if (!S.sections[cid]) S.sections[cid] = {};
        if (!S.sections[cid].order) S.sections[cid].order = [];
        if (!S.sections[cid].order.includes(name)) {
          S.sections[cid].order.push(name);
          U.saveSectionState();
        }
      }
      setAdding(false);
      bump();
    };
    return (
      <div className="cl-add-section-row">
        {adding
          ? <InlineEdit className="cl-add-section-input" initial="" placeholder="Section name…" onCommit={commit} onCancel={() => setAdding(false)} />
          : <button type="button" id="add-section-btn" className="cl-add-section-btn" onClick={() => setAdding(true)}>+ Add section</button>}
      </div>
    );
  }

  // ── The open checklist ────────────────────────────────────────────────────────

  function Checklist() {
    const [renaming, setRenaming] = useState(false);
    const cl = S.active;
    const cid = cl.id;
    const total = cl.items.length;
    const checked = cl.items.filter(i => i.checked).length;
    const pct = total > 0 ? Math.round((checked / total) * 100) : 0;
    const complete = total > 0 && checked === total;

    const bySection = {};
    for (const item of cl.items) {
      const sec = item.section || "";
      if (!bySection[sec]) bySection[sec] = [];
      bySection[sec].push(item);
    }
    const sectionOrder = U.getSectionOrder(cid, cl.items);
    const hasUnsectioned = bySection[""] && bySection[""].length > 0;

    const commitTitle = name => { setRenaming(false); U.renameList(cid, name); };

    const reset = () => {
      const send = () => {
        const ids = cl.items.filter(i => i.checked).map(i => i.id);
        const set = v => () => ids.forEach(id => { const row = rowOf(cid, id); if (row) row.checked = v; });
        // ponytail: a tick still on its way when he resets goes beside this one, not before it, so the Hub could keep
        // it ticked. The question he answers first gives it time to land; one lane per list would close the gap.
        save(cid, { label: `Reset ${cl.name}`, method: "POST", url: "/reset", body: {}, apply: set(0), undo: set(1) });
      };
      if (checked === 0) { send(); return; }
      confirmDialog("reset checklist", `Uncheck all ${checked} checked item(s)?`, { danger: true, confirmLabel: "reset" })
        .then(ok => { if (ok) send(); });
    };

    const delChecklist = () => {
      confirmDialog("delete checklist", `Delete "${cl.name}"? This can't be undone.`, { danger: true, confirmLabel: "delete" }).then(ok => {
        if (!ok) return;
        const entry = U.entryOf(cid), at = S.all.indexOf(entry);
        save(cid, {
          label: `Delete ${cl.name}`, method: "DELETE",
          apply: () => {
            S.all = S.all.filter(c => c !== entry);
            if (S.activeId === real(cid)) U.pickFirst();
          },
          undo: () => { S.all.splice(at, 0, entry); if (S.activeId === null) selectChecklist(cid); },
          done: () => { delete S.lists[real(cid)]; },
        });
      });
    };

    return (
      <React.Fragment>
        <div className="cl-header">
          <div className="cl-header-left">
            {renaming
              ? <InlineEdit className="cl-title-input" initial={cl.name} onCommit={commitTitle} onCancel={() => setRenaming(false)} />
              : <div className="cl-title" title="Double-click to rename" onDoubleClick={() => setRenaming(true)}>{cl.name}</div>}
            {cl.description ? <div className="cl-description">{cl.description}</div> : null}
          </div>
          <div className="cl-header-actions">
            <button type="button" className="hub-btn" id="reset-btn" onClick={reset}>↺ Reset</button>
            <button type="button" className="hub-btn hub-btn--danger" id="delete-cl-btn" onClick={delChecklist}>Delete</button>
          </div>
        </div>

        <div className="cl-progress-bar-wrap">
          <div className="cl-progress-text">{`${checked} of ${total} checked${complete ? " — all done ✓" : ""}`}</div>
          <window.HubCharts.BarTrack value={pct} max={100} tone={complete ? "good" : undefined} className="cl-progress-bar" />
        </div>

        {sectionOrder.map(sec => <Section key={sec} name={sec} items={bySection[sec] || []} cid={cid} />)}
        {hasUnsectioned && <Section key="" name="" items={bySection[""]} cid={cid} />}

        <AddSectionRow cid={cid} />
      </React.Fragment>
    );
  }

  // The #cl-main pane: the open checklist, else loading, load failure with retry, or the empty prompt.
  function MainPane() {
    if (S.active) return <Checklist key={keyOf(S.active.id)} />;
    if (S.main === "loading") return <div className="cl-loading">Loading…</div>;
    if (S.main === "failed") {
      return (
        <div className="hub-error">Couldn't load checklist: the Hub did not answer.<button type="button" className="hub-btn hub-error-retry" id="cl-select-retry" onClick={() => selectChecklist(S.activeId)}>retry</button></div>
      );
    }
    return (
      <div className="hub-empty-state cl-empty-state">
        <div className="cl-empty-icon">☑</div>
        <p>{S.emptyMsg}</p>
      </div>
    );
  }

  Object.assign(U, { selectChecklist, MainPane });
})();