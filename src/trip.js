// Road trip: Napa → Las Vegas. The trip's dates and route, and the pure helpers that turn
// Caltrans' feeds and the forecast into what the Trip tab and the phone updates say. Used by the
// page (src/tripview.js), the half-hourly road job (scripts/roads.mjs) and the morning update
// (scripts/tripbrief.mjs).
//
// Caltrans feeds (cwwp2.dot.ca.gov): chain controls ("cc"), electronic signs ("cms"), planned
// lane closures ("lcs"). Highway condition text: roads.dot.ca.gov.
const isNum = v => typeof v === "number" && Number.isFinite(v);

export const TRIP = {
  id: "vegas-2026-12",
  title: "Napa → Las Vegas",
  place: "Las Vegas", loc: "vegas",      // the Forecast tab location for the destination
  depart: "2026-12-27", departHour: 9,    // Sunday morning, leaving Napa around 9am
  ret: "2026-12-30", retHour: 9,          // Wednesday, leaving Las Vegas around 9am (9-10)
  tz: "America/Los_Angeles",
  miles: 575, hours: 9,                   // about, driving time with clear roads and no stops
  updatesFrom: "2026-12-24",              // daily 9:30am phone updates from here to the drive home
  preDriveHour: 7.5,                      // and one at 7:30am on each driving day, before leaving
  alertFrom: "2026-12-26",                // closures, chain controls and weather alerts go to the phone from here
};
const addDay = (key, n) => new Date(Date.parse(key + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
export const tripDays = (t = TRIP) => {
  const out = [];
  for (let k = t.depart; k <= t.ret; k = addDay(k, 1)) out.push(k);
  return out;
};
export const driveDays = (t = TRIP) => [t.depart, t.ret];
// 11 → "11am", 10.5 → "10:30am"
export const hourLabel = h => `${Math.floor(h) % 12 || 12}${h % 1 ? ":" + String(Math.round((h % 1) * 60)).padStart(2, "0") : ""}${h < 12 ? "am" : "pm"}`;
export const pacDay = ms => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);

// Places along the drive: Hwy 12 through the Delta to I-5, south down the valley, Hwy 58 through
// Bakersfield and over Tehachapi Pass to Barstow, then I-15 over Mountain Pass into Nevada.
// mi / min: about how far and how long from Napa, driving time only (no stops).
// fog: tule-fog country (the Delta and the valley). wind: the desert and pass stretch.
export const WAYPOINTS = [
  { id: "napa", name: "Napa", lat: 38.2975, lon: -122.2869, elev: 20, mi: 0, min: 0 },
  { id: "riovista", name: "Rio Vista (Hwy 12, Delta)", lat: 38.1557, lon: -121.6913, elev: 20, mi: 45, min: 55, fog: true },
  { id: "stockton", name: "Stockton (I-5)", lat: 37.98, lon: -121.34, elev: 15, mi: 75, min: 85, fog: true },
  { id: "santanella", name: "Santa Nella", lat: 37.098, lon: -121.016, elev: 170, mi: 140, min: 145, fog: true },
  { id: "kettleman", name: "Kettleman City", lat: 36.008, lon: -119.962, elev: 250, mi: 225, min: 225, fog: true },
  { id: "bakersfield", name: "Bakersfield (Hwy 58)", lat: 35.373, lon: -119.019, elev: 400, mi: 295, min: 290, fog: true },
  { id: "tehachapi", name: "Tehachapi Pass", lat: 35.125, lon: -118.411, elev: 4030, mi: 335, min: 330, pass: true, wind: true },
  { id: "mojave", name: "Mojave", lat: 35.052, lon: -118.174, elev: 2750, mi: 350, min: 345, wind: true },
  { id: "barstow", name: "Barstow (I-15)", lat: 34.896, lon: -117.017, elev: 2180, mi: 420, min: 410, wind: true },
  { id: "baker", name: "Baker", lat: 35.265, lon: -116.074, elev: 930, mi: 482, min: 465, wind: true },
  { id: "mtnpass", name: "Mountain Pass", lat: 35.47, lon: -115.498, elev: 4730, mi: 520, min: 500, pass: true, wind: true },
  { id: "primm", name: "Primm (Nevada line)", lat: 35.611, lon: -115.389, elev: 2600, mi: 538, min: 515, wind: true },
  { id: "vegas", name: "Las Vegas", lat: 36.1147, lon: -115.1728, elev: 2030, mi: 575, min: 545 },
];
export const DEST = WAYPOINTS.at(-1);

// The highways on the route. text: Caltrans' written conditions cover the whole highway
// statewide, so `about` says which reports concern the stretch you drive. chain: I-15 over
// Mountain Pass is the only part of the route with chain-control checkpoints (Caltrans district 8);
// Hwy 58 over Tehachapi and I-5 close outright in the rare storm instead.
const SOUTH_15 = /Cajon|Devore|Hesperia|Victorville|Apple Valley|Oak Hill|Jct of SR 138|Ontario|Rancho Cucamonga|Fontana|Riverside|San Diego|Temecula|Murrieta|Corona|Norco|Lake Elsinore|Escondido|I 805|I-805|I 215|SR 210|I 10\b/i;
const GRAPEVINE = /Fort Tejon|Grapevine|Lebec|Gorman|Castaic|Frazier|Tejon|Los Angeles Co/i;
export const ROADS = [
  { id: "sr12", name: "Hwy 12", sub: "Napa → Fairfield → Rio Vista → I-5", hwy: "12", about: t => !/Sonoma Co|Sonoma\b/i.test(t) },
  { id: "i5", name: "I-5", sub: "Lodi → Stockton → the west side of the valley → Hwy 58", hwy: "5", about: t => /(San Joaquin|Stanislaus|Merced|Fresno|Kings|Kern) Co/i.test(t) && !GRAPEVINE.test(t) },
  { id: "sr58", name: "Hwy 58", sub: "Buttonwillow → Bakersfield → Tehachapi Pass → Mojave → Barstow", hwy: "58", about: t => /(Kern|San Bernardino) Co/i.test(t) || /Tehachapi|Mojave|Boron|Barstow|Bakersfield/i.test(t) },
  { id: "i15", name: "I-15", sub: "Barstow → Baker → Mountain Pass → Nevada line", hwy: "15", main: true, district: 8, chain: l => l.route === "I-15" && l.lat > 34.85,
    about: t => /Barstow|Yermo|Calico|Baker|Halloran|Mountain Pass|Nipton|Primm|Nevada|State Line|Zzyzx|Ludlow|Afton|Cima/i.test(t) || (/San Bernardino Co/i.test(t) && !SOUTH_15.test(t)) },
];
// Where planned closures matter: which district feeds to read, and which spots are on the route.
export const CLOSURE_FEEDS = [4, 10, 6, 9, 8];
export function onRoute(l) {
  const r = l.route, lat = l.lat, lon = l.lon;
  if (r === "SR-12") return lon > -122.3 && lon < -121.3;
  if (r === "I-5") return lat > 35.38 && lat < 38.2 && lon < -119.3;        // Lodi to the Hwy 58 junction
  if (r === "SR-58") return lon > -119.5 && lon < -117.0;                   // Buttonwillow to Barstow
  if (r === "I-15") return lat > 34.85;                                     // Barstow to the state line
  return false;
}
// Cameras, west to east: [name, district, image name]
export const CAMS = [
  ["Hwy 12 at Brannan Island (Delta)", 10, "48ebsr12brannanislandrdrwis"], ["I-5 in Stockton", 10, "180sbi5atmarchlane"], ["I-5 at Westley", 10, "177sb5westleyrestareacms"],
  ["I-5 at Santa Nella", 10, "52sbi5nosantanella"], ["I-5 at Panoche Rd", 6, "fre5nopanocheroad"], ["I-5 near Kettleman City", 6, "fre5atrte269"], ["I-5 at Hwy 58", 6, "ker5norte58"],
  ["Hwy 58 in Bakersfield", 6, "ker58atunionave"], ["Hwy 58 at Broome Rd", 9, "sr58broomeroad"], ["Tehachapi Summit", 9, "sr58tehachapisummit"], ["Hwy 58 at Cache Creek", 9, "sr58cachecreek"],
  ["Hwy 58 near Kramer Jct", 8, "sr586901mieosr395"], ["I-15 in Barstow", 8, "i15617nolst"], ["I-15 in Baker", 8, "i15382nexttocmsinbaker"],
  ["I-15 at Clark Mountain", 8, "i15656clarkmtndtch"], ["Mountain Pass summit", 8, "i15664northofbaileyroad"], ["I-15 at the Nevada line", 8, "i15663stateline"],
];
export const camUrl = (d, name) => `https://cwwp2.dot.ca.gov/data/d${d}/cctv/image/${name}/${name}.jpg`;
export const ccUrl = d => `https://cwwp2.dot.ca.gov/data/d${d}/cc/ccStatusD${String(d).padStart(2, "0")}.json`;
export const cmsUrl = d => `https://cwwp2.dot.ca.gov/data/d${d}/cms/cmsStatusD${String(d).padStart(2, "0")}.json`;
export const lcsUrl = d => `https://cwwp2.dot.ca.gov/data/d${d}/lcs/lcsStatusD${String(d).padStart(2, "0")}.json`;
export const roadTextUrl = hwy => `https://roads.dot.ca.gov/roadscell.php?roadnumber=${hwy}`;

// Chain requirement levels. rank orders them; 0 = none.
export const CHAIN = {
  "R-0": { rank: 0, short: "No chain controls", plain: "No chain controls." },
  "R-1": { rank: 1, short: "R-1", plain: "Chains required, except cars and light trucks with snow tires on at least two drive wheels. Those must still carry chains." },
  "R-2": { rank: 2, short: "R-2", plain: "Chains required on everything except four-wheel or all-wheel drive with snow tires on all four wheels. Those must still carry chains." },
  "R-3": { rank: 3, short: "R-3", plain: "Chains required on every vehicle, no exceptions. The road usually closes before it gets this far." },
};
export const chainRank = s => CHAIN[s]?.rank ?? (s ? 2 : 0);   // an unfamiliar status is treated as serious

// Caltrans timestamps are Pacific wall-clock time ("2026-12-11", "10:50:02") → epoch ms.
export function pacific(date, time) {
  if (!date || !time) return null;
  const guess = Date.parse(`${date}T${time}Z`);
  if (!isNum(guess)) return null;
  // Offset of Pacific time at that moment (handles daylight saving).
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(guess).reduce((o, x) => (o[x.type] = x.value, o), {});
  return guess + (guess - Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`));
}
const rows = (feed, key) => (feed?.data || []).map(x => x?.[key]).filter(Boolean);
const place = L => ({ route: L.route, name: (L.locationName || "").trim(), near: (L.nearbyPlace || "").trim(), lat: +L.latitude, lon: +L.longitude, elev: +L.elevation || null, dir: (L.direction || "").trim() });

// Chain-control checkpoints from one district's feed: [{ route, name, near, lat, lon, elev, dir, status, text, at, checked }]
export function parseChain(feed) {
  return rows(feed, "cc").filter(v => String(v.inService).toLowerCase() === "true" && v.location && v.statusData).map(v => ({
    ...place(v.location), status: (v.statusData.status || "").trim(), text: (v.statusData.statusDescription || "").replace(/\s+/g, " ").trim(),
    at: pacific(v.statusData.statusTimestamp?.statusDate, v.statusData.statusTimestamp?.statusTime),
    checked: pacific(v.recordTimestamp?.recordDate, v.recordTimestamp?.recordTime),
  })).filter(p => isNum(p.lat) && isNum(p.lon));
}
// One road's picture: the worst level in effect and where. points: parseChain() output for its district.
export function roadChain(road, points) {
  const mine = points.filter(p => (road.chain || road.pick)(p)).sort((a, b) => a.lon - b.lon);
  // The same checkpoint is often listed twice (two signs); keep one per place and direction.
  const seen = new Set(), uniq = mine.filter(p => { const k = `${p.name}|${p.dir}|${p.status}`; return seen.has(k) ? false : (seen.add(k), true); });
  const active = uniq.filter(p => chainRank(p.status) > 0);
  const worst = active.reduce((a, p) => chainRank(p.status) > chainRank(a) ? p.status : a, "R-0");
  return { id: road.id, n: uniq.length, worst, rank: chainRank(worst), active, checked: Math.max(0, ...mine.map(p => p.checked || 0)) || null };
}

// Electronic signs showing a message: [{ route, name, near, lat, lon, dir, lines, at }]
export function parseSigns(feed, pick = () => true) {
  return rows(feed, "cms").filter(v => String(v.inService).toLowerCase() === "true" && v.location && v.message).map(v => {
    const m = v.message, lines = [];
    for (const ph of ["phase1", "phase2"]) { const t = [1, 2, 3].map(i => (m[ph]?.[`${ph}Line${i}`] || "").trim()).filter(Boolean).join(" "); if (t) lines.push(t.replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/\s+/g, " ")); }
    return { ...place(v.location), lines, at: pacific(m.messageTimestamp?.messageDate, m.messageTimestamp?.messageTime) };
  }).filter(s => s.lines.length && pick(s)).sort((a, b) => a.lon - b.lon);
}

// Planned closures and roadwork that overlap [from, to): [{ route, dir, from, to, near, kind, work, lanes, delay, start, end }]
export function parseClosures(feed, { pick = () => true, from, to }) {
  const out = [], seen = new Set();
  for (const v of rows(feed, "lcs")) {
    const b = v.location?.begin, e = v.location?.end, c = v.closure, t = c?.closureTimestamp;
    if (!b || !c || !t) continue;
    if (!["Mainline", "Conventional Hwy"].includes(c.facility)) continue;
    const start = +t.closureStartEpoch * 1000, end = t.isClosureEndIndefinite === "true" ? null : +t.closureEndEpoch * 1000;
    if (!isNum(start) || start >= to || (end != null && end <= from)) continue;
    const L = { route: b.beginRoute, lat: +b.beginLatitude, lon: +b.beginLongitude };
    if (!pick(L)) continue;
    const row = { route: b.beginRoute, dir: (v.location.travelFlowDirection || "").trim(), from: (b.beginLocationName || "").trim(), to: (e?.endLocationName || "").trim(), near: (b.beginNearbyPlace || "").trim(), lon: L.lon,
      kind: c.typeOfClosure, work: c.typeOfWork, lanes: `${c.lanesClosed} of ${c.totalExistingLanes}`, delay: /^\d+$/.test(c.estimatedDelay || "") ? +c.estimatedDelay : null, start, end };
    const k = `${row.from}|${row.to}|${row.kind}|${row.work}|${start}|${end}`;
    if (!seen.has(k)) { seen.add(k); out.push(row); }
  }
  return out.sort((a, b) => a.start - b.start || a.lon - b.lon);
}

// Caltrans' "Check Current Highway Conditions" page → { asOf (their wording), sections: [{ area, items: [text] }] }
export function parseRoadText(html) {
  const txt = s => s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#160;|&nbsp;/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
  const asOf = /latest reported as of ([^<]+?)\.?\s*<\/em>/i.exec(html)?.[1]?.trim() || null;
  const body = html.slice(html.search(/<h3>/i) >= 0 ? html.search(/<h3>/i) : html.length);
  const sections = [];
  for (const p of body.split(/<p>/i).slice(1)) {
    const seg = p.split(/<\/p>/i)[0];
    const area = /<strong>\s*\[([^\]]+)\]\s*<\/strong>/i.exec(seg)?.[1]?.trim();
    const item = txt(seg.replace(/<strong>[\s\S]*?<\/strong>/i, ""));
    if (area) sections.push({ area, items: [] });
    if (item && sections.length) sections.at(-1).items.push(item);
  }
  return { asOf, sections };
}
// Weather Service alerts that matter for driving, and ones that don't (frost for crops, the coast).
export const DRIVE_ALERT = e => /Fog|Wind|Winter|Snow|Blizzard|Ice Storm|Freezing (Rain|Fog|Drizzle)|Flood|Dust|Storm|Hazardous/i.test(e || "") && !/Coastal|Beach|Rip Current|Surf|Marine|Small Craft|Gale|Frost|Freeze Warning|Freeze Watch|Hard Freeze/i.test(e || "");
// Routine safety slogans on the electronic signs (not news about the road).
export const SLOGAN = /\bDUI\b|DRIVE SOBER|BUCKLE|CLICK IT|SEAT ?BELT|MOVE OVER|SLOW FOR THE CONE|TEXTING|PHONE|DISTRACT|ZERO FATAL|DEATHS|FATALITIES|BE A ROAD|SAFE TRAVELS|HAPPY|HOLIDAY|AMBER ALERT TEST/i;
export const QUIET = /^no traffic restrictions are reported/i;
// How much a line of Caltrans text matters: 3 closed, 2 chains, 1 other advisory, 0 nothing.
// The reports in one highway's conditions page that concern the stretch you drive (QUIET lines dropped).
export const routeItems = (road, entry) => (entry?.sections || []).flatMap(sec => sec.items.filter(i => !QUIET.test(i) && road.about(i)).map(t => ({ area: sec.area, t, lvl: textLevel(t) })));
export const textLevel = s => QUIET.test(s) ? 0 : /\bis closed\b|\bclosed (from|at|to|between)\b/i.test(s) ? 3 : /chains? (are|or|is) |snow tires/i.test(s) ? 2 : 1;

// ---------- Weather along the way ----------
// One place's hours for one calendar day → the numbers the trip shows.
// hours: [{ t, temp, precip, snow, pop, code, wind, gust, vis (miles) }]
export function dayWeather(hours) {
  const v = k => hours.map(h => h[k]).filter(isNum);
  if (v("temp").length < 12) return null;
  const sum = a => a.reduce((x, y) => x + y, 0), mx = k => v(k).length ? Math.max(...v(k)) : null;
  const day = hours.filter(h => { const x = +new Intl.DateTimeFormat("en-US", { timeZone: TRIP.tz, hour: "numeric", hourCycle: "h23" }).format(h.t); return x >= 9 && x <= 17; });
  // The day's weather in one code: the most significant code during the daytime.
  const codes = day.map(h => h.code).filter(isNum);
  return { hi: Math.max(...v("temp")), lo: Math.min(...v("temp")), precip: sum(v("precip")), snow: sum(v("snow")), pop: mx("pop"), wind: mx("wind"), gust: mx("gust"),
    visMin: v("vis").length ? Math.min(...v("vis")) : null, code: codes.length ? Math.max(...codes) : null };
}

// What one hour at one stop means for driving: [{ kind, level 1 watch / 2 rough / 3 dangerous, text }]
export function hourHazards(h, w) {
  const out = [];
  if (!h) return out;
  const snow = h.snow ?? 0, rain = (h.precip ?? 0) - snow / 10, g = h.gust ?? 0;
  if (snow >= 0.5) out.push({ kind: "snow", level: w.pass ? 3 : 2, text: `heavy snow (${snow.toFixed(1)} in/hr)` });
  else if (snow >= 0.1) out.push({ kind: "snow", level: 2, text: "snow" });
  else if (snow > 0.01 || (isNum(h.temp) && h.temp <= 33 && (h.precip ?? 0) >= 0.01)) out.push({ kind: "snow", level: 1, text: h.temp <= 32 ? "freezing drizzle or flurries" : "a few flakes" });
  if ((h.code === 45 || h.code === 48) || (isNum(h.vis) && h.vis < 0.25)) out.push({ kind: "fog", level: 2, text: "dense fog" + (isNum(h.vis) ? ` (under ${h.vis < 0.1 ? "⅒" : "¼"} mile)` : "") });
  else if (isNum(h.vis) && h.vis < 1) out.push({ kind: "fog", level: 1, text: "patchy fog" });
  if (g >= 65) out.push({ kind: "wind", level: 3, text: `damaging gusts to ${Math.round(g)} mph` });
  else if (g >= 50) out.push({ kind: "wind", level: 2, text: `strong gusts to ${Math.round(g)} mph` });
  else if (g >= 40) out.push({ kind: "wind", level: 1, text: `gusty, ${Math.round(g)} mph` });
  if (rain >= 0.25) out.push({ kind: "rain", level: 2, text: "heavy rain" });
  else if (rain >= 0.03) out.push({ kind: "rain", level: 1, text: "rain" });
  if (isNum(h.temp) && h.temp <= 32 && !out.some(x => x.kind === "snow") && w.pass) out.push({ kind: "ice", level: 1, text: `${Math.round(h.temp)}°: watch for ice` });
  return out;
}

// Where you'd be when: leaving at startMs, the time you'd pass each stop, there (Napa → Vegas) or back.
// `stops` adds that many minutes per hour of driving for gas and food (default 7: about an hour on the whole drive).
export function driveTimes(startMs, back = false, stops = 7) {
  const total = DEST.min, list = back ? [...WAYPOINTS].reverse() : WAYPOINTS;
  return list.map(w => { const m = back ? total - w.min : w.min; return { w, at: startMs + (m + m / 60 * stops) * 60e3 }; });
}

// A driving day from the hourly forecasts at each stop. by: { stopId: hours[] }
// → { level 0 clear / 1 watch / 2 rough / 3 dangerous, head, items: [{ w, at, h, hz }], arrive, hazards: [{ w, at, ...hazard }] }
export const LEVELS = [
  { key: "ok", icon: "✅", word: "Clear drive" },
  { key: "note", icon: "👀", word: "Mostly fine, a few things to watch" },
  { key: "sig", icon: "⚠️", word: "Rough stretches" },
  { key: "sig", icon: "🚫", word: "Dangerous: consider changing plans" },
];
export function driveOutlook(by, startMs, back = false) {
  const items = driveTimes(startMs, back).map(({ w, at }) => {
    const h = (by[w.id] || []).find(x => x.t <= at && at < x.t + 3600e3);
    return { w, at, h: h || null, hz: hourHazards(h, w) };
  });
  if (items.filter(x => x.h).length < items.length / 2) return null;
  const hazards = items.flatMap(x => x.hz.map(z => ({ w: x.w, at: x.at, ...z })));
  const level = hazards.reduce((m, z) => Math.max(m, z.level), 0);
  // Headline: the worst kind of trouble and where.
  const worst = [...hazards].sort((a, b) => b.level - a.level)[0];
  const kinds = [...new Set(hazards.filter(z => z.level >= Math.max(1, level - 1)).map(z => z.kind))];
  const where = k => [...new Set(hazards.filter(z => z.kind === k).map(z => z.w.name.replace(/ \(.*\)$/, "")))];
  const say = { fog: "fog", wind: "wind", snow: "snow", rain: "rain", ice: "icy spots" };
  const head = !worst ? "No weather trouble along the way" : kinds.map(k => `${say[k]} near ${where(k).slice(0, 3).join(", ")}`).join("; ");
  return { level, head, items, hazards, arrive: items.at(-1).at };
}
