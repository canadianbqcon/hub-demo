/* liquid scroll bar (Workbench hub-scrollbar-2 pick, 2026-10-19: "Stretching droplet in the liquid groove").
   Loaded on every page by theme-switch.js; liquid-scrollbar.css shows it only while the theme is liquid,
   and other themes keep their native bars.
   Each scroller's native bar is hidden and a rail is drawn over its right edge: a permanent frosted groove
   with a clear glass droplet in it, and the pane keeps 20px of right padding so the groove never covers content.
   A scroller marked data-sb-out (a gap sits past its edge) gets its rail in that gap instead. The droplet runs on one per-frame spring, never per scroll event: a mouse
   wheel moves the page in fixed steps, and a thumb set straight from each step jumps. It glides to where the
   page is and stretches with the glide's own speed, so it swells and settles without spikes.
   A scroller inside a card (Workbench hub-scrollbar-in-card pick, 2026-10-20: "Rim that lights only while you
   scroll", with the wide grip) gets a second kind of bar: a thin lit stretch of the card's right rim, nearly dark
   at rest, lit while the card scrolls or the pointer is on it, over an 18px grip that swells into a pill on hover
   and glides the card to wherever the rim is pressed.
   At phone width (640px and under) no bar is drawn at all, and base.css hides the browser's own there. */
(() => {
  var K = 320, C = 2 * Math.sqrt(K);   // critically damped: settles without overshoot
  var layer = document.createElement("div"); layer.id = "sb-layer"; document.body.appendChild(layer);
  var bars = [], doc = document.scrollingElement, PAD = 26;   // PAD keeps a rim bar clear of the card's rounded corners
  var phone = matchMedia("(max-width: 640px)");   // no bar at phone width
  function scrollable(el) {
    // cheap layout checks first; a pane that hides its own bar (scrollbar-width:none) keeps it hidden
    if (el.scrollHeight <= el.clientHeight + 4 || el.clientHeight <= 120) return false;
    var s = getComputedStyle(el);
    return /(auto|scroll)/.test(s.overflowY) && s.scrollbarWidth !== "none";
  }
  // inside a card: the scroller or a near ancestor is a rounded box with its own fill or glass. The page never is.
  function card(sc) {
    if (sc === doc) return null;
    for (let el = sc, i = 0; el && el !== document.body && i < 5; el = el.parentElement, i++) {
      const s = getComputedStyle(el);
      if (parseFloat(s.borderTopLeftRadius) >= 10 && (!/rgba\(0, 0, 0, 0\)|transparent/.test(s.backgroundColor) || s.backdropFilter !== "none")) return el;
    }
    return null;
  }
  var made = new WeakMap();   // scroller -> its bar: React rewrites class, so sb-host alone does not say "has a bar"
  function drop(b) {
    b.off.abort(); b.rail.remove(); sized.unobserve(b.sc); made.delete(b.sc);
    b.sc.classList.remove("sb-host", "sb-pad");   // put back on the page later, it is measured afresh
  }
  function make(sc) {
    if (phone.matches) return;
    var had = made.get(sc);
    if (had) { sc.classList.add("sb-host"); if (had.pad) sc.classList.add("sb-pad"); return; }
    sc.classList.add("sb-host");
    var off = new AbortController(), signal = off.signal;
    var cd = card(sc);
    var rail = document.createElement("div"); rail.className = `sb-rail${cd ? " sb-sub" : ""}${sc === doc ? " sb-doc" : ""}`;
    rail.innerHTML = '<div class="sb-thumb"><i class="sb-spec"></i></div>';
    layer.appendChild(rail);
    var b = { sc: sc, cd: cd, rail: rail, thumb: rail.firstChild, y: null, vy: 0, s: 0, drag: false, out: sc.hasAttribute("data-sb-out"), quiet: 0, off: off, pad: false };
    made.set(sc, b);
    // the rule: a bar never sits on content. A plain pane's groove runs 2-16px in from its right edge, so a pane
    // with less than 20px of right padding gets 20px (.sb-pad), on every page (mark 095430 #1: "fix wherever else this is happening")
    // A first child that already pads 16px right clears the groove on its own (Workbench compare's .hub-e3p-cards).
    // ponytail: first child only; a pane whose later children carry the padding still gets sb-pad.
    var kid = sc.firstElementChild;
    if (!cd && sc !== doc && !b.out && (parseFloat(getComputedStyle(sc).paddingRight) || 0) < 20 &&
        !(kid && (parseFloat(getComputedStyle(kid).paddingRight) || 0) >= 16)) { b.pad = true; sc.classList.add("sb-pad"); }
    (sc === doc ? window : sc).addEventListener("scroll", () => { b.quiet = performance.now() + 900; run(); }, { passive: true, signal });
    if (cd) {
      cd.addEventListener("pointerenter", () => { rail.classList.add("sb-near"); }, { signal });
      cd.addEventListener("pointerleave", () => { rail.classList.remove("sb-near"); }, { signal });
      // a press on the rim itself (not the thumb) glides the card to that spot
      rail.addEventListener("pointerdown", (e) => {
        if (e.target !== rail) return;
        var g = geo(b), r = rail.getBoundingClientRect();
        sc.scrollTo({ top: (e.clientY - r.top - g.th / 2) / Math.max(1, g.H - g.th) * g.max, behavior: "smooth" });
      });
    }
    rail.addEventListener("pointerenter", () => { rail.classList.add("sb-hover"); });
    rail.addEventListener("pointerleave", () => { rail.classList.remove("sb-hover"); });
    b.thumb.addEventListener("pointerdown", (e) => {
      e.preventDefault(); b.thumb.setPointerCapture(e.pointerId); rail.classList.add("sb-drag"); b.drag = true;
      var y0 = e.clientY, s0 = sc.scrollTop;
      function mv(ev) { var g = geo(b); sc.scrollTop = s0 + (ev.clientY - y0) * g.max / Math.max(1, g.H - g.th); }
      function up() { rail.classList.remove("sb-drag"); b.drag = false; b.thumb.removeEventListener("pointermove", mv); b.thumb.removeEventListener("pointerup", up); }
      b.thumb.addEventListener("pointermove", mv); b.thumb.addEventListener("pointerup", up);
    });
    // a scroller that changes width with the page unchanged (mail's list widening as a thread closes) re-places its rail
    if (sc !== doc) sized.observe(sc);
    bars.push(b); run();
  }
  // the page itself scrolls on a phone: the rail runs between the top bar and the dock
  function rect(b) { return b.sc === doc ? { top: 90, height: innerHeight - 180, right: innerWidth } : b.sc.getBoundingClientRect(); }
  // a pane's groove spans its content, not its padding: mail's nav column starts 22px above the nav card
  // (its padding plus the card's margin), and a groove from the column's edge poked above the card (mark 2026-11-10-105631 #1)
  function inset(sc, side) {
    var kid = side === "top" ? sc.firstElementChild : sc.lastElementChild, s = getComputedStyle(sc);
    var m = kid ? parseFloat(getComputedStyle(kid)[`margin${side === "top" ? "Top" : "Bottom"}`]) || 0 : 0;
    return Math.max(6, (parseFloat(s[`padding${side === "top" ? "Top" : "Bottom"}`]) || 0) + Math.max(0, m));
  }
  function geo(b) {
    var sc = b.sc, r = rect(b), full = !b.cd && sc !== doc;
    var pad = b.cd ? PAD : full ? inset(sc, "top") : 6, padB = b.cd ? PAD : full ? inset(sc, "bottom") : 6, H = r.height - pad - padB;
    return { r: r, pad: pad, H: H, th: Math.max(b.cd ? 24 : 36, H * sc.clientHeight / sc.scrollHeight), max: sc.scrollHeight - sc.clientHeight };
  }
  function layout(b) {
    var g = geo(b), rail = b.rail;
    // a scroller that left the page, sits sideways off screen (home's phone columns past the right edge,
    // whose fixed rail widened the page), or no longer overflows, loses its rail
    if (!g.r.height || !b.sc.isConnected || g.max <= 4 || g.r.left >= innerWidth || g.r.right <= 0) { rail.style.display = "none"; return null; }
    rail.style.display = "";
    // a card's rail is centred on the card's right rim (its 18px grip straddles the edge)
    var left = b.cd ? b.cd.getBoundingClientRect().right - 9 : g.r.right + (b.out ? 2 : -14);
    rail.style.top = `${g.r.top + g.pad}px`; rail.style.height = `${g.H}px`; rail.style.left = `${left}px`;
    b.thumb.style.height = `${g.th}px`;
    return g;
  }
  var running = false, last = 0;
  function run() { if (!running) { running = true; last = performance.now(); requestAnimationFrame(frame); } }
  function frame(now) {
    var dt = Math.min(1 / 30, (now - last) / 1000) || 1 / 60, live = false; last = now;
    bars.forEach((b) => {
      var g = layout(b); if (!g) return;
      var target = g.max > 0 ? b.sc.scrollTop / g.max * (g.H - g.th) : 0;
      if (b.y === null || b.drag) { b.y = target; b.vy = 0; }
      else { b.vy += (K * (target - b.y) - C * b.vy) * dt; b.y += b.vy * dt; }
      // the spring can carry a fast flick past the end: hold the thumb inside its track and drop that speed
      var span = g.H - g.th;
      if (b.y < 0 || b.y > span) { b.y = Math.max(0, Math.min(span, b.y)); b.vy = 0; }
      // stretch eases toward the glide speed (px/s), so a wheel step swells and settles in one smooth curve
      b.s += (Math.min(1, Math.abs(b.vy) / 800) - b.s) * (1 - Math.exp(-dt / 0.09));
      // it never grows the thumb past the track, and grows from the end it is nearest, so it stays inside
      b.s = Math.min(b.s, Math.max(0, (g.H / g.th - 1) / 0.4));
      b.thumb.style.transformOrigin = `50% ${(span > 0 ? b.y / span * 100 : 50).toFixed(1)}%`;
      var busy = now < b.quiet;
      b.rail.classList.toggle("sb-live", busy || b.drag);
      if (busy || Math.abs(target - b.y) > 0.3 || Math.abs(b.vy) > 2 || b.s > 0.004) live = true; else { b.y = target; b.vy = 0; b.s = 0; }
      // the translate property, not transform: transform sits inside the scale, so a stretched thumb's offset was scaled too and it overshot the track
      b.thumb.style.translate = `0 ${b.y.toFixed(2)}px`;
      b.rail.style.setProperty("--sb-v", b.s.toFixed(3));
    });
    if (live) requestAnimationFrame(frame); else running = false;
  }
  function scan() {
    queued = false;
    bars = bars.filter((b) => b.sc.isConnected || drop(b));
    if (!doc.classList.contains("sb-host") && doc.scrollHeight > innerHeight + 4) make(doc);
    look(document.body);
  }
  // Every scroller under an element, found first and given bars after, so a new bar does not make the next
  // measurement lay the page out again. A row the browser skips while it is off screen (content-visibility:auto,
  // the list rows of entry-3-pane.css) is not looked into: measuring inside one lays it out, and Workbench's 115
  // rows cost 0.2 s per scan (2026-12-22). It is looked into when it comes on screen, by the listener below.
  function look(root) {
    var found = [];
    (function walk(el) {
      if (el === layer) return;
      if (el !== root && !el.classList.contains("sb-host") && scrollable(el)) found.push(el);
      var kid = el.firstElementChild;
      // the visibility question first: it is the cheaper of the two, and this runs for every element on every change
      if (!kid || (kid.checkVisibility && !kid.checkVisibility({ contentVisibilityAuto: true }) && getComputedStyle(el).contentVisibility === "auto")) return;
      for (; kid; kid = kid.nextElementSibling) walk(kid);
    })(root);
    found.forEach(make);
  }
  // pages render their panes after load, so scan on the frame after any change: a poll left the
  // native bar showing until its next tick. Content that grows without a DOM change (images) still
  // shows up through the resize observer, and the slow poll is the backstop.
  // Before the frame only what changed is looked at: the new elements, and the panes around them (they may just
  // have started to scroll). A look at the whole page here held up the first frame of every press (0.1 to 0.4 s
  // on Workbench with the PC busy, 2026-12-22), so that one waits until the page has nothing to do.
  var queued = false, added = new Set(), around = new Set(), idle = false, looked = 0;
  var sized = new ResizeObserver(() => { run(); });
  function soon() { if (!queued) { queued = true; requestAnimationFrame(scan); } run(); }
  // At most one whole-page look a second, and in the idle time itself, not in the next frame: a page that changes
  // all the time (a reply being written on the Console) had ten a second, 5 to 8 ms each (2026-12-22).
  function later() {
    if (idle) return;
    idle = true;
    var go = () => { idle = false; looked = performance.now(); scan(); run(); };
    var ask = () => { if (window.requestIdleCallback) requestIdleCallback(go, { timeout: 2000 }); else setTimeout(go, 300); };
    setTimeout(ask, Math.max(0, looked + 1000 - performance.now()));
  }
  function part() {
    var fresh = [...added], up = new Set(), found = [];
    added.clear();
    bars.forEach((b) => { if (b.sc.isConnected && !b.sc.classList.contains("sb-host")) make(b.sc); });   // React rewrote its class
    around.forEach((el) => { for (; el && el !== document.body && el !== layer && !up.has(el); el = el.parentElement) up.add(el); });
    around.clear();
    up.forEach((el) => { if (el.isConnected && !el.classList.contains("sb-host") && scrollable(el)) found.push(el); });
    found.forEach(make);
    fresh.forEach((el) => { if (el.isConnected && !up.has(el) && !layer.contains(el)) { if (!el.classList.contains("sb-host") && scrollable(el)) make(el); look(el); } });
    run();
  }
  function changed(records) {
    var first = !added.size && !around.size;
    records.forEach((r) => {
      if (r.target === layer || layer.contains(r.target)) return;
      around.add(r.target);
      r.addedNodes.forEach((n) => { if (n.nodeType === 1 && n !== layer) added.add(n); });
    });
    if (first && around.size) { requestAnimationFrame(part); later(); }
  }
  scan();
  new MutationObserver(changed).observe(document.body, { childList: true, subtree: true });
  new ResizeObserver(soon).observe(document.body);
  addEventListener("resize", soon);
  // crossing the phone width: going in, every bar and its classes come off; coming out, the page is looked at again at once
  phone.addEventListener("change", () => { if (phone.matches) { bars.forEach(drop); bars = []; } else scan(); });
  document.addEventListener("contentvisibilityautostatechange", (e) => { if (!e.skipped) look(e.target); });
  setInterval(later, 3000);
})();
