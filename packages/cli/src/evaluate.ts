// Render the sticky PR comment AND set the `storydiff` commit status.
//
// Visual *changes* block the PR until they are approved in the HTML report: the reviewer posts the
// comment it writes (review-block.ts), and pull-review.ts says what the comments decide. The status is
// pending while a change waits, failure when one is rejected. Added/removed stories are informational
// and never block.
//
// A review names the look it is about: a hash of the story's head screenshot, which --record-looks adds to
// report.json. It counts as long as the story looks like that.
//
// A story that could not be captured, on the PR or on its base, blocks too, and no approval covers
// it.
// A report that report-check.ts cannot read, or an error of GitHub's API, sets the status to error,
// whatever it was before. Only when that call fails too does the old status stay.
//
//   node evaluate.ts                  comment and set the status
//   node evaluate.ts --record-looks   add each changed story's look to the report (no token needed)
//   node evaluate.ts --start          make sure the comment is there, note the build in the report, and write
//                                     the reviews so far to review-data.json next to it, before the HTML
//                                     report is made (for review-slot.ts). Of a report that is uploaded
//                                     already it writes them only when the newest one does not have them
//
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER            (required)
//      HEAD_SHA (commit the status attaches to; required, but for a dry run)
//      GITHUB_SERVER_URL, GITHUB_API_URL, GITHUB_GRAPHQL_URL, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT,
//      GITHUB_OUTPUT, REPORT, DRY_RUN=1
//      STORYDIFF_DEFAULT_TOKEN=true: GITHUB_TOKEN is the workflow's own token (github-actions[bot])
//      HTML_REPORT_URL: where the HTML report is now, when it was made again after report.json was saved
//      STORYDIFF_KEEP_STATUS=1: leave the status as it is
//      STORYDIFF_FORK=1: the pull request comes from a fork (the comment warns about it)

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import { renderComment } from './comment.ts';
import { github, type GhComment, type GitHub } from './github.ts';
import { artifactUrl, readLatestBuild, type LatestBuild } from './latest-build.ts';
import { num } from './markdown.ts';
import { hasLook, reviewPullRequest, unreviewed } from './pull-review.ts';
import { isRecord, parseReport, type CheckedReport } from './report-check.ts';
import { HEADING, MARKER, reportComments, upsert } from './report-comments.ts';
import { forReport, type ReviewData } from './review-data.ts';
import { attempt, Failure, runMain, wordsOf } from './runtime.ts';
import { API } from './status.ts';

const reportPath = process.env.REPORT || '.storydiff/out/report.json';
const server = process.env.GITHUB_SERVER_URL || 'https://github.com';
const headSha = process.env.HEAD_SHA || '';
// DRY_RUN avoids the network: nothing is reviewed then.
const isDryRun = Boolean(process.env.DRY_RUN);

/** What a story looks like: its key and its head screenshot, byte for byte. */
export const lookOf = (key: string, screenshot: Buffer): string =>
  createHash('sha256').update(key).update('\0').update(screenshot).digest('hex').slice(0, 16);

/**
 * Add its look to each changed story whose head screenshot is next to the report: the approval
 * job gets report.json alone, so the look must travel in it. Returns how many it added.
 */
function addLooks(report: CheckedReport, dir: string): number {
  // Only names that are in the folder are opened: the error for another one would print it as it is.
  const files = new Set(fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isFile() ? [f.name] : [])));
  let added = 0;
  for (const i of report.items) {
    const file = i.images?.after;
    if (i.status !== 'changed' || hasLook(i) || !file || !files.has(file)) continue;
    i.look = lookOf(i.key, fs.readFileSync(path.join(dir, file)));
    added++;
  }
  return added;
}

/** Whether there is anything to look at in an HTML report: a story that differs or failed, or a new accessibility issue. */
const hasChanges = ({ items, errors, a11yTotals }: CheckedReport): boolean =>
  items.some(({ status }) => status !== 'unchanged') || Boolean(errors?.length) || (isRecord(a11yTotals) && num(a11yTotals.new) > 0);

const readReport = Effect.gen(function* () {
  const json = yield* (yield* FileSystem).readFileString(reportPath);
  // What merge-reports.ts leaves when it cannot make a report with every story.
  if (/^\{("platform":"[^"]*")?\}$/.test(json))
    return yield* new Failure({
      message: 'The last storydiff run of this commit failed, so there is nothing to approve yet. Its log says why.',
    });
  return yield* attempt(() => parseReport(json));
});

/** Add the looks to the report file, and tell the next steps when nothing changed (--record-looks). */
const recordLooks = Effect.gen(function* () {
  // The next step runs evaluate.ts on this same file: it stops there, and can set the status.
  const report = yield* readReport.pipe(
    Effect.catch((error) => Effect.sync(() => console.log(`left ${reportPath} as it is: ${error.message}`))),
  );
  if (!report) return;
  const added = yield* attempt(() => addLooks(report, path.dirname(reportPath)));
  const files = yield* FileSystem;
  yield* files.writeFileString(reportPath, JSON.stringify(report, null, 2));
  if (process.env.GITHUB_OUTPUT)
    yield* files.writeFileString(process.env.GITHUB_OUTPUT, `has-changes=${hasChanges(report)}\n`, { flag: 'a' });
  console.log(`recorded the look of ${added} changed stor${added === 1 ? 'y' : 'ies'} in ${reportPath}`);
});

/** The pull request: GitHub's API for it, and the address of the repository's workflow runs, up to a run's number. */
type Pull = { gh: GitHub; repo: string; pr: string; runsUrl: string };

/** The report's own comments, and what the others decide. */
const review = Effect.fnUntraced(function* (gh: GitHub, report: CheckedReport) {
  const comments = yield* gh.fetchComments;
  const me = yield* gh.whoAmI;
  const own = reportComments(comments, me);
  const { baseRef, isPrivate } = yield* gh.pullRequest;
  const others = comments.filter((c) => !own.includes(c));
  return { me, own, isPrivate, decision: yield* reviewPullRequest(gh, report, others, baseRef) };
});

/** The build of the report's own HTML report; undefined when it has none, or an older version made it. */
function buildOf({ build, htmlReportUrl }: CheckedReport, runsUrl: string): LatestBuild | undefined {
  const url = artifactUrl(htmlReportUrl, runsUrl);
  if (!url || !isRecord(build)) return undefined;
  const { run, attempt, at, commit, review } = build;
  if (typeof run !== 'number' || typeof attempt !== 'number' || typeof at !== 'number') return undefined;
  // NOTE: a fork's own run can write anything here, and it goes into the comment.
  if (typeof commit !== 'string' || typeof review !== 'string' || !/^[0-9a-f]{16}$/.test(review)) return undefined;
  return { run, attempt, at, commit, review, url };
}

/** The newest HTML report of this commit. After a review it is one that only the comment knows. */
const newestBuild = ({ repo, runsUrl }: Pull, report: CheckedReport, own: GhComment[]): LatestBuild | undefined =>
  [buildOf(report, runsUrl), ...own.map(({ body }) => readLatestBuild(body, { server, repository: repo }))]
    .filter((build) => build != null)
    .filter(({ commit }) => commit === headSha)
    .toSorted((a, b) => b.at - a.at)[0];

/** Read the report and the reviews, write the comment and set the status. */
const evaluate = Effect.fnUntraced(function* (pull: Pull) {
  const { gh, repo, pr, runsUrl } = pull;
  const report = yield* readReport;
  if (process.env.HTML_REPORT_URL) report.htmlReportUrl = process.env.HTML_REPORT_URL;
  yield* attempt(() => addLooks(report, path.dirname(reportPath))); // a report from before --record-looks, with its screenshots
  const unknown = report.items.filter((i) => i.status === 'changed' && !hasLook(i)).length;
  if (unknown) {
    console.log(
      `::warning::${unknown} changed ${unknown === 1 ? 'story has' : 'stories have'} no look in the report (made by an older version?) and cannot be approved: run the workflow again for this commit.`,
    );
  }
  const { me, own, decision } = isDryRun ? { me: '', own: [], decision: unreviewed(report) } : yield* review(gh, report);
  const latestBuild = hasChanges(report) ? newestBuild(pull, report, own) : undefined;
  if (latestBuild) report.htmlReportUrl = latestBuild.url;
  const { body, state, description } = yield* attempt(() =>
    renderComment(report, {
      decision,
      headSha,
      isFork: Boolean(process.env.STORYDIFF_FORK),
      latestBuild,
      runsUrl,
    }),
  );

  if (isDryRun) {
    console.log(body);
    console.log(`\n---\nstatus=${state} · ${description}`);
    return;
  }

  const htmlUrl = yield* upsert(gh, body, own, me);
  yield* gh.setStatus(state, description, htmlUrl || `${server}/${repo}/pull/${pr}`);
});

/** The comment must be there before the HTML report is, which links to it. */
const start = Effect.fnUntraced(function* (pull: Pull) {
  if (isDryRun) return;
  const { gh, repo, pr } = pull;
  const report = yield* readReport;
  if (!hasChanges(report)) {
    console.log('nothing changed, so there is no HTML report');
    return;
  }
  const { own, decision: decided, isPrivate } = yield* review(gh, report);
  const decision = forReport(decided);
  const said = createHash('sha256').update(JSON.stringify(decision)).digest('hex').slice(0, 16);
  if (report.htmlReportUrl && newestBuild(pull, report, own)?.review === said) {
    console.log('the newest report has these reviews already');
    return;
  }
  const first = own[0] ?? (yield* gh.createComment(`${MARKER}\n${HEADING}\n\nThe report comes here when a run succeeds.\n`));
  console.log(`the report goes into comment ${first.id}`);
  const at = yield* Clock.currentTimeMillis;
  const build = { run: Number(process.env.GITHUB_RUN_ID), attempt: Number(process.env.GITHUB_RUN_ATTEMPT), at };
  const data: ReviewData = {
    build,
    api: API,
    server,
    repository: repo,
    isPrivate,
    pullRequest: Number(pr),
    commit: headSha,
    commentId: first.id,
    decision,
  };
  const files = yield* FileSystem;
  yield* files.writeFileString(path.join(path.dirname(reportPath), 'review-data.json'), JSON.stringify(data));
  yield* files.writeFileString(reportPath, JSON.stringify({ ...report, build: { ...build, commit: headSha, review: said } }, null, 2));
});

const main = Effect.gen(function* () {
  if (process.argv.includes('--record-looks')) return yield* recordLooks;

  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const pr = process.env.PR_NUMBER;
  if (!token || !repo || !pr || !(headSha || isDryRun)) {
    return yield* new Failure({ message: 'Missing GITHUB_TOKEN / GITHUB_REPOSITORY / PR_NUMBER / HEAD_SHA' });
  }

  // Someone whose word does not count can add to the comment, but the status is not theirs: their run is at the
  // same time as others, and an older answer must not replace a newer one.
  const gh = github({ token, repo, pr, headSha: process.env.STORYDIFF_KEEP_STATUS ? undefined : headSha });
  const pull: Pull = { gh, repo, pr, runsUrl: `${server}/${repo}/actions/runs/` };

  // The run goes on after a failure of this step, and the last step sets the status.
  if (process.argv.includes('--start')) return yield* start(pull);
  yield* evaluate(pull).pipe(
    Effect.tapCause((cause) => {
      // Whatever went wrong, a status from an earlier run must not stay: it may be a green one.
      const [reason = ''] = wordsOf(Cause.squash(cause)).split('\n');
      const runId = process.env.GITHUB_RUN_ID;
      if (isDryRun) return Effect.void;
      return gh
        .setStatus('error', reason, runId && `${server}/${repo}/actions/runs/${runId}`)
        .pipe(Effect.catch((error) => Effect.sync(() => console.error(error.message))));
    }),
  );
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runMain(main);
