/* forge-read.js - what a Forge page opens with, read in one place.

   Each page's head calls forgeReads({ name: [address, what to draw with no answer and no copy] }) and keeps it
   as window.__FORGE. Every read goes through hubRead (static/js/hub-read.js): the copy this browser kept
   is there for the first draw, the live answer replaces it, and it is read again when he comes back.

     F.get()        { name: data, how: { name: "copy" | "live" | "old" | "lost" } }; a name is missing until it has something
     F.on(fn)       fn runs on every change; returns its own stop
     F.put(name, d) a newer answer the page got itself; an older one still on its way is dropped
     F.again(name)  read one again after a save; what is on screen stays if that fails
     F.read(name)   the same once every hubSave has landed; nothing for a name this page does not read
     F.<name>       a promise of the first thing there is to draw, copy or live

   copy: the live answer is on its way. old: the live read failed and the copy stands in.
   lost: it failed with no copy worth drawing, so the list on screen may be out of date. */
window.forgeReads = (want) => {
  const F = {}, at = {}, text = {}, stop = {}, first = {}, subs = new Set();
  let now = { how: {} };

  const show = (name, data, time, how) => {
    const t = JSON.stringify(data), same = t === text[name];
    at[name] = time;
    if (same && now.how[name] === how) return;      // the same answer again draws nothing
    text[name] = t;
    now = { ...now, [name]: same ? now[name] : data, how: { ...now.how, [name]: how } };
    if (data !== undefined) first[name](data);
    subs.forEach((fn) => fn());
  };
  const lost = (name, error) => {
    const none = want[name][1];
    if (name in now) show(name, now[name], at[name], "lost");
    else show(name, none && { ...none, failed: true, error }, -1, "lost");
  };
  const read = (name) => {
    stop[name]?.();
    stop[name] = hubRead(want[name][0], (data, { kept, at: when, failed, error }) => {
      if (!data) lost(name, error);
      else if (!kept) show(name, data, Infinity, "live");
      else if (when > (at[name] ?? -1)) show(name, data, when, failed ? "old" : "copy");
      else if (failed) show(name, now[name], at[name], "old");
    });
  };

  F.get = () => now;
  F.on = (fn) => { subs.add(fn); return () => { subs.delete(fn); }; };
  F.put = (name, data) => { stop[name]?.(); show(name, data, Infinity, "live"); };
  F.again = (name) => fetch(want[name][0]).then((r) => {
    if (!r.ok || r.headers.get("X-Hub-Kept")) throw new Error(`request failed (${r.status})`);
    return r.json();
  }).then((d) => F.put(name, d), (e) => lost(name, e.message));

  F.read = (name) => { if (want[name]) read(name); };
  window.addEventListener("hub-reread", () => Object.keys(want).forEach(read));

  for (const name of Object.keys(want)) {
    F[name] = new Promise((r) => { first[name] = r; });
    const c = hubRead.last(want[name][0]);
    if (c) show(name, c.data, c.at, "copy");
    read(name);
  }
  hubRead.back(() => Object.keys(want).forEach(read));
  return F;
};
