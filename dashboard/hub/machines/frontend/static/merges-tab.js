/* Merges tab on /machines: one set of three cards per open split (why it split, what differs, your rulings).
   Reads /merges/api/list, writes a ruling per click, Run opens a Claude tab. Option A of merges-tab. */
(() => {
  const root = document.getElementById("machines-merges");
  if (!root) return;
  const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const OK = '<svg class="mt-g" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>';
  const hm = (iso) => { const d = new Date(iso || ""); return isNaN(d) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); };  // times are UTC Z; shown local
  const val = (v) => (v === null || v === undefined || v === "" ? "empty" : String(v));
  const cap = (v) => v.charAt(0).toUpperCase() + v.slice(1);
  const ident = (a) => (Array.isArray(a) ? a.join(", ") : String(a));
  let recs = [], busy = false, err = "", loadErr = "";

  const card = (title, sum, body) => `<section class="hub-plate-card cd-card"><div class="hub-section-head"><h2 class="hub-section-head-t">${title}</h2><span class="hub-section-head-sum">${sum}</span></div>${body}</section>`;
  const seg = (items, sel, attrs) => `<div class="hub-tabs hub-tabs--segmented mt-seg" role="group">${items.map(([k, label]) =>
    `<button type="button" class="hub-tab${k === sel ? " is-on" : ""}" aria-pressed="${k === sel}" ${attrs} data-choice="${k}">${esc(label)}</button>`).join("")}</div>`;

  // ---- derive the rows once per record
  function rows(rec) {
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
          line: `<b>${esc(o)}</b> keeps its value and loses ${esc(rec.theirs_label)}'s. <b>${esc(t)}</b> is the other way round. <b>Newest</b> keeps the one saved last.` });
      }
      for (const d of plan.deletes || []) {
        const theirDel = /^they deleted/.test(d.why || "");
        out.push({ db, kind: "delete", id: d.id, what: ident(d.identity), where: `${cap(d.table)} · deleted on the ${theirDel ? rec.theirs_label : rec.ours_label}`,
          ours: theirDel ? "Unchanged" : "Deleted", theirs: theirDel ? "Deleted" : "Unchanged", choice: r.deletes[d.id],
          opts: [["drop", "Drop it"], ["keep", "Keep it"]],
          line: "<b>Drop it</b>: gone on both machines. <b>Keep it</b>: stays, the delete is undone." });
      }
      for (const [tbl, s] of Object.entries(plan.tables || {})) {
        if (s.theirs_only) out.push({ what: `${s.theirs_only} ${tbl} row${s.theirs_only > 1 ? "s" : ""}`, where: `${cap(db)} · only on ${rec.theirs_label}`, ours: "Not there", theirs: "Added", plain: "Comes in" });
        if (s.ours_only) out.push({ what: `${s.ours_only} ${tbl} row${s.ours_only > 1 ? "s" : ""}`, where: `${cap(db)} · only on ${rec.ours_label}`, ours: "Added", theirs: "Not there", plain: "Stays" });
      }
    }
    for (const f of rec.text || []) out.push({ what: f, where: "Text · changed on both", ours: "Edited", theirs: "Edited", plain: "You settle it in the Claude tab" });
    return out;
  }

  // ---- card 1: why it split, from the saves on each side
  function why(rec) {
    const groups = [];
    for (const w of [...rec.why].sort((a, b) => (a.at < b.at ? -1 : 1))) {
      const g = groups[groups.length - 1];
      if (g && g.side === w.side) { g.n++; g.to = w.at; } else groups.push({ side: w.side, machine: w.machine, n: 1, from: w.at, to: w.at });
    }
    const li = (cls, title, sub, time) => `<li class="${cls}"><span><b>${esc(title)}</b><span class="mt-sub">${esc(sub)}</span></span><time>${esc(time)}</time></li>`;
    const items = groups.map((g) => {
      const name = g.side === "ours" ? rec.ours_label : rec.theirs_label;
      const t = g.from === g.to ? hm(g.from) : `${hm(g.from)} to ${hm(g.to)}`;
      return li(g.side === "theirs" ? "is-away" : "", `${name} saved ${g.n} time${g.n > 1 ? "s" : ""}`, g.side === "theirs" ? "set aside, not sent" : "on this machine", t);
    });
    if (rec.forced) items.push(li("is-away", "The wheel was taken by force", "the other machine could not be reached", ""));
    return card("Why it split", `${groups.reduce((n, g) => n + g.n, 0)} saves on the two sides`, `<ol class="mt-tl">${items.join("")}</ol>`);
  }

  // ---- card 2: every difference
  function differs(rec, rs) {
    const ruled = (x) => (x.choice ? `<span class="mt-done">${OK}ruled</span>` : '<span class="mt-warn">You rule</span>');
    const body = rs.map((x) => `<tr><td><span class="cd-name">${esc(x.what)}</span><span class="cd-sub">${esc(x.where)}</span></td><td>${esc(x.ours)}</td><td>${esc(x.theirs)}</td><td>${x.opts ? ruled(x) : `<span class="mt-mute">${esc(x.plain)}</span>`}</td></tr>`).join("");
    const todo = rs.filter((x) => x.opts && !x.choice).length;
    return card("What differs", `${rs.length} difference${rs.length === 1 ? "" : "s"} · ${todo} to rule`,
      `<div class="cd-card-b"><table class="hub-table cd-tbl"><thead><tr><th>What</th><th>${esc(rec.ours_label)}</th><th>${esc(rec.theirs_label)}</th><th>Outcome</th></tr></thead><tbody>${body}</tbody></table></div>`);
  }

  // ---- card 3: rulings, progress, Run
  function rulings(rec, rs) {
    const ask = rs.filter((x) => x.opts);
    const left = rec.missing.length;
    const one = (x) => `<div class="mt-rule"><div class="mt-rule-h"><span class="mt-q">${esc(x.what)}</span><span class="mt-sub">${esc(x.where)}</span>${x.choice ? `<span class="mt-done mt-sub">${OK}ruled</span>` : '<span class="mt-sub mt-warn">to rule</span>'}</div>${seg(x.opts, x.choice, `data-id="${esc(rec.id)}" data-db="${esc(x.db)}" data-kind="${x.kind}" data-rid="${esc(x.id)}"`)}<p class="mt-kl">${x.line}</p></div>`;
    const prog = rec.progress.length ? `<ul class="mt-prog">${rec.progress.map((p) => `<li><time>${esc(hm(p.at))}</time><span>${esc(p.step || p.result || "")}</span></li>`).join("")}</ul>` : "";
    const running = rec.status === "running";
    const sub = left ? `${ask.length - left} of ${ask.length} ruled. Run opens at the last one.` : running ? "Running in a Claude tab. Type the merge line there when it asks." : `All ${ask.length} ruled. Opens a Claude tab; you type one merge line there.`;
    return card("Your rulings", `${ask.length - left} of ${ask.length} ruled`,
      `<div class="mt-body">${ask.map(one).join("") || '<p class="mt-kl">Nothing to rule here; the rest joins on its own.</p>'}</div>${prog}<div class="mt-run"><span class="mt-sub">${esc(err || sub)}</span><button type="button" class="hub-btn hub-btn--accent" data-run="${esc(rec.id)}" ${left || busy || running ? "disabled" : ""}>Run the merge</button></div>`);
  }

  function draw() {
    if (loadErr) {
      root.innerHTML = `<div class="hub-empty-state">Merges did not load · ${esc(loadErr)}</div>`;
      return;
    }
    if (!recs.length) {
      root.innerHTML = '<div class="hub-empty-state">No merge is open. The two machines agree.</div>';
      return;
    }
    const p = (t) => `<p class="mt-body mt-kl">${t}</p>`;
    const NOTE = {
      repo: (r) => card(`Unsent ${esc(r.repo)} saves`, esc(r.branch), p(`From <b>${esc(r.theirs_label)}</b> · side branch, not on main · <b>Run /merge</b> in a Claude tab`)),
      clash: (r) => card("Take stopped by a text clash", `${r.files.length} file${r.files.length === 1 ? "" : "s"}`, p(`Changed on both: ${r.files.map(esc).join(", ")} · <b>Run /merge</b> in a Claude tab`)),
      error: (r) => card("Split could not be read", esc(r.id), p(esc(r.error))),
    };
    root.innerHTML = recs.map((rec) => {
      if (rec.kind) return NOTE[rec.kind] ? NOTE[rec.kind](rec) : "";
      const rs = rows(rec);
      if (rec.agreed && !rs.length)
        return card("Already agreed", rec.id, `<p class="mt-body mt-kl">Both machines already say the ${esc(rec.agreed)} has the wheel. Only the wheel file differs, so there is nothing to rule.</p>`);
      return `<div class="mt-set" data-merge="${esc(rec.id)}">${why(rec)}${differs(rec, rs)}${rulings(rec, rs)}</div>`;
    }).join("");
  }

  async function load() {
    try {
      const r = await fetch("/merges/api/list");
      if (!r.ok) throw new Error(`the Hub answered ${r.status}`);
      recs = await r.json();
      loadErr = "";
    } catch (e) { recs = []; loadErr = e.message || "the Hub did not answer"; }
    draw();
  }
  async function post(url, body) {
    busy = true; err = "";
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
      if (!r.ok) err = ((await r.json().catch(() => ({}))).error) || "That did not go through.";
    } catch (_e) { err = "The Hub did not answer."; }
    busy = false;
    await load();
  }
  root.addEventListener("click", (e) => {
    const c = e.target.closest("[data-choice]");
    if (c) return post(`/merges/api/${encodeURIComponent(c.dataset.id)}/rule`, { db: c.dataset.db, kind: c.dataset.kind, id: c.dataset.rid, choice: c.dataset.choice });
    const run = e.target.closest("[data-run]");
    if (run && !run.disabled) post(`/merges/api/${encodeURIComponent(run.dataset.run)}/run`);
  });
  setInterval(() => { if (!busy && !document.hidden && recs.some((r) => r.status === "running")) load(); }, 5000);
  load();
})();
