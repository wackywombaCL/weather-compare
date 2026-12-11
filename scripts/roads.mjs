// Road conditions for the Trip tab → data/roads.json. Runs with the widget job every half hour.
//
// The page reads Caltrans' chain-control and sign feeds itself (they allow it), so those are
// saved here only as a fallback. Two things the page cannot fetch come only from this file:
// Caltrans' written highway conditions, and the planned closures (a very large feed).
import { writeFile, mkdir, readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { TRIP, ROADS, WAYPOINTS, CHAIN, pacDay, textLevel, ccUrl, cmsUrl, lcsUrl, roadTextUrl, parseChain, parseSigns, parseClosures, parseRoadText, roadChain } from "../src/trip.js";
import { notify } from "./ntfy.mjs";

const UA = { "User-Agent": `weather-compare/1.0 (github.com/${process.env.GITHUB_REPOSITORY || "personal"})` };
async function get(url, kind = "json", tries = 3) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(45000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return kind === "json" ? await r.json() : await r.text();
    } catch (e) { err = e; await new Promise(res => setTimeout(res, 1500 * (i + 1))); }
  }
  throw err;
}
const CLICK = "https://wackywombacl.github.io/weather-compare/#trip";
// Phone alerts around the trip:
//  - chain controls or a closure on US-50 going up, changing or lifting (two days before leaving → the drive home)
//  - a new winter weather alert from the National Weather Service on the mountain stretch (a week before → the drive home)
// `st` is remembered in roads.json so each change is sent once.
export function chainAlert(st, us50, closedItems, today, t = TRIP) {
  if (today < t.alertFrom || today > t.ret || !us50) return null;
  const sig = `${us50.worst}|${closedItems.length ? "closed" : ""}`, was = st.chain;
  st.chain = sig;
  if (was === sig || (was == null && sig === "R-0|")) return null;
  const where = us50.active.map(p => `${p.status} ${p.dir.toLowerCase()}bound at ${p.name}`).join("\n");
  if (closedItems.length) return { title: "US-50 closure", body: closedItems.join("\n") + (where ? "\n" + where : ""), tags: "no_entry", priority: 5 };
  if (!us50.rank) return { title: "US-50: chain controls lifted", body: "No chain controls on US-50 now.", tags: "white_check_mark" };
  return { title: `US-50 chain controls: ${us50.worst}`, body: `${where}\n${CHAIN[us50.worst]?.plain || us50.active[0]?.text || ""}`, tags: "chains,snowflake", priority: 4 };
}
async function winterAlerts(st, today, log, t = TRIP) {
  if (today < t.decideFrom || today > t.ret) return;
  st.nws ||= {};
  for (const id of ["pollock", "echo", "slt"]) {
    const w = WAYPOINTS.find(x => x.id === id);
    let j;
    try { j = await get(`https://api.weather.gov/alerts/active?point=${w.lat},${w.lon}`, "json", 2); } catch (e) { log(`  alerts ${id}: ${e.message}`); continue; }
    for (const f of j.features || []) {
      const p = f.properties;
      if (!p?.id || st.nws[p.id] || !/Winter|Snow|Blizzard|Ice Storm|Avalanche/i.test(p.event || "")) continue;
      st.nws[p.id] = Date.now();
      await notify({ title: `${p.event}: ${w.name} area`, body: [p.headline, (p.parameters?.NWSheadline || [])[0]].filter(Boolean).join("\n") || p.event, tags: "warning,snowflake", priority: /Warning/.test(p.event) ? 4 : null, click: CLICK }, log);
    }
  }
  for (const k of Object.keys(st.nws)) if (Date.now() - st.nws[k] > 10 * 864e5) delete st.nws[k];
}

// US-50 from Placerville up, where a closure can't be driven around.
const mountain50 = l => l.route === "US-50" && l.lon > -120.85;

export async function run({ dataDir, now = Date.now(), log = console.log } = {}) {
  const file = path.join(dataDir, "roads.json");
  let old = {};
  try { old = JSON.parse(await readFile(file, "utf8")); } catch {}
  const out = { updated: now, text: old.text || {}, chain: old.chain || null, signs: old.signs || null, closures: old.closures || null, alerts: old.alerts || {}, errors: [] };
  const fail = (what, e) => { out.errors.push(`${what}: ${e.message}`); log(`  ${what}: ${e.message}`); };

  // Written highway conditions, one page per highway.
  for (const r of ROADS) {
    try {
      const t = parseRoadText(await get(roadTextUrl(r.hwy), "text"));
      if (!t.sections.length) throw new Error("no conditions found on the page");
      out.text[r.hwy] = { ...t, fetched: now };
    } catch (e) { fail(`highway ${r.hwy} conditions`, e); }
  }
  // Chain controls (fallback copy), by district.
  try {
    const points = {};
    for (const d of [...new Set(ROADS.map(r => r.district))]) points[d] = parseChain(await get(ccUrl(d)));
    out.chain = { at: now, roads: ROADS.map(r => roadChain(r, points[r.district])) };
  } catch (e) { fail("chain controls", e); }
  try { out.signs = { at: now, list: parseSigns(await get(cmsUrl(3)), s => s.route === "US-50" || (s.route === "SR-89" && s.lat < 39)) }; }
  catch (e) { fail("signs", e); }
  // Planned closures on the mountain stretch of US-50: the next two days and the trip itself.
  try {
    const feed = await get(lcsUrl(3));
    const day = 864e5, tripFrom = Date.parse(TRIP.depart + "T08:00:00Z"), tripTo = Date.parse(TRIP.ret + "T08:00:00Z") + day;
    const soon = parseClosures(feed, { pick: mountain50, from: now, to: now + 2 * day });
    const trip = now < tripTo ? parseClosures(feed, { pick: mountain50, from: Math.max(now, tripFrom), to: tripTo }) : [];
    out.closures = { at: now, soon, trip };
  } catch (e) { fail("planned closures", e); }

  // Phone alerts (only around the trip; see chainAlert).
  const today = pacDay(now), fresh = out.chain?.at === now && out.text["50"]?.fetched === now;
  if (fresh) {
    const closed = (out.text["50"].sections || []).flatMap(s => s.items).filter(i => textLevel(i) === 3);
    const a = chainAlert(out.alerts, out.chain.roads.find(r => r.id === "us50"), closed, today);
    if (a) await notify({ ...a, click: CLICK }, log);
  }
  try { await winterAlerts(out.alerts, today, log); } catch (e) { fail("weather alerts", e); }

  if (!out.errors.length) delete out.errors;
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, JSON.stringify(out) + "\n");
  const c = out.chain?.roads?.map(r => `${r.id} ${r.worst}`).join(", ");
  log(`Roads: ${Object.keys(out.text).length} highways' conditions, chain controls ${c || "unavailable"}, ${out.closures?.soon.length ?? "?"} closures soon, ${out.closures?.trip.length ?? "?"} on trip days`);
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
  run({ dataDir }).catch(e => { console.error(e); process.exit(1); });
}
