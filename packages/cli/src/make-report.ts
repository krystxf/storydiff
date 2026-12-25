// The report of a run: what is different between the two sides, and the page that shows it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import { messageOf } from './errors.ts';
import { git } from './git.ts';
import { readJson } from './lib.ts';
import { fail, step } from './messages.ts';
import { runScript } from './processes.ts';
import { reportSchema, type Report } from './report.ts';
import type { Sides } from './run-folders.ts';
import type { Settings } from './settings.ts';
import { removeOldReviews, replaceFolder, resetFolder } from './work-folder.ts';

/** The URL of a served build. Null when it cannot be served. */
const startStatic = Effect.fnUntraced(function* (dir: string) {
  // Loaded here: Hono, which serves the files, would slow down the start of every other run.
  const server = yield* Effect.tryPromise({
    try: () => import('./review/static.ts'),
    catch: (cause) => fail(`Cannot load the server of the live stories: ${messageOf(cause)}`),
  });
  return yield* server.startStatic(dir).pipe(
    Effect.map((port) => `http://127.0.0.1:${port}`),
    Effect.orElseSucceed(() => null),
  );
});

/**
 * With --review the built Storybooks are served, each at the root of a port of its own (as capture serves
 * them, so that absolute URLs such as /fonts/x.woff2 work), and stories can be used live in the report.
 */
const serveBuilds = Effect.fnUntraced(function* (headBuild: string, baseBuild: string) {
  const head = yield* startStatic(headBuild);
  return head && { head, base: fs.existsSync(baseBuild) ? yield* startStatic(baseBuild) : null };
});

/**
 * Compare the screenshots of the two sides, and put the report into `outDir`. `isWritten` is false when only its
 * page is missing (always with --no-html), and `token` is what the page of a review shows its server.
 */
export const makeReport = Effect.fnUntraced(function* (
  settings: Settings,
  { base, folders }: Sides,
  { devices, a11yNote }: Pick<Report, 'devices' | 'a11yNote'>,
) {
  const { args, platform } = settings;
  const { baseDir, headBuild, headDir, lastHead, outDir, runDir } = folders;
  const disk = yield* FileSystem;
  step('Comparing');
  const madeDir = path.join(runDir, 'out');
  yield* resetFolder(madeDir);
  const captureInfo = { platform, ...(devices && { devices }), ...(a11yNote && { a11yNote }) };
  const diffArgs = [
    '--base',
    baseDir,
    '--head',
    headDir,
    '--out',
    madeDir,
    ...(args['no-unchanged-screenshots'] ? [] : ['--unchanged-screenshots']),
  ];
  if (!(yield* runScript(settings, 'diff', diffArgs, { STORYDIFF_CAPTURE: JSON.stringify(captureInfo) })))
    return yield* fail('Diffing failed.');
  const branch = (yield* git(['rev-parse', '--abbrev-ref', 'HEAD'])) ?? 'HEAD';
  const token = crypto.randomBytes(24).toString('hex');
  const live = args.review && platform === 'web' ? yield* serveBuilds(headBuild, path.join(baseDir, 'storybook')) : null;
  const isWritten =
    !args['no-html'] &&
    (yield* runScript(
      settings,
      'html-report',
      ['--report', path.join(madeDir, 'report.json'), '--out', path.join(madeDir, 'storydiff-report.html')],
      {
        ...(args.review ? { STORYDIFF_REVIEW_TOKEN: token } : {}),
        ...(live ? { STORYDIFF_LIVE_HEAD: live.head, STORYDIFF_LIVE_BASE: live.base ?? '' } : {}),
        STORYDIFF_LABEL: `working tree (${branch}) vs ${base.baseLabel} @ ${base.shortBase}${(devices ?? []).map((d) => ` · ${d.name}, ${d.os}`).join('')}`,
        GITHUB_REPOSITORY: '',
        PR_NUMBER: '',
        HEAD_SHA: '',
      },
    ));
  if (!isWritten) {
    // What it left can be cut short (a full disk), and with --review the page holds the run's token.
    for (const file of ['storydiff-report.html', 'review.json']) yield* disk.remove(path.join(madeDir, file), { force: true });
  }
  if (platform === 'web') yield* replaceFolder(headDir, lastHead); // a device's were taken there, where another run can be by now
  const report = yield* readJson(path.join(madeDir, 'report.json'), reportSchema); // not from outDir, where another run's can be
  yield* replaceFolder(madeDir, outDir);
  if (args.review) yield* removeOldReviews(settings.work);

  const reportJson = path.join(outDir, 'report.json');
  return { outDir, reportJson, reportHtml: path.join(outDir, 'storydiff-report.html'), report, isWritten, token, live };
});

export type MadeReport = Effect.Success<ReturnType<typeof makeReport>>;
