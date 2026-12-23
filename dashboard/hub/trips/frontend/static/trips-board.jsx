/* hub · trips page, board (2026-10-13): React port of trips.js lines 8189-9271 (weather board, packing,
   renderContext, the nearby rail, the ground plan, the day-of rail, tripDays, reload and the delete writes).
   Near-verbatim plain functions that build HTML strings and write them into the fixed hosts; see
   trips-core.jsx for the shape and /tmp/hub-sandbox/trips-parts-interface.md for the part contract. No object
   spread, no async/await (the writes are promise chains with the same catch scope). */
(() => {
const U = window.TripsUI;
const { esc, setHTML, toast, errMsg, state, $, T, CC, todayISO, chosenStay, tripMoney, costChart, costContext,
  carPickup, carDropoff, isCommitted, statusCounts, renderAll } = U;
const API = U.api;
const priceText = U.priceHtml;
const { absDate, defaultDir, bindRows, itineraryModel, dayLabel, dayShort, stampShort,
  ptOf, airportPt, driveMin, dur, absOf, baseOf, bookedCar, rowBrand, carAddr, noteVal, onCar, readerLegs,
  readerMember, timelineReads, crewLegs, crewArrivals, dayReadHTML, legKey, flightlessMembers,
  viewerFlightMissing, prefsWait, shortName, detailActivity, detailLogistics, detailMember, detailExpense,
  gSections, wxLabel, wxArt, wxAnchor, wxWindow, wxUrl, wxRows, wxHours, wxDate, wxLongDay, wxWet, wxNum, wxHas,
  wxClock, wxHourLabel, wxSunHour, wxDaylight, wxDir, wxUvWord, WxTripChart, WxHourChart, WxKey, wxMount, wxUnmount, confirmDialog
} = U.fwd("absDate", "defaultDir", "bindRows", "itineraryModel", "dayLabel", "dayShort", "stampShort",
  "ptOf", "airportPt", "driveMin", "dur", "absOf", "baseOf", "bookedCar", "rowBrand", "carAddr", "noteVal", "onCar",
  "readerLegs", "readerMember", "timelineReads", "crewLegs", "crewArrivals", "dayReadHTML", "legKey",
  "flightlessMembers", "viewerFlightMissing", "prefsWait", "shortName", "detailActivity", "detailLogistics",
  "detailMember", "detailExpense", "gSections", "wxLabel", "wxArt", "wxAnchor", "wxWindow", "wxUrl", "wxRows",
  "wxHours", "wxDate", "wxLongDay", "wxWet", "wxNum", "wxHas", "wxClock", "wxHourLabel", "wxSunHour", "wxDaylight",
  "wxDir", "wxUvWord", "WxTripChart", "WxHourChart", "WxKey", "wxMount", "wxUnmount", "confirmDialog");
// the crew card vocabulary, as the plain page destructures it from CC (crewcard.js)
const { label, INTEREST_VERDICT_LABEL, CUISINE_VERDICT_LABEL } = CC;

  // ── THE BOARD ───────────────────────────────────────────────────────────────
  // One payload, held so the day view can be drawn without re-fetching. Keyed by
  // trip so switching trips can never paint the last city's hours under this
  // one's name — the same guard the fetch callback already makes, kept here
  // because renderContext runs on its own and has no callback to check.
  let wxData = null, wxSeq = 0;
  // Where a React chart goes in the string board; wxMount (trips-context.jsx) renders into it.
  const wxHost = (k) => `<div data-wx="${k}" style="display:contents"></div>`;

  function listWeather(head, list) {
    const t = state.trip;
    const days = tripDays();
    const a = wxAnchor(t);
    const win = wxWindow(days, todayISO());

    const say = (fig, label, line, stats) => setHTML(head, `
      <div class="hub-figure">
        <div class="hub-figure-fig">
          <span class="hub-figure-n">${fig}</span>
          <span class="hub-figure-l">${esc(label)}</span>
        </div>
        ${stats ? `<div class="hub-stat-grid wxhead-stats">${stats}</div>` : ""}
        <div class="hub-figure-split">${line}</div>
      </div>`);
    const dead = (msg) => { wxUnmount(); wxData = null; state.selId = null; setHTML(list, msg ? `<div class="hub-empty-state focus-empty">${msg}</div>` : ""); renderContext(); };

    if (!a) {
      say("—", "no forecast", "no stay on this trip has been placed on the map yet, and the stay is what the forecast is measured from. Geocode a room on the housing tab and this fills in.");
      return dead("nowhere to read the weather from");
    }
    if (win.state === "past") {
      say("—", "trip over", esc(a.name));
      return dead("");
    }
    if (win.state === "far") {
      say(String(days.length), days.length === 1 ? "day" : "days", `${esc(a.name)} · the forecast only runs ${U.WX_HORIZON + 1} days out, so it opens on ${esc(wxDate(win.opens))}`);
      return dead(`too far out to forecast, check back ${esc(wxDate(win.opens))}`);
    }

    // Already read for this trip and this range — repaint from memory rather than
    // going back out. Clicking a day re-enters through here, and a spinner between
    // a click and a chart that is already in hand is the board pretending to work.
    const seq = (wxSeq += 1);   // only the newest look at this tab may paint or clear it
    const key = `${t.id}|${a.lat},${a.lng}|${win.shown[0]}|${win.shown[win.shown.length - 1]}`;
    if (wxData && wxData.key === key) return paintWeather(head, list, wxData, a, win, say);

    say("…", "reading", `${esc(a.name)}`);
    setHTML(list, `<div class="hub-empty-state focus-empty">reading the forecast…</div>`);
    const from = win.shown[0], to = win.shown[win.shown.length - 1];
    fetch(wxUrl(a, from, to))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => {
        // moved on before the read landed, or switched trips — the payload is for
        // one place and one date range, so a stale one paints the wrong city.
        if (seq !== wxSeq || state.mode !== "weather" || !state.trip || state.trip.id !== t.id) return;
        wxData = { key, tripId: t.id, rows: wxRows(d), hours: wxHours(d) };
        paintWeather(head, list, wxData, a, win, say);
      })
      .catch((e) => {
        if (seq !== wxSeq || state.mode !== "weather" || !state.trip || state.trip.id !== t.id) return;
        say("—", "no forecast", `couldn't reach the weather service — ${esc(errMsg(e))}`);
        dead("couldn't read the forecast");
      });
  }

  function paintWeather(head, list, data, a, win, say) {
    const keepTop = list.scrollTop;
    const rows = data.rows;
    if (!rows.length) {
      say("—", "no forecast", `${esc(a.name)} · the service returned no days for this range`);
      wxUnmount(); wxData = null; state.selId = null;
      setHTML(list, `<div class="hub-empty-state focus-empty">no days came back</div>`);
      return renderContext();
    }
    // What you pack against is the whole trip's spread, not any one day: the
    // coldest night and the warmest afternoon, stated as one range.
    const today = todayISO();
    const los = rows.map((r) => r.lo).filter(wxHas);
    const his = rows.map((r) => r.hi).filter(wxHas);
    const wet = rows.filter(wxWet).length;
    const tail = win.state === "partial"
      ? ` · the last ${win.missing} ${win.missing === 1 ? "day is" : "days are"} past the forecast's reach for now`
      : "";
    const rain = !wet ? "nothing wet in the run"
      : `${wet} of ${rows.length} ${rows.length === 1 ? "day" : "days"} ${wet === 1 ? "carries" : "carry"} a real chance of rain`;
    // The header answers the trip-sized packing questions the day view cannot:
    // how hot it FEELS at worst, the one day to watch for rain, how hard the sun
    // is, and what the sky mostly does (mark 043707 #4: "two temperatures is not a header").
    const top = (k) => rows.filter((r) => wxHas(r[k])).sort((x, y) => y[k] - x[k])[0];
    const hot = top("feelsHi"), wetDay = top("pop"), sun = top("uv");
    const skies = {};
    rows.forEach((r) => { const w = wxLabel(r.code); skies[w] = (skies[w] || 0) + 1; });
    const sky = Object.entries(skies).sort((x, y) => y[1] - x[1])[0];
    const hstat = (l, v, sub) => `<div class="wxs hub-stat hub-stat--tile">
      <div class="wxs-l">${esc(l)}</div><div class="wxs-v hub-stat-v">${v}</div><div class="wxs-s">${esc(sub)}</div></div>`;
    const stats = [
      hot ? hstat("hottest feel", wxNum(hot.feelsHi, "°"), wxDate(hot.date)) : "",
      wetDay ? hstat("wettest day", wxNum(wetDay.pop, "%"), wxWet(wetDay) ? `${wxDate(wetDay.date)} · pack a shell` : `${wxDate(wetDay.date)} · still dry`) : "",
      sun ? hstat("uv peak", wxNum(sun.uv, ""), `${wxUvWord(sun.uv)}${sun.uv >= 6 ? " · sunscreen" : ""}`) : "",
      sky ? hstat("sky", esc(sky[0]), `${sky[1]} of ${rows.length} ${rows.length === 1 ? "day" : "days"}`) : "",
    ].join("");
    say(`${wxNum(Math.min(...los), "°")} – ${wxNum(Math.max(...his), "°")}`,
        "across the trip",
        `${esc(a.name)}${a.firm ? "" : " (not booked yet)"} · ${rain}${tail}`, stats);

    // The day that opens by default is today if the trip is running, otherwise its
    // first day — never nothing, because a board that ends on a list you have to
    // click reads as unfinished. The old width test picked nothing on a phone,
    // where the day used to be a slide-over you opted into; it is the bottom of
    // this column now, so a narrow screen simply scrolls to it.
    if (!rows.some((r) => r.date === state.selId)) {
      state.selId = rows.some((r) => r.date === today) ? today : rows[0].date;
    }

    const pick = (id) => { state.selId = id; paintWeather(head, list, data, a, win, say); };
    const det = detailWeather();
    // .wxleft holds the run and the day list as one column on a wide window
    // (mark 043707 #3); under 1280 it is display: contents and changes nothing.
    setHTML(list, `<div class="wxleft">
      <div class="lcard hub-t3p-card hub-plate-card">
        <div class="hub-section-head lgroup-head lgroup-sub">
          <span class="hub-section-head-t lgroup-l">the shape of the run</span>
          <span class="hub-section-head-sum lgroup-sum">${rows.length} ${rows.length === 1 ? "day" : "days"}</span>
        </div>
        ${wxHost("trip")}
      </div>
      <div class="lcard hub-t3p-card hub-plate-card">
        <div class="hub-section-head lgroup-head lgroup-sub">
          <span class="hub-section-head-t lgroup-l">day by day</span>
          <span class="hub-section-head-sum lgroup-sum">pick one</span>
        </div>
        <div class="wxlist">${rows.map((r) => `
          <div class="wxrow${r.date === state.selId ? " selected" : ""}${r.date === today ? " is-today" : ""}" data-id="${esc(r.date)}">
            <div class="wxrow-d">
              <b>${esc(dayLabel(r.date))}</b>
              <span>${r.date === today ? "today" : esc(wxDate(r.date))}</span>
            </div>
            ${wxArt(r.code, "wxrow-i")}
            <div class="wxrow-c">
              <b>${esc(wxLabel(r.code))}</b>
              <span>feels ${wxNum(r.feelsLo, "°")}–${wxNum(r.feelsHi, "°")}</span>
            </div>
            <div class="wxrow-t"><b>${wxNum(r.hi, "°")}</b><span>${wxNum(r.lo, "°")}</span></div>
            <div class="wxrow-w${wxWet(r) ? " is-wet" : ""}">
              <b>${wxNum(r.pop, "%")}</b>
              <span>${(r.snow || 0) >= 0.05 ? `${r.snow.toFixed(1)}" snow`
                    : (r.rain || 0) >= 0.01 ? `${r.rain.toFixed(2)}"` : "dry"}</span>
            </div>
            <div class="wxrow-g"><b>${wxNum(r.wind, "")}</b><span>mph ${esc(wxDir(r.dir))}</span></div>
          </div>`).join("")}</div>
      </div></div>
      ${det.html}`);
    // The chart's day columns are the same control as the rows under them (onPick).
    wxMount(list, Object.assign({
      trip: <>
        <WxTripChart rows={rows} selId={state.selId} onPick={pick} />
        <WxKey items={[{ cls: "is-hi", label: "high" }, { cls: "is-lo", label: "low" }, { cls: "is-bar", label: "chance of rain" }]} />
      </>,
    }, det.parts));

    // Picking a day repaints this whole column, so the scroll offset has to be
    // carried across it — without this the board jumps back to the chart every
    // time you click a row you had scrolled down to. Reading scrollHeight first
    // is load-bearing: it forces the layout the fresh HTML has not had yet, and
    // without it the assignment clamps against a stale height and lands short.
    if (keepTop) { void list.scrollHeight; list.scrollTop = keepTop; }
    bindRows(list, pick, ".wxrow");
    renderContext();
  }

  // ── THE DAY ─────────────────────────────────────────────────────────────────
  // Everything the summary row could not carry: what it actually feels like at
  // each end, when the sun is up, how hard the wind gets, and the four hourly
  // curves. This is the expansion the tab was missing — the old board's whole
  // answer to "what is Saturday like" was one line of text.
  function detailWeather() {
    const t = state.trip;
    if (!wxData || !t || wxData.tripId !== t.id) return { html: "", parts: {} };
    const day = wxData.rows.filter((r) => r.date === state.selId)[0];
    if (!day) return { html: `<div class="lcard hub-t3p-card hub-plate-card is-wxday"><div class="wxdet"><div class="ctx-sub">pick a day above to open it.</div></div></div>`, parts: {} };
    const hrs = (wxData.hours[day.date] || []).slice().sort((x, y) => x.hour - y.hour);
    const today = todayISO();

    // The warmest and coldest hours, named. "High 81" is a number; "81 at 3pm" is
    // a plan, and the difference is whether you know to be indoors at three.
    const peak = hrs.filter((h) => wxHas(h.temp)).sort((x, y) => y.temp - x.temp)[0];
    const trough = hrs.filter((h) => wxHas(h.temp)).sort((x, y) => x.temp - y.temp)[0];
    const wettest = hrs.filter((h) => wxHas(h.pop)).sort((x, y) => y.pop - x.pop)[0];
    const gustiest = hrs.filter((h) => wxHas(h.gust)).sort((x, y) => y.gust - x.gust)[0];
    const wetRun = hrs.filter((h) => (h.pop || 0) >= 40 || (h.precip || 0) >= 0.01);

    const stat = (l, v, sub) => `<div class="wxs hub-stat hub-stat--tile">
      <div class="wxs-l">${esc(l)}</div><div class="wxs-v hub-stat-v">${v}</div>
      ${sub ? `<div class="wxs-s">${sub}</div>` : ""}</div>`;

    // The sentence under the headline is the day's actual verdict, assembled from
    // what the day is rather than picked from a list of moods. It says the wet
    // window when there is one, because "60% chance" over a whole day and "60%
    // between 2 and 5" are different days and only one of them cancels a hike.
    const verdict = [
      wetRun.length === hrs.length && hrs.length ? "wet all day" : wetRun.length
        ? `wet between ${wxHourLabel(wetRun[0].hour)} and ${wxHourLabel(wetRun[wetRun.length - 1].hour + 1)}`
        : (day.pop || 0) >= 20 ? "a small chance of rain, nothing settled" : "dry all day",
      wxHas(day.gust) && day.gust >= 25 ? `gusting to ${wxNum(day.gust, "")} mph` : "",
      wxHas(day.uv) && day.uv >= 6 ? `${wxUvWord(day.uv)} sun at midday` : "",
    ].filter(Boolean).join(" · ");

    const hour = (kind, keys) => <>
      <WxHourChart hrs={hrs} kind={kind} day={day} today={today} />
      <WxKey items={keys} />
    </>;
    const parts = {
      temp: hour("temp", [{ cls: "is-0", label: "air" }, { cls: "is-1", label: "feels like" }, { cls: "is-night", label: "dark" }]),
      rain: hour("rain", [{ cls: "is-bar", label: "chance" }, { cls: "is-wetbar", label: "rain actually falling" }]),
      wind: hour("wind", [{ cls: "is-0", label: "gusts" }, { cls: "is-1", label: "sustained" }]),
      hum: hour("hum", [{ cls: "is-0", label: "humidity" }, { cls: "is-1", label: "cloud cover" }]),
    };
    const html = `
      <div class="lcard hub-t3p-card hub-plate-card is-wxday">
        <div class="hub-section-head lgroup-head lgroup-sub">
          <span class="hub-section-head-t lgroup-l">${esc(wxLongDay(day.date))}</span>
          <span class="hub-section-head-sum lgroup-sum">${day.date === today ? "today" : "the day you picked"}</span>
        </div>
        <div class="wxdet">
        <div class="wxdet-head">
          ${wxArt(day.code, "wxdet-i")}
          <div class="wxdet-hl">
            <div class="wxdet-c">${esc(wxLabel(day.code))}</div>
          </div>
          <div class="wxdet-t"><b>${wxNum(day.hi, "°")}</b><span>${wxNum(day.lo, "°")}</span></div>
        </div>
        <div class="wxdet-verdict">${esc(verdict)}</div>

        <div class="hub-stat-grid">
          ${stat("feels like", `${wxNum(day.feelsLo, "°")} – ${wxNum(day.feelsHi, "°")}`,
                 peak && trough ? `coldest ${wxHourLabel(trough.hour)} · warmest ${wxHourLabel(peak.hour)}` : "")}
          ${stat("rain", wxNum(day.pop, "%"),
                 (day.rain || 0) >= 0.01 ? `${day.rain.toFixed(2)}" over ${wxNum(day.wetHours, "")} hr` : "nothing forecast to fall")}
          ${(day.snow || 0) >= 0.05 ? stat("snow", `${day.snow.toFixed(1)}"`, "") : ""}
          ${stat("wind", `${wxNum(day.wind, "")} mph`,
                 `${esc(wxDir(day.dir))}${wxHas(day.gust) ? ` · gusts ${wxNum(day.gust, "")}` : ""}${gustiest ? ` at ${wxHourLabel(gustiest.hour)}` : ""}`)}
          ${stat("uv", wxNum(day.uv, ""), wxUvWord(day.uv))}
          ${stat("sun", `${esc(wxClock(day.sunrise))} → ${esc(wxClock(day.sunset))}`, `${esc(wxDaylight(day.daylight))} of daylight`)}
        </div>

        ${hrs.length ? `
        <div class="wxblock">
          <div class="wxblock-h">temperature<span>${peak ? `peaks ${wxNum(peak.temp, "°")} at ${wxHourLabel(peak.hour)}` : ""}</span></div>
          ${wxHost("temp")}
        </div>
        <div class="wxblock">
          <div class="wxblock-h">chance of rain<span>${wettest ? `worst ${wxNum(wettest.pop, "%")} at ${wxHourLabel(wettest.hour)}` : ""}</span></div>
          ${wxHost("rain")}
        </div>
        <div class="wxblock">
          <div class="wxblock-h">wind<span>${gustiest ? `gusts ${wxNum(gustiest.gust, "")} mph at ${wxHourLabel(gustiest.hour)}` : ""}</span></div>
          ${wxHost("wind")}
        </div>
        <div class="wxblock">
          <div class="wxblock-h">humidity and cloud<span>mugginess and cover</span></div>
          ${wxHost("hum")}
        </div>
        <div class="wxhours">
          <div class="wxblock-h">hour by hour</div>
          <div class="hub-scroll-table wxhr-scroll"><table class="wxhr">
            <thead><tr><th>hr</th><th></th><th>temp</th><th>feels</th><th>rain</th><th>wind</th><th>hum</th></tr></thead>
            <tbody>${hrs.filter((h) => h.hour % 2 === 0).map((h) => {
              const up = wxSunHour(day.sunrise), down = wxSunHour(day.sunset);
              const dark = up != null && down != null && (h.hour < up || h.hour >= down);
              return `
              <tr${day.date === today && h.hour === new Date().getHours() - new Date().getHours() % 2 ? ` class="is-now"` : ""}>
                <td>${wxHourLabel(h.hour)}</td>
                <td>${wxArt(h.code, "wxhr-i", dark)}</td>
                <td>${wxNum(h.temp, "°")}</td>
                <td>${wxNum(h.feels, "°")}</td>
                <td>${wxNum(h.pop, "%")}</td>
                <td>${wxNum(h.wind, "")}</td>
                <td>${wxNum(h.hum, "%")}</td>
              </tr>`; }).join("")}</tbody>
          </table></div>
        </div>` : `<div class="ctx-sub">the service returned no hourly readings for this day.</div>`}
        </div>
      </div>`;
    return { html, parts };
  }

  // ── PACKING: one tab for everyone ────────────────────────────────────────────
  // /crew-packing answers for whoever is looking: Sam gets his /checklists
  // lists (the CONTENTS are theirs and never copied), a guest gets their own
  // lists, and Hub under "view as" gets that guest's, read-only (writable false).
  // The TICKS are this trip's alone, stored per trip, so the same list can be
  // packed again for the next one.
  const PK_KEY = (t) => `trips.packing.${t.id}`;   // the retired local optional picks, carried to the server once
  const pkBase = (tid) => `/crew-packing/${tid}`;
  const PK_CAP = 64 * 1024 - 512;   // the import body limit (public_hooks 64 KB lift), less room for headers' slack
  // the reply of a refused write is {"error": msg}: show msg as is
  const pkErr = (e) => { const m = errMsg(e); try { return JSON.parse(m).error || m; } catch { return m; } };

  // The lists as they stand now, presses included: { tid, data, draw(), grid() }. A press and its undo look their
  // list and item up in here, so a newer answer from the server can replace it in between.
  let PK = null;
  const pkLists = () => PK?.data.lists || [];
  const pkList = (id) => pkLists().find((l) => String(l.id) === String(id));
  const pkItem = (lid, iid) => (pkList(lid)?.items || []).find((i) => i.id === U.nowId(iid));

  function listPacking(head, list) {
    const tid = state.trip.id, trip = state.trip;
    const stale = () => state.mode !== "packing" || !state.trip || state.trip.id !== tid;
    let have = U.onHub() && PK?.tid === tid ? PK.data : U.last(pkBase(tid));
    const ui = { open: false, reply: "" };
    if (have) paintPacking(head, list, have, ui);
    else {
      setHTML(head, "");
      setHTML(list, `<div class="hub-empty-state focus-empty">reading your lists…</div>`);
    }
    const paint = (p) => {
      if (stale()) return;
      if (!have) return paintPacking(head, list, p, ui);
      if (JSON.stringify(p) === JSON.stringify(PK.data)) return;
      PK.data = p;
      if (!U.held()) paintPacking(head, list, p, head.pkUi);   // typing keeps its box: the next press draws the rest
    };
    const fail = (e) => { if (!stale() && !have) setHTML(list, `<div class="hub-empty-state focus-empty">couldn't read the lists: ${esc(pkErr(e))}</div>`); };
    API.get(pkBase(tid), (c) => { if (!have && !stale()) paintPacking(head, list, have = c, ui); }).then((p) => {
      // moved on, or switched trips, before the read landed: the payload is
      // scoped to one trip, so a stale one would paint the wrong ticks.
      if (stale()) return;
      let old = null;
      try { old = localStorage.getItem(PK_KEY(trip)); } catch { /* private mode */ }
      if (!p.host || old == null) return paint(p);
      let ids = [];
      try { const v = JSON.parse(old); if (Array.isArray(v)) ids = v; } catch { /* unreadable: drop it */ }
      API.post(`${pkBase(tid)}/optional/carry`, { ids }).then(() => {
        try { localStorage.removeItem(PK_KEY(trip)); } catch { /* private mode */ }
        return API.get(pkBase(tid));
      }).then(paint, () => paint(p));
    }).catch(fail);
  }

  function paintPacking(head, list, payload, ui) {
    head.pkUi = ui;   // entering the tab again makes a new ui: a file read or reply begun under the old one is stale
    const writable = !!payload.writable, host = !!payload.host;
    const tid = state.trip.id, base = pkBase(tid);
    PK = { tid, data: payload, draw: () => { paintHead(); drawGrid(); }, grid: () => drawGrid() };
    // the optional lists (host only) are opt-in: most trips are not a rave
    const shownNow = () => pkLists().filter((l) => !l.optional || l.on);
    const allNow = () => shownNow().flatMap((l) => l.items || []);
    const packedN = (all) => all.filter((i) => Number(i.checked)).length;
    // the saves of one list go in the order he pressed them, so "clear ticks" never overtakes a tick
    const lane = (l) => `trips-packing:${tid}:${l.id}`;
    let renaming = null;   // the list id whose name is being edited
    const here = () => state.mode === "packing" && state.trip && state.trip.id === tid;
    // #focusHead and #focusList belong to whichever tab is open, so a reply that lands late draws nothing
    const live = () => here() && head.pkUi === ui;
    // re-read after a write that changes which lists exist (import)
    const reread = () => API.get(base).then((p) => {
      if (live()) paintPacking(head, list, p, ui);
    }, (e) => toast(`couldn't re-read: ${pkErr(e)}`));
    const paintHead = () => {
      if (!live()) return;
      const shown = shownNow(), all = allNow(), n = packedN(all), optional = pkLists().filter((l) => l.optional);
      setHTML(head, `
      <div class="hub-figure">
        <div class="hub-figure-fig">
          <span class="hub-figure-n${n === all.length && all.length ? " docount-all" : ""}">${n} of ${all.length}</span>
          <span class="hub-figure-l">packed</span>
        </div>
        <div class="hub-figure-split pkrows">
          <span class="pkrows-l">${shown.length} lists</span><span class="pkrows-acts">${
            host ? `<a class="pkchip" href="/checklists/">edit in checklists</a>` : ""}${
            writable ? `<button type="button" class="pkchip" data-pkimport>${ui.open ? "close import" : "import a list"}</button>` : ""}</span>
          ${optional.length ? `<span class="pkrows-l">for this trip</span><span class="pkrows-acts">${
            optional.map((l) => `<button type="button" class="pkchip${l.on ? " is-on" : ""}" aria-pressed="${l.on}" data-pkopt="${esc(String(l.id))}">${
              l.on ? "✓ " : "+ "}${esc(l.name)}</button>`).join("")}</span>` : ""}
        </div>
        ${writable && ui.open ? `<div class="pkimport">
          <textarea class="cl-add-item-input pkimport-text" data-pkimp-text rows="5" aria-label="items to import" placeholder="one item per line">${esc(ui.text || "")}</textarea>
          <div class="pkimport-row">
            <button type="button" class="hub-btn" data-pkimp-pick>pick a file</button>
            <input type="file" data-pkimp-file accept=".json,.csv,.txt,.md" hidden>
            <span class="pkimport-fname" data-pkimp-fname>${esc(ui.fname || "")}</span>
            <input type="text" class="cl-add-item-input" data-pkimp-name aria-label="list name" placeholder="list name (optional)" maxlength="120" value="${esc(ui.name || "")}">
            <button type="button" class="hub-btn hub-btn--accent" data-pkimp-go${ui.busy ? " disabled" : ""}>import</button>
          </div>
          <div class="pkimport-reply" data-pkimp-reply aria-live="polite">${esc(ui.reply)}</div></div>` : ""}
      </div>`);
      const q = (s) => head.querySelector(s);
      head.querySelectorAll("[data-pkopt]").forEach((b) => {
        b.onclick = () => {
          const l = pkList(b.dataset.pkopt);
          if (!l) return;
          const want = !l.on, set = (v) => { const x = pkList(l.id); if (x) x.on = v; PK?.draw(); };
          U.save({
            item: lane(l), label: `${want ? "Bring" : "Leave Out"} ${l.name}`, url: `${base}/optional/${l.id}`,
            method: want ? "PUT" : "DELETE", body: want ? {} : undefined, again: true,
            apply: () => set(want), undo: () => set(!want),
          });
        };
      });
      const imp = q("[data-pkimport]");
      if (imp) imp.onclick = () => { ui.open = !ui.open; ui.reply = ""; paintHead(); };
      // text, file name and list name live in ui, so a repaint (an item added below) keeps them
      const say = (m) => { ui.reply = m; const r = q("[data-pkimp-reply]"); if (r) r.textContent = m; };
      const txt = q("[data-pkimp-text]"), file = q("[data-pkimp-file]"), nm = q("[data-pkimp-name]");
      const pick = q("[data-pkimp-pick]");
      const setFname = (n) => { ui.fname = n; const e = q("[data-pkimp-fname]"); if (e) e.textContent = n; };
      // only 60 K ever goes, so a huge paste is not escaped back in on every repaint
      if (txt) txt.oninput = () => { ui.text = txt.value.slice(0, 60 * 1024 + 1); if (ui.fname) setFname(""); };
      if (pick && file) pick.onclick = () => file.click();   // the native picker stays hidden; this is the visible control
      if (nm) nm.oninput = () => { ui.name = nm.value; };
      if (file) file.onchange = () => {
        const f = file.files && file.files[0];
        if (!f) return;
        // a repaint draws a new file input, so the latest pick is tracked in ui, not on the element
        const seq = ui.pickSeq = (ui.pickSeq || 0) + 1;
        const stale = () => ui.pickSeq !== seq || head.pkUi !== ui || !here();
        // a cut .json would not parse, so refuse it whole; text is trimmed to fit at import
        // a refused or unreadable pick drops the file loaded before it, or import would send that one instead
        const refuse = (m) => {
          if (stale()) return;   // a later pick owns the panel
          file.value = "";
          if (ui.fname) { ui.text = ""; setFname(""); const t = q("[data-pkimp-text]"); if (t) t.value = ""; }
          say(m);
        };
        const big = () => refuse("file too big once encoded");
        if (/\.json$/i.test(f.name) && f.size > 60 * 1024) return big();
        const rd = new FileReader();
        rd.onerror = () => refuse("couldn't read that file");
        rd.onload = () => {
          if (stale()) return;   // a later pick owns the panel
          file.value = "";   // so picking the same file again fires change
          const text = String(rd.result || "");
          // escapes and non-ASCII grow in the JSON body: refuse here, not at import
          const json = /\.json$/i.test(f.name);
          if (json && new Blob([JSON.stringify({ name: "", content: text, filename: f.name })]).size > PK_CAP) return big();
          // only 60 K ever goes; one char over keeps the "cut to fit" note at import, and a 20 MB
          // file is not escaped back into the panel on every repaint
          ui.text = json ? text : text.slice(0, 60 * 1024 + 1); setFname(f.name);
          const t = q("[data-pkimp-text]");   // a repaint since the pick drew a new textarea
          if (t) t.value = ui.text;
        };
        // text past 60 K is never sent, so a huge log is not read whole (4 bytes per char at most)
        rd.readAsText(/\.json$/i.test(f.name) ? f : f.slice(0, 4 * (60 * 1024 + 1)));
      };
      const go = q("[data-pkimp-go]");
      if (go) go.onclick = () => {
        const raw = ui.text || "";
        if (!raw.trim()) return say("nothing to import");
        const body = (n) => ({ name: (ui.name || "").trim(), content: raw.slice(0, n), filename: ui.fname || "" });
        // the server caps the JSON body, not the text: newlines and non-ASCII grow in it
        const fits = (n) => new Blob([JSON.stringify(body(n))]).size <= PK_CAP;
        let n = Math.min(raw.length, 60 * 1024);   // packing_import.MAX_CONTENT cuts there anyway
        if (n < raw.length || !fits(n)) {
          if (/\.json$/i.test(ui.fname || "")) {
            const bare = new Blob([JSON.stringify({ ...body(n), name: "" })]).size <= PK_CAP;
            return say(bare ? "list name too long for this file" : "file too big once encoded");
          }
          let lo = 0;
          while (lo < n) { const mid = (lo + n + 1) >> 1; if (fits(mid)) lo = mid; else n = mid - 1; }
          // cut on a line end (no half item), never inside a surrogate pair (a lone half 500s the server)
          const nl = raw.lastIndexOf("\n", n - 1);
          if (nl > 0) n = nl;
          else if (n && raw.charCodeAt(n - 1) >= 0xD800 && raw.charCodeAt(n - 1) <= 0xDBFF) n--;
        }
        if (ui.busy) return;   // a repaint mid-request draws a fresh button; ui.busy keeps it off
        ui.busy = true; go.disabled = true;
        API.post(`${base}/import`, body(n)).then((r) => {
          ui.busy = false;
          const k = (r.lists || []).length;
          if (ui.text === raw) ui.text = ui.fname = ui.name = "";   // text typed during the request stays
          const msg = `${n < raw.length ? "too long, cut to fit · " : ""}imported ${k} list${k === 1 ? "" : "s"}: kept ${r.kept}, cut ${r.cut}`;
          // a live region drawn with its text already in is not announced: paint it empty, then say
          if (here()) { ui.reply = ""; paintHead(); setTimeout(() => { if (here() && head.pkUi === ui && ui.open && !ui.reply) say(msg); }, 100); }   // another tab may own #focusHead by now
          else ui.reply = msg;
          return reread();
        }, (e) => { ui.busy = false; const b = q("[data-pkimp-go]"); if (b) b.disabled = false; say(pkErr(e)); });
      };
    };
    const sumOf = (items) => {
      const got = items.filter((i) => Number(i.checked)).length;
      return !items.length ? "nothing on it" : got === items.length ? "all packed"
        : got ? `${items.length - got} still to pack` : `${items.length} things`;
    };
    const row = (l, g) => `<li class="hub-checklist-item doitem gitem cl-item">
            <label class="hub-checkbox-label"><input type="checkbox" data-pk="${esc(String(l.id))}:${esc(String(g.id))}"${
              Number(g.checked) ? " checked" : ""}${writable ? "" : " disabled"}>
              <span class="hub-checklist-text"><b class="gitem-n">${esc(g.text || "")}</b>${
                g.qty ? `<i class="gqty">${esc(g.qty)}</i>` : ""}${
                g.note ? `<span class="gnote">${esc(g.note)}</span>` : ""}${
              Number(g.covered) ? `<span class="gnote">${esc(state.trip.grocery_stay || "the stay")} has it</span>` : ""}</span></label>${
            writable ? `<button type="button" class="hub-row-delete pkdel" data-pkdel="${esc(String(l.id))}:${esc(String(g.id))}" title="remove ${esc(g.text || "item")}" aria-label="remove ${esc(g.text || "item")}">×</button>` : ""}
          </li>`;
    const recount = () => {
      const cnt = head.querySelector(".hub-figure-n");
      const all = allNow(), n = packedN(all);
      if (cnt) { cnt.textContent = `${n} of ${all.length}`; cnt.classList.toggle("docount-all", n === all.length && all.length > 0); }
    };
    // Each list runs the full width, head across the top, and ITS items flow into
    // columns underneath (.pkcols, trips.css); then the next list. A section is
    // the unit that never splits across two columns, hence the .pksec wrapper.
    // A tick moves the row out of its list and into the completed card at the
    // bottom, so the board above always reads as what is still left to do — which
    // means a tick redraws the grid rather than only restyling the row in place.
    const drawGrid = () => {
      if (!live()) return;
      const top = list.scrollTop, shown = shownNow();   // setHTML on the scroller drops you back to Travel
      const done = shown.flatMap((l) => (l.items || []).filter((i) => Number(i.checked)).map((i) => [l, i]));
      setHTML(list, shown.length ? `<div class="pkgrid">` + shown.map((l) => {
        const items = l.items || [];
        const open  = items.filter((i) => !Number(i.checked));
        const lid = esc(String(l.id));
        const title = renaming === l.id
          ? `<input type="text" class="cl-rename-input" data-pkrename-in="${lid}" value="${esc(l.name)}" maxlength="120">`
          : `<span class="hub-section-head-t lgroup-l">${esc(l.name)}</span>`;
        return `<div class="pklist hub-t3p-card hub-plate-card"><div class="hub-section-head lgroup-head lgroup-sub" data-pklist="${lid}">
            ${title}
            <span class="hub-section-head-sum lgroup-sum">${esc(sumOf(items))}</span>
            ${writable ? `<span class="pkacts">${items.some((i) => Number(i.checked)) ? `<button class="hub-section-head-act lgroup-act" data-pkreset="${lid}">clear ticks</button>` : ""}`
              + `<button class="hub-section-head-act lgroup-act" data-pkrename="${lid}">rename</button><button class="hub-section-head-act lgroup-act" data-pkdellist="${lid}">delete</button></span>` : ""}</div>`
          + (open.length ? `<div class="hub-column-list pkcols">`
            + gSections(open).map(([sec, rows]) => `<div class="pksec">` + (sec ? `<div class="hub-list-eyebrow gsec">${esc(sec)}</div>` : "")
              + `<ul class="hub-checklist dolist glist">${rows.map((g) => row(l, g)).join("")}</ul></div>`).join("") + `</div>`
            : `<div class="hub-section-empty">${items.length ? "all of it is packed" : "nothing on it"}</div>`)
          + (writable ? `<div class="cl-item cl-add-item-row pkadd" data-pkadd="${lid}">
              <input type="text" class="cl-add-item-input" placeholder="add item…" maxlength="200" value="${esc((ui.add || {})[l.id] || "")}">
              <button type="button" class="hub-btn hub-btn--accent">add</button></div>` : "")
          + `</div>`;
      }).join("")
      // The completed card. Grouped by the list each row came from, because "where
      // does this go back to" is the only question you ask of a packed item.
      + (done.length ? `<div class="pklist hub-t3p-card hub-plate-card pkdone"><div class="hub-section-head lgroup-head lgroup-sub">
            <span class="hub-section-head-t lgroup-l">completed</span>
            <span class="hub-section-head-sum lgroup-sum">${done.length} packed</span></div><div class="hub-column-list pkcols">`
        + shown.filter((l) => done.some(([x]) => x === l)).map((l) => `<div class="pksec">
            <div class="hub-list-eyebrow gsec">${esc(l.name)}</div>
            <ul class="hub-checklist dolist glist">${done.filter(([x]) => x === l).map(([, g]) => row(l, g)).join("")}</ul></div>`).join("")
        + `</div></div>` : "")
      + `</div>` : `<div class="hub-section-empty">no lists yet</div>`);
      list.scrollTop = top;
      recount();
      bind();
      const ri = list.querySelector("[data-pkrename-in]");
      if (ri) { ri.focus(); ri.select(); }
    };
    const bind = () => {
      list.querySelectorAll("[data-pk]").forEach((b) => {
        b.onchange = () => {
          const [cid, iid] = b.dataset.pk.split(":");
          const l = pkList(cid), now = b.checked ? 1 : 0;
          if (!l) return;
          const set = (v) => { const g = pkItem(cid, iid); if (g) g.checked = v; PK?.grid(); };
          U.save({
            item: lane(l), label: `${now ? "Pack" : "Unpack"} ${pkItem(cid, iid)?.text || "Item"}`,
            url: `${base}/items/${U.idName(iid)}`, method: "PATCH", body: { checked: now }, again: true, now: true,
            // The tick did not land, so it must not stay drawn — and the row has to
            // travel back to the card it just left.
            apply: () => set(now), undo: () => set(now ? 0 : 1),
          });
        };
      });
      list.querySelectorAll("[data-pkreset]").forEach((btn) => {
        btn.onclick = () => {
          const l = pkList(btn.dataset.pkreset);
          if (!l) return;
          let had = [];
          U.save({
            item: lane(l), label: `Clear Ticks on ${l.name}`, url: `${base}/lists/${l.id}/reset`, body: {}, again: true,
            apply() {
              const items = pkList(l.id)?.items || [];
              had = items.filter((i) => Number(i.checked)).map((i) => i.id);
              items.forEach((i) => { i.checked = 0; });
              PK?.grid();
            },
            undo() { had.forEach((id) => { const g = pkItem(l.id, id); if (g) g.checked = 1; }); PK?.grid(); },
          });
        };
      });
      if (!writable) return;
      list.querySelectorAll("[data-pkdel]").forEach((btn) => {
        btn.onclick = () => {
          const [cid, iid] = btn.dataset.pkdel.split(":");
          const l = pkList(cid), g = pkItem(cid, iid);
          if (!l || !g) return;
          let at = 0;
          U.save({
            item: lane(l), label: `Remove ${g.text || "Item"}`, url: `${base}/items/${U.idName(iid)}`, method: "DELETE",
            apply() { const items = pkList(cid)?.items || []; at = items.indexOf(pkItem(cid, iid)); if (at >= 0) items.splice(at, 1); PK?.draw(); },
            undo() { if (at >= 0) pkList(cid)?.items.splice(at, 0, g); PK?.draw(); },
          });
        };
      });
      list.querySelectorAll("[data-pkadd]").forEach((rowEl) => {
        const inp = rowEl.querySelector("input"), add = (ui.add = ui.add || {}), key = rowEl.dataset.pkadd;
        inp.oninput = () => { add[key] = inp.value; };   // lives in ui, so a tick elsewhere keeps it
        const submit = () => {
          const text = inp.value.trim();
          const l = pkList(rowEl.dataset.pkadd);
          if (!text || !l) return;
          add[key] = inp.value = "";   // gone at the send, so a second Enter has nothing to add twice
          const n = U.newRow();
          U.save({
            item: lane(l), label: `Add ${text}`, url: `${base}/lists/${l.id}/items`, body: { text }, makes: U.idName(n),
            apply() {
              const x = pkList(l.id);
              if (!x) return;
              (x.items = x.items || []).push({ id: n, text, checked: 0 });
              PK?.draw();
              const again = live() && list.querySelector(`[data-pkadd="${l.id}"] input`);
              if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
            },
            undo() { const x = pkList(l.id); if (x) x.items = x.items.filter((i) => i.id !== n); PK?.draw(); },
            // the number goes into the row where it stands: a redraw here would take the box he types the next one in
            done(item) { const g = pkItem(l.id, n); U.numbered("packing", n, item.id); if (g) Object.assign(g, item, { checked: g.checked }); },
          }).then((r) => { if (!r.ok && !add[key]) { add[key] = text; PK?.grid(); } });
        };
        inp.onkeydown = (e) => { if (e.key === "Enter") submit(); };
        rowEl.querySelector("button").onclick = submit;
      });
      list.querySelectorAll("[data-pkrename]").forEach((btn) => {
        btn.onclick = () => { renaming = Number(btn.dataset.pkrename); drawGrid(); };
      });
      list.querySelectorAll("[data-pkrename-in]").forEach((inp) => {
        const l = pkList(inp.dataset.pkrenameIn);
        // Swap the input back to a title in place: a full redraw on blur would pull
        // the next button out from under the click that caused the blur.
        const done = () => {
          renaming = null;          const t = document.createElement("span");
          t.className = "hub-section-head-t lgroup-l"; t.textContent = l ? l.name : "";
          inp.replaceWith(t);
        };
        let fin = false;
        const commit = () => {
          if (fin) return; fin = true;
          const name = inp.value.trim();
          if (!l || !name || name === l.name) return done();
          const was = l.name, set = (v) => { const x = pkList(l.id); if (x) x.name = v; };
          U.save({
            item: lane(l), label: `Rename ${was}`, url: `${base}/lists/${l.id}`, method: "PATCH", body: { name }, again: true, now: true,
            apply: () => set(name), undo: () => { set(was); PK?.grid(); },
            done: () => { if (!U.held()) PK?.grid(); },      // the packed card names the list too
          });
          done();   // shown at once, so a second rename starts from it
        };
        inp.onkeydown = (e) => { if (e.key === "Enter") commit(); else if (e.key === "Escape") { fin = true; done(); } };
        inp.onblur = commit;
      });
      list.querySelectorAll("[data-pkdellist]").forEach((btn) => {
        btn.onclick = () => {
          const l = pkList(btn.dataset.pkdellist);
          if (!l) return;
          confirmDialog("delete list", `Delete "${l.name}" and its ${(l.items || []).length} items? This can't be undone.`,
            { danger: true, confirmLabel: "delete" }).then((ok) => {
            if (!ok) return;
            let at = 0, gone = null;
            U.save({
              item: lane(l), label: `Delete ${l.name}`, url: `${base}/lists/${l.id}`, method: "DELETE",
              apply() { at = pkLists().indexOf(pkList(l.id)); if (at >= 0) [gone] = pkLists().splice(at, 1); PK?.draw(); },
              undo() { if (gone) pkLists().splice(at, 0, gone); PK?.draw(); },
            });
          });
        };
      });
    };
    paintHead();
    drawGrid();
  }

  // He is back on the page with this tab open: read again behind the lists on screen.
  function rereadPacking() {
    const t = state.trip, tid = t.id, head = $("focusHead"), list = $("focusList");
    if (PK?.tid !== tid) return;
    API.get(pkBase(tid)).then((p) => {
      if (state.mode !== "packing" || state.trip?.id !== tid || JSON.stringify(p) === JSON.stringify(PK.data)) return;
      PK.data = p;
      if (!U.held()) paintPacking(head, list, p, head.pkUi);
    }, () => {});
  }

  function renderContext() {
    const c = $("context"), rail = $("contextCol");
    // mobile (<900px): a selection takes over the context rail as a full-viewport
    // slide-over instead of the old display:none-forever dead end (see trips.css)
    rail.classList.toggle("is-open", state.selId != null);
    if (!state.trip) { setHTML(c, ""); return; }
    // a selected item takes over the context rail with its full detail
    if (state.selId != null) {
      // the itinerary mixes both id shapes in one view — a bare number is an
      // activity, "kind:id" is a logistics row — so route by shape, not by mode
      if (state.mode === "itinerary") {
        return typeof state.selId === "number" ? detailActivity(c) : detailLogistics(c);
      }
      if (state.mode === "activities") return detailActivity(c);
      // both booking panels carry expenses too, so route on the id prefix the
      // same way the itinerary does rather than assuming a kind
      if (state.mode === "flights" || state.mode === "housing") {
        return String(state.selId).startsWith("expense:") ? detailExpense(c) : detailLogistics(c);
      }
      if (state.mode === "crew") return detailMember(c);
    }
    // Food's rail belongs to FoodView: the map above it and the place read inside it
    // are both drawn there, and anything written here would land on top of them.
    if (state.mode === "food" && U.mut.foodMounted) return;
    if (state.mode === "crew") { setHTML(c, crewContext()); return; }
    // Transportation asks one question — does the day actually work — and the
    // arrival/departure read is the answer, so it owns the rail here instead of
    // sitting three screens down the board. Budget, activities and where-you're-
    // staying belong to the tabs that own those decisions; on this one they were
    // four cards of someone else's business next to the thing you came to read.
    if (state.mode === "flights") { setHTML(c, groundContext(state.trip)); return; }
    // Housing owns its rail the same way transportation does. The map above it
    // shows where the house is; the only question that raises is what is within
    // reach of it, and nothing on the page answered that. The four generic cards
    // that used to sit here were three other tabs' business.
    if (state.mode === "housing") { return nearbyContext(c); }
    // Cost owns its rail the same way. The body is entirely his share, so the
    // rail carries the half it drops — what the trip costs everyone together,
    // which is the figure on the invoice and what he collects against. The four
    // generic cards would have been three other tabs' business here too.
    if (state.mode === "cost") { setHTML(c, costContext()); return; }
    // Day-of has no rail at all — the tab is full width (trips.css). Clear it so
    // the previous tab's cards don't survive the switch in the hidden column.
    // ponytail: dayOfContext/crewTodayCard/farEndCard are now unwired; left in
    // place because the dayof body is still being reworked and they are the
    // built read of the crew's morning and the far end if either is re-homed.
    if (state.mode === "dayof") { setHTML(c, ""); return; }
    // Grocery is full width too (trips.css). The run card is already the head of
    // the tab; a rail repeating the check-in it was derived from, next to four
    // cards of other tabs' business, is two reads competing with a shopping list.
    if (state.mode === "grocery") { setHTML(c, ""); return; }
    // Weather is full width too (trips.css) — the day it opens is drawn under the
    // day list in the same column, not beside it. Clear the hidden rail so the
    // previous tab's cards don't survive the switch inside it.
    if (state.mode === "weather") { setHTML(c, ""); return; }
    // Packing likewise: the lists ARE the read, nothing belongs beside them.
    if (state.mode === "packing") { setHTML(c, ""); return; }
    if (state.mode === "briefing") { setHTML(c, ""); return; }
    const t = state.trip;
    const next = nextScheduled();
    const anc = chosenStay();   // the row you booked or picked, never just the first one
    const total = tripMoney();   // every money table, not just `expenses`
    const acts = t.activities || [];
    // a finished trip has no "up next", and the activities tab already shows these counts as its stat tiles
    const over = !!t.end_date && t.end_date < todayISO();
    setHTML(c, `
      ${over ? "" : `<div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">up next</div>
        ${next ? `<div class="hub-kv-row ctx-row"><b>${esc(next.name)}</b></div><div class="ctx-sub">${esc(stampShort(next.scheduled_date))}${next.scheduled_time ? ` · ${esc(T.fmtClockText(next.scheduled_time))}` : ""}</div>` : `<div class="ctx-sub">${acts.some((a) => a.status === "scheduled" && a.scheduled_date) ? "nothing left to come" : "nothing scheduled yet"}</div>`}</div>`}
      ${state.mode === "activities" ? "" : `<div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">activities</div>
        <div class="hub-kv-row ctx-row"><span>considering</span><b>${acts.filter((a) => a.status === "considering").length}</b></div>
        <div class="hub-kv-row ctx-row"><span>queue</span><b>${acts.filter((a) => a.status === "deciding").length}</b></div>
        <div class="hub-kv-row ctx-row"><span>scheduled</span><b>${acts.filter((a) => a.status === "scheduled").length}</b></div></div>`}
      <div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">${window.TripCost.say("where you're staying", "where Sam's staying")}</div>
        ${anc ? `<div class="hub-kv-row ctx-row"><b>${esc(anc.name || anc.address || "stay")}</b></div>${anc.check_in ? `<div class="ctx-sub">${esc(stampShort(anc.check_in))} → ${esc(anc.check_out ? stampShort(anc.check_out) : "")}</div>` : ""}`
          : `<div class="ctx-sub">${(t.housing || []).length ? `still deciding · ${(t.housing || []).length} options` : "no housing set"}</div>`}</div>
      <div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">${window.TripCost.say("your share", "Sam's share")}</div>
        <div class="ctx-big">${priceText(total.committed)}</div>
        <div class="ctx-sub">committed · ${priceText(total.projected)} projected${total.party > 1 ? ` · split ${total.party}\u00a0ways` : ""}</div>
        ${costChart(total)}</div>`);
  }

  // ── WHAT'S AROUND THE STAY ──────────────────────────────────────────────────
  // Everything here is scoped by a hard radius the server enforces (nearby.py,
  // 1.2 km — a fifteen-minute walk, or two minutes of driving). An empty
  // category renders as "nothing this close" and stays empty. That is the whole
  // point: a nearest-match with no radius answers "where's the pharmacy" with
  // one three miles down a highway, which reads as an answer and isn't one.
  // OSM carries no ratings, so "is it any good" is a question this data cannot
  // answer. Every name links out to Maps, which can.
  const mapsLink = (n) => "https://www.google.com/maps/search/?api=1&query="
    + encodeURIComponent(`${n.name} ${n.lat},${n.lng}`);
  // minutes only: the card is already "within a N min walk", and a 0.0 mi beside
  // 1 min said nothing the minutes had not (mark 2026-10-14, "miles not needed")
  const nearDist = (n) => `${n.walk_min} min`;

  // One line per place. `kind` (OSM's cuisine/shop value, already stripped
  // server-side when it just repeats the heading) and the chain flag ride inline
  // after the name — as a row of their own they doubled the panel's height to
  // carry one word.
  function nearPlace(n) {
    const tag = [n.kind, n.chain ? "chain" : ""].filter(Boolean).join(" · ");
    return `<li class="near-p">
      <span class="near-nm"><a class="near-n" href="${esc(mapsLink(n))}" target="_blank" rel="noopener">${esc(n.name)}</a>${
        tag ? `<span class="near-t">${esc(tag)}</span>` : ""}</span>
      <span class="near-d">${esc(nearDist(n))}</span>
    </li>`;
  }

  function nearCard(data) {
    const cats = (data.headline || []).map((g) =>
      `<div class="near-cat"><div class="near-k">${esc(g.cat)}</div>${
        g.places.length ? `<ul class="near-ul">${g.places.map(nearPlace).join("")}</ul>`
          : `<div class="near-none">nothing this close</div>`}</div>`).join("");
    const extra = data.extra || [];
    return `<div class="hub-detail-card">
        <div class="hub-detail-card-head ctx-card-head">within a ${data.walk_min} min walk</div>${cats}</div>${
      extra.length ? `<div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">also in range</div>
        <div class="near-chips">${extra.map((g) =>
          `<a class="near-chip" href="${esc(mapsLink(g.place))}" target="_blank" rel="noopener"
            ><span class="near-ck">${esc(g.cat)}</span> ${esc(g.place.name)} <b>${g.place.walk_min} min</b></a>`
        ).join("")}</div></div>` : ""}
      <div class="hub-detail-card"><div class="ctx-sub">from OpenStreetMap, which has no reviews — the names link out to Maps for that. Anything past the walk isn't listed.</div></div>`;
  }

  function nearHead(h) {
    const addr = h.address || "";
    const href = addr ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}` : "";
    return `<div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">${window.TripCost.say("you're staying at", "Sam's staying at")}</div>
      <div class="near-stay">${esc(h.name || addr || "the stay")}</div>
      ${addr && state.mode !== "housing" ? `<div class="hub-text-act near-addr"><span>${esc(addr)}</span>${href
        ? `<a class="hub-link-chip llink" href="${esc(href)}" target="_blank" rel="noopener">map ↗</a>` : ""}</div>` : ""}</div>`;
  }

  function nearbyContext(c) {
    const h = chosenStay();
    if (!h) {
      setHTML(c, `<div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">what's around it</div>
        <div class="ctx-sub">pick an option on the board and this reads what's within a walk of that exact address</div></div>`);
      return;
    }
    if (h.lat == null || h.lng == null) {
      setHTML(c, `${nearHead(h)}<div class="hub-detail-card"><div class="ctx-sub">this row has no coordinates yet — geocode it and what's around it lands here</div></div>`);
      return;
    }
    const n = state.near, spot = `${h.id}|${h.lat},${h.lng}`;   // a corrected address is a new spot
    if (n && n.spot === spot && !(n.error && Date.now() - n.at > 30000)) {
      setHTML(c, nearHead(h) + (n.error
        ? `<div class="hub-detail-card"><div class="ctx-sub">couldn't read what's nearby — ${esc(n.error)}</div></div>`
        : nearCard(n.data)));
      return;
    }
    setHTML(c, `${nearHead(h)}<div class="hub-detail-card"><div class="ctx-sub">reading what's within a walk…</div></div>`);
    // Fire once per stay and keep the answer on state: flipping tabs shouldn't
    // re-hit Overpass, and the server caches for a month on top of that.
    API.get(`/trips/${state.trip.id}/housing/${h.id}/nearby`)
      .then((data) => { state.near = { spot, data }; })
      .catch((e) => { state.near = { spot, at: Date.now(), error: String(e.message || e).slice(0, 120) }; })
      .then(() => { if (state.mode === "housing" && state.selId == null) renderContext(); });
  }

  // ── THE GROUND PLAN — the transportation rail ───────────────────────────────
  // What replaced "what that gets you", and why (Sam, 2026-08-26: "why are we
  // using phrases as titles for things ... check in this time, check out that
  // time, 40 minutes from the airport, what the fuck ever — include that in a
  // proper information logistics system, don't include it just as a random
  // phrase"). The old card was one poetic heading over one sentence that dumped
  // three unrelated facts as prose, and every number in it was a constant rather
  // than something read off the trip.
  //
  // Four cards now, each headed by what is IN it, and each answering one question
  // the transportation tab actually raises:
  //   your arrival / your departure — YOUR day, walked forward hour by hour
  //   the car                       — the vehicle everyone's day is built around
  //   when everyone lands           — why the pickup is at the hour it is
  //   fixed times                   — the clock nobody on the trip can move
  // What the car IS, without the bookkeeping. The description carries a trailing
  // "— booked by <name>" that is a record of who paid, not a fact about the
  // vehicle, and the driver line came off with it — Sam, 2026-08-26: "it
  // doesn't need to say 'booked by Jasmine' ... it doesn't matter that we have
  // multiple people that can drive." The named driver still appears in the
  // pickup crew's arrival read, where it is an at-the-desk requirement rather
  // than a credit.
  const carLead = (x) => String((x?.description) || "")
    .replace(/\s*[—–-]\s*(?:booked|reserved|paid)\s+by\b[^—–]*$/i, "").trim() || rowBrand(x);
  // One shape for every outbound link in the rail. Sam, 2026-08-26: the old
  // ones were "a tiny little ball on the left or a box on the left side" — a
  // bordered pill hugging the left edge of a row whose number sat at the far
  // right, so the thing you press and the number you are deciding on read as two
  // objects with a gap between them. The whole row is the target now: label left,
  // value right, the outbound mark at the edge, one border around all of it.
  // Same left-label/right-value skeleton as .ctx-row, so a pressable row and a
  // stated fact line up in the same card.
  function ctxLink(label, href, value) {
    const body = `<span class="hub-link-row-t ctx-link-t">${esc(label)}</span>`
      + (value ? `<span class="hub-link-row-v ctx-link-v">${esc(value)}</span>` : "")
      + (href ? `<span class="hub-link-row-x ctx-link-x" aria-hidden="true">↗</span>` : "");
    return href
      ? `<a class="hub-link-row ctx-link" href="${esc(href)}" target="_blank" rel="noopener">${body}</a>`
      : `<div class="hub-link-row hub-link-row--flat ctx-link ctx-link-flat">${body}</div>`;
  }
  function carCard(t) {
    const car = bookedCar(t);
    if (!car) return "";
    const addr = carAddr(car);
    const href = addr ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}` : "";
    const shuttle = noteVal(car, "Shuttle");
    const row = (k, v) => v ? `<div class="hub-kv-row ctx-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>` : "";
    return `<div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">the car</div>
      <div class="ctx-lead">${esc(carLead(car))}</div>
      ${row("pick up", stampShort(carPickup(car)))}
      ${row("back by", stampShort(carDropoff(car)))}
      ${row("seats", car.seats != null && car.seats !== "" ? String(car.seats) : "")}
      ${row("shuttle", shuttle)}
      ${row("confirmation", car.confirmation || "")}
      ${addr ? ctxLink(addr, href, "") : ""}</div>`;
  }
  // The staggered-arrival picture, with the car pickup sorted INTO it rather than
  // appended under it — the whole value of the card is seeing that the pickup sits
  // between the flight that fetches it and the one that misses it.
  function arrivalsCard(t) {
    const rows = crewArrivals(t);
    if (rows.length < 2) return "";
    const car = bookedCar(t), pk = car ? absOf(carPickup(car)) : null;
    const me = readerMember(t), mine = me ? me.name : "";
    const at = (abs, stamp) => T.fmtClock(((abs - baseOf(stamp)) % 1440 + 1440) % 1440);
    const items = rows.map((r) => ({
      at: r.at, when: at(r.at, r.row.arrival_time),
      label: r.names.map(shortName).join(" + "),
      you: !!(mine && r.names.indexOf(mine) >= 0),
    }));
    if (pk != null) items.push({ at: pk, when: at(pk, carPickup(car)), label: `${rowBrand(car)} pickup`, mark: 1 });
    items.sort((a, b) => a.at - b.at);
    const gap = flightlessMembers(t);
    return `<div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">when everyone lands</div>${
      items.map((x) => `<div class="hub-kv-row ctx-row${x.you ? " ctx-row-you" : ""}${x.mark ? " ctx-row-mark" : ""}">
        <span>${esc(x.label)}${x.you ? window.TripCost.say(" · you", " · Sam") : ""}</span><b>${esc(x.when)}</b></div>`).join("")}${
      gap.length ? `<div class="ctx-sub ctx-sub-warn">no flight on the board: ${
        esc(gap.map((m) => shortName(m.name)).join(", "))}</div>` : ""}</div>`;
  }
  // A clock that says WHICH DAY when it is not the base one. clockOf does this in
  // 24-hour, which is right on a timeline column and wrong in a rail row where
  // every other time is 12-hour. Same day-offset rule, same "+1d" / "-1d" marker.
  // Without it a return that lands at 00:59 prints "12:59a" and reads as the
  // morning you left rather than the one after.
  const dayClock = (abs, base) => {
    const d = Math.floor((abs - base) / 1440);
    return T.fmtClock(((abs % 1440) + 1440) % 1440) + (d ? `${(d > 0 ? " +" : " ") + d}d` : "");
  };

  /* ── DAY-OF RAIL ────────────────────────────────────────────────────────────
     The day-of body answers YOUR side of the morning and stops at wheels down.
     These two cards carry the half it drops: the rest of the crew's morning, and
     what is waiting at the far end. They are independent builders on purpose —
     card 2 needs a leg of your own, card 1 does not, and a guest whose ticket is
     not on the board yet is exactly the reader who most needs the crew picture. */

  // One row per FLIGHT, not per booking. crewLegs hands back a party per source
  // row, which puts the owner and Megan on two rows for the same WN0561: those
  // rows come from complementary filters (myFlights is the exact complement of
  // crewFlights's) and nothing in either walk can join them. legKey is the
  // signature crewFlights already merges on — carrier, route, departure, and
  // deliberately not the flight number — applied one level up so the merge
  // crosses the owner/crew boundary too. Names dedupe first-seen, which puts the
  // owner at the head of his own row without needing a sort.
  function crewTodayRows(t, dir) {
    const seen = {}, buckets = [];
    crewLegs(t, dir).forEach((x) => {
      const k = legKey(x.row);
      let b = seen[k];
      if (!b) buckets.push((seen[k] = b = { row: x.row, names: [] }));
      x.names.forEach((n) => { if (n && b.names.indexOf(n) < 0) b.names.push(n); });
    });
    const me = readerMember(t), mine = me ? me.name : "";
    const rows = buckets.map((b) => ({
      names: b.names, row: b.row,
      dep: absOf(b.row.departure_time), land: absOf(b.row.arrival_time),
      you: !!(mine && b.names.indexOf(mine) >= 0),
    }));
    // Departure order, with an unparsable time last rather than sorted as zero.
    rows.sort((a, b) => (a.dep == null) - (b.dep == null) || a.dep - b.dep);
    // The day a row is measured against is the READER'S, when they have one. A
    // crew member flying a day earlier is what the date badge exists to say, and
    // saying it relative to somebody else's morning would be backwards.
    const anchor = (rows.filter((r) => r.you)[0] || rows[0])?.dep;
    rows.forEach((r) => {
      r.offday = r.dep != null && anchor != null && absDate(r.dep) !== absDate(anchor);
    });
    return rows;
  }

  // It says when people take off and when they land, and claims nothing more than
  // that. Not that anyone is at the house — there is a drive from the airport,
  // which the far-end card states separately — and not that anyone will actually
  // make it. These are booked itineraries, not live status.
  function crewTodayCard(t, dir) {
    const rows = crewTodayRows(t, dir), gap = flightlessMembers(t);
    if (!rows.length && !gap.length) return "";
    // One flight is not a table. With nothing on the board but your own row there
    // is no staggering to read, and the boarding pass in the body already has the
    // times — so say the fact instead of drawing a one-row grid of it.
    const solo = rows.length === 1 && rows[0].you;
    const body = solo
      ? `<div class="ctx-sub">${window.TripCost.say("you're the only one", "Sam's the only one")} on the board for this leg</div>`
      : rows.map((r) => {
        const base = baseOf(r.row.departure_time);
        // No landing time is a blank, never a dash: a dash reads as a checked
        // answer of "none" when nobody has filled the field in.
        // The clock PAIR is one value, not three words. At the rail's 300px floor a
        // plain " → " let the return row (five names) break between "5:15p →" and
        // "10:55p" and read as half a range. Same non-breaking bind routeText
        // already uses on an airport pair, for the same reason.
        const when = r.dep == null ? ""
          : dayClock(r.dep, base) + (r.land != null ? `\u00a0\u2192\u00a0${dayClock(r.land, base)}` : "");
        return `<div class="hub-kv-row ctx-row${r.you ? " ctx-row-you" : ""}">
          <span>${esc(r.names.map(shortName).join(" + "))}${r.you ? window.TripCost.say(" · you", " · Sam") : ""}</span>
          <b>${esc((r.offday ? `${dayShort(absDate(r.dep))} ` : "") + when)}</b></div>`;
      }).join("");
    return `<div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">the crew today</div>${body}${
      gap.length ? `<div class="ctx-sub ctx-sub-warn">no flight on this board: ${
        esc(gap.map((m) => shortName(m.name)).join(", "))}</div>` : ""}</div>`;
  }

  // The fixed clock of the FAR END — what is waiting when you land, or what has to
  // happen before you go. The body stops at wheels down, and every figure here is
  // one the reader needs before they are in the air rather than after.
  //
  // Four helpers this card deliberately does NOT call, each because it answers a
  // slightly different question and would answer it confidently:
  //   stayClock()  falls back to 15:00 / 11:00 when the row has no parsable time.
  //                Right on the transport rail, where a rule of thumb beats a
  //                blank. Wrong here, where a blank field means nobody filled it
  //                in and the row drops.
  //   chosenStay() returns a booked row OR one merely hand-picked in the UI. This
  //                card states facts about where you are actually sleeping.
  //   driveMin()   returns the DRIVE_MIN constant when either point is null, which
  //                prints a guess that reads exactly like a measurement.
  //   carCard()    is the transport tab's card and puts the PICKUP on screen. The
  //                pickup is never the reader's morning (2026-08-26: "we are not
  //                going to be picking up the ride"); the return is a deadline.
  function farEndRows(t, sel) {
    const home = sel.g.leg === "return";
    // `?:` binds looser than `||`, so the obvious one-liner leaves from_airport
    // reaching .trim() unguarded on the return. Parenthesise the branch.
    const port = ((home ? sel.row.from_airport : sel.row.to_airport) || "").trim();
    const stay = (t?.housing || []).filter(isCommitted)[0] || null;
    const ap = airportPt(port), sp = ptOf(stay);
    const drive = ap && sp ? `~${driveMin(ap, sp)} min` : "";
    // Every clock on this card is drawn against the day the LEG leaves, so a
    // figure on another date says which. A return that lands 00:59 the next
    // morning printed "12:59a" and read as the morning you left.
    const base = baseOf(sel.row.departure_time);
    const clk = (abs) => (abs == null || base == null) ? "" : dayClock(abs, base);
    const stayAt = (k) => clk(stay ? absOf(stay[k]) : null);
    const land = absOf(sel.row.arrival_time);
    const rows = [], out = { head: home ? "before you go" : "when you land", rows: rows, note: "" };

    if (home) {
      const car = bookedCar(t);
      // onCar answers whether you are ON the car's return, not whether returning
      // it is your job — trip 61's minivan was booked by Jasmine. So this is
      // shared logistics on the morning's clock, never a task assigned to you.
      const back = car && onCar(car, readerMember(t)) ? absOf(carDropoff(car)) : null;
      const dep = absOf(sel.row.departure_time);
      if (stayAt("check_out")) rows.push(["checkout", stayAt("check_out")]);
      if (back != null) rows.push(["car back by", clk(back)]);
      if (drive) rows.push([`to ${port || "the airport"}`, drive]);
      if (land != null) rows.push(["home", clk(land)]);
      if (back != null && dep != null && back < dep) {
        out.note = "The car is due back before the flight is, and that is what sets the morning.";
      }
      return out;
    }

    if (land != null) {
      rows.push(["wheels down", clk(land) + (port ? ` · ${port}` : "")]);
    }
    if (drive) rows.push(["to the stay", drive]);
    if (stayAt("check_in")) rows.push(["the house opens", stayAt("check_in")]);
    if (land != null) {
      const [label, what] = firstThing(t, land);
      rows.push([label, what]);
      const open = stay && absOf(stay.check_in);
      if (open != null && open > land) {
        out.note = `${window.TripCost.say("You are", "Sam is")} on the ground about ${dur(open - land)} before the house opens.`;
      }
    }
    return out;
  }

  // The first thing scheduled AFTER you land, which is not the day's earliest
  // block: Akshay gets in at 8:39p, and a noon activity rendered under his landing
  // as "first thing" is simply false. Read through itineraryModel so the rail and
  // the itinerary board cannot disagree about what is on a day — but over the
  // trip's whole range, because itineraryModel CLAMPS an out-of-range date into
  // the nearest column, so asking it for one day hands back every day.
  // Activities only: the logistics blocks it also carries are the flight you are
  // sitting on and the check-in this card already prints one row above.
  // biome-ignore lint/correctness/noUnusedFunctionParameters: t is unused, but dayofrail.selftest.js lifts this function by its exact signature text — renaming the param breaks the test's regex, not the code.
  function firstThing(t, land) {
    const day = absDate(land), mins = ((land % 1440) + 1440) % 1440;
    const col = itineraryModel(tripDays()).filter((d) => d.day === day)[0];
    const blocks = ((col?.blocks) || []).filter((b) => b.kind === "act" && b.pos != null);
    if (!blocks.length) return ["first thing", "nothing scheduled that day"];
    const next = blocks.filter((b) => b.pos >= mins)[0];
    const b = next || blocks[blocks.length - 1];
    const what = `${b.title} · ${T.fmtClock(b.pos)}`;
    return [next ? "first thing" : "earlier that day", what];
  }

  function farEndCard(t, sel) {
    const m = farEndRows(t, sel);
    if (!m.rows.length) return "";
    return `<div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">${esc(m.head)}</div>${
      m.rows.map(([k, v]) => `<div class="hub-kv-row ctx-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}${
      m.note ? `<div class="ctx-sub">${esc(m.note)}</div>` : ""}</div>`;
  }

  // Two cards, and deliberately NOT one gate: card 2 is about your landing and
  // genuinely needs a leg, while card 1 is the crew picture, and a guest whose
  // ticket is not on the board yet is exactly the person who most needs to see
  // it. So they are independent builders and the rail is their concatenation.
  // biome-ignore lint/correctness/noUnusedVariables: unwired but kept for planned rework (see comment above) and lifted by exact-signature regex in dashboard/hub/tests/dayofrail.selftest.js; never rename or delete.
  function dayOfContext(sel) {
    const dir = sel ? (sel.g.leg === "return" ? "return" : "outbound") : defaultDir(state.trip);
    return crewTodayCard(state.trip, dir) + (sel ? farEndCard(state.trip, sel) : "");
  }

  // The clock nobody can move: when the house opens, when it closes, and how far
  // it is from the airport. These are the three facts the old prose sentence
  // carried, said as rows against the stay that is actually booked instead of as
  // two hardcoded constants and a guess.
  // The airport you actually land at. On a connection that is the LAST outbound
  // leg, not the first — the Columbus trip flies EWR → IAD → CMH, and reading
  // flights[0] told it the stay was 530 minutes from Dulles. The constant hid
  // that; a measured drive printed it. Read the same row the arrival read reads,
  // so the two cards cannot disagree about where you got off the plane.
  function arrivalPort(t) {
    const sel = readerLegs(t).filter((s) => s.leg === "outbound" || s.leg === "roundtrip")[0];
    if (sel && (sel.row.to_airport || "").trim()) return sel.row.to_airport.trim();
    const rows = (t.flights || []).filter((f) => (f.direction || "outbound") !== "return")
      .filter((f) => (f.to_airport || "").trim())
      .sort((a, b) => (absOf(a.arrival_time) || 0) - (absOf(b.arrival_time) || 0));
    return rows.length ? rows[rows.length - 1].to_airport.trim() : "";
  }
  function fixedCard(t) {
    const stay = chosenStay();
    if (!stay) return "";
    const addr = stay.address || "";
    const href = addr ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}` : "";
    const port = arrivalPort(t) || "the airport";
    const row = (k, v) => v ? `<div class="hub-kv-row ctx-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>` : "";
    // a figure space before a one-digit hour, so "3:00p" and "12:00p" end on the
    // same column (mark 2026-10-14, "a place holder space")
    const clock = (v) => v ? stampShort(v).replace(/(^|\s)(\d:)/, "$1\u2007$2") : "";
    return `<div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">fixed times</div>
      ${row("check-in", clock(stay.check_in))}
      ${row("checkout", clock(stay.check_out))}
      ${row(`${port} → ${stay.area || "the stay"}`, `~${driveMin(airportPt(port), ptOf(stay))} min`)}
      ${addr ? ctxLink(addr, href, "") : ""}</div>`;
  }
  function groundContext(t) {
    const sel = readerLegs(t);
    const reads = sel.length ? timelineReads(t, sel) : [];
    // A reader with no ticket on the board is told that, in their own terms — not
    // handed the owner's day with no word that it isn't theirs.
    const none = reads.length ? "" : `<div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">${window.TripCost.say("your day", "Sam's day")}</div>
      <div class="ctx-sub">${viewerFlightMissing(t)
        ? "your flight isn't on this board yet — forward the confirmation email to Sam and he'll add it"
        : "nothing on the board yet — the arrival and departure read lands once a leg has a fare"}</div></div>`;
    return none
      + (reads.length ? `<div class="tlgrid">${reads.map(dayReadHTML).join("")}</div>` : "")
      + carCard(t) + arrivalsCard(t) + fixedCard(t);
  }

  // The group read: what the crew agrees on, where they split, and what would
  // sink the trip. Every field here comes straight off /preferences — the spreads
  // and alignment scoring are computed server-side in preferences.py.
  function crewContext() {
    const p = state.prefs;
    if (!p) return `<div class="hub-detail-card"><div class="ctx-sub">${prefsWait()}</div></div>`;
    const ag = p.aggregate || {};
    const linked = (p.members || []).length;
    const unlinked = p.members_without_contact || [];
    // With nobody on the trip the rollups are all "unrated" — six rows of nothing
    // dressed up as data. Say the actual state instead.
    if (!(state.trip.members || []).length) {
      return `<div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">crew</div>
        <div class="ctx-big">0</div>
        <div class="ctx-sub">nobody on this trip yet — the group read fills in as you add people</div></div>`;
    }

    // One row shape for both ratings grids — the travel form's six interests and
    // the food form's thirteen cuisines are the same must→hate question asked
    // about different things, and they read the same way in the rail.
    // The verdict is a FLOOR, and a floor makes a bad badge: five musts and one
    // want floors to the same "shared want" as one must and five wants, so the
    // interests card printed the identical pill on four of its six rows and
    // ranked Music under Arts while two people were pulling for it. Only
    // `everyone-must` and `vetoed` are absolute enough to stay words. Everything
    // between them badges heads — how hard, how many, how many against — and both
    // cards sort on appetite so the order carries what one badge cannot. A row
    // nobody rated either way keeps the floor's word; there are no heads to count.
    const VERDICT_TONE = { "everyone-must": "good", "shared-want": "good", appetite: "good", "someone-rather-not": "warn", vetoed: "alert" };
    const gridRow = (key, LABELS) => (i) => {
      const per = Object.entries(i.per_member || {});
      const who = per.map(([n, r]) => `${n}: ${label(key, r)}`).join("\n");
      const mustN = per.filter(([, r]) => r === "must").length;
      const forN = per.filter(([, r]) => r === "must" || r === "want").length;
      const noN = per.filter(([, r]) => r === "rather-not" || r === "hate").length;
      const absolute = i.verdict === "everyone-must" || i.verdict === "vetoed";
      const cls = absolute || noN ? i.verdict : (forN > 1 ? "appetite" : "");
      const badge = absolute || !(forN || noN)
        ? (LABELS[i.verdict] || i.verdict)
        : `${mustN ? `${mustN} must · ` : ""}${forN} for${noN ? ` · ${noN} no` : ""}`;
      // appetite is a head count: nobody objected and more than one is pulling for it
      const tone = VERDICT_TONE[cls] ? ` is-${VERDICT_TONE[cls]}` : "";
      return `<div class="hub-kv-row ctx-row" title="${esc(who)}"><span>${esc(i.tag)}</span>
        <span class="verdict hub-pill${tone}">${esc(badge)}</span></div>`;
    };
    // Six tags always render — silence on the travel form counts as neutral, not
    // as an objection — so this one sorts without filtering.
    const interests = (ag.interests || []).slice()
      .sort((a, b) => b.score - a.score)
      .map(gridRow("interests", INTEREST_VERDICT_LABEL)).join("");

    // Thirteen cuisines is a wall, and the two rows that decide a dinner are
    // "what does this crew want" and "what will somebody refuse". So the card is
    // appetite-ordered, not verdict-ordered: every cuisine the group is net
    // positive on, plus anything carrying a hate, which the score sinks to the
    // bottom on its own. The other eight — the all-neutrals and the ones one
    // person soured — are the null result, and they stay on the member rails
    // where the full per-person spread belongs.
    const cuisines = (ag.cuisines || [])
      .filter((c) => c.score > 0 || c.verdict === "vetoed")
      .sort((a, b) => b.score - a.score)
      .map(gridRow("cuisines", CUISINE_VERDICT_LABEL)).join("");

    // A spread is only worth a row if somebody answered; "n/a" rows are filler.
    // `lbl` is per-question because the food form reuses raw values the travel
    // form also uses ("none", "any", "hard-no") and they read differently there.
    // The words, and under them the scale they sit on. The words alone could not
    // say how far apart the crew actually is: "mild → very-hot" spans four of the
    // five stops and "balanced → very-adventurous" spans three, and both printed
    // the identical word "diverging", because alignment tops out at "2 or more
    // apart". The track is the magnitude the badge cannot carry.
    // `key` is the question, and it is now the only thing a row needs: the words,
    // the track and the tooltip all come off it, so a row cannot label itself with
    // one question's vocabulary and draw another's scale. Each caller used to pass
    // a label function AND the key, which is two chances to pass the wrong pair.
    const spreadRow = (caption, v, key) => {
      if (!v?.min_value) return "";
      const lbl = (raw) => label(key, raw);
      // Includes the members _spread could not rank (depends / other) — they are
      // absent from the range on purpose, so the tooltip is where they show up.
      const who = (v.per_member || []).map((x) => `${x.member}: ${lbl(x.value) || "—"}`).join("\n");
      const val = v.min_value === v.max_value
        ? lbl(v.min_value)
        : `${lbl(v.min_value)} → ${lbl(v.max_value)}`;
      const track = CC.strack(key, v.min_value, v.max_value);
      return `<div class="hub-kv-row ctx-row ctx-row-scale" title="${esc(who)}"><span>${esc(caption)}</span>
        <span class="align align-${esc(v.alignment || "unknown")}">${esc(val)}</span>
        ${track}</div>`;
    };
    const pace = ag.pace || {}, food = ag.food || {};
    const rhythm = [
      spreadRow("active hours", pace.active_hours, "active_hours"),
      spreadRow("start time", pace.start_time, "start_time"),
      spreadRow("chill days", pace.chill_days, "chill_days"),
    ].join("");
    // How the crew eats, in the order a meal actually gets decided: what kind of
    // food, how hot, how the table works, what it costs, where, and whether it
    // needs booking. `meals` is the travel form's question, but it is a food
    // fact — it belongs with the rest of them, not stranded in rhythm.
    const foodRows = [
      spreadRow("food style", food.adventure, "adventure"),
      spreadRow("spice", food.spice, "spice"),
      spreadRow("sharing", food.sharing, "sharing"),
      spreadRow("spend pp", food.spend, "spend"),
      spreadRow("goes for", food.venue, "venue"),
      spreadRow("booking", food.reservations, "reservations"),
      spreadRow("drinks", food.alcohol, "alcohol"),
      spreadRow("group meals", food.meals, "meals_coordinated"),
    ].join("");
    // An empty food card has two very different causes and they are not the same
    // news: nobody has filled the form, or they filled it and every answer was
    // unrankable. A partial read says so rather than passing two voices off as
    // the whole crew's.
    const answered = ag.food_responses || 0;
    const crewSize = (state.trip.members || []).length;
    const foodNone = answered ? "answered, but nothing lands on a scale yet" : "nobody has filled the food form yet";
    const foodPartial = answered && answered < crewSize
      ? `<div class="ctx-sub">${answered} of ${crewSize} filled the food form</div>` : "";

    const warn = (rows, kind) => (rows || []).map((d) =>
      `<div class="warnrow warnrow-${kind}"><b>${esc(shortName(d.member))}</b> ${esc(d.text)}</div>`).join("");
    const flags = warn(ag.dealbreakers, "no") + warn(ag.diet_restrictions, "diet") + warn(ag.physical_limits, "limit");

    return `
      <div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">crew</div>
        <div class="ctx-big">${(state.trip.members || []).length}</div>
        <div class="ctx-sub">${linked} with travel profiles${unlinked.length ? ` · ${unlinked.length} unlinked` : ""}</div>
        ${unlinked.length ? `<div class="ctx-sub ctx-sub-warn">no form yet: ${esc(unlinked.map((u) => shortName(u.name)).join(", "))}</div>` : ""}</div>
      <div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">shared interests</div>${interests || `<div class="ctx-sub">no data</div>`}</div>
      <div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">rhythm</div>${rhythm || `<div class="ctx-sub">no data</div>`}</div>
      <div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">cuisines</div>${cuisines
        || `<div class="ctx-sub">${answered ? "nobody is pulling for a cuisine and nobody is refusing one" : foodNone}</div>`}</div>
      <div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">food</div>${foodPartial}${foodRows
        || `<div class="ctx-sub">${foodNone}</div>`}</div>
      <div class="hub-detail-card"><div class="hub-detail-card-head ctx-card-head">flags</div>${flags || `<div class="ctx-sub">nothing flagged</div>`}</div>`;
  }

  // ── helpers: days / scheduling ───────────────────────────────────────────────
  function tripDays() {
    const t = state.trip;
    return t ? T.dayRange(t.start_date, t.end_date) : [];
  }
  // Ordered by parsed time, not raw string — sorting "1:00 PM" against
  // "11:00 AM" as text is what used to put the wrong item here.
  function nextScheduled() {
    const today = todayISO(), d = new Date(), now = d.getHours() * 60 + d.getMinutes();
    const ahead = (a) => a.scheduled_date > today
      || (a.scheduled_date === today && (T.parseClock(a.scheduled_time) ?? 1440) >= now);
    const list = (state.trip.activities || [])
      .filter((a) => a.status === "scheduled" && a.scheduled_date && ahead(a))
      .sort(T.byDateTime);
    return list[0] || null;
  }

  // ── writes: activities ───────────────────────────────────────────────────────
  // Runs after a write that already landed, so a failed read says so and never fails the write.
  // Only the newest read draws: an older one landing late would undo the change after it.
  let reloadSeq = 0;
  function reload() {
    if (U.onHub()) { U.rereadTrip(); return Promise.resolve(); }
    const id = state.trip.id, seq = (reloadSeq += 1), mine = () => seq === reloadSeq && state.trip?.id === id;
    return API.get(`/trips/${id}`).then((trip) => {
      if (!mine()) return;
      state.trip = trip; statusCounts("loaded"); renderAll();
    }, (e) => { if (mine()) U.status("couldn't refresh the page", errMsg(e)); });
  }
  function patchActivity(id, body, msg) {
    if (U.onHub()) return U.saveRow("activities", id, body);
    return U.saveRow("activities", id, body).then(() => reload()).then(() => { if (msg) toast(msg); })
      .catch((e) => { toast(`update failed — ${errMsg(e)}`); });
  }
  function delActivity(a) { return confirmDelete(a.name, () => U.delRow("activities", a.id, a.name)); }

  // ── deletes ──────────────────────────────────────────────────────────────────
  // Every detail pane had a delete button calling this, and it was never defined —
  // so all four of them threw ReferenceError and nothing in the planner could be
  // deleted from the UI at all. The server endpoints were there the whole time.
  function confirmDelete(name, run) {
    return confirmDialog("delete", `Delete "${name}"? This can't be undone.`,
      { danger: true, confirmLabel: "delete" }).then((ok) => {
      if (!ok) return false;
      if (U.onHub()) { run(); return true; }
      return Promise.resolve().then(() => run()).then(() => {
        state.selId = null;               // the detail rail was showing the row that just went
        return reload();
      }).then(() => {
        toast("deleted");
        return true;
      }).catch((e) => { toast(`delete failed — ${errMsg(e)}`); return false; });
    });
  }
  // One affordance for every list surface. `path` is the API tail after the trip
  // (`flights/12`, `expenses/4`), which is exactly what the row ids already encode.
  const delBtn = (path, label) => `<button class="hub-row-delete rdel" data-del="${esc(path)}" data-dellabel="${esc(label)}"
    title="delete ${esc(label)}" aria-label="delete ${esc(label)}">×</button>`;
  function bindDeletes(root) {
    root.querySelectorAll("[data-del]").forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();            // a delete is not a row selection
        const name = b.dataset.dellabel;
        confirmDelete(name, () => { const [kind, id] = b.dataset.del.split("/"); return U.delRow(kind, id, name); });
      };
    });
  }

Object.assign(U, { listWeather, listPacking, rereadPacking, renderContext, ctxLink, groundContext, tripDays, reload,
  patchActivity, delActivity, confirmDelete, delBtn, bindDeletes });
})();
