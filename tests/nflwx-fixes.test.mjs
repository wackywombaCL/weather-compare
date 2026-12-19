// Fog units, duplicate GFS copy, venue names, daylight-saving gap.
import assert from "node:assert/strict";
import { flagsFor, dropDuplicateModels, unpackGameRows, gameWeather, H } from "../src/nflwx.js";
import { findStadium } from "../src/stadiums.js";
import { localHourStart } from "../src/sources.js";

// Fog: visibility is in feet. 15 miles (79,200 ft) is clear; 2,000 ft is fog; 1,000 ft is dense fog.
const hr = vis => ({ temp: 50, feels: 50, qpf: 0, snow: 0, wind: 5, gust: 8, wdir: 0, code: 3, vis });
const fog = v => flagsFor([hr(v)], []).filter(f => f.ic === "🌫️").map(f => f.lvl);
assert.deepEqual(fog(79199.5), []);
assert.deepEqual(fog(2000), ["note"]);
assert.deepEqual(fog(1000), ["sig"]);

// best_match identical to GFS is dropped; a different one (games abroad) is kept.
const rows = (k = 0) => Array.from({ length: 30 }, (_, i) => [i * H, { temp: 40 + i + k, wind: 5, qpf: 0 }]);
assert.ok(!dropDuplicateModels({ best_match: rows(), gfs_seamless: rows(), ecmwf_ifs025: rows(1) }).best_match);
assert.ok(dropDuplicateModels({ best_match: rows(1), gfs_seamless: rows() }).best_match);
assert.ok(dropDuplicateModels({ best_match: rows() }).best_match);
// Saved game rows go through the same check, and the main line falls back to GFS.
const col = (k = 0) => ({ t0: 0, temp: rows(k).map(([, h]) => h.temp), wind: rows().map(() => 5), qpf: rows().map(() => 0) });
const wx = unpackGameRows({ tz: "UTC", models: { best_match: col(), gfs_seamless: col(), ecmwf_ifs025: col(3) } });
assert.deepEqual(Object.keys(wx.models).sort(), ["ecmwf_ifs025", "gfs_seamless"]);
assert.equal(gameWeather(wx, 10 * H).win[1].temp, 50);

// ESPN's older venue names.
assert.equal(findStadium("Reliant Stadium")?.name, "NRG Stadium");
assert.equal(findStadium("FC Bayern Munich Stadium")?.name, "Allianz Arena");

// 2am on the March clock change doesn't exist: use 3am.
assert.equal(new Date(localHourStart("2027-03-14", 2, "America/Los_Angeles")).toISOString(), "2027-03-14T10:00:00.000Z");
assert.equal(new Date(localHourStart("2027-03-14", 1, "America/Los_Angeles")).toISOString(), "2027-03-14T09:00:00.000Z");
console.log("nflwx fixes: ok");
