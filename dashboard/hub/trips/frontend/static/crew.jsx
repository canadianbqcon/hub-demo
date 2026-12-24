/* crew page body (React), on the entry-3-pane origin. Ported from static/js/trip-access.js, the ◉
   top-bar panel that rode on every Hub page; that file is gone and this page is the one way to
   manage trip access (2026-10-17, Workbench set crew-access-page, option F).
   Left: what is waiting on Sam (trip submissions, code requests), then members, then denied.
   Middle: the picked one as cards. Right: keypad state, the share link, counts.
   Members are the same guest_codes rows as the requests; approved is simply the live state, so
   re-linking is an approve with a different person and revoking is a deny. No endpoints of its own:
   /trips/api/guest-codes, /trips/api/intakes, /trips/api/gate-freeze, /trips/api/share-url,
   /trips/preview/<id> and /trips/preview/off.
   Every guest-typed string reaches the DOM as React text, never as HTML: names are typed by anyone
   on the internet and land in Sam's private Hub. The mirror never serves this file (it is off
   public_app's /jsx allowlist and /trips/crew is withheld there). URL: ?p=<row key>. */
(() => {
  const { useState, useEffect, useRef } = React;
  const $ = (id) => document.getElementById(id);
  const isPhone = () => window.matchMedia("(max-width: 900px)").matches;
  const shellEl = () => document.querySelector(".hub-e3p");
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

  const S = { codes: null, intakes: [], names: {}, sel: null, q: "", showDenied: false, note: null, preview: null, visible: [], listScroll: 0 };
  let bump = null;
  const rerender = () => { if (bump) bump((n) => n + 1); };

  // ── small helpers ────────────────────────────────────────────────────────

  let toastTimer = null;
  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
  }

  // stored as UTC "YYYY-MM-DD HH:MM:SS"
  const at = (iso) => new Date(`${iso.replace(" ", "T")}Z`);
  function ago(iso) {
    if (!iso) return "";
    const mins = Math.max(0, Math.round((Date.now() - at(iso).getTime()) / 60000));
    if (mins < 60) return `${mins}m ago`;
    if (mins < 1440) return `${Math.round(mins / 60)}h ago`;
    return `${Math.round(mins / 1440)}d ago`;
  }
  function when(iso) {
    if (!iso) return "";
    return at(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  const tripNames = (ids) => ids.map((id) => S.names[id] || `#${id}`).join(", ");
  const nameOf = (r) => [r.first_name, r.last_name].filter(Boolean).join(" ") || r.name || "no name";
  const initials = (n) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
  const people = () => (S.codes ? S.codes.people : []);
  const personFor = (key) => people().filter((p) => p.contact_slug === key)[0];
  // an account he made for someone who only reads: on no trip, sees every trip he is on
  const ME = "sam-rivera";
  /* A key is a contact slug or an ID (db.member_key). Someone with no contact is in people() with no
     trips once they are off their last one; anyone else on no trip is not in it, so the name falls
     back to the account that holds the key. */
  const keyName = (key) => {
    const p = personFor(key), r = (S.codes ? S.codes.requests : []).find((x) => x.contact_slug === key);
    return p ? p.name : r ? nameOf(r) : /^id:/.test(key || "") ? "someone on no trip" : key || "";
  };
  const isViewer = (r) => /^viewer:/.test((r && r.contact_slug) || "");
  // whose trips a code opens: a view-only account reads through Sam's own entry
  const opensAs = (r) => { const p = personFor(isViewer(r) ? ME : r.contact_slug); return p && p.trip_ids.length ? p : undefined; };
  const setNote = (key, text, err) => { S.note = { key: key, text: text, err: !!err }; rerender(); };

  function split() {
    const reqs = S.codes ? S.codes.requests : [];
    const by = (s) => reqs.filter((r) => r.status === s);
    const members = by("approved"), claimed = {};
    // one person holds one code, so anyone already claimed is unpickable for a second row
    members.forEach((r) => { if (r.contact_slug) claimed[r.contact_slug] = r.code; });
    return { pending: by("pending"), members: members, denied: by("denied"), claimed: claimed };
  }

  // An account added here is called "new-..." until the Hub has numbered it. Its row key keeps that name, the
  // address shows the number.
  const made = {}, born = {};
  const isNew = (id) => String(id).startsWith("new-");
  const keyOf = (r) => `c:${born[r.id] || r.id}`;
  const swap = (key, by) => (key || "").replace(/^c:(.+)$/, (_, id) => `c:${by[id] || id}`);

  function codeById(id) { return (S.codes ? S.codes.requests : []).filter((r) => String(r.id) === String(made[id] || id))[0]; }
  function itemFor(key) {
    if (key === "new") return { kind: "new" };
    const m = /^(c|i):(\d+|new-[0-9a-f]+)$/.exec(key || "");
    if (!m) return null;
    if (m[1] === "i") { const i = S.intakes.filter((x) => String(x.id) === m[2])[0]; return i ? { kind: "intake", i: i } : null; }
    const r = codeById(m[2]);
    return r ? { kind: r.status === "approved" ? "member" : r.status === "pending" ? "request" : "denied", r: r } : null;
  }

  // ── data ─────────────────────────────────────────────────────────────────

  /* All three in flight at once: none needs another's answer, only the render does. A dead
     intake queue must not take the people with it. Each shows its last copy first. */
  const READS = {
    names: ["/trips/api/trips/summary", (trips) => { S.names = Object.fromEntries(trips.map((t) => [t.id, t.name])); }],
    codes: ["/trips/api/guest-codes", (d) => { S.codes = d; }],
    intakes: ["/trips/api/intakes", (d) => { S.intakes = d; }],
  };
  const got = {}, failed = {}, stops = {};
  // a pick that is gone moves on, once both lists it can be in have answered
  function settle() {
    if (!got.codes || !got.intakes && !failed.intakes) return;
    if (S.sel && !itemFor(S.sel)) S.sel = null;
    if (!S.sel && !isPhone()) S.sel = firstKey();
  }
  function load() {
    if (S.preview) return;  // the preview reads as someone else
    Object.entries(READS).forEach(([k, [url, take]]) => {
      stops[k]?.();
      stops[k] = hubRead(url, (d, m) => {
        if (m.kept && got[k]) return;
        failed[k] = !d;
        if (d) { got[k] = true; take(d); }
        $("statusMsg").textContent = failed.codes ? "couldn't load the crew" : failed.intakes ? "couldn't load the trip submissions" : "";
        settle();
        rerender();
      });
    });
  }
  Object.entries(READS).forEach(([k, [url, take]]) => {
    const c = hubRead.last(url)?.data;
    if (c) { got[k] = true; take(c); }
  });

  // a JSON call answered as { ok, j }, so a refusal's message reaches the note
  function call(url, method, body) {
    return fetch(url, {
      method: method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then((r) => r.json().then((j) => ({ ok: r.ok, j: j }), () => ({ ok: r.ok, j: {} })))
      .catch(() => ({ ok: false, j: { error: "couldn't reach the server" } }));
  }

  // ── saving ───────────────────────────────────────────────────────────────

  const nowUtc = () => new Date().toISOString().slice(0, 19).replace("T", " ");
  // the order the Hub lists them in: waiting, members by last sign-in, denied
  const RANK = { pending: 0, approved: 1 };
  const order = () => S.codes.requests.sort((a, b) => (RANK[a.status] ?? 2) - (RANK[b.status] ?? 2)
    || (b.last_seen || "").localeCompare(a.last_seen || "") || (b.created_at || "").localeCompare(a.created_at || ""));

  /* One change to a person's row: shown at once, and put back field by field if it is refused.
     Codes and access go in one line, in order: a code is free, or a person is, only once the row before let go of it. */
  function change(r, set, o) {
    const id = r.id, was = Object.fromEntries(Object.keys(set).map((k) => [k, r[k]]));
    const put = (v) => { const x = codeById(id); if (x) { Object.assign(x, v); order(); } rerender(); };
    S.note = null;
    return hubSave({ item: "crew", url: `/trips/api/guest-codes/${id}`, method: "PATCH", again: true, apply: () => put(set), undo: () => put(was), done: load, ...o });
  }
  const deny = (r, label) => change(r, { status: "denied", contact_slug: "", decided_at: nowUtc() }, { label, method: "DELETE", again: false });

  // ── selection, URL, keyboard, phone bar ──────────────────────────────────

  function firstKey() {
    const s = split();
    if (S.intakes.length) return `i:${S.intakes[0].id}`;
    const r = s.pending[0] || s.members[0];
    return r ? `c:${r.id}` : null;
  }

  /* push: true = new history entry (row click), false = replaceState (arrows, previous / next) */
  function select(key, push) {
    const url = `?p=${encodeURIComponent(swap(key, made))}`;
    if (push && url !== location.search) history.pushState({ crewFromList: !new URLSearchParams(location.search).get("p") }, "", url);
    else if (push === false && url !== location.search) history.replaceState(history.state, "", url);
    S.sel = key;
    S.note = null;
    if (isPhone() && !shellEl().classList.contains("is-detail")) {
      S.listScroll = window.scrollY;
      shellEl().classList.add("is-detail");
      window.scrollTo(0, 0);
    }
    rerender();
  }

  function leaveDetail() {
    if (!shellEl().classList.contains("is-detail")) return;
    shellEl().classList.remove("is-detail");
    requestAnimationFrame(() => {
      window.scrollTo(0, S.listScroll || 0);
      const row = S.sel && $("entries").querySelector(`[data-key="${CSS.escape(S.sel)}"]`);
      if (row) { row.focus({ preventScroll: true }); row.scrollIntoView({ block: "nearest" }); }
    });
  }

  function barBack() {
    // only pop when the entry behind this one is the list; a direct ?p= load has none
    if (history.state?.crewFromList) history.back();
    else { history.replaceState(null, "", location.pathname); leaveDetail(); }
  }

  function fromUrl() {
    const key = swap(new URLSearchParams(location.search).get("p"), born);
    if (key) { S.sel = key; if (isPhone()) shellEl().classList.add("is-detail"); rerender(); }
    else if (isPhone()) leaveDetail();
  }

  function stepBy(d) {
    const i = S.visible.indexOf(S.sel);
    if (i >= 0 && S.visible[i + d] != null) select(S.visible[i + d], false);
  }

  // arrow keys on the list only, so the search box keeps its caret keys
  function onListKey(e) {
    const row = e.target.closest?.(".hub-e3p-entry");
    const ids = S.visible;
    if (!row || !ids.length) return;
    const cur = ids.indexOf(row.dataset.key);
    let n;
    if (e.key === "ArrowDown") n = Math.min(cur + 1, ids.length - 1);
    else if (e.key === "ArrowUp") n = Math.max(cur - 1, 0);
    else if (e.key === "Home") n = 0;
    else if (e.key === "End") n = ids.length - 1;
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(ids[cur], true); return; }
    else return;
    e.preventDefault();
    if (n === cur) return;
    select(ids[n], false);
    const next = $("entries").querySelector(`[data-key="${CSS.escape(ids[n])}"]`);
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: "nearest" });
  }

  // ── the list ─────────────────────────────────────────────────────────────

  function Entry({ k, t, s, v, dot }) {
    const on = S.sel === k;
    return (
      <div className={`hub-e3p-entry${on ? " active" : ""}`} role="option" tabIndex={0} aria-selected={on} data-key={k} onClick={() => { select(k, true); }}>
        <span className="hub-e3p-entry-mark">{dot ? <span className="crew-dot" /> : null}</span>
        <span className="hub-e3p-entry-t">{t}</span>
        <span className="hub-e3p-entry-s">{s}</span>
        <span className="hub-e3p-entry-v">{v}</span>
      </div>
    );
  }

  function Group({ label, n, children }) {
    return <div className="hub-e3p-group">{label}<span className="hub-e3p-group-n">{n}</span>{children}</div>;
  }

  function List() {
    const s = split();
    const q = S.q.trim().toLowerCase();
    const hit = (...xs) => !q || xs.join(" ").toLowerCase().includes(q);
    const rowText = (r) => {
      const p = opensAs(r);
      return [nameOf(r), r.phone, r.email, p ? tripNames(p.trip_ids) : ""];
    };
    const intakes = S.intakes.filter((i) => hit(i.trip_name, i.guest_key));
    const pending = s.pending.filter((r) => hit(...rowText(r)));
    const members = s.members.filter((r) => hit(...rowText(r)));
    const denied = s.denied.filter((r) => hit(...rowText(r)));
    const showDenied = S.showDenied || (q && denied.length);
    const keys = [];
    const out = [];
    if (intakes.length + pending.length) {
      out.push(<Group key="gw" label="Waiting on you" n={intakes.length + pending.length} />);
      intakes.forEach((i) => {
        keys.push(`i:${i.id}`);
        out.push(<Entry key={`i:${i.id}`} k={`i:${i.id}`} dot t={`${i.trip_name || `#${i.trip_id}`} changes`} s={`from ${keyName(i.guest_key)}, ${ago(i.submitted_at)}`} />);
      });
      pending.forEach((r) => {
        keys.push(keyOf(r));
        out.push(<Entry key={keyOf(r)} k={keyOf(r)} dot t={nameOf(r)} s={`code request, ${ago(r.created_at)}`} />);
      });
    }
    out.push(
      <Group key="gm" label="Members" n={members.length}>
        <button type="button" className="hub-btn crew-fold" aria-expanded={S.sel === "new"} onClick={() => { select("new", true); }}>add view-only</button>
      </Group>,
    );
    if (!members.length) out.push(<div key="me" className="crew-empty">{q ? "no member matches" : "no one holds a code yet"}</div>);
    members.forEach((r) => {
      const p = opensAs(r);
      keys.push(keyOf(r));
      out.push(<Entry key={keyOf(r)} k={keyOf(r)} t={nameOf(r)} v={p ? p.trip_ids.length : 0}
        s={`${isViewer(r) ? "view only, all your trips" : p ? tripNames(p.trip_ids) : "opens nothing"} · ${r.last_seen ? ago(r.last_seen) : "never signed in"}`} />);
    });
    // Denied rows are kept so a denied code cannot be instantly resubmitted, but they are
    // history: folded unless opened or a search reaches into them.
    if (denied.length) {
      out.push(
        <Group key="gd" label="Denied" n={denied.length}>
          <button type="button" className="hub-btn crew-fold" aria-expanded={!!showDenied} onClick={() => { S.showDenied = !S.showDenied; rerender(); }}>{showDenied ? "hide" : "show"}</button>
        </Group>
      );
      if (showDenied) {
        denied.forEach((r) => {
          keys.push(keyOf(r));
          out.push(<Entry key={keyOf(r)} k={keyOf(r)} t={nameOf(r)} s={`denied ${ago(r.decided_at)}`} />);
        });
      }
    }
    S.visible = keys;
    return out;
  }

  // ── middle: the picked one ───────────────────────────────────────────────

  function Note({ k }) {
    const n = S.note;
    if (!n || n.key !== k || !n.text) return null;
    return <p className={`crew-note${n.err ? " is-err" : ""}`} role="status">{n.text}</p>;
  }

  function Card({ title, sum, children }) {
    return (
      <section className="hub-plate-card">
        <div className="hub-section-head"><span className="hub-section-head-t">{title}</span><span className="hub-section-head-sum">{sum}</span></div>
        <div className="crew-body">{children}</div>
      </section>
    );
  }

  /* The picker of who a code belongs to. A taken person is disabled, not hidden, so the list
     still says why they are missing; db.approve_guest_code refuses a second code too. */
  function Who({ value, claimed, blank, onChange }) {
    const onTrips = people().filter((p) => p.trip_ids.length);   // a code for anyone else opens nothing, so it is refused
    const orphan = value && !onTrips.some((p) => p.contact_slug === value);
    return (
      <select className="hub-input" value={value || ""} onChange={(e) => { onChange(e.target.value); }}>
        {blank ? <option value="">who is this?</option> : null}
        {orphan ? <option value={value}>{`${keyName(value)} · on no trip`}</option> : null}
        {onTrips.map((p) => {
          const taken = claimed[p.contact_slug] && p.contact_slug !== value;
          return <option key={p.contact_slug} value={p.contact_slug} disabled={!!taken}>
            {`${p.name} · ${taken ? `has code ${claimed[p.contact_slug]}` : plural(p.trip_ids.length, "trip")}`}</option>;
        })}
      </select>
    );
  }

  /* A box follows its row (a refused save, a newer answer) unless he is typing in it. */
  function useFollow(value, read, write) {
    const was = useRef(value);
    useEffect(() => {
      if (read() === was.current) write(value);
      was.current = value;
    }, [value]);
    return was;
  }

  /* One inline field. Commits on blur or Enter, reverts on Escape, puts the old value back
     when the save fails. Uncontrolled on purpose: the address dropdown writes the value
     itself, and a reload must not rebuild the field being typed in. */
  function Field({ r, k, label, type, max, addr }) {
    const ref = useRef(null);
    const was = useFollow(r[k] || "", () => ref.current.value, (v) => { ref.current.value = v; });
    useEffect(() => {
      // attached before React's handlers run (React listens at the root), so Enter on a
      // highlighted suggestion picks it first and the commit-on-Enter saves what was picked
      if (addr && window.AddrCombo) window.AddrCombo.attach(ref.current);
    }, []);
    function save() {
      const el = ref.current, next = el.value.trim();
      if (next === was.current) return;
      el.value = was.current = next;
      const set = { [k]: next };
      change(r, set, { item: isNew(r.id) || born[r.id] ? "crew" : `crew:${r.id}`, label: `${nameOf(r)}, ${label}`, body: set, done: undefined });
    }
    return <input ref={ref} className={`hub-input crew-edit crew-edit-${k}`} defaultValue={r[k] || ""} type={type || "text"} maxLength={max}
      aria-label={label} placeholder={label} onBlur={save}
      onKeyDown={(e) => { if (e.key === "Enter") e.target.blur(); else if (e.key === "Escape") { e.target.value = was.current; e.target.blur(); } }} />;
  }

  /* The code as the keypad's four digits. Typing a digit moves on; leaving the four commits.
     Checked here because a bad code is a typo the server would answer the same way a round
     trip later; everything else is validated where it is stored. */
  function Keys({ r, onCode }) {
    const refs = [useRef(null), useRef(null), useRef(null), useRef(null)];
    const typed = () => refs.map((x) => x.current.value).join("");
    const was = useFollow(r.code || "", typed, (v) => { refs.forEach((x, i) => { x.current.value = v[i] || ""; }); });
    const reset = () => { refs.forEach((x, i) => { x.current.value = was.current[i] || ""; }); };
    function commit() {
      const next = typed();
      if (onCode) { onCode(next); return; }  // a new account: nothing to save yet
      if (next === was.current) return;
      if (!/^\d{4}$/.test(next)) { reset(); setNote(keyOf(r), "a code is four digits", true); return; }
      was.current = next;
      change(r, { code: next }, { label: `${nameOf(r)}'s Code`, body: { code: next } });
    }
    function onInput(i, e) {
      const d = e.target.value.replace(/\D/g, "").slice(-1);
      e.target.value = d;
      if (d && i < 3) refs[i + 1].current.focus();
      else if (d) e.target.blur();
    }
    function onKey(i, e) {
      if (e.key === "Backspace" && !e.target.value && i > 0) refs[i - 1].current.focus();
      else if (e.key === "Enter") e.target.blur();
      else if (e.key === "Escape") { reset(); e.target.blur(); }
    }
    return (
      <div className="crew-keys" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) commit(); }}>
        {refs.map((x, i) => <input key={i} ref={x} className="hub-input crew-key" defaultValue={(r.code || "")[i] || ""}
          inputMode="numeric" maxLength={2} aria-label={`code digit ${i + 1}`}
          onFocus={(e) => { e.target.select(); }} onInput={(e) => { onInput(i, e); }} onKeyDown={(e) => { onKey(i, e); }} />)}
      </div>
    );
  }

  /* A view-only account: a name and the four digits he passes on. The server checks both. */
  function NewViewer() {
    const [draft] = useState(() => S.draft || {});  // what he typed, back again when the Hub refused it
    const first = useRef(null), last = useRef(null), code = useRef(draft.code || "");
    useEffect(() => { S.draft = null; }, []);
    function save() {
      const body = { first_name: first.current.value.trim(), last_name: last.current.value.trim(), code: code.current };
      if (!body.first_name) { setNote("new", "give a first name", true); return; }
      if (!/^\d{4}$/.test(body.code)) { setNote("new", "a code is four digits", true); return; }
      if (!S.codes) return;
      const id = hubSave.newId(), key = `c:${id}`;
      hubSave({
        item: "crew", label: `Account for ${nameOf(body)}`, url: "/trips/api/guest-codes", method: "POST", body, makes: id,
        apply() {
          S.codes.requests.push({ phone: "", email: "", address: "", last_seen: "", ...body, id, status: "approved", contact_slug: `viewer:${id}`, created_at: nowUtc(), decided_at: nowUtc() });
          order();
          select(key, true);
        },
        undo() {
          S.codes.requests = S.codes.requests.filter((r) => r.id !== id);
          S.draft = body;
          if (S.sel === key) select("new", false); else rerender();
        },
        done(row) {
          const x = codeById(id);
          made[id] = row.id; born[row.id] = id;
          if (x) Object.assign(x, { id: row.id, contact_slug: row.contact_slug });
          if (S.sel === key) history.replaceState(history.state, "", `?p=c:${row.id}`);
          load();
        },
      });
    }
    return (
      <Card title="name and code" sum="">
        <div className="crew-new">
          <p className="crew-dim">They enter the code and see every trip you are on. They cannot change anything.</p>
          <div className="crew-fields">
            <label className="crew-lab">First name<input ref={first} defaultValue={draft.first_name} className="hub-input" maxLength={40} autoComplete="off" /></label>
            <label className="crew-lab">Last name, optional<input ref={last} defaultValue={draft.last_name} className="hub-input" maxLength={40} autoComplete="off" /></label>
          </div>
          <div className="crew-lab">Code<Keys r={{ code: draft.code || "" }} onCode={(c) => { code.current = c; }} /></div>
          <div className="hub-btn-row"><button type="button" className="hub-btn hub-btn--accent" onClick={save}>save account</button></div>
          <Note k="new" />
        </div>
      </Card>
    );
  }

  function Revoke({ r }) {
    const [armed, setArmed] = useState(false);
    const timer = useRef(null);
    useEffect(() => () => clearTimeout(timer.current), []);
    // not undoable by picking again (the code stops working), so it asks once, in place
    function click() {
      if (!armed) {
        setArmed(true);
        timer.current = setTimeout(() => { setArmed(false); }, 3000);
        return;
      }
      clearTimeout(timer.current);
      setArmed(false);
      deny(r, `Revoke ${nameOf(r)}'s Code`);
    }
    return <button type="button" className="hub-btn hub-btn--danger" onClick={click}>{armed ? "sure?" : "revoke code"}</button>;
  }

  function relink(r, slug, label) {
    if (slug) change(r, { status: "approved", contact_slug: slug, decided_at: nowUtc() }, { label, body: { status: "approved", contact_slug: slug } });
  }

  function MemberCards({ r, claimed }) {
    const viewer = isViewer(r), p = opensAs(r), k = keyOf(r);
    return (
      <React.Fragment>
        <Card title="identity" sum={[r.phone, r.email].filter(Boolean).join(" · ")}>
          <div className="crew-id">
            <span className="crew-ini" aria-hidden="true">{initials(nameOf(r))}</span>
            <div className="crew-fields">
              <Field r={r} k="first_name" label="first name" max={40} />
              <Field r={r} k="last_name" label="last name" max={40} />
              {viewer ? null : (
                <React.Fragment>
                  <Field r={r} k="phone" label="phone" type="tel" max={30} />
                  <Field r={r} k="email" label="email" type="email" max={120} />
                  <Field r={r} k="address" label="address" max={200} addr />
                </React.Fragment>
              )}
            </div>
          </div>
          <Keys r={r} />
          <p className="crew-dim">code</p>
          <Note k={k} />
        </Card>
        <Card title="access" sum={viewer ? "view only" : p ? plural(p.trip_ids.length, "trip") : "opens nothing"}>
          {/* linked to someone on no trip: looks like working access until they try it */}
          {viewer ? <p>Sees every trip you are on, and cannot change anything.</p>
            : p ? <p>opens <b>{plural(p.trip_ids.length, "trip")}</b></p>
            : <div className="hub-callout-warn">Linked to <b>{keyName(r.contact_slug)}</b>, who is on no trip. The code opens nothing.</div>}
          {p && p.trip_ids.length ? <div className="hub-tags">{p.trip_ids.map((id) => <span key={id} className="hub-tag is-on">{S.names[id] || `#${id}`}</span>)}</div> : null}
          {/* saves on change: a wrong pick is undone by picking again, so a confirm only adds a click */}
          {viewer ? null : <label className="crew-lab">Linked to<Who value={r.contact_slug} claimed={claimed} onChange={(v) => { relink(r, v, `Link ${nameOf(r)}`); }} /></label>}
          <p className="crew-dim">{r.last_seen ? `Last in ${ago(r.last_seen)}.` : "Never signed in."}</p>
        </Card>
        <Card title="history" sum={viewer ? "from two dates" : "from three dates"}>
          <ol className="crew-hist">
            <li><b>{viewer ? "Account made" : "Asked for a code"}</b><span className="crew-dim">{when(r.created_at)}</span></li>
            {viewer ? null : <li><b>{`Approved, linked to ${keyName(r.contact_slug)}`}</b><span className="crew-dim">{when(r.decided_at)}</span></li>}
            <li><b>{r.last_seen ? "Last in" : "Never signed in"}</b><span className="crew-dim">{when(r.last_seen)}</span></li>
          </ol>
        </Card>
        <Card title="actions" sum="">
          <div className="hub-btn-row">
            {/* a preview on Hub, not a sign-in on the mirror: nothing is signed into and last_seen
                is untouched, because a preview is not a sign-in */}
            <button type="button" className="hub-btn" disabled={isNew(r.id)} onClick={() => { S.preview = { id: r.id, name: nameOf(r) }; rerender(); }}>{`view as ${r.first_name || nameOf(r)}`}</button>
            <Revoke key={k} r={r} />
          </div>
          <p className="crew-dim">Revoking stops the code at once. It asks once first.</p>
        </Card>
      </React.Fragment>
    );
  }

  function RequestCards({ r, claimed }) {
    const [pick, setPick] = useState("");
    const p = personFor(pick), k = keyOf(r);
    function approve() {
      if (!pick) { setNote(k, "pick who this is first", true); return; }
      relink(r, pick, `Approve ${nameOf(r)}`);
    }
    return (
      <Card title="code request" sum={`asked ${ago(r.created_at)}`}>
        {/* read-only here: if the details are wrong they are editable once it is a member */}
        <p className="crew-dim">{[r.phone, r.email].filter(Boolean).join(" · ") || "no contact details"}</p>
        <p>Wants the code <b className="crew-code">{r.code}</b>.</p>
        <label className="crew-lab">Who is this?<Who value={pick} claimed={claimed} blank onChange={(v) => { setPick(v); S.note = null; }} /></label>
        <p className="crew-dim">{p ? `Approving opens: ${tripNames(p.trip_ids) || "nothing yet"}` : "Pick who this is to see what approving opens."}</p>
        <div className="hub-btn-row">
          <button type="button" className="hub-btn hub-btn--accent" onClick={approve}>approve</button>
          <button type="button" className="hub-btn hub-btn--danger" onClick={() => { deny(r, `Deny ${nameOf(r)}`); }}>deny</button>
        </div>
        <Note k={k} />
      </Card>
    );
  }

  /* Trip submissions: the diff Sam is approving. Added rows in full, removed rows struck
     through, changed fields old -> new. Crew rows match a code to a person by name, so they
     are access changes and say so. */
  function diffLines(d) {
    const out = [];
    const label = (k) => d.labels?.[k] || k;
    const rowText = (r) => Object.keys(r).filter((k) => k !== "key" && r[k] !== null && r[k] !== "").map((k) => `${k}: ${r[k]}`).join(" · ");
    const access = (sec, what) => (sec === "members" ? <b className="crew-access">{` ${what} trip access`}</b> : null);
    Object.keys(d.trip || {}).forEach((f) => { out.push(<li key={`t${f}`}>{`${f}: ${d.trip[f][0]} → ${d.trip[f][1]}`}</li>); });
    Object.keys(d.added || {}).forEach((sec) => d.added[sec].forEach((r, n) => {
      out.push(<li key={`a${sec}${n}`} className="crew-add">{`+ ${sec} · ${rowText(r)}`}{access(sec, "grants")}</li>);
    }));
    Object.keys(d.removed || {}).forEach((sec) => d.removed[sec].forEach((k) => {
      out.push(<li key={`r${sec}${k}`} className="crew-del">{`${sec} · ${label(k)}`}{access(sec, "removes")}</li>);
    }));
    Object.keys(d.changed || {}).forEach((sec) => Object.keys(d.changed[sec]).forEach((k) => {
      const f = d.changed[sec][k];
      out.push(<li key={`c${sec}${k}`}>{`${sec} · ${label(k)} · ${Object.keys(f).map((n) => `${n}: ${f[n][0]} → ${f[n][1]}`).join(", ")}`}</li>);
    }));
    return out.length ? out : [<li key="none">no changes</li>];
  }

  function IntakeCards({ i }) {
    const k = `i:${i.id}`;
    function act(verb) {
      let n = -1;
      hubSave({
        item: `intake:${i.id}`, label: `${verb === "approve" ? "Apply" : "Reject"} ${i.trip_name || `#${i.trip_id}`} Changes`,
        url: `/trips/api/intakes/${i.id}/${verb}`, method: "POST", body: {},
        apply() {
          n = S.intakes.findIndex((x) => x.id === i.id);
          S.intakes = S.intakes.filter((x) => x.id !== i.id);
          S.note = null;
          settle();
          rerender();
        },
        undo() {
          if (n >= 0 && !S.intakes.some((x) => x.id === i.id)) S.intakes = S.intakes.toSpliced(n, 0, i);
          rerender();
        },
        done(res) {
          const skipped = (res.apply_log?.conflicts || []).length;
          if (skipped) toast(`applied, ${plural(skipped, "field")} skipped (changed since)`);
          load();
        },
      });
    }
    return (
      <Card title={i.trip_name || `#${i.trip_id}`} sum={`from ${keyName(i.guest_key)} · sent ${ago(i.submitted_at)}`}>
        <ul className="crew-diff">{diffLines(i.diff || {})}</ul>
        <div className="hub-btn-row">
          <button type="button" className="hub-btn hub-btn--accent" onClick={() => { act("approve"); }}>apply to the trip</button>
          <button type="button" className="hub-btn hub-btn--danger" onClick={() => { act("reject"); }}>reject</button>
        </div>
        <Note k={k} />
      </Card>
    );
  }

  function DeniedCards({ r }) {
    return (
      <Card title="denied" sum={when(r.decided_at)}>
        <p className="crew-dim">{[r.phone, r.email].filter(Boolean).join(" · ") || "no contact details"}</p>
        <p>Asked with the code <b className="crew-code">{r.code}</b> {ago(r.created_at)}.</p>
        <p className="crew-dim">Kept so the same code cannot be sent in again straight away.</p>
      </Card>
    );
  }

  /* The person's lifecycle as the origin's stage track: asked, approved, signed in, with
     denied set apart. Display only, so the stages are spans, not tabs to press. */
  function Track({ r }) {
    const st = isViewer(r) ? [
      { l: "made", s: ago(r.created_at), done: true },
      { l: "signed in", s: r.last_seen ? ago(r.last_seen) : "", done: !!r.last_seen, now: !r.last_seen },
    ] : [
      { l: "asked", s: ago(r.created_at), done: true },
      { l: "approved", s: r.status === "approved" ? ago(r.decided_at) : "", done: r.status === "approved", now: r.status === "pending" },
      { l: "signed in", s: r.last_seen ? ago(r.last_seen) : "", done: !!r.last_seen, now: r.status === "approved" && !r.last_seen },
      { l: "denied", s: r.status === "denied" ? ago(r.decided_at) : "", done: r.status === "denied", apart: true },
    ];
    return st.map((x) => (
      <span key={x.l} className={`hub-tab${x.done ? " is-done" : ""}${x.now ? " is-now" : ""}${x.apart ? " is-apart" : ""}`}>
        <span className="hub-e3p-stage-dot" />{x.l}<span className="hub-e3p-stage-sub">{x.s || " "}</span>
      </span>
    ));
  }

  // ── right rail ───────────────────────────────────────────────────────────

  function copyShare() {
    // fetched on click rather than baked in, so it tracks /share and /unshare without a reload
    toast("reading share link…");
    fetch("/trips/api/share-url").then((r) => r.json()).then((d) => {
      if (!d.url) { toast("not shared right now, run /share to open the funnel"); return; }
      // clipboard writes need a secure context; a plain-http LAN address is not one
      return Promise.resolve().then(() => navigator.clipboard.writeText(d.url)).then(() => { toast(`share link copied · ${d.url}`); })
        .catch(() => { toast(`copy blocked, the link is ${d.url}`); });
    }).catch(() => { toast("couldn't read the share link"); });
  }

  /* The share card: a switch in the head, a code to scan in the body. The phase comes from the
     endpoint's answer, never from the click. Shared needs the outside check and the safety scan to
     both pass; a link that opened but is not answering keeps the switch on so it can be closed. */
  const SHARE_STEP_MS = 15000, SHARE_STEPS = 6;   // re-ask ?check=1 every 15 s, up to 90 s
  function ShareCard() {
    const [ph, setPh] = useState("read");   // read | off | on | wait | stall | scan | unk
    const [url, setUrl] = useState(null);
    const [note, setNote] = useState("");
    const timer = useRef(null);
    const alive = useRef(true);
    useEffect(() => { alive.current = true; read(); return () => { alive.current = false; clearTimeout(timer.current); }; }, []);

    function show(state, u) {
      clearTimeout(timer.current);
      setUrl(u || null);
      setPh(state === "on" ? "on" : state === "off" ? "off" : "unk");
    }
    // outside check only, re-asked until it answers or the 90 s are up
    function poll(u, n) {
      clearTimeout(timer.current);
      setUrl(u); setPh("wait");
      fetch("/trips/api/share-url?check=1").then((r) => r.json()).then((d) => {
        if (!alive.current) return;
        if (d.state !== "on") { show(d.state, null); return; }
        if (d.reachable) { show("on", d.url || u); return; }
        if (n >= SHARE_STEPS) { setPh("stall"); return; }
        timer.current = setTimeout(() => poll(u, n + 1), SHARE_STEP_MS);
      }).catch(() => { if (alive.current) setPh("unk"); });
    }
    function read() {
      fetch("/trips/api/share-url").then((r) => r.json()).then((d) => {
        if (!alive.current) return;
        if (d.state === "on" && d.url) poll(d.url, 0); else show(d.state, null);
      }).catch(() => { if (alive.current) setPh("unk"); });
    }
    function flip() {
      if (ph === "wait" || ph === "read") return;
      if (ph === "unk") { setNote(""); read(); return; }
      const want = ph === "off", prev = ph;
      clearTimeout(timer.current);
      setNote(""); setPh("wait");
      call("/trips/api/share-url", "POST", { on: want }).then((res) => {
        if (!alive.current) return;
        const j = res.j || {};
        if (!res.ok) { setNote(j.error || "couldn't change the share link"); setPh(prev); return; }
        setNote(j.warning || "");
        if (want && j.state === "on") {
          if (j.reachable && j.preflight) show("on", j.url);
          else if (j.reachable) { setUrl(null); setPh("scan"); }
          else poll(j.url, 1);
        } else if (!want && j.state === "off") show("off", null);
        else read();   // the answer is not the state he asked for: show what is true now
      });
    }

    const wait = ph === "wait" || ph === "read", on = ph === "on" || ph === "stall" || ph === "scan" || wait && url;
    const qr = (u) => ({ __html: window.QR ? window.QR.svg(u, { quiet: 3, label: "share link QR code" }) : "" });
    const box = (t) => <div className="sh-qr"><div className="sh-qr-off">{t}</div></div>;
    let body, line;
    if (ph === "on") { body = <div className="sh-qr" dangerouslySetInnerHTML={qr(url)} />; line = "scan from your screen, or"; }
    else if (wait) {
      body = <div className="sh-qr is-wait"><div className="sh-qr-wrap">{url ? <span dangerouslySetInnerHTML={qr(url)} /> : <div className="sh-qr-off" />}
        <div className="sh-qr-msg"><span><span className="sh-spin" />checking</span></div></div></div>;
      line = ph === "read" ? "reading the share state" : "testing the link from outside";
    }
    else if (ph === "stall") { body = box("opened, but not answering from outside yet"); line = "switch off to close the link"; }
    else if (ph === "scan") { body = box("opened, but the safety scan failed"); line = "switch off to close the link"; }
    else if (ph === "unk") { body = box("couldn't read the share state"); line = "tap the switch to try again"; }
    else { body = box("no code while the link is off"); line = "switch on to show the code"; }
    return (
      <section className="hub-detail-card">
        <div className="hub-detail-card-head sh-head"><span>share link</span>
          <button type="button" role="switch" aria-checked={!!on} aria-label="share the public link" disabled={wait}
            className={`ssw${ph === "wait" || ph === "read" ? " is-wait" : on ? " is-on" : ""}`} onClick={flip} /></div>
        {body}
        <p className="crew-dim sh-line">{line}</p>
        {note ? <p className="crew-dim sh-note">{note}</p> : null}
        {ph === "on" ? <div className="hub-btn-row crew-gap"><button type="button" className="hub-btn sh-copy" onClick={copyShare}>copy link</button></div> : null}
      </section>
    );
  }

  function Rail({ s }) {
    const st = (S.codes && S.codes.stats) || {};
    const never = s.members.filter((r) => !r.last_seen).length;
    return (
      <React.Fragment>
        {/* past the fifth strike the keypad stays shut until reopened here: loud on purpose,
            a frozen gate means someone was walking the code space */}
        <section className="hub-detail-card">
          <div className="hub-detail-card-head">keypad</div>
          {st.frozen_until ? (
            <div className="hub-callout-warn">{st.needs_clearing ? "Locked after " : "Paused after "}<b>{plural(st.strikes, "strike")}</b>
              {st.needs_clearing ? ". No one can enter a code." : ". Reopens on its own."}</div>
          ) : <p className="crew-big">open</p>}
          {st.frozen_until ? <div className="hub-btn-row crew-gap"><button type="button" className="hub-btn" onClick={() => {
            const was = { strikes: st.strikes, frozen_until: st.frozen_until, needs_clearing: st.needs_clearing };
            const put = (v) => { Object.assign(S.codes.stats, v); rerender(); };
            hubSave({ item: "crew-keypad", label: "Reopen the Keypad", url: "/trips/api/gate-freeze", method: "DELETE",
              apply: () => put({ strikes: 0, frozen_until: "", needs_clearing: false }), undo: () => put(was), done: load });
          }}>reopen</button></div> : null}
          <p className="crew-dim">{st.fails ? `${st.fails} wrong · last ${when(st.last_fail_at)}` : "no wrong codes"}</p>
        </section>
        <ShareCard />
        <section className="hub-detail-card">
          <div className="hub-detail-card-head">access</div>
          <div className="hub-kv-row"><span>Members</span><b>{s.members.length}</b></div>
          <div className="hub-kv-row"><span>Waiting on you</span><b>{s.pending.length + S.intakes.length}</b></div>
          <div className="hub-kv-row"><span>Never signed in</span><b>{never}</b></div>
          <div className="hub-kv-row"><span>Denied</span><b>{s.denied.length}</b></div>
        </section>
      </React.Fragment>
    );
  }

  /* "view as", in the same window. The preview flag lives in Sam's own session, so
     closing always clears it, or the next /trips he opens is still someone else's board. */
  function Preview() {
    const p = S.preview;
    const close = () => { S.preview = null; rerender(); fetch("/trips/preview/off").then(load, load); };
    useEffect(() => {
      const onKey = (e) => { if (e.key === "Escape") close(); };
      document.addEventListener("keydown", onKey);
      return () => { document.removeEventListener("keydown", onKey); };
    }, []);
    // a frame that lands somewhere that is not a preview would make the bar lie about who is
    // being viewed, so the overlay closes with it; body.guest is what preview mode sets
    function onLoad(e) {
      try {
        const d = e.target.contentDocument;
        if (d?.body && !d.body.classList.contains("guest")) close();
      } catch { /* not ours to read: leave the overlay to its button */ }
    }
    return (
      <div className="crew-prev">
        <div className="crew-prev-bar"><span>{`viewing as ${p.name}`}</span><button type="button" className="hub-btn" onClick={close}>exit preview</button></div>
        <iframe className="crew-prev-frame" title="preview" src={`/trips/preview/${p.id}`} onLoad={onLoad} />
      </div>
    );
  }

  // ── the page ─────────────────────────────────────────────────────────────

  function App() {
    const [, setN] = useState(0);
    bump = setN;
    useEffect(() => {
      $("crew-root").setAttribute("data-react-mounted", "crew");
      window.addEventListener("popstate", fromUrl);
      const back = hubRead.back(load);
      window.addEventListener("hub-reread", load);
      load();
      return () => { back(); window.removeEventListener("popstate", fromUrl); window.removeEventListener("hub-reread", load); };
    }, []);

    const s = split();
    const list = List();  // also sets S.visible, which the phone bar reads
    const it = itemFor(S.sel);
    const i = S.visible.indexOf(S.sel);
    const r = it && it.r;
    const head = !it ? { sub: "crew", t: S.codes ? "pick someone" : "loading…" }
      : it.kind === "new" ? { sub: "view only", t: "new account" }
      : it.kind === "intake" ? { sub: "trip submission", t: `${it.i.trip_name || `#${it.i.trip_id}`} changes` }
      : { sub: it.kind === "request" ? "code request" : it.kind, t: nameOf(r) };

    return (
      <React.Fragment>
        <section className="col hub-e3p-list-col">
          <div className="hub-e3p-tools">
            <div className="hub-lf"><div className="hub-lf-bar"><input type="search" className="hub-lf-search" placeholder="search people and trips" aria-label="search people and trips"
              onChange={(e) => { S.q = e.target.value; rerender(); }} /></div></div>
          </div>
          <div className="hub-e3p-entries" id="entries" role="listbox" aria-label="crew" onKeyDown={onListKey}>{list}</div>
        </section>

        <section className="col hub-e3p-pane">
          <div className="hub-e3p-bar">
            <button type="button" className="hub-e3p-back" onClick={barBack}><span aria-hidden="true">‹</span> all crew</button>
            <span className="hub-e3p-pos">{i < 0 ? "–" : `${i + 1} / ${S.visible.length}`}</span>
            <button type="button" className="hub-e3p-nav" aria-label="previous" disabled={i <= 0} onClick={() => { stepBy(-1); }}>‹</button>
            <button type="button" className="hub-e3p-nav" aria-label="next" disabled={i < 0 || i >= S.visible.length - 1} onClick={() => { stepBy(1); }}>›</button>
          </div>

          <div className="hub-split hub-e3p-split">
            <div className="hub-e3p-main">
              <div className="hub-e3p-head hub-plate-card">
                <div className="hub-e3p-head-row">
                  <span><span className="hub-e3p-head-sub">{head.sub}</span><span className="hub-e3p-head-sep" aria-hidden="true">·</span><span className="hub-e3p-head-t">{head.t}</span></span>
                  <div className="hub-e3p-head-acts">
                    {it && it.kind === "request" ? <span className="hub-pill is-warn">waiting</span> : null}
                    {it && it.kind === "intake" ? <span className="hub-pill is-warn">waiting</span> : null}
                  </div>
                </div>
                {/* hidden on a submission: it has no lifecycle of its own */}
                <div className="hub-tabs hub-e3p-stages" hidden={!r}>{r ? <Track r={r} /> : null}</div>
              </div>

              <div className="hub-e3p-cards" id="cards">
                {!it ? null
                  : it.kind === "new" ? <NewViewer key="new" />
                  : it.kind === "intake" ? <IntakeCards key={S.sel} i={it.i} />
                  : it.kind === "member" ? <MemberCards key={S.sel} r={r} claimed={s.claimed} />
                  : it.kind === "request" ? <RequestCards key={S.sel} r={r} claimed={s.claimed} />
                  : <DeniedCards key={S.sel} r={r} />}
                <div className="hub-e3p-empty" hidden={!!it}>{S.codes ? "pick someone on the left" : ""}</div>
              </div>
            </div>

            <section className="col hub-detail-rail hub-e3p-rail" id="rail"><Rail s={s} /></section>
          </div>
        </section>
        {S.preview ? <Preview /> : null}
      </React.Fragment>
    );
  }

  // a render error leaves a message instead of a blank page
  class Boundary extends React.Component {
    constructor(p) { super(p); this.state = { failed: false }; }
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch(e) { console.error("crew render failed", e); }
    render() { return this.state.failed ? <div className="hub-error">page failed to load</div> : this.props.children; }
  }

  S.sel = new URLSearchParams(location.search).get("p");
  if (S.sel && isPhone()) shellEl().classList.add("is-detail");
  settle();
  ReactDOM.createRoot($("crew-root")).render(<Boundary><App /></Boundary>);
})();
