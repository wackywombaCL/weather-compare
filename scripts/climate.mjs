// Climate record for the Climate tab: what the official climate stations measured each day, the
// 30-year normals (1991–2020) for every day of the year, the record high / low / wettest for
// every date, and a daily air-quality log. Written to data/climate.json by the daily job.
//
// Daily values, normals and records come from the Applied Climate Information System (ACIS,
// rcc-acis.org), the same database behind the National Weather Service's climate pages. Each run
// asks for everything again (it is two small requests per town), so nothing can drift.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { getJSON, isNum, dayKey } from "../src/sources.js";

const TZ = "America/Los_Angeles";
// One official station per town. Napa's records come from the much longer State Hospital record.
export const CLIMATE_STATIONS = {
  vallejo: { sid: "USC00049219", name: "Vallejo cooperative station", lat: 38.1, lon: -122.1869 },
  napa: { sid: "USW00093227", name: "Napa County Airport", lat: 38.2075, lon: -122.2804, records: { sid: "USC00046074", name: "Napa State Hospital" } },
  // Precipitation here is rain plus melted snow; the airport does not report snowfall or snow depth.
  tahoe: { sid: "USW00093230", name: "South Lake Tahoe Airport", lat: 38.8984, lon: -119.9962 },
};
const AIR_POINTS = { vallejo: [38.1041, -122.2566], napa: [38.2975, -122.2869], tahoe: [38.9399, -119.9772] };
const RECORDS_EVERY = 7 * 24 * 3600e3;      // records are re-read weekly

const acis = (kind, params) => getJSON(`https://data.rcc-acis.org/${kind}?params=${encodeURIComponent(JSON.stringify(params))}`, { tries: 3 });
// ACIS values are strings: "M" missing, "T" a trace, "S" counted in a later total, "0.50A" a multi-day total.
export const val = v => v === "T" ? 0 : (x => isNum(x) ? x : null)(parseFloat(v));
const md = date => date.slice(5);

// The rain season ("water year") a date belongs to starts on October 1: returns that start date.
export const seasonStart = date => `${+date.slice(5, 7) >= 10 ? +date.slice(0, 4) : +date.slice(0, 4) - 1}-10-01`;

async function stationDays(sid, from, to) {
  const j = await acis("StnData", { sid, sdate: from, edate: to, elems: [{ name: "maxt" }, { name: "mint" }, { name: "pcpn" }], meta: "name,valid_daterange" });
  const days = {};
  for (const [date, hi, lo, p] of j.data || []) { const row = [val(hi), val(lo), val(p)]; if (row.some(isNum)) days[date] = row; }
  return { days, since: j.meta?.valid_daterange?.[0]?.[0] || null };
}
async function stationNormals(sid) {
  // A leap year, so February 29 is included.
  const j = await acis("StnData", { sid, sdate: "2024-01-01", edate: "2024-12-31", elems: ["maxt", "mint", "pcpn"].map(name => ({ name, normal: "1" })) });
  const out = {};
  for (const [date, hi, lo, p] of j.data || []) out[md(date)] = [val(hi), val(lo), val(p)];
  if (Object.values(out).filter(r => isNum(r[0])).length < 300) throw new Error("no normals for " + sid);
  return out;
}
async function stationRecords(sid) {
  const smry = (name, reduce) => ({ name, interval: "dly", duration: "dly", smry: { reduce, add: "date" }, smry_only: 1, groupby: "year" });
  const j = await acis("StnData", { sid, sdate: "por", edate: "por", elems: [smry("maxt", "max"), smry("mint", "min"), smry("pcpn", "max")], meta: "valid_daterange" });
  const out = {};
  (j.smry || []).forEach((list, k) => { for (const [v, date] of list || []) { if (!date || !isNum(val(v))) continue; const r = (out[md(date)] ||= [null, null, null, null, null, null]); r[k * 2] = val(v); r[k * 2 + 1] = +date.slice(0, 4); } });
  if (Object.keys(out).length < 300) throw new Error("no records for " + sid);
  return { records: out, since: j.meta?.valid_daterange?.[0]?.[0]?.slice(0, 4) || null };
}
// Daily air quality for the last three months: [highest US AQI of the day, average PM2.5].
async function airLog(lat, lon, today) {
  const j = await getJSON(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&hourly=us_aqi,pm2_5&past_days=92&forecast_days=1&timezone=${encodeURIComponent(TZ)}`, { tries: 3 });
  const by = {};
  (j.hourly?.time || []).forEach((t, i) => { const k = t.slice(0, 10); if (k < today) (by[k] ||= []).push([j.hourly.us_aqi?.[i], j.hourly.pm2_5?.[i]]); });
  const out = {};
  for (const [k, rows] of Object.entries(by)) {
    const a = rows.map(r => r[0]).filter(isNum), p = rows.map(r => r[1]).filter(isNum);
    if (a.length >= 18) out[k] = [Math.max(...a), p.length ? Math.round(p.reduce((x, y) => x + y, 0) / p.length * 10) / 10 : null];
  }
  return out;
}

// Refresh data/climate.json. Returns true when the file changed. Each town is independent: a
// failed request keeps that town's previous data.
export async function refreshClimate({ dataDir, now = Date.now(), log = () => {} }) {
  const file = path.join(dataDir, "climate.json");
  let have = { locs: {} };
  try { have = JSON.parse(await readFile(file, "utf8")); } catch {}
  const before = JSON.stringify(have.locs || {});
  const today = dayKey(now, TZ);
  // Two rain seasons: the one before this one, and this one so far.
  const s0 = seasonStart(today), from = `${+s0.slice(0, 4) - 1}-10-01`;
  const locs = { ...(have.locs || {}) };
  for (const [id, st] of Object.entries(CLIMATE_STATIONS)) {
    const old = locs[id] || {}, next = { ...old };
    try {
      const d = await stationDays(st.sid, from, today);
      if (Object.keys(d.days).length < 20) throw new Error("too few days");
      next.days = d.days;
      next.station = { sid: st.sid, name: st.name, since: d.since?.slice(0, 4) || null };
      if (!old.normals || old.station?.sid !== st.sid) next.normals = await stationNormals(st.sid);
      if (!old.records || !old.recordsAt || now - old.recordsAt > RECORDS_EVERY) {
        const r = await stationRecords(st.records?.sid || st.sid);
        next.records = r.records; next.recordsAt = now;
        next.recStation = { name: st.records?.name || st.name, since: r.since };
      }
    } catch (e) { log(`  climate ${id}: ${e.message}`); }
    try { next.air = await airLog(...AIR_POINTS[id], today); } catch (e) { log(`  air log ${id}: ${e.message}`); }
    locs[id] = next;
  }
  if (JSON.stringify(locs) === before) return false;
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, JSON.stringify({ updated: now, locs }) + "\n");
  const last = id => Object.keys(locs[id]?.days || {}).sort().at(-1);
  log(`Climate record updated (${Object.keys(CLIMATE_STATIONS).map(id => `${id} through ${last(id) || "—"}`).join(", ")})`);
  return true;
}
