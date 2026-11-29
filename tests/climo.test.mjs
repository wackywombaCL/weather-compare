// Climate math (src/climo.js) and the ACIS value parser (scripts/climate.mjs).
import assert from "node:assert/strict";
import { monthStats, seasonStats, normalFor, recordFor, monthsWith, aqiBand, airMonth, seasonStart } from "../src/climo.js";
import { val } from "../scripts/climate.mjs";

let n = 0;
const check = (name, fn) => { fn(); n++; console.log("  ✓ " + name); };
const normals = {}, days = {};
for (let m = 1; m <= 12; m++) for (let d = 1; d <= 31; d++) normals[`${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`] = [60, 40, m >= 10 || m <= 4 ? 0.1 : 0];
// November 2026 through the 10th: every day 4° warm on highs, 1° cold on lows; 1" on the 3rd, a trace day, the 5th missing.
for (let d = 1; d <= 10; d++) if (d !== 5) days[`2026-11-${String(d).padStart(2, "0")}`] = [64 + (d === 7 ? 6 : 0), 39 - (d === 2 ? 5 : 0), d === 3 ? 1 : 0];
for (let d = 1; d <= 31; d++) days[`2026-10-${String(d).padStart(2, "0")}`] = [70, 50, d === 20 ? 0.5 : 0];
days["2025-11-10"] = [60, 40, 2.25];
const c = { days, normals, records: { "11-03": [85, 1990, 28, 2001, 2.5, 1983] }, air: { "2026-11-01": [42, 5], "2026-11-02": [61, 14], "2026-11-03": [160, 70], "2026-10-31": [30, 3] } };

check("ACIS values: missing, trace and flagged totals", () => {
  assert.equal(val("M"), null); assert.equal(val("T"), 0); assert.equal(val("0.50A"), 0.5); assert.equal(val("71"), 71); assert.equal(val("S"), null);
});
check("a month so far against normal", () => {
  const m = monthStats(c, "2026-11");
  assert.equal(m.days, 9); assert.equal(m.last, "2026-11-10"); assert.equal(m.complete, false); assert.equal(m.missing, 1);
  assert.ok(Math.abs(m.depHi - (4 + 6 / 9)) < 1e-9); assert.ok(Math.abs(m.depLo - (-1 - 5 / 9)) < 1e-9);
  assert.equal(m.rain, 1); assert.ok(Math.abs(m.rainNormal - 1.0) < 1e-9, "normal through the 10th"); assert.ok(Math.abs(m.rainPct - 100) < 1e-6);
  assert.ok(Math.abs(m.rainNormalMonth - 3.0) < 1e-9); assert.equal(m.rainDays, 1);
  assert.equal(m.warmest.date, "2026-11-07"); assert.equal(m.coldest.date, "2026-11-02"); assert.equal(m.wettest.date, "2026-11-03");
  assert.equal(monthStats(c, "2026-10").complete, true); assert.equal(monthStats(c, "2026-09"), null);
  assert.deepEqual(monthsWith(c), ["2025-11", "2026-10", "2026-11"]);
});
check("rain season total, normal to date and last season", () => {
  assert.equal(seasonStart("2026-11-29"), "2026-10-01"); assert.equal(seasonStart("2026-03-01"), "2025-10-01");
  const s = seasonStats(c, "2026-11-29");
  assert.equal(s.start, "2026-10-01"); assert.equal(s.last, "2026-11-10"); assert.equal(s.total, 1.5);
  assert.ok(Math.abs(s.normalToDate - 4.1) < 1e-9, "31 October days + 10 November days at 0.1"); assert.ok(Math.abs(s.pct - 100 * 1.5 / 4.1) < 1e-6);
  assert.equal(s.series.length, 365); assert.equal(s.series.at(-1).cum, null);
  assert.equal(s.prev.atDate, 2.25); assert.equal(s.label, "2026–27");
});
check("normals, records and air-quality bands", () => {
  assert.deepEqual(normalFor(c, "2026-11-03"), [60, 40, 0.1]); assert.equal(recordFor(c, "2030-11-03").hiYear, 1990); assert.equal(recordFor(c, "2030-11-04"), null);
  assert.equal(aqiBand(50).key, "good"); assert.equal(aqiBand(51).key, "moderate"); assert.equal(aqiBand(151).key, "unhealthy"); assert.equal(aqiBand(null), null);
  const a = airMonth(c, "2026-11");
  assert.equal(a.n, 3); assert.deepEqual(a.counts, { good: 1, moderate: 1, unhealthy: 1 }); assert.equal(a.worst.date, "2026-11-03");
});
console.log(`\nAll ${n} climate checks passed.`);
