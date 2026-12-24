// Trip tab: the drive from Napa to Las Vegas and back. The outlook for each drive (fog, wind,
// rain or snow at each stop at the time you'd pass it), the weather in Las Vegas each day,
// Caltrans' highway conditions on the route, I-15's chain controls over Mountain Pass, planned
// closures, weather alerts along the way, and cameras. Road data is saved every half hour by
// scripts/roads.mjs; the forecast and I-15's chain controls are read live.
import { getJSON, isNum, dayKey, localHourStart, wmoInfo } from "./sources.js";
import { $, esc, T, store } from "./common.js";
import { wicon } from "./icons.js";
import { climateFor } from "./climateview.js";
import { normalFor } from "./climo.js";
import { TRIP, tripDays, driveDays, WAYPOINTS, DEST, ROADS, CHAIN, CAMS, camUrl, ccUrl, parseChain, roadChain, routeItems, dayWeather, driveOutlook, LEVELS, hourLabel, DRIVE_ALERT } from "./trip.js";
import { fetchRouteWeather, fetchNwsDest } from "./tripwx.js";

const TZ = TRIP.tz, DAY = 864e5;
const RAW = "https://raw.githubusercontent.com/wackywombaCL/weather-compare/main/data/";
const tr = { roads: null, chain: null, wx: null, nws: null, log: null, alerts: null, at: 0, day: null, loading: null, err: {} };

const fmt = (ms, o) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, ...o }).format(ms);
const clock = ms => fmt(ms, { hour: "numeric", minute: "2-digit" }).replace(":00", "").replace(" ", "").toLowerCase();
const dayLbl = (key, long = false) => fmt(localHourStart(key, 12, TZ), long ? { weekday: "long", month: "short", day: "numeric" } : { weekday: "short", month: "short", day: "numeric" });
const when = ms => { if (!isNum(ms)) return ""; const k = dayKey(ms, TZ), today = dayKey(Date.now(), TZ); return (k === today ? "" : dayLbl(k) + ", ") + clock(ms); };
const ago = ms => { const m = Math.round((Date.now() - ms) / 60e3); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} hr ago` : `${Math.round(m / 1440)} days ago`; };
const metric = () => store.get("wc.units", "F") === "C";
const rainTxt = inch => !isNum(inch) || inch < 0.01 ? "—" : metric() ? `${(inch * 25.4).toFixed(1)} mm` : `${inch.toFixed(2)} in`;
const feet = ft => !isNum(ft) ? "—" : metric() ? `${Math.round(ft * 0.3048 / 10) * 10} m` : `${(ft < 1000 ? Math.round(ft / 10) * 10 : Math.round(ft / 100) * 100).toLocaleString("en-US")} ft`;
const mphTxt = v => !isNum(v) ? "—" : metric() ? `${Math.round(v * 1.609)} km/h` : `${Math.round(v)} mph`;
const short = w => w.name.replace(/ \(.*\)$/, "");
const KIND_IC = { fog: "🌫️", wind: "💨", snow: "❄️", rain: "🌧️", ice: "🧊" };

// ---------- Loading ----------
async function loadSaved(name) {
  const bust = "?t=" + Math.floor(Date.now() / 300000);
  for (const url of [RAW + name + bust, new URL("../data/" + name, import.meta.url).href + bust]) {
    try { const r = await fetch(url, { cache: "no-store" }); if (r.ok) return await r.json(); } catch {}
  }
  return null;
}
async function loadChain() {
  const roads = ROADS.filter(r => r.district), points = {};
  await Promise.all([...new Set(roads.map(r => r.district))].map(async d => { points[d] = parseChain(await getJSON(ccUrl(d), { tries: 2 })); }));
  return { at: Date.now(), live: true, roads: roads.map(r => roadChain(r, points[r.district])) };
}
async function loadAlerts() {
  const seen = new Map();
  await Promise.all(WAYPOINTS.map(async w => {
    try {
      const j = await getJSON(`https://api.weather.gov/alerts/active?point=${w.lat},${w.lon}`, { tries: 1 });
      for (const f of j.features || []) { const p = f.properties; if (!p?.event) continue; const a = seen.get(p.id) || seen.set(p.id, { event: p.event, headline: p.headline, ends: Date.parse(p.ends || p.expires), onset: Date.parse(p.onset || p.effective), places: [] }).get(p.id); a.places.push(short(w)); }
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
  const mine = v => v && v.trip === TRIP.id ? v : Promise.reject(new Error("not available yet"));
  tr.loading = Promise.all([
    step("roads", loadSaved("roads.json").then(mine)), step("chain", loadChain()), step("alerts", loadAlerts()),
    wxFresh ? null : step("wx", fetchRouteWeather()), wxFresh ? null : step("nws", fetchNwsDest()),
    step("log", loadSaved("trip.json").then(mine)),
  ]).finally(() => { tr.loading = null; });
  return tr.loading;
}
export function showTrip(force = false) { render(); return load(force); }

// ---------- Pieces ----------
const hoursAt = (id, key) => (tr.wx?.by[id] || []).filter(h => dayKey(h.t, TZ) === key);
const destDay = key => dayWeather(hoursAt(DEST.id, key));
const startOf = key => { const h = key === TRIP.ret ? TRIP.retHour : TRIP.departHour; return localHourStart(key, Math.floor(h), TZ) + (h % 1) * 3600e3; };
const outlookFor = key => tr.wx ? driveOutlook(tr.wx.by, startOf(key), key === TRIP.ret) : null;
const chainNow = () => tr.chain || (tr.roads?.chain ? { ...tr.roads.chain, live: false } : null);
const reports = () => ROADS.flatMap(r => routeItems(r, tr.roads?.text?.[r.hwy]).map(x => ({ road: r, ...x })));
const role = k => k === TRIP.depart ? `Drive there · leave Napa ${hourLabel(TRIP.departHour)}` : k === TRIP.ret ? `Drive home · leave ${TRIP.place} ${hourLabel(TRIP.retHour)}` : `In ${TRIP.place}`;
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

function headHtml() {
  const today = dayKey(Date.now(), TZ), days = tripDays();
  const n = Math.round((localHourStart(TRIP.depart, 12, TZ) - localHourStart(today, 12, TZ)) / DAY);
  const phase = today > TRIP.ret ? "Trip finished" : today >= TRIP.depart ? (today === TRIP.depart ? "Driving there today" : today === TRIP.ret ? "Driving home today" : `In ${TRIP.place}`) : n === 1 ? "Leaving tomorrow" : `Leaving in ${n} days`;
  return `<div class="nflhead"><h2>🚗 ${esc(TRIP.title)}</h2>
    <span class="sub2">${esc(dayLbl(days[0]))} – ${esc(dayLbl(days.at(-1)))} · <b>${phase}</b> · leaving Napa about ${hourLabel(TRIP.departHour)}, heading home about ${hourLabel(TRIP.retHour)} · about ${TRIP.miles} miles, ${TRIP.hours} hours of driving plus stops: Hwy 12 through the Delta, I-5 down the valley, Hwy 58 over Tehachapi Pass to Barstow, then I-15 over Mountain Pass (${feet(4730)})</span></div>`;
}

// The headline panel: each drive's outlook and each day in Las Vegas.
function outlookHtml() {
  const today = dayKey(Date.now(), TZ);
  if (today > TRIP.ret) return "";
  const loading = !tr.wx && !tr.err.wx, closed = reports().filter(x => x.lvl === 3);
  const cards = tripDays().filter(k => k >= today).map(k => {
    const drive = driveDays().includes(k), o = drive ? outlookFor(k) : null, d = destDay(k), sun = tr.wx?.sun[k];
    const nm = normalFor(climateFor(TRIP.loc), k), nt = (tr.nws?.periods || []).filter(p => p.day === k);
    const lvl = o ? (closed.length && k === today ? 3 : o.level) : null;
    const far = Math.round((localHourStart(k, 12, TZ) - localHourStart(today, 12, TZ)) / DAY);
    let body = "";
    if (drive) {
      if (!o) body += `<div class="trip-sub">${loading ? "Loading…" : "Not in forecast range yet."}</div>`;
      else {
        const top = [...o.hazards].sort((a, b) => b.level - a.level || a.at - b.at).filter((z, i, a) => a.findIndex(y => y.kind === z.kind && y.w.id === z.w.id) === i).slice(0, 4);
        body += `<div class="trip-sub"><b>${esc(cap(o.head))}.</b> Arrive about <b>${esc(clock(o.arrive))}</b> <span class="sub2">(driving time plus about an hour of stops)</span></div>
          ${top.length ? `<ul class="trip-list">${top.map(z => `<li class="tl-${z.level >= 2 ? 2 : 1}">${KIND_IC[z.kind] || ""} ${esc(clock(z.at))} ${esc(short(z.w))}: ${esc(z.text)}</li>`).join("")}</ul>` : ""}`;
      }
    }
    if (d) body += `<div class="trip-nums"><span><b>${esc(TRIP.place)}</b> ${wicon(wmoInfo(d.code)[0], false)} ${T(d.hi)} / ${T(d.lo)} · ${esc((nt.find(p => p.daytime)?.short || wmoInfo(d.code)[1]))}${d.pop >= 20 ? ` · 💧 ${Math.round(d.pop)}%` : ""}${isNum(d.gust) && d.gust >= 25 ? ` · 💨 ${mphTxt(d.gust)}` : ""}</span></div>`;
    else if (!drive) body += `<div class="trip-sub">${loading ? "Loading…" : "Not in forecast range yet."}</div>`;
    if (nt.length && far <= 7) body += `<details class="trip-more"><summary>Weather Service forecast for ${esc(TRIP.place)}</summary><ul class="trip-list">${nt.map(p => `<li><b>${esc(p.name)}:</b> ${esc(p.text)}</li>`).join("")}</ul></details>`;
    return `<div class="trip-day${lvl != null ? " lvl-" + LEVELS[lvl].key : ""}"><div class="trip-dayhead"><b>${esc(dayLbl(k, true))}</b><span class="sub2">${esc(role(k))}</span></div>
      ${lvl != null ? `<span class="flag ${LEVELS[lvl].key}">${LEVELS[lvl].icon} ${esc(closed.length && k === today ? "Closure on the route" : LEVELS[lvl].word)}</span>` : ""}${body}
      <div class="sub2">${nm && isNum(nm[0]) ? `Normal in ${esc(TRIP.place)}: ${T(nm[0])} / ${T(nm[1])}` : ""}${sun && isNum(sun[0]) ? `${nm && isNum(nm[0]) ? " · " : ""}Sunrise ${esc(clock(sun[0]))}, sunset ${esc(clock(sun[1]))}` : ""}${far > 7 ? ` · ${far} days out: an early look` : ""}</div></div>`;
  }).join("");
  const next = driveDays().find(k => k >= today), o = next && outlookFor(next);
  const lvl = closed.length ? 3 : o?.level;
  const last = tr.log?.latest;
  return `<div class="panel go"><div class="go-head lvl-${lvl != null ? LEVELS[lvl].key : "wait"}"><div class="trip-kicker">Trip outlook${next ? ` · next drive ${esc(dayLbl(next))}` : ""}</div>
      <div class="trip-big">${lvl != null ? `${LEVELS[lvl].icon} ${closed.length ? "Closure on the route right now" : esc(LEVELS[lvl].word)}` : loading ? "⏳ Loading the forecast…" : "Forecast not available right now"}</div>
      <div class="go-note">Phone updates every morning about 9:30, plus about ${hourLabel(TRIP.preDriveHour)} on each driving day. Closures, I-15 chain controls and weather alerts on the route are sent as they happen from ${esc(dayLbl(TRIP.alertFrom))}.${last ? ` <span class="sub2">Last update: ${esc(when(last.at))}.</span>` : ""}</div></div>
    <div class="trip-days">${cards}</div>
    <details class="trip-more"><summary>How the drive outlook works</summary><ul class="trip-list">
      <li>For each stop, the forecast for the hour you'd pass it, leaving at the planned time and allowing about an hour of stops over the whole drive.</li>
      <li><b>Fog:</b> visibility under a mile is patchy fog; under a quarter mile is dense fog. Tule fog fills the Delta and the valley on calm winter mornings and can drop to near zero.</li>
      <li><b>Wind:</b> gusts of 40+ mph are worth knowing, 50+ make high-profile vehicles hard to handle (Tehachapi, Mojave and the I-15 desert are known for it), 65+ are dangerous.</li>
      <li><b>Snow:</b> rare but possible over Tehachapi Pass (${feet(4030)}) and Mountain Pass (${feet(4730)}). Caltrans closes Hwy 58 or I-15 when it sticks.</li>
      <li>The forecast is Open-Meteo's blend of weather models at each stop's real elevation. ${esc(TRIP.place)}'s daily wording comes from the National Weather Service in Las Vegas.</li>
    </ul></details></div>`;
}

function nowHtml() {
  const c = chainNow(), i15 = c?.roads.find(r => r.id === "i15"), items = reports(), txt = tr.roads?.text;
  const closed = items.filter(x => x.lvl === 3);
  const lvl = !txt && !c ? null : closed.length ? 3 : i15?.rank ? 2 : items.length ? 1 : 0;
  const head = lvl == null ? "Checking Caltrans…" : closed.length ? "Closure on the route" : i15?.rank ? `Chain controls on I-15: ${esc(i15.worst)}` : items.length ? "Open, with a few reports" : "Route open: no closures or restrictions reported";
  const warn = (tr.alerts || []).filter(a => DRIVE_ALERT(a.event));
  const asOf = txt && Object.values(txt)[0]?.asOf;
  return `<div class="panel trip-now lvl-${lvl == null ? "wait" : ["ok", "note", "sig", "sig"][lvl]}">
    <div class="trip-kicker">Roads right now${asOf ? ` · Caltrans, as of ${esc(asOf.replace(/^\w+, /, ""))}` : ""}</div>
    <div class="trip-big">${lvl == null ? "⏳" : ["✓", "👀", "⛓️", "🚫"][lvl]} ${head}</div>
    ${i15?.active.length ? `<ul class="trip-list">${i15.active.map(p => `<li><b>${esc(p.status)}</b> ${esc(p.dir.toLowerCase())}bound, ${esc(p.name)}${p.at ? ` <span class="sub2">since ${esc(when(p.at))}</span>` : ""}</li>`).join("")}</ul><p class="trip-rule">${esc(CHAIN[i15.worst]?.plain || "")}</p>` : ""}
    ${items.length ? `<ul class="trip-list">${items.map(x => `<li class="tl-${x.lvl}"><b>${esc(x.road.name)}:</b> ${esc(x.t)}</li>`).join("")}</ul>` : ""}
    ${warn.length ? `<div class="flags">${warn.map(a => `<span class="flag ${/Warning/.test(a.event) ? "sig" : "note"}">⚠️ ${esc(a.event)} · ${esc([...new Set(a.places)].slice(0, 3).join(", "))}</span>`).join("")}</div>` : ""}
    ${!txt && tr.err.roads ? `<div class="trip-sub">Caltrans' highway conditions aren't available right now. Call 1-800-427-7623 or check QuickMap below.</div>` : ""}
    <div class="trip-sub sub2">Nevada's stretch (Primm to Las Vegas) isn't covered by Caltrans: see <a href="https://www.nvroads.com/" target="_blank" rel="noopener">nvroads.com</a> or call 511 in Nevada.</div>
  </div>`;
}
function alertsHtml() {
  if (!tr.alerts?.length) return "";
  return `<div class="trip-alerts">${tr.alerts.map(a => `<div class="nwsalert ${/Warning/.test(a.event) ? "warn" : ""}"><b>⚠️ ${esc(a.event)}</b> · ${esc([...new Set(a.places)].join(", "))}${isNum(a.ends) ? ` <span class="sub2">until ${esc(when(a.ends))}</span>` : ""}<div>${esc(a.headline || "")}</div></div>`).join("")}</div>`;
}
function roadsHtml() {
  const t = tr.roads?.text;
  if (!t) return tr.err.roads ? `<div class="panel"><h3>Caltrans highway conditions</h3><p class="empty">Not available right now.</p></div>` : "";
  const c = chainNow();
  const hw = ROADS.map(r => {
    const items = routeItems(r, t[r.hwy]), ch = c?.roads.find(x => x.id === r.id);
    return `<div class="trip-hw"><b>${esc(r.name)}</b> <span class="sub2">${esc(r.sub)}</span>${ch ? ` <span class="flag ${ch.rank ? "sig" : "ok"}">${ch.rank ? "⛓️ " + esc(ch.worst) : "✓ No chain controls"}</span>` : ""}
      ${items.length ? `<ul class="trip-list">${items.map(x => `<li class="tl-${x.lvl}">${esc(x.t)}</li>`).join("")}</ul>` : `<div class="sub2">${t[r.hwy] ? "Nothing reported on your stretch." : "Not checked yet."}</div>`}</div>`;
  }).join("");
  const signs = tr.roads?.signs?.list || [];
  return `<div class="panel"><h3>Caltrans highway conditions</h3>${hw}
    ${signs.length ? `<div class="trip-area">Highway signs on the route</div><ul class="trip-list">${signs.map(x => `<li><span class="trip-sign">${x.lines.map(esc).join(" · ")}</span> <span class="sub2">${esc(x.route)} ${esc(x.dir.toLowerCase())}bound, ${esc(x.near || x.name)}</span></li>`).join("")}</ul>` : ""}
    <details class="trip-more"><summary>What R-1, R-2 and R-3 mean (I-15 over Mountain Pass)</summary><ul class="trip-list">${["R-1", "R-2", "R-3"].map(k => `<li><b>${k}:</b> ${esc(CHAIN[k].plain)}</li>`).join("")}</ul></details>
    <p class="hint">Caltrans' own wording, only the reports about the stretches you drive, checked every half hour${tr.roads.updated ? ` (last ${esc(ago(tr.roads.updated))})` : ""}. By phone: 1-800-427-7623.</p></div>`;
}
function routeHtml() {
  if (!tr.wx) return `<div class="panel"><h3>Weather along the drive</h3><p class="empty">${tr.err.wx ? `The forecast isn't available right now (${esc(tr.err.wx)}). Tap ↻ to try again.` : "Loading the forecast…"}</p></div>`;
  const today = dayKey(Date.now(), TZ), have = k => !!dayWeather(hoursAt("mojave", k));
  const keys = [...new Set([...Array.from({ length: 7 }, (_, i) => dayKey(localHourStart(today, 12, TZ) + i * DAY, TZ)), ...tripDays()])].filter(have).sort();
  if (!keys.length) return "";
  const drives = driveDays().filter(k => keys.includes(k) && k >= today);
  if (!keys.includes(tr.day)) tr.day = drives[0] || keys[0];
  const k = tr.day, trip = tripDays();
  // On a driving day: what it's doing at each stop at the time you'd pass it.
  let timeline = "";
  if (driveDays().includes(k)) {
    const o = outlookFor(k), back = k === TRIP.ret;
    if (o) timeline = `<div class="trip-out"><span class="flag ${LEVELS[o.level].key}">${LEVELS[o.level].icon} ${esc(LEVELS[o.level].word)}</span></div>
      <div class="trip-area">${back ? `Leaving ${esc(TRIP.place)} at ${hourLabel(TRIP.retHour)}` : `Leaving Napa at ${hourLabel(TRIP.departHour)}`} <span class="sub2" style="text-transform:none;letter-spacing:0">(about an hour of stops included; traffic not)</span></div>
      <div class="trip-line">${o.items.filter(x => x.h).map(({ w, at, h, hz }) => { const night = (x => x < 7 || x >= 17)(+fmt(at, { hour: "numeric", hourCycle: "h23" })); const bad = hz.reduce((m, z) => Math.max(m, z.level), 0);
        return `<div class="tl-stop${bad >= 2 ? " bad" : bad ? " warn" : ""}${w.pass ? " pass" : ""}"><span class="tl-t">${esc(clock(at))}</span><span class="tl-n">${esc(short(w))}${w.pass ? ` <span class="sub2">${feet(w.elev)}</span>` : ""}</span><span class="tl-w">${wicon(wmoInfo(h.code)[0], night)} ${T(h.temp)}${hz.length ? ` · ${hz.map(z => `${KIND_IC[z.kind] || ""} ${esc(z.text)}`).join(", ")}` : isNum(h.gust) && h.gust >= 25 ? ` · 💨 ${mphTxt(h.gust)}` : ""}</span></div>`; }).join("")}</div>`;
  }
  const rows = WAYPOINTS.map(w => {
    const d = dayWeather(hoursAt(w.id, k));
    if (!d) return "";
    const fog = isNum(d.visMin) && d.visMin < 1 ? (d.visMin < 0.25 ? "dense" : "patchy") : "";
    return `<tr class="${w.pass ? "pass" : ""}"><th>${esc(w.name)}<span class="sub2">${feet(w.elev)}${w.mi ? ` · mile ${w.mi}` : ""}</span></th>
      <td>${T(d.hi)} / ${T(d.lo)}</td><td class="${d.snow >= 0.1 ? "hot" : ""}">${d.snow >= 0.05 ? "❄️ " + d.snow.toFixed(1) + '"' : d.precip >= 0.01 ? rainTxt(d.precip) : "—"}</td><td class="${fog === "dense" ? "hot" : ""}">${fog || "—"}</td><td class="${d.gust >= 45 ? "hot" : ""}">${isNum(d.gust) ? Math.round(metric() ? d.gust * 1.609 : d.gust) : "—"}</td></tr>`;
  }).join("");
  return `<div class="panel"><h3>Weather along the drive</h3>
    <div class="seg trip-seg" role="group" aria-label="Day">${keys.map(x => `<button data-day="${x}" aria-pressed="${x === k}" class="${trip.includes(x) ? "tripday" : ""}">${x === today ? "Today" : esc(fmt(localHourStart(x, 12, TZ), { weekday: "short", day: "numeric" }))}${driveDays().includes(x) ? " 🚗" : ""}</button>`).join("")}</div>
    ${timeline}
    <div class="scroll"><table class="trip-table"><thead><tr><th></th><th>High / low</th><th>Rain / snow</th><th>Fog</th><th>Gusts<br>${metric() ? "km/h" : "mph"}</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint">Whole-day figures for each stop from Open-Meteo's blend of weather models, set to each stop's real elevation, updated ${esc(ago(tr.wx.at))}. For ${esc(TRIP.place)} itself, the Forecast tab's Vegas button compares every source.</p></div>`;
}
function camsHtml() {
  const bust = Math.floor(Date.now() / 300000);
  return `<div class="panel"><h3>📷 Cameras along the way <span class="sub2">· Napa to the Nevada line, refreshed every few minutes by Caltrans</span></h3>
    <div class="trip-cams">${CAMS.map(([name, d, slug]) => { const u = camUrl(d, slug) + "?" + bust; return `<a href="${u}" target="_blank" rel="noopener"><img loading="lazy" alt="Camera: ${esc(name)}" src="${u}" onerror="this.closest('a').classList.add('dead')"><span>${esc(name)}</span></a>`; }).join("")}</div></div>`;
}
function worksHtml() {
  const c = tr.roads?.closures;
  if (!c) return "";
  const kind = x => x.kind === "Full" ? "full closure" : x.kind === "One-Way Traffic" ? "one-way traffic control" : x.kind === "Alternating Lanes" ? "alternating lanes" : "lane closure";
  const line = x => `<li class="${x.kind === "Full" ? "tl-3" : ""}"><b>${esc(x.route)}</b> ${esc(kind(x))} ${esc(x.dir.toLowerCase())}bound near ${esc(x.near)} <span class="sub2">(${esc(x.from)} to ${esc(x.to)})</span> · ${esc(x.work.toLowerCase())}${isNum(x.delay) && x.delay > 0 ? ` · about ${x.delay} min delay` : ""}<div class="sub2">${esc(when(x.start))} to ${x.end ? esc(when(x.end)) : "until further notice"}</div></li>`;
  const today = dayKey(Date.now(), TZ);
  return `<div class="panel"><h3>🚧 Planned roadwork on the route</h3>
    ${today <= TRIP.ret ? `<div class="trip-area">On your driving days</div>${c.trip.length ? `<ul class="trip-list">${c.trip.map(line).join("")}</ul>` : `<p class="trip-sub">Nothing scheduled so far. Caltrans pauses most work over the holidays.</p>`}` : ""}
    <div class="trip-area">Next two days</div>${c.soon.length ? `<ul class="trip-list">${c.soon.map(line).join("")}</ul>` : `<p class="trip-sub">Nothing scheduled.</p>`}
    <p class="hint">Most of these are overnight; they only matter if you're driving through at those hours.</p></div>`;
}
const knowHtml = () => `<div class="panel"><h3>Good to know</h3><ul class="trip-list">
    <li><b>Tule fog</b> is the most likely trouble on a December morning: it settles in the Delta and down I-5 on calm, clear nights and can drop visibility to a few car lengths. If you hit it: low-beam headlights, slow down, leave lots of room, and never stop in a lane. It usually thins by late morning.</li>
    <li><b>Wind:</b> Tehachapi Pass, Mojave and the open desert on I-15 get strong gusts when a storm passes. Caltrans posts high-wind warnings for trucks and trailers; cars are usually fine, but keep both hands on the wheel.</li>
    <li><b>Daylight:</b> sunset is about 4:30pm. Leaving at ${hourLabel(TRIP.departHour)}, the last stretch over Mountain Pass and into Las Vegas is after dark. Coming home, leaving at ${hourLabel(TRIP.retHour)} has you in the valley after dark.</li>
    <li><b>Gas and food:</b> fill up in Barstow. Baker is the last real stop before Primm (about 55 miles, mostly climbing to Mountain Pass) and its prices run high. Kettleman City and Bakersfield are the easy stops on the valley stretch.</li>
    <li><b>Traffic:</b> I-15 near the Nevada line backs up on busy weekends and around New Year's. Leaving Las Vegas on Wednesday the 30th beats the post-New Year's crush toward California.</li>
    <li><b>If Hwy 58 closes</b> over Tehachapi (rare: snow or wind), the way around is I-5 over the Grapevine, then Hwy 14 or I-15 through the Cajon Pass, both much longer. <b>If I-15 closes</b> at Mountain Pass, there's no good way around: wait in Baker or Barstow.</li>
    <li><b>Live map:</b> <a href="https://quickmap.dot.ca.gov/" target="_blank" rel="noopener">Caltrans QuickMap</a> shows closures, chain controls and every camera · Caltrans road conditions by phone 1-800-427-7623 · <a href="https://www.nvroads.com/" target="_blank" rel="noopener">Nevada roads</a> · <a href="https://www.weather.gov/vef/" target="_blank" rel="noopener">NWS Las Vegas</a>.</li>
  </ul></div>`;

function render() {
  const el = $("tripBody");
  if (!el || $("viewTrip").hidden) return;
  const open = [...el.querySelectorAll("details")].map(d => d.open), y = window.scrollY;
  el.innerHTML = headHtml() + outlookHtml() + nowHtml() + alertsHtml() + roadsHtml() + routeHtml() + camsHtml() + worksHtml() + knowHtml();
  el.querySelectorAll("details").forEach((d, i) => { if (open[i]) d.open = true; });
  el.querySelectorAll(".trip-seg button").forEach(b => b.addEventListener("click", () => { tr.day = b.dataset.day; render(); }));
  window.scrollTo(0, y);
}
export const renderTrip = render;
