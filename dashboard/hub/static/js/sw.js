/* Service worker — makes the Hub readable when the server is out of reach.

   The Hub is a Flask app on the house machine, so a phone off the tailnet (plane,
   subway, dead zone) gets the browser's error page even though it is installed to
   the home screen — the manifest made it launchable, nothing made it survivable.
   This keeps a copy of whatever the phone last loaded and hands that back when the
   network fails.

   Strategy is network-first, cache-as-fallback, for every same-origin GET. Not
   cache-first, and not a precache manifest, both on purpose:

   - Network-first preserves the app's "an edit is never masked" guarantee. Online,
     every response still comes from the server, so a changed asset, a changed shell
     and fresh /api/home all land on a plain reload exactly as they do today. Only a
     genuinely failed fetch is answered from the cache.
   - No precache list, because there is nothing to keep in sync. Whatever the phone
     actually loaded is what it has offline; assets it never asked for it never
     needed. The versioned `?v=<mtime>` URLs (see _stamp_asset_versions in app.py)
     mean an edited file is a new cache key; sweep() drops an older build once no kept
     page names it.

   Writes (task completion, edits) are GET-skipped and so fail offline as they
   should. The stale banner in App.jsx is what tells the reader the page is a saved
   copy, off GENERATED_AT in the cached payload.

   A signal too weak to answer is treated like no signal (2026-09-18, Lost Lands:
   a festival crowd leaves the phone with bars and no throughput, so the fetch
   neither fails nor finishes and the page hangs on a copy it already holds).
   After SLOW_MS a kept copy is served; the request carries on behind it and its
   answer still replaces the copy. With nothing kept, the wait simply continues.
   Online on a working link nothing changes: the server answers first.
   Every module's data calls (/api/, /finances/api/, /clash/api/...) are exempt and wait as long as they need: /api/home
   measured 4 to 17s from a hotel link with the server perfectly healthy, and its
   panels are live money and calendar numbers, where a saved copy shown because
   the server was merely slow is exactly the masking this file refuses. The trips
   data under /trips/api/ is not exempt; it measured 1 to 4s on that same link.

   Every copy is stored with X-Hub-Kept, when it was asked for by this browser's clock,
   so whoever gets one (hub-read.js above all) can tell it from a live answer.

   A page listed in shell.py opens inside the Hub's outer page (hub-shell.js). app.py writes that list
   in front of this file as HUB_SHELL. A visit to such a page is answered with the kept /shell, at once and
   with the network cut, and the page itself, asked for by the outer page's own frame, comes from its last
   copy while the live one is fetched behind it. If the live one names other script versions (someone edited
   the page) or has moved (signed out), the outer page is told and loads it again. This is the one place a
   kept copy is preferred while the server is fine; everything the page then asks for follows the rules above.

   Money is never handed out old. app.py writes HUB_HELD in front of this file from
   money_fields.json; those paths are still kept, for hub-read.js to read with their
   money blanked, but a request for one is only ever answered by the server. The public
   Lost Lands board serves this file as it is, with no list.

   ponytail: one cache, one fetch handler, no library. Bump CACHE to force a purge.
*/
const CACHE = "hub-v2";
const SLOW_MS = 6000;
const KEPT = "X-Hub-Kept";
const HELD = (self.HUB_HELD || []).map(([re]) => new RegExp(re));
const SHELL = (self.HUB_SHELL || []).map((re) => new RegExp(re));

// The pages send `Vary: Cookie`, and a plain match refuses a copy whose cookie
// header differs from the one it was stored under. A session cookie rotating
// between the last online load and the field would silently empty the cache.
const url = (req) => new URL(req.url);
const stamped = (req) => url(req).searchParams.has("v");
const bare = (req) => { const u = url(req); u.searchParams.delete("v"); return u.href; };
// the other builds of a ?v= file: same address, another stamp
const builds = async (c, req) => (!stamped(req) ? [] : (await c.keys(req, { ignoreSearch: true, ignoreVary: true }))
  .filter((r) => r.url !== req.url && stamped(r) && bare(r) === bare(req)));
const isPage = (resp) => (resp.headers.get("Content-Type") || "").startsWith("text/html");
const mark = (resp, at) => {
  const headers = new Headers(resp.headers);
  headers.set(KEPT, at);
  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers });
};
const find = async (req) => {
  const hit = await caches.match(req, { ignoreVary: true });
  if (hit || !stamped(req)) return hit;
  // a page kept earlier can name a build that a newer one has replaced: the newer one beats a broken page
  const c = await caches.open(CACHE), other = (await builds(c, req)).pop();
  return other && c.match(other, { ignoreVary: true });
};
const kept = async (req) => {
  const hit = await find(req);
  // copies from before the mark existed carry only the server's own date
  return !hit || hit.headers.get(KEPT) ? hit : mark(hit, Date.parse(hit.headers.get("Date")) || 0);
};
// Drops every older build of a file that no kept page names. A page and its scripts arrive
// together, so one sweep a few seconds later does for all of them.
const sweep = async () => {
  const c = await caches.open(CACHE), reqs = await c.keys();          // keys come oldest first
  const newest = new Map(reqs.filter(stamped).map((r) => [bare(r), r]));
  const old = reqs.filter((r) => stamped(r) && newest.get(bare(r)) !== r);
  if (!old.length) return;
  const pages = await Promise.all(reqs.filter((r) => !stamped(r)).map(async (r) => {
    const hit = await c.match(r, { ignoreVary: true });
    return hit && isPage(hit) ? hit.text() : "";
  }));
  const named = pages.join("\n").replaceAll("&amp;", "&");
  const name = (r) => { const u = url(r); return u.pathname.split("/").pop() + u.search; };
  await Promise.all(old.filter((r) => !named.includes(name(r))).map((r) => c.delete(r)));
};
let sweeping = null;
const sweepSoon = () => (sweeping ||= new Promise((r) => setTimeout(r, 3000)).then(() => { sweeping = null; return sweep(); }));
const storing = new Map();      // address -> its copy being written, so a frame asked for right after a reload gets the new one
const keep = async (req, copy, asked) => {
  const c = await caches.open(CACHE), page = isPage(copy);
  await c.put(req, mark(copy, asked));
  return async () => { if (page || (await builds(c, req)).length) await sweepSoon(); };
};

// ---- the outer page
const shellDoc = async (e, req) => {
  const home = `${self.location.origin}/shell`, c = await caches.open(CACHE);
  const live = fetch(home, { cache: "no-store" }).then(async (r) => {
    if (!r.ok || r.redirected) return null;
    await c.put(home, r.clone());
    return r;
  }).catch(() => null);
  e.waitUntil(live);
  return (await c.match(home, { ignoreVary: true })) || (await live) || fetch(req);
};
const names = (html) => [...new Set(html.match(/[\w./-]+\?v=[\w.]+/g))].sort().join();
const tell = async (message) => (await self.clients.matchAll({ type: "window" })).forEach((w) => w.postMessage(message));
// a page's last copy, with the live one checked against it behind
const lastCopy = async (e, req, net) => {
  await storing.get(req.url);
  const hit = await kept(req);
  if (!hit) return null;
  const was = hit.clone();
  e.waitUntil(net.then(async (live) => {
    if (live.type === "opaqueredirect") {
      await (await caches.open(CACHE)).delete(req, { ignoreVary: true });
      await tell({ hubNewer: req.url, moved: true });
    } else if (live.ok && isPage(live) && names(await live.text()) !== names(await was.text())) {
      await storing.get(req.url);
      await tell({ hubNewer: req.url });
    }
  }).catch(() => {}));
  return hit;
};
// Live state, useless or misleading as a kept copy, so never handled and never stored:
// mail is private; the bell's list would show read rows as unread and hide the "unavailable" state
// its fail-open rule depends on; the Console's tabs and log, Workbench's waiting answers (each poll
// has its own random ids, so each was stored for good) and which machine holds the data.
// Workbench's lists and documents are kept, by name: its page draws them first (hub-read.js) and marks them as old.
// ponytail: its history (1.5 MB) is written again on each 15 s refresh of an open page; skip an unchanged one if that shows.
const LIVE = /^\/(mail|notify|console|workbench(?!\/api\/(docs?|interviews?|options?|history|checklists?)$)|wheel|saves)\//;

self.addEventListener("install", (e) => {
  self.skipWaiting();
  if (SHELL.length) e.waitUntil(shellDoc(e).catch(() => {}));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names.filter((n) => n !== CACHE).map((n) => caches.delete(n))
      ))
      // what was kept before a rule above existed comes out too: live state, and builds nothing names
      .then(() => caches.open(CACHE))
      .then((c) => c.keys().then((reqs) => Promise.all(reqs.filter((r) => LIVE.test(url(r).pathname)).map((r) => c.delete(r)))))
      .then(sweep)
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  // Non-GET is a write and has no meaningful offline answer. Cross-origin is map
  // tiles and the like — passing those through unhandled lets the browser do its
  // own thing rather than filling our cache with someone else's bytes.
  if (req.method !== "GET") return;
  const { origin, pathname, searchParams } = url(req);
  if (origin !== self.location.origin) return;
  const listed = SHELL.some((re) => re.test(pathname));          // the page itself: its data lives under other paths
  if (listed && req.destination === "document" && searchParams.get("bare") !== "1" && !/HeadlessChrome/.test(self.navigator.userAgent))
    return e.respondWith(shellDoc(e, req));
  if (LIVE.test(pathname) && !listed) return;

  // A frame a foreign page started is left to the browser, so the request reaches the server
  // marked as a cross-site frame and app.py refuses it (_refuse_cross_site_framing). A fetch()
  // from here arrives unmarked and would be let in. The Hub's own frames carry a Hub referrer,
  // which a foreign page cannot forge, and keep the offline fallback.
  // A foreign server's redirect keeps the referrer of the frame's first request, so this
  // relies on the Viewer's iframe sending none (referrerPolicy="no-referrer" in viewer.jsx).
  if (["iframe", "frame", "object", "embed"].includes(req.destination)
      && !(req.referrer || "").startsWith(`${self.location.origin}/`)) return;

  const patient = pathname.includes("/api/") && !pathname.includes("/trips/api/");
  const asked = Date.now();
  const net = fetch(req).then((resp) => {
    // Only successful, complete responses are worth keeping. A 206 cannot go
    // in the Cache API at all, and caching a 404/500 would serve that error
    // back forever once the network drops.
    // The outer page answered under a page's own address must never be taken for that page.
    if (resp.ok && resp.type === "basic" && !resp.headers.get("X-Hub-Shell")) {
      const put = keep(req, resp.clone(), asked);
      storing.set(req.url, put.catch(() => {}).then(() => { storing.delete(req.url); }));
      e.waitUntil(put.then((tidy) => tidy()));
    }
    return resp;
  });
  // Keeps the worker alive for a late answer after a kept copy was served, and
  // stops that late failure surfacing as an unhandled rejection.
  e.waitUntil(net.catch(() => {}));
  if (HELD.some((re) => re.test(pathname))) return e.respondWith(net);

  // The outer page's own frames say where they come from as the bare origin (hub-shell.js); a preview of the
  // same page inside another page gives its full address, and always gets the live one.
  const framed = listed && req.destination === "iframe" && req.referrer === `${origin}/`;
  e.respondWith(
    (framed ? lastCopy(e, req, net) : Promise.resolve(null))
      .then((last) => last || Promise.race([net, new Promise((r) => patient || setTimeout(r, SLOW_MS))]))
      // Timer won: a kept copy now, else keep waiting on the network.
      .then((resp) => resp || kept(req).then((hit) => hit || net))
      // A miss here means this page was never visited while online, so there is
      // nothing honest to show. Letting it reject gives the browser's own offline
      // page, which is clearer than serving some other page's HTML in its place.
      .catch(() => kept(req).then((hit) => hit || Promise.reject()))
  );
});
