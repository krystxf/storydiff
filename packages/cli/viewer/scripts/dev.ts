/* oxlint-disable typescript/no-unsafe-type-assertion */
// The viewer's dev loop: Vite's dev server, with hot reload, on the data of a real report.
//
//   pnpm report:dev                                  the website's sample report
//   pnpm report:dev --from <report.html>             the data of any storydiff report
//   pnpm report:dev --review                         ...as a review, with an in-process review server
//   pnpm report:dev --review-url <url>               ...the review a running `storydiff --review` serves
//   pnpm report:dev --port 5178
//
// --review runs the CLI's own review server (packages/cli/src/review.ts) on the report's stories,
// with the decisions in a temporary file: Approve, Reject, Submit and the end screen all work, and
// nothing is captured. --review-url takes the page and the API of a `storydiff --review` that is
// running (the URL it opened): its token, its live Storybooks, its decisions; the API is proxied, so
// the decisions reach that CLI. Nothing here is built: the report's HTML shell is filled with the
// data and the viewer's source, as the built report is filled with the bundle.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { createServer, type ProxyOptions } from 'vite';

import type { ReportData } from '../../src/report-data.ts';
import { startReview, type ReviewItem } from '../../src/review.ts';

const viewer = path.resolve(import.meta.dirname, '..');
const repo = path.resolve(viewer, '..', '..', '..');
// Relative paths are taken from where `pnpm report:dev` was typed (pnpm runs this from packages/cli).
const cwd = process.env.INIT_CWD ?? process.cwd();
const { values } = parseArgs({
  options: {
    from: { type: 'string' },
    port: { type: 'string', default: '5178' },
    review: { type: 'boolean', default: false },
    'review-url': { type: 'string' },
  },
});

/** The JSON between the tags of <script id="report-data">, exactly as the report embeds it. */
const getReportJson = (html: string, from: string): string => {
  const open = html.indexOf('>', html.indexOf('id="report-data"')) + 1;
  const close = html.indexOf('</script>', open);
  if (open <= 0 || close < 0) throw new Error(`${from} is not a storydiff report`);
  return html.slice(open, close);
};

const readReport = async (): Promise<{ json: string; proxy?: Record<string, ProxyOptions> }> => {
  const reviewUrl = values['review-url'];
  if (reviewUrl) {
    const origin = new URL(reviewUrl).origin;
    const html = await (await fetch(origin)).text();
    // NOTE: the review server takes requests for its own host and origin only.
    const proxy = { '/api': { target: origin, changeOrigin: true, headers: { origin } } };
    return { json: getReportJson(html, reviewUrl), proxy };
  }
  const from = path.resolve(cwd, values.from ?? path.join(repo, 'apps', 'github-pages', 'public', 'demo', 'index.html'));
  if (!fs.existsSync(from)) {
    console.error(`No report at ${from}. Pass --from <storydiff-report.html>, or build the sample: pnpm exec turbo run demo`);
    process.exit(1);
  }
  const json = getReportJson(fs.readFileSync(from, 'utf8'), from);
  if (!values.review) return { json };
  return startMockReview(json);
};

/** The CLI's review server on the report's own stories, its decisions in a temporary file. */
const startMockReview = async (json: string): Promise<{ json: string; proxy: Record<string, ProxyOptions> }> => {
  const data = JSON.parse(json.replace(/\\u003c/g, '<')) as ReportData;
  const token = 'dev';
  const items: ReviewItem[] = data.items
    .filter((item) => item.status !== 'unchanged' && item.look)
    .map(({ look, key, id, title, name, theme }) => ({ look: look ?? '', key, id, title, name, theme }));
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-dev-review-')), 'approvals.json');
  const server = await startReview({ html: '', items, token, file });
  const origin = new URL(server.url).origin;
  console.log(`review server ${server.url} (decisions in ${file})`);
  void server.ended.then((how) => console.log(`review ${how}`));
  const review = { ...data, meta: { ...data.meta, review: { api: '/api', token } } };
  return {
    json: JSON.stringify(review).replace(/</g, '\\u003c'),
    proxy: { '/api': { target: origin, changeOrigin: true, headers: { origin } } },
  };
};

const { json, proxy } = await readReport();
const shell = fs.readFileSync(path.join(viewer, 'report.html'), 'utf8');
const page = shell
  .replace('__TITLE__', () => 'Storydiff report (dev)')
  .replace('<style>\n/*__CSS__*/\n</style>', () => '')
  .replace('<script>\n/*__JS__*/\n</script>', () => '<script type="module" src="/src/app/main.tsx"></script>')
  .replace('"__DATA__"', () => json);

const server = await createServer({
  root: viewer,
  configFile: path.join(viewer, 'vite.config.ts'),
  server: { port: Number(values.port), strictPort: true, proxy },
  plugins: [
    {
      name: 'storydiff-report-page',
      configureServer: (dev) => {
        dev.middlewares.use((req, res, next) => {
          const url = req.url ?? '';
          if (url !== '/' && !url.startsWith('/?') && !url.startsWith('/#')) return next();
          // Connect does not wait for a promise: a failure goes to Vite's error page, not nowhere.
          const serve = async (): Promise<void> => {
            try {
              const html = await dev.transformIndexHtml(url, page);
              res.setHeader('content-type', 'text/html; charset=utf-8');
              res.end(html);
            } catch (e) {
              next(e);
            }
          };
          void serve();
        });
      },
    },
  ],
});
await server.listen();
server.printUrls();
