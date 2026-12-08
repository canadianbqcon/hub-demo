/* One hover tooltip for every title= in the Hub (Workbench set hub-tooltip, pick A "Frost glass bubble":
   the Hub's thick glass, centred above the target after a short pause, below when there is no room).
   Loaded on every page by theme-switch.js. Nothing is rewritten up front: on hover the element's title
   moves to data-hub-tip so the grey browser box never opens, and goes back when the tip hides, so the
   title stays the element's accessible name and any code reading .title still finds it.
   Styles: components.css "hub tooltip". */
(function () {
  if (window.__hubTip) return; window.__hubTip = true;
  var DELAY = 250, GAP = 8, M = 8;
  var tip = null, cur = null, timer = 0, holdTimer = 0;

  function el() {
    if (!tip) {
      tip = document.createElement("div");
      tip.className = "hub-tip"; tip.setAttribute("role", "tooltip");
      document.body.appendChild(tip);
    }
    return tip;
  }
  function target(n) {
    for (; n && n.nodeType === 1; n = n.parentElement)
      if (n.getAttribute("title") || n.hasAttribute("data-hub-tip")) return n;
    return null;
  }
  function stash(t) {
    var s = t.getAttribute("title");
    if (s) { t.setAttribute("data-hub-tip", s); t.removeAttribute("title"); }
  }
  function restore(t) {
    if (t && t.hasAttribute("data-hub-tip")) {
      if (!t.getAttribute("title")) t.setAttribute("title", t.getAttribute("data-hub-tip"));
      t.removeAttribute("data-hub-tip");
    }
  }
  function place(t) {
    var r = t.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight, vw = innerWidth, vh = innerHeight;
    var above = r.top - GAP - h, below = r.bottom + GAP, side = above >= M || below + h > vh - M ? "above" : "below";
    var y = Math.max(M, side === "above" ? above : below);
    var x = Math.max(M, Math.min(r.left + r.width / 2 - w / 2, vw - w - M));
    tip.dataset.side = side;
    tip.style.left = Math.round(x) + "px"; tip.style.top = Math.round(y) + "px";
  }
  function show(t) {
    var text = t.getAttribute("data-hub-tip");
    if (!text || !t.isConnected) return;
    el().textContent = text;
    tip.classList.add("is-on"); place(t);
  }
  function hide() {
    clearTimeout(timer); clearTimeout(holdTimer);
    restore(cur); cur = null;
    if (tip) tip.classList.remove("is-on");
  }
  function arm(t, wait) {
    if (t === cur) return;
    var was = tip && tip.classList.contains("on");
    hide(); cur = t; stash(t);
    if (was || !wait) show(t); // moving between targets: no second wait
    else timer = setTimeout(function () { show(t); }, wait);
  }

  document.addEventListener("pointerover", function (e) {
    if (e.pointerType === "touch") return;
    var t = target(e.target);
    if (t) arm(t, DELAY); else if (cur) hide();
  });
  document.addEventListener("pointerout", function (e) {
    if (!cur || e.pointerType === "touch") return;
    var to = e.relatedTarget;
    if (!to || !cur.contains(to)) { if (!(to && target(to))) hide(); }
  });
  document.addEventListener("focusin", function (e) {
    var t = target(e.target);
    if (t && e.target.matches && e.target.matches(":focus-visible")) arm(t, 0);
  });
  document.addEventListener("focusout", function () { if (cur && !cur.matches(":hover")) hide(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") hide(); });
  // phone: press and hold shows it; the next touch, a scroll or 3 s hides it
  document.addEventListener("pointerdown", function (e) {
    if (e.pointerType !== "touch") { hide(); return; }
    hide();
    var t = target(e.target); if (!t) return;
    holdTimer = setTimeout(function () {
      cur = t; stash(t); show(t);
      timer = setTimeout(hide, 3000);
    }, 450);
  });
  document.addEventListener("pointerup", function (e) { if (e.pointerType === "touch") clearTimeout(holdTimer); });
  addEventListener("scroll", hide, true);
  addEventListener("blur", hide);
})();
