/* The data behind the saved-build overlay: the item catalog and the ban lists. The
 * overlay itself is build-overlay.jsx, which reaches these through window.ForgeLib. */
import { applyPassives } from './itemset.js';

/* The catalog is what turns item ids into icons and it is the heaviest file in the
 * tool. One fetch per page, on the first open, and kept: the list itself never pays for
 * it and every overlay after the first is instant. Module-level, so two mounts on one
 * page would still only fetch it once. */
let CAT = null;
/* The same file already carries the champion list and the Data Dragon version, and
 * the plan section needs both: champions to draw the bans, the version for the
 * summoner-spell icons. Kept beside the item map rather than fetched again. */
let CHAMPS = new Map(), VER = '';
const getJSON = u => fetch(u).then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); });
async function readCatalog() {
  /* Both in flight together: the passives file is a few KB against the
     catalog's 424, so it never decides when this resolves. */
  const [baked, passives] = await Promise.all([
    getJSON('static/catalog.json').catch(() => null),
    getJSON('api/passives').catch(() => null),
  ]);
  const map = new Map(applyPassives(baked?.items || [], passives || { items: {} }).map(i => [String(i.id), i]));
  if (!baked || !passives) return map;   // a failed read is not kept: the next open asks again
  CAT = map;
  CHAMPS = new Map((baked.champs || []).map(c => [c.k, c]));
  VER = baked.ver || '';
  return CAT;
}
export const catalog = async () => CAT || readCatalog();

/* Bans are keyed by champion, not by set, so two builds on one champion share one
 * answer and the second open of either costs nothing. */
const BANS = new Map();
const readBans = champ => getJSON(`api/bans/${encodeURIComponent(champ)}`)
  .then(j => { BANS.set(champ, j.champions || []); }).catch(() => {});
export async function bansFor(champ) {
  if (!champ) return [];
  if (!BANS.has(champ)) await readBans(champ);
  return BANS.get(champ) || [];
}

/* A page kept open while he is elsewhere asks again: he may have changed the bans in the builder.
   What it holds stays until the answer is in, so a build still opens with the Hub away. */
window.hubRead?.back(() => {
  if (CAT) readCatalog();
  for (const champ of BANS.keys()) readBans(champ);
});

/* The champion list and Data Dragon version the same fetch carried, for the JSX overlay
 * (build-overlay.jsx) to render the plan with. Empty until catalog() has resolved. */
export const catalogExtras = () => ({ champs: CHAMPS, ver: VER });

/* Warm it while nothing is waiting on it, so the first pop-out does not stall on a
 * 400 KB download. Idle if the browser offers idle, a timeout if it does not.
 *
 * The three bake reads go with it. They are not what the overlay needs — they are what
 * the BUILDER needs, and the builder is one click from every surface that calls this.
 * Pulling them into the cache while the shelf sits idle is the difference between
 * opening a build in half a second and opening it in a quarter of one; the browser
 * still revalidates each on the way in, so nothing here can serve a stale bake. */
export function prefetchCatalog() {
  const go = () => {
    // The small ones go first on purpose. A warm-up is only worth what it
    // finishes before the click that ends it, and 90 KB of bake reads land in the time
    // the 260 KB catalog spends on its first third.
    // .blob() matters: a response whose body is never read is not committed to the
    // HTTP cache, so a bare fetch() here would spend the bytes and warm nothing.
    // No api/lolalytics: the builder asks for one champion's slice now (forge.html),
    // so warming the ~750 KB whole file here only cost bandwidth.
    for (const u of ['api/stats', 'api/diff'])
      fetch(u).then(r => r.blob()).catch(() => {});
    catalog();
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 2500 });
  else setTimeout(go, 400);
}

