/* Liquid tab pill glides between tabs (Workbench pick hub-tab-indicator A, 2026-12-01).
   One .hub-tab-thumb per strip, positioned by left/right so the css spring moves both edges together.
   Acts only under liquid; liquid.css hides the per-tab fill while a strip carries .tab-glide. */
(() => {
  var SEL = ".hub-tabs:not(.hub-e3p-stages)", ON = ".hub-tab.active, .hub-tab.is-on, .hub-tab[aria-selected='true']";
  function liquid() { return document.documentElement.getAttribute("data-theme") === "liquid"; }
  var places = new WeakMap();   // strip -> its place(), so a strip a page redraws is not held by a listener of its own
  addEventListener("resize", () => { document.querySelectorAll(".tab-glide").forEach((s) => { places.get(s)?.(true); }); });
  function attach(strip) {
    var th = document.createElement("div"); th.className = "hub-tab-thumb"; th.setAttribute("aria-hidden", "true");
    strip.classList.add("tab-glide"); strip.appendChild(th);
    var was = "";
    // read first, write after: many strips arriving together are then laid out once, not once each
    function read() {
      // A class toggle is the live state; aria-selected is the fallback, since strips that flip
      // only the class leave a stale aria-selected that querySelector(ON) would hit first.
      var a = strip.querySelector(".hub-tab.active, .hub-tab.is-on") || strip.querySelector(ON), s = strip.getBoundingClientRect();
      if (!a || !s.width) return null;
      var r = a.getBoundingClientRect(), k = strip.scrollLeft;
      return [r.top - s.top, s.bottom - r.bottom, r.left - s.left + k, s.right - r.right - k];
    }
    function write(at) {
      if (String(at) === was) return;
      was = String(at);
      th.style.opacity = at ? "" : "0";
      if (at) ["top", "bottom", "left", "right"].forEach((side, i) => { th.style[side] = `${at[i]}px`; });
    }
    function place(snap) {
      var at = read();
      if (snap) th.style.transition = "none";
      write(at);
      if (snap) { void th.offsetWidth; th.style.transition = ""; }
    }
    new MutationObserver(() => { place(false); })
      .observe(strip, { attributes: true, subtree: true, attributeFilter: ["class", "aria-selected"] });
    if (window.ResizeObserver) new ResizeObserver(() => { place(false); }).observe(strip);  // a bold label widens the strip: glide, never snap
    places.set(strip, place);
    strip.addEventListener("scroll", () => { place(true); }, { passive: true });
    return { th, read, write };
  }
  var queued = false;
  function scan() {
    queued = false;
    if (!liquid()) return;
    var fresh = [...document.querySelectorAll(`${SEL}:not(.tab-glide)`)].map(attach);
    if (!fresh.length) return;
    var at = fresh.map((s) => s.read());
    fresh.forEach((s, i) => { s.th.style.transition = "none"; s.write(at[i]); });
    void fresh[0].th.offsetWidth;
    fresh.forEach((s) => { s.th.style.transition = ""; });
  }
  function queue() { if (!queued) { queued = true; requestAnimationFrame(scan); } }
  new MutationObserver(queue).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-theme"] });
  queue();
})();
