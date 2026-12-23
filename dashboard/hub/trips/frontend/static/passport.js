/* hub · account passport (2026-12-12, Workbench account-passport pick "Crease where you grab", note "add stiff covers").
   The account page's top card as a passport booklet: navy front cover, page 1 the holder's details and form seals,
   page 2 the traveller profile from the two forms, one page per trip with its entry stamp, inside back cover, back cover.
   Paper pages peel: grab anywhere on a page and its outer edge at that height follows the pointer, folding along a
   crease that shows the page's back; let go past 30% of the way (with flick) and it lands, else it falls back. The
   covers are board: they swing on the spine (rotateY). Every page is the tallest page's height, so the book never
   changes size. Two pages to a spread above 700px, one below.

   window.QTPassport(sec, A, t) draws into sec (a section.acct-ticket-host.pp) from the account payload A and the
   ticket summary t = { first, full, vis: [{key, label, state: ok|fix|todo, fix, when}], say, next } that account.jsx
   already computes. Returns a cleanup function. */
(function () {
  const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  const MES = ["ENE", "FEB", "MAR", "ABR", "MAY", "JUN", "JUL", "AGO", "SEP", "OCT", "NOV", "DIC"];
  const ymd = (s) => { const [y, m, d] = String(s || "").split("-").map(Number); return { y, m, d }; };
  const okDate = (s) => /^\d{4}-\d{2}-\d{2}/.test(s || "");
  const stampDate = (s, es) => { if (!okDate(s)) return ""; const t = ymd(s); return `${String(t.d).padStart(2, "0")} ${(es ? MES : MON)[t.m - 1]} ${t.y}`; };
  const short = (s) => { const t = ymd(s); return `${MON[t.m - 1][0] + MON[t.m - 1].slice(1).toLowerCase()} ${t.d}`; };
  const range = (a, b) => !okDate(a) ? "" : !okDate(b) || a === b ? short(a) : ymd(a).m === ymd(b).m && ymd(a).y === ymd(b).y ? `${short(a)} – ${ymd(b).d}` : `${short(a)} – ${short(b)}`;
  const nights = (t) => okDate(t.start_date) && okDate(t.end_date) ? Math.max(0, Math.round((Date.parse(t.end_date) - Date.parse(t.start_date)) / 864e5)) : 0;
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // one drawn stamp per known place; any other trip gets the ring stamp with its own name
  const LOC = {
    austin:   { ink: "#c2410c", place: "Austin, Texas",             code: "ATX" },
    columbus: { ink: "#1d4ed8", place: "Columbus, Ohio",            code: "CMH" },
    salvador: { ink: "#0f766e", place: "San Salvador, El Salvador", code: "SAL" },
    denver:   { ink: "#6d28d9", place: "Denver, Colorado",          code: "DEN" },
  };
  const locOf = (t) => {
    const n = ((t.name || "") + " " + (t.destination || "")).toLowerCase(), k = Object.keys(LOC).find((x) => n.includes(x));
    if (k) return { key: k, ...LOC[k] };
    const place = (t.destination || t.name || "Somewhere").replace(/ Trip$/, "");
    return { key: "other", ink: "#0c1f4d", place, code: place.replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() || "QT" };
  };

  function stamp(L, t, id) {
    const date = stampDate(t.start_date, L.key === "salvador"), F = `filter="url(#${id}-rough)"`;
    const defs = `<defs><filter id="${id}-rough" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="${id.length}" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="1.8"/></filter>
      <path id="${id}-ring" d="M70,70 m-49,0 a49,49 0 1,1 98,0 a49,49 0 1,1 -98,0"/>
      <path id="${id}-oval" d="M70,70 m-54,0 a54,36 0 1,1 108,0 a54,36 0 1,1 -108,0"/></defs>`;
    const T = (x, y, s, txt) => `<text x="${x}" y="${y}" font-size="${s}" text-anchor="middle" font-weight="800" letter-spacing="${s > 10 ? 2.5 : 1.4}">${txt}</text>`;
    let body;
    if (L.key === "columbus") body = `
      <rect x="10" y="22" width="120" height="96" rx="5" stroke-width="3"/><rect x="16" y="28" width="108" height="84" rx="3" stroke-width="1.2"/>
      ${T(70, 47, 13, "COLUMBUS")}
      <path d="M44,90 V74 A26,26 0 0 1 96,74 V90" stroke-width="3"/><path d="M50,90 V75 A20,20 0 0 1 90,75 V90" stroke-width="1.2"/><path d="M36,90 H104" stroke-width="2"/>
      ${T(70, 101, 7, "OHIO · USA · CMH")}${T(70, 109.5, 7.6, date)}`;
    else if (L.key === "salvador") body = `
      <ellipse cx="70" cy="70" rx="67" ry="49" stroke-width="3"/><ellipse cx="70" cy="70" rx="61" ry="43" stroke-width="1.2"/>
      <text font-size="7.4" font-weight="800" letter-spacing="1.6"><textPath href="#${id}-oval" startOffset="1">REPÚBLICA DE EL SALVADOR · MIGRACIÓN · ENTRADA ·</textPath></text>
      <path d="M38,86 L62,52 L70,60 L78,52 L102,86 Z" stroke-width="2.6" stroke-linejoin="round"/><path d="M64,47 q5,-6 0,-11 q-3,-4 2,-8" stroke-width="1.6" stroke-linecap="round"/>
      ${T(70, 44, 8.4, "SAL")}${T(70, 96, 7.6, date)}`;
    else if (L.key === "denver") body = `
      <polygon points="134.0,70.0 102.0,125.4 38.0,125.4 6.0,70.0 38.0,14.6 102.0,14.6" stroke-width="3" stroke-linejoin="round"/><polygon points="128.0,70.0 99.0,120.2 41.0,120.2 12.0,70.0 41.0,19.8 99.0,19.8" stroke-width="1.2" stroke-linejoin="round"/>
      ${T(70, 42, 13, "DENVER")}${T(70, 52, 6.8, "COLORADO · USA")}
      <path d="M22,92 L46,58 L58,74 L72,48 L88,70 L98,60 L118,92 Z" stroke-width="2.6" stroke-linejoin="round"/><path d="M40,66 l6,-8 l4,6 M66,57 l6,-9 l6,8" stroke-width="1.6" stroke-linecap="round"/>
      ${T(70, 104, 6.8, "ELEV 5280 FT · DEN")}${T(70, 113, 7.6, date)}`;
    else body = `
      <circle cx="70" cy="70" r="65" stroke-width="3"/><circle cx="70" cy="70" r="59" stroke-width="1.2"/><circle cx="70" cy="70" r="39" stroke-width="1.2"/>
      <polygon points="70.0,43.0 74.1,54.3 86.2,54.7 76.7,62.2 80.0,73.8 70.0,67.0 60.0,73.8 63.3,62.2 53.8,54.7 65.9,54.3" fill="currentColor" stroke="none"/>
      <text font-size="8.6" font-weight="800" letter-spacing="2.2"><textPath href="#${id}-ring" startOffset="2">${esc(L.key === "austin" ? "AUSTIN · TEXAS · UNITED STATES" : L.place.toUpperCase().replace(/,\s*/g, " · ").slice(0, 34))} · ADMITTED ·</textPath></text>
      ${T(70, 90, 11, esc(L.code))}${T(70, 102, 7.6, date)}`;
    return `<svg class="pp-st" viewBox="0 0 140 140" style="color:${L.ink}" aria-label="${esc(L.place)} entry stamp">${defs}<g ${F} fill="currentColor" stroke="currentColor"><g fill="none">${body}</g></g></svg>`;
  }
  // a visa seal per form: ticked, or dashed and waiting
  function seal(v) {
    const ok = v.state === "ok";
    return `<span class="pp-seal${ok ? "" : " is-owe"}"><svg viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="19" fill="none" stroke="currentColor" stroke-width="${ok ? 2.4 : 1.6}" ${ok ? "" : 'stroke-dasharray="4 3"'}/>${ok ? '<path d="M13 23l6 6 12-13" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>' : ""}</svg><span class="pp-sl">${esc(v.label)}</span><span class="pp-sv">${ok ? esc(v.when) : v.state === "fix" ? v.fix + " to fix" : "to do"}</span></span>`;
  }
  const emblem = (c) => `<svg class="pp-emb" viewBox="0 0 64 64" aria-hidden="true" fill="none" stroke="${c}" stroke-width="1.6"><circle cx="32" cy="32" r="28"/><circle cx="32" cy="32" r="22"/><ellipse cx="32" cy="32" rx="9" ry="22"/><path d="M10 32h44M32 10v44M14 20h36M14 44h36"/><polygon points="32,4 34.5,12 29.5,12" fill="${c}" stroke="none"/><polygon points="32,60 34.5,52 29.5,52" fill="${c}" stroke="none"/></svg>`;
  const F = (l, v) => `<div class="pp-f"><span class="pp-l">${l}</span><b>${esc(v === "" || v == null ? "—" : v)}</b></div>`;
  const METERS = [["Day length", "active_hours"], ["Pace", "downtime"], ["Range", "distance_willing"], ["Days off", "chill_days"], ["New food", "adventure"], ["Drinks", "alcohol"], ["Funk", "funk"], ["Raw", "raw"]];

  function pages(A, t) {
    const me = A.me || {}, tp = me.travel_prefs || {}, fp = me.food_prefs || {}, lab = A.labels || {}, sc = A.scales || {};
    const words = (t.full || t.first || "").trim().split(/\s+/), first = t.first || words[0] || "", last = words.slice(1).join(" ");
    const trips = (A.trips || []).filter((x) => okDate(x.start_date)).sort((a, b) => a.start_date.localeCompare(b.start_date)).map((x) => ({ ...x, L: locOf(x) }));
    const no = String(trips.length).padStart(3, "0"), days = trips.reduce((n, x) => n + nights(x) + 1, 0);
    const since = (A.forms || []).filter((x) => x.submitted_at).map((x) => window.CrewCard.localDay(x.submitted_at)).sort()[0];
    const until = trips.length ? stampDate(trips[trips.length - 1].end_date || trips[trips.length - 1].start_date) : "";
    const foot = `<div class="pp-act"><div class="pp-say"><b>${esc(t.say.head)}</b><span>${esc(t.say.sub)}</span></div>${t.next ? `<button type="button" class="pp-go" data-go="${esc(t.next.key)}">${esc(t.say.act)}</button>` : ""}</div>`;
    const info = `<div class="pp-pg pp-pg-info"><div class="pp-pghead"><span>Passport · Rivera Trips</span><span>QT ${no}</span></div>
      <div class="pp-idrow"><div class="pp-photo"><span>${esc((first[0] || "") + (last[0] || ""))}</span></div><div class="pp-fields">
        ${F("Surname", last.toUpperCase())}${F("Given names", first.toUpperCase())}${F("Known as", (me.aliases || [])[0])}${F("Member since", stampDate(since))}
        ${F("Trips", trips.length)}${F("Days away", days)}${F("Allergies", fp.allergies)}${F("Drinks", (fp.drinks || []).join(", "))}
      </div></div>
      <div class="pp-visas">${t.vis.map(seal).join("")}</div>${foot}<span class="pp-pno">1</span></div>`;
    const meter = ([label, key]) => {
      const v = key in tp ? tp[key] : fp[key], i = ((sc[key] || {}).order || []).indexOf(v);
      return i < 0 ? "" : `<div class="pp-m"><span class="pp-ml">${label}</span><span class="pp-mt">${[0, 1, 2, 3, 4].map((k) => `<i${k <= i ? ' class="on"' : ""}></i>`).join("")}</span><span class="pp-mv">${esc((lab[key] || {})[v] || v)}</span></div>`;
    };
    const must = (g) => Object.entries(g || {}).filter(([, v]) => v === "must").map(([k]) => k);
    const keener = [...new Set((A.outliers || []).filter((o) => o.side === "keener").map((o) => o.tag))];
    const cr = me.card_read || {};
    const you = `<div class="pp-pg pp-pg-you"><div class="pp-pghead"><span>Traveller profile</span><span>from your two forms</span></div>
      <div class="pp-trait"><span class="pp-l">Reads as</span><h2>${esc(cr.trait || first)}</h2><p>${esc(cr.line || me.summary || "")}</p></div>
      <div class="pp-meters">${METERS.map(meter).join("")}</div>
      <div class="pp-musts">${must(tp.interests).length ? F("Must do", must(tp.interests).join(", ")) : ""}${must(fp.cuisines).length ? F("Loves", must(fp.cuisines).join(", ")) : ""}${keener.length ? F("Keener than the crew on", keener.join(", ")) : ""}</div>
      <span class="pp-pno">2</span></div>`;
    const entries = trips.map((x, i) => `<div class="pp-pg pp-pg-trip"><div class="pp-pghead"><span>Entry ${String(i + 1).padStart(2, "0")}</span><span>${esc(x.L.code)}</span></div>
      <div class="pp-tstamp">${stamp(x.L, x, `pps${i}`)}</div>
      <div class="pp-tinfo"><h2>${esc(x.L.place)}</h2><div class="pp-fields">${F("Dates", range(x.start_date, x.end_date))}${F("Nights", nights(x))}${F("Travelling", x.crew ? x.crew + " people" : "")}${x.destination ? F("Staying", x.destination) : ""}</div></div>
      <span class="pp-pno">${i + 3}</span></div>`);
    const cover = `<div class="pp-pg pp-pg-cover"><div class="pp-cvhead">${emblem("#d6b25e")}<h1>Passport</h1><p>Rivera Trips</p></div>
      <div class="pp-cvname"><span>Issued to</span><b>${esc((t.full || first).toUpperCase())}</b><span>QT ${no} · ${trips.length} entries</span></div></div>`;
    const inside = `<div class="pp-pg pp-pg-inside">${emblem("rgba(214,178,94,.55)")}<span>Rivera Trips</span></div>`;
    const back = `<div class="pp-pg pp-pg-cover pp-pg-back"><div class="pp-cvhead">${emblem("#d6b25e")}<p>${trips.length} entries · ${days} days away</p></div><div class="pp-cvname"><span>Last entry</span><b>${esc(until || "—")}</b></div></div>`;
    // two to a spread: null is no paper (the shut book's other side), "" a blank page
    const body = [info, you, ...entries], P2 = [null, cover, inside, ...body];
    if (P2.length % 2 === 0) P2.push("");
    P2.push(inside, back, null);
    return { P2, P1: [cover, ...body, back] };
  }

  const two = () => matchMedia("(min-width: 701px)").matches;
  const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  const CORNER = (d) => `<button type="button" class="pp-corner pp-corner-${d > 0 ? "r" : "l"}" data-d="${d}" aria-label="${d > 0 ? "Next page" : "Previous page"}"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="${d > 0 ? "M4.5 2.5 8 6l-3.5 3.5" : "M7.5 2.5 4 6l3.5 3.5"}"/></svg></button>`;
  // 2D affine matrices {a,b,c,d,e,f} for the peel
  const ID = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const mul = (A, B) => ({ a: A.a * B.a + A.c * B.b, b: A.b * B.a + A.d * B.b, c: A.a * B.c + A.c * B.d, d: A.b * B.c + A.d * B.d, e: A.a * B.e + A.c * B.f + A.e, f: A.b * B.e + A.d * B.f + A.f });
  const app = (A, p) => ({ x: A.a * p.x + A.c * p.y + A.e, y: A.b * p.x + A.d * p.y + A.f });
  const half = (poly, n, c, lo, hi) => { // the part of poly with lo <= n.p - c <= hi
    const cut = (pts, f) => pts.flatMap((p, i) => { const q = pts[(i + 1) % pts.length], fp = f(p), fq = f(q), o = fp >= 0 ? [p] : []; if (fp >= 0 !== fq >= 0) { const t = fp / (fp - fq); o.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }); } return o; });
    const s = (p) => n.x * p.x + n.y * p.y - c;
    if (lo > -Infinity) poly = cut(poly, (p) => s(p) - lo);
    if (hi < Infinity && poly.length) poly = cut(poly, (p) => hi - s(p));
    return poly;
  };

  function book(sec, P2, P1) {
    let at = 0, busy = false, N = two() ? 2 : 1;
    sec.innerHTML = `<div class="pp-book"></div>`;
    const bk = sec.firstElementChild;
    const list = () => (N === 2 ? P2 : P1);
    const leafHtml = (p, side, prev, next) => p === null ? `<div class="pp-leaf pp-${side} pp-none"></div>`
      : `<div class="pp-leaf pp-${side}${p ? "" : " pp-blank"}">${p}${prev ? CORNER(-1) : ""}${next ? CORNER(1) : ""}</div>`;
    const face = (p, side, fb) => `<div class="pp-leaf pp-face pp-face-${fb} pp-${side}${p ? "" : " pp-blank"}">${p || ""}</div>`;

    const size = () => {
      const m = document.createElement("div");
      m.className = "pp-measure";
      m.style.width = (bk.clientWidth - 12) / N + "px";
      m.innerHTML = list().filter(Boolean).map((p) => `<div class="pp-leaf">${p}</div>`).join("");
      bk.appendChild(m);
      bk.style.setProperty("--pg-h", Math.ceil(Math.max(...[...m.children].map((c) => c.offsetHeight))) + "px");
      m.remove();
    };
    const draw = () => {
      const Ls = list();
      bk.classList.toggle("is-one", N === 1);
      bk.classList.toggle("is-closed", N === 2 && Ls[at] === null);
      bk.classList.toggle("is-closed-back", N === 2 && Ls[at + 1] === null);
      bk.innerHTML = N === 2
        ? leafHtml(Ls[at], "left", at > 0 && Ls[at] !== null, false) + leafHtml(at + 1 < Ls.length ? Ls[at + 1] : "", "right", false, at + 2 < Ls.length)
        : leafHtml(Ls[at], "one", at > 0, at + 1 < Ls.length);
    };
    const pos = (el) => `left:${el.offsetLeft}px;top:${el.offsetTop}px;width:${el.offsetWidth}px;height:${el.offsetHeight}px`;
    const mk = (cls, css, html) => { const e = document.createElement("div"); e.className = cls; e.style.cssText = css; e.innerHTML = html; bk.appendChild(e); return e; };
    // the two sides of the leaf that would turn, to tell a board cover from a paper page
    const pageAt = (d) => { const Ls = list(); return N === 2 ? (Ls[at + (d > 0 ? 1 : 0)] || "") + (Ls[at + d * N + (d > 0 ? 0 : 1)] || "") : (d > 0 ? Ls[at] : Ls[at - 1]) || ""; };
    const stiffAt = (d) => /pp-pg-(cover|inside)/.test(pageAt(d));

    // a cover swings on its own layer: set(p) holds it p of the way over, end(commit) plays it out or lays it back
    function swing(d) {
      const Ls = list(), from = at, to = at + d * N;
      if (busy || to < 0 || to >= Ls.length) return null;
      busy = true;
      const leaves = bk.querySelectorAll(".pp-leaf");
      let ov, under = null, angle, after = null;
      if (N === 2) {
        const mover = leaves[d > 0 ? 1 : 0], stay = leaves[d > 0 ? 0 : 1];
        const front = Ls[from + (d > 0 ? 1 : 0)], sv = Ls[from + (d > 0 ? 0 : 1)], stayP = sv === undefined ? "" : sv, mp = pos(mover), sp = pos(stay);
        at = to; draw();
        const back = Ls[to + (d > 0 ? 0 : 1)] ?? "";
        if (stayP !== null) under = mk("pp-under", sp, leafHtml(stayP, d > 0 ? "left" : "right"));
        else bk.querySelectorAll(".pp-leaf")[d > 0 ? 0 : 1].style.visibility = "hidden"; // no paper there: the cover's back lands on it
        ov = mk("pp-turn", mp, face(front, d > 0 ? "right" : "left", "f") + face(back, d > 0 ? "left" : "right", "b"));
        ov.style.transformOrigin = d > 0 ? "left center" : "right center";
        angle = (p) => (d > 0 ? -180 : 180) * p;
      } else {
        const cp = pos(leaves[0]);
        bk.classList.add("is-clip");
        if (d > 0) { const old = Ls[from]; at = to; draw(); ov = mk("pp-turn", cp, face(old, "one", "f") + face("", "one", "b")); angle = (p) => -180 * p; }
        else { ov = mk("pp-turn", cp, face(Ls[to], "one", "f") + face("", "one", "b")); angle = (p) => -180 * (1 - p); after = to; }
        ov.style.transformOrigin = "left center";
      }
      let cur = 0;
      const set = (p) => { cur = p; ov.style.transform = `rotateY(${angle(p)}deg)`; ov.style.setProperty("--sh", (4 * p * (1 - p)).toFixed(3)); };
      set(0);
      const end = (commit, ms = 800) => new Promise((done) => {
        const a = cur, b = commit ? 1 : 0, t0 = performance.now(), dur = Math.max(140, ms * Math.abs(b - a));
        const step = (now) => {
          const x = Math.min(1, (now - t0) / dur);
          set(a + (b - a) * ease(x));
          if (x < 1) return requestAnimationFrame(step);
          ov.remove(); if (under) under.remove(); bk.classList.remove("is-clip");
          if (!commit) { at = from; draw(); } else if (after !== null) { at = after; draw(); } else bk.querySelectorAll(".pp-leaf").forEach((l) => (l.style.visibility = ""));
          busy = false; done(commit);
        };
        requestAnimationFrame(step);
      });
      return { set, end, get: () => cur };
    }

    // a paper page peels. Worked in the page's own frame (spine at x=0, outer edge at x=W): the edge point G at the
    // grab height is pulled to P; the paper past the fold line (perpendicular bisector of GP) folds back over it.
    function peel(d, gy0) {
      const Ls = list(), from = at, to = at + d * N;
      if (busy || to < 0 || to >= Ls.length) return null;
      busy = true;
      const leaves = bk.querySelectorAll(".pp-leaf"), cl = bk.className;
      let under = null, front, back, slot, side, bside, rev = false, mir = false;
      if (N === 2) {
        const mover = leaves[d > 0 ? 1 : 0], stay = leaves[d > 0 ? 0 : 1];
        front = Ls[from + (d > 0 ? 1 : 0)]; back = Ls[to + (d > 0 ? 0 : 1)] ?? "";
        const sv = Ls[from + (d > 0 ? 0 : 1)], stayP = sv === undefined ? "" : sv, sp = pos(stay);
        slot = { x: mover.offsetLeft, y: mover.offsetTop, w: mover.offsetWidth, h: mover.offsetHeight };
        at = to; draw(); bk.className = cl; // the book keeps its look until the page lands
        if (stayP !== null) under = mk("pp-under", sp, leafHtml(stayP, d > 0 ? "left" : "right"));
        else bk.querySelectorAll(".pp-leaf")[d > 0 ? 0 : 1].style.visibility = "hidden";
        side = d > 0 ? "right" : "left"; bside = d > 0 ? "left" : "right"; mir = d < 0;
      } else {
        const l = leaves[0]; slot = { x: l.offsetLeft, y: l.offsetTop, w: l.offsetWidth, h: l.offsetHeight };
        if (d > 0) { front = Ls[from]; at = to; draw(); } else { front = Ls[to]; rev = true; }
        back = ""; side = bside = "one"; bk.classList.add("is-clip");
      }
      const W = slot.w, H = slot.h, MX = { a: -1, b: 0, c: 0, d: 1, e: W, f: 0 }, MIR = mir ? MX : ID;
      const ov = mk("pp-peel", `left:${slot.x}px;top:${slot.y}px;width:${W}px;height:${H}px`, `<div class="pp-pc pp-cast"><i class="pp-shd"></i></div>`);
      const flap = document.createElement("div"); flap.className = "pp-flap";
      const piece = (html, sd, host) => { const e = document.createElement("div"); e.className = "pp-pc"; e.innerHTML = `<div class="pp-leaf pp-face pp-${sd}${html ? "" : " pp-blank"}">${html || ""}</div><i class="pp-shd"></i>`; host.appendChild(e); return e; };
      // the cast shadow on the page underneath, the flat front, then (in the flap) the folded-back part
      const P_ = [{ el: ov.firstElementChild, cast: 1 }, { el: piece(front, side, ov) }];
      ov.appendChild(flap);
      P_.push({ el: piece(back, bside, flap), b: 1 });
      P_.forEach((p) => { p.sh = p.el.lastElementChild; p.el.style.width = W + "px"; p.el.style.height = H + "px"; });
      const rect = [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }], SP = [{ x: 0, y: 0 }, { x: 0, y: H }];
      let G = { x: W, y: gy0 == null ? H : Math.max(0, Math.min(H, gy0)) }, P = rev ? { x: -W, y: G.y } : { ...G };

      // paper does not stretch: P stays within reach of both spine corners
      const clampP = (q) => { for (let k = 0; k < 3; k++) for (const S of SP) { const r0 = Math.hypot(G.x - S.x, G.y - S.y), dx = q.x - S.x, dy = q.y - S.y, dd = Math.hypot(dx, dy); if (dd > r0) q = { x: S.x + dx * r0 / dd, y: S.y + dy * r0 / dd }; } return q; };
      const prog = () => (G.x - P.x) / (2 * W);
      const render = () => {
        const dx = G.x - P.x, dy = G.y - P.y, dist = Math.hypot(dx, dy), lf = Math.sin(Math.PI * Math.min(1, Math.max(0, prog())));
        const n = dist < 0.5 ? { x: 1, y: 0 } : { x: dx / dist, y: dy / dist };
        const c = dist < 0.5 ? W + 1 : n.x * G.x + n.y * G.y - dist / 2;
        const ctr = { x: W / 2, y: H / 2 }, sc = n.x * ctr.x + n.y * ctr.y - c;
        // fold the back piece over the crease: reflect across the line n.p = c
        const R = { a: 1 - 2 * n.x * n.x, b: -2 * n.x * n.y, c: -2 * n.x * n.y, d: 1 - 2 * n.y * n.y, e: 2 * n.x * c, f: 2 * n.y * c };
        for (const p of P_) {
          let lo, hi, sh;
          if (p.cast) { lo = 0; hi = Infinity; sh = [0, 26 + 60 * lf, `rgba(0,0,0,${(0.3 * lf).toFixed(3)}), transparent`]; }
          else if (p.b) { lo = 0; hi = Infinity; sh = [0, 90, `rgba(0,0,0,${(0.12 * lf).toFixed(3)}), rgba(255,255,255,${(0.24 * lf).toFixed(3)}) 25%, transparent`]; }
          else { lo = -Infinity; hi = 0; sh = [-28, 0, `transparent, rgba(0,0,0,${(0.14 * lf).toFixed(3)})`]; }
          const poly = half(rect, n, c, lo, hi);
          if (poly.length < 3) { p.el.style.visibility = "hidden"; continue; }
          p.el.style.visibility = "";
          const loc = p.b ? mul(MIR, MX) : MIR; // flat page -> this element's own coordinates
          if (!p.cast) p.el.style.transform = `matrix(${Object.values(mul(mul(MIR, p.b ? R : ID), mul(p.b ? MX : ID, MIR))).map((v) => +v.toFixed(4)).join(",")})`;
          p.el.style.clipPath = `polygon(${poly.map((v) => app(loc, v)).map((v) => `${v.x.toFixed(1)}px ${v.y.toFixed(1)}px`).join(",")})`;
          const [s0, s1, stops] = sh, m = app(loc, { x: ctr.x + n.x * ((s0 + s1) / 2 - sc), y: ctr.y + n.y * ((s0 + s1) / 2 - sc) }), flip = (mir ? 1 : 0) + (p.b ? 1 : 0), ang = Math.atan2(n.y, flip % 2 ? -n.x : n.x), w = Math.max(1, s1 - s0);
          p.sh.style.cssText = `left:${(m.x - w / 2).toFixed(1)}px;top:${(m.y - 1.5 * H).toFixed(1)}px;width:${w.toFixed(1)}px;height:${3 * H}px;transform:rotate(${ang.toFixed(4)}rad);background:linear-gradient(to right, ${stops})`;
        }
        flap.style.setProperty("--fsh", (0.28 * lf).toFixed(3));
      };
      const set = (q) => { P = clampP(q); render(); };
      set(P);
      // auto: a tap or corner turn, the corner lifting 16% of the page height mid-turn
      const end = (commit, ms = 800, auto) => new Promise((done) => {
        const a = { ...P }, goal = commit !== rev ? { x: -W, y: G.y } : { x: W, y: G.y }, t0 = performance.now();
        const dur = Math.max(160, ms * Math.abs(goal.x - a.x) / (2 * W)), lift = auto ? H * 0.16 : 0;
        const step = (now) => {
          const x = Math.min(1, (now - t0) / dur), k = x >= 1 ? 1 : ease(x);
          set({ x: a.x + (goal.x - a.x) * k, y: a.y + (goal.y - a.y) * k - lift * Math.sin(Math.PI * k) });
          if (x < 1) return requestAnimationFrame(step);
          ov.remove(); if (under) under.remove();
          at = commit ? to : from; draw(); bk.classList.remove("is-clip");
          busy = false; done(commit);
        };
        requestAnimationFrame(step);
      });
      return { peel: 1, mir, set, end, P: () => ({ ...P }), get: () => (rev ? 1 - prog() : prog()) };
    }
    const begin = (d, gy) => (stiffAt(d) ? swing(d) : peel(d, gy));
    const turn = (d) => { const c = begin(d); return c ? c.end(true, 800, true) : Promise.resolve(false); };

    // a tap on a page or a corner turns it
    bk.addEventListener("click", (e) => {
      if (bk.dataset.dragged) { delete bk.dataset.dragged; return; }
      const c = e.target.closest(".pp-corner");
      if (c) return turn(+c.dataset.d);
      if (e.target.closest("button, a")) return;
      const l = e.target.closest(".pp-leaf");
      if (l && !l.classList.contains("pp-none") && !l.classList.contains("pp-blank")) turn(l.classList.contains("pp-left") ? -1 : 1);
    });

    // grab anywhere on a page; the page's outer edge at that height follows the pointer. On one page, the left 45% turns back.
    let g = null;
    const hit = (e) => { // which page is under the pointer, measured off the book so a page mid-peel does not move it
      if (e.target.closest("a, button:not(.pp-corner)")) return null;
      const r = bk.getBoundingClientRect(), x = e.clientX - r.left - 6, y = e.clientY - r.top - 6, w = (r.width - 12) / N, h = r.height - 12;
      if (x < 0 || y < 0 || x > w * N || y > h) return null;
      const s = N === 2 && x >= w ? 1 : 0, lx = x - s * w, cn = e.target.closest(".pp-corner");
      const d = cn ? +cn.dataset.d : N === 2 ? (s ? 1 : -1) : lx < w * 0.45 ? -1 : 1, Ls = list(), to = at + d * N;
      if (to < 0 || to >= Ls.length || Ls[at + s] === null) return null;
      return { d, y: cn ? h : y };
    };
    bk.addEventListener("pointerdown", (e) => {
      if (e.button || g || busy) return;
      const h = hit(e);
      if (!h) return;
      e.preventDefault();
      g = { d: h.d, x: e.clientX, y: e.clientY, gy: h.y, ctl: null, P0: null, moved: 0, s: [] };
      bk.setPointerCapture(e.pointerId);
    });
    bk.addEventListener("pointermove", (e) => {
      if (!g) return;
      const mx = e.clientX - g.x, my = e.clientY - g.y;
      if (!g.moved && Math.hypot(mx, my) > 5) {
        g.moved = 1;
        g.ctl = begin(g.d, g.gy);
        if (g.ctl && g.ctl.peel) g.P0 = g.ctl.P();
      }
      const c = g.ctl;
      if (!c) return;
      if (c.peel) c.set({ x: g.P0.x + (c.mir ? -mx : mx), y: g.P0.y + my });
      else c.set(Math.max(0, Math.min(1, (mx * -g.d) / (bk.querySelector(".pp-leaf").offsetWidth * N))));
      g.s.push([performance.now(), c.get()]); if (g.s.length > 6) g.s.shift();
    });
    const up = () => {
      if (!g) return;
      const { ctl: c, d, moved, s } = g; g = null;
      bk.dataset.dragged = "1"; setTimeout(() => delete bk.dataset.dragged, 0); // the held page takes the click, so it is swallowed
      if (!moved) return turn(d);
      if (!c) return;
      if (!c.peel) return c.end(c.get() > 0.33, 600);
      const v = s.length > 1 ? (s[s.length - 1][1] - s[0][1]) / Math.max(1, s[s.length - 1][0] - s[0][0]) : 0; // progress per ms
      c.end(c.get() + v * 180 > 0.3, 700);
    };
    bk.addEventListener("pointerup", up);
    bk.addEventListener("pointercancel", up);

    size(); draw();
    const mq = matchMedia("(min-width: 701px)"), onMq = () => { N = two() ? 2 : 1; at = 0; size(); draw(); };
    mq.addEventListener("change", onMq);
    let w = bk.clientWidth;
    const ro = new ResizeObserver(() => { if (bk.clientWidth !== w) { w = bk.clientWidth; size(); } });
    ro.observe(bk);
    document.fonts.ready.then(() => bk.isConnected && size());
    return () => { mq.removeEventListener("change", onMq); ro.disconnect(); };
  }

  window.QTPassport = function (sec, A, t) {
    const { P2, P1 } = pages(A, t);
    const stop = book(sec, P2, P1);
    const go = (e) => { const b = e.target.closest(".pp-go"); if (!b) return; const r = document.querySelector(`.lrung-go[data-go="${b.dataset.go}"]`); if (r) r.click(); };
    sec.addEventListener("click", go);
    return () => { stop(); sec.removeEventListener("click", go); };
  };
})();
