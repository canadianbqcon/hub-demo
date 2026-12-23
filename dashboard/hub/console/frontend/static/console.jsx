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
  const { call, useStream, useBox, setBox, box, type, send, turn, confirm, upload, settle, newId, openTab, setMaking, came, useMakings, keyOf, paneOf } = window.ConsoleUI.stream;
  const $ = (id) => document.getElementById(id);

  const PHONE = "(max-width: 900px)";
  const VAULT_PREFIX = /^\/mnt\/c\/Demo Files\/01-Personal\/03-Projects\/(Obsidian Vault\/)?/;
  // a tab's status is a pip with its word, never a chip (his 2026-12-21 note)
  const kind = (status) => "is-" + status.split(" ")[0];
  // a working tab says which kind of work: thinking, writing or running
  const Status = (p) => <span className={"cn-st " + kind(p.status)}><span className="cn-pip" /><span className="cn-st-w">{p.status === "working" && p.word || p.status}</span></span>;
  // a clock redraws itself and nothing around it
  const useTick = (ms) => { const [, draw] = useState(0); useEffect(() => { const h = setInterval(() => draw((n) => n + 1), ms); return () => clearInterval(h); }, [ms]); };
  const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), two = (n) => String(n).padStart(2, "0");
    return h ? h + "h " + two(Math.floor(s / 60) % 60) + "m" : Math.floor(s / 60) + ":" + two(s % 60); };
  const Clock = (p) => { useTick(1000); return <span className="cn-time">{clock(Date.now() - p.since)}</span>; };
  // how long, on the two states that are going on; a finished or idle tab shows none (his pick on console-tab-list)
  const Since = (p) => p.tab.since && (p.tab.status === "working" || p.tab.status === "waiting on you") ? <Clock since={p.tab.since} /> : null;
  const count = (n, one) => n + " " + one + (n === 1 ? "" : "s");
  // what a waiting tab wants from him; none of the three counted means a prompt only its terminal shows
  const wants = (t) => {
    const perm = (t.perm || []).filter((r) => r.state === "open").length;
    return [perm ? count(perm, "permission request") : "", t.ask ? count(t.ask, "question") : "", t.workbench ? t.workbench + " on Workbench" : ""].filter(Boolean).join(", ") || "a prompt in the terminal";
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
  const readPane = () => new URLSearchParams(location.hash.slice(1)).get("pane") || new URLSearchParams(location.search).get("pane") || null;
  const writePane = (pane) => {
    const p = new URLSearchParams(location.search);
    p.delete("pane");
    const q = p.toString();
    history.replaceState(null, "", location.pathname + (q ? "?" + q : "") + (pane ? "#pane=" + encodeURIComponent(pane) : ""));
  };

  // a step's description is the model's own, or the first 80 characters of its input as JSON
  const stepDesc = (s) => {
    let d = String(s.desc == null ? "" : s.desc);
    if (d.charAt(0) === "{") {
      const m = /"(?:file_path|command|pattern|path|url|query|description|prompt)":\s*"((?:[^"\\]|\\.)*)/.exec(d);
      d = m ? m[1].replace(/\\n/g, " ").replace(/\\"/g, '"') : "";
    }
    return d.replace(VAULT_PREFIX, "");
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
      if (HUB_HOST.test(p.host) || p.host === location.host) return {href: p.pathname + p.search + p.hash, same: true};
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
  // reply vanish are off: HTML and link definitions stay as typed, a backslash stays in a path, and * or _ inside a word,
  // a path or a sum is itself (src/**/x, 2**3, __init__).

  const beforeRun = (src, all) => { let i = all.length - src.length; while (i > 0 && all[i - 1] === "*") i--; return i ? all[i - 1] : ""; };
  const MD = new window.marked.Marked({tokenizer: {
    html() {}, tag() {}, def() {}, lheading() {},
    escape(src) { return /^\\[*_\x60~[\]|<>#]/.test(src) ? false : undefined; },
    emStrong(src, all) { return src[0] === "_" || /^\*\./.test(src) || /[A-Za-z0-9/\\]/.test(beforeRun(src, all)) ? undefined : false; },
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
    try { return spans(MD.Lexer.lexInline(s, MD.defaults), k); } catch (_e) { return [s]; }  // nested too deep to read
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
      case "code": return <pre key={k} className="cn-code" data-lang={(t.lang || "").split(/\s/)[0] || undefined}><code>{t.text}</code></pre>;
      case "heading": { const H = t.depth > 2 ? "h3" : "h2"; return <H key={k} className={"cn-h cn-h" + t.depth}>{spans(t.tokens, k)}</H>; }  // h1 is the page's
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
    try { ts = MD.lexer(text); } catch (_e) { ts = [{type: "raw", raw: text, text: text}]; }  // nested too deep to read
    return <div className="cn-md">{ts.map((t, i) => <Block key={i} t={t} />)}</div>;
  });

  // ── report cards: the server cuts the reply (report.split_report) and parses its asks; nothing is parsed here ──

  const quiet = (s) => { const t = String(s || "").trim(); return !t || /^none\.?$/i.test(t); };

  const plain = (s) => String(s).replace(/(?<![\w/\\*])\*\*(\S(?:.*?\S)?)\*\*/g, "$1");  // report.py's BOLD
  const firstUrl = (s) => { let u = ""; MD.walkTokens(MD.lexer(s), (t) => { if (!u && t.type === "link") u = t.href; }); return u; };

  const HEADED = /^\*\*(.+?)\*\*\s*([\s\S]*)$/;

  // a Workbench wait is answered on Workbench: a link row, never buttons (the server drops it from its items)
  function WbRow(p) {
    const m = HEADED.exec(p.it.t), title = m ? m[1] : p.it.t;
    const li = linkInfo(firstUrl(m ? m[2] : "")) || {href: "/workbench?panel=1", same: true};
    return <div className="cn-q cn-q-wb"><div className="hub-text-act">
      <span className="cn-q-t">{plain(title).replace(/\.$/, "")}</span>
      {li.same ? <a className="hub-link-chip" href={li.href}>open Workbench</a>
        : <a className="hub-link-chip" href={li.href} target="_blank" rel="noopener noreferrer">open Workbench ↗</a>}
    </div></div>;
  }

  // it is one of the server's parse_report items, the same parse the answer route checks the choices against
  function Question(p) {
    const it = p.it, m = HEADED.exec(it.text), title = it.title;
    const plan = /^Add to planner\?/i.test(title) && it.picks.length === 3, pick = it.picks.length > 0 && !plan;
    // a bare "Add to planner?" takes its first sentence into the title (report.py), so it is not said again below
    const all = m ? m[2] : "", said = plan ? title.replace(/^Add to planner\?\s*/i, "") : "";
    const rest = said && all.indexOf(said) === 0 ? all.slice(said.length).trim() : all;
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
      <div className="cn-q-t">{plain(title)}</div>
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
    const no = !o ? "" : o.state === "boxed" ? "Not sent: your answers are in the terminal's box" : o.state === "refused" || o.state === "failed" ? o.error || "the tab refused the answers" : "";
    useEffect(() => { if (no) { setErr(no); setState(""); } }, [no]);  // refused after all: his picks are still here
    const r = p.report, items = p.items || [];
    if (!r) return <Md text={p.text} />;
    const onChoice = (i, patch) => setCh((prev) => {
      const next = {}, cur = prev[i] || {};
      Object.keys(prev).forEach((k) => { next[k] = prev[k]; });
      next[i] = {pick: "pick" in patch ? patch.pick : cur.pick, verdict: "verdict" in patch ? patch.verdict : cur.verdict, note: "note" in patch ? patch.note : cur.note};
      return next;
    });
    const rows = items.map((it, i) => <Question key={"q" + i} it={it} n={i} live={p.live} choice={ch[i]} onChoice={onChoice} locked={state !== ""} />)
      .concat((r.wb || []).map((t, x) => <WbRow key={"w" + x} it={{t: t}} />));
    const asks = items.length;
    const touched = Object.keys(ch).some((k) => ch[k].pick != null || ch[k].verdict || (ch[k].note || "").trim());
    const sendAnswers = () => {
      const choices = [];
      for (let i = 0; i < asks; i++) {
        const c = ch[i] || {};
        choices.push({pick: c.pick == null ? null : c.pick, verdict: c.verdict || null, note: c.note || ""});
      }
      const id = newId();
      setErr(""); setState("sending");
      call("/console/api/tab/" + encodeURIComponent(p.pane) + "/report", {session_id: p.sid, client_id: id, report_id: p.reportId, choices: choices}).then(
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

  const Step = React.memo(function Step(p) {
    const s = p.s, r = p.res;
    const [open, setOpen] = useState(false);
    const state = r ? (r.err ? "failed" : "done") : p.live ? "running" : "no result";
    return <details className="cn-step" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="cn-step-tool">{s.tool}</span>
        <span className="cn-step-d">{stepDesc(s)}</span>
        <span className={"cn-step-st " + (state === "done" ? "is-ok" : state === "failed" ? "is-err" : "")}>{state}</span>
        {!r && p.live && p.on ? <Clock since={Date.parse(s.at)} /> : null}
      </summary>
      {open && r && r.out ? <pre className="cn-step-out">{r.out}</pre> : null}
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
      <summary><span className="cn-run-n">{n + " step" + (n > 1 ? "s" : "")}</span><span className="cn-run-sum">{sum}</span></summary>
      {open ? p.steps.map((s, x) => <Step key={s.id || x} s={s} res={p.res[s.id]} live={p.live} on={!!p.busy && p.busy.indexOf(s.id) >= 0} />) : null}
    </details>;
  }, sameRun);

  const LONG = 1500;
  // a message on its way is a new object at each draw, so its parts are compared
  const sameYou = (a, b) => a.e.text === b.e.text && a.e.imgs === b.e.imgs && a.e.at === b.e.at && a.state === b.state && !a.last === !b.last && a.files === b.files;
  const You = React.memo(function You(p) {
    const [all, setAll] = useState(false);
    const e = p.e, long = e.text.length > LONG && !all;
    return <div className={"cn-you" + (p.state ? " is-out" : "")}>
      <div className="cn-bubble">
        {e.text ? <Md text={long ? e.text.slice(0, 1200) + "…" : e.text} /> : null}
        {e.text.length > LONG ? <button type="button" className="hub-link-chip cn-more" onClick={() => setAll(!all)}>{all ? "Show less" : "Show all (" + e.text.length + " characters)"}</button> : null}
        {p.files && p.files.length ? <span className="cn-imgs">{p.files.map((f) => <span key={f.key} className="hub-tag">{f.name}</span>)}</span> : null}
        {e.imgs ? <span className="cn-imgs">{Array.from({length: e.imgs}).map((_x, i) => <span key={i} className="hub-tag">image</span>)}</span> : null}
      </div>
      <span className="cn-at">{p.state || (p.last ? "Delivered " : "") + fmtTime(e.at)}</span>
    </div>;
  }, sameYou);

  // the items of a conversation: each step run folded; a result joins its step by id and never breaks a run
  function model(events) {
    const res = {}, items = [];
    let run = null, lastClaude = -1, youAfter = false;
    events.forEach((e, i) => {
      if (e.k === "result") { res[e.id] = e; return; }
      if (e.k === "step") {
        if (!run) { run = {t: "run", steps: [], key: "r" + e.key}; items.push(run); }
        run.steps.push(e);
        return;
      }
      run = null;
      if (e.k === "claude") { lastClaude = items.length; youAfter = false; }
      if (e.k === "you" && !e.slash) youAfter = true;  // a slash command answers nothing by itself (live.turn_report)
      items.push({t: e.k, e: e, key: "e" + e.key});
    });
    // the questions this turn holds: the newest reply's, else the reply above it (a Stop-hook retry ends quiet)
    let live = youAfter ? -1 : lastClaude;
    for (let j = live; j >= 0 && items[j].t !== "you"; j--) {
      if (items[j].t === "claude" && (items[j].e.items || []).length) { live = j; break; }
    }
    return {items: items, res: res, live: live};
  }

  // Text being written: the same Markdown as a finished reply, read again as it grows, a mark after the newest word.
  const Draft = (p) => <div className={"cn-claude cn-draft" + (p.last ? " is-last" : "")}><Md text={p.text} /></div>;

  // The messages of the tab this one was handed from (his ask, 2026-12-22): the newest older tab comes by itself, a
  // button loads the one before it. Kept per conversation while the page is open, so a tab switch asks nothing again.
  // An answer that came too early to tell is asked for again with his next message. said: how many of his are on screen.
  const olds = {}, NO_OLD = {list: [], more: false, busy: false, err: ""};
  function useOld(pane, sid, id, said) {
    const [, draw] = useState(0);
    const load = () => {
      const put = (patch) => { olds[id] = Object.assign({}, olds[id], patch); draw((n) => n + 1); };
      const had = (olds[id] || NO_OLD).list;
      if (olds[id] && olds[id].busy) return;
      put({list: had, busy: true, err: ""});
      call("/console/api/tab/" + encodeURIComponent(pane) + "/before?session_id=" + encodeURIComponent(sid) + "&back=" + (had.length + 1)).then(
        (d) => put({list: d.before ? [d.before].concat(had) : had, more: !!d.before && d.before.more, busy: false, early: d.early ? said : -1}),
        (e) => put({busy: false, err: e.message, early: olds[id].early >= 0 ? said : -1}));  // the button, or his next message, asks again
    };
    const o = olds[id];
    useEffect(() => { if (id && (!o || (!o.busy && o.early >= 0 && o.early !== said))) load(); }, [id, said, o && o.busy]);
    return [o || NO_OLD, load];
  }

  const handedAt = (iso) => {
    const d = new Date(iso);
    if (!iso || isNaN(d.getTime())) return "";
    return (d.toDateString() === new Date().toDateString() ? "" : d.toLocaleDateString([], {month: "short", day: "numeric"}) + ", ") + fmtTime(iso);
  };

  // one older conversation, nothing in it to answer, and the line where it was handed on
  const Old = React.memo(function Old(p) {
    const b = p.b, m = useMemo(() => model(b.cards), [b]);
    return <React.Fragment>
      {b.mine.map((e) => <You key={e.key} e={e} />)}
      {b.truncated ? <div className="cn-other cn-older">Claude's earlier replies are not shown</div> : null}
      {m.items.map((it) => it.t === "run" ? <Run key={it.key} steps={it.steps} res={m.res} />
        : it.t === "you" ? <You key={it.key} e={it.e} />
        : it.t === "claude" ? <div key={it.key} className="cn-claude"><ClaudeBody text={it.e.text} items={it.e.items} report={it.e.report} /></div>
        : <div key={it.key} className="cn-other">{it.e.text}</div>)}
      <div className="cn-handed" role="separator"><span title={b.file}>{["Handed off", handedAt(b.at)].filter(Boolean).join(" ") + " · " + b.file.split("/").pop()}</span></div>
    </React.Fragment>;
  });

  function Thread(p) {
    const m = p.m, v = p.view, old = p.old, busy = v.live.filter((r) => r.type === "turn").map((r) => r.id).join(" ");
    const now = p.rest ? -1 : m.items.reduce((n, it, x) => it.t === "you" ? n : x, -1);  // what he typed meanwhile ends no step
    return <div className="cn-thread">
      {old.more || old.err ? <div className="cn-older"><button type="button" className="hub-btn cn-load" disabled={old.busy} onClick={p.onOld}>{old.busy ? "Loading" : "Load earlier messages"}</button>
        {old.err ? <span className="cn-err" role="alert">{old.err}</span> : null}</div> : null}
      {old.list.map((b) => <Old key={b.session_id} b={b} />)}
      {v.truncated ? <div className="cn-other cn-older">older messages are in the terminal</div> : null}
      {m.items.map((it, x) => { const id = it.t === "claude" ? String(it.e.off) : "", said = !!id && v.answered === id;
        return it.t === "run" ? <Run key={it.key} steps={it.steps} res={m.res} live={x === now} busy={x === now ? busy : ""} />
          : it.t === "you" ? <You key={it.key} e={it.e} last={x === m.items.length - 1 && !v.draft.length && !p.out.length} />
          : id ? <div key={it.key} className="cn-claude"><ClaudeBody text={it.e.text} items={it.e.items} report={it.e.report} live={x === m.live && !said} answered={x === m.live && said} unsure={x === m.live && said && v.unsure} pane={v.pane} sid={v.session_id} reportId={id} outcomes={x === m.live ? v.outcomes : null} /></div>
          : <div key={it.key} className="cn-other">{it.e.text}</div>; })}
      {v.draft.map((d, i) => <Draft key={d.key} text={d.text} last={i === v.draft.length - 1} />)}
      {p.lead}
      {p.out.map((o) => <You key={o.id} e={{text: o.text, imgs: 0}} files={o.files} state={o.word} />)}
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
    return <div className="hub-t3p-card hub-plate-card cn-perm" data-perm={r.id}>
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
    hand: "M6.5 3H3.8v10h2.7M7 8h6M10.5 5.5L13 8l-2.5 2.5", clear: "M4 4l8 8M12 4l-8 8", plus: "M8 3v10M3 8h10", up: "M8 13V3.5M3.8 7.5L8 3.2l4.2 4.3", chev: "M4.5 10L8 6.5l3.5 3.5",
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

  // What is typed, its files, the last refusal and the picked model and effort live in the tab's own box (console-stream.jsx),
  // so they survive a look at another tab. Nothing here waits for an answer: every press goes into the tab's line.
  // The box is not redrawn by typing: what it holds is put there only when something else changed it (words that came back).
  // Words in the terminal's own box, which nothing has sent: a stopped turn puts a message back there. Send presses Enter
  // on them, Edit moves them into the page's box. whole false: the terminal hides a part, so there is nothing to move.
  function Inbox(p) {
    const t = p.box.text;
    const [busy, setBusy] = useState(false);  // until the box is seen empty, else a second click would find it gone
    useEffect(() => { setBusy(false); }, [t]);
    const act = (what) => {
      setBusy(true); setBox(p.k, {err: ""});
      call("/console/api/tab/" + encodeURIComponent(p.tab.pane) + "/box", {session_id: p.tab.session_id, text: t, do: what}).then(() => {
        const now = box(p.k).text;
        if (what === "edit" && now.indexOf(t) < 0) setBox(p.k, {text: [t, now].filter((s) => s.trim()).join("\n")});
      }, (e) => { setBusy(false); setBox(p.k, {err: e.status ? e.message : "not connected: look at the tab before trying again"}); });
    };
    return <div className="cn-inbox" role="status">
      <div className="cn-inbox-w"><span className="cn-live-k">In the terminal's box, not sent</span><span className="cn-inbox-t" title={t}>{t}</span></div>
      <button type="button" className="hub-btn cn-act is-yes" disabled={busy} onClick={() => act("send")}>Send</button>
      {p.box.whole ? <button type="button" className="hub-btn cn-act" disabled={busy} onClick={() => act("edit")}>Edit</button> : null}
    </div>;
  }

  function Composer(p) {
    const b = useBox(p.k), files = b.files, err = b.err, own = p.tab;
    const model = b.want.model || own.model, effort = b.want.effort || own.effort;
    const setErr = (s) => setBox(p.k, {err: s});
    const [stopping, setStopping] = useState(false);
    useEffect(() => { if (!stopping) return; const h = setTimeout(() => setStopping(false), 2000); return () => clearTimeout(h); }, [stopping]);
    useEffect(() => { if (!p.working) setStopping(false); }, [p.working]);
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
    const go = () => { const now = box(p.k); if (now.text.trim() || now.files.length) p.onSend({text: now.text, files: now.files}); };
    const say = (words) => { setPop(""); p.onSend({text: words, files: [], quick: true}); };
    const to = (k, v) => { setAsk(null); turn(p.k, own.session_id, k, v, own[k]); };
    const toModel = (v, name) => {
      if (!p.talked || v === own.model) { to("model", v); return; }
      setErr(""); setAsk({v: v, name: name});
    };
    const flip = (which) => { setAsk(null); setPop(pop === which ? "" : which); };
    const modelName = nameOf(MODELS, model), effortName = nameOf(EFFORTS, effort), late = !!(b.want.model || b.want.effort);
    const stop = () => { setErr(""); setStopping(true); call("/console/api/tab/" + encodeURIComponent(own.pane) + "/stop", {session_id: own.session_id}).catch((e) => { setErr(e.message); setStopping(false); }); };
    const keys = (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); go(); }
    };
    const paste = (e) => {
      const got = Array.from(e.clipboardData && e.clipboardData.files ? e.clipboardData.files : []);
      if (got.length) { e.preventDefault(); upload(p.k, got); }
    };
    const drop = (e) => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) { e.preventDefault(); upload(p.k, e.dataTransfer.files); }
    };
    return <div className="cn-compose" ref={root} onDragOver={(e) => e.preventDefault()} onDrop={drop}>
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
      {p.box ? <Inbox k={p.k} tab={own} box={p.box} /> : null}
      {files.length ? <div className="cn-files">{files.map((f) =>
        <span key={f.key} className={"hub-tag cn-file" + (f.id ? "" : " is-late")} title={f.id ? undefined : "Uploading"}>{f.name}
          <button type="button" className="hub-btn cn-file-x" aria-label={"Remove " + f.name} onClick={() => setBox(p.k, {files: box(p.k).files.filter((x) => x !== f)})}>×</button>
        </span>)}</div> : null}
      <textarea rows={2} ref={area} onInput={(e) => type(p.k, e.target.value)} onKeyDown={keys} onPaste={paste}
        placeholder={"Message " + p.topic} title="Enter sends, Shift+Enter starts a new line" aria-label="Message" />
      {err ? <div className="cn-err" role="alert">{err}</div> : null}
      <div className="cn-foot">
        <input ref={pick} type="file" multiple hidden onChange={(e) => { upload(p.k, e.target.files); e.target.value = ""; }} />
        <button type="button" className="hub-btn cn-round cn-attach" aria-label="Attach files" title="Attach files" onClick={() => pick.current && pick.current.click()}><Icon d="plus" /></button>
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

  // ── the page ───────────────────────────────────────────────────────────────

  // a tab opened here that is not up yet (or never came up) stands first
  const rank = (s) => ["waiting on you", "working", "finished", "idle"].indexOf(s);

  // the row of a tab opened here until its own row comes: the page shows it like any other, so typing starts at once
  const madeRow = (k, m) => ({key: k, pane: m.pane || "", session_id: "", topic: "New tab", label: "", status: m.err ? "did not open" : "opening", perm: [], bg: [], model: null, effort: null});
  const idOf = (t) => t.key || keyOf(t.pane);

  function Rail(p) {
    return <nav className="hub-nav-rail" aria-label="Claude tabs">
      <button type="button" className="hub-btn hub-btn--accent cn-new" onClick={p.onNew}>New tab</button>
      {p.on ? null : <p className="cn-err cn-rail-note" role="status">not connected</p>}
      {p.loaded && p.on && !p.tabs.length ? <p className="cn-rail-note">No Claude tabs are open</p> : null}
      {p.tabs.map((t) => { const label = cleanLabel(t.label), name = t.topic || label || t.pane, k = idOf(t);
        return <button key={k} type="button" data-pane={t.pane} title={name === label || !label ? name : name + " · " + label} aria-current={k === p.open ? "true" : undefined}
          className={"hub-t3p-tab hub-nav-item cn-row " + kind(t.status) + (k === p.open ? " active" : "")} onClick={() => p.onPick(k)}>
          <span className="cn-row-n hub-nav-label">{name}</span>
          <Status status={t.status} word={t.word} /><Since tab={t} />
          {t.status === "waiting on you" ? <span className="cn-row-ask">{wants(t)}</span> : null}
        </button>; })}
    </nav>;
  }

  const atBottom = (sc) => sc.scrollHeight - sc.scrollTop - sc.clientHeight < 48;

  const BLANK = {cards: [], draft: [], live: [], outcomes: {}, truncated: false, answered: null, unsure: false};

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
    const m = useMemo(() => model(v ? v.cards : []), [v && v.cards]);
    // read before the new content is on screen: follow it only when he is at the bottom
    const shown = useRef("");
    if (shown.current === key && !p.hidden) stick.current = stick.current === "sent" || atBottom(scroller());
    // older messages came in above: what he is reading stays where it is on the screen
    const [old, loadOld] = useOld(p.pane, sid, key, m.items.filter((it) => it.t === "you").length);
    const had = useRef(null), hold = useRef(null);
    if (had.current !== old.list && shown.current === key && listRef.current) {
      const el = listRef.current.querySelector(".cn-thread > :not(.cn-older)");
      hold.current = el ? {el: el, top: el.getBoundingClientRect().top} : null;
    }
    useLayoutEffect(() => {
      const h = hold.current;
      had.current = old.list; hold.current = null;
      if (h && !stick.current && h.el.isConnected) scroller().scrollTop += h.el.getBoundingClientRect().top - h.top;
    }, [old.list]);
    useLayoutEffect(() => { if (v) settle(p.k, v); }, [v, out]);
    useLayoutEffect(() => {
      shown.current = key;
      if (!stick.current) return;
      const sc = scroller();
      sc.scrollTop = sc.scrollHeight;
      stick.current = true;
    }, [v, key, permN, out, old.list]);
    // what loads late (the pinned pages under the page, a font) or grows without a new state moves the end: follow it there
    useEffect(() => {
      let end = true;
      const look = () => { end = atBottom(scroller()); };
      const ro = new ResizeObserver(() => { const sc = scroller(); if (end) sc.scrollTop = sc.scrollHeight; });
      const list = listRef.current;
      if (!list) return;
      [document.body, list, list.firstElementChild].forEach((e) => e && ro.observe(e, {box: "border-box"}));
      const own = () => { end = false; };  // what he opens himself stays where he clicked it
      window.addEventListener("scroll", look, {capture: true, passive: true});
      list.addEventListener("click", own, true);
      return () => { ro.disconnect(); window.removeEventListener("scroll", look, {capture: true}); list.removeEventListener("click", own, true); };
    }, [p.k, !v]);
    const onSend = (msg) => { stick.current = "sent"; send(p.k, sid, v, msg); };  // his own message is always brought into view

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
    const first = v && v.cards.length && !v.truncated ? v.cards[0] : null;
    const meta = [cleanLabel(tab.label), first && first.at ? "started " + fmtTime(first.at) : ""].filter(Boolean).join(" · ");
    const topic = tab.topic || cleanLabel(tab.label) || tab.pane;
    const close = () => {
      if (!closing) { setClosing(true); setCloseErr(""); return; }
      setClosing(false);
      call("/console/api/tab/" + encodeURIComponent(p.pane) + "/close", {session_id: sid, ends: tab.bg}).catch((e) => setCloseErr(e.message));
    };
    const lead = v ? null : !made ? <div className="cn-other">Loading the conversation</div>
      : made.err ? <div className="cn-noopen" role="alert"><p className="cn-err">{"This tab did not open: " + made.err}</p>
        <div className="hub-btn-row"><button type="button" className="hub-btn hub-btn--accent" onClick={() => openTab(p.k)}>Try again</button>
          <button type="button" className="hub-btn" onClick={p.onDrop}>Close tab</button></div></div>
      : <div className="cn-other" role="status">Claude is starting. Anything you send now goes in when it is up.</div>;
    return <React.Fragment>
      <div className="hub-pane-head hub-t3p-head cn-head">
        {back}
        <div className="cn-title"><h1>{topic}</h1><span className="hub-text-muted cn-meta">{tab.cwd ? <Folder cwd={tab.cwd} /> : null}{meta ? <span className="cn-meta-t">{meta}</span> : null}{v && !v.live_text ? <span>live text is off in this tab</span> : null}</span></div>
        <span className="cn-head-r">
          {p.on ? <React.Fragment><Status status={status} word={tab.word} /><Since tab={tab} /></React.Fragment> : <span className="cn-err" role="status">not connected</span>}
          <button type="button" className="hub-btn cn-plan-btn" aria-expanded={plan} onClick={() => setPlan(!plan)}>Checklist</button>
          {closing && tab.bg.length ? <span className="cn-other cn-ends" title={tab.bg.join("\n")}>{"ends " + tab.bg.join(", ")}</span> : null}
          {closeErr ? <span className="cn-err" role="alert">{closeErr}</span> : null}
          {status === "finished" || status === "idle" ? <button type="button" className={"hub-btn cn-close" + (closing ? " hub-btn--danger" : "")} onClick={close}>{closing ? "Close this tab?" : "Close tab"}</button> : null}
        </span>
      </div>
      <div className={"hub-split hub-t3p-split cn-split" + (plan ? " is-plan-open" : "")}>
        <div className="hub-pane-col hub-t3p-list-col">
          <div className="hub-pane-list cn-list">
            <div className="cn-scroll" data-scroll-rest="end" ref={listRef}>
              <Thread m={m} rest={status === "finished" || status === "idle"} view={v || BLANK} out={out} perm={tab.perm} old={old} onOld={loadOld} lead={lead} />
            </div>
            <Composer key={p.k} k={p.k} tab={tab} live={(v || BLANK).live} box={v && v.box} keep={keep} topic={made ? "Claude" : topic} working={status === "working"}
              talked={v ? v.cards.some((e) => e.k === "claude" || e.k === "step") : !made} onSend={onSend} />
          </div>
        </div>
        <div className="hub-t3p-side">
          <section className="hub-detail-rail"><div className="hub-detail-rail-inner hub-t3p-context"><Checklist plan={v && v.checklist} /></div></section>
          {dials}
        </div>
      </div>
    </React.Fragment>;
  }

  const NONE = {tabs: [], stale: false, limits: null};

  function Body() {
    const [open, setOpen] = useState(readPane);  // the open tab's key: its pane, or our own for a tab opened here
    const [view, setView] = useState(readPane() ? "tab" : "list");
    const phone = useRef(window.matchMedia(PHONE).matches);
    const picked = useRef(!!readPane());

    const makings = useMakings(), at = paneOf(open);
    const got = useStream(at), rail = got.rail || NONE, tabs = rail.tabs, loaded = !!got.rail;
    const view1 = got.tab && got.tab.pane === at ? got.tab : null;

    // the first tab list opens the top tab on a wide screen; on a phone the list is the first screen
    useEffect(() => {
      if (!loaded || picked.current || phone.current || !tabs.length) return;
      picked.current = true;
      setOpen(tabs[0].pane); setView("tab");
    }, [loaded, tabs]);
    useEffect(() => { writePane(at); }, [at]);
    useEffect(() => {  // a #pane= link followed while the page is open: no reload happens, so open the tab here
      const go = () => { const to = readPane(); if (to) { picked.current = true; setOpen(keyOf(to)); setView("tab"); } };
      window.addEventListener("hashchange", go);
      return () => window.removeEventListener("hashchange", go);
    }, []);
    useEffect(() => { document.body.setAttribute("data-cn-view", view); }, [view]);
    useEffect(() => { $("pane").setAttribute("data-react-mounted", "console"); }, []);

    const all = useMemo(() => Object.keys(makings).filter((k) => !makings[k].done && !makings[k].gone && !tabs.some((t) => t.pane === makings[k].pane))
      .map((k) => madeRow(k, makings[k])).reverse().concat(tabs), [tabs, makings]);
    useEffect(() => { tabs.forEach((t) => { const k = keyOf(t.pane); if (k !== t.pane && !makings[k].done) came(k); }); }, [tabs, makings]);
    const sorted = useMemo(() => all.map((t, i) => ({t: t, i: i})).sort((a, b) => rank(a.t.status) - rank(b.t.status) || a.i - b.i).map((x) => x.t), [all]);
    const tab = open ? all.find((t) => idOf(t) === open) || null : null;
    const waiting = tabs.filter((t) => t.status === "waiting on you").length;
    const pick = (k) => { picked.current = true; setOpen(k); setView("tab"); };
    // on screen and ready to type before the press is over: a phone brings its keyboard up only for a focus made inside the tap
    const make = () => {
      ReactDOM.flushSync(() => pick(openTab()));
      document.body.setAttribute("data-cn-view", "tab");
      const el = document.querySelector(".cn-compose textarea");
      if (el) el.focus();
    };
    const drop = () => { setMaking(open, {gone: true}); if (tabs.length && !phone.current) pick(idOf(tabs[0])); else back(); };
    const back = () => { setOpen(null); setView("list"); };

    useEffect(() => { $("crumbSection").textContent = tab && view === "tab" ? (tab.topic || "") : ""; }, [tab, view]);
    useEffect(() => {
      $("statusMsg").textContent = loaded ? "console · " + tabs.length + (tabs.length === 1 ? " tab" : " tabs") + " · " + waiting + " waiting on you" : "loading";
      const el = $("statusMeta");
      el.textContent = !got.on ? "not connected" : rail.stale ? "herdr not answering, showing the last list" : loaded ? "live" : "";
      el.classList.toggle("is-stale", !got.on || rail.stale);
    });

    return <React.Fragment>
      {ReactDOM.createPortal(<Rail tabs={sorted} open={open} loaded={loaded} on={got.on} onPick={pick} onNew={make} />, $("cnCol"))}
      {ReactDOM.createPortal(<Dials limits={rail.limits} />, $("cnLimits"))}
      <Pane k={open} pane={at} made={tab && tab.key ? makings[open] : null} tab={tab} view={view1} on={got.on} hidden={view !== "tab" && phone.current} limits={rail.limits} loaded={loaded && got.pane === at} onBack={back} onDrop={drop} />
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
    if ($("cnCol")) $("cnCol").textContent = "";
    ReactDOM.createRoot(host).render(<App />);
  }
  window.ConsoleUI.App = App;
  window.ConsoleUI.Md = Md;
  window.ConsoleUI.linkInfo = linkInfo;
})();
