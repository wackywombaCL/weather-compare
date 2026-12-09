// Feels-like math (src/feels.js) against the National Weather Service tables.
import assert from "node:assert/strict";
import { windChill, heatIndex, feelsLike } from "../src/feels.js";
let n = 0;
const check = (name, fn) => { fn(); n++; console.log("  ✓ " + name); };
check("wind chill matches the NWS chart", () => {
  assert.equal(Math.round(windChill(40, 10)), 34);
  assert.equal(Math.round(windChill(30, 20)), 17);
  assert.equal(Math.round(windChill(0, 15)), -19);
  assert.equal(windChill(55, 20), null);
  assert.equal(windChill(40, 2), null);
});
check("heat index matches the NWS chart", () => {
  assert.equal(Math.round(heatIndex(90, 60)), 100);
  assert.equal(Math.round(heatIndex(96, 50)), 108);
  assert.equal(heatIndex(75, 90), null);
});
check("feels like picks the right effect", () => {
  assert.deepEqual(feelsLike(65, 15, 50), { v: 65, kind: null });
  assert.equal(feelsLike(45, 12, 80).kind, "chill");
  assert.equal(feelsLike(95, 5, 45).kind, "heat");
  assert.deepEqual(feelsLike(45, null, 80), { v: 45, kind: null });
  assert.equal(feelsLike(null, 5, 5).v, null);
});
console.log(`All ${n} feels-like checks passed.`);
