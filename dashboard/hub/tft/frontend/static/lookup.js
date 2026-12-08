(function () {
  var TIER = { S: 0, A: 1, B: 2, C: 3, X: 4 };
  var tierKey = function (r) { return r.tier in TIER ? TIER[r.tier] : 9; };
  var name = function (k, gd) { if (k == null) return ""; var c = ((gd || {}).champs || {})[k]; return (c && c.n) || String(k).replace(/^DA_(18_)?|18(_.*)?$/g, "").replace(/_/g, " "); };
  var has = function (a, k) { return (a || []).indexOf(k) >= 0; };

  function score(r, held, gd) {
    var s = 0, why = [], items = (gd || {}).items || {};
    (held.units || []).forEach(function (k) {
      if (has(r.board, k)) { var c = has(r.core, k); s += c ? 3 : 1; why.push(name(k, gd) + (c ? ": core" : ": on board")); }
      else if (has(r.early, k) || has(r.mid, k)) { s += 1; why.push(name(k, gd) + ": early item holder"); }
    });
    var need = {}, have = {}, ci = 0;
    (r.final || []).filter(function (u) { return has(r.core, u.k); }).forEach(function (u) {
      (u.i || []).forEach(function (x) { ((items[x] || {}).r || []).forEach(function (c) { need[c] = (need[c] || 0) + 1; }); });
    });
    (held.comps || []).forEach(function (c) { have[c] = (have[c] || 0) + 1; });
    Object.keys(have).forEach(function (c) { ci += Math.min(have[c], need[c] || 0); });
    s += ci;
    if (ci) why.push(ci + " component" + (ci > 1 ? "s" : "") + " fit the carry items");
    return { s: s, why: why };
  }

  // sort keys: null means missing, which sorts last in either direction
  var KEY = {
    tier: function (r) { return r.tier in TIER ? TIER[r.tier] : null; },
    top4: function (r) { return r.top4 == null ? null : -r.top4; },
    avg: function (r) { return r.avg == null ? null : r.avg; },
    you: function (r) { return r.my && r.my.avg != null ? r.my.avg : null; },
  };

  function rank(rows, held, gd, sort, dir) {
    var d = dir < 0 ? -1 : 1;
    if (!(held.units || []).length && !(held.comps || []).length) {
      var f = KEY[sort] || KEY.tier;
      return rows.slice().sort(function (a, b) {
        var x = f(a), y = f(b);
        if ((x == null) !== (y == null)) return x == null ? 1 : -1;
        return (x < y ? -1 : x > y ? 1 : 0) * d || (b.top4 || 0) - (a.top4 || 0);
      }).map(function (r) { return { r: r, sc: null }; });
    }
    return rows.map(function (r) { return { r: r, sc: score(r, held, gd) }; })
      .filter(function (x) { return x.sc.s > 0; })
      .sort(function (a, b) {
        return b.sc.s - a.sc.s || (b.r.top4 || 0) - (a.r.top4 || 0) || tierKey(a.r) - tierKey(b.r) || String(a.r.title).localeCompare(String(b.r.title));
      });
  }

  var api = { score: score, rank: rank, name: name };
  if (typeof window !== "undefined") window.TftLookup = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
