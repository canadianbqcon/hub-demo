/* Liquid glass menu for every plain <select> in the Hub (Workbench set hub-glass-dropdown, pick A:
   a pop-up that opens over the value, the picked row landing on the button as on macOS).
   Loaded on every page by theme-switch.js; it acts only while the theme is liquid, other themes keep
   the OS popup. The native select stays in the page as the value of record (React keeps owning it): a
   press on it is intercepted and this menu opens instead; a pick sets selectedIndex through the
   prototype setter and fires input + change, so the page's own onChange runs. Nothing is wrapped,
   so selects a page renders later need no observer. Styles: components.css "liquid select". */
(() => {
  if (window.__hubSelect) return; window.__hubSelect = true;
  var root = document.documentElement;
  var on = () => root.getAttribute("data-theme") === "liquid";
  var cur = null; // {sel, menu, list, rows, active, seen}
  var reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  var setIdx = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "selectedIndex").set;
  var CHECK = '<svg viewBox="0 0 12 10" width="12" height="10" aria-hidden="true"><path d="M1 5.2l3.4 3.3L11 1.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function isOurs(t) { return on() && t && t.tagName === "SELECT" && !t.multiple && !t.matches(":disabled") && t.size <= 1; }
  function label(sel) {
    var l = sel.getAttribute("aria-label"); if (l) return l;
    var lab = sel.closest("label"); if (lab) return lab.textContent.replace(sel.textContent, "").trim();
    return "Choose";
  }
  // where a drawn row's option is now, or -1: the page may have changed the options since the menu was drawn
  function find(sel, r) {
    var is = (o) => o && o.value === r.dataset.v;
    return is(sel.options[r.dataset.i]) ? +r.dataset.i : Array.prototype.findIndex.call(sel.options, is);
  }
  function commit(sel, r) {
    var i = find(sel, r);
    if (i < 0 || sel.options[i].disabled || sel.selectedIndex === i) return;
    setIdx.call(sel, i);
    sel.dispatchEvent(new Event("input", { bubbles: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function build(sel) {
    var menu = document.createElement("div");
    menu.className = "hub-select-menu is-pre";
    menu.setAttribute("role", "listbox"); menu.setAttribute("aria-label", label(sel));
    var list = document.createElement("div"); list.className = "hub-select-list";
    var rows = [], group = null;
    Array.prototype.forEach.call(sel.options, (o, i) => {
      var g = o.parentElement.tagName === "OPTGROUP" ? o.parentElement : null;
      if (g && g !== group) { const h = document.createElement("div"); h.className = "hub-select-group"; h.textContent = g.label; list.appendChild(h); }
      group = g;
      var r = document.createElement("div");
      r.className = `hub-select-row${o.disabled ? " is-off" : ""}`; r.id = `hub-select-r${i}`;
      r.setAttribute("role", "option"); r.setAttribute("aria-selected", i === sel.selectedIndex ? "true" : "false");
      r.dataset.i = i; r.dataset.v = o.value;
      r.innerHTML = `<span class="hub-select-check">${CHECK}</span><span class="hub-select-label"></span>`;
      r.lastChild.textContent = o.textContent;
      list.appendChild(r); rows.push(r);
    });
    menu.appendChild(list);
    return { menu: menu, list: list, rows: rows };
  }

  // the picked row lands on top of the button; clamped to the viewport, the list scrolls when it can't fit
  function place(c) {
    var r = c.sel.getBoundingClientRect(), m = c.menu, pad = 8, vw = innerWidth, vh = innerHeight;
    m.style.minWidth = `${Math.max(r.width + 28, 180)}px`;
    m.style.maxWidth = `${vw - pad * 2}px`;
    c.list.style.maxHeight = "";
    var mw = m.offsetWidth, mh = m.offsetHeight;
    var left = Math.max(pad, Math.min(r.left - 22, vw - mw - pad));
    var row = c.rows[Math.max(0, c.sel.selectedIndex)];
    var off = row ? row.offsetTop - c.list.scrollTop + row.offsetHeight / 2 : mh / 2;
    var top = r.top + r.height / 2 - off - c.list.offsetTop;
    if (top < pad) { c.list.scrollTop += pad - top; top = pad; }
    if (top + mh > vh - pad) {
      const cut = top + mh - (vh - pad);
      if (top - cut >= pad) top -= cut; else c.list.style.maxHeight = `${vh - pad - top - (mh - c.list.offsetHeight)}px`;
    }
    m.style.left = `${left}px`; m.style.top = `${top}px`;
    m.style.transformOrigin = `${r.left + r.width / 2 - left}px ${r.top + r.height / 2 - top}px`;
  }

  function setActive(c, i, scroll) {
    if (c.active != null && c.rows[c.active]) c.rows[c.active].classList.remove("is-active");
    c.active = i;
    var r = c.rows[i]; if (!r) return;
    r.classList.add("is-active"); c.sel.setAttribute("aria-activedescendant", r.id);
    if (scroll) r.scrollIntoView({ block: "nearest" });
  }
  function usable(c) { return c.rows.filter((r) => !r.classList.contains("is-off")); }

  function open(sel) {
    close();
    var c = build(sel); c.sel = sel; cur = c;
    sel.setAttribute("data-open", ""); sel.setAttribute("aria-expanded", "true");
    // inside an open popover or dialog the menu goes in it: from the page it would draw underneath, and a press on it would close the box
    var host = sel.closest("[popover], dialog[open]");
    if (host?.showPopover) { c.menu.popover = "manual"; host.appendChild(c.menu); c.menu.showPopover(); }
    else document.body.appendChild(c.menu);
    place(c); setActive(c, Math.max(0, sel.selectedIndex), false);
    requestAnimationFrame(() => { requestAnimationFrame(() => { c.menu.classList.remove("is-pre"); }); });
    c.menu.addEventListener("click", (e) => {
      var r = e.target.closest(".hub-select-row"); if (!r || r.classList.contains("is-off")) return;
      commit(sel, r); close(); sel.focus({ preventScroll: true });
    });
    c.menu.addEventListener("pointermove", (e) => {
      var r = e.target.closest(".hub-select-row"); if (r && !r.classList.contains("is-off")) setActive(c, c.rows.indexOf(r), false);
    });
    c.seen = new MutationObserver(() => { redraw(c); });
    c.seen.observe(sel, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["value", "label", "disabled"] });
  }

  // the options changed under an open menu: draw them again, the marked row staying on its option
  function redraw(c) {
    var was = c.rows[c.active], n = build(c.sel), i = was ? find(c.sel, was) : -1;
    c.list.replaceWith(n.list); c.list = n.list; c.rows = n.rows;
    place(c); setActive(c, i < 0 ? Math.max(0, c.sel.selectedIndex) : i, true);
  }

  function close() {
    var c = cur; if (!c) return; cur = null; c.seen.disconnect();
    c.sel.removeAttribute("data-open"); c.sel.setAttribute("aria-expanded", "false"); c.sel.removeAttribute("aria-activedescendant");
    var el = c.menu, gone = () => { el.remove(); };
    el.classList.add("is-pre");
    if (reduce) gone(); else { el.addEventListener("transitionend", gone, { once: true }); setTimeout(gone, 400); }
  }

  function key(e) {
    var c = cur;
    if (!c) {
      if (isOurs(e.target) && /^(Enter| |ArrowDown|ArrowUp|F4)$/.test(e.key)) { e.preventDefault(); open(e.target); }
      return;
    }
    var s = c.sel;
    if (e.key === "Escape" || e.key === "Tab") { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); } close(); s.focus({ preventScroll: true }); return; }
    var vis = usable(c), pos = vis.indexOf(c.rows[c.active]), n = null;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") n = vis[Math.max(0, Math.min(vis.length - 1, pos + (e.key === "ArrowDown" ? 1 : -1)))];
    else if (e.key === "Home" || e.key === "End") n = vis[e.key === "Home" ? 0 : vis.length - 1];
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (c.rows[c.active]) commit(s, c.rows[c.active]); close(); s.focus({ preventScroll: true }); return; }
    else if (e.key.length === 1 && /\S/.test(e.key)) {
      // type to jump, as the native list does
      const k = e.key.toLowerCase();
      for (let j = 1; j <= vis.length; j++) { const r = vis[(pos + j) % vis.length]; if (r.textContent.trim().toLowerCase().indexOf(k) === 0) { n = r; break; } }
    }
    if (n) { e.preventDefault(); setActive(c, c.rows.indexOf(n), true); }
  }

  function press(e) {
    if (cur?.menu.contains(e.target)) return;
    if (isOurs(e.target)) {
      e.preventDefault();
      if (e.type !== "pointerdown") return;
      if (cur && cur.sel === e.target) { close(); return; }
      e.target.focus({ preventScroll: true }); open(e.target); return;
    }
    if (cur && e.type === "pointerdown") close();
  }
  document.addEventListener("pointerdown", press, true);
  document.addEventListener("mousedown", press, true);
  document.addEventListener("click", (e) => { if (isOurs(e.target)) e.preventDefault(); }, true);
  document.addEventListener("keydown", key, true);
  addEventListener("resize", () => { if (cur) place(cur); });
  document.addEventListener("scroll", (e) => { if (cur && !cur.menu.contains(e.target)) place(cur); }, true);
  document.addEventListener("hub:themechange", close);
})();
