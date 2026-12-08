/* idleslayer.jsx - /idleslayer/ ascension tree. Picked on Workbench 2026-11-12 (idle-slayer-tree), option A:
   the game panel with the tree drawn at game resolution, buy-next beside history underneath.
   The canvas renderer is the pick's (assets/game.js), fed from /idleslayer/api/state instead of the preview's tree.js.
   Every action posts and re-renders from the state the server returns. */
(function () {
const { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } = React;

const n = (v) => Number(v).toLocaleString("en-US");
const wholeNumber = (s) => { const t = s.replace(/,/g, "").trim(); return /^\d+$/.test(t) ? parseInt(t, 10) : null; };  // "12.5" or "-5" is refused, never silently reshaped
const SPR = (f) => "/idleslayer/static/sprites/" + encodeURIComponent(f);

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
  fit: [[33, 111, 62], [52, 169, 83]], dear: [[139, 92, 0], [218, 141, 0]],
  lock: [[66, 42, 29], [78, 53, 38]], red: [[73, 23, 6], [92, 25, 9]], faded: [[124, 79, 20], [78, 53, 38]], grey: [[68, 72, 86], [107, 110, 115]],
  lk: { live: [[255, 0, 190], [179, 0, 133]], red: [[99, 26, 9], [83, 25, 8]], lock: [[85, 59, 42], [73, 48, 31]] },
};
const PAT = [[1, 0, 0, 1], [1, 1, 0, 0], [1, 0, 0, 1]]; // 0 light, 1 dark: a chevron pointing parent -> child
const PAD = 18;
const GATE_NAMES = { ultra_ascended: "Ultra Ascended", astral_slayer: "Astral Slayer", orchard: "Orchard", first_boss: "First boss", second_boss: "Second boss" };
const gateName = (g) => GATE_NAMES[g] || g.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

function call(method, path, body) {
  return fetch("/idleslayer/api/" + path, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined })
    .then((r) => r.json().catch(() => ({})).then((j) => (r.ok ? j : Promise.reject(new Error(j.error || "HTTP " + r.status)))));
}

const Grade = ({ g, title }) => (g ? <span className={"tg tg-" + g} title={title || "grade " + g}>{g}</span> : null);

// the node's own colours, for the disk in lists (same look() the canvas uses)
function look(x, sp) {
  if (x.st === "owned") return x.gold ? C.gold : C.own;
  if (x.st === "open") return x.cost <= sp ? C.fit : C.dear;
  if (x.red) return C.red;
  if (GREY.has(x.name)) return C.grey;
  return FADED.has(x.name) ? C.faded : C.lock;
}
const Disk = ({ x, sp }) => {
  const c = look(x, sp);
  return <span className="td" style={{ "--o": "rgb(" + c[0] + ")", "--f": "rgb(" + c[1] + ")" }}>{x.sprite && <img src={SPR(x.sprite)} alt="" />}</span>;
};

/* ---------- the tree canvas: the pick's renderer ---------- */
function TreeCanvas({ T, sp, sel, onPick, tipProps }) {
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

  // scale: a whole number whenever it fits; on a phone the panel scrolls sideways at 2x instead of shrinking the pixels
  const si = Math.max(2, Math.floor(cw / W)), css = Math.round(W * si);

  const icon = (ctx, x) => {
    const im = imgs.current[x.sprite]; if (!im || !im.naturalWidth) return;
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
    T.forEach((x) => { if (!(x.st === "owned" && x.gold)) disk(d, x, look(x, sp)); });
    bx.putImageData(id, 0, 0);
    T.forEach((x) => { if (!(x.st === "owned" && x.gold)) icon(bx, x); });
  }, [T, sp, ready, links]);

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
        gl.forEach((x) => disk(d, x, [0, mix([218, 0, 174], [236, 70, 196])], mix([178, 121, 0], [255, 205, 60])));
        lx.putImageData(id, 0, 0);
        gl.forEach((x) => icon(lx, x));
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
    const t = setInterval(() => { tick++; frame(); }, 90);
    return () => clearInterval(t);
  }, [T, sp, ready, cw, si]);

  const click = (e) => {
    const r = cv.current.getBoundingClientRect(), gx = ((e.clientX - r.left) / r.width) * W + X0, gy = ((e.clientY - r.top) / r.height) * H + Y0;
    const hit = T.find((x) => Math.hypot(x.gx - gx, x.gy - gy) < 14);
    onPick(hit && hit !== sel ? hit.id : null);
  };

  return (
    <div className="tw" ref={wrap}>
      <div className="tw-in" style={{ width: css, height: H * si }}>
        <canvas className="tc" ref={cv} style={{ width: css, height: H * si }} onClick={click}
          aria-label={"Ascension tree, " + T.filter((x) => x.st === "owned").length + " of " + T.length + " drawn nodes owned"} />
        {sel && sel.gx != null && <Tip x={sel} geo={geo} si={si} css={css} sp={sp} {...tipProps} />}
      </div>
    </div>
  );
}

/* ---------- the game-style tooltip ---------- */
function Tip({ x, geo, si, css, sp, names, act, close }) {
  const ref = useRef(null), [edit, setEdit] = useState(false);
  useEffect(() => setEdit(false), [x.id]);
  useLayoutEffect(() => {
    const t = ref.current; if (!t) return;
    // clamp to the slice of the tree the sideways scroller shows, not the whole tree: on a phone
    // the tree is wider than the screen and a tip clamped to its full width ran off the edge
    const w = t.closest(".tw"), lo = w ? w.scrollLeft : 0, hi = w ? lo + w.clientWidth : css;
    const px = (x.gx - geo.X0) * si, py = (x.gy - geo.Y0) * si, right = px + 16 * si + t.offsetWidth < hi;
    t.style.left = Math.max(lo, Math.min(hi - t.offsetWidth, right ? px + 16 * si : px - 16 * si - t.offsetWidth)) + "px";
    t.style.top = Math.max(0, Math.min(geo.H * si - t.offsetHeight, py - 12 * si)) + "px";
  });
  const short = x.cost > sp;
  return (
    <div className="tt" ref={ref} role="dialog" aria-label={x.name}>
      <button className="tt-x" onClick={close} aria-label="Close">x</button>
      <p className="tt-n">{x.name} <Grade g={x.grade} /></p>
      <p className="tt-e">{x.effect}</p>
      {x.st === "owned"
        ? <p className="tt-c">Owned</p>
        : <p className="tt-c">Cost: <b className={x.st === "open" && !short ? "" : "no"}>{n(x.cost)}</b></p>}
      {x.why && <p className="tt-w">{x.why}</p>}
      {x.st === "locked" && x.requires.length > 0 && <p className="tt-r">Needs {x.requires.map((i) => names[i] || i).join(x.requires_all ? " and " : " or ")}</p>}
      {x.st === "gated" && <p className="tt-r">Gate closed: {gateName(x.gate || "")}</p>}
      {!edit && <div className="tt-act">
        {x.st === "open" && (short ? <span className="tneed">needs {n(x.cost - sp)} more</span> : <button className="tb" onClick={() => act("buy", { id: x.id })}>Buy <b>{n(x.cost)}</b></button>)}
        {x.st === "owned" && <button className="tb alt" onClick={() => act("unbuy", { id: x.id })}>Undo</button>}
        <button className="tt-link" onClick={() => setEdit(true)}>edit</button>
      </div>}
      {edit && <EditForm x={x} names={names} act={act} done={() => setEdit(false)} />}
    </div>
  );
}

function EditForm({ x, names, act, done }) {
  const [cost, setCost] = useState(String(x.cost)), [grade, setGrade] = useState(x.grade || "C"), [why, setWhy] = useState(x.why || "");
  const [req, setReq] = useState(x.requires.map((i) => names[i] || i).join(", ")), [all, setAll] = useState(x.requires_all), [msg, setMsg] = useState("");
  const save = () => {
    const body = { id: x.id };
    const c = parseInt(cost.replace(/\D/g, ""), 10);
    if (isNaN(c)) return setMsg("Cost must be a whole number");
    if (c !== x.cost) body.cost_override = c === x.wiki_cost ? null : c;
    if (grade !== x.grade) body.grade = grade;
    if (why !== x.why) body.why = why;
    const ids = Object.fromEntries(Object.entries(names).map(([i, nm]) => [nm.toLowerCase(), i]));
    const want = req.split(",").map((s) => s.trim()).filter(Boolean), bad = want.filter((s) => !ids[s.toLowerCase()]);
    if (bad.length) return setMsg("Unknown node: " + bad.join(", "));
    const rid = want.map((s) => ids[s.toLowerCase()]);
    if (JSON.stringify(rid) !== JSON.stringify(x.requires)) body.requires = rid;
    if (all !== x.requires_all) body.requires_all = all;
    if (Object.keys(body).length === 1) return done();
    act("node", body).then((ok) => ok && done());
  };
  return (
    <div className="tt-ed">
      <label>Cost (wiki {n(x.wiki_cost)})<input value={cost} inputMode="numeric" onChange={(e) => setCost(e.target.value)} /></label>
      <label>Grade<select value={grade} onChange={(e) => setGrade(e.target.value)}>{["S", "A", "B", "C", "D"].map((g) => <option key={g}>{g}</option>)}</select></label>
      <label>Why<input value={why} onChange={(e) => setWhy(e.target.value)} /></label>
      <label>Requires (node names, comma separated)<input value={req} onChange={(e) => setReq(e.target.value)} /></label>
      <label>Needs<select value={all ? "all" : "any"} onChange={(e) => setAll(e.target.value === "all")}><option value="all">all of them</option><option value="any">any one</option></select></label>
      {msg && <p className="tt-r" role="alert">{msg}</p>}
      <div className="tt-act"><button className="tb" onClick={save}>Save</button><button className="tt-link" onClick={done}>cancel</button></div>
    </div>
  );
}

/* ---------- history ---------- */
function evRow(e, byId, sp) {
  const d = e.detail || {}, nd = byId[d.node_id || d.id];
  const disk = nd ? <Disk x={nd} sp={sp} /> : null;
  const line = (label, val) => <li key={e.id} className={disk ? "" : "nd"}>{disk}<span>{label}</span><i>{val}</i></li>;
  switch (e.kind) {
    case "buy": return line("Bought " + (d.name || ""), "-" + n(d.cost || 0));
    case "unbuy": return line("Undid " + (d.name || ""), "+" + n(d.refund || 0));
    case "sp_set": return line("SP set", n(d.old) + " to " + n(d.new));
    case "ascend": return line("Ascended", "+" + n(d.sp_gained || 0));
    case "ultra": return line("Ultra Ascended", n(d.sp || 0) + " SP lost");
    case "ultra_undo": return line("Undid Ultra Ascend", n(d.sp || 0) + " SP back");
    case "node_edit": return line("Edited " + (d.name || ""), Object.keys(d.new || {}).join(", "));
    case "note_import": return <li key={e.id} className="nd"><span>{d.line}{(d.sub || []).map((s, i) => <span key={i} className="d th-sub">{s}</span>)}</span><i></i></li>;
    case "gate_set": return line("Gate " + gateName(d.gate || "") + (d.on ? " opened" : " closed"), "");
    default: return line(d.name || d.text || d.note || e.kind.replace(/_/g, " "), d.cost != null ? n(d.cost) : "");
  }
}
function History({ h, byId, sp }) {
  const day = (e) => (e.at || "").slice(0, 10);
  return (
    <section className="gx-slab">
      <div className="gx-hd"><p className="k">History</p><p className="k">by ascension</p></div>
      <ul className="th">
        {h.groups.map((g, i) => (
          <li key={g.ascension_no}>
            <details open={i === 0}>
              <summary className="th-hd"><span className="b">Ascension {g.ascension_no}</span><span className="d">{g.events.length} events · {day(g.events[0])}</span></summary>
              <ul className="th-b">{g.events.map((e) => evRow(e, byId, sp))}</ul>
            </details>
          </li>
        ))}
        {h.before.length > 0 && (
          <li>
            <details open={h.groups.length === 0}>
              <summary className="th-hd"><span className="b">Before the Hub</span><span className="d">{h.before.length} {h.before.length === 1 ? "line" : "lines"} imported from the note</span></summary>
              <ul className="th-b">{h.before.map((e) => evRow(e, byId, sp))}</ul>
            </details>
          </li>
        )}
        {!h.groups.length && !h.before.length && <li><span className="d">Nothing recorded yet.</span></li>}
      </ul>
    </section>
  );
}

/* ---------- page ---------- */
function IdleSlayerApp() {
  const [d, setD] = useState(null), [err, setErr] = useState(""), [sel, setSel] = useState(null);
  const [spText, setSpText] = useState(""), [gain, setGain] = useState(""), [confirmUa, setConfirmUa] = useState(false);
  const ascRef = useRef(null);

  const apply = (j) => { setD(j); if (j.state) setSpText(n(j.state.sp_banked)); };
  const load = useCallback(() => call("GET", "state").then(apply).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  // resolves true when the post went through
  const flying = useRef(false);  // one write at a time: a double tap on Ascend or Ultra must not send twice
  const act = useCallback((path, body) => flying.current ? Promise.resolve(false) : (flying.current = true, call("POST", path, body || undefined).then((j) => { setErr(""); apply(j); return true; }).catch((e) => { setErr(e.message); return false; }).finally(() => { flying.current = false; })), []);

  const T = useMemo(() => (d && d.tree ? d.tree.filter((x) => x.gx != null).map((x) => ({ ...x, st: x.status, gold: GOLD.has(x.name),
    red: x.status !== "owned" && x.status !== "open" && x.requires_all && x.requires.length > 1 })) : []), [d]);
  const names = useMemo(() => (d && d.tree ? Object.fromEntries(d.tree.map((x) => [x.id, x.name])) : {}), [d]);
  const byId = useMemo(() => (d && d.tree ? Object.fromEntries(d.tree.map((x) => [x.id, { ...x, st: x.status, gold: GOLD.has(x.name), red: false }])) : {}), [d]);
  const selNode = sel ? T.find((x) => x.id === sel) || null : null;

  const sp = d && d.state ? d.state.sp_banked : 0;
  const commitSp = () => {
    const v = wholeNumber(spText);
    if (v === null) { setErr("SP must be a whole number"); return; }
    if (v !== sp) act("sp", { sp: v }); else setSpText(n(sp));
  };
  const ascend = () => {
    const v = wholeNumber(gain);
    if (v === null) { setErr("Enter the SP gained, as a whole number"); return; }
    act("ascend", { sp: v }).then((ok) => ok && setGain(""));
  };
  const gates = useMemo(() => {
    const m = {}; (d && d.tree ? d.tree : []).forEach((x) => { if (x.gate) m[x.gate] = (m[x.gate] || 0) + 1; });
    return Object.entries(m).sort();
  }, [d]);

  let body;
  if (!d) body = <p className="ist-empty">{err || "Loading"}</p>;
  else if (d.empty) body = <p className="ist-empty">No Idle Slayer data yet. data/idleslayer.db is missing or has no nodes.</p>;
  else {
    const s = d.state, ranked = d.ranked, ua = d.tree.filter((x) => x.gx == null && x.phase === "ua");
    const buyBtn = (r) => (r.affordable ? <button className="tb" onClick={(e) => { e.stopPropagation(); act("buy", { id: r.id }); }}>Buy <b>{n(r.cost)}</b></button>
      : <span className="tneed">needs {n(r.short)} more</span>);
    body = (
      <>
        <div className="tt-ttl"><h1>Idle Slayer</h1><p>Ascension tree · {s.owned_count} of {s.total} owned · {s.open_count} open · ascension {s.ascension_no}, Ultra {s.ua_no}</p></div>
        {err && <p className="ist-err" role="alert">{err}</p>}
        <div className="tp"><div className="tp-in2"><div className="tp-c">
          <div className="tp-hd">
            <p className="tp-sp"><input className="tp-in" inputMode="numeric" value={spText} aria-label="SP available" onChange={(e) => setSpText(e.target.value)}
              onBlur={commitSp} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} /> <span>available</span></p>
            <p className="tp-cl"><button onClick={() => ascRef.current && ascRef.current.focus()}>Ascend to claim</button></p>
          </div>
          {T.length > 0 && <TreeCanvas T={T} sp={sp} sel={selNode} onPick={setSel} tipProps={{ names, act, close: () => setSel(null) }} />}
        </div></div></div>

        <div className="ta2 ta-buy">
          <section className="gx-slab">
            <div className="gx-hd"><p className="k">Buy next, by value</p><p className="k">{ranked.filter((r) => r.affordable).length} of {ranked.length} affordable</p></div>
            <ol className="tl">
              {ranked.map((r, i) => {
                const x = byId[r.id];
                return (
                  <li key={r.id} onClick={() => x && x.gx != null && setSel(r.id)}>
                    <span className="tn">{i + 1}</span>{x && <Disk x={x} sp={sp} />}
                    <div className="tm"><p className="b">{r.name} <Grade g={r.eff_grade} title={r.eff_grade !== r.grade ? "grade " + r.grade + ", lifted to " + r.eff_grade : "grade " + r.grade} /></p><p className="d">{r.why || (x && x.effect)}</p></div>
                    <span className="tcst">{n(r.cost)}</span>{buyBtn(r)}
                  </li>
                );
              })}
              {!ranked.length && <li><span className="d">Nothing open.</span></li>}
            </ol>
          </section>
          <History h={d.history} byId={byId} sp={sp} />
        </div>

        <section className="gx-slab s-ua">
          {/* ponytail: closed while every row is locked or gated; 159 dead rows read as a wall */}
          <details open={ua.some((x) => x.status === "open" || x.status === "owned")}>
          <summary className="gx-hd"><p className="k">After Ultra Ascension</p><p className="k">{ua.length} nodes, no position in the game tree yet</p></summary>
          <ul className="ua-l">
            {ua.map((x) => (
              <li key={x.id}>
                <div className="tm"><p className="b">{x.name} <Grade g={x.grade} /></p><p className="d" title={x.why || x.effect}>{x.why || x.effect}</p></div>
                <span className="tcst">{n(x.cost)}</span>
                {x.status === "open" ? (x.cost <= sp ? <button className="tb" onClick={() => act("buy", { id: x.id })}>Buy</button> : <span className="tneed">needs {n(x.cost - sp)} more</span>)
                  : x.status === "owned" ? <button className="tb alt" onClick={() => act("unbuy", { id: x.id })}>Undo</button> : <span className="tneed">{x.status}</span>}
              </li>
            ))}
            {!ua.length && <li><span className="d">None.</span></li>}
          </ul>
          </details>
        </section>

        <div className="ta2 ta-gates">
          <section className="gx-slab s-gates">
            <div className="gx-hd"><p className="k">Gates</p><p className="k">what the game has opened</p></div>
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
                <label>SP gained <input type="text" inputMode="numeric" ref={ascRef} value={gain} onChange={(e) => setGain(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ascend()} /></label>
                <button className="tb" onClick={ascend}>Ascend</button>
              </div>
              <div className="asc-r">
                {!confirmUa
                  ? <button className="tb alt" onClick={() => setConfirmUa(true)}>Ultra Ascend</button>
                  : <>
                    <span className="d grow">Ultra Ascend resets your SP to 0 and un-owns every node that resets. Undo is available until the next buy or ascend.</span>
                    <button className="tb" onClick={() => act("ultra").then(() => setConfirmUa(false))}>Confirm Ultra Ascend</button>
                    <button className="tb alt" onClick={() => setConfirmUa(false)}>Cancel</button>
                  </>}
                {s.ua_no > 0 && <button className="tb alt" onClick={() => act("ultra/undo")}>Undo Ultra Ascend</button>}
              </div>
            </div>
          </section>
        </div>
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
