/* The Hub top bar: ONE React component for every page (2026-10-12).

   It used to exist twice, a React copy here in chrome.jsx and a DOM-building copy
   in theme-switch.js, and each React app kept its own light/dark state and its own
   launcher on top. Now there is this file and nothing else.

   React pages (home, purchases, work) render <Topbar crumb="work" /> in their own
   tree. Every other page ships a <header class="topbar"> holding only its own
   extras, and the bottom of this file renders the same bar into it. Each extra
   carries data-slot saying where it goes:
     crumb  inside the crumb block: the page title itself, a pill, a section line
     lead   between the brand and the crumb (the phone section toggle on news, trips)
     left   after the crumb block (jobs' view modes)
     right  ahead of the controls; also where an untagged child lands
   They are MOVED into place, not copied, so ids and listeners a page script has
   already bound keep working.

   Wrapped in an IIFE because plain pages load it next to their own globals; only
   the names exported at the bottom leave it. Behaviour (theme, glass, surface,
   back) stays in theme-switch.js, which must load first; this file only renders. */
(() => {
const { useState, useEffect, useRef, useLayoutEffect } = React;

/* ---------------- useDialogA11y (shared) ----------------
   Modal accessibility in one place: focus trap + Escape-to-close + focus restore.
   Attach the returned ref to the dialog PANEL and give that panel
   role="dialog" aria-modal="true" and an aria-label. On open it moves focus into
   the dialog; Tab/Shift-Tab cycle within it (no escaping to the dimmed page
   behind the scrim); on close focus returns to the element that opened it.
   `active` gates it for self-rendering launchers that stay mounted when closed
   (pass the open flag); modals mounted only while open can omit it.
   Lives here because the launcher needs it on every page; exported as a global
   for the React pages' own dialogs. */
function useDialogA11y(onClose, active = true) {
  const ref = useRef(null);
  useEffect(() => {
    if (!active) return;
    const panel = ref.current;
    if (!panel) return;
    const prevFocus = document.activeElement;
    const focusables = () => Array.from(panel.querySelectorAll(
      'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
    ));
    // move focus into the dialog (first field/control, else the panel itself)
    (focusables()[0] || panel).focus();
    const onKey = (e) => {
      if (e.key === "Escape") { onClose?.(); return; }
      if (e.key !== "Tab") return;
      const items = focusables();
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (prevFocus?.focus) prevFocus.focus();
    };
  }, [active]);
  return ref;
}

/* in-page navigation (Workbench rows, trips crew) moves the URL by pushState / replaceState, which fire
   no event: each one, and Back, raises hub:urlchange so the pins read the page he is on (run 29 finding 202).
   A microtask, so a page calling these inside its own render never updates the bar mid-render */
["pushState", "replaceState"].forEach((k) => {
  const f = history[k];
  history[k] = function () { const r = f.apply(this, arguments); queueMicrotask(() => document.dispatchEvent(new Event("hub:urlchange"))); return r; };
});
addEventListener("popstate", () => document.dispatchEvent(new Event("hub:urlchange")));

/* re-render on a document event; the bar has no props that change */
function useDocEvent(name) {
  const [, bump] = useState(0);
  useEffect(() => {
    const on = () => bump((n) => n + 1);
    document.addEventListener(name, on);
    return () => document.removeEventListener(name, on);
  }, []);
}

/* ---------------- phone view ----------------
   The gear's "phone" row (his ask 2026-11-07): the desktop bar stays, and under it the
   same page runs at 390x844 in a same-origin iframe, so its phone CSS fires as on his
   phone. Remembered in localStorage, so it follows him page to page. Desktop top windows
   only: the iframe copy and phones never open one.
   ponytail: width media queries only; pointer:coarse rules do not fire in the frame. */
const PHONE_KEY = "hub.phoneview";
const hubTop = window.hubTop || (() => window.top === window);   // early-fetch.js
const phoneOk = () => hubTop() && !!window.matchMedia && matchMedia("(pointer:fine)").matches;
const phoneStored = () => { try { return localStorage.getItem(PHONE_KEY) === "1"; } catch { return false; } };
// Chrome leaves a frame blank when two of the pages around it have its own address, which is where the phone
// sits inside the Hub's outer page, so there its address carries a mark that never reaches the address bar.
const PHONE_MARK = "hub-phone=1";
const phoneSrc = () => location.pathname + (window.hubShell ? `${location.search ? `${location.search}&` : "?"}${PHONE_MARK}` : location.search) + location.hash;
const phoneAt = (l) => l.pathname + l.search.replace(/([?&])hub-phone=1(&|$)/, (_, a, b) => (b ? a : "")) + l.hash;
function phoneView(on) {
  try { if (on) localStorage.setItem(PHONE_KEY, "1"); else localStorage.removeItem(PHONE_KEY); } catch { /* per-viewer nicety */ }
  const html = document.documentElement;
  html.classList.toggle("hub-phone", on);
  let el = document.getElementById("hub-phone-view");
  if (!on) {
    if (!el) return;
    // back to desktop on the page the phone was showing, not the one phone view opened on (his report 2026-11-12:
    // news -> phone -> recipes -> desktop landed on news)
    let u = null;
    try { u = phoneAt(el.querySelector("iframe").contentWindow.location); } catch { /* frame off the Hub */ }
    el.remove();
    if (u && u !== location.pathname + location.search + location.hash) location.assign(u);
    return;
  }
  if (el) return;
  if (!document.getElementById("hub-phone-css")) {
    const s = document.createElement("style"); s.id = "hub-phone-css";
    // the bar rides above the overlay so the gear menu still opens over it; 1050 sits under the launcher (1200)
    s.textContent = "html.hub-phone,html.hub-phone body{overflow:hidden}" +
      "html.hub-phone header.topbar{position:relative;z-index:1100}" +
      // frosted glass over the page itself (his ask 2026-11-07: liquid glass, not flat black); the page
      // behind sits at the top with its theme wall, so the blur picks up its colour.
      "#hub-phone-view{position:fixed;left:0;right:0;bottom:0;z-index:1050;display:flex;justify-content:center;align-items:flex-start;padding:var(--s-4, 16px) 0;box-sizing:border-box;overflow:hidden;" +
      "background:linear-gradient(135deg,rgba(255,255,255,.22),rgba(255,255,255,.04) 45%,rgba(255,255,255,.14)),color-mix(in srgb,var(--bg) 30%,transparent);" +
      "-webkit-backdrop-filter:blur(48px) saturate(190%);backdrop-filter:blur(48px) saturate(190%)}" +
      // where glass is turned off (liquid's solid setting, a11y modes) the blur goes, so the fill turns opaque
      ":root[data-glass=\"solid\"] #hub-phone-view{background:var(--bg)}" +
      // liquid solid: the theme's own colour wall (liquid.css body::before, same tokens), still not flat black
      ":root[data-theme=\"liquid\"][data-glass=\"solid\"] #hub-phone-view{background:radial-gradient(60% 60% at 10% 0%,rgb(var(--lg-hue-1) / var(--lg-wall-a1)),transparent 70%),radial-gradient(55% 65% at 95% 35%,rgb(var(--lg-hue-2) / var(--lg-wall-a2)),transparent 70%),radial-gradient(70% 50% at 40% 100%,rgb(var(--lg-hue-3) / var(--lg-wall-a3)),transparent 70%),var(--lg-wall-base)}" +
      "@media (prefers-reduced-transparency: reduce),(prefers-contrast: more),(forced-colors: active){#hub-phone-view{background:var(--bg)}}" +
      // the page lays out at a real 390x844 and the whole frame is scaled to the window height
      // (his ask 2026-11-07: fill the height but keep the phone's shape); fit() below sets the scale
      "#hub-phone-view .pv-phone{position:relative;flex:none}" +
      "#hub-phone-view iframe{position:absolute;left:0;top:0;width:390px;height:844px;box-sizing:content-box;transform-origin:0 0;border:1px solid rgba(255,255,255,.45);border-radius:48.33px;background:var(--bg);" +
      "box-shadow:inset 0 1px 0 rgba(255,255,255,.6),0 0 0 .5px rgba(0,0,0,.18),0 24px 70px rgba(0,0,0,.28)}" +
      // the phone's own hardware over the page: the island up top and the home bar at the foot
      "#hub-phone-view .pv-hw{position:absolute;left:0;top:0;width:392px;height:846px;transform-origin:0 0;pointer-events:none;z-index:1}" +
      // his phone is a notch iPhone (390x844 class), not an island (2026-11-08). The 47pt status
      // band is solid: on the phone it shows the root background, not the page's wall, so the
      // band takes the iframe's <html> colour (set in fillStatus). Positions measured off his
      // screenshot in points: clock 41-86, signal 285-303, 5G 309-331, battery 335-360.
      "#hub-phone-view .pv-status{position:absolute;left:1px;top:1px;width:390px;height:47px;border-radius:47.33px 47.33px 0 0;font-family:var(--font-body);font-weight:550;font-feature-settings:'tnum'}" +
      // Inter stands in for SF Pro (not on the PC); sizes are tier tokens scaled to his screenshot's
      // measured cap heights (clock 12.7pt, 5G 10.3pt, UC 4.7pt, battery digits 8.3pt). Judge it at
      // his real density: 2560x1271 at 1x, frame scale ~1.37. A 3x render hides heavy weights there.
      "#hub-phone-view .pv-time{position:absolute;left:40.5px;width:46px;top:17.33px;line-height:1;text-align:center;font-size:calc(var(--fs-body) * 1.17);font-weight:600;letter-spacing:-.01em}" +
      "#hub-phone-view .pv-sig{position:absolute;left:285.33px;top:18.67px;width:19.33px;height:13px;fill:currentColor}" +
      // 5G and the stacked UC are Inter outlines (wght 550-775), not text, each fitted on pixel difference
      // to his 3x screenshot (5 309.7-315.7, G 317-324.7, U 326.3-330.3 x 21.3-25.7, C 326-330.7 x 26.7-31.7).
      // Text could not hold the fit: at his 1.37 frame scale the browser snaps each tiny glyph to whole
      // pixels and hints it on its own, so U and C jumped and thickened (2026-11-09 mark). Paths scale exactly.
      // ponytail: regenerate from the font if the Hub font changes (fontTools, glyph boxes above).
      "#hub-phone-view .pv-5g{position:absolute;left:0;top:0;width:390px;height:47px;fill:currentColor}" +
      "#hub-phone-view .pv-bat{position:absolute;left:335.67px;top:19px;width:25px;height:13.67px;border-radius:4.33px;font-size:calc(var(--fs-caption) * 1.235);font-weight:700;font-feature-settings:normal;line-height:15.67px;text-align:center;letter-spacing:.33px;text-indent:-1.55px}" +
      "#hub-phone-view .pv-bat::after{content:'';position:absolute;right:-2.67px;top:5px;width:1.67px;height:4.33px;border-radius:0 2px 2px 0/0 2.17px 2.17px 0;background:var(--pv-fg);opacity:.5}" +
      // notch from the frame's top edge (over the 1px border) down to the band's foot, so its bottom
      // is flush with where the page starts (his call 2026-11-09), 162pt wide, its
      // outer fillets curving into the edge; the screen corners are the 13's 47.33pt
      "#hub-phone-view .pv-notch{position:absolute;left:50%;top:0;width:162px;margin-left:-81px;height:48px;border-radius:0 0 20px 20px;background:#000}" +
      "#hub-phone-view .pv-notch::before,#hub-phone-view .pv-notch::after{content:'';position:absolute;top:0;width:6px;height:6px;background:radial-gradient(circle at 0 100%,transparent 5.5px,#000 6px)}" +
      "#hub-phone-view .pv-notch::before{left:-6px}" +
      "#hub-phone-view .pv-notch::after{right:-6px;transform:scaleX(-1)}" +
      "#hub-phone-view .pv-home{position:absolute;left:50%;bottom:9px;width:134px;height:5px;margin-left:-67px;border-radius:3px;background:var(--fg);opacity:.85}" +
      "#hub-phone-view .pv-track{position:relative;width:8px;margin-left:var(--s-2-5, 10px);flex:none;border-radius:4px;background:rgba(255,255,255,.18);box-shadow:inset 0 0 0 .5px rgba(0,0,0,.12)}" +
      "#hub-phone-view .pv-thumb{position:absolute;left:0;right:0;border-radius:4px;background:rgba(128,128,128,.55);cursor:grab;touch-action:none}";
    document.head.appendChild(s);
  }
  window.scrollTo(0, 0);
  const bar = document.querySelector("header.topbar");
  el = document.createElement("div"); el.id = "hub-phone-view";
  el.style.top = `${bar ? Math.round(bar.getBoundingClientRect().bottom) : 0}px`;
  const f = document.createElement("iframe");
  f.title = "phone view";
  // the real page follows the phone (his ask 2026-11-12): a page the frame opens moves the top page too, so reload and back keep his place
  f.addEventListener("load", () => {
    let u = null;
    try { u = phoneAt(f.contentWindow.location); } catch { return; }
    if (u && u !== location.pathname + location.search + location.hash) location.assign(u);
  });
  f.src = phoneSrc();
  const phone = document.createElement("div"); phone.className = "pv-phone";
  const hw = document.createElement("div"); hw.className = "pv-hw";
  hw.innerHTML = '<div class="pv-status"><span class="pv-time"></span>' +
    '<svg class="pv-sig" viewBox="0 0 19.33 13"><rect x="0" y="6.67" width="3.33" height="6.33" rx="1.5"/><rect x="5.33" y="4.67" width="3.33" height="8.33" rx="1.5"/>' +
    '<rect x="10.67" y="2.33" width="3.33" height="10.67" rx="1.5"/><rect x="16" y=".33" width="3.33" height="12.67" rx="1.5" opacity=".25"/></svg>' +
    '<svg class="pv-5g" viewBox="0 0 390 47"><path d="M312.983 31.56Q312.116 31.56 311.435 31.198Q310.753 30.835 310.352 30.202Q309.951 29.569 309.925 28.757H311.393Q311.419 29.173 311.637 29.498Q311.855 29.822 312.208 30.004Q312.56 30.186 312.983 30.186Q313.485 30.186 313.876 29.931Q314.266 29.677 314.488 29.227Q314.709 28.777 314.709 28.197Q314.709 27.607 314.479 27.146Q314.248 26.685 313.849 26.423Q313.45 26.161 312.929 26.161Q312.515 26.161 312.111 26.326Q311.707 26.49 311.468 26.755L310.09 26.52L310.577 21.41H315.716V22.818H311.836L311.563 25.547H311.611Q311.874 25.238 312.327 25.038Q312.78 24.837 313.309 24.837Q313.926 24.837 314.45 25.083Q314.974 25.328 315.362 25.776Q315.749 26.224 315.964 26.831Q316.179 27.439 316.179 28.161Q316.179 29.146 315.77 29.913Q315.361 30.681 314.641 31.121Q313.921 31.56 312.983 31.56Z M321.394 31.633Q320.192 31.633 319.285 30.999Q318.377 30.364 317.869 29.194Q317.36 28.024 317.36 26.419Q317.36 24.781 317.881 23.61Q318.401 22.439 319.301 21.811Q320.202 21.183 321.342 21.183Q322.061 21.183 322.684 21.428Q323.306 21.672 323.795 22.125Q324.284 22.577 324.598 23.197Q324.912 23.817 325.015 24.563H323.471Q323.362 24.145 323.171 23.813Q322.981 23.482 322.713 23.246Q322.445 23.01 322.107 22.887Q321.768 22.764 321.361 22.764Q320.647 22.764 320.084 23.184Q319.52 23.604 319.197 24.417Q318.874 25.23 318.874 26.406Q318.874 27.577 319.196 28.39Q319.518 29.203 320.087 29.627Q320.656 30.052 321.402 30.052Q322.079 30.052 322.579 29.744Q323.079 29.435 323.351 28.868Q323.622 28.301 323.622 27.53L323.981 27.598H321.57V26.202H325.092V27.408Q325.092 28.712 324.615 29.659Q324.138 30.606 323.305 31.119Q322.471 31.633 321.394 31.633Z M328.633 25.659Q327.988 25.659 327.504 25.462Q327.02 25.265 326.752 24.909Q326.484 24.553 326.484 24.078V21.285H327.622V23.999Q327.622 24.239 327.749 24.424Q327.876 24.61 328.103 24.716Q328.33 24.822 328.633 24.822Q328.938 24.822 329.165 24.716Q329.392 24.61 329.519 24.424Q329.646 24.239 329.646 23.999V21.285H330.784V24.078Q330.784 24.553 330.515 24.909Q330.245 25.265 329.761 25.462Q329.277 25.659 328.633 25.659Z M328.692 31.678Q328.002 31.678 327.455 31.388Q326.908 31.099 326.591 30.545Q326.274 29.992 326.274 29.202Q326.274 28.407 326.595 27.852Q326.915 27.298 327.463 27.009Q328.011 26.72 328.692 26.72Q329.144 26.72 329.532 26.837Q329.92 26.955 330.218 27.18Q330.515 27.405 330.704 27.731Q330.892 28.058 330.946 28.476H329.756Q329.725 28.293 329.639 28.148Q329.552 28.004 329.418 27.902Q329.284 27.799 329.107 27.746Q328.931 27.693 328.721 27.693Q328.339 27.693 328.058 27.871Q327.777 28.049 327.625 28.386Q327.474 28.723 327.474 29.202Q327.474 29.695 327.628 30.03Q327.783 30.366 328.061 30.536Q328.34 30.705 328.716 30.705Q328.926 30.705 329.101 30.652Q329.276 30.598 329.413 30.496Q329.55 30.394 329.639 30.249Q329.728 30.104 329.761 29.922H330.951Q330.915 30.248 330.75 30.56Q330.585 30.872 330.298 31.125Q330.011 31.378 329.609 31.528Q329.206 31.678 328.692 31.678Z"/></svg><span class="pv-bat"></span></div><div class="pv-notch"></div><div class="pv-home"></div>';
  phone.appendChild(f);
  phone.appendChild(hw);
  el.appendChild(phone);
  const track = phoneScrollbar(f, el);
  el.appendChild(track);
  document.body.appendChild(el);
  fillStatus(f, hw, el);  // after the append: its clock stops once el is out of the document
  const fit = () => {
    if (!el.isConnected) return window.removeEventListener("resize", fit);
    // 392x846: the 390x844 page plus the frame's 1px border; 32: the overlay's top and bottom padding
    const s = Math.max(0.3, (el.clientHeight - 32) / 846);
    phone.style.width = `${392 * s}px`;
    phone.style.height = track.style.height = `${846 * s}px`;
    f.style.transform = hw.style.transform = `scale(${s})`;
  };
  window.addEventListener("resize", fit);
  fit();
}

/* The status band over the frame: his phone's 24h clock, kept live, and the band and text
   colours read off the framed page's <html> (re-read each load, so light/dark follows).
   ponytail: signal and 5G are fixed glyphs; battery is the PC's own level, 100 without one. */
function fillStatus(f, hw, box) {
  const band = hw.querySelector(".pv-status"), time = hw.querySelector(".pv-time"), bat = hw.querySelector(".pv-bat");
  let level = 100;
  const paintBat = () => {
    const fg = getComputedStyle(band).color;
    bat.textContent = level;
    // three digits: a size down with room at both ends; one or two sit left of centre, as on iOS
    const full = level >= 100;
    bat.style.fontSize = full ? "calc(var(--fs-caption) * 1.05)" : "";
    bat.style.letterSpacing = full ? "0" : "";
    bat.style.textIndent = full ? "0" : "";
    bat.style.setProperty("--pv-fg", fg);  // the nub is the band's text colour; the digits are cut out in the band's own
    bat.style.background = `linear-gradient(90deg,${fg} ${level}%,color-mix(in srgb,${fg} 50%,transparent) ${level}%)`;
    bat.style.color = band.style.backgroundColor || "#000";
  };
  const onSurface = () => setTimeout(colours, 50);
  const tick = () => {
    if (!box.isConnected) { document.removeEventListener("hub:surfacechange", onSurface); return clearInterval(iv); }
    const d = new Date();
    time.textContent = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  const iv = setInterval(tick, 5000);
  tick();
  if (navigator.getBattery) navigator.getBattery().then((b) => { level = Math.round(b.level * 100); paintBat(); }).catch(() => {});
  const colours = () => {
    let d;
    try { d = f.contentDocument; } catch { return; }
    if (!d || !d.documentElement) return;
    const cs = getComputedStyle(d.documentElement);
    band.style.backgroundColor = cs.backgroundColor;
    band.style.color = cs.getPropertyValue("--fg").trim() || "#fff";
    paintBat();
  };
  f.addEventListener("load", colours);
  // light/dark flipped from the gear re-themes the framed page; follow it
  document.addEventListener("hub:surfacechange", onSurface);
}

/* The frame's own scrollbars are hidden and this bar beside the frame stands in for them
   (his pick 2026-11-07: scrollbar outside the phone frame). It follows whichever scroller
   in the frame moved last, else the biggest one, and dragging or wheeling it scrolls that.
   ponytail: one bar; two side-by-side scrolling panes show only the last one touched. */
function phoneScrollbar(f, box) {
  const track = document.createElement("div"); track.className = "pv-track";
  const thumb = document.createElement("div"); thumb.className = "pv-thumb";
  track.appendChild(thumb);
  let cur = null, picked = false;
  const doc = () => { try { return f.contentDocument; } catch { return null; } };
  const scrolls = (n) => n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(n).overflowY);
  function pick(d) {
    let best = d.scrollingElement, area = 0;
    d.querySelectorAll("body *").forEach((n) => {
      if (n.clientHeight * n.clientWidth > area && scrolls(n)) { best = n; area = n.clientHeight * n.clientWidth; }
    });
    const root = d.scrollingElement;
    return root && root.scrollHeight > root.clientHeight + 1 && root.clientHeight * root.clientWidth >= area ? root : best;
  }
  function draw() {
    const d = doc();
    if (!d || !d.body) return;
    if (!cur || !cur.isConnected || !picked) cur = pick(d);
    const th = track.clientHeight, sh = cur.scrollHeight, ch = cur.clientHeight;
    thumb.style.display = sh > ch + 1 ? "" : "none";
    const h = Math.max(24, th * ch / sh);
    thumb.style.height = `${h}px`;
    thumb.style.top = `${(th - h) * (cur.scrollTop / Math.max(1, sh - ch))}px`;
  }
  f.addEventListener("load", () => {
    const d = doc();
    if (!d) return;
    picked = false; cur = null;
    // an iPhone's notch and home-bar insets (390x844 class: 47 top, 34 bottom). A desktop
    // frame has none, so without these the view looked right while the phone was not
    // (2026-11-07). Overrides the --safe-t/--safe-b tokens in theme-switch.js.
    d.documentElement.style.setProperty("--safe-t", "47px");
    d.documentElement.style.setProperty("--safe-b", "34px");
    const s = d.createElement("style");
    // #sb-layer: liquid draws its own bars there (liquid-scrollbar.js), not as native scrollbars
    s.textContent = "*{scrollbar-width:none!important}*::-webkit-scrollbar{display:none!important}#sb-layer{display:none!important}";
    d.head.appendChild(s);
    d.addEventListener("scroll", (e) => {
      const t = e.target === d ? d.scrollingElement : e.target;
      if (t && t.nodeType === 1) { cur = t; picked = true; }
      draw();
    }, true);
    draw();
  });
  track.addEventListener("wheel", (e) => { if (cur) { cur.scrollTop += e.deltaY; e.preventDefault(); } }, { passive: false });
  thumb.addEventListener("pointerdown", (e) => {
    if (!cur) return;
    const y0 = e.clientY, top0 = cur.scrollTop;
    const ratio = (cur.scrollHeight - cur.clientHeight) / Math.max(1, track.clientHeight - thumb.offsetHeight);
    thumb.setPointerCapture(e.pointerId);
    const move = (m) => { cur.scrollTop = top0 + (m.clientY - y0) * ratio; };
    const up = () => { thumb.removeEventListener("pointermove", move); thumb.removeEventListener("pointerup", up); };
    thumb.addEventListener("pointermove", move);
    thumb.addEventListener("pointerup", up);
    e.preventDefault();
  });
  // React pages fill in after load and grow; a slow poll keeps the thumb honest until the view closes
  const iv = setInterval(() => { if (!box.isConnected) clearInterval(iv); else draw(); }, 500);
  return track;
}

/* ---------------- Workbench drawer loader ----------------
   The gear's "workbench" row and a sign-off link (?wb=, read in mount below) open the Workbench
   drawer over this page: only what waits on him, as cards he acts on in place (spec
   docs/specs/2026-12-07-workbench-drawer-design.md). Its code is wb-drawer.js and wb-drawer.css,
   loaded on the first open, since every Hub page loads this file and most never open it.
   hero: {build, step} or {walk}, plus q (the raw Workbench query) for the "no longer waiting" link. */
const wbStore = (s, k, v) => {
  try {
    const st = window[s];
    if (v === undefined) return st.getItem(k);
    if (v === null) st.removeItem(k); else st.setItem(k, v);
  } catch { /* storage blocked: the panel still works, it just forgets */ }
  return null;
};
// the gear row and the drawer: every top-level Hub page, Workbench too (universal chrome, run 20);
// not inside a frame (previews), not login
const wbTop = () => hubTop() && (window.MODULES || []).length > 0 && !/^\/(marks\/frame|login)(\/|$)/.test(location.pathname);
// hub.wb.last and the ?wb= bounce: never Workbench itself, or its panel=1 bounce would land back on it
const wbAllowed = () => wbTop() && !/^\/workbench(\/|$)/.test(location.pathname);
let wbLoad = null;
function hubDrawer(hero) {
  if (!wbTop()) return;
  if (!wbLoad) {
    wbLoad = new Promise((ok, no) => {
      const l = document.createElement("link");
      l.rel = "stylesheet"; l.href = "/static/css/wb-drawer.css?v=7";
      document.head.appendChild(l);
      const s = document.createElement("script");
      s.src = "/static/js/wb-drawer.js?v=24"; s.onload = ok;
      s.onerror = () => { wbLoad = null; l.remove(); s.remove(); no(); };
      document.head.appendChild(s);
    });
  }
  // the drawer would not load: the full Workbench page still has every item. A throw inside open()
  // is a drawer bug, logged, never a reason to take him off the page he is on
  wbLoad.then(() => { try { window.WBDrawer.open(hero); } catch (e) { console.error(e); } },
    () => { location.href = `/workbench/${hero && hero.q ? `?${hero.q}` : ""}`; });
}
window.hubDrawer = hubDrawer;
// what a Workbench query asks the drawer to put on top; a bare panel=1 names nothing, so the drawer opens on its list
const wbHero = (query) => {
  const w = new URLSearchParams(query);
  w.delete("panel");
  return w.has("build") || w.has("walk") ? { build: w.get("build"), step: w.get("step"), walk: w.get("walk"), q: w.toString() } : null;
};
/* A plain click on a panel=1 Workbench link opens the drawer over the page he is on (mark 2026-12-22-165018 #1:
   the link left Console, then workbench.html bounced him to whichever page had loaded last). True when it did.
   A modified click, or a click on Workbench itself, still follows the link. */
function wbClick(e, href) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !wbAllowed()) return false;
  let u;
  try { u = new URL(href, location.href); } catch { return false; }
  if (u.origin !== location.origin || !/^\/workbench\/?$/.test(u.pathname) || u.searchParams.get("panel") !== "1") return false;
  e.preventDefault();
  hubDrawer(wbHero(u.search));
  return true;
}
document.addEventListener("click", (e) => {
  const a = e.target.closest?.("a[href]");
  if (a) wbClick(e, a.href);
});

/* ---------------- ControlPane ----------------
   One gear in the bar opens the panel holding light/dark, the theme, liquid's
   transparency and sign out (Workbench pick "Gear button, sectioned panel",
   2026-10-17; it replaced three separate bar controls). Behaviour stays in
   window.HubTheme. The wrapper keeps the .theme-picker class and the panel keeps
   .theme-picker-menu, so each theme's menu dress and the phone dock's upward
   menu rule carry over unchanged. An unauthored theme (meta().authored false)
   renders disabled. */
function ControlPane() {
  const VT = window.HubTheme;
  const S = VT.surface;
  useDocEvent("hub:surfacechange");
  const [open, setOpen] = useState(false);
  const [theme, setThemeState] = useState(() => VT.get());
  const [meta, setMeta] = useState(() => VT.meta());
  const [glass, setGlassState] = useState(() => VT.glass.get());
  const [phone, setPhone] = useState(() => phoneOk() && phoneStored());
  useEffect(() => {
    if (phone) phoneView(true);   // reopen on each page while it is on
    if (!window.hubShell) return;
    // a kept page puts its phone away when he leaves it, and on return follows what he last chose
    const on = () => {
      if (document.hidden) { document.getElementById("hub-phone-view")?.remove(); return; }
      const want = phoneOk() && phoneStored();
      if (want || document.documentElement.classList.contains("hub-phone")) phoneView(want);
      setPhone(want);
    };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  const setPhoneView = (on) => { phoneView(on); setPhone(on); setOpen(false); };

  // reflect changes made from anywhere (programmatic, other tab logic)
  useEffect(() => {
    const onChange = (e) => { setThemeState(e.detail.theme); setMeta(VT.meta()); };
    document.addEventListener("hub:themechange", onChange);
    return () => document.removeEventListener("hub:themechange", onChange);
  }, []);

  // outside-click + esc close
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (!e.target.closest(".control-pane")) setOpen(false); };
    const onEsc = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onEsc);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onEsc); };
  }, [open]);

  const toggle = () => { setMeta(VT.meta()); setOpen((o) => !o); }; // refresh swatches for live surface
  const pick = (code) => {
    if (!meta[code]?.authored) return;
    VT.set(code);
    setThemeState(code);
  };
  const setSurface = (s) => { S.set(s); setMeta(VT.meta()); };
  // Workbench posts the glass level for headless stills on this event (run 7, finding 64)
  const setGlass = (g) => { VT.glass.set(g); setGlassState(g); document.dispatchEvent(new CustomEvent("hub:glasschange")); };
  const light = S.get() === "light";

  return (
    <div className="theme-picker control-pane" data-open={open}>
      <button type="button" id="controlPaneBtn" className="launcher launcher-icon control-pane-btn"
        onClick={toggle} aria-haspopup="dialog" aria-expanded={open} aria-label="controls" title="controls">
        <svg className="launcher-g" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="2.8" />
          <path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2.1-1.2L14.2 3h-4l-.4 2.6a7 7 0 0 0-2.1 1.2l-2.3-.9-2 3.4 2 1.5A7 7 0 0 0 5 12a7 7 0 0 0 .1 1.2l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2.1 1.2l.4 2.6h4l.4-2.6a7 7 0 0 0 2.1-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z" />
        </svg>
      </button>
      <HubCollapse open={open} float>
        <div className="theme-picker-menu control-pane-menu" role="dialog" aria-label="controls">
          <div className="cp-row">
            <span className="cp-lbl">mode</span>
            <span className="cp-seg" role="group" aria-label="mode">
              {/* U+FE0E keeps the sun a text glyph; the colour emoji is wider and jumps the row */}
              <button type="button" className="cp-seg-i" aria-pressed={light} onClick={() => setSurface("light")}>☀︎ light</button>
              <button type="button" className="cp-seg-i" aria-pressed={!light} onClick={() => setSurface("dark")}>☾︎ dark</button>
            </span>
          </div>
          {VT.list.length > 1 && (<div className="cp-row cp-col">
            <span className="cp-lbl">theme</span>
            <div className="cp-themes" role="radiogroup" aria-label="theme">
              {VT.list.map((code) => {
                const m = meta[code] || {};
                return (
                  <button type="button" key={code} role="radio" aria-checked={code === theme}
                    className={`cp-theme${code === theme ? " is-active" : ""}`}
                    disabled={!m.authored} onClick={() => pick(code)}>
                    <span className="theme-swatch" style={{ background: m.accent || "transparent" }}></span>
                    <span>{code}</span>
                  </button>
                );
              })}
            </div>
          </div>)}  {/* one authored theme: a row of one tile is not a choice */}
          {theme === "liquid" && (
            <div className="cp-row">
              <span className="cp-lbl">transparency</span>
              <span className="cp-seg" role="group" aria-label="transparency">
                <button type="button" className="cp-seg-i" aria-pressed={glass === "frost"} onClick={() => setGlass("frost")}>glass</button>
                <button type="button" className="cp-seg-i" aria-pressed={glass === "solid"} onClick={() => setGlass("solid")}>solid</button>
              </span>
            </div>
          )}
          {phoneOk() ? (
            <div className="cp-row">
              <span className="cp-lbl">view</span>
              <span className="cp-seg" role="group" aria-label="view">
                <button type="button" className="cp-seg-i" aria-pressed={!phone} onClick={() => setPhoneView(false)}>desktop</button>
                <button type="button" className="cp-seg-i cp-phone" aria-pressed={phone} onClick={() => setPhoneView(true)}>phone</button>
              </span>
            </div>
          ) : null}
          {/* mark mode lives here, not in the bar (mark 2026-10-20 "move inside control panel").
              window.HubMark is set by marks.js, desktop pointers only, so a phone gets no row. */}
          {window.HubMark ? (
            <div className="cp-row">
              <span className="cp-lbl">mark</span>
              <span className="cp-seg">
                {/* glyph only: the row label already says mark (2026-11-03 mark: "mark this page" too long) */}
                <button type="button" className="cp-seg-i cp-mark" aria-label="Mark this page" title="mark this page"
                  onClick={() => { setOpen(false); window.HubMark.enter(); }}>
                  <svg className="mk-g" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20 L5.5 14.5 L15.5 4.5 L19.5 8.5 L9.5 18.5 Z" /><path d="M13.5 6.5 L17.5 10.5" /></svg>
                </button>
              </span>
            </div>
          ) : null}
          {window.__TRIPS_ADMIN__ ? (
            <div className="cp-row">
              <span className="cp-lbl">admin</span>
              <span className="cp-seg"><span className="cp-seg-i" aria-pressed="true">on</span></span>
            </div>
          ) : null}
          {/* only when the password gate is on (window.__HUB_EXPOSED__, served in
              /hub-modules.js). POST form so a prefetch can't sign you out. The public
              trips site sets window.__TRIPS_SIGNOUT__ for anyone signed in there (guest
              or him): its sign out is a GET route and lives here too, not in the bar
              (his mark 2026-12-15, "move the sign out to the control panel"). */}
          {window.__TRIPS_SIGNOUT__ ? (
            <form method="GET" action={window.__TRIPS_SIGNOUT__} className="cp-out-form">
              <button type="submit" className="cp-out">sign out</button>
            </form>
          ) : window.__HUB_EXPOSED__ ? (
            <form method="POST" action="/logout" className="cp-out-form">
              <button type="submit" className="cp-out">sign out</button>
            </form>
          ) : null}
        </div>
      </HubCollapse>
    </div>
  );
}

/* ---------------- ModuleLauncher ----------------
   the box-cutout module switcher. Home is the mainstay block on top, then four
   columns by group. Tier comes from each module's `tier` field (hub_modules.py).
   Portalled to <body> so no page layout can clip or restack it. */
function isCurrentPath(href) {
  if (!href) return false;
  const here = window.location.pathname.replace(/\/+$/, "") || "/";
  const there = href.replace(/\/+$/, "") || "/";
  return here === there;
}
const LAUNCH_TIERS = [
  { key: "home", label: null },
  { key: "today", label: "today" },
  { key: "life", label: "life" },
  { key: "career", label: "career" },
  { key: "system", label: "system" },
];
function ModuleLauncher({ open, modules, onClose }) {
  const dref = useDialogA11y(onClose, open);
  if (!open) return null;
  const pick = (m) => {
    onClose();
    if (!m.href || isCurrentPath(m.href)) return;
    if (m.ext || !m.href.startsWith("/")) window.open(m.href, "_blank", "noreferrer");
    else location.href = m.href;
  };
  const sections = LAUNCH_TIERS.map((tier) => {
    const items = modules.filter((m) => m.tier === tier.key);
    if (!items.length) return null;
    const isHome = tier.key === "home";
    return (
      <div className={`launch-tier g-${tier.key}`} key={tier.key}>
        {tier.label ? <div className="tier-label">{tier.label}</div> : null}
        <div className={`launch-grid${isHome ? " tier-home" : ""}`}>
          {items.map((m) => (
            <button type="button" key={m.name}
              className={`launch-tile${isHome ? " tile-home" : ""}${isCurrentPath(m.href) ? " is-current" : ""}`}
              onClick={() => pick(m)}>
              {/* the glyph rides beside the name so the tile reads as a shape before
                  it reads as text. Decorative, so out of the a11y tree. m.icon is our
                  own constant from hub_modules.py, never user input. */}
              <span className="tile-row">
                {m.icon ? (
                  <svg className="tile-glyph" viewBox="0 0 24 24" aria-hidden="true"
                       focusable="false" dangerouslySetInnerHTML={{ __html: m.icon }} />
                ) : null}
                <span className="tile-name">{m.name}</span>
              </span>
              {isHome ? <span className="tile-arrow">→</span> : null}
            </button>
          ))}
        </div>
      </div>
    );
  });
  return ReactDOM.createPortal(
    <div className="launch-scrim" onClick={onClose}>
      <div className="launch-panel" ref={dref} tabIndex={-1} role="dialog" aria-modal="true" aria-label="modules" onClick={(e) => e.stopPropagation()}>
        <div className="launch-head">
          <span className="lbl">modules</span>
          {/* phone-only dismiss: CSS shows it under 640px, where the overlay goes
              full-bleed and leaves no scrim to tap and no Escape key. */}
          <button type="button" className="launch-close" aria-label="close modules" onClick={onClose}>close</button>
        </div>
        {sections[0]}
        <div className="launch-cols">{sections.slice(1)}</div>
      </div>
    </div>,
    document.body
  );
}

/* ---------------- NotifyBell ----------------
   The notification bell (Workbench pick "Module icon tiles", 2026-11-10). Fetches
   /notify/api/list after mount, on focus, on a hub:notify event and every 15 s while visible, each fetch
   cut at 8 s. A failed fetch keeps the last count and the pane says "unavailable";
   a 401 clears both. Titles, bodies and sources are React text only; the one
   innerHTML is the module icon from window.MODULES. NotifyBoundary keeps a render
   fault in here from taking the rest of the bar with it. */
/* The bell's rules. The bar's own are injected by theme-switch.js. */
const NB_CSS = `.nb { position: relative; display: flex; align-items: center; }
.nb-btn { position: relative; color: var(--fg); }
.nb-g { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.nb-pane { position: absolute; top: calc(100% + 14px); right: 0; width: 380px; max-width: calc(100vw - 20px); box-sizing: border-box; padding: var(--s-2, 8px); z-index: 1100;
  border-radius: var(--r-5, 24px); background: var(--lq-frost-fill, var(--bg-elev));
  backdrop-filter: blur(var(--lq-frost-blur, 40px)) saturate(180%); -webkit-backdrop-filter: blur(var(--lq-frost-blur, 40px)) saturate(180%);
  box-shadow: var(--lg-ov-rim, none), var(--lq-menu-shade, none); color: var(--fg); }
.nb-head { display: flex; align-items: center; gap: var(--s-2-5, 10px); padding: var(--s-2, 8px) var(--s-2-5, 10px) var(--s-2-5, 10px); font-size: var(--fs-footnote); }
.nb-head > b { font-family: var(--font-display); font-size: var(--fs-subhead); }
.nb-fail { color: var(--fg-dim); font-size: var(--fs-caption); }
.nb-all { margin-left: auto; background: none; border: 0; color: var(--fg-dim); font: inherit; font-size: var(--fs-caption); cursor: pointer; padding: var(--s-1, 4px) var(--s-1-5, 6px); border-radius: var(--r-2, 8px); }
.nb-all:hover { color: var(--fg); background: var(--line-soft); }
.nb-list { max-height: min(70vh, 520px); overflow: auto; }
.nb-grp { margin: var(--s-2, 8px) var(--s-2-5, 10px) var(--s-1, 4px); font-size: var(--fs-caption); letter-spacing: .06em; color: var(--fg-dim); }
/* a source with 2+ rows folds under one header (mark 045815 #1); the fold is remembered per source */
.nb-src { display: flex; align-items: center; gap: var(--s-2-5, 10px); width: 100%; padding: var(--s-1-5, 6px) var(--s-2-5, 10px); border: 0; border-radius: var(--r-3, 12px); background: none;
  color: var(--fg-dim); font: inherit; font-size: var(--fs-caption); cursor: pointer; text-align: left; }
.nb-src:hover { background: var(--line-soft); color: var(--fg); }
.nb-src:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.nb-src b { font-weight: 600; color: var(--fg); }
.nb-src .nb-n { font-variant-numeric: tabular-nums; }
.nb-src .nb-chev { margin-left: auto; width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; transition: transform .2s; }
.nb-src[aria-expanded="false"] .nb-chev { transform: rotate(-90deg); }
/* group header row: the fold toggle plus the group's clear all (a button cannot sit inside the toggle button);
   grouped rows are not indented, so every glyph tile shares one column (mark 051745 #2) */
.nb-srch { display: flex; align-items: center; gap: var(--s-1, 4px); }
.nb-srch .nb-src { flex: 1; min-width: 0; }
.nb-clr { margin-left: 0; flex: none; }
.nb-row { display: flex; align-items: center; gap: var(--s-3, 12px); padding: var(--s-2, 8px) var(--s-2-5, 10px); border-radius: var(--r-3, 12px); color: var(--fg-dim); text-decoration: none; }
.nb-row:hover { background: var(--line-soft); }
.nb-row.is-unread { color: var(--fg); }
.nb-row b { font-weight: 500; font-size: var(--fs-footnote); overflow-wrap: anywhere; }
.nb-row.is-unread b { font-weight: 650; }
.nb-tx { display: flex; flex-direction: column; gap: var(--s-0-5, 2px); flex: 1; min-width: 0; }
.nb-body { font-size: var(--fs-footnote); color: var(--fg-dim); overflow-wrap: anywhere; }
/* source = the module's own launcher glyph in a glass tile, the row's visual anchor; accent tint while unread */
.nb-ic { flex: none; width: 36px; height: 36px; border-radius: var(--r-3, 12px); display: grid; place-items: center; color: var(--fg-dim);
  background: var(--line-soft); box-shadow: inset 0 0 0 1px var(--line); }
.nb-ic svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; display: block; }
.nb-ic .nb-dot { fill: currentColor; stroke: none; }
.nb-row.is-unread .nb-ic { color: var(--accent); background: color-mix(in srgb, var(--accent) 18%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 40%, transparent); }
.nb-when { font-size: var(--fs-caption); color: var(--fg-dim); white-space: nowrap; font-variant-numeric: tabular-nums; align-self: flex-start; margin-top: var(--s-1, 4px); }
/* delete: a quiet x over the time on hover or focus; always shown where there is no hover (touch) */
.nb-item { position: relative; }
.nb-del { position: absolute; top: 6px; right: 6px; width: 32px; height: 32px; display: grid; place-items: center; padding: 0; border: 0; border-radius: var(--r-2, 8px);
  background: var(--bg-elev); color: var(--fg-dim); cursor: pointer; opacity: 0; }
.nb-del svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; }
.nb-item:hover .nb-del, .nb-del:focus-visible { opacity: 1; }
.nb-del:hover { color: var(--fg); background: var(--line-soft); }
.nb-del:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
@media (hover: none) { .nb-del { opacity: 1; top: 4px; right: 0; width: 44px; height: 44px; background: none; } .nb-row { padding-right: 44px; } }
.nb-badge { position: absolute; top: -3px; right: -5px; min-width: 18px; height: 18px; padding: 0 var(--s-1, 4px); border-radius: 999px; background: var(--accent);
  color: var(--bg); font-size: var(--fs-caption); font-weight: 700; line-height: 18px; text-align: center; box-shadow: 0 0 0 2px var(--bg); box-sizing: border-box; }
/* phone: the controls are a bottom dock, so the pane opens upward as a sheet */
@media (max-width: 640px) {
  .nb { position: static; }
  .nb-pane { position: fixed; top: auto; left: 12px; right: 12px; bottom: calc(var(--dock-gap, 16px) + 72px + var(--pins-h, 0px)); width: auto; max-width: none; max-height: 62vh; overflow: auto; background: var(--bg-elev); }  /* solid on the phone, as the control pane does */
  .nb-list { max-height: none; overflow: visible; }
  .nb-all { min-height: 44px; padding: 0 var(--s-3, 12px); }  /* phone tap target */
  .nb-src { min-height: 44px; }
}`;
if (!document.getElementById("nb-css")) {
  const st = document.createElement("style"); st.id = "nb-css"; st.textContent = NB_CSS; document.head.appendChild(st);
}
const NB_DOT = { __html: '<circle class="nb-dot" cx="12" cy="12" r="3"/>' };
function nbWhen(iso) {
  const d = new Date(iso), ms = Date.now() - d.getTime();
  if (!(ms >= 0)) return "";
  const m = Math.floor(ms / 60000);
  if (m < 1) return "now";
  if (m < 60) return m + "m";
  if (m < 1440) return Math.floor(m / 60) + "h";
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "yesterday";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
function nbIcon(source) {
  const mods = window.MODULES || [];
  const hit = mods.find((m) => m.name === source) || (source === "clash" ? mods.find((m) => m.name === "gaming") : null);
  return hit && hit.icon ? { __html: hit.icon } : NB_DOT;
}
/* post() allows a Hub path or an https link; a row that reached the store some other way gets no link.
   Control characters and spaces are refused because browsers strip them ("/\t/x" would become "//x"). */
function nbHref(raw) {
  if (typeof raw !== "string" || /[\x00-\x20\x7f]/.test(raw)) return "";
  return /^https:\/\/[^\/\\]/i.test(raw) || /^\/(?![\/\\])/.test(raw) ? raw : "";
}
/* an unread Hub link goes through /notify/go/<id>, which marks it read on the server and then
   redirects, so click, middle-click and new tab all mark it first. An https link opens directly
   (a new tab may not carry the Hub session) and, like a row with no link, is marked by a POST. */
function nbLink(it, onRead) {
  const url = nbHref(it.url), ext = /^https:/i.test(url);
  const via = url && !ext && !it.read;
  return {
    href: via ? "/notify/go/" + it.id : url || "#",
    // a Workbench row opens the drawer here, so nothing visits /notify/go and the POST marks it read
    onClick: (e) => { const here = url && wbClick(e, url); if (!url) e.preventDefault(); if (!it.read) onRead(it.id, here || !via); },
    onAuxClick: (e) => { if (e.button === 1 && !it.read) onRead(it.id, !via); },  // middle-click skips onClick
    target: ext ? "_blank" : undefined, rel: ext ? "noopener" : undefined,
  };
}
function NotifyRow({ it, onRead, onDelete }) {
  /* the delete button sits beside the link, not in it (a button inside an <a> is invalid and would follow the link) */
  return (
    <div className="nb-item">
      <a className={"nb-row" + (it.read ? "" : " is-unread")} {...nbLink(it, onRead)}>
        <span className="nb-ic" title={String(it.source)}>
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" dangerouslySetInnerHTML={nbIcon(it.source)} />
        </span>
        <span className="nb-tx"><b>{String(it.title)}</b>{it.body ? <span className="nb-body">{String(it.body)}</span> : null}</span>
        <span className="nb-when">{nbWhen(it.due_at)}</span>
      </a>
      <button type="button" className="nb-del" onClick={() => onDelete(it.id)} aria-label={"delete " + String(it.title)} title="delete">
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8" /></svg>
      </button>
    </div>
  );
}
const NB_FOLD = "nb.fold";
const nbFolds = () => { try { return JSON.parse(localStorage.getItem(NB_FOLD) || "[]"); } catch { return []; } };
const NB_LABEL = { clash: "clash of clans" };
/* rows in time order, a source's rows gathered where its first row sits */
function nbGroups(items) {
  const m = new Map();
  items.forEach((i) => { const k = String(i.source); if (!m.has(k)) m.set(k, []); m.get(k).push(i); });
  return [...m.entries()];
}
function NotifyGroups({ items, folded, onFold, onRead, onDelete }) {
  return nbGroups(items).map(([src, rows]) => {
    const list = rows.map((i) => <NotifyRow key={i.id} it={i} onRead={onRead} onDelete={onDelete} />);
    if (rows.length < 2) return list;
    const open = !folded.includes(src), label = NB_LABEL[src] || src;
    return (
      <div key={"g" + src} className="nb-fold">
        <div className="nb-srch">
          <button type="button" className="nb-src" aria-expanded={open} onClick={() => onFold(src)}>
            <b>{label}</b><span className="nb-n">{rows.length}</span>
            <svg className="nb-chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
          </button>
          <button type="button" className="nb-all nb-clr" onClick={() => onDelete(rows.map((i) => i.id))}
            aria-label={"clear all " + rows.length + " " + label}>clear all</button>
        </div>
        <HubCollapse open={open}>{list}</HubCollapse>
      </div>
    );
  });
}

function NotifyBellInner() {
  const [open, setOpen] = useState(false);
  const [st, setSt] = useState({ unread: 0, items: [], failed: false });
  const [folded, setFolded] = useState(nbFolds);
  const onFold = (src) => setFolded((f) => {
    const nf = f.includes(src) ? f.filter((x) => x !== src) : f.concat([src]);
    try { localStorage.setItem(NB_FOLD, JSON.stringify(nf)); } catch { /* per-viewer nicety */ }
    return nf;
  });
  const wRef = useRef(null), bRef = useRef(null);
  const gen = useRef(0);   // bumped at the start and end of every mark
  const busy = useRef(0);  // marks in flight; a list fetch is applied only when none overlapped it
  const apply = (d) => setSt({ unread: Number(d.unread) || 0, items: Array.isArray(d.items) ? d.items : [], failed: false });

  useEffect(() => {
    let dead = false;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      const c = new AbortController(), t = setTimeout(() => c.abort(), 8000), g = gen.current;
      try {
        const r = await fetch("/notify/api/list", { signal: c.signal, credentials: "same-origin" });
        if (r.status === 401) { if (!dead) setSt({ unread: 0, items: [], failed: false }); return; }
        if (!r.ok) throw new Error("list " + r.status);
        const d = await r.json();
        if (!dead && g === gen.current && !busy.current) apply(d);
      } catch (e) {
        if (!dead) setSt((s) => ({ ...s, failed: true }));
      } finally { clearTimeout(t); }
    };
    load();
    /* 15 s, not 60: a row cleared on the server (a paste, a Close on Workbench) lingered up to a minute and
       read as "only a reload clears it" (mark 050318 #1). The list is ETag'd, so an unchanged poll is a 304.
       A page that just changed something fires hub:notify for an immediate refresh. */
    const iv = setInterval(load, 15000);
    window.addEventListener("focus", load);
    document.addEventListener("hub:notify", load);
    return () => { dead = true; clearInterval(iv); window.removeEventListener("focus", load); document.removeEventListener("hub:notify", load); };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => {
      if (wRef.current && !wRef.current.contains(e.target)) setOpen(false);
    };
    const onEsc = (e) => { if (e.key === "Escape") { setOpen(false); if (bRef.current) bRef.current.focus(); } };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onEsc);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onEsc); };
  }, [open]);

  // draw is the list with the press in it, back the list without it. The answer is the fresh list; the last one is used.
  const send = (path, ids, label, again, draw, back) => {
    let on = false;
    const left = () => { if (on) { on = false; busy.current--; gen.current++; } };
    hubSave({ item: "notifications", label, url: path, body: { ids }, again,
      apply: () => { on = true; gen.current++; busy.current++; setSt(draw); },
      undo: () => { left(); setSt(back); },
      done: (d) => { left(); if (d && !busy.current) apply(d); } }).then(left);
  };
  const setRead = (ids, read) => (s) => {
    const hit = s.items.filter((i) => !!i.read !== read && ids.includes(i.id)).length;
    return { ...s, unread: Math.max(0, s.unread + (read ? -hit : hit)), items: s.items.map((i) => (ids.includes(i.id) ? { ...i, read } : i)) };
  };
  const mark = (ids) => send("/notify/api/read", ids, "Mark notifications read", true, setRead(ids, true), setRead(ids, false));
  const onRead = (id, post) => { if (post) mark([id]); else { gen.current++; setSt(setRead([id], true)); } };
  const onDelete = (id) => {  // no confirm, as he asked: the row goes at once; an array is a group's clear all
    const ids = [].concat(id), was = st.items.map((i, at) => [i, at]).filter(([i]) => ids.includes(i.id)), fresh = was.filter(([i]) => !i.read).length;
    send("/notify/api/delete", ids, was.length === 1 ? `Clear ${was[0][0].title}` : "Clear notifications", false,
      (s) => ({ ...s, unread: Math.max(0, s.unread - fresh), items: s.items.filter((i) => !ids.includes(i.id)) }),
      (s) => ({ ...s, unread: s.unread + fresh, items: was.reduce((l, [i, at]) => l.toSpliced(at, 0, i), s.items.filter((i) => !ids.includes(i.id))) }));
  };
  // publish every applied state so the pin strip's badges reuse this poll instead of fetching again
  useEffect(() => {
    window.hubNotifyState = { items: st.items };
    document.dispatchEvent(new CustomEvent("hub:notify-state", { detail: { items: st.items } }));
  }, [st]);
  const readAll = () => {  // the ids shown, from one snapshot: a row that came due since stays unread
    const ids = st.items.filter((i) => !i.read).map((i) => i.id);
    if (ids.length) mark(ids);
  };
  const fresh = st.items.filter((i) => !i.read), older = st.items.filter((i) => i.read);
  const n = st.unread;
  return (
    <div className="nb" ref={wRef} data-open={open}>
      <button type="button" ref={bRef} className="launcher launcher-icon nb-btn" onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog" aria-expanded={open} aria-label={"notifications, " + n + " unread"} title="notifications">
        <svg className="nb-g" viewBox="0 0 18 18" aria-hidden="true"><path d="M9 2.2c-2.6 0-4.5 2-4.5 4.6v2.7L3 12.3h12l-1.5-2.8V6.8C13.5 4.2 11.6 2.2 9 2.2Z" /><path d="M7.2 14.4a1.9 1.9 0 0 0 3.6 0" /></svg>
        {n ? <span className="nb-badge">{n > 99 ? "99+" : n}</span> : null}
      </button>
      <HubCollapse open={open} float>
        <div className="nb-pane" role="dialog" aria-label="notifications">
          <div className="nb-head"><b>notifications</b>
            {st.failed ? <span className="nb-fail">unavailable</span> : null}
            {n ? <button type="button" className="nb-all" onClick={readAll}>mark all read</button> : null}</div>
          <div className="nb-list">
            {fresh.length ? <p className="nb-grp">new</p> : null}
            <NotifyGroups items={fresh} folded={folded} onFold={onFold} onRead={onRead} onDelete={onDelete} />
            {older.length ? <p className="nb-grp">earlier</p> : null}
            <NotifyGroups items={older} folded={folded} onFold={onFold} onRead={onRead} onDelete={onDelete} />
            {!st.items.length && !st.failed ? <p className="nb-grp nb-empty">nothing yet</p> : null}
          </div>
        </div>
      </HubCollapse>
    </div>
  );
}
/* ---------------- the save mark (Workbench pick "A fixed spot beside the bell", 2026-12-21) ----------------
   What the save queue (hub-save.js) and the last-copy reader (hub-read.js) are doing, in one round spot on every
   page. A card opens under it by itself only for trouble; a press on the mark says in words what it shows.
   Rules: .hub-savemark in components.css. */
const SV_WORDS = { idle: "Everything saved", reading: "Updating", saved: "Saved", sent: "Sent", saving: "Saving", sending: "Sending",
                   waiting: "Waiting for the Hub", unsure: "Not confirmed", failed: "Not saved" };
const SV_TICK = "M3.2 8.6l3.1 3.1 6.5-7", SV_BANG = "M8 3.4v5.4M8 12.2v.2", SV_WAIT = "M5.4 4v8M10.6 4v8";
const SV_ICON = { failed: SV_BANG, unsure: SV_BANG, waiting: SV_WAIT, kept: SV_WAIT };
function svWhen(at) {
  const d = new Date(at), time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) + ", " + time;
}
function SaveMarkInner() {
  const { useState, useEffect } = React;
  const [q, setQ] = useState({ state: "idle", count: 0, cards: [] });
  const [read, setRead] = useState({ updating: 0, kept: null });
  const [told, setTold] = useState(false);
  useEffect(() => window.hubSave?.watch(setQ), []);
  useEffect(() => {
    const on = () => setRead(window.hubRead.state());
    if (!window.hubRead) return;
    on();
    window.addEventListener("hub-read", on);
    return () => window.removeEventListener("hub-read", on);
  }, []);
  const st = q.state !== "idle" ? q.state : read.updating ? "reading" : read.kept ? "kept" : "idle";
  const turning = ["saving", "sending", "reading"].includes(st);
  const words = st === "kept" ? "Saved copy, " + svWhen(read.kept) : SV_WORDS[st] + (turning && q.count > 1 ? " " + q.count + " changes" : "");
  useEffect(() => {
    if (!told) return;
    const t = setTimeout(() => setTold(false), 4000);
    return () => clearTimeout(t);
  }, [told]);
  return (
    <div className="hub-save">
      <button type="button" className="launcher launcher-icon hub-savemark" data-st={st} onClick={() => setTold((x) => !x)} aria-label={words} title={words}>
        {turning ? <><i />{st !== "reading" ? <b>{q.count}</b> : null}</>
          : <svg viewBox="0 0 16 16" aria-hidden="true"><path d={SV_ICON[st] || SV_TICK} /></svg>}
      </button>
      <div className="hub-save-cards" role="status">
        {q.cards.map((c) => (
          <div key={c.state} className="hub-save-card">
            <div className="hub-save-tx"><b>{c.head}: {c.label}</b>{c.why ? <span>{c.why}</span> : null}</div>
            {c.act || c.drop ? <div className="hub-save-acts">
              {c.drop ? <button type="button" className="hub-btn" onClick={() => window.hubSave.act("drop", c.ids)}>{c.drop}</button> : null}
              {c.act ? <button type="button" className="hub-btn hub-btn--accent" onClick={() => window.hubSave.act(c.act === "Check" ? "check" : "retry", c.ids)}>{c.act}</button> : null}
            </div> : null}
          </div>
        ))}
        {told && !q.cards.length ? <div className="hub-save-card"><div className="hub-save-tx"><b>{words}</b>
          {st === "kept" ? <span>The Hub did not answer. This page shows what was loaded then.</span> : null}</div></div> : null}
      </div>
    </div>
  );
}
class NotifyBoundary extends React.Component {
  constructor(p) { super(p); this.state = { bad: false }; }
  static getDerivedStateFromError() { return { bad: true }; }
  render() { return this.state.bad ? null : this.props.children; }
}

/* A page's hub base page: its first path segment, or the hub it sits under when
   it is a child page with no launcher tile of its own. */
const HUB_PARENT = { forge: "gaming", tft: "gaming", armory: "gaming", ledger: "gaming", clash: "gaming",
                     idleslayer: "gaming", jc: "work", barback: "work", batch: "work", stocks: "finances" };
function hubHome(path) {
  const seg = path.split("/")[1];
  return seg ? `/${HUB_PARENT[seg] || seg}/` : null;
}

/* ---------------- pinned pages (Workbench pick hub-pin-strip B, 2026-12-07) ----------------
   Up to 8 pages as icon tabs in the bar (a floating tab bar above the dock on phone) and a pushpin
   toggle beside the crumb. The list lives on the server (/api/pins). CSS: PIN_CSS. */
const PIN_CSS = `.pins { display: flex; align-items: center; gap: var(--s-0-5, 2px); }
/* shrink 1e6, not 1000: at 1000 the crumb still got a sub-pixel share of the squeeze and showed an ellipsis */
/* left of the bar, after the crumb, behind a divider (mark 191140 #1); margin-right auto keeps the controls right */
.topbar > .pins { flex: 0 1000000 auto; min-width: 0; margin: 0 auto 0 var(--s-4, 16px); padding-left: var(--s-4, 16px); border-left: 1px solid var(--line); overflow-x: auto; scrollbar-width: none; }
.topbar > .pins::-webkit-scrollbar { display: none; }
.topbar > .pins[data-more] { -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent); mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent); }
.pin-w { position: relative; flex: none; display: flex; }
/* one width for every tab whatever its title (mark 173732 #2): 96px holds a 12-character title in Segoe UI
   Semibold 11px (Measurements = 74px) and in Inter (80px) inside 8px padding; longer titles ellipsize */
.pin-tab { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--s-1, 4px); box-sizing: border-box; width: 96px; height: 52px; padding: 0 var(--s-2, 8px); border-radius: var(--r-4, 16px); color: var(--fg-dim); text-decoration: none; }
.pins .pin-tab:hover { background: var(--lg-vib); color: var(--fg); }
.pin-tab[aria-current] { color: var(--accent); }
.pins .pin-tab[aria-current] { background: var(--lg-vib); }
.pin-tab:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.pin-i { position: relative; display: flex; }
.pin-g { width: 20px; height: 20px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.pin-g .nb-dot { fill: currentColor; stroke: none; }
.pin-t { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 600 var(--fs-caption)/1 var(--font); }
.pin-badge { position: absolute; top: -6px; left: 12px; min-width: 16px; height: 16px; padding: 0 var(--s-1, 4px); box-sizing: border-box; border-radius: 999px; background: var(--accent); color: var(--bg); font: 700 var(--fs-caption)/16px var(--font); text-align: center; }
/* hold a tab to lift it, drag to reorder (mark 191140 #1): the lift and the settle use one curve both ways */
.pin-tab { -webkit-user-drag: none; -webkit-touch-callout: none; user-select: none; transition: transform 200ms cubic-bezier(.22,1,.36,1), box-shadow 200ms cubic-bezier(.22,1,.36,1); }
.pins[data-drag] .pin-w:not(.is-lift), .pins-ph[data-drag] .pin-w:not(.is-lift) { transition: transform 240ms cubic-bezier(.22,1,.36,1); }
.pin-w.is-lift { z-index: 2; }
.pin-w.is-lift > .pin-tab { transform: scale(1.08); background: var(--lg-thick-fill, var(--bg-elev)); -webkit-backdrop-filter: blur(var(--lg-thick-blur, 24px)) saturate(var(--lg-thick-sat, 200%)); backdrop-filter: blur(var(--lg-thick-blur, 24px)) saturate(var(--lg-thick-sat, 200%)); color: var(--fg); box-shadow: 0 8px 24px rgba(0,0,0,.28), 0 2px 6px rgba(0,0,0,.18); cursor: grabbing; }
.pin-tog { flex: none; width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: 999px; background: var(--lg-vib); color: var(--fg-dim); cursor: pointer; margin-left: calc(var(--s-2, 8px) * -1); }
.pin-tog:hover { color: var(--fg); }
.pin-tog[aria-pressed="true"] { color: var(--accent); }
.pin-tog[aria-pressed="true"] .pin-tog-g { fill: currentColor; }
.pin-tog[aria-disabled="true"] { opacity: .5; cursor: default; }
.pin-tog:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.pin-tog-g { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
[data-theme="liquid"] .topbar-l > .crumb-block ~ .pin-tog { flex: none; min-width: 32px; overflow: visible; mask-image: none; -webkit-mask-image: none; }
.pins-ph { display: none; }
@media (max-width: 640px) {
  html.has-pins { --pins-h: 68px; }
  .topbar > .pins { display: none; }
  .pin-tog { margin-left: 0; }
  .pins-ph { display: flex; position: fixed; z-index: 1040; left: 14px; right: 14px; bottom: calc(var(--dock-gap, 14px) + 68px); height: 60px; padding: 0 var(--s-1, 4px); box-sizing: border-box; overflow-x: auto; scrollbar-width: none; border-radius: 999px;
    background: var(--lg-thick-fill); -webkit-backdrop-filter: blur(24px) saturate(200%); backdrop-filter: blur(var(--lg-thick-blur)) saturate(var(--lg-thick-sat)); box-shadow: var(--lg-thick-rim), 0 0 0 .5px var(--lg-edge); }
  .pins-ph::-webkit-scrollbar { display: none; }
  .pins-ph .pin-w { flex: 1 1 0; min-width: 52px; }
  .pins-ph .pin-tab { flex: 1 1 auto; min-width: 0; width: auto; height: 56px; margin: var(--s-0-5, 2px) 0; }
  .pins-ph .pin-t { max-width: 100%; font-size: var(--fs-caption); }
}`;
if (!document.getElementById("pin-css")) {
  const st = document.createElement("style"); st.id = "pin-css"; st.textContent = PIN_CSS; document.head.appendChild(st);
}
const PIN_MAX = 8;
// one identity: path without a trailing slash (root stays "/"), no fragment, query keys sorted
function pinCanon(href) {
  const u = new URL(href, location.origin);
  u.searchParams.sort();
  const q = u.searchParams.toString();
  return (u.pathname.replace(/\/+$/, "") || "/") + (q ? "?" + q : "");
}
// current when the paths match and every parameter of the pin's query has the same value here
function pinActive(pin) {
  const p = new URL(pin.href, location.origin), h = new URLSearchParams(location.search);
  if (pinCanon(p.pathname) !== pinCanon(location.pathname)) return false;
  return Array.from(p.searchParams).every(([k, v]) => h.getAll(k).includes(v));
}
const pinSeg = (href) => href.split("?")[0].split("/")[1] || "";
// the module whose href is /<segment>/, else the hub it sits under, "/" is home, else the bell's dot
function pinIcon(href) {
  const seg = pinSeg(href), mods = window.MODULES || [];
  const find = (h) => mods.find((m) => m.href === h);
  const hit = seg ? find(`/${seg}/`) || (HUB_PARENT[seg] && find(`/${HUB_PARENT[seg]}/`)) : find("/");
  return hit && hit.icon ? { __html: hit.icon } : NB_DOT;
}
function usePins(on) {
  const [pins, setPinsRaw] = useState(null);
  const s = useRef({ list: null, out: 0, seq: 0 });
  const put = (list) => { s.current.list = list; s.current.seq++; setPinsRaw(list); };
  // a GET is dropped while a save is on its way, or when any change landed while it was in flight
  const read = () => {
    const c = s.current;
    if (c.out) return;
    const seq = c.seq;
    fetch("/api/pins", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (d && Array.isArray(d.pins) && !c.out && seq === c.seq) { c.list = d.pins; setPinsRaw(d.pins); }
    }).catch(() => {});
  };
  useEffect(() => {
    if (!on) return;
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [on]);
  const write = (list) => {
    const c = s.current, was = c.list;
    let on = false;
    const left = () => { if (on) { on = false; c.out--; } };
    hubSave({ item: "pins", label: "Change the pinned pages", url: "/api/pins", method: "PUT", body: { pins: list }, again: true,
      apply: () => { on = true; c.out++; put(list); },
      undo: () => { left(); put(was); },
      done: (d) => { left(); if (!c.out && Array.isArray(d.pins)) put(d.pins); } }).then(left);
  };
  return { pins, write, list: () => s.current.list };
}
// hold a tab (or drag it with a mouse) to lift it, slide to reorder, drop to save the order (mark 191140 #1)
const PIN_HOLD = 280, PIN_SLOP = 8, PIN_EASE = "cubic-bezier(.22,1,.36,1)";
const pinCentres = (nav) => new Map(Array.from(nav.querySelectorAll(".pin-w"), (w) => { const r = w.getBoundingClientRect(); return [w.dataset.href, r.left + r.width / 2]; }));
// each tab glides from where it was drawn (`from`) to its slot now
function pinSettle(nav, from) {
  const now = pinCentres(nav);
  nav.querySelectorAll(".pin-w").forEach((w) => {
    const dx = from.get(w.dataset.href) - now.get(w.dataset.href);
    if (Math.abs(dx) > 0.5) w.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], { duration: 260, easing: PIN_EASE });
  });
}
// no unpin x on the tabs: he unpins from the page's own pushpin (mark 191140 #1)
function PinStrip({ pins, write }) {
  const [items, setItems] = useState(() => (window.hubNotifyState || {}).items || []);
  useEffect(() => {
    const on = (e) => setItems((e.detail && e.detail.items) || []);
    document.addEventListener("hub:notify-state", on);
    return () => document.removeEventListener("hub:notify-state", on);
  }, []);
  const has = pins.length > 0;
  useEffect(() => {
    document.documentElement.classList.toggle("has-pins", has);
    return () => document.documentElement.classList.remove("has-pins");
  }, [has]);
  // data-more while tabs sit past the right edge: the fade is the only sign they exist (the scrollbar is hidden)
  const nRef = useRef(null);
  useLayoutEffect(() => {
    const n = nRef.current;
    if (!n) return;
    const f = () => n.toggleAttribute("data-more", n.scrollWidth - n.scrollLeft - n.clientWidth > 1);
    const ro = new ResizeObserver(f);
    ro.observe(n);
    n.addEventListener("scroll", f, { passive: true });
    f();
    return () => { ro.disconnect(); n.removeEventListener("scroll", f); };
  }, [pins]);
  const drag = useRef(null), eat = useRef(false), flip = useRef(null), phRef = useRef(null);
  // the drop re-renders in the new order before paint; the tabs then glide into it
  useLayoutEffect(() => {
    const f = flip.current;
    flip.current = null;
    if (f && f.nav.isConnected) pinSettle(f.nav, f.from);
  }, [pins]);
  // a lifted tab owns the finger: without this the phone bar scrolls instead
  useEffect(() => {
    const tm = (e) => { if (drag.current && drag.current.lifted) e.preventDefault(); };
    const navs = [nRef.current, phRef.current].filter(Boolean);
    navs.forEach((n) => n.addEventListener("touchmove", tm, { passive: false }));
    return () => navs.forEach((n) => n.removeEventListener("touchmove", tm));
  }, [has]);
  const lift = () => {
    const d = drag.current;
    clearTimeout(d.t);
    d.lifted = true;
    const ws = Array.from(d.nav.querySelectorAll(".pin-w"));
    d.ws = ws;
    d.c = ws.map((w) => { const r = w.getBoundingClientRect(); return r.left + r.width / 2; });
    d.to = d.i;
    try { d.nav.setPointerCapture(d.id); } catch (e) {}
    d.nav.setAttribute("data-drag", "");
    d.el.classList.add("is-lift");
    d.a = d.el.firstChild; d.title = d.a.title; d.a.removeAttribute("title");   // the long press showed it as a tooltip
  };
  const down = (e) => {
    const w = e.button === 0 && e.target.closest(".pin-w");
    if (!w || drag.current) return;
    const nav = e.currentTarget;
    drag.current = { nav, el: w, id: e.pointerId, mouse: e.pointerType === "mouse", x0: e.clientX, y0: e.clientY, lifted: false,
      i: Array.prototype.indexOf.call(nav.querySelectorAll(".pin-w"), w) };
    drag.current.t = setTimeout(lift, PIN_HOLD);
  };
  const move = (e) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    if (!d.lifted) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) <= PIN_SLOP) return;
      if (d.mouse) lift();                                   // a mouse may drag straight away
      else { clearTimeout(d.t); drag.current = null; return; } // a finger moving before the hold is a scroll
    }
    const c = d.c, n = c.length;
    const dx = Math.min(Math.max(e.clientX - d.x0, c[0] - c[d.i]), c[n - 1] - c[d.i]);
    d.el.style.transform = `translateX(${dx}px)`;
    const at = c[d.i] + dx;
    d.to = c.filter((x, j) => j !== d.i && x < at).length;
    // the tabs it passed step one slot toward where it came from
    d.ws.forEach((w, j) => {
      if (j === d.i) return;
      const off = d.i < j && j <= d.to ? c[j - 1] - c[j] : d.to <= j && j < d.i ? c[j + 1] - c[j] : 0;
      w.style.transform = off ? `translateX(${off}px)` : "";
    });
  };
  const up = (e) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    clearTimeout(d.t);
    drag.current = null;
    if (!d.lifted) return;
    eat.current = true;                                      // the click this release makes is not a visit
    setTimeout(() => { eat.current = false; });
    const from = pinCentres(d.nav);
    d.ws.forEach((w) => { w.style.transform = ""; });
    d.nav.removeAttribute("data-drag");
    d.el.classList.remove("is-lift");
    d.a.title = d.title;
    if (e.type === "pointerup" && d.to !== d.i) {
      const list = pins.slice();
      list.splice(d.to, 0, list.splice(d.i, 1)[0]);
      flip.current = { nav: d.nav, from };
      write(list);
    } else pinSettle(d.nav, from);                           // cancelled or dropped home: glide back
  };
  const h = {
    onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: up,
    onClickCapture: (e) => { if (eat.current) { e.preventDefault(); e.stopPropagation(); eat.current = false; } },
    onContextMenu: (e) => { if (drag.current) e.preventDefault(); },   // a long press is a lift, not the link menu
  };
  if (!has) return null;
  // the Workbench pin opens the drawer over this page (mark 193504 #7, it replaced the gear's workbench row);
  // a modified click, or a click on Workbench itself, still goes to the page
  const pinWb = (e) => {
    if (!wbAllowed() || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    hubDrawer();
  };
  const tab = (p) => {
    const n = items.filter((i) => !i.read && i.source === pinSeg(p.href)).length;
    return (
      <span className="pin-w" key={p.href} data-href={p.href}>
        <a className="pin-tab" href={p.href} draggable={false} title={p.label} aria-current={pinActive(p) ? "page" : undefined}
           onClick={pinSeg(p.href) === "workbench" ? pinWb : undefined}>
          <span className="pin-i">
            <svg className="pin-g" viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={pinIcon(p.href)} />
            {n ? <span className="pin-badge" aria-label={n + " unread"}>{n > 99 ? "99+" : n}</span> : null}
          </span>
          <span className="pin-t">{p.label}</span>
        </a>
      </span>
    );
  };
  return (
    <>
      <nav className="pins" ref={nRef} aria-label="pinned pages" {...h}>{pins.map(tab)}</nav>
      {ReactDOM.createPortal(<nav className="pins-ph" ref={phRef} aria-label="pinned pages" {...h}>{pins.map(tab)}</nav>, document.body)}
    </>
  );
}
function PinToggle({ pins, write, list, crumbRef }) {
  const here = pinCanon(location.pathname + location.search);
  const on = pins.some((p) => p.href === here), full = !on && pins.length >= PIN_MAX;
  const label = on ? "Unpin this page" : full ? "8 pins is the limit" : "Pin this page";
  const click = () => {
    if (full) return;
    const cur = list();
    if (on) { write(cur.filter((p) => p.href !== here)); return; }
    const c = crumbRef.current && crumbRef.current.querySelector(".crumb");
    const t = ((c && c.textContent) || "").replace(/\s+/g, " ").trim() || document.title.trim() || location.pathname;
    write(cur.concat([{ href: here, label: Array.from(t.charAt(0).toUpperCase() + t.slice(1)).slice(0, 40).join("") }]));
  };
  return (
    <button type="button" className="pin-tog" aria-pressed={on} aria-disabled={full ? "true" : undefined} title={label} aria-label={label} onClick={click}>
      <svg className="pin-tog-g" viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 3.5h5l-.8 5.2 3.6 3.6H6.7l3.6-3.6z" /><path d="M12 12.3v8.2" /></svg>
    </button>
  );
}

/* ---------------- the bar ----------------
   brand lockup ("hub" over the active theme's slogan), the page's crumb, then the
   controls. `slots` is the page's own extras (see the top of this file); React
   pages pass `crumb` instead. An empty module list (the public trips mirror)
   leaves the launcher out rather than opening an empty grid. */
function TopbarInner({ crumb, slots }) {
  useDocEvent("hub:themechange");   // the slogan follows the theme
  useDocEvent("hub:urlchange");     // the pin button and the strip's current tab follow in-page navigation
  const [launch, setLaunch] = useState(false);
  const lRef = useRef(null), cRef = useRef(null), rRef = useRef(null);
  useLayoutEffect(() => {
    if (!slots) return;
    const l = lRef.current, c = cRef.current, r = rRef.current;
    slots.lead.forEach((n) => { l.insertBefore(n, c); });
    slots.crumb.forEach((n) => { c.appendChild(n); });
    slots.left.forEach((n) => { l.appendChild(n); });
    const first = r.firstChild;
    slots.right.forEach((n) => { r.insertBefore(n, first); });
  }, []);
  const modules = window.MODULES || [];
  const pinOn = modules.length > 0 && hubTop();  // framed pages (previews) draw no strip
  const pn = usePins(pinOn);
  const showPins = pinOn && pn.pins !== null;
  const home = modules.length ? hubHome(location.pathname) : null;
  // the page title crumb goes to its hub's base page (mark 054750 #1); a crumb that
  // already holds its own link (food, recipes) keeps it
  useLayoutEffect(() => {
    const t = home && cRef.current.querySelector(".crumb");
    if (!t || t.querySelector("a")) return;
    t.classList.add("crumb-home");
    t.setAttribute("role", "link");
    t.tabIndex = 0;
    t.title = `${home.replace(/\//g, "")} hub`;
  }, [home, crumb]);
  const goHome = (e) => {
    if (!e.target.closest(".crumb-home") || e.target.closest("a, button, input, select")) return;
    if (e.type === "keydown" && e.key !== "Enter") return;
    location.href = home;
  };
  return (
    <>
      <div className="topbar-l" ref={lRef}>
        <a className="brand-stack brand-link" href="/" aria-label="home">
          <h1 className="brand-wordmark">hub</h1>
          <span className="brand-slogan">{window.HubTheme.slogan()}</span>
        </a>
        <div className="crumb-block" ref={cRef} onClick={goHome} onKeyDown={goHome}>
          {crumb != null ? <span className="crumb">{crumb}</span> : null}
        </div>
        {showPins ? <PinToggle pins={pn.pins} write={pn.write} list={pn.list} crumbRef={cRef} /> : null}
      </div>
      {/* its own bar item, not inside .topbar-r: the controls stay flex-shrink 0 and the tabs alone give way (Check 12) */}
      {showPins ? <PinStrip pins={pn.pins} write={pn.write} /> : null}
      <div className="topbar-r" ref={rRef}>
        {modules.length ? <NotifyBoundary><SaveMarkInner /></NotifyBoundary> : null}
        {modules.length ? <NotifyBoundary><NotifyBellInner /></NotifyBoundary> : null}
        <WheelSegment dock />
        <ControlPane />
        {modules.length ? (
          <button type="button" className="launcher launcher-icon module-launcher" aria-label="modules" title="modules"
                  data-parity-ok="the bar's main control, taller than the 44px controls on purpose (theme-switch.js)"
                  onClick={() => setLaunch(true)}>
            {/* drawn, not the ⊞ character: no Hub font has U+229E, so the fallback font blurred it and set it off-centre */}
            <svg className="launcher-g module-g" viewBox="0 0 18 18" aria-hidden="true">
              <rect x="1.5" y="1.5" width="6" height="6" rx="1.5" /><rect x="10.5" y="1.5" width="6" height="6" rx="1.5" />
              <rect x="1.5" y="10.5" width="6" height="6" rx="1.5" /><rect x="10.5" y="10.5" width="6" height="6" rx="1.5" />
            </svg>
          </button>
        ) : null}
      </div>
      <ModuleLauncher open={launch} modules={modules} onClose={() => setLaunch(false)} />
    </>
  );
}

/* ---------------- Wheel poll (shared) ----------------
   ONE 15 s poll of /wheel/api/state per page, on window.hubWheel: the status strip segment, the
   dock label, the handover toast and the Machines tab all read it. Labels come from the state. */
if (!window.hubWheel) {
  const subs = new Set();
  const w = { state: null, subscribe(fn) { subs.add(fn); return () => subs.delete(fn); } };
  const pull = () => fetch("/wheel/api/state").then((r) => (r.ok ? r.json() : null)).then((s) => {
    if (s) { w.state = s; subs.forEach((fn) => fn(s)); }
  }).catch(() => {});
  // the other machine's name, as /wheel/api/state resolves it (holder, asker, giver, or the one peer)
  w.other = (s) => s.peer_label || "the other machine";
  // POST a wheel action, then re-read the state; the page only ever shows what the state says
  w.post = (path, body) => fetch("/wheel/api/" + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) })
    .then((r) => r.json().catch(() => ({ error: "bad answer" }))).catch(() => ({ error: "no answer" })).then((res) => pull().then(() => res));
  window.hubWheel = w;
  pull();
  setInterval(pull, 15000);
}
/* the segment's own rules (wheel-chip option C) */
const WHEEL_CSS = `:root { --wbx-warn-ink: color-mix(in oklab, var(--warn) 58%, black); }
[data-surface="dark"] { --wbx-warn-ink: color-mix(in oklab, var(--warn) 70%, white); }
.wbx-g { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; flex: none; }
.wbx-c { display: inline-flex; align-items: center; gap: var(--s-1-5, 6px); color: var(--fg); text-decoration: none; }
.wbx-c .wbx-g { width: 15px; height: 15px; color: var(--good); }
.wbx-c b { font-weight: 600; }
.wbx-c span { color: var(--wbx-warn-ink); font-weight: 600; }
.wbx-c.is-view .wbx-g { color: var(--warn); }
.wbx-c-dock { display: none; order: 6; align-items: center; gap: var(--s-1-5, 6px); min-width: 0; height: 44px; padding: 0 var(--s-1-5, 6px); color: var(--fg); text-decoration: none; font: 600 var(--fs-footnote)/1.1 var(--font); white-space: nowrap; }
.wbx-c-dock .wbx-g { color: var(--good); }
.wbx-c-dock span { min-width: 0; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; font-weight: 500; color: var(--fg-dim); }
.wbx-c-dock.is-view .wbx-g { color: var(--warn); }
.wbx-c-dock.is-view span { color: var(--wbx-warn-ink); }
@media (max-width: 900px) { .wbx-c { display: none; } .wbx-c-dock { display: inline-flex; } }
/* Under 380 the trips landing's six dock buttons overran a 360 screen: the chip keeps glyph and name; the link's label says the rest. "view only" stays, it is a warning. */
@media (max-width: 379px) { .wbx-c-dock:not(.is-view) span { display: none; } }
.wbx-q { font: 600 var(--fs-headline)/1.25 var(--font); color: var(--fg); }
.wbx-sub { font: 500 var(--fs-footnote)/1.4 var(--font); color: var(--fg-dim); }
.wbx-act { display: flex; gap: var(--s-2, 8px); flex-wrap: wrap; }
.wbx-act .hub-btn { height: 36px; white-space: nowrap; }
.wbx-toast.hub-toast { left: 50%; bottom: 58px; transform: translateX(-50%); z-index: 30; gap: var(--s-3, 12px); min-height: 56px; padding: var(--s-1-5, 6px) var(--s-1-5, 6px) var(--s-1-5, 6px) var(--s-4, 16px); white-space: nowrap; }
.wbx-toast > .wbx-g { color: var(--accent); }
.wbx-toast .wbx-act { flex: none; flex-wrap: nowrap; }
.wbx-toast .wbx-sub { margin-left: -4px; }
.wbx-toast .wbx-ph { display: none; }
@media (max-width: 900px) {
  .wbx-act .hub-btn { flex: 1 1 0; height: 44px; }
  .wbx-toast.hub-toast { left: 12px; right: 12px; bottom: 88px; transform: none; display: grid; grid-template-columns: auto 1fr; row-gap: var(--s-3, 12px); column-gap: var(--s-2-5, 10px); padding: var(--s-3, 12px); border-radius: var(--r-6, 30px); white-space: normal; }
  .wbx-toast .wbx-sub { margin: 0; grid-column: 2; }
  .wbx-toast .wbx-act { grid-column: 1 / -1; }
  .wbx-toast .wbx-ph { display: inline; }
  .wbx-toast .wbx-lg { display: none; }
}`;
if (!document.getElementById("wheel-css")) {
  const st = document.createElement("style"); st.id = "wheel-css"; st.textContent = WHEEL_CSS; document.head.appendChild(st);
}
function useWheel() {
  const [s, setS] = useState(window.hubWheel.state);
  useEffect(() => window.hubWheel.subscribe(setS), []);
  return s;
}
const WHEEL_GLYPH = (
  <svg className="wbx-g" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="6.6" /><circle cx="9" cy="9" r="1.9" /><path d="M9 10.9v4.7M7.2 8.5 2.6 7.3M10.8 8.5l4.6-1.2" /></svg>
);
function WheelSegment({ dock }) {
  const s = useWheel();
  if (!s || !s.holder_label) return null;
  const view = !s.holds;
  const cls = (dock ? "wbx-c-dock" : "wbx-c") + (view ? " is-view" : "");
  // saves made here while the holder is away (spec point 13): "<holder> not reachable · 7 waiting"
  const n = view && s.offline ? s.offline.count : 0;
  if (n) {
    const head = s.offline.unreachable ? `${s.holder_label} not reachable` : `${s.holder_label} has the wheel`;
    return dock ? (
      <a className={cls} href="/machines/?tab=wheel" aria-label={`${head}, ${n} waiting`}>{WHEEL_GLYPH}<b>{s.holder_label}</b><span>{n} waiting</span></a>
    ) : (
      <a className={cls} href="/machines/?tab=wheel">{WHEEL_GLYPH}<b>{head}</b><span>{n} waiting</span></a>
    );
  }
  return dock ? (
    <a className={cls} href="/machines/?tab=wheel" aria-label={s.holder_label + (view ? " has the wheel, view only here" : " has the wheel")}>{WHEEL_GLYPH}<b>{s.holder_label}</b>{view ? <span>view only</span> : <span>has the wheel</span>}</a>
  ) : (
    <a className={cls} href="/machines/?tab=wheel">{WHEEL_GLYPH}<b>{s.holder_label + " has the wheel"}</b>{view ? <span>view only here</span> : null}</a>
  );
}

/* The handover toast (wheel-handover-prompt option E): on every page of the holder while an ask waits.
   It shows only what the state says: once the state shows the answer (releasing, or the ask gone) it is gone. */
function WheelToast() {
  const s = useWheel();
  const [busy, setBusy] = useState(false);
  if (!s || !s.holds || !s.ask || s.state !== "idle") return null;
  const answer = (path) => { setBusy(true); window.hubWheel.post(path).finally(() => setBusy(false)); };
  const m = Math.floor((Date.now() - new Date(s.ask.at).getTime()) / 60000);
  return (
    <div className="hub-toast wbx-toast" role="alert">
      {WHEEL_GLYPH}
      <span className="wbx-q">{window.hubWheel.other(s)} wants the wheel<span className="wbx-ph">. Hand over?</span></span>
      <span className="wbx-sub"><span className="wbx-lg">{"· waits for running jobs, then sends"}</span><span className="wbx-ph">{(m >= 1 ? `Asked ${m} min ago` : "Asked just now") + " · this machine finishes its jobs, sends its data, then goes view only"}</span></span>
      <div className="wbx-act">
        <button type="button" className="hub-btn" disabled={busy} onClick={() => answer("keep")}>Keep it</button>
        <button type="button" className="hub-btn hub-btn--accent" disabled={busy} onClick={() => answer("handover")}>Hand over</button>
      </div>
    </div>
  );
}

function Topbar({ crumb = "home" }) {
  return <header className="topbar"><TopbarInner crumb={crumb} /></header>;
}

/* ---------------- StatusStrip (shared, 2026-10-17) ----------------
   The bottom bar, one component like the top bar: clock · ambient date · the
   page's own context · connectors · build tag. It ticks itself, so a page never
   threads a `now` through. React pages pass their context as children; plain
   pages ship a <footer class="status"> holding only theirs and mount() below
   MOVES those nodes into the slot, so #statusMsg / #statusMeta writers keep
   working. Connectors show only where the page loaded window.CONNECTORS (home);
   elsewhere a missing gmail would read as a false "reconnect". */
const pad2 = (n) => String(n).padStart(2, "0");
function StatusInner({ children, nodes }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(id); }, []);
  const ctx = useRef(null);
  useLayoutEffect(() => { if (nodes) nodes.forEach((n) => ctx.current.appendChild(n)); }, []);

  // 12-hour with the hub's lowercase a/p, never 24-hour: every module's own times read that way
  const h24 = now.getHours();
  const t = `${h24 % 12 || 12}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}${h24 < 12 ? "a" : "p"}`;
  const yr = now.getFullYear();
  // the same math as BriefingLogic.dayOfYear, inlined: most pages load no briefing.logic.js
  const jan1 = Date.UTC(yr, 0, 1);
  const doy = Math.round((Date.UTC(yr, now.getMonth(), now.getDate()) - jan1) / 86400000) + 1;
  const daysInYear = (Date.UTC(yr + 1, 0, 1) - jan1) / 86400000;
  const day = ["sun","mon","tue","wed","thu","fri","sat"][now.getDay()];
  const mon = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"][now.getMonth()];

  const cx = window.CONNECTORS;
  // hub-dot (base.css) pairs the state color with its own visible text
  const dot = (ok, label) => (
    <span className="hub-dot" style={{ "--dot-color": ok ? "var(--accent)" : "var(--fg-ghost)" }}>{label}</span>
  );
  return (
    <>
      <span className="clock">{t}</span>
      <WheelSegment />
      <span className="ambient">{`${day} · ${mon} ${now.getDate()} · day ${doy}/${daysInYear}`}</span>
      {children}
      {nodes ? <span className="status-ctx" ref={ctx} /> : null}
      {cx ? (
        <span className="src">
          {dot(cx.gcal, "gcal")}
          <span className="sep">·</span>
          {cx.gmail
            ? dot(true, "gmail")
            : <a className="hub-btn hub-dot reconnect" style={{ "--dot-color": "var(--warn-dim)" }}
                 href="/api/gmail/auth" title="Gmail token expired — click to re-authorize">gmail · reconnect</a>}
          <span className="sep">·</span>
          {dot(cx.ynab, "ynab")}
        </span>
      ) : null}
      <span className="src">{`HUB · build 1.1 · ${shownPath()}`}</span>
    </>
  );
}

// a malformed escape (/forge/c/%E0%A4%A serves 200) made decodeURI throw and took the strip down (run 6, finding 58)
const shownPath = () => { try { return decodeURI(location.pathname); } catch (e) { return location.pathname; } };

function StatusStrip({ children, id }) {
  return <footer className="status" id={id}><StatusInner>{children}</StatusInner></footer>;
}

/* ---------------- Waiting answers: the 5 s Undo toast; the server holds the answer ----------------
   His ask 2026-11-25: a waiting write never blocks a page switch; it follows him to the next page.
   Since amendment (h) (2026-12-10) the answer is checked at the click and waits on the server
   (workbench/holds.py); every page draws its toast bottom right from GET /workbench/api/holds.
   hubAnchor/hubPlace/hubStack stay for Checklists' undo toast and Home's hero, not for holds. */
const GAP = 16, PAD = 12, HOLD_API = "/workbench/api", GONE = "hub.holds.dismissed";
let lastHit = null;
// the last activation in this document, so a hold started straight from a click needs no anchor passed;
// Checklists snapshots its own before its request, since this one goes stale across an await
document.addEventListener("click", (e) => { lastHit = { a: hubAnchor(e), t: Date.now() }; }, true);
function hubAnchor(e) {
  if (!e) return lastHit && Date.now() - lastHit.t < 1500 ? lastHit.a : null;
  // detail 0 = keyboard or assistive activation: anchor to the focused control, not to (0, 0)
  if (e.detail !== 0 && typeof e.clientX === "number") return { x: e.clientX, y: e.clientY, top: e.clientY, bottom: e.clientY };
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, bottom: r.bottom };
}
/* Fixed at the anchor: 16 px below, or wholly above when that runs off the bottom, clamped 12 px
   inside the viewport, stepped clear of other placed chips. Returns false (inline position cleared)
   when there is no anchor, the window is phone-narrow, or no clear spot is left: the caller then
   uses its bottom stack. The pointer never starts over the chip, so a double-click cannot undo. */
function hubPlace(el, anchor) {
  const clear = () => { el.classList.remove("hub-placed"); ["position", "left", "top", "bottom", "right", "transform"].forEach((p) => { el.style[p] = ""; }); return false; };
  const wide = (() => { try { return window.top.innerWidth; } catch { return window.innerWidth; } })();
  if (!anchor || wide < 600) return clear();
  if (!el.isConnected) document.body.appendChild(el);
  Object.assign(el.style, { position: "fixed", left: "0px", top: "0px", bottom: "auto", right: "auto", transform: "none" });
  el.classList.add("hub-placed");
  const w = el.offsetWidth, h = el.offsetHeight, W = window.innerWidth, H = window.innerHeight;
  const left = Math.max(PAD, Math.min(anchor.x - w / 2, W - PAD - w));
  const others = [...document.querySelectorAll(".hub-placed")].filter((o) => o !== el).map((o) => o.getBoundingClientRect());
  const free = (t) => t >= PAD && t + h <= H - PAD && !others.some((r) => left < r.right && left + w > r.left && t < r.bottom + 8 && t + h + 8 > r.top);
  let t = null;
  for (let y = anchor.bottom + GAP; y + h <= H - PAD; y += h + 8) if (free(y)) { t = y; break; }
  if (t === null) for (let y = anchor.top - GAP - h; y >= PAD; y -= h + 8) if (free(y)) { t = y; break; }
  if (t === null) return clear();
  el.style.left = `${Math.round(left)}px`; el.style.top = `${Math.round(t)}px`;
  return true;
}
// the shared bottom stack: placement fallback, and where chips land on a page he moved to (no click to anchor to)
function hubStack() {
  let s = document.getElementById("hub-island");
  if (!s) { s = document.createElement("div"); s.id = "hub-island"; s.className = "hub-island"; document.body.appendChild(s); }
  return s;
}

// a write that did not go through says so there: a control that quietly springs back reads as broken
function hubFail(text) {
  const el = Object.assign(document.createElement("div"), { className: "hub-toast hub-hold", role: "alert", textContent: text });
  hubStack().appendChild(el);
  setTimeout(() => el.remove(), 6000);
}

/* The hold client (spec docs/specs/2026-12-07-workbench-drawer-design.md section 6, amendment h).
   A hold is the server's row: {id, label, url, answer, meta, until, state, why}; state is waiting,
   then sent, refused (a check that changed in the 5 s said no) or undone. Every check ran at the
   click, so a push either answers 201 (the row waits 5 s behind its toast) or the route's own
   refusal, which the caller shows on its card; nothing waits then.
   Every page reads the listing on load, on focus, and each second while a row waits, and draws one
   toast per row in the bottom-right stack, so a waiting answer follows him to the next page. A settle
   this page sees go by (or one of its own pushes, however it is first seen) calls islandDone with the
   row, so Workbench and the drawer reload what changed. Every answer carries the db's gen and seq:
   a listing older than one already applied is dropped, a new gen (a restored db) starts over. */
function islandDone(msg) {
  try {
    if (window.WorkbenchUI && window.WorkbenchUI.islandDone) window.WorkbenchUI.islandDone(msg);
    if (window.WBDrawer && window.WBDrawer.islandDone) window.WBDrawer.islandDone(msg);
  } catch { /* neither on this page: its next load reads the ledger */ }
}
const LIVE = (h) => h.state === "waiting";
const holds = new Map(), toasts = new Map(), mine = new Set();  // mine: ids pushed here whose settle is not yet fired
let skew = 0, pollT = null, tickT = null;  // skew: server clock minus ours, so the countdown runs on the Hub's time
let seen = { gen: null, seq: -1 };
const holdId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, "0")).join("");
// dismissed refused toasts: a per-tab convenience (the row itself is settled on the server); goneHere
// keeps them gone on this page when storage is blocked (run 21, 161)
const goneHere = new Set();
const gone = () => { let s; try { s = new Set(JSON.parse(sessionStorage.getItem(GONE)) || []); } catch { s = new Set(); } goneHere.forEach((x) => s.add(x)); return s; };

// 16 px above the Hub's bottom bar: the clock bar on desktop, the pin strip and dock on phone
function holdStack() {
  let s = document.getElementById("hub-holds");
  if (!s) { s = document.createElement("div"); s.id = "hub-holds"; s.className = "hub-holds"; document.body.appendChild(s); }
  const H = window.innerHeight;
  const tops = [...document.querySelectorAll(".status, .pins-ph, .topbar-r")].map((e) => e.getBoundingClientRect())
    .filter((r) => r.height > 0 && r.top > H / 2 && r.top < H).map((r) => r.top);
  s.style.bottom = `${Math.round(tops.length ? H - Math.min(...tops) + 16 : 16)}px`;
  return s;
}
function holdToast(h, wasLive) {
  let t = toasts.get(h.id);
  // waiting: always; sent: 2 s, only when this page saw it wait; refused: until dismissed; undone: gone
  const show = LIVE(h) || (h.state === "sent" && (t || wasLive)) || (h.state === "refused" && !gone().has(h.id));
  if (!show) { if (t) t.remove(); toasts.delete(h.id); return; }
  if (!t) {
    t = document.createElement("div"); t.className = "hub-hold"; t.setAttribute("role", "status");
    t.innerHTML = '<div class="hub-hold-body"><span class="hub-hold-label"></span><span class="hub-hold-sub"></span></div>'
      + '<button type="button" class="hub-btn hub-btn--accent hub-hold-act"></button><span class="hub-hold-bar"></span>';
    if (h.meta && h.meta.item) t.dataset.wbd = "";  // a drawer answer: hidden while the drawer is open (wb-drawer.css)
    toasts.set(h.id, t);
  }
  if (!t.isConnected) holdStack().appendChild(t);
  if (t.dataset.state !== h.state) {
    t.dataset.state = h.state;
    const b = t.querySelector(".hub-hold-act");
    b.hidden = h.state === "sent";
    if (LIVE(h)) { b.textContent = "Undo"; b.onclick = () => hubHolds.undo(h.id); }
    else { b.textContent = "Dismiss"; b.onclick = () => hubHolds.drop(h.id); }
    if (h.state === "sent") setTimeout(() => { if (toasts.get(h.id) === t) { t.remove(); toasts.delete(h.id); } }, 2000);
  }
  t.querySelector(".hub-hold-label").textContent = h.state === "sent" ? `${h.label} sent` : h.label;
  const left = Math.max(0, h.until - (Date.now() + skew));
  t.querySelector(".hub-hold-sub").textContent = LIVE(h) ? `Sends in ${Math.ceil(left / 1000)}s` : h.state === "refused" ? `Not sent: ${h.why}` : "";
  t.style.setProperty("--p", LIVE(h) ? Math.min(1, left / 5000).toFixed(3) : "0");
}
function holdTick() {
  clearTimeout(tickT); tickT = null;
  holds.forEach((h) => { if (LIVE(h)) holdToast(h); });
  if ([...holds.values()].some(LIVE)) tickT = setTimeout(holdTick, 100);
}
function holdSeen(h) {
  const was = holds.get(h.id), wasLive = !!was && LIVE(was);
  holds.set(h.id, h);
  holdToast(h, wasLive);
  if (LIVE(h) !== wasLive || !was) holdsChanged();
  // once per row: a settle seen going by, or this page's own push however it was first seen
  if (!LIVE(h) && (wasLive || mine.has(h.id))) {
    mine.delete(h.id);
    const m = h.meta || {};
    islandDone({ done: h.id, ok: h.state === "sent", state: h.state, why: h.why, label: h.label, answer: h.answer, meta: m, markKey: m.markKey });
  }
  if (LIVE(h) && !tickT) holdTick();
}
let changedT = null;  // one event per batch of changes (a listing settles several rows at once)
function holdsChanged() {
  if (!changedT) changedT = setTimeout(() => { changedT = null; document.dispatchEvent(new Event("hub:holds")); }, 0);
}
// a listing (GET /holds, or the one a push or undo answers with); false when older than one applied.
// sent: Date.now() when the request left, so the skew uses the midpoint of the trip (run 33 R7)
function holdListing(d, full, sent) {
  if (!d || !Array.isArray(d.holds)) return false;
  // unavailable: no workbench.db for now (a /pull swapping it): no gen, and its empty list proves
  // nothing, so it is neither a new series nor a sign a waiting row settled (run 25, 185; run 32, N2)
  if (d.unavailable) return false;
  if (d.gen === seen.gen && d.seq < seen.seq) return false;
  if (d.gen !== seen.gen) holds.forEach((h, id) => { if (!LIVE(h)) { holds.delete(id); if (toasts.has(id)) toasts.get(id).remove(); toasts.delete(id); } });  // a restored db: a new series
  seen = { gen: d.gen, seq: d.seq };
  if (typeof d.now === "number") skew = d.now - (sent ? (sent + Date.now()) / 2 : Date.now());
  const listed = new Set(d.holds.map((h) => h.id));
  d.holds.forEach((h) => holdSeen(h));
  // a waiting row that fell out of a full listing settled long ago (a slept tab)
  if (full) holds.forEach((h, id) => { if (!listed.has(id) && LIVE(h)) holdSeen(Object.assign({}, h, { state: "refused", why: "no longer listed; check the ledger" })); });
  return true;
}
function holdPoll() {
  clearTimeout(pollT); pollT = null;
  // ids: this page's waiting rows, listed by the server however long ago they settled
  const ids = [...holds.values()].filter((h) => LIVE(h)).map((h) => h.id).concat([...mine]);
  const sent = Date.now();
  return fetch(`${HOLD_API}/holds${ids.length ? `?ids=${[...new Set(ids)].join(",")}` : ""}`, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null)).then((d) => { holdListing(d, true, sent); })
    .catch(() => { /* the Hub restarting: the next poll asks again */ })
    .finally(() => { if (!(window.hubShell && document.hidden) && ([...holds.values()].some(LIVE) || mine.size)) pollT = setTimeout(holdPoll, 1000); });
}
// keepalive: a push still in flight when the page goes on to land (run 23 finding 169). The browser
// rejects a keepalive body over 64 KiB every time, so a bigger one goes plain (run 28 finding 198)
const holdPost = (url, body, keepalive) => {
  const s = JSON.stringify(body), sent = Date.now();
  return fetch(url, { method: "POST", keepalive: !!keepalive && new Blob([s]).size < 60000, headers: { "Content-Type": "application/json" }, body: s })
    .then((r) => r.json().catch(() => ({})).then((b) => ({ ok: r.ok, status: r.status, b, sent })));
};
// A push the Hub did not answer is sent again every 2 s while the page is open, with the same id, so a
// retry the first try already landed answers that row. 502-504 with no Hub error body is the HTTPS
// proxy answering for a restarting Hub; 503 with no error is a busy db. Any `error` is a refusal.
// ponytail: a dead Hub keeps one POST every 2 s per open push; add a backoff if that ever matters
function holdPostRetry(url, body) {
  const again = () => new Promise((ok) => setTimeout(ok, 2000)).then(() => holdPostRetry(url, body));
  return holdPost(url, body, true).then((a) => (a.status >= 502 && a.status <= 504 && !a.b.error ? again() : a), again);
}
// pushes the Hub has not answered: the caller already folded the card, so leaving now could drop the
// answer (a retry only runs while the page is open); the browser asks before it goes (run 23 finding 169)
let unacked = 0;
addEventListener("beforeunload", (e) => { if (unacked) { e.preventDefault(); e.returnValue = ""; } });
addEventListener("resize", () => { if (document.getElementById("hub-holds")) holdStack(); });
window.hubHolds = {
  // a fresh id, so the caller can key its card before the push answers
  newId: holdId,
  /* c: {id?, label, url, body, meta}. Resolves to the row once the server has it (state waiting, or
     already settled when a retry finds the first try landed), or {id, state: "refused", why, status}
     when the route's check said no: nothing waits, no toast; the caller shows why on its card. */
  push(c) {
    const id = c.id || holdId();
    mine.add(id); unacked++;
    return holdPostRetry(`${HOLD_API}/hold`, { id, label: c.label, url: c.url, body: c.body, meta: c.meta || null })
      .finally(() => { unacked--; })
      .then(({ ok, status, b, sent }) => {
        if (!ok) { mine.delete(id); return { id, state: "refused", why: b.error || "refused", status }; }
        // a delete joined to one already waiting answers that row: ours never gets one, so follow theirs
        if (b.hold && b.hold.id !== id) { mine.delete(id); mine.add(b.hold.id); }
        holdListing(b, false, sent);
        const h = b.hold ? holds.get(b.hold.id) || b.hold : { id, state: "waiting" };
        if (b.hold && !holds.has(b.hold.id)) holdSeen(b.hold);  // the listing was older than one applied
        if (!pollT) pollT = setTimeout(holdPoll, 1000);
        return h;
      });
  },
  // read the listing now; resolves once it is in
  refresh: holdPoll,
  // the rows this page knows of; waiting ones carry `targets`, what they reserve
  list() { return [...holds.values()]; },
  // true when undone; the server's reason when it can no longer be (already sent, refused, undone);
  // null when the Hub did not answer, so it may still be undoable
  undo(id) {
    return holdPost(`${HOLD_API}/hold/undo`, { id }).catch(() => null).then((r) => {
      if (r && r.ok) { holdListing(r.b, false, r.sent); return true; }
      holdPoll();
      return r && r.status === 409 ? (r.b && r.b.error) || "refused" : null;
    });
  },
  // the ids of refused rows dismissed in this tab (run 22, 167)
  dismissed() { return [...gone()]; },
  // dismiss a refused toast
  drop(id) {
    goneHere.add(id);
    try { sessionStorage.setItem(GONE, JSON.stringify([...gone()].slice(-50))); } catch { /* blocked: goneHere keeps it gone on this page */ }
    const t = toasts.get(id);
    if (t) t.remove();
    toasts.delete(id);
  },
};
if (hubTop()) {
  holdPoll();
  // a hidden tab's timers are throttled: read the listing again when he comes back
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") holdPoll(); });
}
window.hubAnchor = hubAnchor; window.hubPlace = hubPlace; window.hubStack = hubStack; window.hubFail = hubFail;

/* ---------------- mount on plain pages ----------------
   flushSync so the bar is in the DOM before any later script (a page's own
   measure-the-bar code) goes looking for it. A header inside #root
   belongs to a React page, which renders its own. Login has no bar, only a
   [data-theme-picker] spot. */
function mount() {
  const bar = document.querySelector("header.topbar");
  if (bar && !bar.closest("#root")) {
    const slots = { lead: [], crumb: [], left: [], right: [] };
    // a page's inline <script> (trips' preview-exit guard) has already run; leave it out
    Array.from(bar.children).forEach((n) => {
      if (n.tagName !== "SCRIPT") (slots[n.dataset.slot] || slots.right).push(n);
    });
    bar.textContent = "";
    const root = ReactDOM.createRoot(bar);
    ReactDOM.flushSync(() => root.render(<TopbarInner slots={slots} />));
  }
  const foot = document.querySelector("footer.status");
  if (foot && !foot.closest("#root")) {
    const nodes = Array.from(foot.children).filter((n) => n.tagName !== "SCRIPT");
    foot.textContent = "";
    const root = ReactDOM.createRoot(foot);
    ReactDOM.flushSync(() => root.render(<StatusInner nodes={nodes} />));
  }
  if (!document.getElementById("wheel-toast-root")) {
    const spot = document.createElement("div");
    spot.id = "wheel-toast-root";
    document.body.appendChild(spot);
    ReactDOM.createRoot(spot).render(<WheelToast />);
  }
  const pickerSpot = document.querySelector("[data-theme-picker]");
  if (pickerSpot) {
    const root = ReactDOM.createRoot(pickerSpot);
    ReactDOM.flushSync(() => root.render(<ControlPane />));
  }
  if (wbAllowed()) {
    // ponytail: the old framed panel's keys, removed 2026-12-07; this line can go once no browser holds them
    ["hub.wb.open", "hub.wb.url", "hub.wb.min"].forEach((k) => wbStore("sessionStorage", k, null));
    wbStore("localStorage", "hub.wb.w", null);
    // a sign-off link arrives as ?wb=<Workbench query>: workbench.html's panel=1 bounce sends it
    // to the last Hub page with this, so it opens in the drawer there with that item on top
    const q = new URLSearchParams(location.search);
    let hero = null, opened = false;
    if (q.has("wb")) {
      hero = wbHero(q.get("wb"));
      opened = true;
      q.delete("wb");
      const rest = q.toString();
      history.replaceState(history.state, "", location.pathname + (rest ? `?${rest}` : "") + location.hash);
    }
    // the page on screen, not the last one loaded: a kept page comes back without loading again
    const last = () => { if (!document.hidden) wbStore("localStorage", "hub.wb.last", location.pathname + location.search + location.hash); };
    last();
    document.addEventListener("visibilitychange", last);
    if (opened) hubDrawer(hero);
  }
}

/* ---------------- HubCollapse (shared) ----------------
   Pour (Workbench pick 2026-10-15) for a React section that unmounts its body:
   <HubCollapse open={!collapsed}>...rows...</HubCollapse>. Opening glides the
   height up and pours the rows in; closing keeps the last rows mounted while
   they fade and the box glides shut, then unmounts. theme-switch.js's global
   toggle animator leaves any box holding a .hub-collapse to this.
   float: for a menu that sits over the page (position absolute/fixed). The
   wrapper takes no box (display: contents) and each child unrolls down from
   its top edge on open and rolls back up on close, since there is no page
   height to glide. */
const POUR_OPEN = "cubic-bezier(.16,1,.3,1)", POUR_CLOSE = "cubic-bezier(.22,1,.36,1)";
// a close settles like the open does (fast start, soft landing) and takes longer for a taller
// box; a fixed 300ms ease-in-out slammed a 1000px section shut (2026-10-15)
const pourCloseMs = (h) => Math.min(560, Math.max(340, 280 + h * 0.25));
function HubCollapse({ open, children, className, float }) {
  const [mounted, setMounted] = useState(open);
  const ref = useRef(null);
  const last = useRef(children);
  const first = useRef(true);
  if (open) last.current = children;
  if (open && !mounted) setMounted(true);
  useLayoutEffect(() => {
    if (first.current) { first.current = false; return; }
    const el = ref.current;
    if (!el) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { if (!open) setMounted(false); return; }
    if (float) {
      const menus = [...el.children];
      // keep the menu's own corner radius on the clip, or the corners go square mid-roll
      const frames = (m) => {
        const r = getComputedStyle(m).borderRadius || "0px";
        return [{ clipPath: `inset(0 0 100% 0 round ${r})`, opacity: 0.4, transform: "translateY(-4px)" },
                { clipPath: `inset(0 0 0 0 round ${r})`, opacity: 1, transform: "none" }];
      };
      const anims = menus.map((m) => open
        ? m.animate(frames(m), { duration: 320, easing: POUR_OPEN })
        : m.animate(frames(m).reverse(), { duration: 260, easing: POUR_CLOSE, fill: "forwards" }));
      if (open) for (const m of menus) [...m.children].slice(0, 10).forEach((r, i) => { anims.push(r.animate(
        [{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }],
        { duration: 360, easing: POUR_OPEN, delay: 30 + i * 20, fill: "backwards" })); });
      if (!open) { if (anims[0]) anims[0].onfinish = () => setMounted(false); else setMounted(false); }
      return () => anims.forEach((a) => { a.cancel(); });
    }
    const rows = [...el.children].slice(0, 10);
    const h = el.getBoundingClientRect().height;
    const anims = open
      ? [el.animate([{ height: "0px" }, { height: `${h}px` }], { duration: 420, easing: POUR_OPEN }),
         ...rows.map((r, i) => r.animate([{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }],
           { duration: 460, easing: POUR_OPEN, delay: 40 + i * 30, fill: "backwards" }))]
      : [el.animate([{ height: `${h}px` }, { height: "0px" }], { duration: pourCloseMs(h), easing: POUR_CLOSE, fill: "forwards" }),
         // rows stay readable while the edge sweeps over them, dimming only near the end
         ...rows.map((r) => r.animate([{ opacity: 1 }, { opacity: 0 }],
           { duration: pourCloseMs(h), easing: "cubic-bezier(.6,0,.9,.4)", fill: "forwards" }))];
    if (!open) anims[0].onfinish = () => setMounted(false);
    // a reopen mid-close cancels the fade-out, or its fill would keep the rows hidden
    return () => anims.forEach((a) => { a.cancel(); });
  }, [open]);
  if (!mounted) return null;
  // the clip margin lets a ring or focus outline drawn just outside a row show; a bare
  // clip cut the alert-line rings on Home in half (2026-10-21 mark "circle bug")
  return <div ref={ref} className={`hub-collapse${className ? ` ${className}` : ""}`}
    style={float ? { display: "contents" } : { overflow: "clip", overflowClipMargin: "4px" }}>{open ? children : last.current}</div>;
}

window.useDialogA11y = useDialogA11y;
window.Topbar = Topbar;
window.StatusStrip = StatusStrip;
window.HubCollapse = HubCollapse;

/* A balance, budget or owed amount. v is null while it is not live yet: a shimmer, or a dash once the live read
   failed (CLAUDE-blueprints.md "Money that is not live yet"). children draw the figure when it is not v itself. */
function HubMoney({ v, failed, className = "", children, as: Tag = "span" }) {
  const held = v == null;
  return (
    <Tag className={`hub-money ${className}`} data-held={held ? (failed ? "none" : "wait") : undefined} title={held && failed ? "no live figure" : undefined}>
      {held ? null : children ?? v}
    </Tag>
  );
}
window.HubMoney = HubMoney;
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
else mount();
})();
