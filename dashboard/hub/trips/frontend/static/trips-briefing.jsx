/* hub · trips page, briefing tab (2026-12-02): the region briefing for the trip, read from
   /trips/api/trips/<id>/briefing and drawn with React elements, so every document string lands as a text
   node (no setHTML on document content). Layout picked on Workbench 2026-12-09 (docs/specs/2026-12-09-briefing-section-order-design.md):
   a "start here" grid of same-size tiles for the key items, then one card per section in ORDER, each item
   drawn once as a one-line row that opens into its points. Exports U.listBriefing
   and U.unmountBriefing (renderFocus calls the latter on every other tab, like unmountFood). */
(() => {
const U = window.TripsUI;
const { state, todayISO } = U;
const API = U.api;

const md = U.dayShort;  // "Dec 2" (trips-daymap.jsx)
const host = (u) => { try { return new URL(u).host; } catch (e) { return "link"; } };
const tel = (p) => "tel:" + String(p).replace(/[^0-9+]/g, "");

const G = (d, cls) => (
  <svg className={cls || "br-g"} viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>
);
const KIND = {
  "do": "M5 12.5 L10 17.5 L19 7",
  dont: "M20 12 A8 8 0 1 1 4 12 A8 8 0 1 1 20 12 M6.4 6.4 L17.6 17.6",
  fact: "M20 12 A8 8 0 1 1 4 12 A8 8 0 1 1 20 12 M12 11 V16.5 M12 7.6 V8",
  scam: "M12 3.5 L21 19.5 H3 Z M12 10 V14 M12 16.6 V17",
  price: "M3.5 12.5 L11.5 4.5 H19.5 V12.5 L11.5 20.5 Z M16.7 8.5 A1.2 1.2 0 1 1 14.3 8.5 A1.2 1.2 0 1 1 16.7 8.5",
  number: "M6 3.5 H9 L10.5 8 L8.4 9.6 A11 11 0 0 0 14.4 15.6 L16 13.5 L20.5 15 V18 A2.5 2.5 0 0 1 18 20.5 A14.5 14.5 0 0 1 3.5 6 A2.5 2.5 0 0 1 6 3.5 Z",
  phrase: "M4 5 H20 V15.5 H11 L6.5 19.5 V15.5 H4 Z",
};
const SEC = {
  "before-you-fly": ["before you fly", "M2.5 13 L21 6.5 L19.5 9.5 L13 12 L10.5 19 L8.5 19.5 L9.5 13.5 L5 15 L3.5 17 L2.5 16.5 Z"],
  money: ["money", "M20.5 12 A8.5 8.5 0 1 1 3.5 12 A8.5 8.5 0 1 1 20.5 12 M14.8 9 A2.8 2.2 0 0 0 9.3 9.6 C9.3 12.4 14.8 11.3 14.8 14.3 A2.8 2.2 0 0 1 9.2 15 M12 5.8 V7.2 M12 16.8 V18.2"],
  "getting-around": ["getting around", "M4 16.5 V12 L6.2 7 H17.8 L20 12 V16.5 Z M4 12 H20 M9.3 16.5 A1.8 1.8 0 1 1 5.7 16.5 A1.8 1.8 0 1 1 9.3 16.5 M18.3 16.5 A1.8 1.8 0 1 1 14.7 16.5 A1.8 1.8 0 1 1 18.3 16.5"],
  safety: ["safety", "M12 3 L19.5 6 V11.5 C19.5 16 16.3 19.4 12 21 C7.7 19.4 4.5 16 4.5 11.5 V6 Z"],
  "rules-and-laws": ["rules and laws", "M12 4 V20 M7 20 H17 M4.5 7 H19.5 M6.5 7 L3.5 13.5 A3 3 0 0 0 9.5 13.5 Z M17.5 7 L14.5 13.5 A3 3 0 0 0 20.5 13.5 Z"],
  scams: ["scams", KIND.scam],
  "hazards-and-health": ["hazards and health", "M9.5 3.5 H14.5 V9.5 H20.5 V14.5 H14.5 V20.5 H9.5 V14.5 H3.5 V9.5 H9.5 Z"],
  "customs-and-culture": ["customs and culture", "M11.5 8 A3 3 0 1 1 5.5 8 A3 3 0 1 1 11.5 8 M18.9 9 A2.4 2.4 0 1 1 14.1 9 A2.4 2.4 0 1 1 18.9 9 M3 19.5 A5.5 5.5 0 0 1 14 19.5 M14.5 15 A4.5 4.5 0 0 1 21 19"],
  language: ["language", KIND.phrase],
  numbers: ["numbers", KIND.number],
};
// act first: what to do before leaving, then what can hurt you, then reference (briefing.py SECTION_KEYS matches)
const ORDER = ["before-you-fly", "hazards-and-health", "safety", "rules-and-laws", "numbers",
  "scams", "money", "getting-around", "customs-and-culture", "language"];
const STAR = "M12 3.5 L14.6 9 L20.5 9.6 L16 13.6 L17.3 19.5 L12 16.5 L6.7 19.5 L8 13.6 L3.5 9.6 L9.4 9 Z";
const EXT = "M14 4.5 H19.5 V10 M19.5 4.5 L11 13 M17 14 V19.5 H4.5 V7 H10";

const isExpired = (x, today) => !!(x.until && x.until < today);

// one state chip per row, the loudest wins: expired > unverified > changed > until
function Chip({ x, today }) {
  if (isExpired(x, today)) return <span className="br-chip is-exp">{"expired " + md(x.until)}</span>;
  if (x.unverified) return <span className="br-chip is-unv">unverified</span>;
  if (x.changed) return <span className="br-chip is-chg">changed</span>;
  if (x.until) return <span className="br-chip is-until">{"until " + md(x.until)}</span>;
  return null;
}

function Meta({ x, cell }) {
  return (
    <span className="br-meta" role={cell ? "cell" : undefined}>
      <span className="br-chk" title={"checked " + x.checked}>{md(x.checked)}</span>
      <a className="br-src" href={x.source} target="_blank" rel="noopener noreferrer" title={x.source} aria-label={"source: " + host(x.source)}>{G(EXT)}</a>
    </span>
  );
}

// a body is a list of points (one fact each) or, in older docs, one string drawn as a single point
const Points = ({ body }) => (
  <ul className="br-pts">{(Array.isArray(body) ? body : [body]).map((p, i) => <li key={i}>{p}</li>)}</ul>
);

// the open detail of a row or tile: points, a scam's way out, then where it came from
const Detail = ({ x }) => (
  <div className="br-det">
    {x.kind === "scam" ? <span className="br-tag">the trick</span> : null}
    <Points body={x.body} />
    {x.kind === "scam" ? <React.Fragment><span className="br-tag">avoid it</span><p className="br-avoid">{x.avoid}</p></React.Fragment> : null}
    <Meta x={x} />
  </div>
);

// the chevron rides with the label's last word, so it never wraps onto a line alone
function Label({ text }) {
  const i = text.lastIndexOf(" ");
  return <b className="br-l">{text.slice(0, i + 1)}<span className="br-nw">{text.slice(i + 1)}<span className="br-chev" aria-hidden="true" /></span></b>;
}

function Row({ x, today }) {
  const [open, setOpen] = React.useState(false);
  const k = x.kind;
  const cls = "br-row br-" + k + (open ? " is-open" : "") + (isExpired(x, today) ? " is-expired" : "");
  return (
    <div className={cls}>
      <button type="button" className="hub-band-toggle br-rh" aria-expanded={open} onClick={() => setOpen(!open)}>
        {k === "price" ? <span className="br-amt">{x.amount}</span> : G(KIND[k] || KIND.fact)}
        <Label text={x.label} />
        <Chip x={x} today={today} />
      </button>
      {k === "number" ? <a className="br-tel" href={tel(x.phone)}>{x.phone}</a> : null}
      {open ? <Detail x={x} /> : null}
    </div>
  );
}

function Phrases({ items, today }) {
  if (!items.length) return null;
  return (
    <div className="br-ph" role="table">
      <div className="br-ph-r br-ph-h" role="row">
        <span role="columnheader">say</span><span role="columnheader">means</span><span role="columnheader">when</span><span role="columnheader" aria-label="source"></span>
      </div>
      {items.map((x, i) => (
        <div className={"br-ph-r" + (isExpired(x, today) ? " is-expired" : "")} role="row" key={i}>
          <span className="br-ph-s" role="cell">{x.phrase}</span>
          <span role="cell">{x.meaning}</span>
          <span className="br-ph-w" role="cell">{x.body}<Chip x={x} today={today} /></span>
          <Meta x={x} cell />
        </div>
      ))}
    </div>
  );
}

const Head = ({ d, label, sum, cls }) => (
  <div className={"hub-section-head lgroup-head lgroup-sub br-h" + (cls ? " " + cls : "")}>
    {G(d)}<span className="hub-section-head-t lgroup-l">{label}</span><span className="hub-section-head-sum lgroup-sum">{sum}</span>
  </div>
);

const Card = ({ children }) => <section className="lcard hub-t3p-card hub-plate-card">{children}</section>;

// the one section list the cards and the head's counts both read: known keys in ORDER, items always an array
const docSections = (doc) => ORDER.map((k) => (doc.sections || []).find((s) => s && s.key === k))
  .filter(Boolean).map((s) => Object.assign({}, s, { items: s.items || [] }));

function Tiles({ keys, today }) {
  const [open, setOpen] = React.useState(-1);
  const x = keys[open];
  return (
    <Card>
      <Head d={STAR} label="start here" sum={keys.length} cls="br-key-h" />
      <div className="br-keys">
        {keys.map((k, i) => (
          <button type="button" key={i} className={"hub-card hub-card--selectable br-key br-" + k.kind + (open === i ? " is-open selected" : "") + (isExpired(k, today) ? " is-expired" : "")}
            aria-expanded={open === i} aria-controls="br-key-det" onClick={() => setOpen(open === i ? -1 : i)}>
            <span className="br-key-top">{G(KIND[k.kind] || KIND.fact)}<Chip x={k} today={today} /></span>
            <Label text={k.label} />
            <span className="br-key-foot">{k.kind === "number" ? k.phone : k.kind === "price" ? k.amount : k.kind === "phrase" ? k.phrase : ""}</span>
          </button>
        ))}
      </div>
      {x ? (
        <div className="br-key-det" id="br-key-det">
          <div className="br-key-det-h">{G(KIND[x.kind] || KIND.fact)}<b>{x.label}</b>
            {x.kind === "number" ? <a className="br-tel" href={tel(x.phone)}>{x.phone}</a> : null}</div>
          <Detail x={x} />
        </div>
      ) : null}
    </Card>
  );
}

function Doc({ doc, today }) {
  const sections = docSections(doc);
  const keys = sections.flatMap((s) => s.items).filter((x) => x.key);
  return (
    <React.Fragment>
      {keys.length ? <Tiles keys={keys} today={today} /> : null}
      {sections.map((s) => {
        const rest = s.items.filter((x) => !x.key);  // a key item is drawn once, as its tile
        if (!rest.length) return null;
        return (
          <Card key={s.key}>
            <Head d={SEC[s.key][1]} label={SEC[s.key][0]} sum={rest.length} />
            <div className="br-body">
              <Phrases items={rest.filter((x) => x.kind === "phrase")} today={today} />
              {rest.filter((x) => x.kind !== "phrase").map((x, i) => <Row key={i} x={x} today={today} />)}
            </div>
          </Card>
        );
      })}
    </React.Fragment>
  );
}

const countItems = (doc) => docSections(doc).reduce((n, s) => n + s.items.length, 0);
const countHosts = (doc) => {
  const h = {};
  docSections(doc).forEach((s) => s.items.forEach((x) => { try { h[new URL(x.source).host] = 1; } catch (e) { /* bad url: not counted */ } }));
  return Object.keys(h).length;
};

const Fig = ({ n, label, split }) => (
  <div className="hub-figure">
    <div className="hub-figure-fig"><span className="hub-figure-n">{n}</span><span className="hub-figure-l">{label}</span></div>
    {split ? <div className="hub-figure-split">{split}</div> : null}
  </div>
);
const Empty = ({ text }) => <div className="hub-empty-state focus-empty">{text}</div>;

// the head names the state, the body gives the reason, so no phrase shows twice
const msg = (label, why) => ({ head: <Fig n="—" label={label} />, list: <Empty text={why || label} /> });

function view(res, today) {
  if (res === "loading") return msg("reading the briefing");
  if (res === "error") return msg("briefing could not load");
  if (res.state === "ready" && res.doc) {
    const built = res.built_at ? "built " + md(String(res.built_at).slice(0, 10)) + " from " + countHosts(res.doc) + " sources" : "";
    return {
      head: <Fig n={countItems(res.doc)} label={"things to know in " + res.doc.destination}
        split={<React.Fragment>{built}{res.job === "recheck" ? <span className="br-recheck">{built ? " " : ""}re-checking</span> : null}</React.Fragment>} />,
      list: <Doc doc={res.doc} today={today} />,
    };
  }
  if (res.state === "skipped") return msg("no briefing", "made only for upcoming trips");
  if (res.state === "unavailable") return msg("no briefing yet", "research failed");
  if (res.state === "none") return msg("no briefing yet", "queued for tonight's research");
  return msg("briefing being made", "researched overnight");
}

// The briefing never mounts on #focusHead/#focusList themselves: those hosts are shared with every other
// tab and the load-error message, which rewrite them as strings. It mounts on a private .br-box it puts
// inside each host (display: contents, so layout is unchanged). A string writer then only detaches the box,
// never corrupts React's tree, and the next listBriefing sees the box gone and mounts a fresh one.
let roots = null;   // { head, list, boxHead, boxList }
let cache = null;   // { id, res }, painted instantly on a repaint while the refetch runs
let seq = 0;        // only the newest fetch may paint

function unmountBriefing() {
  seq++;  // an in-flight fetch for the old roots never paints
  if (!roots) return;
  roots.head.unmount();
  roots.list.unmount();
  roots = null;
}

const draw = (v) => ReactDOM.flushSync(() => { roots.head.render(v.head); roots.list.render(v.list); });

// React 18 rethrows a render error from flushSync after unmounting the tree, so a doc that cannot draw
// paints the error state instead and leaves the cache, never to be repainted. True when res drew.
function paint(res) {
  try {
    draw(view(res, todayISO()));
    return true;
  } catch (e) {
    if (cache && cache.res === res) cache = null;
    draw(view("error"));
    return false;
  }
}

function box(host) {
  const b = document.createElement("div");
  b.className = "br-box";
  host.replaceChildren(b);
  return b;
}

function listBriefing(head, list) {
  const id = state.trip.id;
  if (roots && (roots.boxHead.parentNode !== head || roots.boxList.parentNode !== list)) unmountBriefing();
  if (!roots) {
    const bh = box(head), bl = box(list);
    roots = { head: ReactDOM.createRoot(bh), list: ReactDOM.createRoot(bl), boxHead: bh, boxList: bl };
  }
  const url = `/trips/${id}/briefing`;
  if (!cache || cache.id !== id) { const c = U.last(url); cache = c && { id, res: c }; }
  paint(cache ? cache.res : "loading");
  const n = ++seq;
  // every tab switch unmounts (seq++) and every repaint or trip switch calls here (seq++), so only the newest fetch paints;
  // a box another writer wiped (the load error) means the pane is no longer the briefing's, so nothing paints either
  const live = () => n === seq && roots.boxHead.isConnected && roots.boxList.isConnected;
  API.get(url, (c) => { if (live() && !cache && paint(c)) cache = { id, res: c }; }).then((res) => {
    if (!res || typeof res !== "object") throw new Error("bad briefing");
    // a tab switch, a trip switch or a newer call may have happened while this was in flight
    if (live() && paint(res)) cache = { id, res };  // only a doc that drew is cached for the next repaint
  }).catch(() => { if (live() && !(cache && cache.id === id)) paint("error"); });  // a cached doc stays up on a failed refetch
}

Object.assign(U, { listBriefing, unmountBriefing });
})();
