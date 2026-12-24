/* draft-page.jsx - the Forge Draft page body, as React.

   Reads api/draft every 0.5 s: the live champ select from the Windows poller
   (draft_feed), the engine's pick lists and team traits (draft_engine), and once he
   locks in, the build (build_engine). The app-wide ETag hook makes an unchanged poll
   a 304, and the page only re-renders when the body text changes.
   The head preflight in draft.html starts the first feed read, the catalog and the
   rune table; this component draws this browser's last copies until they land (forge-read.js).
   Read-only apart from Save as set, which posts through the existing api/sets. */
window.ForgeUI = window.ForgeUI || {};

(() => {
  const { useState, useEffect, useRef } = React;

  const ROLE = { top: 'Top', jungle: 'Jungle', mid: 'Mid', bot: 'Bot', support: 'Support' };
  const role = r => ROLE[r] || (r ? r[0].toUpperCase() + r.slice(1) : '');

  /* Short code, plain sentence. The detail is in the Hub log. */
  const ERRORS = {
    HUB_OFFLINE: 'The Hub is not answering, so this draft may be out of date. It picks up again by itself.',
    POLLER_OFFLINE: 'The Windows poller has not posted in the last few seconds. Showing the last draft it sent.',
    LCU_SHAPE: 'The League client sent a champ select this page cannot read. A client patch may have changed it.',
    BAKE_STALE: 'A data bake is older than the current patch, so some numbers are from the last one.',
    ENGINE: 'The draft engine failed on this draft. The picks below are missing until the next change.',
  };
  const errCode = e => (e || '').split(':')[0];

  function ago(sec) {
    if (sec == null) return '';
    const s = Math.max(0, Date.now() / 1000 - sec);
    if (s < 10) return `${s.toFixed(1)} s ago`;
    if (s < 90) return `${Math.round(s)} s ago`;
    if (s < 5400) return `${Math.round(s / 60)} min ago`;
    return `${Math.round(s / 3600)} h ago`;
  }

  const signed = v => (v > 0 ? '+' : '') + v.toFixed(1);

  const PROVIDERS = ['lolalytics', 'op.gg'];

  /* "physicalShare" -> "Physical share"; the few that camel case mangles are named. */
  const LABEL = { hardCC: 'Hard CC', softCC: 'Soft CC', damage10s: 'Damage in 10 s', towerDps: 'Tower DPS',
    pctHealthShare: '% health share', aoeShare: 'AoE share', earlyLate: 'Late-game lean' };
  const human = k => LABEL[k] || k.replace(/([A-Z])/g, ' $1').toLowerCase().replace(/^./, c => c.toUpperCase());

  function Portrait({ c, size }) {
    return c ? <img src={c.u} alt="" width={size} height={size} loading="lazy" /> : <span className="blank">?</span>;
  }

  /* ── archetype on a seat: closed chip, and the seat opened in place ───── */

  const WHY = { yours: 'your pick', items: 'from items', keystone: 'your keystone', set: 'your set', heuristic: 'heuristic', 'most-played': 'most-played' };
  const WHY_TONE = { yours: ' mine', items: ' items' };
  const WHY_NOTE = { 'api-miss': 'coachless: API miss', absent: 'coachless: none in this role', unbaked: 'coachless: not baked' };

  function ArchIcons({ arch, x }) {
    const k = x.R[String(arch.keystone)] || {};
    return (
      <span className="ax-icons">
        {k.icon ? <img className="ax-ic k" src={k.icon} alt={k.name || ''} title={k.name || ''} /> : null}
        {(arch.core || []).map(id => {
          const it = x.items[String(id)];
          return it ? <img className="ax-ic" key={id} src={it.u} alt={it.n} title={it.n} /> : null;
        })}
      </span>);
  }

  function ArchChip({ a, x, open, onToggle }) {
    const cur = a.list[a.index ?? 0];
    const k = x.R[String(cur.keystone)] || {};
    const data = x.mode && x.mode !== 'ranked' ? `${x.mode.toUpperCase()} data · ` : '';
    return (
      <React.Fragment>
        <button type="button" className="ax-btn ax-open" aria-expanded={open} onClick={onToggle}>
          <ArchIcons arch={cur} x={x} />
          <span className="ax-k">{k.name || cur.keystone}</span>
          <span className="ax-count">{`${a.n || 1}/${a.of}`}</span>
        </button>
        <div className={`ax-prov${WHY_TONE[a.why] || ''}`}>{data + (WHY[a.why] || a.why)}</div>
      </React.Fragment>);
  }

  /* coachless beside the lolalytics win rate: each reading says what it is conditioned
     on, and one coachless does not have is struck. */
  function Wpa({ arch, x }) {
    const cl = arch.coachless || {};
    if (cl.state !== 'ok') return <span className="ax-meta"><s>{WHY_NOTE[cl.state] || 'coachless: no reading'}</s></span>;
    const nm = (v, label) => v ? `${label} ${signed(v.wpa)}` : null;
    const ks = x.R[String(arch.keystone)]?.name || arch.keystone;
    const its = (arch.core || []).map(id => ({ label: x.items[String(id)]?.n || id, v: cl.items?.[String(id)] }));
    return (
      <span className="ax-meta">
        {'WPA '}{cl.keystone ? nm(cl.keystone, ks) : <s>{ks}</s>}{` (${cl.keystoneConditioning})`}
        {' · '}{its.map((t, i) => <React.Fragment key={i}>{i ? ', ' : ''}{t.v ? nm(t.v, t.label) : <s>{t.label}</s>}</React.Fragment>)}
        {` (${cl.itemsConditioning})`}
      </span>);
  }

  function ArchBody({ champ, a, x }) {
    const cur = a.list[a.index ?? 0];
    const name = id => x.items[String(id)]?.n || id;
    const path = arch => (arch.path || []).length
      ? `then ${arch.path.map(p => `${p.items.slice((arch.core || []).length).map(name).join(' + ')} (${p.games.toLocaleString()})`).join(', ')}`
      : 'no third item reading';
    const ks = x.R[String(cur.keystone)]?.name || cur.keystone;
    const q = a.identity;
    return (
      <div className="ax-body">
        {a.list.map((arch, i) => (
          <button type="button" className={`ax-row${i === (a.index ?? 0) ? ' on' : ''}`} key={arch.id}
            onClick={() => x.onPick(champ, arch.id)}>
            <ArchIcons arch={arch} x={x} />
            <span className="ax-name">{(arch.core || []).map(name).join(' + ')}</span>
            <span className="ax-meta">{`${arch.wr == null ? '–' : arch.wr.toFixed(1)}% · ${arch.games == null ? '–' : arch.games.toLocaleString()} games`}</span>
            <Wpa arch={arch} x={x} />
            <span className="ax-path">{path(arch)}</span>
          </button>))}
        <div className="ax-foot">
          <span className="ax-meta">{`${Math.round(cur.share * 100)}% of role · ${Math.round(cur.keystoneShare * 100)}% of ${ks}`}</span>
          <span className="ax-pills">{(a.sources || []).map(s => (
            <span className={`pill${s.struck ? ' off' : ''}`} key={s.name}>{s.label}</span>))}</span>
          {a.role ? <a className="ax-learn" href={`/forge/c/${encodeURIComponent(champ)}/${encodeURIComponent(a.role)}?arch=${encodeURIComponent(cur.id)}`}>{`Learn ${champ}`}</a> : null}
          {q ? <p className="ax-quote">{`"${q.quote}" `}{/^https:\/\//.test(q.url) ? <a href={q.url} target="_blank" rel="noopener">3 Minute guide</a> : null}</p> : null}
          {(a.spikes?.rows || []).map((r, n) => (
            <p className="ax-quote" key={`sp${n}`}>{`Spikes${a.spikes.rows.length > 1 ? ` (${r.label})` : ''}: ${[r.items, r.levels && `levels ${r.levels}`].filter(Boolean).join(' \u00b7 ')}${r.oldItems ? ' (pre-2024 items)' : ''}${r.authored ? ' (written by Claude)' : ''}.${r.tips}`}</p>))}
          {x.msg ? <span className="ax-meta" role="status">{x.msg}</span> : null}
        </div>
      </div>);
  }

  // One champion's chip (under the seat's name) and open body (full seat width).
  function archSeat(x, c) {
    const a = c && x.arch[c.n];
    if (!a) return {};
    if (!a.list?.length) return { chip: a.note ? <div className="ax-prov">{a.note}</div> : null };
    const open = x.open === c.n;
    return { chip: <ArchChip a={a} x={x} open={open} onToggle={() => x.toggle(c.n)} />,
      body: open ? <ArchBody champ={c.n} a={a} x={x} /> : null };
  }

  // Mino's Viego guide on an enemy seat: matchup tier on the likely jungler, possession
  // tier on everyone, his notes in a fold. advice.mino is null unless he plays Viego.
  const MINO_TONE = { nightmare: 'hard', difficult: 'hard', favorable: 'easy', free: 'easy',
    perfect: 'easy', great: 'easy', useless: 'hard' };
  const SNAP = [['invadePressure', 'invade'], ['oneVOneThreat', '1v1'], ['tempo', 'tempo']];
  const Tier = ({ t, suffix }) => <span className={`mn-tier ${MINO_TONE[t.tier] || ''}`}>{t.label}{suffix || ''}</span>;
  const points = t => (t || '').split(/\n\n+/).filter(Boolean);
  function minoSeat(advice, c, role, x) {
    const m = c && advice?.mino?.[c.n];
    if (!m) return {};
    const mu = role === 'jungle' ? m.matchup : null, po = m.possess;
    const up = mu?.upgrade && x.items[String(mu.upgrade.id)];
    const rich = mu && (mu.note || mu.snapshot || mu.danger || up) || po?.note;
    return {
      chip: <div className="ax-prov mino">{mu ? <Tier t={mu} suffix=" matchup" /> : null}
        {po ? <Tier t={po} suffix=" possess" /> : null}</div>,
      body: rich ? (
        <details className="ax-body mino-note">
          <summary>Mino</summary>
          {mu ? <section>
            <div className="mn-chips"><Tier t={mu} />
              {mu.style ? <span className="mn-chip">{mu.style}</span> : null}
              {mu.ban ? <span className="mn-chip hard">{mu.ban === 'Minos Ban' ? "Mino's ban" : mu.ban}</span> : null}</div>
            {mu.snapshot ? <div className="mn-snap">{SNAP.filter(([k]) => mu.snapshot[k]).map(([k, lab]) =>
              <div key={k} title={`${lab} ${mu.snapshot[k]} of 5`}><span>{lab}</span>
                <span className="mn-pips">{[1, 2, 3, 4, 5].map(n => <i key={n} className={n <= mu.snapshot[k] ? 'on' : ''} />)}</span></div>)}</div> : null}
            {mu.danger || up ? <div className="mn-chips">
              {mu.danger ? <span className="mn-chip hard">{`danger: ${mu.danger.title}${mu.danger.detail ? `, ${mu.danger.detail}` : ''}`}</span> : null}
              {up ? <span className="mn-chip"><img src={up.u} alt="" width="18" height="18" />{`${up.n}${mu.upgrade.order ? ` ${mu.upgrade.order}` : ''}`}</span> : null}</div> : null}
            {mu.note ? <ul>{points(mu.note).map((p, i) => <li key={i}>{p}</li>)}</ul> : null}
          </section> : null}
          {po?.note ? <section><div className="mn-chips"><Tier t={po} suffix=" possess" /></div>
            <ul>{points(po.note).map((p, i) => <li key={i}>{p}</li>)}</ul></section> : null}
        </details>) : null,
    };
  }

  /* ── side columns ─────────────────────────────────────────────────────── */

  // What this seat banned: on the enemy side it is also the engine's role hint.
  const banLine = (k, byKey) => k && byKey[k] ? <div className="r">{`banned ${byKey[k].n}`}</div> : null;

  // Seat order on both sides, shared by the seats and the ban tiles level with them.
  const allySeats = draft => [...(draft.allies || []), { ...(draft.me || {}), isMe: true }].sort((a, b) => a.cellId - b.cellId);
  const enemyBans = draft => {
    const all = [...(draft.enemies || []).map(e => e.ban), ...(draft.pendingEnemyBans || [])];
    return Array.from({ length: 5 }, (_, i) => all[i]);
  };

  // One struck tile per seat, in that seat's row (Workbench set forge-draft-bans, pick F,
  // with his note "in line with every pick").
  function BanCol({ side, keys, byKey }) {
    return (
      <div className={`card bancol ${side}`} id={side === 'us' ? 'bans-us' : 'bans-them'}>
        <p className="banlab">{side === 'us' ? 'Your bans' : 'Their bans'}</p>
        {keys.map((k, i) => {
          const c = k > 0 ? byKey[k] : null;
          return <div className="ban" key={i}>{c
            ? <span className="tile"><img src={c.u} alt={`banned ${c.n}`} title={c.n} width="64" height="64" /></span>
            : <span className="tile none">no ban</span>}</div>;
        })}
      </div>
    );
  }

  function YourTeam({ draft, byKey, x }) {
    const seats = allySeats(draft);
    return (
      <div className="card" id="allies">{seats.map(s => {
        if (s.isMe) {
          const c = byKey[s.championId || s.hover];
          const locked = !!s.championId;
          const n = locked ? `${c ? c.n : '?'} (you)` : (c ? `${c.n} (you)` : 'You');
          const r = `${role(s.role)} · ${locked ? 'locked' : (s.hover ? 'hovering' : 'picking now')}`;
          const ax = archSeat(x, c);
          return (
            <div className={`seat me${!locked && s.hover ? ' hover' : ''}`} key="me" data-me="1">
              <Portrait c={c} size={64} />
              <div><div className="n">{n}</div><div className="r">{r}</div>{banLine(s.ban, byKey)}{ax.chip}</div>
              {ax.body}
            </div>
          );
        }
        const c = byKey[s.championId];
        const ax = archSeat(x, c);
        return (
          <div className={`seat${s.provisional ? ' hover' : ''}`} key={s.cellId}>
            <Portrait c={c} size={64} />
            <div><div className="n">{c ? c.n : 'Not locked'}</div>
              <div className="r">{role(s.role)}{s.provisional ? ' · hovering' : ''}</div>{banLine(s.ban, byKey)}{ax.chip}</div>
            {ax.body}
          </div>
        );
      })}</div>
    );
  }

  function EnemyTeam({ draft, advice, byKey, x }) {
    const roles = advice?.teams?.enemyRoles || {};
    const locked = (draft.enemies || []).map(e => byKey[e.championId]);
    const slots = [...locked, ...Array(Math.max(0, 5 - locked.length)).fill(null)];
    const bans = [...(draft.enemies || []).map(e => e.ban), ...(draft.pendingEnemyBans || [])];
    return (
      <div className="card" id="enemies">{slots.map((c, i) => {
        const ax = archSeat(x, c), mn = minoSeat(advice, c, c && roles[c.n], x);
        return (
          <div className="seat" key={i}>
            <Portrait c={c} size={64} />
            <div><div className="n">{c ? c.n : 'Not locked'}</div>
              <div className="r">{c ? (roles[c.n] ? `likely ${roles[c.n]}` : 'role unclear') : 'picking'}</div>{banLine(bans[i], byKey)}{ax.chip}{mn.chip}</div>
            {ax.body}{mn.body}
          </div>);
      })}</div>
    );
  }

  /* ── pick lists ───────────────────────────────────────────────────────── */

  function PickList({ rows, byName, ranked, empty }) {
    if (!rows.length) return <p className="quiet">{empty}</p>;
    return rows.map((p, i) => {
      const c = byName[p.champ];
      const nodata = p.total == null;
      // Both provider pills on every row: lit when that provider had a reading for
      // this draft, dimmed (with the reason on hover) when it had none.
      const read = new Set(Object.values(p.sources || {}).flatMap(v => v.split(' + ')));
      return (
        <div className={`pick${nodata ? ' nodata' : ''}`} key={p.champ}>
          <span className="rank">{ranked ? i + 1 : ''}</span>
          <Portrait c={c} size={40} />
          <div>
            <div><span className="n">{p.champ}</span>
              {nodata ? null : <span className={`sc ${p.total >= 0 ? 'up' : 'down'}`}>{signed(p.total)}</span>}</div>
            <div className="why">{p.reason}</div>
          </div>
          <span className="pills">{nodata ? null : PROVIDERS.map(s => read.has(s)
            ? <span className="pill" key={s}>{s}</span>
            : <span className="pill off" key={s} title={`${s}: no reading for ${p.champ} in this draft`}>{s}</span>)}</span>
        </div>
      );
    });
  }

  /* ── locked: plan, build, runes ───────────────────────────────────────── */


  function Build({ build, items, skills }) {
    const steps = [...(build.items || []), ...(build.boots ? [{ ...build.boots, boots: true }] : [])]
      .sort((a, b) => a.slot - b.slot);
    return (
      <div className="card" id="build">
        {build.set ? <div className="note">{steps.some(s => s.source === 'set')
          ? `Items swapped in from your set ${build.set.name}.`
          : `No counter swaps from ${build.set.name}`}</div> : null}
        {steps.map(s => {
          const it = items[String(s.itemId)];
          return (
            <div className={s.thin ? 'step thin' : 'step'} key={`${s.slot}-${s.itemId}`}>
              {it ? <img src={it.u} alt="" /> : <span></span>}
              <div>
                <div className="n"><span className="no">{s.slot}</span>{it ? it.n : s.itemId}</div>
                {/* the repeated "Next in the Mino order" line is the numbering now */}
                {s.why && !s.why.startsWith("Next in the Mino") ? <div className="why">{s.why}</div> : null}
                {s.counter?.why?.length ? <div className="why">{`Counters: ${s.counter.why.join('; ')}.`}</div> : null}
                {s.replaced && !s.replaced.damage ? <div className="why">{`Score ${s.counter.score} vs ${s.replaced.score} for ${items[String(s.replaced.itemId)]?.n || s.replaced.itemId}.`}</div> : null}
              </div>
              {/* the source pill only when it says more than the BUILD header (mark 2026-11-10-043606 #1) */}
              {s.thin ? <span className="pill">{`thin, ${s.lolalytics.n.toLocaleString()} games`}</span>
                : s.source === 'set' ? <span className="pill">your set</span>
                : s.source !== build.source ? <span className="pill">{s.source}</span> : null}
            </div>
          );
        })}
        {build.heal ? <Heal heal={build.heal} items={items}
          inBuild={steps.some(s => s.itemId === build.heal.pick)} /> : null}
        <SkillRow skills={skills} />
      </div>
    );
  }

  /* Max order from which ability reaches max rank (its 5th point) first, R excluded, then the first three levels. */
  const fifth = lv => (lv.length >= 5 ? [...lv].sort((x, y) => x - y)[4] : 100 - lv.length);

  function SkillRow({ skills }) {
    if (!skills?.order || !skills.levels) return null;
    const max = ['Q', 'W', 'E'].filter(k => skills.levels[k]?.length)
      .sort((a, b) => fifth(skills.levels[a]) - fifth(skills.levels[b]));
    return (
      <div className="note" id="skills">
        {`Max ${max.join(' > ')}. First levels: ${skills.order.slice(0, 3).split('').join(' ')}.`}
      </div>
    );
  }

  /* ARAM: Mayhem: metasrc's build (or the ARAM fallback) and its top augments per
     rarity. No rune card: the mode has no runes. */
  function MayhemBuild({ build, items }) {
    const row = (id, label) => {
      const it = items[String(id)];
      return (
        <div className="step" key={`${label}-${id}`}>
          {it ? <img src={it.u} alt="" /> : <span></span>}
          <div><div className="n">{it ? it.n : id}</div></div>
        </div>
      );
    };
    return (
        <div className="card" id="build">
          <div className="note">{build.source === 'aram'
            ? `metasrc had no Mayhem build for ${build.champ}: this is the ARAM build${build.games ? `, ${build.games.toLocaleString()} games at ${build.wr}%` : ''}.`
            : `metasrc's Mayhem build over ${(build.games || 0).toLocaleString()} games${build.oldPatch ? `, read on patch ${build.oldPatch}` : ''}. metasrc gives tiers, not win rates.`}
            {build.starting?.length ? ` Start: ${build.starting.map(i => items[String(i)]?.n || i).join(', ')}.` : ''}</div>
          {(build.items || []).map(s => row(s.itemId, s.slot))}
          {build.boots ? row(build.boots.itemId, 'Boots') : null}
        </div>
    );
  }

  function Augments({ aug }) {
    return Object.keys(aug || {}).length ? <div className="card" id="augments">
          {['Silver', 'Gold', 'Prismatic'].filter(r => aug[r]?.length).map(r => (
            <div className="step" key={r}>
              <span></span>
              <div><span className="n">{r}</span><div className="why">{aug[r].join(', ')}</div></div>
            </div>
          ))}
        </div> : <div className="card"><p className="quiet">No Mayhem augment read for this champion.</p></div>;
  }

  /* Mortal Reminder vs Lord Dominik's, in net HP over the kill window. */
  function Heal({ heal, items, inBuild }) {
    const nm = id => items[String(id)]?.n || id;
    const T = Object.entries(heal.T || {}).map(([k, v]) => `${k} ${v.toFixed(1)} s`).join(', ');
    return (
      <div className="heal note" id="heal">
        <div><b>{nm(heal.pick)}</b>{' comes out ahead in the heal math.'}
          {inBuild ? '' : ' The build above keeps its own order; swap it in if you trust the math.'}</div>
        <div className="nums">{'Mortal Reminder '}<b>{Math.round(heal.mortal).toLocaleString()}</b>
          {' net HP · Lord Dominik\'s '}<b>{Math.round(heal.dominik).toLocaleString()}</b>
          {` · gold gap ${heal.goldGap}`}</div>
        <div>{`Kill window T: ${T || 'none'}. ${heal.assumption}`}</div>
      </div>
    );
  }

  function Runes({ build, runes }) {
    const r = build.runes;
    if (!r) return <p className="quiet">No rune page for this champion yet.</p>;
    const R = runes.runes || {}, Tr = runes.trees || {};
    const rules = Object.fromEntries((build.runeRules || []).map(x => [x.runeId, x]));
    const row = (id, label) => {
      const x = R[String(id)] || {};
      const rule = rules[id];
      return (
        <div className="rune" key={`${label}-${id}`}>
          {x.icon ? <img src={x.icon} alt="" /> : <span></span>}
          <div>
            <div><span className="n">{x.name || id}</span><span className="t">{label}</span></div>
            <div className={`why${rule ? ' rule' : ''}`}>{rule ? `rule: ${rule.why}` : `${r.source} page`}</div>
          </div>
        </div>
      );
    };
    const tree = id => Tr[String(R[String(id)]?.tree)]?.name || '';
    const shardNames = (r.shards || []).map(id => R[String(id)]?.name || id).join(' / ');
    return (
      <div className="card" id="runes">
        {row(r.keystone, `${tree(r.keystone)} keystone`)}
        {(r.primary || []).map(id => row(id, tree(id)))}
        {(r.secondary || []).map(id => row(id, tree(id)))}
        <div className="rune"><span></span><div><div><span className="n">Shards</span>
          <span className="t">{shardNames}</span></div></div></div>
        {(build.skipped || []).map((s, i) => <div className="note" key={i}>{`Skipped ${s.rule}`}</div>)}
        <div className="note">Manual entry</div>
      </div>
    );
  }

  function Plan({ plan }) {
    if (!plan) return null;
    const lead = `Your job: ${plan.job}${plan.sharedWith ? `, shared with ${plan.sharedWith}` : ''}.`;
    const covers = Object.entries(plan.covers || {});
    const byAlly = {};
    covers.forEach(([job, who]) => { (byAlly[who] = byAlly[who] || []).push(job); });
    const rest = Object.entries(byAlly).map(([who, jobs]) => `${who} covers ${jobs.join(' and ')}`).join('; ');
    return (
      <div className="card plan" id="plan">
        {plan.provisional ? <span className="prov">provisional</span> : null}
        <b>{lead}</b>{rest ? ` ${rest}.` : ''}
      </div>
    );
  }

  /* Save the advised build as a Forge set, so it lands on the Champions shelf. */
  function SaveSet({ build, patch, champ, R }) {
    const [msg, setMsg] = useState('');
    const [busy, setBusy] = useState(false);
    const save = () => {
      setBusy(true);
      const steps = [...(build.items || []), ...(build.boots ? [build.boots] : [])].sort((a, b) => a.slot - b.slot);
      const r = build.runes;
      const tree = id => R[String(id)]?.tree;
      const runes = r ? {
        primary: tree(r.keystone), keystone: r.keystone, rows: r.primary,
        secondary: tree((r.secondary || [])[0]), sec: r.secondary,
        shards: { offense: r.shards[0], flex: r.shards[1], defense: r.shards[2] }, alts: [],
      } : null;
      const body = {
        name: `Draft ${build.champ} ${role(build.role)}`, patch, champion: build.champ, role: build.role,
        champions: champ ? [champ.k] : [],
        blocks: [{ type: 'Draft build', items: steps.map(s => ({ id: String(s.itemId), count: 1, note: s.why })) }],
        runes,
      };
      ForgeUI.postSet(body)
        .then(({ ok, declined, out }) => setMsg(ok ? `Saved as ${body.name}` : declined ? 'Not saved' : (out.error || 'save failed')))
        .catch(e => setMsg(String(e)))
        .finally(() => setBusy(false));
    };
    return <div className="save"><button type="button" id="saveSet" onClick={save} disabled={busy}>Save as set</button>
      <span role="status">{msg}</span></div>;
  }

  /* ── team traits ──────────────────────────────────────────────────────── */

  function traitVal(v) {
    if (v && typeof v === 'object') return 'max' in v ? v.max : null;
    return typeof v === 'number' ? v : null;
  }
  const fmt = (name, v) => /Share$/.test(name) ? `${Math.round(v * 100)}%`
    : Math.abs(v) >= 100 ? Math.round(v).toLocaleString() : (Number.isInteger(v) ? String(v) : v.toFixed(1));

  // The traits worth a glance during champ select; the rest fold under "More traits".
  const KEY_TRAITS = ['physicalShare', 'magicShare', 'damage10s', 'hardCC', 'engage', 'frontline', 'peel', 'dive'];

  function TraitRow({ t }) {
    // Fixed scale from the whole champion pool (engine's trait_scales), not the bigger team.
    const top = t.scale || Math.max(Math.abs(t.a), Math.abs(t.e)) || 1;
    return (
      <div className={`tr${t.gap ? ' gap' : ''}`} data-trait={t.name}>
        <span className="bar"><HubCharts.BarTrack className="tr-track" end value={Math.abs(t.a)} max={top} tone={t.gap ? 'gold' : null} /></span>
        <span className="lab"><span>{fmt(t.name, t.a)}</span><span>{human(t.name)}{t.gap ? ' · gap' : t.gapState === 'partial' ? ' · partial' : ''}</span>
          <span>{fmt(t.name, t.e)}</span></span>
        <span className="bar"><HubCharts.BarTrack className="tr-track" value={Math.abs(t.e)} max={top} tone="nerf" /></span>
      </div>
    );
  }

  function Traits({ traits }) {
    const rows = (traits || []).map(t => ({ ...t, a: traitVal(t.ally), e: traitVal(t.enemy) }))
      .filter(t => t.a != null && t.e != null && (t.a || t.e || t.gap || t.gapState));
    if (!rows.length) return <p className="quiet">No traits until a champion locks.</p>;
    const key = rows.filter(t => t.gap || t.gapState || KEY_TRAITS.includes(t.name))
      .sort((x, y) => (y.gap - x.gap) || (KEY_TRAITS.indexOf(x.name) - KEY_TRAITS.indexOf(y.name)));
    const rest = rows.filter(t => !key.includes(t));
    const left = rows[0].excluded?.ally || [], right = rows[0].excluded?.enemy || [];
    return (
      <React.Fragment>
        <div className="tkey"><span>your team</span><span>theirs</span></div>
        <div className="traits">{key.map(t => <TraitRow t={t} key={t.name} />)}</div>
        {rest.length ? <details className="more">
          <summary>{`More traits (${rest.length})`}</summary>
          <div className="traits">{rest.map(t => <TraitRow t={t} key={t.name} />)}</div>
        </details> : null}
        <div className="note">{'Damage-weighted (10 s fight). '
          + (left.length || right.length ? `No trait data yet: ${[...left, ...right].join(', ')}.` : '')}</div>
      </React.Fragment>
    );
  }

  /* ── page ─────────────────────────────────────────────────────────────── */

  /* ── mock draft: he picks every seat; the mock route runs the same engine ── */

  const MOCK = new URLSearchParams(location.search).has('mock');
  const ROLES = ['top', 'jungle', 'mid', 'bot', 'support'];
  const MOCK0 = { me: '', role: 'jungle', locked: false,
    allies: ['', '', '', ''].map((c, i) => ({ c, r: ROLES.filter(x => x !== 'jungle')[i] })),
    enemies: ['', '', '', '', ''], bans: [], game: '' };

  function mockUrl(m) {
    const q = new URLSearchParams({ locked: m.locked ? '1' : '0', role: m.role });
    if (m.me) q.set('me', m.me);
    q.set('allies', m.allies.filter(a => a.c).map(a => `${a.c}:${a.r}`).join(','));
    q.set('enemies', m.enemies.filter(Boolean).join(','));
    if (m.bans.length) q.set('bans', m.bans.join(','));
    const picks = Object.entries(m.picks || {}).map(([c, id]) => `${c}:${id}`).join(',');
    if (picks) q.set('picks', picks);
    if (m.queue) q.set('queue', m.queue);
    return `api/draft/mock?${q}`;
  }

  // A random draft around his seat: his champion and role stay, every other seat
  // gets a champion who plays that role (api/draft/roles), no repeats.
  function shuffle(m, roles, byName) {
    const taken = new Set(m.me ? [String(m.me)] : []);
    const any = (names) => {
      const free = names.map(n => byName[n]).filter(c => c && !taken.has(String(c.k)));
      if (!free.length) return '';
      const c = free[Math.floor(Math.random() * free.length)];
      taken.add(String(c.k));
      return String(c.k);
    };
    const me = m.me || any(roles[m.role] || []);
    const allies = m.allies.map(a => ({ ...a, c: any(roles[a.r] || []) }));
    const enemies = ROLES.map(r => any(roles[r] || []));
    return { ...m, me, allies, enemies, bans: [], game: '', queue: null, picks: {} };
  }

  // The seat pickers. One champion fills one seat, so a champion already
  // used is greyed out everywhere else.
  function pickers(m, _setM, champs) {
    const used = new Set([m.me, ...m.allies.map(a => a.c), ...m.enemies].filter(Boolean).map(String));
    const champ = (value, onChange, label) => (
      <select className="pickc" aria-label={label} value={value} onChange={e => onChange(e.target.value)}>
        <option value="">{label}</option>
        {champs.map(c => <option key={c.k} value={c.k}
          disabled={used.has(String(c.k)) && String(c.k) !== String(value)}>{c.n}</option>)}
      </select>);
    const role = (value, onChange, label) => (
      <select className="pickr" aria-label={label} value={value} onChange={e => onChange(e.target.value)}>
        {ROLES.map(r => <option key={r} value={r}>{r}</option>)}
      </select>);
    const at = (arr, i, v) => arr.map((x, j) => j === i ? v : x);
    return { champ, role, at };
  }

  // One formatter for the whole list: toLocaleString builds a new one per game, 42 ms before the first picture.
  const whenFmt = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const when = at => whenFmt.format(new Date(at));

  // A past game from his op.gg history, seated as it was: his champion hovering
  // (tick locked in for the build), allies by role, the enemy five, and the
  // game's bans kept out of the pick lists without being drawn.
  function PastGame({ m, setM }) {
    const { history } = window.ForgeUI.useReads();
    const games = Array.isArray(history) ? history : null;
    const [said, setMsg] = useState('');
    const msg = said || (history && !games ? 'op.gg history unavailable' : '');
    const pick = id => {
      const g = (games || []).find(x => x.id === id);
      if (!g) return;
      setMsg('loading the lobby');
      fetch(`api/draft/history?${new URLSearchParams({ id: g.id, at: g.at })}`).then(r => r.json()).then(lb => {
        if (lb.error) { setMsg('op.gg could not load that game'); return; }
        const s = k => (k == null ? '' : String(k));
        setM({ ...MOCK0, me: s(lb.me.k), role: lb.me.role || 'jungle', game: id, bans: lb.bans,
          queue: g.queue === 'ARAM' ? 450 : null,
          allies: lb.allies.map(a => ({ c: s(a.k), r: a.role || 'top' })),
          enemies: [...lb.enemies.map(s), '', '', '', '', ''].slice(0, 5) });
        setMsg('');   // the W or L is already in the picked option
      }).catch(() => setMsg('op.gg could not load that game'));
    };
    const queue = q => ({ SOLORANKED: 'Solo', FLEXRANKED: 'Flex', NORMAL: 'Normal', ARAM: 'ARAM' }[q] || q);
    return (
      <React.Fragment>
        <select id="pastGame" aria-label="Past game" value={m.game} disabled={!games} onChange={e => pick(e.target.value)}>
          <option value="">{games ? 'Past game' : 'Past game (loading)'}</option>
          {(games || []).map(g => <option key={g.id} value={g.id}>
            {`${when(g.at)} · ${g.champion} ${role(g.role)} · ${queue(g.queue)} · ${g.win ? 'W' : 'L'}`}</option>)}
        </select>
        {msg ? <span className="quiet" role="status">{msg}</span> : null}
      </React.Fragment>);
  }

  function MockTeam({ m, setM, champs, byKey, x }) {
    const { champ, role, at } = pickers(m, setM, champs);
    const c = byKey[m.me];
    const me = archSeat(x, c);
    return (
      <div className="card" id="allies">
        <div className={`seat me${m.me && !m.locked ? ' hover' : ''}`} data-me="1">
          <Portrait c={c} size={64} />
          <div>{champ(m.me, v => setM({ ...m, me: v }), 'You: pick a champion')}
            <div className="r">{role(m.role, v => setM({ ...m, role: v }), 'Your role')}
              <label><input type="checkbox" checked={m.locked}
                onChange={e => setM({ ...m, locked: e.target.checked })} /> locked in</label></div>{me.chip}</div>
          {me.body}
        </div>
        {m.allies.map((a, i) => {
          const ax = archSeat(x, byKey[a.c]);
          return (
            <div className="seat" key={i}>
              <Portrait c={byKey[a.c]} size={64} />
              <div>{champ(a.c, v => setM({ ...m, allies: at(m.allies, i, { ...a, c: v }) }), `Ally ${i + 1}`)}
                <div className="r">{role(a.r, v => setM({ ...m, allies: at(m.allies, i, { ...a, r: v }) }), `Ally ${i + 1} role`)}</div>{ax.chip}</div>
              {ax.body}
            </div>);
        })}
      </div>);
  }

  function MockEnemies({ m, setM, champs, byKey, advice, x }) {
    const { champ, at } = pickers(m, setM, champs);
    const roles = advice?.teams?.enemyRoles || {};
    return (
      <div className="card" id="enemies">{m.enemies.map((k, i) => {
        const c = byKey[k];
        const ax = archSeat(x, c), mn = minoSeat(advice, c, c && roles[c.n], x);
        return (
          <div className="seat" key={i}>
            <Portrait c={c} size={64} />
            <div>{champ(k, v => setM({ ...m, enemies: at(m.enemies, i, v) }), `Enemy ${i + 1}`)}
              <div className="r">{c ? (roles[c.n] ? `likely ${roles[c.n]}` : 'role unclear') : 'empty'}</div>{ax.chip}{mn.chip}</div>
            {ax.body}{mn.body}
          </div>);
      })}</div>);
  }

  function DraftPage() {
    const R = window.ForgeUI.useReads();
    const { catalog: cat = null, runes = null, roles = null } = R;
    const [mk, setMk] = useState(MOCK0);
    // the mock draft on screen and the address it answers
    const [mock, setMock] = useState(() => ({ url: '', d: MOCK ? hubRead.last(mockUrl(MOCK0))?.data : null }));
    // A copy waits the moment the champion list takes: without it every seat is a "?".
    const D = MOCK ? mock.d : cat || R.how.draft === 'live' ? R.draft : null;
    const [, tick] = useState(0);
    const [openSeat, setOpenSeat] = useState(null);
    const [pickMsg, setPickMsg] = useState('');
    const last = useRef('');
    const [hubOff, setHubOff] = useState(false);   // three polls in a row failed

    useEffect(() => {
      document.getElementById('forge-root').setAttribute('data-react-mounted', 'forge-draft');
      if (MOCK) return undefined;                  // mock mode never reads or polls the live feed
      const F = window.__FORGE;
      let stop = false, bad = 0, busy = false, next = 0;
      const soon = () => { clearTimeout(next); if (!stop) next = setTimeout(poll, 500); };
      const poll = () => {
        if (stop || busy || document.hidden) return;   // hidden: `seen` starts it again
        busy = true;
        fetch('api/draft', { cache: 'no-cache' })
          .then(r => { if (!r.ok || r.headers.get('X-Hub-Kept')) throw new Error(String(r.status)); return r.text(); })
          .then(t => {
            if (t !== last.current || F.get().how.draft !== 'live') { F.put('draft', JSON.parse(t)); last.current = t; }
            bad = 0;
            setHubOff(false);
          })
          .catch(() => { if (++bad >= 3) setHubOff(true); })
          .finally(() => { busy = false; soon(); });
      };
      const seen = () => { if (!document.hidden) soon(); };
      document.addEventListener('visibilitychange', seen);
      soon();
      const clock = setInterval(() => tick(n => n + 1), 1000);   // the "x s ago" text
      return () => { stop = true; clearTimeout(next); clearInterval(clock); document.removeEventListener('visibilitychange', seen); };
    }, []);

    useEffect(() => {
      if (!MOCK) return undefined;
      const url = mockUrl(mk);
      let stop = null;
      const get = () => {
        stop?.();
        stop = hubRead(url, (d, { kept }) => { if (d) setMock(m => (kept && m.url === url ? m : { url, d })); });
      };
      get();
      // op.gg synergy is fetched off the request path, so ask again while it lands.
      const later = [2000, 5000].map(ms => setTimeout(get, ms));
      const back = hubRead.back(get);
      return () => { stop(); back(); later.forEach(clearTimeout); };
    }, [mk]);

    useEffect(() => {
      if (!openSeat) return undefined;
      const key = e => {
        if (e.key !== 'Escape') return;
        document.querySelector('.ax-open[aria-expanded="true"]')?.focus();
        setOpenSeat(null);
      };
      const down = e => { if (!e.target.closest('.seat')) setOpenSeat(null); };
      document.addEventListener('keydown', key);
      document.addEventListener('mousedown', down);
      return () => { document.removeEventListener('keydown', key); document.removeEventListener('mousedown', down); };
    }, [openSeat]);

    const byKey = {}, byName = {}, items = {};
    (cat?.champs || []).forEach(c => { byKey[c.k] = c; byName[c.n] = c; });
    (cat?.items || []).forEach(i => { items[i.id] = i; });

    const draft = D?.draft;
    const advice = D?.advice;
    const build = D?.build;
    const onPick = (champ, id) => {
      if (MOCK) { setMk(m => ({ ...m, picks: { ...m.picks, [champ]: id } })); return; }
      window.ForgeUI.write('api/draft/pick', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ champion: champ, archetypeId: id }) })
        .then(res => res.json().then(j => setPickMsg(res.ok ? '' : (j.error || j.message || 'pick not saved'))))
        .catch(e => setPickMsg(String(e)));
    };
    const x = { arch: advice?.archetypes || {}, mode: advice?.mode, items, R: runes?.runes || {}, open: openSeat, msg: pickMsg,
      toggle: n => { setPickMsg(''); setOpenSeat(o => (o === n ? null : n)); }, onPick };
    // An open seat is one champion: once they leave the draft it stays closed, here and next game.
    useEffect(() => {
      if (openSeat && advice && !advice.archetypes?.[openSeat]) setOpenSeat(null);
    }, [advice, openSeat]);
    // With nothing to replay, the offline sentence is the middle card's job.
    const err = hubOff ? 'HUB_OFFLINE' : D?.engineError || (D?.error === 'POLLER_OFFLINE' && !D?.draft ? null : D?.error);
    const meChamp = draft?.me?.championId ? byKey[draft.me.championId] : null;

    // a copy is the last draft this browser saw, so it is not called live until the Hub has answered
    const status = hubOff ? 'offline' : !D || (!MOCK && ['copy', 'old'].includes(R.how.draft)) ? 'loading' : D.status;
    const statusWord = { live: 'live', idle: 'waiting for champ select', offline: 'offline', loading: 'connecting', mock: 'mock draft' }[status] || status;
    const st = advice?.stores || {};
    const parts = [statusWord];
    if (D?.capturedAt) parts.push(`poller ${ago(D.capturedAt)}`);
    if (st.matchups) parts.push(`lolalytics ${st.matchups}`);
    if (st.traits) parts.push(`traits ${st.traits}`);
    if (st.opggFetchedAt) parts.push(`op.gg ${ago(st.opggFetchedAt)}`);
    if (meChamp) parts.push(`you locked ${meChamp.n}`);
    if (D?.replay && draft) parts.push('replay of the last draft');
    if (advice?.modeNote && !MOCK) parts.push(advice.modeNote);

    const patch = (cat?.ver || '').split('.').slice(0, 2).join('.');

    let middle;
    if (!draft) {
      middle = <div className="card"><p className="quiet">{hubOff ? 'The Hub is not answering.' : status === 'offline'
        ? 'The poller is not running. Start it on Windows and open champ select.'
        : 'Waiting for champ select. The page fills in as soon as the client enters it.'}</p></div>;
    } else if (meChamp && build?.mode === 'mayhem') {
      middle = (
        <React.Fragment>
          <Plan plan={advice?.plan} />
          <div className="locked">
            <div className="col"><h3>Build <span className="pill">{build.source === 'aram' ? 'ARAM' : 'Mayhem'}</span></h3>
              <MayhemBuild build={build} items={items} /></div>
            <div className="col"><h3>Augments <span className="pill">metasrc</span></h3>
              <Augments aug={build.augments} /></div>
          </div>
        </React.Fragment>
      );
    } else if (meChamp && build) {
      middle = (
        <React.Fragment>
          <Plan plan={advice?.plan} />
          <div className="locked">
            <div className="col"><h3>Build <span className="pill">{build.source}</span></h3>
              <Build build={build} items={items}
                skills={(a => a?.list?.[a.index ?? 0]?.skills)(advice?.archetypes?.[meChamp.n])} />
              <SaveSet build={build} patch={patch} champ={meChamp} R={runes?.runes || {}} /></div>
            <div className="col"><h3>Runes</h3>{runes ? <Runes build={build} runes={runes} /> : null}</div>
          </div>
        </React.Fragment>
      );
    } else {
      middle = (
        <div className="lists">
          <div className="col"><h3>Your pool</h3>
            <div className="card" id="pool"><PickList rows={advice?.pool || []} byName={byName}
              empty="Every pool champion is banned or taken." /></div></div>
          <div className="col"><h3>Best overall</h3>
            <div className="card" id="overall"><PickList rows={advice?.overall || []} byName={byName} ranked
              empty={advice ? 'No champion has matchup data for this draft yet.' : 'No advice yet.'} /></div></div>
        </div>
      );
    }

    return (
      <React.Fragment>
        <ForgeUI.Bar current="draft"
          act={<a className="act" target="_blank" rel="noopener" href="https://porofessor.gg/live/na/canadianbacon-pork"
            title="Your live game on Porofessor: player tags, mains, streaks">Porofessor live</a>} />
        <div className="wrap">
          {/* the base href is /forge/, so these resolve to /forge/draft and /forge/draft?mock */}
          <nav className="modes" aria-label="Draft mode">
            <a href="draft" aria-current={MOCK ? undefined : 'page'}>Live draft</a>
            <a href="draft?mock" aria-current={MOCK ? 'page' : undefined}>Mock draft</a>
            {MOCK ? <React.Fragment>
              <button type="button" id="shuffle" disabled={!roles || !cat}
                onClick={() => setMk(shuffle(mk, roles, byName))}>Shuffle</button>
              <button type="button" id="clear" onClick={() => setMk({ ...MOCK0, me: mk.me, role: mk.role })}>Clear</button>
              <PastGame m={mk} setM={setMk} />
            </React.Fragment> : null}
          </nav>
          <div className={`status ${status}`} id="status"><span><span className="dot"></span>{parts.join(' · ')}</span></div>
          {err ? <div className="err" id="err" role="alert"><code>{errCode(err)}</code>{ERRORS[errCode(err)] || err}</div> : null}
          {draft ? (
            <div className="desk">
              <div className={`teams${MOCK ? '' : ' with-bans'}`}>
                <h3 className="t-us">Your team</h3>
                {MOCK
                  ? <MockTeam m={mk} setM={setMk} champs={cat?.champs || []} byKey={byKey} x={x} />
                  : <YourTeam draft={draft} byKey={byKey} x={x} />}
                {MOCK ? null : <React.Fragment>
                  <h3 className="t-bans">Bans</h3>
                  <BanCol side="us" keys={allySeats(draft).map(s => s.ban)} byKey={byKey} />
                  <BanCol side="them" keys={enemyBans(draft)} byKey={byKey} />
                </React.Fragment>}
                <h3 className="t-them">Enemy team</h3>
                {MOCK
                  ? <MockEnemies m={mk} setM={setMk} champs={cat?.champs || []} byKey={byKey} advice={advice} x={x} />
                  : <EnemyTeam draft={draft} advice={advice} byKey={byKey} x={x} />}
              </div>
              {middle}
              <div className="col"><h3>Team traits</h3><div className="card" id="traits"><Traits traits={advice?.traits} /></div></div>
            </div>
          ) : middle}
        </div>
      </React.Fragment>
    );
  }

  class ErrorBoundary extends React.Component {
    constructor(p) { super(p); this.state = { err: null }; }
    static getDerivedStateFromError(err) { return { err }; }
    render() {
      if (this.state.err) return <p className="quiet">page failed to load: {String(this.state.err.message || this.state.err)}</p>;
      return this.props.children;
    }
  }

  window.ForgeUI.DraftPage = DraftPage;
  ReactDOM.createRoot(document.getElementById('forge-root')).render(<ErrorBoundary><DraftPage /></ErrorBoundary>);
})();
