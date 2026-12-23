/* Clash timeline drag (mark 2026-11-11-045146 #1, Workbench pick B: insertion line). Vanilla JS, loaded after clash.jsx. */
/* Clash timeline drag engine (mark 2026-11-11-045146 #1). Pointer events replace native HTML5 drag, so the
   browser's square snapshot never shows and touch works (hold to lift). A drop PLACES the item on the row under
   the pointer: after the bar whose middle it passed (or first on the row), and whatever followed that bar now
   follows it, so a row's chain grows without limit. At the far right of a row with items past the view it goes last.
   The server keeps the row (queue_item pins, clash migration 008). Each option sets window.cxDragLook = {start, move, end} for how the drag looks.
   window.cxDragDry (Workbench previews): drops are planned on the server and drawn, never saved.
   Kept with aim() and the bar ghost: the old clash-timeline-drag previews are live frames of this page and set it. */
(() => {
  if (window.cxDragOn) return;
  window.cxDragOn = true;
  const css = document.createElement("style");
  css.textContent = ".cx-q,.cx-tile[data-tile]{touch-action:pan-y;-webkit-user-select:none;user-select:none}" +
    ".cxd-ghost{position:fixed;left:0;top:0;z-index:9999;pointer-events:none;margin:0;will-change:transform}" +
    "body.cxd-on,body.cxd-on *{cursor:grabbing!important}.cxd-src{opacity:.3;transition:opacity .15s}";
  document.head.appendChild(css);
  const C = () => window.cxClash;
  const look = () => window.cxDragLook || {};
  const dur = (s) => { s = Math.max(0, Math.round(s)); const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`; };
  const when = (t) => new Date(t).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
  let d = null, seq = 0;

  document.addEventListener("dragstart", (e) => { if (e.target.closest?.(".cx-q,.cx-tile")) e.preventDefault(); }, true);
  document.addEventListener("touchmove", (e) => { if (d?.live) e.preventDefault(); }, { passive: false });

  document.addEventListener("pointerdown", (e) => {
    if (e.button || d || !C()) return;
    const bar = e.target.closest(".cx-q[data-qid]"), tile = !bar && e.target.closest(".cx-tile[data-tile]");
    // a tile's Start is a tap; a press on a bar's x may still become a drag (the click after a drag is swallowed in finish), mark 061540 #1
    if (!bar && !tile || e.target.closest("button:not(.cx-qx), select, input")) return;  // a tile's level picker is a tap too (mark 223241 #4)
    const v = C().v, src = bar || tile;
    let item;
    if (bar) item = (v.queue || []).find((x) => String(x.id) === bar.dataset.qid);
    else {
      const t = JSON.parse(tile.dataset.tile), w = (v.wall || []).find((x) => x.data_id === t.data_id && x.level === t.level);
      if (!w?.next) return;
      item = { id: -(Date.now() % 1e9) - 1, data_id: t.data_id, from_level: t.level, name: w.name, secs: w.next.secs, resource: w.next.resource, facility: t.facility, add: true };
    }
    if (!item) return;
    d = { src, item, bar: !!bar, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, live: false, touch: e.pointerType === "touch", pid: e.pointerId };
    if (d.touch) d.hold = setTimeout(() => d && lift(), 280);
  }, true);

  window.addEventListener("pointermove", (e) => {
    if (!d || e.pointerId !== d.pid) return;
    d.x = e.clientX; d.y = e.clientY;
    if (!d.live) {
      if (Math.hypot(d.x - d.x0, d.y - d.y0) < 6) return;
      if (d.touch) return quit(); // a touch that moves before the hold is a scroll
      lift();
    }
    track();
  });
  window.addEventListener("pointerup", (e) => { if (d && e.pointerId === d.pid) drop(); });
  window.addEventListener("pointercancel", (e) => { if (d && e.pointerId === d.pid) { if (d.live) finish(false); else quit(); } });
  window.addEventListener("keydown", (e) => { if (e.key === "Escape" && d && d.live) finish(false, true); });

  function quit() { clearTimeout(d?.hold); d = null; }

  function lift() {
    clearTimeout(d.hold);
    d.live = true;
    d.rect = d.src.getBoundingClientRect();
    d.grab = { x: d.x0 - d.rect.left, y: d.y0 - d.rect.top };
    d.scroller = d.src.closest(".gaming-body") || document.scrollingElement;
    document.body.classList.add("cxd-on");
    d.src.classList.add("cxd-src");
    if (look().start) look().start(d, kit);
    if (navigator.vibrate && d.touch) navigator.vibrate(8);
    d.raf = requestAnimationFrame(tick);
  }

  function tick() { // edge scroll: a card far below can travel up to the timeline
    if (!d?.live) return;
    const r = d.scroller.getBoundingClientRect ? d.scroller.getBoundingClientRect() : { top: 0, bottom: innerHeight };
    const top = Math.max(r.top, 0), bot = Math.min(r.bottom, innerHeight), edge = 70;
    const dy = d.y < top + edge ? -(top + edge - d.y) : d.y > bot - edge ? d.y - (bot - edge) : 0;
    if (dy) { d.scroller.scrollTop += dy * 0.35; track(); }
    d.raf = requestAnimationFrame(tick);
  }

  // where the pointer is: a row of the item's kind, and which bar on that row it would follow
  function track() {
    const v = C().v, g = document.querySelector(".cx-gantt[data-span]");
    const now = g?.dataset.t0 ? +g.dataset.t0 : Date.parse(v.now); // the left edge, once the timeline is dragged later (mark 062119 #1)
    const tr = document.elementsFromPoint(d.x, d.y).map((el) => el.closest?.(".cx-track[data-fac]")).find(Boolean);
    const fac = d.item.facility || (tr?.dataset.fac);
    d.track = tr && tr.dataset.fac === fac ? tr : null;
    d.wrong = !!tr && !d.track;
    d.after = null; d.pin = null; d.ids = null;
    if (d.track && g) {
      const r = d.track.getBoundingClientRect(), span = +g.dataset.span, end = now + span * 1000;
      const ax = look().aim ? look().aim(d) : d.x; // an option that snaps (pads) says which x it means
      d.frac = Math.min(1, Math.max(0, (ax - r.left) / r.width));
      d.t = now + d.frac * span * 1000;
      d.lane = +d.track.dataset.lane || 0;
      const row = (v.queue || []).filter((x) => x.id !== d.item.id && x.facility === fac && (x.lane || 0) === d.lane)
        .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
      d.hidden = row.filter((x) => Date.parse(x.start) >= end).length;
      const mid = (x) => (Date.parse(x.start) + Math.min(Date.parse(x.end), end)) / 2; // the middle of what shows
      d.after = d.hidden && ax >= r.right - 28 ? row[row.length - 1] // the row's end, items past the view: last in the chain
        : [...row].reverse().find((x) => Date.parse(x.start) < end && mid(x) <= d.t) || null;
      d.pin = d.after ? { id: d.item.id, after: d.after.id } : { id: d.item.id, lane: d.lane };
      d.ids = (v.queue || []).map((x) => x.id).filter((i) => i !== d.item.id).concat(d.item.id);
      d.changed = true;
    }
    if (look().move) look().move(d, kit);
  }

  function drop() {
    if (!d.live) return quit();
    finish(!!d.ids);
  }

  async function finish(ok, held) { // held: Escape, the button is still down
    const s = d; d = null;
    cancelAnimationFrame(s.raf);
    document.body.classList.remove("cxd-on");
    // the click a mouse release makes is not a tap; a touch makes none, so the block comes off right after the release
    const eat = (e) => { e.stopPropagation(); e.preventDefault(); }, free = () => setTimeout(() => removeEventListener("click", eat, true), 50);
    addEventListener("click", eat, true);
    if (held) addEventListener("pointerup", free, { once: true }); else free();
    setTimeout(() => s.src.classList.remove("cxd-src"), ok ? 400 : 0);
    let final = null;
    if (ok && s.changed) {
      try { final = await commit(s); } catch (e) { ok = false; C().fail(e); } // only a preview's plan can fail here; a refused save puts itself back
    }
    s.final = final;
    if (look().end) look().end(s, kit, ok, final); else kit.land(s.ghost, ok ? s.item.id : null, s);
  }

  const dry = { pins: [] }; // a preview saves nothing, so each plan replays the drops made so far
  const body = (s, c) => {
    const adds = (c.v.queue || []).filter((x) => x.id < 0).map((x) => ({ id: x.id, data_id: x.data_id, from_level: x.from_level }));
    if (s.item.add) adds.push({ id: s.item.id, data_id: s.item.data_id, from_level: s.item.from_level });
    return { tag: c.tag, ids: s.ids, adds, pins: dry.pins.concat([s.pin]) };
  };

  async function commit(s) {
    const c = C();
    if (window.cxDragDry) {
      const r = await api("POST", "/clash/api/queue/plan", body(s, c));
      dry.pins.push(s.pin);
      c.setQueue(r.queue);
      return r.queue;
    }
    s.item.id = c.drop(s.item, s.ids, s.pin);
    return [{ id: s.item.id, facility: s.item.facility, lane: s.lane }];
  }

  // what an option needs to draw with
  const kit = {
    dur, when,
    plan: (s) => { // the queue as this drop would make it, from the server's own scheduler (latest wins)
      const n = ++seq;
      const b = body(s, C()), id = (i) => real(i);
      b.ids = b.ids.map(id); b.pins = b.pins.map((p) => ({ ...p, id: id(p.id), ...(p.after != null && { after: id(p.after) }) }));
      if (b.ids.some((i) => typeof i === "string")) return Promise.resolve(null); // a row the Hub has not numbered yet: no start time in the label
      return api("POST", "/clash/api/queue/plan", b).then((r) => (n === seq ? r.queue.map((x) => (x.id === id(s.item.id) ? { ...x, id: s.item.id } : x)) : null));
    },
    rowOf: (fac, lane) => document.querySelector(`.cx-track[data-fac="${fac}"][data-lane="${lane || 0}"]`),
    // where on screen the item would start on the row under the pointer: right after the bar it follows, or
    // after the running timer / at the row start. off: it starts past the view (the row's end).
    edge: (s) => {
      if (!s.track) return null;
      const r = s.track.getBoundingClientRect(), g = document.querySelector(".cx-gantt[data-span]"), now = +g.dataset.t0 || Date.parse(C().v.now), end = now + +g.dataset.span * 1000;
      let x;
      if (s.after) {
        const el = kit.barEl(s.after.id);
        if (!el || Date.parse(s.after.end) >= end || !s.track.contains(el)) return { x: r.right, y: r.top, h: r.height, r, off: true };
        x = el.getBoundingClientRect().right + 2;
      } else {
        const blk = s.track.querySelector(".cx-blk");
        x = blk ? blk.getBoundingClientRect().right + 2 : r.left;
      }
      return { x: Math.min(x, r.right), y: r.top, h: r.height, r, off: x >= r.right - 2 };
    },
    ghostFrom: (s, cls, chip) => { // a copy of what he grabbed, or for a card (or when asked), a chip of it
      let g;
      if (s.bar && !chip) { // the bar's own left:% would push a fixed ghost off the pointer
        const w = Math.min(s.rect.width, 280); // a 13-day bar lifts as a card, not a slab across the week
        g = s.src.cloneNode(true); g.style.left = "0"; g.style.width = `${w}px`; g.style.height = `${s.rect.height}px`; g.classList.remove("cxd-src");
        s.grab.x = Math.min(s.grab.x, w - 20);
      }
      else {
        g = document.createElement("div");
        const img = s.src.querySelector("img.cx-ico"), res = { Gold: "g", Elixir: "e", "Dark Elixir": "de" }[s.item.resource] || "x";
        g.className = `cxd-chip res-${res}`;
        g.innerHTML = `${img ? `<img src="${img.src}" alt="">` : ""}<b></b><em></em>`;
        g.querySelector("b").textContent = `${s.item.name} ${s.item.from_level + 1}`;
        g.querySelector("em").textContent = dur(s.item.secs);
        s.grab = { x: 22, y: 17 };
      }
      g.classList.add("cxd-ghost");
      if (cls) g.classList.add(cls);
      g.removeAttribute("data-qid");
      (document.querySelector(".gx") || document.body).appendChild(g);
      return g;
    },
    place: (g, x, y, extra) => { g.style.transform = `translate(${x}px,${y}px)${extra || ""}`; },
    barEl: (id) => document.querySelector(`.cx-q[data-qid="${id}"]`),
    // fly the ghost onto the bar's new home (or, past the view, the row's end), or back where it came
    // from. Position and size animate separately: a chip landing on a long bar grows, never stretches.
    land: (g, id, s, opts) => {
      if (!g) return;
      const t0 = performance.now(), me = id && s.final?.find((x) => x.id === id);
      const go = () => {
        const el = id != null && kit.barEl(id);
        if (!el && me && performance.now() - t0 < 400) return requestAnimationFrame(go); // let the row redraw
        let to = el ? el.getBoundingClientRect() : null;
        if (!to && me) { // it starts past the view: land on the row's end
          const row = kit.rowOf(me.facility, me.lane);
          if (row) { const r = row.getBoundingClientRect(); to = { left: r.right - 44, top: r.top, width: 44, height: r.height }; }
        }
        if (!to && s.bar) to = s.src.getBoundingClientRect();
        const ms = (opts?.ms) || 260, w0 = g.offsetWidth, h0 = g.offsetHeight;
        if (el) el.style.opacity = "0";
        const a = to ? g.animate([{ transform: g.style.transform, width: `${w0}px`, height: `${h0}px`, opacity: 1 },
          { transform: `translate(${to.left}px,${to.top}px)`, width: `${to.width}px`, height: `${to.height}px`, opacity: el ? 1 : 0.5 }],
        { duration: ms, easing: "cubic-bezier(.2,.8,.3,1)", fill: "forwards" })
          : g.animate([{ opacity: 1 }, { opacity: 0, transform: `${g.style.transform} scale(.6)` }], { duration: 180, fill: "forwards" });
        a.onfinish = () => { g.remove(); if (el) { el.style.opacity = ""; el.animate([{ filter: "brightness(1.8)" }, { filter: "none" }], { duration: 420 }); } };
      };
      g.style.transformOrigin = "0 0";
      requestAnimationFrame(go);
    },
  };
  window.cxDragKit = kit;
})();
/* B: insertion line. A small chip rides the pointer; a bright line marks the exact moment in the lane where the
   item goes, with a readout of what it follows and when it starts. Nothing else moves until the drop. */
window.cxDragLook = (() => {
  let line = null, key = "";
  return {
    start(s, k) {
      s.ghost = k.ghostFrom(s, "cxd-b", true);
      line = document.createElement("div"); line.className = "cxd-b-line"; line.innerHTML = "<span></span>";
      document.body.appendChild(line);
      this.move(s, k);
    },
    move(s, k) {
      k.place(s.ghost, s.x - s.grab.x, s.y - s.grab.y);
      const lab = line.querySelector("span");
      if (!s.track) {
        line.style.opacity = s.wrong ? 1 : 0; line.classList.toggle("no", s.wrong);
        if (s.wrong) { line.style.transform = `translate(${s.x}px,${s.y - 17}px)`; lab.textContent = "Not this lane"; }
        return;
      }
      line.classList.remove("no");
      const e = k.edge(s), label = (s.after ? `after ${s.after.name}` : "first on this row") + (s.hidden && e.off ? ` · ${s.hidden} later` : "");
      line.style.opacity = 1; line.style.height = `${e.h + 12}px`; line.classList.toggle("off", e.off);
      line.style.transform = `translate(${e.x}px,${e.y - 6}px)`;
      const kk = JSON.stringify(s.pin);
      if (kk !== key) {
        key = kk;
        lab.textContent = label;
        k.plan(s).then((q) => { const me = q && key === kk && q.find((x) => x.id === s.item.id);
          if (me) lab.textContent = `${label} · starts ${k.when(Date.parse(me.start))}`; })
          .catch((x) => { if (key === kk) lab.textContent = x.message; });
      }
    },
    end(s, k, ok) {
      line.remove(); key = "";
      k.land(s.ghost, ok ? s.item.id : null, s, { ms: 320 });
    },
  };
})();
