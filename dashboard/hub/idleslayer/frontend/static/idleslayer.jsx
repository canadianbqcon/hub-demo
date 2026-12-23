/* idleslayer.jsx - /idleslayer/ ascension tree. Picked on Workbench 2026-11-12 (idle-slayer-tree), option A:
   the game panel with the tree drawn at game resolution, buy-next beside history underneath.
   The canvas renderer is the pick's (assets/game.js), fed from /idleslayer/api/state instead of the preview's tree.js.
   Every action posts and re-renders from the state the server returns. */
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
  if (path === "buy") return refree(patch(d, { [id]: { status: "owned" } }), uses);
  if (path === "unbuy") {
    const open = patch(d, { [id]: { status: "open" } });
    return refree(open, uses);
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

/* ---------- the tree canvas: the pick's renderer ---------- */
function TreeCanvas({ T, sel, onPick, tipProps }) {
  const wrap = useRef(null), cv = useRef(null), base = useRef(null), live = useRef(null), selRef = useRef(null), imgs = useRef({});
  const [cw, setCw] = useState(0), [ready, setReady] = useState(false);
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
    const ro = new ResizeObserver(() => setCw(wrap.current ? wrap.current.clientWidth : 0));
    ro.observe(wrap.current); setCw(wrap.current.clientWidth);
    return () => ro.disconnect();
  }, []);

  // scale: a whole number whenever 2x fits; a half-screen desktop panel (1.5x to 2x room) fits the width exactly
  // (his call 2026-12-14, the post-UA nodes widened the tree past 2x at 1280); on a phone it scrolls sideways at 2x
  const fit = cw / W, si = fit >= 2 ? Math.floor(fit) : fit >= 1.5 ? fit : 2, css = Math.round(W * si);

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

  // live layer: base + the pulsing gold rings + the selection blink, scaled to the screen
  useEffect(() => {
    if (!ready || !cw) return;
    const c = cv.current, k = Math.max(1, Math.ceil(si * (window.devicePixelRatio || 1)));
    c.width = W * k; c.height = H * k;
    const lv = live.current = live.current || document.createElement("canvas"); lv.width = W; lv.height = H;
    const lx = lv.getContext("2d"), cx = c.getContext("2d");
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
      if (s && s.gx != null && tick % 8 < 5) { // white pixel ring around the picked node
        const id = lx.getImageData(0, 0, W, H), d = id.data, sx = Math.round(s.gx - X0), sy = Math.round(s.gy - Y0);
        for (let j = -16; j < 16; j++) for (let i = -16; i < 16; i++) { const r = Math.hypot(i + 0.5, j + 0.5); if (r >= 14 && r < 15.5) put(d, sx + i, sy + j, [255, 255, 255]); }
        lx.putImageData(id, 0, 0);
      }
      cx.imageSmoothingEnabled = false; cx.drawImage(lv, 0, 0, c.width, c.height);
    };
    frame();
    // reduced motion: tick stays 0, so gold nodes hold their mid tone and the picked ring stays on; the slow redraw only picks up a new selection
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const t = setInterval(() => { if (!still) tick++; frame(); }, still ? 250 : 90);
    return () => clearInterval(t);
  }, [T, ready, cw, si]);

  const click = (e) => {
    const r = cv.current.getBoundingClientRect(), gx = ((e.clientX - r.left) / r.width) * W + X0, gy = ((e.clientY - r.top) / r.height) * H + Y0;
    const hit = T.find((x) => Math.hypot(x.gx - gx, x.gy - gy) < 14);
    onPick(hit && hit !== sel ? hit.id : null);
  };

  return (
    <div className="tw" ref={wrap}>
      <div className="tw-in" style={{ width: css, height: H * si }}>
        <canvas className="tc" ref={cv} style={{ width: css, height: H * si }} onClick={click}
          aria-label={`Ascension tree, ${T.filter((x) => x.st === "owned").length} of ${T.length} drawn nodes owned`} />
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
    const w = t.closest(".tw"), lo = w ? w.scrollLeft : 0, hi = w ? lo + w.clientWidth : css;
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
    const m = {}; (d?.tree ? d.tree : []).forEach((x) => { if (x.gate && x.gate !== "ultra_ascended") m[x.gate] = (m[x.gate] || 0) + 1; });
    return Object.entries(m).sort();
  }, [d]);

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
        <div className="tp"><div className="tp-in2"><div className="tp-c">
          {T.length > 0 && <TreeCanvas T={T} sel={selNode} onPick={setSel} tipProps={{ names, act, close: () => setSel(null) }} />}
        </div></div></div>

        <div className="ta2 ta-buy">
          <section className="gx-slab">
            <div className="gx-hd"><p className="k">Buy next, by value</p><p className="k">{ranked.filter((r) => !r.locked).length} open</p></div>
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
