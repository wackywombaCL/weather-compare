// Daily forecast logger + scorer. Runs in GitHub Actions (see .github/workflows/daily.yml).
//
// 1. SET (6am Pacific): save every source's hourly forecast for six 24-hour windows
//    (6am→6am): today (lead 0) through five days ahead (lead 5), for each location.
//    Two extra "sources" are saved too: the plain average of all sources and the smart
//    (accuracy-weighted) average, so we can see whether they beat the individual sources.
// 2. SCORE: once a window has ended, pull the NWS station observations and score each source:
//    high/low miss, hourly miss, rain hit/miss/false alarm, rain start timing, Brier score.
// 3. STATUS + ALERTS: write data/status.json (shown in the app) and, if NTFY_TOPIC is set,
//    send phone notifications for problems, for rainy days and a weekly scorecard (Sundays).
// 4. TRIM (about monthly): move old scored days to data/history/ and delete old saved forecasts
//    (scripts/trim.mjs), so the app's files stay small.
// 5. CLIMATE: refresh data/climate.json (scripts/climate.mjs) for the Climate tab.
//
// Usage: node scripts/daily.mjs            (normal; only sets the forecast between 6 and 10am Pacific)
//        FORCE=true node scripts/daily.mjs (set today's forecast now, whatever the time)

import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { SOURCES, PRESETS, HOME_LOCS, TRACKED_LOCS, isRainyHour, setRequestInit, setKeyProvider, getJSON, dayKey, localHour, localHourStart, isNum, mean, mode, cToF } from "../src/sources.js";
import { recentScores, smartWeights, PSEUDO_NAMES, elementSkill, elementWeights, BEST_MIN_DAYS, bestRecord, rating, BEST_METHOD } from "../src/skill.js";
import { trimHistory } from "./trim.mjs";
import { refreshClimate } from "./climate.mjs";
import { computeBias, biasFor, nudge, BIAS_DAYS } from "../src/best.js";
import { LOCAL_STATIONS, RAIN_EXTRA, robustMean, fetchObsNow } from "../src/stations.js";

export const TZ = "America/Los_Angeles";
export const SET_HOUR = 6;
export const LEADS = [0, 1, 2, 3, 4, 5];
const LEAD_WORD = ["today", "tomorrow", "day after", "3 days out", "4 days out", "5 days out"];
const LOCATIONS = TRACKED_LOCS.map(id => PRESETS[id]);
// Observation stations to try first; the nearest NWS stations for the point are tried after these.
// Vallejo has no NWS station of its own; Napa County Airport (KAPC) is ~7.5 mi away, much closer
// (and more similar) than Travis AFB (KSUU, ~20 mi inland), which NWS lists first for Vallejo.
const STATION_PREF = { napa: ["KAPC"], vallejo: ["KAPC"], tahoe: ["KTVL"] };
// Vallejo temperatures, wind and humidity come from an average of nearby bay-side stations
// (src/stations.js), since Napa airport runs much colder on clear nights. Rain still comes from
// KAPC: those stations don't report precipitation through the feed.
const ROBUST = { temp: 4, wind: 8, hum: 15 };   // drop a station's value this far from the others' median
const SITE = "https://wackywombacl.github.io/weather-compare/";

const r1 = v => isNum(v) ? Math.round(v * 10) / 10 : null;
const addDays = (k, n) => dayKey(localHourStart(k, 12, TZ) + n * 24 * 3600e3, TZ);
const fmtTime = t => new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(t).replace(":00", "").replace(" ", "").toLowerCase();

async function readJSON(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return fallback; }
}
async function writeJSON(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data) + "\n");
}

export function windowFor(dateKey) {
  return { start: localHourStart(dateKey, SET_HOUR, TZ), end: localHourStart(addDays(dateKey, 1), SET_HOUR, TZ) };
}

// Compact hourly storage: arrays indexed by hour from `start`.
function pack(hours, start, end) {
  const n = Math.round((end - start) / 3600e3);
  const temp = Array(n).fill(null), pop = Array(n).fill(null), cat = Array(n).fill(null), qpf = Array(n).fill(null), wind = Array(n).fill(null), hum = Array(n).fill(null), gust = Array(n).fill(null);
  for (const h of hours) {
    const i = Math.round((h.t - start) / 3600e3);
    if (i < 0 || i >= n) continue;
    temp[i] = r1(h.temp); pop[i] = isNum(h.pop) ? Math.round(h.pop) : null; cat[i] = h.cat || null;
    qpf[i] = isNum(h.qpf) ? Math.round(h.qpf * 1000) / 1000 : null;
    wind[i] = isNum(h.wind) ? Math.round(h.wind) : null;
    hum[i] = isNum(h.humidity) ? Math.round(h.humidity) : null;
    gust[i] = isNum(h.gust) ? Math.round(h.gust) : null;
  }
  return { start, temp, pop, cat, ...(qpf.some(isNum) ? { qpf } : {}), ...(wind.some(isNum) ? { wind } : {}), ...(hum.some(isNum) ? { hum } : {}), ...(gust.some(isNum) ? { gust } : {}) };
}
export function unpack(p) {
  if (!p) return [];
  if (Array.isArray(p.hours)) return p.hours; // old format
  const out = [];
  p.temp.forEach((t, i) => { if (isNum(t)) out.push({ t: p.start + i * 3600e3, temp: t, pop: p.pop[i], cat: p.cat[i], qpf: p.qpf?.[i] ?? null, wind: p.wind?.[i] ?? null, humidity: p.hum?.[i] ?? null, gust: p.gust?.[i] ?? null }); });
  return out;
}
function summarize(hours) {
  const temps = hours.map(h => h.temp).filter(isNum);
  const pops = hours.map(h => h.pop).filter(isNum);
  const rainHour = hours.find(isRainyHour);
  const q = hours.map(h => h.qpf).filter(isNum);
  const g = hours.map(h => h.gust).filter(isNum);
  return { ...(g.length >= 6 ? { gustMax: Math.round(Math.max(...g)) } : {}), qpfTotal: q.length ? Math.round(q.reduce((a, b) => a + b, 0) * 100) / 100 : null, hi: temps.length ? r1(Math.max(...temps)) : null, lo: temps.length ? r1(Math.min(...temps)) : null,
           maxPop: pops.length ? Math.max(...pops) : null, rainStart: rainHour ? rainHour.t : null, nh: hours.length };
}

// Plain or weighted average of several sources' hourly forecasts for one window.
function blend(entries, weights) {
  const byT = new Map();
  for (const [id, hours] of entries) {
    const w = weights ? weights[id] ?? 0 : 1;
    if (!w) continue;
    for (const h of hours) (byT.get(h.t) || byT.set(h.t, []).get(h.t)).push({ ...h, w });
  }
  const out = [];
  for (const [t, hs] of [...byT.entries()].sort((a, b) => a[0] - b[0])) {
    const tw = hs.reduce((s, h) => s + (isNum(h.temp) ? h.w : 0), 0);
    if (!tw || hs.length < 2) continue;
    const temp = hs.reduce((s, h) => s + (isNum(h.temp) ? h.temp * h.w : 0), 0) / tw;
    const pw = hs.filter(h => isNum(h.pop));
    const pop = pw.length ? pw.reduce((s, h) => s + h.pop * h.w, 0) / pw.reduce((s, h) => s + h.w, 0) : null;
    const wetShare = hs.reduce((s, h) => s + (isRainyHour(h) ? h.w : 0), 0) / hs.reduce((s, h) => s + h.w, 0);
    const qw = hs.filter(h => isNum(h.qpf));
    const qpf = qw.length ? qw.reduce((s, h) => s + h.qpf * h.w, 0) / qw.reduce((s, h) => s + h.w, 0) : null;
    const ww = hs.filter(h => isNum(h.wind));
    const wind = ww.length ? ww.reduce((s, h) => s + h.wind * h.w, 0) / ww.reduce((s, h) => s + h.w, 0) : null;
    const hw = hs.filter(h => isNum(h.humidity));
    const humidity = hw.length ? hw.reduce((s, h) => s + h.humidity * h.w, 0) / hw.reduce((s, h) => s + h.w, 0) : null;
    const gw = hs.filter(h => isNum(h.gust));
    const gust = gw.length ? gw.reduce((s, h) => s + h.gust * h.w, 0) / gw.reduce((s, h) => s + h.w, 0) : null;
    out.push({ t, temp, pop, qpf, wind, humidity, gust, cat: wetShare >= 0.5 ? "rain" : mode(hs.map(h => h.cat)) });
  }
  return out;
}

// ---------- 1. SET ----------
// One source's saved forecast: a summary and the packed hours for each window it covers.
// `from0` (repairs only) is when a late-fetched forecast starts covering today's window.
function sourceEntry(s, d, leads, from0 = null) {
  const entry = { ok: true, leads: {} };
  for (const L of LEADS) {
    const { coverStart, windowEnd: end, date } = leads[L];
    if (s.maxLead != null && L > s.maxLead) continue;   // short-range model: same day only
    if (L === 0 && from0 != null && from0 - coverStart > REPAIR_MAX_LATE) continue;   // too late to count for today
    const from = L === 0 && from0 != null ? Math.max(coverStart, from0) : coverStart;
    const hours = d.hourly.filter(h => h.t >= from && h.t < end);
    if (hours.length < (s.maxLead != null || L >= 3 ? 20 : 6)) continue;   // doesn't forecast that far out hour by hour
    entry.leads[L] = { ...summarize(hours), dayPop: d.daily[date]?.pop ?? null, ...pack(hours, coverStart, end) };
  }
  return entry;
}
// Later runs the same morning retry any source that failed when the forecast was set (services
// have bad minutes). Tomorrow's and the day after's windows are saved in full; today's only if
// the retry comes within two hours of the original, so a late forecast can't look better than it was.
const REPAIR_MAX_LATE = 2 * 3600e3;
export async function repairForecast(snap, now, log) {
  if (snap.v !== 2) return [];
  const fixed = [];
  for (const loc of LOCATIONS) {
    const Lc = snap.locations?.[loc.id];
    if (!Lc) continue;
    await Promise.all(SOURCES.map(async s => {
      if (Lc.sources[s.id]?.ok !== false || (s.key && !process.env[s.key.env])) return;
      try {
        const entry = sourceEntry(s, await s.fetch(loc), snap.leads, Math.floor(now / 3600e3) * 3600e3);
        if (!Object.keys(entry.leads).length) return;
        Lc.sources[s.id] = { ...entry, repaired: now };
        fixed.push({ source: s.id, loc: loc.id, leads: Object.keys(entry.leads) });
        log(`  ${loc.id}/${s.id}: recovered (${Object.keys(entry.leads).map(L => LEAD_WORD[L]).join(", ")})`);
      } catch (e) { log(`  ${loc.id}/${s.id}: still failing (${e.message})`); }
    }));
  }
  return fixed;
}

export async function setForecast(dateKey, now, log, scores) {
  const leads = {};
  for (const L of LEADS) {
    const w = windowFor(addDays(dateKey, L));
    leads[L] = { date: addDays(dateKey, L), windowStart: w.start, windowEnd: w.end, coverStart: L === 0 ? Math.max(w.start, Math.floor(now / 3600e3) * 3600e3) : w.start };
  }
  const out = { v: 2, date: dateKey, setAt: now, leads, locations: {} };
  const problems = [];
  for (const loc of LOCATIONS) {
    const Lc = (out.locations[loc.id] = { name: loc.name, lat: loc.lat, lon: loc.lon, sources: {} });
    await Promise.all(SOURCES.map(async s => {
      if (s.key && !process.env[s.key.env]) return; // no key saved yet: not tracked
      try {
        const entry = sourceEntry(s, await s.fetch(loc), leads);
        if (!entry.leads[0]) throw new Error("no hourly data for today");
        Lc.sources[s.id] = entry;
      } catch (e) {
        log(`  ${loc.id}/${s.id}: FAILED ${e.message}`);
        Lc.sources[s.id] = { ok: false, error: String(e.message || e) + (e.status ? ` (HTTP ${e.status})` : "") };
        problems.push({ source: s.id, loc: loc.id, error: Lc.sources[s.id].error });
      }
    }));
    // Pseudo-sources: plain average and accuracy-weighted ("smart") average, per lead.
    const okIds = Object.keys(Lc.sources).filter(id => Lc.sources[id].ok);
    for (const pid of ["avg", "smart"]) {
      const entry = { ok: true, leads: {} };
      for (const L of LEADS) {
        const entries = okIds.filter(id => Lc.sources[id].leads[L]).map(id => [id, unpack(Lc.sources[id].leads[L])]);
        let weights = null;
        if (pid === "smart") {
          const rs = recentScores(scores.days, { locs: [loc.id], lead: L, n: 14 });
          weights = smartWeights(rs.scores, okIds);
          for (let k = L - 1; k >= 0 && !weights; k--) weights = smartWeights(recentScores(scores.days, { locs: [loc.id], lead: k, n: 14 }).scores, okIds);
          if (weights) entry.weights = { ...(entry.weights || {}), [L]: Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, Math.round(v * 100) / 100])) };
        }
        const hours = blend(entries, weights);
        if (hours.length < 6) continue;
        const { coverStart: from, windowEnd: end } = leads[L];
        entry.leads[L] = { ...summarize(hours), ...pack(hours, from, end) };
      }
      if (entry.leads[0]) Lc.sources[pid] = entry;
    }
    const obsNow = await fetchObsNow(loc.id, { now });
    const best = buildBest(Lc, okIds, leads, scores, loc.id, obsNow);
    if (best?.nudge != null) log(`  ${loc.id}: stations read ${obsNow.temp}° → Best nudged ${best.nudge > 0 ? "+" : ""}${best.nudge}°`);
    if (best) Lc.sources.best = best;
    log(`  ${loc.id}: ` + Object.entries(Lc.sources).map(([id, x]) => `${id}=${x.ok ? `${x.leads[0].hi}/${x.leads[0].lo}` : "x"}`).join(" "));
  }
  return { snap: out, problems };
}

// "Best forecast": each element (high, low, hourly temps, rain chance, rain timing, amount, wind)
// blended from the sources that have been most accurate at that element lately. Temperatures are
// first corrected for each source's recent warm/cold bias (scores.bias), and today's first hours
// are nudged toward what the stations read at set time (src/best.js).
function wavg(pairs, w) {
  const v = pairs.filter(([id, x]) => isNum(x) && (!w || w[id]));
  if (!v.length) return null;
  const ws = v.map(([id]) => w ? w[id] : 1), tw = ws.reduce((a, b) => a + b, 0);
  return v.reduce((s, [, x], i) => s + x * ws[i], 0) / tw;
}
function buildBest(Lc, okIds, leads, scores, locId, obsNow = null) {
  const full = new Set(scores.days.filter(d => d.loc === locId && (d.lead ?? 0) === 0 && !d.partial).map(d => d.date));
  if (full.size < BEST_MIN_DAYS) return null;
  const skAll = LEADS.map(L => elementSkill(scores.days, { locs: [locId], lead: L, n: 14 }).skill);
  const B = biasFor(scores.bias, locId);
  const entry = { ok: true, leads: {}, from: {}, ...(B.any ? { method: BEST_METHOD } : {}) };
  for (const L of LEADS) {
    // Weights from this range's own record; a range without enough checked days borrows the nearest shorter one.
    const W = el => { for (let k = L; k >= 0; k--) { const w = elementWeights(skAll[k], el, okIds); if (w) return w; } return null; };
    const w = { high: W("high"), low: W("low"), temp: W("temp"), rain: W("rain"), timing: W("timing"), amount: W("amount"), wind: W("wind"), humidity: W("humidity"), gust: W("gust") };
    const per = okIds.filter(id => Lc.sources[id].leads[L]).map(id => [id, Lc.sources[id].leads[L], unpack(Lc.sources[id].leads[L])]);
    if (per.length < 2) continue;
    const byT = new Map();
    for (const [id, , hours] of per) for (const h of hours) (byT.get(h.t) || byT.set(h.t, []).get(h.t)).push([id, h]);
    let hours = [];
    for (const [t, hs] of [...byT.entries()].sort((a, b) => a[0] - b[0])) {
      if (hs.length < 2) continue;
      const rw = w.timing || w.rain;
      const wetShare = wavg(hs.map(([id, h]) => [id, isRainyHour(h) ? 1 : 0]), rw) ?? 0;
      hours.push({
        t, temp: wavg(hs.map(([id, h]) => [id, h.temp - B.hour(id, L, t, TZ)]), w.temp), pop: wavg(hs.map(([id, h]) => [id, h.pop]), w.rain),
        qpf: wavg(hs.map(([id, h]) => [id, h.qpf]), w.amount || w.rain), wind: wavg(hs.map(([id, h]) => [id, isNum(h.wind) ? Math.max(0, h.wind - B.wind(id, L)) : null]), w.wind), humidity: wavg(hs.map(([id, h]) => [id, h.humidity]), w.humidity),
        gust: wavg(hs.map(([id, h]) => [id, isNum(h.gust) ? Math.max(0, h.gust - B.gust(id, L)) : null]), w.gust || w.wind),
        cat: wetShare >= 0.5 ? "rain" : mode(hs.map(([, h]) => h.cat)),
      });
    }
    if (hours.length < 6) continue;
    const { coverStart: from, windowEnd: end } = leads[L];
    let hiFix = wavg(per.map(([id, x]) => [id, x.hi - B.hi(id, L)]), w.high), loFix = wavg(per.map(([id, x]) => [id, x.lo - B.lo(id, L)]), w.low);
    if (L === 0 && obsNow) {
      // Nudge the first hours toward the stations; the high and low move by whatever is left of the nudge at their hour.
      const temps = hours.filter(h => isNum(h.temp));
      const tHi = temps.reduce((a, h) => h.temp > a.temp ? h : a, temps[0])?.t, tLo = temps.reduce((a, h) => h.temp < a.temp ? h : a, temps[0])?.t;
      const nd = nudge(hours, obsNow);
      if (nd.adj) { hours = nd.rows; entry.nudge = nd.delta; if (isNum(hiFix)) hiFix += nd.adj(tHi); if (isNum(loFix)) loFix += nd.adj(tLo); }
    }
    entry.leads[L] = { ...summarize(hours), hiFix: r1(hiFix), loFix: r1(loFix), ...(isNum(hiFix) ? { hi: r1(hiFix) } : {}), ...(isNum(loFix) ? { lo: r1(loFix) } : {}), ...pack(hours, from, end) };
    entry.from[L] = Object.fromEntries(Object.entries(w).map(([el, ws]) => [el, ws ? Object.entries(ws).sort((a, b) => b[1] - a[1])[0][0] : null]));
  }
  return entry.leads[0] ? entry : null;
}

// Each source's recent warm/cold bias by hour, from the saved forecasts and what was observed
// (src/best.js). Saved in scores.json so the app and the widget correct the same way.
async function refreshBias(scores, dataDir, now) {
  const recent = [...new Set(scores.days.map(d => d.date))].sort().slice(-(BIAS_DAYS + 3));
  const use = scores.days.filter(d => recent.includes(d.date));
  const snaps = {};
  for (const d of use) { const k = d.setDate || d.date; if (!(k in snaps)) { const raw = await readJSON(path.join(dataDir, "forecasts", `${k}.json`), null); snaps[k] = raw ? normalize(raw) : null; } }
  const forecastOf = (d, id) => {
    const p = snaps[d.setDate || d.date]?.locations?.[d.loc]?.sources?.[id]?.leads?.[d.lead ?? 0];
    if (!p) return null;
    const m = new Map(unpack(p).map(h => [h.t, h.temp]));
    return d.obs.hours.map((_, k) => m.get(d.windowStart + k * 3600e3) ?? null);
  };
  // Days scored before wind direction-of-miss and gusts were saved: fill those in from the saved forecasts.
  for (const d of use) for (const [id, sc] of Object.entries(d.src)) {
    if (!sc.ok || "windBias" in sc) continue;
    const p = snaps[d.setDate || d.date]?.locations?.[d.loc]?.sources?.[id]?.leads?.[d.lead ?? 0];
    if (!p) continue;
    const win = { start: d.windowStart, end: d.windowEnd }, hours = unpack(p).filter(h => h.t >= win.start && h.t < win.end);
    const diff = (k, o) => hours.map(h => { const v = o?.[Math.round((h.t - win.start) / 3600e3)]; return isNum(v) && isNum(h[k]) ? h[k] - v : null; }).filter(isNum);
    const wd = diff("wind", d.obs.wind), hd = diff("humidity", d.obs.hum);
    sc.windBias = wd.length >= 6 ? r1(mean(wd)) : null;
    sc.humBias = hd.length >= 6 ? r1(mean(hd)) : null;
  }
  scores.bias = { updated: now, days: BIAS_DAYS, table: computeBias(use, forecastOf) };
}

// ---------- 2. SCORE ----------
// Rain or snow: anything falling counts (snow matters at South Lake Tahoe).
const WET_WORDS = /rain|drizzle|shower|thunder|snow|sleet|ice pellets|wintry/i;
const rainy = o => (isNum(o.precip) && o.precip > 0) || WET_WORDS.test(o.text || "") || o.present.some(w => WET_WORDS.test(w));
const miles = (a, b) => { const R = 3958.8, r = x => x * Math.PI / 180; const dl = r(b[0] - a[0]), dn = r(b[1] - a[1]); const h = Math.sin(dl / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };

export async function stationCandidates(loc) {
  const list = [];
  const add = (id, name, lat, lon) => { if (!list.some(x => x.id === id)) list.push({ id, name, mi: isNum(lat) ? Math.round(miles([loc.lat, loc.lon], [lat, lon]) * 10) / 10 : null }); };
  let feats = [];
  try {
    const pt = await getJSON(`https://api.weather.gov/points/${loc.lat.toFixed(4)},${loc.lon.toFixed(4)}`);
    feats = (await getJSON(pt.properties.observationStations)).features || [];
  } catch {}
  const info = f => ({ id: f.properties?.stationIdentifier || f.id.split("/").pop(), name: f.properties?.name, lat: f.geometry?.coordinates?.[1], lon: f.geometry?.coordinates?.[0] });
  for (const id of STATION_PREF[loc.id] || []) { const f = feats.map(info).find(x => x.id === id); add(id, f?.name, f?.lat, f?.lon); }
  for (const f of feats.slice(0, 6).map(info)) add(f.id, f.name, f.lat, f.lon);
  return list;
}

async function stationObs(id, win) {
  const q = `start=${encodeURIComponent(new Date(win.start - 30 * 60e3).toISOString())}&end=${encodeURIComponent(new Date(win.end).toISOString())}`;
  const j = await getJSON(`https://api.weather.gov/stations/${id}/observations?${q}`, { tries: 3 });
  return (j.features || []).map(f => f.properties).map(p => ({
        t: Date.parse(p.timestamp),
        temp: isNum(p.temperature?.value) && p.temperature?.qualityControl !== "X" ? cToF(p.temperature.value) : null,
        precip: isNum(p.precipitationLastHour?.value) ? p.precipitationLastHour.value : null, // mm
        wind: isNum(p.windSpeed?.value) ? p.windSpeed.value / 1.609 : null,                   // km/h -> mph
        gust: isNum(p.windGust?.value) ? p.windGust.value / 1.609 : null,                     // km/h -> mph
        hum: isNum(p.relativeHumidity?.value) ? p.relativeHumidity.value : null,             // %
        text: p.textDescription || "",
    present: (p.presentWeather || []).map(w => w.weather || w.rawString || ""),
  })).filter(o => isNum(o.t)).sort((a, b) => a.t - b.t);
}
const enough = (obs, win) => obs.filter(o => o.t >= win.start && o.t < win.end && isNum(o.temp)).length >= Math.max(6, Math.floor((win.end - win.start) / 3600e3 * 0.65));

export async function fetchObservations(loc, win) {
  for (const st of await stationCandidates(loc)) {
    try {
      const obs = await stationObs(st.id, win);
      const inWin = obs.filter(o => o.t >= win.start && o.t < win.end);
      // Need temperature reports for at least ~2/3 of the window's hours.
      const need = Math.max(6, Math.floor((win.end - win.start) / 3600e3 * 0.65));
      if (inWin.filter(o => isNum(o.temp)).length >= need) return { station: st, obs };
    } catch {}
  }
  return null;
}

export function summarizeObs(obs, win) {
  const inWin = obs.filter(o => o.t >= win.start && o.t < win.end);
  const temps = inWin.map(o => o.temp).filter(isNum);
  const rainOb = inWin.find(rainy);
  // Routine hourly reports (around :51-:59) carry the 1-hour precipitation total; summing only those avoids double counting.
  const routine = inWin.filter(o => new Date(o.t).getUTCMinutes() >= 45 && isNum(o.precip));
  const precipMM = routine.length ? routine.reduce((s, o) => s + o.precip, 0) : null;
  // Observed temperature for each hour: nearest report within 20 minutes of the top of the hour.
  const hours = [], wind = [], hum = [];
  for (let t = win.start; t < win.end; t += 3600e3) {
    let best = null, bw = null, bh = null;
    for (const o of obs) {
      if (Math.abs(o.t - t) > 20 * 60e3) continue;
      if (isNum(o.temp) && (!best || Math.abs(o.t - t) < Math.abs(best.t - t))) best = o;
      if (isNum(o.wind) && (!bw || Math.abs(o.t - t) < Math.abs(bw.t - t))) bw = o;
      if (isNum(o.hum) && (!bh || Math.abs(o.t - t) < Math.abs(bh.t - t))) bh = o;
    }
    hum.push(bh ? Math.round(bh.hum) : null);
    hours.push(best ? r1(best.temp) : null);
    wind.push(bw ? Math.round(bw.wind) : null);
  }
  return {
    hi: temps.length ? r1(Math.max(...temps)) : null,
    lo: temps.length ? r1(Math.min(...temps)) : null,
    rained: !!rainOb,
    // A report with a 1-hour rain total means it started sometime in the past hour: use the
    // midpoint, rounded to the hour, so it lines up with hourly forecast slots.
    rainStart: !rainOb ? null : isNum(rainOb.precip) && rainOb.precip > 0
      ? Math.max(win.start, Math.round((rainOb.t - 30 * 60e3) / 3600e3) * 3600e3)
      : rainOb.t,
    precipIn: isNum(precipMM) ? Math.round(precipMM / 25.4 * 100) / 100 : null,
    n: temps.length,
    hours,
    wind,
    hum,
    // Peak gust of the day: the strongest gust any report carried (stations only report a gust
    // when it is gusty), or the strongest steady wind if none did.
    gustMax: (v => v.length ? Math.round(Math.max(...v)) : null)(inWin.map(o => o.gust ?? o.wind).filter(isNum)),
  };
}

export function scoreSource(fc, ob, win) {
  if (!fc) return { ok: false };
  const hours = unpack(fc).filter(h => h.t >= win.start && h.t < win.end);
  if (hours.length < 6) return { ok: false };
  const sm = summarize(hours);
  if (isNum(fc.hiFix)) sm.hi = fc.hiFix;   // Best forecast: high/low blended by high/low skill
  if (isNum(fc.loFix)) sm.lo = fc.loFix;
  const diffs = [], wdiffs = [], hdiffs = [];
  for (const h of hours) {
    const o = ob.hours[Math.round((h.t - win.start) / 3600e3)];
    if (isNum(o) && isNum(h.temp)) diffs.push(h.temp - o);
    const ow = ob.wind?.[Math.round((h.t - win.start) / 3600e3)];
    if (isNum(ow) && isNum(h.wind)) wdiffs.push(h.wind - ow);
    const oh = ob.hum?.[Math.round((h.t - win.start) / 3600e3)];
    if (isNum(oh) && isNum(h.humidity)) hdiffs.push(h.humidity - oh);
  }
  const rain = sm.rainStart && ob.rained ? "hit" : sm.rainStart ? "false" : ob.rained ? "miss" : "none";
  return {
    ok: true,
    hi: sm.hi, lo: sm.lo,
    hiErr: isNum(ob.hi) && isNum(sm.hi) ? r1(sm.hi - ob.hi) : null,
    loErr: isNum(ob.lo) && isNum(sm.lo) ? r1(sm.lo - ob.lo) : null,
    mae: diffs.length ? r1(mean(diffs.map(Math.abs))) : null,
    bias: diffs.length ? r1(mean(diffs)) : null,
    nh: diffs.length,
    maxPop: sm.maxPop,
    brier: isNum(sm.maxPop) ? Math.round(((sm.maxPop / 100 - (ob.rained ? 1 : 0)) ** 2) * 1000) / 1000 : null,
    rainStart: sm.rainStart,
    rain,
    timing: rain === "hit" ? r1((sm.rainStart - ob.rainStart) / 3600e3) : null, // + = forecast too late, - = too early
    qpf: sm.qpfTotal,                                                       // forecast rain total (in)
    windMae: wdiffs.length >= 6 ? r1(mean(wdiffs.map(Math.abs))) : null,    // hourly wind miss (mph)
    windBias: wdiffs.length >= 6 ? r1(mean(wdiffs)) : null,                 // + = forecast too windy
    humMae: hdiffs.length >= 6 ? r1(mean(hdiffs.map(Math.abs))) : null,     // hourly humidity miss (% points)
    humBias: hdiffs.length >= 6 ? r1(mean(hdiffs)) : null,                  // + = forecast too humid
    gust: sm.gustMax ?? null,                                               // forecast peak gust (mph)
    gustErr: isNum(sm.gustMax) && isNum(ob.gustMax) ? r1(sm.gustMax - ob.gustMax) : null,
    qpfErr: isNum(sm.qpfTotal) && isNum(ob.precipIn) ? Math.round((sm.qpfTotal - ob.precipIn) * 100) / 100 : null,
  };
}

// Normalize a saved forecast (old single-window format or v2) into { leads, locations[loc].sources[id].leads[L] }.
function normalize(snap) {
  if (snap.v === 2) return snap;
  const leads = { 0: { date: snap.date, windowStart: snap.windowStart, windowEnd: snap.windowEnd, coverStart: snap.coverStart ?? snap.windowStart } };
  const locations = {};
  for (const [lid, L] of Object.entries(snap.locations || {})) {
    locations[lid] = { ...L, sources: {} };
    for (const [id, x] of Object.entries(L.sources || {})) locations[lid].sources[id] = x.ok ? { ok: true, leads: { 0: x } } : x;
  }
  return { ...snap, leads, locations };
}

// Observations for a location: one station, or (Vallejo) a local average with rain from KAPC.
export async function getObservations(loc, win) {
  const base = await fetchObservations(loc, win);
  if (!base) return null;
  const baseOb = summarizeObs(base.obs, win);
  // Rain total: the main gauge blended with any extra gauges, each weighted by 1 / distance.
  // Rain yes/no and start time stay with the main (closest) gauge.
  let rainIds = [base.station.id];
  if (RAIN_EXTRA[loc.id] && isNum(baseOb.precipIn) && isNum(base.station.mi) && base.station.mi > 0) {
    const g = [{ w: 1 / base.station.mi, v: baseOb.precipIn }];
    for (const st of RAIN_EXTRA[loc.id]) {
      try {
        const o = summarizeObs(await stationObs(st.id, win), win);
        if (isNum(o.precipIn) && o.n >= 12) { g.push({ w: 1 / miles([loc.lat, loc.lon], [st.lat, st.lon]), v: o.precipIn }); rainIds.push(st.id); }
      } catch {}
    }
    if (g.length > 1) baseOb.precipIn = Math.round(g.reduce((s, x) => s + x.w * x.v, 0) / g.reduce((s, x) => s + x.w, 0) * 100) / 100;
  }
  const locals = LOCAL_STATIONS[loc.id];
  if (!locals) return { station: base.station, ob: baseOb };
  const parts = [];
  for (const st of locals) {
    try { const obs = await stationObs(st.id, win); if (enough(obs, win)) parts.push({ st, ob: summarizeObs(obs, win) }); } catch {}
  }
  if (parts.length < 2) {
    return { station: { ...base.station, name: `${base.station.name || base.station.id} (local stations unavailable)` }, ob: baseOb };
  }
  const n = baseOb.hours.length;
  const per = (k, tol) => Array.from({ length: n }, (_, i) => robustMean(parts.map(p => p.ob[k]?.[i]), tol));
  const ob = {
    ...baseOb,                                   // rain: yes/no, start, total from the rain station
    hi: robustMean(parts.map(p => p.ob.hi), ROBUST.temp),
    lo: robustMean(parts.map(p => p.ob.lo), ROBUST.temp),
    n: Math.min(...parts.map(p => p.ob.n)),
    hours: per("hours", ROBUST.temp),
    wind: per("wind", ROBUST.wind),
    hum: per("hum", ROBUST.hum),
    // Peak gust: the strongest any of the stations measured (backyard gauges sit sheltered and
    // read low), unless it stands more than 12 mph above the next one, which points to a bad sensor.
    gustMax: (v => !v.length ? baseOb.gustMax : v.length > 1 && v[0] - v[1] > 12 ? v[1] : v[0])(parts.map(p => p.ob.gustMax).filter(isNum).sort((a, b) => b - a)),
    parts: Object.fromEntries(parts.map(p => [p.st.id, { hi: p.ob.hi, lo: p.ob.lo }])),
    rainStation: rainIds.join("+"),
  };
  const mi = r1(mean(parts.map(p => miles([loc.lat, loc.lon], [p.st.lat, p.st.lon]))));
  return { station: { id: parts.map(p => p.st.id).join("+"), name: `${parts.map(p => p.st.name).join(", ")} average; rain from ${rainIds.join(" + ")}`, mi }, ob };
}

// ---------- 3. Alerts ----------
async function notify({ title, body, tags }, log) {
  const topic = process.env.NTFY_TOPIC;
  if (!topic) return;
  try {
    const r = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, { method: "POST", body, headers: { Title: title, Tags: tags, Click: SITE } });
    log(`  notification "${title}": ${r.ok ? "sent" : "HTTP " + r.status}`);
  } catch (e) { log(`  notification failed: ${e.message}`); }
}

// Sunday scorecard: how the Best forecast and each source did over the last 7 scored days.
export function weeklySummary(scores) {
  const ids = SOURCES.map(s => s.id), short = id => scores.sources?.[id]?.short || SOURCES.find(s => s.id === id)?.short || id;
  // The headline numbers are for the two home towns; South Lake Tahoe gets its own figure in the town list.
  const all0 = scores.days.filter(d => (d.lead ?? 0) === 0 && !d.partial), pool = all0.filter(d => HOME_LOCS.includes(d.loc));
  const dates = [...new Set(pool.map(d => d.date))].sort().slice(-7);
  if (dates.length < 3) return null;
  const week = pool.filter(d => dates.includes(d.date)), weekAll = all0.filter(d => dates.includes(d.date));
  const rs = recentScores(week, { lead: 0, n: 7 }).scores;
  const ranked = ids.filter(id => rs[id]?.n >= Math.ceil(week.length / 2)).map(id => [id, rs[id].score]).sort((a, b) => b[1] - a[1]);
  if (ranked.length < 2) return null;
  const lines = [];
  const rec = bestRecord(week, { lead: 0, ids });
  if (rec) {
    const towns = LOCATIONS.map(l => { const r = bestRecord(weekAll, { locs: [l.id], lead: 0, ids }); return r ? `${l.name.replace(", CA", "")} ${Math.round(r.score)}` : null; }).filter(Boolean).join(", ");
    lines.push(`Best forecast: ${Math.round(rec.score)} (${rating(rec.score).label}), #${rec.rank} of ${rec.of}${towns ? ` · ${towns}` : ""}`);
    lines.push(`It beat the plain average on ${rec.beatAvg} of ${rec.nAvg} forecasts and every single source on ${rec.beatAll}. Typical miss: high ${rec.hiMAE.toFixed(1)}°, low ${rec.loMAE.toFixed(1)}°.`);
  }
  lines.push(`Top sources: ${ranked.slice(0, 3).map(([id, v]) => `${short(id)} ${Math.round(v)}`).join(", ")}`);
  lines.push(`Lowest: ${ranked.slice(-2).reverse().map(([id, v]) => `${short(id)} ${Math.round(v)}`).join(", ")}`);
  const fmt = d => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(Date.parse(d));
  return { title: `Weekly forecast scorecard (${fmt(dates[0])} – ${fmt(dates.at(-1))})`, body: lines.join("\n") };
}

function rainOutlook(snap, locId, now) {
  const L = snap.locations[locId], lead = snap.leads[0];
  if (!L) return null;
  // Same rule as the app: show when the sources' average daily rain chance is over 40%.
  const real = Object.entries(L.sources).filter(([id, x]) => x.ok && !PSEUDO_NAMES[id] && x.leads[0]);
  const avgPop = mean(real.map(([, x]) => x.leads[0].dayPop ?? x.leads[0].maxPop));
  if (!isNum(avgPop) || avgPop <= 40) return null;
  const end = localHourStart(addDays(lead.date, 1), 0, TZ);
  const starts = real.map(([, x]) => unpack(x.leads[0]).filter(h => h.t < end).find(isRainyHour)?.t).filter(isNum);
  if (!starts.length) return null;
  const t = Math.round(mean(starts) / 1800e3) * 1800e3;
  return { avgPop: Math.round(avgPop), t, now: t <= now, n: starts.length, of: real.length };
}

// ---------- Main ----------
export async function run({ dataDir, now = Date.now(), force = false, log = console.log } = {}) {
  const today = dayKey(now, TZ);
  const hr = localHour(now, TZ);
  log(`Run at ${new Date(now).toISOString()} (${today} ${hr}:xx Pacific)`);
  const scoresFile = path.join(dataDir, "scores.json");
  const statusFile = path.join(dataDir, "status.json");
  const scores = await readJSON(scoresFile, { version: 2, sources: {}, days: [] });
  const status = await readJSON(statusFile, { sources: {}, alerted: {} });
  status.alerted ||= {};
  status.lastRun = now;
  const problems = [];
  let biasNew = false;
  if (!scores.bias && scores.days.length) { await refreshBias(scores, dataDir, now); biasNew = true; }

  // 1. SET today's forecast
  const snapFile = path.join(dataDir, "forecasts", `${today}.json`);
  const have = await readJSON(snapFile, null);
  let setNow = false;
  if (have) {
    log(`Forecast for ${today} already set.`);
    if (hr >= SET_HOUR && hr < SET_HOUR + 4 && Object.values(have.locations || {}).some(L => Object.values(L.sources).some(x => x.ok === false))) {
      log("Retrying sources that failed earlier…");
      const fixed = await repairForecast(have, now, log);
      if (fixed.length) {
        await writeJSON(snapFile, have);
        setNow = true;
        for (const s of SOURCES) {
          const results = LOCATIONS.map(l => have.locations[l.id]?.sources[s.id]).filter(Boolean);
          if (results.length && !results.some(x => !x.ok)) status.sources[s.id] = { ...(status.sources[s.id] || {}), tracked: true, ok: true, error: null, lastOk: today };
        }
      }
    }
  } else if (force || (hr >= SET_HOUR && hr < SET_HOUR + 4)) {
    log(`Setting forecast for ${today}…`);
    const { snap, problems: p } = await setForecast(today, now, log, scores);
    await writeJSON(snapFile, snap);
    setNow = true;
    status.lastSet = { date: today, at: now };
    for (const s of SOURCES) {
      const results = LOCATIONS.map(l => snap.locations[l.id].sources[s.id]).filter(Boolean);
      if (!results.length) { status.sources[s.id] = { ...(status.sources[s.id] || {}), tracked: false }; continue; }
      const bad = results.find(x => !x.ok);
      status.sources[s.id] = { ...(status.sources[s.id] || {}), tracked: true, ok: !bad, error: bad?.error || null, lastOk: bad ? status.sources[s.id]?.lastOk ?? null : today };
    }
    problems.push(...p.map(x => `${SOURCES.find(s => s.id === x.source)?.name || x.source} (${x.loc}): ${x.error}`));
    // Rain alert for today
    const lines = LOCATIONS.filter(l => HOME_LOCS.includes(l.id)).map(l => { const r = rainOutlook(snap, l.id, now); return r ? `${l.name.replace(", CA", "")}: ${r.now ? "rain already starting" : "starting around " + fmtTime(r.t)} (${r.n} of ${r.of} sources, avg ${r.avgPop}% chance)` : null; }).filter(Boolean);
    if (lines.length) await notify({ title: "Rain likely today", body: lines.join("\n"), tags: "umbrella" }, log);
  } else log(`Not setting a forecast: it's ${hr}:xx Pacific (window is ${SET_HOUR}–${SET_HOUR + 4}am).`);

  // 2. SCORE every saved window that has ended
  let files = [];
  try { files = (await readdir(path.join(dataDir, "forecasts"))).filter(f => f.endsWith(".json")).sort(); } catch {}
  let changed = false;
  const obsCache = new Map();
  for (const f of files) {
    const raw = await readJSON(path.join(dataDir, "forecasts", f), null);
    if (!raw) continue;
    const snap = normalize(raw);
    for (const [Ls, lead] of Object.entries(snap.leads)) {
      const L = +Ls;
      const win = { start: lead.coverStart ?? lead.windowStart, end: lead.windowEnd };
      const partial = win.start - lead.windowStart >= 2 * 3600e3;
      if (now < win.end + 5 * 60e3) continue;           // window not over yet (the 5:53am report is out by ~6:05)
      if (now - win.end > 6 * 24 * 3600e3) continue;    // too old: NWS keeps about a week of observations
      for (const loc of LOCATIONS) {
        const Lc = snap.locations[loc.id];
        if (!Lc) continue;
        if (scores.days.some(d => d.date === lead.date && d.loc === loc.id && (d.lead ?? 0) === L)) continue;
        log(`Scoring ${lead.date} ${loc.id} (lead ${L}, set ${snap.date})…`);
        const ck = `${loc.id}|${win.start}|${win.end}`;
        if (!obsCache.has(ck)) obsCache.set(ck, await getObservations(loc, win));
        const got = obsCache.get(ck);
        if (!got) {
          log(`  no usable observations yet`);
          const key = `noobs|${lead.date}|${loc.id}`;
          if (now - win.end > 3 * 3600e3 && !status.alerted[key]) { problems.push(`No usable station observations for ${loc.name} on ${lead.date}`); status.alerted[key] = now; }
          continue;
        }
        const ob = got.ob;
        const src = {};
        for (const [id, fc] of Object.entries(Lc.sources)) if (fc.ok && fc.leads?.[L]) src[id] = { ...scoreSource(fc.leads[L], ob, win), ...(fc.method ? { method: fc.method } : {}) };
        scores.days.push({ date: lead.date, setDate: snap.date, lead: L, loc: loc.id, station: got.station.id, stationName: got.station.name || null, stationMi: got.station.mi,
          partial, windowStart: win.start, windowEnd: win.end, setAt: snap.setAt, obs: ob, src });
        log(`  ${got.station.id}: obs ${ob.hi}/${ob.lo}, rain ${ob.rained ? "yes" : "no"} | ` +
          Object.entries(src).map(([id, x]) => `${id} hi${x.hiErr ?? "-"} lo${x.loErr ?? "-"} mae${x.mae ?? "-"} ${x.rain ?? ""}`).join(" | "));
        status.lastScored = { date: lead.date, at: now };
        status.stations = { ...(status.stations || {}), [loc.id]: got.station };
        changed = true;
      }
    }
  }
  if (changed) await refreshBias(scores, dataDir, now);
  // Weekly scorecard: Sunday morning, once yesterday has been scored (or by 9am regardless).
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short" }).format(now);
  const wkKey = `weekly|${today}`;
  if (weekday === "Sun" && hr >= SET_HOUR && !status.alerted[wkKey] && (hr >= 9 || scores.days.some(d => d.date === addDays(today, -1) && (d.lead ?? 0) === 0))) {
    const wk = weeklySummary(scores);
    if (wk) { await notify({ ...wk, tags: "bar_chart" }, log); status.alerted[wkKey] = now; }
  }
  // 4. TRIM (does something about once a month)
  let trimmed = false;
  try { const t = await trimHistory({ dataDir, scores, today, log }); trimmed = t.moved > 0; }
  catch (e) { problems.push(`History trim failed: ${e.message}`); }
  // 5. CLIMATE record for the Climate tab (official daily values, normals, records, air-quality log)
  try { await refreshClimate({ dataDir, now, log }); }
  catch (e) { log(`Climate record not updated: ${e.message}`); }
  for (const s of SOURCES) scores.sources[s.id] = { name: s.name, short: s.short, group: s.group || null };
  for (const [id, name] of Object.entries(PSEUDO_NAMES)) scores.sources[id] = { name, short: { avg: "Average", smart: "Smart avg", best: "Best" }[id], group: "blend" };
  scores.version = 2;
  if (changed || setNow || trimmed || biasNew) {
    scores.days.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.lead ?? 0) - (b.lead ?? 0) || (a.loc < b.loc ? -1 : 1));
    scores.updated = now;
    await writeJSON(scoresFile, scores);
  }

  // 3. STATUS + problem alerts
  status.problems = problems;
  for (const k of Object.keys(status.alerted)) if (now - status.alerted[k] > 14 * 24 * 3600e3) delete status.alerted[k];
  await writeJSON(statusFile, status);
  if (problems.length) await notify({ title: "Weather tracking problem", body: problems.join("\n"), tags: "warning" }, log);
  return scores;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const repo = process.env.GITHUB_REPOSITORY || "personal";
  setKeyProvider(id => { const s = SOURCES.find(x => x.id === id); return s?.key ? process.env[s.key.env] : null; });
  // NWS and MET Norway both ask automated clients to identify themselves.
  setRequestInit({ headers: { "User-Agent": `weather-compare/1.0 (github.com/${repo})`, Accept: "application/geo+json, application/json" } });
  const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
  run({ dataDir, force: process.env.FORCE === "true" }).catch(e => { console.error(e); process.exit(1); });
}
