// Trip tab helpers (src/trip.js): Caltrans feed parsing and the drive outlook.
import assert from "node:assert/strict";
import { parseChain, roadChain, ROADS, parseSigns, parseClosures, parseRoadText, textLevel, pacific, dayWeather, driveOutlook, tripDays, chainRank, snowOdds, snowWindows, dayCall, tripCall, watchDays, driveTimes, hourLabel, TRIP } from "../src/trip.js";
import { chainAlert } from "../scripts/roads.mjs";
import { buildBrief } from "../scripts/tripbrief.mjs";
let n = 0;
const check = (name, fn) => { fn(); n++; console.log("  ✓ " + name); };
const cc = (route, name, lon, status, dir = "East", lat = 38.8) => ({ cc: { inService: "true", recordTimestamp: { recordDate: "2026-12-29", recordTime: "07:00:00" },
  location: { route, locationName: name, nearbyPlace: "x", longitude: String(lon), latitude: String(lat), elevation: "6158", direction: dir },
  statusData: { status, statusDescription: "desc", statusTimestamp: { statusDate: "2026-12-29", statusTime: "05:56:00" } } } });
check("Pacific timestamps", () => {
  assert.equal(pacific("2026-12-29", "05:56:00"), Date.parse("2026-12-29T13:56:00Z"));
  assert.equal(pacific("2026-07-01", "12:00:00"), Date.parse("2026-07-01T19:00:00Z"));
  assert.equal(pacific("", ""), null);
});
check("chain controls by road", () => {
  const pts = parseChain({ data: [cc("US-50", "Twin Bridges", -120.12, "R-2"), cc("US-50", "Twin Bridges", -120.12, "R-2"), cc("US-50", "Meyers", -120.02, "R-1", "West"), cc("US-50", "Placerville", -120.76, "R-0"),
    cc("I-80", "Kingvale", -120.4, "R-0"), cc("SR-89", "Truckee", -120.2, "R-3", "South", 39.3), cc("SR-89", "Luther Pass", -119.94, "R-0", "North", 38.79)] });
  const [us50, sr89, i80] = ROADS.slice(0, 3).map(r => roadChain(r, pts));
  assert.equal(us50.worst, "R-2"); assert.equal(us50.active.length, 2); assert.equal(us50.n, 3);
  assert.equal(us50.active[0].at, Date.parse("2026-12-29T13:56:00Z"));
  assert.equal(sr89.worst, "R-0");            // the Truckee checkpoint is outside the South Lake stretch
  assert.equal(i80.rank, 0);
  assert.equal(chainRank("R-3"), 3); assert.equal(chainRank("Closed"), 2);
});
check("signs and closures", () => {
  const signs = parseSigns({ data: [{ cms: { inService: "True", location: { route: "US-50", locationName: "a", longitude: "-120.5", latitude: "38.7", direction: "East" }, message: { messageTimestamp: { messageDate: "2026-12-29", messageTime: "06:00:00" }, phase1: { phase1Line1: "CHAINS REQUIRED", phase1Line2: "8 MILES AHEAD", phase1Line3: "" }, phase2: { phase2Line1: "", phase2Line2: "", phase2Line3: "" } } } },
    { cms: { inService: "True", location: { route: "US-50", locationName: "b", longitude: "-120.6", latitude: "38.7", direction: "East" }, message: { phase1: { phase1Line1: "", phase1Line2: "", phase1Line3: "" }, phase2: {} } } }] });
  assert.equal(signs.length, 1); assert.deepEqual(signs[0].lines, ["CHAINS REQUIRED 8 MILES AHEAD"]);
  const lcs = (start, end, kind = "Full", facility = "Mainline") => ({ lcs: { location: { travelFlowDirection: "East", begin: { beginRoute: "US-50", beginLocationName: "A", beginNearbyPlace: "Kyburz", beginLongitude: "-120.3", beginLatitude: "38.77" }, end: { endLocationName: "B" } },
    closure: { facility, typeOfClosure: kind, typeOfWork: "Drainage Work", lanesClosed: "1", totalExistingLanes: "2", estimatedDelay: "10", closureTimestamp: { closureStartEpoch: String(start), closureEndEpoch: String(end), isClosureEndIndefinite: "false" } } } });
  const got = parseClosures({ data: [lcs(1000, 2000), lcs(1000, 2000), lcs(5000, 6000), lcs(1000, 2000, "Lane", "On Ramp")] }, { from: 500e3, to: 3000e3 });
  assert.equal(got.length, 1); assert.equal(got[0].delay, 10); assert.equal(got[0].kind, "Full");
});
check("Caltrans conditions page", () => {
  const html = `<p><em>This highway information is the latest reported as of Tuesday, December 29th, 2026 at 6:12 AM.</em></p><h3>US 50</h3>
<p>
<strong>[IN THE SACRAMENTO VALLEY & THE LAKE TAHOE BASIN]</strong><br />
Chains or snow tires are required from Twin Bridges to Meyers (El Dorado Co) 
</p>
<p>
Is closed from Echo Summit to Meyers - Due to snow 
</p>
<p>
<strong>[CAPITAL CITY FREEWAY]</strong><br />
No traffic restrictions are reported for this area. 
</p>
<hr />`;
  const t = parseRoadText(html);
  assert.equal(t.asOf, "Tuesday, December 29th, 2026 at 6:12 AM");
  assert.equal(t.sections.length, 2); assert.equal(t.sections[0].items.length, 2);
  assert.deepEqual(t.sections[0].items.map(textLevel), [2, 3]);
  assert.equal(textLevel(t.sections[1].items[0]), 0);
});
check("drive outlook", () => {
  const hours = (temp, snow, precip, gust) => Array.from({ length: 24 }, (_, i) => ({ t: i, temp: temp + (i % 12), snow, precip, gust, fzl: 6000 }));
  const dry = dayWeather(hours(25, 0, 0, 10), 7382), light = dayWeather(hours(25, 0.02, 0.002, 10), 7382), snowy = dayWeather(hours(20, 0.15, 0.015, 20), 7382), storm = dayWeather(hours(18, 0.5, 0.05, 50), 7382);
  assert.equal(driveOutlook(dry, dry).level, 0);
  assert.equal(driveOutlook(light, dry).level, 1);
  assert.equal(driveOutlook(snowy, dry).level, 2);
  assert.equal(driveOutlook(storm, snowy).level, 3);
  assert.equal(driveOutlook(dry, dry, snowy).level, 1);     // dry day after a snowy one
  assert.equal(driveOutlook(null, dry), null);
  assert.equal(dayWeather(hours(20, 0, 0, 5).slice(0, 5), 100), null);
  assert.deepEqual(tripDays({ depart: "2026-12-29", ret: "2026-12-31" }), ["2026-12-29", "2026-12-30", "2026-12-31"]);
});
check("snow chances from the ensemble", () => {
  const t0 = Date.parse("2026-12-29T08:00:00Z") / 1000, time = Array.from({ length: 48 }, (_, i) => t0 + i * 3600), hourly = { time };
  // 10 members: 4 bring 0.2 in an hour for 24 hours on the 29th (4.8 in), 6 bring nothing; one of the 6 has 1.2 in.
  for (let m = 1; m <= 10; m++) hourly[`snowfall_member${String(m).padStart(2, "0")}_x`] = time.map((_, i) => i < 24 ? (m <= 4 ? 0.2 : m === 5 ? 0.05 : 0) : 0);
  const o = snowOdds({ hourly, hourly_units: { time: "unixtime", snowfall_x: "inch" } });
  assert.equal(o["2026-12-29"].n, 10); assert.equal(o["2026-12-29"].p2, 40); assert.equal(o["2026-12-29"].p1, 50); assert.equal(o["2026-12-29"].p6, 0);
  assert.equal(o["2026-12-30"].p2, 0);
  assert.deepEqual(snowWindows([{ t: 0, snow: 0.1 }, { t: 3600e3, snow: 0.2 }, { t: 5 * 3600e3, snow: 0 }, { t: 9 * 3600e3, snow: 0.3 }]).map(w => [w[0], w[1]]), [[0, 7200e3], [9 * 3600e3, 10 * 3600e3]]);
});
check("go or no-go", () => {
  assert.equal(dayCall({ odds: { p2: 5 }, det: 0, nws: 0 }).level, 0);
  assert.equal(dayCall({ odds: { p2: 20 }, det: 0 }).level, 1);
  assert.equal(dayCall({ odds: { p2: 5 }, det: 0, before: 3 }).level, 1);
  assert.equal(dayCall({ odds: { p2: 40 }, det: 0.3 }).level, 2);
  assert.equal(dayCall({ odds: { p2: 10 }, nws: 2.5 }).level, 2);
  assert.equal(dayCall({ odds: { p2: 70 } }).level, 3);
  assert.equal(dayCall({ det: 7 }).level, 3);
  assert.equal(dayCall({}), null);
  assert.equal(tripCall({ [TRIP.depart]: { level: 1 }, [TRIP.ret]: { level: 2 }, "2026-12-30": { level: 3 } }).level, 2);
  assert.equal(tripCall({}), null);
  assert.deepEqual(watchDays({ depart: "2026-12-29", ret: "2026-12-31" }), ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"]);
  const up = driveTimes(0), back = driveTimes(0, true);
  assert.equal(up[0].w.id, "napa"); assert.equal(up.find(x => x.w.id === "echo").at, 165 * 60e3);
  assert.equal(hourLabel(11), "11am"); assert.equal(hourLabel(10.5), "10:30am"); assert.equal(hourLabel(16), "4pm");
  assert.equal(back[0].w.id, "slt"); assert.equal(back[0].at, 0); assert.equal(back.at(-1).at, 182 * 60e3);
});
check("chain-control alerts fire once per change, only around the trip", () => {
  const on = { worst: "R-2", rank: 2, active: [{ status: "R-2", dir: "East", name: "Twin Bridges" }] }, off = { worst: "R-0", rank: 0, active: [] }, st = {};
  assert.equal(chainAlert({}, on, [], "2026-12-20"), null);
  assert.equal(chainAlert(st, off, [], "2026-12-27"), null);
  assert.match(chainAlert(st, on, [], "2026-12-28").title, /R-2/);
  assert.equal(chainAlert(st, on, [], "2026-12-28"), null);
  assert.match(chainAlert(st, on, ["Is closed from Echo Summit to Meyers"], "2026-12-29").title, /closure/);
  assert.match(chainAlert(st, off, [], "2026-12-29").title, /lifted/);
});
check("morning update", () => {
  const hours = (k, snow) => Array.from({ length: 24 }, (_, i) => ({ t: Date.parse(k + "T08:00:00Z") + i * 3600e3, temp: 25 + (i % 12), snow: i >= 4 && i < 10 ? snow : 0, precip: 0, gust: 20 }));
  const by = { echo: [...hours("2026-12-28", 0), ...hours("2026-12-29", 0.5), ...hours("2026-12-30", 0), ...hours("2026-12-31", 0)] };
  by.slt = by.echo; by.twin = by.echo;
  const b = buildBrief({ wx: { by, sun: {} }, odds: { days: { "2026-12-29": { p1: 70, p2: 55, p6: 5, med: 2.5, hi: 5 }, "2026-12-31": { p1: 5, p2: 2, p6: 0, med: 0, hi: 0.2 } } }, nws: null,
    roads: { chain: { roads: [{ id: "us50", worst: "R-0", rank: 0, active: [] }] }, text: {} }, today: "2026-12-24" });
  assert.equal(b.level, 2); assert.match(b.title, /Leaning no-go - 5 days to go/);
  assert.equal(b.rows["2026-12-29"].det, 3); assert.equal(b.rows["2026-12-29"].chance, 55);
  assert.ok(b.lines.some(l => /55% chance of 2\+ in/.test(l) && /snow 4am–10am/.test(l)));
  assert.ok(b.lines.some(l => /Over the summit about 1:45pm/.test(l)));
  assert.ok(b.lines.some(l => /US-50 no chain controls/.test(l)));
  assert.ok(b.lines.some(l => /drive home, leaving 10:30am/.test(l)));
  assert.ok(b.lines.some(l => /Over the summit about 10:47am/.test(l)));
  const f = buildBrief({ wx: { by, sun: {} }, odds: null, nws: null, roads: null, today: "2026-12-26", final: true });
  assert.match(f.title, /FINAL CALL/); assert.match(f.lines[0], /free cancellation ends at midnight on the 27th/); assert.match(f.lines[0], /lean toward cancelling/);
});
console.log(`All ${n} trip checks passed.`);
