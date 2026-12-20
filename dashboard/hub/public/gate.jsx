/* The mirror keypad body (2026-10-13): React port of the two inline scripts in
   trips/frontend/gate.html (keypad, signup form). Same ids, classes and copy as the
   plain page. POSTs keep their exact JSON bodies and Content-Type. The state lives
   in one ref object, as the plain script's closure variables did, so the document
   keydown handler and the buttons always see the same digits. */
(() => {
const { useState, useEffect, useRef } = React;

/* id, what to say when it is empty. Order is the tab order, so the first
   complaint is about the topmost blank field. */
const FIELDS = [
  ["firstField", "your first name first"],
  ["lastField", "your last name too"],
  ["phoneField", "a phone number, so Sam knows it's you"],
  ["emailField", "an email as well"]
];
/* Visually hidden but not display:none or hidden, which password managers skip. */
const CLIP = { position: "absolute", width: "1px", height: "1px", margin: "-1px", padding: 0, border: 0,
  overflow: "hidden", clip: "rect(0 0 0 0)", clipPath: "inset(50%)", whiteSpace: "nowrap", opacity: 0 };
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

/* Ticket decoration: the barcode is a fixed seeded pattern, the clock fills Doors and Date.
   Nothing here names a trip. */
const BARCODE = (() => {
  let seed = 1209, y = 0, out = [];
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  while (y < 300) {
    const h = 1 + Math.floor(rnd() * 3);
    if (rnd() > .42) out.push([y, h]);
    y += h + 1 + Math.floor(rnd() * 2);
  }
  return out;
})();
const NOW = new Date();
const DOORS = NOW.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const DATE = NOW.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const NO = `No. 001 \u00b7 ${String(NOW.getMonth() + 1).padStart(2, "0")}${String(NOW.getDate()).padStart(2, "0")}`;

function Gate() {
  const [, bump] = useState(0);
  const redraw = () => bump((n) => n + 1);
  const st = useRef({ digits: [], signup: false, busy: false, msg: "", ok: false, bad: false, torn: false, autoUsed: false, autoStop: false }).current;
  const refs = useRef({}).current;
  const host = useRef(null);

  const say = (text, ok) => { st.msg = text || ""; st.ok = !!ok; redraw(); };

  /* The digits array is the one source; the hidden input mirrors it. */
  const sync = () => { if (refs.code) refs.code.value = st.digits.join(""); };

  const reject = (text) => {
    st.msg = text; st.ok = false; st.digits = []; st.bad = true; sync(); redraw();
    setTimeout(() => { st.bad = false; redraw(); }, 400);
  };

  /* Each caller names its own literal URL so the public-area lint can see it. */
  const json = (body) => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  const post = (send, onOk) => {
    if (st.busy) return;
    st.busy = true;
    send().then((r) => r.json().then((j) => ({ ok: r.ok, j: j }))).then((res) => {
      st.busy = false;
      if (res.ok) { onOk(res.j); } else { if (!st.signup) st.autoStop = true; reject(res.j.error || "something went wrong"); }
    }).catch(() => {
      st.busy = false;
      reject("couldn't reach the server");
    });
  };

  const submitCode = () => {
    /* The server picks the door: straight to the board unless this person owes
       answers, in which case the preferences wall comes first. */
    post(() => fetch("/gate", json({ code: st.digits.join("") })), (j) => {
      /* Good code: the stub tears off clockwise, the pass is left punched. */
      st.torn = true; st.msg = "Code accepted"; st.ok = true; redraw();
      /* Offer to save the code (Chrome), but never let the store hold the login:
         race it against 1.5 s, and never leave sooner than the tear takes. */
      let saved = Promise.resolve();
      try {
        if (navigator.credentials?.store && window.PasswordCredential) {
          saved = Promise.resolve(navigator.credentials.store(new PasswordCredential(refs.form))).catch(() => {});
        }
      } catch { /* no store, no problem */ }
      const cap = new Promise((r) => setTimeout(r, 1500));
      const tear = new Promise((r) => setTimeout(r, 900));
      Promise.all([Promise.race([saved, cap]), tear]).then(() => { location.href = (j?.next) || "/trips/"; });
    });
  };

  const onSubmit = (e) => {
    e.preventDefault();
    if (st.signup || st.torn || !/^[0-9]{4}$/.test(st.digits.join(""))) return;
    submitCode();
  };

  /* Autofill, paste or a hardware keyboard: digits only, leading zeros kept. One
     auto-submit per load, and none after a rejection (a stale saved code costs one strike). */
  const onCodeInput = (e) => {
    if (st.torn) return;
    st.digits = e.target.value.replace(/[^0-9]/g, "").slice(0, 4).split("");
    sync(); st.msg = ""; st.ok = false; redraw();
    if (!st.signup && !st.autoUsed && !st.autoStop && !st.busy && /^[0-9]{4}$/.test(st.digits.join(""))) {
      st.autoUsed = true;
      refs.form.requestSubmit();
    }
  };

  const setMode = (on) => {
    st.signup = on; st.digits = []; st.msg = ""; st.ok = false; sync();
    if (!on) { redraw(); return; }
    /* Unhide the fields now and focus inside the tap: iOS opens the keyboard only
       for a focus() made in the user's own gesture, never from a timer. */
    ReactDOM.flushSync(redraw);
    if (refs.firstField) refs.firstField.focus();
  };

  const submitSignup = () => {
    const vals = {};
    for (let i = 0; i < FIELDS.length; i++) {
      const el = refs[FIELDS[i][0]], v = el.value.trim();
      if (!v) { say(FIELDS[i][1]); el.focus(); return; }
      vals[FIELDS[i][0].replace("Field", "")] = v;
    }
    post(() => fetch("/gate/request", json({
      first_name: vals.first, last_name: vals.last,
      phone: vals.phone, email: vals.email, code: st.digits.join("")
    })), () => {
      FIELDS.forEach((f) => { refs[f[0]].value = ""; });
      setMode(false);
      say("sent \u2014 you're in once Sam approves it", true);
    });
  };

  const push = (d) => {
    if (st.torn || st.busy) return;
    /* Four digits left over (an autofill that was not sent): the next key starts fresh. */
    if (st.digits.length >= 4) st.digits = [];
    st.digits.push(d); st.msg = ""; st.ok = false; sync(); redraw();
    if (st.digits.length === 4 && !st.signup && !st.busy) refs.form.requestSubmit();
  };

  const back = () => { st.digits.pop(); sync(); say(""); };

  /* A keyboard works too. Typing in a field ignores digits; Enter still submits. */
  useEffect(() => {
    host.current.setAttribute("data-react-mounted", "gate");
    const onKey = (e) => {
      const typing = document.activeElement && document.activeElement.tagName === "INPUT";
      if (typing && e.key !== "Enter") return;
      if (/^[0-9]$/.test(e.key)) { push(e.key); }
      else if (e.key === "Backspace") { back(); }
      else if (e.key === "Enter" && st.signup && st.digits.length === 4) { submitSignup(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const on = st.signup;
  const slot = (i) => (
    <div key={i} className={`slot${st.digits[i] !== undefined ? " filled" : ""}`}>
      {st.digits[i] === undefined ? "" : "•"}
    </div>
  );
  return (
    <div ref={host} style={{ display: "contents" }}>
      <Boundary fallback={null}><Topbar crumb="Rivera Trips" /></Boundary>
      <div className="tk-shadow">
      <div className={`gate tk${st.torn ? " ox-tearing" : ""}`}>
        <div className={`tk-pass ${st.torn ? "tk-torn" : "tk-holes"}`}>
          <div className="tk-main">
            <span className="tk-tag">Admit one</span>
            <h2 className="tk-name">Rivera <br />Trips</h2>
            <p className="tk-sub">The trip board {"\u00b7"} guest entry</p>
            <div className="tk-boxes">
              {[["Sec", "GA"], ["Row", "1"], ["Seat", "Any"]].map(([l, v]) => (
                <div className="tk-box" key={l}><span className="tk-l">{l}</span><span className="tk-v">{v}</span></div>
              ))}
            </div>
            <div className="tk-facts">
              <div className="tk-f"><span className="tk-l">Doors</span><b>{DOORS}</b></div>
              <div className="tk-f"><span className="tk-l">Date</span><b>{DATE}</b></div>
            </div>
          </div>
          <div className="tk-bar">
            <svg className="tk-code" viewBox="0 0 40 300" preserveAspectRatio="none" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
              {BARCODE.map(([y, h]) => <rect key={y} x="0" y={y} width="40" height={h} />)}
            </svg>
            <span className="tk-no">{NO}</span>
          </div>
          {st.torn && <span className="tk-punch" aria-hidden="true"></span>}
        </div>
        <div className={`ox-stubpc ${st.torn ? "ox-ripped" : "ox-holes"}`}>
        <div className="ox-stubhd"><span className="tk-l">Admit one {"\u00b7"} stub</span><span className="tk-l">No. 001</span></div>
        <h1 className="gate-title" id="title" hidden={!on}>create a code</h1>
        <p className="gate-sub" id="sub">{on ? "pick any four digits you'll remember" : "enter your code"}</p>

        <div className="gate-fields" id="fields" hidden={!on}>
          <div className="gate-pair">
            <input className="gate-name" id="firstField" type="text" maxLength="40"
                   autoComplete="given-name" placeholder="first name" ref={(e) => { refs.firstField = e; }} />
            <input className="gate-name" id="lastField" type="text" maxLength="40"
                   autoComplete="family-name" placeholder="last name" ref={(e) => { refs.lastField = e; }} />
          </div>
          <input className="gate-name" id="phoneField" type="tel" maxLength="30"
                 autoComplete="tel" placeholder="phone number" ref={(e) => { refs.phoneField = e; }} />
          <input className="gate-name" id="emailField" type="email" maxLength="120"
                 autoComplete="email" placeholder="email" ref={(e) => { refs.emailField = e; }} />
        </div>

        <form ref={(e) => { refs.form = e; }} onSubmit={onSubmit} action="/gate" method="post" noValidate>
          <input type="text" name="username" autoComplete="username" defaultValue="Rivera Trips guest"
                 readOnly tabIndex={-1} aria-hidden="true" style={CLIP} />
          <input type="password" name="password" id="codeField" inputMode="numeric" maxLength="4" aria-label="code"
                 autoComplete={on ? "new-password" : "current-password"} onInput={onCodeInput}
                 ref={(e) => { refs.code = e; }} style={CLIP} />
        </form>

        <div className={`slots${st.bad ? " bad" : ""}`} id="slots">
          {[0, 1, 2, 3].map(slot)}
        </div>

        <div className="keys">
          {KEYS.map((d) => <button type="button" key={d} data-d={d} onClick={() => push(d)}>{d}</button>)}
          <button type="button" className="key-wide" id="back" aria-label="delete" onClick={back}>
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M9 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9l-6-6z M12.5 9.5l5 5 M17.5 9.5l-5 5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" /></svg>
          </button>
          <button type="button" data-d="0" onClick={() => push("0")}>0</button>
          <button type="button" className="key-wide" id="go" hidden={!(on && st.digits.length === 4)} onClick={submitSignup}>{"✓"}</button>
        </div>

        <p className={`gate-msg${st.ok ? " ox-ok" : ""}`} id="msg" aria-live="polite">{st.msg}</p>

        <div className={`gate-alt${on ? " quiet" : ""}`} id="alt">
          <p className="hint">Don't have a code yet?</p>
          <button type="button" id="toggle" onClick={() => setMode(!st.signup)}>{on ? "back" : "Create your own code"}</button>
        </div>
        </div>
      </div>
      </div>
    </div>
  );
}

class Boundary extends React.Component {
  constructor(p) { super(p); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e) { console.error("gate body failed", e); }
  render() {
    if (!this.state.failed) return this.props.children;
    return "fallback" in this.props ? this.props.fallback : <p className="gate-msg">page failed to load</p>;
  }
}

const root = document.getElementById("gate-root");
if (root) ReactDOM.createRoot(root).render(<Boundary><Gate /></Boundary>);
})();
