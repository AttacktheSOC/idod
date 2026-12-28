// Opens every outside link in the directory, the homepage list and the dilemmas. Fails on dead links and on links
// that now land on a different domain, since either can mean a group has
// closed or moved. It can't tell if a fund has closed: read the page for that,
// then update "checked" in src/_data/directory.json.
import { readFileSync } from "node:fs";

const load = (name) => JSON.parse(readFileSync(new URL(`../src/_data/${name}.json`, import.meta.url), "utf8"));
const urls = [...new Set([...load("directory").flatMap((g) => g.entries), ...load("situations"), ...load("dilemmas").map((d) => d.door)].map((e) => e.url))].filter((url) => url.startsWith("https:"));
const domain = (url) => new URL(url).hostname.replace(/^www\./, "");

async function check(url) {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; link checker)" },
      signal: AbortSignal.timeout(30_000),
    });
    await res.body?.cancel();
    // Many sites turn away automated visitors. That doesn't mean the link is dead.
    if ([401, 403, 405, 429, 503].includes(res.status)) return { url, state: "check by hand", why: `HTTP ${res.status}` };
    if (!res.ok) return { url, state: "broken", why: `HTTP ${res.status}` };
    if (domain(res.url) !== domain(url)) return { url, state: "moved", why: res.url };
    return { url, state: "ok" };
  } catch (err) {
    return { url, state: "broken", why: err.cause?.code ?? err.message };
  }
}

const results = await Promise.all(urls.map(check));
for (const r of results.filter((r) => r.state !== "ok")) console.log(`${r.state}: ${r.url} (${r.why})`);
console.log(`${results.filter((r) => r.state === "ok").length} of ${urls.length} links OK`);
if (results.some((r) => r.state === "broken" || r.state === "moved")) process.exit(1);
