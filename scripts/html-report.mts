// Build a self-contained HTML report (images inlined) from report.json, for upload as a
// workflow artifact that opens in the browser.
//
//   node html-report.mts [--report <report.json>] [--out <file.html>]
//   node html-report.mts --record-url <artifact-url>   -> remember the uploaded report's URL
//
// Env: REPORT, GITHUB_REPOSITORY, PR_NUMBER, HEAD_SHA, GITHUB_SERVER_URL, GITHUB_STEP_SUMMARY,
//      STORYDIFF_LABEL (what was compared, shown under the title)
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, type DiffStatus, type Report, type ReportItem } from './lib.mts';

const args = parseArgs(process.argv.slice(2));
const reportPath = (args.report as string) || process.env.REPORT || '.storydiff/out/report.json';
const dir = path.dirname(reportPath);
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as Report;

// The comment and the approval re-runs read the link from report.json.
if (typeof args['record-url'] === 'string') {
  report.htmlReportUrl = args['record-url'];
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `📄 [Open the Storydiff HTML report](${report.htmlReportUrl})\n`);
  }
  process.exit(0);
}

const outPath = (args.out as string) || path.join(dir, 'storydiff-report.html');
const repo = process.env.GITHUB_REPOSITORY ?? '';
const pr = process.env.PR_NUMBER ?? '';
const sha = (process.env.HEAD_SHA ?? '').slice(0, 7);
const server = process.env.GITHUB_SERVER_URL || 'https://github.com';

const esc = (s: unknown): string =>
  String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

interface Shot {
  label: string;
  width: number;
  height: number;
  html: string;
}

// Screenshots are taken at 2x, so they are shown at half their pixel size.
function shot(label: string, file?: string): Shot | null {
  if (!file) return null;
  const png = fs.readFileSync(path.join(dir, file));
  const width = png.readUInt32BE(16); // IHDR
  const height = png.readUInt32BE(20);
  return {
    label,
    width,
    height,
    html: `<figure><figcaption>${label}</figcaption><img loading="lazy" width="${Math.round(width / 2)}" height="${Math.round(height / 2)}" src="data:image/png;base64,${png.toString('base64')}" alt="${label}"></figure>`,
  };
}

const LABEL: Record<DiffStatus, string> = {
  changed: 'Changed',
  added: 'Added',
  removed: 'Removed',
  unchanged: 'Unchanged',
};

function card(i: ReportItem): string {
  const story = `${i.title} › ${i.name}`;
  const facts: string[] = [];
  if (i.status === 'changed' && i.diffPixels !== undefined) {
    facts.push(`${i.diffPixels.toLocaleString('en-US')} px differ (${((i.ratio ?? 0) * 100).toFixed(2)}%)`);
  }
  if (i.sizeChanged) facts.push('size changed');
  const shots = [shot('Before', i.images?.before), shot('After', i.images?.after), shot('Diff', i.images?.diff)].filter((x) => x !== null);
  // Wide screenshots would shrink to thin strips side by side, so they go one under another.
  const wide = shots.some((x) => x.width > 2 * x.height);
  const approve =
    i.status === 'changed' && pr // approvals only exist on a pull request
      ? `<p class="approve">Approve in the PR: <code>approve changes ${esc(story)}</code></p>`
      : '';
  return `<article class="card" data-status="${i.status}" data-text="${esc(`${story} ${i.theme}`.toLowerCase())}">
<header><span class="badge ${i.status}">${LABEL[i.status]}</span><h2>${esc(story)}</h2><span class="theme">${esc(i.theme)}</span>${
    facts.length ? `<span class="facts">${esc(facts.join(' · '))}</span>` : ''
  }</header>
<div class="shots${wide ? ' stacked' : ''}">${shots.map((x) => x.html).join('')}</div>
${approve}</article>`;
}

const ORDER: DiffStatus[] = ['changed', 'added', 'removed', 'unchanged'];
const visual = report.items
  .filter((i) => i.status !== 'unchanged')
  .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
const unchanged = report.items.filter((i) => i.status === 'unchanged');

const filters = (['all', ...ORDER] as const)
  .map((s) => {
    const n = s === 'all' ? report.items.length : report.totals[s];
    const label = s === 'all' ? 'All' : LABEL[s];
    return `<button type="button" data-filter="${s}"${s === 'all' ? ' aria-pressed="true"' : ''}>${label} <b>${n}</b></button>`;
  })
  .join('');

const prLink = repo && pr ? `<a href="${esc(`${server}/${repo}/pull/${pr}`)}">${esc(repo)} #${esc(pr)}</a>` : '';
const meta = [prLink, process.env.STORYDIFF_LABEL && esc(process.env.STORYDIFF_LABEL), sha && `<code>${esc(sha)}</code>`, `generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`]
  .filter(Boolean)
  .join(' · ');

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Storydiff report${pr ? ` · #${esc(pr)}` : ''}</title>
<style>
:root { color-scheme: light dark; --bg:#f6f7f9; --card:#fff; --text:#1c2026; --muted:#667080; --line:#dde1e7; --accent:#6f42c1;
  --changed:#cf222e; --added:#1a7f37; --removed:#6e7781; --unchanged:#57606a; }
@media (prefers-color-scheme: dark) {
  :root { --bg:#0e1116; --card:#171b22; --text:#e6e9ee; --muted:#8d96a3; --line:#2b313b; --accent:#b392f0;
    --changed:#ff7b72; --added:#56d364; --removed:#9aa4b0; --unchanged:#8d96a3; }
}
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--text); font:15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width:1400px; margin:0 auto; padding:24px 20px 64px; }
h1 { margin:0; font-size:22px; }
.meta { color:var(--muted); margin:4px 0 20px; font-size:13px; }
a { color:var(--accent); }
code { font:13px ui-monospace, SFMono-Regular, Menlo, monospace; background:color-mix(in srgb, var(--muted) 16%, transparent); padding:1px 5px; border-radius:4px; }
.bar { position:sticky; top:0; z-index:2; display:flex; flex-wrap:wrap; gap:8px; align-items:center; padding:10px 0; background:var(--bg); border-bottom:1px solid var(--line); margin-bottom:20px; }
.bar button { font:inherit; color:inherit; background:var(--card); border:1px solid var(--line); border-radius:999px; padding:4px 12px; cursor:pointer; }
.bar button[aria-pressed="true"] { border-color:var(--accent); box-shadow:0 0 0 1px var(--accent); }
.bar b { font-variant-numeric:tabular-nums; }
.bar input { font:inherit; color:inherit; background:var(--card); border:1px solid var(--line); border-radius:8px; padding:5px 10px; margin-left:auto; min-width:220px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:16px; margin-bottom:16px; }
.card header { display:flex; flex-wrap:wrap; align-items:baseline; gap:8px 10px; margin-bottom:12px; }
.card h2 { margin:0; font-size:16px; overflow-wrap:anywhere; }
.theme, .facts { color:var(--muted); font-size:13px; }
.badge { font-size:12px; font-weight:600; padding:1px 8px; border-radius:999px; border:1px solid currentColor; }
.badge.changed { color:var(--changed); } .badge.added { color:var(--added); } .badge.removed { color:var(--removed); } .badge.unchanged { color:var(--unchanged); }
.shots.stacked { grid-template-columns:1fr; }
.shots { display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:12px; }
figure { margin:0; min-width:0; }
figcaption { font-size:12px; font-weight:600; color:var(--muted); text-transform:uppercase; letter-spacing:.04em; margin-bottom:4px; }
figure img { display:block; max-width:100%; height:auto; border:1px solid var(--line); border-radius:6px; cursor:zoom-in;
  background:repeating-conic-gradient(#8882 0% 25%, transparent 0% 50%) 0 0 / 16px 16px; }
.approve { margin:12px 0 0; font-size:13px; color:var(--muted); }
.unchanged-list { columns:320px; padding-left:20px; margin:8px 0 0; font-size:14px; }
.unchanged-list li { overflow-wrap:anywhere; }
.empty { color:var(--muted); padding:32px 0; text-align:center; }
[hidden] { display:none !important; }
dialog { border:0; padding:0; background:transparent; max-width:96vw; max-height:96vh; }
dialog::backdrop { background:#000c; }
dialog img { display:block; max-width:96vw; max-height:96vh; cursor:zoom-out; background:#fff; }
</style>
</head>
<body>
<main>
<h1>Storydiff report</h1>
<p class="meta">${meta}</p>
<div class="bar">${filters}<input type="search" id="q" placeholder="Filter stories…" aria-label="Filter stories"></div>
${visual.map(card).join('\n')}
${
  unchanged.length
    ? `<article class="card" data-status="unchanged" id="unchanged"><header><span class="badge unchanged">Unchanged</span><h2>${unchanged.length} stories without visual changes</h2></header>
<ul class="unchanged-list">${unchanged
        .map((i) => `<li data-text="${esc(`${i.title} › ${i.name} ${i.theme}`.toLowerCase())}">${esc(`${i.title} › ${i.name}`)} <span class="theme">${esc(i.theme)}</span></li>`)
        .join('')}</ul></article>`
    : ''
}
<p class="empty" id="empty" hidden>Nothing matches.</p>
</main>
<dialog id="zoom"><img alt=""></dialog>
<script>
const cards = [...document.querySelectorAll('.card')];
const buttons = [...document.querySelectorAll('[data-filter]')];
const q = document.getElementById('q');
let status = 'all';
function apply() {
  const text = q.value.trim().toLowerCase();
  let shown = 0;
  for (const c of cards) {
    let ok = status === 'all' || c.dataset.status === status;
    if (ok && text) {
      if (c.id === 'unchanged') {
        let any = false;
        for (const li of c.querySelectorAll('li')) { li.hidden = !li.dataset.text.includes(text); any ||= !li.hidden; }
        ok = any;
      } else ok = c.dataset.text.includes(text);
    } else if (c.id === 'unchanged') for (const li of c.querySelectorAll('li')) li.hidden = false;
    c.hidden = !ok;
    if (ok) shown++;
  }
  document.getElementById('empty').hidden = shown > 0;
}
for (const b of buttons) b.addEventListener('click', () => {
  status = b.dataset.filter;
  for (const o of buttons) o.setAttribute('aria-pressed', String(o === b));
  apply();
});
q.addEventListener('input', apply);
const zoom = document.getElementById('zoom');
document.addEventListener('click', (e) => {
  if (e.target.closest('dialog')) return zoom.close();
  if (e.target.matches('figure img')) { zoom.firstElementChild.src = e.target.src; zoom.showModal(); }
});
</script>
</body>
</html>
`;

fs.writeFileSync(outPath, html);
console.log(`wrote ${outPath} (${(Buffer.byteLength(html) / 1024 / 1024).toFixed(1)} MB, ${visual.length} stories with images)`);
