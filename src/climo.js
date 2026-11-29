// Climate math for the Climate tab and the "vs normal" line on the Forecast tab. Pure functions
// over one town's block of data/climate.json: { days: {date: [hi, lo, rain]}, normals: {"MM-DD":
// [hi, lo, rain]}, records: {"MM-DD": [hiMax, yr, loMin, yr, rainMax, yr]}, air: {date: [aqi, pm2.5]} }.
import { isNum } from "./sources.js";

const sum = a => a.reduce((x, y) => x + y, 0);
const avg = a => a.length ? sum(a) / a.length : null;
const pad = n => String(n).padStart(2, "0");
const daysIn = ym => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
const addDay = (date, n) => new Date(Date.parse(date + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
export const seasonStart = date => `${+date.slice(5, 7) >= 10 ? +date.slice(0, 4) : +date.slice(0, 4) - 1}-10-01`;

export const normalFor = (c, date) => c?.normals?.[date.slice(5)] || null;
export function recordFor(c, date) {
  const r = c?.records?.[date.slice(5)];
  return r ? { hi: r[0], hiYear: r[1], lo: r[2], loYear: r[3], rain: r[4], rainYear: r[5] } : null;
}
export const lastDay = c => Object.keys(c?.days || {}).sort().at(-1) || null;
// Months that have any measured days, oldest first ("YYYY-MM").
export const monthsWith = c => [...new Set(Object.keys(c?.days || {}).map(d => d.slice(0, 7)))].sort();

// One calendar month against normal. Averages and departures use only the days that were
// measured, compared with the normals for those same days.
export function monthStats(c, ym) {
  const n = daysIn(ym), rows = [];
  for (let d = 1; d <= n; d++) {
    const date = `${ym}-${pad(d)}`, o = c?.days?.[date], nm = normalFor(c, date) || [];
    rows.push({ date, hi: o?.[0] ?? null, lo: o?.[1] ?? null, rain: o?.[2] ?? null, nHi: nm[0] ?? null, nLo: nm[1] ?? null, nRain: nm[2] ?? null });
  }
  const got = rows.filter(r => isNum(r.hi) || isNum(r.lo) || isNum(r.rain));
  if (!got.length) return null;
  const last = got.at(-1).date, upto = rows.filter(r => r.date <= last);
  const pair = (k, nk) => { const v = rows.filter(r => isNum(r[k]) && isNum(r[nk])); return v.length ? { obs: avg(v.map(r => r[k])), normal: avg(v.map(r => r[nk])), n: v.length } : null; };
  const hi = pair("hi", "nHi"), lo = pair("lo", "nLo");
  const rainRows = rows.filter(r => isNum(r.rain));
  const rain = rainRows.length ? sum(rainRows.map(r => r.rain)) : null;
  const rainNormal = sum(upto.map(r => r.nRain ?? 0));
  const pick = (k, cmp) => rows.filter(r => isNum(r[k])).reduce((a, r) => !a || cmp(r[k], a[k]) ? r : a, null);
  const wet = pick("rain", (a, b) => a > b);
  return {
    ym, rows, last, complete: last === rows.at(-1).date, days: got.length, missing: upto.length - upto.filter(r => isNum(r.hi) && isNum(r.lo)).length,
    avgHi: hi?.obs ?? null, avgLo: lo?.obs ?? null, depHi: hi ? hi.obs - hi.normal : null, depLo: lo ? lo.obs - lo.normal : null,
    depMean: hi && lo ? (hi.obs + lo.obs) / 2 - (hi.normal + lo.normal) / 2 : null,
    normalHi: hi?.normal ?? null, normalLo: lo?.normal ?? null,
    rain, rainNormal, rainPct: isNum(rain) && rainNormal >= 0.05 ? 100 * rain / rainNormal : null, rainNormalMonth: sum(rows.map(r => r.nRain ?? 0)),
    rainDays: rainRows.filter(r => r.rain >= 0.01).length,
    warmest: pick("hi", (a, b) => a > b), coldest: pick("lo", (a, b) => a < b), wettest: wet && wet.rain >= 0.01 ? wet : null,
  };
}

// The rain season (October 1 → September 30) that `today` falls in: running total against normal,
// day by day, plus the season before it for comparison.
export function seasonStats(c, today) {
  const one = start => {
    const end = addDay(`${+start.slice(0, 4) + 1}-10-01`, -1), series = [];
    let cum = 0, ncum = 0, any = false, last = null, missing = 0;
    const through = lastDay(c);
    for (let date = start; date <= end; date = addDay(date, 1)) {
      ncum += normalFor(c, date)?.[2] ?? 0;
      const o = c?.days?.[date];
      if (through && date <= through) { if (isNum(o?.[2])) { cum += o[2]; any = true; } else missing++; last = date; }
      series.push({ date, cum: through && date <= through ? cum : null, ncum });
    }
    return { start, end, series, any, last, missing, total: any ? cum : null, normalSeason: ncum };
  };
  const cur = one(seasonStart(today));
  if (!cur.any) return null;
  const at = cur.series.find(p => p.date === cur.last);
  const prev = one(`${+cur.start.slice(0, 4) - 1}-10-01`);
  const prevAt = prev.any ? prev.series.find(p => p.date.slice(5) === cur.last.slice(5)) : null;
  return {
    ...cur, normalToDate: at.ncum, pct: at.ncum >= 0.1 ? 100 * cur.total / at.ncum : null,
    prev: prev.any && isNum(prevAt?.cum) ? { atDate: prevAt.cum, total: prev.total, missing: prev.missing, label: `${prev.start.slice(0, 4)}–${prev.end.slice(2, 4)}` } : null,
    label: `${cur.start.slice(0, 4)}–${cur.end.slice(2, 4)}`,
  };
}

// US Air Quality Index bands.
export const AQI_BANDS = [
  { max: 50, key: "good", label: "Good", color: "#2fa84f" },
  { max: 100, key: "moderate", label: "Moderate", color: "#e0b000" },
  { max: 150, key: "usg", label: "Unhealthy for sensitive groups", short: "Sensitive groups", color: "#f08a24" },
  { max: 200, key: "unhealthy", label: "Unhealthy", color: "#e0453a" },
  { max: 300, key: "very", label: "Very unhealthy", color: "#8f3f97" },
  { max: Infinity, key: "hazard", label: "Hazardous", color: "#7e0023" },
];
export const aqiBand = v => isNum(v) ? AQI_BANDS.find(b => v <= b.max) : null;
// A month of the daily air log: days in each band and the worst day.
export function airMonth(c, ym) {
  const rows = Object.entries(c?.air || {}).filter(([d, v]) => d.startsWith(ym) && isNum(v?.[0])).map(([date, v]) => ({ date, aqi: v[0], pm: v[1] }));
  if (!rows.length) return null;
  const counts = {};
  for (const r of rows) counts[aqiBand(r.aqi).key] = (counts[aqiBand(r.aqi).key] || 0) + 1;
  return { n: rows.length, counts, worst: rows.reduce((a, r) => r.aqi > a.aqi ? r : a), avg: avg(rows.map(r => r.aqi)) };
}
