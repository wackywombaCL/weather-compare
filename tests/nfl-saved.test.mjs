// Saved game forecasts: what the stadium job writes unpacks to the same hours the NFL tab uses.
import assert from "node:assert/strict";
import { gameRows } from "../scripts/stadiums.mjs";
import { unpackGameRows, gameWeather, H } from "../src/nflwx.js";

const kick = Date.UTC(2026, 11, 13, 18);
const t0 = kick - 80 * H;
const rows = Array.from({ length: 160 }, (_, i) => [t0 + i * H, { temp: 40 + i / 10, feels: 35.04, qpf: 0.0123, pop: 20, snow: 0, code: 3, wind: 9.96, gust: 18, wdir: 200, rh: 70, vis: 20000 }]);
const saved = JSON.parse(JSON.stringify({ tz: "America/New_York", models: gameRows({ gfs_seamless: rows, ecmwf_ifs025: rows, best: rows }, kick) }));
assert.deepEqual(Object.keys(saved.models), ["gfs_seamless", "ecmwf_ifs025"], "the blend isn't saved (it's rebuilt on the phone)");
const wx = unpackGameRows(saved);
const gw = gameWeather(wx, kick);
assert.equal(gw.win.filter(Boolean).length, 5, "all 5 game hours");
assert.equal(gw.before.filter(Boolean).length, 48, "the 48 hours before");
assert.equal(gw.win[1].temp, 48, "kickoff hour lines up");
assert.equal(gw.win[1].qpf, 0.01);
assert.equal(gw.win[1].wind, 10);
console.log("✓ saved game forecasts round-trip");
