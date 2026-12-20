/* Live-frame wiring for Workbench option sets: the real Hub page in a same-origin iframe, with the set's own
   css and js from its assets/ folder added once the frame's page is parsed, and the Changes only view.
   Shared by the Workbench page (workbench-decide.jsx) and the drawer (wb-drawer.js); lifted from
   workbench-decide.jsx unchanged (2026-12-07, workbench-drawer build). Plain JS: both load it as a script. */
(() => {
  const API = "/workbench/api";

  // Changes only (his pick 2026-11-16, the default view): inside a live frame, keep what the option names in
  // data-focus (a CSS selector list) plus the chain of boxes holding it, and hide every sibling along that chain.
  // CSS hides siblings a re-render adds; the observer re-marks when the named part itself is re-rendered.
  // Nothing found yet (the page still loading) shows the full page, never a blank frame.
  // The kept part keeps the width it has on the full page. A box left alone in its parent spans the parent's whole
  // grid (hiding a rail otherwise leaves the rail's column in the template and the pane drops into that narrow
  // track), and each named part is pinned to its full-page width and centred, so it is never squeezed or stretched
  // (2026-11-23, finance-hub-hero: the Earnings pane drew 246px wide, then 1280px, against 1034px on the page).
  // ponytail: a part that grows by flex in a row parent ignores the pin; pin flex-basis too if one ever does.
  const FOCUS_CSS = "html.wb-focus .wb-fp>:not(.wb-fp):not(.wb-fx):not(#wb-guard-note):not([class*=toast]){display:none!important}" +
    "html.wb-focus .wb-fs{grid-area:1/1/-1/-1!important}" +
    "html.wb-focus .wb-fx.wb-fw{width:var(--wb-w)!important;max-width:100%!important;margin-inline:auto!important;justify-self:center!important}";
  function focusFrame(fr) {
    const sel = fr.dataset.focus, doc = fr.contentDocument;
    if (!sel || !doc?.documentElement || doc.location.href === "about:blank") return;
    const html = doc.documentElement, on = !fr.closest(".opt")?.classList.contains("wb-full");
    if (!doc.getElementById("wb-focus-css")) {
      const s = doc.createElement("style");
      s.id = "wb-focus-css";
      s.textContent = FOCUS_CSS;
      (doc.head || html).appendChild(s);
    }
    let queued = false;
    const mark = () => {
      queued = false;
      let hits;
      try { hits = doc.querySelectorAll(sel); } catch { return; } // a bad selector leaves the full page
      // read each part's full-page width with the focus view off: layout only, nothing paints in between
      const was = html.classList.contains("wb-focus");
      html.classList.remove("wb-focus");
      const widths = Array.prototype.map.call(hits, (el) => el.getBoundingClientRect().width);
      doc.querySelectorAll(".wb-fp, .wb-fx, .wb-fs, .wb-fw").forEach((el) => { el.classList.remove("wb-fp", "wb-fx", "wb-fs", "wb-fw"); });
      hits.forEach((el, i) => {
        if (widths[i] > 0) { el.style.setProperty("--wb-w", `${widths[i]}px`); el.classList.add("wb-fw"); }
        el.classList.add("wb-fx");
        for (let p = el.parentElement; p; p = p.parentElement) p.classList.add("wb-fp");
      });
      // two kept siblings keep their own tracks; a lone one spans the grid its hidden siblings shared
      doc.querySelectorAll(".wb-fp, .wb-fx").forEach((el) => {
        const p = el.parentElement;
        if (p && p.querySelectorAll(":scope>.wb-fp, :scope>.wb-fx").length === 1) el.classList.add("wb-fs");
      });
      html.classList.toggle("wb-focus", on && hits.length > 0);
      if (!was && html.classList.contains("wb-focus") && doc.scrollingElement) doc.scrollingElement.scrollTop = 0;
    };
    if (fr.__wbMo) fr.__wbMo.disconnect();
    fr.__wbMo = new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(mark); } });
    fr.__wbMo.observe(html, { childList: true, subtree: true });
    mark();
  }

  // wb_preview=1 makes the Hub put its save blocker first in the frame's <head> (workbench/preview_guard.py)
  function previewSrc(u) { const [p, h] = u.split("#"); return `${p + (p.includes("?") ? "&" : "?")}wb_preview=1${h !== undefined ? `#${h}` : ""}`; }

  // the set's css/js and Changes only go in once the frame's page is parsed, not at its load event: load waits
  // on every image, and with three Clash frames opening at once in compare that was 9 s of the plain page
  // (2026-11-23). wire()'s load listener stays as the fallback; __wbReady runs once per document.
  function waitParsed(fr, t0 = Date.now()) {
    requestAnimationFrame(() => {
      if (!fr.dataset.on || Date.now() - t0 > 30000) return;
      const d = fr.contentDocument;
      if (d && d.location.href !== "about:blank" && d.readyState !== "loading") fr.__wbReady(); else waitParsed(fr, t0);
    });
  }

  // arms one frame: the caller sets data-on and src (previewSrc) when it wants the page, then calls waitParsed
  function wire(fr, setSlug, ver) {
    const asset = (p) => `${API}/option/asset?set=${encodeURIComponent(setSlug)}&path=${encodeURIComponent(p)}&v=${encodeURIComponent(ver || "")}`;
    const list = (a) => (fr.dataset[a] || "").split(/\s+/).filter(Boolean);
    fr.__wbReady = () => {
      const doc = fr.contentDocument;
      if (!doc || !fr.dataset.on || doc.location.href === "about:blank" || doc.__wbReady) return;
      doc.__wbReady = true;
      focusFrame(fr);
      list("css").forEach((p) => {
        const l = doc.createElement("link");
        l.rel = "stylesheet";
        l.href = asset(p);
        doc.head.appendChild(l);
      });
      list("js").forEach((p) => {
        const s = doc.createElement("script");
        s.src = asset(p);
        s.async = false; // run in listed order: a shared prototype before the option's own script
        doc.body.appendChild(s);
      });
    };
    fr.addEventListener("load", fr.__wbReady);
  }

  window.WBStage = { previewSrc: previewSrc, waitParsed: waitParsed, wire: wire, focusFrame: focusFrame };
})();
