/* /machines shell: the segmented tabs (?tab=wheel|claude|merges). The panes are filled by their own scripts. */
(() => {
  const TABS = ["wheel", "claude", "merges"];
  const q = new URLSearchParams(location.search).get("tab");
  const show = (tab) => {
    document.querySelectorAll(".mc [data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
    document.querySelectorAll(".mc [data-pane]").forEach((p) => { p.hidden = p.dataset.pane !== tab; });
  };
  document.querySelector(".mc .hub-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]");
    if (!b) return;
    show(b.dataset.tab);
    history.replaceState(null, "", "?tab=" + b.dataset.tab);
  });
  show(TABS.includes(q) ? q : "wheel");
  const sub = document.getElementById("mc-sub");
  const paint = (s) => { if (s && s.me_label) sub.textContent = "You are on the " + s.me_label; };
  if (window.hubWheel) { paint(window.hubWheel.state); window.hubWheel.subscribe(paint); }
})();

/* Wheel tab (wheel-tab option B): two machine cards, each naming its state, actions on the card they belong to.
   Everything is read from window.hubWheel.state; a button POSTs, then re-reads. No optimistic UI. */
(() => {
  const mount = document.getElementById("machines-wheel");
  const hw = window.hubWheel;
  if (!mount || !hw) return;
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const GLYPH = '<svg class="wbx-g" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="6.6"/><circle cx="9" cy="9" r="1.9"/><path d="M9 10.9v4.7M7.2 8.5 2.6 7.3M10.8 8.5l4.6-1.2"/></svg>';
  let unreachable = false, waiting = null, note = "";
  const btn = (act, label, accent) => `<button type="button" class="hub-btn${accent ? " hub-btn--accent" : ""}" data-act="${act}">${esc(label)}</button>`;
  const ago = (at) => {
    const m = Math.floor((Date.now() - new Date(at).getTime()) / 60000);
    return !(m >= 1) ? "just now" : m < 60 ? m + " min" : Math.floor(m / 60) + " h";
  };
  const card = (name, pill, pillCls, rows, foot, off) => `<section class="hub-plate-card"><div class="wbx-mc"><div class="wbx-hd"><span class="wbx-tile${off ? " is-off" : ""}">${GLYPH}</span><span class="wbx-mname">${esc(name)}</span><span class="hub-pill wbx-pill ${pillCls}">${esc(pill)}</span></div>
    <div class="wbx-kv">${rows.map((r) => `<div>${esc(r[0])}<b>${esc(r[1])}</b></div>`).join("")}</div></div><div class="wbx-foot">${foot}</div></section>`;
  const rows = (hold, n) => [["Saves", hold ? "On" : "Off"], ["Scheduled jobs", hold ? "Run here" : "Off"], ["Databases", hold ? "Open" : "Flagged read-only"], ["Wheel record", n == null ? "None" : "#" + n]];
  const sub = (t) => `<span class="wbx-sub">${esc(t)}</span>`;
  const act = (...b) => `<div class="wbx-act">${b.join("")}</div>`;

  const paint = (s) => {
    if (!s || !s.me_label) return;
    const other = hw.other(s), me = s.me_label, st = s.state, ask = s.ask;
    const warn = `Anything ${other} saved since it last sent will need a merge when it returns.`;
    let mePill = s.holds ? "Has the wheel" : "View only", meCls = s.holds ? "is-hold" : "is-view";
    let otherPill = s.holds ? "View only" : "Has the wheel", otherCls = s.holds ? "is-view" : "is-hold";
    let foot = sub("You are on this machine");
    if (s.holds) {
      if (ask) { otherPill = "Asking, " + ago(ask.at); otherCls = "is-ask"; }
      if (st === "idle" && ask) foot = sub("Handing over finishes running jobs and sends this machine's data first.") + act(btn("keep", "Keep it"), btn("handover", "Hand over to " + other, true));
      else if (st === "releasing" && s.job && waiting !== s.job.name) foot = sub(`A job is still running (${s.job.name}). Keep waiting, or hand over now?`) + act(btn("wait", "Keep waiting"), btn("handover-now", "Hand over now", true));
      else if (st === "releasing") { mePill = "Handing over"; meCls = "is-ask"; foot = sub(s.job ? `Waiting for ${s.job.name} to finish, then sending this machine's data.` : "Handing over: finishing jobs, then sending this machine's data."); }
      else if (st === "taken_offline") foot = sub(s.error || "Taken offline, not yet sent. The wheel record goes out at the next run.");
      // only the Hub's wait thread leaves a holder stuck, before the release script ran: nothing was sent
      else if (st === "stuck") foot = sub("Handover stopped before anything was sent." + (s.error ? " " + s.error : "")) + act(btn("keep", "Keep the wheel", true));
    } else if (st === "asking") {
      mePill = "Asking"; meCls = "is-ask";
      foot = s.scan ? sub(`${other} finished handing over at ${s.scan.at}, its data arrived. Take the wheel?`) + act(btn("take-expect", "Take the wheel", true))
        : sub(`Waiting for ${other} to answer. It finishes its jobs and sends its data first.`);
    } else if (st === "taking") { mePill = "Taking"; meCls = "is-ask"; foot = sub(`Taking the wheel: fetching ${other}'s data and starting up.`); }
    else if (st === "stuck") { mePill = "Stuck"; meCls = "is-ask"; foot = sub(s.error || "Handover stuck: the data went out, the wheel record did not.") + sub(warn) + act(btn("take-force", "Take the wheel anyway", true)); }
    else if (unreachable) foot = sub(`${other} can't be reached.`) + sub(warn) + act(btn("take-force", "Take the wheel anyway", true));
    else foot = (s.answer && s.answer.no ? sub(`${other} said no.`) : "") + sub(`Asks ${other} to finish its jobs and send its data first.`) + act(btn("ask", "Ask for the wheel", true));
    if (note) foot += sub(note);
    const mine = card(me, mePill, meCls, rows(s.holds, s.number), foot, !s.holds);
    const theirs = card(other.charAt(0).toUpperCase() + other.slice(1), otherPill, otherCls, rows(!s.holds, s.number), sub("Not this machine"), s.holds);
    mount.innerHTML = `<div class="wbx-pair">${s.holds ? mine + theirs : theirs + mine}</div>`;
  };

  mount.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const a = b.dataset.act;
    if (a === "wait") { waiting = hw.state.job && hw.state.job.name; return paint(hw.state); }
    const [path, body] = a === "take-force" ? ["take", { force: true }] : a === "take-expect" ? ["take", { expect: hw.state.scan.heads }] : [a];
    b.disabled = true;
    const res = await hw.post(path, body);
    unreachable = !!res.unreachable;
    note = res.error ? "That did not go through: " + res.error : "";
    paint(hw.state);
  });
  paint(hw.state);
  hw.subscribe((s) => { if (s.holds || s.state !== "idle") unreachable = false; paint(s); });
})();
