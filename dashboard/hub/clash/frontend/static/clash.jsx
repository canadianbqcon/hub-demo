/* clash.jsx - /clash/ village tracker. Picked on Workbench 2026-11-10 (clash-tracker-screen):
   option D's icon wall with option B's builder timeline.
   Check 2 send-back (2026-11-10): proportional zoomable timeline colored by resource, boosts and helper panels,
   wall grouped by Town Hall tier with search, filter and sort. Row 2: boosts and helpers sit above the timeline as a
   compact strip; each Town Hall tier is split again by category. Row 3: one tile per level, default Type then Town Hall,
   Resource grouping, Type and Show as checkboxes, equal tiles with the action on the bottom. Data: /clash/api/village. */

const GROUPS = [
  ["defense", "Defenses"], ["trap", "Traps"], ["resource", "Resources"], ["army", "Army"], ["hero", "Heroes"],
  ["troop", "Troops"], ["spell", "Spells"], ["pet", "Pets"], ["crafted", "Crafted"],
  ["other", "Other"],
];
// 2026-11-10 marks: walls and the Helper Hut stay off the walls. Mark 072358 #3: the Town Hall is back, under Other.
// mark 2026-12-06-223241 #2: hero equipment is forged, not timed, so it is off the wall (the Ores tab shows it per hero)
const HIDDEN = new Set(["wall", "hero-equipment"]);
const HIDDEN_IDS = new Set([1000093, 1000064]); // Helper Hut, B.O.B's Hut
// 2026-11-10 marks: siege machines sit with troops, and lab-levelled kinds skip the Town Hall split.
// mark 072358 #4: guardians (Longshot, Smasher, Logger) are defenses
const ALIAS = { "siege-machine": "troop", research: "army", "crafted-module": "crafted", guardian: "defense" };
// supercharge tiers sit above the normal max on one level line: 16 then "16 +SC1"
const lvl = (n, b) => (b && n > b ? `${b} +SC${n - b}` : n);
// 2026-11-11 mark: each Town Hall level gets its own art (package images/home/town-hall/normal/level-N.png)
const thIcon = (n) => `/clash/static/icons/i-town-hall${n >= 1 && n <= 19 ? `-${n}` : ""}.png`;
const FLAT = new Set(["hero", "troop", "spell", "pet"]);
const WEEK = 7 * 86400;

const icoUrl = (f) => (f ? `/clash/static/icons/${f}` : null);
function Ico({ f, cls }) {
  const u = icoUrl(f);
  return u ? <img className={`cx-ico ${cls || ""}`} src={u} alt="" /> : <span className={`cx-ico cx-ico-x ${cls || ""}`} />;
}

function dur(s) {
  s = Math.max(0, Math.round(s));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return `${(d ? `${d}d ` : "") + (d || h ? `${h}h ` : "") + m}m`; // mark 075723 #1: always to the minute
}


// 2026-11-13 Workbench pick "Gold-tinted pass row with tier pips": Gold Pass perk tiers per village (blank until he sets them)
// mark 081650 #1: pets fall under the Research perk, so there is no Pets row; Research also sets the Pet House tier
const PERKS = [["builder", "Builder"], ["lab", "Research"]];
const TIERS = [10, 15, 20];
const fxHours = (h) => `${+h.toFixed(1)} h`;
// a 10 h upgrade after the Builder perk tier and every jam live right now (time cuts multiply)
function effectLine(tier, ev, now) {
  let h = 10 * (1 - (tier || 0) / 100);
  ev.forEach((e) => { if (e.kind === "event" && e.time_cut && Date.parse(e.starts_at) <= now && now <= Date.parse(e.ends_at)) h *= 1 - e.time_cut / 100; });
  return `A 10 h upgrade now shows ${fxHours(h)}`;
}
// mark 223704 #1: tiers last one season, which turns over 08:00 UTC on the 1st (migration 027); the server drops old picks
function resetsOn(now) {
  const d = new Date(Date.parse(now) - 8 * 3600e3);
  return `resets ${new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`;
}
function PassRow({ v, tag, ev, reload }) {
  const [err, setErr] = React.useState("");
  const p = v.pass || {};
  const put = (f, tier) => api("PUT", "/clash/api/modifiers", { tag, facility: f, tier });
  const set = (f, t) => {
    const tier = t === p[f] ? null : t; // mark 081650 #2: one tier lit, tapping it again clears it
    put(f, tier).then(() => f === "lab" && put("pet_house", tier)).then(() => { setErr(""); reload(); }).catch((e) => setErr(String(e.message)));
  };
  // a village set before this: bring the Pet House tier in line with Research once
  React.useEffect(() => {
    if (v.pass && (p.lab || null) !== (p.pet_house || null)) put("pet_house", p.lab || null).then(reload).catch(() => {});
  }, [tag, p.lab, p.pet_house]);
  return (
    <div className="cx-gold">
      <span className="cx-gp"><b>Gold Pass</b><i>{resetsOn(v.now)}</i></span>
      {PERKS.map(([f, nm]) => (
        <span key={f} className="cx-pk"><em>{nm}</em>
          <span className="cx-pips">{TIERS.map((t) => (
            <button key={t} type="button" className={`cx-pip${p[f] === t ? " on" : ""}`} aria-label={`${nm} tier ${t} percent`} aria-pressed={p[f] === t} onClick={() => set(f, t)}>{t}</button>
          ))}</span>
        </span>
      ))}
      {err && <span className="cx-pass-err" role="alert">{err}</span>}
      <span className="cx-fx">{effectLine(p.builder, ev, Date.parse(v.now))}</span>
    </div>
  );
}

function Band({ v, tag, ev, reload }) {
  const a = v.account, now = Date.parse(v.now);
  const left = v.structures.reduce((n, s) => (s.facility && s.level < s.max ? n + (s.max - s.level) * s.cnt : n), 0);
  const done = (u) => Date.parse(u.proj || u.finishes_at); // a recurring helper's projected finish, every use counted (2026-11-23)
  const next = v.upgrades.reduce((a, u) => (!a || done(u) < done(a) ? u : a), null);
  const busy = v.upgrades.filter((u) => u.facility === "builder" && !u.extra).length;
  const th = v.structures.find((s) => s.category === "town-hall");
  return (
    <section className="cx-band">
      <img className="cx-th" src={thIcon(a.th_level)} alt={`Town Hall ${a.th_level}`} />
      <div className="cx-id"><p className="k">Clash of Clans</p><h2>Town Hall {a.th_level}</h2>{th && <p className="cx-thn">{th.level >= th.max ? "maxed" : th.next ? `next ${num(th.next.cost)}${th.next.secs ? ` · ${dur(th.next.secs)}` : ""}` : `to ${th.max}`}</p>}<p>{a.name || a.tag}</p></div>
      <div className="cx-n">
        <div><p>Builders</p><b>{busy} / {v.builders}</b><span>busy</span></div>
        <div><p>Next done</p><b>{next ? dur((done(next) - now) / 1000) : "None"}</b><span>{next ? next.name : "nothing running"}</span></div>
        <div><p>Left to max</p><b>{left}</b><span>levels</span></div>
      </div>
      <PassRow v={v} tag={tag} ev={ev} reload={reload} />
    </section>
  );
}

function Paste({ onDone, add }) {
  const [open, setOpen] = React.useState(false);
  const [text, setText] = React.useState("");
  const [msg, setMsg] = React.useState(null);
  const send = (t) => api("POST", "/clash/api/paste", { text: t })
    // 2026-11-23: names the paste carries that nothing reads, in red, so a new game key is seen on its first paste
    .then((r) => { const un = r.unread || [];
      setMsg({ ok: !un.length, t: `Applied: ${r.added} added, ${r.changed} changed, ${r.kept_unknown} kept unknown.${un.length ? ` Not read: ${un.join(", ")}.` : ""}` }); setText(""); setOpen(false); onDone(r.tag);
      document.dispatchEvent(new Event("hub:notify")); }) // mark 045815 #1: the paste clears stale clash reminders; refresh the bell now
    .catch((e) => setMsg({ ok: false, t: String(e.message) }));
  // mark 043219 #1: one press reads the copied export and applies it; the box is only the fallback when the
  // browser will not hand over the clipboard (no permission, or a non-secure origin)
  const press = () => {
    if (open) return setOpen(false);
    setMsg(null);
    (navigator.clipboard?.readText ? navigator.clipboard.readText() : Promise.reject())
      .then((t) => t.trim() ? send(t) : setMsg({ ok: false, t: "Clipboard is empty. Copy the export in game first." }))
      .catch(() => setOpen(true));
  };
  return (
    <React.Fragment>
      <button type="button" className={add ? "hub-btn" : "hub-btn hub-btn--accent cx-paste-ico"} onClick={press} title={open ? "Close" : add ? "Add village" : "Paste export: reads the village export you copied in game"} aria-label={open ? "Close" : add ? "Add village" : "Paste export"}>
        {/* mark 082915 #3: a clipboard symbol at the left of the village cards */}
        {open ? "\u2715" : add ? "+ Add village" : <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="6" y="4" width="12" height="17" rx="2" /><path d="M9 4.5h6V7H9z" /><path d="M9 12h6M9 16h4" /></svg>}
      </button>
      {msg && !open && <span className={`cx-msg${msg.ok ? "" : " err"}`}>{msg.t}</span>}
      {open && (
        <div className="cx-box" style={{ flexBasis: "100%" }}>
          {add && <p className="cx-msg">Switch to the other village in game, then Settings, More Settings, Data Export, Copy. Paste it here; it gets its own tab.</p>}
          <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste the village export JSON here" aria-label="Village export" />
          <div className="row">
            <button type="button" className="hub-btn" disabled={!text.trim()} onClick={() => send(text)}>Apply</button>
            {msg && <span className={`cx-msg${msg.ok ? "" : " err"}`}>{msg.t}</span>}
          </div>
        </div>
      )}
    </React.Fragment>
  );
}

const RES = { Gold: "g", Elixir: "e", "Dark Elixir": "de" };
const resCls = (r) => `res-${RES[r] || "x"}`;
const H = 3600, D = 86400;
const SPAN_MIN = 2 * H, SPAN_MAX = 60 * D;
const STEPS = [H, 3 * H, 6 * H, 12 * H, D, 2 * D, 7 * D, 14 * D];

function num(n) {
  // one decimal under 100M (2026-11-16: a 19.2M Gold Pass cost read as 19M); + drops a trailing .0
  return n >= 1e6 ? `${+(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n);
}

function tickLabel(t, step) {
  const d = new Date(t);
  if (step >= D) return step >= 7 * D ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : d.toLocaleDateString("en-US", { weekday: "short" });
  const hr = d.toLocaleTimeString("en-US", { hour: "numeric" });
  return d.getHours() < step / H ? `${d.toLocaleDateString("en-US", { weekday: "short" })} ${hr}` : hr;
}

// Mark 2026-11-10 #5: queued upgrades are planned bars after the lane that frees first. Mark 2026-11-11-045146:
// drag.jsx drags a bar or upgrade card onto any row and pins it there, after the bar it lands on. A bar whose lane is free turns into Start.
// Goblin Builder / Researcher hire price (Clash wiki "Goblin Workers"): 40 gems per day of the level's build
// time, 1 per 36 min rounded down, never under 10; a wall (no build time) is the 10 floor
const goblinGems = (secs) => Math.max(10, Math.floor((secs || 0) / 2160));
// builder lock (2026-11-16): a running timer sits on its stored row (`slot`, as db.schedule places it), not on its
// finish order; one without a slot, or a duplicate, takes the lowest empty row. Returns a sparse array by row.
const bySlot = (us) => {
  const r = [], rest = [];
  us.forEach((u) => { (Number.isInteger(u.slot) && !r[u.slot] ? (r[u.slot] = u) : rest.push(u)); });
  rest.forEach((u) => { let i = 0; while (r[i]) i++; r[i] = u; });
  return r;
};

const CLUSTER_PX = 64; // a queued bar narrower than this folds into a cluster with its short neighbours
const HOVER = window.matchMedia("(hover: hover)").matches; // touch has no hover: a first tap on a Hammer/Book sliver opens its callout, a second acts
// the fullest label step that fits the bar whole (data-steps, fullest first); CSS hides the parts per data-fit
// A Hammer/Book callout stays on screen: on a phone the track is narrower than the callout, so it shifts by --dx
// (the arrow shifts back to keep pointing at its sliver). Measured while hidden too, so it never side-scrolls the page.
function clampTip(el) {
  el.style.removeProperty("--dx");
  const r = el.getBoundingClientRect(), vw = document.documentElement.clientWidth;
  const dx = r.right > vw - 8 ? vw - 8 - r.right : r.left < 8 ? 8 - r.left : 0;
  if (dx) el.style.setProperty("--dx", `${Math.round(dx)}px`);
}
function fitBar(el) {
  const lbl = el.querySelector(".cx-lbl"), steps = (el.dataset.steps || "full").split(" ");
  for (const s of steps) { el.dataset.fit = s; if (!lbl || lbl.offsetWidth <= el.clientWidth && lbl.scrollWidth <= lbl.clientWidth + 1) return; } // scrollWidth: a full-width label (running bar) overflows inside itself
}

function Lane({ name, ico, u, qs = [], now, t0 = now, span, sel, onPick, q, fac, li = 0, gems, gap = "free" }) {
  // mark 062119 #1: t0 is the left edge once he drags the timeline later; `left` stays time from now
  const fin = u && (u.proj || u.finishes_at); // mark 043645 #1: a recurring helper's projected finish draws the bar
  const left = u ? Math.max(0, (Date.parse(fin) - now) / 1000) : 0;
  const pct = u ? Math.min(100, Math.max(0, (Date.parse(fin) - t0) / 10 / span)) : 0; // ponytail: no minimum width, a sliver grows when zoomed in
  const at = (t) => (100 * (Date.parse(t) - t0)) / 1000 / span;
  const vis = qs.filter((x) => at(x.start) < 100 && (at(x.end) > 0 || (x.instant && at(x.start) >= 0))); // a zero-length marker at the left edge still shows // 2026-11-12: no "+N later" chip, he asked it gone
  // Workbench pick "Cluster chip" (clash-gantt-zoomout): bars under CLUSTER_PX wide that sit back to back fold into one
  // chip spanning them: their icons and the count, tap zooms in. It sits at bar level, so Hammer/Book markers stay on top.
  const tref = React.useRef(null), [tw, setTw] = React.useState(0);
  React.useLayoutEffect(() => { const el = tref.current; if (!el) return; const ro = new ResizeObserver(() => setTw(el.clientWidth)); ro.observe(el); return () => ro.disconnect(); }, []);
  React.useLayoutEffect(() => { tref.current?.querySelectorAll(".cx-q, .cx-qc, .cx-blk").forEach(fitBar); tref.current.querySelectorAll(".cx-qtip").forEach(clampTip); });
  const [tip, setTip] = React.useState(null); // touch only: the Hammer/Book plan whose callout a first tap opened; a tap anywhere else closes it
  React.useEffect(() => { if (!tip) return; const f = (e) => !e.target.closest(".cx-qi") && setTip(null); document.addEventListener("pointerdown", f); return () => document.removeEventListener("pointerdown", f); }, [tip]);
  const geo = (x) => { const l = Math.max(0, at(x.start)); return { l, w: Math.min(100, at(x.end)) - l }; };
  const parts = [];
  let qi = 0; // mark 235505 #3: Hammer/Book markers in a row sit inside the next bar's start, and that bar's label steps past them
  for (const x of vis) {
    if (x.instant) { parts.push({ x, qi: qi++ }); continue; }
    const g = geo(x), px = (g.w * tw) / 100, last = parts[parts.length - 1];
    const prev = last?.short && (last.many ? last.many[last.many.length - 1] : last.x);
    if (px < CLUSTER_PX && prev && Math.abs(g.l - (geo(prev).l + geo(prev).w)) * tw / 100 < 4) { last.many = last.many || [last.x]; last.many.push(x); }
    else parts.push({ x, short: px < CLUSTER_PX, qi });
    qi = 0;
  }
  return (
    <div className="cx-lane">
      <span className="cx-ln">{ico && <Ico f={ico} cls="cx-ico-xs" />}{name}</span>
      <div className="cx-track" ref={tref} data-fac={fac} data-lane={li}>
        {u && pct > 0 ? (
          <button type="button" className={`cx-blk ${resCls(u.resource)}${sel === u.id ? " sel" : ""}`} data-steps="full lv time t none" onClick={() => onPick(u)}
            style={qs.length ? { right: `${100 - pct}%` } : null /* the queue follows it, so the bar ends at its finish */}
            title={`${u.name} ${lvl(u.from_level + 1, u.sc_base)}, ${dur(left)} left. Edit finish time or undo`}>
            <i className="cx-fill" style={{ width: qs.length ? "100%" : `${pct}%` }} />
            <span className="cx-lbl"><Ico f={u.icon} cls="cx-ico-sm" /><b>{u.name} {lvl(u.from_level + 1, u.sc_base)}</b><span className="cx-lv">{lvl(u.from_level + 1, u.sc_base)}</span><em>{dur(left)}{gems ? ` · ${gems} gems` : ""}{pct >= 100 ? " ›" : ""}</em></span>
          </button>
        ) : !u && !qs.length && <i className="cx-gap">{gap}</i>}
        {u && <button type="button" className="cx-clr" /* mark 082958 #1: stays when the timeline is dragged past the bar */ title={`Clear ${u.name}: frees this lane`} aria-label={`Clear ${u.name}`}
          onClick={(e) => { e.stopPropagation(); q.clear(u); }}>Clear</button>}
        {parts.map(({ x, many, short, qi }) => {
          // mark 061744 #1: no minimum width, so bars never overlap; fitBar picks the fullest label that fits whole
          const ready = Date.parse(x.start) <= now, { l, w } = geo(x);
          if (many) {
            const z = many[many.length - 1], r = geo(z), icons = [...new Set(many.map((m) => m.icon))].slice(0, 3);
            return (
              <button type="button" key={`c${x.id}`} data-steps="full ico" className={`hub-btn cx-qc ${resCls(x.resource)}`}
                style={{ left: `${l}%`, width: `${r.l + r.w - l}%` }} onClick={() => q.zoomIn()}
                title={`${many.map((m) => `${m.name} ${lvl(m.from_level + 1, m.sc_base)}`).join(", ")}. Tap to zoom in`}>
                <span className="cx-lbl"><span className="cx-qstack">{icons.map((f) => <Ico key={f} f={f} />)}</span><b>{many.length}</b></span>
              </button>
            );
          }
          if (x.instant) { // Hammer or Book plan: takes no time, so no bar. Workbench pick 2026-11-23 "Sliver with a callout above"
            // (clash-instant-plan-lane, mark 235505 #3): a sliver on the seam; hover, focus or a first tap lifts a callout above the row.
            // No title: the Hub's hover tooltip would cover the callout.
            const k = x.instant === "hammer" ? "Hammer" : "Book", nm = `${x.name} ${lvl(x.from_level + 1, x.sc_base)}`, act = x.instant === "hammer" ? "mark it Done" : "Start";
            const open = tip === x.id, go = () => { setTip(null); x.instant === "hammer" ? q.done(x) : q.start(x); }; // as the Planner overview rows: Hammer is Done, Book is Start
            return <button type="button" key={x.id} data-qid={x.id} className={`hub-btn cx-qi ${resCls(x.resource)}${open ? " open" : ""}${l > 55 ? " flip" : ""}`}
              style={{ left: `${l}%`, "--qi": qi }} aria-label={`${k} plan: ${nm}, done at once when its turn comes. ${act}`} onClick={() => (HOVER || open ? go() : setTip(x.id))}>
              <span className="cx-qtip"><img src={vqArt(x.category, x.instant)} alt="" /><span><b>{nm} · {k}</b>
                <small>{ready ? "Now" : `In ${dur((Date.parse(x.start) - now) / 1000)}`}, {open ? "tap again" : "tap"} to {act}</small></span></span></button>;
          }
          return (
            <div key={x.id} data-qid={x.id} data-steps={short ? "lv ico none" : "full lv ico none"} role="button" tabIndex={0} className={`cx-q ${resCls(x.resource)}${ready ? " ready" : ""}${qi ? " has-qi" : ""}`}
              style={{ left: `${l}%`, width: `${w}%`, "--qn": qi }}
              onClick={() => q.start(x)} onKeyDown={(e) => e.key === "Enter" && q.start(x)}
              title={`${x.name} ${lvl(x.from_level + 1, x.sc_base)}${ready ? ": lane is free, tap to Start once you start it in game" : `, queued, planned to start in ${dur((Date.parse(x.start) - now) / 1000)}. Tap to Start it now (Undo is on the running bar), drag onto any row to move it`}`}>
              <span className="cx-lbl"><Ico f={x.icon} cls="cx-ico-sm" /><b>{x.name} {lvl(x.from_level + 1, x.sc_base)}</b><span className="cx-lv">{lvl(x.from_level + 1, x.sc_base)}</span>{ready && <em>Start</em>}</span>
              {/* mark 061540 #1: remove sits at the bar's right end */}
              <button type="button" className="cx-qx" aria-label={`Remove ${x.name} from the queue`} title="Remove from queue"
                onClick={(e) => { e.stopPropagation(); q.remove(x); }}>×</button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// mark 2026-11-13-020703 #3: the queued upgrades in start order, one row per group, each with its cost
// mark 090003 #1: chips act like the timeline bars: tap to view it on the timeline, x removes it, and Start
// shows only on a chip whose lane is free now (an item still waiting on a builder or an earlier level has none)
// mark 080238 #1: the page clock between 60 s refreshes. v.now is the server's time at the last load; add the time
// since then and re-render every 5 s, so a chip whose lane frees up gets its Start button without a reload.
function useNow(v) {
  const base = React.useRef({ v: v.now, at: Date.now() });
  if (base.current.v !== v.now) base.current = { v: v.now, at: Date.now() };
  const [, tick] = React.useState(0);
  React.useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 5000); return () => clearInterval(t); }, []);
  return Date.parse(v.now) + (Date.now() - base.current.at);
}

const TICK = <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>;
const XMARK = <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>;

function UpNext({ v, tag, reload, fail }) {
  const now = useNow(v);
  // mark 082806 #1 pick C + note: one yellow tick per chip; a tap grows it into Complete and Remove side by side, a confirm
  const [act, setAct] = React.useState(null);
  React.useEffect(() => { if (!act) return; const off = () => setAct(null), k = (e) => e.key === "Escape" && off();
    const t = setTimeout(() => { document.addEventListener("click", off); document.addEventListener("keydown", k); }); // after the opening click
    return () => { clearTimeout(t); document.removeEventListener("click", off); document.removeEventListener("keydown", k); }; }, [act]);
  // the time on a chip is how long until it must start, not its build length (mark 031749 #1); 2 days ahead, one line of 8 equal chips (builders, lab and pets together, soonest first), his send-back
  const xs = (v.queue || []).filter((x) => Date.parse(x.start) < now + 2 * 864e5).sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).slice(0, 8);
  if (!xs.length) return null;
  const start = (x) => api("POST", "/clash/api/start", { tag, data_id: x.data_id, from_level: x.from_level, queue_id: x.id }).then(reload).catch(fail);
  const remove = (x) => api("POST", "/clash/api/queue/remove", { id: x.id }).then(reload).catch(fail);
  const done = (x) => api("POST", "/clash/api/queue/complete", { id: x.id }).then(() => { hammerSpent(x); return reload(); }).catch(fail); // mark 082806 #1
  const view = (x) => window.dispatchEvent(new CustomEvent("cx-view", { detail: x }));
  // mark 223241 #3: the start time is a box he types into ("start it when my last CWL attack is done"); it holds the
  // item until then even with its lane free, and clearing the box drops the plan
  const [edit, setEdit] = React.useState(null);
  const local = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
  const setAt = (x, val) => {
    setEdit(null);
    if (val === local(Date.parse(x.start)) && x.start_at) return;  // unchanged
    if (!val && !x.start_at) return;
    api("POST", "/clash/api/queue/start_at", { tag, id: x.id, at: val ? new Date(val).toISOString() : null }).then(reload).catch(fail);
  };
  return (
    <section className="cx-slab cx-upn">
      <div className="cx-hd"><h3>Queue</h3></div>
      <div className="cx-un-row">
        {xs.map((x) => {
          const ready = Date.parse(x.start) <= now, nm = `${x.name} ${lvl(x.from_level + 1, x.sc_base)}`;
          return (
            <div className={`cx-un${ready ? " ready" : ""}`} key={x.id} role="button" tabIndex={0}
              onClick={() => view(x)} onKeyDown={(e) => e.key === "Enter" && view(x)}
              title={`${nm + (ready ? ": lane is free. Start it once you start it in game" : `, waiting: starts in ${dur((Date.parse(x.start) - now) / 1000)}`)}. Tap to see it on the timeline`}>
              <Ico f={x.icon} cls="cx-ico-sm" />
              <span><b>{x.name} {lvl(x.from_level + 1, x.sc_base)}</b>
                {/* mark 095357 #1: a Hammer plan costs nothing, so its cost is struck and named, as on the builder rows */}
                <small><span className={x.instant === "hammer" ? "cx-un-free" : ""}><i className={`cx-r cx-r-${RES[x.resource] || "x"}`} /><s>{num(x.cost)}</s></span>{x.instant === "hammer" && <span>hammer</span>}
                  {edit === x.id
                    ? <input type="datetime-local" className="cx-un-at" autoFocus defaultValue={local(Date.parse(x.start))} aria-label={`Start ${nm} at`}
                        onClick={(e) => e.stopPropagation()} onBlur={(e) => !e.target.dataset.done && setAt(x, e.target.value)}
                        onKeyDown={(e) => { e.stopPropagation(); if (e.key !== "Enter" && e.key !== "Escape") return;
                          e.target.dataset.done = "1"; e.key === "Enter" ? setAt(x, e.target.value) : setEdit(null); }} />
                    : <button type="button" className={`hub-btn cx-un-when${x.start_at ? " is-set" : ""}`} onClick={(e) => { e.stopPropagation(); setEdit(x.id); }}
                        title={x.start_at ? `Planned start ${new Date(x.start_at).toLocaleString()}. Click to change; clear the box to drop it` : "Click to plan when it starts"}>
                        {ready ? "start now" : x.start_at ? `starts ${new Date(x.start_at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}` : `start in ${dur((Date.parse(x.start) - now) / 1000)}`}</button>}</small></span>
              {ready && (x.instant === "hammer"
                ? <button type="button" className="hub-btn cx-un-go" title={`Done: ${nm} is finished in game, level it up`} onClick={(e) => { e.stopPropagation(); done(x); }}>Done</button>
                : <button type="button" className="hub-btn cx-un-go" onClick={(e) => { e.stopPropagation(); start(x); }}>Start</button>)}
              <span className={`cx-qa${act === x.id ? " open" : ""}`} onClick={(e) => e.stopPropagation()}>
                {act === x.id ? <>
                  <button type="button" className="cx-qa-ok" aria-label={`Complete ${nm}`} title={`Complete: ${nm} is done, level it up`} onClick={() => { setAct(null); done(x); }}>{TICK}</button>
                  <button type="button" className="cx-qa-rm" aria-label={`Remove ${nm} from the queue`} title="Remove from queue" onClick={() => { setAct(null); remove(x); }}>{XMARK}</button>
                </> : <button type="button" className="cx-qa-ok" aria-label={`Complete or remove ${nm}`} title="Complete or remove" onClick={() => setAct(x.id)}>{TICK}</button>}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// Workbench pick 2026-11-16 (clash-vertical-queue-columns, D "Tabs by group"): the queue as one column per builder, Lab, Pet House
// and goblin, grouped under tabs. Hammer and Book are plans (flags on the queue item), never writes to the game.
const clock = (iso) => new Date(iso).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
const vqLS = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } }; // blocked storage: the section just opens closed
const vqSet = (k, x) => { try { localStorage.setItem(k, x); } catch { /* cosmetic */ } };
// the magic item that fits the category: Heroes for heroes and pets, Fighting for troops and sieges, Spells, else Building
// which Hammer / Book an upgrade takes (wiki Magic Items/List: Heroes = hero and pet, Fighting = troop and siege machine;
// guardians take Fighting, his word 2026-11-16, the wiki has no line on them yet); everything else is Building
const VQ_ART = { hero: "heroes", pet: "heroes", troop: "fighting", "siege-machine": "fighting", guardian: "fighting", spell: "spells" };
const vqArt = (cat, k) => `/clash/static/icons/i-${k}-${VQ_ART[cat] || "building"}.png`;
const VQ_TABS = [["b", "Builders", (c) => c.fac === "builder" && !c.goblin], ["l", "Lab", (c) => c.fac === "lab" && !c.goblin],
  ["p", "Pets", (c) => c.fac === "pet_house"], ["g", "Goblins", (c) => c.goblin]];

function VQAdd({ col, v, tag, reload, fail }) {
  const [open, setOpen] = React.useState(false);
  const [f, setF] = React.useState({ id: 0, from: null, to: null }); // null: follow the item's current level
  // what this facility can still upgrade: one entry per item at its lowest level (the wall already counts queued levels ahead), heroes first
  const pool = React.useMemo(() => {
    const m = new Map();
    (v.wall || []).filter((t) => t.facility === col.fac && t.next && t.level < t.max).forEach((t) => { const o = m.get(t.data_id); if (!o || t.level < o.level) m.set(t.data_id, t); });
    return [...m.values()].sort((a, b) => (b.category === "hero") - (a.category === "hero") || a.name.localeCompare(b.name));
  }, [v.wall, col.fac]);
  if (!pool.length) return null;
  if (!open) return <button type="button" className="hub-btn vq-add" onClick={() => setOpen(true)}>+ Add levels</button>;
  const it = pool.find((t) => t.data_id === f.id) || pool[0], mine = f.id === it.data_id;
  const from = mine && f.from !== null ? f.from : it.level, to = mine && f.to !== null ? f.to : Math.min(it.max, it.level + 2);
  const pick = (id) => setF({ id, from: null, to: null });
  const ok = to > from && to - from <= 20 && to <= it.max;
  const go = () => api("POST", "/clash/api/queue/multi", { tag, data_id: it.data_id, from_level: from, to_level: to, lane: col.lane })
    .then(() => { setOpen(false); setF({ id: it.data_id, from: null, to: null }); return reload(); }).catch(fail);
  return (
    <div className="vq-form">
      <select aria-label="Item" value={it.data_id} onChange={(e) => pick(+e.target.value)}>{pool.map((t) => <option key={t.data_id} value={t.data_id}>{t.name}</option>)}</select>
      <span>levels</span>
      <input className="vq-num" type="number" min="0" max={it.max} value={from} aria-label="From level" onChange={(e) => setF({ id: it.data_id, from: +e.target.value || 0, to })} />
      <span>to</span>
      <input className="vq-num" type="number" min="1" max={it.max} value={to} aria-label="To level" onChange={(e) => setF({ id: it.data_id, from, to: +e.target.value || 0 })} />
      <button type="button" className="hub-btn vq-go" disabled={!ok} onClick={go}>Queue</button>
      <button type="button" className="hub-btn vq-rm" aria-label="Cancel" onClick={() => setOpen(false)}>×</button>
    </div>
  );
}

function VQueue({ v, tag, reload, fail }) {
  const now = useNow(v);
  const [open, setOpen] = React.useState(() => vqLS("cx-vq-open", "0") === "1");
  const [tab, setTab] = React.useState(() => vqLS("cx-vq-tab", "b"));
  const fold = () => { vqSet("cx-vq-open", open ? "0" : "1"); setOpen(!open); };
  const pickTab = (k) => { vqSet("cx-vq-tab", k); setTab(k); };
  const mark = (x, kind) => api("POST", "/clash/api/queue/instant", { tag, id: x.id, kind: x.instant === kind ? null : kind }).then(reload).catch(fail);
  const start = (x) => api("POST", "/clash/api/start", { tag, data_id: x.data_id, from_level: x.from_level, queue_id: x.id }).then(reload).catch(fail);
  const remove = (x) => api("POST", "/clash/api/queue/remove", { id: x.id }).then(reload).catch(fail);
  const done = (x) => api("POST", "/clash/api/queue/complete", { id: x.id }).then(() => { hammerSpent(x); return reload(); }).catch(fail);
  const q = v.queue || [];
  // columns are the lanes the schedule draws; a running timer sits on its stored row, as the Timeline rows do
  const ends = (u) => Date.parse(u.proj || u.finishes_at);
  const run = (f) => bySlot(v.upgrades.filter((u) => u.facility === f && !u.extra));
  const gob = (f) => v.upgrades.find((u) => u.extra && u.facility === f);
  const lanes = Math.max(v.builders, run("builder").length, ...q.filter((x) => x.facility === "builder" && !x.goblin).map((x) => x.lane + 1));
  const mk = (name, ico, fac, lane, busy, goblin) => ({ key: fac + lane + (goblin ? "g" : ""), name, ico, fac, lane, goblin, busy,
    cards: q.filter((x) => x.facility === fac && x.lane === lane).sort((a, b) => a.seq - b.seq) });
  const cols = [...Array.from({ length: lanes }, (_, i) => mk(`Builder ${i + 1}`, "i-builder.png", "builder", i, run("builder")[i])),
    mk("Lab", "i-laboratory-14.png", "lab", 0, run("lab")[0]), mk("Pet House", "i-pet-house-12.png", "pet_house", 0, run("pet_house")[0]),
    mk("Goblin Builder", "i-goblin-builder.png", "builder", "g", gob("builder"), true), mk("Goblin Researcher", "i-goblin-builder.png", "lab", "g", gob("lab"), true)];
  const total = cols.reduce((n, c) => n + c.cards.length, 0);
  const sel = VQ_TABS.find((t) => t[0] === tab) || VQ_TABS[0], show = cols.filter(sel[2]);
  const busyLine = (c) => c.busy ? `${c.busy.name} ${lvl(c.busy.from_level + 1, c.busy.sc_base)}, ${dur((ends(c.busy) - now) / 1000)} left`
    : c.goblin ? "free, 40 gems a day" : "free now";
  // 2026-11-16: drag a card onto another card to take its slot, or onto a column's empty space to go last. Same pins as the
  // Timeline drag (PUT /queue/order with pin); goblin items hold no row, so they do not drag, and a column only takes its own facility.
  const [drag, setDrag] = React.useState(null), [over, setOver] = React.useState(null);
  const [menu, setMenu] = React.useState(null); // the card whose Hammer / Book menu is open
  React.useEffect(() => {
    if (menu === null) return;
    const off = (e) => { if (!e.target.closest?.(".vq-plan")) setMenu(null); };
    const esc = (e) => { if (e.key === "Escape") setMenu(null); };
    document.addEventListener("pointerdown", off); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", off); document.removeEventListener("keydown", esc); };
  }, [menu]);
  // mark 110228 #1: click a card to select it, shift-click to select every card between it and the last click.
  // A drag of a selected card carries the whole selection (its own facility's cards, in order); Esc clears.
  const [picked, setPicked] = React.useState(() => new Set()), anchor = React.useRef(null);
  const flat = show.flatMap((c) => c.cards), chosen = flat.filter((y) => picked.has(y.id));
  const pick = (e, x) => {
    if (e.target.closest("button, .vq-pop")) return;
    const n = new Set(picked), at = flat.findIndex((y) => y.id === anchor.current);
    if (e.shiftKey && at >= 0) {
      const me = flat.findIndex((y) => y.id === x.id);
      flat.slice(Math.min(at, me), Math.max(at, me) + 1).forEach((y) => { n.add(y.id); });
    } else { n.has(x.id) ? n.delete(x.id) : n.add(x.id); anchor.current = x.id; }
    setPicked(n);
  };
  React.useEffect(() => {
    if (!picked.size) return;
    const esc = (e) => { if (e.key === "Escape") setPicked(new Set()); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [picked]);
  const dropRemove = () => Promise.all(chosen.map((x) => api("POST", "/clash/api/queue/remove", { id: x.id })))
    .then(() => { setPicked(new Set()); return reload(); }).catch(fail);
  const canDrop = (c) => drag && !c.goblin && c.fac === drag.facility;
  const drop = (c, before) => {
    const x = drag; setDrag(null); setOver(null);
    if (!x || !canDrop(c)) return;
    const g = picked.has(x.id) ? chosen.filter((y) => y.facility === x.facility && !y.goblin) : [x], gid = new Set(g.map((y) => y.id));
    if (before && gid.has(before.id)) return; // dropped on itself or its own selection: nothing to move
    const rest = c.cards.filter((y) => !gid.has(y.id)), at = before ? rest.findIndex((y) => y.id === before.id) : rest.length;
    const prev = rest[at - 1];
    const pins = g.map((y, i) => i ? { id: y.id, after: g[i - 1].id } : prev ? { id: y.id, after: prev.id } : { id: y.id, lane: c.lane });
    const ids = q.map((y) => y.id).filter((i) => !gid.has(i)).concat(g.map((y) => y.id));
    api("PUT", "/clash/api/queue/order", { tag, ids, pins }).then(reload).catch(fail);
  };
  const dz = (c, before) => ({ // drop-target props
    onDragOver: (e) => { if (!canDrop(c)) return; e.preventDefault(); e.stopPropagation(); setOver(before ? before.id : c.key); },
    onDrop: (e) => { e.preventDefault(); e.stopPropagation(); drop(c, before); } });
  const row = (c) => (x, i) => {
    const hammer = x.instant === "hammer", art = !x.goblin, nm = `${x.name} ${lvl(x.from_level + 1, x.sc_base)}`, ready = Date.parse(x.start) <= now;
    return (
      // biome-ignore lint/a11y/useAriaPropsSupportedByRole: multi-select row state; role="option" would forbid the buttons nested in the row
      <div className={`d-row${x.instant ? " is-inst" : ""}${picked.has(x.id) ? " is-sel" : ""}${drag && (drag.id === x.id || (picked.has(drag.id) && picked.has(x.id))) ? " is-drag" : ""}${over === x.id ? " is-over" : ""}`} key={x.id}
        aria-selected={picked.has(x.id)} onClick={(e) => pick(e, x)}
        draggable={!x.goblin} title={x.goblin ? undefined : "Click to select, Shift-click to select a run, drag to move"} {...dz(c, x)}
        onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(x.id)); setDrag(x); }}
        onDragEnd={() => { setDrag(null); setOver(null); }}>
        <span className="d-n vq-faint">{i + 1}</span>
        <Ico f={x.icon} cls="vq-ico" />
        <b>{x.name} <span className="vq-dim">Lv {lvl(x.from_level + 1, x.sc_base)}</span></b>
        <span className="d-c"><span className={hammer ? "vq-strike" : ""}><i className={`cx-r cx-r-${RES[x.resource] || "x"}`} />{num(x.cost)}</span></span>
        <span className="d-l vq-num">{x.instant
          ? <span><span className="vq-zero">0m</span><small className="vq-gems"><s>{dur(x.plan_secs)}</s></small></span> /* mark 235505 #1: the struck time on its own line, so it stays in Length */
          : <span>{dur(x.secs)}{!!x.goblin && <small className="vq-gems">{goblinGems(x.secs)} gems</small>}</span>}</span>
        <span className="d-t vq-faint vq-num">{clock(x.end)}</span>
        <span className="vq-acts">
          {/* Option approved 2026-11-16: Hammer and Book behind one plan button, so a column fits in 590px (two side by side at 1280) */}
          {art && <span className="vq-plan">
            <button type="button" className={`hub-btn vq-mi${x.instant ? " on" : ""}`} aria-haspopup="true" aria-expanded={menu === x.id}
              title={x.instant ? `${x.instant} planned: tap to change` : "Plan a Hammer or Book"} onClick={() => setMenu(menu === x.id ? null : x.id)}>
              {/* mark 071223 #1: unplanned, it shows both Hammer and Book, so it reads as the choice it opens */}
              {x.instant ? <img src={vqArt(x.category, x.instant)} alt={x.instant} />
                : <span className="vq-both"><img src={vqArt(x.category, "hammer")} alt="" /><img src={vqArt(x.category, "book")} alt="Plan a Hammer or Book" /></span>}</button>
            {menu === x.id && <span className="vq-pop" role="menu">
              {["hammer", "book"].map((k) => <button type="button" role="menuitemcheckbox" key={k} aria-checked={x.instant === k} className={`hub-btn${x.instant === k ? " on" : ""}`}
                onClick={() => { setMenu(null); mark(x, k); }}><img src={vqArt(x.category, k)} alt="" />
                <span><b>{k === "hammer" ? "Hammer" : "Book"}</b>{x.instant === k ? "planned, tap to take off" : k === "hammer" ? "no time, no cost" : "no time, still pay the cost"}</span></button>)}
            </span>}</span>}
          {hammer ? <button type="button" className="hub-btn vq-st" title={`Done: ${nm} is finished in game, level it up`} onClick={() => done(x)}>Done</button>
            : ready && <button type="button" className="hub-btn vq-st" title="Start it once you start it in game" onClick={() => start(x)}>Start</button>}
          <button type="button" className="hub-btn vq-rm" title="Remove from queue" aria-label={`Remove ${nm}`} onClick={() => remove(x)}>×</button>
        </span>
      </div>
    );
  };
  return (
    <section className="cx-slab vqx">
      <div className="vq-hd"><button type="button" className="hub-btn vq-fold" aria-expanded={open} onClick={fold}><span className="vq-chev">›</span>Planner overview
        <span className="vq-sub">{total} queued</span></button>
        {open && chosen.length > 0 && <span className="vq-selbar" role="status"><b>{chosen.length} selected</b>
          <button type="button" className="hub-btn" onClick={dropRemove}>Remove</button>
          <button type="button" className="hub-btn" onClick={() => setPicked(new Set())}>Clear</button></span>}</div>
      {open && <>
        <div className="d-tabs" role="tablist">{VQ_TABS.map(([k, nm, f]) => (
          <button type="button" role="tab" key={k} className={k === sel[0] ? "sel" : ""} aria-selected={k === sel[0]} onClick={() => pickTab(k)}>{nm}<span>{cols.filter(f).reduce((n, c) => n + c.cards.length, 0)}</span></button>))}</div>
        <div className="d-cols">{show.map((c) => (
          <div className={`d-col${over === c.key ? " is-over" : ""}`} key={c.key} {...dz(c, null)}>
            <div className="d-hd"><Ico f={c.ico} cls="vq-ico" /><div><b>{c.name}</b><span className="vq-dim">{busyLine(c)}</span></div>
</div>{/* mark 071223 #2: header Book removed, his "remove" */}
            {c.cards.length > 0 && <div className="d-cap" aria-hidden="true"><span>Cost</span><span>Length</span><span>Ends</span></div>}
            {c.cards.length ? c.cards.map(row(c)) :<p className="vq-faint d-empty">Nothing queued</p>}
            <VQAdd col={c} v={v} tag={tag} reload={reload} fail={fail} />
          </div>))}</div>
      </>}
    </section>
  );
}

const LOCK = <svg className="cx-lk" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><rect x="2" y="5.5" width="8" height="5.5" rx="1.5" fill="currentColor" /><path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>;
const EV_CLS = { event: "cx-ev-j", "clan-games": "cx-ev-cg", cwl: "cx-ev-cwl" };
const evDate = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
// Events are global and automatic (no toggle): spans clip to the visible range, later ones become right-edge text
function EventLane({ ev, t0, span }) {
  const a = t0, z = t0 + span * 1000, bars = [], later = []; let crowd = false;
  ev.forEach((e, i) => {
    if (!e.starts_at || !e.ends_at) { later.push(`${e.name} date unknown`); return; }
    const f = Date.parse(e.starts_at), t = Date.parse(e.ends_at);
    if (t < a) return;
    if (f > z) { if (f - Date.now() <= 30 * 864e5) later.push(`${e.name} ${evDate(e.starts_at)}`); return; } // mark 084553: preview only the next 30 days
    const l = Math.max(0, ((f - a) / (z - a)) * 100), r = Math.min(100, ((t - a) / (z - a)) * 100);
    if (r > 55) crowd = true; // a bar reaches the right end, where the "later" text sits: the text moves into the Events label's tooltip (mark 082915 #1)
    const cuts = [e.time_cut && `-${e.time_cut}% time`, e.cost_cut && `-${e.cost_cut}% cost`].filter(Boolean).join(" · ");
    const fx = cuts || `${evDate(e.starts_at)} to ${evDate(e.ends_at)}`;
    bars.push(
      <span key={i} className={`cx-ev ${EV_CLS[e.kind] || "cx-ev-j"}`} style={{ left: `${l}%`, width: `${r - l}%` }} title={`${e.name}: ${fx}${e.source ? `. From ${e.source}` : ""}`}>
        {LOCK}<b>{e.name}</b><em>{fx}</em>
      </span>
    );
  });
  return (
    <div className="cx-lane cx-evlane">
      <span className="cx-ln" title={crowd && later.length ? `Later: ${later.join(" · ")}` : undefined}>Events</span>
      <div className="cx-track">{bars}{later.length > 0 && !crowd && <span className="cx-evlater">{later.join(" · ")} ›</span>}</div>
    </div>
  );
}

function Timeline({ v, tag, reload, fail, ev = [] }) {
  const now = useNow(v);
  const [pick, setPick] = React.useState(null);
  const [when, setWhen] = React.useState({ d: 0, h: 0, m: 0 }); // time left, mark 072952 #1
  const [span, setSpan] = React.useState(() => (window.matchMedia("(max-width: 640px)").matches ? 2 * D : WEEK)); // phone: a week in ~210px cut every bar to a stub
  const [off, setOff] = React.useState(0); // mark 062119 #1: seconds the view is dragged later than now
  const t0 = now + off * 1000;
  const ref = React.useRef(null);
  const pan = (e) => { // drag empty track sideways; bars and tiles keep their own drag (drag.jsx)
    // mark 084521 #1: the running bar pans too; a press that never moves still selects it (capture waits for a 4px move)
    if (e.button || e.target.closest(".cx-q,.cx-gob") || (e.target.closest("button") && !e.target.closest(".cx-blk"))) return;
    const tr = ref.current.querySelector(".cx-track"), w = tr ? tr.getBoundingClientRect().width : 1, x0 = e.clientX, o0 = off;
    const el = e.currentTarget, onBlk = !!e.target.closest(".cx-blk"); let moved = false;
    if (!onBlk) { el.setPointerCapture(e.pointerId); el.classList.add("panning"); }
    const mv = (m) => {
      if (onBlk && !moved) { if (Math.abs(m.clientX - x0) < 4) return; moved = true; el.setPointerCapture(m.pointerId); el.classList.add("panning"); }
      setOff(Math.max(0, Math.min(SPAN_MAX, o0 - ((m.clientX - x0) / w) * span)));
    };
    const up = () => { el.classList.remove("panning"); el.removeEventListener("pointermove", mv); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up);
      if (moved) el.addEventListener("click", (c) => c.stopPropagation(), { capture: true, once: true }); };
    el.addEventListener("pointermove", mv); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
  };
  const zoom = (f) => setSpan((s) => Math.min(SPAN_MAX, Math.max(SPAN_MIN, s * f)));
  React.useEffect(() => { // mark 090003 #1: a Queue chip tap pans here and flashes its bar
    const go = (e) => {
      const x = e.detail, lead = (Date.parse(x.start) - Date.parse(v.now)) / 1000;
      setOff((o) => (lead >= o && lead < o + span * 0.8 ? o : Math.max(0, Math.min(SPAN_MAX, lead - span * 0.1))));
      ref.current.scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => {
        const bar = ref.current.querySelector(`[data-qid="${x.id}"]`);
        if (bar) { bar.classList.remove("cx-flash"); void bar.offsetWidth; bar.classList.add("cx-flash"); }
      }, 350);
    };
    window.addEventListener("cx-view", go);
    return () => window.removeEventListener("cx-view", go);
  }, [v, span]);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const wheel = (e) => { // 2026-11-11 mark: Shift+scroll zooms, a plain scroll scrolls the page
      if (!e.shiftKey) return;
      const d = e.deltaY || e.deltaX; // Shift turns the wheel sideways in Chrome on Windows
      if (!d) return;
      e.preventDefault(); zoom(d > 0 ? 1.2 : 1 / 1.2);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  const by = (f) => v.upgrades.filter((u) => u.facility === f);
  // the export flags Goblin Builder / Goblin Researcher timers extra: they get their own lanes and never take a builder's
  const b = bySlot(by("builder").filter((u) => !u.extra)), gob = by("builder").filter((u) => u.extra);
  const lab = by("lab").filter((u) => !u.extra), gobLab = by("lab").filter((u) => u.extra);
  const lanes = Math.max(v.builders, b.length);
  const step = STEPS.find((x) => span / x <= 8) || STEPS[STEPS.length - 1];
  const ticks = [<span key="now" style={{ left: 0 }}>{off ? tickLabel(t0, Math.min(step, H)) : "now"}</span>], lines = [];
  const tz = new Date(t0).getTimezoneOffset() * 60; // ticks sit on local midnights and hours, not UTC
  const first = Math.ceil((t0 / 1000 + -tz) / step) * step + tz;
  for (let t = first; t < t0 / 1000 + span; t += step) {
    const x = ((t - t0 / 1000) / span) * 100;
    lines.push(<i key={t} className="cx-vl" style={{ "--x": x / 100 }} />);
    if (x > 6) ticks.push(<span key={t} style={{ left: `${x}%` }}>{tickLabel(t * 1000, step)}</span>);
  }
  const choose = (u) => {
    const s = Math.max(0, Math.round((Date.parse(u.finishes_at) - Date.now()) / 60000));
    setPick(u); setWhen({ d: Math.floor(s / 1440), h: Math.floor((s % 1440) / 60), m: s % 60 });
  };
  const left = (when.d * 1440 + when.h * 60 + when.m) * 60000;
  // 2026-11-14 Workbench pick "Popover at the bar" (mark 072952 #1): three big unit tiles in a popover under the bar
  const part = (k, nm, max) => <label className="cx-tl"><input type="number" min="0" max={max} value={when[k]} aria-label={`${nm} left`}
    onFocus={(e) => e.target.select()} onKeyDown={(e) => e.key === "Enter" && left && post(new Date(Date.now() + left).toISOString())}
    onChange={(e) => setWhen({ ...when, [k]: Math.max(0, Math.min(max, Math.floor(+e.target.value || 0))) })} /><span>{nm}</span></label>;
  const pop = React.useRef(null);
  React.useLayoutEffect(() => { // pin under the picked bar, arrow at the bar's middle (his pick note); follows pan and zoom
    const p = pop.current, g = ref.current, bar = g?.querySelector(".cx-blk.sel");
    if (!p || !bar) return;
    const place = () => {
      const gr = g.getBoundingClientRect(), br = bar.getBoundingClientRect(), w = p.offsetWidth;
      const mid = br.left + br.width / 2 - gr.left, x = Math.max(12, Math.min(gr.width - w - 12, mid - w / 2));
      p.style.top = `${br.bottom - gr.top + 10}px`; p.style.left = `${x}px`;
      p.style.setProperty("--ax", `${Math.max(18, Math.min(w - 18, mid - x))}px`);
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  });
  React.useEffect(() => {
    if (!pick) return;
    if (pop.current) pop.current.scrollIntoView({ block: "nearest", behavior: "smooth" }); // a low bar's popover never opens off screen
    const esc = (e) => e.key === "Escape" && setPick(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [pick]);
  React.useEffect(() => { // a boost or helper moved this timer: never let Save time put the old finish back
    if (!pick) return;
    const u = v.upgrades.find((x) => x.id === pick.id);
    if (!u) setPick(null); else if (u.finishes_at !== pick.finishes_at) choose(u);
  }, [v]);
  const post = (iso) => api("POST", "/clash/api/finish", { id: pick.id, finishes_at: iso }).then(() => { setPick(null); reload(); }).catch(fail);
  const undo = () => api("POST", "/clash/api/undo", { id: pick.id }).then(() => { setPick(null); reload(); }).catch(fail);
  const setB = (n) => api("PUT", "/clash/api/builders", { tag, builders: n }).then(reload).catch(fail);
  const sel = pick ? pick.id : null;
  const queue = v.queue || [];
  const [gobOpen, setGobOpen] = React.useState(false);
  const gobRun = gob.length + gobLab.length, gobQ = queue.filter((x) => x.goblin).length;
  const gobBusy = gobRun + gobQ > 0, gobShow = gobBusy || gobOpen; // a running or queued goblin item keeps the group open
  // dragging is drag.jsx (pointer events, Workbench pick B): it pins the item to the row it lands on
  // mark 061633 #1: the queued-item panel is gone; each bar carries its own remove, and drag moves it
  const q = {
    zoomIn: () => zoom(1 / 1.5), // a cluster chip's tap
    start: (x) => api("POST", "/clash/api/start", { tag, data_id: x.data_id, from_level: x.from_level, queue_id: x.id }).then(reload).catch(fail),
    remove: (x) => api("POST", "/clash/api/queue/remove", { id: x.id }).then(reload).catch(fail),
    done: (x) => api("POST", "/clash/api/queue/complete", { id: x.id }).then(() => { hammerSpent(x); return reload(); }).catch(fail), // a Hammer plan: done in game, level it up
    clear: (u) => api("POST", "/clash/api/undo", { id: u.id }).then(reload).catch(fail), // mark 085114 #3: free a busy lane
  };
  const lq = (f, i) => queue.filter((x) => x.facility === f && x.lane === i && !x.goblin);
  const gq = (f) => queue.filter((x) => x.facility === f && x.goblin); // queued goblin items draw on the Goblins rows
  const spanTxt = span >= D ? `${+(span / D).toFixed(span < 3 * D ? 1 : 0)} days` : `${Math.round(span / H)} hours`;
  return (
    <section className="cx-gantt" ref={ref} data-span={span} data-t0={t0}>
      <div className="cx-hd">
        <h3>Next {spanTxt}</h3>
        <span className="cx-evlg">{[["event", "cx-ev-j", "Patch Event"], ["clan-games", "cx-ev-cg", "Clan Games"], ["cwl", "cx-ev-cwl", "CWL"]].map(([k, c, nm]) => {
          const e = ev.filter((x) => x.kind === k), dated = e.some((x) => x.starts_at);
          return <span key={k}><i className={c} />{nm}{e.length > 0 && !dated && " (date unknown)"}</span>;
        })}</span>
        {off > 0 && <button type="button" className="hub-btn hub-btn--accent cx-right" onClick={() => setOff(0)}>Back to now</button>}
        <span className={`cx-step${off > 0 ? "" : " cx-right"}`}>Zoom
          <button type="button" className="hub-btn" aria-label="Zoom in" disabled={span <= SPAN_MIN} onClick={() => zoom(1 / 1.5)}>+</button>
          <button type="button" className="hub-btn" aria-label="Zoom out" disabled={span >= SPAN_MAX} onClick={() => zoom(1.5)}>-</button>
        </span>
        <span className="cx-step">Builders
          <button type="button" className="hub-btn" aria-label="Fewer builders" disabled={v.builders <= 1} onClick={() => setB(v.builders - 1)}>-</button>
          <b>{v.builders}</b>
          <button type="button" className="hub-btn" aria-label="More builders" disabled={v.builders >= 8} onClick={() => setB(v.builders + 1)}>+</button>
        </span>
      </div>
      <div className="cx-ticks">{ticks}</div>
      <div className="cx-lanes" onPointerDown={pan}>
        {lines}
        <EventLane ev={ev} t0={t0} span={span} />
        {Array.from({ length: lanes }, (_, i) => <Lane key={i} name={`Builder ${i + 1}`} ico="i-builder.png" fac="builder" li={i} u={b[i]} qs={lq("builder", i)} now={now} t0={t0} span={span} sel={sel} onPick={choose} q={q} />)}
        <Lane name="Lab" fac="lab" u={lab[0]} qs={lq("lab", 0)} now={now} t0={t0} span={span} sel={sel} onPick={choose} q={q} />
        <Lane name="Pet House" fac="pet_house" u={by("pet_house")[0]} qs={lq("pet_house", 0)} now={now} t0={t0} span={span} sel={sel} onPick={choose} q={q} />
        <div className={`cx-gob${gobShow ? " open" : ""}`}>
          <button type="button" className="cx-gobhd" aria-expanded={gobShow} disabled={gobBusy} onClick={() => setGobOpen(!gobOpen)}
            title={gobBusy ? "Open while a goblin is working or queued" : "Goblin Builder and Goblin Researcher, hired with gems during Work for Hire"}>
            <span className="cx-chev" aria-hidden="true">›</span><Ico f="i-goblin-builder.png" cls="cx-ico-xs" /><b>Goblins</b>
            {gobBusy && <span className="cx-t">{[gobRun && `${gobRun} working`, gobQ && `${gobQ} queued`].filter(Boolean).join(", ")}</span>}
          </button>
          {/* mark 043219 #4 send-backs: the group says Goblins and carries the Goblin Builder art; the lanes are plain Builder / Researcher */}
          {gobShow && ["Builder", "Researcher"].map((nm, k) => {
            const list = k ? gobLab : gob;
            return list.length
              ? list.map((u) => <Lane key={u.id} name={nm} u={u} qs={gq(k ? "lab" : "builder")} now={now} t0={t0} span={span} sel={sel} gems={goblinGems(u.total_secs)} onPick={choose} q={q} />)
              : <Lane key={nm} name={nm} qs={gq(k ? "lab" : "builder")} now={now} t0={t0} span={span} sel={sel} q={q} gap="free, 40 gems a day of build time" />;
          })}
        </div>
      </div>
      <p className="cx-legend"><span><i className="cx-r cx-r-g" />Gold</span><span><i className="cx-r cx-r-e" />Elixir</span><span><i className="cx-r cx-r-de" />Dark Elixir</span></p>
      {pick && (
        <div className="cx-edit" ref={pop} role="dialog" aria-label={`Time left on ${pick.name}`}>
          <div className="cx-edhd"><Ico f={pick.icon} cls="cx-ico-sm" /><b>{pick.name} {lvl(pick.from_level, pick.sc_base)} to {lvl(pick.from_level + 1, pick.sc_base)}</b>
            <button type="button" className="cx-edx" aria-label="Close" onClick={() => setPick(null)}>×</button></div>
          {/* mark 072952 #1: typed as time left (what the game shows), not an end time */}
          <div className="cx-tls">{part("d", "days", 30)}{part("h", "hours", 23)}{part("m", "minutes", 59)}</div>
          <p className="cx-edat">Done <b>{new Date(Date.now() + left).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}</b></p>
          <div className="cx-edacts">
            <button type="button" className="hub-btn hub-btn--accent cx-edsave" onClick={() => post(new Date(Date.now() + left).toISOString())} disabled={!left}>Confirm</button>
            <button type="button" className="hub-btn" onClick={() => post(new Date().toISOString())} title="Used a Book or Hammer">Finish now</button>
            <button type="button" className="hub-btn cx-edundo" onClick={undo}>Undo upgrade</button>
          </div>
        </div>
      )}
    </section>
  );
}

const BOOSTS = [
  ["builder_potion", "Builder Potion", "builders 10x, 1h", "builder", "10x"],
  ["builder_bite", "Builder Bite", "builders 2x, 1h", "builder", "2x"],
  ["research_potion", "Research Potion", "lab 24x, 1h", "lab", "24x"],
  ["study_soup", "Study Soup", "lab 4x, 1h", "lab", "4x"],
  ["pet_potion", "Pet Potion", "pets 24x, 1h", "pet_house", "24x"],
];
const BOOST_GROUPS = [["Builders", [0, 1]], ["Lab", [2, 3]], ["Pets", [4]]];

// 2026-11-11 Workbench pick "Hold the item" (mark 2026-11-10-225708 #3): the game's item art is the button; holding
// it 0.7s fills the ring and marks it used, a plain tap only shakes, so a stray tap never boosts.
function HoldBtn({ img, label, disabled, onFire, tip, off }) {
  const ref = React.useRef(null), live = React.useRef(false), fired = React.useRef(false), busy = React.useRef(false);
  const n = React.useRef(0), dis = React.useRef(disabled), cool = React.useRef(0), onf = React.useRef(onFire);
  dis.current = disabled; onf.current = onFire;  // a held repeat calls this render's onFire, not the one the hold began on
  // classes live on the element, not in React's className, so a re-render mid-hold can't wipe them
  const el = () => ref.current, cls = (c, on) => el()?.classList.toggle(c, on);
  const ring = (p) => el()?.style.setProperty("--p", p);
  const reset = () => {
    if (n.current) cool.current = performance.now() + 400;  // a re-press right after letting go is ignored
    busy.current = false; n.current = 0; ring(0); cls("is-done", false); cls("is-held", false);
    if (el()) { delete el().dataset.n; el().removeAttribute("aria-busy"); }
  };
  const stop = () => { live.current = false; cls("is-held", false); if (!busy.current) reset(); };
  // mark 091426 #1 send-back: keep holding and it uses another one each cycle (x2, x3 on the icon); every use
  // thunks (the icon squeezes while the ring fills, then punches out with a shock ring and a buzz on a phone); the
  // next cycle starts only after the last save landed plus a pause, and a fresh press waits out the same lock
  const fill = (ms) => {
    const t0 = performance.now();
    const step = (t) => {
      if (!live.current) return;
      const p = Math.min(1, (t - t0) / ms);
      ring(p);
      if (p < 1) return requestAnimationFrame(step);
      fired.current = true; fire();
    };
    requestAnimationFrame(step);
  };
  const fire = () => {
    const b = el(); if (!b) return;
    busy.current = true; n.current += 1;
    if (n.current > 1) b.dataset.n = `×${n.current}`;
    b.setAttribute("aria-busy", "true"); cls("is-done", true);
    b.classList.remove("is-thunk"); void b.offsetWidth; b.classList.add("is-thunk");
    navigator.vibrate?.(35);
    Promise.resolve(onf.current()).catch(() => {}).then(() => setTimeout(() => {
      if (live.current && !dis.current) { busy.current = false; ring(0); fill(900); }  // still held: the next one; letting go mid-fill resets
      else reset();
    }, 450));
  };
  const go = () => {
    if (disabled || live.current || busy.current || performance.now() < cool.current) return;
    live.current = true; fired.current = false; cls("is-held", true);
    fill(700);
  };
  const tap = () => {
    if (fired.current || disabled || busy.current) { fired.current = false; return; }
    const b = ref.current; b.classList.remove("nope"); void b.offsetWidth; b.classList.add("nope");
  };
  return (
    <button ref={ref} type="button" className="cx-hold" disabled={disabled} onClick={tap}
      onPointerDown={go} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop} onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !e.repeat) { e.preventDefault(); go(); } }} onKeyUp={stop}
      aria-label={disabled ? `${label}: ${off || "nothing running"}` : `${tip || "Hold to mark used"}: ${label}`}
      title={disabled ? off || "Nothing running to boost" : tip || "Hold to mark used"}>
      <img src={`/clash/static/icons/${img}`} alt="" draggable="false" /><i className="cx-hring" />
    </button>
  );
}

// mark 062119 #2: every boost and helper use can be taken back, newest first, until the page reloads
function useUndo(tag, reload, fail) {
  const [stack, setStack] = React.useState([]);
  React.useEffect(() => setStack([]), [tag]);
  const push = (label, undo, key) => undo && ((undo.ids?.length) || undo.helper || undo.win) && setStack((s) => [...s, { label, undo, key }]);
  const pop = () => {
    const top = stack[stack.length - 1];
    if (!top) return;
    setStack((s) => s.slice(0, -1));
    api("POST", "/clash/api/boost/undo", { tag, ...top.undo }).then(reload).catch(fail);
  };
  const btn = stack.length > 0 && <button type="button" className="hub-btn cx-undo" onClick={pop} title={`Undo ${stack[stack.length - 1].label}`}>Undo {stack[stack.length - 1].label}</button>;
  return [push, btn, stack.length ? stack[stack.length - 1] : null, pop];
}

// one clock for boosts and helpers: HHhMMm, green while it is a runtime (mark 072358 #1)
function Clk({ secs, run }) {
  const p = (n) => String(Math.floor(n)).padStart(2, "0");
  return <p className={`cx-hclk${run ? " is-run" : ""}`}>{p(secs / 3600)}<small>h</small>{p((secs % 3600) / 60)}<small>m</small></p>;
}

function Boosts({ v, tag, reload, fail }) {
  const [msg, setMsg] = React.useState("");
  const [push, , top, pop] = useUndo(tag, reload, fail);
  const now = Date.parse(v.now);
  const running = (f) => v.upgrades.filter((u) => u.facility === f && Date.parse(u.finishes_at) > now).length;
  // Workbench send-back 2026-11-23: no minutes-left box, the paste carries a running potion's runtime
  const use = (k, label) => api("POST", "/clash/api/boost", { tag, kind: k })
    .then((r) => { setMsg(`${label}: ${r.moved} timer${r.moved === 1 ? "" : "s"} moved up.`); push(label, r.undo, k); return reload(); }).catch(fail);
  return (
    <section className="cx-slab cx-side">
      <div className="cx-hd"><h3>Boosts</h3></div>
      <div className="cx-bgrid">
        {BOOST_GROUPS.map(([g, idx]) => (
          <div className="cx-bg" key={g}>
            {/* mark 075447 #1: no Builders / Lab / Pets titles; the cards fill the panel height like the helpers */}
            {idx.map((i) => {
              const [k, label, eff, f, rate] = BOOSTS[i];
              // its runtime, like a helper's clock: a build started before it runs out gets what is left
              const rt = v.boosts?.[k] ? Math.max(0, (Date.parse(v.boosts[k]) - now) / 1000) : 0;
              return (
                <div className="cx-bi" key={k} title={`${rate}, ${eff}${rt ? `, running ${dur(rt)} more; builds started now get it` : ""}`}>
                  <HoldBtn img={`i-${k.replace("_", "-")}.png`} label={label} disabled={!running(f)} onFire={() => use(k, label)} />
                  {/* mark 072358 #1: no multiplier pill (it is in the tooltip); the runtime is the helpers' clock, green */}
                  {/* mark 073445 #1: the clock's slot opens and closes smoothly, so the title glides instead of jumping */}
                  <span><b>{label}</b><span className={`cx-clkw${rt > 0 ? " on" : ""}`}><span>{rt > 0 && <Clk secs={rt} run />}</span></span></span>
                  {/* mark 073221 #1: Undo is one symbol on the potion that was just used */}
                  {top && top.key === k && <button type="button" className="cx-undoic" onClick={pop} title={`Undo ${top.label}`} aria-label={`Undo ${top.label}`}>↺</button>}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {/* mark 061845 #1 send-back: the how-to line is gone so the cards fill; only the result and Undo show here */}
      {msg && <p className="cx-t cx-note">{msg}</p>}
    </section>
  );
}

const waste = (r) => r.waste_secs >= 60 && `the last boost wastes ${dur(r.waste_secs)}`;
const hrs = (s) => dur(s).replace(/ 0m$/, "");
const restOf = (h, now) => (h.ready_at && Date.parse(h.ready_at) > now ? (Date.parse(h.ready_at) - now) / 1000 : 0);

// Workbench pick 2026-11-14 (clash-helper-recharge, mark 095526 #1): "Tap the clock digits". The dialog header shows
// when the helper is ready as a 24h clock. Tap the hours or the minutes: arrows float over the panel (nothing moves),
// typing fills the pair like a clock field (1 = 01, then 2 = 12), wheel and arrow keys step it, left/right switch.
// Enter or tapping away saves the next time that clock reads it; Esc puts it back.
function RechargeClock({ name, rest, now, save }) {
  const at = new Date(now + rest * 1000);
  const [part, setPart] = React.useState(null); // "h" | "m" while editing
  const [d, setD] = React.useState({ h: 0, m: 0 });
  const buf = React.useRef(""), box = React.useRef(null), dirty = React.useRef(false);
  const p2 = (n) => String(n).padStart(2, "0");
  const begin = (k) => {
    if (!part) setD(rest ? { h: at.getHours(), m: at.getMinutes() } : { h: new Date(now).getHours(), m: new Date(now).getMinutes() });
    if (!part) dirty.current = false;
    buf.current = ""; setPart(k);
  };
  const commit = () => {
    if (!part) return;
    setPart(null);
    if (!dirty.current || (rest && d.h === at.getHours() && d.m === at.getMinutes())) return;
    const t = new Date(now); t.setHours(d.h, d.m, 0, 0);
    if (t <= now) t.setDate(t.getDate() + 1);
    save((t - now) / 1000);
  };
  const step = (k, n) => (dirty.current = true) && setD((x) => ({ ...x, [k]: (x[k] + n + (k === "h" ? 24 : 60)) % (k === "h" ? 24 : 60) }));
  const key = (e) => {
    if (!part) return;
    if (/^\d$/.test(e.key)) {
      e.preventDefault();
      const max = part === "h" ? 23 : 59, two = +(buf.current + e.key);
      dirty.current = true;
      // mark 090808 #1: "249" for 2:49 read 24 as too big and dropped the 2; a digit that cannot extend the hour
      // now keeps the hour and starts the minutes, and a first digit no second digit can follow (3-9 h, 6-9 m) is final
      if (buf.current && two <= max) { setD((x) => ({ ...x, [part]: two })); buf.current = ""; if (part === "h") setPart("m"); }
      else if (buf.current && part === "h") { setD((x) => ({ ...x, m: +e.key })); buf.current = e.key; setPart("m"); }
      else if (+e.key * 10 > max) { setD((x) => ({ ...x, [part]: +e.key })); buf.current = ""; if (part === "h") setPart("m"); }
      else { setD((x) => ({ ...x, [part]: +e.key })); buf.current = e.key; }
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); buf.current = ""; step(part, e.key === "ArrowUp" ? 1 : -1); }
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); buf.current = ""; setPart(e.key === "ArrowLeft" ? "h" : "m"); }
    else if (e.key === "Enter") { e.preventDefault(); commit(); }
    else if (e.key === "Escape") { e.stopPropagation(); setPart(null); }
  };
  React.useEffect(() => { if (part) box.current.querySelector(".cx-rcp.on").focus(); }, [part]);
  React.useEffect(() => { // wheel steps the open pair; a React onWheel is passive and cannot stop the dialog scrolling
    const el = box.current, w = (e) => { if (!part) return; e.preventDefault(); buf.current = ""; step(part, e.deltaY < 0 ? 1 : -1); };
    el.addEventListener("wheel", w, { passive: false }); return () => el.removeEventListener("wheel", w);
  }, [part]);
  const keep = (e) => e.preventDefault(); // arrows never take focus, so tapping one is not "tapping away"
  const pair = (k, v, label) => (
    <span className={`cx-rcp${part === k ? " on" : ""}`} role="spinbutton" tabIndex="0" aria-valuenow={v} aria-label={`${name} ready at, ${label}`}
      onClick={() => begin(k)} onFocus={() => part !== k && begin(k)}>
      {p2(v)}
      {part === k && <>
        <button type="button" tabIndex="-1" className="cx-rca up" aria-label={`later ${label}`} onMouseDown={keep} onClick={(e) => { e.stopPropagation(); buf.current = ""; step(k, 1); }}>▲</button>
        <button type="button" tabIndex="-1" className="cx-rca dn" aria-label={`earlier ${label}`} onMouseDown={keep} onClick={(e) => { e.stopPropagation(); buf.current = ""; step(k, -1); }}>▼</button></>}
    </span>
  );
  const v = part ? d : { h: at.getHours(), m: at.getMinutes() };
  return (
    <span ref={box} className={`cx-rclk${!rest && !part ? " is-go" : ""}`} title="When this helper is ready again" onKeyDown={key}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && commit()}>
      {!rest && !part ? <span className="cx-rcp" role="button" tabIndex="0" aria-label={`${name} is ready, set when it is ready again`} onClick={() => begin("h")}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); begin("h"); } }}>READY</span>
        : <>{pair("h", v.h, "hours")}<i>:</i>{pair("m", v.m, "minutes")}</>}
    </span>
  );
}

// Workbench pick 2026-11-17 (clash-helper-working-edit): "Type the minutes the game shows". A paste knows only the
// day's first helper use, so a later one reads short; the working row asks for the minutes left the game shows.
// Enter or tapping away saves, Esc puts it back; past the hour the server cuts it to the hour.
function WorkingLeft({ h, now, save }) {
  const left = Math.max(0, (Date.parse(h.working.until) - now) / 1000), m = Math.round(left / 60);
  const stops = new Date(h.working.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const go = (e) => { const n = Math.max(0, Math.min(60, Math.floor(+e.target.value || 0))); if (n !== m) save(n * 60); else e.target.value = m; };
  return (
    <div className="cx-pstat cx-pwork">
      <span>Working on <b>{h.working.name}</b><small>stops {stops} · type what the game shows</small></span>
      <label className="cx-pmin">
        <input key={m} type="number" inputMode="numeric" min="0" max="60" defaultValue={m} aria-label={`Minutes the ${h.name} has left`}
          onFocus={(e) => e.target.select()} onBlur={go}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.target.blur(); }
            if (e.key === "Escape") { e.stopPropagation(); e.target.value = m; e.target.blur(); } }} />
        <span>m left</span>
      </label>
    </div>
  );
}

// Workbench pick 2026-11-12 (clash-helper-hut, mark 045507 #2): "Centred dialog" with option C's timeline. Holding a
// helper opens this over a dimmed page (a bottom sheet on a phone): every running build of its building is a bar on one
// time axis from now, the bright part its new length, the striped tail what the helper cuts. Once or Every reset on top;
// pick a bar, then Use. It is portalled to body inside .gx.g-clash so the page's colour tokens still apply and the
// fixed scrim sits above the Hub dock.
function HelperPick({ h, v, tag, close, used, reload, fail }) {
  const now = Date.parse(v.now), rest = restOf(h, now), rc = h.recur;
  const ups = v.upgrades.filter((u) => u.facility === h.facility && Date.parse(u.finishes_at) > now)
    .sort((a, b) => Date.parse(a.finishes_at) - Date.parse(b.finishes_at));
  const [mode, setMode] = React.useState(rest ? "recur" : "once");
  const [sel, setSel] = React.useState(null);
  const [pv, setPv] = React.useState({}); // upgrade id -> {once, plan} or {err}
  const [busy, setBusy] = React.useState(false);
  const ids = ups.map((u) => u.id).join(",");
  React.useEffect(() => { // two previews per build (they write nothing); a resting helper has no Once
    const post = (uid, recur) => api("POST", "/clash/api/helper", { tag, data_id: h.data_id, upgrade_id: uid, recur, preview: true });
    ups.forEach((u) => { Promise.all([rest ? null : post(u.id, false), post(u.id, true)])
      .then(([o, r]) => setPv((p) => ({ ...p, [u.id]: { once: o?.finishes_at, plan: r.plan } })))
      .catch(() => setPv((p) => ({ ...p, [u.id]: { err: true } }))); });
  }, [h.data_id, h.ready_at, ids]);
  React.useEffect(() => { const k = (e) => e.key === "Escape" && close(); document.addEventListener("keydown", k); return () => document.removeEventListener("keydown", k); }, []);
  const calc = (u) => {
    const d = pv[u.id], old = Date.parse(u.finishes_at);
    if (!d) return { wait: true };
    if (d.err) return { err: true };
    const f = mode === "recur" ? d.plan?.finish : d.once;
    if (!f) return { err: true };
    return { fin: f, saved: (old - Date.parse(f)) / 1000, plan: mode === "recur" ? d.plan : null };
  };
  // mark 095526 #2: no "saves Xh" and no clock time; the bar says when it is done as a countdown and warns only when
  // the helper's hour would not be used in full (the build ends before the boost does)
  const full = h.work_rate * 3600;
  const finTxt = (c) => (c.wait ? "working it out" : c.err ? "no preview" : c.plan && !c.plan.uses ? "done before the helper is ready again" : `done in ${dur(Math.max(0, (Date.parse(c.fin) - now) / 1000))}`);
  const warnTxt = (c) => (!c.fin ? "" : c.plan ? (c.plan.uses ? waste(c.plan) || "" : "") : c.saved < full - 60 ? `uses only ${hrs(c.saved)} of the ${hrs(full)} boost` : "");
  const usesTxt = (p) => `${p.uses} boost${p.uses === 1 ? "" : "s"}`;
  const span = Math.max(1, ...ups.map((u) => Date.parse(u.finishes_at) - now));
  const pct = (iso) => Math.max(0, Math.min(100, (Date.parse(iso) - now) / span * 100));
  const su = ups.find((u) => u.id === sel), cs = su && calc(su);
  const can = cs?.fin && !busy && !(cs.plan && !cs.plan.uses) && !(mode === "once" && rest);
  const use = () => {
    setBusy(true);
    api("POST", "/clash/api/helper", { tag, data_id: h.data_id, upgrade_id: su.id, recur: mode === "recur" })
      .then((r) => { used(h, r.undo, `${h.name + (mode === "recur" ? " every reset on " : " on ") + su.name}: ${finTxt(cs)}`); close(); reload(); })
      .catch(fail).finally(() => setBusy(false));
  };
  const stop = () => api("POST", "/clash/api/helper/recur", { tag, data_id: h.data_id }).then(reload).catch(fail);
  const setWorking = (secs) => api("POST", "/clash/api/helper/working", { tag, data_id: h.data_id, until: new Date(now + secs * 1000).toISOString() }).then(reload).catch(fail);
  const setReady = (secs) => api("POST", "/clash/api/helper/ready", { tag, data_id: h.data_id, ready_at: secs > 0 ? new Date(now + secs * 1000).toISOString() : null }).then(reload).catch(fail);
  return ReactDOM.createPortal(
    <div className="gx g-clash cx-scrim" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="cx-pop" role="dialog" aria-modal="true" aria-label={`${h.name}: pick a build`}>
        <div className="cx-pophd">
          <Ico f={h.icon} />
          <span><b>{h.name}</b>
            <small>1 hour at {h.work_rate + 1}x, saves {h.work_rate}h on one {h.facility === "lab" ? "research" : "build"} · {rest
              ? <>ready in {dur(rest)} <button type="button" className="hub-btn cx-hready" onClick={() => setReady(0)}>Ready now</button></>
              : <span className="cx-ready">ready</span>}</small>
          </span>
          <RechargeClock name={h.name} rest={rest} now={now} save={setReady} />
          <button type="button" className="cx-x" aria-label="Close" onClick={close}>×</button>
        </div>
        {/* send-back 2026-11-17 ("fix bad ui elements"): each status is a row, words left, its control right */}
        {h.working && <WorkingLeft h={h} now={now} save={setWorking} />}
        {rc && <div className="cx-pstat"><span>Every reset on {rc.name} · {rc.uses} more boost{rc.uses === 1 ? "" : "s"}, done {clock(rc.finish)}</span>
          <button type="button" className="hub-btn cx-pctl" onClick={stop}>Stop</button></div>}
        {rc && rc.uses === 1 && waste(rc) && <p className="cx-poprc cx-hwarn">Next boost is the last; {waste(rc)}.</p>}
        {!ups.length ? <p className="cx-empty">Nothing running for this helper.</p> : <React.Fragment>
          <div className="cx-seg" role="radiogroup" aria-label="How often">
            <button type="button" role="radio" aria-checked={mode === "once"} disabled={!!rest} onClick={() => setMode("once")}>Once{rest ? " (resting)" : ""}</button>
            <button type="button" role="radio" aria-checked={mode === "recur"} onClick={() => setMode("recur")}>Every reset</button>
          </div>
          <div className="cx-pbars">
            {ups.map((u) => {
              const c = calc(u), old = pct(u.finishes_at), nw = c.fin ? pct(c.fin) : old;
              return (
                <button type="button" key={u.id} className={`cx-pbar${sel === u.id ? " on" : ""}`} aria-pressed={sel === u.id} onClick={() => setSel(u.id)}>
                  <span className="cx-pnm"><Ico f={u.icon} /><b>{u.name} {lvl(u.from_level + 1, u.sc_base)}</b></span>
                  <window.HubCharts.ShareStrip className="cx-ptrack" max={100} parts={[{ label: "Finishes at", value: nw }, { label: "Time cut", value: old - nw, open: true }]} />
                  <small className="cx-pmeta">{finTxt(c)}{c.plan && c.plan.uses > 1 ? ` · ${usesTxt(c.plan)}` : ""}{warnTxt(c) && <em className="cx-hwarn"> · {warnTxt(c)}</em>}</small>
                </button>
              );
            })}
          </div>
          <div className="cx-pfoot">
            <span>{su ? `${su.name}: ${finTxt(cs)}` : "Pick a build"}{su && warnTxt(cs) && <em className="cx-hwarn"> · {warnTxt(cs)}</em>}</span>
            <button type="button" className="hub-btn" disabled={!can} onClick={use}>Use</button>
          </div>
        </React.Fragment>}
      </div>
    </div>, document.body);
}

// every-reset arrow on a helper's band (clash-helper-recur-line)
const Rep = () => <svg className="cx-rep" viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.6-3.7" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
  <path d="M12.4 1.6v3.3H9.1" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" /></svg>;

// mark 2026-11-12-045507 #2: helpers are hold items like the boosts; a full hold opens HelperPick instead of posting
function Helpers({ v, tag, reload, fail }) {
  const now = Date.parse(v.now);
  const [open, setOpen] = React.useState(null); // data_id of the helper whose dialog is up
  const [msg, setMsg] = React.useState("");
  const [push, , top, pop] = useUndo(tag, reload, fail);
  const hs = v.helpers || [], cur = hs.find((h) => h.data_id === open);
  const used = (h, undo, m) => { push(h.name, undo, h.data_id); setMsg(m); };
  // mark 021108 #1: the Alchemist and Prospector are held like a potion: a use converts at once (no runtime) and
  // starts the same shared rest as the other helpers; the Prospector is locked without the Gold Pass
  const convert = (h) => api("POST", "/clash/api/helper", { tag, data_id: h.data_id })
    .then((r) => { used(h, r.undo, `${h.name} used, ready again in ${hrs((Date.parse(r.ready_at) - now) / 1000)}.`); return reload(); }).catch(fail);
  const [lvEd, setLvEd] = React.useState(null); // data_id whose level is being typed
  const setLevel = (h, n) => api("POST", "/clash/api/helper/level", { tag, data_id: h.data_id, level: n })
    .then((r) => { setMsg(`${h.name} set to level ${r.level}${r.gems ? `, ${r.gems.toLocaleString()} gems` : ""}`); reload(); }).catch(fail);
  const upIco = (id) => ((u) => u?.icon && <Ico f={u.icon} cls="cx-ico-xs" />)((v.upgrades || []).find((u) => u.id === id));
  return (
    <section className="cx-slab cx-side">
      <div className="cx-hd"><h3>Helper Hut</h3></div>
      {!hs.length && <p className="cx-empty">Paste a new export to load your helper levels.</p>}
      <div className="cx-hgrid">
        {hs.map((h) => {
          const rest = restOf(h, now);
          // the helpers share one 23h workday: a ready one used now rests until the latest running cooldown (api helper_use)
          const day = !rest && !h.locked && hs.reduce((m, x) => (x.data_id !== h.data_id && x.ready_at && Date.parse(x.ready_at) > Math.max(now, m) ? Date.parse(x.ready_at) : m), 0);
          return (
            <div className={`cx-bi${open === h.data_id ? " is-open" : ""}${h.locked ? " is-locked" : !h.facility && rest ? " is-rest" : ""}`} key={h.data_id}
              title={h.locked ? "Comes with the Gold Pass" : h.facility ? "Hold to pick a build" : `${h.name === "Alchemist" ? "Converts gold, elixir and dark elixir" : "Converts ore"}, hold to mark used`}>
              {h.facility ? <HoldBtn img={h.icon} label={h.name} onFire={() => setOpen(h.data_id)} tip="Hold to pick a build" />
                : <HoldBtn img={h.icon} label={h.name} disabled={h.locked || rest > 0} onFire={() => convert(h)}
                    off={h.locked ? "Needs the Gold Pass" : `Resting, ready in ${hrs(rest)}`} />}
              {/* Workbench pick 2026-11-13 (clash-helper-tile, marks 020703 #1 and #2): "Clock digits with a level tag in
                  the corner". The level tag takes a typed level; the green tag upgrades one level for its gem price. */}
              <div className="cx-htags">
                {lvEd === h.data_id
                  ? <input type="number" className="cx-hlvin" min="1" max={h.max} defaultValue={h.level} autoFocus aria-label={`${h.name} level`}
                      onKeyDown={(e) => { if (e.key === "Enter") e.target.blur(); if (e.key === "Escape") setLvEd(null); }}
                      onBlur={(e) => { setLvEd(null); const n = +e.target.value; if (n >= 1 && n <= h.max && n !== h.level) setLevel(h, n); }} />
                  : <button type="button" className="cx-hlv" title="Type a level" onClick={() => setLvEd(h.data_id)}>{(h.level >= h.max ? "MAX " : "LV ") + h.level}</button>}
                {h.level < h.max && <button type="button" className="cx-hup" title={`Upgrade to level ${h.level + 1}${h.next_th ? `, needs Town Hall ${h.next_th}` : ""}`}
                  onClick={() => setLevel(h, h.level + 1)}>↑ {h.next_gems != null && <><i className="cx-gem" aria-hidden="true" />{h.next_gems.toLocaleString()}</>}</button>}
              </div>
              <span>
                <b>{h.name}</b>
                {/* mark 072358 #1: working time is runtime, green like a running boost; the rest cooldown stays white */}
                {h.locked ? <p className="cx-hlock"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 7V5a3.5 3.5 0 0 1 7 0v2" fill="none" stroke="currentColor" strokeWidth="1.6" /><rect x="3" y="7" width="10" height="7.5" rx="1.6" fill="currentColor" /></svg>Gold Pass</p>
                  : h.working ? <Clk secs={Math.max(0, (Date.parse(h.working.until) - now) / 1000)} run />
                  : rest ? <Clk secs={rest} /> : <p className="cx-hclk is-go">READY</p>}
                {day > 0 && <small className="cx-hrec" title="Helpers share one cooldown: using this one now rests it until the others are ready">
                  rests {hrs((day - now) / 1000)}</small>}
              </span>
              {top && top.key === h.data_id && <button type="button" className="cx-undoic" onClick={pop} title={`Undo ${top.label}`} aria-label={`Undo ${top.label}`}>↺</button>}
              {/* Workbench pick 2026-11-14 (clash-helper-working, mark 072358 #2): "Band across the tile's bottom": the build a
                  working helper is on runs the full tile width under icon and text, so its name fits one line */}
              {/* Workbench pick 2026-11-23 (clash-helper-recur-line, mark 235505 #5): "Gold band across the tile's bottom": an
                  every-reset build is the same band in gold; while the helper works, the green band carries the repeat arrow */}
              {h.working ? <div className="cx-hband" title={`Working on ${h.working.name}${h.recur ? `, every reset on ${h.recur.name}` : ""}`}>
                {h.recur && <Rep />}{upIco(h.working.upgrade_id)}<span>{h.working.name}</span></div>
                : h.recur && <div className="cx-hband is-rec" title={`${h.name} goes back on ${h.recur.name} every reset`}>
                  <Rep />{upIco(h.recur.upgrade_id)}<span>{h.recur.name}</span></div>}
            </div>
          );
        })}
      </div>
      {msg && <p className="cx-t cx-note">{msg}</p>}
      {cur && <HelperPick h={cur} v={v} tag={tag} close={() => setOpen(null)} used={used} reload={reload} fail={fail} />}
    </section>
  );
}

// 2026-11-10 mark: just these five. Default is the game's unlock order (buildings by name); maxed items sort last.
const SORTS = [["unlock", "Default"], ["short", "Shortest"], ["long", "Longest"], ["cheap", "Cheapest"], ["pricey", "Priciest"]];
const RES_GROUPS = [["Gold", "Gold"], ["Elixir", "Elixir"], ["Dark Elixir", "Dark Elixir"], ["", "Maxed and other"]];

function Checks({ label, opts, on, set }) {
  const flip = (k) => { const n = new Set(on); n.has(k) ? n.delete(k) : n.add(k); set(n); };
  return (
    <fieldset className="cx-checks"><legend>{label}</legend>
      {opts.map(([k, l]) => (
        <label key={k} className={on.has(k) ? "on" : ""}><input type="checkbox" checked={on.has(k)} onChange={() => flip(k)} />{l}</label>
      ))}
    </fieldset>
  );
}

// locked-tile gate pane (spec 2026-11-26): lock icon, one line per gate, Queue only when every gate is on the timeline
const LOCK_SVG = <svg className="lt-lk" viewBox="0 0 10 12" aria-hidden="true"><path d="M2.5 5V3.5a2.5 2.5 0 0 1 5 0V5" fill="none" stroke="currentColor" strokeWidth="1.4" /><rect x="1" y="5" width="8" height="6.5" rx="1.5" fill="currentColor" /></svg>;
const dueAt = (iso) => new Date(iso).toLocaleString("en-GB", { timeZone: "America/New_York", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).replace(/,/g, "");
const lockName = (l) => l.name + (l.level == null ? "" : ` ${l.level}`);
// l.text: a gate no Hub row makes (an event or Trader piece, an unplaced Crafting Station) reads as said
const lockTip = (l) => l.text || (l.at === null || l.at === undefined ? `Queue ${lockName(l)} first` : `Needs ${lockName(l)}${l.at === "untracked" ? "" : `, due ${dueAt(l.at)}`}`);
const hasLocks = (e) => !!(e.locks?.length);

function Wall({ v, tag, reload, fail }) {
  const [showLocked, setShowLocked] = React.useState(() => vqLS("cx-hide-locked", "") !== "1");
  const toggleLocked = (on) => { setShowLocked(on); vqSet("cx-hide-locked", on ? "" : "1"); };
  const [q, setQ] = React.useState("");
  const [grp, setGrp] = React.useState("cat");
  const [cats, setCats] = React.useState(new Set()); // empty = every type
  const [sort, setSort] = React.useState("unlock"); // 2026-11-10 marks: lab, spells, heroes, pets in the order the game unlocks them
  const th = v.account.th_level;
  // one tile per structure per level: four archer towers at 20 and two at 21 are two tiles. Mark 2026-11-11-043219 #5:
  // tiles come from `wall`, where a copy on the timeline already sits at the level it reaches there, so a tile is
  // only what is left and can queue the next level; an `ahead` copy (timeline only) queues, never starts
  const ents = (v.wall || v.structures).filter((s) => !HIDDEN.has(s.category) && !HIDDEN_IDS.has(s.data_id))
    .map((s) => ({ ...s, mx: s.level >= s.max && !hasLocks(s) }));  // a locked item is not owned yet, so never maxed
  const known = new Set(GROUPS.map((g) => g[0]));
  const catOf = (e) => { const c = ALIAS[e.category] || e.category; return known.has(c) ? c : "other"; };
  // mark 015441 #1: a hall upgrade on the timeline reveals the next hall's levels as their own tier (-1)
  // one tier per hall up to cap (th plus consecutive queued hall upgrades): key 100 + N is "Town Hall N (after the hall upgrade)"
  const cap = Math.max(v.cap || th, th);
  const hallOf = (e) => Math.max((e.next?.th) || 0, e.hall || 0);  // e.hall: a missing copy's own hall
  const tier = (e) => (e.mx || (!e.next && !hasLocks(e)) ? 99 : !e.next ? 0 : hallOf(e) > th ? 100 + Math.min(hallOf(e), Math.max(cap, th + 1)) : Math.min(3, Math.max(0, th - (e.next.th || th))));
  const hallTiers = Array.from({ length: Math.max(cap, th + 1) - th }, (_, i) => 100 + th + 1 + i);
  const tierName = (t) => (t === 99 ? "Maxed" : t >= 100 ? `Town Hall ${t - 100} (after the hall upgrade)` : t === 3 ? `Town Hall ${th - 3} and below` : `Town Hall ${th - t}${t ? "" : " (current)"}`);
  const resOf = (e) => (e.mx || !e.next || !RES[e.next.resource] ? "" : e.next.resource);
  const ql = q.trim().toLowerCase();
  // mark 061633 #2: Superchargers picks every structure at its normal max with supercharge levels to go or done
  const isSc = (e) => e.sc_base && e.level >= e.sc_base;
  const list = ents.filter((e) => (!ql || e.name.toLowerCase().includes(ql)) && (showLocked || !hasLocks(e)) && (!cats.size || cats.has(catOf(e)) || (cats.has("sc") && isSc(e))));
  const key = { unlock: (e) => (e.order ?? 1e9), short: (e) => (e.next ? e.next.secs : 1e12), long: (e) => (e.next ? -e.next.secs : 1e12),
    cheap: (e) => (e.next ? e.next.cost : 1e15), pricey: (e) => (e.next ? -e.next.cost : 1e15) }[sort] || (() => 0);
  // mark 2026-11-11-045019: a tile at its normal max (only supercharges left) sorts after the ones with levels to go
  const done = (e) => (e.sc_base && e.level >= e.sc_base ? 1 : 0);
  list.sort((a, b) => done(a) - done(b) || key(a) - key(b) || a.name.localeCompare(b.name) || a.level - b.level);
  // mark 2026-12-06-223241 #1: a tile only ever queues; an upgrade starts from its timeline bar or the builder list
  // mark 223241 #4: the badge picks how far Queue goes, up to the Town Hall's max; each level queues in order, and a
  // refusal part way keeps the levels already queued
  const [to, setTo] = React.useState({});
  const tk = (e) => `${e.data_id}:${e.level}`;
  const picks = (e) => !e.mx && e.next && e.facility && !hasLocks(e) && !e.virtual && e.category !== "town-hall" && e.max > e.level + 1;
  const start = async (e) => {
    const end = picks(e) ? Math.min(to[tk(e)] || e.level + 1, e.max) : e.level + 1;
    try { for (let lv = e.level; lv < end; lv++) await api("POST", "/clash/api/queue", { tag, data_id: e.data_id, from_level: lv }); }
    catch (x) { fail(x); }
    setTo((m) => { const n = { ...m }; delete n[tk(e)]; return n; });
    reload();
  };
  const by = { cat: [GROUPS.map(([k, l]) => [k, l]), catOf], th: [[...hallTiers, 0, 1, 2, 3, 99].map((t) => [t, tierName(t)]), tier], res: [RES_GROUPS, resOf], flat: [[[0, ""], [99, "Maxed"]], (e) => (e.mx ? 99 : 0)] };
  const split = (items, g) => by[g][0].map(([k, l]) => [l, items.filter((e) => by[g][1](e) === k)]).filter((x) => x[1].length);
  const inner = { cat: "th", th: "cat", res: "cat" }[grp];
  // mark 045019 #1 send-back: a section with nothing left (supercharges count as levels, so `mx` means SC done too)
  // drops below the ones still in progress; sort is stable, so the group order holds within each half
  const shown = split(list, grp).sort((a, b) => a[1].every((e) => e.mx) - b[1].every((e) => e.mx));
  // inside a section, tiles with only supercharges left fold into their own group just above Maxed
  const scOnly = (e) => !e.mx && e.sc_base && e.level >= e.sc_base;
  const subs = (items) => {
    const g = split(items.filter((e) => !scOnly(e)), grp === "cat" && FLAT.has(catOf(items[0])) ? "flat" : inner);
    const sc = items.filter(scOnly);
    if (sc.length) g.splice(g.length && g[g.length - 1][0] === "Maxed" ? g.length - 1 : g.length, 0, ["Supercharge", sc]);
    return g;
  };
  const sel = (val, set, opts, label) => (
    <label className="cx-sel">{label}<select value={val} onChange={(e) => set(e.target.value)}>{opts.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
  );
  if (!ents.length) return <section className="cx-slab"><p className="cx-empty">No structures yet. Paste an export to fill the wall.</p></section>;
  return (
    <React.Fragment>
      <section className="cx-filters" aria-label="Filter upgrades">
        <div className="cx-frow">
          <input type="search" placeholder="Search" aria-label="Search structures" value={q} onChange={(e) => setQ(e.target.value)} />
          {sel(grp, setGrp, [["cat", "Type, then Town Hall"], ["th", "Town Hall, then type"], ["res", "Resource, then type"]], "Group")}
          {sel(sort, setSort, SORTS, "Sort")}
          <label className="lt-tog"><input type="checkbox" checked={showLocked} onChange={(e) => toggleLocked(e.target.checked)} />Show locked</label>
        </div>
        <Checks label="Type" opts={[...GROUPS.filter((g) => g[0] !== "other"), ["sc", "Superchargers"], ["other", "Other"]]} on={cats} set={setCats} />
      </section>
      {!shown.length && <section className="cx-slab"><p className="cx-empty">Nothing matches these filters.</p></section>}
      {shown.map(([label, items]) => (
        <section className="cx-slab" key={label}>
          <div className="cx-hd"><h3>{label}</h3><p className="k">{`${items.filter((e) => e.mx).length} of ${items.length} maxed`}</p></div>
          {subs(items).map(([sub, its]) => {
            // 2026-11-10 mark "collapse maxed": the Maxed (and Supercharge) group starts folded; click its heading to open.
            const fold = sub === "Maxed" || sub === "Supercharge";
            const Box = fold ? "details" : "div";
            const openIt = sub === "Supercharge" && cats.has("sc");
            const Head = fold ? "summary" : "h4";
            return (
            <Box className="cx-sub" key={sub + (openIt ? ":o" : "")} open={openIt || undefined}>
              {sub && <Head className="cx-sh">{sub} <small>{its.length}</small></Head>}
              <div className="cx-wall">
                {its.map((e) => (
                  <div key={`${e.data_id}:${e.level}${e.ahead ? "+" : ""}`} className={`cx-tile${e.mx ? " is-max" : ""}${hasLocks(e) ? " is-locked" : ""}`}
                    data-tile={!e.mx && e.facility && e.next && !(e.lock && e.lock.at == null) ? JSON.stringify({ data_id: e.data_id, level: e.level, facility: e.facility }) : undefined} title={hasLocks(e) ? e.locks.map(lockTip).join(" · ") : !e.mx && e.facility ? "Drag onto the timeline to queue it there" : undefined}>
                    {/* mark 045019 #1: supercharge tiers count as levels past the normal max (16 +2 SC = 18) */}
                    {picks(e)
                      ? <select className="cx-badge cx-lvsel" value={to[tk(e)] || e.level + 1} aria-label={`Queue ${e.name} up to level`}
                          title="Queue every level up to this one" onChange={(ev) => setTo((m) => ({ ...m, [tk(e)]: +ev.target.value }))}>
                          {Array.from({ length: e.max - e.level }, (_, i) => e.level + 1 + i).map((n) => <option key={n} value={n}>Lv {lvl(n, e.sc_base)}</option>)}
                        </select>
                      : <span className="cx-badge" title={(e.sc_base ? `Levels ${e.sc_base}+ are supercharges. ` : "") + (e.predicted ? "Predicted from a finished timer" : "")}>{!e.mx && (e.next || hasLocks(e)) ? `Lv ${e.virtual ? 1 : e.level + 1}` : "maxed"}</span>}{/* mark 071223 #4: the level Queue adds (30/30 for the last one); "maxed" only once nothing is left */}
                    {e.cnt > 1 && <span className="cx-cnt">x{e.cnt}</span>}
                    {hasLocks(e) ? <span className="lt-icw"><Ico f={e.icon} cls="cx-ico-lg" /></span> : <Ico f={e.icon} cls="cx-ico-lg" />}
                    <span className="cx-tn">{e.name}</span>
                    {/* mark 235505 #7: cost and time stack as two lines, so "5d 4h 48m" never breaks in the middle */}
                    {!e.mx && e.next && <span className="cx-ts cx-nxt">{(() => {
                      const ln = <><span className="cx-c"><i className={`cx-r cx-r-${RES[e.next.resource] || "x"}`} />{num(e.next.cost)}</span>{e.next.secs ? <span className="cx-c">{dur(e.next.secs)}</span> : null}</>;
                      return e.next.base_cost != null
                        ? <span className="cx-cut" title={`Gold Pass and events: was ${num(e.next.base_cost)} · ${dur(e.next.base_secs)}`}>{ln}</span>
                        : ln;
                    })()}</span>}
                    <span className="cx-tf">
                      {hasLocks(e) ? <span className="lt-pane">{LOCK_SVG}
                        {e.locks.map((l, i) => (l.text ? <span key={i} className={`lt-gl${l.at == null ? " lt-no" : ""}`}>{l.text}</span>
                          : l.at === null || l.at === undefined
                          ? <span key={i} className="lt-gl lt-no">Queue {lockName(l)} first</span>
                          : <span key={i} className="lt-gl">Needs {lockName(l)}{l.at !== "untracked" && <><br />due {dueAt(l.at)}</>}</span>))}
                        {e.facility && e.next && e.locks.every((l) => l.at) && <button type="button" className="hub-btn" onClick={() => start(e)} title={e.locks.map(lockTip).join(" · ")}>Queue</button>}
                      </span>
                        : e.mx ? <span className="cx-ts">max</span>
                        : e.facility ? <button type="button" className="hub-btn" onClick={() => start(e)} title={e.release ? `Town Hall ${e.level + 1} comes out ${new Date(e.release).toLocaleString()}: queues to start then` : e.ahead ? "This level is still on the timeline: queue it after that finishes" : "Queue it, then start it from the timeline or the builder list"}>Queue</button>
                        : <span className="cx-ts">to {lvl(e.max, e.sc_base)}</span>}
                    </span>
                  </div>
                ))}
              </div>
            </Box>
            );
          })}
        </section>
      ))}
    </React.Fragment>
  );
}

function ClashApp() {
  // mark 084642 #1: remember the chosen village across reloads and tab swaps (the ?tag= link still wins)
  const [tag, setTagRaw] = React.useState(tag0);
  const setTag = (t) => { pickTag(t); setTagRaw(t); };
  const [v, setV] = React.useState(null);
  const [err, setErr] = React.useState("");
  const [ev, setEv] = React.useState([]);
  React.useEffect(() => { api("GET", "/clash/api/events").then(setEv).catch(() => {}); }, []);
  const load = React.useCallback((t) => api("GET", `/clash/api/village?tag=${encodeURIComponent(t === undefined ? tag : t)}`)
    .then((j) => { setV(j); setErr(""); if (j.account && j.account.tag !== tag) setTag(j.account.tag); })
    .catch((e) => setErr(String(e.message))), [tag]);
  React.useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);
  const fail = (e) => setErr(String(e.message));
  const pasted = (t) => { if (t) setTag(t); return load(t || tag); };
  // the drag engine (clash-drag.js) reads the village and draws a drop through these
  window.cxClash = { v, tag, reload: () => load(), setQueue: (queue) => setV((o) => ({ ...o, queue })) };
  return (
    <div className="hub-shell gaming-shell" data-screen-label="clash">
      <Topbar crumb="clash" />
      <main className="gaming-body">
        <ClashTabs on="village" />
        <div className="gx cx g-clash">
          {v?.account && <Band v={v} tag={tag} ev={ev} reload={() => load()} />}
          <div className="cx-acct">
            <div className="cx-acts"><Paste onDone={pasted} /></div>
            <div className="cx-tabs">
              {/* 2026-11-10 mark: reorder arrows removed. 2026-11-11 Workbench pick: each village a status card with its own builders. */}
              {v?.accounts.map((a) => (
                <button type="button" key={a.tag} className={v.account && v.account.tag === a.tag ? "sel" : ""} onClick={() => setTag(a.tag)}>
                  <img className="cx-vth" src={thIcon(a.th_level)} alt="" />
                  <span>{`${a.name || a.tag} · TH${a.th_level}`}</span>
                  {a.builders != null && <span className="cx-vs">
                    {a.busy < a.builders ? <b className="idle">{a.builders - a.busy} idle</b> : <b>{`${a.busy}/${a.builders} busy`}</b>}
                    {a.next_at ? ` · next ${dur((Date.parse(a.next_at) - Date.parse(v.now)) / 1000)}` : ""}
                  </span>}
                </button>
              ))}
            </div>
          </div>
          {err && <p className="cx-msg err" role="alert">{err}</p>}
          {v?.account && <div className="cx-pair"><Boosts v={v} tag={tag} reload={() => load()} fail={fail} /><Helpers v={v} tag={tag} reload={() => load()} fail={fail} /></div>}
          {v?.account && <Timeline v={v} tag={tag} reload={() => load()} fail={fail} ev={ev} />}
          {v?.account && <UpNext v={v} tag={tag} reload={() => load()} fail={fail} />}
          {v?.account && <VQueue v={v} tag={tag} reload={() => load()} fail={fail} />}
          {v?.account && <Wall v={v} tag={tag} reload={() => load()} fail={fail} />}
          {v && !v.account && <section className="cx-slab"><p className="cx-empty">No village yet. Paste your export above to start tracking.</p></section>}
          {v && <p className="cx-foot">game data {v.data_version}{v.notify_on ? "" : " · notifications off"}</p>}
        </div>
      </main>
      <StatusStrip />
      <HammerBuy />
    </div>
  );
}

// his ask 2026-11-16: every Hammer spent (Done on a Hammer plan) pops a reminder to buy the next one.
// ponytail: the Hub tracks no magic-item stock, so the popup only reminds; add a stock count if he wants one
const hammerSpent = (x) => x.instant === "hammer" && window.dispatchEvent(new CustomEvent("cx-hammer", { detail: x }));
function HammerBuy() {
  const [x, setX] = React.useState(null);
  React.useEffect(() => {
    const h = (e) => setX(e.detail), k = (e) => e.key === "Escape" && setX(null);
    window.addEventListener("cx-hammer", h); window.addEventListener("keydown", k);
    return () => { window.removeEventListener("cx-hammer", h); window.removeEventListener("keydown", k); };
  }, []);
  if (!x) return null;
  const kind = VQ_ART[x.category] || "building", nm = `Hammer of ${kind[0].toUpperCase()}${kind.slice(1)}`;
  return ReactDOM.createPortal(
    <div className="gx g-clash cx-scrim" onClick={(e) => e.target === e.currentTarget && setX(null)}>
      <div className="cx-pop cx-hbuy" role="dialog" aria-modal="true" aria-label={`Buy a ${nm}`}>
        <div className="cx-pophd">
          <img className="cx-ico" src={vqArt(x.category, "hammer")} alt="" />
          <span><b>Buy a {nm}</b><small>Spent on {x.name} {lvl(x.from_level + 1, x.sc_base)}. League Shop, {kind === "heroes" ? 165 : 120} League Medals; one of each Hammer every 7 days.</small></span>
          <button type="button" className="cx-x" aria-label="Close" onClick={() => setX(null)}>×</button>
        </div>
        <div className="cx-edacts"><button type="button" className="hub-btn hub-btn--accent" autoFocus onClick={() => setX(null)}>Got it</button></div>
      </div>
    </div>, document.body);
}
ReactDOM.createRoot(document.getElementById("root")).render(<ClashApp />);
