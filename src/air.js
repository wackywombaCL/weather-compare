// Air quality right now and for the next two days, from Open-Meteo's air-quality service (the
// European CAMS global model; no key needed). Modelled, not measured: good for the general level
// and trend, less so for a single smoky neighbourhood.
import { getJSON, isNum, dayKey } from "./sources.js";

const PARTS = { pm2_5: "fine particles (PM2.5)", pm10: "dust (PM10)", ozone: "ozone", nitrogen_dioxide: "nitrogen dioxide", sulphur_dioxide: "sulphur dioxide", carbon_monoxide: "carbon monoxide" };
// → { aqi, main, pm25, at, hours: [{t, aqi}], days: [{key, max}] } (US AQI), or throws.
export async function fetchAir(loc, signal) {
  const q = new URLSearchParams({
    latitude: (+loc.lat).toFixed(3), longitude: (+loc.lon).toFixed(3),
    current: "us_aqi,pm2_5," + Object.keys(PARTS).map(k => "us_aqi_" + k).join(","),
    hourly: "us_aqi", forecast_days: "3", timezone: loc.tz || "auto", timeformat: "unixtime",
  });
  const j = await getJSON("https://air-quality-api.open-meteo.com/v1/air-quality?" + q, { signal, tries: 2 });
  const c = j.current || {};
  if (!isNum(c.us_aqi)) throw new Error("no air-quality data here");
  const main = Object.keys(PARTS).map(k => [k, c["us_aqi_" + k]]).filter(([, v]) => isNum(v)).sort((a, b) => b[1] - a[1])[0];
  const tz = loc.tz || j.timezone, hours = (j.hourly?.time || []).map((t, i) => ({ t: t * 1000, aqi: j.hourly.us_aqi[i] })).filter(h => isNum(h.aqi));
  const by = {};
  for (const h of hours) (by[dayKey(h.t, tz)] ||= []).push(h.aqi);
  return { aqi: c.us_aqi, main: main ? PARTS[main[0]] : null, pm25: c.pm2_5 ?? null, at: (c.time || Date.now() / 1000) * 1000, hours,
    days: Object.entries(by).map(([key, v]) => ({ key, max: Math.max(...v), n: v.length })) };
}
