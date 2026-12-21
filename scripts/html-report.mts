// Build a self-contained HTML report (images, styles and script inlined) from report.json: a
// workflow artifact in CI, a local file for the CLI. The page itself lives in ./report/.
//
//   node html-report.mts [--report <report.json>] [--out <file.html>]
//   node html-report.mts --record-url <artifact-url>   -> remember the uploaded report's URL
//
// Env: REPORT, GITHUB_REPOSITORY, PR_NUMBER, HEAD_SHA, GITHUB_SERVER_URL, GITHUB_STEP_SUMMARY,
//      STORYDIFF_LABEL (what was compared, shown under the title)
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, type Report } from './lib.mts';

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
const server = process.env.GITHUB_SERVER_URL || 'https://github.com';

interface Shot {
  src: string;
  w: number;
  h: number;
}
function shot(file?: string): Shot | undefined {
  if (!file) return undefined;
  const png = fs.readFileSync(path.join(dir, file));
  // Width and height sit at fixed offsets in the PNG header (IHDR).
  return { src: `data:image/png;base64,${png.toString('base64')}`, w: png.readUInt32BE(16), h: png.readUInt32BE(20) };
}

// What the page (report/report.js) reads.
const data = {
  meta: {
    label: process.env.STORYDIFF_LABEL || '',
    prLabel: repo && pr ? `${repo} #${pr}` : '',
    prUrl: repo && pr ? `${server}/${repo}/pull/${pr}` : '',
    sha: (process.env.HEAD_SHA ?? '').slice(0, 7),
    generated: `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    approvals: Boolean(pr), // approving by comment only exists on a pull request
    scale: 2, // capture.mts screenshots at 2x
  },
  totals: report.totals,
  items: report.items.map((i) => ({
    key: i.key,
    title: i.title,
    name: i.name,
    theme: i.theme,
    status: i.status,
    diffPixels: i.diffPixels,
    ratio: i.ratio,
    sizeChanged: i.sizeChanged,
    images: i.images && { before: shot(i.images.before), after: shot(i.images.after), diff: shot(i.images.diff) },
  })),
};

const asset = (name: string): string => fs.readFileSync(path.join(import.meta.dirname, 'report', name), 'utf8');
const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// Replacement functions, so that `$` in the assets or the data is never read as a pattern.
const html = asset('report.html')
  .replace('__TITLE__', () => escapeHtml(`Storydiff report${pr ? ` #${pr}` : ''}`))
  .replace('/*__CSS__*/', () => asset('report.css'))
  .replace('/*__JS__*/', () => asset('report.js'))
  // "<" is escaped so that no story name can close the script element.
  .replace('"__DATA__"', () => JSON.stringify(data).replace(/</g, '\\u003c'));

fs.writeFileSync(outPath, html);
const withImages = data.items.filter((i) => i.images).length;
console.log(`wrote ${outPath} (${(Buffer.byteLength(html) / 1024 / 1024).toFixed(1)} MB, ${withImages} stories with images)`);
