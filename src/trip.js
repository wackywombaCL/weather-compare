// Road trip: Vallejo → South Lake Tahoe. The trip's dates and route, and the pure helpers that
// turn Caltrans' feeds into what the Trip tab shows. Used by the page (src/tripview.js) and by
// the job that saves a copy every half hour (scripts/roads.mjs).
//
// Caltrans feeds (cwwp2.dot.ca.gov): chain controls ("cc"), electronic signs ("cms"), planned
// lane closures ("lcs"). Highway condition text: roads.dot.ca.gov.
const isNum = v => typeof v === "number" && Number.isFinite(v);

export const TRIP = {
  title: "Vallejo → South Lake Tahoe",
  depart: "2026-12-29",        // drive up
  ret: "2026-12-31",           // drive home
  tz: "America/Los_Angeles",
  miles: 160, hours: 3,        // about, with dry roads and no traffic
};
export const tripDays = (t = TRIP) => {
  const out = [];
  for (let d = Date.parse(t.depart + "T12:00:00Z"); d <= Date.parse(t.ret + "T12:00:00Z"); d += 864e5) out.push(new Date(d).toISOString().slice(0, 10));
  return out;
};

// Places along the drive (I-80 to Sacramento, then US-50 over Echo Summit). mi: about how far from Vallejo.
export const WAYPOINTS = [
  { id: "vallejo", name: "Vallejo", lat: 38.1041, lon: -122.2566, elev: 70, mi: 0 },
  { id: "sac", name: "Sacramento", lat: 38.5816, lon: -121.4944, elev: 30, mi: 58 },
  { id: "placerville", name: "Placerville", lat: 38.7296, lon: -120.7985, elev: 1870, mi: 102 },
  { id: "pollock", name: "Pollock Pines", lat: 38.761, lon: -120.575, elev: 3980, mi: 116 },
  { id: "kyburz", name: "Kyburz", lat: 38.7745, lon: -120.296, elev: 4060, mi: 131 },
  { id: "twin", name: "Twin Bridges", lat: 38.811, lon: -120.122, elev: 6160, mi: 141 },
  { id: "echo", name: "Echo Summit", lat: 38.813, lon: -120.03, elev: 7382, mi: 147, pass: true },
  { id: "slt", name: "South Lake Tahoe", lat: 38.9399, lon: -119.9772, elev: 6237, mi: 158 },
];

// Roads whose chain controls are shown. `main` is the planned route; the rest are the ways around.
// pick(location): is this Caltrans checkpoint on the stretch we care about?
export const ROADS = [
  { id: "us50", name: "US-50", sub: "Placerville → Echo Summit → South Lake Tahoe", main: true, district: 3, hwy: "50", pick: l => l.route === "US-50" },
  { id: "sr89", name: "Hwy 89", sub: "Luther Pass and Emerald Bay, by South Lake Tahoe", district: 3, hwy: "89", pick: l => l.route === "SR-89" && l.lat < 39.0 },
  { id: "i80", name: "I-80", sub: "Donner Summit: the northern way around, via Truckee", district: 3, hwy: "80", pick: l => l.route === "I-80" },
  { id: "sr88", name: "Hwy 88", sub: "Carson Pass: the southern way around", district: 10, hwy: "88", pick: l => l.route === "SR-88" },
];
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
  const mine = points.filter(p => road.pick(p)).sort((a, b) => a.lon - b.lon);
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
    for (const ph of ["phase1", "phase2"]) { const t = [1, 2, 3].map(i => (m[ph]?.[`${ph}Line${i}`] || "").trim()).filter(Boolean).join(" "); if (t) lines.push(t.replace(/\s+/g, " ")); }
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
export const QUIET = /^no traffic restrictions are reported/i;
// How much a line of Caltrans text matters: 3 closed, 2 chains, 1 other advisory, 0 nothing.
export const textLevel = s => QUIET.test(s) ? 0 : /\bis closed\b|\bclosed (from|at|to|between)\b/i.test(s) ? 3 : /chains? (are|or|is) |snow tires/i.test(s) ? 2 : 1;

// ---------- Weather along the way ----------
// One place's hours for one calendar day → the numbers the trip table shows. hours: [{ t, temp, snow, precip, gust, fzl, pop, code }]
export function dayWeather(hours, elev) {
  const v = k => hours.map(h => h[k]).filter(isNum);
  if (v("temp").length < 12) return null;
  const sum = a => a.reduce((x, y) => x + y, 0);
  const snow = sum(v("snow")), precip = sum(v("precip")), fz = v("fzl");
  return { hi: Math.max(...v("temp")), lo: Math.min(...v("temp")), snow, precip, rain: Math.max(0, precip - snow / 10),   // roughly 10 in of snow per inch of water
    gust: v("gust").length ? Math.max(...v("gust")) : null, pop: v("pop").length ? Math.max(...v("pop")) : null,
    fzlMin: fz.length ? Math.min(...fz) : null, fzlMax: fz.length ? Math.max(...fz) : null, freeze: Math.min(...v("temp")) <= 32, elev };
}
// What a travel day over the pass looks like, from the pass's and the upper canyon's day:
// { level: 0 fine, 1 watch, 2 chains likely, 3 rough; head, why }
export function driveOutlook(summit, canyon, prevSummit = null) {
  if (!summit) return null;
  const s = summit.snow, low = canyon?.snow ?? 0, before = prevSummit?.snow ?? 0;
  const inch = x => x >= 10 ? Math.round(x) : Math.round(x * 10) / 10;
  if (s >= 8 || (s >= 4 && (summit.gust ?? 0) >= 45)) return { level: 3, head: "Heavy snow over the pass", why: `About ${inch(s)} in of snow at Echo Summit${isNum(summit.gust) && summit.gust >= 35 ? ` with gusts to ${Math.round(summit.gust)} mph` : ""}. Expect chain controls, long delays, and possible closures: consider moving the drive.` };
  if (s >= 1) return { level: 2, head: "Snow over the pass: chain controls likely", why: `About ${inch(s)} in of snow at Echo Summit${low >= 0.5 ? `, and snow down to the canyon (${inch(low)} in at Twin Bridges)` : ""}. Carry chains and allow extra time.` };
  if (s >= 0.1) return { level: 1, head: "Light snow possible over the pass", why: `Up to ${inch(s)} in at Echo Summit. Chain controls are possible; carry chains.` };
  if (before >= 2 && summit.freeze) return { level: 1, head: "Dry, but snow the day before", why: `About ${inch(before)} in fell at the summit the day before and it stays below freezing in the morning: watch for packed snow and ice, and chain controls may still be up early.` };
  if (summit.precip >= 0.1) return { level: 1, head: "Rain over the pass", why: `Wet roads, about ${inch(summit.precip)} in of rain. Snow level stays above the summit.` };
  if ((summit.gust ?? 0) >= 45) return { level: 1, head: "Dry but windy", why: `Gusts to ${Math.round(summit.gust)} mph at the summit.` };
  return { level: 0, head: "Dry roads expected", why: summit.lo <= 32 ? `No snow or rain in the forecast. It drops to ${Math.round(summit.lo)}° at the summit, so shaded corners can be icy early.` : "No snow or rain in the forecast." };
}
