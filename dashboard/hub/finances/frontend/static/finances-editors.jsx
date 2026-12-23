/* Finances · 4 of 5 (React): the two panels that write, the manual-entry form on the earnings tab and
   the owed tab (money other people owe him, data/owed.db). Ported from finances.js lines 634-704
   and 1651-2091. The plain page bound one delegated listener to the owed panel and read rows back
   out of the DOM; here each button carries its own handler, but every request keeps the plain
   body and method, and the native prompt / confirm / clipboard / window.open calls are the
   same. Forms are controlled and call preventDefault. The handles form stays disabled until the
   owed list has loaded (its rows and its "what changed" check come from that list), and every
   load he asks for draws the lists afresh. A press is laid over the loaded answer by U.save (owedChange
   says what it does to it) and the list is read again once it has landed.
   Assigns into window.FinancesUI; declares nothing else at top level. */
(() => {
  const { useState, useEffect, useRef } = React;
  const U = window.FinancesUI;
  const { moneyC, plural, owedDate, postJSON } = U;   // postJSON: questions only, they change nothing

  // ── Manual entry form (earnings tab) ────────────────────────────────────────

  const BLANK_MANUAL = { source: "", source_type: "", period_start: "", period_end: "", gross: "", net: "", hours: "", notes: "" };

  function ManualForm({ open, onSaved }) {
    const [f, setF] = useState(BLANK_MANUAL);
    const [err, setErr] = useState(null);
    const sourceRef = useRef(null);
    const first = useRef(true);
    const set = (k) => (e) => { const v = e.target.value; setF(prev => Object.assign({}, prev, { [k]: v })); };

    // opening clears the error and lands on the first field; closing by the toggle resets a
    // half-filled form so it doesn't linger for the next open
    useEffect(() => {
      if (first.current) { first.current = false; return; }
      if (open) { setErr(null); sourceRef.current.focus(); }
      else { setF(BLANK_MANUAL); setErr(null); }
    }, [open]);

    function submit(ev) {
      ev.preventDefault();
      setErr(null);
      // the body is every field in form order, the numbers coerced; blank hours and notes are left out
      const fd = { source: f.source, source_type: f.source_type, period_start: f.period_start,
                   period_end: f.period_end, gross: f.gross, net: f.net, hours: f.hours, notes: f.notes };
      ["gross", "net", "hours"].forEach(k => {
        if (fd[k] !== "" && fd[k] != null) fd[k] = Number(fd[k]);
        else if (k === "hours") delete fd[k]; // optional
      });
      if (!fd.notes) delete fd.notes; // optional

      // client-side sanity checks, the server is the authoritative guard, this just
      // catches the obvious typo before a round trip.
      if (fd.period_end < fd.period_start) {
        setErr("period end can't be before period start.");
        return;
      }
      if (fd.net > fd.gross) {
        setErr("net can't be greater than gross.");
        return;
      }

      // again: the Hub files it by source and period, so a second send lands on the same row. Its money reads
      // Infinity until the re-read, so no total on the page is ever summed from what he typed.
      const same = e => e.source === fd.source && e.period_start === fd.period_start && e.period_end === fd.period_end;
      const sent = U.save({
        on: ["periods", "totals"], item: `earning:${fd.source}`, label: `Pay from ${U.sourceLabel(fd.source)}`, again: true, say: setErr,
        url: "/finances/api/manual", method: "POST", body: fd,
        change: (d, name) => {
          if (name === "totals") return hubRead.hold("/finances/api/totals", d);
          const row = { id: d.earnings.find(same)?.id ?? "new", source: fd.source, source_type: fd.source_type, period_start: fd.period_start,
                        period_end: fd.period_end, gross: Infinity, net: Infinity, hours: fd.hours ?? null, notes: fd.notes || "", shifts: [] };
          return Object.assign({}, d, { earnings: [row, ...d.earnings.filter(e => !same(e))].sort((a, b) => b.period_end.localeCompare(a.period_end)) });
        },
      });
      if (!sent) return;
      setF(BLANK_MANUAL);
      onSaved();
    }

    return (
      <div className={`manual-wrap${open ? " open" : ""}`} id="manual-wrap">
       <div className="manual-panel">
        <div className="hub-error" id="manual-error" aria-live="polite" hidden={!err}>{err}</div>
        <form id="manual-form" onSubmit={submit}>
          <label htmlFor="f-source" className="sr-only">source</label>
          <input id="f-source" name="source" placeholder="source (e.g. freelance-x)" required ref={sourceRef}
                 value={f.source} onChange={set("source")} />

          <label htmlFor="f-source-type" className="sr-only">source type</label>
          <select id="f-source-type" name="source_type" required value={f.source_type} onChange={set("source_type")}>
            <option value="">-- type --</option>
            <option value="venture">venture</option>
            <option value="salaried">salaried</option>
            <option value="tipped_hourly">tipped hourly</option>
            <option value="investment">investment</option>
            <option value="benefits">benefits</option>
          </select>

          <label htmlFor="f-period-start" className="sr-only">period start</label>
          <input id="f-period-start" name="period_start" type="date" required value={f.period_start} onChange={set("period_start")} />

          <label htmlFor="f-period-end" className="sr-only">period end</label>
          <input id="f-period-end" name="period_end" type="date" required value={f.period_end} onChange={set("period_end")} />

          <label htmlFor="f-gross" className="sr-only">gross</label>
          <input id="f-gross" name="gross" type="number" step="0.01" placeholder="gross" required value={f.gross} onChange={set("gross")} />

          <label htmlFor="f-net" className="sr-only">net</label>
          <input id="f-net" name="net" type="number" step="0.01" placeholder="net" required value={f.net} onChange={set("net")} />

          <label htmlFor="f-hours" className="sr-only">hours (optional)</label>
          <input id="f-hours" name="hours" type="number" step="0.01" placeholder="hours (optional)" value={f.hours} onChange={set("hours")} />

          <label htmlFor="f-notes" className="sr-only">notes (optional)</label>
          <input id="f-notes" name="notes" placeholder="notes (optional)" value={f.notes} onChange={set("notes")} />

          <div className="form-actions">
            <button type="submit">save</button>
          </div>
        </form>
       </div>
      </div>
    );
  }
  U.ManualForm = ManualForm;

  // ── Owed ────────────────────────────────────────────────────────────────────
  // consumes: /finances/api/owed (GET, POST, PATCH /<id>, DELETE /<id>) and its /request, /handle and
  // /payments routes. The mirror of the debt tab: that one is what he owes, this one is what he is
  // owed. Replaces personal/money-owed-to-me.md, which could only be marked paid
  // by hand-editing a markdown table nobody opens.

  // "asked for" is the distinction the markdown could not carry: an unrequested
  // debt is not a slow payer, it is a message he never sent. So a person's lines are grouped by it,
  // and the group a line sits in is its status (no tag on the line).
  const OWED_GROUPS = [
    { k: "never", t: "Never asked", f: l => l.dir !== -1 && l.status !== "requested" },
    { k: "asked", t: "Asked", f: l => l.dir !== -1 && l.status === "requested" },
    { k: "out", t: "You owe them", f: l => l.dir === -1 },
  ];
  const owedSum = ls => Math.round(ls.reduce((t, l) => t + l.due, 0) * 100) / 100;

  // ── What a press does to the owed answer ──
  // Lines move, counts are counted again, and every total the move touches reads Infinity (a shimmer) until the
  // Hub's own number is in: the page never adds money up for a save.
  const OWED_ALL = ["outstanding", "requested", "unrequested", "recovered", "you_owe", "net"];
  const OWED_ASKED = ["requested", "unrequested"];   // asked or not: what is owed stays the same
  const isOpen = l => l.status === "open" || l.status === "requested";
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  // the Hub's own order: oldest first, no date last
  const byAge = (a, b) => !a.incurred - !b.incurred || cmp(a.incurred || "", b.incurred || "") || cmp(a.person, b.person) || cmp(Number(a.id) || Infinity, Number(b.id) || Infinity);
  const owedLists = d => [...d.people.map(p => p.lines), d.settled, d.unassigned];
  const owedLine = (d, id) => owedLists(d).flat().find(l => U.real(l.id) === U.real(id));

  // fn({ d, take, put }) works on a copy: take(id) lifts a line out of the list it is in, put(line) files it by its
  // status. It returns the names of the totals it changes (none for a text or a date).
  function owedChange(d0, fn) {
    const d = structuredClone(d0), moved = [];
    const take = id => {
      const l = owedLine(d, id);
      if (!l) return null;
      const ls = owedLists(d).find(x => x.includes(l));
      ls.splice(ls.indexOf(l), 1);
      moved.push({ person: l.person, grp: l.grp });
      return l;
    };
    const put = l => {
      moved.push({ person: l.person, grp: l.grp });
      if (l.status === "paid") { d.settled.push(l); d.settled.sort((a, b) => cmp(b.settled || "", a.settled || "") || byAge(a, b)); return; }
      if (!isOpen(l)) { d.unassigned.push(l); d.unassigned.sort(byAge); return; }
      let p = d.people.find(x => x.person === l.person);
      if (!p) {
        p = { person: l.person, total: l.dir === -1 ? -Infinity : Infinity, lines: [] };
        const at = d.people.findIndex(x => x.total < (l.dir === -1 ? -l.due : l.due));   // biggest balance first
        d.people.splice(at < 0 ? d.people.length : at, 0, p);
      }
      p.lines.push(l);
      p.lines.sort(byAge);
    };
    const keys = fn({ d, take, put }) || [];
    const who = new Set(moved.map(m => m.person)), grps = new Set(moved.map(m => m.grp)), whole = keys.includes("net");
    d.people = d.people.filter(p => p.lines.length);
    if (keys.length) d.people.forEach(p => {
      if (!who.has(p.person)) return;
      p.held = true;                       // its sums by status
      if (whole) p.total = p.total < 0 ? -Infinity : Infinity;
    });
    const live = d.people.flatMap(p => p.lines), ins = live.filter(l => l.dir !== -1), outs = live.filter(l => l.dir === -1);
    const n = {};
    ins.forEach(l => { if (l.grp) n[l.grp] = (n[l.grp] || 0) + 1; });
    Object.keys(n).forEach(grp => { if (!d.groups.some(g => g.grp === grp)) d.groups.push({ grp, total: Infinity }); });
    d.groups = d.groups.filter(g => n[g.grp]);
    d.groups.forEach(g => { g.people = n[g.grp]; if (whole && grps.has(g.grp)) g.total = Infinity; });
    const heads = ls => new Set(ls.map(l => l.person)).size;
    Object.assign(d.totals, { people: heads(ins), lines: ins.length, you_owe_people: heads(outs), you_owe_lines: outs.length });
    keys.forEach(k => { d.totals[k] = Infinity; });
    // a waiting payment offers its person's open lines
    (d.incoming || []).forEach(x => {
      const was = x.candidates || [];
      x.candidates = ins.filter(l => l.person === x.matched_person)
        .map(l => Object.assign({}, l, { suggested: was.find(c => U.real(c.id) === U.real(l.id))?.suggested }));
    });
    return d;
  }

  // One save on the owed tab. One lane per person: an ask, a payment, an edit and an add of one person must not cross.
  function owedSave(person, label, say, change, send) {
    say("");
    return U.save(Object.assign({ on: ["owed"], item: `owed:${(person || "").trim().toLowerCase()}`, label, say, change: d => owedChange(d, change) }, send));
  }
  const owedUnpay = l => {                 // what a payment had put on the line goes back to the payment
    Object.assign(l, { status: "open", settled: null, method: null });
    if (l.paid_in) l.due = l.paid_in = Infinity;
  };
  const OWED_DAY = 864e5;
  // days since the oldest money-in line, the "how long has this sat" read in the people list
  const owedAge = p => {
    const iso = p.lines.filter(l => l.dir !== -1 && l.incurred).map(l => l.incurred).sort()[0];
    if (!iso) return null;
    const t = new Date(); t.setHours(0, 0, 0, 0);
    return Math.max(0, Math.round((t - new Date(`${iso}T00:00:00`)) / OWED_DAY));
  };
  // the line's full story for its hover title: one line on screen, the rest here
  const owedTip = l => [l.what,
    l.grp ? `Event: ${l.grp}` : "",
    l.paid_out != null && Math.abs(l.paid_out - l.amount) > 0.005 ? `Share of ${moneyC(l.paid_out)}` : "",
    l.paid_in > 0.005 && l.paid_in < Infinity ? `${moneyC(l.paid_in)} of ${moneyC(l.amount)} paid` : "",
    l.note || ""].filter(Boolean).join("\n");

  // per-line icons (stroke, currentColor)
  const OWED_ICON = { ask: "M4 12l16-8-6 16-3-7z", paid: "M5 12.5l4.5 4.5L19 7", edit: "M4 20h4L19 9l-4-4L4 16z",
    del: "M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12", more: "M6 12h.01M12 12h.01M18 12h.01", close: "M7 7l10 10M17 7L7 17",
    undo: "M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3" };
  // text: the label is shown beside the icon (the opened action set), not only in the tooltip
  const OwedIb = ({ k, label, onClick, act, extra, text }) => (
    <button type="button" className={`hub-btn owed-ib is-${k}${text ? " has-text" : ""}${text && k === "ask" ? " hub-btn--accent" : ""}`} aria-label={text ? null : label} title={text ? null : label}
            data-act={act} onClick={onClick} {...(extra || {})}>
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor"
           strokeWidth={k === "more" ? 3.2 : 1.9} strokeLinecap="round" strokeLinejoin="round"><path d={OWED_ICON[k]} /></svg>
      {text ? <span>{label}</span> : null}
    </button>);

  // One debt, one line: date | what | amount | one button. The button opens in place into the
  // line's actions (his note on the Workbench pick, 2026-11-26: "make all the buttons collapse into
  // one button and expand into a set of buttons"). Edit turns the line into inputs; Enter saves,
  // Escape cancels.
  function OwedRow({ r, open, setOpen, ops }) {
    const [ed, setEd] = useState(null);
    const neg = r.dir === -1;
    const close = () => setOpen(null);
    if (ed) {
      const set = k => e => { const v = e.target.value; setEd(o => Object.assign({}, o, { [k]: v })); };
      const save = () => {
        const amt = Number(ed.amount);
        if (!ed.what.trim() || !(amt > 0)) { ops.err("a line needs a what and an amount above zero."); return; }
        if (ops.patch(r, { what: ed.what.trim(), amount: amt, incurred: ed.incurred || null })) setEd(null);
      };
      const key = e => { if (e.key === "Enter") save(); if (e.key === "Escape") setEd(null); };
      return (
        <li className="owed-line is-edit" data-id={r.id}>
          <input className="owed-in" type="date" value={ed.incurred} onChange={set("incurred")} onKeyDown={key} aria-label="Date" />
          <input className="owed-in" value={ed.what} onChange={set("what")} onKeyDown={key} autoFocus aria-label="What" />
          <input className="owed-in is-num" type="number" step="0.01" min="0" value={ed.amount} onChange={set("amount")} onKeyDown={key} aria-label="Amount" />
          <span className="owed-acts"><OwedIb k="paid" label="Save" act="save" onClick={save} />
            <OwedIb k="close" label="Cancel" act="cancel" onClick={() => setEd(null)} /></span>
        </li>);
    }
    const go = fn => ev => { fn(ev); close(); };
    return (
      <li className={`owed-line${open ? " is-open" : ""}`} data-id={r.id} title={owedTip(r)}
          onKeyDown={e => { if (open && e.key === "Escape") close(); }}>
        <span className="owed-when">{owedDate(r.incurred) || "no date"}</span>
        <span className="owed-what">{r.what}</span>
        <span className={`owed-amt${neg ? " is-neg" : ""}`}>{moneyC(neg ? -r.due : r.due)}</span>
        <span className="owed-acts">
          {/* always mounted so it can open and close with motion; closed it is hidden (visibility), out of tab order */}
          <span className="owed-set" role="group" aria-label={`Actions for ${r.what}`}><span className="owed-set-in">
            {neg ? null : <OwedIb k="ask" act="request" text label={r.status === "requested" ? "Ask again on Venmo" : "Ask on Venmo"}
                                  onClick={go(ev => ops.act(ev, r.id, "request"))} />}
            {r.status === "requested" ? <OwedIb k="undo" act="open" text label="Back to never asked" onClick={go(ev => ops.act(ev, r.id, "open"))} /> : null}
            <OwedIb k="paid" act="paid" text label="Mark paid" onClick={go(ev => ops.act(ev, r.id, "paid"))} />
            <OwedIb k="edit" act="edit" text label="Edit" onClick={go(() => setEd({ what: r.what, amount: String(r.amount), incurred: r.incurred || "" }))} />
            <OwedIb k="del" act="delete" text label="Delete" onClick={ev => { ops.del(ev, r.id); close(); }} />
          </span></span>
          {/* both glyphs drawn, cross-faded and turned by CSS, so the dots become the cross instead of swapping */}
          <button type="button" className="hub-btn owed-ib is-toggle" aria-label={open ? "Close actions" : `Actions for ${r.what}`}
                  title={open ? "Close actions" : `Actions for ${r.what}`} data-act="more" aria-expanded={open}
                  onClick={() => setOpen(open ? null : r.id)}>
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor"
                 strokeLinecap="round" strokeLinejoin="round">
              <path className="g-more" d={OWED_ICON.more} strokeWidth={3.2} /><path className="g-close" d={OWED_ICON.close} strokeWidth={1.9} /></svg>
          </button>
        </span>
      </li>);
  }

  const BLANK_OWED = { person: "", what: "", amount: "", incurred: "", paid_out: "", grp: "", note: "" };

  // Venmo's default username at signup is the person's name hyphenated, so this is
  // a decent first guess and a terrible fact. It is offered as a prefilled value he
  // confirms, never saved on its own: a handle that is wrong but real belongs to a
  // stranger, and the only thing standing between a guess and charging them is him
  // reading the profile Venmo shows before he taps send.
  function guessHandle(name) {
    return (name || "").trim().split(/\s+/).filter(Boolean).join("-");
  }

  // a note he can open to read in full (the plain page toggled `is-open` on click)
  function OwedNote({ children }) {
    const [on, setOn] = useState(false);
    const flip = () => setOn(o => !o);
    return <span className={`owed-note${on ? " is-open" : ""}`} role="button" tabIndex={0} aria-expanded={on}
                 onClick={flip} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); } }}>{children}</span>;
  }

  // Every debtor's Venmo handle in one pass. Nothing in Gmail carries another person's handle, so
  // these are typed once and kept. Each row is prefilled with the stored handle; an untouched blank
  // row must compare equal to "no handle" and is never sent.
  function HandlesForm({ d, send }) {
    const known = d ? (d.handles || {}) : {};
    const people = d ? [...new Set([...d.people.map(p => p.person), ...d.settled.map(r => r.person)])].sort() : [];
    const [typed, setTyped] = useState({});        // only what he typed; every other row shows what is stored
    const val = n => typed[n] ?? (known[n] || "");
    return (
      <form id="owed-handles-form" onSubmit={ev => {
        ev.preventDefault();
        // Only what he actually typed is sent, and only where it differs from what is stored.
        send(people.map(n => ({ person: n, venmo: val(n).trim().replace(/^@+/, "") })).filter(r => r.venmo !== (known[r.person] || "")));
        setTyped({});
      }}>
        <div className="owed-handle-rows" id="owed-handle-rows">{people.map(n => (
          <label className="owed-handle-row" key={n}>
            <span className="owed-handle-who">{n}</span>
            <span className="owed-handle-at">@</span>
            <input name={n} value={val(n)} placeholder={guessHandle(n)} spellCheck={false} autoComplete="off"
                   onChange={e => { const v = e.target.value; setTyped(prev => Object.assign({}, prev, { [n]: v })); }} />
          </label>))}</div>
        <div className="form-actions">
          <button type="submit" disabled={!d}>save handles</button>
        </div>
      </form>
    );
  }

  // Live "$X of $Y selected", so a payment that does not add up to the lines
  // picked is visible before it is applied rather than after.
  // A matched payment sits at the top of that person's pane; one with no open debt under its name
  // stays in the money in band.
  function PayCard({ p, ops }) {
    const [ticks, setTicks] = useState({});        // line -> what he ticked or cleared himself; the rest follow the suggestion
    const cands = p.candidates || [];
    const ticked = l => ticks[U.keyOf(l.id)] ?? !!l.suggested;
    const picked = cands.filter(ticked);
    const sum = owedSum(picked);
    // What is still free on this payment: less than its amount once a reopened line handed some back.
    const left = p.left ?? p.amount;
    const known = Number.isFinite(sum) && Number.isFinite(left);     // held: how far off it is waits for the Hub too
    const even = Math.abs(sum - left) < 0.005;
    // Short is fine (it deducts, in tick order). Lead with which way it is off, then what that leaves.
    const msg = !cands.length ? "no open debt under this name" : !sum ? "tick the lines this covers" : !known ? moneyC(Infinity)
      : even ? "covers exactly" : sum > left
        ? <React.Fragment><b>{`Payment ${moneyC(sum - left)} short`}</b>{` · ${moneyC(sum - left)} stays owed`}</React.Fragment>
        : <React.Fragment><b>{`Payment ${moneyC(left - sum)} over`}</b>{` · ${moneyC(left - sum)} stays unassigned`}</React.Fragment>;
    return (
      <article className="owed-pay" data-pid={p.id}>
        <header className="owed-pay-head">
          <div><span className="owed-pay-tag">Payment in</span>
            <b className="owed-pay-who">{p.matched_person || p.person}</b>
            <span className="owed-pay-meta">{`${owedDate(p.received)} · ${p.method}${p.note ? ` · “${p.note}”` : ""}`}</span></div>
          <b className="owed-pay-amt">{moneyC(left)}{left < p.amount - 0.005 ? <span className="owed-pay-meta">{` left of ${moneyC(p.amount)}`}</span> : null}</b>
        </header>
        {cands.length ? <ul className="owed-picks">{cands.map(l => {
          const on = ticked(l);
          return <li key={U.keyOf(l.id)}><label className={`owed-pick${on ? " is-on" : ""}`}><input type="checkbox" value={l.id} checked={on}
            onChange={() => setTicks(prev => Object.assign({}, prev, { [U.keyOf(l.id)]: !on }))} />
            <span className="owed-when">{owedDate(l.incurred) || "no date"}</span>
            <span className="owed-pick-what">{l.what}</span>
            <span className="owed-pick-amt">{moneyC(l.due)}</span></label></li>;
        })}</ul> : null}
        <footer className="owed-pay-foot">
          <span className="owed-pay-sum">{cands.length ? <b>{`${moneyC(sum)} of ${moneyC(left)}`}</b> : null}
            <span className={!cands.length || (sum && known && !even) ? "is-off" : ""}>{msg}</span></span>
          <span className="owed-pay-btns">
            <button type="button" className="hub-btn" data-pay="ignore"
                    onClick={() => ops.ignore(p)}>Not a repayment</button>
            {cands.length ? <button type="button" className="hub-btn hub-btn--accent" data-pay="apply" disabled={!picked.length}
                                    onClick={() => ops.apply(p, picked.map(l => l.id))}>{`Apply to ${plural(picked.length, "line")}`}</button> : null}
          </span>
        </footer>
      </article>
    );
  }

  // The picked person survives a reload of the page for the session (a name, not line ids).
  // ponytail: in-memory fallback when sessionStorage throws; lost on full reload only.
  const OWED_OPEN_KEY = "fin.owed.open";
  let owedOpenMem = [];
  function readOwedOpen() {
    try {
      const v = JSON.parse(sessionStorage.getItem(OWED_OPEN_KEY) || "[]");
      return Array.isArray(v) ? v.filter(x => typeof x === "string") : [];
    } catch { return owedOpenMem.slice(); }
  }
  function writeOwedOpen(list) {
    owedOpenMem = list.slice();
    try { sessionStorage.setItem(OWED_OPEN_KEY, JSON.stringify(list)); } catch { /* memory copy above */ }
  }
  const OwedCaret = ({ o }) => <span className={`hub-band-caret${o ? " is-open" : ""}`}><svg className="fin-h-g" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg></span>;

  function OwedPanel({ active }) {
    const [d, setD] = useState(null);
    const [err, setErr] = useState({ text: "", ok: false, hidden: true });
    const [seq, setSeq] = useState(0);             // every load he asks for draws the lists afresh
    const [addOpen, setAddOpen] = useState(false);
    const [hOpen, setHOpen] = useState(false);
    const [form, setForm] = useState(BLANK_OWED);
    const [scanning, setScanning] = useState(false);
    const [incOpen, setIncOpen] = useState(false);
    const [sel, setSelRaw] = useState(() => readOwedOpen()[0] || null);   // the picked person
    const [rowOpen, setRowOpen] = useState(null);  // the one line whose actions are open
    const [narrow, setNarrow] = useState(() => window.innerWidth < 760);
    const [secOpen, setSecOpen] = useState({ unassigned: false, settled: false, payments: false });
    const O = useRef({ loaded: false, touched: false, data: null, focus: null }).current;
    const personRef = useRef(null);
    const rootRef = useRef(null);
    const splitRef = useRef(null);

    const setSel = name => { setSelRaw(name); setRowOpen(null); writeOwedOpen(name ? [name] : []); };
    const toggleSec = k => setSecOpen(prev => Object.assign({}, prev, { [k]: !prev[k] }));

    // List beside pane needs about 760px of its own width (a 20rem list plus a pane that still fits
    // date, what, amount and the open action set); under that the picked person opens under its row.
    // Sized off the panel, not the window, so the half-snapped browser gets the same call.
    useEffect(() => {
      const el = splitRef.current;
      if (!el || !window.ResizeObserver) return;
      const ro = new ResizeObserver(([e]) => setNarrow(e.contentRect.width < 760));
      ro.observe(el);
      return () => ro.disconnect();
    }, [!!d]);

    // After an action the line (or the whole person) may be gone and the old focus with it:
    // land on that person's row in the list, or the next person's (and pick them) when they left.
    useEffect(() => {
      const f = O.focus;
      if (!f || !rootRef.current) return;
      O.focus = null;
      const find = k => [...rootRef.current.querySelectorAll("[data-band]")].find(b => b.dataset.band === k);
      let el = find(f.key);
      if (!el) {
        const i = f.order.indexOf(f.key);
        for (let j = i + 1; j < f.order.length && !el; j++) el = find(f.order[j]);
        for (let j = i - 1; j >= 0 && !el; j--) el = find(f.order[j]);
        if (el?.dataset.person && !narrow) setSel(el.dataset.person);
      }
      if (el) el.focus();
    }, [d]);
    const keepFocus = ev => {
      const k = ev.currentTarget.closest("[data-bandkey]")?.dataset.bandkey;
      if (k) O.focus = { key: k, order: (O.data?.people || []).map(p => p.person) };
    };

    const owedErr = (msg, ok) => setErr({ text: msg || "", ok: !!ok, hidden: !msg });

    function loadOwed() {
      let first = true;
      return U.read("owed", "/finances/api/owed", (data, { again }) => {
        const asked = first && !again;
        first = false;
        if (asked) setErr(prev => Object.assign({}, prev, { hidden: true }));
        O.data = data;
        setD(data);
        // a redraw he did not ask for (a save, or he came back) never takes the row he is typing in
        if (asked) setSeq(s => s + 1);
        // Open on its own only while the queue is short enough to act on in one look.
        const inc = data.incoming || [];
        // A payment waiting on a match opens its person on the first read of the session.
        const waiting = inc.find(p => p.matched_person);
        if (!O.picked && waiting && !readOwedOpen().length) setSel(waiting.matched_person);
        O.picked = true;
        if (!O.touched) setIncOpen(inc.length > 0 && inc.length <= 3);
      }, () => {
        setErr(prev => ({ text: "could not load what you're owed \u2014 reopen the tab to retry.", ok: prev.ok, hidden: false }));
      });
    }

    useEffect(() => {
      if (!active || O.loaded) return;
      O.loaded = true;
      loadOwed();
    }, [active]);

    const save = (person, label, change, send) => owedSave(person, label, owedErr, change, send);
    const patch = (r, label, body, change) => save(r.person, label, change, { url: `/finances/api/owed/${r.id}`, method: "PATCH", body, again: true });

    // Neither Venmo nor Zelle can be sent a request by an API, so "ask" builds a
    // prefilled charge link and he taps send. The note it writes carries a tag
    // (#o41) that comes back verbatim in the payment notification, which is what
    // lets the money that arrives settle the right line without anyone matching a
    // name and an amount by eye.
    function owedAsk(ids, person) {
      const open = r => { window.open(r.venmo_url, "_blank", "noopener"); };
      save(person, `Ask ${person}`, ({ take, put }) => {
        ids.forEach(id => { const l = take(id); if (l) put(Object.assign(l, l.status === "open" ? { status: "requested" } : null)); });
        return OWED_ASKED;
      }, { url: "/finances/api/owed/request", method: "POST", body: { ids: ids.map(U.real) }, again: true, done: r => {
        const h = r.handle ? "" : window.prompt(`Venmo handle for ${person}?\n\nLeave blank to open Venmo and pick them there.`, "");
        if (!h?.trim()) { open(r); return; }
        saveHandle(person, h).then(a => (a.ok ? postJSON("/finances/api/owed/request", { ids: r.ids, mark: false }) : r))
          .then(q => open(q.venmo_url ? q : r)).catch(e => console.error("[owed] ask failed", e));
      } });
    }
    function saveHandle(person, typed) {
      const venmo = typed.trim().replace(/^@+/, "");
      return save(person, `Venmo Handle for ${person}`, ({ d }) => { d.handles[person] = venmo || null; },
                  { url: "/finances/api/owed/handle", method: "POST", body: { person, venmo }, again: true });
    }

    // Zelle has no link format at all, a request only exists inside the Chase app ,
    // so the most this can do is hand him the exact memo to paste, tag included, so
    // the return trip still matches automatically.
    function owedZelle(ids, person) {
      return postJSON("/finances/api/owed/request", { ids: ids.map(U.real), mark: false }).then(d1 => {
        if (d1.error) { owedErr(d1.error); return; }
        const text = `${d1.amount.toFixed(2)} \u2014 ${d1.note}`;
        let wrote;
        try { wrote = navigator.clipboard.writeText(text); } catch (e) { wrote = Promise.reject(e); }
        return wrote.then(() => { owedErr(`copied for Zelle: ${text}`, true); }, () => {
          // Not a secure context (Hub reached over its Tailscale IP rather than
          // localhost). A prompt is still copyable by hand.
          window.prompt(`Zelle request for ${person} \u2014 copy this:`, text);
        });
      }).catch(e => console.error("[owed] zelle failed", e));
    }

    const askPerson = (name, zelle) => {
      const ids = (O.data.people.find(p => p.person === name)?.lines || [])
        .filter(l => l.dir !== -1).map(l => l.id);
      if (!ids.length) return;
      (zelle ? owedZelle : owedAsk)(ids, name);
    };

    function del(ev, id) {
      const line = ev.currentTarget.closest(".owed-line, tr");
      const what = line ? line.querySelector(".owed-what, td:nth-child(2)").textContent.trim() : "this line";
      if (!window.confirm(`Delete "${what}"? Marking it paid keeps the record; deleting does not.`)) return;
      keepFocus(ev);
      const r = owedLine(O.data, id);
      if (!r) return;
      save(r.person, `Delete ${r.what}`, ({ take }) => (isOpen(take(id) || {}) ? OWED_ALL : []),
           { url: `/finances/api/owed/${r.id}`, method: "DELETE" });
    }

    function act(ev, id, a) {
      keepFocus(ev);
      const r = owedLine(O.data, id);
      if (!r) return;
      if (a === "request") { owedAsk([id], r.person); return; }
      const asked = r.status === "requested";
      patch(r, a === "paid" ? `Mark ${r.what} Paid` : asked ? `Back to Never Asked: ${r.what}` : r.status === "paid" ? `Reopen ${r.what}` : `Claim ${r.what}`,
        { status: a }, ({ d, take, put }) => {
          const l = take(id);
          if (!l) return [];
          if (a === "paid") put(Object.assign(l, { status: a, settled: l.settled || new Date().toLocaleDateString("en-CA") }));
          else if (l.status !== "paid") put(Object.assign(l, { status: a }));
          else {
            // the payments that had settled it get their money back and wait in money in again
            (d.payments || []).filter(x => (x.lines || []).some(y => y.owed_id === l.id))
              .forEach(x => Object.assign(x, { lines: x.lines.filter(y => y.owed_id !== l.id), left: Infinity, status: "unapplied" }));
            owedUnpay(l);
            put(l);
          }
          return a === "open" && asked ? OWED_ASKED : OWED_ALL;
        });
    }

    // the edited line: a new amount leaves what is still due to the Hub when part of it was paid
    const editLine = (r, body) => patch(r, `Edit ${r.what}`, body, ({ take, put }) => {
      const l = take(r.id);
      if (!l) return [];
      const same = body.amount === l.amount;
      put(Object.assign(l, body, same ? null : { due: l.paid_in ? Infinity : body.amount }));
      return same ? [] : OWED_ALL;
    });
    const ops = { act, del, err: owedErr, patch: editLine };

    // A payment that came in. inHeld: the sum in money in's title waits for the Hub too.
    const payPerson = p => p.matched_person || p.person;
    const payOps = {
      ignore: p => save(payPerson(p), `Not a Repayment: ${p.person}`, ({ d }) => {
        d.inHeld = true;
        d.incoming = d.incoming.filter(x => x.id !== p.id);
        d.payments.forEach(x => { if (x.id === p.id) x.status = "ignored"; });
      }, { url: `/finances/api/owed/payments/${p.id}`, method: "PATCH", body: { status: "ignored" }, again: true }),
      apply: (p, ids) => save(payPerson(p), `Payment From ${p.person}`, ({ d, take, put }) => {
        d.inHeld = true;
        d.incoming = d.incoming.filter(x => x.id !== p.id);
        d.payments.forEach(x => { if (x.id === p.id) Object.assign(x, { status: "applied", left: Infinity }); });
        ids.forEach(id => { const l = take(id); if (l) put(Object.assign(l, { due: Infinity, paid_in: Infinity })); });
        return OWED_ALL;
      }, { url: `/finances/api/owed/payments/${p.id}/apply`, method: "POST", body: { owed_ids: ids.map(U.real) } }),
      undo: p => save(owedLine(O.data, p.lines[0].owed_id)?.person || p.person, `Undo Payment From ${p.person}`, ({ d, take, put }) => {
        d.inHeld = true;
        d.payments.forEach(x => {
          if (x.id !== p.id) return;
          x.lines.forEach(y => {
            const l = take(y.owed_id);
            if (l) put(Object.assign(l, l.status === "paid" ? { status: "open", settled: null, method: null } : null, { due: Infinity, paid_in: Infinity }));
          });
          Object.assign(x, { lines: [], left: Infinity, status: "unapplied" });
        });
        return OWED_ALL;
      }, { url: `/finances/api/owed/payments/${p.id}/apply`, method: "DELETE" }),
    };

    // The picked person: name and net, the three-way split, the whole-balance asks, any payment
    // waiting to be matched to them, then their lines grouped by status.
    function personDetail(p) {
      const ins = p.lines.filter(l => l.dir !== -1);
      const sum = ls => (p.held && ls.length ? Infinity : owedSum(ls));     // held: a save of theirs is not in yet
      const never = sum(ins.filter(l => l.status !== "requested"));
      const asked = sum(ins.filter(l => l.status === "requested"));
      const out = sum(p.lines.filter(l => l.dir === -1));
      const stat = (k, label, v) => (
        <div className={`owed-stat is-${k}${v ? "" : " is-zero"}`} key={k}><span>{label}</span><b>{v ? moneyC(v) : "none"}</b></div>);
      const handle = d.handles[p.person];
      return (
        <div className="owed-detail" data-bandkey={p.person} data-person={p.person}>
          {(d.incoming || []).filter(x => x.matched_person === p.person).map(x =>
            <PayCard p={x} ops={payOps} key={`${x.id}:${seq}`} />)}
          <div className="owed-dhead">
            <div className="owed-dname"><h3>{p.person}</h3>{handle ? <span className="owed-handle">@{handle}</span> : null}</div>
            <div className="owed-dnet"><span>{p.total < 0 ? "you owe, net" : "owes you, net"}</span>
              <b className={`owed-person-total${p.total < 0 ? " is-neg" : ""}`}>{moneyC(Math.abs(p.total))}</b></div>
          </div>
          <div className="owed-stats">{stat("never", "Never asked", never)}{stat("asked", "Asked", asked)}{stat("out", "You owe", out)}</div>
          {ins.length ? <div className="owed-person-acts">
            <button type="button" className="hub-btn" data-ask-person={p.person} onClick={() => askPerson(p.person, false)}>Ask for all</button>
            <button type="button" className="hub-btn" data-zelle-person={p.person} onClick={() => askPerson(p.person, true)}>Zelle memo</button>
          </div> : null}
          {OWED_GROUPS.map(g => {
            const ls = p.lines.filter(g.f);
            if (!ls.length) return null;
            return (
              <div className={`owed-grp is-${g.k}`} key={g.k}>
                <h4><span>{`${g.t} · ${ls.length}`}</span><b>{moneyC(g.k === "out" ? -sum(ls) : sum(ls))}</b></h4>
                <ul className="owed-lines">{ls.map(r => <OwedRow r={r} key={`${U.keyOf(r.id)}:${seq}`} open={U.real(rowOpen) === r.id} setOpen={setRowOpen} ops={ops} />)}</ul>
              </div>);
          })}
          {payHistory(p)}
        </div>);
    }

    // What this person has paid back (mark 193504 #5): every payment received that settled one of their
    // lines (or names them), plus lines marked paid by hand with no payment behind them. Newest first.
    function payHistory(p) {
      const name = p.person.trim().toLowerCase();
      const settled = d.settled.filter(r => r.person === p.person);
      const ids = new Set([...p.lines, ...settled].map(r => r.id));
      const pays = (d.payments || []).filter(x => x.status !== "ignored"
        && ((x.lines || []).some(l => ids.has(l.owed_id)) || (x.person || "").trim().toLowerCase() === name));
      const viaPay = new Set(pays.flatMap(x => (x.lines || []).map(l => l.owed_id)));
      // One row per debt, not per transfer (mark 232846 #1): a debt paid in full is one row however many
      // payments it took (dated by the last); a debt still partly owed shows each piece as partial.
      const byId = new Map([...p.lines, ...settled].map(r => [r.id, r]));
      const parts = new Map();
      pays.forEach(x => (x.lines || []).forEach(l => {
        if (!parts.has(l.owed_id)) parts.set(l.owed_id, { what: l.what, ps: [] });
        parts.get(l.owed_id).ps.push({ pid: x.id, when: x.received, amt: l.amount, how: x.method, note: x.note });
      }));
      const itemRows = [...parts].flatMap(([oid, it]) => {
        const r = byId.get(oid);
        const done = !r || r.status === "paid" || r.due <= 0.005;
        if (!done) return it.ps.map(s => ({ ...s, k: `i${oid}p${s.pid}`, what: it.what, part: "partial",
          tip: [r.due < Infinity && `${moneyC(s.amt)} of ${moneyC(r.amount)}, ${moneyC(r.due)} still owed`, s.note && `“${s.note}”`].filter(Boolean).join(" · ") }));
        const ps = [...it.ps].sort((a, b) => (a.when || "").localeCompare(b.when || ""));
        return [{ k: `i${oid}`, what: it.what, when: ps[ps.length - 1].when, amt: ps.reduce((t, s) => t + s.amt, 0),
          how: [...new Set(ps.map(s => s.how))].join(", ") + (ps.length > 1 ? ` · ${ps.length} payments` : ""),
          note: ps.map(s => s.note).filter(Boolean).join(" / ") }];
      });
      const rows = [
        ...itemRows,
        ...pays.filter(x => (x.lines || []).length ? x.left > 0.005 : true).map(x => ({ k: `p${x.id}`, when: x.received,
          amt: (x.lines || []).length ? x.left : x.amount, how: x.method, note: x.note,
          what: (x.lines || []).length ? "left over, not matched to a line" : x.note || "payment, not matched to a line" })),
        ...settled.filter(r => !viaPay.has(r.id)).map(r => ({ k: `s${r.id}`, when: r.settled, amt: r.paid_in || r.amount,
          how: r.method || "marked paid", what: r.what })),
      ].sort((a, b) => (b.when || "").localeCompare(a.when || "") || a.what.localeCompare(b.what));
      if (!rows.length) return null;
      return (
        <div className="owed-grp is-paid" key="paid">
          <h4><span>{`Payment history · ${rows.length}`}</span><b>{moneyC(p.held ? Infinity : rows.reduce((t, r) => t + r.amt, 0))}</b></h4>
          <ul className="owed-lines">{rows.map(r => (
            <li className="owed-line is-hist" key={r.k} title={r.tip || (r.note ? `“${r.note}”` : undefined)}>
              <span className="owed-when">{owedDate(r.when) || "date unknown"}</span>
              <span className="owed-what"><span>{r.what}</span>{r.part ? <span className="owed-part">{r.part}</span> : null}<span className="owed-how">{r.how}</span></span>
              <span className="owed-amt">{moneyC(r.amt)}</span>
              <span className="owed-hist-pad" aria-hidden="true" />
            </li>))}</ul>
        </div>);
    }

    function sendHandles(rows) {
      // one save per changed row
      rows.forEach(r => saveHandle(r.person, r.venmo));
      if (!rows.length) owedErr("nothing changed.", true);
      setHOpen(false);
    }

    function submitDebt(ev) {
      ev.preventDefault();
      // every field in form order, as typed: blank optional inputs go out as "" strings
      const body = { person: form.person, what: form.what, amount: form.amount, incurred: form.incurred,
                     paid_out: form.paid_out, grp: form.grp, note: form.note };
      const person = form.person.trim(), what = form.what.trim(), typed = Number(form.amount);
      if (!person || !what) { owedErr(`${person ? "what" : "person"} is required`); return; }
      // Signed like a YNAB line: a negative amount is money he owes them. The Hub reads it the same way.
      const id = hubSave.newId(), amount = Math.abs(typed);
      const sent = save(person, `Debt: ${person}, ${what}`, ({ put }) => {
        put({ id: U.real(id), person, what, amount, due: amount, paid_in: 0, dir: typed < 0 ? -1 : 1, status: "open", settled: null, method: null,
              incurred: form.incurred || null, paid_out: form.paid_out === "" ? null : Number(form.paid_out), grp: form.grp || null, note: form.note });
        return OWED_ALL;
      }, { url: "/finances/api/owed", method: "POST", body, makes: id });
      if (!sent) return;
      setForm(BLANK_OWED);
      setAddOpen(false);
    }

    function scan() {
      // Reading the mailbox is a live Gmail round-trip, so the button has to say it
      // is working; without that it reads as a dead click for several seconds.
      setScanning(true);
      U.pull("/finances/api/owed/payments/scan", { days: 60 }).then(res => res.json().catch(() => ({ error: "server said nothing" }))).then(r => {
        setScanning(false);
        // loadOwed clears the message strip, so it runs first and the verdict lands after.
        return loadOwed().then(() => {
          if (r.error) owedErr(`could not read email: ${r.error}`);
          else owedErr(r.new
            ? `${plural(r.new, "new payment")} found${r.auto_applied ? `, ${r.auto_applied} matched automatically` : ""}.`
            : "nothing new since the last check.", true);
        });
      }).catch(e => console.error("[owed] scan failed", e));
    }

    const t = d ? d.totals : null;
    const fig = t ? {
      outstanding: [moneyC(t.outstanding),
        `${plural(t.people, "person", "people")} · ${plural(t.lines, "line")}`,
        t.unrequested ? `${moneyC(t.unrequested)} never asked for` : ""],
      requested: [moneyC(t.requested), "asked for, not yet paid", ""],
      recovered: [moneyC(t.recovered), "settled, all time", ""],
      you_owe: [moneyC(t.you_owe),
        `${plural(t.you_owe_people, "person", "people")} · ${plural(t.you_owe_lines, "line")}`,
        `net ${moneyC(t.net)}`],
    } : null;
    const inc = d ? (d.incoming || []) : [];
    const pays = d ? (d.payments || []) : [];
    const peopleNames = d ? [...new Set([...d.people, ...d.settled.map(r => ({ person: r.person }))].map(p => p.person))] : [];

    // One band: a native toggle (caret + title) with the row's actions as its siblings, never inside it.
    const bandEl = b => (
      <div className={`owed-band hub-band${b.open ? " is-open" : ""}`} id={b.rootId} data-person={b.person} data-bandkey={b.key} key={b.key}>
        <div className="hub-band-row owed-band-row">
          <button type="button" className="hub-band-toggle" aria-expanded={b.open}
                  aria-controls={b.id || `${b.rootId}-body`} data-band={b.key} onClick={b.onToggle}>
            <OwedCaret o={b.open} />{b.title}
          </button>
          {b.extras}
        </div>
        <div className="hub-band-body owed-band-body" id={b.id || `${b.rootId}-body`} hidden={!b.open}>{b.body}</div>
      </div>
    );

    return (
      <div className="owed-main fin-panel" role="tabpanel" id="panel-owed" aria-labelledby="tab-owed" tabIndex={0} hidden={!active} ref={rootRef}>

        <div className={`hub-error${err.ok ? " is-ok" : ""}`} id="owed-error" aria-live="polite" hidden={err.hidden}>{err.text}</div>

        {/* ─── HEADLINE: outstanding leads, the other three sit beside it as a quiet
            readout; wears Debt's .debt-stats card (Workbench set owed-headline-figures) ─── */}
        <section className="debt-stats" id="owed-totals">
          <div className="dx-lead" data-k="outstanding">
            <h3>Outstanding</h3>
            <div className="dx-big hub-stat-v">{t ? moneyC(t.outstanding) : "--"}</div>
            {t ? <div className="dx-sub">{[fig.outstanding[1], fig.outstanding[2]].filter(Boolean).join(" · ")}</div> : null}
            {t ? <div className="dx-sub">{`net ${moneyC(t.net)} after what you owe`}</div> : null}
          </div>
          <dl className="dx-rd">
            {[["requested", "Asked for"], ["recovered", "Paid back"], ["you_owe", "You owe"]].map(([k, label]) => (
              <div className="dx-p" data-k={k} key={k}>
                <dt>{label}</dt><dd className="hub-stat-v">{t ? fig[k][0] : "--"}</dd>
              </div>))}
          </dl>
        </section>


        {/* ─── MONEY IN: arrivals read out of Venmo and Zelle notification email.
            Nothing here settles itself unless the payment note carried the tag
            the request button wrote and the amount matched to the cent; the rest
            waits for a click, because a payment applied to the wrong debt is
            indistinguishable from a debt that was paid. Open on its own only while
            the queue is short enough to act on in one look. ─── */}
        <div id="owed-incoming-sec">
          {bandEl({
            key: "#incoming", rootId: "owed-incoming-det", open: incOpen,
            onToggle: () => { O.touched = true; setIncOpen(o => !o); },
            title: <React.Fragment><b className="owed-band-name">money in</b>
              <span className="pay-note" id="owed-incoming-note">{d ? (inc.length
                ? `${plural(inc.length, "payment")} waiting · ${moneyC(d.inHeld ? Infinity : inc.reduce((s, p) => s + p.amount, 0))}`
                : "nothing waiting") : ""}</span></React.Fragment>,
            extras: <button id="owed-scan" type="button" className="hub-btn owed-band-act" disabled={scanning} onClick={scan}>{scanning ? "reading…" : "check email"}</button>,
            // a payment with a person to match sits in that person's pane; this lists where, plus the ones with no open debt
            body: <div className="owed-incoming" id="owed-incoming">{d ? (inc.length
              ? inc.map(p => p.matched_person
                ? <div className="owed-inc-row" key={`${p.id}:${seq}`}><span>{`${p.matched_person} · ${moneyC(p.amount)}`}</span>
                    <button type="button" className="hub-btn" onClick={() => setSel(p.matched_person)}>Show</button></div>
                : <PayCard p={p} ops={payOps} key={`${p.id}:${seq}`} />)
              : <p className="by-source-empty">nothing waiting</p>) : null}</div>,
          })}
        </div>

        {/* ─── WHO OWES WHAT: one band per person, biggest balance first ─── */}
        <section className="periods">
          <div className="periods-head">
            <h3>who owes what</h3>
            <button id="owed-handles-toggle" type="button" className="hub-btn" aria-expanded={hOpen} aria-controls="owed-handles-wrap"
                    onClick={() => {
                      const next = !hOpen;
                      setHOpen(next);
                      if (next) setTimeout(() => { const i = document.querySelector("#owed-handles-wrap input"); if (i) i.focus(); }, 0);
                    }}>venmo handles</button>
            <button id="owed-add-toggle" type="button" className="hub-btn" aria-expanded={addOpen} aria-controls="owed-add-wrap"
                    onClick={() => {
                      const next = !addOpen;
                      setAddOpen(next);
                      if (next) setTimeout(() => personRef.current?.focus(), 0);
                    }}>+ add a debt</button>
          </div>

          {/* Every debtor's Venmo handle in one pass. Nothing in Gmail carries
              another person's handle, the payment emails name only the account
              holder, and the transaction pages refuse anything that is not a
              logged-in browser, so these are typed once and kept. Each row is
              prefilled with Venmo's usual default (Firstname-Lastname), which is
              a guess and says so; the real check is Venmo showing him the profile
              before he taps send. */}
          <div className={`manual-wrap${hOpen ? " open" : ""}`} id="owed-handles-wrap">
           <div className="manual-panel">
            <HandlesForm d={d} send={sendHandles} key={seq} />
           </div>
          </div>

          <div className={`manual-wrap${addOpen ? " open" : ""}`} id="owed-add-wrap">
           <div className="manual-panel">
            <form id="owed-form" onSubmit={submitDebt}>
              <label htmlFor="o-person" className="sr-only">who owes</label>
              <input id="o-person" name="person" placeholder="who owes" required list="owed-people-list" ref={personRef}
                     value={form.person} onChange={e => { const v = e.target.value; setForm(p => Object.assign({}, p, { person: v })); }} />
              <datalist id="owed-people-list">{peopleNames.map(n => <option value={n} key={n} />)}</datalist>

              <label htmlFor="o-what" className="sr-only">what for</label>
              <input id="o-what" name="what" placeholder="what for" required
                     value={form.what} onChange={e => { const v = e.target.value; setForm(p => Object.assign({}, p, { what: v })); }} />

              <label htmlFor="o-amount" className="sr-only">amount (negative = you owe)</label>
              <input id="o-amount" name="amount" type="number" step="0.01" placeholder="amount (− = you owe)" required
                     value={form.amount} onChange={e => { const v = e.target.value; setForm(p => Object.assign({}, p, { amount: v })); }} />

              <label htmlFor="o-incurred" className="sr-only">date</label>
              <input id="o-incurred" name="incurred" type="date"
                     value={form.incurred} onChange={e => { const v = e.target.value; setForm(p => Object.assign({}, p, { incurred: v })); }} />

              <label htmlFor="o-paid-out" className="sr-only">what you paid (optional)</label>
              <input id="o-paid-out" name="paid_out" type="number" step="0.01" min="0" placeholder="what you paid (optional)"
                     value={form.paid_out} onChange={e => { const v = e.target.value; setForm(p => Object.assign({}, p, { paid_out: v })); }} />

              <label htmlFor="o-grp" className="sr-only">group (optional)</label>
              <input id="o-grp" name="grp" placeholder="group, e.g. Zedd In The Park (optional)"
                     value={form.grp} onChange={e => { const v = e.target.value; setForm(p => Object.assign({}, p, { grp: v })); }} />

              <label htmlFor="o-note" className="sr-only">note (optional)</label>
              <input id="o-note" name="note" placeholder="note (optional)"
                     value={form.note} onChange={e => { const v = e.target.value; setForm(p => Object.assign({}, p, { note: v })); }} />

              <div className="form-actions">
                <button type="submit">save</button>
              </div>
            </form>
           </div>
          </div>

          {/* People list beside the picked person's pane (Workbench fin-owed-look, "Row actions",
              2026-11-26). Under 760px of panel the pane is dropped and the person opens under its row. */}
          <div className={`owed-people${narrow ? " is-narrow" : ""}`} id="owed-people" ref={splitRef}>{d ? (d.people.length
            ? (() => {
                const names = d.people.map(p => p.person);
                const cur = names.includes(sel) ? sel : (narrow ? null : names[0]);
                const pay = new Set((d.incoming || []).map(x => x.matched_person).filter(Boolean));
                const curP = d.people.find(p => p.person === cur);
                return <React.Fragment>
                  <ul className="owed-list" aria-label="People">{d.people.map(p => {
                    const on = p.person === cur;
                    const ins = p.lines.filter(l => l.dir !== -1);
                    const age = owedAge(p);
                    return (
                      <li className={`hub-band owed-li${on ? " is-on" : ""}`} key={p.person} data-person={p.person}>
                        <button type="button" className="hub-band-row owed-prow" data-band={p.person} data-person={p.person}
                                {...(narrow ? { "aria-expanded": on } : { "aria-pressed": on })}
                                onClick={() => setSel(on && narrow ? null : p.person)}>
                          <span className="owed-who"><b>{p.person}</b>
                            <span>{`${age == null ? "nothing waiting" : `${age}d waiting`} · ${plural(p.lines.length, "line")}`}</span></span>
                          <span className="owed-flags">
                            {pay.has(p.person) ? <span className="is-pay">payment in</span> : null}
                            {ins.some(l => l.status !== "requested") ? <span className="is-never">never asked</span> : null}
                            {ins.some(l => l.status === "requested") ? <span className="is-asked">asked</span> : null}
                          </span>
                          <b className={`owed-person-total${p.total < 0 ? " is-neg" : ""}`}>{moneyC(p.total)}</b>
                        </button>
                        {on && narrow ? <div className="owed-inline">{personDetail(p)}</div> : null}
                      </li>);
                  })}</ul>
                  {narrow ? null : <aside className="owed-pane">{curP ? personDetail(curP) : null}</aside>}
                </React.Fragment>;
              })()
            : <p className="by-source-empty">nothing open either way.</p>) : null}</div>
        </section>

        {/* ─── GROUP FRONTS: one expense, several debtors; the total nobody owes alone ─── */}
        <section className="by-source owed-groups-sec" hidden={!d?.groups.length}>
          <h3>group fronts</h3>
          <div className="hub-rank owed-rank" id="owed-groups">{d ? d.groups.map((g, i) => (
            <div className="hub-rank-row owed-rank-row" key={g.grp}>
              <span className="hub-rank-n">{i + 1}</span>
              <span className="hub-rank-label"><b>{g.grp}</b><small>{plural(g.people, "share")}</small></span>
              <b className="owed-rank-total">{moneyC(g.total)}</b>
            </div>)) : null}</div>
        </section>

        {/* ─── UNASSIGNED: real money out with no confirmed debtor. Kept, not
            deleted: dropping these is how they were forgotten the first time. ─── */}
        <div id="owed-unassigned-sec" hidden={!d?.unassigned.length}>
          {bandEl({
            key: "#unassigned", rootId: "owed-unassigned", open: secOpen.unassigned, onToggle: () => toggleSec("unassigned"),
            title: <React.Fragment><b className="owed-band-name">unassigned</b><span className="pay-note">money out with no confirmed debtor</span></React.Fragment>,
            body: <table id="owed-unassigned-table">
              <thead><tr><th>date</th><th>what</th><th>who</th><th>amount</th><th></th></tr></thead>
              <tbody>{d ? d.unassigned.map(r => (
                <tr key={`${U.keyOf(r.id)}:${seq}`}><td>{owedDate(r.incurred) || "—"}</td>
                  <td>{r.what}{r.note ? <OwedNote>{r.note}</OwedNote> : null}</td>
                  <td>{r.person === "unassigned" ? "—" : r.person}</td>
                  <td>{moneyC(r.amount)}</td>
                  <td className="owed-acts"><button type="button" data-act="open" data-id={r.id} onClick={ev => act(ev, r.id, "open")}>claim</button>
                    <button type="button" className="owed-del" data-act="delete" data-id={r.id} aria-label="delete"
                            onClick={ev => del(ev, r.id)}>&times;</button></td></tr>)) : null}</tbody>
            </table>,
          })}
        </div>

        {/* ─── SETTLED: the paid-back log ─── */}
        {bandEl({
          key: "#settled", rootId: "owed-settled", open: secOpen.settled, onToggle: () => toggleSec("settled"),
          title: <React.Fragment><b className="owed-band-name">settled</b>
            <span className="pay-note" id="owed-settled-note">{d ? (d.settled.length ? `${plural(d.settled.length, "line")} · ${moneyC(t.recovered)}` : "nothing yet") : ""}</span></React.Fragment>,
          body: <table id="owed-settled-table">
            <thead><tr><th>paid</th><th>who</th><th>what</th><th>amount</th><th></th></tr></thead>
            <tbody>{d ? d.settled.map(r => (
              <tr key={`${U.keyOf(r.id)}:${seq}`}><td>{owedDate(r.settled) || "date unknown"}</td>
                <td>{r.person}</td>
                <td>{r.what}{r.method ? <React.Fragment>{" "}<span className="cat-tag">{r.method}</span></React.Fragment> : null}</td>
                <td>{moneyC(r.amount)}</td>
                <td className="owed-acts"><button type="button" data-act="open" data-id={r.id} onClick={ev => act(ev, r.id, "open")}>reopen</button></td></tr>)) : null}</tbody>
          </table>,
        })}

        {/* ─── PAYMENTS RECEIVED: every transfer that actually landed, whether or
            not it has been matched to a debt. The settled table above is debts
            closed; this one is money in the door. ─── */}
        {bandEl({
          key: "#payments", rootId: "owed-payments", open: secOpen.payments, onToggle: () => toggleSec("payments"),
          title: <React.Fragment><b className="owed-band-name">payments received</b>
            <span className="pay-note" id="owed-payments-note">{d ? (pays.length
              ? `${plural(pays.length, "payment")} · ${moneyC(pays.reduce((s, p) => s + p.amount, 0))}`
              : "nothing recorded yet") : ""}</span></React.Fragment>,
          body: <table id="owed-payments-table">
            <thead><tr><th>date</th><th>who</th><th>note</th><th>amount</th><th>how</th><th></th></tr></thead>
            <tbody>{pays.map(p => (
              <tr key={`${p.id}:${seq}`}><td>{owedDate(p.received)}</td>
                <td>{p.person}</td>
                <td>{p.note || ""}{p.status === "ignored" ? <React.Fragment>{" "}<span className="cat-tag">not a repayment</span></React.Fragment> : null}
                  {p.lines?.length ? <OwedNote>{p.lines.map(l => `${l.what} (${moneyC(l.amount)})`).join(", ")}</OwedNote> : null}</td>
                <td>{moneyC(p.amount)}</td>
                <td><span className="cat-tag">{p.method}</span></td>
                <td className="owed-acts">
                  {p.lines?.length ? <button type="button" data-unapply={p.id}
                    onClick={() => payOps.undo(p)}>undo</button> : null}
                </td></tr>))}</tbody>
          </table>,
        })}

      </div>
    );
  }
  U.OwedPanel = OwedPanel;
})();
