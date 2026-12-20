/* Finances · 2 of 5 (React): the transactions tab, the local book (data/book.db) through
   /finances/api/book/*: SimpleFIN rows plus the imported history. Ported from finances.js lines
   2101-2334. The plain page read its filter inputs off the DOM at request time and drew rows with
   innerHTML; here the filters stay uncontrolled inputs read through refs at request time (they are
   reads, not saves), and every field a save sends (memo, category, split legs) is controlled state
   hydrated from the loaded row. The newest request wins: a slower answer for an older filter is
   dropped. Assigns into window.FinancesUI; declares nothing else at top level. */
(() => {
  const { useState, useEffect, useRef } = React;
  const U = window.FinancesUI;
  const { moneyC, fmtShortDate, postJSON, getJSON, Payee } = U;
  const bookApi = "/finances/api/book";

  function CatOptions({ cats }) {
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
  }

  function bookWrite(uid, body, say) {
    return postJSON(`${bookApi}/transactions/${encodeURIComponent(uid)}`, body, "PATCH").then(res => {
      if (res.error) { say(`save failed: ${res.error}`); return false; }
      return true;
    });
  }

  // a row still asks for him: not approved yet, or a plain row with no category
  const needsReview = t => (!t.approved && !t.pending) || (!t.transfer && !t.splits.length && t.category_id == null);
  const writeLegs = (t, say) => postJSON(`${bookApi}/transactions/${encodeURIComponent(t.uid)}/split`, {
    legs: t.splits.map(l => ({ amount_cents: l.amount_cents, category_id: l.category_id, memo: l.memo || "" })) })
    .then(res => { if (res.error) { say(`split failed: ${res.error}`); return false; } return true; });

  // One row. The memo and category are controlled and start from the server's values; the memo is
  // sent when he leaves the box or presses Enter with a changed value (the plain input's change event).
  // A split row (or one with its split editor open) is only the housing for its parts: payee, total and
  // approve; each part below it carries its own category, memo and amount.
  function TxnRow({ t, cats, say, reload, toggleSplit, editing }) {
    const [memo, setMemo] = useState(t.memo == null ? "" : t.memo);
    const [cat, setCat] = useState(t.category_id == null ? "" : String(t.category_id));
    const last = useRef(memo);
    const housing = t.splits.length > 0 || editing;
    const commitMemo = () => {
      if (memo === last.current) return;
      last.current = memo;
      bookWrite(t.uid, { memo }, say);
    };
    return (
      <tr className={`book-row${housing ? " book-split-parent" : ""}`} data-uid={t.uid}>
        <td className="book-payee"><Payee name={t.payee} />{t.pending ? <React.Fragment>{" "}<span className="pay-note">pending</span></React.Fragment> : null}</td>
        <td className="book-catc">{housing ? <span className="book-split-tag">{t.splits.length ? `split in ${t.splits.length}` : "splitting"}</span>
          : t.transfer ? "transfer"
          : <select className="book-cat" aria-label="category" value={cat}
                    onChange={e => {
                      const v = e.target.value;
                      setCat(v);
                      if (!v) { reload(); return; }   // un-categorizing is not offered; restore the row
                      bookWrite(t.uid, { category_id: v }, say).then(ok => { if (ok) reload(); });
                    }}><CatOptions cats={cats} />
              {/* the picker lists visible categories only; a row filed under a hidden one (Inflow: Ready to Assign) keeps its name instead of reading as uncategorized */}
              {cat && t.category && !cats.some(c => String(c.id) === cat) ? <option value={cat}>{t.category}</option> : null}</select>}</td>
        <td className="book-memo">{housing ? null
          : <input className="book-memo-in" value={memo} aria-label="memo" placeholder="memo"
                   onChange={e => setMemo(e.target.value)} onBlur={commitMemo}
                   onKeyDown={e => { if (e.key === "Enter") commitMemo(); }} />}</td>
        <td className="book-amt">{moneyC(t.amount)}</td>
        <td className="book-act">{!t.approved && !t.pending
          ? <React.Fragment><button type="button" className="hub-btn" data-approve
                                    onClick={() => bookWrite(t.uid, { approved: true }, say).then(ok => { if (ok) reload(); })}>approve</button>{" "}</React.Fragment>
          : null}{t.transfer ? null : <button type="button" className="hub-btn" data-split aria-expanded={!!editing}
                                              onClick={() => toggleSplit(t.uid)}>split</button>}</td>
      </tr>
    );
  }

  // One saved part of a split, under its housing row: its category and memo save in place by resending
  // every part (the split endpoint replaces them all), its amount changes in the split editor.
  function LegRow({ t, i, cats, say, reload }) {
    const leg = t.splits[i];
    const [cat, setCat] = useState(leg.category_id == null ? "" : String(leg.category_id));
    const [memo, setMemo] = useState(leg.memo || "");
    // ponytail: the part is edited on the loaded row itself, so a sibling part saved next sends this value too
    const save = patch => { Object.assign(leg, patch); return writeLegs(t, say); };
    const commitMemo = () => { if (memo !== (leg.memo || "")) save({ memo }).then(ok => { if (!ok) reload(); }); };
    return (
      <tr className="book-leg-row" data-uid={t.uid} data-leg={i}>
        <td className="book-leg-tie" aria-hidden="true" />
        <td className="book-catc"><select className="book-cat" aria-label={`part ${i + 1} category`} value={cat}
                                          onChange={e => {
                                            const v = e.target.value;
                                            if (!v) return;   // every part needs a category
                                            setCat(v);
                                            save({ category_id: Number(v) }).then(ok => { if (!ok) reload(); });
                                          }}><CatOptions cats={cats} /></select></td>
        <td className="book-memo"><input className="book-memo-in" value={memo} aria-label={`part ${i + 1} memo`} placeholder="memo"
                                         onChange={e => setMemo(e.target.value)} onBlur={commitMemo}
                                         onKeyDown={e => { if (e.key === "Enter") commitMemo(); }} /></td>
        <td className="book-amt">{moneyC(leg.amount_cents / 100)}</td>
        <td className="book-act" />
      </tr>
    );
  }

  // The split editor: one row per part on the same columns as the rows (category, memo, amount), then
  // a foot with what is left to assign and the buttons. `cents` is relative to the parent's sign: a part
  // running the parent's way shows positive, a part against it (a refund inside a charge) negative.
  function SplitEditor({ t, cats, say, close, saved }) {
    const sign = t.amount_cents < 0 ? -1 : 1;
    const total = sign * t.amount_cents;
    const [legs, setLegs] = useState(() => (t.splits.length
      ? t.splits.map(l => ({ cents: sign * l.amount_cents, cat: l.category_id, memo: l.memo }))
      : [{ cents: sign * t.amount_cents, cat: t.category_id, memo: t.memo || "" }, { cents: 0, cat: null, memo: "" }])
      .map(l => ({ amt: (l.cents / 100).toFixed(2), cat: l.cat == null ? "" : String(l.cat), memo: l.memo || "" })));
    const set = (i, k, v) => setLegs(prev => prev.map((l, j) => j === i ? Object.assign({}, l, { [k]: v }) : l));
    const cents = (l) => Math.round((parseFloat(l.amt) || 0) * 100);
    const left = total - legs.reduce((a, l) => a + cents(l), 0);
    function save() {
      if (left !== 0) { say("the parts must add up to the full amount."); return; }
      if (legs.some(l => !l.cat)) { say("every part needs a category."); return; }
      const body = { legs: legs.map(l => ({ amount_cents: sign * cents(l), category_id: l.cat || null, memo: l.memo })) };
      postJSON(`${bookApi}/transactions/${encodeURIComponent(t.uid)}/split`, body).then(res => {
        if (res.error) say(`split failed: ${res.error}`); else saved();
      });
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
              ? <button type="button" className="hub-btn" data-leg-drop aria-label={`remove part ${i + 1}`}
                        onClick={() => setLegs(prev => prev.filter((_, j) => j !== i))}>remove</button> : null}</td>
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
  function MoveLine({ m, say, reload }) {
    const ask = m.sides.filter(s => !s.approved && !s.pending);
    return (
      <tr className="fin-mv" data-kind={m.kind} data-sides={m.sides.map(s => s.uid).join(" ")}>
        <td colSpan="2"><span className="fin-mv-who"><span className="fin-mv-ico">{MOVE_ICON[m.kind] || MOVE_ICON.transfer}</span>
          <span className="fin-mv-route" title={`${m.from} to ${m.to}`}><span>{shortAcct(m.from)}</span>
            <span className="fin-mv-arrow" role="img" aria-label="to">→</span><span>{shortAcct(m.to)}</span></span></span></td>
        <td className="fin-mv-what">{m.kind === "card" ? "Card payment" : "Transfer"}</td>
        <td className="book-amt">{moneyC(m.cents / 100)}</td>
        <td className="book-act">{ask.length
          ? <button type="button" className="hub-btn" data-approve
                    onClick={() => Promise.all(ask.map(s => bookWrite(s.uid, { approved: true }, say))).then(oks => { if (oks.every(Boolean)) reload(); })}>approve</button>
          : null}</td>
      </tr>
    );
  }

  // An unlinked SimpleFIN account in the last sync offers a link row: pick the book account, confirm the id.
  function LinkRow({ u, free, say, linked }) {
    const [acct, setAcct] = useState(free[0] ? String(free[0].id) : "");
    const [sfid, setSfid] = useState(u.simplefin_id || "");
    return (
      <span className="hub-btn-row" data-sfname={u.name}>
        <select aria-label="book account" value={acct} onChange={e => setAcct(e.target.value)}>
          {free.map(a => <option value={a.id} key={a.id}>{a.name}</option>)}</select>
        <input className="book-sfid" placeholder="SimpleFIN account id" value={sfid} aria-label="SimpleFIN account id"
               onChange={e => setSfid(e.target.value)} />
        <button type="button" className="hub-btn" data-link onClick={() => {
          postJSON(`${bookApi}/link-account`, { account_id: acct, simplefin_id: sfid }).then(res => {
            if (res.error) { say(`link failed: ${res.error}`); return; }
            say("linked; the next sync fills it in.");
            linked();
          });
        }}>link</button></span>
    );
  }

  const Chev = ({ d }) => <svg className="fin-h-g" viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;
  // one column list for every day table, so columns line up across days (the day itself is the rail)
  const COLS = ["", "", "", "7rem", "8.5rem"];
  const HEADS = ["payee", "category", "memo", "amount", ""];
  const Cols = () => <colgroup>{COLS.map((w, i) => <col key={i} style={w ? { width: w } : undefined} />)}</colgroup>;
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
    const [accounts, setAccounts] = useState([]);
    const [cats, setCats] = useState(null);
    const [txns, setTxns] = useState(null);
    const [msg, say] = useState("");
    const [sync, setSync] = useState(null);
    const [gen, setGen] = useState(0);              // bumps with every table rebuild
    const [syncGen, setSyncGen] = useState(0);      // and with every sync-line rebuild
    const [editors, setEditors] = useState({});     // uid -> open split editor
    const account = sub && sub !== "all" ? sub : "";
    const B = useRef({ loaded: false, seq: 0, timer: null, account: "", limit: 200 }).current;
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
      const seq = ++B.seq;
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
      return getJSON(`${bookApi}/transactions?${f}`).then(d => {
        if (seq !== B.seq) return;   // a newer filter already answered
        const list = d.transactions || [];
        setTxns(list);
        setWorth(d.net_worth || {});
        setHit(list.length === d.limit);
        setEditors({});
        setGen(g => g + 1);
        say("");
      }).catch(() => { say("could not load transactions."); });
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
    function loadAccounts() {
      return getJSON(`${bookApi}/accounts`).then(d => { setAccounts(d.accounts || []); });
    }
    function loadSync() {
      return getJSON(`${bookApi}/sync`).then(d => { setSync(d); setSyncGen(g => g + 1); })
        .catch(e => console.error("[book] sync read failed", e));
    }
    latest.current = loadTxns;

    // First show loads the book; every account pick after that refilters the feed.
    useEffect(() => {
      if (!active) return;
      B.account = account;
      if (B.loaded) { loadTxns(); return; }
      B.loaded = true;
      Promise.all([
        getJSON(`${bookApi}/categories`).then(d => { setCats(d.categories || []); }),
        loadAccounts(),
      ]).then(() => { loadSync(); loadTxns(); })
        .catch(() => say("could not load the book."));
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

    function toggleSplit(uid) {
      setEditors(prev => {
        const n = Object.assign({}, prev);
        if (n[uid]) delete n[uid]; else n[uid] = true;
        return n;
      });
    }

    const days = buildDays(txns || []);
    const isMonth = rng.mode === "month";
    const ymNum = r => r.y * 12 + r.m;
    const stepMonth = d => setRange({ mode: "month", y: Math.floor((ymNum(rng) + d) / 12), m: (ymNum(rng) + d) % 12 });

    // the sync time and the pull itself live in the page head (U.ReloadButton); only errors land here
    let syncErrs = null;
    if (sync?.last) {
      const l = sync.last;
      const free = accounts.filter(a => !a.linked);
      syncErrs = l.errors.map((e, i) => {
        const u = l.unlinked.find(x => e.includes(`'${x.name}'`));
        return (
          <div className="hub-callout-warn" key={`${syncGen}:${i}`}>{e}{u
            ? <LinkRow u={u} free={free} say={say} linked={() => loadAccounts().then(() => loadSync())} /> : null}</div>);
      });
    }

    function onDates() {
      setRange(since.current.value || until.current.value ? { mode: "custom" } : { mode: "all" });
    }

    return (
      <div className="book-main fin-panel" role="tabpanel" id="panel-transactions" aria-labelledby="tab-transactions" tabIndex={0} hidden={!active}>
        <div id="book-sync-errors" hidden={!(syncErrs?.length)}>{syncErrs}</div>

        <section className="periods hub-th3p-surface fin-tx-feed">
          <div className="fin-tx-range">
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
          <form className="hub-btn-row" id="book-filters" role="search" onSubmit={e => e.preventDefault()}>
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
          <div id="book-txn-table">{days.map(g => {
            const wd = dayDate(g.day).toLocaleDateString("en-US", { weekday: "short" });
            const moved = g.moves.reduce((a, m) => a + m.cents, 0);
            return (
              <div className="fin-tx-band" data-day={g.day} key={g.day}>
                <div className="fin-tx-rail" data-sign={signOf(g.net)}>
                  <b className="fin-tx-day"><small>{wd}</small>{fmtShortDate(g.day)}</b>
                  <span className="fin-tx-net" data-sign={signOf(g.net)} title="the day's net, transfers and card payments left out">{moneyC(g.net / 100)}</span>
                  {g.day in worth ? <span className="fin-tx-worth" title="net worth at the end of the day: every open account, cards as debt">
                    <small>Net worth</small><b data-sign={signOf(worth[g.day])}>{moneyC(worth[g.day] / 100)}</b></span> : null}
                  {g.todo ? <span className="fin-tx-todo"><b>{g.todo}</b> to review</span> : null}
                </div>
                <div className="fin-tx-rows">
                  <table className="hub-table book-txn-table"><Cols />
                    <thead className="book-txn-sr"><tr>{HEADS.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
                    <tbody>{g.rows.map(t => (
                      <React.Fragment key={`${t.uid}:${gen}`}>
                        <TxnRow t={t} cats={cats || []} say={say} reload={loadTxns} toggleSplit={toggleSplit} editing={!!editors[t.uid]} />
                        {editors[t.uid]
                          ? <SplitEditor t={t} cats={cats || []} say={say} close={() => toggleSplit(t.uid)} saved={loadTxns} />
                          : t.splits.map((_, i) => <LegRow t={t} i={i} cats={cats || []} say={say} reload={loadTxns} key={i} />)}
                      </React.Fragment>))}
                      {g.moves.length ? <React.Fragment>
                        <tr className="fin-mv-head"><td colSpan="2">Between your accounts</td>
                          <td>{g.moves.length === 1 ? "1 move" : `${g.moves.length} moves`}</td>
                          <td className="book-amt">{moneyC(moved / 100)}</td><td /></tr>
                        {g.moves.map(m => <MoveLine m={m} say={say} reload={loadTxns} key={`${m.uid}:${gen}`} />)}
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
