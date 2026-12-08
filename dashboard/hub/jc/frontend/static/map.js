/* J&Co storage map: the Map tab of /jc/. Picked on Workbench 2026-11-12 (set jc-map-rework,
   "Fridge doors with shelves as bands", note "don't force two columns to the same height").
   Every fixture is drawn like its door with its shelves as bands of chips, in packed columns.
   Reads and writes work.db through /batch/api/batch/storage/*; every write returns the
   whole tree and the map repaints from it. barback.html's renderMap calls JCMap.render. */
(function () {
  const API = "/batch/api/batch/storage";
  const WALK = ["right fridge", "left fridge", "keg fridge", "lowboy", "back rack", "left rack"];
  const S = { tree: null, q: "", edit: false, err: "", loading: null };
  let host = null, reopen = null, dragged = false;

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "text") n.textContent = v; else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? "" : v);
    }
    kids.flat().forEach((c) => c != null && c !== "" && n.append(c.nodeType ? c : document.createTextNode(c)));
    return n;
  }

  // ---- server ----
  async function call(method, path, body) {
    S.err = "";
    try {
      const r = await fetch(API + path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json();
      if (!r.ok || j.status !== "ok") throw new Error(j.message || j.error || r.status);
      S.tree = j.data.tree || j.data;
      return j.data;
    } catch (e) {
      S.err = "Not saved: " + e.message + ". The map below is what is stored.";
      if (method !== "GET") await call("GET", "/tree").catch(() => {});
    } finally { paint(); }
  }
  const load = () => { if (!S.tree && !S.loading) S.loading = call("GET", "/tree").finally(() => { S.loading = null; }); };

  // ---- model ----
  function places() { // every shelf with its fixture, area and readable label
    const out = [];
    S.tree.areas.forEach((a) => a.units.forEach((u) => {
      const dup = S.tree.areas.some((b) => b !== a && b.units.some((v) => v.name && v.name === u.name));
      const uname = dup ? a.name + " " + u.name.toLowerCase() : (u.name || a.name);
      const walk = (s, trail) => { const path = [...trail, s.name].filter(Boolean); out.push({ s, u, a, label: [uname, ...path].join(" · ") }); s.sections.forEach((c) => walk(c, path)); };
      u.sections.forEach((s) => walk(s, []));
    }));
    return out;
  }
  const isBar = (x) => x.a.name === "Bar Room" && x.u.name === "Lowboy";
  const stockPlaces = () => places().filter((x) => !isBar(x) && x.a.name !== "Discontinued" && x.a.name !== "Unlocated");
  const placeOf = (id) => places().find((x) => x.s.items.some((i) => i.id === id));
  const labelOf = (sid) => { const x = sid && places().find((p) => p.s.id === sid); return x ? x.label : ""; };
  const walkRank = (u) => { const i = WALK.indexOf((u.name || "").toLowerCase()); return i < 0 ? 50 : i; };
  const match = (it) => !S.q || it.text.toLowerCase().includes(S.q) || (it.note || "").toLowerCase().includes(S.q);
  const has = (s) => s.items.some(match) || s.sections.some(has);
  const isUnit = (node) => !("items" in node);

  // ---- in-place editing ----
  function inline(node, value, commit, label) {
    const inp = el("input", { class: "jm-inline", value, "aria-label": label || "Rename", size: Math.max(6, value.length + 2) });
    let done = false;
    const fin = (save) => { if (done) return; done = true; const v = inp.value.trim(); if (save && v && v !== value) commit(v); else paint(); };
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); fin(true); } else if (e.key === "Escape") { e.preventDefault(); fin(false); } });
    inp.addEventListener("input", () => { inp.size = Math.max(6, inp.value.length + 2); });
    inp.addEventListener("blur", () => fin(true));
    node.replaceWith(inp); inp.focus(); inp.select();
  }
  function name(node, tag, cls, fallback) { // shelf or fixture name; click to rename in edit mode
    const txt = node.name || fallback || "";
    if (!S.edit) return txt ? el(tag, { class: cls, text: txt }) : null;
    const b = el("button", { type: "button", class: cls + " jm-named", title: "Rename" }, txt || "Unnamed");
    b.addEventListener("click", () => inline(b, node.name || "", (v) => call("PUT", "/" + (isUnit(node) ? "unit" : "section") + "/" + node.id, { label: v })));
    return b;
  }
  function delShelf(s) {
    const n = s.items.length + s.sections.length;
    if (n && !confirm("Delete " + (s.name || "this shelf") + " and the " + n + " things on it?")) return;
    call("DELETE", "/section/" + s.id);
  }
  function shelfHead(s) {
    const n = name(s, "span", "fa-shelf", "");
    if (!S.edit) return n;
    return el("span", { class: "jm-shead" }, n, el("button", { type: "button", class: "jm-x", title: "Delete shelf", "aria-label": "Delete shelf " + (s.name || ""), onclick: () => delShelf(s) }, "×"));
  }
  function chip(it, bar) {
    const from = bar ? labelOf(it.refill) : "";
    const tag = bar ? el("span", { class: "jm-from" + (from ? "" : " fa-none"), text: from ? "from " + from : "refill spot not set" }) : null;
    const note = it.note ? el("span", { class: "jm-note", text: it.note }) : null;
    if (!S.edit) return el("span", { class: "fa-chip", "data-item": it.id }, el("span", { class: "jm-ctext", text: it.text }), note, tag);
    const t = el("button", { type: "button", class: "jm-ctext", title: "Rename" }, it.text);
    t.addEventListener("click", () => { if (!dragged) inline(t, it.text, (v) => call("PUT", "/item/" + it.id, { label: v }), "Rename item"); });
    return el("span", { class: "fa-chip jm-editing", "data-item": it.id }, t,
      el("button", { type: "button", class: "jm-more", title: "Shelf, refill and note", "aria-label": "More for " + it.text, onclick: () => editItem(it) }, "⋯"),
      el("button", { type: "button", class: "jm-x", title: "Delete", "aria-label": "Delete " + it.text, onclick: () => call("DELETE", "/item/" + it.id) }, "×"),
      note, tag);
  }
  // "+ item" / "+ shelf": Enter adds and reopens for the next one. parent is a section, or a unit for a top shelf.
  function addInline(parent, word) {
    const shelf = word === "shelf", key = parent.id + ":" + (isUnit(parent) ? "u" : "s") + ":" + (word || "item");
    const b = el("button", { type: "button", class: "jm-add" + (shelf ? " fa-addshelf" : ""), "data-add": key }, "+ " + (word || "item"));
    const open = () => {
      const inp = el("input", { class: "jm-inline jm-addin", placeholder: shelf ? "Shelf name" : "Item name", "aria-label": "Add " + (word || "item") });
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && inp.value.trim()) {
          e.preventDefault(); reopen = key;
          const kind = shelf ? (isUnit(parent) ? "section" : "subsection") : "item";
          call("POST", "/" + kind, { parent_id: parent.id, label: inp.value.trim() });
        } else if (e.key === "Escape") inp.blur();
      });
      inp.addEventListener("blur", () => { if (inp.isConnected) inp.replaceWith(b); });
      b.replaceWith(inp); inp.focus();
    };
    b.addEventListener("click", open); b._open = open;
    return b;
  }
  // the full form behind ⋯: name, shelf, refill spot (lowboy only), note
  function editItem(it) {
    const place = placeOf(it.id), bar = place && isBar(place);
    const d = el("dialog", { class: "jm-sheet" });
    const nm = el("input", { class: "jm-in", value: it.text, "aria-label": "Name" });
    const note = el("input", { class: "jm-in", value: it.note || "", placeholder: "Note (optional)", "aria-label": "Note" });
    const where = el("select", { class: "jm-in", "aria-label": "Shelf" }, places().filter((x) => x.s.items.length || !x.s.sections.length).map((x) => el("option", { value: x.s.id, selected: place && x.s.id === place.s.id, text: (x.a.name === "Bar Room" ? "Bar · " : x.a.name + " · ") + x.label })));
    const from = el("select", { class: "jm-in", "aria-label": "Refill from" }, el("option", { value: "", text: "Not set" }), stockPlaces().map((x) => el("option", { value: x.s.id, selected: it.refill === x.s.id, text: x.label })));
    const close = () => { d.close(); d.remove(); };
    const save = async (e) => {
      e.preventDefault(); close();
      const v = nm.value.trim(), n = note.value.trim();
      if (v && v !== it.text) await call("PUT", "/item/" + it.id, { label: v });
      if (n !== (it.note || "")) await call("PUT", "/item/" + it.id + "/note", { note: n });
      if (bar && (+from.value || null) !== (it.refill || null)) await call("PUT", "/item/" + it.id + "/refill", { section_id: +from.value || null });
      if (place && +where.value !== place.s.id) await call("POST", "/item/" + it.id + "/reparent", { section_id: +where.value });
    };
    d.append(el("form", { class: "jm-form", onsubmit: save },
      el("h3", { class: "jm-title", text: "Edit item" }),
      el("label", { class: "jm-lab" }, "Name", nm),
      el("label", { class: "jm-lab" }, "Shelf", where),
      bar ? el("label", { class: "jm-lab" }, "Refill from", from) : null,
      el("label", { class: "jm-lab" }, "Note", note),
      el("div", { class: "jm-acts" },
        el("button", { type: "button", class: "jm-del", onclick: () => { close(); call("DELETE", "/item/" + it.id); } }, "Delete"),
        el("button", { type: "button", class: "jm-cancel", onclick: close }, "Cancel"),
        el("button", { type: "submit", class: "jm-save" }, "Save"))));
    document.body.append(d); d.showModal(); nm.focus(); nm.select();
  }

  // ---- fridge doors ----
  function shelf(s, depth, bar) {
    if (!S.edit && !has(s)) return null;
    const band = el("div", { class: "fa-band d" + Math.min(depth, 2) });
    const head = shelfHead(s);
    if (head) band.append(head);
    const wall = el("div", { class: "fa-chips", "data-drop": s.id });
    s.items.filter(match).forEach((it) => wall.append(chip(it, bar)));
    if (S.edit) wall.append(addInline(s));
    band.append(wall);
    s.sections.forEach((c) => { const n = shelf(c, depth + 1, bar); if (n) band.append(n); });
    if (S.edit && depth === 0 && s.sections.length) band.append(addInline(s, "shelf"));
    return band;
  }
  // holder: a unit, or a lowboy fridge (a section) whose shelves are its sub-sections
  function door(holder, label, bar, kicker) {
    const own = holder.sections.length ? holder.sections : [holder];
    const secs = own.map((s) => shelf(s, 0, bar)).filter(Boolean);
    if (!secs.length && !S.edit) return null;
    const title = S.edit ? name(holder, "span", "fa-title", label) : el("span", { class: "fa-title", text: label });
    const total = (function c(s) { return s.items.length + s.sections.reduce((a, x) => a + c(x), 0); });
    const count = isUnit(holder) ? holder.sections.reduce((a, s) => a + total(s), 0) : total(holder);
    return el("section", { class: "fa-door" },
      el("h4", { class: "fa-name" }, el("span", { class: "fa-namewrap" }, kicker ? el("span", { class: "fa-kicker", text: kicker }) : null, title), el("span", { class: "sec-count", text: count })),
      ...secs, S.edit ? addInline(holder, "shelf") : null);
  }
  function render(root) {
    root.append(el("header", { class: "tab-head" }, el("h2", { text: "The map" }), el("p", { class: "lede", text: "Each fixture drawn like its door, top shelf first. Drag a chip to move it; Edit to rename, add or delete in place." })));
    const search = el("input", { class: "search jm-search", type: "search", placeholder: "Find an item", value: S.q, oninput: (e) => { S.q = e.target.value.trim().toLowerCase(); paint(); const n = host.querySelector(".jm-search"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); } });
    root.append(el("div", { class: "controls jm-head" }, search, el("button", { class: "jm-edit-toggle", type: "button", "aria-pressed": S.edit ? "true" : "false", onclick: () => { S.edit = !S.edit; paint(); } }, S.edit ? "Done" : "Edit")));
    if (S.err) root.append(el("p", { class: "jm-err", role: "alert", text: S.err }));
    if (!S.tree) { root.append(el("p", { class: "empty", text: S.err ? "" : "Loading the map…" })); return; }
    const bar = S.tree.areas.find((a) => a.name === "Bar Room");
    const lb = bar && bar.units.find((u) => u.name === "Lowboy");
    if (lb) {
      const g = el("div", { class: "fa-grid" }, lb.sections.map((f) => door(f, f.name, true, "Lowboy")).filter(Boolean));
      if (g.children.length) root.append(el("h3", { class: "area-head", text: "Bar lowboy" }), g);
    }
    S.tree.areas.forEach((a) => {
      const units = a.units.filter((u) => u !== lb).sort((x, y) => walkRank(x) - walkRank(y));
      const g = el("div", { class: "fa-grid" }, units.map((u) => door(u, u.name || "Loose in " + a.name, false)).filter(Boolean));
      if (g.children.length) root.append(el("h3", { class: "area-head", text: a.name }), g);
    });
    if (S.q && !root.querySelector(".fa-chip")) root.append(el("p", { class: "empty", text: "Nothing matches." }));
  }
  function paint() {
    if (!host || !host.isConnected) return;
    const y = scrollY, root = el("div", { class: "jm-root" + (S.edit ? " is-edit" : "") });
    render(root);
    host.replaceChildren(root);
    scrollTo(0, y);
    if (reopen) { const b = host.querySelector('[data-add="' + reopen + '"]'); reopen = null; if (b) b._open(); }
  }

  // ---- drag: mouse after 6px, touch after a 300ms hold so a swipe still scrolls ----
  let drag = null, press = null;
  function begin(src, x, y) {
    const r = src.getBoundingClientRect(), g = src.cloneNode(true);
    g.classList.add("jm-ghost"); g.style.cssText = "position:fixed;left:0;top:0;margin:0;pointer-events:none;z-index:9999;width:" + r.width + "px";
    document.body.append(g);
    drag = { id: +src.dataset.item, src, g, dx: x - r.left, dy: y - r.top, over: null, before: null, v: 0, raf: 0 };
    src.classList.add("jm-dragging"); document.documentElement.classList.add("jm-is-dragging");
    track(x, y);
  }
  function track(x, y) {
    drag.g.style.transform = "translate(" + (x - drag.dx) + "px," + (y - drag.dy) + "px) rotate(-2deg)";
    const hit = document.elementFromPoint(x, y), zone = hit && hit.closest("[data-drop]"), bef = hit && hit.closest("[data-item]");
    document.querySelectorAll(".jm-over,.jm-before").forEach((n) => n.classList.remove("jm-over", "jm-before"));
    drag.over = zone; drag.before = null;
    if (zone) { zone.classList.add("jm-over"); if (bef && zone.contains(bef) && bef !== drag.src) { bef.classList.add("jm-before"); drag.before = +bef.dataset.item; } }
    drag.v = y < 70 ? -14 : y > innerHeight - 70 ? 14 : 0;
    if (drag.v && !drag.raf) { const tick = () => { if (!drag || !drag.v) { if (drag) drag.raf = 0; return; } scrollBy(0, drag.v); drag.raf = requestAnimationFrame(tick); }; drag.raf = requestAnimationFrame(tick); }
  }
  function finish(cancel) {
    const d = drag; drag = null; if (!d) return;
    d.g.remove(); d.src.classList.remove("jm-dragging"); document.documentElement.classList.remove("jm-is-dragging");
    document.querySelectorAll(".jm-over,.jm-before").forEach((n) => n.classList.remove("jm-over", "jm-before"));
    dragged = true; setTimeout(() => { dragged = false; }, 50);
    if (cancel || !d.over) return;
    const to = +d.over.dataset.drop, at = placeOf(d.id);
    if (at && at.s.id === to && d.before == null && at.s.items[at.s.items.length - 1].id === d.id) return; // dropped where it already is
    call("POST", "/item/" + d.id + "/reparent", d.before != null ? { section_id: to, before_id: d.before } : { section_id: to });
  }
  document.addEventListener("pointerdown", (e) => {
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

  window.JCMap = {
    render(root) { host = el("div", { class: "jm-host" }); root.append(host); paint(); load(); },
    // where the grab list sends you for map item `id`: a bar lowboy item's refill shelf when
    // set, else the shelf the item sits on; "" until the tree loads or when the id is gone
    ready() { load(); return S.loading || Promise.resolve(); },
    grabSpot(id) {
      if (!S.tree || !id) return "";
      const x = placeOf(id); if (!x) return "";
      const it = x.s.items.find((i) => i.id === id);
      return (isBar(x) && it.refill && labelOf(it.refill)) || x.label;
    },
  };
})();
