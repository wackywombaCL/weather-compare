// Weather for the Trip tab and the morning trip update. Runs in the page and in the daily job.
//  - the forecast at every stop along the drive (Open-Meteo's blend of models, at each stop's
//    real elevation): temperature, rain and snow, wind and gusts, visibility (fog)
//  - the National Weather Service's written forecast for the destination
import { getJSON, isNum } from "./sources.js";
import { TRIP, WAYPOINTS, DEST, pacDay } from "./trip.js";

const TZQ = encodeURIComponent(TRIP.tz);

// → { at, by: { stopId: [{ t, temp, precip, snow, pop, code, wind, gust, vis (miles) }] }, sun: { date: [sunriseMs, sunsetMs] } }
export async function fetchRouteWeather(opts = {}) {
  const list = n => WAYPOINTS.map(n).join(",");
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${list(w => w.lat)}&longitude=${list(w => w.lon)}&elevation=${list(w => Math.round(w.elev * 0.3048))}` +
    `&hourly=temperature_2m,precipitation,snowfall,precipitation_probability,weather_code,wind_speed_10m,wind_gusts_10m,visibility&daily=sunrise,sunset&forecast_days=16` +
    `&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&timeformat=unixtime&timezone=${TZQ}`;
  const j = await getJSON(url, { tries: 2, ...opts });
  const out = { at: Date.now(), by: {}, sun: {} };
  (Array.isArray(j) ? j : [j]).forEach((r, i) => {
    const w = WAYPOINTS[i], h = r.hourly || {}, u = r.hourly_units || {};
    const snowK = /cm/i.test(u.snowfall || "") ? 1 / 2.54 : 1;
    const visK = /ft/i.test(u.visibility || "") ? 1 / 5280 : 1 / 1609.34;   // → miles
    out.by[w.id] = (h.time || []).map((t, k) => ({ t: t * 1000, temp: h.temperature_2m?.[k], precip: h.precipitation?.[k], snow: isNum(h.snowfall?.[k]) ? h.snowfall[k] * snowK : null,
      pop: h.precipitation_probability?.[k], code: h.weather_code?.[k], wind: h.wind_speed_10m?.[k], gust: h.wind_gusts_10m?.[k], vis: isNum(h.visibility?.[k]) ? h.visibility[k] * visK : null }));
    if (w.id === DEST.id) (r.daily?.time || []).forEach((t, k) => { out.sun[pacDay(t * 1000 + 12 * 3600e3)] = [r.daily.sunrise?.[k] * 1000, r.daily.sunset?.[k] * 1000]; });
  });
  return out;
}

// The National Weather Service's written forecast for the destination (Las Vegas office).
// → { at, periods: [{ name, start, day, daytime, text, temp }] }
export async function fetchNwsDest(opts = {}) {
  const pt = (await getJSON(`https://api.weather.gov/points/${DEST.lat},${DEST.lon}`, { tries: 2, ...opts })).properties;
  const fc = await getJSON(pt.forecast, { tries: 3, ...opts });
  return { at: Date.now(), periods: (fc?.properties?.periods || []).map(p => ({ name: p.name, start: Date.parse(p.startTime), day: pacDay(Date.parse(p.startTime)), daytime: !!p.isDaytime, text: p.detailedForecast, short: p.shortForecast, temp: p.temperature })) };
}
