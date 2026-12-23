/* out-of-sync.jsx: the notice for things Google Calendar does not show yet ("A line that opens in place",
   his pick, Workbench set out-of-sync-notice, 2026-12-22). A thin amber line under the page's top bar that
   opens into one row per problem, each with its fix at the end. It draws nothing when all is in sync, and
   nothing when the list cannot be read (a guest on the trips mirror has no such route).

   <OutOfSync show={(item) => bool} more={(item) => button | null} card />, or OutOfSync.mount(el, props) on a
   page that writes its own DOM. extra={[{ key, to, name, sub, state, why, detail, el, wide }]} adds rows the page
   reads itself (Finances: the bank sync), each bringing its own fix as el. A page whose rows sit further in sets --oos-pad on it (phone). Items come from GET /notify/api/out-of-sync (notify/out_of_sync.py).
   Trying again is a run with its own answer in the row, not a save, so it does not go through hubSave. */
(() => {
const { useState, useEffect, useRef } = React;

const OOS_CSS = `.hub-oos { background: color-mix(in oklab, var(--warn) 12%, transparent); border-bottom: 1px solid var(--line); flex: none; }
.hub-oos-line { display: flex; align-items: center; gap: var(--s-2-5); width: 100%; height: 44px; padding: 0 var(--s-4); border: 0; background: none; color: var(--fg); font: inherit; font-size: var(--fs-subhead); text-align: left; cursor: pointer; }
.hub-oos-line b { flex: 1; min-width: 0; font-weight: 600; }
.hub-oos-line i { font-style: normal; }
.hub-oos-line > span { color: var(--fg-mute); font-size: var(--fs-footnote); }
.hub-oos-bang { width: 20px; height: 20px; flex: none; }
.hub-oos-bang circle { fill: var(--warn); }
.hub-oos-bang path { stroke: #1c1c1e; stroke-width: 2.2; stroke-linecap: round; fill: none; }
.hub-oos-i { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; transition: rotate 240ms ease-out; }
.hub-oos.is-open .hub-oos-line .hub-oos-i { rotate: 180deg; }
.hub-oos-fold { display: grid; grid-template-rows: 0fr; visibility: hidden; transition: grid-template-rows 280ms cubic-bezier(.2, .9, .25, 1), visibility 0s 280ms; }
.hub-oos.is-open > .hub-oos-fold { grid-template-rows: 1fr; visibility: visible; transition-delay: 0s; }
.hub-oos-in { overflow: hidden; min-height: 0; }
.hub-oos-row { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr) 232px; gap: var(--s-4); align-items: baseline; margin: 0 var(--s-4) 0 46px; padding: var(--s-3) 0; border-top: 1px solid var(--line-soft, var(--line)); }
.hub-oos--more .hub-oos-row { grid-template-columns: minmax(0, 2fr) minmax(0, 3fr) 352px; }
.hub-oos-tx { display: grid; gap: var(--s-0-5); min-width: 0; align-content: start; font-size: var(--fs-subhead); color: var(--fg); }
.hub-oos-tx b { font-weight: 600; overflow-wrap: anywhere; }
.hub-oos-tx span { font-size: var(--fs-footnote); color: var(--fg-mute); }
.hub-oos-btns, .hub-oos-foot { display: flex; justify-content: flex-end; gap: var(--s-2); }
.hub-oos-foot { margin: 0 var(--s-4) 0 46px; padding: var(--s-3) 0; border-top: 1px solid var(--line-soft, var(--line)); }
.hub-oos-btns { margin-block: calc(-1 * var(--s-1)); }   /* the button sits on the row's first line without making the row taller */
.hub-oos .hub-btn { display: inline-flex; align-items: center; justify-content: center; height: 32px; min-width: 112px; padding: 0 var(--s-3); border-radius: 999px; font-size: var(--fs-footnote); font-weight: 600; gap: var(--s-1-5); text-transform: none; text-decoration: none; white-space: nowrap; }
.hub-oos .hub-oos-ok { color: var(--good-ink, var(--good)); }
.hub-oos-spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid currentColor; border-right-color: transparent; animation: hub-oos-turn .8s linear infinite; }
@keyframes hub-oos-turn { to { rotate: 1turn; } }
.hub-oos button:focus-visible, .hub-oos a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
/* on a page with no pane of its own to sit in, the notice is a card like the ones around it */
.hub-oos--card { margin: var(--s-3) var(--s-4) 0; border: 1px solid var(--line); border-radius: var(--r-4, 20px); overflow: hidden; }
@media (max-width: 900px) {
  .hub-oos-line { height: 48px; padding: 0 var(--oos-pad, var(--s-3)); }
  .hub-oos-line i { display: none; }
  .hub-oos-row, .hub-oos--more .hub-oos-row { grid-template-columns: minmax(0, 1fr); gap: var(--s-2-5); margin: 0 var(--oos-pad, var(--s-3)); }
  .hub-oos-foot { margin: 0 var(--oos-pad, var(--s-3)); }
  .hub-oos-btns { margin-block: 0; }
  .hub-oos .hub-btn { height: 44px; min-width: 0; flex: 1; }
}
@media (prefers-reduced-motion: reduce) { .hub-oos * { transition: none !important; animation-duration: 3s; } }`;
if (!document.getElementById("oos-css")) {
  const st = document.createElement("style"); st.id = "oos-css"; st.textContent = OOS_CSS; document.head.appendChild(st);
}

const API = "/notify/api/out-of-sync", SIGNED = "hub.oos.signed-in", LOCAL = ["localhost", "127.0.0.1"];
const WORD = { "retry": "Send again", "put-back": "Put it back", "sign-in": "Sign in", "dates": "Set dates" };
const canSignIn = () => LOCAL.includes(location.hostname);   // Google only sends a sign-in back to localhost

const day = (iso, opt) => new Date(`${iso}T12:00`).toLocaleDateString("en-US", opt);
function dates({ when, until }) {
  if (!when) return "";
  const md = { month: "short", day: "numeric" }, y = when.slice(0, 4) === String(new Date().getFullYear()) ? "" : `, ${when.slice(0, 4)}`;
  if (!until || until === when) return day(when, { weekday: "short", ...md }).replace(",", "") + y;
  return `${day(when, md)} - ${day(until, when.slice(0, 7) === until.slice(0, 7) ? { day: "numeric" } : md)}${y}`;
}

function useItems() {
  const [items, setItems] = useState([]);
  const load = () => fetch(API).then((r) => (r.ok ? r.json() : null)).then((d) => { if (d) setItems(d.items); }, () => {});
  useEffect(() => {
    load();
    const seen = () => { if (!document.hidden) load(); };
    const iv = setInterval(seen, 60000);
    document.addEventListener("visibilitychange", seen);
    let busy = false;   // a save that just landed may have left the calendar behind
    const stop = window.hubSave?.watch((q) => { const now = q.count > 0; if (busy && !now) load(); busy = now; });
    return () => { clearInterval(iv); document.removeEventListener("visibilitychange", seen); stop?.(); };
  }, []);
  return [items, setItems];
}

const Ico = ({ d }) => <svg className="hub-oos-i" viewBox="0 0 16 16" aria-hidden="true"><path d={d} /></svg>;
const Bang = () => <svg className="hub-oos-bang" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="10" /><path d="M10 5.2v5.4M10 14.2v.2" /></svg>;

function Fix({ item, st, onFix, onOff, more }) {
  const busy = st === "busy", ok = st === "ok", idle = !busy && !ok;
  let main = null;
  if (item.fix === "dates") main = item.trip_id && location.pathname !== `/trips/${item.trip_id}` ? <a className="hub-btn" href={`/trips/${item.trip_id}`}>{WORD.dates}</a> : null;
  else if (item.fix !== "sign-in" || canSignIn() || !idle)
    main = (
      <button type="button" className={`hub-btn${ok ? " hub-oos-ok" : ""}`} aria-busy={busy} onClick={() => idle && onFix(item)}>
        {busy ? <i className="hub-oos-spin" /> : ok ? <Ico d="M3.4 8.6l3 3 6.2-6.8" /> : null}{busy ? "Sending" : ok ? "Done" : WORD[item.fix]}
      </button>
    );
  return (
    <div className="hub-oos-btns">
      {idle && more?.(item)}
      {idle && item.code === "gone" && (item.kind === "trip" || item.kind === "activity") &&
        <button type="button" className="hub-btn" onClick={() => onOff(item)}>Leave it off</button>}
      {main}
    </div>
  );
}

function OutOfSync({ show = () => true, more, card, extra = [] }) {
  const [all, setAll] = useItems();
  const [open, setOpen] = useState(false);
  const [st, setSt] = useState({});       // key -> "busy" | "ok" | { again: what the last try said }
  const mark = (key, v) => setSt((s) => ({ ...s, [key]: v }));
  const looked = useRef(false);
  const items = [...extra, ...all.filter(show)];
  const again = items.filter((i) => i.fix === "retry" || (i.fix === "sign-in" && canSignIn()));
  const sign = again.some((i) => i.fix === "sign-in");

  // One thing at a time: each answer is the whole list, so two in flight could bring an old one back.
  async function send(list, path = "/retry") {
    list = list.filter((i) => st[i.key] !== "busy" && st[i.key] !== "ok");
    list.forEach((i) => mark(i.key, "busy"));
    for (const i of list) {
      let r = null, d = null;
      try {
        r = await fetch(API + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: i.key }) });
        d = await r.json();
      } catch { /* no answer: said in the row */ }
      if (r?.ok || r?.status === 404) {   // 404: something else fixed it since
        mark(i.key, "ok");
        await new Promise((f) => setTimeout(f, 900));
        setAll((a) => d?.items || a.filter((x) => x.key !== i.key));
        mark(i.key, undefined);
      } else {
        if (d?.items) setAll(d.items);
        const now = d?.items?.find((x) => x.key === i.key);
        mark(i.key, { again: now ? `Tried just now. ${now.why}` : r?.status === 409 ? d?.error : "The Hub did not answer." });
      }
    }
  }
  const signIn = () => {
    try { sessionStorage.setItem(SIGNED, "1"); } catch { /* he presses Send again himself */ }
    window.top.location.href = `/api/calendar/auth?back=${encodeURIComponent(location.pathname)}`;   // Google refuses to open in a frame
  };

  // Back from signing in: everything that waited goes out, whichever row he pressed.
  useEffect(() => {
    if (looked.current || !again.length) return;
    looked.current = true;
    let back = null;
    try { back = sessionStorage.getItem(SIGNED); sessionStorage.removeItem(SIGNED); } catch { /* none kept */ }
    if (back) { setOpen(true); send(again); }
  }, [again.length]);

  if (!items.length) return null;
  const n = items.length;
  const to = [...new Set(items.map((i) => i.to || "Google Calendar"))];
  const whom = to.length === 1 ? ` with ${to[0]}` : "";   // two at once: the rows say which
  const why = (i) => st[i.key]?.again || (i.fix === "sign-in" && !canSignIn() ? `${i.why} Sign in at localhost:5002 on the computer that runs it.` : i.why);
  return (
    <section className={`hub-oos${open ? " is-open" : ""}${items.some((i) => i.wide || more?.(i)) ? " hub-oos--more" : ""}${card ? " hub-oos--card" : ""}`} aria-label={`Out of sync${whom}`}>
      <button type="button" className="hub-oos-line" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Bang /><b>{n} {n === 1 ? "thing" : "things"}<i> {n === 1 ? "is" : "are"}</i> out of sync<i>{whom}</i></b>
        <span>{open ? "Hide" : "Show"}</span><Ico d="M4 6.2l4 4 4-4" />
      </button>
      <div className="hub-oos-fold"><div className="hub-oos-in">
        {items.map((i) => (
          <div key={i.key} className="hub-oos-row">
            <div className="hub-oos-tx"><b>{i.name}</b>{(i.sub || dates(i)) && <span>{i.sub || dates(i)}</span>}</div>
            <div className="hub-oos-tx">{i.state}<span title={i.detail || undefined}>{why(i)}</span></div>
            {i.el ? <div className="hub-oos-btns">{i.el}</div> : <Fix item={i} st={st[i.key]} onFix={(x) => (x.fix === "sign-in" ? signIn() : send([x]))} onOff={(x) => send([x], "/leave-off")} more={more} />}
          </div>
        ))}
        {again.length > 1 && (
          <div className="hub-oos-foot">
            <button type="button" className="hub-btn hub-btn--accent" onClick={() => (sign ? signIn() : send(again))}>
              {sign ? "Sign in and send all" : `Send ${again.length} again`}
            </button>
          </div>
        )}
      </div></div>
    </section>
  );
}
OutOfSync.mount = (el, props) => { const r = ReactDOM.createRoot(el); r.render(<OutOfSync {...props} />); return r; };
window.OutOfSync = OutOfSync;
})();
