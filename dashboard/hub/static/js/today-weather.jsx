/* Home today-briefing · 1 of 4: NYC weather: the WMO code table, the forecast URL, and the useNycWeather hook.

   Split from today.jsx 2026-07-29 (1065 lines), which was itself split out of
   chrome.jsx the same day. index.html loads the four in this order and each is
   its own Babel script with its own scope, so every name another file needs is
   handed over explicitly through the Object.assign at the bottom, the same
   pattern chrome.jsx uses. React hooks are re-destructured per file for the
   same reason.
*/

/* Home today-briefing subsystem: NYC weather, the day-view calendar column, and
   the today zone (header + the three column caps). Split out of chrome.jsx on
   2026-07-29. It was ~940 of that file's 1575 lines, and only App.jsx (home)
   consumes any of it, while purchases.html and work.html load chrome.jsx and
   used none of it.

   Loads AFTER chrome.jsx: nothing here is referenced by chrome, but this file
   has no dependency on chrome either (WMO_LABEL/WX_URL/useNycWeather came along
   because they are home-only too). Everything is a browser global via the
   Object.assign at the bottom, same pattern as chrome.jsx.
*/

const { useState, useEffect } = React;

/* ---------------- WeatherStat ----------------
   live NYC weather for the status strip. Open-Meteo current endpoint (free, no
   API key, CORS-enabled), refreshed every 15 min. Text-only temp + a short
   lowercase condition to match the strip's monochrome hub restraint (no
   color emoji). Falls back to a dash on first paint / fetch failure so the
   strip never breaks. WMO weather-code -> label map below. */
const WMO_LABEL = {
  0: "clear",
  1: "mostly clear", 2: "partly cloudy", 3: "overcast",
  45: "fog", 48: "rime fog",
  51: "light drizzle", 53: "drizzle", 55: "heavy drizzle",
  56: "freezing drizzle", 57: "freezing drizzle",
  61: "light rain", 63: "rain", 65: "heavy rain",
  66: "freezing rain", 67: "freezing rain",
  71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains",
  80: "light showers", 81: "showers", 82: "heavy showers",
  85: "snow showers", 86: "snow showers",
  95: "thunderstorm", 96: "thunderstorm", 99: "hail thunderstorm",
};
const WX_URL =
  "https://api.open-meteo.com/v1/forecast?latitude=40.7128&longitude=-74.006" +
  "&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m" +
  "&hourly=temperature_2m,precipitation_probability,weather_code,precipitation,snowfall,relative_humidity_2m" +
  "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max," +
  "apparent_temperature_max,wind_speed_10m_max,uv_index_max,sunrise,sunset,precipitation_sum,snowfall_sum" +
  "&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch" +
  "&timezone=America%2FNew_York&forecast_days=8";

/* shared NYC weather. Fetched once and passed down to the footer strip and the
   day-navigable briefing so we hit Open-Meteo a single time per load (refreshes
   every 15 min). Returns null until the first response lands, then an object:
     { today: <entry>, byDate: { "YYYY-MM-DD": <entry> } }
   where each entry is { temp, code, hi, lo, precip, feels, wind, uv, sunrise,
   sunset, hours: [{ iso, hour, temp, code, precip }] }. byDate covers today
   through +7 (the forecast horizon); past days have no entry, so the briefing
   simply omits weather there. The today entry overlays live current conditions
   (temp, code, feels, wind) onto today's daily hi/lo/precip. Only the base five
   fields survive into a past day (briefing_snapshot persists those); the extras
   are live-only and their rows self-hide when absent. */
// Air quality (Open-Meteo, CORS-open, Brooklyn pin) and pollen (Google Pollen API's
// Universal Pollen Index 0-5, via the Hub so the key stays server-side). Both change slowly, so
// once per load is enough; each fails independently to null and its reading
// self-hides.
const AQ_URL = "https://air-quality-api.open-meteo.com/v1/air-quality?latitude=40.69&longitude=-73.99&current=us_aqi,pm2_5";
function useNycWeather() {
  const [wx, setWx] = useState(null);
  const [extras, setExtras] = useState({});
  useEffect(() => {
    let cancelled = false;
    fetch(AQ_URL).then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!cancelled && d && d.current) setExtras((e) => ({ ...e, aqi: d.current.us_aqi, pm25: d.current.pm2_5 }));
    }).catch(() => {});
    fetch("/api/wx-extras").then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!cancelled && d && d.pollen && d.pollen.index != null) setExtras((e) => ({ ...e, pollen: d.pollen }));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      fetch(WX_URL)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (cancelled || !d || !d.daily) return;
          const dl = d.daily;
          const times = dl.time || [];
          const r = (v) => (v != null ? Math.round(v) : null);
          const byDate = {};
          for (let i = 0; i < times.length; i++) {
            const hi = r(dl.temperature_2m_max?.[i]);
            const lo = r(dl.temperature_2m_min?.[i]);
            byDate[times[i]] = {
              // headline temp on a forecast day is the day's high; today's is
              // overwritten with the live current temp just below.
              temp: hi,
              code: dl.weather_code?.[i],
              hi,
              lo,
              precip: dl.precipitation_probability_max?.[i] ?? null,
              // a forecast day's "feels like" is its apparent high (paired with
              // temp = the actual high); today's is replaced by the live value.
              feels: r(dl.apparent_temperature_max?.[i]),
              wind: r(dl.wind_speed_10m_max?.[i]),
              uv: r(dl.uv_index_max?.[i]),
              sunrise: dl.sunrise?.[i] ?? null,
              sunset: dl.sunset?.[i] ?? null,
              rainTotal: dl.precipitation_sum?.[i] ?? null,   // inches, liquid
              snowTotal: dl.snowfall_sum?.[i] ?? null,        // inches
            };
          }
          // Hourly series kept FLAT and ascending, not bucketed per day —
          // consumers slice out the day they want (see dayRail).
          // Timestamps are already local ("YYYY-MM-DDTHH:MM") because the request
          // pins the timezone, so string compares order correctly and the date
          // half is the local day key — no conversion anywhere.
          const hl = d.hourly || {};
          const hours = (hl.time || []).map((iso, i) => ({
            iso,
            hour: parseInt(iso.slice(11, 13), 10),
            temp: r(hl.temperature_2m?.[i]),
            code: hl.weather_code?.[i],
            precip: hl.precipitation_probability?.[i] ?? null,
            inches: hl.precipitation?.[i] ?? 0,
            snow: hl.snowfall?.[i] ?? 0,
            hum: hl.relative_humidity_2m?.[i] ?? null,
          }));
          const todayIso = times[0];
          if (todayIso && d.current) {
            byDate[todayIso] = {
              ...byDate[todayIso],
              temp: Math.round(d.current.temperature_2m),
              code: d.current.weather_code,
              feels: r(d.current.apparent_temperature),
              wind: r(d.current.wind_speed_10m),
              hum: d.current.relative_humidity_2m ?? null,
            };
          }
          setWx({ today: todayIso ? byDate[todayIso] : null, byDate, hours });
        })
        .catch(() => {});
    };
    load();
    const id = setInterval(load, 15 * 60 * 1000);
    return () => { cancelled = true; clearInterval(id); };
  }, []);
  return React.useMemo(() => (wx ? { ...wx, ...extras } : null), [wx, extras]);
}

Object.assign(window, { WMO_LABEL, useNycWeather });
