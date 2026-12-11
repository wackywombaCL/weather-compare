// Trip tab: the drive from Vallejo to South Lake Tahoe. Live chain controls and signs straight
// from Caltrans, their written highway conditions and planned roadwork (saved every half hour
// by scripts/roads.mjs), weather alerts, the forecast at each stop along the way, and cameras.
import { getJSON, isNum, dayKey, localHourStart, wmoInfo } from "./sources.js";
import { $, esc, T, store } from "./common.js";
import { wicon } from "./icons.js";
import { climateFor } from "./climateview.js";
import { normalFor } from "./climo.js";
import { TRIP, tripDays, watchDays, WAYPOINTS, ROADS, CHAIN, chainRank, ccUrl, cmsUrl, parseChain, parseSigns, roadChain, QUIET, textLevel, dayWeather, driveOutlook, dayCall, tripCall, snowWindows, VERDICT, driveTimes, hourLabel } from "./trip.js";
import { fetchRouteWeather, fetchSnowOdds, fetchNwsPass } from "./tripwx.js";

const TZ = TRIP.tz, DAY = 864e5;
const RAW = "https://raw.githubusercontent.com/wackywombaCL/weather-compare/main/data/roads.json";
const CAMS = [
  ["Placerville", "hwy50atbedford"], ["Camino", "snowed50eb1"], ["Pollock Pines", "slyparked50eb1"], ["Riverton", "hwy50atrivertonsandhouse"],
  ["Wrights Lake", "hwy50atwrightslake2"], ["Twin Bridges", "hwy50attwinbridges"], ["Sierra-at-Tahoe turnoff", "hwy50atsierraeb"], ["Echo Summit", "hwy50atechosummit"],
  ["Meyers", "hwy50atmeyers"], ["South Lake Tahoe (Hwy 89)", "hwy50athwy89"],
];
const ALERT_POINTS = ["napa", "sac", "pollock", "echo", "slt"];
const tr = { roads: null, chain: null, signs: null, wx: null, odds: null, nws: null, log: null, alerts: null, at: 0, day: null, loading: null, err: {} };

const fmt = (ms, o) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, ...o }).format(ms);
const clock = ms => fmt(ms, { hour: "numeric", minute: "2-digit" }).replace(":00", "").replace(" ", "").toLowerCase();
const dayLbl = (key, long = false) => fmt(localHourStart(key, 12, TZ), long ? { weekday: "long", month: "short", day: "numeric" } : { weekday: "short", month: "short", day: "numeric" });
const when = ms => { if (!isNum(ms)) return ""; const k = dayKey(ms, TZ), today = dayKey(Date.now(), TZ); return (k === today ? "" : dayLbl(k) + ", ") + clock(ms); };
const ago = ms => { const m = Math.round((Date.now() - ms) / 60e3); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} hr ago` : `${Math.round(m / 1440)} days ago`; };
const metric = () => store.get("wc.units", "F") === "C";
const snowTxt = inch => !isNum(inch) || inch < 0.05 ? "—" : metric() ? `${(inch * 2.54).toFixed(inch * 2.54 < 10 ? 1 : 0)} cm` : `${inch >= 10 ? Math.round(inch) : inch.toFixed(1)} in`;
const rainTxt = inch => !isNum(inch) || inch < 0.01 ? "—" : metric() ? `${(inch * 25.4).toFixed(1)} mm` : `${inch.toFixed(2)} in`;
const feet = ft => !isNum(ft) ? "—" : metric() ? `${Math.round(ft * 0.3048 / 10) * 10} m` : `${(ft < 1000 ? Math.round(ft / 10) * 10 : Math.round(ft / 100) * 100).toLocaleString("en-US")} ft`;
const mphTxt = v => !isNum(v) ? "—" : metric() ? `${Math.round(v * 1.609)} km/h` : `${Math.round(v)} mph`;
const LVL = ["ok", "note", "sig", "sig"], LVL_IC = ["✓", "👀", "⛓️", "🚫"];

// ---------- Loading ----------
async function loadSaved(name = "roads.json") {
  const bust = "?t=" + Math.floor(Date.now() / 300000);
  for (const url of [RAW.replace("roads.json", name) + bust, new URL("../data/" + name, import.meta.url).href + bust]) {
    try { const r = await fetch(url, { cache: "no-store" }); if (r.ok) return await r.json(); } catch {}
  }
  return null;
}
async function loadChain() {
  const points = {};
  await Promise.all([...new Set(ROADS.map(r => r.district))].map(async d => { points[d] = parseChain(await getJSON(ccUrl(d), { tries: 2 })); }));
  return { at: Date.now(), live: true, roads: ROADS.map(r => roadChain(r, points[r.district])) };
}
const loadSigns = async () => ({ at: Date.now(), live: true, list: parseSigns(await getJSON(cmsUrl(3), { tries: 1 }), s => s.route === "US-50" || (s.route === "SR-89" && s.lat < 39)) });
async function loadAlerts() {
  const seen = new Map();
  await Promise.all(ALERT_POINTS.map(async id => {
    const w = WAYPOINTS.find(x => x.id === id);
    try {
      const j = await getJSON(`https://api.weather.gov/alerts/active?point=${w.lat},${w.lon}`, { tries: 1 });
      for (const f of j.features || []) { const p = f.properties; if (!p?.event) continue; const a = seen.get(p.id) || seen.set(p.id, { event: p.event, headline: p.headline, severity: p.severity, ends: Date.parse(p.ends || p.expires), onset: Date.parse(p.onset || p.effective), places: [] }).get(p.id); a.places.push(w.name); }
    } catch {}
  }));
  const rank = a => /Warning/.test(a.event) ? 0 : /Watch/.test(a.event) ? 1 : 2;
  return [...seen.values()].sort((a, b) => rank(a) - rank(b) || a.onset - b.onset);
}
function load(force) {
  if (tr.loading) return tr.loading;
  if (!force && Date.now() - tr.at < 4 * 60e3) return Promise.resolve();
  tr.at = Date.now();
  const step = (key, p) => p.then(v => { tr[key] = v; delete tr.err[key]; }, e => { tr.err[key] = e.message || String(e); }).then(render);
  const wxFresh = tr.wx && Date.now() - tr.wx.at < 30 * 60e3 && !force;
  tr.loading = Promise.all([
    step("roads", loadSaved().then(v => v || Promise.reject(new Error("not available")))),
    step("chain", loadChain()), step("signs", loadSigns()), step("alerts", loadAlerts()),
    wxFresh ? null : step("wx", fetchRouteWeather()), wxFresh ? null : step("odds", fetchSnowOdds()), wxFresh ? null : step("nws", fetchNwsPass()),
    step("log", loadSaved("trip.json").then(v => v || Promise.reject(new Error("not yet")))),
  ]).finally(() => { tr.loading = null; });
  return tr.loading;
}
export function showTrip(force = false) { render(); return load(force); }

// ---------- Pieces ----------
const dayAt = (id, key) => { const w = WAYPOINTS.find(x => x.id === id), hs = (tr.wx?.by[id] || []).filter(h => dayKey(h.t, TZ) === key); return dayWeather(hs, w.elev); };
const outlookFor = key => driveOutlook(dayAt("echo", key), dayAt("twin", key), dayAt("echo", dayKey(localHourStart(key, 12, TZ) - DAY, TZ)));
const chainNow = () => tr.chain || (tr.roads?.chain ? { ...tr.roads.chain, live: false } : null);
const road = id => chainNow()?.roads.find(r => r.id === id) || null;

function headHtml() {
  const today = dayKey(Date.now(), TZ), days = tripDays();
  const n = Math.round((localHourStart(TRIP.depart, 12, TZ) - localHourStart(today, 12, TZ)) / DAY);
  const phase = today > TRIP.ret ? "Trip finished" : today >= TRIP.depart ? (today === TRIP.depart ? "Drive up is today" : today === TRIP.ret ? "Drive home is today" : "At the lake") : n === 1 ? "Leaving tomorrow" : `Leaving in ${n} days`;
  return `<div class="nflhead"><h2>🚗 ${esc(TRIP.title)}</h2>
    <span class="sub2">${esc(dayLbl(days[0]))} – ${esc(dayLbl(days.at(-1)))} · <b>${phase}</b> · leaving Napa about ${hourLabel(TRIP.departHour)}, heading home about ${hourLabel(TRIP.retHour)} · about ${TRIP.miles} miles, ${TRIP.hours} hours on dry roads: Hwy 12 to I-80, Sacramento, then US-50 over Echo Summit (${feet(7382)})</span></div>`;
}
function nowHtml() {
  const c = chainNow(), main = road("us50"), txt = tr.roads?.text?.["50"];
  const items = (txt?.sections || []).flatMap(s => s.items.map(t => ({ area: s.area, t, lvl: textLevel(t) }))).filter(x => x.lvl > 0);
  const closed = items.some(x => x.lvl === 3);
  const lvl = closed ? 3 : main ? Math.min(3, main.rank ? main.rank + 1 : 0) : null;
  const head = lvl == null ? "Checking Caltrans…" : closed ? "US-50 has a closure" : main.rank ? `Chain controls on US-50: ${esc(main.worst)}` : "No chain controls on US-50";
  const where = main?.active.length ? `<ul class="trip-list">${main.active.map(p => `<li><b>${esc(p.status)}</b> ${esc(p.dir.toLowerCase())}bound at ${esc(p.name)}${p.elev ? ` (${feet(p.elev)})` : ""}${p.at ? ` <span class="sub2">since ${esc(when(p.at))}</span>` : ""}</li>`).join("")}</ul><p class="trip-rule">${esc(CHAIN[main.worst]?.plain || main.active[0].text)}</p>` : "";
  const warn = (tr.alerts || []).filter(a => /Winter|Snow|Blizzard|Ice|Wind|Flood|Fog|Freez/i.test(a.event));
  return `<div class="panel trip-now lvl-${lvl == null ? "wait" : LVL[lvl]}">
    <div class="trip-kicker">Right now${c ? ` · ${c.live ? "live from Caltrans" : "Caltrans, saved " + esc(ago(c.at))}${main?.checked ? `, checked ${esc(clock(main.checked))}` : ""}` : ""}</div>
    <div class="trip-big">${lvl == null ? "⏳" : LVL_IC[lvl]} ${head}</div>
    ${where}
    ${items.length ? `<ul class="trip-list">${items.map(x => `<li class="tl-${x.lvl}">${esc(x.t)}</li>`).join("")}</ul>` : txt ? `<div class="trip-sub">Caltrans reports no restrictions on US-50${txt.asOf ? ` <span class="sub2">(as of ${esc(txt.asOf.replace(/^\w+, /, ""))})</span>` : ""}.</div>` : ""}
    ${warn.length ? `<div class="flags">${warn.map(a => `<span class="flag ${/Warning/.test(a.event) ? "sig" : "note"}">⚠️ ${esc(a.event)}</span>`).join("")}</div>` : ""}
    ${!c && tr.err.chain ? `<div class="trip-sub">Couldn't reach Caltrans' chain-control feed (${esc(tr.err.chain)}). Call 1-800-427-7623 or check QuickMap below.</div>` : ""}
  </div>`;
}
// Each watched day's call (the day before, and each trip day), from the snow chances, the forecast and NWS.
function calls() {
  const out = {}, today = dayKey(Date.now(), TZ);
  for (const k of watchDays()) {
    if (k < today) continue;
    const c = dayCall({ odds: tr.odds?.days[k] || null, det: dayAt("echo", k)?.snow ?? null, nws: tr.nws?.snow[k] ?? null, before: dayAt("echo", dayKey(localHourStart(k, 12, TZ) - DAY, TZ))?.snow ?? null });
    if (c) out[k] = c;
  }
  return out;
}
const VCLS = ["ok", "note", "sig", "sig"];
function goHtml() {
  const today = dayKey(Date.now(), TZ);
  if (today > TRIP.ret) return "";
  const cs = calls(), trip = tripCall(cs), loading = !tr.wx && !tr.odds && !tr.err.wx && !tr.err.odds;
  const until = Math.round((localHourStart(TRIP.decideFrom, 12, TZ) - localHourStart(today, 12, TZ)) / DAY), deciding = until <= 0;
  const roles = k => k === TRIP.depart ? `Drive up · leave ${hourLabel(TRIP.departHour)}` : k === TRIP.ret ? `Drive home · leave ${hourLabel(TRIP.retHour)}` : k < TRIP.depart ? "Day before" : "At the lake";
  // Headline: before decision week it is a countdown; from a week out it is the call itself.
  const left = Math.round((localHourStart(TRIP.cancelBy, 12, TZ) - localHourStart(today, 12, TZ)) / DAY);
  const deadline = left < 0 ? "" : `<div class="go-deadline">⏰ <b>Free cancellation ends ${esc(dayLbl(TRIP.cancelBy, true))} at 11:59pm</b>${left === 0 ? " (tonight)" : left === 1 ? " (tomorrow night)" : ` (${left} days)`}. ${today <= TRIP.finalCall.day ? `A final-call update goes to your phone ${esc(dayLbl(TRIP.finalCall.day))} at ${hourLabel(TRIP.finalCall.hour)}, covering the drive up and the drive home.` : "After that the call is only about whether the roads are passable."}</div>`;
  let head;
  if (!deciding) head = `<div class="go-head lvl-wait"><div class="trip-kicker">Go or no-go</div>
      <div class="trip-big">🗓️ Decision week starts ${esc(dayLbl(TRIP.decideFrom, true))}</div>
      <div class="go-note"><b>${until === 1 ? "Tomorrow" : `In ${until} days`}.</b> A week before you leave is when the forecast for the ${esc(fmt(localHourStart(TRIP.depart, 12, TZ), { day: "numeric" }))}th is worth acting on. From then on you get a phone update every morning about 9:30 with the chance of significant snow, when it would fall, and the road conditions.</div>
      ${deadline}
      ${trip ? `<div class="go-early">Early look, not dependable yet: <b>${VERDICT[trip.level].icon} ${esc(VERDICT[trip.level].word.toLowerCase())}</b></div>` : `<div class="go-early">${loading ? "Loading the forecast…" : `The trip days come into forecast range around ${esc(dayLbl(dayKey(localHourStart(TRIP.depart, 12, TZ) - 15 * DAY, TZ)))}.`}</div>`}</div>`;
  else head = `<div class="go-head lvl-${trip ? VCLS[trip.level] : "wait"}"><div class="trip-kicker">Go or no-go · decision week</div>
      <div class="trip-big">${trip ? `${VERDICT[trip.level].icon} ${esc(VERDICT[trip.level].word)}` : loading ? "⏳ Loading the forecast…" : "Forecast not available right now"}</div>
      ${trip ? `<div class="go-note">${["No significant snow in sight for either drive.", "Some chance of snow on a driving day. Check again tomorrow morning.", "A real chance of significant snow on a driving day. Be ready to cancel or move the dates.", "Significant snow is likely on a driving day."][trip.level]}</div>` : ""}
      ${deadline}</div>`;
  const cards = watchDays().filter(k => k >= today).map(k => {
    const c = cs[k], o = tr.odds?.days[k], s = dayAt("echo", k), lake = dayAt("slt", k), nws = tr.nws?.snow[k], sun = tr.wx?.sun[k];
    const nm = normalFor(climateFor("tahoe"), k), far = Math.round((localHourStart(k, 12, TZ) - localHourStart(today, 12, TZ)) / DAY);
    const win = snowWindows((tr.wx?.by.echo || []).filter(h => dayKey(h.t, TZ) === k));
    const hist = (tr.log?.history?.[k] || []).filter(x => isNum(x.chance) && x.on !== today).slice(-6);
    let body;
    if (!c) body = `<div class="trip-sub">${loading ? "Loading…" : `Too far out: comes into forecast range around <b>${esc(dayLbl(dayKey(localHourStart(k, 12, TZ) - 15 * DAY, TZ)))}</b>.`}</div>`;
    else body = `
      ${o ? `<div class="go-chance"><div class="go-pct">${o.p2}%</div><div class="go-pctlbl">chance of significant snow<span class="sub2">${TRIP.sigSnow}+ in at Echo Summit · 1+ in: ${o.p1}% · 6+ in: ${o.p6}%</span></div></div>
        <div class="go-bar"><i style="width:${Math.max(2, o.p2)}%"></i></div>` : `<div class="trip-sub">Snow chances aren't available for this day yet.</div>`}
      <div class="trip-nums">
        ${s ? `<span><b>Forecast at the summit:</b> ${s.snow >= 0.05 ? "❄️ " + snowTxt(s.snow) : "no snow"}${o && o.hi >= 1 ? ` <span class="sub2">(1 run in 10 brings ${snowTxt(o.hi)} or more)</span>` : ""}</span>` : ""}
        ${isNum(nws) ? `<span><b>Weather Service:</b> ${nws >= 0.05 ? "❄️ " + snowTxt(nws) : "no snow"}</span>` : ""}
        ${win.length ? `<span><b>Snow times:</b> ${win.map(([a, b, amt]) => `${esc(clock(a))}–${esc(clock(b))} (${snowTxt(amt)})`).join(", ")}</span>` : ""}
        ${s ? `<span><b>Echo Summit</b> ${T(s.hi)} / ${T(s.lo)}${isNum(s.gust) && s.gust >= 25 ? ` · 💨 ${mphTxt(s.gust)}` : ""}${lake ? ` · <b>Lake</b> ${T(lake.hi)} / ${T(lake.lo)}` : ""}</span>` : ""}
      </div>
      ${hist.length ? `<div class="sub2">Chance on earlier mornings: ${hist.map(x => `${esc(fmt(localHourStart(x.on, 12, TZ), { month: "numeric", day: "numeric" }))}: ${x.chance}%`).join(" → ")} → today ${o ? o.p2 + "%" : "—"}</div>` : ""}
      ${far > 7 ? `<div class="sub2">${far} days out: an early look that will change.</div>` : ""}`;
    return `<div class="trip-day${c ? " lvl-" + VCLS[c.level] : ""}"><div class="trip-dayhead"><b>${esc(dayLbl(k, true))}</b><span class="sub2">${roles(k)}</span></div>${c ? `<span class="flag ${VCLS[c.level]}">${VERDICT[c.level].icon} ${esc(VERDICT[c.level].word.replace(": significant snow likely", ""))}</span>` : ""}${body}
      <div class="sub2">${nm && isNum(nm[0]) ? `Normal at the lake: ${T(nm[0])} / ${T(nm[1])}` : ""}${sun && isNum(sun[0]) ? `${nm ? " · " : ""}Sunrise ${esc(clock(sun[0]))}, sunset ${esc(clock(sun[1]))}` : ""}</div></div>`;
  }).join("");
  const nwsText = (tr.nws?.periods || []).filter(p => tripDays().includes(p.day) && p.daytime);
  return `<div class="panel go">${head}<div class="trip-days">${cards}</div>
    ${nwsText.length ? `<div class="trip-area">National Weather Service forecast for the pass</div><ul class="trip-list">${nwsText.map(p => `<li><b>${esc(p.name)}:</b> ${esc(p.text)}</li>`).join("")}</ul>` : ""}
    <details class="trip-more"><summary>How the call is made</summary><ul class="trip-list">
      <li><b>Significant snow</b> here means ${TRIP.sigSnow} inches or more at Echo Summit in a day: enough for chain controls and slow, snow-covered lanes.</li>
      <li><b>The chance</b> comes from about 80 runs of the American and European ensemble models, each started slightly differently. If 30 of 80 bring ${TRIP.sigSnow}+ inches, that's a 38% chance. It is the honest way to say "maybe" a week out.</li>
      <li><b>Good to go:</b> under 15% and no snow in the forecasts. <b>Keep watching:</b> 15–35%, a little snow forecast, or snow the day before. <b>Leaning no-go:</b> 35–60%, or ${TRIP.sigSnow}+ inches in the forecast. <b>No-go:</b> over 60%, or 6+ inches forecast.</li>
      <li>The trip's overall call is the worse of the two driving days. The day before counts because its snow is still on the road in the morning.</li>
      <li>Forecasts more than a week out mostly show whether a storm is possible, not when. Inside five days the timing becomes dependable.</li>
    </ul></details></div>`;
}
function chainHtml() {
  const c = chainNow();
  if (!c) return "";
  const row = r => {
    const R = ROADS.find(x => x.id === r.id);
    return `<div class="trip-road${R.main ? " main" : ""}"><div class="tr-top"><b>${esc(R.name)}</b>${R.main ? ` <span class="conf conf-high">your route</span>` : ""} <span class="flag ${r.rank ? "sig" : "ok"}">${r.rank ? "⛓️ " + esc(r.worst) : "✓ No chain controls"}</span></div>
      <div class="sub2">${esc(R.sub)} · ${r.n} checkpoints</div>
      ${r.active.length ? `<ul class="trip-list">${r.active.map(p => `<li><b>${esc(p.status)}</b> ${esc(p.dir.toLowerCase())}bound at ${esc(p.name)}${p.elev ? ` (${feet(p.elev)})` : ""}${p.at ? ` <span class="sub2">since ${esc(when(p.at))}</span>` : ""}</li>`).join("")}</ul>` : ""}</div>`;
  };
  return `<div class="panel"><h3>⛓️ Chain controls <span class="sub2">· ${c.live ? "live" : "saved " + esc(ago(c.at))}</span></h3>${c.roads.map(row).join("")}
    <details class="trip-more"><summary>What R-1, R-2 and R-3 mean</summary><ul class="trip-list">${["R-1", "R-2", "R-3"].map(k => `<li><b>${k}:</b> ${esc(CHAIN[k].plain)}</li>`).join("")}
    <li>Whenever any chain control is up, <b>every vehicle must carry chains</b>, four-wheel drive included, and the speed limit drops to 25–30 mph.</li></ul></details></div>`;
}
function textHtml() {
  const t = tr.roads?.text;
  if (!t) return tr.err.roads ? `<div class="panel"><h3>Caltrans highway conditions</h3><p class="empty">Not available right now.</p></div>` : "";
  const hw = ROADS.map(r => {
    const x = t[r.hwy];
    if (!x) return "";
    const secs = x.sections.filter(s => !/CAPITAL CITY/i.test(s.area));
    const quiet = secs.every(s => s.items.every(i => QUIET.test(i)));
    return `<div class="trip-hw"><b>${esc(r.name)}</b>${quiet ? ` <span class="sub2">No restrictions reported.</span>` : secs.filter(s => s.items.some(i => !QUIET.test(i))).map(s => `<div class="trip-area">${esc(s.area.replace(/^IN THE /, "").toLowerCase().replace(/(^|[\s-])\w/g, m => m.toUpperCase()).replace(/ Co\b/, " County"))}</div><ul class="trip-list">${s.items.filter(i => !QUIET.test(i)).map(i => `<li class="tl-${textLevel(i)}">${esc(i)}</li>`).join("")}</ul>`).join("")}</div>`;
  }).join("");
  const asOf = t["50"]?.asOf || Object.values(t)[0]?.asOf;
  return `<div class="panel"><h3>Caltrans highway conditions${asOf ? ` <span class="sub2">· as of ${esc(asOf.replace(/^\w+, /, ""))}</span>` : ""}</h3>${hw}
    <p class="hint">Caltrans' own wording, checked every half hour${tr.roads.updated ? ` (last ${esc(ago(tr.roads.updated))})` : ""}. By phone: 1-800-427-7623.</p></div>`;
}
function signsHtml() {
  const s = tr.signs || tr.roads?.signs;
  if (!s?.list?.length) return "";
  return `<div class="panel"><h3>Highway signs showing a message</h3><ul class="trip-list">${s.list.map(x => `<li><span class="trip-sign">${x.lines.map(esc).join(" · ")}</span> <span class="sub2">${esc(x.route)} ${esc(x.dir.toLowerCase())}bound, ${esc(x.near || x.name)}</span></li>`).join("")}</ul></div>`;
}
function alertsHtml() {
  if (!tr.alerts?.length) return "";
  return `<div class="trip-alerts">${tr.alerts.map(a => `<div class="nwsalert ${/Warning/.test(a.event) ? "warn" : ""}"><b>⚠️ ${esc(a.event)}</b> · ${esc([...new Set(a.places)].join(", "))}${isNum(a.ends) ? ` <span class="sub2">until ${esc(when(a.ends))}</span>` : ""}<div>${esc(a.headline || "")}</div></div>`).join("")}</div>`;
}
function routeHtml() {
  if (!tr.wx) return `<div class="panel"><h3>Weather along the drive</h3><p class="empty">${tr.err.wx ? `The forecast isn't available right now (${esc(tr.err.wx)}). Tap ↻ to try again.` : "Loading the forecast…"}</p></div>`;
  const today = dayKey(Date.now(), TZ), have = k => !!dayAt("echo", k);
  const keys = [...new Set([...Array.from({ length: 7 }, (_, i) => dayKey(localHourStart(today, 12, TZ) + i * DAY, TZ)), ...tripDays()])].filter(have).sort();
  if (!keys.length) return "";
  if (!keys.includes(tr.day)) tr.day = tripDays().find(k => keys.includes(k) && k >= today) && today >= dayKey(localHourStart(TRIP.depart, 12, TZ) - 3 * DAY, TZ) ? tripDays().find(k => keys.includes(k) && k >= today) : keys[0];
  const k = tr.day, trip = tripDays();
  const rows = WAYPOINTS.map(w => {
    const d = dayAt(w.id, k);
    if (!d) return "";
    return `<tr class="${w.pass ? "pass" : ""}"><th>${esc(w.name)}<span class="sub2">${feet(w.elev)}${w.mi ? ` · mile ${w.mi}` : ""}</span></th>
      <td>${T(d.hi)} / ${T(d.lo)}</td><td class="${d.snow >= 1 ? "hot" : ""}">${d.snow >= 0.05 ? "❄️ " + snowTxt(d.snow) : "—"}</td><td>${d.rain >= 0.01 ? rainTxt(d.rain) : "—"}</td><td class="${d.gust >= 35 ? "hot" : ""}">${isNum(d.gust) ? Math.round(metric() ? d.gust * 1.609 : d.gust) : "—"}</td></tr>`;
  }).join("");
  const s = dayAt("echo", k), o = outlookFor(k);
  // On a driving day: what it's doing at each stop at the time you'd pass it.
  let timeline = "";
  if (k === TRIP.depart || k === TRIP.ret) {
    const back = k === TRIP.ret, hh = back ? TRIP.retHour : TRIP.departHour, start = localHourStart(k, Math.floor(hh), TZ) + (hh % 1) * 3600e3;
    const stops = driveTimes(start, back).map(({ w, at }) => { const h = (tr.wx.by[w.id] || []).find(x => x.t <= at && at < x.t + 3600e3); return h ? { w, at, h } : null; }).filter(Boolean);
    if (stops.length) timeline = `<div class="trip-area">${back ? `Leaving South Lake Tahoe at ${hourLabel(TRIP.retHour)}` : `Leaving Napa at ${hourLabel(TRIP.departHour)}`} <span class="sub2" style="text-transform:none;letter-spacing:0">(dry-road times; add plenty in snow or traffic)</span></div>
      <div class="trip-line">${stops.map(({ w, at, h }) => `<div class="tl-stop${(h.snow ?? 0) >= 0.05 ? " snowy" : ""}${w.pass ? " pass" : ""}"><span class="tl-t">${esc(clock(at))}</span><span class="tl-n">${esc(w.name)}</span><span class="tl-w">${wicon(wmoInfo(h.code)[0], false)} ${T(h.temp)}${(h.snow ?? 0) >= 0.05 ? ` · ❄️ snowing` : (h.precip ?? 0) >= 0.01 ? " · 💧 rain" : ""}${isNum(h.gust) && h.gust >= 30 ? ` · 💨 ${mphTxt(h.gust)}` : ""}</span></div>`).join("")}</div>`;
  }
  const snowLine = s && isNum(s.fzlMin) ? `Freezing level ${feet(s.fzlMin) === feet(s.fzlMax) ? "about " + feet(s.fzlMin) : `${feet(s.fzlMin)} to ${feet(s.fzlMax)}`} over Echo Summit. Snow usually falls to about ${feet(1000)} below it${s.fzlMin - 1000 < 7382 && s.precip >= 0.05 ? `, so <b>${s.fzlMin - 1000 < 4000 ? "snow could reach down to Pollock Pines or lower" : s.fzlMin - 1000 < 6200 ? "snow could reach the canyon above Kyburz" : "the summit is in the snow"}</b>` : ""}.` : "";
  // The pass hour by hour, daylight and evening.
  const hrs = (tr.wx.by.echo || []).filter(h => dayKey(h.t, TZ) === k && (h => h >= 5 && h <= 21)(+fmt(h.t, { hour: "numeric", hourCycle: "h23" })));
  const strip = hrs.length ? `<div class="scroll"><table class="trip-hours"><tr>${hrs.map(h => `<td class="${(h.snow ?? 0) >= 0.1 ? "snowy" : ""}"><div class="th-t">${esc(fmt(h.t, { hour: "numeric" }).replace(" ", "").toLowerCase())}</div><div class="th-i">${wicon(wmoInfo(h.code)[0], (x => x < 7 || x >= 17)(+fmt(h.t, { hour: "numeric", hourCycle: "h23" })))}</div><div class="th-v">${T(h.temp)}</div><div class="th-s">${(h.snow ?? 0) >= 0.05 ? "❄️" + (metric() ? (h.snow * 2.54).toFixed(1) : h.snow.toFixed(1)) : (h.precip ?? 0) >= 0.01 ? "💧" : "&nbsp;"}</div><div class="th-g">${isNum(h.gust) ? Math.round(metric() ? h.gust * 1.609 : h.gust) : ""}</div></td>`).join("")}</tr></table></div>
    <p class="sub2">Echo Summit by the hour: temperature, snow that hour (${metric() ? "cm" : "in"}), gusts (${metric() ? "km/h" : "mph"}).</p>` : "";
  return `<div class="panel"><h3>Weather along the drive</h3>
    <div class="seg trip-seg" role="group" aria-label="Day">${keys.map(x => `<button data-day="${x}" aria-pressed="${x === k}" class="${trip.includes(x) ? "tripday" : ""}">${x === today ? "Today" : esc(fmt(localHourStart(x, 12, TZ), { weekday: "short", day: "numeric" }))}${trip.includes(x) ? " 🚗" : ""}</button>`).join("")}</div>
    ${o ? `<div class="trip-out"><span class="flag ${LVL[o.level]}">${LVL_IC[o.level]} ${esc(o.head)}</span><div class="trip-sub">${esc(o.why)}</div></div>` : ""}
    ${timeline}
    <div class="scroll"><table class="trip-table"><thead><tr><th></th><th>High / low</th><th>Snow</th><th>Rain</th><th>Gusts<br>${metric() ? "km/h" : "mph"}</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${snowLine ? `<p class="trip-sub">${snowLine}</p>` : ""}${strip}
    <p class="hint">Open-Meteo's blend of weather models, set to each stop's real elevation, updated ${esc(ago(tr.wx.at))}. For South Lake Tahoe itself, the Forecast tab's Tahoe button compares every source.</p></div>`;
}
function camsHtml() {
  const bust = Math.floor(Date.now() / 300000);
  return `<div class="panel"><h3>📷 Cameras on US-50 <span class="sub2">· west to east, refreshed every few minutes by Caltrans</span></h3>
    <div class="trip-cams">${CAMS.map(([name, slug]) => `<a href="https://cwwp2.dot.ca.gov/data/d3/cctv/image/${slug}/${slug}.jpg?${bust}" target="_blank" rel="noopener"><img loading="lazy" alt="Camera: ${esc(name)}" src="https://cwwp2.dot.ca.gov/data/d3/cctv/image/${slug}/${slug}.jpg?${bust}" onerror="this.closest('a').classList.add('dead')"><span>${esc(name)}</span></a>`).join("")}</div></div>`;
}
function worksHtml() {
  const c = tr.roads?.closures;
  if (!c) return "";
  const line = x => `<li class="${x.kind === "Full" ? "tl-3" : ""}"><b>${esc(x.kind === "Full" ? "Full closure" : x.kind === "One-Way Traffic" ? "One-way traffic control" : x.kind === "Alternating Lanes" ? "Alternating lanes" : "Lane closure")}</b> ${esc(x.dir.toLowerCase())}bound near ${esc(x.near)} <span class="sub2">(${esc(x.from)} to ${esc(x.to)})</span> · ${esc(x.work.toLowerCase())}${isNum(x.delay) && x.delay > 0 ? ` · about ${x.delay} min delay` : ""}<div class="sub2">${esc(when(x.start))} to ${x.end ? esc(when(x.end)) : "until further notice"}</div></li>`;
  const today = dayKey(Date.now(), TZ);
  return `<div class="panel"><h3>🚧 Planned roadwork on US-50 <span class="sub2">· Placerville to South Lake Tahoe</span></h3>
    ${today <= TRIP.ret ? `<div class="trip-area">On your trip days</div>${c.trip.length ? `<ul class="trip-list">${c.trip.map(line).join("")}</ul>` : `<p class="trip-sub">Nothing scheduled so far. Caltrans usually posts work about a week ahead, and pauses most of it over the holidays.</p>`}` : ""}
    <div class="trip-area">Next two days</div>${c.soon.length ? `<ul class="trip-list">${c.soon.map(line).join("")}</ul>` : `<p class="trip-sub">Nothing scheduled.</p>`}</div>`;
}
const knowHtml = () => `<div class="panel"><h3>Good to know</h3><ul class="trip-list">
    <li><b>Carry chains that fit your tires</b>, even with four-wheel drive: when controls are up you can be turned around without them. Practice putting them on once at home. Chain installers work the checkpoints for a fee (cash), but can't sell you chains.</li>
    <li><b>Check before you leave Placerville</b>: it's the last easy place to wait out a closure or buy chains. Controls on US-50 usually start between Pollock Pines and Twin Bridges and run over Echo Summit to Meyers.</li>
    <li><b>Fill the tank in Placerville or Pollock Pines</b> and bring water, snacks, warm layers, a scraper and a phone charger. A storm delay over the summit can add hours.</li>
    <li><b>Timing:</b> late-December daylight runs about 7:15am to 4:45pm. Leaving Napa at 11am puts you over Echo Summit around 1:45pm, the warmest part of the day, and at the lake a little after 2. Roads re-freeze quickly after sunset, so don't let the start slip much. Heading home at 10:30am puts you over the summit about 10:50, when shaded corners can still be icy from the night: take the first miles out of Meyers gently.</li>
    <li><b>Holiday traffic:</b> the days around New Year's are among the busiest of the year into Tahoe. An 11am start will meet the mid-day flow, so allow extra time through Sacramento, Placerville and Meyers.</li>
    <li><b>If US-50 closes:</b> I-80 over Donner Summit to Truckee, then Hwy 89 south along the lake (about an hour longer; Emerald Bay closes in heavy snow), or Hwy 88 over Carson Pass to Hwy 89 through Luther Pass. Both are shown under Chain controls above. A storm that closes one usually affects all three.</li>
    <li><b>Live map:</b> <a href="https://quickmap.dot.ca.gov/" target="_blank" rel="noopener">Caltrans QuickMap</a> shows chain controls, closures, snowplows and every camera. <a href="https://roads.dot.ca.gov/roadscell.php?roadnumber=50" target="_blank" rel="noopener">Caltrans US-50 conditions</a> · phone 1-800-427-7623 · <a href="https://www.weather.gov/sto/" target="_blank" rel="noopener">NWS Sacramento</a> and <a href="https://www.weather.gov/rev/" target="_blank" rel="noopener">NWS Reno</a> post Sierra storm briefings.</li>
  </ul></div>`;

function render() {
  const el = $("tripBody");
  if (!el || $("viewTrip").hidden) return;
  const open = [...el.querySelectorAll("details")].map(d => d.open), y = window.scrollY;
  el.innerHTML = headHtml() + goHtml() + nowHtml() + alertsHtml() + chainHtml() + textHtml() + signsHtml() + routeHtml() + camsHtml() + worksHtml() + knowHtml();
  el.querySelectorAll("details").forEach((d, i) => { if (open[i]) d.open = true; });
  el.querySelectorAll(".trip-seg button").forEach(b => b.addEventListener("click", () => { tr.day = b.dataset.day; render(); }));
  window.scrollTo(0, y);
}
export const renderTrip = render;
