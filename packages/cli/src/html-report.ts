// Build a self-contained HTML report (images, styles and script inlined) from report.json: a
// workflow artifact in CI, a local file for the CLI. The page is the built viewer (packages/cli/viewer).
//
//   node html-report.ts [--report <report.json>] [--out <file.html>]
//   node html-report.ts --record-url <artifact-url>   -> remember the uploaded report's URL
//
// Without PR_NUMBER (a local run) it also replaces the PNGs next to report.json with WebP files.
//
// Env: REPORT, GITHUB_REPOSITORY, PR_NUMBER, HEAD_SHA, GITHUB_SERVER_URL, GITHUB_STEP_SUMMARY,
//      STORYDIFF_LABEL (what was compared, shown under the title)
//      STORYDIFF_LIVE_HEAD, STORYDIFF_LIVE_BASE (URLs of the served Storybook builds; base may be empty)
//      STORYDIFF_REVIEW_TOKEN (set by `storydiff --review`: the page then approves through the
//      CLI's local server, and the looks to approve are listed in review.json next to the report)

import crypto from 'node:crypto';
import path from 'node:path';

import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as Schema from 'effect/Schema';

import { messageOf } from './errors.ts';
import { readJson, scriptArgs } from './lib.ts';
import type { ReportData, ReportDataItem, ReportMeta, Shot, SnapshotRef } from './report-data.ts';
import { reportPage } from './report-page.ts';
import { reportSchema, snapshotSchema, type DiffImages, type Report } from './report.ts';
import { attempt, Failure, runMain } from './runtime.ts';

/** The comment and the approval re-runs read the link from report.json. All else in it stays, also what is not of this script (`build`). */
const recordUrl = Effect.fnUntraced(function* (reportPath: string, url: string) {
  const fs = yield* FileSystem;
  const report = yield* readJson(reportPath, Schema.Record(Schema.String, Schema.Unknown));
  yield* fs.writeFileString(reportPath, JSON.stringify({ ...report, htmlReportUrl: url }, null, 2));
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (!summary) return;
  yield* fs.writeFileString(summary, `📄 [Open the Storydiff HTML report](${url})\n`, { flag: 'a' });
});

/** Reads the images next to report.json for the page. For a local run (without `pr`), it writes their WebP files too. */
const imageReader = Effect.fnUntraced(function* (dir: string, pr: string) {
  const fs = yield* FileSystem;
  // Every image is inside the one file, so its size is the report's size. Lossless WebP is about
  // half the size of the PNG screenshots and shows the same pixels. sharp is an optional
  // dependency: where it is not installed, the report keeps the PNGs.
  const sharp = yield* Effect.tryPromise(() => import('sharp')).pipe(
    Effect.map((module) => module.default),
    Effect.orElseSucceed(() => undefined),
  );
  if (!sharp) console.warn('sharp is not installed; the report keeps its screenshots as PNG');
  const saved = { png: 0, embedded: 0 };
  /** The WebP file that takes the place of a PNG, by the PNG's name. */
  const replaced = new Map<string, string>();

  const shot = Effect.fnUntraced(function* (file: string | undefined) {
    if (!file) return undefined;
    const png = Buffer.from(yield* fs.readFile(path.join(dir, file)));
    if (file.endsWith('.webp')) {
      // Left by an earlier local run on this folder (see below).
      if (!sharp) return yield* new Failure({ message: `${file} cannot be read: sharp is not installed` });
      const { width, height } = yield* Effect.tryPromise({
        try: () => sharp(png).metadata(),
        catch: (cause) => new Failure({ message: messageOf(cause), cause }),
      });
      return { src: `data:image/webp;base64,${png.toString('base64')}`, w: width, h: height } satisfies Shot;
    }
    let bytes: Buffer = png;
    let type = 'png';
    if (sharp) {
      // The profile is kept: without that, sharp converts the colors to sRGB, and they are no longer the same.
      const toWebp = Effect.tryPromise(() => sharp(png).keepIccProfile().webp({ lossless: true, effort: 4 }).toBuffer());
      const webp = yield* Effect.orElseSucceed(toWebp, () => png); // keep the PNG
      if (webp.length < png.length) [bytes, type] = [webp, 'webp'];
    }
    // Only for a local run: the images of a pull request are uploaded to its comment, and GitHub does
    // not list WebP among the files that a comment takes.
    if (type === 'webp' && !pr) {
      const webpFile = file.replace(/png$/, 'webp');
      yield* fs.writeFile(path.join(dir, webpFile), bytes);
      replaced.set(file, webpFile);
    }
    saved.png += png.length;
    saved.embedded += bytes.length;
    // Width and height sit at fixed offsets in the PNG header (IHDR).
    return {
      src: `data:image/${type};base64,${bytes.toString('base64')}`,
      w: png.readUInt32BE(16),
      h: png.readUInt32BE(20),
    } satisfies Shot;
  });

  return { shot, saved, replaced };
});

/** Reads the snapshots next to report.json for the page. */
function snapshotReader(dir: string) {
  // Every story of a Storybook shares its stylesheets, so each distinct CSS block is stored once,
  // under a short hash, and a snapshot lists the hashes it uses.
  const styles: Record<string, string> = {};

  const snapshot = Effect.fnUntraced(
    function* (file: string | undefined) {
      if (!file) return undefined;
      const { css, ...rest } = yield* readJson(path.join(dir, file), snapshotSchema);
      const refs = css.map((block) => {
        const id = crypto.createHash('sha256').update(block).digest('hex').slice(0, 12);
        styles[id] = block;
        return id;
      });
      return { ...rest, css: refs } satisfies SnapshotRef;
    },
    Effect.orElseSucceed(() => undefined), // one that is missing or unreadable is only a missing extra
  );

  return { snapshot, styles };
}

/** What the page says of the run itself. */
const metaOf = Effect.fnUntraced(function* (report: Report, pr: string, reviewToken: string) {
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const server = process.env.GITHUB_SERVER_URL || 'https://github.com';
  const liveHead = process.env.STORYDIFF_LIVE_HEAD ?? '';
  const liveBase = process.env.STORYDIFF_LIVE_BASE ?? '';
  return {
    label: process.env.STORYDIFF_LABEL || '',
    prLabel: repo && pr ? `${repo} #${pr}` : '',
    prUrl: repo && pr ? `${server}/${repo}/pull/${pr}` : '',
    sha: (process.env.HEAD_SHA ?? '').slice(0, 7),
    generated: `${DateTime.formatIso(yield* DateTime.now)
      .slice(0, 16)
      .replace('T', ' ')} UTC`,
    scale: report.device?.scale ?? 2, // capture.ts screenshots at 2x; a device at its screen's scale
    // A run on a device: which one, and why its stories have no accessibility results.
    ...(report.platform && { platform: report.platform }),
    ...(report.device && { device: { name: report.device.name, os: report.device.os } }),
    ...(report.device && !report.a11yTotals && { a11yNote: report.a11yNote || 'Accessibility was not checked for these stories.' }),
    ...(reviewToken && { review: { api: '/api', token: reviewToken } }),
    // Where the built Storybooks are served (storydiff --review): the compare view can show them live.
    ...(liveHead && { live: { head: liveHead, base: liveBase || null } }),
  } satisfies ReportMeta;
});

/** The page itself, or a failure that says why it cannot be written. */
const pageOf = (title: string, data: ReportData) =>
  Effect.mapError(
    attempt(() => reportPage({ title, json: JSON.stringify(data) })),
    (failure) => {
      // The page holds every image, and a string cannot pass V8's limit (about 512 MB).
      if (!(failure.cause instanceof RangeError && failure.message === 'Invalid string length')) return failure;
      const message = `The report is too large for one HTML file (${data.items.length} stories); report.json and its images keep the results.`;
      return new Failure({ message, cause: failure.cause });
    },
  );

/** What there is to approve: every changed, added or removed capture, by look, and the story (id) it belongs to. */
const writeReviewList = Effect.fnUntraced(function* (file: string, items: readonly ReportDataItem[]) {
  const toReview = items
    .filter((i) => i.status !== 'unchanged' && i.look)
    .map((i) => ({ look: i.look, key: i.key, id: i.id, title: i.title, name: i.name, theme: i.theme }));
  yield* (yield* FileSystem).writeFileString(file, JSON.stringify({ items: toReview }));
});

const writeReport = Effect.gen(function* () {
  const args = yield* scriptArgs(
    { report: { type: 'string' }, out: { type: 'string' }, 'record-url': { type: 'string' } },
    'Usage: html-report.ts [--report <report.json>] [--out <file>] [--record-url <url>]',
  );
  const reportPath = args.report || process.env.REPORT || '.storydiff/out/report.json';
  const dir = path.dirname(reportPath);
  if (args['record-url']) return yield* recordUrl(reportPath, args['record-url']);

  const report = yield* readJson(reportPath, reportSchema);
  const fs = yield* FileSystem;

  const outPath = args.out || path.join(dir, 'storydiff-report.html');
  const pr = process.env.PR_NUMBER ?? '';
  const reviewToken = process.env.STORYDIFF_REVIEW_TOKEN ?? '';
  const { shot, saved, replaced } = yield* imageReader(dir, pr);
  const { snapshot, styles } = snapshotReader(dir);

  /** Names what a story looks like, so that a "viewed" mark made in the page ends when it changes. */
  const look = Effect.fnUntraced(function* (key: string, images: DiffImages) {
    const hash = crypto.createHash('sha256').update(key);
    for (const file of [images.before, images.after]) hash.update('\0').update(file ? yield* fs.readFile(path.join(dir, file)) : '');
    return hash.digest('hex').slice(0, 16);
  });

  // What the page (packages/cli/viewer) reads.
  const data: ReportData = {
    meta: yield* metaOf(report, pr, reviewToken),
    totals: report.totals,
    a11yTotals: report.a11yTotals,
    items: yield* Effect.forEach(
      report.items,
      Effect.fnUntraced(function* (i) {
        return {
          key: i.key,
          id: i.id,
          // The recorded look, when there is one: a review made in the page then names the look the approval check knows.
          look: i.images && i.status !== 'unchanged' ? (i.look ?? (yield* look(i.key, i.images))) : undefined,
          title: i.title,
          name: i.name,
          theme: i.theme,
          status: i.status,
          diffPixels: i.diffPixels,
          ratio: i.ratio,
          sizeChanged: i.sizeChanged,
          images: i.images && {
            before: yield* shot(i.images.before),
            after: yield* shot(i.images.after),
            diff: yield* shot(i.images.diff),
          },
          a11y: i.a11y,
          snapshots: i.snapshots && { before: yield* snapshot(i.snapshots.before), after: yield* snapshot(i.snapshots.after) },
        } satisfies ReportDataItem;
      }),
      { concurrency: 8 }, // each has a file open, and a system limits those
    ),
    ...(report.errors?.length && { errors: report.errors }),
    styles,
  };

  const html = yield* pageOf(`Storydiff report${pr ? ` #${pr}` : ''}`, data);
  yield* fs.writeFileString(outPath, html);
  if (replaced.size) {
    const now = (file?: string): string | undefined => file && (replaced.get(file) ?? file);
    const items = report.items.map(({ images, ...i }) => ({
      ...i,
      ...(images && { images: { before: now(images.before), after: now(images.after), diff: now(images.diff) } }),
    }));
    yield* fs.writeFileString(reportPath, JSON.stringify({ ...report, items }, null, 2));
    for (const file of replaced.keys()) yield* fs.remove(path.join(dir, file));
  }
  if (reviewToken) yield* writeReviewList(path.join(path.dirname(outPath), 'review.json'), data.items);
  const withImages = data.items.filter((i) => i.images).length;
  const smaller = saved.png ? Math.round((1 - saved.embedded / saved.png) * 100) : 0;
  console.log(
    `wrote ${path.basename(outPath)} (${(Buffer.byteLength(html) / 1024 / 1024).toFixed(1)} MB, ${withImages} stories with images` +
      `${smaller > 0 ? `, images ${smaller}% smaller as lossless WebP` : ''})`,
  );
});

runMain(writeReport);
