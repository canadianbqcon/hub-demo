/* map.jsx: the J&Co storage map, the Map tab of /jc/. Port of map.js (Workbench pick 2026-11-12,
   set jc-map-rework, "Fridge doors with shelves as bands"), same DOM, classes, requests and order.
   Every fixture is drawn like its door with its shelves as bands of chips, in packed columns.
   Reads and writes work.db through /batch/api/batch/storage/*; a write shows at once through hubSave
   and the whole tree is read again once it has landed.

   Interface (all on window.JcUI):
     Map              React component, no props; it loads the tree itself.
     mountMap(root)   vanilla hosts: appends a .jm-host to root and mounts Map into it
                      (replaces JCMap.render); unmounts the previous mount first.
     mapReady()       promise for the tree load (replaces JCMap.ready).
     mapGrabSpot(id)  where the grab list sends you for map item id (replaces JCMap.grabSpot).
   Read-only snapshot (the Artifact export): window.JC_MAP_READONLY truthy, tree from window.JC_MAP. */
window.JcUI = window.JcUI || {};

(() => {
const { useState, useReducer, useEffect, useRef } = React;

const API = "/batch/api/batch/storage";
const WALK = ["right fridge", "left fridge", "keg fridge", "lowboy", "back rack", "left rack"];
// inline: key of the rename input open; adding: key of the "+ item/shelf" input open; sheet: the item form
const S = { tree: null, q: "", edit: false, err: "", loading: null, inline: null, adding: null, sheet: null, seq: 0 };
let reopen = null, dragged = false, chipCount = 0, mounted = null;
const subs = new Set();
const bump = () => subs.forEach((f) => { f(); });
const RO = () => !!window.JC_MAP_READONLY;

// ---- server ----
// A row added here is called "new-..." until the Hub has numbered it, and keeps that React key for good.
const made = {}, born = {};                   // "new-..." -> number, and back
const real = (id) => made[id] ?? id;
const keyOf = (id) => born[id] ?? id;
const num = (v) => (String(v).startsWith("new-") ? v : +v);
// Every map save goes in press order: apply draws it now, undo takes back only that press, and the tree is read again
// behind once it has landed. The snapshot never calls this.
function save(label, method, path, body, apply, undo, o) {
  S.err = "";
  window.hubSave(Object.assign({ item: "storage-map", label, url: API + path, method, body }, o, {
    apply: () => { apply(); paint(); },
    undo: () => { undo(); bump(); },
    done: (d) => { o?.done?.(d); read(); },
  }));
}
// The last copy first, then the live tree. Settles once there is a tree to draw, or none can be had.
let stop = null;
const read = () => new Promise((done) => {
  if (stop) stop();
  stop = window.hubRead(`${API}/tree`, (j, { kept, failed, error }) => {
    const got = j && (j.data.tree || j.data), was = JSON.stringify([S.tree, S.err]);
    if (got && !(kept && S.tree)) S.tree = got;
    S.err = failed ? `The map could not be read again: ${error}` : "";
    if (JSON.stringify([S.tree, S.err]) !== was) bump();   // not paint(): a read behind the screen leaves an open input alone
    done();
  });
});
const load = () => {
  if (S.tree || S.loading) return;
  if (RO()) { S.tree = window.JC_MAP; paint(); return; }   // snapshot: the embedded tree, nothing is ever sent
  const last = window.hubRead.last(`${API}/tree`);
  if (last) S.tree = last.data.data.tree || last.data.data;
  S.loading = read().finally(() => { S.loading = null; });
};
if (window.hubRead) window.hubRead.back(() => { if (S.tree && !RO()) read(); });
window.addEventListener("hub-reread", () => { if (S.tree && !RO()) read(); });
// every full repaint drops open inputs (map.js rebuilt the DOM), then reopens the "+" input after an add
function paint() {
  if (!subs.size) return;
  S.inline = null; S.adding = reopen; reopen = null; S.seq++;
  bump();
}

// ---- model ----
function places() { // every shelf with its fixture, area and readable label
  const out = [];
  S.tree.areas.forEach((a) => { a.units.forEach((u) => {
    const dup = S.tree.areas.some((b) => b !== a && b.units.some((v) => v.name && v.name === u.name));
    const uname = dup ? `${a.name} ${u.name.toLowerCase()}` : (u.name || a.name);
    const walk = (s, trail) => { const path = [...trail, s.name].filter(Boolean); out.push({ s, u, a, label: [uname, ...path].join(" · ") }); s.sections.forEach((c) => { walk(c, path); }); };
    u.sections.forEach((s) => { walk(s, []); });
  }); });
  return out;
}
const isBar = (x) => x.a.name === "Bar Room" && x.u.name === "Lowboy";
const stockPlaces = () => places().filter((x) => !isBar(x) && x.a.name !== "Discontinued" && x.a.name !== "Unlocated");
const placeOf = (id) => places().find((x) => x.s.items.some((i) => i.id === real(id)));
const labelOf = (sid) => { const x = sid && places().find((p) => p.s.id === real(sid)); return x ? x.label : ""; };
const walkRank = (u) => { const i = WALK.indexOf((u.name || "").toLowerCase()); return i < 0 ? 50 : i; };
const match = (it) => { const q = S.q.trim().toLowerCase(); return !q || it.text.toLowerCase().includes(q) || (it.note || "").toLowerCase().includes(q); };
const has = (s) => s.items.some(match) || s.sections.some(has);
const isUnit = (node) => !("items" in node);

// ---- changes to the tree, looked up again each time ----
const nodeOf = (kind, id) => {
  if (kind === "item") return placeOf(id)?.s.items.find((i) => i.id === real(id));
  if (kind === "unit") return S.tree.areas.flatMap((a) => a.units).find((u) => u.id === real(id));
  return places().find((x) => x.s.id === real(id))?.s;
};
function parentOf(sid) { // [kind, id] of what holds a shelf
  for (const u of S.tree.areas.flatMap((a) => a.units)) if (u.sections.some((s) => s.id === real(sid))) return ["unit", u.id];
  const p = places().find((x) => x.s.sections.some((s) => s.id === real(sid)));
  return p ? ["section", p.s.id] : null;
}
const take = (list, id) => { const i = list ? list.findIndex((x) => x.id === real(id)) : -1; return i < 0 ? null : list.splice(i, 1)[0]; };
function setField(kind, id, path, field, value, body, label) {
  const node = nodeOf(kind, id);
  if (!node) return;
  const was = node[field];
  const set = (v) => { const x = nodeOf(kind, id); if (x) x[field] = v; };
  save(label, "PUT", path, body, () => set(value), () => set(was), { again: true });
}
const rename = (kind, id, v) => {
  const field = kind === "item" ? "text" : "name";
  setField(kind, id, `/${kind}/${real(id)}`, field, v, { label: v }, `Rename ${nodeOf(kind, id)?.[field] || kind}`);
};
function delItem(id) {
  const at = placeOf(id);
  if (!at) return;
  const sid = at.s.id, i = at.s.items.findIndex((x) => x.id === real(id)), it = at.s.items[i];
  save(`Delete ${it.text}`, "DELETE", `/item/${real(id)}`, undefined,
    () => { take(placeOf(id)?.s.items, id); },
    () => { nodeOf("section", sid)?.items.splice(i, 0, it); });
}
function moveItem(id, to, before) {
  const at = placeOf(id);
  if (!at) return;
  const from = at.s.id, i = at.s.items.findIndex((x) => x.id === real(id)), name = at.s.items[i].text;
  const put = (sid, index) => {
    const src = placeOf(id), dst = nodeOf("section", sid);
    if (!src || !dst) return;
    const it = take(src.s.items, id);
    const n = index === undefined ? dst.items.findIndex((x) => x.id === real(before)) : index;
    dst.items.splice(n < 0 ? dst.items.length : n, 0, it);
  };
  save(`Move ${name}`, "POST", `/item/${real(id)}/reparent`, before == null ? { section_id: real(to) } : { section_id: real(to), before_id: real(before) },
    () => put(to), () => put(from, i));
}
function addNode(kind, parent, text) {
  const tmp = window.hubSave.newId(), pk = isUnit(parent) ? "unit" : "section", pid = parent.id;
  const list = () => { const x = nodeOf(pk, pid); return kind === "item" ? x?.items : x?.sections; };
  const fresh = () => (kind === "item" ? { id: tmp, text, note: "", refill: null } : { id: tmp, name: text, items: [], sections: [] });
  save(`Add ${text}`, "POST", `/${kind}`, { parent_id: real(pid), label: text },
    () => { list()?.push(fresh()); }, () => { take(list(), tmp); },
    { makes: tmp, done: (d) => {
      const x = nodeOf(kind === "item" ? "item" : "section", tmp), id = d.data.new_id;
      made[tmp] = id; born[id] = tmp;
      if (x) x.id = id;
      bump();
    } });
}

// ---- in-place editing ----
const openInline = (key) => { S.inline = key; bump(); };

// the rename input that takes the place of a name or chip text; Enter saves, Escape or no change repaints
function Inline({ value, commit, label }) {
  const ref = useRef(null), done = useRef(false);
  const [size, setSize] = useState(Math.max(6, value.length + 2));
  useEffect(() => { ref.current.focus(); ref.current.select(); }, []);
  const fin = (save) => {
    if (done.current) return; done.current = true;
    const v = ref.current.value.trim();
    if (save && v && v !== value) commit(v); else paint();
  };
  return <input ref={ref} className="jm-inline" defaultValue={value} aria-label={label || "Rename"} size={size}
    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); fin(true); } else if (e.key === "Escape") { e.preventDefault(); fin(false); } }}
    onInput={() => setSize(Math.max(6, ref.current.value.length + 2))}
    onBlur={() => fin(true)} />;
}
function nameEl(node, tag, cls, fallback) { // shelf or fixture name; click to rename in edit mode
  const txt = node.name || fallback || "";
  if (!S.edit) return txt ? React.createElement(tag, { className: cls }, txt) : null;
  const kind = isUnit(node) ? "unit" : "section", key = `n:${kind}:${keyOf(node.id)}`;
  if (S.inline === key) return <Inline key={key} value={node.name || ""} commit={(v) => rename(kind, node.id, v)} />;
  return <button type="button" className={`${cls} jm-named`} title="Rename" onClick={() => openInline(key)}>{txt || "Unnamed"}</button>;
}
function delShelf(s) {
  const n = s.items.length + s.sections.length;
  if (n && !confirm(`Delete ${s.name || "this shelf"} and the ${n} things on it?`)) return;
  const at = parentOf(s.id);
  if (!at) return;
  const held = () => nodeOf(at[0], at[1])?.sections;
  const i = held().findIndex((x) => x.id === real(s.id));
  save(`Delete ${s.name || "shelf"}`, "DELETE", `/section/${real(s.id)}`, undefined,
    () => { take(held(), s.id); }, () => { held()?.splice(i, 0, s); });
}
function shelfHead(s) {
  const n = nameEl(s, "span", "fa-shelf", "");
  if (!S.edit) return n;
  return <span className="jm-shead">{n}<button type="button" className="jm-x" title="Delete shelf" aria-label={`Delete shelf ${s.name || ""}`} onClick={() => delShelf(s)}>{"×"}</button></span>;
}
function chip(it, bar) {
  chipCount++;
  const from = bar ? labelOf(it.refill) : "";
  const tag = bar ? <span className={`jm-from${from ? "" : " fa-none"}`} title={from ? `refill from ${from}` : undefined}>{from || "refill spot not set"}</span> : null;
  const note = it.note ? <span className="jm-note">{it.note}</span> : null;
  if (!S.edit) return <span key={keyOf(it.id)} className="jm-item" data-item={it.id}><span className="jm-ctext">{it.text}</span>{note}{tag}</span>;
  const key = `i:${keyOf(it.id)}`;
  const t = S.inline === key
    ? <Inline key={key} value={it.text} label="Rename item" commit={(v) => rename("item", it.id, v)} />
    : <button type="button" className="jm-ctext" title="Rename" onClick={() => { if (!dragged) openInline(key); }}>{it.text}</button>;
  return <span key={keyOf(it.id)} className="jm-item jm-editing" data-item={it.id}>{t}
    <button type="button" className="jm-more" title="Shelf, refill and note" aria-label={`More for ${it.text}`} onClick={() => openSheet(it)}>{"⋯"}</button>
    <button type="button" className="jm-x" title="Delete" aria-label={`Delete ${it.text}`} onClick={() => delItem(it.id)}>{"×"}</button>
    {note}{tag}</span>;
}
// "+ item" / "+ shelf": Enter adds and reopens for the next one. parent is a section, or a unit for a top shelf.
function AddInline({ parent, word }) {
  const shelf = word === "shelf", key = `${keyOf(parent.id)}:${isUnit(parent) ? "u" : "s"}:${word || "item"}`;
  const ref = useRef(null), seq = S.seq, open = S.adding === key;
  useEffect(() => { if (open) ref.current.focus(); }, [open]);
  if (!open) return <button type="button" className={`jm-add${shelf ? " fa-addshelf" : ""}`} data-add={key} onClick={() => { S.adding = key; bump(); }}>{`+ ${word || "item"}`}</button>;
  return <input key={seq} ref={ref} className="jm-inline jm-addin" placeholder={shelf ? "Shelf name" : "Item name"} aria-label={`Add ${word || "item"}`}
    onKeyDown={(e) => {
      const inp = e.target;
      if (e.key === "Enter" && inp.value.trim()) {
        e.preventDefault(); reopen = key;
        const kind = shelf ? (isUnit(parent) ? "section" : "subsection") : "item";
        addNode(kind, parent, inp.value.trim());
      } else if (e.key === "Escape") inp.blur();
    }}
    onBlur={() => { if (S.seq === seq) { S.adding = null; bump(); } }} />;
}

// the full form behind the dots: name, shelf, refill spot (lowboy only), note
function openSheet(it) {
  const place = placeOf(it.id), bar = !!place && isBar(place);
  S.sheet = {
    it, place, bar,
    where: places().filter((x) => x.s.items.length || !x.s.sections.length).map((x) => ({ v: x.s.id, t: (x.a.name === "Bar Room" ? "Bar · " : `${x.a.name} · `) + x.label })),
    from: stockPlaces().map((x) => ({ v: x.s.id, t: x.label })),
  };
  bump();
}
function Sheet({ sh }) {
  const { it, place, bar } = sh;
  const d = useRef(null), nm = useRef(null), note = useRef(null), where = useRef(null), from = useRef(null);
  useEffect(() => { d.current.showModal(); nm.current.focus(); nm.current.select(); }, []);
  const close = () => { S.sheet = null; bump(); };
  const save = (e) => {
    e.preventDefault();
    const v = nm.current.value.trim(), n = note.current.value.trim();
    const fv = from.current ? from.current.value : "", wv = where.current.value;
    close();
    // label, note, refill, reparent: the queue sends them in this order
    const to = num(wv), back = fv ? num(fv) : null;
    if (v && v !== it.text) rename("item", it.id, v);
    if (n !== (it.note || "")) setField("item", it.id, `/item/${real(it.id)}/note`, "note", n, { note: n }, `Note for ${v || it.text}`);
    if (bar && real(back) !== real(it.refill || null)) setField("item", it.id, `/item/${real(it.id)}/refill`, "refill", back, { section_id: real(back) }, `Refill spot for ${v || it.text}`);
    if (place && real(to) !== real(place.s.id)) moveItem(it.id, to);
  };
  return ReactDOM.createPortal(
    <dialog ref={d} className="jm-sheet" onClose={() => { if (S.sheet === sh) close(); }}>
      <form className="jm-form" onSubmit={save}>
        <h3 className="jm-title">Edit item</h3>
        <label className="jm-lab">Name<input ref={nm} className="jm-in" defaultValue={it.text} aria-label="Name" /></label>
        <label className="jm-lab">Shelf<select ref={where} className="jm-in" aria-label="Shelf" defaultValue={place ? place.s.id : undefined}>
          {sh.where.map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}</select></label>
        {bar ? <label className="jm-lab">Refill from<select ref={from} className="jm-in" aria-label="Refill from" defaultValue={it.refill || ""}>
          <option value="">Not set</option>{sh.from.map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}</select></label> : null}
        <label className="jm-lab">Note<input ref={note} className="jm-in" defaultValue={it.note || ""} placeholder="Note (optional)" aria-label="Note" /></label>
        <div className="jm-acts">
          <button type="button" className="jm-del" onClick={() => { close(); delItem(it.id); }}>Delete</button>
          <button type="button" className="jm-cancel" onClick={close}>Cancel</button>
          <button type="submit" className="jm-save">Save</button>
        </div>
      </form>
    </dialog>, document.body);
}

// ---- fridge doors ----
function shelf(s, depth, bar) {
  if (!S.edit && !has(s)) return null;
  const head = shelfHead(s);
  return <div key={keyOf(s.id)} className={`fa-band d${Math.min(depth, 2)}`}>
    {head}
    <div className="jm-items" data-drop={s.id}>
      {s.items.filter(match).map((it) => chip(it, bar))}
      {S.edit ? <AddInline parent={s} /> : null}
    </div>
    {s.sections.map((c) => shelf(c, depth + 1, bar))}
    {S.edit && depth === 0 && s.sections.length ? <AddInline parent={s} word="shelf" /> : null}
  </div>;
}
// holder: a unit, or a lowboy fridge (a section) whose shelves are its sub-sections
function door(holder, label, bar, kicker, key) {
  const own = holder.sections.length ? holder.sections : [holder];
  const secs = own.map((s) => shelf(s, 0, bar)).filter(Boolean);
  if (!secs.length && !S.edit) return null;
  const title = S.edit ? nameEl(holder, "span", "fa-title", label) : <span className="fa-title">{label}</span>;
  const total = (function c(s) { return s.items.length + s.sections.reduce((a, x) => a + c(x), 0); });
  const count = isUnit(holder) ? holder.sections.reduce((a, s) => a + total(s), 0) : total(holder);
  return <section key={key} className="fa-door">
    <h4 className="fa-name"><span className="fa-namewrap">{kicker ? <span className="fa-kicker">{kicker}</span> : null}{title}</span><span className="sec-count">{count}</span></h4>
    {secs}{S.edit ? <AddInline parent={holder} word="shelf" /> : null}
  </section>;
}

function MapBody() {
  const ro = RO();
  chipCount = 0;
  const kids = [
    <header key="head" className="tab-head"><h2>The map</h2></header>,
    <div key="ctl" className="controls jm-head">
      <input className="search jm-search" type="search" placeholder="Find an item" value={S.q}
        onChange={(e) => { S.q = e.target.value; paint(); }} />
      {ro ? null : <button className="jm-edit-toggle" type="button" aria-pressed={S.edit ? "true" : "false"} onClick={() => { S.edit = !S.edit; paint(); }}>{S.edit ? "Done" : "Edit"}</button>}
    </div>,
  ];
  if (S.err) kids.push(<p key="err" className="jm-err" role="alert">{S.err}</p>);
  if (!S.tree) { kids.push(<p key="load" className="empty">{S.err ? "" : "Loading the map…"}</p>); return kids; }
  const bar = S.tree.areas.find((a) => a.name === "Bar Room");
  const lb = bar?.units.find((u) => u.name === "Lowboy");
  if (lb) {
    const g = lb.sections.map((f) => door(f, f.name, true, "Lowboy", f.id)).filter(Boolean);
    if (g.length) kids.push(<h3 key="lbh" className="area-head">Bar lowboy</h3>, <div key="lbg" className="fa-grid">{g}</div>);
  }
  S.tree.areas.forEach((a, ai) => {
    const units = a.units.filter((u) => u !== lb).sort((x, y) => walkRank(x) - walkRank(y));
    const g = units.map((u) => door(u, u.name || `Loose in ${a.name}`, false, undefined, u.id)).filter(Boolean);
    if (g.length) kids.push(<h3 key={`ah${ai}`} className="area-head">{a.name}</h3>, <div key={`ag${ai}`} className="fa-grid">{g}</div>);
  });
  if (S.q.trim() && !chipCount) kids.push(<p key="none" className="empty">Nothing matches.</p>);
  return kids;
}

function MapView() {
  const [, tick] = useReducer((n) => n + 1, 0);
  useState(load);                          // before the first draw, so a last copy is in it
  useEffect(() => { subs.add(tick); tick(); load(); return () => { subs.delete(tick); }; }, []);
  return <div className="jm-host"><div className={`jm-root${S.edit ? " is-edit" : ""}`}>{MapBody()}</div>{S.sheet ? <Sheet key={keyOf(S.sheet.it.id)} sh={S.sheet} /> : null}</div>;
}

// ---- drag: mouse after 6px, touch after a 300ms hold so a swipe still scrolls ----
let drag = null, press = null;
function begin(src, x, y) {
  const r = src.getBoundingClientRect(), g = src.cloneNode(true);
  g.classList.add("jm-ghost"); g.style.cssText = `position:fixed;left:0;top:0;margin:0;pointer-events:none;z-index:9999;width:${r.width}px`;
  document.body.append(g);
  drag = { id: num(src.dataset.item), src, g, dx: x - r.left, dy: y - r.top, over: null, before: null, v: 0, raf: 0 };
  src.classList.add("jm-dragging"); document.documentElement.classList.add("jm-is-dragging");
  track(x, y);
}
function track(x, y) {
  drag.g.style.transform = `translate(${x - drag.dx}px,${y - drag.dy}px) rotate(-2deg)`;
  const hit = document.elementFromPoint(x, y), zone = hit?.closest("[data-drop]"), bef = hit?.closest("[data-item]");
  document.querySelectorAll(".jm-over,.jm-before").forEach((n) => { n.classList.remove("jm-over", "jm-before"); });
  drag.over = zone; drag.before = null;
  if (zone) { zone.classList.add("jm-over"); if (bef && zone.contains(bef) && bef !== drag.src) { bef.classList.add("jm-before"); drag.before = num(bef.dataset.item); } }
  drag.v = y < 70 ? -14 : y > innerHeight - 70 ? 14 : 0;
  if (drag.v && !drag.raf) { const tick = () => { if (!drag?.v) { if (drag) drag.raf = 0; return; } scrollBy(0, drag.v); drag.raf = requestAnimationFrame(tick); }; drag.raf = requestAnimationFrame(tick); }
}
function finish(cancel) {
  const d = drag; drag = null; if (!d) return;
  d.g.remove(); d.src.classList.remove("jm-dragging"); document.documentElement.classList.remove("jm-is-dragging");
  document.querySelectorAll(".jm-over,.jm-before").forEach((n) => { n.classList.remove("jm-over", "jm-before"); });
  dragged = true; setTimeout(() => { dragged = false; }, 50);
  if (cancel || !d.over) return;
  const to = num(d.over.dataset.drop), at = placeOf(d.id);
  if (at && at.s.id === real(to) && d.before == null && at.s.items[at.s.items.length - 1].id === real(d.id)) return; // dropped where it already is
  moveItem(d.id, to, d.before);
}
// document-level, attached once at script load like map.js; inert unless the press lands on a .jm-root item
document.addEventListener("pointerdown", (e) => {
  if (RO()) return; // snapshot: no drag
  const src = e.target.closest(".jm-root [data-item]");
  if (!src || e.button > 0 || e.target.closest(".jm-x,.jm-more,input,select,dialog")) return;
  press = { src, x: e.clientX, y: e.clientY, touch: e.pointerType !== "mouse", t: 0 };
  if (press.touch) press.t = setTimeout(() => { if (press) { const p = press; press = null; begin(p.src, p.x, p.y); if (navigator.vibrate) navigator.vibrate(10); } }, 300);
});
document.addEventListener("pointermove", (e) => {
  if (drag) { track(e.clientX, e.clientY); return; }
  if (!press) return;
  if (Math.abs(e.clientX - press.x) + Math.abs(e.clientY - press.y) <= 6) return;
  if (press.touch) { clearTimeout(press.t); press = null; return; }
  const p = press; press = null; begin(p.src, e.clientX, e.clientY);
});
document.addEventListener("pointerup", () => { if (press) clearTimeout(press.t); press = null; if (drag) finish(false); });
document.addEventListener("pointercancel", () => { if (press) clearTimeout(press.t); press = null; finish(true); });
document.addEventListener("touchmove", (e) => { if (drag) e.preventDefault(); }, { passive: false });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && drag) finish(true); });
document.addEventListener("click", (e) => { if (dragged) { e.preventDefault(); e.stopPropagation(); } }, true);

window.JcUI.Map = MapView;
// vanilla board: append a host to root and mount synchronously (map.js painted synchronously too)
window.JcUI.mountMap = (root) => {
  if (mounted) { mounted.unmount(); mounted = null; }
  const host = document.createElement("div");
  host.style.display = "contents"; // wrapper only; MapView draws the .jm-host
  root.append(host);
  mounted = ReactDOM.createRoot(host);
  ReactDOM.flushSync(() => mounted.render(<MapView />));
};
// where the grab list sends you for map item `id`: a bar lowboy item's refill shelf when
// set, else the shelf the item sits on; "" until the tree loads or when the id is gone
window.JcUI.mapReady = () => { load(); return S.loading || Promise.resolve(); };
window.JcUI.mapGrabSpot = (id) => {
  if (!S.tree || !id) return "";
  const x = placeOf(id); if (!x) return "";
  const it = x.s.items.find((i) => i.id === real(id));
  return (isBar(x) && it.refill && labelOf(it.refill)) || x.label;
};
})();
