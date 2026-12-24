/* console: tabbed 3-pane page. Rail = one row per live Claude tab; middle = the open tab's conversation
   (your messages, Claude's replies as Markdown, steps folded into runs, report cards) and the message box;
   right = the checklist the tab is working through.

   Everything arrives on one stream and every request goes out through console-stream.jsx: the tab list, the open tab's
   cards, the text being written, the outcome of each message.
   Nothing here sets HTML: every reply is drawn as React elements (a small Markdown renderer below).
   Promise chains, not async/await, and no object spread: babel's helpers would be top-level globals. */
window.ConsoleUI = window.ConsoleUI || {};
(() => {
  const { useState, useEffect, useLayoutEffect, useRef, useMemo, Component } = React;
  const { call, useStream, useBox, setBox, box, type, send, turn, confirm, upload, settle, takeBoxed, boxTag, sentHere, newId, openTab, came, useMakings, keyOf, paneOf, olderOf, useOlder, loadOlder, dropOlder, setSpot, useSpot, holdWith } = window.ConsoleUI.stream;
  const $ = (id) => document.getElementById(id);

  const PHONE = "(max-width: 900px)", SHORT = "(min-width: 901px) and (max-height: 850px)";  // SHORT: his MacBook, wide enough and not tall (console.css "a short window")
  // a tab's status is a pip with its word, never a chip (his 2026-12-21 note)
  const kind = (status) => "is-" + status.split(" ")[0];
  // a working tab says which kind of work: thinking, writing or running
  const Status = (p) => <span className={"cn-st " + kind(p.status)}><span className="cn-pip" /><span className="cn-st-w">{p.status === "working" && p.word || p.status}</span></span>;
  // a clock redraws itself and nothing around it
  const useTick = (ms) => { const [, draw] = useState(0); useEffect(() => { const h = setInterval(() => draw((n) => n + 1), ms); return () => clearInterval(h); }, [ms]); };
  const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), two = (n) => String(n).padStart(2, "0");
    return h > 9 ? h + "h" : h ? h + "h " + two(Math.floor(s / 60) % 60) + "m" : Math.floor(s / 60) + ":" + two(s % 60); };
  const Clock = (p) => { useTick(1000); return <span className="cn-time">{clock(Date.now() - p.since)}</span>; };
  // how long, on the two states that are going on; a finished or idle tab shows none (his pick on console-tab-list)
  const Since = (p) => p.tab.since && (p.tab.status === "working" || p.tab.status === "waiting on you") ? <Clock since={p.tab.since} /> : null;
  const count = (n, one) => n + " " + one + (n === 1 ? "" : "s");
  // what a waiting tab wants from him; none of them there means a prompt only its terminal shows
  const wants = (t) => {
    const perm = (t.perm || []).filter((r) => r.state === "open").length;
    return [perm ? count(perm, "permission request") : "", t.ask ? count(t.ask, "question") : "", t.workbench ? t.workbench + " on Workbench" : "", t.unsent ? "a message not sent" : ""].filter(Boolean).join(", ") || "a prompt in the terminal";
  };

  // ── usage: the two limits every tab shares (his pick "Two dials in the corner", Workbench console-status-line,
  //    2026-12-22) and one tab's context and folder. Fed by props; the numbers are the terminal status line's own. ──

  // green to amber at mid, amber to red at 100: the terminal line's ramp in the Hub's colours
  const level = (v, mid) => v <= mid ? "color-mix(in oklab, var(--warn) " + Math.round(v / mid * 100) + "%, var(--good))"
    : "color-mix(in oklab, var(--alert) " + Math.round((v - mid) / (100 - mid) * 100) + "%, var(--warn))";
  const until = (at) => {
    const m = Math.max(1, Math.round((at - Date.now() / 1000) / 60)), d = Math.floor(m / 1440), h = Math.floor(m / 60) % 24;
    return d ? d + "d " + h + "h" : h ? h + "h " + String(m % 60).padStart(2, "0") + "m" : m + "m";
  };
  const tokens = (n) => n >= 950000 ? (n / 1e6).toFixed(1).replace(".0", "") + "M" : Math.round(n / 1000) + "k";

  function Dials(p) {
    useTick(5000);  // the reset times count down
    const l = p.limits || {};
    return [["5 hour limit", l.five_pct, l.five_resets_at], ["Weekly limit", l.week_pct, l.week_resets_at]].map(([name, pct, at]) => {
      const known = pct != null, say = known ? "resets in " + until(at) : "no reading yet", tip = name + ": " + (known ? pct + "%, " : "") + say;
      return <div key={name} className="cn-limit" style={known ? {"--lvl": level(pct, 40)} : undefined}>
        <span className="cn-ring" role="img" aria-label={tip} title={tip}>
          <svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="20" />{pct ? <circle className="is-lit" cx="24" cy="24" r="20" pathLength="100" strokeDasharray={pct + " 100"} /> : null}</svg>
          <b>{known ? pct : "–"}{known ? <small>%</small> : null}</b>
        </span>
        <span className="cn-limit-t"><b>{name}</b><span>{say}</span></span>
      </div>;
    });
  }

  // the open tab's own number, at the foot of its message box; nothing until its status line has a reading
  function Context(p) {
    const t = p.tab;
    if (t.ctx_pct == null) return null;
    const say = tokens(t.ctx_tokens) + " of " + tokens(t.ctx_window);
    return <span className="cn-ctx" title={"Context: " + t.ctx_pct + "%, " + say} style={{"--v": t.ctx_pct + "%", "--lvl": level(t.ctx_pct, 50)}}>
      <span className="cn-ctx-h"><span>Context</span><span className="cn-ctx-n">{say}</span><b>{t.ctx_pct}%</b></span>
      <span className="cn-ctx-bar"><i /></span>
    </span>;
  }

  // /app/files/x reads C:\Demo\x in the tooltip
  const Folder = (p) => <span className="cn-folder" title={p.cwd.replace(/^\/mnt\/([a-z])(?=\/|$)/, (_m, d) => d.toUpperCase() + ":").replace(/^[A-Z]:.*/, (s) => s.replace(/\//g, "\\"))}>
    <Icon d="folder" /><span>{p.cwd.replace(/\/+$/, "").split("/").pop() || "/"}</span></span>;

  // ── small helpers ──────────────────────────────────────────────────────────

  const fmtTime = (iso) => {
    const d = new Date(iso);
    if (!iso || isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], {hour: "numeric", minute: "2-digit"}).replace(/\s+/g, "").toLowerCase();
  };
  // the herdr label starts with a status emoji the page already shows as a pip
  const cleanLabel = (s) => String(s || "").replace(/^[^A-Za-z0-9]+/, "").trim();
  const planText = (s) => String(s || "").replace(/\s*~\d+k\s*$/, "");
  // the open tab sits after the #, so a pin saved from this page (path and query) opens the page, not a tab long closed;
  // an old ?pane= link still opens its tab once
  // a closed conversation stands there as #past=<its session id>
  const readPast = () => new URLSearchParams(location.hash.slice(1)).get("past") || null;
  const readPane = () => readPast() ? null : new URLSearchParams(location.hash.slice(1)).get("pane") || new URLSearchParams(location.search).get("pane") || null;
  const writePlace = (pane, past) => {
    const p = new URLSearchParams(location.search);
    p.delete("pane");
    const q = p.toString();
    history.replaceState(null, "", location.pathname + (q ? "?" + q : "") + (pane ? "#pane=" + encodeURIComponent(pane) : past ? "#past=" + encodeURIComponent(past) : ""));
  };

  // ── links: only relative paths and http(s); the Hub's own address becomes a bare path ──

  const HUB_HOST = /^(localhost|127\.0\.0\.1):5002$/i;
  function linkInfo(raw) {
    const u = String(raw == null ? "" : raw).trim();
    if (!u || /[\u0000-\u0020\u007f-\u009f\\]/.test(u)) return null;
    const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(u);
    if (scheme) {
      const s = scheme[1].toLowerCase();
      if (s !== "http" && s !== "https") return null;
      let p;
      try { p = new URL(u); } catch (_e) { return null; }
      if (HUB_HOST.test(p.host) || p.host === location.host) return {href: p.pathname.replace(/^\/+/, "/") + p.search + p.hash, same: true};  // "//x" would be another host
      return {href: u, same: false};
    }
    if (u.indexOf("//") === 0) return {href: u, same: false};
    return {href: u, same: true};
  }
  function link(url, kids, raw, key) {
    const li = linkInfo(url);
    if (!li) return raw;  // javascript:, data:, anything else: shown as the text it was
    const label = kids || (li.same ? li.href : url);
    return li.same
      ? <a key={key} className="cn-link" href={li.href}>{label}</a>
      : <a key={key} className="cn-link" href={li.href} target="_blank" rel="noopener noreferrer">{label}</a>;
  }

  // ── Markdown to React elements; never HTML ─────────────────────────────────
  // marked (static/vendor) reads the text into tokens and only the tokens are drawn. Its rules that would make words of a
  // reply vanish are off: HTML and link definitions stay as typed, a backslash always stays (C:\temp\*.log), one ~ is a ~, and * or _ inside a word,
  // a path or a sum is itself (src/**/x, 2**3, __init__).
  // marked never sees a backslash: its rules for one reach into line ends, bold and links. BS stands in for each and is
  // turned back in the tokens. Only the one before | stays: a table's cells need it.

  const BS = "\uE05C", BS_URL = encodeURIComponent(BS);
  const plain = (s) => s.split(BS).join("\\").split(BS_URL).join("%5C");
  const restore = (x) => { for (const k in x) { if (typeof x[k] === "string") x[k] = plain(x[k]); else if (x[k] && typeof x[k] === "object") restore(x[k]); } return x; };
  const unslashed = (s, read) => s.indexOf("\\") < 0 ? read(s) : restore(read(s.replace(/\\(?!\|)/g, BS)));
  const lexer = (s) => unslashed(s, (x) => MD.lexer(x));
  const beforeRun = (src, all) => { let i = all.length - src.length; while (i > 0 && all[i - 1] === "*") i--; return all.slice(Math.max(0, i - 2), i); };
  // **Yes**/**No**, and/**or**, *a*/*b*: a slash between words, where src/**/x and src/*.py are paths
  const joined = (src, before) => /^\*\*+[^\s/.*]/.test(src) ? before.slice(-1) === "/" : /^\*[^\s/.*]/.test(src) && /[*`]\/$/.test(before);
  const MD = new window.marked.Marked({tokenizer: {
    html() {}, tag() {}, def() {}, lheading() {}, escape() {},
    del(src) { return /^~~(?!~)/.test(src) ? false : undefined; },
    emStrong(src, all) {
      const before = beforeRun(src, all);
      return src[0] === "_" || /^\*\./.test(src) || (/[A-Za-z0-9/\\\uE05C]$/.test(before) && !joined(src, before)) ? undefined : false;
    },
  }});

  const spans = (ts, k) => (ts || []).map((t, i) => span(t, k + "." + i));
  function span(t, k) {
    switch (t.type) {
      case "codespan": return <code key={k}>{t.text}</code>;
      case "strong": return <strong key={k}>{spans(t.tokens, k)}</strong>;
      case "em": return <em key={k}>{spans(t.tokens, k)}</em>;
      case "del": return <del key={k}>{spans(t.tokens, k)}</del>;
      case "br": return <br key={k} />;
      case "checkbox": return t.checked ? "[x] " : "[ ] ";
      case "image": return link(t.href, t.text, t.raw, k);
      case "link": {
        if (!t.autolink) return link(t.href, spans(t.tokens, k), t.raw, k);
        const end = /\]+$/.exec(t.href), url = end && t.href.indexOf("[") < 0 ? t.href.slice(0, end.index) : t.href;  // [https://x]
        return <React.Fragment key={k}>{link(url, null, t.raw.slice(0, t.raw.length - (t.href.length - url.length)))}{t.href.slice(url.length)}</React.Fragment>;
      }
      default: return t.tokens ? <React.Fragment key={k}>{spans(t.tokens, k)}</React.Fragment> : t.text;
    }
  }
  const inline = (s, k) => {
    try { return spans(unslashed(s, (x) => MD.Lexer.lexInline(x, MD.defaults)), k); } catch (_e) { return [s]; }  // nested too deep to read
  };

  // a list item's own words stand on its line; a second paragraph, a list or code under them is a block
  function itemKids(ts, k) {
    const first = ts.findIndex((t) => t.type !== "checkbox");
    return ts.map((t, i) => i < first || first < 0 ? span(t, k + "." + i)
      : i === first && (t.type === "text" || t.type === "paragraph") ? <React.Fragment key={k + "." + i}>{spans(t.tokens, k + "." + i)}</React.Fragment>
        : block(t, k + "." + i));
  }
  function block(t, k) {
    switch (t.type) {
      case "space": return null;
      case "hr": return <hr key={k} />;
      case "code": return <pre key={k} className="cn-code"><code>{t.text}</code></pre>;
      case "heading": { const H = t.depth > 2 ? "h3" : "h2"; return <H key={k}>{spans(t.tokens, k)}</H>; }  // h1 is the page's
      case "blockquote": return <blockquote key={k}>{t.tokens.map((x, i) => block(x, k + "." + i))}</blockquote>;
      case "list": {
        const lis = t.items.map((x, i) => <li key={i}>{itemKids(x.tokens, k + "." + i)}</li>);
        return t.ordered ? <ol key={k} start={t.start > 1 ? t.start : undefined}>{lis}</ol> : <ul key={k}>{lis}</ul>;
      }
      case "table": return <div key={k} className="cn-table-wrap"><table className="hub-table cn-table">
        <thead><tr>{t.header.map((c, x) => <th key={x}>{spans(c.tokens, k + "h" + x)}</th>)}</tr></thead>
        <tbody>{t.rows.map((r, y) => <tr key={y}>{r.map((c, x) => <td key={x}>{spans(c.tokens, k + "r" + y + "c" + x)}</td>)}</tr>)}</tbody>
      </table></div>;
      default: return <p key={k}>{t.tokens ? spans(t.tokens, k) : t.text}</p>;  // line breaks kept, as the terminal shows them
    }
  }

  // Each block is drawn again only when its own text changes, so while a reply is being written only its last one is.
  const Block = React.memo(function Block(p) { return block(p.t, "m"); }, (a, b) => a.t.raw === b.t.raw && a.t.type === b.t.type);
  const Md = React.memo(function Md(p) {
    const text = String(p.text == null ? "" : p.text);
    let ts;
    try { ts = lexer(text); } catch (_e) { ts = [{type: "raw", raw: text, text: text}]; }  // nested too deep to read
    return <div className="cn-md">{ts.map((t, i) => <Block key={i} t={t} />)}</div>;
  });

  // ── report cards: the server cuts the reply (report.carry) and parses its asks; nothing is parsed here ──

  const quiet = (s) => { const t = String(s || "").trim(); return !t || /^none\.?$/i.test(t); };

  const firstUrl = (s) => { let u = ""; MD.walkTokens(lexer(s), (t) => { if (!u && t.type === "link") u = t.href; }); return u; };

  // a Workbench wait is answered on Workbench: a link row, never buttons (the server drops it from its items)
  function WbRow(p) {
    const li = linkInfo(firstUrl(p.it.text)) || {href: "/workbench?panel=1", same: true};
    return <div className="cn-q cn-q-wb"><div className="hub-text-act">
      <span className="cn-q-t">{p.it.title}</span>
      {li.same ? <a className="hub-link-chip" href={li.href}>open Workbench</a>
        : <a className="hub-link-chip" href={li.href} target="_blank" rel="noopener noreferrer">open Workbench ↗</a>}
    </div></div>;
  }

  // it is one of the server's parse_report items, the same parse the answer route checks the choices against
  function Question(p) {
    const it = p.it, title = it.title, rest = it.rest;
    const plan = /^Add to planner\?/i.test(title) && it.picks.length === 3, pick = it.picks.length > 0 && !plan;
    const labels = it.picks.length ? it.picks : ["Approve", "Deny"];
    const NUM = /^\d+\.\s+/, numbered = it.context.filter((c) => NUM.test(c));
    const ans = pick && numbered.length === it.picks.length ? numbered.map((c) => c.replace(NUM, "")) : [];
    const subs = ans.length ? it.context.filter((c) => !NUM.test(c)) : it.context;
    const k = "q" + p.n, c = p.choice || {}, off = !!p.locked;
    // pick items and the planner ask answer with the button's index; yes/no answers Approve or Deny
    const press = (x) => p.onChoice(p.n, pick || plan ? {pick: c.pick === x ? null : x} : {verdict: c.verdict === (x ? "deny" : "approve") ? null : (x ? "deny" : "approve")});
    const on = (x) => pick || plan ? c.pick === x : c.verdict === (x ? "deny" : "approve");
    // a wrapped line or code under a point keeps its lines
    const rich = (s, key) => s.indexOf("\n") < 0 ? inline(s, key) : <Md text={s} />;
    return <div className="cn-q" data-item={p.n}>
      <div className="cn-q-t">{title}</div>
      {rest ? <div className="cn-q-rest">{inline(rest, k)}</div> : null}
      {subs.length ? <ul className="cn-q-subs">{subs.map((s, x) => <li key={x}>{rich(s, k + "s" + x)}</li>)}</ul> : null}
      {ans.length ? <ol className="cn-q-ans">{ans.map((s, x) => {
        // the server drops the answer's bold; its button label is that bold part, so it is set bold again here
        const lab = it.picks[x], head = lab && s.indexOf(lab) === 0;
        return <li key={x}>{rich(head ? "**" + lab + "**" + s.slice(lab.length) : s, k + "n" + x)}</li>;
      })}</ol> : null}
      {p.live ? <div className={"cn-q-ctl" + (pick ? " is-pick" : "")}>
        <div className="hub-btn-row">{labels.map((b, x) => <button key={x} type="button" className={"hub-btn cn-pick" + (on(x) ? " hub-btn--accent" : "")} aria-pressed={on(x)} disabled={off} onClick={() => press(x)}>{b}</button>)}</div>
        <input className="cn-note" type="text" placeholder="note (optional)" aria-label="note (optional)" value={c.note || ""} disabled={off} onChange={(e) => p.onChoice(p.n, {note: e.target.value})} />
      </div> : null}
    </div>;
  }

  // The live report's answers: choices are kept here by item number; Send answers posts them in item order,
  // the same order the server parses. A 409 shows its words under the card and clears nothing.
  const ClaudeBody = React.memo(function ClaudeBody(p) {
    const [ch, setCh] = useState({});
    const [state, setState] = useState("");  // "", "sending", or the client_id of answers the tab has
    const [err, setErr] = useState("");
    const o = p.outcomes && p.outcomes[state];
    const no = !o ? "" : o.state === "boxed" ? "Not sent: press Send answers again" : o.state === "refused" || o.state === "failed" ? o.error || "the tab refused the answers" : "";
    useEffect(() => { if (no) { setErr(no); setState(""); } }, [no]);  // refused after all: his picks are still here
    const r = p.report, items = p.items || [];
    if (!r) return <Md text={p.text} />;
    const onChoice = (i, patch) => setCh((prev) => Object.assign({}, prev, {[i]: Object.assign({}, prev[i], patch)}));
    const rows = items.map((it, i) => <Question key={"q" + i} it={it} n={i} live={p.live} choice={ch[i]} onChoice={onChoice} locked={state !== ""} />)
      .concat((r.wb || []).map((t, x) => <WbRow key={"w" + x} it={t} />));
    const asks = items.length;
    const touched = Object.keys(ch).some((k) => ch[k].pick != null || ch[k].verdict || (ch[k].note || "").trim());
    const sendAnswers = () => {
      const id = newId();
      setErr(""); setState("sending");
      call("/console/api/tab/" + encodeURIComponent(p.pane) + "/report", {session_id: p.sid, client_id: id, report_id: p.reportId, choices: items.map((_it, i) => ch[i] || {})}).then(
        () => setState(id),
        (e) => { setErr(e.status ? e.message : "not connected: look at the tab before sending again"); setState(""); });
    };
    return <React.Fragment>
      {r.body ? <Md text={r.body} /> : null}
      {quiet(r.changes) && quiet(r.notes) && !r.loose && !rows.length ? null : <div className={"cn-report" + (p.live ? " is-live" : "")}>
        {quiet(r.changes) ? null : <div className="cn-notes"><span className="cn-notes-l">Changes</span><Md text={r.changes.trim()} /></div>}
        {quiet(r.notes) ? null : <div className="cn-notes"><span className="cn-notes-l">Notes</span><Md text={r.notes.trim()} /></div>}
        {r.loose ? <div className="cn-notes"><Md text={r.loose} /></div> : null}
        {rows.length ? <div className="cn-qs">{rows}</div> : null}
        {p.live && asks ? <button type="button" className="hub-btn hub-btn--lg hub-btn--accent cn-send-answers" disabled={!touched || state !== ""} onClick={sendAnswers}>{state === "sending" ? "Sending" : state ? "Sent" : "Send answers"}</button> : null}
        {!p.answered || !asks ? null : p.unsure ? <div className="cn-err" role="alert">No answer from the tab: look at the tab to see if your answers arrived</div>
          : <div className="cn-other">Answers sent</div>}
        {p.live && err ? <div className="cn-err" role="alert">{err}</div> : null}
      </div>}
      {r.tail.trim() ? <Md text={r.tail} /> : null}
    </React.Fragment>;
  });

  // ── the thread ─────────────────────────────────────────────────────────────

  const size = (n) => n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1048576).toFixed(1) + " MB";
  const Step = React.memo(function Step(p) {
    const s = p.s, r = p.res;
    const [open, setOpen] = useState(false);
    const [full, setFull] = useState({});  // all of an output that was cut: {text}, {busy} or {err}
    const showAll = () => {
      setFull({busy: true});
      call("/console/api/conversation/" + encodeURIComponent(p.sid) + "/output?at=" + r.off + "&id=" + encodeURIComponent(r.id)).then((d) => setFull({text: d.text}), (e) => setFull({err: e.message}));
    };
    const state = r ? (r.err ? "failed" : "done") : p.live ? "running" : "no result";
    return <details className="cn-step" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="cn-step-tool">{s.tool}</span>
        <span className="cn-step-d">{s.desc}</span>
        <span className={"cn-step-st " + (state === "done" ? "is-ok" : state === "failed" ? "is-err" : "")}>{state}</span>
        {!r && p.live && p.on ? <Clock since={Date.parse(s.at)} /> : null}
      </summary>
      {open && r && r.out ? <pre className="cn-step-out">{full.text || r.out}</pre> : null}
      {open && r && r.size && !full.text ? <div className="cn-step-all"><button type="button" className="hub-btn" disabled={full.busy} onClick={showAll}>{full.busy ? "Loading" : "Show all " + size(r.size)}</button>
        {full.err ? <span className="cn-err" role="alert">{full.err}</span> : null}</div> : null}
    </details>;
  });

  // model() makes new lists each time, but the cards in them stay the same objects until they change.
  // live: the tab is on this run now, so a step without a result still runs. busy: the ids of its running commands
  const sameRun = (a, b) => a.live === b.live && a.busy === b.busy && a.steps.length === b.steps.length && a.steps.every((s, i) => s === b.steps[i] && a.res[s.id] === b.res[s.id]);
  const Run = React.memo(function Run(p) {
    const counts = {}, order = [];
    p.steps.forEach((s) => { if (!counts[s.tool]) { counts[s.tool] = 0; order.push(s.tool); } counts[s.tool]++; });
    const sum = order.map((t) => t + (counts[t] > 1 ? " ×" + counts[t] : "")).join(", ");
    const n = p.steps.length;
    const [open, setOpen] = useState(false);
    return <details className="cn-run" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary><span className="cn-run-n">{n + " step" + (n > 1 ? "s" : "")}</span><span>{sum}</span></summary>
      {open ? p.steps.map((s, x) => <Step key={s.id || x} s={s} res={p.res[s.id]} sid={p.sid} live={p.live} on={!!p.busy && p.busy.indexOf(s.id) >= 0} />) : null}
    </details>;
  }, sameRun);

  const LONG = 1500;
  // a message on its way is a new object at each draw, so its parts are compared
  const sameYou = (a, b) => a.e.text === b.e.text && a.e.imgs === b.e.imgs && a.e.at === b.e.at && a.state === b.state && !a.last === !b.last && a.files === b.files && a.card === b.card;
  const You = React.memo(function You(p) {
    const [all, setAll] = useState(false);
    const e = p.e, long = e.text.length > LONG && !all;
    return <div className={"cn-you" + (p.state ? " is-out" : "")} data-card={p.card}>
      <div className="cn-bubble">
        {e.text ? <Md text={long ? e.text.slice(0, 1200) + "…" : e.text} /> : null}
        {e.text.length > LONG ? <button type="button" className="hub-btn cn-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : "Show all (" + e.text.length + " characters)"}</button> : null}
        {p.files && p.files.length ? <span className="cn-imgs">{p.files.map((f) => <span key={f.key} className="hub-tag">{f.name}</span>)}</span> : null}
        {e.imgs ? <span className="cn-imgs">{Array.from({length: e.imgs}).map((_x, i) => <span key={i} className="hub-tag">image</span>)}</span> : null}
      </div>
      <span className="cn-at">{p.state || (p.last ? "Delivered " : "") + fmtTime(e.at)}</span>
    </div>;
  }, sameYou);

  // the items of a conversation: each step run folded; a result joins its step by id and never breaks a run
  function model(events) {
    const res = {}, items = [];
    let run = null;
    events.forEach((e) => {
      if (e.k === "result") { res[e.id] = e; return; }
      if (e.k === "step") {
        if (!run) { run = {t: "run", steps: [], key: "r" + e.key}; items.push(run); }
        run.steps.push(e);
        return;
      }
      run = null;
      items.push({t: e.k, e: e, key: "e" + e.key});
    });
    return {items: items, res: res};
  }

  // Text being written: the same Markdown as a finished reply, read again as it grows, a mark after the newest word.
  const Draft = (p) => <div className={"cn-claude cn-draft" + (p.last ? " is-last" : "")}><Md text={p.text} /></div>;

  const handedAt = (iso) => {
    const d = new Date(iso);
    if (!iso || isNaN(d.getTime())) return "";
    return (d.toDateString() === new Date().toDateString() ? "" : d.toLocaleDateString([], {month: "short", day: "numeric"}) + ", ") + fmtTime(iso);
  };

  // a conversation's cards with nothing in them to answer
  const Convo = React.memo(function Convo(p) {
    const m = useMemo(() => model(p.cards), [p.cards]);
    return m.items.map((it) => it.t === "run" ? <Run key={it.key} steps={it.steps} res={m.res} sid={p.sid} />
      : it.t === "you" ? <You key={it.key} e={it.e} card={p.sid + ":" + it.e.key} />
      : it.t === "claude" ? <div key={it.key} className="cn-claude" data-card={p.sid + ":" + it.e.key}><ClaudeBody text={it.e.text} items={it.e.items} report={it.e.report} /></div>
      : <div key={it.key} className="cn-other">{it.e.text}</div>);
  });

  // Above the oldest message loaded while there are more: Pane loads the next page when this comes near the top (data-more); on the phone the button does.
  const Earlier = (p) => !p.o.more && !p.o.err ? null : <div className="cn-older" data-more={p.o.err ? undefined : p.id}>
    <button type="button" className="hub-btn cn-load" disabled={p.o.busy} onClick={() => p.onMore(p.id)}>{p.o.busy ? "Loading" : p.o.err ? "Try again" : "Load earlier messages"}</button>
    {p.o.err ? <span className="cn-err" role="alert">{p.o.err}</span> : null}</div>;

  const Mark = (p) => <div className="cn-handed" role="separator" data-part={p.id}><span title={p.title}>{p.children}</span></div>;
  const partOf = (x, all) => "part " + x.n + " of " + (all.length + 1);

  // The earlier parts of the tab's job (all: newest first) he has loaded, oldest first, the ones between them as one line
  // each, and the button for the one before. Nothing of them is asked for until he presses.
  function Parts(p) {
    const all = p.all, last = all.reduce((n, x, i) => olderOf(x.session_id).busy || olderOf(x.session_id).start !== null || olderOf(x.session_id).err ? i : n, -1);
    const top = last < 0 ? null : olderOf(all[last].session_id), next = all[last + 1];
    return <React.Fragment>
      {next && (!top || (top.start !== null && !top.more)) ? <div className="cn-older"><button type="button" className="hub-btn" onClick={() => p.onPart(next)}>Open the handoff before this</button></div> : null}
      {all.slice(0, last + 1).reverse().map((x) => { const o = olderOf(x.session_id), when = handedAt(x.at);
        return o === olderOf("") ? <button key={x.session_id} type="button" className="hub-btn cn-line" title={x.file || undefined} onClick={() => p.onPart(x)}><b>{x.name}</b><span>{partOf(x, all)}</span><em>{x.pane ? "open" : when}</em></button>
          : <React.Fragment key={x.session_id}>
            <Mark id={x.session_id} title={x.file || undefined}>{[x.name, partOf(x, all), when].filter(Boolean).join(", ")}</Mark>
            <Earlier id={x.session_id} o={o} onMore={p.onMore} />
            <Convo cards={o.cards} sid={x.session_id} />
          </React.Fragment>; })}
      {last < 0 ? null : <Mark id="">{[p.closed ? "The last part" : "This tab", p.since ? "since " + handedAt(p.since) : ""].filter(Boolean).join(", ")}</Mark>}
    </React.Fragment>;
  }

  function Thread(p) {
    const m = p.m, v = p.view, busy = v.live.filter((r) => r.type === "turn").map((r) => r.id).join(" ");
    const out = p.out.filter((o) => !o.seen);
    const now = p.rest ? -1 : m.items.reduce((n, it, x) => it.t === "you" ? n : x, -1);  // what he typed meanwhile ends no step
    return <div className="cn-thread">
      <Parts all={v.parts || []} since={v.at} closed={v.closed} onPart={p.onPart} onMore={p.onMore} />
      <Earlier id={p.id} o={p.old} onMore={p.onMore} />
      {m.items.map((it, x) => { const id = it.t === "claude" ? String(it.e.off) : "", mine = !!id && v.report_id === id, said = mine && v.answered === id;  // the report this turn answers (live.turn_report)
        return it.t === "run" ? <Run key={it.key} steps={it.steps} res={m.res} sid={v.session_id} live={x === now} busy={x === now ? busy : ""} />
          : it.t === "you" ? <You key={it.key} e={it.e} card={v.session_id + ":" + it.e.key} last={x === m.items.length - 1 && !v.draft.length && !out.length} />
          : id ? <div key={it.key} className="cn-claude" data-card={v.session_id + ":" + it.e.key}><ClaudeBody text={it.e.text} items={it.e.items} report={it.e.report} live={mine && !said} answered={said} unsure={said && v.unsure} pane={v.pane} sid={v.session_id} reportId={id} outcomes={mine ? v.outcomes : null} /></div>
          : <div key={it.key} className="cn-other">{it.e.text}</div>; })}
      {v.draft.map((d, i) => <Draft key={d.key} text={d.text} last={i === v.draft.length - 1} />)}
      {p.lead}
      {out.map((o) => <You key={o.id} e={{text: o.text, imgs: 0}} files={o.files} state={o.word} />)}
      {(p.perm || []).map((r) => <Perm key={r.id} r={r} />)}
    </div>;
  }

  // A permission prompt the tab's hook routed here. Allow / Deny split the footer; "sending" until the hook has read it.
  const Perm = React.memo(function Perm(p) {
    const r = p.r;
    const [mine, setMine] = useState(null);  // the answer clicked here, until the stream shows it
    const [err, setErr] = useState("");
    const answer = (a) => {
      setErr(""); setMine(a);
      call("/console/api/permission/" + encodeURIComponent(r.id) + "/answer", {answer: a}).catch((e) => {
        setMine(null); setErr(e.status === 410 ? "Already answered in the terminal" : e.message);
      });
    };
    const said = r.answer || mine;
    const done = r.state === "delivered";
    // the thread rests at its end, so a long request can hold its own first line off the screen, above Allow
    const rows = r.input.split("\n").length, long = rows > 12 || r.input.length > 800;
    const line = done ? (said === "allow" ? "Allowed, sent to the tab" : "Denied, sent to the tab") : said ? "Sending" : "";
    return <div className="hub-t3p-card hub-plate-card cn-perm">
      <div className="hub-section-head">
        <span className="hub-section-head-t">{r.tool === "Bash" ? "Claude wants to run a command" : "Claude wants to use " + r.tool}</span>
        <span className="hub-section-head-sum"><span className={"hub-pill" + (line ? "" : " is-warn")}>{done ? "answered" : said ? "sending" : "waiting on you"}</span></span>
      </div>
      {r.desc ? <p className="cn-perm-d">{r.desc}</p> : null}
      <pre className="cn-perm-cmd">{r.input}</pre>
      {r.cut ? <p className="cn-perm-why">This card shows only part of the request. To allow it, answer in the terminal.</p> : null}
      {long && !r.cut && !line ? <p className="cn-perm-why">{"Long request, " + rows.toLocaleString() + (rows === 1 ? " line, " : " lines, ") + r.input.length.toLocaleString() + " characters: read it from its first line before you press Allow."}</p> : null}
      {err ? <div className="cn-err" role="alert">{err}</div> : null}
      {line ? <p className="cn-perm-why">{line}</p> : <div className="hub-btn-row cn-perm-act">
        {r.cut ? null : <button type="button" className="hub-btn hub-btn--lg hub-btn--accent" onClick={() => answer("allow")}>Allow</button>}
        <button type="button" className="hub-btn hub-btn--lg hub-btn--danger" onClick={() => answer("deny")}>Deny</button>
      </div>}
    </div>;
  });

  // What runs in the open tab, one line each over the message box, in the program's order (this turn, helpers, background,
  // oldest first). One line opens at a time, to its newest output in a window of fixed height.
  const TYPES = {turn: "This turn", helper: "Helper", background: "Background"};
  function LiveOut(p) {
    const el = useRef(null), end = useRef(true);
    useLayoutEffect(() => { if (end.current) el.current.scrollTop = el.current.scrollHeight; }, [p.text]);
    return <pre className="cn-step-out cn-live-out" ref={el} onScroll={(e) => { end.current = atBottom(e.currentTarget); }}>{p.text || "no output yet"}</pre>;
  }
  const LiveLines = React.memo(function LiveLines(p) {
    const [open, setOpen] = useState(null);
    if (!p.rows.length) return null;
    return <div className="cn-live" role="group" aria-label="Running now">{p.rows.map((r, i) => { const id = r.type + r.id, on = open === id;
      return <React.Fragment key={id}>
        {i && p.rows[i - 1].type === r.type ? null : <div className="cn-live-h" aria-hidden="true">{TYPES[r.type]}</div>}
        <button type="button" className="hub-btn cn-live-row is-working" aria-expanded={on} title={r.name} onClick={() => p.keep(() => setOpen(on ? null : id))}>
          <span className="cn-pip" /><span className="cn-live-k">{TYPES[r.type]}</span><span className="cn-live-n">{r.name}</span>
          <span className={"cn-live-last" + (r.type === "helper" ? "" : " is-mono")}>{r.last}</span><Clock since={r.since} />
        </button>
        {on ? <LiveOut text={r.out} /> : null}
      </React.Fragment>; })}</div>;
  });

  // The control bar over the message box, the terminal quickbar's set: one-click replies, then model and effort with the
  // live value lit. Family names only: /model resolves them to the newest version.
  const ICON = {
    yes: "M3.5 8.5l3 3 6-7", go: "M4 3.5l5 4.5-5 4.5M9.5 3.5l3.5 4.5-3.5 4.5", past: "M2.8 8a5.2 5.2 0 1 0 1.6-3.8M2.6 2.8v2.6h2.6M8 5.2V8l2 1.4",
    hand: "M6.5 3H3.8v10h2.7M7 8h6M10.5 5.5L13 8l-2.5 2.5", clear: "M4 4l8 8M12 4l-8 8", plus: "M8 3v10M3 8h10", older: "M4 10l4-4 4 4", newer: "M4 6l4 4 4-4", up: "M8 13V3.5M3.8 7.5L8 3.2l4.2 4.3", chev: "M4.5 10L8 6.5l3.5 3.5",
    folder: "M2 12.2V4.3c0-.6.4-1 1-1h3l1.5 1.7H13c.6 0 1 .4 1 1v6.2c0 .6-.4 1-1 1H3c-.6 0-1-.4-1-1z",
  };
  const Icon = (p) => <svg className="cn-ico" viewBox="0 0 16 16" aria-hidden="true"><path d={ICON[p.d]} /></svg>;
  const QUICK = [["Yes", "yes", "yes"], ["Continue", "continue", "go"], ["Catch up", "/catchup", "past"]];
  const MODELS = [["haiku", "Haiku"], ["sonnet", "Sonnet"], ["opus", "Opus"], ["fable", "Fable"]];
  const EFFORTS = [["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Xhigh"], ["max", "Max"]];
  const nameOf = (list, v) => { const hit = list.find((x) => x[0] === v); return hit ? hit[1] : ""; };

  // five rising bars, lit up to the level, inside the model button
  const Meter = (p) => { const at = EFFORTS.findIndex((x) => x[0] === p.on);
    return <span className="cn-meter" aria-hidden="true">{EFFORTS.map((x, i) => <i key={x[0]} className={i <= at ? "is-lit" : ""} />)}</span>; };

  // Effort as a slider (his pick "Drag the effort", Workbench console-model-picker, 2026-12-22). It switches on release, or
  // half a second after the last arrow key; p.on is what he picked last, so the thumb goes back only if the switch fails.
  function EffortSlide(p) {
    const [drag, setDrag] = useState(null);
    const wait = useRef(0);
    useEffect(() => () => clearTimeout(wait.current), []);
    const at = drag != null ? drag : EFFORTS.findIndex((x) => x[0] === p.on);
    const done = (e) => { const x = EFFORTS[+e.target.value]; clearTimeout(wait.current); setDrag(null); if (x[0] !== p.on) p.onPick(x[0]); };
    const key = (e) => { if (drag == null) return; clearTimeout(wait.current); const el = e.target; wait.current = setTimeout(() => done({target: el}), 500); };
    return <React.Fragment>
      <div className="cn-slide-h"><span>Effort</span><b>{at >= 0 ? EFFORTS[at][1] : ""}</b></div>
      <div className="cn-slide" style={{"--at": Math.max(0, at)}}>
        <span className="cn-slide-dots" aria-hidden="true">{EFFORTS.map((x) => <i key={x[0]} />)}</span>
        <i className="cn-slide-fill" />
        <input type="range" min="0" max="4" step="1" value={Math.max(0, at)} aria-label="Effort" aria-valuetext={at >= 0 ? EFFORTS[at][1] : "not known"}
          onChange={(e) => setDrag(+e.target.value)} onPointerDown={() => clearTimeout(wait.current)} onPointerUp={done} onPointerCancel={() => setDrag(null)} onKeyUp={key} />
      </div>
      <div className="cn-slide-ends"><span>Quicker</span><span>Thinks longer</span></div>
    </React.Fragment>;
  }

  // Words in the terminal's own box, which nothing has sent and the page does not take by itself: a draft he types there, a
  // message he took back there, or one the page could not take. Send presses Enter on them.
  function Inbox(p) {
    const t = p.box.text;
    const [busy, setBusy] = useState(false);  // until the box is seen empty, 3 s at most, else a second click would find it gone
    useEffect(() => { setBusy(false); }, [t]);
    const send = () => {
      setBusy(true); setBox(p.k, {err: ""});
      call("/console/api/tab/" + encodeURIComponent(p.tab.pane) + "/box", {session_id: p.tab.session_id, text: t, do: "send"}).then(() => setTimeout(() => setBusy(false), 3000), (e) => {  // stopped at once, the same words stand there again
        setBusy(false); setBox(p.k, {err: e.status ? e.message : "not connected: look at the tab before trying again"});
      });
    };
    return <div className="cn-inbox" role="status">
      <div className="cn-inbox-w"><span className="cn-live-k">In the terminal's box, not sent</span><span className="cn-inbox-t" title={t}>{t}</span></div>
      <button type="button" className="hub-btn cn-act is-yes" disabled={busy} onClick={send}>Send</button>
    </div>;
  }

  // The skills he can type after a slash (his ask 2026-12-24), most used first. Reading them takes the program two
  // seconds, so they are asked for as the page loads, and again, behind the list, when one opens a minute or more later.
  let skills = [], learned = 0;
  const learn = () => Date.now() - learned < 60000 ? Promise.resolve() : call("/console/api/skills").then((d) => { skills = d.skills; learned = Date.now(); }, () => {});  // no list, then he types it out as before
  learn();
  const slashAt = (el) => {  // the slash word the cursor stands in, or null. A path is none.
    const to = el.selectionEnd, m = el.selectionStart === to && /(^|\s)\/([\w:-]*)$/.exec(el.value.slice(0, to));
    if (!m) return null;
    const tail = /^[\w:-]*/.exec(el.value.slice(to))[0], at = to - m[2].length - 1;
    return el.value[to + tail.length] === "/" ? null : {q: m[2].toLowerCase(), at: at, to: to + tail.length, first: !el.value.slice(0, at).trim()};
  };
  // how well a name fits, 0 best: whole, its start, the start of a part (review: code-review), inside, letters left out
  // (hndf: handoff). In the middle of a message only the first three, so a word that is no skill opens nothing.
  const fit = (name, q, first) => {
    if (name === q) return 0;
    if (name.startsWith(q)) return 1;
    if (name.split(/[:-]/).some((x) => x.startsWith(q))) return 2;
    if (!first) return -1;
    if (name.indexOf(q) >= 0) return 3;
    let i = 0;
    for (const c of name) if (c === q[i]) i++;
    return i === q.length ? 4 : -1;
  };
  const found = (s) => {
    const got = skills.map((x) => [fit(x.name, s.q, s.first), x]).filter((x) => x[0] >= 0).sort((a, b) => a[0] - b[0]);
    return got.filter((x) => x[0] < 4 || got[0][0] === 4).map((x) => x[1]);  // letters left out: only when nothing fits better
  };

  // Always there, so it closes by the motion it opens with, on the rows it had.
  function Skills(p) {
    const last = useRef([]), list = useRef(null), open = p.hits.length > 0;
    if (open) last.current = p.hits;
    useLayoutEffect(() => { const el = open && list.current.children[p.at]; if (el) el.scrollIntoView({block: "nearest"}); }, [open, p.at, p.hits]);
    return <div ref={list} id="cnSkills" className={"cn-pop cn-pop--skills" + (open ? " is-open" : "")} role="listbox" aria-label="Skills" onMouseDown={(e) => e.preventDefault()}>
      {last.current.map((x, i) => <div key={x.name} id={"cnSkill" + i} role="option" aria-selected={i === p.at} className="cn-skill" title={x.what} onClick={() => p.onPick(x)}><b>{"/" + x.name}</b><span>{x.what}</span></div>)}
    </div>;
  }

  // What is typed, its files, the last refusal and the picked model and effort live in the tab's own box (console-stream.jsx),
  // so they survive a look at another tab. Nothing here waits for an answer: every press goes into the tab's line.
  // The box is not redrawn by typing: what it holds is put there only when something else changed it (words that came back).
  function Composer(p) {
    const b = useBox(p.k), files = b.files, err = b.err, own = p.tab;
    const model = b.want.model || own.model, effort = b.want.effort || own.effort;
    const setErr = (s) => setBox(p.k, {err: s});
    const [stopping, setStopping] = useState(false);
    useEffect(() => { if (!stopping) return; const h = setTimeout(() => setStopping(false), 2000); return () => clearTimeout(h); }, [stopping]);
    useEffect(() => { if (!p.working) setStopping(false); }, [p.working]);
    // a message he stopped comes back by itself: at once where he sent or stopped it, elsewhere after 2 s, never to a page out of sight
    const view = useRef(null), stopped = useRef(false), coming = !!p.box && !!p.box.back && b.stuck !== boxTag(p.box);
    view.current = p.view;
    useEffect(() => {
      if (!coming) return;
      const take = () => { const v = view.current; if (document.visibilityState === "visible" && v && v.box && v.box.back) takeBoxed(p.k, v); };
      if (stopped.current || sentHere(view.current)) take();
      stopped.current = false;
      const h = setInterval(take, 2000);
      return () => clearInterval(h);
    }, [coming && boxTag(p.box)]);
    const [ask, setAsk] = useState(null);  // {v, name}: a model switch mid-conversation asks once
    const [pop, setPop] = useState("");  // the open panel: "dial" (model and effort), "clear" (its question), or none
    const pick = useRef(null), root = useRef(null), area = useRef(null);
    useLayoutEffect(() => { const el = area.current; if (el.value !== b.text) el.value = b.text; });
    useLayoutEffect(() => { confirm(p.k, own); }, [own.model, own.effort, b.want]);
    useEffect(() => {
      if (!pop) return;
      const shut = () => { setPop(""); setAsk(null); };
      const out = (e) => { if (!e.target.closest || !root.current || !root.current.contains(e.target.closest("[data-pop]"))) shut(); };
      const key = (e) => {
        if (e.key === "Escape") { shut(); return; }
        // a letter typed with a panel open is meant for the message: the focus moves first, so the letter lands there
        if (e.key.length !== 1 || e.key === " " || e.ctrlKey || e.metaKey || e.altKey || e.target.closest("textarea, input:not([type=range])")) return;
        shut(); area.current.focus();
      };
      document.addEventListener("pointerdown", out); document.addEventListener("keydown", key);
      return () => { document.removeEventListener("pointerdown", out); document.removeEventListener("keydown", key); };
    }, [pop]);
    // On a short window the box is one line until he clicks into it, and what runs is a count he presses (his pick
    // "Thin bars and a one-line message box", Workbench console-mac-room). Both are only classes: every other window draws them the same.
    const [big, setBig] = useState(false), [lines, setLines] = useState(false);
    const thin = !big && !b.text.trim() && !files.length && !err && !(p.box && !coming);
    const grow = (on) => { if (window.matchMedia(SHORT).matches) p.keep(() => setBig(on)); else setBig(on); };
    useEffect(() => {
      if (!big) return;
      const out = (e) => { if (root.current && !root.current.contains(e.target)) grow(false); };  // on the click, not the press: the thread moves as the box closes, and the press would miss
      document.addEventListener("click", out, true);
      return () => document.removeEventListener("click", out, true);
    }, [big]);
    const go = () => { setSlash(null); const now = box(p.k); if (now.text.trim() || now.files.length) p.onSend({text: now.text, files: now.files}); };
    const say = (words) => { setPop(""); p.onSend({text: words, files: [], quick: true}); };
    const to = (k, v) => { setAsk(null); turn(p.k, own.session_id, k, v, own[k]); };
    const toModel = (v, name) => {
      if (!p.talked || v === own.model) { to("model", v); return; }
      setErr(""); setAsk({v: v, name: name});
    };
    const flip = (which) => { setAsk(null); setPop(pop === which ? "" : which); };
    const modelName = nameOf(MODELS, model), effortName = nameOf(EFFORTS, effort), late = !!(b.want.model || b.want.effort);
    const stop = () => { setErr(""); setStopping(true); stopped.current = true; call("/console/api/tab/" + encodeURIComponent(own.pane) + "/stop", {session_id: own.session_id}).catch((e) => { setErr(e.message); setStopping(false); }); };
    const [slash, setSlash] = useState(null), [at, setAt] = useState(0), [, loaded] = useState(0);  // the slash word being typed, the row Enter takes
    const look = (el) => {
      const s = slashAt(el), was = slash;
      if (s === was || (s && was && s.q === was.q && s.at === was.at && s.to === was.to)) return;
      setSlash(s); setAt(0);
      if (s && !was) learn().then(() => loaded((n) => n + 1));
    };
    const all = slash ? found(slash) : [], hits = all.length === 1 && all[0].name === slash.q ? [] : all;
    const fill = (x) => {
      if (!slash) return;  // pressed while the list was fading out
      const el = area.current;
      el.setRangeText("/" + x.name + (/\s/.test(el.value[slash.to] || "") ? "" : " "), slash.at, slash.to, "end");
      setSlash(null); type(p.k, el.value); el.focus();
    };
    const keys = (e) => {
      if (hits.length && !e.nativeEvent.isComposing && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const step = {ArrowDown: 1, ArrowUp: -1}[e.key], x = hits[at] || hits[0];
        if (step) { e.preventDefault(); setAt((at + step + hits.length) % hits.length); return; }
        if (e.key === "Escape") { e.preventDefault(); setSlash(null); return; }
        if (e.key === "Tab" || (e.key === "Enter" && x.name !== slash.q)) { e.preventDefault(); fill(x); return; }  // a name typed whole goes out at once
      }
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); go(); }
    };
    const paste = (e) => {
      const got = Array.from(e.clipboardData && e.clipboardData.files ? e.clipboardData.files : []);
      if (got.length) { e.preventDefault(); upload(p.k, got); }
    };
    const drop = (e) => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) { e.preventDefault(); upload(p.k, e.dataTransfer.files); }
    };
    return <div className={"cn-compose" + (thin ? " is-thin" : "") + (lines ? " is-lines" : "")} ref={root} onDragOver={(e) => e.preventDefault()} onDrop={drop}>
      <Skills hits={hits} at={at} onPick={fill} />
      <LiveLines rows={p.live} keep={p.keep} />
      <div className="cn-acts">
        {QUICK.map((q) => <button key={q[1]} type="button" className={"hub-btn cn-act" + (q[1] === "yes" ? " is-yes" : "")} onClick={() => say(q[1])}><Icon d={q[2]} />{q[0]}</button>)}
        <span className="cn-acts-gap" />
        <button type="button" className="hub-btn cn-act" onClick={() => say("/handoff")}><Icon d="hand" />Handoff</button>
        <span className="cn-pop-at" data-pop="clear">
          <button type="button" className="hub-btn cn-act" aria-expanded={pop === "clear"} onClick={() => flip("clear")}><Icon d="clear" />Clear</button>
          <div className={"cn-pop cn-pop--clear" + (pop === "clear" ? " is-open" : "")} role="dialog" aria-label="Clear this conversation?">
            <p className="cn-pop-q">Clear this conversation?</p>
            <p className="cn-pop-d">Claude starts fresh in this tab.</p>
            <div className="cn-pop-act">
              <button type="button" className="hub-btn" onClick={() => setPop("")}>Cancel</button>
              <button type="button" className="hub-btn hub-btn--danger" onClick={() => say("/clear")}>Clear</button>
            </div>
          </div>
        </span>
      </div>
      {p.box && !coming ? <Inbox k={p.k} tab={own} box={p.box} /> : null}
      {files.length ? <div className="cn-files">{files.map((f) =>
        <span key={f.key} className={"hub-tag cn-file" + (f.id ? "" : " is-late")} title={f.id ? undefined : "Uploading"}>{f.name}
          <button type="button" className="hub-btn cn-file-x" aria-label={"Remove " + f.name} onClick={() => setBox(p.k, {files: box(p.k).files.filter((x) => x !== f)})}>×</button>
        </span>)}</div> : null}
      <textarea rows={2} ref={area} onInput={(e) => { type(p.k, e.target.value); look(e.target); }} onSelect={(e) => look(e.target)} onFocus={() => { if (!big) grow(true); }} onBlur={() => setSlash(null)} onKeyDown={keys} onPaste={paste}
        aria-autocomplete="list" aria-controls="cnSkills" aria-expanded={hits.length > 0} aria-activedescendant={hits.length ? "cnSkill" + at : undefined}
        placeholder={"Message " + p.topic} title="Enter sends, Shift+Enter starts a new line" aria-label="Message" />
      {err ? <div className="cn-err" role="alert">{err}</div> : null}
      <div className="cn-foot">
        <input ref={pick} type="file" multiple hidden onChange={(e) => { upload(p.k, e.target.files); e.target.value = ""; }} />
        <button type="button" className="hub-btn cn-round" aria-label="Attach files" title="Attach files" onClick={() => pick.current && pick.current.click()}><Icon d="plus" /></button>
        {p.live.length ? <button type="button" className="hub-btn cn-dial cn-runs is-working" aria-expanded={lines} title={p.live.map((x) => x.name).join("\n")} onClick={() => p.keep(() => setLines(!lines))}><span className="cn-pip" />{p.live.length + " running"}<Icon d="chev" /></button> : null}
        <span className="cn-pop-at cn-dial-at" data-pop="dial">
          <button type="button" className={"hub-btn cn-dial" + (late ? " is-late" : "")} title={late ? "Switching" : undefined} aria-expanded={pop === "dial"} aria-label={"Model and effort: " + modelName + " " + effortName + (late ? ", switching" : "")} onClick={() => flip("dial")}>
            <Meter on={effort} />
            <span className="cn-dial-m">{modelName || "Model"}</span><span className="cn-dial-e">{effortName}</span>
            <Icon d="chev" />
          </button>
          <div className={"cn-pop cn-pop--dial" + (pop === "dial" ? " is-open" : "")} role="dialog" aria-label="Model and effort">
            {ask ? <div className="cn-pop-ask">
              <p className="cn-pop-q">Switch to {ask.name}?</p>
              <p className="cn-pop-d">The next reply is slower and uses more tokens.</p>
              <div className="cn-pop-act">
                <button type="button" className="hub-btn" onClick={() => setAsk(null)}>Cancel</button>
                <button type="button" className="hub-btn hub-btn--accent" onClick={() => to("model", ask.v)}>Switch</button>
              </div>
            </div>
            : <React.Fragment>
              <div className="cn-seg" role="group" aria-label="Model" style={{"--at": MODELS.findIndex((x) => x[0] === model)}}>{modelName ? <i className="cn-seg-thumb" /> : null}
                {MODELS.map((x) => { const on = x[0] === model;
                  return <button key={x[0]} type="button" className={on ? "is-on" : ""} aria-pressed={on} onClick={() => { if (!on) toModel(x[0], x[1]); }}>{x[1]}</button>; })}</div>
              <EffortSlide on={effort} onPick={(v) => to("effort", v)} />
            </React.Fragment>}
          </div>
        </span>
        <span className="cn-acts-gap" />
        <Context tab={own} />
        {p.working ? <button type="button" className="hub-btn cn-round cn-stop" aria-label={stopping ? "Stopping" : "Stop"} title={stopping ? "Stopping" : "Stop"} disabled={stopping} onClick={stop}><i /></button> : null}
        <button type="button" className="hub-btn cn-round cn-send" aria-label="Send" title="Send" disabled={!b.text.trim() && !files.length} onClick={go}><Icon d="up" /></button>
      </div>
    </div>;
  }

  // ── the checklist strip ────────────────────────────────────────────────────

  const Checklist = React.memo(function Checklist(p) {
    const plan = p.plan;
    const steps = plan && plan.steps ? plan.steps : [];
    const done = steps.filter((s) => s.done).length;
    const cur = steps.findIndex((s) => !s.done);
    return <div className="hub-t3p-card hub-plate-card cn-plan" title={plan && plan.title ? plan.title : undefined}>
      <div className="hub-section-head">
        <span className="hub-section-head-t">Checklist</span>
        <span className="hub-section-head-sum">{steps.length ? done + " of " + steps.length + " done" : ""}</span>
      </div>
      {steps.length ? <ul className="cn-plan-list">{steps.map((s, i) =>
        <li key={i} className={(s.done ? "is-done" : "") + (i === cur ? " is-cur" : "")}>
          <span className="cn-plan-mark"><span className="cn-plan-dot" /></span>
          <div className="cn-plan-body">
            <span className="cn-plan-t">{planText(s.t)}</span>
            {s.why && s.why.length ? <div className="cn-plan-why">{s.why.map((w, x) => <div key={x}>{inline(w, "w" + i + "." + x)}</div>)}</div> : null}
          </div>
        </li>)}</ul>
        : <p className="cn-plan-none">no checklist</p>}
    </div>;
  });

  // ── the job the tab belongs to: this tab, then its earlier parts, newest first (his pick on console-past-sessions-look) ──

  // parts, topic, job, when (closed: its end); onPart(part) loads or goes to one, onPart(null) goes to the end. The phone folds it to one line.
  const JobCard = React.memo(function JobCard(p) {
    const at = useSpot(), [all, setAll] = useState(false), [open, setOpen] = useState(false);
    useOlder("");
    const sum = p.parts.length + 1 + " parts", hid = all ? 0 : p.parts.length - 5;
    const row = (id, name, when, on, go, tip) => <button key={id} type="button" title={tip} aria-current={id === at ? "true" : undefined} className={"cn-tl-r" + (on ? " is-on" : "") + (id === at ? " is-at" : "")} onClick={go}><i /><b>{name}</b><em>{when}</em></button>;
    const list = <React.Fragment>
      <div className="cn-tl">
        {row("", p.topic, p.when || "now", true, () => p.onPart(null))}
        {p.parts.slice(0, all ? undefined : 5).map((x) => { const o = olderOf(x.session_id);
          return row(x.session_id, x.name, x.pane ? "open" : o.busy && o.start === null ? "loading" : handedAt(x.at), o.start !== null, () => p.onPart(x), x.file || undefined); })}
      </div>
      {hid > 0 ? <button type="button" className="hub-btn cn-tl-all" onClick={() => setAll(true)}>{count(hid, "older part")}</button> : null}
    </React.Fragment>;
    if (p.phone) return <div className="cn-cphone"><button type="button" className="hub-btn cn-line cn-cline" aria-expanded={open} onClick={() => setOpen(!open)}><b>{p.job || p.topic}</b><em>{sum}</em></button>{open ? list : null}</div>;
    return <div className="hub-t3p-card hub-plate-card cn-job"><div className="hub-section-head"><span className="hub-section-head-t">This job</span><span className="hub-section-head-sum">{sum}</span></div>{list}</div>;
  });

  // ── the page ───────────────────────────────────────────────────────────────

  // the row of a tab opened here until its own row comes: the page shows it like any other, so typing starts at once
  const madeRow = (k, m) => ({key: k, pane: m.pane || "", session_id: "", topic: m.from ? m.from.name : "New tab", label: "", status: m.err ? "did not open" : "opening", perm: [], bg: [], model: null, effort: null});
  const idOf = (t) => t.key || keyOf(t.pane);
  // a tab goes by its job; what it is on right now stands beside it
  const topicOf = (t) => t.topic || cleanLabel(t.label) || "New tab";
  const titleOf = (t) => t.job || topicOf(t);
  const resting = (t) => t.status === "idle" || t.status === "finished";

  // What he typed in the box over the tab list and the last answer to it. on: the program answers. An answer that a later question
  // overtook is dropped; until the next one is in, the last list stays (q: the question it answers).
  function useFind(on, past) {
    const [text, setText] = useState(""), [s, setS] = useState({q: "", got: null, err: ""}), [turn, setTurn] = useState(0), q = text.trim();
    useEffect(() => {
      if (!q) { setS({q: "", got: null, err: ""}); return; }
      if (!on) return;
      let over = false, h = 0;
      const ask = () => call("/console/api/search?q=" + encodeURIComponent(q)).then((d) => {
        if (over) return;
        setS({q: q, got: d, err: ""});
        if (d.unread) h = setTimeout(ask, 1000);
      }, (e) => over || setS((x) => ({q: x.q, got: x.got, err: e.message})));
      h = setTimeout(ask, 150);
      return () => { over = true; clearTimeout(h); };
    }, [q, on, past, turn]);
    return {text: text, setText: setText, s: s, late: !!q && q !== s.q, again: useRef(() => setTurn((n) => n + 1)).current};
  }
  // the typed words marked in a name
  const lit = (name, words) => {
    const low = folded(name), list = folded(words).split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length), out = [];
    if (!list.length || low.length !== name.length) return name;
    const re = new RegExp(list.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
    let at = 0;
    for (let m = re.exec(low); m; m = re.exec(low)) { out.push(name.slice(at, m.index), <mark key={m.index}>{name.slice(m.index, re.lastIndex)}</mark>); at = re.lastIndex; }
    return out.concat(name.slice(at));
  };
  const dayAt = (iso) => handedAt(iso).split(", ")[0];  // the time today, the day before that

  // The jobs no tab has open, one row each, newest first. Asked for while Past is open: when it opens and when their number changes.
  const PastList = React.memo(function PastList(p) {
    const [got, setGot] = useState({jobs: null, err: ""}), [turn, setTurn] = useState(0);
    useEffect(() => {
      if (!p.on) return;
      let over = false;
      call("/console/api/past").then((d) => over || setGot({jobs: d.jobs, err: ""}), (e) => over || setGot((g) => ({jobs: g.jobs, err: e.message})));
      return () => { over = true; };
    }, [p.on, p.n, turn]);
    return <React.Fragment>
      {got.err ? <Failed err={got.err} onAgain={() => { setGot({jobs: got.jobs, err: ""}); setTurn(turn + 1); }} /> : null}
      {!got.err && !got.jobs ? railNote("Loading") : got.jobs && !got.jobs.length ? railNote("Nothing has closed yet") : null}
      {(got.jobs || []).map((j) => { const on = j.session_id === p.here, when = (j.parts > 1 ? j.parts + " parts, " : "") + "ended " + handedAt(j.end);
        return <button key={j.session_id} type="button" title={j.name + " · " + when} aria-current={on ? "true" : undefined} className={"hub-t3p-tab hub-nav-item cn-row cn-old" + (on ? " active" : "")} onClick={() => p.onOld(j.session_id, j.name)}>
          <span className="cn-row-n hub-nav-label">{j.name}</span><span className="cn-row-sub">{when}</span></button>; })}
    </React.Fragment>;
  });
  const railNote = (text) => <p className="cn-rail-note" role="status">{text}</p>;
  const Failed = (p) => <div className="cn-rail-note cn-past-err"><span className="cn-err" role="alert">{p.err}</span><button type="button" className="hub-btn" onClick={p.onAgain}>Try again</button></div>;

  // the tab a found job goes on in: the one with the matched conversation, else the one with its newest
  const tabOf = (tabs, job, hit) => [hit && hit.session_id, job.session_id].map((id) => id && tabs.find((t) => t.session_id === id)).find(Boolean);

  // What the box over the tab list finds, in place of the list: the open tabs first, by the names the list gives them, then the
  // closed jobs; by name or by what was said (his pick, past-search-look; everything and not only Past, his 2026-12-24 note).
  const Found = React.memo(function Found(p) {
    const f = p.find.s, ans = f.got, late = p.find.late, words = folded(p.find.text).split(/\s+/).filter(Boolean), seen = new Set(), open = [], shut = [];
    (ans ? ans.jobs : []).forEach((j) => { const t = tabOf(p.tabs, j, j.hits[0]); if (!t) shut.push(j); else if (!seen.has(t)) { seen.add(t); open.push([t, j]); } });
    // a tab is found by its name at once, also before its first message is saved
    p.tabs.forEach((t) => { const name = folded([titleOf(t), topicOf(t), cleanLabel(t.label)].join(" ")); if (!seen.has(t) && words.every((w) => name.indexOf(w) >= 0)) open.push([t, null]); });
    const row = (key, name, on, sub, right, go) => <button key={key} type="button" title={name} aria-current={on ? "true" : undefined} className={"hub-t3p-tab hub-nav-item cn-row cn-hit" + (on ? " active" : "")} onClick={go}>
      <span className="cn-row-n hub-nav-label">{lit(name, p.find.text)}</span><span className="cn-hit-l">{sub}</span>{right}</button>;
    const many = (j) => j && j.n ? j.n + (j.n === 1 ? " match" : " matches") : "by name";
    const head = (name, sum) => <div className="hub-section-head cn-hits-h"><span className="hub-section-head-t">{name}</span><span className="hub-section-head-sum">{sum}</span></div>;
    const closed = ans ? ans.total - (ans.jobs.length - shut.length) : 0;
    return <div className={"cn-hits" + (late ? " is-late" : "")}>
      {f.err ? <Failed err={f.err} onAgain={p.find.again} /> : null}
      {ans && ans.unread ? railNote(<span className="cn-st is-working"><span className="cn-pip" /><span>{"Still reading, " + count(ans.unread, "conversation") + " to go"}</span></span>) : null}
      {ans && ans.failed ? railNote(count(ans.failed, "conversation") + " could not be read") : null}
      {!ans && !f.err && !open.length ? railNote("Searching") : ans && !open.length && !shut.length && !ans.unread && !late ? railNote("Nothing said or named like that in the last 14 days") : null}
      {open.length ? head("Open tabs", open.length) : null}
      {open.map(([t, j]) => row(idOf(t), titleOf(t), idOf(t) === p.open, many(j), <Status status={t.status} word={t.word} />, () => j ? p.onFound(j, f.q) : p.onPick(idOf(t), true)))}
      {shut.length ? head("Closed", closed) : null}
      {shut.map((j) => row(j.session_id, j.name, j.session_id === p.here, many(j), <em>{dayAt(j.n ? j.hits[0].at : j.end)}</em>, () => p.onFound(j, f.q)))}
      {closed > shut.length ? railNote(shut.length + " of " + closed + " shown, add a word to narrow it") : null}
    </div>;
  });

  // Over the conversation while he steps through a job's matches. w: {hits, i, total, words, err, gone, busy}
  function Bar(p) {
    const w = p.w, hit = w.hits[w.i], say = w.err || w.gone;
    const to = (d, name, icon, off) => <button type="button" className="hub-btn cn-round" aria-label={"The " + name + " match"} title={"The " + name + " match"} disabled={off} onClick={() => p.onStep(d)}><Icon d={icon} /></button>;
    return <div className="cn-bar" role="group" aria-label="Matches in this conversation">
      <b title={w.words}>{"\u201c" + w.words + "\u201d"}</b><span aria-live="polite">{w.i + 1 + " of " + w.total}</span>
      <em className={say ? "is-said" : undefined} role={say ? "status" : undefined}>{say || (hit.who === "you" ? "You, " : "Claude, ") + handedAt(hit.at)}</em>
      {to(1, "older", "older", w.i >= w.total - 1)}{to(-1, "newer", "newer", w.i <= 0)}
      {p.onNext ? <button type="button" className="hub-btn cn-bar-next" onClick={p.onNext}>Next conversation</button> : null}
    </div>;
  }

  // Clear: the program says which tabs at rest may close and why the others stay; one more press closes the ticked ones, one
  // after another. It is kept in Body, so closing goes on while he looks at a tab. onShut(pane, list): one of the list has closed.
  const CLEAR = {up: false, rows: null, others: 0, err: "", off: {}, said: {}, run: false};
  // what he wrote here and did not send: the program is told of it, but says only that it is on one of his devices
  const unsent = (t) => {
    const b = box(keyOf(t.pane));
    return b.text.trim() ? "text in its box" : b.files.length ? "a file in its box" : b.out.some((m) => m.state !== "sent") ? "a message is on its way" : "";
  };
  const mayClose = (s) => (s.rows || []).filter((t) => !t.stays && !s.said[t.pane]);
  function useClear(onShut) {
    const [s, setS] = useState(CLEAR), turn = useRef(0), halt = useRef(false);
    const put = (f) => setS((was) => Object.assign({}, was, f(was)));
    const look = () => {
      const mine = ++turn.current, mineStill = (f) => mine === turn.current && put(f);
      setS(Object.assign({}, CLEAR, {up: true}));
      call("/console/api/clear").then((d) => mineStill(() => {
        const tabs = d.tabs.map((t) => Object.assign({}, t, {stays: unsent(t) || t.stays}));
        return {rows: tabs.filter((t) => !t.stays).concat(tabs.filter((t) => t.stays)), others: d.working + d.waiting};
      }), (e) => mineStill(() => ({err: e.message})));
    };
    const press = () => {
      const list = mayClose(s).filter((t) => !s.off[t.pane]);
      const say = (t, word) => put((was) => ({said: Object.assign({}, was.said, {[t.pane]: word})}));
      const next = (i) => {
        if (i === list.length || halt.current) {  // all gone: the table goes too. Something left to read: it stays
          put((was) => ({run: false, up: was.up && (halt.current || Object.keys(was.said).some((k) => was.said[k] !== "Closed"))}));
          return;
        }
        const t = list[i], why = unsent(t);  // written since the list was made
        say(t, "Closing");
        (why ? Promise.reject(new Error(why)) : call("/console/api/tab/" + encodeURIComponent(t.pane) + "/close", {session_id: t.session_id, ends: [], clear: true}))
          .then(() => { say(t, "Closed"); onShut(t.pane, list); }, (e) => say(t, "Not closed: " + e.message)).then(() => next(i + 1));
      };
      halt.current = false;
      put(() => ({run: true}));
      next(0);
    };
    const hide = () => put(() => ({up: false}));
    return {s: s, look: look, press: press, hide: hide, show: () => s.run ? put(() => ({up: true})) : look(),
      tick: (pane) => put((was) => ({off: Object.assign({}, was.off, {[pane]: !was.off[pane]})})),
      leave: () => { if (s.run) halt.current = true; else hide(); }};
  }

  function ClearTable(p) {
    const c = p.c, s = c.s, free = mayClose(s), n = free.filter((t) => !s.off[t.pane]).length, begun = Object.keys(s.said).length > 0;
    const head = useRef(null), leave = useRef(null);
    leave.current = c.leave;
    useEffect(() => {
      const key = (e) => { if (e.key === "Escape" && !e.defaultPrevented) leave.current(); };
      head.current.focus();
      document.addEventListener("keydown", key);
      return () => {
        document.removeEventListener("keydown", key);
        setTimeout(() => { const b = document.querySelector(".cn-clear"); if (b && document.activeElement === document.body) b.focus(); }, 0);  // after the phone's list is back
      };
    }, []);
    return <section className="cn-clr" aria-labelledby="cnClr">
      <h1 id="cnClr" ref={head} tabIndex={-1}>Clear finished and idle tabs</h1>
      {s.err ? <div className="cn-noopen" role="alert"><p className="cn-err">{s.err}</p><button type="button" className="hub-btn" onClick={c.look}>Try again</button></div>
        : !s.rows ? <p className="cn-clr-note" role="status">Looking at each tab</p>
        : !s.rows.length ? <p className="cn-clr-note">No tab is finished or idle</p>
        : <div className="cn-clr-list">{s.rows.map((t) => {
          const may = free.indexOf(t) >= 0, said = s.said[t.pane], name = t.job || t.topic || "New tab", Row = may ? "label" : "div";
          return <Row key={t.pane} data-pane={t.pane} className={"hub-check-row cn-tr" + (t.stays || said && said.indexOf("Not") === 0 ? " is-stay" : said === "Closed" ? " is-shut" : "")}>
            {may ? <input type="checkbox" checked={!s.off[t.pane]} disabled={s.run} onChange={() => c.tick(t.pane)} /> : <i aria-hidden="true" />}
            <b title={name}>{name}</b><span className="cn-tr-t" title={t.topic}>{t.topic === name ? "" : t.topic}</span><Status status={t.status} />
            <em>{said || (t.stays ? "Stays: " + t.stays : s.off[t.pane] ? "Stays: you unticked it" : "Closes")}</em></Row>; })}</div>}
      {s.others ? <p className="cn-clr-note">{s.others === 1 ? "1 tab is working or waiting on you and stays open." : s.others + " tabs are working or waiting on you and stay open."}</p> : null}
      <div className="cn-clr-foot"><button type="button" className="hub-btn" onClick={c.leave}>{s.run ? "Stop" : begun && !n ? "Done" : "Cancel"}</button>
        {begun && !free.length && !s.run ? null : <button type="button" className="hub-btn hub-btn--accent cn-clr-go" disabled={s.run || !n} onClick={c.press}>
          {s.run ? "Closing" : n ? "Close " + count(n, "tab") : !s.rows || free.length ? "None ticked" : "Nothing to close"}</button>}</div>
    </section>;
  }

  // One row per job: an earlier tab of it that rests stands behind the row of the later one.
  function Rail(p) {
    const head = useRef(null), box = useRef(null), panes = new Set(p.tabs.map((t) => t.pane)), behind = {};
    const rows = p.tabs.filter((t) => { if (!t.later || !panes.has(t.later) || !resting(t)) return true; (behind[t.later] = behind[t.later] || []).push(t); return false; });
    const waiting = p.tabs.filter((t) => t.status === "waiting on you").length, rest = p.tabs.filter(resting).length;
    return <nav className="hub-nav-rail" aria-label="Claude tabs">
      <div className="cn-two"><button type="button" className="hub-btn hub-btn--accent cn-new" onClick={p.onNew}>New tab</button>
        <button type="button" className="hub-btn cn-clear" title={count(rest, "tab") + " finished or idle"} aria-expanded={p.clearing} disabled={!rest && !p.clearing} onClick={p.onClear}>{"Clear" + (rest ? " " + rest : "")}</button></div>
      <div className="cn-find-w"><input type="search" className="cn-find" ref={box} placeholder="Search all chats" aria-label="Search all chats" maxLength={200} value={p.find.text} onChange={(e) => p.onText(e.target.value)} />
        {p.find.text ? <button type="button" className="hub-btn cn-find-x" aria-label="Clear the search" title="Clear the search" onClick={() => { p.onText(""); box.current.focus(); }}><Icon d="clear" /></button> : null}</div>
      {p.on ? null : <p className="cn-err cn-rail-note" role="status">not connected</p>}
      {p.find.text.trim() ? <Found tabs={p.tabs} open={p.open} here={p.here} find={p.find} onFound={p.onFound} onPick={p.onPick} /> : <React.Fragment>
      {p.shelf ? <button type="button" className="hub-btn cn-fold cn-live-h2" onClick={() => { head.current.focus(); p.onShelf(false); }}><Icon d="chev" /><b>Live</b><em>{count(p.tabs.length, "tab") + (waiting ? ", " + waiting + " waiting" : "")}</em></button> : null}
      {p.loaded && p.on && !p.shelf && !p.tabs.length ? <p className="cn-rail-note">No Claude tabs are open</p> : null}
      {p.shelf ? null : rows.map((t) => { const name = titleOf(t), topic = topicOf(t), label = cleanLabel(t.label), k = idOf(t), kin = behind[t.pane] || [];
        const on = k === p.open || kin.some((x) => idOf(x) === p.open);
        return <button key={k} type="button" data-pane={t.pane} className={"hub-t3p-tab hub-nav-item cn-row " + kind(t.status) + (on ? " active" : "")} aria-current={on ? "true" : undefined}
          title={[name, topic, label].filter((x, i, a) => x && a.indexOf(x) === i).join(" · ")} onClick={() => p.onPick(k)}>
          <span className="cn-row-n hub-nav-label">{name}</span>
          <Status status={t.status} word={t.word} /><Since tab={t} />
          {t.status === "waiting on you" ? <span className="cn-row-ask">{wants(t)}</span> : null}
          {kin.length ? <span className="cn-row-sub">{count(kin.length, "earlier tab") + " open"}</span> : null}
        </button>; })}
      <div className="cn-past">
        <button type="button" ref={head} className="hub-btn cn-fold cn-past-h" aria-expanded={p.shelf} onClick={() => p.onShelf(!p.shelf)}><Icon d="chev" /><b>Past</b>{p.past === null || p.past === undefined ? null : <em>{p.past}</em>}</button>
        {p.shelf ? <PastList n={p.past} on={p.on} here={p.here} onOld={p.onOld} /> : null}
      </div></React.Fragment>}
    </nav>;
  }

  // What the page needs to show a closed conversation: {tab, view, err}, a row and a view like a live tab's with nothing in
  // them to answer. Its messages are not here: they come page by page, like the older ones of a live tab.
  function usePast(old, tabs) {
    const id = old && old.id, [got, setGot] = useState({}), [turn, setTurn] = useState(0);
    useEffect(() => {
      setGot({});
      if (!id) return;
      let over = false;
      call("/console/api/past/" + encodeURIComponent(id)).then((d) => { if (over) return; dropOlder(id); setGot({id: id, d: d}); }, (e) => over || setGot({id: id, err: e.message}));
      return () => { over = true; };
    }, [id, turn]);
    const now = got.id === id ? got : {}, d = now.d;
    // which parts are open follows the live tabs: one can close, or be opened again, while he reads
    const at = (x) => (tabs.find((t) => t.session_id === x.session_id) || {}).pane || null, open = d ? d.parts.map(at).join() : "";
    const view = useMemo(() => d ? Object.assign({}, BLANK, {pane: "", session_id: id, closed: true, parts: d.parts.map((x) => Object.assign({}, x, {pane: at(x)})), at: d.at, live_text: true}) : null, [d, open]);
    if (!id) return null;
    return {tab: {pane: "", session_id: id, topic: d ? d.name : old.name || "Past conversation", label: "", status: "closed", perm: [], bg: [], cwd: d ? d.cwd : null},
      view: view, end: d ? d.end : null, err: now.err || "", again: () => setTurn(turn + 1)};
  }

  const atBottom = (sc) => sc.scrollHeight - sc.scrollTop - sc.clientHeight < 48;

  const BLANK = {cards: [], draft: [], live: [], outcomes: {}, answered: null, unsure: false};
  const NEAR = 600;  // px above the top of the thread at which the next page is asked for

  // The words of a search in one message, marked where they stand through the browser's own highlights, which change no text.
  // Folded as said.fold does. A word the drawing split, or a browser without highlights: the message itself is marked (data-found).
  const folded = (s) => s.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');
  const unmark = () => { if (window.CSS && CSS.highlights) CSS.highlights.delete("cn-found"); document.querySelectorAll("[data-found]").forEach((e) => e.removeAttribute("data-found")); };
  function markWords(el, words) {
    const list = folded(words).split(/\s+/).filter(Boolean), hits = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      const s = folded(t.data);
      if (s.length !== t.data.length || t.parentElement.closest(".cn-at, .cn-more")) continue;
      list.forEach((w) => { for (let i = s.indexOf(w); i >= 0; i = s.indexOf(w, i + w.length)) { const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + w.length); if (r.getClientRects().length) hits.push(r); } });
    }
    unmark();
    if (!hits.length || !window.CSS || !CSS.highlights || !window.Highlight) { el.setAttribute("data-found", ""); return el; }
    hits.sort((a, b) => a.compareBoundaryPoints(Range.START_TO_START, b));
    CSS.highlights.set("cn-found", new window.Highlight(...hits));
    return hits[0];
  }

  function Pane(p) {
    const tab = p.tab, made = p.made, v = tab ? p.view : null;
    const sid = tab ? tab.session_id : "", key = v ? v.pane + "|" + v.session_id : "";
    const out = useBox(p.k, "out");
    const stick = useRef(true);
    const listRef = useRef(null);
    const [plan, setPlan] = useState(false);
    const [closing, setClosing] = useState(false);  // the first Close click asks; the second sends
    const [closeErr, setCloseErr] = useState("");
    const permN = tab && tab.perm ? tab.perm.length : 0;
    const scroller = () => {
      const el = listRef.current;
      if (el && el.scrollHeight > el.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) return el;
      return document.scrollingElement || document.documentElement;
    };
    // a line opened over the message box takes room from the thread: at its end, he stays at its end
    const keep = useRef((draw) => { const sc = scroller(), end = atBottom(sc); ReactDOM.flushSync(draw); if (end) sc.scrollTop = sc.scrollHeight; }).current;
    useEffect(() => { stick.current = true; setPlan(false); setClosing(false); setCloseErr(""); }, [p.k, sid]);
    useEffect(() => { if (!closing) return; const h = setTimeout(() => setClosing(false), 4000); return () => clearTimeout(h); }, [closing]);
    const past = p.past;  // a closed conversation: all of it is pages, under its plain session id
    const own = past ? sid : sid + "|tab", got = useOlder(own, past ? null : v), old = got.run ? got : v && v.start > 0 ? {more: true, busy: false, err: "", cards: got.cards} : got;
    const m = useMemo(() => model(v ? old.cards.concat(v.cards) : []), [v && v.cards, old.cards]);
    // read before the new content is on screen: follow it only when he is at the bottom
    const shown = useRef("");
    if (shown.current === key && !p.hidden) stick.current = stick.current === "sent" || atBottom(scroller());
    const aim = p.aim && p.aim.k === p.k ? p.aim : null, aiming = useRef(null);  // the message he pressed in a search, until it is reached or he moves on
    useLayoutEffect(() => { if (v && !past) settle(p.k, v); }, [v, out]);
    useLayoutEffect(() => {
      shown.current = key;
      if (!stick.current) return;
      const sc = scroller();
      sc.scrollTop = sc.scrollHeight;
      stick.current = true;
    }, [v, key, permN, out]);
    // where the thread's first line shows: the phone scrolls the document, under the top bar
    const edge = (sc) => sc === listRef.current ? sc.getBoundingClientRect().top : Math.max(0, document.querySelector(".topbar").getBoundingClientRect().bottom);
    const each = (sel) => Array.from(listRef.current ? listRef.current.querySelectorAll(sel) : []);
    const end = useRef(true), last = useRef(0), going = useRef(null), now = useRef(null);  // last: the scroll place at the last look
    const ends = {};  // when each closed conversation on this screen ended
    if (past) ends[sid] = past.end;
    if (v && v.parts) v.parts.forEach((x) => { ends[x.session_id] = x.end; });
    now.current = {v: past ? null : v, own: own, go: p.onGo, ends: ends, up: !!v, sid: sid, parts: (v && v.parts) || [], aimed: p.onAimed};
    // a part read before it went on in a tab again is read anew, but never while he may be reading it
    useLayoutEffect(() => { Object.keys(ends).forEach((id) => { const o = olderOf(id); if (o.run && o.end !== ends[id]) dropOlder(id); }); }, [key, Object.keys(ends).join()]);
    // the functions below are made once and read what changes from now
    const at = useRef(null);
    if (!at.current) {
      const more = (id) => { const n = now.current; loadOlder(id, id === n.own ? n.v : null, n.ends[id]); };
      const near = () => {
        if (aiming.current) return;  // on the way to a message nothing else is loaded
        const sc = scroller(), top = edge(sc);
        if (window.matchMedia(PHONE).matches) return;  // the phone: Tabs and the job's line scroll with the thread, so loading by itself would push them out of reach; the button does it
        const el = each("[data-more]").find((e) => { const r = e.getBoundingClientRect(); return r.height && r.bottom > top - NEAR && r.top < top + sc.clientHeight; });
        if (el) more(el.getAttribute("data-more"));
      };
      const mark = () => {
        const top = edge(scroller()) + 60, all = each("[data-part]");
        const on = all.filter((e) => e.getBoundingClientRect().top <= top).pop() || all[0];
        setSpot(on ? on.getAttribute("data-part") : "");
      };
      const look = () => {
        const sc = scroller(), up = sc.scrollTop < last.current;
        end.current = atBottom(sc); last.current = sc.scrollTop;
        mark();
        if (up) near();
      };
      const go = (id) => {
        const sc = scroller(), el = each("[data-part]").find((e) => e.getAttribute("data-part") === id);
        if (id && el) sc.scrollTop += el.getBoundingClientRect().top - edge(sc) - 12; else sc.scrollTop = sc.scrollHeight;
        end.current = !id; last.current = sc.scrollTop;
        mark();
        return sc.scrollTop;
      };
      // Back to the message he pressed: one page after another until it is drawn, then its word a third of the way down.
      // Pages dropped on the way (slide) are begun again once.
      let holding = false;
      const step = () => {
        const n = now.current, a = aiming.current;
        if (!a || !n.up || holding) return;
        const mine = a.sid === n.sid, id = mine ? n.own : a.sid, o = olderOf(id), name = a.sid + ":" + a.key;
        const done = (found) => { aiming.current = null; n.aimed(a.n, found); };
        const el = each("[data-card]").find((e) => e.getAttribute("data-card") === name);
        if (el) {
          const fold = el.querySelector('.cn-more[aria-expanded="false"]');
          if (fold) ReactDOM.flushSync(() => fold.click());
          const sc = scroller(), top = edge(sc), high = (sc === listRef.current ? sc.getBoundingClientRect().bottom : window.innerHeight) - top;
          sc.scrollTop += markWords(el, a.words).getBoundingClientRect().top - top - high / 3;
          stick.current = end.current = false; last.current = sc.scrollTop;
          mark(); done(true);
          return;
        }
        if (a.run && o.run !== a.run) { if (a.over) { done(null); return; } a.over = true; }
        a.run = o.run || null;
        if (o.busy) return;
        if (o.err) {  // Earlier shows the reason and Try again: there he has to look
          const e = a.err !== o && each(".cn-older .cn-err")[0];
          a.err = o;
          if (e) { stick.current = end.current = false; e.scrollIntoView({block: "center"}); }
          return;
        }
        if (o.run ? !o.more : mine ? !(n.v && n.v.start > 0) : !n.parts.some((x) => x.session_id === id)) { done(false); return; }
        more(id);
        a.run = olderOf(id).run;
      };
      const part = (x) => {
        aiming.current = null;
        if (x && x.pane) { now.current.go(x.pane); return; }
        const id = x ? x.session_id : "", asks = id && !olderOf(id).run;
        if (asks) ReactDOM.flushSync(() => more(id));
        const top = go(id);
        if (asks) going.current = {id: id, top: top};
      };
      // Older messages come in above: what he reads stays where it is on the screen. The first page of a part he just
      // pressed is gone to instead, unless he scrolled on.
      const hold = (draw, id) => {
        const list = listRef.current;
        if (!list || !list.offsetParent) { draw(); return; }
        const sc = scroller(), top = edge(sc), g = going.current && going.current.id === id ? going.current : null, to = g && Math.abs(sc.scrollTop - g.top) < 2;
        const stay = !to && atBottom(sc), kids = list.firstElementChild.children, seen = [];
        if (g) going.current = null;
        for (let i = 0; i < kids.length && seen.length < 8 && !to && !stay; i++) {
          const r = kids[i].getBoundingClientRect();
          if (r.bottom > top && !kids[i].matches(".cn-older, .cn-handed, .cn-line")) seen.push([kids[i], r.top]);
        }
        holding = true;
        try { ReactDOM.flushSync(draw); } finally { holding = false; }
        if (to) { go(id); return; }
        const s = seen.find((x) => x[0].isConnected);
        if (stay) sc.scrollTop = sc.scrollHeight; else if (s) sc.scrollTop += s[0].getBoundingClientRect().top - s[1];
        last.current = sc.scrollTop;
        mark();
        if (aiming.current) step(); else near();
      };
      at.current = {more: more, near: near, mark: mark, look: look, part: part, hold: hold, step: step};
    }
    useEffect(() => { holdWith(at.current.hold); return () => holdWith((draw) => draw()); }, []);
    useEffect(() => { if (past && v) at.current.more(own); }, [key]);
    useEffect(() => { if (v && !p.hidden) { going.current = null; at.current.mark(); at.current.near(); } }, [key, p.hidden]);
    // what loads late (the pinned pages under the page, a font) or grows without a new state moves the end: follow it there
    useEffect(() => {
      const ro = new ResizeObserver(() => { const sc = scroller(); if (end.current) sc.scrollTop = sc.scrollHeight; });
      const list = listRef.current, look = at.current.look;
      if (!list) return;
      end.current = true;
      [document.body, list, list.firstElementChild].forEach((e) => e && ro.observe(e, {box: "border-box"}));
      const mine = () => { end.current = false; };  // what he opens himself stays where he clicked it
      const pull = (e) => { aiming.current = null; if (e.type === "touchmove" || e.deltaY < 0) at.current.near(); };  // at the very top nothing scrolls any more
      const keyed = (e) => { if (/^(Page(Up|Down)|Home|End|Arrow(Up|Down))$/.test(e.key) && !e.target.closest("input, textarea")) aiming.current = null; };
      window.addEventListener("scroll", look, {capture: true, passive: true});
      window.addEventListener("keydown", keyed);
      list.addEventListener("click", mine, true);
      list.addEventListener("wheel", pull, {passive: true});
      list.addEventListener("touchmove", pull, {passive: true});
      return () => { ro.disconnect(); window.removeEventListener("scroll", look, {capture: true}); window.removeEventListener("keydown", keyed); list.removeEventListener("click", mine, true); list.removeEventListener("wheel", pull); list.removeEventListener("touchmove", pull); };
    }, [p.k, !v]);
    // after every effect above that goes to the thread's end or drops pages
    useEffect(() => { aiming.current = aim ? Object.assign({run: null, over: false}, aim) : null; going.current = null; return unmark; }, [aim]);
    useEffect(() => { at.current.step(); });
    const onSend = (msg) => { aiming.current = null; stick.current = "sent"; send(p.k, sid, v, msg); };  // his own message is always brought into view

    const planSeen = useRef("");
    useEffect(() => {
      if (!v || !v.checklist || planSeen.current === key || window.matchMedia(PHONE).matches) return;
      planSeen.current = key;
      const cur = document.querySelector(".cn-plan-list > li.is-cur"), rail = cur ? cur.closest(".hub-detail-rail") : null;
      if (rail) rail.scrollTop += cur.getBoundingClientRect().top - rail.getBoundingClientRect().top - rail.clientHeight / 3;
    }, [key, v && v.checklist]);

    const back = <button type="button" className="hub-btn cn-back" aria-label="Back to the tab list" onClick={p.onBack}>Tabs</button>;
    const dials = <section className="cn-dials" aria-label="Plan limits, shared by every tab"><Dials limits={p.limits} /></section>;
    if (!tab) {
      return <React.Fragment><div className="hub-pane-head hub-t3p-head cn-head">{back}<div className="cn-title"><h1>{p.loaded ? "That tab has closed" : "Console"}</h1>
        <span className="hub-text-muted">{!p.on ? "not connected" : p.loaded ? "Pick another tab" : "Loading tabs"}</span></div></div>
        <div className="hub-split hub-t3p-split cn-split"><div /><div className="hub-t3p-side">{dials}</div></div></React.Fragment>;
    }
    const status = tab.status;
    const parts = v && v.parts && v.parts.length ? v.parts : null;
    const topic = topicOf(tab), title = titleOf(tab);
    const meta = [title === topic ? "" : topic, cleanLabel(tab.label), v && v.at ? "started " + (past ? handedAt(v.at) : fmtTime(v.at)) : ""].filter((x, i, a) => x && a.indexOf(x) === i).join(" · ");
    const close = () => {
      if (!closing) { setClosing(true); setCloseErr(""); return; }
      setClosing(false);
      call("/console/api/tab/" + encodeURIComponent(p.pane) + "/close", {session_id: sid, ends: tab.bg}).catch((e) => setCloseErr(e.message));
    };
    const lead = v ? null : past && past.err ? <div className="cn-noopen" role="alert"><p className="cn-err">{past.err}</p>
        <div className="hub-btn-row"><button type="button" className="hub-btn hub-btn--accent" onClick={past.again}>Try again</button></div></div>
      : !made ? <div className="cn-other">Loading the conversation</div>
      : made.err ? <div className="cn-noopen" role="alert"><p className="cn-err">{"This tab did not open: " + made.err}</p>
        <div className="hub-btn-row"><button type="button" className="hub-btn hub-btn--accent" onClick={() => openTab(p.k)}>Try again</button>
          <button type="button" className="hub-btn" onClick={p.onDrop}>{made.from ? "Back" : "Close tab"}</button></div></div>
      : <div className="cn-other" role="status">Claude is starting. Anything you send now goes in when it is up.</div>;
    return <React.Fragment>
      <div className="hub-pane-head hub-t3p-head cn-head">
        {back}
        <div className="cn-title"><h1>{title}</h1><span className="hub-text-muted cn-meta">{tab.cwd ? <Folder cwd={tab.cwd} /> : null}{meta ? <span className="cn-meta-t">{meta}</span> : null}{v && !v.live_text ? <span>live text is off in this tab</span> : null}</span></div>
        <span className="cn-head-r">
          {p.on ? past ? null : <React.Fragment><Status status={status} word={tab.word} /><Since tab={tab} /></React.Fragment> : <span className="cn-err" role="status">not connected</span>}
          {past ? null : <button type="button" className="hub-btn cn-plan-btn" aria-expanded={plan} onClick={() => setPlan(!plan)}>Checklist</button>}
          {closing && tab.bg.length ? <span className="cn-other cn-ends" title={tab.bg.join("\n")}>{"ends " + tab.bg.join(", ")}</span> : null}
          {closeErr ? <span className="cn-err" role="alert">{closeErr}</span> : null}
          {status === "finished" || status === "idle" ? <button type="button" className={"hub-btn cn-close" + (closing ? " hub-btn--danger" : "")} onClick={close}>{closing ? "Close this tab?" : "Close tab"}</button> : null}
        </span>
      </div>
      <div className={"hub-split hub-t3p-split cn-split" + (plan ? " is-plan-open" : "")}>
        <div className="hub-pane-col hub-t3p-list-col">
          <div className="hub-pane-list cn-list">
            {p.walk && aim ? <Bar w={p.walk} onStep={p.onStep} onNext={p.onNext} /> : null}
            {parts ? <JobCard key={key} phone parts={parts} job={tab.job} topic={topic} when={past ? handedAt(past.end) : ""} onPart={at.current.part} /> : null}
            <div className="cn-scroll" ref={listRef}>
              <Thread m={m} rest={past || resting(tab)} view={v || BLANK} out={out} perm={tab.perm} id={own} old={old} onPart={at.current.part} onMore={at.current.more} lead={lead} />
            </div>
            {past ? v ? <div className="cn-again"><span>{"Closed " + handedAt(past.end) + ". Read only."}</span><button type="button" className="hub-btn hub-btn--accent" onClick={() => p.onAgain({session_id: sid, name: topic})}>Open again</button></div> : null
              : <Composer key={p.k} k={p.k} tab={tab} live={(v || BLANK).live} box={v && v.box} view={v} keep={keep} topic={made ? "Claude" : topic} working={status === "working"}
              talked={v ? v.cards.some((e) => e.k === "claude" || e.k === "step") : !made} onSend={onSend} />}
          </div>
        </div>
        <div className="hub-t3p-side">
          <section className="hub-detail-rail"><div className="hub-detail-rail-inner hub-t3p-context">{parts ? <JobCard key={key} parts={parts} job={tab.job} topic={topic} when={past ? handedAt(past.end) : ""} onPart={at.current.part} /> : null}{past ? null : <Checklist plan={v && v.checklist} />}</div></section>
          {dials}
        </div>
      </div>
    </React.Fragment>;
  }

  const NONE = {tabs: [], stale: false, limits: null};

  function Body() {
    const [open, setOpen] = useState(readPane);  // the open tab's key: its pane, or our own for a tab opened here
    const [old, setOld] = useState(() => readPast() ? {id: readPast(), name: ""} : null);  // the closed conversation on screen, never beside an open tab
    const [shelf, setShelf] = useState(!!old);  // Past is open and stands where the live rows were
    const phone = useRef(window.matchMedia(PHONE).matches);
    const clear = useClear((pane, list) => setOpen((k) => {  // the open tab was cleared: on to the next one that stays
      if (!k || paneOf(k) !== pane) return k;
      const i = tabs.findIndex((t) => t.pane === pane), to = tabs.slice(i + 1).concat(tabs.slice(0, i)).find((t) => !list.some((x) => x.pane === t.pane));
      return to && !phone.current ? keyOf(to.pane) : null;
    }));
    const view = clear.s.up || open || old ? "tab" : "list";
    const picked = useRef(!!(open || old));
    const [aim, setAim] = useState(null), aims = useRef(0);  // the message a search goes to: {n, k: where, sid, key, words, job, hit}
    // the job he steps through, for as long as its aim stands: {id, aim, job, hits: newest first, as far as asked for, i, total, words, err, gone, busy}
    const [walked, setWalk] = useState(null), walk = walked && aim && walked.aim === aim.n ? walked : null;

    const makings = useMakings(), at = paneOf(open);
    const got = useStream(at), rail = got.rail || NONE, tabs = rail.tabs, loaded = !!got.rail, past = usePast(old, tabs), find = useFind(got.on, rail.past);
    const view1 = got.tab && got.tab.pane === at ? got.tab : null;

    // the first tab list opens the top tab on a wide screen; on a phone the list is the first screen
    useEffect(() => {
      if (!loaded || picked.current || phone.current || !tabs.length) return;
      picked.current = true;
      setOpen(tabs[0].pane);
    }, [loaded, tabs]);
    useEffect(() => { writePlace(at, old && old.id); }, [at, old]);
    // stay: a result of a search or a step in one, so its list stays and its aim stands
    const pick = useRef((k, stay) => { picked.current = true; clear.hide(); setOpen(k); setOld(null); if (stay !== true) { setShelf(false); setAim(null); find.setText(""); } }).current;
    const pickOld = useRef((id, name, stay) => { picked.current = true; if (stay !== true) setAim(null); clear.hide(); setOpen(null); setOld({id: id, name: name || ""}); setShelf(true); }).current;
    // the tab that has the message open, else the tab where its job goes on, else the closed job
    const aimAt = (job, hit, words) => {
      const t = tabOf(tabs, job, hit);
      if (t) pick(keyOf(t.pane), true); else pickOld(job.session_id, job.name, true);
      const n = ++aims.current;
      setWalk((w) => w && Object.assign({}, w, {aim: n}));
      setAim({n: n, k: t ? keyOf(t.pane) : job.session_id, sid: hit.session_id, key: hit.key, words: words, job: job, hit: hit});
    };
    const onAimed = (n, found) => { if (found !== true) setWalk((w) => w && w.aim === n ? Object.assign({}, w, {gone: found === null ? "Could not get back to it, press the result again" : "That message was taken back"}) : w); };
    const goHit = (w, i, more) => { setWalk(Object.assign({}, w, {i: i, err: "", gone: "", busy: false}, more)); aimAt(w.job, (more ? more.hits : w.hits)[i], w.words); };
    // a result: its newest match and the bar, or, found by name only, the conversation at its end
    const toFound = (job, words) => {
      if (job.n) { goHit({id: ++aims.current, job: job, hits: job.hits, total: job.n, words: words}, 0); return; }
      const t = tabs.find((x) => x.session_id === job.session_id);
      setAim(null);
      if (t) pick(keyOf(t.pane), true); else pickOld(job.session_id, job.name);
    };
    // d: 1 to the older match, -1 to the newer. The list holds only the newest, so the first step back asks for the rest.
    const step = (d) => {
      const w = walk, at = w.hits[w.i];
      if (w.busy) return;
      if (w.hits[w.i + d]) { goHit(w, w.i + d); return; }
      setWalk(Object.assign({}, w, {busy: true, err: ""}));
      const still = (then) => { const x = now.current.walk; if (x && x.id === w.id && x.busy) then(x); };
      call("/console/api/search?q=" + encodeURIComponent(w.words) + "&job=" + encodeURIComponent(w.job.session_id)).then((a) => still((x) => {
        const hits = a.jobs.length && a.jobs[0].hits.length ? a.jobs[0].hits : [at];
        let i = hits.findIndex((h) => h.session_id === at.session_id && h.key === at.key);
        if (i < 0) { i = hits.findIndex((h) => h.at < at.at); i = (i < 0 ? hits.length : i) - d; }  // it is gone since: from where it stood
        now.current.goHit(x, Math.max(0, Math.min(hits.length - 1, i + d)), {hits: hits, total: hits.length});
      }), (e) => still((x) => setWalk(Object.assign({}, x, {busy: false, err: e.message}))));
    };
    const rows = walk && find.s.got && find.s.q === walk.words ? find.s.got.jobs : [], stand = rows.findIndex((j) => walk && j.session_id === walk.job.session_id);
    const next = stand < 0 ? null : rows.slice(stand + 1).find((j) => j.n);
    const now = useRef(null);  // the list is drawn only when its own things change, an answer comes later: both use what holds then
    now.current = {walk: walk, goHit: goHit, toFound: toFound};
    const onFound = useRef((job, words) => now.current.toFound(job, words)).current;
    const onText = useRef((text) => { find.setText(text); setAim(null); }).current;
    useEffect(() => {  // a link to a tab or a closed conversation followed while the page is open: no reload happens, so open it here
      const go = () => { const to = readPane(), was = readPast(); if (was) pickOld(was); else if (to) pick(keyOf(to)); };
      window.addEventListener("hashchange", go);
      return () => window.removeEventListener("hashchange", go);
    }, []);
    useEffect(() => { document.body.setAttribute("data-cn-view", view); }, [view]);
    useEffect(() => { $("pane").setAttribute("data-react-mounted", "console"); }, []);

    const all = useMemo(() => Object.keys(makings).filter((k) => !makings[k].done && !tabs.some((t) => t.pane === makings[k].pane))
      .map((k) => madeRow(k, makings[k])).reverse().concat(tabs), [tabs, makings]);
    useEffect(() => { tabs.forEach((t) => { const k = keyOf(t.pane); if (k !== t.pane && !makings[k].done) came(k); }); }, [tabs, makings]);
    const tab = open ? all.find((t) => idOf(t) === open) || null : null;
    const waiting = tabs.filter((t) => t.status === "waiting on you").length;
    useEffect(() => { const t = old && tabs.find((x) => x.session_id === old.id); if (t && aim) aimAt(aim.job, aim.hit, aim.words); else if (t) pick(keyOf(t.pane)); }, [old, tabs]);  // it is open in a tab: that is where it goes on
    // on screen and ready to type before the press is over: a phone brings its keyboard up only for a focus made inside the tap
    // from: the closed conversation to open again; a phone's keyboard stays down for that, he comes to read first
    const make = (from) => {
      ReactDOM.flushSync(() => pick(openTab(null, from)));
      document.body.setAttribute("data-cn-view", "tab");
      const el = document.querySelector(".cn-compose textarea");
      if (el && !(from && phone.current)) el.focus();
    };
    const drop = () => { const from = makings[open].from; came(open); if (from) pickOld(from.session_id, from.name); else if (tabs.length && !phone.current) pick(idOf(tabs[0])); else back(); };
    const back = () => { setOpen(null); setOld(null); setAim(null); };
    const goTo = (pane) => pick(keyOf(pane));

    useEffect(() => { $("crumbSection").textContent = past ? past.tab.topic : tab ? titleOf(tab) : ""; });
    useEffect(() => {
      $("statusMsg").textContent = loaded ? "console · " + tabs.length + (tabs.length === 1 ? " tab" : " tabs") + " · " + waiting + " waiting on you" : "loading";
      const el = $("statusMeta");
      el.textContent = !got.on ? "not connected" : rail.stale ? "herdr not answering, showing the last list" : loaded ? "live" : "";
      el.classList.toggle("is-stale", !got.on || rail.stale);
    });

    return <React.Fragment>
      {ReactDOM.createPortal(<Rail tabs={all} open={open} past={rail.past} find={find} here={walk ? walk.job.session_id : old ? old.id : tab ? tab.session_id : null} onText={onText} onFound={onFound} shelf={shelf} loaded={loaded} on={got.on} onPick={pick} onNew={() => make()} onShelf={setShelf} onOld={pickOld} clearing={clear.s.up} onClear={clear.s.up ? clear.hide : clear.show} />, $("cnCol"))}
      {ReactDOM.createPortal(<Dials limits={rail.limits} />, $("cnLimits"))}
      {clear.s.up ? <ClearTable c={clear} /> : <Pane k={old ? old.id : open} pane={at} past={past} made={tab && tab.key ? makings[open] : null} tab={past ? past.tab : tab} view={past ? past.view : view1} on={got.on} hidden={view !== "tab" && phone.current} limits={rail.limits} loaded={loaded && got.pane === at} onBack={back} onDrop={drop} onGo={goTo} onAgain={make} aim={aim} onAimed={onAimed} walk={walk} onStep={step} onNext={next ? () => toFound(next, walk.words) : null} />}
    </React.Fragment>;
  }

  class Boundary extends Component {
    constructor(p) { super(p); this.state = {failed: false}; }
    static getDerivedStateFromError() { return {failed: true}; }
    componentDidCatch(e) { console.error("console body failed", e); }
    render() { return this.state.failed ? <div className="hub-error">page failed to load</div> : this.props.children; }
  }

  const host = $("pane");
  function App() { return <Boundary><Body /></Boundary>; }

  if (host) {
    ReactDOM.createRoot(host).render(<App />);
  }
  window.ConsoleUI.Md = Md;
})();
