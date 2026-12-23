(() => {
  var TIER = { S: 0, A: 1, B: 2, C: 3, X: 4 };
  var tierKey = (r) => r.tier in TIER ? TIER[r.tier] : 9;
  var name = (k, gd) => { if (k == null) return ""; var c = gd?.champs?.[k]; return (c?.n) || String(k).replace(/^(DA|TFT\d*)_(\d\d_)?|\d\d(_.*)?$/g, "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2"); };
  var has = (a, k) => (a || []).indexOf(k) >= 0;

  function score(r, held, gd) {
    var s = 0, why = [], items = gd?.items || {};
    (held.units || []).forEach((k) => {
      if (has(r.board, k)) { const c = has(r.core, k); s += c ? 3 : 1; why.push(name(k, gd) + (c ? ": core" : ": on board")); }
      else if (has(r.early, k)) { s += 1; why.push(`${name(k, gd)}: early item holder`); }
    });
    var need = {}, have = {}, ci = 0;
    (r.final || []).filter((u) => has(r.core, u.k)).forEach((u) => {
      (u.i || []).forEach((x) => { (items[x]?.r || []).forEach((c) => { need[c] = (need[c] || 0) + 1; }); });
    });
    (held.comps || []).forEach((c) => { have[c] = (have[c] || 0) + 1; });
    Object.keys(have).forEach((c) => { ci += Math.min(have[c], need[c] || 0); });
    s += ci;
    if (ci) why.push(`${ci} component${ci > 1 ? "s" : ""} fit the carry items`);
    return { s: s, why: why };
  }

  // sort keys: null means missing, which sorts last in either direction
  var KEY = {
    tier: (r) => r.tier in TIER ? TIER[r.tier] : null,
    top4: (r) => r.top4 == null ? null : -r.top4,
    avg: (r) => r.avg == null ? null : r.avg,
    you: (r) => r.my && r.my.avg != null ? r.my.avg : null,
  };

  function rank(rows, held, gd, sort, dir) {
    var d = dir < 0 ? -1 : 1;
    if (!(held.units || []).length && !(held.comps || []).length) {
      const f = KEY[sort] || KEY.tier;
      return rows.slice().sort((a, b) => {
        var x = f(a), y = f(b);
        if ((x == null) !== (y == null)) return x == null ? 1 : -1;
        return (x < y ? -1 : x > y ? 1 : 0) * d || (b.top4 || 0) - (a.top4 || 0);
      }).map((r) => ({ r: r, sc: null }));
    }
    return rows.map((r) => ({ r: r, sc: score(r, held, gd) }))
      .filter((x) => x.sc.s > 0)
      .sort((a, b) => b.sc.s - a.sc.s || (b.r.top4 || 0) - (a.r.top4 || 0) || tierKey(a.r) - tierKey(b.r) || String(a.r.title).localeCompare(String(b.r.title)));
  }

  var api = { score: score, rank: rank, name: name };
  if (typeof window !== "undefined") window.TftLookup = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
