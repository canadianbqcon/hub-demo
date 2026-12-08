/* ZapQuake engine: a port of clashify.app/zapquake's calculator (zapquake-core, saved in
   Downloads/clash-hub-sources/clashify-zapquake/). Numbers come from window.ZD (Hub gamedata);
   the rules and the battle modifier table are Clashify's. Clashify names in comments. */
(function (root) {
  const MAX_SPELLS = 15; // vg
  // Oa: Normal, Legend III, II, I, Esports
  const MODS = [
    { n: "Normal", hero: 0, guard: 0, common: 0, epic: 0 },
    { n: "Legend III", hero: 10, guard: 5, common: 0, epic: 0 },
    { n: "Legend II", hero: 15, guard: 10, common: 0, epic: 0 },
    { n: "Legend I", hero: 20, guard: 20, common: 0, epic: 0 },
    { n: "Esports", hero: 25, guard: 20, common: 3, epic: 6 },
  ];
  const key = (u) => Object.entries(u).filter(([, c]) => c > 0).sort(([a], [b]) => a.localeCompare(b)).map(([a, c]) => `${a}:${c}`).join("|"); // Gr
  // lA: equipment level cut by the modifier, floored at 0 (0 = no damage)
  const effLevel = (s, lvl, mod) => s.type !== "equipment" ? lvl : Math.max(0, lvl - (s.epic ? MODS[mod].epic : MODS[mod].common));
  // xg + vA: damage vs this target, 0 when the source cannot hit it
  const dmgVs = (s, lvl, t) => {
    if (lvl <= 0) return 0;
    let d = (t.kind === "troop" ? s.t : s.b)[Math.min(lvl, s.b.length) - 1] || 0;
    if (s.n === "Lightning" && (t.n === "Town Hall" || t.n === "Clan Castle")) return 0;
    if (s.n === "Earthquake" && t.kind === "troop" && (t.group === "guardian" || t.n === "Minion Prince" || t.n === "Dragon Duke")) return 0;
    if (s.n === "Giant Arrow" && t.n === "Air Defense") d *= 2;
    return d;
  };
  // hA: each further Earthquake does 1/3, 1/5, 1/7 ... of the first
  const quake = (hp, pct, n) => { let r = 0; for (let i = 0; i < n; i++) r += Math.floor(hp * pct / 100 / (i === 0 ? 1 : i * 2 + 1)); return r; };
  // bA
  const total = (s, d, n, hp) => n <= 0 || d <= 0 ? 0 : !s.pct ? d * n : s.n === "Earthquake" ? quake(hp, d, n) : Math.floor(hp * d * n / 100);
  // SA (equipment subsets, each piece once) x xA (spell splits up to 15) -> CA sorted
  const plans = (eqNames, spNames) => {
    const subs = [{}];
    for (const n of eqNames) for (let i = 0, L = subs.length; i < L; i++) subs.push({ ...subs[i], [n]: 1 });
    const splits = [];
    const walk = (i, left, u, c) => {
      if (i >= spNames.length) { splits.push({ u: { ...u }, c }); return; }
      for (let k = 0; k <= left; k++) { if (k) u[spNames[i]] = k; else delete u[spNames[i]]; walk(i + 1, left - k, u, c + k); }
      delete u[spNames[i]];
    };
    walk(0, MAX_SPELLS, {}, 0);
    const out = [];
    for (const e of subs) { const eu = Object.keys(e).length; for (const s of splits) { const u = { ...e, ...s.u }; if (!Object.keys(u).length) continue; out.push({ u, slots: s.c, eq: eu, tot: eu + s.c }); } }
    return out.sort((a, b) => a.tot - b.tot || a.slots - b.slots || a.eq - b.eq || key(a.u).localeCompare(key(b.u)));
  };
  // jd: b is a strict sub-plan of a (b <= a everywhere, smaller somewhere)
  const covers = (a, b) => { let less = false;
    for (const [n, c] of Object.entries(b)) { if (c > (a[n] || 0)) return false; if (c < (a[n] || 0)) less = true; }
    for (const [n, c] of Object.entries(a)) if (!(b[n] || 0) && c > 0) less = true;
    return less; };
  const cat = (c) => c.eq ? (c.slots ? 1 : 0) : 2; // Ud: equipment-only, equipment+spells, spells-only
  const CAT = ["equipment-only", "equipment-and-spells", "spells-only"];

  // MA: up to 6 Pareto-minimal plans that destroy the target. src: [{s, lvl(effective), on}]
  function combos(src, t, hp, planList) {
    const live = src.filter((x) => x.on && dmgVs(x.s, x.lvl, t) > 0);
    if (hp <= 0 || !live.length) return [];
    const by = new Map(live.map((x) => { const d = dmgVs(x.s, x.lvl, t), m = [0];
      for (let n = 1; n <= (x.s.type === "spell" ? MAX_SPELLS : 1); n++) m[n] = total(x.s, d, n, hp);
      return [x.s.n, { x, d, m }]; }));
    const found = new Map(), mins = [];
    for (const p of planList) {
      if (mins.some((v) => covers(p.u, v))) continue;
      let slots = 0, eq = 0, dmg = 0; const w = {};
      for (const [n, c] of Object.entries(p.u)) { const b = by.get(n); if (!b || c <= 0) continue; w[n] = c; dmg += b.m[c] || 0; b.x.s.type === "spell" ? slots += c : eq += 1; }
      if (!Object.keys(w).length || dmg < hp) continue;
      const k = key(w);
      if (found.has(k) || mins.some((v) => covers(w, v))) continue;
      found.set(k, { u: w, k, slots, eq, tot: slots + eq, dmg, over: dmg - hp, cat: CAT[cat({ slots, eq })],
        parts: Object.keys(w).map((n) => ({ n, c: w[n], s: by.get(n).x.s, lvl: by.get(n).x.lvl, d: by.get(n).d })) });
      mins.push(w);
    }
    const all = [...found.values()];
    return all.filter((d) => !all.some((f) => f !== d && Object.entries(f.u).every(([n, c]) => c <= (d.u[n] || 0)) && Object.entries(d.u).some(([n, c]) => c > (f.u[n] || 0))))
      .sort((a, b) => cat(a) - cat(b) || a.slots - b.slots || a.over - b.over || a.k.localeCompare(b.k)).slice(0, 6);
  }
  // Ze: hero and guardian HP rise with the modifier; buildings do not
  const targetHp = (t, i, mod) => { const hp = t.rows[i][0], x = t.kind !== "troop" ? 0 : t.group === "guardian" ? MODS[mod].guard : MODS[mod].hero;
    return { base: hp, hp: Math.round(hp * (100 + x) / 100), pct: x }; };
  // Nt (hardest first) then St (merge targets whose tied-best plans share a plan)
  const cost = (c) => c ? `${c.cat}:${c.slots}:${c.eq}` : "none";
  const best = (cs) => !cs.length ? [] : cs[0].cat === "equipment-only" ? [cs[0]] : cs.filter((c) => cost(c) === cost(cs[0]));
  function group(results) {
    const sorted = [...results].sort((a, b) => { const l = a.combos[0], n = b.combos[0];
      if (!l && !n) return a.t.n.localeCompare(b.t.n); if (!l) return 1; if (!n) return -1;
      return n.tot - l.tot || n.slots - l.slots || n.eq - l.eq || l.k.localeCompare(n.k) || a.t.n.localeCompare(b.t.n); });
    const out = [];
    for (const r of sorted) {
      const E = best(r.combos), T = cost(E[0]), D = new Set(E.map((c) => c.k));
      const g = out.find((g) => g.cost === T && (T === "none" || E.some((c) => g.keys.has(c.k))));
      if (g) { g.items.push(r); const c = E.find((c) => g.keys.has(c.k)); if (c) { g.combo = c; g.keys = new Set([...g.keys].filter((k) => D.has(k))); } continue; }
      out.push({ cost: T, combo: E[0], keys: D, items: [r] });
    }
    return out;
  }
  root.ZQ = { MODS, effLevel, quake, plans, combos, targetHp, group };
  if (typeof module !== "undefined") module.exports = root.ZQ;
})(typeof window !== "undefined" ? window : globalThis);
