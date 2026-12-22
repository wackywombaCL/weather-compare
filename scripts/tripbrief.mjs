// Morning trip update (about 9:30am Pacific) → data/trip.json, and a phone notification from a
// week before the trip until the drive home. Every run also logs that day's chance of
// significant snow for each trip day, so the Trip tab can show how the outlook has moved.
//
// Usage: node scripts/tripbrief.mjs            (once a day; a second run the same day does nothing)
//        FORCE=true node scripts/tripbrief.mjs (refresh and re-send now)
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { setRequestInit } from "../src/sources.js";
import { TRIP, WAYPOINTS, watchDays, pacDay, dayWeather, dayCall, tripCall, snowWindows, VERDICT, CHAIN, textLevel, driveTimes, hourLabel } from "../src/trip.js";
import { fetchRouteWeather, fetchSnowOdds, fetchNwsPass } from "../src/tripwx.js";
import { notify } from "./ntfy.mjs";

const fmt = (ms, o) => new Intl.DateTimeFormat("en-US", { timeZone: TRIP.tz, ...o }).format(ms);
const hr = ms => fmt(ms, { hour: "numeric", minute: "2-digit" }).replace(":00", "").replace(" ", "").toLowerCase();
const dayName = k => fmt(Date.parse(k + "T20:00:00Z"), { weekday: "short", day: "numeric" });
const inch = x => x < 0.05 ? "no snow" : `${x >= 10 ? Math.round(x) : x.toFixed(1)} in`;
const startOf = (k, hour) => { for (let t = Date.parse(k + "T00:00:00Z"); t < Date.parse(k + "T00:00:00Z") + 48 * 3600e3; t += 3600e3) if (pacDay(t) === k && +fmt(t, { hour: "numeric", hourCycle: "h23" }) === Math.floor(hour)) return t + (hour % 1) * 3600e3; return null; };
const try_ = async (what, p, log) => { try { return await p; } catch (e) { log(`  ${what}: ${e.message}`); return null; } };

// Everything the update says, worked out from the forecasts. Pure: no network.
export function buildBrief({ wx, odds, nws, roads, today, final = false }) {
  const hoursOf = (id, k) => (wx?.by[id] || []).filter(h => pacDay(h.t) === k);
  const day = (id, k) => dayWeather(hoursOf(id, k), WAYPOINTS.find(w => w.id === id).elev);
  const prev = k => new Date(Date.parse(k + "T12:00:00Z") - 864e5).toISOString().slice(0, 10);
  const calls = {}, rows = {};
  for (const k of watchDays()) {
    if (k < today) continue;
    const s = day("echo", k), c = dayCall({ odds: odds?.days[k] || null, det: s?.snow ?? null, nws: nws?.snow[k] ?? null, before: day("echo", prev(k))?.snow ?? null });
    if (!c) continue;
    calls[k] = c;
    rows[k] = { ...c, p1: odds?.days[k]?.p1 ?? null, p6: odds?.days[k]?.p6 ?? null, med: odds?.days[k]?.med ?? null, hi: odds?.days[k]?.hi ?? null, det: s ? Math.round(s.snow * 10) / 10 : null, nws: nws?.snow[k] ?? null };
  }
  const trip = tripCall(calls);
  const lines = [];
  for (const k of watchDays()) {
    const c = calls[k];
    if (!c) { if (k >= today) lines.push(`${dayName(k)}: not in forecast range yet`); continue; }
    const role = k === TRIP.depart ? `drive up, leaving ${hourLabel(TRIP.departHour)}` : k === TRIP.ret ? `drive home, leaving ${hourLabel(TRIP.retHour)}` : k < TRIP.depart ? "day before" : "at the lake";
    const s = day("echo", k), lake = day("slt", k), o = odds?.days[k];
    const bits = [];
    if (o) bits.push(`${o.p2}% chance of ${TRIP.sigSnow}+ in of snow at Echo Summit${o.p2 > 0 || o.p1 > 0 ? ` (1+ in: ${o.p1}%, 6+ in: ${o.p6}%)` : ""}`);
    if (s) bits.push(`forecast ${inch(s.snow)}${o && o.hi >= 1 ? o.hi > s.snow ? `, could be up to ${inch(o.hi)}` : ` (on the high side: 1 run in 10 brings ${inch(o.hi)}+)` : ""}`);
    if (isFinite(nws?.snow[k])) bits.push(`NWS: ${inch(nws.snow[k])}`);
    const win = snowWindows(hoursOf("echo", k));
    if (win.length) bits.push(`snow ${win.map(([a, b]) => `${hr(a)}–${hr(b)}`).join(", ")}`);
    if (s) bits.push(`summit ${Math.round(s.hi)}°/${Math.round(s.lo)}°${s.gust >= 30 ? `, gusts ${Math.round(s.gust)} mph` : ""}`);
    if (lake) bits.push(`lake ${Math.round(lake.hi)}°/${Math.round(lake.lo)}°${lake.snow >= 0.1 ? `, ${inch(lake.snow)}` : ""}`);
    lines.push(`${VERDICT[c.level].icon} ${dayName(k)} (${role}): ${bits.join(" · ")}`);
    // What it's doing at the top when you'd get there.
    if (k === TRIP.depart || k === TRIP.ret) {
      const start = startOf(k, k === TRIP.depart ? TRIP.departHour : TRIP.retHour), at = start && driveTimes(start, k === TRIP.ret).find(x => x.w.id === "echo")?.at;
      const h = at && hoursOf("echo", k).find(x => x.t <= at && at < x.t + 3600e3);
      if (h) lines.push(`   Over the summit about ${hr(at)}: ${Math.round(h.temp)}°, ${(h.snow ?? 0) >= 0.05 ? "snowing" : (h.precip ?? 0) >= 0.01 ? "rain" : "dry"}${h.gust >= 30 ? `, gusts ${Math.round(h.gust)} mph` : ""}`);
    }
  }
  const text = nws?.periods.find(p => p.day === TRIP.depart && p.daytime);
  if (text) lines.push(`NWS for the pass, ${text.name}: ${text.text}`);
  // Roads right now.
  const us50 = roads?.chain?.roads?.find(r => r.id === "us50"), t50 = (roads?.text?.["50"]?.sections || []).flatMap(s => s.items).filter(i => textLevel(i) > 0);
  if (us50) lines.push(`Roads now: US-50 ${us50.rank ? `chain controls ${us50.worst} (${[...new Set(us50.active.map(p => p.name))].join(", ")})` : "no chain controls"}${t50.length ? ". Caltrans: " + t50.join(" / ") : ", no restrictions"}.`);
  const left = Math.round((Date.parse(TRIP.depart + "T12:00:00Z") - Date.parse(today + "T12:00:00Z")) / 864e5);
  const head = trip ? `${VERDICT[trip.level].word}${trip.partial ? " (so far)" : ""}` : "No forecast yet";
  // The afternoon before free cancellation ends: lead with the decision.
  if (final) lines.unshift(`FINAL CALL: free cancellation ends tonight at 11:59pm. ` + (trip ? ["Both drives look clear of significant snow: keep the booking.", "Some chance of snow on a driving day, but the odds favor going. Read the two drive lines below before deciding.", "A real chance of significant snow on a driving day. By your rule, lean toward cancelling.", "Significant snow is likely on a driving day. By your rule, cancel."][trip.level] : "No forecast was available: check the Trip tab before deciding."));
  return { level: trip?.level ?? null, title: `Tahoe trip${final ? " FINAL CALL" : ""}: ${head}${left > 0 ? ` - ${left} day${left > 1 ? "s" : ""} to go` : left === 0 ? " - today" : ""}`, lines, rows, icon: trip ? VERDICT[trip.level].icon : "" };
}

export async function run({ dataDir, now = Date.now(), log = console.log, force = false } = {}) {
  const today = pacDay(now), file = path.join(dataDir, "trip.json");
  if (today > TRIP.ret) { log("Trip is over: nothing to do."); return null; }
  let trip = { history: {} };
  try { trip = JSON.parse(await readFile(file, "utf8")); } catch {}
  const mins = +fmt(now, { hour: "numeric", hourCycle: "h23" }) * 60 + +fmt(now, { minute: "numeric" }), backstop = process.env.BACKSTOP === "true";
  // The final call: one extra update the afternoon before free cancellation ends.
  const fc = TRIP.finalCall, final = today === fc.day && trip.lastFinal !== today && mins >= fc.hour * 60 - 10 + (backstop ? 35 : 0);
  if (final) force = true;
  if (trip.lastRun === today && !force) { log(`Trip update for ${today} already done.`); return null; }
  // Wait for the morning model runs: nothing before 9:20am Pacific.
  // The half-hourly job only steps in as a backstop, well after the 9:30 run should have finished.
  if (backstop && mins < 10 * 60 + 10 && !force) { log("Backstop: leaving the 9:30am run to do today's trip update."); return null; }
  if (mins < 9 * 60 + 20 && !force) { log("Too early for today's trip update (it goes out about 9:30am Pacific)."); return null; }
  const [wx, odds, nws] = await Promise.all([try_("route forecast", fetchRouteWeather(), log), try_("snow chances", fetchSnowOdds(), log), try_("NWS pass forecast", fetchNwsPass(), log)]);
  if (!wx && !odds && !nws) throw new Error("no forecasts available");
  let roads = null;
  try { roads = JSON.parse(await readFile(path.join(dataDir, "roads.json"), "utf8")); } catch {}
  const b = buildBrief({ wx, odds, nws, roads, today, final });
  trip.history ||= {};
  for (const [k, r] of Object.entries(b.rows)) trip.history[k] = [...(trip.history[k] || []).filter(x => x.on !== today), { on: today, chance: r.chance, p1: r.p1, p6: r.p6, med: r.med, hi: r.hi, det: r.det, nws: r.nws, level: r.level }];
  trip.latest = { on: today, at: now, level: b.level, title: b.title, lines: b.lines };
  trip.updated = now; trip.lastRun = today;
  log(`${b.title}\n${b.lines.map(l => "  " + l).join("\n")}`);
  if (today >= TRIP.decideFrom && (trip.lastSent !== today || force)) {
    if (await notify({ title: b.title, body: b.lines.join("\n"), tags: final ? "alarm_clock,snowflake" : b.level >= 2 ? "snowflake,warning" : "snowflake", priority: final || b.level >= 2 ? 4 : null, click: "https://wackywombacl.github.io/weather-compare/#trip" }, log)) { trip.lastSent = today; if (final) trip.lastFinal = today; }
  } else if (today < TRIP.decideFrom) log(`  Phone updates start ${TRIP.decideFrom}.`);
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, JSON.stringify(trip) + "\n");
  return trip;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  setRequestInit({ headers: { "User-Agent": `weather-compare/1.0 (github.com/${process.env.GITHUB_REPOSITORY || "personal"})` } });
  const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
  run({ dataDir, force: process.env.FORCE === "true" }).catch(e => { console.error(e); process.exit(1); });
}
