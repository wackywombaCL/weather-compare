// Trip updates → data/trip.json and a phone notification:
//  - every morning about 9:30am Pacific from TRIP.updatesFrom until the drive home
//  - plus about 7:30am on each driving day, just before leaving
// Each covers the drive (fog, wind, rain or snow at each stop at the time you'd pass it), the
// weather at the destination for each day there, and the roads right now.
//
// Usage: node scripts/tripbrief.mjs            (the job decides whether an update is due)
//        FORCE=true node scripts/tripbrief.mjs (send the morning update now)
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { setRequestInit, wmoInfo } from "../src/sources.js";
import { TRIP, ROADS, DEST, tripDays, driveDays, pacDay, dayWeather, driveOutlook, LEVELS, CHAIN, routeItems, hourLabel } from "../src/trip.js";
import { fetchRouteWeather, fetchNwsDest } from "../src/tripwx.js";
import { notify } from "./ntfy.mjs";

const fmt = (ms, o) => new Intl.DateTimeFormat("en-US", { timeZone: TRIP.tz, ...o }).format(ms);
const hr = ms => fmt(ms, { hour: "numeric", minute: "2-digit" }).replace(":00", "").replace(" ", "").toLowerCase();
const dayName = k => `${fmt(Date.parse(k + "T20:00:00Z"), { weekday: "short" })} ${+k.slice(8)}`;
// Local clock time `hour` (e.g. 9 or 7.5) on day `k` → epoch ms.
export const startOf = (k, hour) => { for (let t = Date.parse(k + "T00:00:00Z"); t < Date.parse(k + "T00:00:00Z") + 48 * 3600e3; t += 3600e3) if (pacDay(t) === k && +fmt(t, { hour: "numeric", hourCycle: "h23" }) === Math.floor(hour)) return t + (hour % 1) * 3600e3; return null; };
const try_ = async (what, p, log) => { try { return await p; } catch (e) { log(`  ${what}: ${e.message}`); return null; } };
export const role = k => k === TRIP.depart ? `drive there, leaving Napa ${hourLabel(TRIP.departHour)}` : k === TRIP.ret ? `drive home, leaving ${TRIP.place} ${hourLabel(TRIP.retHour)}` : `in ${TRIP.place}`;
// A driving day's outlook from the route forecast.
export const outlookOn = (wx, k) => wx ? driveOutlook(wx.by, startOf(k, k === TRIP.ret ? TRIP.retHour : TRIP.departHour), k === TRIP.ret) : null;

// Everything the update says, worked out from the forecasts. Pure: no network.
export function buildBrief({ wx, nws, roads, today, pre = false }) {
  const lines = [], drives = {};
  const destDay = k => dayWeather((wx?.by[DEST.id] || []).filter(h => pacDay(h.t) === k));
  // Roads right now: closures and other reports on the route, I-15 chain controls, signs.
  const reports = ROADS.flatMap(r => routeItems(r, roads?.text?.[r.hwy]).map(x => ({ road: r.name, ...x })));
  const closed = reports.filter(x => x.lvl === 3), i15 = roads?.chain?.roads?.find(r => r.id === "i15");
  // The drives.
  for (const k of driveDays()) {
    if (k < today) continue;
    const o = outlookOn(wx, k);
    if (!o) { lines.push(`🗓️ ${dayName(k)} (${role(k)}): not in forecast range yet`); continue; }
    drives[k] = o;
    const lvl = closed.length && k === today ? 3 : o.level;
    lines.push(`${LEVELS[lvl].icon} ${dayName(k)} (${role(k)}, arrive about ${hr(o.arrive)}): ${o.head}`);
    // The worst moments, with times: e.g. "  9:40am Stockton: dense fog"
    const seen = new Set();
    for (const z of [...o.hazards].sort((a, b) => b.level - a.level || a.at - b.at)) {
      const key = z.kind + z.w.id;
      if (seen.has(key) || seen.size >= 4) continue;
      seen.add(key);
      lines.push(`   ${hr(z.at)} ${z.w.name.replace(/ \(.*\)$/, "")}: ${z.text}`);
    }
  }
  // The destination, day by day.
  const vd = tripDays().filter(k => k >= today).map(k => {
    const d = destDay(k);
    if (!d) return null;
    const nt = nws?.periods.find(p => p.day === k && p.daytime);
    return `${dayName(k)} ${Math.round(d.hi)}°/${Math.round(d.lo)}° ${nt ? nt.short.toLowerCase() : wmoInfo(d.code)[1].toLowerCase()}${d.pop >= 30 ? `, ${Math.round(d.pop)}% rain` : ""}${d.gust >= 30 ? `, gusts ${Math.round(d.gust)}` : ""}`;
  }).filter(Boolean);
  if (vd.length) lines.push(`${TRIP.place}: ${vd.join(" · ")}`);
  // Roads.
  const bits = [];
  if (closed.length) bits.push("CLOSED: " + closed.map(x => `${x.road}: ${x.t}`).join(" / "));
  if (i15?.rank) bits.push(`I-15 chain controls ${i15.worst} (${[...new Set(i15.active.map(p => p.name))].join(", ")}). ${CHAIN[i15.worst]?.plain || ""}`);
  const other = reports.filter(x => x.lvl < 3);
  if (other.length) bits.push(other.map(x => `${x.road}: ${x.t}`).join(" / "));
  const signs = (roads?.signs?.list || []).map(s => `${s.route} sign near ${s.near || s.name}: "${s.lines.join(" / ")}"`);
  if (signs.length) bits.push(signs.slice(0, 3).join("; "));
  const works = (roads?.closures?.trip || []).filter(x => x.kind === "Full" || (x.delay ?? 0) >= 10);
  if (works.length) bits.push(`Planned work on driving days: ${works.map(x => `${x.route} ${x.dir.toLowerCase()} near ${x.near} ${hr(x.start)}–${x.end ? hr(x.end) : "?"}`).join("; ")}`);
  if (roads) lines.push(`Roads now: ${bits.length ? bits.join(" · ") : "no closures, chain controls or restrictions reported on the route."}`);
  // Headline.
  const next = driveDays().find(k => k >= today && drives[k]), o = next && drives[next];
  const lvl = closed.length ? 3 : o?.level ?? null;
  const left = Math.round((Date.parse(TRIP.depart + "T12:00:00Z") - Date.parse(today + "T12:00:00Z")) / 864e5);
  const when = next === today ? (pre ? "leaving today" : "driving today") : next === TRIP.depart ? (left === 1 ? "leaving tomorrow" : `${left} days to go`) : next === TRIP.ret ? (next === pacDay(Date.parse(today + "T12:00:00Z") + 864e5) ? "drive home tomorrow" : `drive home ${dayName(next)}`) : "";
  const head = closed.length ? "closure on the route" : o ? LEVELS[o.level].word.toLowerCase() : "no forecast yet";
  return { level: lvl, title: `Vegas trip: ${head}${when ? ` - ${when}` : ""}`, lines, drives };
}

export async function run({ dataDir, now = Date.now(), log = console.log, force = false } = {}) {
  const today = pacDay(now), file = path.join(dataDir, "trip.json");
  if (today > TRIP.ret) { log("Trip is over: nothing to do."); return null; }
  let trip = {};
  try { trip = JSON.parse(await readFile(file, "utf8")); } catch {}
  if (trip.trip !== TRIP.id) trip = { trip: TRIP.id, history: {} };   // a new trip: start fresh
  const mins = +fmt(now, { hour: "numeric", hourCycle: "h23" }) * 60 + +fmt(now, { minute: "numeric" }), backstop = process.env.BACKSTOP === "true";
  // Which update is due? The pre-drive one (7:30am on a driving day) or the morning one (9:30am).
  // The half-hourly job only steps in as a backstop, a good while after each should have gone.
  const preAt = TRIP.preDriveHour * 60, preDue = driveDays().includes(today) && trip.lastPre !== today && mins >= preAt - 10 + (backstop ? 30 : 0) && mins < 9 * 60 + 20;
  const mornDue = trip.lastRun !== today && mins >= 9 * 60 + 20 + (backstop ? 50 : 0);
  if (!force && !preDue && !mornDue) { log(trip.lastRun === today ? `Trip update for ${today} already done.` : "No trip update due right now (7:30am on driving days, 9:30am every day)."); return null; }
  const pre = preDue && !force;
  const [wx, nws] = await Promise.all([try_("route forecast", fetchRouteWeather(), log), try_("NWS destination forecast", fetchNwsDest(), log)]);
  if (!wx && !nws) throw new Error("no forecasts available");
  let roads = null;
  try { roads = JSON.parse(await readFile(path.join(dataDir, "roads.json"), "utf8")); if (roads.trip !== TRIP.id) roads = null; } catch {}
  const b = buildBrief({ wx, nws, roads, today, pre });
  trip.history ||= {};
  for (const [k, o] of Object.entries(b.drives)) trip.history[k] = [...(trip.history[k] || []).filter(x => x.on !== today), { on: today, level: o.level, head: o.head, arrive: o.arrive }];
  trip.latest = { on: today, at: now, pre, level: b.level, title: b.title, lines: b.lines };
  trip.updated = now;
  if (pre) trip.lastPre = today; else trip.lastRun = today;
  log(`${b.title}\n${b.lines.map(l => "  " + l).join("\n")}`);
  if (today >= TRIP.updatesFrom) {
    const ok = await notify({ title: b.title, body: b.lines.join("\n"), tags: b.level >= 2 ? "car,warning" : "car", priority: b.level >= 2 || pre ? 4 : null, click: "https://wackywombacl.github.io/weather-compare/#trip" }, log);
    if (ok) trip.lastSent = today;
  } else log(`  Phone updates start ${TRIP.updatesFrom}.`);
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, JSON.stringify(trip) + "\n");
  return trip;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  setRequestInit({ headers: { "User-Agent": `weather-compare/1.0 (github.com/${process.env.GITHUB_REPOSITORY || "personal"})` } });
  const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
  run({ dataDir, force: process.env.FORCE === "true" }).catch(e => { console.error(e); process.exit(1); });
}
