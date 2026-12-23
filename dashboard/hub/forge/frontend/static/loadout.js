/* The plan page: what you bring, how you level, where you walk, and what you ban.
 *
 * Three of those four are set-scoped and ride along inside the saved set as one
 * `plan` object. The fourth does not. A ban answers "who beats this champion",
 * which has nothing to do with which items you bought, so bans are keyed by
 * CHAMPION and live in their own store. Two Viego builds share one ban list, and
 * forking a set forward to a new patch does not fork the bans with it.
 *
 * Everything here is authored and displayed, never exported. The client imports
 * item sets and nothing else, so a summoner pair, a skill order and a jungle path
 * are all read off the saved build and typed in by hand, exactly like the rune
 * page above them.
 *
 * This file is the plan's logic and its tables. The builder's page is loadout.jsx and
 * the read-only copy is in build-overlay.jsx; both reach it through window.ForgeLib.
 */

/* The nine Summoner spells legal on Summoner's Rift, in the order you actually
 * reach for them rather than by id. Hardcoded on purpose: the list has not moved
 * in years, and the alternative is a tenth network round trip on a page that is
 * being tuned for weight. Image names verified against
 * ddragon /data/en_US/summoner.json, filtered to mode CLASSIC. */
export const SPELLS = [
  { id: 4,  n: 'Flash',    img: 'SummonerFlash' },
  { id: 11, n: 'Smite',    img: 'SummonerSmite' },
  { id: 14, n: 'Ignite',   img: 'SummonerDot' },
  { id: 12, n: 'Teleport', img: 'SummonerTeleport' },
  { id: 6,  n: 'Ghost',    img: 'SummonerHaste' },
  { id: 7,  n: 'Heal',     img: 'SummonerHeal' },
  { id: 21, n: 'Barrier',  img: 'SummonerBarrier' },
  { id: 3,  n: 'Exhaust',  img: 'SummonerExhaust' },
  { id: 1,  n: 'Cleanse',  img: 'SummonerBoost' },
];
const SPELL_BY_ID = new Map(SPELLS.map(s => [s.id, s]));
export const spellIcon = (s, ver) =>
  `https://ddragon.leagueoflegends.com/cdn/${ver}/img/spell/${s.img}.png`;

/* A path step is a camp, an objective, or a thing you do. Ganks and recalls are in
 * the list because a route that cannot say "back here" or "gank bot at 3:20" is a
 * clear order, not a path, and the clear order is the boring half. */
export const CAMPS = [
  { id: 'blue',        n: 'Blue',         g: 'camp' },
  { id: 'gromp',       n: 'Gromp',        g: 'camp' },
  { id: 'wolves',      n: 'Wolves',       g: 'camp' },
  { id: 'raptors',     n: 'Raptors',      g: 'camp' },
  { id: 'red',         n: 'Red',          g: 'camp' },
  { id: 'krugs',       n: 'Krugs',        g: 'camp' },
  { id: 'scuttle-top', n: 'Scuttle (top)', g: 'neutral' },
  { id: 'scuttle-bot', n: 'Scuttle (bot)', g: 'neutral' },
  { id: 'grubs',       n: 'Grubs',        g: 'objective' },
  { id: 'herald',      n: 'Herald',       g: 'objective' },
  { id: 'dragon',      n: 'Dragon',       g: 'objective' },
  { id: 'baron',       n: 'Baron',        g: 'objective' },
  { id: 'invade',      n: 'Invade',       g: 'action' },
  { id: 'gank-top',    n: 'Gank top',     g: 'action' },
  { id: 'gank-mid',    n: 'Gank mid',     g: 'action' },
  { id: 'gank-bot',    n: 'Gank bot',     g: 'action' },
  { id: 'recall',      n: 'Recall',       g: 'action' },
];
const CAMP_BY_ID = new Map(CAMPS.map(c => [c.id, c]));

export const ABILITIES = ['Q', 'W', 'E', 'R'];
/* Riot's own rule, and the only one worth enforcing in the grid: the ultimate is
 * legal at 6, 11 and 16 and nowhere else, and those three levels take nothing but
 * the ultimate. Everything else follows from it, including the 3-point cap on R. */
export const ULT_LEVELS = [6, 11, 16];
const MAX_BASIC = 5;

export const blankPlan = () => ({
  spells: [], spellNotes: {}, skills: Array(18).fill(''), paths: [],
});

/* An old set has no `plan` at all and a hand-edited one can have half of it, so
 * every read goes through here rather than trusting the shape on the way in. */
export function normalisePlan(p) {
  const out = blankPlan();
  if (!p || typeof p !== 'object') return out;
  out.spells = (Array.isArray(p.spells) ? p.spells : [])
    .map(Number).filter(id => SPELL_BY_ID.has(id)).slice(0, 2);
  if (p.spellNotes && typeof p.spellNotes === 'object')
    for (const [k, v] of Object.entries(p.spellNotes))
      if (SPELL_BY_ID.has(Number(k)) && typeof v === 'string' && v.trim())
        out.spellNotes[String(Number(k))] = v.trim();
  const sk = Array.isArray(p.skills) ? p.skills : [];
  for (let i = 0; i < 18; i++) {
    const a = String(sk[i] || '').toUpperCase();
    if (ABILITIES.includes(a) && legalAt(a, i + 1)) out.skills[i] = a;
  }
  out.paths = (Array.isArray(p.paths) ? p.paths : []).map(x => ({
    name: String(x?.name || '').trim(),
    camps: (Array.isArray(x?.camps) ? x.camps : []).filter(c => CAMP_BY_ID.has(c)),
    note: String(x?.note || '').trim(),
  })).filter(x => x.name || x.camps.length);
  return out;
}

export const legalAt = (ability, level) =>
  ULT_LEVELS.includes(level) ? ability === 'R' : ability !== 'R';

/* Everything a set carries has to survive a round trip, and an all-empty plan is
 * not worth a key on the row. Null means "this build has no plan yet". */
export function planPayload(plan) {
  const p = normalisePlan(plan);
  const any = p.spells.length || Object.keys(p.spellNotes).length
    || p.skills.some(Boolean) || p.paths.length;
  return any ? p : null;
}

/* The max order is READ OFF the grid, never typed, so the two can never disagree.
 * An ability is ranked by the level its fifth point lands on, which is the whole
 * meaning of "max this first". A half-levelled build has no fifth point yet, so it
 * falls back to how many points it has and then to where it started, which is the
 * order you would read off the grid yourself. */
export function maxOrder(skills) {
  const stat = { Q: null, W: null, E: null };
  for (const a of Object.keys(stat)) stat[a] = { n: 0, first: 99, done: 99 };
  (skills || []).forEach((a, i) => {
    const s = stat[a];
    if (!s) return;
    s.n++;
    if (i + 1 < s.first) s.first = i + 1;
    if (s.n === MAX_BASIC) s.done = i + 1;
  });
  return Object.keys(stat).filter(a => stat[a].n).sort((x, y) =>
    stat[x].done - stat[y].done || stat[y].n - stat[x].n || stat[x].first - stat[y].first);
}

