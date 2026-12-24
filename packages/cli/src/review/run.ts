// The review of a run, for --review: the report is served until a person has decided every story that changed.

import path from 'node:path';

import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { FileSystem } from 'effect/FileSystem';
import * as Option from 'effect/Option';

import { readJson } from '../lib.ts';
import type { MadeReport } from '../make-report.ts';
import { because } from '../messages.ts';
import { openInBrowser } from '../processes.ts';
import { NOTHING, type ReviewOutcome } from '../run-result.ts';
import type { Settings } from '../settings.ts';
import { approvalsPath, readApprovals, resetRejections, type Approval } from './approvals.ts';
import { endDecided, endReview, type EndedBy } from './end.ts';
import { decideStories, groupStories, plural, reviewListSchema, type ReviewItem, type ReviewResult } from './result.ts';
import { checkPort, startReview, type ReviewServer } from './server.ts';
import { focusTerminal } from './terminal.ts';

/** Whether a signal ends a review, which then says itself how far it came. */
let isSignalForReview = false;
export const isReviewing = (): boolean => isSignalForReview;

const cannotKeep = because('Cannot keep approvals');

/** The saved approvals. A file that cannot be read stops the review. */
const savedApprovals = (file: string) => readApprovals(file).pipe(cannotKeep);

/**
 * Where the approvals of the checkout are kept. Fails when no review can follow: now, not after the builds and the
 * screenshots, which take minutes.
 */
export const prepareReview = Effect.fnUntraced(function* (port: string | boolean | undefined, repoRoot: string) {
  if (typeof port === 'string') yield* checkPort(Number(port));
  const file = yield* approvalsPath(repoRoot).pipe(cannotKeep);
  yield* savedApprovals(file);
  return file;
});

/**
 * The page with the run's token, which is served from memory only. The report left on disk is a plain one:
 * whoever can read the file later (a backup, a tool that uploads .storydiff/) finds no token in it. Nor
 * does it look for live stories: their servers stop with the review, and another program can take the ports.
 */
const takeReviewPage = Effect.fnUntraced(function* ({ reportHtml, token, live }: MadeReport) {
  const disk = yield* FileSystem;
  const reviewPage = yield* disk.readFileString(reportHtml);
  const plain = reviewPage
    .replace(`,"review":${JSON.stringify({ api: '/api', token })}`, '')
    .replace(`,"live":${JSON.stringify(live)}`, '');
  yield* disk.writeFileString(reportHtml, plain.replaceAll(token, ''));
  return reviewPage;
});

/** Where a review stands when nobody has decided anything in it yet. */
const resultOfSaved = (items: readonly ReviewItem[], saved: Record<string, Approval>): ReviewResult => ({
  approved: items.filter((i) => i.look in saved),
  rejected: [],
  undecided: items.filter((i) => !(i.look in saved)),
  stories: decideStories(
    items,
    (i) => i.look in saved,
    () => undefined,
  ),
});

/** Have the changes reviewed. `finish` gets the exit code and the outcome, before the terminal is brought to the front. */
export const runReview = Effect.fnUntraced(function* (
  { args, themes }: Settings,
  made: MadeReport,
  approvalsFile: string,
  finish: (code: number, review: ReviewOutcome) => void,
) {
  const { outDir, report, reportHtml, token } = made;
  const reviewPage = yield* takeReviewPage(made);
  console.log(`The report is in ${reportHtml}`);
  const { items } = yield* readJson(path.join(outDir, 'review.json'), reviewListSchema);
  // The reviewer decides stories (each in all its themes); approvals are kept per capture, by its pixels.
  const storiesText = plural(groupStories(items).length, 'story', 'stories');
  const reviewed = { report, storiesText, hasManyThemes: themes.split(',').filter((t) => t.trim()).length > 1 };
  const isPartial = Boolean(report.errors?.length);
  if (!items.length) {
    const end = endDecided(isPartial ? 'No story changed' : 'Nothing to review', NOTHING, reviewed);
    return finish(end.code, end.outcome);
  }
  console.log(`Approvals are saved in ${approvalsFile}`);
  const savedNow = Effect.map(savedApprovals(approvalsFile), (saved) => resultOfSaved(items, saved));
  const before = yield* savedNow;
  if (before.undecided.length === 0) {
    yield* resetRejections(approvalsFile);
    const end = endDecided(`All ${storiesText} were already approved`, before, reviewed, isPartial ? before : NOTHING);
    return finish(end.code, end.outcome);
  }

  /** The server, once it runs: a signal can come before. */
  let review: ReviewServer | undefined;
  const resultNow = Effect.suspend(() => (review ? Effect.succeed(review.result()) : savedNow));
  let wasReviewOpened = false;
  /** Serve the report until the review ends; undefined when --timeout does that. */
  const serveReview = Effect.fnUntraced(function* () {
    review = yield* startReview({ html: reviewPage, items, token, file: approvalsFile, port: Number(args.port ?? 0) }).pipe(
      because('Cannot start the review server'),
    );
    const { url, ended } = review;
    console.log(`\nReview ${storiesText} (${before.stories.approved.length} approved already): ${url}`);
    console.log('Waiting until every story is approved, or you press Submit review. Ctrl+C stops without approving.');
    if (!args['no-open']) {
      yield* openInBrowser(url);
      wasReviewOpened = true; // the browser took the focus: take it back at the end
    }
    const minutes = Number(args.timeout ?? 0);
    return minutes > 0 ? Option.getOrUndefined(yield* Effect.timeoutOption(ended, `${minutes} minutes`)) : yield* ended;
  });
  const endBy = (how: EndedBy) => Effect.map(resultNow, (result) => endReview(how, result, reviewed, args.timeout));
  // From before the server starts, and so before the URL is printed: whoever reads it (a person, a hook, a
  // test) may stop the review at once.
  isSignalForReview = true;
  yield* Effect.uninterruptibleMask(
    Effect.fnUntraced(function* (restore) {
      const served = Effect.exit(restore(serveReview()));
      const end = yield* Effect.scoped(
        Effect.flatMap(served, (exit) => (Exit.hasInterrupts(exit) ? endBy('stopped') : Effect.flatMap(exit, endBy))),
      );
      finish(end.code, end.outcome);
      if (wasReviewOpened) yield* focusTerminal({ json: Boolean(args.json), disabled: Boolean(args['no-focus']) });
    }),
  );
});
