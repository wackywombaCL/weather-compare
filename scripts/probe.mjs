// Developer tool: fetch a few URLs from GitHub's servers and print the start of each reply.
// Run from the "Probe" workflow. {NAME} in a URL is replaced by that secret (never printed).
const urls = (process.env.PROBE || "").split(/\s*\n\s*/).filter(Boolean);
const max = +(process.env.PROBE_MAX || 1500);
for (const raw of urls) {
  const url = raw.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(process.env[k] || ""));
  try {
    const r = await fetch(url, { headers: { "User-Agent": "weather-compare/1.0 (github.com/" + (process.env.GITHUB_REPOSITORY || "personal") + ")", Accept: "application/json, application/geo+json, */*" } });
    const t = await r.text();
    console.log(`\n=== ${r.status} ${raw.slice(0, 200)} (${t.length} bytes)\n${t.slice(0, max)}`);
  } catch (e) { console.log(`\n=== FAILED ${raw.slice(0, 200)}: ${e.message}`); }
}
