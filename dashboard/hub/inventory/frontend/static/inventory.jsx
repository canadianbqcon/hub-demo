/* Inventory page (React port of inventory.js). Reads /inventory/api/*: a rail of computers,
   two tabs over the list (My programs, On this computer) and a scope strip. Uninstall asks
   first and only ever sends a program key; the server looks the command up.
   The page shell (ids invNav, invList, invScope, invModal, search, scan button) stays in
   inventory.html; React renders into the empty containers through portals. State lives in
   one mutable object S, as in the plain script; three counters repaint the rail and scope
   (full render), the list (list-only repaint) and the dialog. */
window.InventoryUI = window.InventoryUI || {};

(() => {
const { useState, useEffect, useLayoutEffect } = React;

const API = "/inventory/api/";
const CATS = ["Everyday apps", "Creative and media", "Games", "Developer tools", "Drivers and hardware", "Runtimes and system parts"];
// one colour per kind for the disk bar and its legend: the five chart series, a faint foreground for the sixth
const KIND_COLOR = { "Everyday apps": "var(--series-1)", "Creative and media": "var(--series-2)", "Games": "var(--series-3)", "Developer tools": "var(--series-5)", "Drivers and hardware": "var(--series-4)", "Runtimes and system parts": "color-mix(in oklab, var(--fg) 28%, transparent)" };
const HOOD = ["Drivers and hardware", "Runtimes and system parts"];
const GLYPH = {
  pc: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/>',
  mac: '<rect x="5" y="3" width="14" height="10" rx="1.5"/><path d="M3 17h18l-1.5 3h-15z"/>'
};
const $ = id => document.getElementById(id);
const size = mb => mb == null ? "" : mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.max(mb, 1)} MB`;
const total = xs => xs.reduce((a, i) => a + (i.size || 0), 0);

const S = { machines: [], progs: {}, merr: {}, sel: null, tab: "rec", q: "", only: null, open: {}, busy: false, error: "",
            upd: null, updBusy: false, updState: {}, dlg: null };
// set by App on mount: full = rail + list + scope, list = list only, modal = dialog (synchronous)
const R = { full: () => {}, list: () => {}, modal: () => {} };
const render = () => R.full();
const renderList = () => R.list();

function getJSON(url) {
  return fetch(url).then(r => r.json().then(j => { if (!r.ok) throw new Error(j.error || r.status); return j; }));
}
function say(msg) { $("statusMsg").textContent = msg; }

// ---- data ----
const isMacName = m => /mac/i.test(m.machine);
function hasMac() {
  return S.machines.some(m => isMacName(m) || (S.progs[m.machine] || []).some(p => p.side === "Mac"));
}
// the scanner already lays manual.json over programs.json
function current() { return S.sel && !S.sel.mac ? S.progs[S.sel.machine] || [] : []; }
function filt(xs) {
  const q = S.q.trim().toLowerCase();
  return xs.filter(i => !q || [i.name, i.publisher, i.cat, i.path].join(" ").toLowerCase().indexOf(q) >= 0);
}
function byCat(items) {
  const g = {};
  items.forEach(i => { (g[i.cat] = g[i.cat] || []).push(i); });
  return CATS.filter(k => g[k]).map(k => ({ name: k, items: g[k] }));
}
const byName = (a, b) => a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1;

// ---- rail ----
function RailTab({ id, label, g, n, on }) {
  const pick = () => {
    S.sel = id === "__mac" ? { mac: true } : S.machines.filter(m => m.machine === id)[0];
    S.only = null; drawer(false); render();
  };
  return (
    <button type="button" className={`hub-t3p-tab hub-nav-item${on ? " active" : ""}`} data-m={id} onClick={pick}>
      <span className="hub-t3p-tab-label hub-nav-label">
        <svg className="hub-t3p-tab-glyph" viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: g }} />{label}
      </span>
      <span className="inv-n">{n}</span>
    </button>
  );
}
const RailView = React.memo(function RailView({ v }) {
  if (!v) return null;
  return ReactDOM.createPortal(
    <React.Fragment>
      {S.machines.map(m => <RailTab key={m.machine} id={m.machine} label={m.machine} g={isMacName(m) ? GLYPH.mac : GLYPH.pc}
                                    n={(S.progs[m.machine] || []).length} on={!!(S.sel && S.sel.machine === m.machine)} />)}
      {!hasMac() ? <RailTab key="__mac" id="__mac" label="Mac" g={GLYPH.mac} n="-" on={!!(S.sel?.mac)} /> : null}
    </React.Fragment>, $("invNav"));
});

// ---- shared pieces ----
function OnChips({ i }) {
  const yes = S.machines.filter(m => (S.progs[m.machine] || []).some(p => p.key === i.key));
  return (
    <div className="inv-kv"><span>On computers</span>
      <b className="it-on">
        {yes.length ? yes.map(m => <span key={m.machine} className="hub-tag is-on">{m.machine}</span>) : <span className="hub-tag">none scanned</span>}
        {hasMac() ? null : <span className="hub-tag">Mac not scanned</span>}
      </b>
    </div>
  );
}
function Detail({ i }) {
  const local = S.sel?.local;
  const un = i.uninstall_text || (i.uninstall ? i.uninstall.join(" ") : "");
  const canRun = !!(i.uninstall?.length) && local;
  const why = !local ? "run on that computer" : !i.uninstall ? (!i.uninstall_text ? "no uninstaller registered" : i.side === "Windows" ? "run it in a Windows terminal" : "run in a terminal, needs sudo") : "";
  return (
    <div className="inv-det">
      <div className="inv-kv"><span>Installed in</span><code className="inv-cmd">{i.path || "not recorded by its installer"}</code></div>
      <div className="inv-kv"><span>Uninstall</span>
        <div className="inv-cmds"><code className="inv-cmd">{un || "no uninstaller registered"}</code>
          {i.registry_uninstall ? <code className="inv-cmd inv-cmd-alt">{`Windows registry: ${i.registry_uninstall}`}</code> : null}
        </div>
      </div>
      <div className="inv-kv"><span>Get it back</span><code className="inv-cmd">{i.restore || "reinstall by hand"}</code></div>
      <div className="inv-det-act">
        <button type="button" className="hub-btn hub-btn--danger inv-un" data-key={i.key} disabled={!canRun}
                onClick={() => confirmUninstall(i.key)}>Uninstall</button>
        {why ? <span className="inv-when">{why}</span> : null}
        {i.date ? <span className="inv-when">{`installed ${i.date}`}</span> : null}
      </div>
    </div>
  );
}
function Row({ i, withOn, right }) {
  const onToggle = ev => {
    const d = ev.target;
    if (d.open) S.open[d.dataset.key] = 1; else delete S.open[d.dataset.key];
  };
  return (
    <details className="ij-r" data-key={i.key} open={!!S.open[i.key]} onToggle={onToggle}>
      <summary><b>{i.name}</b>{right || null}</summary>
      {withOn ? <OnChips i={i} /> : null}
      <Detail i={i} />
    </details>
  );
}
function Card({ title, sum, children }) {
  return (
    <div className="hub-t3p-card hub-plate-card">
      <div className="hub-section-head"><span className="hub-section-head-t">{title}</span><span className="hub-section-head-sum">{sum}</span></div>
      {children}
    </div>
  );
}

// ---- list ----
function ListBody() {
  if (S.error) return <Card title="Could not load" sum="error"><p className="inv-note">{S.error}</p></Card>;
  if (!S.sel) return <p className="inv-note">loading</p>;
  if (S.sel.mac) {
    return <Card title="Mac" sum=""><p className="inv-note">Waits on the Mac's first scan</p></Card>;
  }
  const all = current();
  const rec = all.filter(i => HOOD.indexOf(i.cat) < 0);
  const nUpd = S.upd?.list ? S.upd.list.length : "";
  const tabBtn = (t, label, n) => (
    <button type="button" className={`hub-tab${S.tab === t ? " active" : ""}`} data-t={t} onClick={() => {
      S.tab = t; if (S.tab === "upd" && !S.upd && S.sel.local) loadUpd(true); render();
    }}>{label}{" "}<em>{n}</em></button>
  );
  const merr = S.merr[S.sel.machine] ? <p className="inv-note">{`Hand-added list not read: ${S.merr[S.sel.machine]}`}</p> : null;
  return (
    <React.Fragment>
      {merr}
      <div className="hub-tabs it-tabs">
        {tabBtn("rec", <><span className="it-full">My programs</span><span className="it-short">Mine</span></>, rec.length)}
        {tabBtn("now", <><span className="it-full">On this computer</span><span className="it-short">All</span></>, all.length)}
        {tabBtn("upd", "Updates", nUpd)}
      </div>
      <div className="it-body">{S.tab === "rec" ? <Records rec={filt(rec)} /> : S.tab === "now" ? <Now now={filt(all)} /> : <Updates />}</div>
    </React.Fragment>
  );
}
const ListView = React.memo(function ListView({ lv }) {
  if (!lv) return null;
  return ReactDOM.createPortal(<ListBody />, $("invList"));
});

// ---- updates: winget on this computer; the server only upgrades ids it just offered ----
function Updates() {
  if (!S.sel.local) return <Card title="Updates" sum="this computer only"><p className="inv-note">{`Open the Hub on ${S.sel.machine}`}</p></Card>;
  const u = S.upd;
  if (!u || u.loading) return <Card title="Updates" sum="checking"><p className="inv-note">Checking winget</p></Card>;
  if (u.error) return <Card title="Updates" sum="could not check"><p className="inv-note">{u.error}</p></Card>;
  const q = S.q.trim().toLowerCase();
  const xs = u.list.filter(i => !q || (`${i.name} ${i.id}`).toLowerCase().indexOf(q) >= 0);
  const ready = u.list.filter(i => !i.blocked).length;
  const rows = xs.slice().sort(byName).map(i => {
    const st = S.updState[i.id] || "";
    return (
      <div className="inv-upd-r" key={i.id}>
        <div className="inv-upd-n"><b>{i.name}</b><span className="inv-when">{`${i.version} → ${i.available}`}</span>
          {i.blocked ? <span className="inv-when">{i.blocked}</span> : null}
          {st ? <span className="inv-when">{st}</span> : null}
        </div>
        <button type="button" className="hub-btn inv-upd" data-id={i.id} disabled={!!(i.blocked || S.updBusy)}
                onClick={() => runUpd([i.id])}>Update</button>
      </div>
    );
  });
  return (
    <React.Fragment>
      <div className="inv-upd-top"><span className="inv-when">{u.list.length ? `${u.list.length} waiting` : "everything is current"}</span>
        <button type="button" className="hub-btn inv-upd-recheck" disabled={S.updBusy}
                onClick={() => { if (!S.updBusy) loadUpd(); }}>Check again</button>
        <button type="button" className="hub-btn hub-btn--accent inv-upd-all" disabled={!!(S.updBusy || !ready)}
                onClick={() => { if (S.upd?.list) runUpd(S.upd.list.filter(i => !i.blocked).map(i => i.id)); }}>{`Update all ${ready}`}</button>
      </div>
      <Card title="Updates" sum={xs.length + (q ? " match" : "")}>
        {rows.length ? rows : <p className="inv-note">{u.list.length ? "No updates match." : "No updates waiting."}</p>}
      </Card>
    </React.Fragment>
  );
}
// opening: the tab was opened or come back to, so the last copy may stand in. Otherwise he asked for a check and sees it run.
function loadUpd(opening) {
  if (!opening) { S.upd = { loading: true }; renderList(); }
  return new Promise(done => {
    hubRead(`${API}updates`, (d, { kept, failed, error }) => {
      if (d && !(kept && (!opening || S.upd?.list))) S.upd = { list: d.updates || [] };
      else if (failed && !S.upd?.list) S.upd = { error };
      else if (!S.upd) S.upd = { loading: true };
      renderList();
      if (!kept || failed) done();
    });
    if (!S.upd) { S.upd = { loading: true }; renderList(); }
  });
}
function runUpd(ids) {
  if (S.updBusy || !ids.length) return;
  S.updBusy = true; renderList();
  let done = 0, failed = 0;
  (function next() {
    if (!ids.length) {
      S.updBusy = false;
      say(`${done} updated${failed ? `, ${failed} failed` : ""}`);
      return loadUpd().then(() => { load().then(render); });
    }
    const id = ids.shift(), i = S.upd.list.filter(x => x.id === id)[0];
    const name = i ? i.name : id;
    S.updState[id] = "updating"; renderList(); say(`updating ${name}`);
    hubRead.saving(true);
    fetch(`${API}update`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) })
      .then(r => r.json().then(j => ({ s: r.status, j })))
      .then(x => {
        const ok = x.s === 200 && x.j.ok;
        if (ok) done++; else failed++;
        S.updState[id] = ok ? "updated" : x.s !== 200 ? `refused: ${x.j.error || x.s}` : `failed (exit ${x.j.exit}): ${String(x.j.output || "").trim().slice(-120)}`;
      }, e => { failed++; S.updState[id] = `failed: ${e.message}`; })
      .then(() => { hubRead.saving(false); renderList(); next(); });
  })();
}
function Records({ rec }) {
  if (!rec.length) return <p className="inv-note">No programs match.</p>;
  return (
    <React.Fragment>
      {byCat(rec).map(g => (
        <Card key={g.name} title={g.name} sum={g.items.length}>
          {g.items.slice().sort(byName).map(i => <Row key={i.key} i={i} withOn={true} />)}
        </Card>
      ))}
    </React.Fragment>
  );
}
function Now({ now }) {
  if (!now.length) return <p className="inv-note">No programs match.</p>;
  const groups = byCat(now);
  let g = groups.filter(x => x.name === S.only)[0];
  if (!g) g = groups.slice().sort((a, b) => total(b.items) - total(a.items))[0];
  const rows = g.items.slice().sort((a, b) => (b.size || -1) - (a.size || -1));
  return (
    <React.Fragment>
      <div className="hub-share ij-share" role="img" aria-label="Disk use by kind">
        {groups.map(x => <i key={x.name} style={{ "--c": KIND_COLOR[x.name], flexGrow: Math.max(total(x.items), 1) }} title={`${x.name} ${size(total(x.items))}`} />)}
      </div>
      <div className="ij-map">
        {groups.map(x => {
          const t = total(x.items);
          return (
            <button type="button" key={x.name} className={`hub-btn ij-b${g === x ? " on" : ""}`} data-c={x.name}
                    onClick={() => { S.only = x.name; render(); }}>
              <i className="ij-sw" style={{ background: KIND_COLOR[x.name] }} /><b>{x.name}</b><span>{`${size(t)} · ${x.items.length}`}</span>
            </button>
          );
        })}
      </div>
      <Card title={g.name} sum={`${size(total(rows))} · biggest first`}>
        {rows.map(i => <Row key={i.key} i={i} withOn={false} right={<span className="inv-num">{size(i.size) || "size unknown"}</span>} />)}
      </Card>
    </React.Fragment>
  );
}

// ---- scope strip ----
function ExporterLine({ name, e }) {
  const ok = e && e.outcome === "ok";
  const okAt = e?.last_success ? e.last_success.replace("T", " ").slice(0, 16) : "never";
  const word = ok ? "ok" : e && e.outcome === "absent" ? "absent" : (e?.outcome) || "unknown";
  const note = !e || ok ? "" : e.outcome === "absent" ? "not found in the Hub's environment" :
    [e.error, e.last_success ? `list shown is from ${okAt}` : ""].filter(Boolean).join(" · ");
  return (
    <React.Fragment>
      <div className="hub-kv-row"><span>{name}</span><b><span className={`hub-pill ${ok ? "is-good" : "is-warn"}`}>{word}</span></b></div>
      {note ? <div className="inv-exnote">{note}</div> : null}
    </React.Fragment>
  );
}
const ScopeView = React.memo(function ScopeView({ v }) {
  if (!v) return null;
  let body;
  if (!S.sel || S.sel.mac) {
    body = <div className="hub-detail-card"><div className="hub-detail-card-head">On Mac</div><div className="hub-kv-row"><span>scan</span><b>not scanned yet</b></div></div>;
  } else {
    const m = S.sel, all = current();
    const ex = Object.keys(m.exporters || {});
    body = (
      <React.Fragment>
        <div className="hub-detail-card"><div className="hub-detail-card-head">{`On ${m.machine}`}</div>
          <div className="hub-kv-row"><span>programs</span><b>{all.length}</b></div>
          <div className="hub-kv-row"><span>disk used</span><b>{size(total(all))}</b></div>
          <div className="hub-kv-row"><span>last scan</span><b>{m.scanned ? m.scanned.replace("T", " ").slice(0, 16) : "never"}</b></div>
        </div>
        {S.tab === "now" ? null : <div className="hub-detail-card"><div className="hub-detail-card-head">By kind</div>
          {byCat(all).map(g => (
            <div className="hub-kv-row" key={g.name}><span>{g.name}</span><b className="inv-kind"><span className="inv-cnt">{g.items.length}</span><i className="inv-sz">{size(total(g.items))}</i></b></div>
          ))}
        </div>}
        <div className="hub-detail-card"><div className="hub-detail-card-head">Scanner</div>
          {ex.length ? ex.map(k => <ExporterLine key={k} name={k} e={m.exporters[k]} />) : <div className="hub-kv-row"><span>no scanner report</span></div>}
        </div>
      </React.Fragment>
    );
  }
  return ReactDOM.createPortal(body, $("invScope"));
});

// ---- loading ----
const MACHINES = `${API}machines`, progsUrl = name => `${API}programs/${encodeURIComponent(name)}`;
const setProgs = (name, d) => { S.progs[name] = d?.programs || []; S.merr[name] = d?.manual_error || ""; };
function pickSel() {
  const keep = S.sel && !S.sel.mac ? S.machines.filter(m => m.machine === S.sel.machine)[0] : null;
  S.sel = keep || (S.sel?.mac ? S.sel : S.machines.filter(m => m.local)[0] || S.machines[0] || { mac: true });
}
// what this browser kept, for the very first draw. False when the machine it opens on has no kept list.
function fromCopy() {
  const ms = hubRead.last(MACHINES)?.data;
  if (!ms?.length) return false;
  const kept = ms.map(m => [m.machine, hubRead.last(progsUrl(m.machine))?.data]).filter(([, d]) => d);
  const at = ms.filter(m => m.local)[0] || ms[0];
  if (!kept.some(([name]) => name === at.machine)) return false;
  S.machines = ms;
  kept.forEach(([name, d]) => { setProgs(name, d); });
  pickSel();
  return true;
}
// opened, or come back to: a last copy fills what is empty, the live lists replace it
function open() {
  const asked = new Set(), out = new Set();
  const draw = () => { if (S.sel?.mac || S.progs[S.sel?.machine]) render(); };
  const settled = () => { if (!out.size && !S.busy) say(S.error ? "could not load" : "ready"); };
  out.add(MACHINES);
  hubRead(MACHINES, (ms, { kept, failed, error }) => {
    if (S.busy) return;                       // a scan is out: it reads everything again when it ends
    if (ms && !(kept && S.machines.length)) { S.machines = ms; pickSel(); S.error = ""; }
    if (!ms && !S.machines.length) { S.error = error; render(); }
    if (!kept || failed) out.delete(MACHINES);
    for (const { machine } of S.machines) {
      if (asked.has(machine)) continue;
      asked.add(machine); out.add(machine);
      hubRead(progsUrl(machine), (d, how) => {
        if (S.busy) return;
        if (!(how.kept && S.progs[machine]) && (d || !S.progs[machine])) { setProgs(machine, d); draw(); }
        if (!how.kept || how.failed) { out.delete(machine); settled(); }
      });
    }
    draw(); settled();
  });
}
function load() {
  return getJSON(MACHINES).then(ms => {
    S.machines = ms;
    return Promise.all(ms.map(m => getJSON(progsUrl(m.machine)).then(d => { setProgs(m.machine, d); }, () => { setProgs(m.machine); })));
  }).then(() => {
    pickSel();
    S.error = "";
  }).catch(e => { S.error = String(e.message || e); });
}

// ---- poll until the machine's scan stamp moves past `before`, then reload ----
function waitScan(m, before, doneMsg) {
  let tries = 0;
  (function poll() {
    getJSON(`${API}machines`).then(ms => {
      const now = ms.filter(x => x.machine === m.machine)[0];
      if ((now && now.scanned !== before) || ++tries > 90) {
        S.busy = false;
        return load().then(() => { render(); say(now && now.scanned !== before ? doneMsg : "scan still running, check back"); });
      }
      setTimeout(poll, 2000);
    }).catch(() => { if (++tries > 90) { S.busy = false; render(); say("scan status unavailable"); } else setTimeout(poll, 2000); });
  })();
}

// ---- scan now ----
function scan() {
  const m = S.sel; if (!m?.local || S.busy) return;
  const before = m.scanned; S.busy = true; render(); say(`scanning ${m.machine}`);
  fetch(`${API}scan`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then(r => {
    if (r.status !== 202) return r.json().then(j => { throw new Error(j.error || r.status); });
    waitScan(m, before, "scan finished");
  }).catch(e => { S.busy = false; render(); say(`scan did not start: ${e.message}`); });
}

// ---- uninstall: confirm dialog, then post the key only ----
const esck = e => { if (e.key === "Escape") closeDlg(); };
function closeDlg() {
  S.dlg = null; R.modal();
  $("invModal").hidden = true;
  document.removeEventListener("keydown", esck);
}
function confirmUninstall(key) {
  const i = current().filter(p => p.key === key)[0];
  if (!i?.uninstall) return;
  S.dlg = i; R.modal();
  $("invModal").hidden = false;
  document.addEventListener("keydown", esck);
  $("invNo").focus();
}
const ModalView = React.memo(function ModalView(_props) /* the mv prop only exists to re-render the memo */ {
  const i = S.dlg;
  if (!i) return null;
  return ReactDOM.createPortal(
    <div className="hub-modal" role="dialog" aria-modal="true" aria-labelledby="invMT">
      <div className="hub-modal-title" id="invMT">{`Uninstall ${i.name}?`}</div>
      <div className="hub-modal-body">{`This runs on ${S.sel.machine} and removes the program:`}<br /><code className="inv-cmd">{i.uninstall_text || i.uninstall.join(" ")}</code></div>
      <div className="hub-modal-actions">
        <button type="button" className="hub-modal-btn" id="invNo" onClick={closeDlg}>Cancel</button>
        <button type="button" className="hub-modal-btn hub-modal-btn--danger" id="invYes" onClick={() => { closeDlg(); runUninstall(i); }}>Uninstall</button>
      </div>
    </div>, $("invModal"));
});
function runUninstall(i) {
  const m = S.sel, before = m.scanned;
  say(`uninstalling ${i.name}`);
  fetch(`${API}uninstall`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: i.key }) })
    .then(r => r.json().then(j => ({ s: r.status, j })))
    .then(x => {
      if (x.s !== 200) return say(`uninstall refused: ${x.j.error || x.s}`);
      const msg = x.j.ok ? `${i.name} uninstalled` : `${i.name} uninstall failed (exit ${x.j.exit}): ${String(x.j.output || "").slice(-160)}`;
      S.busy = true; render(); say(`${msg}, rescanning`);
      waitScan(m, before, `${msg}, list updated`);
    }).catch(e => { say(`uninstall failed: ${e.message}`); });
}

// ---- phone drawer ----
function drawer(open) {
  $("invRail").classList.toggle("is-open", open);
  $("invScrim").hidden = !open;
  $("navToggle").setAttribute("aria-expanded", String(open));
}

// the static shell's own controls
function wire() {
  $("invQ").addEventListener("input", e => { S.q = e.target.value; renderList(); });
  $("invScan").addEventListener("click", scan);
  $("navToggle").addEventListener("click", () => { drawer(!$("invRail").classList.contains("is-open")); });
  $("invScrim").addEventListener("click", () => { drawer(false); });
  const scrim = $("invModal");
  scrim.onclick = e => { if (e.target === scrim) closeDlg(); };
}

function App() {
  const [v, setV] = useState(() => (fromCopy() ? 1 : 0));
  const [lv, setLv] = useState(0);
  const [mv, setMv] = useState(0);
  R.full = () => { setV(x => x + 1); setLv(x => x + 1); };
  R.list = () => { setLv(x => x + 1); };
  R.modal = () => { ReactDOM.flushSync(() => setMv(x => x + 1)); };
  // rail crumb, scan button and meta follow a full render, as render() did
  useLayoutEffect(() => {
    if (!v) return;
    const m = S.sel;
    $("crumbSection").textContent = m ? (m.mac ? "Mac" : m.machine) : "";
    $("invScan").disabled = S.busy || !(m?.local);
    $("invScan").textContent = S.busy ? "Scanning" : "Scan now";
    $("statusMeta").textContent = m && !m.mac ? `${current().length} programs` : "";
  }, [v]);
  useEffect(() => {
    document.querySelector(".body").setAttribute("data-react-mounted", "inventory");
    wire();
    say("loading");
    open();
    return hubRead.back(() => { open(); if (S.tab === "upd" && S.sel?.local && !S.updBusy) loadUpd(true); });
  }, []);
  return (
    <React.Fragment>
      <RailView v={v} />
      <ListView lv={lv} />
      <ScopeView v={v} />
      <ModalView mv={mv} />
    </React.Fragment>
  );
}

class ErrorBoundary extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  render() {
    if (this.state.err) {
      return ReactDOM.createPortal(<div className="hub-error">{`page failed to load: ${String(this.state.err.message || this.state.err)}`}</div>, $("invList"));
    }
    return this.props.children;
  }
}

window.InventoryUI.App = App;
const host = document.createElement("div");
host.id = "inventory-root";
host.hidden = true;
document.body.appendChild(host);
ReactDOM.createRoot(host).render(<ErrorBoundary><App /></ErrorBoundary>);
})();
