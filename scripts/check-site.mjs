// Checks the built site in _site: no em or en dashes, no broken internal
// links or anchors, one h1 per page, and nothing loaded from other hosts.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = "_site";
if (!existsSync(root)) {
  console.error("Run `npm run build` first.");
  process.exit(1);
}
const pages = readdirSync(root, { recursive: true }).filter((f) => f.endsWith(".html"));
const problems = [];

for (const page of pages) {
  const html = readFileSync(join(root, page), "utf8");
  const fail = (msg) => problems.push(`${page}: ${msg}`);

  if (/[\u2013\u2014]|&[mn]dash;/.test(html)) fail("has an em or en dash");
  const h1s = html.match(/<h1[\s>]/g)?.length ?? 0;
  if (h1s !== 1) fail(`has ${h1s} h1 headings`);
  if (/<(script|img|iframe)[^>]+src="https?:/.test(html) || /<link rel="(stylesheet|preload)"[^>]+href="https?:/.test(html)) {
    fail("loads something from another host");
  }

  for (const [, href] of html.matchAll(/\bhref="([/#][^"]*)"/g)) {
    const [path, anchor] = href.split("#");
    const target = !path ? page : path.endsWith("/") ? join(path, "index.html") : path;
    if (!existsSync(join(root, target))) fail(`links to missing ${href}`);
    else if (anchor && !readFileSync(join(root, target), "utf8").includes(`id="${anchor}"`)) fail(`links to missing anchor ${href}`);
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`${pages.length} pages OK`);
