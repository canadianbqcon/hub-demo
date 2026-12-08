/* /conductor page: figures strip, then Tabs, Queue and Chains boards, drawn from /conductor/api/state every 5 s. */
(function () {
  const root = document.getElementById("cd-root");
  const API = "/conductor/api/";
  const HANDOFF_TOK = 260000; // past this a tab hands off; the bar warns from 85% of it
  const QUOTA_STOP = 80;      // ponytail: the quota_stop setting is not in the state payload, so the tick is fixed
  const LATE_S = 120;
  let D = null, failed = false, busy = false;

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const span = (s) => s < 45 ? "just now" : s < 3600 ? Math.round(s / 60) + " min" : s < 86400 ? Math.round(s / 3600) + " h" : Math.round(s / 86400) + " d";
  const ageOf = (iso) => { const t = Date.parse(iso); return Number.isNaN(t) ? null : Math.max(0, (Date.now() - t) / 1000); };
  const ago = (iso) => { const a = ageOf(iso); return a == null ? "none yet" : a < 45 ? "just now" : span(a) + " ago"; };
  const clock = (s) => { const d = new Date(String(s).replace(" ", "T")); return Number.isNaN(d.getTime()) ? "unknown" : d.toLocaleDateString([], { month: "short", day: "numeric" }) + ", " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); };

  const STATE = { working: ["Working", "accent"], idle: ["Idle", "good"], done: ["Finished a turn", "good"], blocked: ["Asking permission", "warn"] };
  const stateOf = (t) => t.focused ? ["You're in it", "accent"] : STATE[t.state] || ["Unknown, treated busy", "dim"];
  const KIND = { handoff: "Handoff", task: "Zero-input task", click: "Your click", mark: "Mark", chain: "Chain leg", leg: "Chain leg", burn: "Burn job" };
  const kindOf = (q) => KIND[q.kind] || KIND[String(q.key).split(":")[0]] || "Item";

  const bar = (f, tone) => `<div class="hub-track cd-track" aria-hidden="true"><span class="hub-bar ${tone ? "cd-bar-" + tone : ""}" style="width:${(f * 100).toFixed(1)}%"></span></div>`;
  const head = (t, sum) => `<div class="hub-section-head"><h2 class="hub-section-head-t">${t}</h2>${sum ? `<span class="hub-section-head-sum">${sum}</span>` : ""}</div>`;
  const card = (t, sum, body) => `<section class="hub-plate-card cd-card">${head(t, sum)}<div class="cd-card-b">${body}</div></section>`;
  const empty = (s) => `<div class="hub-empty-state">${s}</div>`;

  function figs() {
    const q = D.quota || {}, pct = typeof q.pct === "number" ? q.pct : null;
    const wait = D.oldest_wait == null ? "Nothing waiting" : span(D.oldest_wait);
    const tickAge = D.last_tick ? ageOf(D.last_tick) : null;
    const late = D.enabled && (tickAge == null || tickAge > LATE_S);
    const tick = !D.enabled ? "off" : D.last_tick ? ago(D.last_tick) : "none yet";
    const qbar = pct == null ? "" : `<div class="cd-qtrack">${bar(pct / 100, pct >= QUOTA_STOP ? "alert" : "")}<span class="cd-stop" style="left:${QUOTA_STOP}%" title="Stop at ${QUOTA_STOP}%"></span></div>`;
    return `<div class="hub-stat-figs cd-figs">
      <div class="hub-stat hub-stat-fig"><span class="hub-stat-v hub-stat-fig-n">${D.slots.held} of ${D.slots.cap}</span><span class="hub-stat-fig-l">Slots held · ${D.slots.yours} tabs yours, outside the cap</span></div>
      <div class="hub-stat hub-stat-fig"><span class="hub-stat-v hub-stat-fig-n">${pct == null ? "Unknown" : Math.round(pct) + "%"}</span><span class="hub-stat-fig-l">Of the 5-hour window · stops new work at ${QUOTA_STOP}%</span>${qbar}</div>
      <div class="hub-stat hub-stat-fig"><span class="hub-stat-v hub-stat-fig-n">${wait}</span><span class="hub-stat-fig-l">Oldest wait · ${D.queued} queued</span></div>
      <div class="hub-stat hub-stat-fig"><span class="hub-stat-v hub-stat-fig-n">${esc(D.last_delivery ? ago(D.last_delivery) : "None yet")}</span><span class="hub-stat-fig-l ${late ? "cd-fig-late" : ""}">Last delivery · last tick ${tick}</span></div></div>`;
  }

  function pageHead() {
    const q = D.quota || {};
    let quota = "quota not read yet";
    if (typeof q.age_s === "number" && q.state !== "missing") {
      quota = "quota read " + (q.age_s < 45 ? "just now" : span(q.age_s) + " ago");
      if (q.resets_at) { const m = Math.max(0, Math.round((q.resets_at * 1000 - Date.now()) / 60000)); quota += ", resets in " + (m >= 60 ? Math.floor(m / 60) + " h " + (m % 60) + " min" : m + " min"); }
    }
    return `<header class="cd-head"><div class="cd-head-t"><h1>Conductor</h1><p>${D.enabled ? "Routing every 20 s" : "Off: nothing new opens or gets typed into"} · ${quota}</p></div>
      <div class="cd-head-r"><label class="hub-chip-toggle cd-switch"><input type="checkbox" data-act="toggle" ${D.enabled ? "checked" : ""}> <span>${D.enabled ? "Conductor on" : "Conductor off"}</span></label>
      ${D.enabled ? `<button class="hub-btn hub-btn--danger cd-btn" data-act="stop">Stop everything new</button>` : ""}</div></header>`;
  }

  function tabTable() {
    if (!D.tabs.length) return empty("No Claude tabs open.");
    const rows = D.tabs.map((t) => {
      const [l, tone] = stateOf(t), tok = t.ctx_tokens, f = tok ? Math.min(1, tok / HANDOFF_TOK) : 0;
      const file = t.owner_file ? `<span class="cd-file">${esc(String(t.owner_file).replace(/^\.(pending|handoff)\//, ""))}</span>` : `<span class="cd-mute">No pending or handoff file</span>`;
      const act = t.focused ? `<span class="cd-mute">yours, never closed</span>` : `<button class="hub-btn cd-btn" data-act="close" data-k="${esc(t.tab_id)}">Close</button>`;
      return `<tr class="${t.focused ? "cd-focus" : ""}"><td><b class="cd-name">${esc(t.title)}</b><span class="cd-sub">${esc(t.pane_id)} · ${t.opened_by === "conductor" ? "Opened by conductor" : "Opened by you"}</span></td>
        <td><span class="hub-dot cd-dot" style="--dot-color:var(--${tone === "dim" ? "fg-faint" : tone})">${esc(l)}</span></td>
        <td class="cd-hide-ph">${file}</td>
        <td class="cd-ctx">${bar(f, f >= 0.85 ? "warn" : "")}<span class="cd-sub">${tok ? Math.round(tok / 1000) + "k of 260k" : "No reading"}</span></td>
        <td class="cd-act">${act}</td></tr>`;
    }).join("");
    return `<table class="hub-table cd-tbl"><thead><tr><th>Tab</th><th>State</th><th class="cd-hide-ph">Working on</th><th>Context to handoff</th><th><span hidden>Action</span></th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  function queueList() {
    if (!D.queue.length) return empty("Nothing waiting. Clicks, marks and handoffs land here first.");
    return `<ul class="cd-list">${D.queue.map((q) => `<li class="hub-row cd-row"><div class="hub-row-meat"><div class="hub-row-title">${esc(q.label)}</div>
      <div class="hub-row-sub">${kindOf(q)} · waiting ${q.wait_s == null ? "unknown" : span(q.wait_s)}${q.reason ? " · " + esc(q.reason) : ""}</div></div>
      <span class="cd-ra"><button class="hub-btn cd-btn" data-act="cancel" data-k="${esc(q.key)}">Cancel</button></span></li>`).join("")}</ul>`;
  }

  function chainList() {
    const live = D.chains.filter((c) => c.state !== "ended");
    const ended = D.chains.length - live.length;
    const tail = ended ? `<p class="cd-ended">${ended} ended ${ended === 1 ? "chain" : "chains"} hidden</p>` : "";
    if (!live.length) return empty("No running chains.") + tail;
    return `<ul class="cd-list">${live.map((c) => `<li class="hub-row cd-row"><div class="hub-row-meat"><div class="hub-row-title">${esc(c.name)} <span class="hub-pill cd-pill ${c.state === "running" ? "is-good" : ""}">${esc(c.state || "unknown")}</span></div>
      <div class="hub-row-sub"><span class="cd-legs">${c.legs.map((l) => `<i class="cd-leg s-${esc(l.state)}" role="img" aria-label="Leg ${esc(l.seq)}: ${esc(l.state)}" title="Leg ${esc(l.seq)}: ${esc(l.state)}"></i>`).join("")}</span> ${c.legs.length} legs${c.last && c.last.at ? " · last " + clock(c.last.at) : ""}</div></div>
      <span class="cd-ra"><button class="hub-btn hub-btn--danger cd-btn" data-act="end" data-k="${esc(c.name)}">End chain</button></span></li>`).join("")}</ul>${tail}`;
  }

  function paint() {
    if (!D) { root.innerHTML = failed ? `<div class="hub-error">Could not load the conductor state.</div>` : empty("Loading"); return; }
    const y = window.scrollY, running = D.chains.filter((c) => c.state === "running").length;
    // the 5 s repaint replaces every node: put keyboard focus back on the same control
    const f = document.activeElement && root.contains(document.activeElement) ? document.activeElement.dataset : null;
    root.innerHTML = pageHead() + figs()
      + card("Tabs", D.tabs.length + " Claude tabs", tabTable())
      + `<div class="cd-2">` + card("Queue", D.queued + " waiting", queueList()) + card("Chains", running + " running", chainList()) + `</div>`;
    root.dataset.mounted = "1";
    window.scrollTo(0, y);
    if (f && f.act) root.querySelector(`[data-act="${f.act}"]${f.k ? `[data-k="${CSS.escape(f.k)}"]` : ""}`)?.focus({ preventScroll: true });
  }

  async function load() {
    if (busy) return;
    try { const r = await fetch(API + "state"); if (!r.ok) throw new Error(r.status); D = await r.json(); failed = false; }
    catch (_e) { failed = !D; }
    paint();
  }

  async function post(path, body) {
    busy = true;
    try {
      const r = await fetch(API + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      if (!r.ok) { const e = await r.json().catch(() => ({})); alert(e.error || "That did not go through."); }
    } catch (_e) { alert("That did not go through."); }
    busy = false;
    load();
  }

  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b || b.tagName === "INPUT") return;
    const a = b.dataset.act, k = b.dataset.k;
    if (a === "stop") post("enabled", { on: false });
    else if (a === "cancel") post("item/" + encodeURIComponent(k) + "/cancel");
    else if (a === "close" && confirm("Close this tab?")) post("tab/" + encodeURIComponent(k) + "/close");
    else if (a === "end" && confirm("End chain " + k + "?")) post("chain/" + encodeURIComponent(k) + "/end");
  });
  root.addEventListener("change", (e) => { if (e.target.dataset.act === "toggle") post("enabled", { on: e.target.checked }); });

  load();
  setInterval(load, 5000);
})();
