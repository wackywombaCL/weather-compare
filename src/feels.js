// "Feels like" temperature, the way the National Weather Service works it out:
// wind chill when it is cold and breezy, heat index when it is hot and humid, otherwise the air
// temperature itself. All temperatures °F, wind mph, humidity %.
const isNum = v => typeof v === "number" && Number.isFinite(v);

// NWS wind chill (2001 formula). Applies at 50°F or colder with wind of 3 mph or more.
export function windChill(t, wind) {
  if (!isNum(t) || !isNum(wind) || t > 50 || wind < 3) return null;
  const v = Math.pow(wind, 0.16);
  return Math.min(t, 35.74 + 0.6215 * t - 35.75 * v + 0.4275 * t * v);
}

// NWS heat index (Rothfusz regression with the standard adjustments). Applies at 80°F or warmer.
export function heatIndex(t, rh) {
  if (!isNum(t) || !isNum(rh) || t < 80) return null;
  let hi = -42.379 + 2.04901523 * t + 10.14333127 * rh - 0.22475541 * t * rh - 0.00683783 * t * t - 0.05481717 * rh * rh
    + 0.00122874 * t * t * rh + 0.00085282 * t * rh * rh - 0.00000199 * t * t * rh * rh;
  if (rh < 13 && t <= 112) hi -= ((13 - rh) / 4) * Math.sqrt((17 - Math.abs(t - 95)) / 17);
  else if (rh > 85 && t <= 87) hi += ((rh - 85) / 10) * ((87 - t) / 5);
  // In dry heat the index can come out below the air temperature; never by more than a few degrees.
  return Math.max(hi, t - 4);
}

// { v, kind }: kind is "chill" (wind chill), "heat" (heat index) or null (same as the air temperature).
export function feelsLike(t, wind, rh) {
  if (!isNum(t)) return { v: null, kind: null };
  const wc = windChill(t, wind);
  if (isNum(wc)) return { v: wc, kind: wc < t - 0.5 ? "chill" : null };
  const hi = heatIndex(t, rh);
  if (isNum(hi)) return { v: hi, kind: Math.abs(hi - t) >= 0.5 ? "heat" : null };
  return { v: t, kind: null };
}
export const FEELS_WORD = { chill: "wind chill", heat: "heat index" };
