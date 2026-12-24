// Road conditions for the Trip tab → data/roads.json. Runs with the widget job every half hour.
//
// Caltrans' written highway conditions (one page per highway), I-15's chain controls over
// Mountain Pass, electronic signs and planned closures on the route. The page reads only this
// file for most of it (Caltrans' text pages don't allow browsers to read them directly, and the
// closure feeds are very large).
import { writeFile, mkdir, readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { TRIP, ROADS, WAYPOINTS, DEST, CHAIN, CLOSURE_FEEDS, SLOGAN, DRIVE_ALERT, pacDay, driveDays, routeItems, onRoute, ccUrl, cmsUrl, lcsUrl, roadTextUrl, parseChain, parseSigns, parseClosures, parseRoadText, roadChain } from "../src/trip.js";
import { notify } from "./ntfy.mjs";

const UA = { "User-Agent": `weather-compare/1.0 (github.com/${process.env.GITHUB_REPOSITORY || "personal"})` };
async function get(url, kind = "json", tries = 3) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(60000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return kind === "json" ? await r.json() : await r.text();
    } catch (e) { err = e; await new Promise(res => setTimeout(res, 1500 * (i + 1))); }
  }
  throw err;
}
const CLICK = "https://wackywombacl.github.io/weather-compare/#trip";

// Phone alert when the road picture on the route changes: a closure appears or clears, or
// I-15's chain controls go up, change or lift. Sent from TRIP.alertFrom through the drive home.
// `st` is remembered in roads.json so each change is sent once.
export function roadAlert(st, closedItems, i15, today, t = TRIP) {
  if (today < t.alertFrom || today > t.ret) return null;
  const sig = `${i15?.worst || "R-0"}|${closedItems.map(x => x.t).sort().join("|")}`, was = st.road;
  st.road = sig;
  if (was === sig || (was == null && sig === "R-0|")) return null;
  const chain = i15?.rank ? `I-15 chain controls ${i15.worst}: ${[...new Set(i15.active.map(p => `${p.dir.toLowerCase()}bound ${p.name}`))].join(", ")}. ${CHAIN[i15.worst]?.plain || ""}` : "";
  if (closedItems.length) return { title: "Closure on your Vegas route", body: closedItems.map(x => `${x.road}: ${x.t}`).join("\n") + (chain ? "\n" + chain : ""), tags: "no_entry", priority: 5 };
  if (chain) return { title: `I-15 chain controls: ${i15.worst}`, body: chain, tags: "chains,snowflake", priority: 4 };
  return { title: "Vegas route: all clear again", body: "No closures or chain controls reported on the route now.", tags: "white_check_mark" };
}

// New National Weather Service alerts that matter for the drive: along the whole route on a
// driving day and the day before; at the destination on the days there.
export function alertPoints(today, t = TRIP) {
  const prev = k => new Date(Date.parse(k + "T12:00:00Z") - 864e5).toISOString().slice(0, 10);
  const drive = driveDays(t).some(k => k === today || prev(k) === today);
  return drive ? WAYPOINTS : today >= t.depart && today <= t.ret ? [DEST] : [];
}
async function weatherAlerts(st, today, log, t = TRIP) {
  if (today < t.alertFrom || today > t.ret) return;
  st.nws ||= {};
  const found = new Map();
  for (const w of alertPoints(today)) {
    let j;
    try { j = await get(`https://api.weather.gov/alerts/active?point=${w.lat},${w.lon}`, "json", 2); } catch (e) { log(`  alerts ${w.id}: ${e.message}`); continue; }
    for (const f of j.features || []) {
      const p = f.properties;
      if (!p?.id || st.nws[p.id] || !DRIVE_ALERT(p.event)) continue;
      const a = found.get(p.id) || found.set(p.id, { p, places: [] }).get(p.id);
      a.places.push(w.name.replace(/ \(.*\)$/, ""));
    }
  }
  for (const [id, { p, places }] of found) {
    st.nws[id] = Date.now();
    await notify({ title: `${p.event}: ${places.slice(0, 3).join(", ")}${places.length > 3 ? " +" + (places.length - 3) : ""}`, body: [p.headline, (p.parameters?.NWSheadline || [])[0]].filter(Boolean).join("\n") || p.event, tags: "warning", priority: /Warning/.test(p.event) ? 4 : null, click: CLICK }, log);
  }
  for (const k of Object.keys(st.nws)) if (Date.now() - st.nws[k] > 10 * 864e5) delete st.nws[k];
}

export async function run({ dataDir, now = Date.now(), log = console.log } = {}) {
  const file = path.join(dataDir, "roads.json");
  let old = {};
  try { old = JSON.parse(await readFile(file, "utf8")); } catch {}
  if (old.trip !== TRIP.id) old = {};                     // a new trip: start fresh
  const out = { trip: TRIP.id, updated: now, text: old.text || {}, chain: old.chain || null, signs: old.signs || null, closures: old.closures || null, alerts: old.alerts || {}, errors: [] };
  const fail = (what, e) => { out.errors.push(`${what}: ${e.message}`); log(`  ${what}: ${e.message}`); };

  // Written highway conditions, one page per highway.
  for (const r of ROADS) {
    try {
      const t = parseRoadText(await get(roadTextUrl(r.hwy), "text"));
      if (!t.sections.length) throw new Error("no conditions found on the page");
      out.text[r.hwy] = { ...t, fetched: now };
    } catch (e) { fail(`highway ${r.hwy} conditions`, e); }
  }
  // Chain controls: I-15 over Mountain Pass.
  try {
    const points = {};
    for (const d of [...new Set(ROADS.filter(r => r.district).map(r => r.district))]) points[d] = parseChain(await get(ccUrl(d)));
    out.chain = { at: now, roads: ROADS.filter(r => r.district).map(r => roadChain(r, points[r.district])) };
  } catch (e) { fail("chain controls", e); }
  // Electronic signs on the route.
  const signs = [];
  for (const d of [10, 6, 8]) { try { signs.push(...parseSigns(await get(cmsUrl(d)), onRoute)); } catch (e) { fail(`signs (district ${d})`, e); } }
  // Real messages only (no safety slogans), each message once per highway.
  const seenMsg = new Set(), news = signs.filter(x => !x.lines.some(l => SLOGAN.test(l))).filter(x => { const k = x.route + "|" + x.lines.join("/"); return seenMsg.has(k) ? false : (seenMsg.add(k), true); });
  if (signs.length || !out.errors.some(x => x.startsWith("signs"))) out.signs = { at: now, list: news.sort((a, b) => a.lon - b.lon) };
  // Planned closures on the route: the next two days, and the two driving days.
  const day = 864e5, soon = [], trip = [];
  for (const d of CLOSURE_FEEDS) {
    try {
      const feed = await get(lcsUrl(d));
      soon.push(...parseClosures(feed, { pick: onRoute, from: now, to: now + 2 * day }));
      for (const k of driveDays()) { const from = Date.parse(k + "T08:00:00Z"); if (now < from + day) trip.push(...parseClosures(feed, { pick: onRoute, from: Math.max(now, from), to: from + day })); }
    } catch (e) { fail(`planned closures (district ${d})`, e); }
  }
  const uniq = a => { const s = new Set(); return a.filter(x => { const k = `${x.from}|${x.to}|${x.kind}|${x.start}`; return s.has(k) ? false : (s.add(k), true); }).sort((a, b) => a.start - b.start); };
  out.closures = { at: now, soon: uniq(soon), trip: uniq(trip) };

  // Phone alerts (only around the trip).
  const today = pacDay(now);
  if (ROADS.every(r => out.text[r.hwy]?.fetched === now)) {
    const closed = ROADS.flatMap(r => routeItems(r, out.text[r.hwy]).filter(x => x.lvl === 3).map(x => ({ road: r.name, t: x.t })));
    const a = roadAlert(out.alerts, closed, out.chain?.at === now ? out.chain.roads.find(r => r.id === "i15") : null, today);
    if (a) await notify({ ...a, click: CLICK }, log);
  }
  try { await weatherAlerts(out.alerts, today, log); } catch (e) { fail("weather alerts", e); }

  if (!out.errors.length) delete out.errors;
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, JSON.stringify(out) + "\n");
  const n = ROADS.map(r => `${r.name} ${routeItems(r, out.text[r.hwy]).length}`).join(", ");
  log(`Roads: reports on the route ${n}; I-15 chains ${out.chain?.roads?.[0]?.worst || "unavailable"}; ${out.signs?.list.length ?? "?"} signs; ${out.closures.soon.length} closures soon, ${out.closures.trip.length} on driving days`);
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
  run({ dataDir }).catch(e => { console.error(e); process.exit(1); });
}
