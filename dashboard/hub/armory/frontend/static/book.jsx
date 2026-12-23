/* Armory book (/armory/). The server still does every read and every calculation;
   the template hands this file one JSON blob (script#armory-data) and the body is
   drawn here. Money is formatted from integer cents, with the same rounding as the
   Jinja usd / usd0 helpers it replaces. First file of the armory surface, so it
   creates the namespace. */
window.ArmoryUI = window.ArmoryUI || {};
(() => {
  const EM = "\u2014"; // the page's placeholder dash, kept out of the source text

  const commas = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const usd = (c) => {
    if (c == null) return EM;
    const a = Math.abs(Math.round(c));
    return `$${c < 0 ? "-" : ""}${commas(Math.floor(a / 100))}.${String(a % 100).padStart(2, "0")}`;
  };
  // whole dollars; an exact .50 rounds to even, as Python's format does
  const usd0 = (c) => {
    if (c == null) return EM;
    const a = Math.abs(c), d = Math.floor(a / 100), r = a % 100;
    const w = r > 50 || (r === 50 && d % 2 === 1) ? d + 1 : d;
    return `$${c < 0 ? "-" : ""}${commas(w)}`;
  };
  // Jinja's urlencode: percent-encode everything but unreserved characters and "/"
  const quote = (n) => encodeURIComponent(n).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%2F/g, "/");
  // %+.1f: a stored -0.0 prints its sign too
  const pct = (t) => (t == null ? EM : `${(t < 0 || Object.is(t, -0) ? "-" : "+") + Math.abs(t).toFixed(1)}%`);

  class Boundary extends React.Component {
    constructor(p) { super(p); this.state = { err: null }; }
    static getDerivedStateFromError(err) { return { err }; }
    componentDidCatch(err, info) { console.error("[armory] render error", err, info); }
    render() {
      if (this.state.err) return <p className="lg-foot">The armory page failed to load.</p>;
      return this.props.children;
    }
  }

  // The three numbers ride the CS2 band; each one's working sits in the basis slab under it,
  // because which basis produced a number is part of the number (armory/CLAUDE.md).
  function Band({ b, change }) {
    const ex = b.executable;
    const has = change.delta_cents != null;
    return (
      <section className="gb g-cs2 lg-band">
        <img className="gm gm-cs2" src="/gaming/static/cs2o.svg" alt="CS2" />
        <div className="gb-id"><h2>Armory</h2><p>{`CS2 inventory · ${b.total_items} items`}</p></div>
        <div className="gb-n">
          <div><p>Marketable inventory</p><b>{usd(b.mark_cents)}</b><span>{`${b.priced_items} of ${b.total_items} priced${b.taken_at ? ` on ${b.taken_at.slice(0, 10)}` : ""}`}</span></div>
          <div><p>Executable</p><b>{ex ? `${usd0(ex.low_cents)} – ${usd0(ex.high_cents)}` : EM}</b><span>{ex ? `batched to ${ex.venue}` : "no venue board yet"}</span></div>
          <div><p>Since last snapshot</p><b>{has ? (change.delta_cents > 0 ? "+" : "") + usd(change.delta_cents) : EM}</b>
            <span className={`lg-verdict ${has && change.verdict === "real move" ? "real" : "noise"}`}>{has ? (change.verdict === "real move" ? change.verdict : "noise") : "first snapshot"}</span></div>
        </div>
      </section>
    );
  }

  // The reasoning behind each mark (module CLAUDE.md): adaptive window = shortest carrying the depth target; no midpoint, no blended venue;
  // a move counts as real only past the band, how far the mark can shift from which window each item landed on.
  function Basis({ b, change, windows }) {
    const ex = b.executable;
    const mix = windows.filter((w) => b.window_mix[w]).map((w) => `${b.window_mix[w]} on ${w}`).join(", ");
    const has = change.delta_cents != null;
    return (
      <section className="gx-slab g-cs2">
        <div className="gx-hd"><p className="k">How the three numbers are made</p><p className="k">no midpoint, no blended venue</p></div>
        <div className="lg-scroll"><table className="hub-table lg-tbl cards lg-bt">
          <thead><tr><th>Mark</th><th>Basis</th><th>Coverage</th><th>Fee or threshold</th></tr></thead>
          <tbody>
            <tr>
              <td className="name">Marketable inventory</td>
              <td data-l="Basis">sale median x qty</td>
              <td data-l="Coverage">{`${b.priced_items} of ${b.total_items} priced · ${mix}`}</td>
              <td data-l="Fee">{`${b.unmarketable_items} untradable at $0`}</td>
            </tr>
            <tr>
              <td className="name">Executable</td>
              <td data-l="Basis">{ex ? `batched to ${ex.venue}` : "no venue board yet"}</td>
              <td data-l="Coverage">{ex ? `${ex.covered} items${ex.uncovered_mark_cents ? ` · ${usd(ex.uncovered_mark_cents)} unlisted` : ""}` : EM}</td>
              <td data-l="Fee">{ex ? `${ex.seller_fee_pct.toFixed(1)}% + ${Math.trunc(ex.friction_pct[0])}–${Math.trunc(ex.friction_pct[1])}% friction` : EM}</td>
            </tr>
            <tr>
              <td className="name">Since last snapshot</td>
              <td data-l="Basis">{has ? `vs ${usd(change.prev_mark_cents)}` : "needs a second run"}</td>
              <td data-l="Coverage">{has ? change.prev_taken_at : EM}</td>
              <td data-l="Fee">{has ? <>{"real past "}<em>{usd(change.band_cents)}</em></> : EM}</td>
            </tr>
          </tbody>
        </table></div>
      </section>
    );
  }

  function Row({ r, idx }) {
    const cls = (t) => `num ${t && t > 0 ? "up" : ""}${t && t < 0 ? "down" : ""}`;
    return (
      <tr className={`${r.marketable ? "" : "dim"} ${idx === 4 ? "top-cut" : ""}`}>
        <td className="name"><a href={`/armory/i/${quote(r.name)}`}>{r.name}</a></td>
        <td className="num" data-l="Qty">{r.qty}</td>
        <td className="num" data-l="Mark">{r.marketable ? usd(r.mark_cents) : EM}</td>
        <td data-l="Window">{r.window || EM}</td>
        <td className="num" data-l="30d trades">{r.depth_30d || EM}</td>
        <td data-l="Confidence"><span className={`chip ${r.confidence === "n/a" ? "na" : r.confidence}`}>{r.confidence}</span></td>
        <td className={cls(r.trend_30d)} data-l="30d">{pct(r.trend_30d)}</td>
        <td className={cls(r.trend_90d)} data-l="90d">{pct(r.trend_90d)}</td>
        <td data-l="Route">{r.best_route || EM}</td>
      </tr>
    );
  }

  function Book({ data }) {
    const { b, change, windows } = data;
    const body = !b.rows.length ? (
      <section className="gx-slab g-cs2"><p className="lg-foot">No snapshot yet. Run <code>collect.py</code> and this fills in.</p></section>
    ) : (
      <>
        <Band b={b} change={change} />
        <Basis b={b} change={change} windows={windows} />
        <section className="gx-slab g-cs2">
          <div className="gx-hd"><p className="k">Holdings</p><p className="k">{`${b.rows.length} rows · top five are ${data.top5_share}% of the mark`}</p></div>
          <div className="lg-scroll"><table className="hub-table lg-tbl cards lg-hold">
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Qty</th>
                <th className="num">Mark</th>
                <th>Window</th>
                <th className="num">30d trades</th>
                <th>Confidence</th>
                <th className="num">30d</th>
                <th className="num">90d</th>
                <th>Route</th>
              </tr>
            </thead>
            <tbody>{b.rows.map((r, k) => <Row key={r.name} r={r} idx={k} />)}</tbody>
          </table></div>
        </section>
        <section className="gx-slab g-cs2">
          <div className="gx-hd"><p className="k">Reading the chips</p></div>
          <p className="lg-foot">
            <span className="chip solid">solid</span> is 30 or more trades inside a
            window of 7 days or shorter. <span className="chip thin">thin</span> means the window had to stretch to 30 or
            90 days to find that many. <span className="chip stale">stale</span> carries the last mark an item had and is
            never zeroed. <span className="chip na">n/a</span> is untradable and excluded from every total.
            A trend cell is blank where no daily sale series is stored for that item {EM} per-item history is pulled for
            the holdings carrying 95% of the value, and a substitute number in the same column would be a different
            quantity wearing the same label. Top five holdings are {data.top5_share}% of the mark.
            Route is the venue whose listing floor nets the most after its own seller fee; nothing is averaged across
            venues, because a blended price exists on zero exchanges.
          </p>
        </section>
      </>
    );
    return (
      <div className="hub-shell gaming-shell" data-screen-label="armory" data-react-mounted="armory-book">
        <Topbar crumb="armory" />
        <main className="gaming-body">
          <div className="gx g-cs2 lg">{body}</div>
        </main>
        <StatusStrip />
      </div>
    );
  }

  const root = document.getElementById("root");
  let shown = document.getElementById("armory-data").textContent;
  window.ArmoryUI.Book = Book;
  const app = ReactDOM.createRoot(root);
  const draw = () => app.render(<Boundary><Book data={JSON.parse(shown)} /></Boundary>);
  draw();

  // The data rides in the html, which may be the browser's kept copy: read the page again
  // behind it, now and on each return. A failed or kept answer leaves what is on screen.
  // ponytail: a promise chain, not await: the /jsx/ compiler turns async into 11 KB of generator code
  const reread = () => fetch(location.pathname)
    .then((r) => (r.ok && !r.headers.get("X-Hub-Kept") ? r.text() : ""))
    .then((html) => {
      const got = new DOMParser().parseFromString(html, "text/html").getElementById("armory-data")?.textContent;
      if (got && got !== shown) { shown = got; draw(); }
    })
    .catch(() => {});
  reread();
  hubRead.back(reread);
})();
