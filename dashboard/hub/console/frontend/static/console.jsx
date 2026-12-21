/* console: tabbed 3-pane page. Rail = one row per live Claude tab; middle = the open tab's conversation
   (your messages, Claude's replies as Markdown, steps folded into runs, report cards) and the message box;
   right = the checklist the tab is working through.

   Wired: Send, Stop, the live report's answers, permission cards, New tab and Close tab. Polling: rail every 3 s, open tab every 1.5 s, never overlapping,
   only while the page is visible.
   Nothing here sets HTML: every reply is drawn as React elements (a small Markdown renderer below).
   Promise chains, not async/await, and no object spread: babel's helpers would be top-level globals. */
window.ConsoleUI = window.ConsoleUI || {};
(() => {
  const { useState, useEffect, useLayoutEffect, useRef, useMemo, Component } = React;
  const $ = (id) => document.getElementById(id);

  const take = (r) => r.json().then((d) => { if (!r.ok) { const e = new Error((d && d.error) || ("HTTP " + r.status)); e.status = r.status; throw e; } return d; },
    () => { const e = new Error("HTTP " + r.status); e.status = r.status; throw e; });
  const J = (url) => fetch(url, {headers: {Accept: "application/json"}}).then(take);
  const P = (url, body) => fetch(url, {method: "POST", credentials: "same-origin", headers: {"Content-Type": "application/json", Accept: "application/json"}, body: JSON.stringify(body)}).then(take);

  const RAIL_MS = 3000;
  const LOG_MS = 1500;
  const MAX_EVENTS = 3000;
  const PHONE = "(max-width: 900px)";
  const VAULT_PREFIX = /^\/mnt\/c\/Demo Files\/01-Personal\/03-Projects\/(Obsidian Vault\/)?/;
  const ST = {
    "waiting on you": "is-warn",
    working: "",
    finished: "is-good",
    idle: "hub-pill--dashed",
  };

  // ── small helpers ──────────────────────────────────────────────────────────

  const fmtTime = (iso) => {
    const d = new Date(iso);
    if (!iso || isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], {hour: "numeric", minute: "2-digit"}).replace(/\s+/g, "").toLowerCase();
  };
  // the herdr label starts with a status emoji the page already shows as a pill
  const cleanLabel = (s) => String(s || "").replace(/^[^A-Za-z0-9]+/, "").trim();
  const planText = (s) => String(s || "").replace(/\s*~\d+k\s*$/, "");
  const readPane = () => new URLSearchParams(location.search).get("pane") || null;
  const writePane = (pane) => {
    const p = new URLSearchParams(location.search);
    if (pane) p.set("pane", pane); else p.delete("pane");
    const q = p.toString();
    history.replaceState(null, "", location.pathname + (q ? "?" + q : ""));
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

  const INL = /\x60([^\x60\n]+)\x60|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^\n]+?)\*\*|\*([^*\s][^*\n]*?)\*|(https?:\/\/[^\s<>]+)/;
  function inline(s, kp) {
    const out = [];
    const re = new RegExp(INL.source, "g");
    let last = 0, n = 0, m;
    while ((m = re.exec(s))) {
      if (m.index > last) out.push(s.slice(last, m.index));
      const k = kp + "." + (n++);
      if (m[1] !== undefined) out.push(<code key={k}>{m[1]}</code>);
      else if (m[2] !== undefined) out.push(link(m[3], inline(m[2], k), m[0], k));
      else if (m[4] !== undefined) out.push(<strong key={k}>{inline(m[4], k)}</strong>);
      else if (m[5] !== undefined) out.push(<em key={k}>{inline(m[5], k)}</em>);
      else {
        let url = m[6], tail = "";
        const t = /[.,;:!?)\]'"]+$/.exec(url);
        if (t) { tail = t[0]; url = url.slice(0, url.length - tail.length); }
        out.push(link(url, null, url, k));
        if (tail) out.push(tail);
      }
      last = re.lastIndex;
    }
    if (last < s.length) out.push(s.slice(last));
    return out;
  }

  const LI = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const FENCE = /^\s*(\x60{3,}|~{3,})\s*([\w+-]*)/;
  const HEADING = /^(#{1,6})\s+(.*)$/;
  const HR = /^\s*([-*_])(\s*\1){2,}\s*$/;
  const QUOTE = /^\s*>\s?/;
  const TSEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  const cells = (ln) => ln.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

  function listNodes(items, pos, kp) {
    const base = items[pos.i].ind, ord = items[pos.i].ord, start = items[pos.i].num;
    const lis = [];
    while (pos.i < items.length && items[pos.i].ind >= base) {
      const it = items[pos.i];
      pos.i++;
      const k = kp + "." + lis.length;
      const kids = pos.i < items.length && items[pos.i].ind > it.ind ? listNodes(items, pos, k) : null;
      lis.push(<li key={k}>{inline(it.text, k)}{kids}</li>);
    }
    return ord ? <ol key={kp + "o"} start={start > 1 ? start : undefined}>{lis}</ol> : <ul key={kp + "u"}>{lis}</ul>;
  }

  const startsBlock = (L, i) => FENCE.test(L[i]) || HEADING.test(L[i]) || HR.test(L[i]) || QUOTE.test(L[i]) || LI.test(L[i])
    || (L[i].indexOf("|") >= 0 && i + 1 < L.length && TSEP.test(L[i + 1]));

  function blocks(text, kp, br) {
    const L = String(text == null ? "" : text).replace(/\r/g, "").split("\n");
    const out = [];
    let i = 0;
    while (i < L.length) {
      const ln = L[i], k = kp + "b" + out.length;
      if (!ln.trim()) { i++; continue; }
      let m = FENCE.exec(ln);
      if (m) {
        const mark = m[1].charAt(0), body = [];
        i++;
        while (i < L.length && !new RegExp("^\\s*" + (mark === "~" ? "~" : "\x60") + "{" + m[1].length + ",}\\s*$").test(L[i])) { body.push(L[i]); i++; }
        i++;
        out.push(<pre key={k} className="cn-code" data-lang={m[2] || undefined}><code>{body.join("\n")}</code></pre>);
        continue;
      }
      m = HEADING.exec(ln);
      if (m) { const H = m[1].length > 2 ? "h3" : "h2"; out.push(<H key={k} className={"cn-h cn-h" + m[1].length}>{inline(m[2], k)}</H>); i++; continue; }  // h1 is the page's
      if (HR.test(ln)) { out.push(<hr key={k} />); i++; continue; }
      if (ln.indexOf("|") >= 0 && i + 1 < L.length && TSEP.test(L[i + 1])) {
        const head = cells(ln), rows = [];
        i += 2;
        while (i < L.length && L[i].trim() && L[i].indexOf("|") >= 0) { rows.push(cells(L[i])); i++; }
        out.push(<div key={k} className="cn-table-wrap"><table className="hub-table cn-table">
          <thead><tr>{head.map((c, x) => <th key={x}>{inline(c, k + "h" + x)}</th>)}</tr></thead>
          <tbody>{rows.map((r, y) => <tr key={y}>{head.map((_c, x) => <td key={x}>{inline(r[x] || "", k + "r" + y + "c" + x)}</td>)}</tr>)}</tbody>
        </table></div>);
        continue;
      }
      if (QUOTE.test(ln)) {
        const q = [];
        while (i < L.length && QUOTE.test(L[i])) { q.push(L[i].replace(QUOTE, "")); i++; }
        out.push(<blockquote key={k}>{blocks(q.join("\n"), k, br)}</blockquote>);
        continue;
      }
      if (LI.test(ln)) {
        const items = [];
        while (i < L.length) {
          const li = LI.exec(L[i]);
          if (li) { items.push({ind: li[1].replace(/\t/g, "    ").length, ord: /\d/.test(li[2]), num: parseInt(li[2], 10), text: li[3]}); i++; continue; }
          if (!L[i].trim()) {
            let j = i + 1;
            while (j < L.length && !L[j].trim()) j++;
            if (j < L.length && LI.test(L[j])) { i = j; continue; }
            break;
          }
          if (/^\s+\S/.test(L[i]) && !FENCE.test(L[i])) { items[items.length - 1].text += " " + L[i].trim(); i++; continue; }
          break;
        }
        const pos = {i: 0};  // an item dedented below the first item's indent starts a sibling list
        while (pos.i < items.length) out.push(listNodes(items, pos, k + "l" + pos.i));
        continue;
      }
      const para = [];
      while (i < L.length && L[i].trim() && (para.length === 0 || !startsBlock(L, i))) { para.push(L[i].trim()); i++; }
      out.push(<p key={k}>{inline(para.join(br ? "\n" : " "), k)}</p>);  // br: his own line breaks kept
    }
    return out;
  }

  const Md = React.memo(function Md(p) {
    const nodes = useMemo(() => blocks(p.text, "m", p.br), [p.text, p.br]);
    return <div className="cn-md">{nodes}</div>;
  });

  // ── report cards: the server cuts the reply (report.split_report) and parses its asks; nothing is parsed here ──

  const quiet = (s) => { const t = String(s || "").trim(); return !t || /^none\.?$/i.test(t); };

  const plain = (s) => String(s).replace(/\*\*/g, "");
  const firstUrl = (s) => {
    const md = /\]\(([^)\s]+)\)/.exec(s), bare = /https?:\/\/[^\s<>)\]]+/.exec(s);
    return md ? md[1] : bare ? bare[0] : "";
  };

  const HEADED = /^\*\*(.+?)\*\*\s*([\s\S]*)$/;

  // a Workbench wait is answered on Workbench: a link row, never buttons (the server drops it from its items)
  function WbRow(p) {
    const m = HEADED.exec(p.it.t), title = m ? m[1] : p.it.t;
    const li = linkInfo(firstUrl(m ? m[2] : "")) || {href: "/workbench", same: true};
    return <div className="cn-q cn-q-wb"><div className="hub-text-act">
      <span className="cn-q-t">{plain(title).replace(/\.$/, "")}</span>
      {li.same ? <a className="hub-link-chip" href={li.href}>open Workbench ↗</a>
        : <a className="hub-link-chip" href={li.href} target="_blank" rel="noopener noreferrer">open Workbench ↗</a>}
    </div></div>;
  }

  // it is one of the server's parse_report items, the same parse the answer route checks the choices against
  function Question(p) {
    const it = p.it, m = HEADED.exec(it.text), title = it.title, rest = m ? m[2] : "";
    const plan = /^Add to planner\?/i.test(title) && it.picks.length === 3, pick = it.picks.length > 0 && !plan;
    const labels = it.picks.length ? it.picks : ["Approve", "Deny"];
    const NUM = /^\d+\.\s+/, numbered = it.context.filter((c) => NUM.test(c));
    const ans = pick && numbered.length === it.picks.length ? numbered.map((c) => c.replace(NUM, "")) : [];
    const subs = ans.length ? it.context.filter((c) => !NUM.test(c)) : it.context;
    const k = "q" + p.n, c = p.choice || {}, off = !!p.locked;
    // pick items and the planner ask answer with the button's index; yes/no answers Approve or Deny
    const press = (x) => p.onChoice(p.n, pick || plan ? {pick: c.pick === x ? null : x} : {verdict: c.verdict === (x ? "deny" : "approve") ? null : (x ? "deny" : "approve")});
    const on = (x) => pick || plan ? c.pick === x : c.verdict === (x ? "deny" : "approve");
    return <div className="cn-q" data-item={p.n}>
      <div className="cn-q-t">{plain(title)}</div>
      {rest ? <div className="cn-q-rest">{inline(rest, k)}</div> : null}
      {subs.length ? <ul className="cn-q-subs">{subs.map((s, x) => <li key={x}>{inline(s, k + "s" + x)}</li>)}</ul> : null}
      {ans.length ? <ol className="cn-q-ans">{ans.map((s, x) => {
        // the server drops the answer's bold; its button label is that bold part, so it is set bold again here
        const lab = it.picks[x], head = lab && s.indexOf(lab) === 0;
        return <li key={x}>{head ? <strong>{lab}</strong> : null}{inline(head ? s.slice(lab.length) : s, k + "n" + x)}</li>;
      })}</ol> : null}
      {p.live ? <div className={"cn-q-ctl" + (pick ? " is-pick" : "")}>
        <div className="hub-btn-row">{labels.map((b, x) => <button key={x} type="button" className={"hub-btn cn-pick" + (on(x) ? " is-on" : "")} aria-pressed={on(x)} disabled={off} onClick={() => press(x)}>{b}</button>)}</div>
        <input className="cn-note" type="text" placeholder="note (optional)" aria-label="note (optional)" value={c.note || ""} disabled={off} onChange={(e) => p.onChoice(p.n, {note: e.target.value})} />
      </div> : null}
    </div>;
  }

  // The live report's answers: choices are kept here by item number; Send answers posts them in item order,
  // the same order the server parses. A 409 shows its words under the card and clears nothing.
  function ClaudeBody(p) {
    const [ch, setCh] = useState({});
    const [state, setState] = useState("");  // "", "sending", "sent"
    const [err, setErr] = useState("");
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
      setErr(""); setState("sending");
      P("/console/api/tab/" + encodeURIComponent(p.pane) + "/report", {session_id: p.sid, report_id: p.reportId, choices: choices}).then(
        () => setState("sent"),
        (e) => { setErr(e.message); setState(""); });
    };
    return <React.Fragment>
      {r.body ? <Md text={r.body} /> : null}
      <div className={"cn-report" + (p.live ? " is-live" : "")}>
        {quiet(r.changes) ? null : <div className="cn-notes"><span className="cn-notes-l">Changes</span><Md text={r.changes.trim()} /></div>}
        {quiet(r.notes) ? null : <div className="cn-notes"><span className="cn-notes-l">Notes</span><Md text={r.notes.trim()} /></div>}
        {rows.length ? <div className="cn-qs">{rows}</div> : null}
        {p.live && asks ? <button type="button" className="hub-btn hub-btn--lg hub-btn--accent cn-send-answers" disabled={!touched || state !== ""} onClick={sendAnswers}>{state === "sending" ? "Sending" : state === "sent" ? "Sent" : "Send answers"}</button> : null}
        {p.live && err ? <div className="cn-err" role="alert">{err}</div> : null}
      </div>
      {r.tail.trim() ? <Md text={r.tail} /> : null}
    </React.Fragment>;
  }

  // ── the thread ─────────────────────────────────────────────────────────────

  function Step(p) {
    const s = p.s, r = p.res;
    const [open, setOpen] = useState(false);
    const state = !r ? "running" : r.err ? "failed" : "done";
    return <details className="cn-step" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="cn-step-tool">{s.tool}</span>
        <span className="cn-step-d">{stepDesc(s)}</span>
        <span className={"cn-step-st " + (state === "done" ? "is-ok" : state === "failed" ? "is-err" : "")}>{state}</span>
      </summary>
      {open && r && r.out ? <pre className="cn-step-out">{r.out}</pre> : null}
    </details>;
  }

  function Run(p) {
    const counts = {}, order = [];
    p.steps.forEach((s) => { if (!counts[s.tool]) { counts[s.tool] = 0; order.push(s.tool); } counts[s.tool]++; });
    const sum = order.map((t) => t + (counts[t] > 1 ? " ×" + counts[t] : "")).join(", ");
    const n = p.steps.length;
    const [open, setOpen] = useState(false);
    return <details className="cn-run" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary><span className="cn-run-n">{n + " step" + (n > 1 ? "s" : "")}</span><span className="cn-run-sum">{sum}</span></summary>
      {open ? p.steps.map((s, x) => <Step key={s.id || x} s={s} res={p.res[s.id]} />) : null}
    </details>;
  }

  const LONG = 1500;
  function You(p) {
    const [all, setAll] = useState(false);
    const e = p.e, long = e.text.length > LONG && !all;
    return <div className="cn-you">
      <div className="cn-bubble">
        {e.text ? <Md br text={long ? e.text.slice(0, 1200) + "…" : e.text} /> : null}
        {e.text.length > LONG ? <button type="button" className="hub-link-chip cn-more" onClick={() => setAll(!all)}>{all ? "Show less" : "Show all (" + e.text.length + " characters)"}</button> : null}
        {e.imgs ? <span className="cn-imgs">{Array.from({length: e.imgs}).map((_x, i) => <span key={i} className="hub-tag">image</span>)}</span> : null}
      </div>
      <span className="cn-at">{fmtTime(e.at)}</span>
    </div>;
  }

  // the items of a conversation: each step run folded; a result joins its step by id and never breaks a run
  function model(events) {
    const res = {}, items = [], parts = {};
    // a stable key: the entry's byte offset plus its part number, so trimming the front never shifts state onto another card
    const keyOf = (e) => { parts[e.off] = (parts[e.off] || 0) + 1; return e.off + "." + parts[e.off]; };
    let run = null, lastClaude = -1, youAfter = false;
    events.forEach((e, i) => {
      if (e.k === "result") { res[e.id] = e; return; }
      if (e.k === "step") {
        if (!run) { run = {t: "run", steps: [], key: "r" + keyOf(e)}; items.push(run); }
        run.steps.push(e);
        return;
      }
      run = null;
      if (e.k === "claude") { lastClaude = items.length; youAfter = false; }
      if (e.k === "you") youAfter = true;
      items.push({t: e.k, e: e, key: "e" + keyOf(e)});
    });
    // the questions this turn holds: the newest reply's, else the reply above it (a Stop-hook retry ends quiet)
    let live = youAfter ? -1 : lastClaude;
    for (let j = live; j >= 0 && items[j].t !== "you"; j--) {
      if (items[j].t === "claude" && (items[j].e.items || []).length) { live = j; break; }
    }
    return {items: items, res: res, live: live};
  }

  function Thread(p) {
    const m = p.m;
    return <div className="cn-thread">
      {p.truncated ? <div className="cn-other cn-older">older messages are in the terminal</div> : null}
      {m.items.map((it, x) => it.t === "run" ? <Run key={it.key} steps={it.steps} res={m.res} />
        : it.t === "you" ? <You key={it.key} e={it.e} />
        : it.t === "claude" ? <div key={it.key} className="cn-claude"><ClaudeBody text={it.e.text} items={it.e.items} report={it.e.report} live={x === m.live} pane={p.pane} sid={p.sid} reportId={String(it.e.off)} /></div>
        : <div key={it.key} className="cn-other">{it.e.text}</div>)}
      {(p.perm || []).map((r) => <Perm key={r.id} r={r} />)}
    </div>;
  }

  // A permission prompt the tab's hook routed here. Allow / Deny split the footer; "sending" until the hook has read it.
  function Perm(p) {
    const r = p.r;
    const [mine, setMine] = useState(null);  // the answer clicked here, until the poll shows it
    const [err, setErr] = useState("");
    const answer = (a) => {
      setErr(""); setMine(a);
      P("/console/api/permission/" + encodeURIComponent(r.id) + "/answer", {answer: a}).catch((e) => {
        setMine(null); setErr(e.status === 410 ? "Already answered in the terminal" : e.message);
      });
    };
    const said = r.answer || mine;
    const done = r.state === "delivered";
    const line = done ? (said === "allow" ? "Allowed, sent to the tab" : "Denied, sent to the tab") : said ? "Sending" : "";
    return <div className="hub-t3p-card hub-plate-card cn-perm" data-perm={r.id}>
      <div className="hub-section-head">
        <span className="hub-section-head-t">{r.tool === "Bash" ? "Claude wants to run a command" : "Claude wants to use " + r.tool}</span>
        <span className="hub-section-head-sum"><span className={"hub-pill" + (line ? "" : " is-warn")}>{done ? "answered" : said ? "sending" : "waiting on you"}</span></span>
      </div>
      {r.desc ? <p className="cn-perm-d">{r.desc}</p> : null}
      <pre className="cn-perm-cmd">{r.input}</pre>
      {r.cut ? <p className="cn-perm-why">This card shows only part of the request. To allow it, answer in the terminal.</p> : null}
      {err ? <div className="cn-err" role="alert">{err}</div> : null}
      {line ? <p className="cn-perm-why">{line}</p> : <div className="hub-btn-row cn-perm-act">
        {r.cut ? null : <button type="button" className="hub-btn hub-btn--lg hub-btn--accent" onClick={() => answer("allow")}>Allow</button>}
        <button type="button" className="hub-btn hub-btn--lg hub-btn--danger" onClick={() => answer("deny")}>Deny</button>
      </div>}
    </div>;
  }

  // The box sends through POST .../send: the text stays until the server says 200; a refusal shows its words beside it.
  function Composer(p) {
    const [text, setText] = useState("");
    const [files, setFiles] = useState([]);
    const [err, setErr] = useState("");
    const [busy, setBusy] = useState(0);  // sends and uploads in flight
    const pick = useRef(null);
    const base = "/console/api/tab/" + encodeURIComponent(p.pane);
    const upload = (list) => {
      list = Array.from(list || []);
      if (!list.length) return;
      const fd = new FormData();
      list.forEach((f) => fd.append("files", f, f.name || "pasted.png"));
      setErr(""); setBusy((n) => n + 1);
      fetch("/viewer/api/upload", {method: "POST", credentials: "same-origin", body: fd}).then(
        (r) => r.json().then((d) => { if (!r.ok) throw new Error((d && d.error) || ("HTTP " + r.status)); return d; }))
        .then((d) => setFiles((fs) => fs.concat([{id: d.item.id, name: d.item.title || "file"}])),
          (e) => setErr("Upload failed: " + e.message))
        .then(() => setBusy((n) => n - 1));
    };
    const send = () => {
      if (busy || (!text.trim() && !files.length)) return;
      setErr(""); setBusy((n) => n + 1);
      P(base + "/send", {session_id: p.sid, text: text, items: files.map((f) => f.id)}).then(
        () => { setText(""); setFiles([]); },
        (e) => setErr(e.message))
        .then(() => setBusy((n) => n - 1));
    };
    const stop = () => { setErr(""); P(base + "/stop", {session_id: p.sid}).catch((e) => setErr(e.message)); };
    const keys = (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
    };
    const paste = (e) => {
      const got = Array.from(e.clipboardData && e.clipboardData.files ? e.clipboardData.files : []);
      if (got.length) { e.preventDefault(); upload(got); }
    };
    const drop = (e) => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) { e.preventDefault(); upload(e.dataTransfer.files); }
    };
    return <div className="cn-compose" onDragOver={(e) => e.preventDefault()} onDrop={drop}>
      {files.length ? <div className="cn-files">{files.map((f) =>
        <span key={f.id} className="hub-tag cn-file">{f.name}
          <button type="button" className="hub-btn cn-file-x" aria-label={"Remove " + f.name} onClick={() => setFiles(files.filter((x) => x.id !== f.id))}>×</button>
        </span>)}</div> : null}
      <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={keys} onPaste={paste}
        placeholder={"Message " + p.topic + " · Enter sends, Shift+Enter for a new line"} aria-label="Message" />
      {err ? <div className="cn-err" role="alert">{err}</div> : null}
      <div className="hub-btn-row">
        <input ref={pick} type="file" multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = ""; }} />
        <button type="button" className="hub-btn cn-attach" onClick={() => pick.current && pick.current.click()}>Attach</button>
        {p.working ? <button type="button" className="hub-btn hub-btn--danger cn-stop" onClick={stop}>Stop</button> : null}
        <button type="button" className="hub-btn hub-btn--accent cn-send" disabled={!!busy} onClick={send}>Send</button>
      </div>
    </div>;
  }

  // ── the checklist strip ────────────────────────────────────────────────────

  function Checklist(p) {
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
  }

  // ── polling: sequential, visible-only ──────────────────────────────────────

  function usePoll(fn, ms, key) {
    const ref = useRef(fn);
    ref.current = fn;
    useEffect(() => {
      let dead = false, busy = false, timer = 0;
      const run = () => {
        clearTimeout(timer);
        if (dead || busy) return;
        if (document.visibilityState !== "visible") { timer = setTimeout(run, ms); return; }
        busy = true;
        let p;
        try { p = Promise.resolve(ref.current(() => dead)); } catch (e) { p = Promise.reject(e); }
        p.catch(() => {}).then(() => { busy = false; if (!dead) timer = setTimeout(run, ms); });
      };
      const vis = () => { if (document.visibilityState === "visible") run(); };
      document.addEventListener("visibilitychange", vis);
      run();
      return () => { dead = true; clearTimeout(timer); document.removeEventListener("visibilitychange", vis); };
    }, [key, ms]);
  }

  const EMPTY = {events: [], truncated: false, checklist: null, loaded: false, missing: false, key: ""};
  // one tab's conversation; a new pane or a new session id for the same pane starts it over
  function useLog(pane, sid, before) {
    const [st, setSt] = useState(EMPTY);
    const cursor = useRef(null);
    const key = pane ? pane + "|" + sid : "";
    useEffect(() => { cursor.current = null; setSt(EMPTY); }, [key]);
    usePoll((dead) => {
      if (!pane) return null;
      const since = cursor.current;
      const url = "/console/api/tab/" + encodeURIComponent(pane) + "/log" + (since ? "?since=" + since.pos + ":" + since.ino : "");
      return J(url).then((d) => {
        if (dead()) return;
        cursor.current = d.cursor;
        if (before) before();
        setSt((prev) => {
          const fresh = !since || d.reset;
          const events = fresh ? d.events : prev.events.concat(d.events);
          return {events: events.length > MAX_EVENTS ? events.slice(events.length - MAX_EVENTS) : events,
            truncated: fresh ? !!d.truncated : prev.truncated, checklist: d.checklist, loaded: true, missing: false, key: key};
        });
      }, (e) => {
        if (dead()) return;
        if (e.status === 404) setSt((prev) => ({events: prev.events, truncated: prev.truncated, checklist: prev.checklist, loaded: true, missing: true, key: key}));
      });
    }, LOG_MS, key);
    return st;
  }

  // ── the page ───────────────────────────────────────────────────────────────

  const rank = (s) => ["waiting on you", "working", "finished", "idle"].indexOf(s);

  function Rail(p) {
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const make = () => {
      setBusy(true); setErr("");
      P("/console/api/tabs/new", {}).then((d) => { if (d.pane) p.onNew(d.pane); }, (e) => setErr(e.message)).then(() => setBusy(false));
    };
    return <nav className="hub-nav-rail" aria-label="Claude tabs">
      <button type="button" className="hub-btn hub-btn--accent cn-new" disabled={busy} onClick={make}>{busy ? "Opening a tab" : "New tab"}</button>
      {err ? <p className="cn-err cn-rail-note" role="alert">{err}</p> : null}
      {p.err && !p.tabs.length ? <p className="cn-rail-note">Could not load the tab list</p> : null}
      {p.loaded && !p.err && !p.tabs.length ? <p className="cn-rail-note">No Claude tabs are open</p> : null}
      {p.tabs.map((t) => <button key={t.pane} type="button" data-pane={t.pane}
        className={"hub-t3p-tab hub-nav-item" + (t.pane === p.open ? " active" : "")} onClick={() => p.onPick(t.pane)}>
        <span className="hub-t3p-tab-label hub-nav-label">{t.topic || t.label || t.pane}</span>
        <span className="cn-rail-sub"><span className={"hub-pill " + (ST[t.status] || "")}>{t.status}</span>{cleanLabel(t.label)}</span>
      </button>)}
    </nav>;
  }

  const atBottom = (sc) => sc.scrollHeight - sc.scrollTop - sc.clientHeight < 48;

  function Pane(p) {
    const tab = p.tab;
    const sid = tab ? tab.session_id : "";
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
    useEffect(() => { stick.current = true; setPlan(false); setClosing(false); setCloseErr(""); }, [p.pane, sid]);
    useEffect(() => { if (!closing) return; const h = setTimeout(() => setClosing(false), 4000); return () => clearTimeout(h); }, [closing]);
    const log = useLog(tab ? p.pane : null, sid, () => { stick.current = atBottom(scroller()); });
    const m = useMemo(() => model(log.events), [log.events]);
    const last = log.events.length ? log.events[log.events.length - 1] : null;
    useLayoutEffect(() => {
      if (!stick.current) return;
      const sc = scroller();
      sc.scrollTop = sc.scrollHeight;
    }, [log.events, log.key, permN]);

    const planSeen = useRef("");
    useEffect(() => {
      if (!log.loaded || !log.checklist || planSeen.current === log.key || window.matchMedia(PHONE).matches) return;
      planSeen.current = log.key;
      const cur = document.querySelector(".cn-plan-list > li.is-cur"), rail = cur ? cur.closest(".hub-detail-rail") : null;
      if (rail) rail.scrollTop += cur.getBoundingClientRect().top - rail.getBoundingClientRect().top - rail.clientHeight / 3;
    }, [log.loaded, log.key, log.checklist]);

    const back = <button type="button" className="hub-btn cn-back" aria-label="Back to the tab list" onClick={p.onBack}>Tabs</button>;
    if (!tab) {
      return <div className="hub-pane-head hub-t3p-head cn-head">{back}<div className="cn-title"><h1>{p.opening ? "Opening the tab" : p.loaded ? "That tab has closed" : "Console"}</h1>
        <span className="hub-text-muted">{p.opening ? "Claude is starting in herdr" : p.loaded ? "Pick another tab" : "Loading tabs"}</span></div></div>;
    }
    const status = tab.status;
    const first = log.events.length && !log.truncated ? log.events[0] : null;
    const meta = [cleanLabel(tab.label), first && first.at ? "started " + fmtTime(first.at) : ""].filter(Boolean).join(" · ");
    const topic = tab.topic || cleanLabel(tab.label) || tab.pane;
    const close = () => {
      if (!closing) { setClosing(true); setCloseErr(""); return; }
      setClosing(false);
      P("/console/api/tab/" + encodeURIComponent(p.pane) + "/close", {session_id: sid}).catch((e) => setCloseErr(e.message));
    };
    return <React.Fragment>
      <div className="hub-pane-head hub-t3p-head cn-head">
        {back}
        <div className="cn-title"><h1>{topic}</h1>{meta ? <span className="hub-text-muted">{meta}</span> : null}</div>
        <span className="cn-head-r">
          <span className={"hub-pill " + (ST[status] || "")}>{status}</span>
          <button type="button" className="hub-btn cn-plan-btn" aria-expanded={plan} onClick={() => setPlan(!plan)}>Checklist</button>
          {closeErr ? <span className="cn-err" role="alert">{closeErr}</span> : null}
          {status === "finished" || status === "idle" ? <button type="button" className={"hub-btn cn-close" + (closing ? " hub-btn--danger" : "")} onClick={close}>{closing ? "Close this tab?" : "Close tab"}</button> : null}
        </span>
      </div>
      <div className={"hub-split hub-t3p-split cn-split" + (plan ? " is-plan-open" : "")}>
        <div className="hub-pane-col hub-t3p-list-col">
          <div className="hub-pane-list hub-t3p-list cn-list">
            <div className="cn-scroll" data-scroll-rest="end" ref={listRef}>
              {log.loaded ? <Thread m={m} truncated={log.truncated} pane={p.pane} sid={sid} perm={tab.perm} /> : <div className="cn-thread"><div className="cn-other">Loading the conversation</div></div>}
            </div>
            <Composer key={p.pane + "|" + sid} pane={p.pane} sid={sid} topic={topic} working={status === "working"} />
          </div>
        </div>
        <div className="hub-t3p-side">
          <section className="hub-detail-rail"><div className="hub-detail-rail-inner hub-t3p-context"><Checklist plan={log.checklist} /></div></section>
        </div>
      </div>
    </React.Fragment>;
  }

  function Body() {
    const [tabs, setTabs] = useState([]);
    const [loaded, setLoaded] = useState(false);
    const [err, setErr] = useState(false);
    const [stale, setStale] = useState(false);
    const [okAt, setOkAt] = useState(0);
    const [, setTick] = useState(0);
    const [open, setOpen] = useState(readPane);
    const [view, setView] = useState(readPane() ? "tab" : "list");
    const phone = useRef(window.matchMedia(PHONE).matches);
    const picked = useRef(!!readPane());

    usePoll((dead) => J("/console/api/tabs").then((d) => {
      if (dead()) return;
      setTabs(d.tabs || []); setStale(!!d.stale); setErr(false); setLoaded(true); setOkAt(Date.now());
    }, () => { if (!dead()) { setErr(true); setLoaded(true); } }), RAIL_MS, "tabs");

    useEffect(() => { const h = setInterval(() => setTick((n) => n + 1), 5000); return () => clearInterval(h); }, []);

    // the first tab list opens the top tab on a wide screen; on a phone the list is the first screen
    useEffect(() => {
      if (!loaded || picked.current || phone.current || !tabs.length) return;
      picked.current = true;
      setOpen(tabs[0].pane); setView("tab");
    }, [loaded, tabs]);
    useEffect(() => { writePane(open); }, [open]);
    useEffect(() => { document.body.setAttribute("data-cn-view", view); }, [view]);
    useEffect(() => { $("pane").setAttribute("data-react-mounted", "console"); }, []);

    const sorted = useMemo(() => tabs.map((t, i) => ({t: t, i: i})).sort((a, b) => rank(a.t.status) - rank(b.t.status) || a.i - b.i).map((x) => x.t), [tabs]);
    const tab = tabs.find((t) => t.pane === open) || null;
    const waiting = tabs.filter((t) => t.status === "waiting on you").length;
    const pick = (pane) => { picked.current = true; setOpen(pane); setView("tab"); };
    // a tab New tab just opened is not in the list for a poll or two: it reads Opening until it shows, or for 20 s
    const [opening, setOpening] = useState(null);
    const made = (pane) => { setOpening(pane); pick(pane); };
    useEffect(() => { if (opening && tabs.some((t) => t.pane === opening)) setOpening(null); }, [opening, tabs]);
    useEffect(() => {  // keyed on opening alone: each 3 s poll is a new tabs array and must not restart the 20 s
      if (!opening) return;
      const h = setTimeout(() => setOpening(null), 20000);
      return () => clearTimeout(h);
    }, [opening]);
    const back = () => { setOpen(null); setView("list"); };

    useEffect(() => { $("crumbSection").textContent = tab && view === "tab" ? (tab.topic || "") : ""; }, [tab, view]);
    useEffect(() => {
      $("statusMsg").textContent = loaded ? "console · " + tabs.length + (tabs.length === 1 ? " tab" : " tabs") + " · " + waiting + " waiting on you" : "loading";
      const el = $("statusMeta"), s = Math.max(0, Math.round((Date.now() - okAt) / 1000));
      el.textContent = err ? "tab list not reachable" : stale ? "herdr not answering, showing the last list" : okAt ? (s < 5 ? "updated just now" : "updated " + s + "s ago") : "";
      el.classList.toggle("is-stale", err || stale);
    });

    return <React.Fragment>
      {ReactDOM.createPortal(<Rail tabs={sorted} open={open} loaded={loaded} err={err} onPick={pick} onNew={made} />, $("cnCol"))}
      <Pane pane={open} tab={tab} loaded={loaded} opening={!!open && open === opening} onBack={back} />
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
