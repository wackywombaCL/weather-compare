// Road conditions for the Trip tab → data/roads.json. Runs with the widget job every half hour.
//
// The page reads Caltrans' chain-control and sign feeds itself (they allow it), so those are
// saved here only as a fallback. Two things the page cannot fetch come only from this file:
// Caltrans' written highway conditions, and the planned closures (a very large feed).
import { writeFile, mkdir, readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { TRIP, ROADS, ccUrl, cmsUrl, lcsUrl, roadTextUrl, parseChain, parseSigns, parseClosures, parseRoadText, roadChain } from "../src/trip.js";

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
// US-50 from Placerville up, where a closure can't be driven around.
const mountain50 = l => l.route === "US-50" && l.lon > -120.85;

export async function run({ dataDir, now = Date.now(), log = console.log } = {}) {
  const file = path.join(dataDir, "roads.json");
  let old = {};
  try { old = JSON.parse(await readFile(file, "utf8")); } catch {}
  const out = { updated: now, text: old.text || {}, chain: old.chain || null, signs: old.signs || null, closures: old.closures || null, errors: [] };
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
