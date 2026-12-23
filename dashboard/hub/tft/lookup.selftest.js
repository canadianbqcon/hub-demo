const assert = require("node:assert");
const L = require("./frontend/static/lookup.js");
const gd = {
  champs: { K: { n: "Karma" }, A: { n: "Ahri" }, Z: { n: "Zyra" }, X: { n: "Xin" } },
  items: { BFD: { r: ["BF", "BF"] }, GA: { r: ["BF", "VEST"] }, RB: { r: ["BOW", "BOW"] } },
  components: {},
};
const row = (o) => Object.assign({ tier: null, top4: null, avg: null, my: null, early: [], core: [], board: [], final: [], carryItems: [] }, o);
const rows = [
  row({ id: "b", title: "Beta", tier: "B", top4: 0.5 }),
  row({ id: "a", title: "Alpha", tier: "S", top4: 0.4 }),
  row({ id: "n", title: "None", top4: 0.9 }),
  row({ id: "az", title: "Ahri Zyra", tier: "A", early: ["K"], board: ["A", "Z"], core: ["A"], final: [{ k: "A", i: ["GA"] }] }),
];
const ids = (x) => x.map((e) => e.r.id).join();
const empty = { units: [], comps: [] };

assert.strictEqual(L.rank(rows, empty, gd, "tier", 1).length, 4);
assert.strictEqual(ids(L.rank(rows, empty, gd, "tier", 1)), "a,az,b,n");
assert.strictEqual(ids(L.rank(rows, empty, gd, "top4", 1)), "n,b,a,az");
assert.strictEqual(ids(L.rank(rows, empty, gd, "tier", -1)), "b,az,a,n"); // no tier stays last reversed
assert.strictEqual(ids(L.rank(rows, empty, gd, "top4", -1)), "a,b,n,az"); // no top4 stays last reversed
const y = [row({ id: "p", title: "P", my: { avg: 3 } }), row({ id: "q", title: "Q" }), row({ id: "r", title: "R", my: { avg: 2 } })];
assert.strictEqual(ids(L.rank(y, empty, gd, "you", 1)), "r,p,q");
assert.strictEqual(ids(L.rank(y, empty, gd, "you", -1)), "p,r,q");

const karma = L.rank(rows, { units: ["K"], comps: [] }, gd, "tier", 1);
assert.strictEqual(ids(karma), "az");
assert.deepStrictEqual(karma[0].sc.why, ["Karma: early item holder"]);

const c1 = row({ id: "c1", title: "C1", board: ["A", "Z"], core: ["A", "Z"] });
const c2 = row({ id: "c2", title: "C2", board: ["K", "X", "A", "Z"], core: [] });
assert.strictEqual(L.score(c1, { units: ["A", "Z"], comps: [] }, gd).s, 6);
assert.strictEqual(L.score(c2, { units: ["K", "X", "A", "Z"], comps: [] }, gd).s, 4);
assert.strictEqual(L.score(c1, { units: ["A", "Z"], comps: [] }, gd).s > L.score(c2, { units: ["K", "X", "A", "Z"], comps: [] }, gd).s, true);
assert.strictEqual(ids(L.rank([c2, c1], { units: ["A", "Z"], comps: [] }, gd, "tier", 1)).split(",")[0], "c1");

const one = row({ id: "one", title: "One", final: [{ k: "A", i: ["GA"] }], core: ["A"], board: ["A"] });
const two2 = row({ id: "two", title: "Two", final: [{ k: "A", i: ["BFD"] }], core: ["A"], board: ["A"] });
assert.strictEqual(L.score(one, { units: [], comps: ["BF"] }, gd).s, 1);
assert.strictEqual(L.score(one, { units: [], comps: ["BF", "BF"] }, gd).s, 1);
assert.strictEqual(L.score(two2, { units: [], comps: ["BF"] }, gd).s, 1);
assert.strictEqual(L.score(two2, { units: [], comps: ["BF", "BF"] }, gd).s, 2);
assert.strictEqual(L.score(two2, { units: [], comps: ["BF", "BF", "BF"] }, gd).s, 2);

// ties on the sort key break on top4 (highest first) in both directions; missing numbers stay last
const tie = [row({ id: "t1", title: "T1", tier: "A", top4: 0.3, avg: 4.1 }), row({ id: "t2", title: "T2", tier: "A", top4: 0.6, avg: 3.2 }),
  row({ id: "t3", title: "T3", tier: "B", top4: 0.5 })];
assert.strictEqual(ids(L.rank(tie, empty, gd, "tier", 1)), "t2,t1,t3");
assert.strictEqual(ids(L.rank(tie, empty, gd, "tier", -1)), "t3,t2,t1");
assert.strictEqual(ids(L.rank(tie, empty, gd, "avg", 1)), "t2,t1,t3");
assert.strictEqual(ids(L.rank(tie, empty, gd, "avg", -1)), "t1,t2,t3");
assert.strictEqual(ids(L.rank(rows, empty, gd, "bogus", -1)).split(",").pop(), "n");
assert.strictEqual(L.name(null, gd), "");
assert.deepStrictEqual(["DA_19_Ahri", "DA_Seraphine19_Indie", "TFT19_Ukelele", "DA_KeepingTempo", "DA_KnowledgeDownloadII"].map((k) => L.name(k, gd)),
  ["Ahri", "Seraphine", "Ukelele", "Keeping Tempo", "Knowledge Download II"]);
console.log("ok");
