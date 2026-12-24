/* idleslayer.jsx - /idleslayer/ ascension tree. Picked on Workbench 2026-11-12 (idle-slayer-tree), option A:
   the game panel with the tree drawn at game resolution, buy-next beside history underneath.
   The canvas renderer is the pick's (assets/game.js), fed from /idleslayer/api/state instead of the preview's tree.js.
   Every action posts and re-renders from the state the server returns.
   Above the grade list: the buy order (picked 2026-12-23, idle-slayer-plan-lead, "Every buy on the bar"), a bar, two shelves
   and the same canvas lit for the plan, all from the state's `plan` block (engine.plan) through planView. */
(() => {
const { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } = React;

const n = (v) => Number(v).toLocaleString("en-US");
const wholeNumber = (s) => { const t = s.replace(/,/g, "").trim(); return /^\d+$/.test(t) ? parseInt(t, 10) : null; };  // "12.5" or "-5" is refused, never silently reshaped
const SPR = (f) => `/idleslayer/static/sprites/${encodeURIComponent(f)}`;

// How the game draws a few nodes that no table column records (read off ref/stitched.png, 2026-11-12):
// gold-ringed skills, the grey and faded locked nodes, and sprites already faded in the capture.
const GOLD = new Set(["Portals", "Permanent Quests", "Boost Blood", "Augmented Boost Kill", "Ancient Slayer", "Legendary Belt",
  "Sacred Book of Projectiles", "Blessing of Kratos", "Factory", "Minions", "Book of Efficiency III", "Critical Culling"]);
const GREY = new Set(["Gala's Bone"]);
const FADED = new Set(["Bag", "Ultra Ascension"]);
const BAKED = new Set(["Portal Dominum", "Bonus Rewards+", "The Chosen One", "Critical Practice", "Gala's Bone", "Protect", "Critical Study"]);

const C = {
  bg: [66, 29, 5],
  own: [[139, 0, 130], [218, 0, 174]], gold: [[178, 121, 0], [218, 0, 174]],
  fit: [[33, 111, 62], [52, 169, 83]],
  lock: [[66, 42, 29], [78, 53, 38]], red: [[73, 23, 6], [92, 25, 9]], faded: [[124, 79, 20], [78, 53, 38]], grey: [[68, 72, 86], [107, 110, 115]],
  lk: { live: [[255, 0, 190], [179, 0, 133]], red: [[99, 26, 9], [83, 25, 8]], lock: [[85, 59, 42], [73, 48, 31]] },
};
const PAT = [[1, 0, 0, 1], [1, 1, 0, 0], [1, 0, 0, 1]]; // 0 light, 1 dark: a chevron pointing parent -> child
const PAD = 18;
const GOAL = "ua:astral-slayer", GOAL_GATE = "astral_slayer";   // owning Astral Slayer is what opens its gate, so it is not in the Gates list
const GATE_NAMES = { ultra_ascended: "Ultra Ascended", astral_slayer: "Astral Slayer", orchard: "Orchard", first_boss: "First boss", second_boss: "Second boss" };
const gateName = (g) => GATE_NAMES[g] || g.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

// A press changes the copy on screen at once; the Hub's own state is read again once the save has landed.
// The buy order, the history and what an Ultra undo brings back are the Hub's to work out.
function freed(x, tree, gates) { // the status of a node that is not owned
  if (x.gate && !gates.includes(x.gate)) return "gated";
  if (!x.requires.length) return x.status === "gated" || x.status === "owned" ? "open" : x.status;
  const own = (i) => tree.some((y) => y.id === i && y.status === "owned");
  return (x.requires_all ? x.requires.every(own) : x.requires.some(own)) ? "open" : "locked";
}
function patch(d, changes, state) {
  const tree = d.tree.map((x) => (changes[x.id] ? { ...x, ...changes[x.id] } : x));
  const count = (st) => tree.filter((x) => x.status === st).length;
  return { ...d, tree, state: { ...d.state, ...state, owned_count: count("owned"), open_count: count("open") } };
}
const refree = (d, pick, state) => {
  const gates = state?.gates || d.state.gates;
  return patch(d, Object.fromEntries(d.tree.filter(pick).map((x) => [x.id, { status: freed(x, d.tree, gates) }])), state);
};
function moveDiv(d, ids, buy) {
  const D = d.divinities, from = buy ? D.ranked : D.owned;
  const moved = from.filter((r) => ids.includes(r.id)), rest = from.filter((r) => !ids.includes(r.id));
  const order = (a, b) => (a.id !== D.first) - (b.id !== D.first) || (a.tier == null) - (b.tier == null) || (a.tier || 0) - (b.tier || 0)
    || (a.tier_rank || 0) - (b.tier_rank || 0) || a.cost - b.cost || a.name.localeCompare(b.name);
  const ranked = buy ? rest : [...D.ranked, ...moved].sort(order);
  const owned = buy ? [...D.owned, ...moved.map((r) => ({ ...r, dp_cost: r.dp_cost ?? r.cost, bought_at: r.bought_at ?? "~" }))].sort((a, b) => a.bought_at.localeCompare(b.bought_at)) : rest;
  return { ...d, divinities: { ...D, ranked, owned } };
}
function change(d, path, body) {
  const s = d.state, id = body?.id;
  const uses = (x) => x.status !== "owned" && x.requires.includes(id);
  if (path === "buy" || path === "unbuy") {
    const buy = path === "buy", rest = s.gates.filter((g) => g !== GOAL_GATE), goal = id === GOAL;
    const next = patch(d, { [id]: buy ? { status: "owned", ticked: Date.now() } : { status: "open", ticked: null } });
    return refree(next, (x) => uses(x) || (goal && x.gate === GOAL_GATE && x.status !== "owned"), { gates: goal ? (buy ? [...rest, GOAL_GATE] : rest) : s.gates });
  }
  if (path === "ascend") return patch(d, {}, { ascension_no: s.ascension_no + 1 });
  if (path === "ultra") {
    const gates = s.gates.includes("ultra_ascended") ? s.gates : [...s.gates, "ultra_ascended"];
    const cleared = patch(d, Object.fromEntries(d.tree.filter((x) => x.status === "owned" && x.reset !== "astral").map((x) => [x.id, { status: "open" }])), { ua_no: s.ua_no + 1, gates });
    return refree(cleared, (x) => x.status !== "owned");
  }
  if (path === "ultra/undo") return patch(d, {}, { ua_no: s.ua_no - 1 });
  if (path === "gate") {
    const gates = body.on ? [...s.gates.filter((g) => g !== body.gate), body.gate] : s.gates.filter((g) => g !== body.gate);
    return refree(d, (x) => x.gate === body.gate && x.status !== "owned", { gates });
  }
  if (path === "node") {
    const { id: _, cost_override, ...set } = body;
    if (cost_override !== undefined) set.cost = cost_override ?? d.tree.find((x) => x.id === id).wiki_cost;
    const next = patch(d, { [id]: set });
    return "requires" in set || "requires_all" in set ? refree(next, (x) => x.id === id && x.status !== "owned") : next;
  }
  if (path === "div/reset") return moveDiv(d, d.divinities.owned.map((r) => r.id), false);
  return moveDiv(d, [id], path === "div/buy");
}
// put back only what that press changed, on whatever is on screen now
function revert(cur, was, now) {
  const fields = {};
  was.tree.forEach((x, i) => {
    const y = now.tree[i];
    if (x !== y) fields[x.id] = Object.fromEntries(Object.keys(y).filter((k) => y[k] !== x[k]).map((k) => [k, x[k]]));
  });
  const a = was.state, b = now.state, c = cur.state;
  const gates = c.gates.filter((g) => a.gates.includes(g) || !b.gates.includes(g)).concat(a.gates.filter((g) => !b.gates.includes(g) && !c.gates.includes(g)));
  let out = patch(cur, fields, { ascension_no: c.ascension_no - (b.ascension_no - a.ascension_no), ua_no: c.ua_no - (b.ua_no - a.ua_no), gates });
  if (was.divinities !== now.divinities) {
    const had = new Set(was.divinities.owned.map((r) => r.id)), has = new Set(now.divinities.owned.map((r) => r.id));
    out = moveDiv(out, [...has].filter((i) => !had.has(i)), false);
    out = moveDiv(out, [...had].filter((i) => !has.has(i)), true);
  }
  return out;
}
function label(d, path, body) {
  if (path === "gate") return `${body.on ? "Open" : "Close"} gate ${gateName(body.gate)}`;
  if (path === "ascend") return "Ascend";
  if (path === "ultra") return "Ultra Ascend";
  if (path === "ultra/undo") return "Undo Ultra Ascend";
  if (path === "div/reset") return "Reset Divinities";
  const list = path.startsWith("div/") ? [...d.divinities.ranked, ...d.divinities.owned] : d.tree;
  const name = list.find((x) => x.id === body.id)?.name || body.id;
  return `${{ buy: "Buy", unbuy: "Undo", node: "Edit", "div/buy": "Buy", "div/undo": "Undo" }[path]} ${name}`;
}

/* planView: start */
// What the bar, shelves and tree rings show: the Hub's order (d.plan) less what is ticked on screen, so a press moves them
// before the Hub answers. null when there is no plan. Plain JS on purpose: the test runs this block alone in node.
function planView(d) {
  const P = d.plan;
  if (!P || !P.rows || d.state.ua_no !== 1) return null;
  const by = Object.fromEntries(d.tree.map((x) => [x.id, x])), own = (id) => by[id]?.status === "owned";
  const rows = P.rows.filter((r) => by[r.id] && !own(r.id));
  const now = rows.filter((r) => r.verdict === "now"), rest = rows.filter((r) => r.verdict !== "now");
  const todo = P.milestones.map((m, at) => ({ ...m, at })).filter((m) => m.reached && !(m.need.length && m.need.every(own)));
  while (todo.length > 1 && !rest.some((r) => r.stage <= todo[0].at)) todo.shift();   // all of it already stands under Now: next is the one after
  const span = (i) => todo[i] && { name: todo[i].name, rows: rest.filter((r) => r.stage <= todo[i].at && (!i || r.stage > todo[i - 1].at)) };
  const next = span(0) || { name: "", rows: [] }, then = span(1) || null, saveFor = now.length ? null : rows[0] || null;
  const goalAt = rows.findIndex((r) => r.id === P.goal), goalStage = goalAt < 0 ? Infinity : rows[goalAt].stage;
  // the bar's right side: the next milestone's buys, then the last buy of each later one with the count before it
  const soon = next.rows.filter((r) => r !== saveFor), after = soon.length > 3 ? [soon[0], soon[1], { more: soon.length - 3 }, soon[soon.length - 1]] : [...soon];
  todo.forEach((m, i) => {
    const L = i && m.need.length && m.at <= goalStage ? span(i).rows : [];
    if (L.length > 1) after.push({ more: L.length - 1 });
    if (L.length) after.push(L[L.length - 1]);
  });
  const ticks = d.tree.filter((x) => x.ticked && !P.before.includes(x.id)).sort((a, b) => a.ticked - b.ticked).map((x) => x.id);
  const kind = Object.fromEntries(rows.map((r) => [r.id, r.id === P.goal ? "goal" : r.verdict === "now" ? "now" : next.rows.includes(r) ? "next" : "late"]));
  return { before: [...P.before, ...ticks].filter(own).slice(-4), now, saveFor, next, then, after, kind, goal: P.goal,
    lit: rows.slice(0, goalAt < 0 ? rows.length : goalAt + 1).map((r) => r.id) };
}
/* planView: end */

const Grade = ({ g, title }) => (g ? <span className={`tg tg-${g}`} title={title || `grade ${g}`}>{g}</span> : null);

// the node's own colours, for the disk in lists (same look() the canvas uses)
function look(x) {
  if (x.st === "owned") return x.gold ? C.gold : C.own;
  if (x.st === "open") return C.fit;
  if (x.red) return C.red;
  if (GREY.has(x.name)) return C.grey;
  return FADED.has(x.name) ? C.faded : C.lock;
}
const Disk = ({ x }) => {
  const c = look(x);
  return <span className="td" style={{ "--o": `rgb(${c[0]})`, "--f": `rgb(${c[1]})` }}>{x.sprite && <img src={SPR(x.sprite)} alt="" />}</span>;
};

/* ---------- the buy order: bar and shelves ---------- */
const big = (v) => (v >= 1e9 ? `${+(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${+(v / 1e6).toFixed(2)}M` : v >= 1e4 ? `${+(v / 1e3).toFixed(1)}K` : n(v));
const Pic = ({ x }) => (x.sprite ? <img src={SPR(x.sprite)} alt="" /> : <span className="bo-nopic" aria-hidden="true">{x.name[0]}</span>);  // eight upgrades have no picture
// the one line on a tile; gains read "est." because none was read from the game
function because(r, x) {
  if (x.status !== "open" && r.after) return `after ${r.after}`;
  if (r.gate_for) return r.gate_for === "Astral Slayer" ? "opens the goal" : `opens ${r.gate_for}`;
  if (r.gain) return `est. +${r.gain}% souls`;
  return { keeps: "survives the Ultra", spare: "resets at the Ultra" }[r.verdict] || "";
}
// selects on the tree; an upgrade the tree does not place is a plain box
const Pick = ({ x, pick, className, children }) => (x.gx == null ? <div className={className} title={x.name}>{children}</div>
  : <button type="button" className={`hub-btn ${className}`} title={x.name} aria-label={`Show ${x.name} on the tree`} onClick={() => pick(x.id)}>{children}</button>);

function PlanBar({ V, byId, pick }) {
  const slot = (id) => {
    const x = byId[id], own = x.status === "owned", k = own ? "own" : V.kind[id];
    return <Pick key={id} x={x} pick={pick} className={`bo-slot bo-${k}${own || x.status === "open" || k === "goal" ? "" : " bo-lock"}`}><Pic x={x} /><span>{own ? "owned" : k === "goal" ? "goal" : big(x.cost)}</span></Pick>;
  };
  const gap = (more, i) => <span key={`gap${i}`} className="bo-gap">+{more}</span>;
  const zones = [
    ["b", "Before", V.before.map(slot)],
    ["now", V.saveFor ? "Save for" : "Now", V.saveFor ? [slot(V.saveFor.id)] : [...V.now.slice(0, 12).map((r) => slot(r.id)), ...(V.now.length > 12 ? [gap(V.now.length - 12, 0)] : [])]],
    ["a", "After", V.after.map((r, i) => (r.more ? gap(r.more, i) : slot(r.id)))],
  ].filter((z) => z[2].length);
  return (
    <section className="bo-bar" aria-label="Every buy: before, now, after">
      <div className="bo-in" style={{ "--zones": zones.map((z) => `minmax(0, ${z[2].length}fr)`).join(" ") }}>
        {zones.map(([z, name, slots]) => <div key={z} className={`bo-zn bo-z${z}`}><p>{name}</p><div style={{ "--n": slots.length }}>{slots}</div></div>)}
      </div>
    </section>
  );
}

const across = (count, max) => (count <= max ? Math.max(count, 3) : Math.ceil(count / Math.ceil(count / max)));  // rows come out even
function Shelf({ title, note, rows, max, cut, V, byId, pick, act }) {
  const [all, setAll] = useState(false), short = cut && rows.length > cut && !all;
  return (
    <section className={`gx-slab bo-shelf${short ? " bo-short" : ""}`}>
      <div className="gx-hd"><p className="k">{title}</p><p className="k">{note}</p></div>
      <div className="bo-tiles" style={{ "--n": across(rows.length, max), "--m": across(rows.length, 4) }}>
        {rows.map((r) => {
          const x = byId[r.id], open = x.status === "open", k = V.kind[r.id];
          return (
            <div key={r.id} className={`bo-tile bo-${k}${open || k === "goal" ? "" : " bo-lock"}`}>
              <Pick x={x} pick={pick} className="bo-face"><span className="bo-pic"><Pic x={x} /></span><span className="bo-nm">{x.name}</span>{because(r, x) && <span className="bo-why">{because(r, x)}</span>}</Pick>
              {open ? <button type="button" className="hub-btn bo-buy" aria-label={`Buy ${x.name} for ${n(x.cost)}`} onClick={() => act("buy", { id: r.id })}>{big(x.cost)}</button>
                : <span className="bo-buy">{big(x.cost)}</span>}
            </div>
          );
        })}
      </div>
      {cut && rows.length > cut && <button type="button" className="hub-btn bo-more" onClick={() => setAll(!all)}>{all ? "show less" : `show all ${rows.length}`}</button>}
    </section>
  );
}

/* ---------- the tree canvas: the pick's renderer ---------- */
const RING = { now: "#4be07a", next: "#b9a2ff", late: "#ffd65a", goal: "#ffd65a" };
// lit (planView's answer): the whole tree fitted into its frame, dark except the plan's upgrades, which get a ring.
function TreeCanvas({ T, sel, onPick, tipProps, lit }) {
  const wrap = useRef(null), cv = useRef(null), base = useRef(null), live = useRef(null), selRef = useRef(null), imgs = useRef({});
  const [box, setBox] = useState([0, 0]), [ready, setReady] = useState(false), cw = box[0];
  selRef.current = sel;
  const geo = useMemo(() => {
    const xs = T.map((x) => x.gx), ys = T.map((x) => x.gy);
    const X0 = Math.min(...xs) - PAD, Y0 = Math.min(...ys) - PAD;
    return { X0, Y0, W: Math.round(Math.max(...xs) + PAD - X0), H: Math.round(Math.max(...ys) + PAD - Y0) };
  }, [T.length]);
  const { X0, Y0, W, H } = geo;
  const links = useMemo(() => {
    const by = Object.fromEntries(T.map((x) => [x.id, x]));
    return T.flatMap((c) => c.requires.map((id) => by[id]).filter(Boolean).map((p) => ({ p, c })));
  }, [T]);

  // sprites load once per sprite file
  useEffect(() => {
    let alive = true;
    Promise.all(T.map((x) => new Promise((res) => {
      if (!x.sprite || imgs.current[x.sprite]) return res();
      const im = new Image(); im.onload = im.onerror = res; im.src = SPR(x.sprite); imgs.current[x.sprite] = im;
    }))).then(() => alive && setReady(true));
    return () => { alive = false; };
  }, [T.length]);

  useEffect(() => {
    const size = () => wrap.current && setBox((b) => (b[0] === wrap.current.clientWidth && b[1] === wrap.current.clientHeight ? b : [wrap.current.clientWidth, wrap.current.clientHeight]));
    const ro = new ResizeObserver(size);
    ro.observe(wrap.current); size();
    return () => ro.disconnect();
  }, []);

  // scale: a whole number whenever 2x fits; a half-screen desktop panel (1.5x to 2x room) fits the width exactly
  // (his call 2026-12-14, the post-UA nodes widened the tree past 2x at 1280); on a phone it scrolls sideways at 2x
  const fit = cw / W, si = lit ? Math.min(fit, box[1] / H) || 1 : fit >= 2 ? Math.floor(fit) : fit >= 1.5 ? fit : 2, css = Math.round(W * si);

  const icon = (ctx, x) => {
    const im = imgs.current[x.sprite]; if (!im?.naturalWidth) return;
    ctx.globalAlpha = x.st !== "owned" && x.st !== "open" && !BAKED.has(x.name) && !GREY.has(x.name) ? 0.35 : 1;
    ctx.drawImage(im, x.gx - X0 - 8, x.gy - Y0 - 8, 16, 16);
    ctx.globalAlpha = 1;
  };
  const put = (d, x, y, c) => { if (x < 0 || y < 0 || x >= W || y >= H) return; const i = (y * W + x) * 4; d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255; };
  const disk = (d, x, col, ring) => {
    const cx = Math.round(x.gx - X0), cy = Math.round(x.gy - Y0);
    for (let j = 0; j < 26; j++) for (let i = 0; i < 26; i++) {
      const r = Math.hypot(i - 12.5, j - 12.5);
      if (r < 13) put(d, cx - 13 + i, cy - 13 + j, r < 11 ? col[1] : (ring || col[0]));
    }
  };

  // base layer at game resolution (1 canvas px = 1 game px)
  useEffect(() => {
    if (!ready) return;
    const b = base.current = base.current || document.createElement("canvas"); b.width = W; b.height = H;
    const bx = b.getContext("2d"), id = bx.createImageData(W, H), d = id.data;
    for (let i = 0; i < d.length; i += 4) { d[i] = C.bg[0]; d[i + 1] = C.bg[1]; d[i + 2] = C.bg[2]; d[i + 3] = 255; }
    links.forEach(({ p, c }) => {
      const ax = p.gx - X0, ay = p.gy - Y0, bxx = c.gx - X0, byy = c.gy - Y0;
      const len = Math.hypot(bxx - ax, byy - ay); if (!len) return;
      const ux = (bxx - ax) / len, uy = (byy - ay) / len, col = c.st === "owned" || c.st === "open" ? C.lk.live : (c.red ? C.lk.red : C.lk.lock);
      for (let y = Math.floor(Math.min(ay, byy)) - 2; y <= Math.max(ay, byy) + 2; y++)
        for (let x = Math.floor(Math.min(ax, bxx)) - 2; x <= Math.max(ax, bxx) + 2; x++) {
          const px = x + 0.5 - ax, py = y + 0.5 - ay, u = px * ux + py * uy, v = px * -uy + py * ux;
          if (u < 0 || u > len || Math.abs(v) > 1.5) continue;
          put(d, x, y, col[PAT[Math.min(2, Math.floor(v + 1.5))][((Math.floor(u) % 4) + 4) % 4]]);
        }
    });
    T.forEach((x) => { if (!(x.st === "owned" && x.gold)) disk(d, x, look(x)); });
    bx.putImageData(id, 0, 0);
    T.forEach((x) => { if (!(x.st === "owned" && x.gold)) icon(bx, x); });
  }, [T, ready, links]);

  // the plan's light: everything dark but its upgrades, dotted lines to what they need, rings. One picture per plan and size;
  // the 90 ms redraw only copies it.
  const light = (k) => {
    const o = document.createElement("canvas"), x = o.getContext("2d"), by = Object.fromEntries(T.map((t) => [t.id, t]));
    const at = (t) => [t.gx - X0, t.gy - Y0], on = lit.lit.map((i) => by[i]).filter(Boolean), px = 1 / si, R = 15;   // px: one screen pixel in game pixels
    const arc = (t, r) => { const [a, b] = at(t); x.beginPath(); x.arc(a, b, r, 0, 7); };
    o.width = W * k; o.height = H * k; x.scale(k, k);
    x.fillStyle = "rgb(14 5 16 / .66)"; x.fillRect(0, 0, W, H);
    x.globalCompositeOperation = "destination-out"; on.forEach((t) => { arc(t, R); x.fill(); }); x.globalCompositeOperation = "source-over";
    x.lineWidth = 2 * px; x.strokeStyle = "rgb(255 214 90 / .9)"; x.setLineDash([2, 1.5]);
    on.forEach((t) => t.requires.map((i) => by[i]).filter((p) => p && (p.st === "owned" || on.includes(p))).forEach((p) => {
      const [ax, ay] = at(t), [bx, b] = at(p), L = Math.hypot(ax - bx, ay - b) || 1, u = (ax - bx) / L, v = (ay - b) / L;
      x.beginPath(); x.moveTo(bx + u * R, b + v * R); x.lineTo(ax - u * R, ay - v * R); x.stroke();
    }));
    x.setLineDash([]);
    on.forEach((t) => { arc(t, R + 1); x.lineWidth = (t.id === lit.goal ? 4 : 2) * px; x.strokeStyle = RING[lit.kind[t.id]]; x.stroke(); });
    return o;
  };

  // live layer: base + the pulsing gold rings + the selection blink, scaled to the screen
  useEffect(() => {
    if (!ready || !cw) return;
    const c = cv.current, k = Math.max(lit ? 2 : 1, Math.ceil(si * (window.devicePixelRatio || 1)));
    c.width = W * k; c.height = H * k;
    const lv = live.current = live.current || document.createElement("canvas"); lv.width = W; lv.height = H;
    const lx = lv.getContext("2d"), cx = c.getContext("2d");
    const over = lit && light(k);
    let tick = 0;
    const frame = () => {
      if (!base.current) return;
      lx.drawImage(base.current, 0, 0);
      const kk = (Math.sin(tick / 4) + 1) / 2, mix = (a, b) => a.map((v, i) => Math.round(v + (b[i] - v) * kk));
      const gl = T.filter((x) => x.st === "owned" && x.gold);
      if (gl.length) {
        const id = lx.getImageData(0, 0, W, H), d = id.data;
        gl.forEach((x) => { disk(d, x, [0, mix([218, 0, 174], [236, 70, 196])], mix([178, 121, 0], [255, 205, 60])); });
        lx.putImageData(id, 0, 0);
        gl.forEach((x) => { icon(lx, x); });
      }
      const s = selRef.current;
      if (!lit && s && s.gx != null && tick % 8 < 5) { // white pixel ring around the picked node
        const id = lx.getImageData(0, 0, W, H), d = id.data, sx = Math.round(s.gx - X0), sy = Math.round(s.gy - Y0);
        for (let j = -16; j < 16; j++) for (let i = -16; i < 16; i++) { const r = Math.hypot(i + 0.5, j + 0.5); if (r >= 14 && r < 15.5) put(d, sx + i, sy + j, [255, 255, 255]); }
        lx.putImageData(id, 0, 0);
      }
      cx.imageSmoothingEnabled = false; cx.drawImage(lv, 0, 0, c.width, c.height);
      if (over) {
        cx.drawImage(over, 0, 0);
        if (s && s.gx != null && tick % 8 < 5) { cx.beginPath(); cx.arc((s.gx - X0) * k, (s.gy - Y0) * k, 18 * k, 0, 7); cx.lineWidth = (2 * k) / si; cx.strokeStyle = "#fff"; cx.stroke(); }
      }
    };
    frame();
    // reduced motion: tick stays 0, so gold nodes hold their mid tone and the picked ring stays on; the slow redraw only picks up a new selection
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const t = setInterval(() => { if (!still) tick++; frame(); }, still ? 250 : 90);
    return () => clearInterval(t);
  }, [T, ready, cw, si, lit]);

  const click = (e) => {
    const r = cv.current.getBoundingClientRect(), gx = ((e.clientX - r.left) / r.width) * W + X0, gy = ((e.clientY - r.top) / r.height) * H + Y0;
    const far = (x) => Math.hypot(x.gx - gx, x.gy - gy), near = T.reduce((a, b) => (far(b) < far(a) ? b : a));
    const hit = far(near) < Math.max(14, (20 * W) / r.width) ? near : null;   // 14 game px, or 20 on the screen when the tree is drawn small
    onPick(hit && hit !== sel ? hit.id : null);
  };

  return (
    <div className="tw" ref={wrap}>
      <div className="tw-in" style={{ width: css, height: H * si }}>
        <canvas className="tc" ref={cv} style={{ width: css, height: H * si }} onClick={click}
          aria-label={`Ascension tree, ${T.filter((x) => x.st === "owned").length} of ${T.length} drawn nodes owned`} />
        {lit && T.filter((x) => x.id === lit.goal && lit.lit.includes(x.id)).map((x) => (
          <span key={x.id} className="bo-flag" style={{ left: Math.min((x.gx - X0) * si, css - 32), top: Math.min((x.gy - Y0 + 16) * si + 4, H * si - 24) }}>Goal</span>))}
        {sel && sel.gx != null && <Tip x={sel} geo={geo} si={si} css={css} {...tipProps} />}
      </div>
    </div>
  );
}

/* ---------- the game-style tooltip ---------- */
function Tip({ x, geo, si, css, names, act, close }) {
  const ref = useRef(null), [edit, setEdit] = useState(false);
  useEffect(() => setEdit(false), [x.id]);
  useLayoutEffect(() => {
    const t = ref.current; if (!t) return;
    // clamp to the slice of the tree the sideways scroller shows, not the whole tree: on a phone
    // the tree is wider than the screen and a tip clamped to its full width ran off the edge
    const w = t.closest(".tw"), lo = w.getBoundingClientRect().left - t.parentElement.getBoundingClientRect().left, hi = lo + w.clientWidth;
    const px = (x.gx - geo.X0) * si, py = (x.gy - geo.Y0) * si, right = px + 16 * si + t.offsetWidth < hi;
    t.style.left = `${Math.max(lo, Math.min(hi - t.offsetWidth, right ? px + 16 * si : px - 16 * si - t.offsetWidth))}px`;
    t.style.top = `${Math.max(0, Math.min(geo.H * si - t.offsetHeight, py - 12 * si))}px`;
  });
  return (
    <div className="tt" ref={ref} role="dialog" aria-label={x.name}>
      <button type="button" className="tt-x" onClick={close} aria-label="Close">x</button>
      <p className="tt-n">{x.name} <Grade g={x.grade} /></p>
      <p className="tt-e">{x.effect}</p>
      {x.st === "owned"
        ? <p className="tt-c">Owned</p>
        : <p className="tt-c">Cost: <b className={x.st === "open" ? "" : "no"}>{n(x.cost)}</b></p>}
      {x.why && <p className="tt-w">{x.why}</p>}
      {x.st === "locked" && x.requires.length > 0 && <p className="tt-r">Needs {x.requires.map((i) => names[i] || i).join(x.requires_all ? " and " : " or ")}{x.requires_flag ? " (unconfirmed)" : ""}</p>}
      {x.st === "gated" && <p className="tt-r">Gate closed: {gateName(x.gate || "")}</p>}
      {!edit && <div className="tt-act">
        {x.st === "open" && <button type="button" className="tb" onClick={() => act("buy", { id: x.id })}>Buy <b>{n(x.cost)}</b></button>}
        {x.st === "owned" && <button type="button" className="tb alt" onClick={() => act("unbuy", { id: x.id })}>Undo</button>}
        <button type="button" className="tb alt" onClick={() => setEdit(true)}>edit</button>
      </div>}
      {edit && <EditForm x={x} names={names} act={act} done={() => setEdit(false)} />}
    </div>
  );
}

function EditForm({ x, names, act, done }) {
  const [cost, setCost] = useState(String(x.cost)), [grade, setGrade] = useState(x.grade || "C"), [why, setWhy] = useState(x.why || "");
  const req0 = x.requires.map((i) => names[i] || i).join(", ");
  const [req, setReq] = useState(req0), [all, setAll] = useState(x.requires_all), [msg, setMsg] = useState("");
  const save = () => {
    const body = { id: x.id };
    const c = wholeNumber(cost);
    if (c === null) return setMsg("Cost must be a whole number");
    if (c !== x.cost) body.cost_override = c === x.wiki_cost ? null : c;
    if (grade !== x.grade) body.grade = grade;
    if (why !== x.why) body.why = why;
    if (req !== req0) { // untouched, it may name a requirement no node stands for (Gala's Bone)
      const ids = Object.fromEntries(Object.entries(names).map(([i, nm]) => [nm.toLowerCase(), i]));
      const want = req.split(",").map((s) => s.trim()).filter(Boolean), bad = want.filter((s) => !ids[s.toLowerCase()]);
      if (bad.length) return setMsg(`Unknown node: ${bad.join(", ")}`);
      const rid = want.map((s) => ids[s.toLowerCase()]);
      if (JSON.stringify(rid) !== JSON.stringify(x.requires)) body.requires = rid;
    }
    if (all !== x.requires_all) body.requires_all = all;
    if (Object.keys(body).length === 1) return done();
    act("node", body);
    done();
  };
  return (
    <div className="tt-ed">
      <label>Cost (wiki {n(x.wiki_cost)})<input value={cost} inputMode="numeric" onChange={(e) => setCost(e.target.value)} /></label>
      <label>Grade<select value={grade} onChange={(e) => setGrade(e.target.value)}>{["S", "A", "B", "C", "D"].map((g) => <option key={g}>{g}</option>)}</select></label>
      <label>Why<input value={why} onChange={(e) => setWhy(e.target.value)} /></label>
      <label>Requires (node names, comma separated)<input value={req} onChange={(e) => setReq(e.target.value)} /></label>
      <label>Needs<select value={all ? "all" : "any"} onChange={(e) => setAll(e.target.value === "all")}><option value="all">all of them</option><option value="any">any one</option></select></label>
      {msg && <p className="tt-r" role="alert">{msg}</p>}
      <div className="tt-act"><button type="button" className="tb" onClick={save}>Save</button><button type="button" className="tb alt" onClick={done}>cancel</button></div>
    </div>
  );
}

/* ---------- history ---------- */
function evRow(e, byId) {
  const d = e.detail || {}, nd = byId[d.node_id || d.id];
  const disk = nd ? <Disk x={nd} /> : null;
  const line = (label, val) => <li key={e.id}>{disk || <span />}<span>{label}</span><i>{val}</i></li>;
  switch (e.kind) {
    case "buy": return line(`Bought ${d.name || ""}`, `-${n(d.cost || 0)}`);
    case "unbuy": return line(`Undid ${d.name || ""}`, `+${n(d.refund || 0)}`);
    case "ascend": return line("Ascended", "");
    case "ultra": return line("Ultra Ascended", "");
    case "ultra_undo": return line("Undid Ultra Ascend", "");
    case "node_edit": return line(`Edited ${d.name || ""}`, Object.keys(d.new || {}).join(", "));
    case "note_import": return <li key={e.id}><span /><span>{d.line}{(d.sub || []).map((s, i) => <span key={i} className="d th-sub">{s}</span>)}</span><i></i></li>;
    case "gate_set": return line(`Gate ${gateName(d.gate || "")}${d.on ? " opened" : " closed"}`, "");
    default: return line(d.name || d.text || d.note || e.kind.replace(/_/g, " "), d.cost != null ? n(d.cost) : "");
  }
}
const HIST_CAP = 10;   // the open ascension shows its latest rows; the rest sit behind "show all"
function HistGroup({ title, meta, events, open, byId }) {
  const [all, setAll] = useState(false);
  const shown = all ? events : events.slice(0, HIST_CAP);
  return (
    <details open={open}>
      <summary className="th-hd"><span className="b">{title}</span><span className="d">{meta}</span></summary>
      <ul className="th-b">{shown.map((e) => evRow(e, byId))}</ul>
      {events.length > HIST_CAP && <button type="button" className="hub-btn th-more" onClick={() => setAll(!all)}>{all ? "show less" : `show all ${events.length}`}</button>}
    </details>
  );
}
function History({ h, byId }) {
  const day = (e) => (e.at ? new Date(e.at).toLocaleDateString("en-CA") : ""); // stored in UTC, shown as his day
  return (
    <section className="gx-slab">
      <div className="gx-hd"><p className="k">History</p><p className="k">by ascension</p></div>
      <ul className="th">
        {h.groups.map((g, i) => (
          <li key={g.ascension_no}>
            <HistGroup title={`Ascension ${g.ascension_no}`} meta={`${g.events.length} events · ${day(g.events[0])}`} events={g.events} open={i === 0} byId={byId} />
          </li>
        ))}
        {h.before.length > 0 && (
          <li>
            <HistGroup title="Before the Hub" meta={`${h.before.length + (h.before.length === 1 ? " line" : " lines")} · imported`} events={h.before} open={h.groups.length === 0} byId={byId} />
          </li>
        )}
        {!h.groups.length && !h.before.length && <li className="dv-none"><span className="d">Nothing recorded yet.</span></li>}
      </ul>
    </section>
  );
}

/* ---------- page ---------- */
const DIVSPR = (f) => `/idleslayer/static/sprites/div/${encodeURIComponent(f)}`;
const TIER_NAME = (t) => (t == null ? "untiered" : t === 6 ? "situational" : `tier ${t}`);

// Which minion-prestige rule applies, from the wiki Divinity page (2026-12-03). Pure, so the live check can call it.
// Notes kept out of the page: one at a time pays only 80%, so it is for when DP is needed sooner; the caps are base max levels before Evolutions;
// a prestige pays 1 DP per minion level above 1, before bonuses.
function prestigeRule(nodeIds, divIds) {
  const has = (s, id) => s.indexOf(id) !== -1;
  const perfect = has(nodeIds, "base:perfect-prestige"), chosen = has(nodeIds, "base:the-chosen-one");
  return {
    when: perfect ? "each minion at max" : "Dark Wizard max (25)",
    mode: perfect ? "one by one" : "all at once",
    pay: perfect || !chosen ? "100%" : "100% · one at a time 80%",
    caps: [["Knight", 99], ["Goo", 99], ["Skeleton", 74], ["Wizard", 24], ["Golem", 2]],
    ultraOwned: has(divIds, "ultra-prestige"),
  };
}
window.prestigeRule = prestigeRule;

function DivTab({ D, tree, act }) {
  const [confirm, setConfirm] = useState(false);
  if (D.empty) return <p className="ist-empty">no divinity data</p>;
  const rule = prestigeRule((tree || []).filter((x) => x.status === "owned").map((x) => x.id), D.owned.map((r) => r.id));
  return (
    <>
      <div className="tp dv-tp"><div className="tp-in2"><div className="tp-c">
        <div className="tp-hd">
          <div className="dv-rule">
            <div className="dv-r"><span className="dv-rk">Prestige</span><b>{rule.when} · {rule.mode}</b><span>{rule.pay}</span></div>
            <div className="dv-r"><span className="dv-rk">Base cap</span>
              <span className="dv-caps">{rule.caps.map(([nm, c]) => <span key={nm}>{nm} <b>{c}</b></span>)}</span>
              <span>{rule.caps.reduce((a, c) => a + c[1], 0)} DP</span></div>
            <div className="dv-r"><span className="dv-rk">Ultra</span><b>auto-prestiges minions</b><span>{rule.ultraOwned ? "Ultra Prestige 2x" : "Ultra Prestige 450 DP"}</span></div>
          </div>
        </div>
      </div></div></div>

      <section className="gx-slab">
        <div className="gx-hd"><p className="k">Buy next{D.ranked[0]?.id === D.first ? ", Minion Elixir first" : ", by wiki tier"}</p><p className="k">{D.ranked.length} left</p></div>
        <ol className="tl dv-l">
          {D.ranked.map((r, i) => (
            <li key={r.id}>
              <span className="tn">{i + 1}</span>
              {r.sprite ? <img className="dv-img" src={DIVSPR(r.sprite)} alt="" /> : <span className="dv-img" />}
              <div className="tm">
                <p className="b">{r.name} <span className={`dv-t dv-t${r.tier == null ? "n" : r.tier}`}>{TIER_NAME(r.tier)}</span></p>
                <p className="d">{r.effect}{r.note && <i> {r.note}</i>}</p>
              </div>
              <span className="tcst">{n(r.cost)}</span>
              <button type="button" className="tb" onClick={() => act("div/buy", { id: r.id })}>Buy <b>{n(r.cost)}</b></button>
            </li>
          ))}
          {!D.ranked.length && <li className="dv-none"><span className="d">Everything is owned.</span></li>}
        </ol>
      </section>

      <section className="gx-slab">
        <div className="gx-hd"><p className="k">Owned</p><p className="k">{D.owned.length} recorded</p></div>
        <ul className="tl dv-l">
          {D.owned.map((r) => (
            <li key={r.id}>
              <span className="tn" />
              {r.sprite ? <img className="dv-img" src={DIVSPR(r.sprite)} alt="" /> : <span className="dv-img" />}
              <div className="tm"><p className="b">{r.name}</p><p className="d">{r.effect}</p></div>
              <span className="tcst">{n(r.dp_cost)}</span>
              <button type="button" className="tb alt" onClick={() => act("div/undo", { id: r.id })}>Undo record</button>
            </li>
          ))}
          {!D.owned.length && <li className="dv-none"><span className="d">Nothing recorded yet.</span></li>}
        </ul>
        {D.owned.length > 0 && (
          <div className="asc-r">
            {!confirm
              ? <button type="button" className="tb alt" onClick={() => setConfirm(true)}>Reset all (20 DP)</button>
              : <>
                {/* the game's respec: refunds every cost and charges 20 DP; here it only clears the record */}
                <span className="d grow">clears the record</span>
                <button type="button" className="tb" onClick={() => { act("div/reset"); setConfirm(false); }}>Confirm reset</button>
                <button type="button" className="tb alt" onClick={() => setConfirm(false)}>Cancel</button>
              </>}
          </div>
        )}
      </section>
    </>
  );
}

// Static reference from the wiki Crafting page (pulled 2026-12-03); nothing here is tracked.
const CRAFT = {
  permanent: [
    { n: "Temporary Hammer", m: "100 Wood, 1 Dragon Egg, 70 Sx coins", e: "Opens the Temporary tab" },
    { n: "Anima Potion", m: "150 Slime", e: "+10% souls", j: "early pick" },
    { n: "Fort Sword", m: "20 Titanium, 100 Wood", e: "+50% sword damage on Giants", j: "early pick" },
    { n: "Diary", e: "Unlocks Daily Quests", j: "early pick" },
  ],
  temporary: [
    { n: "Whetstone", m: "3 Titanium", e: "+65% material drop chance", t: "2m 30s" },
    { n: "Alternate Dimension Staff", m: "50 Wood, 25 Bat Wings, 2 Fairy Cloth", e: "Kill quests count +10 per kill (in game only)", t: "2m" },
    { n: "Souls Compass", m: "15 Goblin Cloth, 2 Spirit Boost, 1 Dragon Scale", e: "+75% souls. Needs the Advanced Tools craft.", t: "1m 30s" },
    { n: "Shards Necklace", m: "6 Scrap, 5 Goblin Cloth, 2 Spirit Boost", e: "+300% Giant spawn rate", t: "2m 30s" },
    { n: "Crack Dragon Egg", m: "1 Dragon Egg", e: "Random reward, DP among them", t: "instant" },
  ],
  rules: [
    "Carry cap: spend the fullest stack",
    "Temps: offline reward only if back before expiry",
    "Bonus Stages: no effect until Magical Temporary Item",
  ],
};
// Permanent crafts keep their bonus until Ultra Ascension, which resets crafting (Magic Bag keeps the Bag through it).

function CraftTab() {
  const rows = (list) => list.map((r) => (
    <li key={r.n}>
      <div className="tm"><p className="cf-n">{r.n}</p>{r.m && <p className="cf-m">{r.m}</p>}</div>
      <p className="cf-e">{r.e}{r.j && <i className="cf-j"> ({r.j})</i>}</p>
      {r.t && <span className="cf-t">{r.t}</span>}
    </li>
  ));
  return (
    <>
      <section className="gx-slab">
        <div className="gx-hd"><p className="k">Craft first: permanent</p><p className="k">kept until Ultra</p></div>
        <ul className="tl cf-l cf-two">{rows(CRAFT.permanent)}</ul>
      </section>
      <section className="gx-slab">
        <div className="gx-hd"><p className="k">Temporary items worth using</p><p className="k">duration</p></div>
        <ul className="tl cf-l">{rows(CRAFT.temporary)}</ul>
      </section>
      <section className="gx-slab">
        <div className="gx-hd"><p className="k">Rules</p></div>
        <ul className="tl cf-l cf-rules">{CRAFT.rules.map((t) => <li key={t}><p>{t}</p></li>)}</ul>
        <p className="cf-src">Source: Idle Slayer Wiki, Crafting page, <span className="nw">2026-12-03</span>.</p>
      </section>
    </>
  );
}

const TABS = { tree: "", divinities: "#divinities", crafting: "#crafting" };

function IdleSlayerApp() {
  const [d, setD] = useState(() => hubRead.last("/idleslayer/api/state")?.data ?? null), [err, setErr] = useState(""), [sel, setSel] = useState(null);
  const [confirmUa, setConfirmUa] = useState(false);
  const [tab, setTab] = useState(() => Object.keys(TABS).find((k) => TABS[k] && TABS[k] === location.hash) || "tree");
  const pickTab = (t) => { setTab(t); history.replaceState(null, "", TABS[t] || location.pathname + location.search); };

  const read = useCallback(() => hubRead("/idleslayer/api/state", (got, { kept, error }) => {
    if (got) { setD((old) => (kept && old ? old : got)); if (!kept) setErr(""); }
    else setErr(error);
  }), []);
  useEffect(() => {
    read();
    window.addEventListener("hub-reread", read);
    const stop = hubRead.back(read);
    return () => { stop(); window.removeEventListener("hub-reread", read); };
  }, [read]);
  const dRef = useRef(d), ascended = useRef(0);
  dRef.current = d;
  // Every write is one item, so they reach the Hub in the order pressed.
  const act = useCallback((path, body) => {
    if (path === "ascend") { // a double tap would count two
      if (Date.now() - ascended.current < 600) return;
      ascended.current = Date.now();
    }
    let was, now;
    hubSave({
      item: "idleslayer", label: label(dRef.current, path, body), url: `/idleslayer/api/${path}`, method: "POST", body,
      apply: () => setD((cur) => { was = cur; now = change(cur, path, body); return now; }),
      undo: () => setD((cur) => (was ? revert(cur, was, now) : cur)),
      done: () => read(),
    });
  }, [read]);

  const T = useMemo(() => (d?.tree ? d.tree.filter((x) => x.gx != null).map((x) => ({ ...x, st: x.status, gold: GOLD.has(x.name),
    red: x.status !== "owned" && x.status !== "open" && x.requires_all && x.requires.length > 1 })) : []), [d]);
  const names = useMemo(() => (d?.tree ? Object.fromEntries(d.tree.map((x) => [x.id, x.name])) : {}), [d]);
  const byId = useMemo(() => (d?.tree ? Object.fromEntries(d.tree.map((x) => [x.id, { ...x, st: x.status, gold: GOLD.has(x.name), red: false }])) : {}), [d]);
  const selNode = sel ? T.find((x) => x.id === sel) || null : null;

  const gates = useMemo(() => {
    const m = {}; (d?.tree ? d.tree : []).forEach((x) => { if (x.gate && x.gate !== "ultra_ascended" && x.gate !== GOAL_GATE) m[x.gate] = (m[x.gate] || 0) + 1; });
    return Object.entries(m).sort();
  }, [d]);

  const V = useMemo(() => (d?.tree ? planView(d) : null), [d]);
  // from the bar or a shelf the tree may be off screen (a phone always)
  const pick = (id) => { setSel(id); document.querySelector(".ist .tp")?.scrollIntoView({ block: "nearest" }); };

  let body;
  if (!d) body = <p className="ist-empty">{err || "Loading"}</p>;
  else if (d.empty) body = <p className="ist-empty">no data</p>;
  else {
    const s = d.state, ua = d.tree.filter((x) => x.gx == null).sort((a, b) => (a.phase === "ua") - (b.phase === "ua"));
    // the Hub's order, less what was just bought; a row a press opened gets its button
    const ranked = d.ranked.filter((r) => { const st = byId[r.id]?.status; return st === "open" || (st === "locked" && r.locked); })
      .map((r) => (r.locked && byId[r.id].status === "open" ? { ...r, locked: false } : r));
    const buyBtn = (r) => (r.locked ? <span className="tneed">after {r.after}</span>
      : <button type="button" className="tb" onClick={(e) => { e.stopPropagation(); act("buy", { id: r.id }); }}>Buy <b>{n(r.cost)}</b></button>);
    const total = (L) => big(L.reduce((a, r) => a + byId[r.id].cost, 0)), shelf = { V, byId, pick, act };
    const shelves = V && (V.now.length > 0 || V.next.rows.length > 0);
    const then = V?.then?.rows.length > 0 && <Shelf title={`Then: toward ${V.then.name}`} note={`${V.then.rows.length} upgrades, ${total(V.then.rows)}`} rows={V.then.rows} max={V.now.length ? 11 : 6} cut={8} {...shelf} />;   // with nothing to buy now it stands beside the tree, in the free shelf
    const off = s.ua_no !== 1 ? "The buy order covers the first Ultra run only" : d.plan?.off === "error" ? "The buy order could not be worked out" : null;
    const tree = <div className="tp"><div className="tp-in2"><div className="tp-c">
      {T.length > 0 && <TreeCanvas T={T} sel={selNode} onPick={setSel} lit={shelves ? V : null} tipProps={{ names, act, close: () => setSel(null) }} />}
    </div></div></div>;
    body = (
      <>
        <div className="tt-ttl"><h1>Idle Slayer</h1><p>{tab === "crafting" ? "Crafting · reference" : tab === "divinities" ? `Divinities · ${d.divinities && !d.divinities.empty ? `${d.divinities.owned.length} of ${d.divinities.owned.length + d.divinities.ranked.length} owned` : "no data"}`
          : `Ascension tree · ${s.owned_count} of ${s.total} owned · ${s.open_count} open · ascension ${s.ascension_no}, Ultra ${s.ua_no}`}</p></div>
        <div className="hub-tabs hub-tabs--segmented" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "tree"} className={`hub-tab${tab === "tree" ? " active" : ""}`} onClick={() => pickTab("tree")}>Ascension tree</button>
          <button type="button" role="tab" aria-selected={tab === "divinities"} className={`hub-tab${tab === "divinities" ? " active" : ""}`} onClick={() => pickTab("divinities")}>Divinities</button>
          <button type="button" role="tab" aria-selected={tab === "crafting"} className={`hub-tab${tab === "crafting" ? " active" : ""}`} onClick={() => pickTab("crafting")}>Crafting</button>
        </div>
        {err && <p className="ist-err" role="alert">{err}</p>}
        {tab === "crafting" ? <CraftTab /> : tab === "divinities" ? <DivTab D={d.divinities || { empty: true }} tree={d.tree} act={act} /> : <>
        {off && <p className="d bo-off">{off}</p>}
        {shelves ? <>
          <PlanBar V={V} byId={byId} pick={pick} />
          <div className="bo-two">
            {tree}
            <div className="bo-stack">
              {V.now.length > 0 && <Shelf title="Buy now" note={`${V.now.length} for ${total(V.now)}`} rows={V.now} max={6} {...shelf} />}
              {V.next.rows.length > 0 && <Shelf title={`Next: ${V.next.name}`} note={V.next.rows.length > 3 ? `${V.next.rows.length} upgrades, ${total(V.next.rows)}` : `save ${total(V.next.rows)}`} rows={V.next.rows} max={6} {...shelf} />}
              {!V.now.length && then}
            </div>
          </div>
          {V.now.length > 0 && then}
        </> : tree}

        <div className="ta2 ta-buy">
          <section className="gx-slab">
            <div className="gx-hd"><p className="k">Grade list</p><p className="k">{ranked.filter((r) => !r.locked).length} open</p></div>
            <ol className="tl">
              {ranked.map((r, i) => {
                const x = byId[r.id];
                return (
                  <li key={r.id} onClick={() => x && x.gx != null && setSel(r.id)}>
                    <span className="tn">{i + 1}</span>{x && <Disk x={x} />}
                    <div className="tm"><p className="b">{r.name} <Grade g={r.eff_grade} title={r.eff_grade !== r.grade ? `grade ${r.grade}, lifted to ${r.eff_grade}` : `grade ${r.grade}`} /></p><p className="d">{r.why || (x?.effect)}</p></div>
                    <span className="tcst">{n(r.cost)}</span>{buyBtn(r)}
                  </li>
                );
              })}
              {!ranked.length && <li><span className="d">Nothing open.</span></li>}
            </ol>
          </section>
          <History h={d.history} byId={byId} />
        </div>

        <section className="gx-slab s-ua">
          {/* ponytail: closed while every row is locked or gated; 159 dead rows read as a wall */}
          <details open={ua.some((x) => x.phase === "ua" && (x.status === "open" || x.status === "owned"))}>
          <summary className="gx-hd"><p className="k">Not on the tree</p><p className="k">{ua.length} unplaced</p></summary>
          <ul className="ua-l">
            {ua.map((x) => (
              <li key={x.id}>
                <div className="tm"><p className="b">{x.name} <Grade g={x.grade} /></p><p className="d" title={x.why || x.effect}>{x.why || x.effect}</p></div>
                <span className="tcst">{n(x.cost)}</span>
                {x.status === "open" ? <button type="button" className="tb" onClick={() => act("buy", { id: x.id })}>Buy</button>
                  : x.status === "owned" ? <button type="button" className="tb alt" onClick={() => act("unbuy", { id: x.id })}>Undo</button> : <span className="tneed">{x.status}</span>}
              </li>
            ))}
            {!ua.length && <li><span className="d">None.</span></li>}
          </ul>
          </details>
        </section>

        <div className="ta2 ta-gates">
          <section className="gx-slab s-gates">
            <div className="gx-hd"><p className="k">Gates</p><p className="k">opened</p></div>
            <ul className="gt-l">
              {gates.map(([g, c]) => (
                <li key={g}><label><input type="checkbox" checked={s.gates.includes(g)} onChange={(e) => act("gate", { gate: g, on: e.target.checked })} /> <span className="b">{gateName(g)}</span></label><span className="d">{c} nodes behind it</span></li>
              ))}
              {!gates.length && <li><span className="d">No gated nodes.</span></li>}
            </ul>
          </section>
          <section className="gx-slab s-asc">
            <div className="gx-hd"><p className="k">Ascend</p><p className="k">ascension {s.ascension_no}, Ultra {s.ua_no}</p></div>
            <div className="asc">
              <div className="asc-r">
                {!confirmUa && <button type="button" className="tb" onClick={() => act("ascend")}>Ascend</button>}
                {!confirmUa
                  ? <button type="button" className="tb alt" onClick={() => setConfirmUa(true)}>Ultra Ascend</button>
                  : <>
                    <span className="d grow">clears the tree · undo until next buy</span>
                    <button type="button" className="tb" onClick={() => { act("ultra"); setConfirmUa(false); }}>Confirm Ultra Ascend</button>
                    <button type="button" className="tb alt" onClick={() => setConfirmUa(false)}>Cancel</button>
                  </>}
                {s.ua_no > 0 && <button type="button" className="tb alt" onClick={() => act("ultra/undo")}>Undo Ultra Ascend</button>}
              </div>
            </div>
          </section>
        </div>
        </>}
      </>
    );
  }

  return (
    <div className="hub-shell gaming-shell" data-screen-label="idleslayer">
      <Topbar crumb="idle slayer" />
      <main className="gaming-body">
        <div className="gx ist">{body}</div>
      </main>
      <StatusStrip />
    </div>
  );
}
ReactDOM.createRoot(document.getElementById("root")).render(<IdleSlayerApp />);
})();
