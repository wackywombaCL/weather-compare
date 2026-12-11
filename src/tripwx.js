// Weather for the Trip tab and the morning trip update. Runs in the page and in the daily job.
//  - the forecast at every stop (Open-Meteo's blend of models, at each stop's real elevation)
//  - the chance of snow at Echo Summit (80 runs of the American and European ensemble models)
//  - the National Weather Service's own forecast for the pass
import { getJSON, isNum } from "./sources.js";
import { TRIP, WAYPOINTS, snowOdds, pacDay } from "./trip.js";

const TZQ = encodeURIComponent(TRIP.tz);
const echo = WAYPOINTS.find(w => w.id === "echo");

// → { at, by: { stopId: [{ t, temp, precip, snow, pop, code, gust, fzl (ft) }] }, sun: { date: [sunriseMs, sunsetMs] } }
export async function fetchRouteWeather(opts = {}) {
  const list = n => WAYPOINTS.map(n).join(",");
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${list(w => w.lat)}&longitude=${list(w => w.lon)}&elevation=${list(w => Math.round(w.elev * 0.3048))}` +
    `&hourly=temperature_2m,precipitation,snowfall,precipitation_probability,weather_code,wind_gusts_10m,freezing_level_height&daily=sunrise,sunset&forecast_days=16` +
    `&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&timeformat=unixtime&timezone=${TZQ}`;
  const j = await getJSON(url, { tries: 2, ...opts });
  const out = { at: Date.now(), by: {}, sun: {} };
  (Array.isArray(j) ? j : [j]).forEach((r, i) => {
    const w = WAYPOINTS[i], h = r.hourly || {}, u = r.hourly_units || {};
    const snowK = /cm/i.test(u.snowfall || "") ? 1 / 2.54 : 1, fzK = /ft/i.test(u.freezing_level_height || "") ? 1 : 3.28084;
    out.by[w.id] = (h.time || []).map((t, k) => ({ t: t * 1000, temp: h.temperature_2m?.[k], precip: h.precipitation?.[k], snow: isNum(h.snowfall?.[k]) ? h.snowfall[k] * snowK : null,
      pop: h.precipitation_probability?.[k], code: h.weather_code?.[k], gust: h.wind_gusts_10m?.[k], fzl: isNum(h.freezing_level_height?.[k]) ? h.freezing_level_height[k] * fzK : null }));
    if (w.id === "slt") (r.daily?.time || []).forEach((t, k) => { out.sun[pacDay(t * 1000 + 12 * 3600e3)] = [r.daily.sunrise?.[k] * 1000, r.daily.sunset?.[k] * 1000]; });
  });
  return out;
}

// Chance of snow at Echo Summit by day → { at, days: snowOdds() }
export async function fetchSnowOdds(opts = {}) {
  const j = await getJSON(`https://ensemble-api.open-meteo.com/v1/ensemble?latitude=${echo.lat}&longitude=${echo.lon}&elevation=${Math.round(echo.elev * 0.3048)}` +
    `&hourly=snowfall&models=gfs_seamless,ecmwf_ifs025&forecast_days=16&precipitation_unit=inch&timeformat=unixtime&timezone=${TZQ}`, { tries: 2, ...opts });
  return { at: Date.now(), days: snowOdds(j) };
}

// The National Weather Service forecast for the pass: snow by day (inches) from their forecast
// grid, and their written forecast. → { at, elev (ft), snow: { date: in }, periods: [{ name, start, day, text, temp }] }
export async function fetchNwsPass(opts = {}) {
  const pt = (await getJSON(`https://api.weather.gov/points/${echo.lat},${echo.lon}`, { tries: 2, ...opts })).properties;
  const [grid, fc] = await Promise.all([getJSON(pt.forecastGridData, { tries: 3, ...opts }), getJSON(pt.forecast, { tries: 2, ...opts }).catch(() => null)]);
  const g = grid.properties || {}, hoursBy = {}, snow = {};
  for (const v of g.snowfallAmount?.values || []) {
    const [start, dur] = v.validTime.split("/"), t0 = Date.parse(start);
    const n = (+(/(\d+)D/.exec(dur)?.[1] || 0)) * 24 + (+(/T(\d+)H/.exec(dur)?.[1] || 0)) || 1;
    if (!isNum(v.value) || !isNum(t0)) continue;
    for (let i = 0; i < n; i++) { const d = pacDay(t0 + i * 3600e3); snow[d] = (snow[d] || 0) + v.value / 25.4 / n; hoursBy[d] = (hoursBy[d] || 0) + 1; }
  }
  for (const d of Object.keys(snow)) { if (hoursBy[d] < 18) delete snow[d]; else snow[d] = Math.round(snow[d] * 10) / 10; }
  const periods = (fc?.properties?.periods || []).map(p => ({ name: p.name, start: Date.parse(p.startTime), day: pacDay(Date.parse(p.startTime)), daytime: !!p.isDaytime, text: p.detailedForecast, temp: p.temperature }));
  return { at: Date.now(), elev: isNum(g.elevation?.value) ? Math.round(g.elevation.value * 3.28084) : null, snow, periods };
}
