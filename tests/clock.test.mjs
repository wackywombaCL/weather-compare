// The Worker's clock starts the right GitHub jobs at the right times (UTC).
import assert from "node:assert/strict";
import { dueJobs } from "../worker/index.js";
const at = s => dueJobs(new Date(s));
assert.deepEqual(at("2026-12-12T14:05:00Z"), ["lightning.yml", "daily.yml"], "6am PST forecast");
assert.deepEqual(at("2026-12-22T17:30:00Z"), ["lightning.yml", "trip.yml"], "9:30am PST trip update");
assert.deepEqual(at("2026-12-27T15:30:00Z"), ["lightning.yml", "trip.yml"], "7:30am PST pre-drive update");
assert.deepEqual(at("2026-12-27T00:00:00Z"), ["lightning.yml"], "no more Tahoe final call");
assert.ok(at("2026-12-12T09:40:30Z").includes("widget.yml"), "widget at :40 (late tick)");
assert.ok(at("2026-12-12T09:22:00Z").length === 1, "nothing extra at minute 22");
assert.ok(at("2026-12-12T08:15:00Z").includes("nfl.yml") && !at("2026-12-12T09:15:00Z").includes("nfl.yml"), "NFL every 2 hours");
assert.ok(at("2026-12-15T08:35:00Z").includes("nfl.yml"), "Tuesday roll-over");
assert.ok(at("2026-12-12T03:45:00Z").includes("stadiums.yml"), "stadiums hourly");
console.log("✓ clock schedule");
