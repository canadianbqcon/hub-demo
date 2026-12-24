/* hub theme switch — loaded (defer) by every hub page, before topbar.jsx.
   Owns data-theme, data-surface and data-glass on <html>. The no-flash inline
   snippet (in each <head>) has ALREADY set them before first paint; this file
   wires runtime changes and exposes the API the top bar renders against
   (window.HubTheme). It also injects the bar's stylesheet, holds
   the liquid scroll island and builds the refract lenses.

   It draws no controls. The bar, light/dark, theme picker and modules
   launcher are one React component in topbar.jsx (2026-10-12); the DOM-building
   copies that used to live here were its twin and are gone. */
(() => {
  var THEME_KEY = "hub.theme";
  /* glass is retired (glass.css deleted 2026-10-17); a stored "glass"
     now maps to liquid in current() and setTheme(). */
  /* vesper retired 2026-11-03; cobalt archived 2026-11-27 (his call: off the picker, no more work on it;
     cobalt.css stays on disk). A stored retired theme opens liquid. */
  var THEMES = ["liquid"];
  /* liquid's frost | solid level, stored apart from the theme. data-glass on
     <html> exists only while the theme is liquid. */
  var GLASS_KEY = "hub.glass";
  /* the slogan under the "hub" wordmark flavors with the active theme */
  var THEME_SLOGANS = { cobalt: "build loud." };
  var root = document.documentElement;

  function sloganFor(code) { return THEME_SLOGANS[code] || ""; }

  function current() {
    var t = root.getAttribute("data-theme");
    if (t === "glass") t = "liquid";
    return THEMES.indexOf(t) >= 0 ? t : "liquid";
  }
  function getGlass() {
    try { return localStorage.getItem(GLASS_KEY) === "solid" ? "solid" : "frost"; } catch { return "frost"; }
  }
  /* rung 3 bends the backdrop through an SVG lens, which only Blink honours inside
     backdrop-filter. Every iPhone browser is WebKit (CriOS included), and WebKit and Gecko drop
     the whole url() declaration, so they stay on frost. Checked before userAgentData because an
     overridden UA keeps Chromium's brands. */
  function blink() {
    var ua = navigator.userAgent;
    if (/iPhone|iPad|iPod|CriOS/.test(ua)) return false;
    var d = navigator.userAgentData;
    return d && d.brands ? d.brands.some(function (b) { return b.brand === "Chromium"; }) : /Chrome\/\d/.test(ua);
  }
  function applyGlass() {
    var g = getGlass();
    if (current() === "liquid") root.setAttribute("data-glass", g === "frost" && blink() ? "refract" : g);
    else root.removeAttribute("data-glass");
    // entering refract mid-session: the observer only fires on resize, so build lenses for the
    // already-tagged elements now, or their url(#lg-lens-*) points at nothing.
    if (root.getAttribute("data-glass") === "refract")
      document.querySelectorAll("[data-lens]").forEach(function (el) { scheduleLens(el.dataset.lens, el); });
  }
  function setGlass(level) {
    level = level === "solid" ? "solid" : "frost";
    try { localStorage.setItem(GLASS_KEY, level); } catch {}
    applyGlass();
  }
  function setTheme(code) {
    if (code === "glass") code = "liquid";
    if (THEMES.indexOf(code) < 0) code = "liquid";
    root.setAttribute("data-theme", code);
    applyGlass();
    try { localStorage.setItem(THEME_KEY, code); } catch {}
    document.dispatchEvent(new CustomEvent("hub:themechange", { detail: { theme: code } }));
  }

  /* A live theme switch needs no fetch at all: every page head loads one
     same-origin stylesheet declaring BOTH themes' faces, and an @font-face
     downloads only when a rule uses the family. The old ensureFonts() —
     window.HUB_FONTS plus a Google Fonts <link> injected on the flip — went with
     the last page to be self-hosted (2026-08-29). See static/vendor/fonts/. */

  /* read a theme's signature colors off a probe element that is not in the
     rendered page.

     It used to flip <html>'s data-theme, read the tokens off :root and flip back
     within the turn. That restyled the whole document twice per call, and since
     the theme files set --font it also started a download of the INACTIVE
     theme's webfonts on every page load — the exact waste that loading one
     theme's faces exists to avoid. The theme rules are plain [data-theme="x"]
     selectors, not :root-scoped, so a display:none div carrying both attributes
     resolves the same tokens while nothing on the page moves.

     The color tokens only resolve under [data-theme=X][data-surface=Y], so the
     probe mirrors the LIVE surface. An unauthored theme (no CSS rules yet) has
     --bg come back empty → authored:false drives the "soon" state. */
  var probeEl = null;
  function probe() {
    if (!probeEl?.isConnected) {
      probeEl = document.createElement("div");
      probeEl.style.display = "none";   // custom properties still resolve; no layout
      (document.body || root).appendChild(probeEl);
    }
    return probeEl;
  }
  function readColors(code) {
    var el = probe();
    el.setAttribute("data-theme", code);
    el.setAttribute("data-surface", root.getAttribute("data-surface") || "dark");
    var cs = getComputedStyle(el);
    var c = {
      accent: cs.getPropertyValue("--accent").trim(),
      bg: cs.getPropertyValue("--bg").trim(),
      fg: cs.getPropertyValue("--fg").trim()
    };
    c.authored = !!c.bg;
    return c;
  }
  function meta() {
    var m = {};
    for (let i = 0; i < THEMES.length; i++) m[THEMES[i]] = readColors(THEMES[i]);
    return m;
  }

  /* ---- injected picker stylesheet (token-based, one source for both pickers) ---- */
  function injectCss() {
    if (document.getElementById("hub-theme-picker-css")) return;
    var css =
      ".theme-picker{position:relative;display:inline-flex;font-family:var(--font-body);}" +
      ".theme-picker-btn{display:inline-flex;align-items:center;gap:var(--s-2);" +
        "padding:var(--s-1-5, 6px) var(--s-2-5, 10px);border:1px solid var(--line);border-radius:var(--r-card);" +
        "background:transparent;font-family:var(--font-body);font-feature-settings:var(--feat-meta);" +
        "font-size:var(--fs-footnote);letter-spacing:0.06em;color:var(--fg-dim);text-transform:lowercase;cursor:pointer;" +
        "transition:border-color 120ms ease-out,color 120ms ease-out,background 120ms ease-out;}" +
      ".theme-picker-btn:hover{border-color:var(--accent-dim);color:var(--fg);background:var(--bg-elev);}" +
      ".theme-picker-caret{font-size:var(--fs-caption);opacity:0.7;margin-left:1px;}" +
      ".theme-swatch{width:11px;height:11px;border-radius:var(--r-pill);border:1px solid var(--line-strong);" +
        "box-sizing:border-box;flex:0 0 auto;background:var(--accent);}" +
      ".theme-picker-menu{position:absolute;top:calc(100% + 6px);right:0;z-index:1100;min-width:148px;" +
        "display:flex;flex-direction:column;padding:var(--s-1, 4px);gap:var(--s-0-5, 2px);background:var(--bg-elev);" +
        "border:1px solid var(--line);border-radius:var(--r-card);box-shadow:var(--modal-shadow);}" +
      ".theme-picker-opt{display:flex;align-items:center;gap:var(--s-2);width:100%;" +
        "padding:var(--s-1-5, 6px) var(--s-2, 8px);border:0;border-radius:var(--r);background:transparent;cursor:pointer;" +
        "font-family:var(--font-body);font-size:var(--fs-footnote);letter-spacing:0.05em;color:var(--fg-dim);" +
        "text-transform:lowercase;text-align:left;transition:background 100ms ease-out,color 100ms ease-out;}" +
      ".theme-picker-opt:hover:not(.is-disabled){background:var(--bg-hover);color:var(--fg);}" +
      ".theme-picker-opt.is-active{color:var(--fg);}" +
      ".theme-picker-optname{flex:1 1 auto;}" +
      ".theme-picker-check{color:var(--accent);font-size:var(--fs-footnote);}" +
      ".theme-picker-soon{font-size:var(--fs-caption);letter-spacing:0.1em;color:var(--fg-faint);" +
        "border:1px solid var(--line);border-radius:var(--r-pill);padding:1px var(--s-1, 4px);text-transform:uppercase;}" +
      ".theme-picker-opt.is-disabled{cursor:default;opacity:0.6;}" +
      ".theme-picker-opt.is-disabled .theme-swatch{background:var(--bg-elev-2);}" +
      ".theme-picker-glass{display:flex;align-items:center;justify-content:space-between;gap:var(--s-2);" +
        "margin-top:var(--s-0-5, 2px);padding:var(--s-1-5, 6px) var(--s-2, 8px) var(--s-1, 4px);border-top:1px solid var(--line-soft);" +
        "font-size:var(--fs-footnote);letter-spacing:0.05em;color:var(--fg-dim);text-transform:lowercase;}" +
      ".theme-picker-glass-btn{padding:var(--s-0-5, 2px) var(--s-2, 8px);border:1px solid var(--line);border-radius:var(--r-pill);" +
        "background:transparent;font-family:var(--font-body);font-size:var(--fs-caption);letter-spacing:0.05em;" +
        "color:var(--fg-dim);text-transform:lowercase;cursor:pointer;}" +
      ".theme-picker-glass-btn[aria-pressed=true]{color:var(--accent);border-color:var(--accent-dim);}" +
      /* control pane (topbar.jsx ControlPane): sectioned panel off the gear. Two
         classes on the menu so it outranks each theme's .theme-picker-menu width. */
      ".theme-picker-menu.control-pane-menu{width:300px;min-width:0;max-width:calc(100vw - 20px);box-sizing:border-box;" +
        "padding:var(--s-3, 12px);gap:var(--s-3, 12px);}" +
      ".cp-row{display:flex;align-items:center;justify-content:space-between;gap:var(--s-3);}" +
      ".cp-col{flex-direction:column;align-items:stretch;gap:var(--s-2, 8px);}" +
      ".cp-lbl{font-size:var(--fs-footnote);letter-spacing:0.08em;text-transform:uppercase;color:var(--fg-faint);}" +
      ".cp-seg{display:inline-flex;gap:var(--s-0-5, 2px);padding:var(--s-0-5, 2px);border-radius:var(--r-card);background:var(--bg-elev-2);}" +
      ".cp-seg-i{height:32px;padding:0 var(--s-3, 12px);border:0;border-radius:var(--r);background:transparent;cursor:pointer;" +
        "font-family:var(--font-body);font-size:var(--fs-footnote);color:var(--fg-dim);text-transform:lowercase;white-space:nowrap;}" +
      ".cp-seg-i:hover{color:var(--fg);}" +
      ".cp-seg-i[aria-pressed=true]{background:var(--bg);color:var(--fg);box-shadow:0 1px 3px rgb(0 0 0 / .18);}" +
      /* a state, not a button (Rivera Trips' admin row): a span centres its text only as a flex box */
      "span.cp-seg-i{display:inline-flex;align-items:center;cursor:default;}" +
      ".cp-themes{display:grid;grid-template-columns:repeat(3,1fr);gap:var(--s-1-5, 6px);}" +
      ".cp-theme{display:flex;flex-direction:column;align-items:center;gap:var(--s-1-5, 6px);padding:var(--s-2-5, 10px) var(--s-1, 4px);border:1px solid var(--line);" +
        "border-radius:var(--r-card);background:transparent;cursor:pointer;font-family:var(--font-body);font-size:var(--fs-footnote);" +
        "color:var(--fg-dim);text-transform:lowercase;}" +
      ".cp-theme:hover:not(:disabled){color:var(--fg);background:var(--bg-hover);}" +
      ".cp-theme:disabled{cursor:default;opacity:0.5;}" +
      ".cp-theme .theme-swatch{width:20px;height:20px;}" +
      ".cp-theme.is-active{border-color:var(--accent);color:var(--fg);box-shadow:0 0 0 1px var(--accent);}" +
      ".cp-out-form{display:block;margin:0 -14px -14px;}" +
      ".cp-out{display:block;width:100%;padding:var(--s-3, 12px) var(--s-3, 12px);border:0;border-top:1px solid var(--line);background:transparent;" +
        "cursor:pointer;text-align:left;font-family:var(--font-body);font-size:var(--fs-subhead);color:var(--fg-dim);text-transform:lowercase;}" +
      ".cp-out:hover{color:var(--fg);background:var(--bg-hover);}" +
      ".control-pane-btn[aria-expanded=true]{color:var(--accent);border-color:var(--accent);}" +
      /* phone: the pane hangs off liquid's dock, which already blurs, and a
         backdrop-filter nested inside another one blurs nothing. The glass fill
         alone let the status strip read straight through the pane. */
      '@media (max-width:640px){[data-theme="liquid"] .theme-picker-menu.control-pane-menu{background:var(--bg-elev);}}';
    var el = document.createElement("style");
    el.id = "hub-theme-picker-css";
    el.textContent = css;
    document.head.appendChild(el);
  }

  /* ---- injected universal stylesheet — the ENTIRE topbar plus the controls, so
     every hub page renders one identical bar that can NEVER drift (it used to:
     each page redefined the brand/crumb sizes in its own CSS — home 36px, jobs
     38px, batch 19px). Now the full layout lives here, token-based, one source.
     Injected after each page's own stylesheet so it wins; page CSS must NOT
     redefine the topbar, brand, or crumb selectors. Canonical = home reference. ---- */
  function injectUniversalCss() {
    if (document.getElementById("hub-universal-css")) return;
    var css =
      /* iPhone notch and home bar, one place (2026-11-07). The home-screen app draws
         under the status bar (black-translucent, app.py), so phone chrome pads by
         these. Tokens, not env() at each use: the desktop phone view (topbar.jsx)
         sets them to an iPhone's 47/34 so it shows what the phone really does. */
      ":root{--safe-t:env(safe-area-inset-top,0px);--safe-b:env(safe-area-inset-bottom,0px);}" +
      /* ---- full topbar layout: brand lockup (left) + page crumb (right) ---- */
      /* min-width:0 is load-bearing, not tidiness. Every module wraps its page
         in a `.shell` grid, and a grid item's automatic minimum size is its
         MIN-CONTENT — so a long crumb sized the shell's only column to the
         bar's min-content and the whole document scrolled sideways on a phone
         (/food/brooklyn-nyc: a 495px document in a 360px viewport). The crumb
         already knows how to ellipsise; without this it never got the chance. */
      ".topbar{display:flex;align-items:center;justify-content:space-between;min-width:0;" +
        "padding:var(--s-2) var(--s-4) var(--s-2) var(--s-5);border-bottom:1px solid var(--line);" +
        "background:var(--bg);min-height:56px;}" +
      ".topbar-l{display:flex;align-items:center;gap:var(--s-5);min-width:0;}" +
      /* ONE height for every control in the bar (theme, modules,
         sign-out). They used to size themselves from padding + their own font, so
         four fonts gave four heights. --ctl-h is the single source; the phone
         breakpoint below raises it to a 40px touch target. */
      ".topbar-r,.topbar-l{--ctl-h:32px;}" +
      ".brand-stack{display:flex;flex-direction:column;gap:var(--s-0-5, 2px);line-height:1;}" +
      ".brand-link{text-decoration:none;color:inherit;cursor:pointer;}" +
      /* margin:0 is load-bearing, not tidiness: the wordmark is an <h1> and the
         shared layer zeroes no UA margins, so without it the browser's 0.67em
         top and bottom made the bar 86px on any page whose own CSS did not
         happen to reset h1 (/work did not). */
      ".brand-wordmark{margin:0;font-family:var(--font-display);font-feature-settings:var(--feat-display);" +
        "font-weight:400;font-size:var(--fs-title);letter-spacing:0.04em;color:var(--fg);text-transform:lowercase;line-height:1;}" +
      ".brand-slogan{font-family:var(--font-display);font-feature-settings:var(--feat-meta);font-style:italic;" +
        "font-weight:400;font-size:var(--fs-caption);letter-spacing:0.06em;color:var(--accent);text-transform:lowercase;line-height:1;}" +
      /* brand mark — the hub tile sits to the LEFT of the wordmark+slogan lockup.
         The lockup's <a> is itself the column (.brand-stack.brand-link), so the
         mark rides as an absolutely-positioned ::before with a padding
         reservation: no wrapper element. The SVG carries its own blue
         field + white glyph, so it is theme-independent. */
      /* 32px is not a taste call: the glyph is drawn on a 4-unit grid in a 64
         box and goes soft at any size where that grid misses whole pixels (34
         and 40 both did). 32 is half scale, so every edge lands on a device
         pixel at 1x and the tile is 1:1 at 2x. Change only to another multiple
         of 16. */
      ".brand-stack.brand-link{position:relative;padding-left:calc(32px + var(--s-3));}" +
      ".brand-stack.brand-link::before{content:\"\";position:absolute;left:0;top:50%;" +
        "transform:translateY(-50%);width:32px;height:32px;border-radius:var(--r-2, 8px);" +
        "background:url(/static/assets/brand-mark.svg) center/contain no-repeat;}" +
      ".crumb-block{display:flex;flex-direction:column;gap:var(--s-0-5, 2px);min-width:0;padding-left:var(--s-4);" +
        "border-left:1px solid var(--line);margin-left:var(--s-3);}" +
      ".crumb{font-family:var(--font-display);font-feature-settings:var(--feat-display);font-weight:500;" +
        "font-size:var(--fs-body);color:var(--fg);letter-spacing:0.02em;text-transform:lowercase;line-height:1;" +
        "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
      /* a crumb's ancestor links (food, recipes detail): the way back out, dimmed until hovered.
         Promoted from food.css and recipes.css, fix plan A12. */
      ".crumb a{color:inherit;text-decoration:none;opacity:.62;}.crumb a:hover{opacity:1;color:var(--accent);}" +
      /* the title crumb links to its hub's base page (topbar.jsx hubHome) */
      ".crumb-home{cursor:pointer;}.crumb-home:hover,.crumb-home:focus-visible{color:var(--accent);}" +
      /* second crumb line — a live count or status under the page name. line-height:1 is what keeps it inside the 56px bar. */
      ".crumb-meta{font-family:var(--font-body);font-feature-settings:var(--feat-meta);font-style:italic;" +
        "font-size:var(--fs-footnote);line-height:1;color:var(--fg-dim);letter-spacing:0.01em;white-space:nowrap;}" +
      ".crumb-meta .sep{color:var(--fg-ghost);margin:0 var(--s-1-5, 6px);font-style:normal;}" +
      ".topbar-r{display:flex;align-items:center;gap:var(--s-2);position:relative;flex-shrink:0;}" +
      /* PHONE TOP BAR — rig decision E (2026-09-20, built 2026-09-23). The bar
         is identity only: back tab, mark, page name, one 48px row. Every control
         leaves it for a dock fixed to the bottom edge, in a fixed order (modules,
         light/dark, theme, trip access, then the page's own action pushed right).
         The old two-row bar spent 89px on itself, and 118px on /apply and /trips,
         where the extra button knocked the controls onto a third row. Half-screen
         and desktop are untouched: this whole block is phone-only. */
      "@media (max-width:640px){.topbar{flex-wrap:nowrap;gap:var(--s-3);box-sizing:border-box;" +
          "height:calc(48px + var(--safe-t));min-height:calc(48px + var(--safe-t));" +
          "padding:var(--safe-t) var(--s-4) 0;}" +
        ".topbar-l{flex:1 1 auto;min-width:0;gap:var(--s-3);}" +
        ".brand-wordmark,.brand-slogan,.crumb-meta{display:none;}" +
        /* the mark alone: the ::before sits in the padding, so the box is just its 32px */
        ".brand-stack.brand-link{padding-left:var(--s-7, 32px);min-height:32px;flex:none;}" +
        ".crumb-block{flex:1 1 auto;min-width:0;padding-left:0;margin-left:0;border-left:0;}" +
        /* the dock. position:relative is dropped for fixed, which still anchors
           the menus that hang off .topbar-r, so they only have to open upward. */
        ".topbar-r{--ctl-h:40px;position:fixed;left:0;right:0;bottom:0;z-index:1050;" +
          "height:calc(56px + var(--safe-b));padding:0 var(--s-3) var(--safe-b);" +
          "background:var(--bg-elev);border-top:1px solid var(--line);gap:var(--s-2);}" +
        "body{padding-bottom:calc(56px + var(--safe-b));}" +
        /* scrollIntoView and #anchor jumps land under the dock without this
           (a focused /apply row on phone Back sat fully behind it, 2026-09-25) */
        "html{scroll-padding-bottom:calc(56px + var(--safe-b));}" +
        /* right-handed: whatever the page added (+ new) and sign-out
           (its order:99 from the rule below) on the left, a spacer, then the chrome
           under the right thumb in desktop order (light/dark, theme, modules). */
        ".topbar-r>*{order:6;}.topbar-r>.module-launcher{order:104;}.topbar-r>.theme-picker{order:103;}" +
        '.topbar-r::after{content:"";order:100;flex:1 1 auto;}' +
        ".topbar-r .theme-picker-menu{top:auto;bottom:calc(100% + 6px);left:auto;right:0;}" +
        /* glyphs, not words: the theme's own name costs ~70px of a 390px dock */
        ".theme-picker-label{display:none;}.theme-picker-btn{padding-left:var(--s-2, 8px);padding-right:var(--s-2, 8px);}}" +
      ".theme-picker-btn,.launcher{height:var(--ctl-h);box-sizing:border-box;padding-top:0;padding-bottom:0;}" +
      /* modules: a drawn 2x2 grid at every size (topbar.jsx). 1 unit = 1px and 1px
         strokes on .5 coords, so every edge lands on a whole pixel; 16px of ink */
      ".launcher.module-launcher{width:var(--ctl-h);justify-content:center;padding-left:0;padding-right:0;}" +
      ".launcher-g.module-g{width:18px;height:18px;stroke-width:1;}" +
      /* modules fills the bar's height less one gap (--mod-g) above, below and to the
         right, so it never grows the bar and sits concentric with liquid's rounded
         island end (2026-10-17). It stretches to the content box, then the negative
         block margin eats the bar's padding down to the gap; --bar-py is that
         padding (liquid.css sets its own). 0,4,0 beats liquid's square-icon widths.
         Bigger than the 44px controls beside it on purpose: it is the bar's main
         control (mark 2026-12-13-230402 #1 send-back, "modules is meant to be more
         prominent"), so topbar.jsx marks it data-parity-ok.
         Not in the phone dock: there it stays a dock control. */
      "@media (min-width:641px){" +
        ".topbar{--mod-g:12px;--bar-py:var(--s-2);padding-right:var(--mod-g);}" +
        ".topbar-r{align-self:stretch;}" +
        /* last in the bar, after sign-out's order:99, so the gap is to the bar's edge */
        ".topbar-r>.module-launcher{order:100;}" +
        ".topbar .launcher.launcher-icon.module-launcher{align-self:stretch;height:auto;width:auto;aspect-ratio:1;" +
          "margin-block:calc(var(--mod-g) - var(--bar-py));}}" +
      /* sign-out sits at the far right of the cluster, after modules */
      '.topbar-r [title="sign out"]{order:99;}' +
      /* icon-only launcher (the trips account link): a square box,
         stroke glyph on currentColor like the fnav glyphs. */
      ".launcher-icon{width:var(--ctl-h);padding:0;justify-content:center;}" +
      ".launcher-g{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;}" +
      /* modules button (opens the box-cutout) */
      ".launcher{display:inline-flex;align-items:center;gap:var(--s-2);padding:var(--s-1-5, 6px) var(--s-3, 12px);" +
        "border:1px solid var(--line);border-radius:var(--r-card);background:transparent;" +
        "font-family:var(--font-body);font-feature-settings:var(--feat-meta);font-size:var(--fs-footnote);" +
        "letter-spacing:0.04em;color:var(--accent);text-transform:lowercase;cursor:pointer;" +
        "text-decoration:none;" +
        "transition:background 120ms ease-out,border-color 120ms ease-out,color 120ms ease-out;}" +
      ".launcher:hover{border-color:var(--accent-dim);background:var(--bg-elev);color:var(--fg);}" +
      /* the box-cutout grid modal */
      ".launch-scrim{position:fixed;inset:0;background:var(--launch-scrim);display:flex;" +
        /* 1200: above Leaflet's control layer (1000) so maps never paint over the modules popup */
        "align-items:flex-start;justify-content:center;padding-top:96px;padding-bottom:var(--s-4);" +
        "z-index:1200;backdrop-filter:blur(3px);}" +
      /* max-height + overflow-y at EVERY size, which the phone arm below has
         always had and the card never did. The card was sized by its tiles and
         clipped by overflow:hidden, so growing the launcher from 11 tiles to 13
         put the foot 29px past the fold at 1440x900 and the whole UTILITIES tier
         past it at 1024x768 — unreachable, because a fixed scrim gives nothing
         to scroll. Same failure the phone overlay was built to fix.
         100% resolves against the scrim's content box, so the padding above and
         below is the card's breathing room and no viewport maths is duplicated. */
      ".launch-panel{width:min(720px,92vw);background:var(--bg-elev);border:1px solid var(--line-strong);" +
        "border-radius:var(--r-card);max-height:100%;overflow-y:auto;overflow-x:hidden;" +
        "box-shadow:var(--modal-shadow);}" +
      /* pinned so the title and the count stay put while the tiers scroll under
         them — the phone arm already did this; the card needs it for the same
         reason now that it scrolls. */
      ".launch-head{display:flex;align-items:baseline;justify-content:space-between;padding:var(--s-4);" +
        "border-bottom:1px solid var(--line);position:sticky;top:0;z-index:1;background:var(--bg-elev);}" +
      ".launch-head .lbl{font-family:var(--font-display);font-feature-settings:var(--feat-display);font-weight:500;font-size:var(--fs-title);color:var(--fg);" +
        "letter-spacing:0.02em;text-transform:lowercase;}" +
      ".launch-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:1px;background:var(--line-soft);padding:1px;}" +
      ".launch-tile{display:flex;flex-direction:column;gap:var(--s-2);padding:var(--s-5) var(--s-4);" +
        "background:var(--bg-elev);border:0;text-align:left;cursor:pointer;transition:background 120ms ease-out;}" +
      /* hover = the "select the module" gesture: quiet hard-stop diagonal fill. */
      ".launch-tile:hover{background:linear-gradient(135deg,var(--accent-faint) 50%,var(--bg-elev-2) 50%);}" +
      ".launch-tile.is-current{cursor:default;}" +
      /* tiered launcher */
      ".launch-tier + .launch-tier{border-top:1px solid var(--line);}" +
      ".tier-label{font-family:var(--font-body);font-feature-settings:var(--feat-meta);font-weight:500;" +
        "font-size:var(--fs-caption);letter-spacing:0.18em;text-transform:uppercase;color:var(--fg-faint);padding:var(--s-4) var(--s-4) var(--s-2);}" +
      ".launch-grid.tier-home{grid-template-columns:1fr;}" +
      ".launch-tile.tile-home{flex-direction:row;align-items:center;justify-content:space-between;}" +
      ".launch-tile.tile-home .tile-name{font-size:var(--fs-large-title);}" +
      ".launch-tile.tile-home .tile-arrow{font-family:var(--font-body);font-size:var(--fs-title);color:var(--accent);line-height:1;}" +
      /* glyph + name on one line (treatment C). 20px is fixed
         everywhere including the wide home tile: the 1.2n+0.6 stroke grid the marks
         are drawn on only lands on whole pixels at 20px and 60px. */
      ".launch-tile .tile-row{display:flex;align-items:center;gap:var(--s-3);}" +
      ".launch-tile .tile-glyph{flex:0 0 auto;width:20px;height:20px;color:var(--fg-faint);" +
        "stroke:currentColor;fill:none;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round;" +
        "transition:color 120ms ease-out;}" +
      ".launch-tile:hover .tile-glyph{color:var(--fg-dim);}" +
      ".launch-tile .tile-name{font-family:var(--font-display);font-feature-settings:var(--feat-display);font-weight:500;font-size:var(--fs-title);color:var(--fg);" +
        "letter-spacing:0.02em;text-transform:lowercase;}" +
      /* phone-only dismiss; hidden on desktop, where the scrim gap and Escape
         already close the launcher. */
      ".launch-close{display:none;}" +
      /* ---- phone: the launcher becomes a full-bleed overlay ----
         As a floating card it did not fit. Ten to eleven tiles at two columns build
         a 1070-1190px panel, the scrim pinned its top 64px down inside an 844px
         viewport, and nothing scrolled: .launch-panel is overflow:hidden and a
         position:fixed scrim with visible overflow gives the user no way to reach
         what hangs below, so the bottom tier (vault-map) and the foot were simply
         unreachable on a phone. Now the panel IS the viewport and scrolls inside
         itself with the head pinned — same idiom as hub-slide-over.
         The max-height arm is the same bug from the other side: an iPhone in
         landscape is 844px WIDE, so a width-only query left it on the floating
         card in a 390px-tall viewport, still hanging 401px past the fold. 500px
         catches every phone in landscape (tallest ~430px) and no real desktop
         window. ponytail: a genuinely short desktop window (~600-700px tall) still
         clips the card, since the deliverable was "no desktop change".
         Keep last in this string: a media query adds no specificity, so source
         order is what makes it win over the .launch-* rules above. Desktop untouched above 640px wide /
         500px tall. */
      /* soft header bands (Workbench pick 2026-10-11): four columns, one per group, each under a band tinted in its group color; rows keep the 20px glyph in that color. Selectors carry .launch-panel so cobalt's tile border, hover drop and current-tile stripes stay off the rows. */
      ".launch-panel{width:min(1000px,94vw);padding-bottom:var(--s-5);}" +
      ".launch-cols{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--s-2, 8px);padding:var(--s-4) var(--s-3, 12px) 0;}" +
      ".launch-cols .g-today{--g:#e0a030;}.launch-cols .g-life{--g:#36b37e;}.launch-cols .g-career{--g:#5b8cff;}.launch-cols .g-system{--g:#a77bff;}" +
      ".launch-panel .launch-cols .launch-tier{border-top:0;}" +
      ".launch-panel .launch-cols .tier-label{margin:0 var(--s-1-5, 6px) var(--s-2, 8px);padding:var(--s-2, 8px) var(--s-2-5, 10px);border-radius:var(--r-1, 4px);font-size:var(--fs-footnote);font-weight:600;background:color-mix(in srgb,var(--g) 18%,transparent);color:color-mix(in srgb,var(--g) 55%,var(--fg));}" +
      ".launch-panel .launch-cols .launch-grid{grid-template-columns:1fr;gap:0;background:transparent;padding:0;}" +
      ".launch-panel .launch-cols .launch-tile{min-height:48px;padding:0 var(--s-3, 12px);justify-content:center;border:0;border-radius:var(--r-1, 4px);background:transparent;box-shadow:none;transform:none;}" +
      ".launch-panel .launch-cols .launch-tile:hover{background:var(--accent-faint);box-shadow:none;transform:none;}" +
      ".launch-panel .launch-cols .launch-tile.is-current{background:color-mix(in srgb,var(--accent) 32%,transparent);box-shadow:none;}" +
      ".launch-panel .launch-cols .tile-glyph{color:var(--g);}" +
      ".launch-panel .launch-cols .tile-name{font-size:var(--fs-body);}" +
      "@media (max-width:640px),(max-height:500px){" +
        ".launch-scrim{padding:0;align-items:stretch;}" +
        /* dvh so iOS Safari's collapsing toolbar cannot park the foot under it */
        ".launch-panel{width:100%;height:100vh;height:100dvh;border:0;border-radius:0;box-sizing:border-box;padding-top:var(--safe-t);" +
          "overflow-y:auto;-webkit-overflow-scrolling:touch;}" +
        ".launch-head{position:sticky;top:0;z-index:1;align-items:center;background:var(--bg-elev);}" +
        ".launch-close{display:inline-flex;align-items:center;min-height:44px;padding:0 var(--s-2);" +
          "border:0;background:transparent;cursor:pointer;font-family:var(--font-body);" +
          "font-feature-settings:var(--feat-meta);font-size:var(--fs-footnote);letter-spacing:0.06em;" +
          "text-transform:lowercase;color:var(--fg-dim);}" +
        ".launch-grid{grid-template-columns:repeat(2,minmax(0,1fr));}" +
        // last tile of an odd tier spans both columns, so two columns leave no
        // tile-shaped hole.
        ".launch-grid>.launch-tile:last-child:nth-child(odd){grid-column:1/-1;}" +
        ".launch-tile .tile-row{min-width:0;}" +
        ".launch-tile .tile-name{min-width:0;font-size:var(--fs-body);overflow-wrap:anywhere;}" +
        ".launch-tile:last-child:nth-child(odd) .tile-name{font-size:var(--fs-body);}" +
        ".launch-panel .launch-cols{grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--s-2-5, 10px);padding:var(--s-4) var(--s-2-5, 10px) 0;}" +
        ".launch-panel .launch-cols .launch-tile{padding:0 var(--s-2-5, 10px);}" +
        ".launch-panel .launch-cols .tile-name{font-size:var(--fs-body);}" +
      "}";
    var el = document.createElement("style");
    el.id = "hub-universal-css";
    el.textContent = css;
    document.head.appendChild(el);
  }

  /* ---- surface (light/dark): ONE owner for the whole hub ----
     The light/dark control used to be hand-rolled in every page (its own button
     markup + click handler + storage key), which is how it drifted — some pages
     showed the home hub's ☾/☀ icon, others a dot + the word "dark"/"light", and
     vault-map even persisted to a different key ("hub:surface" vs the canonical
     "hub.surface") so the choice didn't carry across pages. Now this is the one
     owner: topbar.jsx's toggle calls HubTheme.surface, which persists to the one
     canonical key and fires hub:surfacechange. The page's pre-paint no-flash
     <head> snippet still seeds data-surface before first paint (it must, to avoid
     a flash); that's the only surface code left in a page. */
  var SURFACE_KEY = "hub.surface";
  var LEGACY_SURFACE_KEY = "hub:surface"; // old colon key — migrated away on write
  function currentSurface() {
    var s = root.getAttribute("data-surface");
    return (s === "light" || s === "dark") ? s : "dark";
  }
  function setSurface(s) {
    if (s !== "light" && s !== "dark") s = "dark";
    root.setAttribute("data-surface", s);
    try { localStorage.setItem(SURFACE_KEY, s); localStorage.removeItem(LEGACY_SURFACE_KEY); } catch {}
    document.dispatchEvent(new CustomEvent("hub:surfacechange", { detail: { surface: s } }));
  }
  function toggleSurface() { setSurface(currentSurface() === "dark" ? "light" : "dark"); }

  /* liquid's top bar becomes an island only when the whole page scrolls (set 13 pick; his words 2026-12-24:
     "the scroll only happens in a isolated window on the page ... we should not have the top bar turn island
     in these cases"). The whole page is the document, or one region as wide as the window that starts at the
     bar's foot (Home, /recipes, /gaming, /trips). A pane beside a rail, a list in a card, a chat thread or a
     menu leaves the bar flush. Held until every region is back at the top, so a full-screen panel closing
     over a scrolled page cannot clear it. Other themes carry the attribute and ignore it. */
  function watchScroll() {
    if (watchScroll.on) return;
    watchScroll.on = true;
    var down = new Set();
    document.addEventListener("scroll", function (e) {
      var bar = document.querySelector(".topbar");
      var doc = e.target === document, el = doc ? document.scrollingElement : e.target;
      if (!bar || !el || el.clientHeight < window.innerHeight / 2) return;
      if (!doc) {
        var r = el.getBoundingClientRect();
        if (r.width < window.innerWidth - 2 || r.top > bar.offsetTop + bar.offsetHeight + 1) return;
      }
      el.scrollTop > 24 ? down.add(el) : down.delete(el);
      down.forEach(function (d) { if (!d.isConnected) down.delete(d); });
      bar.toggleAttribute("data-scrolled", down.size > 0);
    }, { capture: true, passive: true });
  }

  /* rung 3 lens (2026-10-10 spike): blur stays native in CSS, the SVG filter only displaces.
     The map is a rounded-rect edge band, displacement along the edge normal, strongest at the rim,
     R = x, G = y (port of lens_map in the vault's liquid-material-gen.py). A filter region is fixed
     px, so each tagged element gets its own filter, rebuilt when its box settles. */
  var LENSES = { bar: ".topbar", island: ".topbar-l", dock: ".topbar-r", drawer: ".hub-t3p-rail > .hub-nav-rail" };
  var LENS_BEZEL = 16, LENS_POWER = 2.2, LENS_SCALE = 18; // spike values: edge band px, falloff, bend px

  function lensMap(w, h, r, bezel) {
    var c = document.createElement("canvas");
    c.width = w; c.height = h;
    var ctx = c.getContext("2d"), img = ctx.createImageData(w, h), d = img.data;
    for (var j = 0; j < h; j++) for (var i = 0; i < w; i++) {
      var px = i + .5 - w / 2, py = j + .5 - h / 2;
      var qx = Math.abs(px) - (w / 2 - r), qy = Math.abs(py) - (h / 2 - r);
      var nx, ny, dist;
      if (qx > 0 && qy > 0) { var l = Math.hypot(qx, qy); dist = r - l; nx = qx / l; ny = qy / l; }
      else if (qx > qy) { dist = r - qx; nx = 1; ny = 0; }
      else { dist = r - qy; nx = 0; ny = 1; }
      var m = dist >= 0 && dist < bezel ? (1 - dist / bezel) ** LENS_POWER : 0;
      var k = (j * w + i) * 4;
      d[k] = 128 - (px < 0 ? -nx : nx) * m * 127;
      d[k + 1] = 128 - (py < 0 ? -ny : ny) * m * 127;
      d[k + 2] = 128; d[k + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return c.toDataURL();
  }

  function buildLens(name, el) {
    var w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
    if (!w || !h || el.dataset.lensSize === w + "x" + h) return;
    el.dataset.lensSize = w + "x" + h;
    var r = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, h / 2, w / 2);
    var svg = document.getElementById("lgLens");
    if (!svg) {
      svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.id = "lgLens";
      svg.setAttribute("aria-hidden", "true");
      svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
      document.body.appendChild(svg);
    }
    /* double-buffered: rewriting the filter the glass is drawn through left a frame or two with no map
       loaded yet, so the glass flickered right after the island settled (Sam 2026-10-17). The new
       map goes into the idle filter, and the element's --lg-lens-<name> flips to it once the map decodes */
    var id = "lg-lens-" + name + (el.style.getPropertyValue("--lg-lens-" + name).indexOf("-a)") >= 0 ? "-b" : "-a");
    var f = document.getElementById(id);
    if (!f) { f = document.createElementNS("http://www.w3.org/2000/svg", "filter"); f.id = id; svg.appendChild(f); }
    f.setAttribute("x", 0); f.setAttribute("y", 0); f.setAttribute("width", w); f.setAttribute("height", h);
    f.setAttribute("filterUnits", "userSpaceOnUse");
    f.setAttribute("color-interpolation-filters", "sRGB");
    var map = lensMap(w, h, r, Math.min(LENS_BEZEL, h / 2)), img = new Image();
    f.innerHTML = '<feImage href="' + map + '" x="0" y="0" width="' + w + '" height="' + h + '" result="m"/>' +
      '<feDisplacementMap in="SourceGraphic" in2="m" scale="' + LENS_SCALE + '" xChannelSelector="R" yChannelSelector="G"/>';
    img.src = map;
    var flip = function () {
      // a newer build for this element took over meanwhile: leave its flip to it
      if (el.dataset.lensSize !== w + "x" + h) return;
      requestAnimationFrame(function () { requestAnimationFrame(function () { el.style.setProperty("--lg-lens-" + name, "url(#" + id + ")"); }); });
    };
    (img.decode ? img.decode() : Promise.resolve()).then(flip, flip);
  }

  /* rebuilds a lens 250ms after its box stops changing, so the radius is read after the island's
     200ms transition. Runs again on load: home's React bar is not in the DOM at DOMContentLoaded.
     ponytail: keyed on box size only; a theme flip that keeps the size but changes the radius
     keeps the old lens until the next resize. */
  var lensTimers = {}, lensRO = null;
  function scheduleLens(name, el) {
    clearTimeout(lensTimers[name]);
    // a page's first one waits until it has opened: drawing the maps took 70 ms in the middle of it
    var wait = el.dataset.lensSize ? 250 : Math.max(250, 1500 - performance.now());
    lensTimers[name] = setTimeout(function () { if (root.getAttribute("data-glass") === "refract") buildLens(name, el); }, wait);
  }
  function mountLenses() {
    if (!window.ResizeObserver) return;
    lensRO = lensRO || new ResizeObserver(function (entries) {
      entries.forEach(function (e) { scheduleLens(e.target.dataset.lens, e.target); });
    });
    Object.keys(LENSES).forEach(function (name) {
      var el = document.querySelector(LENSES[name]);
      if (el && !el.dataset.lens) { el.dataset.lens = name; lensRO.observe(el); }
    });
  }

  /* liquid's scroll bar (hub-scrollbar-2 pick): its own files, shown only under liquid by its css */
  function mountScrollbar() {
    var css = document.createElement("link"); css.rel = "stylesheet"; css.href = "/static/css/liquid-scrollbar.css";
    var js = document.createElement("script"); js.src = "/static/js/liquid-scrollbar.js";
    document.head.append(css, js);
  }
  /* liquid's select menu (hub-glass-dropdown pick A): its css is in components.css, the script acts only under liquid */
  function mountSelect() {
    var js = document.createElement("script"); js.src = "/static/js/liquid-select.js";
    document.head.append(js);
  }
  /* one hover tooltip for every title= (hub-tooltip pick A); its css is in components.css */
  function mountTooltip() {
    var js = document.createElement("script"); js.src = "/static/js/hub-tooltip.js";
    document.head.append(js);
  }

  /* liquid's gliding tab pill (hub-tab-indicator pick A): its css is in liquid.css, the script acts only under liquid */
  function mountTabGlide() {
    var js = document.createElement("script"); js.src = "/static/js/tab-glide.js";
    document.head.append(js);
  }

  /* The bottom bar floats off its edge in the iPhone home-screen app, and nowhere a test browser can show.
     So that app reads the screen's numbers once a day, and again when the bar is over 24px from where it
     belongs, tries one correction nobody can see, and posts the numbers from before and after
     (speed/phone_float.py). It fails open: a recorder that throws must never cost a page its theme or bars. */
  var FLOAT_KEY = "hub-phone-float", FLOAT_PX = 24;
  function floatState() {
    var s = {};
    try { s = JSON.parse(localStorage.getItem(FLOAT_KEY)) || {}; } catch {}
    return { day: s.day, last: Object.assign({}, s.last), queue: Array.isArray(s.queue) ? s.queue : [] };
  }
  function floatStore(s) { try { localStorage.setItem(FLOAT_KEY, JSON.stringify(s)); } catch {} }
  // the file's one send. XMLHttpRequest as in hub-timing.js: early-fetch.js reads a fetch POST as the page saving something
  function floatPost(row, done) {
    var x = new XMLHttpRequest();
    x.open("POST", "/speed/api/phone-float");
    x.setRequestHeader("Content-Type", "application/json");
    x.onloadend = function () { try { done(x.status); } catch {} };
    x.send(JSON.stringify(row));
  }
  // a fault sits in the phone's storage, newest 5, from when it is found until the Hub takes it (2xx) or refuses it
  // (a 4xx other than 429). A page that dies, a Hub that is capped or down, no answer: it stays for a later trigger,
  // at the back of the line. Rows are told apart by their JSON text. was: the text of the stored row this one takes
  // the place of. wait: store it and send nothing yet. Gives back the row's own text.
  // A row two triggers send at once is still saved once: the Hub takes one fault in 10 s
  function floatFault(row, was, wait) {
    var text = JSON.stringify(row), s = floatState();
    var other = function (q) { var t = JSON.stringify(q); return t !== text && t !== was; };
    s.queue = s.queue.filter(other).concat([row]).slice(-5);
    floatStore(s);
    if (!wait) floatPost(row, function (status) {
      var taken = status > 199 && status < 300, refused = status > 399 && status < 500 && status !== 429;
      if (!taken && !refused) return;
      var later = floatState();
      later.queue = later.queue.filter(function (q) { return JSON.stringify(q) !== text; });
      floatStore(later);
    });
    return text;
  }
  // an empty box over the whole window: its height is where the browser ends the fixed area, its padding the safe areas
  function floatProbe(doc, id, padT, padB) {
    try {
      var el = doc.getElementById(id);
      if (!el) {
        el = doc.createElement("div");
        el.id = id;
        el.style.cssText = "position:fixed;inset:0;visibility:hidden;pointer-events:none;padding-top:" + padT + ";padding-bottom:" + padB;
        doc.body.appendChild(el);
      }
      return el;
    } catch { return null; }
  }
  // in the top document, one for every page in a frame; it is also what the correction switches off and on
  function floatTopProbe() {
    return floatProbe(window.top.document, "hub-float-probe", "env(safe-area-inset-top)", "env(safe-area-inset-bottom)");
  }
  function floatNumbers() {
    var T = window.top, frame = window.frameElement, bar = document.querySelector(".topbar-r");
    var probe = floatTopProbe(), own = floatProbe(document, "hub-float-probe-own", "var(--safe-t)", "var(--safe-b)");
    var box = frame ? frame.getBoundingClientRect() : { top: 0, height: T.innerHeight };
    var tag = T.document.querySelector('meta[name="viewport"]');
    // one decimal, and null for anything that cannot be read
    var num = function (read) {
      try { var v = parseFloat(read()); return isFinite(v) ? Math.round(v * 10) / 10 : null; } catch { return null; }
    };
    return {
      screen_h: num(() => T.screen.height), screen_w: num(() => T.screen.width),
      win_h: num(() => T.innerHeight), win_w: num(() => T.innerWidth),
      vv_h: num(() => T.visualViewport.height), vv_top: num(() => T.visualViewport.offsetTop),
      top_scroll_y: num(() => T.scrollY), probe_h: num(() => probe.getBoundingClientRect().height),
      // the bar's bottom edge in the top window: its edge in this page plus where this page's frame starts
      bar_bottom: num(() => bar.getBoundingClientRect().bottom + box.top), bar_gap: num(() => getComputedStyle(bar).bottom),
      frame_top: num(() => box.top), frame_h: num(() => box.height),
      safe_t: num(() => getComputedStyle(own).paddingTop), safe_b: num(() => getComputedStyle(own).paddingBottom),
      top_safe_t: num(() => T.getComputedStyle(probe).paddingTop), top_safe_b: num(() => T.getComputedStyle(probe).paddingBottom),
      top_cover: tag && /viewport-fit=cover/.test(tag.content) ? 1 : 0,
      // the phone's clock: a fault that waits keeps the time it was found, and two with equal numbers stay two rows
      at: Date.now()
    };
  }
  // absolute, never against the first load, so a phone that opens already short is caught. A suspicion, not proof.
  function floatOff(n) {
    // a term with an unreadable number in it says nothing
    var term = function (a, b, c) { return a === null || b === null || c === null ? 0 : a - b - c; };
    // safe top 0 beside a safe bottom: iOS drew the clock strip above the page, so a healthy window is that much
    // shorter than the screen. 62px is the tallest iPhone's strip
    var strip = n.top_safe_t === 0 && n.top_safe_b > 0 ? 62 : FLOAT_PX;
    return term(n.screen_h, n.win_h, 0) > strip || term(n.vv_top, 0, 0) > FLOAT_PX ||
      Math.abs(term(n.win_h, n.bar_gap, n.bar_bottom)) > FLOAT_PX;
  }
  function phoneFloat() {
    // a page inside another page (Workbench's live view, a page being saved for the phone) is not the screen:
    // only the top window records, or a page the Hub's outer page took in (hub-shell.js adopt)
    if (window.top !== window && !window.hubShell) return;
    // signed out or a guest's page (topbar.jsx wbTop uses the same test): the address is not there
    if (!(window.MODULES || []).length) return;
    var T = window.top, path = location.pathname;
    // a phone: a screen 640 px wide or less, so no iPad or computer in a narrow window; the window test keeps a phone held sideways out
    if (Math.min(T.screen.width, T.screen.height) > 640) return;
    var phone = matchMedia("(max-width: 640px)");
    var row = function (kind, event, focus, attempted, before, after) {
      return { v: 1, kind: kind, event: event, path: path, framed: T === window ? 0 : 1, focus: focus,
        ua: navigator.userAgent.slice(0, 300), attempted: attempted, before: before, after: after };
    };
    // the text of the stored fault whose after numbers are not read yet, which is not sent as it is.
    // ponytail: this page's own. Another page triggered inside those 500 ms sends that row, and the Hub then gets
    // it twice, once with its after numbers; mark the row in storage if that ever shows up
    var half = "";
    function measure(event) {
      // only the page on screen reports (the outer page keeps a kept frame hidden), and never sideways
      if (document.hidden || !phone.matches) return;
      var s = floatState(), now = Date.now(), before = floatNumbers(), el = document.activeElement;
      var today = new Date(now - new Date(now).getTimezoneOffset() * 60000).toISOString().slice(0, 10);   // his day, not UTC's
      // a focused field means the keyboard is up, which moves all of this on purpose. A field inside a frame shows
      // here only as the frame, and a frame cannot always be read, so a focused frame counts as a field: a float
      // goes unseen until a trigger after focus has left the frame
      var focus = el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|IFRAME)$/.test(el.tagName)) ? el.tagName.slice(0, 16) : "";
      // one fault row a page a minute. ponytail: last keeps an entry for every page that ever faulted; trim it if that grows
      var fault = !focus && floatOff(before) && !(now - s.last[path] < 60000);
      // the Hub takes one fault in 10 s, so one waiting fault goes per trigger, the one longest untried
      var held = s.queue.find(function (q) { return JSON.stringify(q) !== half; });
      if (fault) { s.last[path] = now; floatStore(s); }
      if (held) floatFault(held);
      if (s.day !== today) floatPost(row("sample", event, focus, 0, before, null), function (status) {
        if (status < 200 || status > 299) return;
        var later = floatState();
        later.day = today;
        floatStore(later);
      });
      if (!fault) return;
      var probe = floatTopProbe();
      if (!probe) return floatFault(row("fault", event, focus, 0, before, null));
      // stored before its after numbers are read: a page that dies in the next 500 ms still leaves the before ones
      half = floatFault(row("fault", event, focus, 1, before, null), "", 1);
      // the correction: off, one layout read, back on. The box is the recorder's own, so nothing on screen can move
      probe.style.display = "none";
      void probe.offsetHeight;
      probe.style.display = "";
      setTimeout(function () {
        var was = half;
        half = "";
        try { floatFault(row("fault", event, focus, 1, before, floatNumbers()), was); } catch {}
      }, 500);
    }
    // a burst of events is one measurement 700 ms after its last, named for its first: the time a closing keyboard
    // takes to slide away. Every burst waits it, since a field inside a frame sends no focusout here when it loses focus
    var first = "", timer = 0;
    var burst = function (event) {
      first = first || event;
      clearTimeout(timer);
      timer = setTimeout(function () {
        var name = first;
        first = "";
        try { measure(name); } catch {}
      }, 700);
    };
    // the top window outlives a page in a frame, so a page that leaves takes its listeners with it.
    // One put aside to come back whole keeps them: that return is the only pageshow this can hear.
    // The outer page says a kept page is shown on that page's own document (hub-shell.js tell), not the top window
    var ac = new AbortController();
    window.addEventListener("pagehide", function (e) { if (!e.persisted) ac.abort(); });
    [[document, "focusout", "blur"], [document, "visibilitychange", "return"], [T, "visibilitychange", "return"],
      [T, "pageshow", "return"], [T, "orientationchange", "rotate"],
      [T, "resize", "viewport"], [T.visualViewport, "resize", "viewport"], [T.visualViewport, "scroll", "viewport"]].forEach(function (l) {
      if (l[0]) l[0].addEventListener(l[1], function () { burst(l[2]); }, { signal: ac.signal, passive: true });
    });
    burst("load");
  }
  function mountPhoneFloat() {
    try {
      var alone = function (w) { return w.navigator.standalone || w.matchMedia("(display-mode: standalone)").matches; };
      if (location.pathname === "/login" || location.pathname.startsWith("/public/") || !(alone(window) || alone(window.top))) return;
      // autoMount runs before the page is drawn, so the set-up waits for load and one frame
      var go = function () { requestAnimationFrame(function () { try { phoneFloat(); } catch {} }); };
      if (document.readyState === "complete") go();
      else window.addEventListener("load", go, { once: true });
    } catch {}
  }

  function autoMount() {
    injectCss();
    injectUniversalCss();
    mountScrollbar();
    mountPhoneFloat();
    mountSelect();
    mountTooltip();
    mountTabGlide();
    watchScroll();
    mountLenses();
    window.addEventListener("load", mountLenses, { once: true });
  }

  applyGlass();
  window.HubTheme = { get: current, set: setTheme, glass: { get: getGlass, set: setGlass }, list: THEMES.slice(), meta: meta, injectCss: injectCss, slogan: () => sloganFor(current()), slogans: THEME_SLOGANS,
    surface: { get: currentSurface, set: setSurface, toggle: toggleSurface } };

  // chosen in another open page: this one follows, kept pages of the Hub's outer page above all
  addEventListener("storage", function (e) {
    if (e.key === SURFACE_KEY && e.newValue && e.newValue !== currentSurface()) setSurface(e.newValue);
    if (e.key === GLASS_KEY) applyGlass();
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", autoMount);
  } else {
    autoMount();
  }
})();

/* Pour (Workbench pick 2026-10-15): every expand/collapse in the Hub glides.
   One delegated listener instead of a wrapper in each component. On a click of
   anything carrying aria-expanded it measures the toggle's nearest three
   ancestors, lets the page re-render, then glides the nearest one whose height
   changed and fades its newly shown rows in, 30ms apart. <details> height is
   CSS (base.css); this only adds its row fade.
   Sections wrapped in <HubCollapse> (topbar.jsx) fade their rows out on close
   too; this listener stands aside for those. ponytail: an unwrapped toggle's
   close is the box gliding shut with its rows already gone; wrap it to fade
   them. Table-row toggles are skipped (a row group cannot clip its height),
   and so is anything inside [data-own-motion], which animates itself. */
(() => {
  var OPEN = { duration: 420, easing: "cubic-bezier(.16,1,.3,1)" };
  // same settle as topbar.jsx's HubCollapse close: fast start, soft landing, longer for taller boxes
  var CLOSE_EASE = "cubic-bezier(.22,1,.36,1)";
  var closeMs = function (h) { return Math.min(560, Math.max(340, 280 + h * 0.25)); };
  var still = matchMedia("(prefers-reduced-motion: reduce)");
  var shown = function (el) { return el.getClientRects().length > 0; };
  var kids = function (el) { return [].slice.call(el.children); };

  function pourIn(els) {
    els.slice(0, 10).forEach(function (el, i) {
      el.animate([{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }],
        { duration: 460, easing: OPEN.easing, delay: 40 + i * 30, fill: "backwards" });
    });
  }

  document.addEventListener("click", function (e) {
    if (still.matches || !e.target.closest) return;
    var t = e.target.closest("summary, [aria-expanded]");
    if (!t) return;
    if (t.tagName === "SUMMARY") {
      var d = t.parentElement;
      if (d && d.tagName === "DETAILS" && !d.open) requestAnimationFrame(function () {
        if (d.open) pourIn(kids(d).filter(function (c) { return c !== t; }));
      });
      return;
    }
    // a [data-own-motion] container runs its own open/close (purchases order cards), so two glides never fight
    if (t.closest("tr, [data-own-motion]")) return;
    var boxes = [];
    for (var el = t.parentElement; el && boxes.length < 3 && el !== document.body; el = el.parentElement) {
      boxes.push({ el: el, h: el.getBoundingClientRect().height, was: new Set(kids(el).filter(shown)) });
    }
    // capture phase + rAF: measured before React's handler runs, re-measured after it rendered
    requestAnimationFrame(function () {
      var outer = boxes.length && boxes[boxes.length - 1].el;
      // a <HubCollapse> (topbar.jsx) already animating in here owns this toggle
      if (outer && document.getAnimations().some(function (a) {
        var el = a.effect && a.effect.target;
        return el && el.closest && el.closest(".hub-collapse") && outer.contains(el);
      })) return;
      for (var i = 0; i < boxes.length; i++) {
        var b = boxes[i], h1 = b.el.getBoundingClientRect().height;
        if (Math.abs(h1 - b.h) < 1) continue;
        b.el.animate([{ height: b.h + "px", overflow: "clip" }, { height: h1 + "px", overflow: "clip" }], h1 > b.h ? OPEN : { duration: closeMs(b.h - h1), easing: CLOSE_EASE });
        var fresh = kids(b.el).filter(function (c) { return !b.was.has(c) && shown(c); });
        if (fresh.length === 1 && fresh[0].children.length > 1) fresh = kids(fresh[0]);
        return pourIn(fresh);
      }
      // nothing changed height (a popover or menu): just pour in what appeared
      var p = boxes[0];
      if (p) pourIn(kids(p.el).filter(function (c) { return c !== t && !p.was.has(c) && shown(c); }));
    });
  }, true);
})();
