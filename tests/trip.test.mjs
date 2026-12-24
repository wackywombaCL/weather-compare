// Trip tab helpers (src/trip.js): Caltrans feed parsing, the drive outlook, road alerts and the
// morning update.
import assert from "node:assert/strict";
import { parseChain, roadChain, ROADS, parseSigns, parseClosures, parseRoadText, textLevel, routeItems, onRoute, pacific, dayWeather, hourHazards, driveOutlook, driveTimes, tripDays, driveDays, chainRank, hourLabel, WAYPOINTS, TRIP, SLOGAN, DRIVE_ALERT } from "../src/trip.js";
import { roadAlert, alertPoints } from "../scripts/roads.mjs";
import { buildBrief, startOf } from "../scripts/tripbrief.mjs";
let n = 0;
const check = (name, fn) => { fn(); n++; console.log("  ✓ " + name); };
const cc = (route, name, lon, status, dir = "North", lat = 35.47) => ({ cc: { inService: "true", recordTimestamp: { recordDate: "2026-12-27", recordTime: "07:00:00" },
  location: { route, locationName: name, nearbyPlace: "x", longitude: String(lon), latitude: String(lat), elevation: "4730", direction: dir },
  statusData: { status, statusDescription: "desc", statusTimestamp: { statusDate: "2026-12-27", statusTime: "05:56:00" } } } });
const i15 = ROADS.find(r => r.id === "i15");

check("Pacific timestamps", () => {
  assert.equal(pacific("2026-12-29", "05:56:00"), Date.parse("2026-12-29T13:56:00Z"));
  assert.equal(pacific("2026-07-01", "12:00:00"), Date.parse("2026-07-01T19:00:00Z"));
  assert.equal(pacific("", ""), null);
});
check("I-15 chain controls (Mountain Pass, not Cajon)", () => {
  const pts = parseChain({ data: [cc("I-15", "Halloran Springs thru to State Line", -115.89, "R-1"), cc("I-15", "Halloran Springs thru to State Line", -115.89, "R-1"),
    cc("I-15", "Devore Jct. thru to Hesperia", -117.42, "R-2", "North", 34.3), cc("SR-18", "Big Bear", -117.2, "R-2", "East", 34.2)] });
  const r = roadChain(i15, pts);
  assert.equal(r.worst, "R-1"); assert.equal(r.n, 1); assert.equal(r.active.length, 1);   // Cajon (south of Barstow) left out
  assert.equal(r.active[0].at, Date.parse("2026-12-27T13:56:00Z"));
  assert.equal(chainRank("R-3"), 3); assert.equal(chainRank("Closed"), 2);
});
check("signs and closures on the route", () => {
  const sign = (route, lon, lat, l1, l2 = "") => ({ cms: { inService: "True", location: { route, locationName: "a", longitude: String(lon), latitude: String(lat), direction: "South" }, message: { messageTimestamp: { messageDate: "2026-12-27", messageTime: "06:00:00" }, phase1: { phase1Line1: l1, phase1Line2: l2, phase1Line3: "" }, phase2: { phase2Line1: "", phase2Line2: "", phase2Line3: "" } } } });
  const signs = parseSigns({ data: [sign("I-5", -119.5, 35.5, "I-5 GUSTY WINDS", "OVER SUMMIT"), sign("I-5", -121.3, 37.9, "DON&apos;T DUI"), sign("I-5", -118.7, 34.8, "GRAPEVINE CLOSED"), sign("US-101", -122, 38, "X")] }, onRoute);
  assert.deepEqual(signs.map(s => s.lines[0]), ["DON'T DUI", "I-5 GUSTY WINDS OVER SUMMIT"]);   // Grapevine (south of Hwy 58) and 101 are off the route
  assert.ok(SLOGAN.test(signs[0].lines[0]) && !SLOGAN.test(signs[1].lines[0]));
  assert.ok(onRoute({ route: "SR-58", lat: 35.12, lon: -118.41 }) && onRoute({ route: "I-15", lat: 35.47, lon: -115.5 }) && !onRoute({ route: "I-15", lat: 34.3, lon: -117.4 }));
  const lcs = (start, end, kind = "Full", facility = "Mainline", route = "SR-58", lon = -118.4, lat = 35.12) => ({ lcs: { location: { travelFlowDirection: "East", begin: { beginRoute: route, beginLocationName: "A", beginNearbyPlace: "Tehachapi", beginLongitude: String(lon), beginLatitude: String(lat) }, end: { endLocationName: "B" } },
    closure: { facility, typeOfClosure: kind, typeOfWork: "Paving", lanesClosed: "1", totalExistingLanes: "2", estimatedDelay: "10", closureTimestamp: { closureStartEpoch: String(start), closureEndEpoch: String(end), isClosureEndIndefinite: "false" } } } });
  const got = parseClosures({ data: [lcs(1000, 2000), lcs(1000, 2000), lcs(5000, 6000), lcs(1000, 2000, "Lane", "On Ramp"), lcs(1000, 2000, "Full", "Mainline", "I-15", -117.4, 34.3)] }, { pick: onRoute, from: 500e3, to: 3000e3 });
  assert.equal(got.length, 1); assert.equal(got[0].delay, 10); assert.equal(got[0].kind, "Full");
});
check("Caltrans conditions: only your stretch", () => {
  const html = `<p><em>This highway information is the latest reported as of Saturday, December 26th, 2026 at 6:12 AM.</em></p><h3>I 15</h3>
<p><strong>[IN THE SOUTHERN CALIFORNIA AREA]</strong><br />Is closed from Baker to the Nevada State Line (San Bernardino Co) - Due to snow</p>
<p>Southbound traffic is reduced to 2 lanes at the Jct of SR 138 (San Bernardino Co) - Due to a traffic collision</p>
<p>The southbound connector to I 805 (San Diego Co) is closed nightly - Due to construction</p>
<hr />`;
  const t = parseRoadText(html);
  assert.equal(t.asOf, "Saturday, December 26th, 2026 at 6:12 AM");
  const mine = routeItems(i15, t);
  assert.equal(mine.length, 1); assert.equal(mine[0].lvl, 3); assert.match(mine[0].t, /Baker/);
  const i5 = ROADS.find(r => r.id === "i5");
  assert.equal(routeItems(i5, { sections: [{ area: "C", items: ["A high wind advisory is in effect from Fort Tejon to the Jct of SR 99 (Kern Co)", "Lane closed near Coalinga (Fresno Co)", "No traffic restrictions are reported for this area."] }] }).length, 1);
  assert.equal(textLevel("Chains are required from X to Y"), 2);
});
// An hourly series at every stop: base weather plus overrides for particular stops.
const series = (t0, over = {}) => Object.fromEntries(WAYPOINTS.map(w => [w.id, Array.from({ length: 72 }, (_, i) => ({ t: t0 + i * 3600e3, temp: 50, precip: 0, snow: 0, pop: 0, code: 1, wind: 8, gust: 15, vis: 10, ...(over[w.id] || {}) }))]));
check("drive outlook: fog, wind, snow", () => {
  const t0 = startOf(TRIP.depart, 0), start = startOf(TRIP.depart, TRIP.departHour);
  assert.equal(start, Date.parse("2026-12-27T16:00:00Z"));
  const clear = driveOutlook(series(t0), start);
  assert.equal(clear.level, 0); assert.equal(clear.items.length, WAYPOINTS.length);
  assert.ok(clear.arrive > start + 9 * 3600e3 && clear.arrive < start + 10.5 * 3600e3, "arrive after ~9½ hours");
  const fog = driveOutlook(series(t0, { stockton: { vis: 0.1, code: 45 }, santanella: { vis: 0.6 } }), start);
  assert.equal(fog.level, 2); assert.match(fog.head, /fog near Stockton, Santa Nella/);
  const wind = driveOutlook(series(t0, { mojave: { gust: 58 }, tehachapi: { gust: 44 } }), start);
  assert.equal(wind.level, 2); assert.match(wind.head, /wind near/);
  assert.equal(driveOutlook(series(t0, { mtnpass: { snow: 0.8, precip: 0.08, temp: 28 } }), start).level, 3);
  assert.deepEqual(hourHazards({ temp: 30, snow: 0, precip: 0, gust: 10, vis: 10 }, { pass: true }).map(z => z.kind), ["ice"]);
  assert.equal(driveOutlook({}, start), null);
  // Coming home: Las Vegas first, Napa last.
  const back = driveTimes(startOf(TRIP.ret, TRIP.retHour), true);
  assert.equal(back[0].w.id, "vegas"); assert.equal(back.at(-1).w.id, "napa"); assert.ok(back[1].at > back[0].at);
  assert.deepEqual(tripDays(), ["2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30"]); assert.deepEqual(driveDays(), ["2026-12-27", "2026-12-30"]);
  assert.equal(hourLabel(6.5), "6:30am"); assert.equal(hourLabel(10), "10am");
  assert.equal(dayWeather(series(t0).napa.slice(0, 5)), null);
});
check("road alerts", () => {
  const st = {}, ok = { worst: "R-0", rank: 0, active: [] }, r1 = { worst: "R-1", rank: 1, active: [{ dir: "North", name: "Halloran Springs thru to State Line" }] };
  assert.equal(roadAlert(st, [], ok, "2026-12-24"), null);                       // before alerts start
  assert.equal(roadAlert(st, [], ok, "2026-12-26"), null);                       // first look, all clear: nothing to say
  assert.match(roadAlert(st, [], r1, "2026-12-26").title, /I-15 chain controls: R-1/);
  assert.equal(roadAlert(st, [], r1, "2026-12-26"), null);                       // same again: once only
  const c = roadAlert(st, [{ road: "Hwy 58", t: "Is closed from Tehachapi to Mojave" }], r1, "2026-12-27");
  assert.equal(c.priority, 5); assert.match(c.body, /Hwy 58: Is closed/);
  assert.match(roadAlert(st, [], ok, "2026-12-27").title, /all clear/);
  assert.equal(roadAlert(st, [], r1, "2026-12-31"), null);                       // after the trip
  assert.ok(DRIVE_ALERT("Dense Fog Advisory") && DRIVE_ALERT("High Wind Warning") && DRIVE_ALERT("Winter Storm Warning") && DRIVE_ALERT("Flood Advisory"));
  assert.ok(!DRIVE_ALERT("Freeze Warning") && !DRIVE_ALERT("Coastal Flood Warning") && !DRIVE_ALERT("Frost Advisory") && !DRIVE_ALERT("Small Craft Advisory"));
  assert.equal(alertPoints("2026-12-26").length, WAYPOINTS.length);              // day before leaving: the whole route
  assert.deepEqual(alertPoints("2026-12-28").map(w => w.id), ["vegas"]);         // in Vegas: just Vegas
  assert.equal(alertPoints("2026-12-29").length, WAYPOINTS.length);              // day before the drive home
});
check("morning update", () => {
  const t0 = startOf("2026-12-26", 0);
  const by = series(t0, { stockton: { vis: 0.15, code: 45 } });
  // 4 days of hours so both drives and the Vegas days are covered.
  for (const k of Object.keys(by)) by[k] = Array.from({ length: 24 * 6 }, (_, i) => ({ ...by[k][0], t: t0 + i * 3600e3 }));
  const wx = { by, sun: {} };
  const nws = { periods: [{ day: "2026-12-28", daytime: true, short: "Sunny", text: "Sunny, high 58." }] };
  const roads = { text: { "15": { sections: [{ area: "S", items: ["Is closed from Baker to the Nevada State Line (San Bernardino Co) - Due to snow"] }] } }, chain: { roads: [{ id: "i15", worst: "R-2", rank: 2, active: [{ name: "Halloran Springs" }] }] }, signs: { list: [] }, closures: { trip: [] } };
  const b = buildBrief({ wx, nws, roads, today: "2026-12-26" });
  assert.match(b.title, /^Vegas trip: closure on the route - leaving tomorrow/);
  assert.equal(b.level, 3);
  assert.match(b.lines[0], /^⚠️ Sun 27 \(drive there, leaving Napa 8am, arrive about \d/);
  assert.ok(b.lines.some(l => /^ {3}\d.* Stockton: dense fog/.test(l)), "fog with the time you'd be there");
  assert.ok(b.lines.some(l => /^⚠️ Wed 30 \(drive home, leaving Las Vegas 10am/.test(l)));
  assert.ok(b.lines.some(l => /^Las Vegas: .*Mon 28 50°\/50° sunny/.test(l)));
  assert.ok(b.lines.some(l => /^Roads now: CLOSED: I-15: Is closed from Baker/.test(l) && /I-15 chain controls R-2/.test(l)));
  const quiet = buildBrief({ wx: { by: series(t0), sun: {} }, nws: null, roads: { text: {}, chain: null }, today: "2026-12-27", pre: true });
  assert.match(quiet.title, /clear drive - leaving today/);
  assert.ok(quiet.lines.some(l => /no closures, chain controls or restrictions/.test(l)));
});
console.log(`All ${n} trip checks passed.`);
