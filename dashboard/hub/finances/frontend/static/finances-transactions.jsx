/* Finances · 2 of 5 (React): the transactions tab, the local book (data/book.db) through
   /finances/api/book/*: SimpleFIN rows plus the imported history. Ported from finances.js lines
   2101-2334. The plain page read its filter inputs off the DOM at request time and drew rows with
   innerHTML; here the filters stay uncontrolled inputs read through refs at request time (they are
   reads, not saves), and every field a save sends (memo, category, split legs) shows the loaded row,
   with a press laid over it by U.save until the Hub has it. The newest request wins: a slower answer for an older filter is
   dropped. Assigns into window.FinancesUI; declares nothing else at top level. */
(() => {
  const { useState, useEffect, useLayoutEffect, useRef, useCallback } = React;
  const U = window.FinancesUI;
  const { moneyC, fmtShortDate, getJSON, Payee } = U;
  const bookApi = "/finances/api/book", NONE = [];

  // memo: 200 selects of about 100 options are what makes a redraw slow
  const CatOptions = React.memo(({ cats }) => {
    const groups = {};
    cats.forEach(c => {
      if (!groups[c.group_name]) groups[c.group_name] = [];
      groups[c.group_name].push(c);
    });
    return (
      <React.Fragment>
        <option value="">(uncategorized)</option>
        {Object.entries(groups).map(([g, cs]) => (
          <optgroup label={g} key={g}>{cs.map(c => <option value={c.id} key={c.id}>{c.name}</option>)}</optgroup>))}
      </React.Fragment>
    );
  });

  // One save of one row. now: the row's fields as they read after it; every other row stays the same object.
  // Answers null when it was not sent (U.save says why).
  function rowSave(t, label, say, now, send, reread) {
    say("");
    return U.save(Object.assign({ on: ["txns"], item: `txn:${t.uid}`, label: `${label} ${t.payee}`, again: true, reread, say,
      change: d => Object.assign({}, d, { transactions: d.transactions.map(x => x.uid === t.uid ? Object.assign({}, x, now) : x) }) }, send));
  }
  const bookWrite = (t, label, say, body, now, reread) => rowSave(t, label, say, now || body,
    { url: `${bookApi}/transactions/${encodeURIComponent(t.uid)}`, method: "PATCH", body }, reread);

  // a row still asks for him: not approved yet, or a plain row with no category
  const needsReview = t => (!t.approved && !t.pending) || (!t.transfer && !t.splits.length && t.category_id == null);
  // the split endpoint replaces every part, so all of them are sent each time
  const writeLegs = (t, splits, label, say, reread) => rowSave(t, label, say, { splits, category_id: null, category: null },
    { url: `${bookApi}/transactions/${encodeURIComponent(t.uid)}/split`, method: "POST", body: { legs: splits } }, reread);

  // The memo box shows the row's memo until he types; what he types is kept here, whatever redraws, and is sent
  // when he leaves the box or presses Enter with a changed value (the plain input's change event).
  function MemoBox({ value, label, save }) {
    const [draft, setDraft] = useState(null);       // null: he is not typing
    const was = value || "";
    const commit = () => {
      if (draft === null) return;
      if (draft === was || save(draft)) setDraft(null);
    };
    return <input className="book-memo-in" value={draft ?? was} aria-label={label} placeholder="memo"
                  onChange={e => setDraft(e.target.value)} onBlur={commit}
                  onKeyDown={e => { if (e.key === "Enter") commit(); }} />;
  }

  const Ico = ({ d }) => <svg className="book-ev-g" viewBox="0 0 20 20" aria-hidden="true">{d}</svg>;
  const ICON = {
    split: <path d="M3 10h4M7 10c4 0 3-5 7-5h3M7 10c4 0 3 5 7 5h3M15 3l2 2-2 2M15 13l2 2-2 2" />,
    check: <path d="M4 10.5l4 4 8-9" />,
    cross: <path d="M5 5l10 10M15 5L5 15" />,
    cal: <path d="M3 6.5h14V17H3zM3 10h14M7 4v4M13 4v4" />,
    pen: <path d="M4 16l.7-3.2 8.5-8.5a1.4 1.4 0 0 1 2 0l.5.5a1.4 1.4 0 0 1 0 2L7.2 15.3z" />,
    pin: <path d="M10 17.5s5-5 5-9a5 5 0 0 0-10 0c0 4 5 9 5 9zM10 6.5a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6" />,
  };
  const actBtn = (kind, label, icon, props) => (
    <button type="button" className="hub-btn" {...{ [`data-${kind}`]: true }} aria-label={label} title={label} {...props}><Ico d={icon} /></button>);

  // "Sat, Sep 13, 4:45pm"; an all-day event has no time
  function evWhen(start) {
    if (!start) return "";
    const day = new Date(`${start.slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
    if (start.length < 16) return day;
    const h = +start.slice(11, 13), m = start.slice(14, 16);
    return `${day}, ${h % 12 || 12}${m === "00" ? "" : `:${m}`}${h < 12 ? "am" : "pm"}`;
  }
  // street and city (the shop's own name is already on the row); a place with no address reads as its name
  function spot({ name, address }) {
    const p = (address || "").split(",").map(x => x.trim()).filter(Boolean);
    if (!p.length) return name || "";
    const i = p.findIndex(x => /^\d/.test(x));
    if (i < 0) return p.slice(0, 2).join(", ");
    const city = p.slice(i + 1).find(x => !/^(suite|ste|unit|fl|#)/i.test(x));
    return city ? `${p[i]}, ${city}` : p[i];
  }
  const evKey = e => e?.id || "";   // Google keeps an event's id when it moves to another calendar
  const evHref = e => `/calendar/?${new URLSearchParams({ event: e.id, cal: e.calendar_id, view: "day" })}#${(e.start || "").slice(0, 10)}`;

  // The second line of a charge: its event, when that was, the place, and the pencil.
  function EvLine({ event, place, pen }) {
    const when = evWhen(event?.start);
    const name = event ? <React.Fragment><i className="book-ev-dot" style={event.color ? { "--c": event.color } : undefined} /><span>{event.title || "(no title)"}</span></React.Fragment> : null;
    return (
      <div className="book-ev-line">
        <div className="book-ev-text">
          {!event ? null : event.gone ? <span className="book-ev-name" title="No longer on the calendar">{name}</span>
            : <a className="book-ev-name" href={evHref(event)} title={event.title}>{name}</a>}
          {when ? <span className="book-ev-when"><span className="book-ev-wd">{when.slice(0, 5)}</span>{when.slice(5)}</span> : null}
          {place ? <span className="book-ev-place" title={[place.name, place.address].filter(Boolean).join(", ")}><Ico d={ICON.pin} /><span>{spot(place)}</span></span> : null}
        </div>
        {pen}
      </div>
    );
  }

  // The pencil's box, a native popover (Escape and an outside press close it): the event, the place, Save, Remove.
  function EvBox({ t, at, say, close }) {
    const box = useRef(null);
    const [was] = useState({ event: t.event, place: t.place });   // as opened: only what he changes is sent
    const had = was.place?.address || was.place?.name || "";
    const [events, setEvents] = useState(null);                   // null: still loading; false: could not be read
    const [pick, setPick] = useState(evKey(was.event));
    const [where, setWhere] = useState(had);

    useEffect(() => {
      const el = box.current;
      const gone = e => { if (e.newState === "closed") close(); };
      el.addEventListener("toggle", gone);
      el.querySelector("select").focus({ preventScroll: true });
      fetch(`${bookApi}/transactions/${encodeURIComponent(t.uid)}/events`)
        .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(d => setEvents(d.events), () => setEvents(false));
      return () => el.removeEventListener("toggle", gone);
    }, []);
    // under the button, kept on the screen; again once the list is in, which changes its height
    useLayoutEffect(() => {
      const el = box.current, r = at.getBoundingClientRect();
      if (!el.matches(":popover-open")) el.showPopover();
      el.style.left = `${Math.max(12, Math.min(r.right - el.offsetWidth, document.documentElement.clientWidth - el.offsetWidth - 12))}px`;
      el.style.top = `${Math.max(12, Math.min(r.bottom + 6, innerHeight - el.offsetHeight - 12))}px`;
    }, [events]);

    const list = events || [];
    const shown = was.event && !list.some(e => evKey(e) === evKey(was.event)) ? [was.event, ...list] : list;
    const write = (body, now) => { if (bookWrite(t, "Event for", say, body, now)) close(); };
    function save(ev) {
      ev.preventDefault();
      const body = {}, now = {}, v = where.trim();
      if (pick !== evKey(was.event)) {
        const e = shown.find(x => evKey(x) === pick);
        body.event = e ? { calendar_id: e.calendar_id, event_id: e.id, title: e.title, start: e.start, color: e.color, location: e.location } : null;
        now.event = e ? { id: e.id, calendar_id: e.calendar_id, title: e.title, start: e.start, color: e.color, gone: false } : null;
        if (e?.location && !was.place && !t.place_cleared) now.place = { name: "", address: e.location };   // the Hub takes the event's own
      }
      if (v !== had) body.place = now.place = v ? { name: "", address: v } : null;
      if (Object.keys(body).length) write(body, now); else close();
    }
    return (
      <div className="book-ev-box" popover="auto" role="dialog" aria-label={`event and place for ${t.payee}`} ref={box}><form onSubmit={save}>
        <label><span>Event</span>
          <select className="hub-input" value={pick} onChange={e => setPick(e.target.value)}>
            <option value="">No event</option>
            {shown.map(e => <option value={evKey(e)} key={evKey(e)}>{[e.title || "(no title)", evWhen(e.start)].filter(Boolean).join(" · ")}</option>)}
          </select></label>
        {events ? null : <p className="book-ev-note" role="status">{events === false ? "Could not load the calendar events. You can still type a place." : "Loading events…"}</p>}
        <label><span>Place</span><input className="hub-input" value={where} onChange={e => setWhere(e.target.value)} /></label>
        <div className="book-ev-foot">
          <button type="button" className="hub-btn" data-ev-remove disabled={!t.event && !t.place} onClick={() => write({ event: null, place: null }, { event: null, place: null })}>Remove</button>
          <button type="submit" className="hub-btn hub-btn--accent">Save</button>
        </div>
      </form></div>
    );
  }

  // One row, drawn from the loaded list (a press is laid over it by U.save).
  // A split row (or one with its split editor open) is only the housing for its parts: payee, total and
  // approve; each part below it carries its own category, memo and amount.
  // memo, as below: a press redraws its own row, not all 200
  const TxnRow = React.memo(({ t, cats, say, toggleSplit, editing }) => {
    const cat = t.category_id == null ? "" : String(t.category_id);
    const housing = t.splits.length > 0 || editing;
    const tied = !!(t.event || t.place), canTie = !t.pending && !t.transfer;
    const [box, setBox] = useState(null);                    // the button the pencil's box was opened from
    const row = useRef(null), wasOpen = useRef(false);
    // focus goes back to the pencil unless he pressed something else
    const closeBox = () => {
      setBox(null);
      requestAnimationFrame(() => { if (document.activeElement === document.body) row.current?.querySelector("[data-ev-edit]")?.focus({ preventScroll: true }); });
    };
    // pressing its own button while the box is open closes it (that press already light-dismisses the box)
    const opener = (cls, label, icon) => (
      <button type="button" className={`hub-btn ${cls}`} data-ev-edit aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={!!box}
              onPointerDown={() => { wasOpen.current = !!box; }}
              onClick={e => setBox(e.detail && wasOpen.current ? null : e.currentTarget)}><Ico d={icon} /></button>);
    return (
      <tr className={`book-row${housing ? " book-split-parent" : ""}${tied ? " book-ev-tied" : ""}`} data-uid={t.uid} ref={row}>
        <td className="book-payee">
          <div className="book-ev-shop">
            <span className="book-ev-payee"><Payee name={t.payee} />{t.pending ? <React.Fragment>{" "}<span className="pay-note">pending</span></React.Fragment> : null}</span>
            {canTie && !tied ? opener("book-ev-add", "Add an event or place", ICON.cal) : null}
          </div>
          {tied ? <EvLine event={t.event} place={t.place} pen={canTie ? opener("book-ev-pen", "Change the event or place", ICON.pen) : null} /> : null}
          {box ? <EvBox t={t} at={box} say={say} close={closeBox} /> : null}
        </td>
        <td className="book-catc">{housing ? <span className="book-split-tag">{t.splits.length ? `split in ${t.splits.length}` : "splitting"}</span>
          : t.transfer ? "transfer"
          : <select className="book-cat" aria-label="category" value={cat}
                    onChange={e => {
                      const v = e.target.value;
                      if (!v) return;   // un-categorizing is not offered; the select goes back to the row's own
                      bookWrite(t, "Categorize", say, { category_id: v }, { category_id: Number(v), category: cats.find(c => String(c.id) === v)?.name });
                    }}><CatOptions cats={cats} />
              {/* the picker lists visible categories only; a row filed under a hidden one (Inflow: Ready to Assign) keeps its name instead of reading as uncategorized */}
              {cat && t.category && !cats.some(c => String(c.id) === cat) ? <option value={cat}>{t.category}</option> : null}</select>}</td>
        <td className="book-memo">{housing ? null
          : <MemoBox value={t.memo} label="memo" save={memo => bookWrite(t, "Memo on", say, { memo }, null, false)} />}</td>
        <td className="book-amt">{moneyC(t.amount)}</td>
        <td className="book-act">{!t.approved && !t.pending
          ? actBtn("approve", "Approve", ICON.check, { onClick: () => bookWrite(t, "Approve", say, { approved: true }) })
          : null}{t.transfer ? null : actBtn("split", "Split", ICON.split, { "aria-expanded": !!editing, onClick: () => toggleSplit(t.uid) })}</td>
      </tr>
    );
  });

  // One saved part of a split, under its housing row: its category and memo save in place by resending
  // every part (the split endpoint replaces them all), its amount changes in the split editor.
  const LegRow = React.memo(({ t, i, cats, say }) => {
    const leg = t.splits[i];
    const save = patch => writeLegs(t, t.splits.map((l, j) => j === i ? Object.assign({}, l, patch) : l), `Part ${i + 1} of`, say, false);
    return (
      <tr className="book-leg-row" data-uid={t.uid} data-leg={i}>
        <td className="book-leg-tie" aria-hidden="true" />
        <td className="book-catc"><select className="book-cat" aria-label={`part ${i + 1} category`} value={leg.category_id == null ? "" : String(leg.category_id)}
                                          onChange={e => {
                                            const v = e.target.value;
                                            if (!v) return;   // every part needs a category
                                            save({ category_id: Number(v) });
                                          }}><CatOptions cats={cats} /></select></td>
        <td className="book-memo"><MemoBox value={leg.memo} label={`part ${i + 1} memo`} save={memo => save({ memo })} /></td>
        <td className="book-amt">{moneyC(leg.amount_cents / 100)}</td>
        <td className="book-act" />
      </tr>
    );
  });

  // The split editor: one row per part on the same columns as the rows (category, memo, amount), then
  // a foot with what is left to assign and the buttons. `cents` is relative to the parent's sign: a part
  // running the parent's way shows positive, a part against it (a refund inside a charge) negative.
  function SplitEditor({ t, cats, say, close }) {
    const sign = t.amount_cents < 0 ? -1 : 1;
    const total = sign * t.amount_cents;
    const fresh = () => (t.splits.length
      ? t.splits.map(l => ({ cents: sign * l.amount_cents, cat: l.category_id, memo: l.memo }))
      : [{ cents: sign * t.amount_cents, cat: t.category_id, memo: t.memo || "" }, { cents: 0, cat: null, memo: "" }])
      .map((l, n) => ({ n, amt: (l.cents / 100).toFixed(2), cat: l.cat == null ? "" : String(l.cat), memo: l.memo || "" }));
    const [legs, setLegs] = useState(fresh);
    // opened before the live figures were in: only the amounts are filled in when they are, what he picked and typed stays
    const live = Number.isFinite(total);
    useEffect(() => { if (live) setLegs(prev => prev.map(l => l.amt.includes("Infinity") ? Object.assign({}, l, { amt: fresh()[l.n]?.amt ?? "0.00" }) : l)); }, [live]);
    const set = (i, k, v) => setLegs(prev => prev.map((l, j) => j === i ? Object.assign({}, l, { [k]: v }) : l));
    const cents = (l) => Math.round((parseFloat(l.amt) || 0) * 100);
    const left = total - legs.reduce((a, l) => a + cents(l), 0);
    function save() {
      if (!live) { say("the live figures are not in yet, try again in a moment"); return; }
      if (left !== 0) { say("the parts must add up to the full amount."); return; }
      if (legs.some(l => !l.cat)) { say("every part needs a category."); return; }
      if (writeLegs(t, legs.map(l => ({ amount_cents: sign * cents(l), category_id: Number(l.cat), memo: l.memo })), "Split", say)) close();
    }
    return (
      <React.Fragment>
        {legs.map((l, i) => (
          <tr className="book-leg-row book-leg" data-uid={t.uid} data-leg={i} key={i}>
            <td className="book-leg-tie" aria-hidden="true" />
            <td className="book-catc"><select className="book-cat book-leg-cat" aria-label={`part ${i + 1} category`} value={l.cat}
                                              onChange={e => set(i, "cat", e.target.value)}><CatOptions cats={cats} /></select></td>
            <td className="book-memo"><input className="book-memo-in book-leg-memo" value={l.memo} placeholder="memo" aria-label={`part ${i + 1} memo`}
                                             onChange={e => set(i, "memo", e.target.value)} /></td>
            <td className="book-amt"><input className="book-leg-amt" inputMode="decimal" value={l.amt} aria-label={`part ${i + 1} amount`}
                                            onChange={e => set(i, "amt", e.target.value)} /></td>
            <td className="book-act">{legs.length > 2
              ? actBtn("leg-drop", `remove part ${i + 1}`, ICON.cross, { onClick: () => setLegs(prev => prev.filter((_, j) => j !== i)) }) : null}</td>
          </tr>))}
        <tr className="book-split-row" data-uid={t.uid} data-sign={sign} data-total={total}>
          <td className="book-leg-tie" aria-hidden="true" />
          <td colSpan="4"><div className="book-split-foot">
            <span className={`book-left${left === 0 ? " is-even" : ""}`}>{left === 0 ? "balanced" : `${moneyC(left / 100)} left to assign`}</span>
            <button type="button" className="hub-btn" data-leg-add
                    onClick={() => setLegs(prev => prev.concat([{ amt: "0.00", cat: "", memo: "" }]))}>add part</button>
            <button type="button" className="hub-btn" data-leg-cancel onClick={close}>cancel</button>
            <button type="button" className="hub-btn hub-btn--accent" data-leg-save onClick={save}>save split</button></div></td>
        </tr>
      </React.Fragment>
    );
  }

  // A move: a card payment or transfer between his own accounts, both sides as one line on the row
  // columns (from -> to across payee and category, the kind under memo, the amount with no sign since
  // it nets to zero) and one approve for whichever sides still ask.
  const MOVE_ICON = {
    card: <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="5" width="15" height="10" rx="2" /><path d="M2.5 8.5h15" /></svg>,
    transfer: <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 7h11m-3-3 3 3-3 3M16 13H5m3-3-3 3 3 3" /></svg>,
  };
  // "Chase Sapphire Preferred" -> "Sapphire Preferred"; the full names stay in the title
  const shortAcct = n => (n || "").replace(/^(Capital One|Chase|CitiBank|Citi|EverBank|Bank of America|Wells Fargo)\s+/, "");
  function MoveLine({ m, say }) {
    const ask = m.sides.filter(s => !s.approved && !s.pending);
    return (
      <tr className="fin-mv" data-kind={m.kind} data-sides={m.sides.map(s => s.uid).join(" ")}>
        <td colSpan="2"><span className="fin-mv-who"><span className="fin-mv-ico">{MOVE_ICON[m.kind] || MOVE_ICON.transfer}</span>
          <span className="fin-mv-route" title={`${m.from} to ${m.to}`}><span>{shortAcct(m.from)}</span>
            <span className="fin-mv-arrow" role="img" aria-label="to">→</span><span>{shortAcct(m.to)}</span></span></span></td>
        <td className="fin-mv-what">{m.kind === "card" ? "Card payment" : "Transfer"}</td>
        <td className="book-amt">{moneyC(m.cents / 100)}</td>
        <td className="book-act">{ask.length
          ? actBtn("approve", "Approve", ICON.check, { onClick: () => ask.forEach(s => bookWrite(s, "Approve", say, { approved: true })) })
          : null}</td>
      </tr>
    );
  }

  // The bank sync's own rows for the out-of-sync notice, on every tab: the last run's problems (api.py
  // _sync_problems), each with its fix. A sync that lands reloads the page, as the head's reload button does.
  function BankFix({ p, free, st, sync, link }) {
    const [acct, setAcct] = useState("");
    if (p.fix === "reconnect") return <a className="hub-btn" href="https://bridge.simplefin.org/" target="_blank" rel="noreferrer">Reconnect</a>;
    if (st === "busy" || st === "ok") return (
      <button type="button" className={`hub-btn${st === "ok" ? " hub-oos-ok" : ""}`} aria-busy={st === "busy"}>
        {st === "busy" ? <i className="hub-oos-spin" /> : null}{st === "ok" ? "Done" : "Syncing"}</button>);
    if (p.fix === "sync") return sync ? <button type="button" className="hub-btn" onClick={sync}>Sync again</button> : null;
    if (!p.simplefin_id || !free.length) return null;
    const pick = acct || String(free[0].id);
    return (
      <React.Fragment>
        <select className="hub-input fin-oos-pick" aria-label={`account for ${p.name}`} value={pick} onChange={e => setAcct(e.target.value)}>
          {free.map(a => <option value={a.id} key={a.id}>{a.name}</option>)}</select>
        <button type="button" className="hub-btn" onClick={() => link(p, pick)}>Link</button>
      </React.Fragment>);
  }

  function SyncNotice({ accounts }) {
    const [sync, setSync] = useState(null);
    const [st, setSt] = useState({});       // key -> "busy" | "ok" | { said: what the last try answered }
    useEffect(() => { U.read("bank-notice", `${bookApi}/sync`, setSync); }, []);
    if (!window.OutOfSync) return null;
    const mark = (p, v) => setSt(s => ({ ...s, [p.key]: v }));
    const done = p => { mark(p, "ok"); setTimeout(() => location.reload(), 900); };
    const pull = p => {
      mark(p, "busy");
      U.pull(`${bookApi}/sync`).then(r => r.json().then(d => {
        if (r.ok && d.last?.status !== "error") { done(p); return; }
        if (r.ok) setSync(d);
        mark(p, { said: r.ok ? `Tried just now. ${d.last.problems[0]?.why || ""}` : d.error || "The Hub did not answer." });
      })).catch(() => mark(p, { said: "The Hub did not answer." }));
    };
    const link = (p, acct) => U.save({ on: ["bank-notice", "accounts"], item: "bank-link", label: `Link ${p.name}`,
      url: `${bookApi}/link-account`, method: "POST", body: { account_id: acct, simplefin_id: p.simplefin_id },
      change: (d, name) => name === "accounts"
        ? Object.assign({}, d, { accounts: d.accounts.map(a => String(a.id) === String(acct) ? Object.assign({}, a, { linked: true }) : a) })
        : Object.assign({}, d, { last: Object.assign({}, d.last, { problems: d.last.problems.filter(x => x.key !== p.key) }) }) });
    const free = (accounts || []).filter(a => !a.linked);
    const extra = (sync?.last?.problems || []).map(p => ({ ...p, to: "your bank", why: st[p.key]?.said || p.why, wide: p.fix === "link",
      el: <BankFix p={p} free={free} st={st[p.key]} sync={sync.can_sync ? () => pull(p) : null} link={link} /> }));
    return <OutOfSync card extra={extra} show={i => i.kind === "bill"} />;
  }
  U.SyncNotice = SyncNotice;

  const Chev = ({ d }) => <svg className="fin-h-g" viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;
  // one column list for every day table, so columns line up across days (the day itself is the rail); widths in finances.css
  const COLS = ["payee", "cat", "memo", "amt", "act"];
  const HEADS = ["payee", "category", "memo", "amount", "actions"];
  const Cols = () => <colgroup>{COLS.map(c => <col key={c} className={`book-ev-col-${c}`} />)}</colgroup>;
  const pad = n => String(n).padStart(2, "0");
  const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
  const monthLabel = r => new Date(r.y, r.m, 1).toLocaleDateString("en-US", { month: "short", year: "numeric" });
  const dayDate = day => new Date(`${day}T00:00:00`);
  const signOf = c => c > 0 ? "in" : c < 0 ? "out" : "zero";

  // The feed as days, newest first. A move's two sides (paired by the book's transfer link, never by
  // amount) become one move kept on the later post date (same day: the side the money left); every
  // other row stays on its own day. A day's net leaves moves out; its net worth (end of that day) comes
  // from the server, whole book, since the feed may hold only some rows.
  function buildDays(txns) {
    const days = [], at = {}, seen = new Set(), byUid = {};
    txns.forEach(t => { byUid[t.uid] = t; });
    const dayOf = d => at[d] || (at[d] = days[days.push({ day: d, rows: [], moves: [], net: 0, todo: 0 }) - 1]);
    txns.forEach(t => {
      if (!t.move) {
        const g = dayOf(t.date);
        g.rows.push(t); g.net += t.amount_cents;
        if (needsReview(t)) g.todo++;
        return;
      }
      if (seen.has(t.uid)) return;
      const p = t.pair_uid ? byUid[t.pair_uid] : null;   // newest first, so the first side met is the later one
      seen.add(t.uid);
      if (p) seen.add(p.uid);
      const [keep, other] = p && p.date === t.date && p.amount_cents < 0 && t.amount_cents > 0 ? [p, t] : [t, p];
      const far = other ? other.account : keep.payee.replace(/^Transfer\s*:\s*/, "");
      const out = keep.amount_cents < 0;
      const m = { uid: keep.uid, kind: keep.move_kind || "transfer", from: out ? keep.account : far, to: out ? far : keep.account,
                  cents: Math.abs(keep.amount_cents), sides: other ? [keep, other] : [keep] };
      const g = dayOf(keep.date);
      g.moves.push(m);
      if (m.sides.some(s => !s.approved && !s.pending)) g.todo++;
    });
    return days;
  }

  // sub is "all" or a book account id (the shell's sub-tab row, which also shows each balance); an account tab filters the feed on the server.
  function TransactionsPanel({ active, sub }) {
    const [cats, setCats] = useState(null);
    const [txns, setTxns] = useState(null);
    const [msg, say] = useState("");
    const [editors, setEditors] = useState({});     // uid -> open split editor
    const account = sub && sub !== "all" ? sub : "";
    const B = useRef({ loaded: false, timer: null, account: "", limit: 200, one: new URLSearchParams(location.search).get("txn") }).current;
    const [one, setOne] = useState(B.one);          // ?txn=<uid>: the tab shows that one charge
    const q = useRef(null), cat = useRef(null), since = useRef(null), until = useRef(null);
    const [worth, setWorth] = useState({});              // day -> net worth in cents at the end of that day
    const latest = useRef(null);
    const now = new Date();
    const cur = { y: now.getFullYear(), m: now.getMonth() };
    const [rng, setRng] = useState({ mode: "all" });      // all | month (+y, m) | custom (the two date inputs)
    const [showDates, setShowDates] = useState(false);
    const [hit, setHit] = useState(false);               // the answer reached its limit
    const [earliest, setEarliest] = useState(null);      // {y, m} of the oldest row in the book
    B.rng = rng;

    function loadTxns() {
      let first = true;
      const f = new URLSearchParams();
      const put = (k, v) => { if (v) f.set(k, v); };
      put("q", q.current.value.trim());
      put("account", B.account);
      put("category", cat.current.value);
      const r = B.rng;
      if (r.mode === "month") {
        put("since", iso(r.y, r.m, 1));
        put("until", iso(r.y, r.m, new Date(r.y, r.m + 1, 0).getDate()));
      } else if (r.mode === "custom") {
        put("since", since.current.value);
        put("until", until.current.value);
      }
      f.set("limit", r.mode !== "all" ? "1000" : String(B.limit));
      return U.read("txns", `${bookApi}/transactions?${B.one ? new URLSearchParams({ uid: B.one }) : f}`, (d, { again }) => {
        const asked = first && !again;
        first = false;
        const list = d.transactions || [];
        setTxns(list);
        setWorth(d.net_worth || {});
        setHit(list.length === d.limit);
        // a redraw he did not ask for (the live answer after a copy, a save, or he came back) leaves an open split alone
        if (asked) { setEditors({}); say(""); }
      }, () => say("could not load transactions."));
    }
    // the oldest month in the book: the endpoint has no min, so page back from the newest 1000 until a page runs short
    function probeEarliest() {
      const step = until => getJSON(`${bookApi}/transactions?limit=1000${until ? `&until=${until}` : ""}`).then(d => {
        const l = d.transactions || [];
        if (!l.length) return;
        const old = l[l.length - 1].date;
        if (l.length < 1000) { setEarliest({ y: +old.slice(0, 4), m: +old.slice(5, 7) - 1 }); return; }
        const dt = new Date(+old.slice(0, 4), +old.slice(5, 7) - 1, +old.slice(8, 10) - 1);
        return step(iso(dt.getFullYear(), dt.getMonth(), dt.getDate()));
      });
      return step("").catch(() => {});
    }
    function setRange(next) {
      B.rng = next;
      setRng(next);
      // ponytail: the probe pages through the book (1392 rows today), so it runs only once a month view is asked for
      if (next.mode === "month" && !earliest) probeEarliest();
      if (next.mode !== "custom") { since.current.value = ""; until.current.value = ""; }
      loadTxns();
    }
    latest.current = loadTxns;
    function dropOne() {
      history.replaceState(null, "", location.pathname + location.hash);
      B.one = null;
      setOne(null);
    }

    // First show loads the book; every account pick after that refilters the feed.
    useEffect(() => {
      if (!active) return;
      if (B.loaded && B.one && account !== B.account) dropOne();   // an account pick leaves the one-charge view
      B.account = account;
      if (B.loaded) { loadTxns(); return; }
      B.loaded = true;
      U.read("cats", `${bookApi}/categories`, d => setCats(d.categories || []), () => say("could not load the book.")).then(loadTxns);
    }, [active, account]);

    // The search box: debounced while typing, and sent at once when he commits it (blur or Enter),
    // which is the plain input's native change event.
    useEffect(() => {
      const el = q.current;
      const onChange = () => latest.current();
      el.addEventListener("change", onChange);
      return () => el.removeEventListener("change", onChange);
    }, []);
    useEffect(() => () => clearTimeout(B.timer), []);

    const toggleSplit = useCallback(uid => setEditors(prev => ({ ...prev, [uid]: !prev[uid] })), []);

    const days = buildDays(txns || []);
    const isMonth = rng.mode === "month";
    const ymNum = r => r.y * 12 + r.m;
    const stepMonth = d => setRange({ mode: "month", y: Math.floor((ymNum(rng) + d) / 12), m: (ymNum(rng) + d) % 12 });

    function onDates() {
      setRange(since.current.value || until.current.value ? { mode: "custom" } : { mode: "all" });
    }

    return (
      <div className="book-main fin-panel" role="tabpanel" id="panel-transactions" aria-labelledby="tab-transactions" tabIndex={0} hidden={!active}>
        <section className="periods hub-th3p-surface fin-tx-feed">
          {one ? <button type="button" className="hub-btn book-ev-all" id="book-ev-all"
                         onClick={() => { dropOne(); loadTxns(); }}>Show all transactions</button> : null}
          <div className="fin-tx-range" hidden={!!one}>
            <div className="fin-eh-step hub-stepper" role="group" aria-label="month" id="book-month">
              <button type="button" className="fin-eh-sbtn hub-stepper-btn" aria-label="earlier month"
                      disabled={!isMonth || (earliest ? ymNum(rng) <= ymNum(earliest) : false)} onClick={() => stepMonth(-1)}><Chev d="M15 5l-7 7 7 7" /></button>
              <span className="fin-eh-yr hub-stepper-val">{isMonth ? monthLabel(rng) : rng.mode === "custom" ? "Custom" : "\u2014"}</span>
              <button type="button" className="fin-eh-sbtn hub-stepper-btn" aria-label="later month"
                      disabled={!isMonth || ymNum(rng) >= ymNum(cur)} onClick={() => stepMonth(1)}><Chev d="M9 5l7 7-7 7" /></button>
              <button type="button" className={`fin-eh-all hub-stepper-all${rng.mode === "all" ? " on is-on" : ""}`} aria-pressed={rng.mode === "all"}
                      onClick={() => setRange(rng.mode === "all" ? { mode: "month", y: cur.y, m: cur.m } : { mode: "all" })}>All</button>
            </div>
            <button type="button" className={`hub-btn${showDates ? " hub-btn--accent" : ""}`} id="book-dates-btn" aria-expanded={showDates} aria-controls="book-dates"
                    onClick={() => setShowDates(v => !v)}>dates</button>
          </div>
          <form className="hub-btn-row" id="book-filters" role="search" hidden={!!one} onSubmit={e => e.preventDefault()}>
            <input type="search" id="book-q" placeholder="search payee, memo, amount" aria-label="search" ref={q}
                   onInput={() => { clearTimeout(B.timer); B.timer = setTimeout(() => latest.current(), 250); }} />
            <select id="book-f-category" aria-label="category" ref={cat} onChange={() => loadTxns()}>
              <option value="">all categories</option>
              {cats ? <React.Fragment><option value="none">uncategorized</option>
                {cats.map(c => <option value={c.id} key={c.id}>{c.full_name}</option>)}</React.Fragment> : null}</select>
            <span className="hub-btn-row" id="book-dates" hidden={!showDates}>
              <input type="date" id="book-f-since" aria-label="from date" ref={since} onChange={onDates} />
              <input type="date" id="book-f-until" aria-label="to date" ref={until} onChange={onDates} />
            </span>
          </form>
          {msg ? <p className="pay-note" id="book-count" role="status">{msg}</p> : null}
          {txns && !txns.length ? <p className="table-empty">no transactions match</p> : null}
          <div id="book-txn-table" className={(txns || []).some(t => !t.approved && !t.pending) ? "book-ev-asks" : undefined}>{days.map(g => {
            const wd = dayDate(g.day).toLocaleDateString("en-US", { weekday: "short" });
            const moved = g.moves.reduce((a, m) => a + m.cents, 0);
            return (
              <div className="fin-tx-band" data-day={g.day} key={g.day}>
                <div className="fin-tx-rail" data-sign={signOf(g.net)}>
                  <b className="fin-tx-day"><small>{wd}</small>{fmtShortDate(g.day)}</b>
                  {one ? null : <span className="fin-tx-net" data-sign={signOf(g.net)} title="the day's net, transfers and card payments left out">{moneyC(g.net / 100)}</span>}
                  {g.day in worth ? <span className="fin-tx-worth" title="net worth at the end of the day: every open account, cards as debt">
                    <small>Net worth</small><b data-sign={signOf(worth[g.day])}>{moneyC(worth[g.day] / 100)}</b></span> : null}
                  {g.todo ? <span className="fin-tx-todo"><b>{g.todo}</b> to review</span> : null}
                </div>
                <div className="fin-tx-rows">
                  <table className="hub-table book-txn-table"><Cols />
                    <thead className="book-txn-sr"><tr>{HEADS.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
                    <tbody>{g.rows.map(t => (
                      <React.Fragment key={t.uid}>
                        <TxnRow t={t} cats={cats || NONE} say={say} toggleSplit={toggleSplit} editing={!!editors[t.uid]} />
                        {editors[t.uid]
                          ? <SplitEditor t={t} cats={cats || NONE} say={say} close={() => toggleSplit(t.uid)} />
                          : t.splits.map((_, i) => <LegRow t={t} i={i} cats={cats || NONE} say={say} key={i} />)}
                      </React.Fragment>))}
                      {g.moves.length ? <React.Fragment>
                        <tr className="fin-mv-head"><td colSpan="2">Between your accounts</td>
                          <td>{g.moves.length === 1 ? "1 move" : `${g.moves.length} moves`}</td>
                          <td className="book-amt">{moneyC(moved / 100)}</td><td /></tr>
                        {g.moves.map(m => <MoveLine m={m} say={say} key={m.uid} />)}
                      </React.Fragment> : null}</tbody>
                  </table>
                </div>
              </div>);
          })}</div>
          {/* ponytail: "All" pages 200 at a time up to the endpoint's 1000 cap; past that the month stepper reaches older days */}
          {hit && rng.mode === "all" && B.limit < 1000
            ? <button type="button" className="hub-btn fin-tx-more" id="book-more"
                      onClick={() => { B.limit = Math.min(B.limit + 200, 1000); loadTxns(); }}>show older</button> : null}
        </section>
      </div>
    );
  }
  U.TransactionsPanel = TransactionsPanel;
})();
