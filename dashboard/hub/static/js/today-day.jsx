/* Home today-briefing · 2 of 4: day helpers for the hero grid (events of a day, event minutes, time and hour labels, the hour range, maps links).

   Split from today.jsx 2026-07-29 (1065 lines), which was itself split out of
   chrome.jsx the same day. index.html loads the four in this order and each is
   its own Babel script with its own scope, so every name another file needs is
   handed over explicitly through the Object.assign at the bottom, the same
   pattern chrome.jsx uses. React hooks are re-destructured per file for the
   same reason.
*/

function eventsForDay(schedule, iso) {
  return (schedule || []).find((d) => d.isoDate === iso)?.events || [];
}

// minutes-past-midnight from an ISO datetime ("...T19:00..."), else null
function dayDtMin(dt) {
  const m = String(dt || "").match(/T(\d{2}):(\d{2})/);
  return m ? (+m[1]) * 60 + (+m[2]) : null;
}
// minutes-past-midnight from a display label, else null. Both meridiem spellings
// parse — the hub now prints "7:00p", but a cached payload from before the switch
// still says "7:00pm" and a label that stops parsing plots the event at 7am.
function dayLabelMin(t) {
  const m = String(t || "").match(/(\d{1,2}):(\d{2})\s*([ap])?m?/i);
  if (!m) return null;
  let h = +m[1]; const mn = +m[2]; const ap = (m[3] || "").toLowerCase();
  if (ap === "p" && h < 12) h += 12;
  if (ap === "a" && h === 12) h = 0;
  return h * 60 + mn;
}
// {start,end} in minutes for a timed event. ISO datetimes are preferred
// (timezone-safe via the literal HH:MM); display labels are the fallback. A
// next-day end (ends after midnight) clamps to 1440 so the block runs to the
// bottom of the view instead of wrapping to 0. A `rolled` event belongs to the
// prior night but its clock time is after midnight (e.g. Paschal's 12a–3a
// bucketed onto last night), so both ends shift +1440 to plot after the
// evening events (24:00–27:00) instead of at the top of the day.
function dayEvMin(e) {
  let start = dayDtMin(e.startDt); if (start == null) start = dayLabelMin(e.time);
  let end = dayDtMin(e.endDt); if (end == null) end = dayLabelMin(e.timeEnd);
  if (start == null) return null;
  const sd = String(e.startDt || "").slice(0, 10);
  const ed = String(e.endDt || "").slice(0, 10);
  if (end == null) end = Math.min(start + 60, 1440);
  else if (ed && sd && ed > sd) end = end + 1440;  // ends next day → shift into after-midnight range
  else if (end <= start) end = Math.min(start + 60, 1440);  // bad/zero-length → 1h
  if (e.rolled) { start += 1440; end += 1440; }    // rolled past-midnight → after the evening
  return { start, end };
}
// compact time, e.g. "7p", "8:30p", "12a". Wraps past-midnight buffer minutes
// (1440 → "12a", 1500 → "1a") so the bottom buffer hour labels read correctly.
function dayFmtMin(m) {
  const w = ((m % 1440) + 1440) % 1440;
  const h = Math.floor(w / 60), mn = w % 60;
  const ap = h < 12 ? "a" : "p";
  const hh = h % 12 || 12;
  return mn ? `${hh}:${String(mn).padStart(2, "0")}${ap}` : `${hh}${ap}`;
}
// hour-gutter label, e.g. "7p", "12a", "1a" (buffer hour past midnight). Same
// a/p shape as every event time in the column beside it — the gutter used to say
// "7 PM" over a block labelled "7:30p", which is two spellings of one clock.
function dayFmtHour(m) {
  const w = ((m % 1440) + 1440) % 1440;
  const h = Math.floor(w / 60);
  const hh = h % 12 || 12;
  return `${hh}${h < 12 ? "a" : "p"}`;
}

// Google Maps directions to a place from the user's current location (origin
// omitted → "Your location"). Drives the clickable location on each event.
function dayMapsUrl(loc) {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(loc)}`;
}


Object.assign(window, { eventsForDay, dayEvMin, dayFmtMin, dayFmtHour, dayMapsUrl });
