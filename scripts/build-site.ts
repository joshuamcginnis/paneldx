/**
 * build-site.ts — generate the static docs site (site/) from repo content.
 * Zero framework: marked for markdown, one template, a generated panel index,
 * and a client-side search over search-index.json. Run: pnpm build:site
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";

import { marked } from "marked";
import { parse } from "yaml";

const ROOT = process.cwd();
const OUT = join(ROOT, "site");

interface Page {
  title: string;
  href: string;
  html: string;
  text: string;
}

const CSS = `
:root { color-scheme: dark; }
body { background:#0f172a; color:#e2e8f0; font:16px/1.6 system-ui,-apple-system,sans-serif; max-width:52rem; margin:0 auto; padding:2rem 1.25rem; }
a { color:#2dd4bf; text-decoration:none; } a:hover { text-decoration:underline; }
h1,h2,h3 { color:#f8fafc; line-height:1.25; } h1 { font-size:1.9rem; }
code,pre { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:.88em; }
code { background:#1e293b; padding:.1em .35em; border-radius:4px; }
pre { background:#1e293b; padding:1rem; border-radius:8px; overflow-x:auto; } pre code { background:none; padding:0; }
table { border-collapse:collapse; width:100%; } th,td { border:1px solid #334155; padding:.45rem .6rem; text-align:left; vertical-align:top; }
th { background:#1e293b; }
nav { display:flex; gap:1rem; align-items:baseline; border-bottom:1px solid #1e293b; padding-bottom:1rem; margin-bottom:2rem; flex-wrap:wrap; }
nav .brand { font-family:ui-monospace,Menlo,monospace; font-weight:700; font-size:1.15rem; color:#f8fafc; }
nav .brand span { color:#2dd4bf; }
nav form { margin-left:auto; }
#q { background:#1e293b; border:1px solid #334155; color:#e2e8f0; border-radius:6px; padding:.4rem .6rem; width:14rem; }
#results a { display:block; padding:.15rem 0; }
.muted { color:#94a3b8; }
`;

const SEARCH_JS = `
const box = document.getElementById('q');
const out = document.getElementById('results');
let idx = [];
fetch('search-index.json').then(r => r.json()).then(j => { idx = j; }).catch(() => { /* file:// has no fetch; serve over HTTP */ });
box?.addEventListener('input', () => {
  const q = box.value.trim().toLowerCase();
  if (q.length < 2) { out.innerHTML = ''; return; }
  const hits = idx.filter(p => (p.title + ' ' + p.text).toLowerCase().includes(q)).slice(0, 12);
  out.innerHTML = hits.map(h => '<a href="' + h.href + '">' + h.title + '</a>').join('') || '<p class="muted">no matches</p>';
});
`;

function page(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · paneldx</title>
<style>${CSS}</style>
</head><body>
<nav>
  <span class="brand">panel<span>dx</span></span>
  <a href="index.html">home</a>
  <a href="panels.html">panels</a>
  <a href="evaluate-a-model-in-a-day.html">walkthrough</a>
  <a href="guides.html">guides</a>
  <a href="https://github.com/joshuamcginnis/paneldx">github</a>
  <form onsubmit="return false"><input id="q" type="search" placeholder="search docs…" autocomplete="off"></form>
</nav>
<div id="results"></div>
${bodyHtml}
<script>${SEARCH_JS}</script>
</body></html>`;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function mdToPage(srcPath: string, href: string, titleOverride?: string, linkPrefix = ""): Page {
  const md = readFileSync(srcPath, "utf8");
  const title = titleOverride ?? /^#\s+(.+)$/m.exec(md)?.[1] ?? basename(srcPath, ".md");
  // rewrite relative .md links to .html (linkPrefix for guides emitted as guide-*.html)
  const html = marked.parse(
    md.replace(/\]\((?!https?:)([^)]+)\.md(#[^)]+)?\)/g, `](${linkPrefix}$1.html$2)`),
  ) as string;
  const text = md
    .replace(/[#*`|>[\]()_-]/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, 2000);
  return { title, href, html, text };
}

/* ---------- panel index (generated from panel.yaml) ---------- */

interface Manifest {
  id: string;
  name: string;
  description: string;
  task: string;
  version: string;
  checks: { id: string; type: string; taxonomy: string }[];
}

function panelIndex(): Page {
  const rows: string[] = [];
  for (const dir of readdirSync(join(ROOT, "panels")).toSorted()) {
    const manifestPath = join(ROOT, "panels", dir, "panel.yaml");
    if (!existsSync(manifestPath)) continue;
    const m = parse(readFileSync(manifestPath, "utf8")) as Manifest;
    const encDir = join(ROOT, "panels", dir, "encounters");
    const encounters = existsSync(encDir)
      ? readdirSync(encDir, { withFileTypes: true }).filter((e) => e.isDirectory()).length
      : 0;
    const det = m.checks.filter((c) => c.type === "deterministic").length;
    const rub = m.checks.length - det;
    rows.push(
      `<tr><td><code>${esc(m.id)}</code></td><td>${esc(m.name)}</td><td>${esc(m.task)}</td>` +
        `<td>${encounters}</td><td>${det} det + ${rub} rubric</td><td>${esc(m.version)}</td></tr>\n` +
        `<tr><td></td><td colspan="5" class="muted">${esc(m.description)}</td></tr>`,
    );
  }
  const body = `<h1>Panel index</h1>
<p class="muted">Generated from <code>panels/*/panel.yaml</code> by <code>pnpm build:site</code>.</p>
<table><tr><th>id</th><th>name</th><th>task</th><th>encounters</th><th>checks</th><th>version</th></tr>
${rows.join("\n")}</table>`;
  return {
    title: "Panel index",
    href: "panels.html",
    html: body,
    text: rows.join(" ").replace(/<[^>]+>/g, " "),
  };
}

/* ---------- build ---------- */

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const pages: Page[] = [];

// home = README. Link fixes for the site context:
// - images/assets → raw.githubusercontent (blob URLs serve HTML, not bytes)
// - repo-relative links (SECURITY.md, LICENSE, panels/*) → GitHub blob pages
const GITHUB = "https://github.com/joshuamcginnis/paneldx";
const readmeMd = readFileSync(join(ROOT, "README.md"), "utf8")
  .replace(/!\[([^\]]*)\]\(assets\//g, `![$1](${GITHUB}/raw/main/assets/`)
  .replace(/\]\(assets\//g, `](${GITHUB}/blob/main/assets/`)
  .replace(/\]\((SECURITY\.md|LICENSE|panels\/[^)]+|docs\/[^)]+)\)/g, `](${GITHUB}/blob/main/$1)`);
const readmeHtml = marked.parse(
  // .md→.html only for relative links (skip absolute URLs — GitHub blob pages end in .md)
  readmeMd.replace(/\]\((?!https?:)([^)]+)\.md(#[^)]+)?\)/g, "]($1.html$2)"),
) as string;
pages.push({
  title: "paneldx — run the panel before you ship",
  href: "index.html",
  html: readmeHtml,
  text: readmeMd
    .replace(/[#*`|>[\]()_-]/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, 2000),
});

for (const docFile of readdirSync(join(ROOT, "docs"))
  .filter((name) => name.endsWith(".md"))
  .toSorted()) {
  pages.push(mdToPage(join(ROOT, "docs", docFile), docFile.replace(/\.md$/, ".html")));
}

const guidePages: Page[] = [];
for (const guideFile of readdirSync(join(ROOT, "docs", "guides"))
  .filter((name) => name.endsWith(".md"))
  .toSorted()) {
  guidePages.push(
    mdToPage(
      join(ROOT, "docs", "guides", guideFile),
      `guide-${guideFile.replace(/\.md$/, ".html")}`,
      undefined,
      "guide-",
    ),
  );
}
const guidesBody = `<h1>Business-case guides</h1>\n<ul>\n${guidePages
  .map((g) => `<li><a href="${g.href}">${esc(g.title)}</a></li>`)
  .join("\n")}\n</ul>`;
pages.push({
  title: "Guides",
  href: "guides.html",
  html: guidesBody,
  text: guidePages.map((g) => g.title).join(" "),
});
pages.push(...guidePages);

const idx = panelIndex();
pages.push(idx);

for (const p of pages) {
  writeFileSync(join(OUT, p.href), page(p.title, p.html));
}
writeFileSync(
  join(OUT, "search-index.json"),
  JSON.stringify(
    pages.map((p) => ({ title: p.title, href: p.href, text: p.text })),
    null,
    1,
  ),
);
console.log(`site: ${pages.length} pages → ${relative(ROOT, OUT)}/`);
