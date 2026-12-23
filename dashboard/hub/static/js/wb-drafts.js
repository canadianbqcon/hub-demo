/* Words he typed on a Workbench item and has not sent, kept in this browser so a reload, a rewritten set or
   a closed drawer never loses them (2026-12-22, a pick note typed three times). Loaded by workbench.html and by
   wb-drawer.js. One entry per hold target (`set:<slug>`, `doc:<path>`, `mark:<session>:<n>`,
   `topic:<build>:<key>`; holds.py), each box in it as {w: words, h: id of the waiting answer that carries them}.
   A box empties only when an answer carrying its words was sent. An Undo, a refusal or an answer that left the
   words out (a delete, a pick on another option) keeps them. No clocks are compared: the phone's, Windows' and
   WSL's differ.
   ponytail: entries for items that went away stay in storage; sweep them if it ever fills */
(() => {
  if (window.hubDrafts) return;
  const PRE = "hub.wbdraft:", mem = {};   // mem: storage blocked, so the words last the visit
  const load = (t) => {
    let o;
    try { o = JSON.parse(localStorage.getItem(PRE + t)); } catch { /* blocked or unreadable */ }
    o = o || mem[t];
    return o && typeof o === "object" ? o : {};
  };
  const save = (t, o) => {
    const any = Object.keys(o).length > 0;
    try { if (any) localStorage.setItem(PRE + t, JSON.stringify(o)); else localStorage.removeItem(PRE + t); delete mem[t]; } catch { mem[t] = o; }
  };
  const flat = (s) => String(s).replace(/\s+/g, " ").trim();
  const strings = (v) => (typeof v === "string" ? [flat(v)] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : []);
  const drop = (t, o, box) => {
    delete o[box];
    save(t, o);
    document.dispatchEvent(new CustomEvent("hub:draftsent", { detail: { target: t, box } }));
  };
  function settle(h) {
    if (h.answer?.kind === "delete") return;   // carries option titles, never his words
    (h.targets || []).forEach((t) => {
      const o = load(t);
      Object.keys(o).forEach((box) => {
        const e = o[box];
        if (h.state === "waiting") { if (e.h !== h.id && strings(h.answer).some((s) => s.includes(flat(e.w)))) { e.h = h.id; save(t, o); } }
        else if (e.h === h.id) { if (h.state === "sent") drop(t, o, box); else { delete e.h; save(t, o); } }
      });
    });
  }
  document.addEventListener("hub:holds", () => { window.hubHolds?.list?.().forEach(settle); });

  // answers still waiting when he left: asked for by id, since the listing forgets a settled one after 2 minutes
  const ids = [];
  try {
    Object.keys(localStorage).filter((k) => k.startsWith(PRE)).forEach((k) => {
      Object.values(load(k.slice(PRE.length))).forEach((e) => { if (e?.h && !ids.includes(e.h)) ids.push(e.h); });
    });
  } catch { /* blocked */ }
  const ready = !ids.length ? Promise.resolve()
    : fetch(`/workbench/api/holds?ids=${ids.map(encodeURIComponent).join(",")}`, { cache: "no-store", signal: AbortSignal.timeout(3000) })
      .then((r) => (r.ok ? r.json() : null)).then((d) => { (d?.holds || []).forEach(settle); }).catch(() => { /* the Hub restarting: the words stay */ });

  window.hubDrafts = {
    ready,   // resolves once those are settled: a box drawn before it could show words already sent
    get: (t, box) => load(t)[box]?.w || "",
    set(t, box, words) {
      const o = load(t);
      if (flat(words)) o[box] = { w: words }; else delete o[box];
      save(t, o);
    },
    // an answer sent outside a hold (the interview page's save queue): body is what went
    sent(t, body) {
      const o = load(t), said = strings(body);
      Object.keys(o).forEach((box) => { if (said.some((s) => s.includes(flat(o[box].w)))) drop(t, o, box); });
    },
  };
})();
