/* machines.jsx: the /machines page body (Wheel, Claude tabs, Merges, Slow), ported from machines.js,
   merges-tab.js and conductor.js. Renders everything inside <main class="cd mc">; the top bar is
   topbar.jsx's. All four panes stay mounted (each keeps its own poll) and the tab only hides panes. */
window.MachinesUI = window.MachinesUI || {};

(() => {
const { useState, useEffect, useRef } = React;

/* ---------------- Wheel tab ----------------
   Two machine cards, each naming its state, actions on the card they belong to. Everything is read
   from window.hubWheel.state; a button POSTs, then re-reads. No optimistic UI. */
const GLYPH = (
  <svg className="wbx-g" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="6.6" /><circle cx="9" cy="9" r="1.9" /><path d="M9 10.9v4.7M7.2 8.5 2.6 7.3M10.8 8.5l4.6-1.2" /></svg>
);
const wheelAgo = (at) => {
  const m = Math.floor((Date.now() - new Date(at).getTime()) / 60000);
  return !(m >= 1) ? "just now" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h`;
};
// extra: the offline rows (Waiting to send, Last sent, Last reached) between the jobs and the record
const wheelRows = (hold, n, extra) => [["Saves", hold ? "Everything" : "Lists, trips, tasks"], ["Scheduled jobs", hold ? "Run here" : "Off"], ...(extra || []), ["Wheel record", n == null ? "None" : `#${n}`]];
// 10:42a, as the bottom bar's clock reads; "Sun 10:42a" on any other day (saves can wait overnight)
const tod = (iso) => {
  const d = new Date(iso || "");
  if (Number.isNaN(d.getTime())) return "";
  const h = d.getHours(), day = d.toDateString() === new Date().toDateString() ? "" : `${d.toLocaleDateString("en-US", { weekday: "short" })} `;
  return `${day}${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}${h < 12 ? "a" : "p"}`;
};
const recent = (iso) => (Date.now() - new Date(iso || "").getTime() < 60000 ? "Just now" : tod(iso));
const KIND_ICON = {
  list: <svg className="wbx-g" viewBox="0 0 18 18" aria-hidden="true"><path d="M7 5h7M7 9h7M7 13h7" /><circle cx="4" cy="5" r=".4" /><circle cx="4" cy="9" r=".4" /><circle cx="4" cy="13" r=".4" /></svg>,
  trip: <svg className="wbx-g" viewBox="0 0 18 18" aria-hidden="true"><path d="M15 3 3 8l5 2 2 5z" /></svg>,
  task: <svg className="wbx-g" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="6" /><path d="m6.4 9.2 1.8 1.8 3.4-3.6" /></svg>,
};
const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

/* The waiting card on top (mac-offline-waiting option A, spec point 13): what this machine saved
   while the machine with the wheel was away, then what that machine replaced or refused. */
function WaitingCard({ off, holder, me }) {
  const wait = off.count > 0, settled = off.settled || [];
  if (!wait && !settled.length) return null;
  const b = off.batch;
  const head = wait
    ? [`Waiting for the ${holder}`, off.reason && !off.unreachable ? off.reason : `Sends by itself when the ${holder} is reachable`, plural(off.count, "change")]
    : [`Settled by the ${holder}`, b && b.sent ? `${Math.max(b.sent - b.off, 0)} of ${plural(b.sent, "change")} went in as you made them` : "", `${settled.length} to read`];
  const line = (tag, cls, value, struck, who) => (
    <div className="wbx-wl"><span className={`wbx-wt ${cls}`}>{tag}</span><span className="wbx-wv">{struck ? <s>{value}</s> : value}</span><span className="wbx-ww">{who}</span></div>
  );
  return (
    <section className="hub-plate-card wbx-wait">
      <div className="wbx-whd"><h2 className="wbx-wtitle">{head[0]}</h2><span className="wbx-wcap">{head[1]}</span><span className="wbx-wcount">{head[2]}</span></div>
      {wait
        ? off.waiting.map((w, i) => (
          <div className="wbx-wrow" key={i}><span className="wbx-wicon">{KIND_ICON[w.icon] || KIND_ICON.list}</span>
            <div className="wbx-wtext"><b>{w.what}</b><span>{w.where}</span></div><span className="wbx-wat">{tod(w.at)}</span></div>))
        : settled.map((e, i) => (
          <div className="wbx-wrow" key={i}><span className="wbx-wicon">{KIND_ICON[e.icon] || KIND_ICON.list}</span>
            <div className="wbx-wtext"><b>{e.title}</b><span>{e.where}</span>
              <div className="wbx-wlines">{e.kind === "replaced"
                ? <>{line("Kept", "is-good", e.kept, false, `${e.kept_label} ${tod(e.kept_at)}`)}{line("Replaced", "", e.dropped, true, `${e.dropped_label} ${tod(e.dropped_at)}`)}</>
                : line("Not saved", "is-warn", e.reason, false, `${me} ${tod(e.at)}`)}</div></div></div>))}
    </section>
  );
}
const Sub = ({ t }) => <span className="wbx-sub">{t}</span>;
const Act = ({ children }) => <div className="wbx-act">{children}</div>;
const MachineCard = ({ name, pill, pillCls, rows, foot, off }) => (
  <section className="hub-plate-card"><div className="wbx-mc"><div className="wbx-hd"><span className={`wbx-tile${off ? " is-off" : ""}`}>{GLYPH}</span><span className="wbx-mname">{name}</span><span className={`hub-pill wbx-pill ${pillCls}`}>{pill}</span></div>
    <div className="wbx-kv">{rows.map((r) => <div key={r[0]}>{r[0]}<b>{r[1]}</b></div>)}</div></div>{foot ? <div className="wbx-foot">{foot}</div> : null}</section>
);

const WHEEL = "/wheel/api/state";
function WheelTab() {
  const hw = window.hubWheel;
  const [s, setS] = useState(() => hw.state || hubRead.last(WHEEL)?.data || null);   // the last copy until the top bar has read it live
  const [unreachable, setUnreachable] = useState(false);
  const [waiting, setWaiting] = useState(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(null);

  useEffect(() => hw.subscribe((st) => { if (st.holds || st.state !== "idle") setUnreachable(false); setS(st); }), []);

  useEffect(() => hubRead(WHEEL, (d, { kept }) => { if (d && !kept) setS(hw.state || d); }), []);

  const onClick = (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const a = b.dataset.act;
    if (a === "wait") { setWaiting(s.job?.name); return; }
    const [path, body] = a === "take-force" ? ["take", { force: true }] : a === "take-expect" ? ["take", { expect: s.scan.heads }] : [a];
    setBusy(a);  // the old page disabled the clicked button until the repaint
    hw.post(path, body).then((res) => {
      setUnreachable(!!res.unreachable);
      setNote(res.error ? `Did not go through · ${res.error}` : "");
      setBusy(null);
    });
  };

  let content = null;
  if (s?.me_label) {
    const btn = (act, label, accent) => <button type="button" className={`hub-btn${accent ? " hub-btn--accent" : ""}`} data-act={act} disabled={busy === act}>{label}</button>;
    const other = hw.other(s), me = s.me_label, st = s.state, ask = s.ask;
    const warn = `Unsent ${other} saves need a merge on return`;
    // the machine without the wheel saves lists, trips and tasks, so it is the backup, not view only
    const off = s.offline || { count: 0, waiting: [], settled: [] };
    let mePill = s.holds ? "Has the wheel" : "Backup", meCls = s.holds ? "is-good" : "";
    let otherPill = s.holds ? "Backup" : off.count && off.unreachable ? "Not reachable" : "Has the wheel", otherCls = s.holds ? "" : off.count && off.unreachable ? "is-warn" : "is-good";
    let foot = null;  // the subtitle already says which machine this is; a foot shows only when it carries an action
    if (s.holds) {
      if (ask) { otherPill = `Asking, ${wheelAgo(ask.at)}`; otherCls = "is-warn"; }
      if (st === "idle" && ask) foot = <><Sub t="Hands over after jobs finish" /><Act>{btn("keep", "Keep it")}{btn("handover", `Hand over to ${other}`, true)}</Act></>;
      else if (st === "releasing" && s.job && waiting !== s.job.name) foot = <><Sub t={`Job running: ${s.job.name}`} /><Act>{btn("wait", "Keep waiting")}{btn("handover-now", "Hand over now", true)}</Act></>;
      else if (st === "releasing") { mePill = "Handing over"; meCls = "is-warn"; foot = <Sub t={s.job ? `Waiting on ${s.job.name}, then sending data` : "Finishing jobs, then sending data"} />; }
      else if (st === "taken_offline") foot = <Sub t={s.error || "Taken offline, not sent"} />;
      // only the Hub's wait thread leaves a holder stuck, before the release script ran: nothing was sent
      else if (st === "stuck") foot = <><Sub t={`Handover stopped, nothing sent${s.error ? ` · ${s.error}` : ""}`} /><Act>{btn("keep", "Keep the wheel", true)}</Act></>;
    } else if (st === "asking") {
      mePill = "Asking"; meCls = "is-warn";
      foot = s.scan ? <><Sub t={`${other} handed over at ${s.scan.at} · data arrived`} /><Act>{btn("take-expect", "Take the wheel", true)}</Act></>
        : <Sub t={`Waiting for ${other}`} />;
    } else if (st === "taking") { mePill = "Taking"; meCls = "is-warn"; foot = <Sub t={`Fetching ${other}'s data`} />; }
    else if (st === "stuck") { mePill = "Stuck"; meCls = "is-warn"; foot = <><Sub t={s.error || "Stuck: data sent, wheel record not"} /><Sub t={warn} /><Act>{btn("take-force", "Take the wheel anyway", true)}</Act></>; }
    else if (unreachable) foot = <><Sub t={`${other} unreachable`} /><Sub t={warn} /><Act>{btn("take-force", "Take the wheel anyway", true)}</Act></>;
    // biome-ignore lint/complexity/useOptionalChain: tests/test_wheel_review.py matches this expression in the compiled source
    else foot = <>{s.answer && s.answer.no ? <Sub t={`${other} said no.`} /> : null}<Sub t={`Asks ${other} to hand over after its jobs`} /><Act>{btn("ask", "Ask for the wheel", true)}</Act></>;
    if (note) foot = <>{foot}<Sub t={note} /></>;
    // offline rows live on the waiting side only: the holder keeps no record of a sender's sends
    const sendRow = s.holds ? null : off.count ? ["Waiting to send", String(off.count)] : off.last_sent ? ["Last sent", tod(off.last_sent)] : null;
    const reachRow = !s.holds && off.last_reached ? ["Last reached", recent(off.last_reached)] : null;
    const mine = <MachineCard key="mine" name={me} pill={mePill} pillCls={meCls} rows={wheelRows(s.holds, s.number, sendRow && [sendRow])} foot={foot} off={!s.holds} />;
    const theirs = <MachineCard key="theirs" name={other.charAt(0).toUpperCase() + other.slice(1)} pill={otherPill} pillCls={otherCls} rows={wheelRows(!s.holds, s.number, reachRow && [reachRow])} foot={null} off={s.holds} />;
    content = <><WaitingCard off={off} holder={off.holder_label || other} me={me} /><div className="wbx-pair">{s.holds ? [mine, theirs] : [theirs, mine]}</div></>;
  }
  return <div id="machines-wheel" onClick={onClick}>{content}</div>;
}

/* ---------------- Merges tab ----------------
   One set of three cards per open split (why it split, what differs, your rulings).
   Reads /merges/api/list, writes a ruling per click, Run opens a Claude tab. */
const OK = <svg className="mt-g" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>;
// times are UTC Z; shown local
const hm = (iso) => { const d = new Date(iso || ""); return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); };
const val = (v) => (v === null || v === undefined || v === "" ? "empty" : String(v));
const cap = (v) => v.charAt(0).toUpperCase() + v.slice(1);
const ident = (a) => (Array.isArray(a) ? a.join(", ") : String(a));

const MCard = ({ title, sum, children }) => (
  <section className="hub-plate-card cd-card"><div className="hub-section-head"><h2 className="hub-section-head-t">{title}</h2><span className="hub-section-head-sum">{sum}</span></div>{children}</section>
);
const Seg = ({ items, sel, attrs }) => (
  <div className="hub-tabs hub-tabs--segmented mt-seg" role="group">{items.map(([k, label]) =>
    <button key={k} type="button" className={`hub-tab${k === sel ? " is-on" : ""}`} aria-pressed={k === sel ? "true" : "false"} {...attrs} data-choice={k}>{label}</button>)}</div>
);

// derive the rows once per record
function mergeRows(rec) {
  const o = `${rec.ours_label}'s`, t = `${rec.theirs_label}'s`, out = [];
  for (const [db, plan] of Object.entries(rec.dbs)) {
    const r = rec.rulings[db] || { conflicts: {}, deletes: {} };
    if (plan.error) { out.push({ what: db, where: "Database", ours: "", theirs: "", note: plan.error, plain: "Could not be read" }); continue; }
    for (const c of plan.conflicts || []) {
      const f = c.fields || [];
      out.push({ db, kind: "conflict", id: c.id, what: ident(c.identity), where: `${cap(c.table)} · changed on both`,
        ours: f.map((x) => `${x.column}: ${val(x.ours)}`).join("; ") || "Edited", theirs: f.map((x) => `${x.column}: ${val(x.theirs)}`).join("; ") || "Edited",
        choice: r.conflicts[c.id],
        opts: [["ours", o], ["theirs", t], ["newest", "Newest"]],
        line: <><b>{o}</b> or <b>{t}</b> wins · <b>Newest</b> keeps the last save</> });
    }
    for (const d of plan.deletes || []) {
      const theirDel = /^they deleted/.test(d.why || "");
      out.push({ db, kind: "delete", id: d.id, what: ident(d.identity), where: `${cap(d.table)} · deleted on the ${theirDel ? rec.theirs_label : rec.ours_label}`,
        ours: theirDel ? "Unchanged" : "Deleted", theirs: theirDel ? "Deleted" : "Unchanged", choice: r.deletes[d.id],
        opts: [["drop", "Drop it"], ["keep", "Keep it"]],
        line: <><b>Drop it</b> gone on both · <b>Keep it</b> undoes the delete</> });
    }
    for (const [tbl, s] of Object.entries(plan.tables || {})) {
      if (s.theirs_only) out.push({ what: `${s.theirs_only} ${tbl} row${s.theirs_only > 1 ? "s" : ""}`, where: `${cap(db)} · only on ${rec.theirs_label}`, ours: "Not there", theirs: "Added", plain: "Comes in" });
      if (s.ours_only) out.push({ what: `${s.ours_only} ${tbl} row${s.ours_only > 1 ? "s" : ""}`, where: `${cap(db)} · only on ${rec.ours_label}`, ours: "Added", theirs: "Not there", plain: "Stays" });
    }
  }
  for (const f of rec.text || []) out.push({ what: f, where: "Text · changed on both", ours: "Edited", theirs: "Edited", plain: "Settle in the Claude tab" });
  return out;
}

// card 1: why it split, from the saves on each side
function WhyCard({ rec }) {
  const groups = [];
  for (const w of [...rec.why].sort((a, b) => (a.at < b.at ? -1 : 1))) {
    const g = groups[groups.length - 1];
    if (g && g.side === w.side) { g.n++; g.to = w.at; } else groups.push({ side: w.side, machine: w.machine, n: 1, from: w.at, to: w.at });
  }
  const li = (key, cls, title, sub, time) => <div key={key} className={`hub-timeline-row ${cls}`}><time className="hub-timeline-row-t">{time}</time><div className="hub-timeline-row-b"><b>{title}</b><span className="mt-sub">{sub}</span></div></div>;
  const items = groups.map((g, i) => {
    const name = g.side === "ours" ? rec.ours_label : rec.theirs_label;
    const t = g.from === g.to ? hm(g.from) : `${hm(g.from)} to ${hm(g.to)}`;
    return li(i, "", `${name} saved ${g.n} time${g.n > 1 ? "s" : ""}`, g.side === "theirs" ? "set aside, not sent" : "on this machine", t);
  });
  if (rec.forced) items.push(li("forced", "", "Wheel taken by force", "other machine unreachable", ""));
  return <MCard title="Why it split" sum={`${groups.reduce((n, g) => n + g.n, 0)} saves on the two sides`}><div className="hub-timeline-rows mt-tl">{items}</div></MCard>;
}

// card 2: every difference
function DiffersCard({ rec, rs }) {
  const ruled = (x) => (x.choice ? <span className="mt-done">{OK}ruled</span> : <span className="mt-warn">You rule</span>);
  const todo = rs.filter((x) => x.opts && !x.choice).length;
  return (
    <MCard title="What differs" sum={`${rs.length} difference${rs.length === 1 ? "" : "s"} · ${todo} to rule`}>
      <div className="cd-card-b"><table className="hub-table cd-tbl"><thead><tr><th>What</th><th>{rec.ours_label}</th><th>{rec.theirs_label}</th><th>Outcome</th></tr></thead><tbody>
        {rs.map((x, i) => <tr key={i}><td><span className="cd-name">{x.what}</span><span className="cd-sub">{x.where}</span></td><td>{x.ours}</td><td>{x.theirs}</td><td>{x.opts ? ruled(x) : <span className="mt-mute">{x.plain}</span>}</td></tr>)}
      </tbody></table></div>
    </MCard>
  );
}

// card 3: rulings, progress, Run
function RulingsCard({ rec, rs, err }) {
  const ask = rs.filter((x) => x.opts);
  const left = ask.filter((x) => !x.choice).length;   // the picks on screen; Run waits for the Hub's own count
  const running = rec.status === "running";
  const sub = left ? `${ask.length - left} of ${ask.length} ruled` : running ? "Running in a Claude tab" : `All ${ask.length} ruled · opens a Claude tab`;
  const one = (x, i) => (
    <div className="mt-rule" key={i}><div className="mt-rule-h"><span className="mt-q">{x.what}</span><span className="mt-sub">{x.where}</span>{x.choice ? <span className="mt-done mt-sub">{OK}ruled</span> : <span className="mt-sub mt-warn">to rule</span>}</div>
      <Seg items={x.opts} sel={x.choice} attrs={{ "data-id": rec.id, "data-db": x.db, "data-kind": x.kind, "data-rid": x.id }} /><p className="mt-kl">{x.line}</p></div>
  );
  return (
    <MCard title="Your rulings" sum={`${ask.length - left} of ${ask.length} ruled`}>
      <div className="mt-body">{ask.length ? ask.map(one) : <p className="mt-kl">Nothing to rule</p>}</div>
      {rec.progress.length ? <ul className="mt-prog">{rec.progress.map((p, i) => <li key={i}><time>{hm(p.at)}</time><span>{p.step || p.result || ""}</span></li>)}</ul> : null}
      <div className="mt-run"><span className="mt-sub">{err || sub}</span><button type="button" className="hub-btn hub-btn--accent" data-run={rec.id} disabled={!!(rec.missing.length || running)}>Run the merge</button></div>
    </MCard>
  );
}

const NoteP = ({ children }) => <p className="mt-body mt-kl">{children}</p>;
const NOTE = {
  repo: (r) => <MCard title={`Unsent ${r.repo} saves`} sum={r.branch}><NoteP>From <b>{r.theirs_label}</b> · side branch, not on main · <b>Run /merge</b> in a Claude tab</NoteP></MCard>,
  clash: (r) => <MCard title="Take stopped by a text clash" sum={`${r.files.length} file${r.files.length === 1 ? "" : "s"}`}><NoteP>{`Changed on both: ${r.files.join(", ")} · `}<b>Run /merge</b> in a Claude tab</NoteP></MCard>,
  error: (r) => <MCard title="Split could not be read" sum={r.id}><NoteP>{r.error}</NoteP></MCard>,
};

const MERGES = "/merges/api/list";
function MergesTab() {
  const [opened] = useState(() => hubRead.last(MERGES)?.data);
  const [view, setView] = useState({ recs: opened || [], loadErr: "", err: "", up: !!opened });
  const last = useRef({ recs: opened || [], loadErr: "" });
  const up = useRef(!!opened);              // a list is on screen
  const busy = useRef(false);
  const err = useRef("");

  const done = (recs, loadErr) => { up.current = true; last.current = { recs, loadErr }; setView({ recs, loadErr, err: err.current, up: true }); };
  // opened, or come back to: the last copy first
  const open = () => hubRead(MERGES, (recs, { kept, failed, error }) => {
    if (busy.current || (kept && !failed && up.current)) return;
    done((!(kept && up.current) && recs) || last.current.recs, failed ? error : "");
  });
  // a ruling shows at the press; Run is a long run and keeps its own send
  function rule(mid, db, kind, rid, choice) {
    const key = kind === "conflict" ? "conflicts" : "deletes";
    let was;
    const set = (v) => {
      const recs = last.current.recs.map((r) => {
        if (r.id !== mid) return r;
        const of = { conflicts: {}, deletes: {}, ...r.rulings[db] }, picks = { ...of[key] };
        was = picks[rid];
        if (v === undefined) delete picks[rid]; else picks[rid] = v;
        return { ...r, rulings: { ...r.rulings, [db]: { ...of, [key]: picks } } };
      });
      err.current = "";
      last.current = { ...last.current, recs };
      setView((x) => ({ ...x, recs, err: "" }));
    };
    let before;
    const what = mergeRows(last.current.recs.find((r) => r.id === mid)).find((x) => x.kind === kind && x.id === rid)?.what;
    hubSave({ item: `merge:${mid}:${db}:${kind}:${rid}`, label: `Rule ${what}`, url: `/merges/api/${encodeURIComponent(mid)}/rule`, method: "POST",
      body: { db, kind, id: rid, choice }, again: true,
      apply: () => { set(choice); before = was; }, undo: () => set(before), done: () => open() });
  }
  function post(url) {
    busy.current = true; err.current = "";
    hubRead.saving(true);
    return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
      .then((r) => (r.ok ? null : r.json().catch(() => ({})).then((j) => { err.current = j.error || "That did not go through."; })))
      .catch((_e) => { err.current = "The Hub did not answer."; })
      .then(() => { hubRead.saving(false); busy.current = false; open(); });
  }
  const onClick = (e) => {
    const c = e.target.closest("[data-choice]");
    if (c) return rule(c.dataset.id, c.dataset.db, c.dataset.kind, c.dataset.rid, c.dataset.choice);
    const run = e.target.closest("[data-run]");
    if (run && !run.disabled) post(`/merges/api/${encodeURIComponent(run.dataset.run)}/run`);
  };
  useEffect(() => {
    const t = setInterval(() => { if (!busy.current && !document.hidden && (last.current.loadErr || last.current.recs.some((r) => r.status === "running"))) open(); }, 5000);
    open();
    const offBack = hubRead.back(open);
    return () => { offBack(); clearInterval(t); };
  }, []);

  const { recs, loadErr } = view;
  let content;
  if (!recs.length && loadErr) content = null;
  else if (!recs.length) content = <div className="hub-empty-state">{view.up ? "No open merge" : "Loading"}</div>;
  else content = recs.map((rec, i) => {
    if (rec.kind) return NOTE[rec.kind] ? <React.Fragment key={i}>{NOTE[rec.kind](rec)}</React.Fragment> : null;
    const rs = mergeRows(rec);
    if (rec.agreed && !rs.length)
      return <MCard key={i} title="Already agreed" sum={rec.id}><NoteP>{`Both say ${rec.agreed} has the wheel · only the wheel file differs`}</NoteP></MCard>;
    return <div key={i} className="mt-set" data-merge={rec.id}><WhyCard rec={rec} /><DiffersCard rec={rec} rs={rs} /><RulingsCard rec={rec} rs={rs} err={view.err} /></div>;
  });
  return <div id="machines-merges" onClick={onClick}>{loadErr ? <div className="hub-error">{`Merges did not load · ${loadErr} · trying again`}</div> : null}{content}</div>;
}

/* ---------------- Claude tabs (conductor) ----------------
   Figures strip, tests going and waiting, then Tabs, Chains and Queue boards, drawn from /conductor/api/state every 5 s. */
const API = "/conductor/api/";
const HANDOFF_TOK = 260000; // past this a tab hands off; the bar warns from 85% of it
const QUOTA_STOP = 80;      // ponytail: the quota_stop setting is not in the state payload, so the tick is fixed
const LATE_S = 120;
const CLOSED_MAX = 5;

const span = (s) => s < 45 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
const ageOf = (iso) => { const t = Date.parse(iso); return Number.isNaN(t) ? null : Math.max(0, (Date.now() - t) / 1000); };
const ago = (iso) => { const a = ageOf(iso); return a == null ? "none yet" : a < 45 ? "just now" : `${span(a)} ago`; };
const mins = (s) => s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`;
const clock = (s) => { const d = new Date(String(s).replace(" ", "T")); return Number.isNaN(d.getTime()) ? "unknown" : `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`; };

const STATE = { working: ["Working", "accent"], idle: ["Idle", "good"], done: ["Finished a turn", "good"], blocked: ["Asking permission", "warn"] };
const FULLNESS = { full: "Processor full", between: "Processor busy", room: "Processor has room" };
const whyOf = (r) => `${r.why === "memory" ? "memory is short" : "processor is full"}${r.ahead ? `, ${r.ahead} goes first` : ""}`;
const stateOf = (t, run) => {
  if (t.state === "blocked" && !t.focused) return [...STATE.blocked, run && `${run.state === "going" ? "testing" : "its test waits"}, ${mins(run.secs)}`];
  if (run?.state === "going") return ["Testing", "accent", `${mins(run.secs)}${run.his ? " · yours, goes first" : ""}`];
  if (run) return ["Test waiting", "warn", `${mins(run.secs)} · ${whyOf(run)}`];
  return t.focused ? ["You're in it", "accent"] : STATE[t.state] || ["Unknown, treated busy", "dim"];
};
const KIND = { handoff: "Handoff", task: "Zero-input task", click: "Your click", mark: "Mark", chain: "Chain leg", leg: "Chain leg", burn: "Burn job" };
const kindOf = (q) => KIND[q.kind] || KIND[String(q.key).split(":")[0]] || "Item";

const Bar = ({ f, tone }) => <window.HubCharts.BarTrack value={f} max={1} tone={tone || undefined} className="cd-track" decorative />;
const CCard = ({ title, sum, children }) => (
  <section className="hub-plate-card cd-card"><div className="hub-section-head"><h2 className="hub-section-head-t">{title}</h2>{sum ? <span className="hub-section-head-sum">{sum}</span> : null}</div><div className="cd-card-b">{children}</div></section>
);
const Empty = ({ children }) => <div className="hub-empty-state">{children}</div>;

const Meter = ({ f, at, tone, title }) => <div className="cd-qtrack"><Bar f={f} tone={tone} /><span className="cd-stop" style={{ left: `${at}%` }} title={title} /></div>;

function Figs({ D }) {
  const q = D.quota || {}, pct = typeof q.pct === "number" ? q.pct : null;
  const pc = D.pc;  // null on a machine that cannot say how full it is
  const tickAge = D.last_tick ? ageOf(D.last_tick) : null;
  const late = D.enabled && (tickAge == null || tickAge > LATE_S);
  const tick = !D.enabled ? "off" : D.last_tick ? ago(D.last_tick) : "none yet";
  return (
    <div className="hub-stat-figs cd-figs">
      {pc ? <><div className="hub-stat hub-stat-fig"><span className="hub-stat-v hub-stat-fig-n">{FULLNESS[pc.cpu_state]}</span><span className="hub-stat-fig-l">{`Programs wait ${pc.cpu}% of the time\u00a0· tests wait from ${pc.cpu_full}%`}</span>
        <Meter f={pc.cpu / 100} at={pc.cpu_full} tone={pc.cpu_state === "full" ? "warn" : ""} title={`Tests wait from ${pc.cpu_full}%`} /></div>
      <div className="hub-stat hub-stat-fig"><span className="hub-stat-v hub-stat-fig-n">{`${pc.free_gb} GB free`}</span><span className="hub-stat-fig-l">{`Memory, of ${Math.round(pc.total_gb)} GB\u00a0· short under ${pc.short_gb} GB`}</span>
        <Meter f={1 - pc.free_gb / pc.total_gb} at={100 - pc.short_gb / pc.total_gb * 100} tone={pc.mem_state === "short" ? "warn" : ""} title={`Short under ${pc.short_gb} GB free`} /></div></> : null}
      <div className="hub-stat hub-stat-fig"><span className="hub-stat-v hub-stat-fig-n">{pct == null ? "Unknown" : `${Math.round(pct)}%`}</span><span className="hub-stat-fig-l">{`Of the 5-hour window\u00a0· stops new work at ${QUOTA_STOP}%`}</span>
        {pct == null ? null : <Meter f={pct / 100} at={QUOTA_STOP} tone={pct >= QUOTA_STOP ? "alert" : ""} title={`Stop at ${QUOTA_STOP}%`} />}</div>
      <div className="hub-stat hub-stat-fig"><span className="hub-stat-v hub-stat-fig-n">{D.last_delivery ? ago(D.last_delivery) : "None yet"}</span><span className={`hub-stat-fig-l ${late ? "cd-fig-late" : ""}`}>{`Last delivery\u00a0· last tick ${tick}`}</span></div>
    </div>
  );
}

function PageHead({ D, act }) {
  const q = D.quota || {};
  let quota = "quota not read yet";
  if (typeof q.age_s === "number" && q.state !== "missing") {
    quota = `quota read ${q.age_s < 45 ? "just now" : `${span(q.age_s)} ago`}`;
    if (q.resets_at) { const m = Math.max(0, Math.round((q.resets_at * 1000 - Date.now()) / 60000)); quota += `, resets in ${m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`}`; }
  }
  return (
    <header className="cd-head"><div className="cd-head-t"><h2>Conductor</h2><p>{`${D.enabled ? "Routing every 20 s" : "Off · nothing new routes"} · ${quota}`}</p></div>
      <div className="cd-head-r"><label className="hub-chip-toggle cd-switch"><input type="checkbox" data-act="toggle" checked={!!D.enabled} onChange={(e) => act.setOn(e.target.checked)} />{" "}<span>{D.enabled ? "Conductor on" : "Conductor off"}</span></label>
        {D.enabled ? <button type="button" className="hub-btn hub-btn--danger cd-btn" data-act="stop" onClick={() => act.setOn(false)}>Stop everything new</button> : null}</div></header>
  );
}

/* tests take turns while the PC is full: what is going, and who goes on next */
function Runs({ runs }) {
  const going = runs.filter((r) => r.state === "going"), waiting = runs.filter((r) => r.state !== "going");
  const rows = (list) => (
    <ol className="cd-list">{list.map((r, i) => (
      <li key={i} className="cd-run"><span className={`cd-run-n${r.state === "going" ? "" : " is-next"}`} aria-hidden="true">{r.state === "going" ? "▶" : i + 1}</span>
        <div><b className="cd-name">{r.title}</b><span className="cd-sub">{r.what}</span></div>
        <div className="cd-run-t"><b className="cd-name">{mins(r.secs)}</b><span className="cd-sub">{r.state !== "going" ? (r.part ? "paused part way" : "not started") : r.his ? "yours, goes first" : "since it started"}</span></div></li>
    ))}</ol>
  );
  return (
    <div className="cd-two">
      <CCard title="Testing now" sum={`${going.length} going`}>{going.length ? rows(going) : <Empty>No test is running</Empty>}</CCard>
      <CCard title="Next in line" sum={`${waiting.length} waiting`}>{waiting.length ? rows(waiting) : <Empty>No test is waiting</Empty>}</CCard>
    </div>
  );
}

function ClosedTabs({ list }) {
  if (!list.length) return null;
  return (
    <div className="cd-closed"><div className="hub-block-label">{`Closed to free memory · ${list.length}`}</div>
      <ul className="cd-list">{list.slice(0, CLOSED_MAX).map((c, i) => (
        <li key={i} className="hub-row cd-row"><div className="hub-row-meat"><div className="hub-row-title" title={c.title}>{c.title}</div></div><span className="cd-ra cd-sub">{ago(new Date(c.at * 1000).toISOString())}</span></li>
      ))}</ul>
      <p className="cd-ended">{`Finished over 30 minutes ago, closed because memory was short. Each is in the Console under Past.${list.length > CLOSED_MAX ? ` The newest ${CLOSED_MAX} are shown.` : ""}`}</p></div>
  );
}

function TabTable({ D, acts, ask }) {
  if (!D.tabs.length) return <Empty>No Claude tabs open.</Empty>;
  const closeTab = (t) => ask({ title: "Close this tab?", ok: "Close", run: () => acts.closeTab(t) });
  return (
    <table className="hub-table cd-tbl"><thead><tr><th>Tab</th><th>State</th><th className="cd-hide-ph">Working on</th><th>Context to handoff</th><th><span hidden>Action</span></th></tr></thead><tbody>
      {D.tabs.map((t, i) => {
        const [l, tone, more] = stateOf(t, D.runs?.[t.run]), tok = t.ctx_tokens, f = tok ? Math.min(1, tok / HANDOFF_TOK) : 0;
        const file = t.owner_file ? <span className="cd-file">{String(t.owner_file).replace(/^\.(pending|handoff)\//, "")}</span> : <span className="cd-mute">&ndash;</span>;
        const act = t.focused ? <span className="cd-mute">yours, never closed</span> : <button type="button" className="hub-btn cd-btn" data-act="close" data-k={t.tab_id} onClick={() => closeTab(t)}>Close</button>;
        return (
          <tr key={i} className={t.focused ? "cd-focus" : ""}><td><b className="cd-name">{t.title}</b><span className="cd-sub">{`${t.pane_id} · ${t.opened_by === "conductor" ? "Opened by conductor" : "Opened by you"}`}</span></td>
            <td><span className="hub-dot cd-dot" style={{ "--dot-color": `var(--${tone === "dim" ? "fg-faint" : tone})` }}>{l}</span>{more ? <span className="cd-sub">{more}</span> : null}</td>
            <td className="cd-hide-ph">{file}</td>
            <td className="cd-ctx"><Bar f={f} tone={f >= 0.85 ? "warn" : ""} /><span className="cd-sub">{tok ? `${Math.round(tok / 1000)}k of 260k` : "No reading"}</span></td>
            <td className="cd-act">{act}</td></tr>
        );
      })}
    </tbody></table>
  );
}

function QueueList({ D, act }) {
  if (!D.queue.length) return <Empty>Queue empty</Empty>;
  // parked rows gave up delivering; they are not "waiting", so they get their own group (sweep 2026-12-07, C1)
  const rows = (list, verb) => (
    <ul className="cd-list">{list.map((q, i) => (
      <li key={i} className="hub-row cd-row"><div className="hub-row-meat"><div className="hub-row-title" title={q.label}>{q.label}</div>
        <div className="hub-row-sub">{`${kindOf(q)} · ${verb} ${q.wait_s == null ? "unknown" : span(q.wait_s)}${q.reason ? ` · ${q.reason}` : ""}`}</div></div>
        <span className="cd-ra"><button type="button" className="hub-btn cd-btn" data-act="cancel" data-k={q.key} onClick={() => act.cancel(q)}>Cancel</button></span></li>
    ))}</ul>
  );
  const live = D.queue.filter((q) => !q.parked), stuck = D.queue.filter((q) => q.parked);
  return (
    <>
      {live.length ? rows(live, "waiting") : null}
      {stuck.length ? <><div className="hub-block-label">{`Stuck · ${stuck.length}`}</div>{rows(stuck, "queued")}</> : null}
    </>
  );
}

function ChainList({ D, act, ask }) {
  const live = D.chains.filter((c) => c.state !== "ended");
  const ended = D.chains.length - live.length;
  const tail = ended ? <p className="cd-ended">{`${ended} ended ${ended === 1 ? "chain" : "chains"} hidden`}</p> : null;
  if (!live.length) return <><Empty>No running chains.</Empty>{tail}</>;
  const end = (c) => ask({ title: `End chain ${c.name}?`, ok: "End chain", run: () => act.endChain(c) });
  return (
    <><ul className="cd-list">{live.map((c, i) => (
      <li key={i} className="hub-row cd-row"><div className="hub-row-meat"><div className="hub-row-title">{c.name}{" "}<span className={`hub-pill cd-pill ${c.state === "running" ? "is-good" : ""}`}>{c.state || "unknown"}</span></div>
        <div className="hub-row-sub"><span className="cd-legs">{c.legs.map((l, j) => <i key={j} className={`cd-leg s-${l.state}`} role="img" aria-label={`Leg ${l.seq}: ${l.state}`} title={`Leg ${l.seq}: ${l.state}`} />)}</span>{" "}{`${c.legs.length} legs${c.last?.at ? ` · last ${clock(c.last.at)}` : ""}`}</div></div>
        <span className="cd-ra"><button type="button" className="hub-btn hub-btn--danger cd-btn" data-act="end" data-k={c.name} onClick={() => end(c)}>End chain</button></span></li>
    ))}</ul>{tail}</>
  );
}

/* the Hub's own dialog (base.css .hub-modal) in place of the browser's confirm() and alert(): a title, optional Cancel, one action */
function Dialog({ dlg, close }) {
  const okRef = useRef(null);
  useEffect(() => {
    if (!dlg) return undefined;
    const esc = (e) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", esc);
    if (okRef.current) okRef.current.focus();
    return () => document.removeEventListener("keydown", esc);
  }, [dlg]);
  if (!dlg) return null;
  return (
    <div className="hub-modal-scrim" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="hub-modal" role="dialog" aria-modal="true" aria-labelledby="cd-dlg-t">
        <div className="hub-modal-title" id="cd-dlg-t">{dlg.title}</div>
        <div className="hub-modal-actions">
          {dlg.run ? <button type="button" className="hub-modal-btn" onClick={close}>Cancel</button> : null}
          <button type="button" ref={okRef} className={`hub-modal-btn${dlg.run ? " hub-modal-btn--danger" : ""}`} onClick={() => { close(); if (dlg.run) dlg.run(); }}>{dlg.ok || "OK"}</button>
        </div>
      </div>
    </div>
  );
}

function ConductorTab() {
  const [opened] = useState(() => hubRead.last(`${API}state`));
  const [D, setD] = useState(opened?.data || null);
  const [dlg, setDlg] = useState(null);
  const [failed, setFailed] = useState(0); // when the last poll failed; a new time each poll redraws the ages
  const readAt = useRef(opened ? new Date(opened.at).toISOString() : ""); // when the picture on screen was read
  const rootRef = useRef(null);

  // hubRead waits for saves on their way, so a poll never draws over a press
  function load() {
    return hubRead(`${API}state`, (d, { kept, failed, at }) => {
      if (kept && !failed && readAt.current) return;
      if (d && !(kept && readAt.current)) { readAt.current = new Date(at || Date.now()).toISOString(); setD(d); }
      setFailed(failed ? Date.now() : 0);
    });
  }
  const save = ({ path, ...o }) => hubSave({ url: API + path, method: "POST", done: load, ...o });
  // take a row out of one of D's lists; the returned undo puts that row back where it was
  function dropRow(list, id, idOf, count = () => ({})) {
    let at = -1, row;
    return {
      apply: () => setD((d) => { at = d[list].findIndex((r) => idOf(r) === id); if (at < 0) return d; row = d[list][at]; return { ...d, [list]: d[list].filter((r) => idOf(r) !== id), ...count(d, row, -1) }; }),
      undo: () => setD((d) => (!row || d[list].some((r) => idOf(r) === id) ? d : { ...d, [list]: d[list].toSpliced(at, 0, row), ...count(d, row, 1) })),
    };
  }
  const act = {
    setOn: (on) => save({ path: "enabled", item: "conductor:enabled", label: `Turn conductor ${on ? "on" : "off"}`, body: { on }, again: true,
      apply: () => setD((d) => ({ ...d, enabled: on })), undo: () => setD((d) => ({ ...d, enabled: !on })) }),
    closeTab: (t) => save({ path: `tab/${encodeURIComponent(t.tab_id)}/close`, item: `conductor-tab:${t.tab_id}`, label: `Close tab ${t.title}`, leaves: true,
      ...dropRow("tabs", t.tab_id, (r) => r.tab_id) }),
    cancel: (q) => save({ path: `item/${encodeURIComponent(q.key)}/cancel`, item: `conductor-item:${q.key}`, label: `Cancel ${q.label}`,
      ...dropRow("queue", q.key, (r) => r.key, (d, r, by) => (r.parked ? {} : { queued: d.queued + by })) }),
    endChain: (c) => {
      const set = (state) => setD((d) => ({ ...d, chains: d.chains.map((x) => (x.name === c.name ? { ...x, state } : x)) }));
      save({ path: `chain/${encodeURIComponent(c.name)}/end`, item: `conductor-chain:${c.name}`, label: `End chain ${c.name}`,
        apply: () => set("ended"), undo: () => set(c.state) });
    },
  };
  useEffect(() => {
    const stop = load();
    const t = setInterval(load, 5000);      // waits while he is on another page, and runs once when he is back
    return () => { stop(); clearInterval(t); };
  }, []);
  // the template's load fallback reads this flag; set on mount, not on first data, so a slow state call
  // (it can take 6 s) never lets the fallback wipe a root React still owns
  useEffect(() => { if (rootRef.current) rootRef.current.dataset.mounted = "1"; }, []);

  let content;
  if (!D) content = failed ? <div className="hub-error">Could not load the conductor state.</div> : <Empty>Loading</Empty>;
  else {
    const running = D.chains.filter((c) => c.state === "running").length;
    content = (
      <>
        {failed ? <div className="hub-error">{`The Hub is not answering · this was read ${ago(readAt.current)}`}</div> : null}
        <PageHead D={D} act={act} />
        <Figs D={D} />
        {D.pc ? <Runs runs={D.runs} /> : null}
        <CCard title="Tabs" sum={`${D.tabs.length} open · ${D.tabs.filter((t) => t.state === "working").length} working`}><TabTable D={D} acts={act} ask={setDlg} /><ClosedTabs list={D.closed || []} /></CCard>
        <CCard title="Chains" sum={`${running} running`}><ChainList D={D} act={act} ask={setDlg} /></CCard>
        <CCard title="Queue" sum={`${D.queued} waiting${D.queue.length > D.queued ? ` · ${D.queue.length - D.queued} stuck` : ""}`}><QueueList D={D} act={act} /></CCard>
        <Dialog dlg={dlg} close={() => setDlg(null)} />
      </>
    );
  }
  return <div className="cd" id="cd-root" data-page="conductor" ref={rootRef}>{content}</div>;
}

/* ---------------- Slow tab ----------------
   The slow list (hub-slow-log-place option B): one row per open entry of /speed/api/entries, the slowest
   timing of each. Pressing a row shows where the time went. Read only; an entry is closed with speed.cli. */
const SLOW_PARTS = [["restart", "The Hub restarting", "warn"], ["server", "The Hub working", "accent"], ["network", "The internet", "sl-net"], ["browser", "The browser drawing", "fg-mute"], ["unknown", "Not placed", "line-strong"]];
const SLOW_WHY = { restart: "the Hub was restarting", server: "the Hub was slow to answer", network: "the internet was slow", browser: "the browser was slow to draw it", unknown: "no cause could be placed" };
const SLOW_THING = { "": "a button", "tick box": "a tick box", menu: "a menu" };
const secs = (ms) => `${(ms / 1000).toFixed(ms < 995 ? 2 : 1)} s`;
const slowPage = (path) => (path === "/" ? "Home" : cap(path.replace(/^\/|\/$/g, "").replace(/-/g, " ").replace(/\//g, " / ")));
const slowWhy = (e) => (e.kind === "fallback" ? "Fell back to a plain page load"
  : `${e.kind === "press" ? `Pressed ${SLOW_THING[e.action] || e.action}` : "Opened"}: ${SLOW_WHY[e.main]}`);

function SlowTab({ list, failed }) {
  const [open, setOpen] = useState({});
  if (!list) return failed ? <div className="hub-error">Could not load the slow list.</div> : <Empty>Loading</Empty>;
  return (
    <MCard title="Slow moments" sum={list.length ? `${list.length} open` : ""}>
      {list.length ? <div className="sl-list">{list.map((e) => {
        const parts = SLOW_PARTS.filter(([k]) => k !== "unknown" || e.slowest.parts.unknown > 0);
        return (
          <div className="sl-item" key={e.id}>
            <button type="button" className="hub-row sl-row" aria-expanded={!!open[e.id]} onClick={() => setOpen({ ...open, [e.id]: !open[e.id] })}>
              <span className="sl-tx"><span className="sl-n">{slowPage(e.page)}</span><span className="sl-w">{slowWhy(e)}</span></span>
              <span className="sl-s">{secs(e.slowest.total)}</span>
            </button>
            {open[e.id] ? <div className="sl-more">
              <window.HubCharts.ShareStrip parts={parts.map(([k, label, tone]) => ({ label, tone, value: +(e.slowest.parts[k] / 1000).toFixed(2) }))} />
              <dl className="sl-parts">{parts.map(([k, label, tone]) => <React.Fragment key={k}><dt style={{ "--c": `var(--${tone})` }}>{label}</dt><dd>{`${(e.slowest.parts[k] / 1000).toFixed(2)} s`}</dd></React.Fragment>)}</dl>
            </div> : null}
          </div>
        );
      })}</div> : <p className="sl-none">Nothing slow this week.</p>}
    </MCard>
  );
}

/* ---------------- Shell: header, segmented tabs (?tab=wheel|claude|merges|slow), panes ---------------- */
const TABS = ["wheel", "claude", "merges", "slow"];
const TAB_LABEL = { wheel: "Wheel", claude: "Claude tabs", merges: "Merges", slow: "Slow" };

function MachinesApp() {
  const [tab, setTab] = useState(() => {
    const q = new URLSearchParams(location.search).get("tab");
    return TABS.includes(q) ? q : "wheel";
  });
  const [me, setMe] = useState(() => (window.hubWheel.state?.me_label) || "");
  useEffect(() => {
    document.querySelector("main.mc").setAttribute("data-react-mounted", "machines");
    return window.hubWheel.subscribe((s) => { if (s?.me_label) setMe(s.me_label); });
  }, []);
  // read here, not in the pane: the tab's own label carries the count
  const [slow, setSlow] = useState(() => ({ list: hubRead.last("/speed/api/entries")?.data.entries || null, failed: false }));
  useEffect(() => {
    const load = () => {
      if (document.hidden) return;
      hubRead("/speed/api/entries", (d, { kept, failed }) => setSlow((s) => ({ list: d && !(kept && s.list) ? d.entries : s.list, failed })));
    };
    load();
    document.addEventListener("visibilitychange", load);
    return () => document.removeEventListener("visibilitychange", load);
  }, [tab === "slow"]);
  const pick = (e) => {
    const b = e.target.closest("[data-tab]");
    if (!b) return;
    setTab(b.dataset.tab);
    history.replaceState(null, "", `?tab=${b.dataset.tab}`);
  };
  return (
    <>
      <header className="cd-head">
        <div className="cd-head-t"><h1>Machines</h1><p id="mc-sub">{me ? `You are on the ${me}` : " "}</p></div>
        <div className="cd-head-r">
          <div className="hub-tabs hub-tabs--segmented" role="tablist" aria-label="machines" onClick={pick}>
            {TABS.map((t) => <button key={t} type="button" className="hub-tab" role="tab" data-tab={t} aria-selected={String(tab === t)}>{TAB_LABEL[t]}{t === "slow" && slow.list?.length ? ` ${slow.list.length}` : ""}</button>)}
          </div>
        </div>
      </header>
      <section className="mc-pane" data-pane="wheel" role="tabpanel" hidden={tab !== "wheel"}><WheelTab /></section>
      <section className="mc-pane" data-pane="claude" role="tabpanel" hidden={tab !== "claude"}><ConductorTab /></section>
      <section className="mc-pane" data-pane="merges" role="tabpanel" hidden={tab !== "merges"}><MergesTab /></section>
      <section className="mc-pane" data-pane="slow" role="tabpanel" hidden={tab !== "slow"}><SlowTab {...slow} /></section>
    </>
  );
}

class ErrorBoundary extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  render() {
    if (this.state.err) return <div className="hub-error">page failed to load: {String(this.state.err.message || this.state.err)}</div>;
    return this.props.children;
  }
}

window.MachinesUI.App = MachinesApp;
ReactDOM.createRoot(document.querySelector("main.mc")).render(<ErrorBoundary><MachinesApp /></ErrorBoundary>);
})();
