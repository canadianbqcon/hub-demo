/* zapquake.jsx - Clash ZapQuake tab (build clash-hub-sources). Data: GET /clash/api/zapquake (zd); math: zq-engine.js (window.ZQ).
   zqMount is the approved Workbench card's render code (clash-zapquake-page/assets/render.js) unchanged, drawn into box. */

function zqMount(box, D) {
  const Z = window.ZQ;
  const n = (x) => Math.round(x).toLocaleString("en-US");
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const ic = (f, c) => `<img class="zq-ic ${c || ""}" src="/clash/static/icons/${f}" alt="">`;
  const S = { mod: 0, grouped: true, open: null, th: D.th,
    src: Object.fromEntries(D.sources.map((s) => [s.id, { lvl: s.his || s.b.length, on: s.type === "spell" }])),
    tgt: Object.fromEntries(D.targets.map((t) => [t.id, Math.min(t.his || t.rows.length, t.rows.length) - 1])) };
  const lvlTxt = (t, i) => i < t.top ? `${i + 1}` : `${t.top} +SC${i - t.top + 1}`;
  const unit = (s, d) => s.pct ? `${d}%` : n(d);
  const plansCache = new Map();
  const compute = () => {
    const src = D.sources.map((s) => ({ s, on: S.src[s.id].on, lvl: Z.effLevel(s, S.src[s.id].lvl, S.mod) }));
    const eqN = src.filter((x) => x.on && x.s.type === "equipment").map((x) => x.s.n), spN = src.filter((x) => x.on && x.s.type === "spell").map((x) => x.s.n);
    const pk = `${eqN.join()}|${spN.join()}`;
    if (!plansCache.has(pk)) plansCache.set(pk, Z.plans(eqN, spN));
    const pl = plansCache.get(pk);
    return D.targets.map((t) => { const i = S.tgt[t.id], h = Z.targetHp(t, i, S.mod); return { t, i, h, combos: Z.combos(src, t, h.hp, pl) }; });
  };
  const halls = D.targets.find((t) => t.n === "Town Hall").rows.length;
  const thSet = (th) => {
    S.th = th;
    for (const t of D.targets) {
      if (t.n === "Town Hall") { S.tgt[t.id] = th - 1; continue; }
      if (t.rows[0][1] == null) { if (th >= 18) S.tgt[t.id] = t.rows.length - 1; continue; } // crafted defenses: open at Town Hall 18, no hall per level
      let best = -1; t.rows.forEach((r, i) => { if (r[1] != null && r[1] <= th) best = i; });
      if (best >= 0) S.tgt[t.id] = best;
    }
  };

  const slab = (b, c) => `<section class="gx-slab g-clash ${c || ""}">${b}</section>`;
  const hd = (a, b) => `<div class="gx-hd"><p class="k">${a}</p>${b ? `<p class="k">${b}</p>` : ""}</div>`;
  const step = (k, id, v, label) => `<span class="zq-mini"><button data-k="${k}" data-id="${id}" data-d="-1" aria-label="lower ${esc(label)}">−</button><b>${v}</b><button data-k="${k}" data-id="${id}" data-d="1" aria-label="raise ${esc(label)}">+</button></span>`;

  const srcCard = (s) => { const st = S.src[s.id], eff = Z.effLevel(s, st.lvl, S.mod), cut = eff !== st.lvl;
    const d = eff > 0 ? s.b[Math.min(eff, s.b.length) - 1] : 0;
    return `<div class="zq-src-c ${st.on ? "on" : ""}">
      <button class="zq-tog" data-tog="${s.id}" aria-pressed="${st.on}" title="${st.on ? "in use" : "not used"}">${ic(s.ic)}</button>
      <div class="zq-src-t"><b>${esc(s.n)}</b><small>${s.type === "spell" ? "spell, up to 15" : `${s.epic ? "epic" : "common"} equipment, once`}</small>
        <p class="zq-src-l">Lv ${step("sl", s.id, st.lvl, s.n)}${cut ? `<em class="zq-cut">plays as ${eff}</em>` : ""}</p>
        <p class="zq-src-d">${unit(s, d)}${s.pct ? " of HP" : " damage"}${s.n === "Earthquake" ? ` · ${s.t[Math.min(eff, s.t.length) - 1] || 0}% vs heroes` : ""}</p></div></div>`; };

  const M = () => Z.MODS[S.mod];
  const modMath = () => { const m = M(); const row = (k, v, on) => `<div class="zq-mm ${on ? "on" : ""}"><span>${k}</span><b>${v}</b></div>`;
    return `<div class="zq-mms">${row("Defending heroes HP", `+${m.hero}%`, m.hero)}${row("Guardians HP", `+${m.guard}%`, m.guard)}
      ${row("Common equipment", m.common ? `−${m.common} levels` : "full level", m.common)}${row("Epic equipment", m.epic ? `−${m.epic} levels` : "full level", m.epic)}
      ${row("Buildings HP", "unchanged", 0)}</div>`; };   // Hero HP = round(HP × (100 + hero%) / 100); each Earthquake after the first does 1/3, 1/5, 1/7 … of the first

  const pill = (p) => `<span class="zq-pill ${p.s.type === "spell" ? (p.s.n === "Lightning" ? "ls" : "eq") : "ep"}">${ic(p.s.ic, "sm")}${p.s.type === "spell" ? `<b>${p.c}×</b>` : ""}${esc(p.s.n)}</span>`;
  const planRow = (c) => c.parts.map(pill).join(`<i class="zq-plus">+</i>`);
  const tchip = (r) => { const t = r.t, his = t.his != null && r.i === Math.min(t.his, t.rows.length) - 1;
    return `<button class="zq-t ${S.open === t.id ? "open" : ""}" data-open="${t.id}">${ic(t.ic)}<span><b>${esc(t.n)}</b><small>Lv ${lvlTxt(t, r.i)}${t.his == null ? " (max)" : his ? "" : " (set)"} · ${r.h.pct ? `${n(r.h.base)} → ` : ""}${n(r.h.hp)} HP</small></span></button>`; };
  const detail = (r) => `<div class="zq-ways"><p class="k">Every way to destroy ${esc(r.t.n)} (${n(r.h.hp)} HP)</p>${r.combos.length ? r.combos.map((c) =>
    `<div class="zq-way">${planRow(c)}<small>${c.tot} use${c.tot > 1 ? "s" : ""} · ${n(c.dmg)} damage · ${n(c.over)} over</small></div>`).join("") : "<p>Nothing you have turned on can destroy it.</p>"}</div>`;
  const card = (g) => { const c = g.combo, many = g.items.length > 1;
    return `<article class="zq-g ${c ? "" : "none"}"><header>${c ? `<p class="zq-g-k">${many ? `These ${g.items.length} take` : "Takes"}</p><div class="zq-plan">${planRow(c)}</div><p class="zq-g-s">${c.tot} use${c.tot > 1 ? "s" : ""}${c.slots ? ` · ${c.slots} spell slot${c.slots > 1 ? "s" : ""}` : ""} each</p>`
      : `<p class="zq-g-k">Can't be destroyed with what is turned on</p>`}</header>
      <div class="zq-ts">${g.items.map(tchip).join("")}</div>${g.items.filter((r) => r.t.id === S.open).map(detail).join("")}</article>`; };

  const levels = () => `<details class="zq-lv"><summary>Target levels <small>from ${esc(D.village)}; change any</small></summary><div class="zq-lvg">${D.targets.map((t) => {
    const i = S.tgt[t.id]; return `<div class="zq-lvr">${ic(t.ic, "sm")}<span>${esc(t.n)}${t.his == null ? `<small>not in your data, max</small>` : ""}</span>${step("tl", t.id, lvlTxt(t, i), t.n)}</div>`; }).join("")}</div></details>`;

  const paint = () => {
    const res = compute();
    const groups = S.grouped ? Z.group(res) : Z.group(res).flatMap((g) => g.items.map((r) => ({ combo: r.combos[0], items: [r] })));
    box.innerHTML = slab(hd("Damage sources", "") + `<div class="zq-srcs">${D.sources.map(srcCard).join("")}</div>`
      + `<div class="zq-ctl"><label>Battle modifier<select data-k="mod">${Z.MODS.map((m, i) => `<option value="${i}" ${i === S.mod ? "selected" : ""}>${m.n}</option>`).join("")}</select></label>
        <label>Town Hall<select data-k="th">${Array.from({ length: halls }, (_, i) => `<option value="${i + 1}" ${i + 1 === S.th ? "selected" : ""}>${i + 1}${i + 1 === D.th ? " (yours)" : ""}</option>`).join("")}</select></label>
        <label class="zq-sw"><input type="checkbox" data-k="grouped" ${S.grouped ? "checked" : ""}>Group by best combo</label></div>`
      + modMath())
      + slab(`${hd(S.grouped ? `${groups.length} groups for ${res.length} targets` : `${res.length} targets`, "hardest first")}<div class="zq-gs">${groups.map(card).join("")}</div>`)
      + slab(`${levels()}<p class="zq-src" title="gamedata ${esc(D.version)} · levels: ${esc(D.village)} · Giant Arrow 18: gamedata 2,000 damage, Clashify 1,500; this page uses 2,000">game data ${esc(String(D.version).split("+")[0])} · <a href="${esc(D.rules_cite)}" target="_blank" rel="noopener">clashify.app</a></p>`);
  };

  paint();
  box.addEventListener("click", (ev) => {
    const b = ev.target.closest("button"); if (!b) return;
    if (b.dataset.tog) { const st = S.src[b.dataset.tog]; st.on = !st.on; }
    else if (b.dataset.open) { const id = +b.dataset.open; S.open = S.open === id ? null : id; }
    else if (b.dataset.k === "sl") { const s = D.sources.find((x) => x.id === +b.dataset.id), st = S.src[s.id]; st.lvl = Math.max(1, Math.min(s.b.length, st.lvl + +b.dataset.d)); }
    else if (b.dataset.k === "tl") { const t = D.targets.find((x) => x.id === +b.dataset.id); S.tgt[t.id] = Math.max(0, Math.min(t.rows.length - 1, S.tgt[t.id] + +b.dataset.d)); }
    else return;
    const open = box.querySelector("details.zq-lv")?.open; paint(); if (open) box.querySelector("details.zq-lv").open = true;
  });
  box.addEventListener("change", (ev) => { const k = ev.target.dataset.k;
    if (k === "mod") S.mod = +ev.target.value; else if (k === "th") thSet(+ev.target.value); else if (k === "grouped") S.grouped = ev.target.checked; else return;
    const open = box.querySelector("details.zq-lv")?.open; paint(); if (open) box.querySelector("details.zq-lv").open = true; });
}

function ZqBox({ zd }) {
  const ref = React.useRef(null);
  React.useEffect(() => zqMount(ref.current, zd), []); // ponytail: one mount per key; a new village or export remounts
  return <div className="zq" ref={ref}></div>;
}

function ZapQuakeApp() {
  const w = useWp("/clash/api/zapquake");
  const zd = w.d?.zd;
  // remount only when what it draws changed, so a re-read never resets what he has switched on
  const zdKey = React.useMemo(() => JSON.stringify(zd), [zd]);
  return (
    <WpPage crumb="clash zapquake" title="ZapQuake" sub="spell plans per target" w={w}>
      {zd && <ZqBox key={zdKey} zd={zd} />}
    </WpPage>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<ZapQuakeApp />);
