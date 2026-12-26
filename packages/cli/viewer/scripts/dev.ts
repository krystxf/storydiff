// The viewer's dev loop: Vite's dev server, with hot reload, on the data of a real report.
//
//   pnpm report:dev                                  the website's sample report
//   pnpm report:dev --from <report.html>             the data of any storydiff report
//   pnpm report:dev --review                         ...as a review, with an in-process review server
//   pnpm report:dev --review-url <url>               ...the review a running `storydiff --review` serves
//   pnpm report:dev --port 5178
//
// --review runs the CLI's own review server (packages/cli/src/review/server.ts) on the report's stories,
// with the decisions in a temporary file: Approve, Reject, Submit and the end screen all work, and
// nothing is captured. --review-url takes the page and the API of a `storydiff --review` that is
// running (the URL it opened): its token, its live Storybooks, its decisions; the API is proxied, so
// the decisions reach that CLI. Nothing here is built: the report's HTML shell is filled with the
// data and the viewer's source, as the built report is filled with the bundle.

import path from 'node:path';
import { parseArgs } from 'node:util';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as HttpClient from 'effect/http/HttpClient';
import * as Schema from 'effect/Schema';
import { createServer, type ProxyOptions } from 'vite';

import { messageOf } from '../../src/errors.ts';
import { reportDataSchema } from '../../src/report-data.ts';
import type { ReviewItem } from '../../src/review/result.ts';
import { startReview } from '../../src/review/server.ts';
import { attempt, Failure, runMain } from '../../src/runtime.ts';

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

/** The API of a review server. NOTE: it takes requests for its own host and origin only. */
const proxyTo = (origin: string): Record<string, ProxyOptions> => ({
  '/api': { target: origin, changeOrigin: true, headers: { origin } },
});

/** The JSON between the tags of <script id="report-data">, exactly as the report embeds it. */
const getReportJson = (html: string, from: string): string => {
  const at = html.indexOf('id="report-data"');
  const open = html.indexOf('>', at) + 1;
  const close = html.indexOf('</script>', open);
  if (at < 0 || open <= 0 || close < 0) throw new Error(`${from} is not a storydiff report`);
  return html.slice(open, close);
};

/** The CLI's review server on the report's own stories, its decisions in a temporary file. */
const startMockReview = Effect.fnUntraced(function* (json: string) {
  const { makeTempDirectory } = yield* FileSystem;
  const data = yield* attempt(() => Schema.decodeSync(Schema.fromJsonString(reportDataSchema))(json));
  const token = 'dev';
  const items: ReviewItem[] = data.items
    .filter((item) => item.status !== 'unchanged' && item.look)
    .map(({ look, key, id, title, name, theme, device }) => ({ look: look ?? '', key, id, title, name, theme, ...(device && { device }) }));
  const file = path.join(yield* makeTempDirectory({ prefix: 'storydiff-dev-review-' }), 'approvals.json');
  const { url, ended } = yield* startReview({ html: '', items, token, file });
  console.log(`review server ${url} (decisions in ${file})`);
  yield* Effect.forkScoped(Effect.map(ended, (how) => console.log(`review ${how}`)));
  const review = { ...data, meta: { ...data.meta, review: { api: '/api', token } } };
  return { json: JSON.stringify(review).replace(/</g, '\\u003c'), proxy: proxyTo(new URL(url).origin) };
});

const readReport = Effect.fnUntraced(function* () {
  const reviewUrl = values['review-url'];
  if (reviewUrl) {
    const { origin } = yield* attempt(() => new URL(reviewUrl));
    const html = yield* HttpClient.get(origin).pipe(
      Effect.flatMap((res) => res.text),
      Effect.provide(FetchHttpClient.layer),
    );
    return { json: yield* attempt(() => getReportJson(html, reviewUrl)), proxy: proxyTo(origin) };
  }
  const { exists, readFileString } = yield* FileSystem;
  const from = path.resolve(cwd, values.from ?? path.join(repo, 'apps', 'github-pages', 'public', 'demo', 'index.html'));
  if (!(yield* exists(from))) {
    return yield* new Failure({
      message: `No report at ${from}. Pass --from <storydiff-report.html>, or build the sample: pnpm exec turbo run demo`,
    });
  }
  const html = yield* readFileString(from);
  const json = yield* attempt(() => getReportJson(html, from));
  return values.review ? yield* startMockReview(json) : { json, proxy: undefined };
});

/** Vite's dev server, with the report's page in place of its own. */
const makeServer = (page: string, proxy?: Record<string, ProxyOptions>) =>
  createServer({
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
const viteStep = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new Failure({ message: messageOf(cause), cause }) });

runMain(
  Effect.gen(function* () {
    const { json, proxy } = yield* readReport();
    const { readFileString } = yield* FileSystem;
    const shell = yield* readFileString(path.join(viewer, 'report.html'));
    const page = shell
      .replace('__TITLE__', () => 'Storydiff report (dev)')
      .replace('<style>\n/*__CSS__*/\n</style>', () => '')
      .replace('<script>\n/*__JS__*/\n</script>', () => '<script type="module" src="/src/app/main.tsx"></script>')
      .replace('"__DATA__"', () => json);

    const server = yield* Effect.acquireRelease(
      viteStep(() => makeServer(page, proxy)),
      (dev) => Effect.promise(() => dev.close()),
    );
    yield* viteStep(() => server.listen());
    server.printUrls();
    return yield* Effect.never;
  }),
);
