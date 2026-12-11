// Trip tab: the drive from Vallejo to South Lake Tahoe. Live chain controls and signs straight
// from Caltrans, their written highway conditions and planned roadwork (saved every half hour
// by scripts/roads.mjs), weather alerts, the forecast at each stop along the way, and cameras.
import { getJSON, isNum, dayKey, localHourStart, wmoInfo } from "./sources.js";
import { $, esc, T, store } from "./common.js";
import { wicon } from "./icons.js";
import { climateFor } from "./climateview.js";
import { normalFor } from "./climo.js";
import { TRIP, tripDays, WAYPOINTS, ROADS, CHAIN, chainRank, ccUrl, cmsUrl, parseChain, parseSigns, roadChain, QUIET, textLevel, dayWeather, driveOutlook } from "./trip.js";

const TZ = TRIP.tz, DAY = 864e5;
const RAW = "https://raw.githubusercontent.com/wackywombaCL/weather-compare/main/data/roads.json";
const CAMS = [
  ["Placerville", "hwy50atbedford"], ["Camino", "snowed50eb1"], ["Pollock Pines", "slyparked50eb1"], ["Riverton", "hwy50atrivertonsandhouse"],
  ["Wrights Lake", "hwy50atwrightslake2"], ["Twin Bridges", "hwy50attwinbridges"], ["Sierra-at-Tahoe turnoff", "hwy50atsierraeb"], ["Echo Summit", "hwy50atechosummit"],
  ["Meyers", "hwy50atmeyers"], ["South Lake Tahoe (Hwy 89)", "hwy50athwy89"],
];
const ALERT_POINTS = ["vallejo", "sac", "pollock", "echo", "slt"];
const tr = { roads: null, chain: null, signs: null, wx: null, alerts: null, at: 0, day: null, loading: null, err: {} };

const fmt = (ms, o) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, ...o }).format(ms);
const clock = ms => fmt(ms, { hour: "numeric", minute: "2-digit" }).replace(" ", "").toLowerCase();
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
async function loadSaved() {
  const bust = "?t=" + Math.floor(Date.now() / 300000);
  for (const url of [RAW + bust, new URL("../data/roads.json", import.meta.url).href + bust]) {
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
// The forecast at every stop, hour by hour for 16 days (Open-Meteo's blend of models, set to each stop's real elevation).
async function loadWeather() {
  const list = n => WAYPOINTS.map(n).join(",");
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${list(w => w.lat)}&longitude=${list(w => w.lon)}&elevation=${list(w => Math.round(w.elev * 0.3048))}` +
    `&hourly=temperature_2m,precipitation,snowfall,precipitation_probability,weather_code,wind_gusts_10m,freezing_level_height&daily=sunrise,sunset&forecast_days=16` +
    `&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&timeformat=unixtime&timezone=${encodeURIComponent(TZ)}`;
  const j = await getJSON(url, { tries: 2 });
  const out = { at: Date.now(), by: {}, sun: {} };
  (Array.isArray(j) ? j : [j]).forEach((r, i) => {
    const w = WAYPOINTS[i], h = r.hourly || {}, u = r.hourly_units || {};
    const snowK = /cm/i.test(u.snowfall || "") ? 1 / 2.54 : 1, fzK = /ft/i.test(u.freezing_level_height || "") ? 1 : 3.28084;
    out.by[w.id] = (h.time || []).map((t, k) => ({ t: t * 1000, temp: h.temperature_2m?.[k], precip: h.precipitation?.[k], snow: isNum(h.snowfall?.[k]) ? h.snowfall[k] * snowK : null,
      pop: h.precipitation_probability?.[k], code: h.weather_code?.[k], gust: h.wind_gusts_10m?.[k], fzl: isNum(h.freezing_level_height?.[k]) ? h.freezing_level_height[k] * fzK : null }));
    if (w.id === "slt") (r.daily?.time || []).forEach((t, k) => { out.sun[dayKey(t * 1000 + 12 * 3600e3, TZ)] = [r.daily.sunrise?.[k] * 1000, r.daily.sunset?.[k] * 1000]; });
  });
  return out;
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
    wxFresh ? null : step("wx", loadWeather()),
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
    <span class="sub2">${esc(dayLbl(days[0]))} – ${esc(dayLbl(days.at(-1)))} · <b>${phase}</b> · about ${TRIP.miles} miles, ${TRIP.hours} hours on dry roads: I-80 to Sacramento, then US-50 over Echo Summit (${feet(7382)})</span></div>`;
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
function tripDaysHtml() {
  const days = tripDays(), today = dayKey(Date.now(), TZ);
  if (today > TRIP.ret) return "";
  const roles = k => k === TRIP.depart ? "Drive up" : k === TRIP.ret ? "Drive home" : "At the lake";
  const opens = dayKey(localHourStart(TRIP.depart, 12, TZ) - 15 * DAY, TZ), firm = dayKey(localHourStart(TRIP.depart, 12, TZ) - 5 * DAY, TZ);
  const cards = days.map(k => {
    const far = Math.round((localHourStart(k, 12, TZ) - localHourStart(today, 12, TZ)) / DAY);
    const s = dayAt("echo", k), lake = dayAt("slt", k), o = k === TRIP.depart || k === TRIP.ret ? outlookFor(k) : null;
    const nm = normalFor(climateFor("tahoe"), k), sun = tr.wx?.sun[k];
    let body;
    if (!tr.wx) body = `<div class="trip-sub">${tr.err.wx ? `Forecast not available right now (${esc(tr.err.wx)}).` : "Loading the forecast…"}</div>`;
    else if (!s || !lake) body = `<div class="trip-sub">Too far out for a forecast: this day comes into range around <b>${esc(dayLbl(dayKey(localHourStart(k, 12, TZ) - 15 * DAY, TZ)))}</b>.</div>`;
    else body = `${o ? `<div class="trip-out"><span class="flag ${LVL[o.level]}">${LVL_IC[o.level]} ${esc(o.head)}</span><div class="trip-sub">${esc(o.why)}</div></div>` : ""}
      <div class="trip-nums"><span><b>South Lake Tahoe</b> ${T(lake.hi)} / ${T(lake.lo)}${lake.snow >= 0.1 ? ` · ❄️ ${snowTxt(lake.snow)}` : lake.precip >= 0.01 ? ` · 💧 ${rainTxt(lake.precip)}` : ""}</span>
      <span><b>Echo Summit</b> ${T(s.hi)} / ${T(s.lo)}${s.snow >= 0.1 ? ` · ❄️ ${snowTxt(s.snow)}` : s.precip >= 0.01 ? ` · 💧 ${rainTxt(s.precip)}` : ""}${isNum(s.gust) && s.gust >= 25 ? ` · 💨 ${mphTxt(s.gust)}` : ""}</span></div>
      ${far > 7 ? `<div class="sub2">Early look, ${far} days out: expect this to change.</div>` : ""}`;
    return `<div class="trip-day${o ? " lvl-" + LVL[o.level] : ""}"><div class="trip-dayhead"><b>${esc(dayLbl(k, true))}</b><span class="sub2">${roles(k)}</span></div>${body}
      <div class="sub2">${nm && isNum(nm[0]) ? `Normal at the lake: ${T(nm[0])} / ${T(nm[1])}` : ""}${sun && isNum(sun[0]) ? `${nm ? " · " : ""}Sunrise ${esc(clock(sun[0]))}, sunset ${esc(clock(sun[1]))}` : nm ? " · Sunrise about 7:15am, sunset about 4:45pm" : ""}</div></div>`;
  }).join("");
  const note = today < opens ? `The forecast first reaches ${esc(dayLbl(TRIP.depart))} on <b>${esc(dayLbl(opens))}</b>, and becomes dependable about five days out (${esc(dayLbl(firm))}).` : today < firm ? `Forecasts this far ahead are a rough guide. They become dependable about five days out (${esc(dayLbl(firm))}).` : "";
  return `<div class="panel"><h3>Your trip days</h3><div class="trip-days">${cards}</div>${note ? `<p class="hint">${note}</p>` : ""}</div>`;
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
  const snowLine = s && isNum(s.fzlMin) ? `Freezing level ${feet(s.fzlMin) === feet(s.fzlMax) ? "about " + feet(s.fzlMin) : `${feet(s.fzlMin)} to ${feet(s.fzlMax)}`} over Echo Summit. Snow usually falls to about ${feet(1000)} below it${s.fzlMin - 1000 < 7382 && s.precip >= 0.05 ? `, so <b>${s.fzlMin - 1000 < 4000 ? "snow could reach down to Pollock Pines or lower" : s.fzlMin - 1000 < 6200 ? "snow could reach the canyon above Kyburz" : "the summit is in the snow"}</b>` : ""}.` : "";
  // The pass hour by hour, daylight and evening.
  const hrs = (tr.wx.by.echo || []).filter(h => dayKey(h.t, TZ) === k && (h => h >= 5 && h <= 21)(+fmt(h.t, { hour: "numeric", hourCycle: "h23" })));
  const strip = hrs.length ? `<div class="scroll"><table class="trip-hours"><tr>${hrs.map(h => `<td class="${(h.snow ?? 0) >= 0.1 ? "snowy" : ""}"><div class="th-t">${esc(fmt(h.t, { hour: "numeric" }).replace(" ", "").toLowerCase())}</div><div class="th-i">${wicon(wmoInfo(h.code)[0], (x => x < 7 || x >= 17)(+fmt(h.t, { hour: "numeric", hourCycle: "h23" })))}</div><div class="th-v">${T(h.temp)}</div><div class="th-s">${(h.snow ?? 0) >= 0.05 ? "❄️" + (metric() ? (h.snow * 2.54).toFixed(1) : h.snow.toFixed(1)) : (h.precip ?? 0) >= 0.01 ? "💧" : "&nbsp;"}</div><div class="th-g">${isNum(h.gust) ? Math.round(metric() ? h.gust * 1.609 : h.gust) : ""}</div></td>`).join("")}</tr></table></div>
    <p class="sub2">Echo Summit by the hour: temperature, snow that hour (${metric() ? "cm" : "in"}), gusts (${metric() ? "km/h" : "mph"}).</p>` : "";
  return `<div class="panel"><h3>Weather along the drive</h3>
    <div class="seg trip-seg" role="group" aria-label="Day">${keys.map(x => `<button data-day="${x}" aria-pressed="${x === k}" class="${trip.includes(x) ? "tripday" : ""}">${x === today ? "Today" : esc(fmt(localHourStart(x, 12, TZ), { weekday: "short", day: "numeric" }))}${trip.includes(x) ? " 🚗" : ""}</button>`).join("")}</div>
    ${o ? `<div class="trip-out"><span class="flag ${LVL[o.level]}">${LVL_IC[o.level]} ${esc(o.head)}</span><div class="trip-sub">${esc(o.why)}</div></div>` : ""}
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
    <li><b>Timing:</b> late-December daylight runs about 7:15am to 4:45pm. Crossing mid-day is warmest; roads re-freeze quickly after sunset.</li>
    <li><b>Holiday traffic:</b> the days around New Year's are among the busiest of the year into Tahoe. Leaving early in the morning usually beats the afternoon backup through Placerville and Meyers.</li>
    <li><b>If US-50 closes:</b> I-80 over Donner Summit to Truckee, then Hwy 89 south along the lake (about an hour longer; Emerald Bay closes in heavy snow), or Hwy 88 over Carson Pass to Hwy 89 through Luther Pass. Both are shown under Chain controls above. A storm that closes one usually affects all three.</li>
    <li><b>Live map:</b> <a href="https://quickmap.dot.ca.gov/" target="_blank" rel="noopener">Caltrans QuickMap</a> shows chain controls, closures, snowplows and every camera. <a href="https://roads.dot.ca.gov/roadscell.php?roadnumber=50" target="_blank" rel="noopener">Caltrans US-50 conditions</a> · phone 1-800-427-7623 · <a href="https://www.weather.gov/sto/" target="_blank" rel="noopener">NWS Sacramento</a> and <a href="https://www.weather.gov/rev/" target="_blank" rel="noopener">NWS Reno</a> post Sierra storm briefings.</li>
  </ul></div>`;

function render() {
  const el = $("tripBody");
  if (!el || $("viewTrip").hidden) return;
  const open = [...el.querySelectorAll("details[open]")].length > 0, y = window.scrollY;
  el.innerHTML = headHtml() + nowHtml() + alertsHtml() + tripDaysHtml() + chainHtml() + textHtml() + signsHtml() + routeHtml() + camsHtml() + worksHtml() + knowHtml();
  if (open) el.querySelector("details.trip-more")?.setAttribute("open", "");
  el.querySelectorAll(".trip-seg button").forEach(b => b.addEventListener("click", () => { tr.day = b.dataset.day; render(); }));
  window.scrollTo(0, y);
}
export const renderTrip = render;
