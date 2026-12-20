/* cal-repeat.jsx: the layer store shared with cal-editor.jsx, Google's three-way repeat dialog,
   and the repeat presets. Shares names through window.CalUI only. */
window.CalUI = window.CalUI || {};

(() => {
const { useState, useEffect, useRef } = React;
const U = window.CalUI;

/* one store: main = card | quick | editor, scope = the repeat dialog; cal-editor.jsx draws both */
const subs = new Set();
const st = { main: null, scope: null };
U.layers = { st, sub(f) { subs.add(f); return () => subs.delete(f); },
  set(k, v) { st[k] = v; subs.forEach((f) => { f(); }); } };

/* a close that mirrors its open (hubCloseMirror), then the layer is dropped */
U.dismiss = (key) => {
  const el = document.querySelector(`[data-layer="${key}"]`);
  const done = window.hubCloseMirror ? window.hubCloseMirror(el) : Promise.resolve(true);
  return done.then((ok) => { if (ok) U.layers.set(key, null); });
};

/* U.askScope("edit" | "delete") -> "this" | "following" | "all" | null (cancel) */
U.askScope = (kind) => new Promise((res) => {
  if (st.scope) st.scope.res(null);
  U.layers.set("scope", { kind, res, k: Date.now() });
});

const SCOPES = [["this", "This event"], ["following", "This and following events"], ["all", "All events"]];
function ScopeDialog({ kind, res }) {
  const [v, setV] = useState("this");
  const ok = useRef();
  useEffect(() => { if (ok.current) ok.current.focus(); }, []);
  const del = kind === "delete", name = del ? "Delete recurring event" : "Edit recurring event";
  const done = (x) => { res(x); U.dismiss("scope"); };
  return (
    <div className="hub-modal-scrim" data-layer="scope" onPointerDown={(e) => { if (e.target === e.currentTarget) done(null); }}
      onKeyDown={(e) => { if (e.key === "Escape") done(null); e.stopPropagation(); }}>
      <div className="hub-modal cal-scope cal-anim" role="dialog" aria-modal="true" aria-label={name}>
        <h2 className="hub-modal-title">{name}</h2>
        <div className="cal-radios" role="radiogroup" aria-label="Apply to">
          {SCOPES.map(([k, t]) => (
            <label key={k} className="cal-radio">
              <input type="radio" name="cal-scope" value={k} checked={v === k} onChange={() => setV(k)} />
              <span>{t}</span>
            </label>
          ))}
        </div>
        <div className="hub-modal-actions">
          <button type="button" className="hub-btn cal-cancel" onClick={() => done(null)}>Cancel</button>
          <button type="button" className="hub-btn hub-btn--accent cal-ok" ref={ok} onClick={() => done(v)}>OK</button>
        </div>
      </div>
    </div>
  );
}

/* ── repeat presets for a start date; "custom" (kept) is never built, only recognised ── */
const WD = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const WN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const NTH = ["first", "second", "third", "fourth"];
function options(date) {
  const d = new Date(`${date}T12:00:00Z`), wd = d.getUTCDay(), dom = d.getUTCDate(), n = Math.ceil(dom / 7);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric" }).format(d);
  return [
    ["none", "Does not repeat", null],
    ["daily", "Every day", "FREQ=DAILY"],
    ["weekly", `Every week on ${WN[wd]}`, `FREQ=WEEKLY;BYDAY=${WD[wd]}`],
    ["monthday", `Every month on day ${dom}`, `FREQ=MONTHLY;BYMONTHDAY=${dom}`],
    // R14: a 5th weekday is offered as "last", as Google does; a "fifth" rule would skip months
    n === 5 ? ["monthlast", `Every month on the last ${WN[wd]}`, `FREQ=MONTHLY;BYDAY=-1${WD[wd]}`]
      : ["monthnth", `Every month on the ${NTH[n - 1]} ${WN[wd]}`, `FREQ=MONTHLY;BYDAY=${n}${WD[wd]}`],
    ["yearly", `Every year on ${day}`, "FREQ=YEARLY"],
    ["weekdays", "Every weekday (Monday to Friday)", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"]
  ];
}
function keyOf(rec, date) {
  const rules = (rec || []).filter((x) => /^RRULE:/i.test(x));
  if (!(rec || []).length) return "none";
  if (rules.length !== 1) return "custom";
  const hit = options(date).find((o) => o[2] && `RRULE:${o[2]}` === rules[0].toUpperCase());
  return hit ? hit[0] : "custom";
}
// the recurrence array to send for a preset key, keeping any EXDATE lines
function build(key, date, old) {
  const o = options(date).find((x) => x[0] === key);
  const keep = (old || []).filter((x) => !/^RRULE:/i.test(x));
  return o?.[2] ? keep.concat([`RRULE:${o[2]}`]) : [];
}

Object.assign(U, { ScopeDialog, rep: { options, keyOf, build } });
})();
