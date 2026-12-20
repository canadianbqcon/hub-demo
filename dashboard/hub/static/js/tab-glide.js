/* Liquid tab pill glides between tabs (Workbench pick hub-tab-indicator A, 2026-12-01).
   One .hub-tab-thumb per strip, positioned by left/right so the css spring moves both edges together.
   Acts only under liquid; liquid.css hides the per-tab fill while a strip carries .tab-glide. */
(() => {
  var SEL = ".hub-tabs:not(.hub-e3p-stages)", ON = ".hub-tab.active, .hub-tab.is-on, .hub-tab[aria-selected='true']";
  function liquid() { return document.documentElement.getAttribute("data-theme") === "liquid"; }
  function attach(strip) {
    var th = document.createElement("div"); th.className = "hub-tab-thumb"; th.setAttribute("aria-hidden", "true");
    strip.classList.add("tab-glide"); strip.appendChild(th);
    function place(snap) {
      // A class toggle is the live state; aria-selected is the fallback, since strips that flip
      // only the class leave a stale aria-selected that querySelector(ON) would hit first.
      var a = strip.querySelector(".hub-tab.active, .hub-tab.is-on") || strip.querySelector(ON), s = strip.getBoundingClientRect();
      if (!a || !s.width) { th.style.opacity = "0"; return; }
      var r = a.getBoundingClientRect(), k = strip.scrollLeft;
      if (snap) th.style.transition = "none";
      th.style.opacity = "";
      th.style.top = `${r.top - s.top}px`; th.style.bottom = `${s.bottom - r.bottom}px`;
      th.style.left = `${r.left - s.left + k}px`; th.style.right = `${s.right - r.right - k}px`;
      if (snap) { void th.offsetWidth; th.style.transition = ""; }
    }
    place(true);
    new MutationObserver(() => { place(false); })
      .observe(strip, { attributes: true, subtree: true, attributeFilter: ["class", "aria-selected"] });
    if (window.ResizeObserver) new ResizeObserver(() => { place(false); }).observe(strip);  // a bold label widens the strip: glide, never snap
    window.addEventListener("resize", () => { place(true); });
    strip.addEventListener("scroll", () => { place(true); }, { passive: true });
  }
  var queued = false;
  function scan() {
    queued = false;
    if (!liquid()) return;
    document.querySelectorAll(`${SEL}:not(.tab-glide)`).forEach(attach);
  }
  function queue() { if (!queued) { queued = true; requestAnimationFrame(scan); } }
  new MutationObserver(queue).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-theme"] });
  queue();
})();
