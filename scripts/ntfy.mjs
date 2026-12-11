// Phone notifications through ntfy.sh. Does nothing (but says so) when the NTFY_TOPIC secret isn't set.
const SITE = "https://wackywombacl.github.io/weather-compare/";
export async function notify({ title, body, tags = "", priority = null, click = SITE }, log = console.log) {
  const topic = process.env.NTFY_TOPIC;
  if (!topic) { log(`  (no NTFY_TOPIC) would send "${title}":\n${body.split("\n").map(l => "    " + l).join("\n")}`); return false; }
  try {
    const r = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, { method: "POST", body, headers: { Title: title.replace(/[^\x20-\x7e]/g, "").trim(), Tags: tags, Click: click, ...(priority ? { Priority: String(priority) } : {}) } });
    log(`  notification "${title}": ${r.ok ? "sent" : "HTTP " + r.status}`);
    return r.ok;
  } catch (e) { log(`  notification failed: ${e.message}`); return false; }
}
