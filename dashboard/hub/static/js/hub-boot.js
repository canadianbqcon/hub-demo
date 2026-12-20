/* hub-boot: the one pre-paint theme + surface bootstrap. Every Hub page loads it
   blocking (no defer) in <head>, so data-theme, data-glass and data-surface are on
   <html> before first paint. theme-switch.js owns runtime changes after that.
   First visit: hub.surface, else the retired "hub:surface" key, else the system
   light/dark preference. Pages that pin their own palette (Forge, J&Co) keep their
   own snippet and do not load this. */
(() => {
  var r = document.documentElement;
  try {
    r.setAttribute("data-theme", "liquid");   // the only theme since 2026-11-27
    r.setAttribute("data-glass", localStorage.getItem("hub.glass") === "solid" ? "solid" : "frost");
    let s = localStorage.getItem("hub.surface");
    if (s !== "light" && s !== "dark") s = localStorage.getItem("hub:surface");
    if (s !== "light" && s !== "dark") {
      s = (window.matchMedia?.("(prefers-color-scheme: light)").matches) ? "light" : "dark";
    }
    r.setAttribute("data-surface", s);
  } catch {
    r.setAttribute("data-theme", "liquid"); r.setAttribute("data-glass", "frost"); r.setAttribute("data-surface", "dark");
  }
})();

/* hubCloseMirror(el, fallback): a close that mirrors its open (DESIGN.md motion rule).
   Plays the CSS animations el and its children opened with backwards, then resolves true;
   the caller hides or unmounts in .then(ok => ok && hide()). Resolves false when
   hubCloseMirror.abort(el), called from the open path, cut the close short.
   The open animation has to keep its end state (fill both/forwards) to be found. If el's
   own one ended or never ran (a band open on load), fallback {keyframes, duration} (the
   open's own keyframes) plays backwards in its place; use it only on an el that unmounts,
   since a script animation's fill outlives [hidden]. Reduced motion closes at once. Lives here because
   this is the one script every Hub page loads. */
window.hubCloseMirror = (el, fallback) => {
  if (!el?.getAnimations || (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches)) return Promise.resolve(true);
  if (el._hubClose) return el._hubClose.p;            // a second close click rides the first
  var a = el.getAnimations({ subtree: true }).filter((x) => window.CSSAnimation && x instanceof CSSAnimation && x.effect.getTiming().iterations !== Infinity);
  var own = a.some((x) => x.effect.target === el);
  a.forEach((x) => { x.reverse(); });
  if (!own && fallback) a.push(el.animate(fallback.keyframes, { duration: fallback.duration || 200, easing: "ease-in", direction: "reverse", fill: "both" }));
  if (!a.length) return Promise.resolve(true);
  var t = { a: a };
  t.p = Promise.all(a.map((x) => x.finished.catch(() => {}))).then(() => {
    if (el._hubClose !== t) return false;
    el._hubClose = null;
    return true;
  });
  el._hubClose = t;
  return t.p;
};
window.hubCloseMirror.abort = (el) => {
  var t = el?._hubClose;
  if (!t) return;
  el._hubClose = null;
  t.a.forEach((x) => { x.reverse(); });
};
