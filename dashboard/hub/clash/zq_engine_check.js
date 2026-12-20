// Self-check of zq-engine.js on live ZapQuake data: node zq_engine_check.js <zd.json>. Exit 0 = pass.
const fs = require("node:fs"), a = require("node:assert"), path = require("node:path");
const ZD = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const Z = require(path.join(__dirname, "frontend/static/zq-engine.js"));
a.strictEqual(Z.quake(1000, 29, 2), 386); // hA: EQ 29% x2 on 1000 HP = 290 + floor(290/3)
const mk = (on, mod) => ZD.sources.map((s) => ({ s, on: on.includes(s.n), lvl: Z.effLevel(s, s.his || s.b.length, mod) }));
const run = (names, mod) => {
  const src = mk(names, mod);
  const pl = Z.plans(src.filter((x) => x.on && x.s.type === "equipment").map((x) => x.s.n), src.filter((x) => x.on && x.s.type === "spell").map((x) => x.s.n));
  return ZD.targets.map((t) => { const i = Math.min(t.his || t.rows.length, t.rows.length) - 1, h = Z.targetHp(t, i, mod); return { t, hp: h.hp, combos: Z.combos(src, t, h.hp, pl) }; });
};
const r = run(["Lightning", "Earthquake"], 0), find = (rs, n) => rs.find((x) => x.t.n === n);
a.ok(find(r, "Archer Tower").combos.every((c) => c.dmg >= find(r, "Archer Tower").hp), "every plan kills");
a.ok(find(r, "Town Hall").combos.every((c) => !c.u.Lightning), "no Lightning on Town Hall");
a.ok(find(r, "Logger").combos.every((c) => !c.u.Earthquake), "no Earthquake on guardians");
a.strictEqual(find(run(["Lightning"], 4), "Barbarian King").hp, Math.round(find(run(["Lightning"], 0), "Barbarian King").hp * 1.25));
a.strictEqual(Z.effLevel(ZD.sources.find((s) => s.n === "Spiky Ball"), 27, 4), 21); // Esports cuts epic by 6
a.ok(Z.group(run(["Lightning", "Earthquake", "Spiky Ball", "Giant Arrow"], 0)).length > 0);
console.log("ok");
