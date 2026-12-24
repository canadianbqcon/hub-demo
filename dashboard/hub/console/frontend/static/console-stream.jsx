/* console-stream: the page's one connection to the Console program, and what he pressed that is still on its way to a tab.
   Loaded before console.jsx, which draws what this keeps.
   Every stream starts with the whole state and then sends differences (live.py state, diff, apply).
   Promise chains, not async/await, and no object spread: babel's helpers would be top-level globals. */
window.ConsoleUI = window.ConsoleUI || {};
(() => {
  const { useState, useEffect, useSyncExternalStore } = React;

  // the program has a port of its own on this computer; at the https address it sits under the page's own
  const API = /^(localhost|127\.0\.0\.1):5002$/.test(location.host) ? "http://" + location.hostname + ":5004" : "";
  const RETRY = 2000, QUIET = 25000;  // ms; the program says something at least every 10 s
  const WAIT = 120000, SETTLING = 20000, AGAIN = 500, SHOWN = 3000;  // ms: for a tab or a new conversation; for its prompt box; between tries; for the row to show a switch
  const signIn = () => location.assign("/login");

  // GET without a body, else POST; last: it outlives the page. Fails with .message for him and .status (none when nothing answered).
  const call = (path, body, last) => fetch(API + path, body === undefined ? {credentials: "include"}
    : {method: "POST", credentials: "include", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body), keepalive: !!last})
    .then((r) => r.json().catch(() => null).then((d) => {
      if (r.status === 401) signIn();
      if (r.ok && d) return d;
      const e = new Error((d && d.error) || "HTTP " + r.status);
      e.status = r.status;
      e.again = !!(d && d.again);  // nothing was handed over: the same press may go again
      throw e;
    }), () => { throw new Error("not connected"); });

  function apply(prev, d) {
    const out = {rail: d.rail || prev.rail, tab: "tab" in d ? d.tab : prev.tab};
    if (!d.part) return out;
    const old = prev.tab, t = out.tab = Object.assign({}, old, d.part), c = d.part.cards, g = d.part.draft;
    if (c) {
      const drop = new Set(c.drop), cards = new Map();
      old.cards.forEach((x) => { if (!drop.has(x.key)) cards.set(x.key, x); });
      c.add.forEach((x) => cards.set(x.key, x));
      t.cards = Array.from(cards.values());
    }
    if (g && g.grow) {
      const more = new Map(g.grow.map((x) => [x.key, x.text]));
      t.draft = old.draft.map((x) => more.has(x.key) ? {key: x.key, text: x.text + more.get(x.key)} : x);
    }
    return out;
  }

  // a whole state after a reconnect: a card that did not change stays the same object, so it is not drawn again
  function keep(prev, now) {
    const a = prev && prev.tab, b = now.tab;
    if (!a || !b || a.pane !== b.pane || a.session_id !== b.session_id) return now;
    const old = new Map(a.cards.map((c) => [c.key, c]));
    b.cards = b.cards.map((c) => { const o = old.get(c.key); return o && JSON.stringify(o) === JSON.stringify(c) ? o : c; });
    return now;
  }

  // One stream while the page is visible or something is still on its way, tried again every 2 s.
  // on.state gets every state, on.link true or false.
  function connect(pane, on) {
    let over = false, ctl = null, timer = 0, state = null;
    const read = (body, alive) => new Promise((ok, no) => {
      const rd = body.getReader(), dec = new TextDecoder();
      let buf = "";
      const next = () => rd.read().then((x) => {
        if (x.done) { ok(); return; }
        alive();
        buf += dec.decode(x.value, {stream: true});
        const parts = buf.split("\n\n");
        buf = parts.pop();
        parts.forEach((p) => {
          const m = /^event: (state|diff)\ndata: ([\s\S]*)$/.exec(p);
          if (!m || over) return;
          state = m[1] === "state" ? keep(state, JSON.parse(m[2])) : apply(state, JSON.parse(m[2]));
          if (m[1] === "state") retell();
          on.state(state);
          on.link(true);
        });
        next();
      }).catch(no);
      next();
    });
    const run = () => {
      clearTimeout(timer);
      if (over || ctl || !wanted()) return;
      const mine = ctl = new AbortController();
      let beat = 0;
      const alive = () => { clearTimeout(beat); beat = setTimeout(() => mine.abort(), QUIET); };
      alive();
      fetch(API + "/console/api/stream" + (pane ? "?pane=" + encodeURIComponent(pane) : ""), {credentials: "include", cache: "no-store", signal: mine.signal})
        .then((r) => { if (r.status === 401) { over = true; signIn(); } if (!r.ok) throw new Error("HTTP " + r.status); return read(r.body, alive); })
        .catch(() => {})
        .then(() => {
          clearTimeout(beat);
          if (ctl !== mine) return;  // closed on purpose: another tab, or the page went out of sight
          mine.abort();
          ctl = null;
          on.link(false);
          if (!over) timer = setTimeout(run, RETRY);
        });
    };
    const shut = () => { clearTimeout(timer); const c = ctl; ctl = null; if (c) c.abort(); };
    const wanted = () => document.visibilityState === "visible" || working();
    const seen = () => { if (wanted()) run(); else shut(); };
    rest = seen;
    document.addEventListener("visibilitychange", seen);
    run();
    return () => { over = true; document.removeEventListener("visibilitychange", seen); shut(); };
  }

  // {rail, tab, pane, on}: rail null before the first state; pane is the one tab belongs to; on false when not connected
  function useStream(pane) {
    const [got, setGot] = useState({rail: null, tab: null, pane: null, on: true});
    useEffect(() => {
      let frame = 0, next = null, linked = true;
      const draw = () => { frame = 0; const n = next; setGot((g) => ({rail: n ? n.rail : g.rail, tab: n ? n.tab : g.tab, pane: n ? pane : g.pane, on: linked})); };
      const soon = () => { if (!frame) frame = requestAnimationFrame(draw); };  // many pieces in one frame are drawn once
      const stop = connect(pane, {state: (s) => { next = s; heard(s); soon(); }, link: (v) => { if (v !== linked) { linked = v; soon(); } }});
      return () => { cancelAnimationFrame(frame); stop(); };
    }, [pane]);
    return got;
  }

  // ── each tab's message box: what is typed, its files, the last refusal, the messages not in the conversation yet,
  //    and the model and effort he picked that the tab does not show yet ──
  // A tab goes by its key: its pane, or for a tab opened on this page a key of our own, made before the pane exists.

  const boxes = {}, readers = new Set();
  const EMPTY = {text: "", files: [], err: "", out: [], want: {}, stuck: ""};  // stuck: text the page could not take out of the terminal's box
  const box = (key) => boxes[key] || EMPTY;
  const tell = () => readers.forEach((f) => f());
  const setBox = (key, patch) => { boxes[key] = Object.assign({}, box(key), patch); tell(); tellUnsent(key); };
  const listen = (f) => { readers.add(f); return () => readers.delete(f); };
  const useBox = (key, part) => useSyncExternalStore(listen, () => part ? box(key)[part] : box(key));
  // a letter typed is kept without drawing anything; only empty or not empty changes what is on screen
  const type = (key, text) => {
    const b = box(key);
    if (b === EMPTY || !b.text.trim() !== !text.trim()) setBox(key, {text: text}); else b.text = text;
  };

  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  const cap = (v) => v ? v.charAt(0).toUpperCase() + v.slice(1) : "not known";
  const patchOut = (key, id, patch) => setBox(key, {out: box(key).out.map((x) => x.id === id ? Object.assign({}, x, patch) : x)});

  // ── Clear on any device, and a tab that closes by itself (make_room in api.py), leave a tab alone while something of his for
  //    it is in no conversation. So the program is told of each tab this page holds words, files or a message not handed over yet for ──
  const PAGE = newId(), HOUR = 3600000;  // what the program was told counts for a day
  const told = {};  // pane: {text: what it was last told, undefined: not known, so tell it again, at, busy, again: told anew while busy}
  const unsent = (key) => {
    const b = box(key);
    // a message handed over is the program's to follow (undelivered and _note_lost in live.py)
    return !!(b.text.trim() || b.files.length || b.out.some((m) => m.state !== "sent"));
  };
  const back = {};  // key: ids of messages that did not arrive whose words went into the message box, until the program knows
  const unsentAt = (pane) => "/console/api/tab/" + encodeURIComponent(pane) + "/unsent";
  function tellUnsent(key) {
    const pane = paneOf(key), row = pane && rows[pane];
    if (!row) return;
    const t = told[pane] || (told[pane] = {}), now = unsent(key), ids = back[key] || [];
    if (t.busy || (!ids.length && t.text === now && (!now || Date.now() - t.at < HOUR))) return;
    let more = false;
    t.busy = true; t.text = undefined;  // until the answer nobody here knows what the program has
    call(unsentAt(pane), {session_id: row.session_id, page: PAGE, text: now, back: ids})
      .then(() => { back[key] = back[key] && back[key].filter((i) => ids.indexOf(i) < 0); more = true; if (!t.again) { t.text = now; t.at = Date.now(); } }, () => { more = t.again; })  // else the next state asks again
      .then(() => { t.busy = t.again = false; if (more) tellUnsent(key); });
  }
  // the program may have started again, or noted something itself: what it was told before does not count
  const untold = (pane) => { const t = told[pane]; if (t) { t.text = undefined; t.again = !!t.busy; } };
  const retell = () => Object.keys(told).forEach(untold);
  // what stands on this page goes with it, unless the browser keeps the page and shows it again
  window.addEventListener("pagehide", () => Object.keys(told).forEach((pane) => {
    if (told[pane].text !== false && rows[pane]) call(unsentAt(pane), {session_id: rows[pane].session_id, page: PAGE, text: false}, true).catch(() => {});
  }));
  window.addEventListener("pageshow", (e) => { if (e.persisted) { retell(); Object.keys(boxes).forEach(tellUnsent); } });

  // a message's words and files go into the message box, above anything typed since
  const putBack = (key, m, more) => {
    const b = box(key);
    setBox(key, Object.assign(m.quick ? {} : {text: [m.text, b.text].filter((s) => s.trim()).join("\n"), files: m.files.filter((f) => !f.bad).concat(b.files)}, more));
  };

  // a refused message: out of the thread, back into the message box of its own tab
  function giveBack(key, id, why) {
    const m = box(key).out.find((x) => x.id === id);
    if (!m) return;
    gave[id] = true;
    back[key] = (back[key] || []).concat(id);
    putBack(key, m, {err: why, out: box(key).out.filter((x) => x !== m)});
  }

  // A message he stopped, or whose enter got lost, stands in the terminal's box (view.box.back). The page takes it out of
  // there and into its own message box, so nothing he does next is held up by it. Once per text, until that box is seen empty.
  // One that is out of that box already waits in the program (loose) and is asked for until this page has it.
  const gave = {}, kept = {};  // id: its words are in the message box already; id: the message as he wrote it, gone from the thread
  const took = {};  // key: the text last taken
  const boxTag = (b) => (b.loose ? "waits " : "") + b.text;
  const boxedIds = (view) => Object.keys(view.outcomes).filter((id) => view.outcomes[id].state === "boxed");
  const sentHere = (view) => boxedIds(view).some((id) => kept[id] || gave[id]);
  function takeBoxed(key, view) {
    const b = view.box, tag = boxTag(b), ids = boxedIds(view), id = ids.find((x) => kept[x]);
    if (took[key] === tag) return;
    took[key] = tag;
    // he may have changed it there: then the words are what the program read, his files' paths among them.
    // answers to a report are no message: their picks are free again
    const known = b.loose ? b.text : b.of || b.text;
    const put = (words, edited, more) => {
      const m = id && !edited ? kept[id] : {text: words, files: [], quick: !edited && (/^Report decisions \(from/.test(words) || ids.some((x) => gave[x]))};
      if (id) { delete kept[id]; gave[id] = true; }
      putBack(key, m, more);
    };
    call("/console/api/tab/" + encodeURIComponent(view.pane) + "/box", {session_id: view.session_id, text: b.text, do: "take", page: PAGE}).then((d) => {
      untold(view.pane);
      put(d.text || known, d.edited, {err: d.left ? "some of it is still in the terminal's box: look at the tab" : ""});
    }, (e) => {
      untold(view.pane);
      // nobody knows whether that box is empty: the words are safe here, and the row over the message box shows what is left there
      if (!e.status) put(known, !!(b.loose && b.of), {err: "not connected: look at the tab before trying again", stuck: tag});
      else if (b.loose) delete took[key];
      else setBox(key, {stuck: tag});
    });
  }

  // ── tabs opened here ──

  let makings = {};  // key: {pane: null until herdr has it, err, done: its real row was on screen or he closed it, lv, from: the closed conversation it opens again}
  const keys = {};  // pane: the key of a tab opened here
  const keyOf = (pane) => keys[pane] || pane;
  const paneOf = (key) => makings[key] ? makings[key].pane : key;
  const setMaking = (key, patch) => { makings = Object.assign({}, makings); makings[key] = Object.assign({}, makings[key], patch); tell(); };
  const came = (key) => setMaking(key, {done: true, err: ""});  // its real row is on screen, or he closed one that did not open
  const useMakings = () => useSyncExternalStore(listen, () => makings);

  // the key of a new tab, at once; the tab itself comes behind. again: the key of one that did not open.
  // from: {session_id, name} of a closed conversation to open again; a second press while it is on its way is the same tab
  function openTab(again, from) {
    const way = from && Object.keys(makings).find((k) => { const m = makings[k]; return m.from && m.from.session_id === from.session_id && !m.done && !m.err; });
    if (way) return way;
    const key = again || "new-" + newId(), lv = {from: "", since: Date.now()}, was = makings[key], src = from || (was && was.from) || null;
    if (was && was.pane) delete keys[was.pane];
    leaving[key] = lv;
    setBox(key, {err: ""});
    setMaking(key, {pane: null, err: "", done: false, lv: lv, from: src});
    const mine = () => makings[key].lv === lv && !makings[key].done;
    const bad = (why) => {
      if (!mine()) return;
      setMaking(key, {err: why});
      takeBack(key, line(key).jobs.filter((j) => j.lv === lv), why);
      setBox(key, {err: ""});  // the reason stands in the thread, beside Try again
    };
    setTimeout(() => bad("the tab has not come up after two minutes"), WAIT);
    call(src ? "/console/api/past/" + encodeURIComponent(src.session_id) + "/open" : "/console/api/tabs/new", {}).then((d) => {
      if (!mine()) return;
      if (!d.pane) throw new Error("herdr did not name the new tab");
      keys[d.pane] = key;
      setMaking(key, {pane: d.pane});
      pump(key);
    }).catch((e) => bad(e.message));
    return key;
  }

  // ── one ordered line of jobs per tab: messages and switches, one at a time, so no press waits for another ──

  const lines = {};  // key: {jobs, busy}
  const rows = {};  // pane: its newest row, also while the page is out of sight and draws nothing
  // key: the conversation its next jobs may not go to. from: "" for a tab not up yet, the old id once a /clear is sent,
  // null while that /clear is still in the line. A job made meanwhile holds it as lv and goes to the id that comes after.
  const leaving = {};
  const line = (key) => lines[key] || (lines[key] = {jobs: [], busy: false});
  const working = () => Object.keys(lines).some((k) => lines[k].jobs.length > 0);
  const CLEARS = /^\s*\/(clear|reset|new)(\s|$)/;
  let rest = null, clock = 0;  // rest: lets the stream go once nothing is on its way and the page is out of sight

  // where a job pressed now goes: the conversation on screen, or the one that is still to come
  function aim(key, sid) {
    const lv = leaving[key];
    if (lv && lv.from && Date.now() - lv.since > WAIT) { delete leaving[key]; return {sid: sid, lv: null}; }  // that /clear did nothing
    if (lv && (lv.from === null || !sid || sid === lv.from)) return {sid: null, lv: lv};
    delete leaving[key];
    return {sid: sid, lv: null};
  }

  function add(key, job) {
    line(key).jobs.push(job);
    words(key);
    pump(key);
    again();
  }

  // what stands under a message that has not gone out yet
  function words(key) {
    const out = box(key).out;
    let turn = "", changed = false;
    const said = {};
    line(key).jobs.forEach((j) => {
      if (j.kind === "switch") { turn = j.v; return; }
      said[j.id] = j.files.some((f) => !f.id) ? "Uploading" : j.lv && j.lv.from === "" && !j.sid ? "Sending when the tab is up" : turn ? "Sending after the switch to " + cap(turn) : "Sending";
    });
    const next = out.map((m) => { if (!said[m.id] || said[m.id] === m.word) return m; changed = true; return Object.assign({}, m, {word: said[m.id]}); });
    if (changed) setBox(key, {out: next});
  }

  // jobs that will not run: messages go back to the box in the order he wrote them, a switch back to what the tab has
  function takeBack(key, gone, why) {
    const l = line(key);
    gone.forEach((j) => {  // what he wrote after a Clear that never went out belongs where that Clear was going
      if (!j.makes) return;
      l.jobs.forEach((x) => { if (x.lv === j.makes) { x.lv = j.lv; x.sid = j.sid; } });
      if (leaving[key] === j.makes) { if (j.lv) leaving[key] = j.lv; else delete leaving[key]; }
    });
    l.jobs = l.jobs.filter((x) => gone.indexOf(x) < 0);
    gone.slice().reverse().forEach((j) => {
      if (j.kind === "send") { giveBack(key, j.id, why); return; }
      const row = rows[paneOf(key)];
      setBox(key, {err: cap(j.k) + (row && row[j.k] ? " is still " + cap(row[j.k]) : " did not change") + ": " + why});
      unwant(key, j.k);
    });
    words(key);
  }

  function pump(key) {
    const l = line(key), j = l.jobs[0], now = Date.now();
    if (!j || l.busy || j.hold > now) return;
    if (j.sid === null) {
      const pane = paneOf(key), sid = pane && rows[pane] ? rows[pane].session_id : "";
      if (!sid || sid === j.lv.from) {
        // a /clear gets one wait, counted from the /clear; a tab that is late may still come, so it gets one per message
        if (now - (j.lv.from ? j.lv.since : Math.max(j.lv.since, j.at)) > WAIT) {
          if (j.lv.from && leaving[key] === j.lv) delete leaving[key];
          takeBack(key, l.jobs.filter((x) => x.lv === j.lv), j.lv.from === "" ? "the tab has not come up after two minutes" : "the new conversation has not come up after two minutes");
          rested();
        }
        return;
      }
      j.sid = sid;
      j.began = j.began || now;
    }
    if (j.kind === "send" && j.files.some((f) => !f.id)) { words(key); return; }
    l.busy = true;
    const at = "/console/api/tab/" + encodeURIComponent(paneOf(key));
    if (j.kind === "send") patchOut(key, j.id, {state: "sending", sid: j.sid, word: "Sending"});
    (j.kind === "send" ? call(at + "/send", {session_id: j.sid, client_id: j.id, text: j.text, items: j.files.map((f) => f.id)})
      : call(at + "/switch", {session_id: j.sid, command: j.k, value: j.v})).then(() => {
      if (l.jobs.indexOf(j) < 0) return;  // the stream said first that it was refused: settle() gave it back
      l.jobs = l.jobs.filter((x) => x !== j);
      if (j.makes) { j.makes.from = j.sid; j.makes.since = Date.now(); }
      if (j.kind === "send") patchOut(key, j.id, {state: "sent", word: "Delivered"});
      else setTimeout(() => unwant(key, j.k), SHOWN);
    }, (e) => {
      if (l.jobs.indexOf(j) < 0) return;
      // A conversation that is only just there may not take keys yet. The program says when nothing was handed over, so
      // the same job may go again; no other answer is ever tried again.
      if (j.lv && e.again && Date.now() - j.began < SETTLING) {
        j.sid = null; j.hold = Date.now() + AGAIN;
        return;
      }
      // the messages behind a refused one come back with it: they were written to follow it
      takeBack(key, l.jobs.filter((x) => x === j || (j.kind === "send" && x.kind === "send") || !e.status),
        e.status ? e.message : "not connected: look at the tab before " + (j.kind === "send" ? "sending" : "switching") + " again");
    }).then(() => { l.busy = false; words(key); pump(key); again(); rested(); });
  }

  const pumpAll = () => Object.keys(lines).forEach(pump);
  const again = () => { if (!clock && working()) clock = setTimeout(() => { clock = 0; pumpAll(); again(); }, AGAIN); };
  const rested = () => { if (rest && !working()) rest(); };
  const heard = (s) => {
    s.rail.tabs.forEach((t) => { rows[t.pane] = t; });
    pumpAll();
    Object.keys(boxes).forEach((key) => { if (s.rail.tabs.some((t) => t.pane === paneOf(key))) tellUnsent(key); });  // rows keeps closed tabs too
  };
  // ponytail: iPhone Safari has no such question; a message still waiting there is lost with the page
  window.addEventListener("beforeunload", (e) => { if (working()) e.preventDefault(); });

  // m: {text, files, quick}; sid: the conversation on screen; view: its cards, null before they came. quick: a button's words, never put into the box
  function send(key, sid, view, m) {
    const mk = makings[key];
    if (mk && mk.err && !mk.pane) openTab(key);  // sending from a tab that did not open tries again
    const to = aim(key, sid), id = newId(), last = view && view.cards[view.cards.length - 1];
    const job = {kind: "send", id: id, sid: to.sid, lv: to.lv, at: Date.now(), hold: 0, text: m.text, files: m.files, makes: null};
    if (CLEARS.test(m.text)) job.makes = leaving[key] = {from: null, since: 0};
    const one = {id: id, sid: to.sid, text: m.text, files: m.files, quick: m.quick, at: new Date().toISOString(), state: "waiting", word: "Sending",
      off: to.lv ? -1 : view ? (last ? last.off : -1) : null};  // null: worked out when the conversation comes
    setBox(key, Object.assign({err: "", out: box(key).out.concat([one])}, m.quick ? {} : {text: "", files: []}));
    add(key, job);
  }

  // k: model or effort; is: what the tab has now. The page shows v from here on.
  function turn(key, sid, k, v, is) {
    const l = line(key), to = aim(key, sid), want = Object.assign({}, box(key).want);
    want[k] = v;
    setBox(key, {err: "", want: want});
    for (let i = l.jobs.length - 1; i >= (l.busy ? 1 : 0) && l.jobs[i].kind === "switch"; i--) {
      if (l.jobs[i].k === k) { l.jobs.splice(i, 1); break; }  // not out yet: the newer pick takes its place
    }
    if (v === is && !l.jobs.some((j) => j.k === k)) { unwant(key, k); words(key); rested(); return; }
    add(key, {kind: "switch", k: k, v: v, sid: to.sid, lv: to.lv, at: Date.now(), hold: 0});
  }

  // back to what the tab says, unless a switch of that kind is still in the line
  function unwant(key, k) {
    const b = box(key);
    if (!b.want[k] || line(key).jobs.some((j) => j.k === k)) return;
    const want = Object.assign({}, b.want);
    delete want[k];
    setBox(key, {want: want});
  }
  // the row on screen shows what he picked: nothing is left to wait for
  const confirm = (key, row) => ["model", "effort"].forEach((k) => { if (box(key).want[k] === row[k]) unwant(key, k); });

  // a file is there at once and goes up behind it; f.id comes when it is up, and a message that holds it waits for that
  function upload(key, list) {
    const all = Array.from(list || []);
    if (!all.length) return;
    const f = {key: newId(), id: "", bad: false, name: all.length === 1 ? all[0].name || "pasted.png" : all.length + " files"}, fd = new FormData();
    all.forEach((x) => fd.append("files", x, x.name || "pasted.png"));
    setBox(key, {err: "", files: box(key).files.concat([f])});
    fetch("/viewer/api/upload", {method: "POST", credentials: "same-origin", body: fd}).then(
      (r) => r.json().then((d) => { if (!r.ok) throw new Error((d && d.error) || ("HTTP " + r.status)); return d; }))
      .then((d) => { f.id = d.item.id; f.name = d.item.title || f.name; setBox(key, {files: box(key).files.slice()}); words(key); pump(key); },
        (e) => {
          const why = "Upload failed: " + e.message, l = line(key), i = l.jobs.findIndex((j) => j.kind === "send" && j.files.indexOf(f) >= 0);
          f.bad = true;
          if (i >= 0) { takeBack(key, l.jobs.filter((j, x) => x >= i && j.kind === "send"), why); pump(key); rested(); }
          else if (box(key).files.indexOf(f) >= 0) setBox(key, {err: why, files: box(key).files.filter((x) => x !== f)});
        });
  }

  const flat = (s) => s.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
  // what the tab's new state says of the messages on their way: landed, refused after all, or left behind by a /clear
  function settle(key, view) {
    if (!view.box) { delete took[key]; if (box(key).stuck) setBox(key, {stuck: ""}); }
    const out = box(key).out;
    if (!out.length) return;
    let floor = -1;
    const back = [], left = [];
    out.forEach((m) => {
      if (m.state === "waiting") { left.push(m); return; }
      const o = view.outcomes[m.id];
      if (o && o.card != null) floor = Math.max(floor, o.card);
      if (o && o.state === "boxed") { kept[m.id] = m; return; }  // takeBoxed or the row over the message box has it now
      if (o && o.state === "landed") return;  // Claude went on from it, or another page took it back
      if (o && (o.state === "refused" || o.state === "failed")) { back.push([m.id, o.error]); left.push(m); return; }
      if (m.sid !== view.session_id) { if (m.state === "sending") left.push(m); return; }
      let off = m.off;
      if (off === null) {  // sent before the conversation was on screen: only what came since can be this message
        const since = Date.parse(m.at) - 2000;
        off = view.cards.reduce((n, c) => Date.parse(c.at) < since ? Math.max(n, c.off) : n, -1);
      }
      // the program tells which card is this message. It stands there and not here (seen), but its words are kept until Claude
      // goes on from it: a stop before that takes it out of the conversation again
      const from = Math.max(off, floor), seen = !!o && o.card != null, card = o ? null : view.cards.find((c) => c.k === "you" && c.off > from && flat(c.text).indexOf(flat(m.text)) === 0);
      if (card) { floor = card.off; return; }
      // the program no longer knows it (it started again): it has landed once the tab rests with something newer than it
      if (m.told && !o && m.state !== "sending" && !view.works && view.cards.some((c) => c.off > from)) return;
      left.push(from !== m.off || (o && !m.told) || seen !== !!m.seen ? Object.assign({}, m, {off: from, told: m.told || !!o, seen: seen}) : m);
    });
    if (left.length !== out.length || left.some((m, i) => m !== out[i])) setBox(key, {out: left});
    // one still in the line comes back with those behind it; one that was answered before stood above them
    const jobs = line(key).jobs, first = back.find((b) => jobs.some((j) => j.id === b[0]));
    if (first) takeBack(key, jobs.filter((j) => j.kind === "send"), first[1]);
    back.reverse().forEach((b) => giveBack(key, b[0], b[1]));
  }

  // ── older messages: what is above the program's window of a tab's conversation, and the earlier parts of its job ──
  // One entry per conversation, kept while the page is open. An open tab's own goes by its session id and "|tab": its pages
  // end where the live cards begin, so the two are one list.

  const older = {}, NO_OLDER = {cards: [], start: null, more: false, busy: false, err: ""};
  const olderOf = (id) => older[id] || NO_OLDER;
  let drawn = 0, spot = "", holder = (draw) => draw();  // spot: the part on screen. holder: draws and keeps his place (Pane)
  const putOlder = (id, patch) => { older[id] = Object.assign({}, olderOf(id), patch); drawn++; tell(); };
  const setSpot = (id) => { if (id !== spot) { spot = id; tell(); } };
  const useSpot = () => useSyncExternalStore(listen, () => spot);

  // Cards that leave the live window go to the end of the pages above it. A window that begins past the last card held
  // leaves a gap, so the pages go.
  function slide(id, v) {
    const e = older[id];
    if (!e || e.last === v.cards) return;
    let cards = e.cards;
    if (v.start !== e.from) {
      const end = e.last.length ? e.last[e.last.length - 1].off : e.from;
      if (v.start > end || v.start < e.start) { delete older[id]; drawn++; return; }
      cards = v.start < e.from ? cards.filter((c) => c.off < v.start) : cards.concat(e.last.filter((c) => c.off < v.start));
    }
    older[id] = Object.assign({}, e, {cards: cards, last: v.cards, from: v.start});
  }

  // The next page up, or a part's newest one. v: the tab's view, for its own conversation. An answer that comes after the
  // pages were dropped is dropped too (run). end: when the conversation ended, as known now.
  function loadOlder(id, v, end) {
    const was = older[id], sid = id.split("|")[0];
    if (was && (was.busy || (was.start !== null && !was.more))) return;
    if (!was) older[id] = Object.assign({}, NO_OLDER, {run: {}, more: true, end: end}, v ? {start: v.start, from: v.start, last: v.cards} : {});
    putOlder(id, {busy: true, err: ""});
    const e = older[id], put = (patch) => { if (older[id] && older[id].run === e.run) holder(() => putOlder(id, Object.assign({busy: false}, patch())), id); };
    call("/console/api/conversation/" + encodeURIComponent(sid) + (e.start === null ? "" : "?before=" + e.start)).then(
      (d) => put(() => ({cards: d.cards.concat(older[id].cards), start: d.start, more: d.more})),
      (x) => put(() => ({err: x.message})));
  }

  // read again from the start: a closed conversation may have gone on since
  const dropOlder = (id) => { if (older[id]) { delete older[id]; drawn++; tell(); } };

  // draws again whenever any of them changes; v: the live view its own pages stand above
  function useOlder(id, v) {
    if (v) slide(id, v);
    useSyncExternalStore(listen, () => drawn);
    return olderOf(id);
  }

  window.ConsoleUI.stream = {olderOf: olderOf, useOlder: useOlder, loadOlder: loadOlder, dropOlder: dropOlder, setSpot: setSpot, useSpot: useSpot, holdWith: (f) => { holder = f; }, call: call, apply: apply, useStream: useStream, useBox: useBox, setBox: setBox, box: box, type: type, send: send, turn: turn,
    confirm: confirm, upload: upload, settle: settle, takeBoxed: takeBoxed, boxTag: boxTag, sentHere: sentHere, newId: newId, openTab: openTab, came: came, useMakings: useMakings, keyOf: keyOf, paneOf: paneOf};
})();
