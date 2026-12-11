// Climate tab: how today, this month and the rain season compare with normal (1991–2020) at the
// official climate station for Vallejo or Napa. Data: data/climate.json (scripts/climate.mjs).
import { PRESETS, SOURCES, isNum, dayKey } from "./sources.js";
import { monthStats, seasonStats, normalFor, recordFor, lastDay, monthsWith, aqiBand, airMonth } from "./climo.js";
import { dayScore, PSEUDO } from "./skill.js";
import { accData } from "./accuracy.js";
import { state, store, $, esc, T, D, R, srcShort } from "./app.js";

const TZ = "America/Los_Angeles";
const LOCS = ["vallejo", "napa", "tahoe"];
const cl = { data: null, loading: null, loaded: false, failed: false, loc: null, ym: null };
export const climateData = () => cl.data;
export const climateFor = id => cl.data?.locs?.[id] || null;

export function initClimate(force = false) {
  if (cl.loading) return cl.loading;
  if (cl.loaded && !force) return Promise.resolve(cl.data);
  cl.loading = (async () => {
    try {
      const r = await fetch("data/climate.json?t=" + Math.floor(Date.now() / 6e5), { cache: "no-store" });
      if (!r.ok) throw new Error(r.status);
      cl.data = await r.json(); cl.failed = false;
    } catch { cl.failed = !cl.data; }
    cl.loaded = true; cl.loading = null;
    return cl.data;
  })();
  return cl.loading;
}

const locName = id => PRESETS[id].name.replace(", CA", "");
const curLoc = () => cl.loc ||= store.get("wc.cliLoc", LOCS.includes(state.loc.id) ? state.loc.id : "vallejo");
const fmt = (date, o) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...o }).format(Date.parse(date + "T12:00:00Z"));
const dayShort = date => fmt(date, { month: "short", day: "numeric" });
const monthName = ym => fmt(ym + "-15", { month: "long", year: "numeric" });
const monthOnly = ym => fmt(ym + "-15", { month: "long" });
// A temperature with one decimal (averages), in the chosen units.
const T1 = f => !isNum(f) ? "—" : (state.units === "F" ? f : (f - 32) * 5 / 9).toFixed(1) + "°";
const cv = f => state.units === "F" ? f : (f - 32) * 5 / 9;
const dep = (v, digits = 1) => !isNum(v) ? "" : `<span class="cl-dep ${v > 0.05 ? "warm" : v < -0.05 ? "cool" : ""}">${D(v, digits)}</span>`;
const vsNormal = v => !isNum(v) ? "" : Math.abs(v) < 0.5 ? "right at normal" : `${D(Math.abs(v), 0).replace("+", "")} ${v > 0 ? "above" : "below"} normal`;
const tile = (big, label, sub = "") => `<div class="bt-tile"><div class="bt-big">${big}</div><div class="bt-lbl">${label}</div>${sub ? `<div class="bt-sub">${sub}</div>` : ""}</div>`;
const pctWord = p => !isNum(p) ? "" : `${Math.round(p)}% of normal`;

// The most accurate single source over a month (same-day forecasts), from the accuracy record.
function monthLeader(loc, ym) {
  const days = (accData()?.scores?.days || []).filter(d => d.loc === loc && (d.lead ?? 0) === 0 && !d.partial && d.date.startsWith(ym));
  if (new Set(days.map(d => d.date)).size < 7) return null;
  const per = {};
  for (const d of days) for (const [id, s] of Object.entries(d.src)) { const v = dayScore(s); if (isNum(v) && (PSEUDO.has(id) || SOURCES.some(x => x.id === id))) (per[id] ||= []).push(v); }
  const rank = Object.entries(per).filter(([id, v]) => !PSEUDO.has(id) && v.length >= days.length / 2).map(([id, v]) => ({ id, score: v.reduce((a, b) => a + b, 0) / v.length })).sort((a, b) => b.score - a.score);
  const best = per.best?.length >= days.length / 2 ? per.best.reduce((a, b) => a + b, 0) / per.best.length : null;
  return rank.length ? { top: rank[0], best, n: days.length } : null;
}

export function showClimate(force = false) {
  renderClimate();
  initClimate(force).then(renderClimate);
}

export function renderClimate() {
  const el = $("climateBody");
  if (!el || $("viewClimate").hidden) return;
  const loc = curLoc(), c = climateFor(loc);
  const seg = `<div class="acc-controls"><div class="seg" id="cliLoc" role="group" aria-label="Town">${LOCS.map(l => `<button data-loc="${l}" aria-pressed="${l === loc}">${locName(l)}</button>`).join("")}</div></div>`;
  if (!c?.days || !c.normals) {
    el.innerHTML = seg + `<p class="empty">${!cl.loaded ? "Loading…" : "The climate record hasn't been built yet. It fills in with the next morning update (a little after 6am Pacific)."}</p>`;
    wire(el);
    return;
  }
  const today = dayKey(Date.now(), TZ), through = lastDay(c);
  const months = monthsWith(c);
  if (!cl.ym || !months.includes(cl.ym)) cl.ym = months.at(-1);
  const m = monthStats(c, cl.ym), season = seasonStats(c, today);

  // ----- Today -----
  const nm = normalFor(c, today), rec = recordFor(c, today), y = c.days[through], yn = normalFor(c, through);
  const bd = state.bestDay && state.bestDay.loc === loc && state.bestDay.key === today ? state.bestDay : null;
  const todayHTML = `<section style="margin-top:14px"><h2>${esc(fmt(today, { weekday: "long", month: "long", day: "numeric" }))}</h2>
    <div class="panel"><div class="bt-tiles cl-tiles">
      ${nm ? tile(`${T(nm[0])}<small> / ${T(nm[1])}</small>`, "normal high / low") : ""}
      ${bd && nm ? tile(`${T(bd.hi)}<small> / ${T(bd.lo)}</small>`, "today's Best forecast", `high ${esc(vsNormal(bd.hi - nm[0]))}; low ${esc(vsNormal(bd.lo - nm[1]))}`) : ""}
      ${rec && isNum(rec.hi) ? tile(`${T(rec.hi)}<small> ${rec.hiYear}</small>`, "record high for the date") : ""}
      ${rec && isNum(rec.lo) ? tile(`${T(rec.lo)}<small> ${rec.loYear}</small>`, "record low for the date") : ""}
      ${rec && isNum(rec.rain) && rec.rain > 0 ? tile(`${R(rec.rain)}<small> ${rec.rainYear}</small>`, "wettest on this date") : ""}
    </div>
    ${y && yn ? `<p class="cl-line"><b>${esc(dayShort(through))}</b> (latest day on record): high <b>${T(y[0])}</b> ${isNum(y[0]) ? `(${esc(vsNormal(y[0] - yn[0]))})` : ""}, low <b>${T(y[1])}</b> ${isNum(y[1]) ? `(${esc(vsNormal(y[1] - yn[1]))})` : ""}${isNum(y[2]) ? `, rain <b>${R(y[2])}</b>` : ""}.</p>` : ""}
    </div></section>`;

  // ----- Month -----
  let monthHTML = "";
  if (m) {
    const i = months.indexOf(cl.ym), lead = monthLeader(loc, cl.ym), air = airMonth(c, cl.ym);
    const tempWord = !isNum(m.depMean) ? "" : Math.abs(m.depMean) < 0.5 ? "close to normal temperatures" : `${D(Math.abs(m.depMean), 1).replace("+", "")} ${m.depMean > 0 ? "warmer" : "cooler"} than normal`;
    const rainWord = !isNum(m.rain) ? "" : m.rainNormal < 0.05 ? (m.rain >= 0.01 ? `${R(m.rain)} of rain in a normally dry stretch` : "dry, as usual") : m.rainPct >= 125 ? `wetter than normal (${pctWord(m.rainPct)})` : m.rainPct <= 75 ? `drier than normal (${pctWord(m.rainPct)})` : `near-normal rain (${pctWord(m.rainPct)})`;
    const airBits = air ? Object.entries(air.counts).map(([k, n], j) => `${n} ${esc(({ good: "good", moderate: "moderate", usg: "unhealthy for sensitive groups", unhealthy: "unhealthy", very: "very unhealthy", hazard: "hazardous" })[k])}${j === 0 ? ` day${n === 1 ? "" : "s"}` : ""}`).join(", ") : "";
    monthHTML = `<section><div class="cl-head"><h2>${esc(monthName(cl.ym))}${m.complete ? "" : " so far"}</h2>
      <div class="cl-nav"><button class="btn icon" data-ym="${i > 0 ? months[i - 1] : ""}" ${i > 0 ? "" : "disabled"} aria-label="Earlier month">‹</button><button class="btn icon" data-ym="${i < months.length - 1 ? months[i + 1] : ""}" ${i < months.length - 1 ? "" : "disabled"} aria-label="Later month">›</button></div></div>
      <p class="hint">${m.complete ? esc(monthOnly(cl.ym)) + " finished" : "Through " + esc(dayShort(m.last)) + ":"} ${[tempWord, rainWord].filter(Boolean).join(" and ")}.</p>
      <div class="panel">
        <div class="bt-tiles cl-tiles">
          ${tile(`${T1(m.avgHi)} ${dep(m.depHi)}`, "average high", `normal ${T1(m.normalHi)}`)}
          ${tile(`${T1(m.avgLo)} ${dep(m.depLo)}`, "average low", `normal ${T1(m.normalLo)}`)}
          ${tile(`${R(m.rain)}`, `rain${isNum(m.rainPct) ? " · " + pctWord(m.rainPct) : ""}`, `normal ${m.complete ? "for the month" : "to this date"} ${R(m.rainNormal)}${m.complete ? "" : `; full month ${R(m.rainNormalMonth)}`}`)}
          ${tile(`${m.rainDays}`, `day${m.rainDays === 1 ? "" : "s"} with rain`, m.wettest ? `wettest ${esc(dayShort(m.wettest.date))}: ${R(m.wettest.rain)}` : "")}
        </div>
        <div class="legend" style="margin-top:14px"><span><span class="sw" style="background:var(--accent);height:8px;border-radius:3px"></span>Low to high each day</span><span><span class="sw dash2"></span>Normal high and low</span><span><span class="sw bar"></span>Rain</span></div>
        <div class="chart" id="clMonth"></div>
        <ul class="cl-list">
          ${m.warmest ? `<li>Warmest: <b>${T(m.warmest.hi)}</b> on ${esc(dayShort(m.warmest.date))} · Coldest: <b>${T(m.coldest.lo)}</b> on ${esc(dayShort(m.coldest.date))}</li>` : ""}
          ${air ? `<li>Air quality: ${airBits}; worst ${esc(dayShort(air.worst.date))} (AQI ${Math.round(air.worst.aqi)}, ${esc(aqiBand(air.worst.aqi).label.toLowerCase())})</li>` : ""}
          ${lead ? `<li>Most accurate source: <b>${esc(srcShort(lead.top.id))}</b> (${lead.top.score.toFixed(1)})${isNum(lead.best) ? ` · Best forecast: <b>${lead.best.toFixed(1)}</b>` : ""} <span class="sub2">same-day forecasts, ${lead.n} scored days</span></li>` : ""}
          ${m.missing ? `<li class="sub2">${m.missing} day${m.missing === 1 ? " has" : "s have"} no report from the station; averages use the days that do.</li>` : ""}
        </ul>
      </div></section>`;
  }

  // ----- Rain season -----
  const seasonHTML = season ? `<section><h2>Rain season ${esc(season.label)}</h2>
    <p class="hint">Rain since October 1, through ${esc(dayShort(season.last))}.${season.missing > 2 ? ` ${season.missing} days had no report, so the true total may be a little higher.` : ""}</p>
    <div class="panel">
      <div class="bt-tiles cl-tiles">
        ${tile(R(season.total), "so far this season")}
        ${tile(R(season.normalToDate), "normal to this date", isNum(season.pct) ? `<b>${pctWord(season.pct)}</b>` : "")}
        ${tile(R(season.normalSeason), "normal for a full season", `${Math.round(100 * season.total / season.normalSeason)}% of it in the bank`)}
        ${season.prev ? tile(R(season.prev.atDate), `last season (${esc(season.prev.label)}) at this date`, `it finished with ${season.prev.missing > 5 ? "at least " : ""}${R(season.prev.total)}${season.prev.missing > 5 ? ` (${season.prev.missing} days not reported)` : ""}`) : ""}
      </div>
      <div class="legend" style="margin-top:14px"><span><span class="sw" style="background:var(--rain);height:4px"></span>This season</span><span><span class="sw dash2"></span>Normal</span></div>
      <div class="chart" id="clSeason"></div>
    </div></section>` : "";

  // ----- Month by month -----
  const rows = [...months].reverse().map(ym => ({ ym, s: monthStats(c, ym), lead: monthLeader(loc, ym) })).filter(r => r.s && r.s.days >= 5);
  const tableHTML = rows.length > 1 ? `<section><h2>Month by month</h2>
    <div class="panel scroll"><table class="acc stack"><thead><tr><th style="text-align:left">Month</th><th>Avg high</th><th>Avg low</th><th>vs normal</th><th>Rain</th><th>% of normal</th><th>Top source</th></tr></thead><tbody>
    ${rows.map(({ ym, s, lead }) => `<tr><th>${esc(monthName(ym))}${s.complete ? "" : " <span class=\"sub2\">so far</span>"}</th><td data-label="Avg high">${T1(s.avgHi)}</td><td data-label="Avg low">${T1(s.avgLo)}</td><td data-label="vs normal">${dep(s.depMean) || "—"}</td><td data-label="Rain">${R(s.rain)}</td><td data-label="% of normal">${isNum(s.rainPct) ? Math.round(s.rainPct) + "%" : "—"}</td><td data-label="Top source">${lead ? `${esc(srcShort(lead.top.id))} <span class="miss">${lead.top.score.toFixed(1)}</span>` : "—"}</td></tr>`).join("")}
    </tbody></table></div></section>` : "";

  const st = c.station || {}, rs = c.recStation || {};
  el.innerHTML = seg + todayHTML + monthHTML + seasonHTML + tableHTML + `<details class="how"><summary>Where these numbers come from</summary><ul>
      <li><b>Measured:</b> the official daily high, low and rain at ${esc(st.name || "the climate station")}${st.since ? ` (reporting since ${esc(st.since)})` : ""}, through ${esc(dayShort(through))}. It usually arrives the next morning. This is the long-term climate record, kept separately from the stations used to score forecasts on the Accuracy tab, so the two can differ by a degree or two.</li>
      <li><b>Normal:</b> the 1991–2020 average for each day of the year at that same station, the standard 30-year baseline. Monthly normals are the daily ones averaged (temperature) or added up (rain).</li>
      <li><b>Records:</b> the highest high, lowest low and most rain on each date at ${esc(rs.name || st.name || "the station")}${rs.since ? `, since ${esc(rs.since)}` : ""}.</li>
      <li><b>Rain season:</b> October 1 through September 30 (the water year).</li>
      <li><b>Air quality:</b> each day's highest US Air Quality Index from the CAMS global model (via Open-Meteo). Modelled, not measured.</li>
      <li>Source: Applied Climate Information System (rcc-acis.org), NOAA Regional Climate Centers.</li></ul></details>`;
  wire(el);
  if (m) monthChart($("clMonth"), m);
  if (season) seasonChart($("clSeason"), season);
}

function wire(el) {
  el.querySelectorAll("#cliLoc button").forEach(b => b.addEventListener("click", () => { cl.loc = b.dataset.loc; cl.ym = null; store.set("wc.cliLoc", cl.loc); renderClimate(); }));
  el.querySelectorAll("[data-ym]").forEach(b => b.addEventListener("click", () => { if (b.dataset.ym) { cl.ym = b.dataset.ym; renderClimate(); } }));
}

// One bar per day from low to high, the normal high and low as dashed lines, rain along the bottom.
function monthChart(el, m) {
  const Wd = Math.max(280, el.clientWidth || 600), H = Wd < 500 ? 210 : 240, mg = { l: 32, r: 8, t: 10, b: 22 }, rainH = 38;
  const vals = m.rows.flatMap(r => [r.hi, r.lo, r.nHi, r.nLo]).filter(isNum).map(cv);
  const lo = Math.floor((Math.min(...vals) - 2) / 5) * 5, hi = Math.ceil((Math.max(...vals) + 2) / 5) * 5;
  const n = m.rows.length, slot = (Wd - mg.l - mg.r) / n, x = i => mg.l + (i + 0.5) * slot;
  const y = v => mg.t + (1 - (cv(v) - lo) / (hi - lo)) * (H - mg.t - mg.b - rainH - 8);
  const rMax = Math.max(0.5, ...m.rows.map(r => r.rain || 0)), yb = H - mg.b;
  let svg = `<svg viewBox="0 0 ${Wd} ${H}" width="${Wd}" height="${H}" role="img" aria-label="Daily highs and lows against normal, with rain">`;
  const step = (hi - lo) > 40 ? 10 : 5;
  for (let v = lo; v <= hi; v += step) { const yy = mg.t + (1 - (v - lo) / (hi - lo)) * (H - mg.t - mg.b - rainH - 8); svg += `<line class="grid" x1="${mg.l}" x2="${Wd - mg.r}" y1="${yy}" y2="${yy}"/><text class="axis" x="${mg.l - 6}" y="${yy + 4}" text-anchor="end">${v}°</text>`; }
  const line = k => { let d = ""; m.rows.forEach((r, i) => { if (isNum(r[k])) d += (d ? "L" : "M") + x(i).toFixed(1) + "," + y(r[k]).toFixed(1); }); return d; };
  svg += `<path d="${line("nHi")}" fill="none" stroke="var(--text-3)" stroke-width="1.5" stroke-dasharray="5 4"/><path d="${line("nLo")}" fill="none" stroke="var(--text-3)" stroke-width="1.5" stroke-dasharray="5 4"/>`;
  const bw = Math.max(3, Math.min(14, slot * 0.6));
  m.rows.forEach((r, i) => {
    const tip = `${dayShort(r.date)}: ${isNum(r.hi) ? T(r.hi) : "—"} / ${isNum(r.lo) ? T(r.lo) : "—"}${isNum(r.nHi) ? ` (normal ${T(r.nHi)} / ${T(r.nLo)})` : ""}${isNum(r.rain) && r.rain >= 0.01 ? `, rain ${R(r.rain)}` : ""}`;
    if (isNum(r.hi) && isNum(r.lo)) svg += `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${y(r.hi).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, y(r.lo) - y(r.hi)).toFixed(1)}" rx="${Math.min(4, bw / 2)}" fill="var(--accent)" opacity=".85"><title>${esc(tip)}</title></rect>`;
    if (isNum(r.rain) && r.rain >= 0.01) svg += `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${(yb - Math.max(2, r.rain / rMax * rainH)).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, r.rain / rMax * rainH).toFixed(1)}" rx="2" fill="var(--rain)"><title>${esc(tip)}</title></rect>`;
    const d = +r.date.slice(8);
    if (d === 1 || d % 5 === 0) svg += `<text class="axis" x="${x(i)}" y="${H - 6}" text-anchor="middle">${d}</text>`;
  });
  svg += `<line class="grid" x1="${mg.l}" x2="${Wd - mg.r}" y1="${yb}" y2="${yb}"/>`;
  el.innerHTML = svg + "</svg>";
}

// Running rain total for the season against the normal running total.
function seasonChart(el, s) {
  const Wd = Math.max(280, el.clientWidth || 600), H = Wd < 500 ? 190 : 220, mg = { l: 34, r: 10, t: 10, b: 22 };
  const metric = state.units !== "F", u = v => metric ? v * 25.4 : v;
  const top = u(Math.max(s.normalSeason, s.total)) * 1.08, n = s.series.length;
  const x = i => mg.l + i / (n - 1) * (Wd - mg.l - mg.r), y = v => mg.t + (1 - u(v) / top) * (H - mg.t - mg.b);
  let svg = `<svg viewBox="0 0 ${Wd} ${H}" width="${Wd}" height="${H}" role="img" aria-label="Rain so far this season against normal">`;
  const step = (metric ? [50, 100, 200, 250, 500] : [2, 4, 5, 10, 20]).find(st => top / st <= 6) || (metric ? 500 : 20);
  for (let v = 0; v <= top; v += step) { const yy = mg.t + (1 - v / top) * (H - mg.t - mg.b); svg += `<line class="grid" x1="${mg.l}" x2="${Wd - mg.r}" y1="${yy}" y2="${yy}"/><text class="axis" x="${mg.l - 6}" y="${yy + 4}" text-anchor="end">${v}${metric ? "" : "″"}</text>`; }
  s.series.forEach((p, i) => { if (p.date.slice(8) === "01") svg += `<text class="axis" x="${x(i)}" y="${H - 6}" text-anchor="${i === 0 ? "start" : "middle"}">${esc(fmt(p.date, { month: "short" }).slice(0, Wd < 500 ? 1 : 3))}</text>`; });
  const path = k => { let d = ""; s.series.forEach((p, i) => { if (isNum(p[k])) d += (d ? "L" : "M") + x(i).toFixed(1) + "," + y(p[k]).toFixed(1); }); return d; };
  const li = s.series.findIndex(p => p.date === s.last);
  svg += `<path d="${path("ncum")}" fill="none" stroke="var(--text-3)" stroke-width="1.5" stroke-dasharray="5 4"/>`;
  svg += `<path d="${path("cum")}L${x(li).toFixed(1)},${y(0)}L${x(0)},${y(0)}Z" fill="var(--rain)" opacity=".16"/><path d="${path("cum")}" fill="none" stroke="var(--rain)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`;
  svg += `<circle cx="${x(li).toFixed(1)}" cy="${y(s.total).toFixed(1)}" r="4" fill="var(--rain)"><title>${esc(dayShort(s.last))}: ${R(s.total)} (normal ${R(s.normalToDate)})</title></circle>`;
  el.innerHTML = svg + "</svg>";
}
