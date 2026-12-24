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
// it. The capture already stops the job then, so no report is made: this is the second guard.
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
//      HEAD_SHA (commit the status attaches to; falls back to COMMIT_SHA)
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

import { github, type GhComment } from './github.ts';
import { latestBuildLine, readLatestBuild, type LatestBuild } from './latest-build.ts';
import { hasLook, reviewPullRequest, unreviewed, type PullDecision } from './pull-review.ts';
import { isRecord, parseReport, type CheckedError, type CheckedItem, type CheckedReport } from './report-check.ts';
import { formatVerdicts, forReport, reviewersOf, whyBlocked, type ReviewData } from './review-data.ts';
import { attempt, Failure, runMain, wordsOf } from './runtime.ts';
import { API } from './status.ts';

const MARKER = '<!-- storydiff-bot -->';
// Reports over GitHub's comment limit continue in extra comments, each tagged with its part number.
const partMarker = (n: number): string => (n === 1 ? MARKER : `<!-- storydiff-bot part=${n} -->`);
const PART_RE = /^<!-- storydiff-bot part=(\d+) -->/;
// Reports posted before the rename (v2.3.0 and older) are taken over and rewritten in place.
const LEGACY_MARKER = '<!-- visual-regression-bot -->';
const LEGACY_PART_RE = /^<!-- visual-regression-bot part=(\d+) -->/;
/** Which part of the report a comment is (1 = the main comment), or 0 if it is not one. */
const reportPart = (body = ''): number =>
  body.startsWith(MARKER) || body.startsWith(LEGACY_MARKER) ? 1 : Number((body.match(PART_RE) ?? body.match(LEGACY_PART_RE))?.[1] ?? 0);
const COMMENT_LIMIT = 65536 - 1000; // headroom for the part header and footer
const HEADING = '## 🖼️ Storydiff';

/** Logins are case-insensitive. */
const sameLogin = (a = '', b = ''): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * The report's own comments: tagged with a marker AND written by `login`, the account of the token
 * (anyone can post a comment that starts with the marker). Part 1 first.
 */
export function reportComments(comments: GhComment[], login: string): GhComment[] {
  return comments
    .filter((c) => reportPart(c.body) > 0 && sameLogin(c.user?.login, login))
    .sort((a, b) => reportPart(a.body) - reportPart(b.body));
}

/** What a story looks like: its key and its head screenshot, byte for byte. */
export const lookOf = (key: string, screenshot: Buffer): string =>
  createHash('sha256').update(key).update('\0').update(screenshot).digest('hex').slice(0, 16);

/**
 * Split the report into comment-sized parts; blocks are never cut in half. A block too long for any
 * comment (a story with an enormous title) is left out with a note: GitHub would refuse the comment.
 */
export function paginate(
  { head, blocks, footer }: { head: string; blocks: string[]; footer: string },
  limit = COMMENT_LIMIT,
): [string, ...string[]] {
  const parts: string[] = [];
  let cur = head;
  for (const block of blocks) {
    const b =
      block.length <= limit
        ? block
        : `> ⚠️ A story's section is too long for a GitHub comment (${block.length} characters) and is left out.\n\n`;
    if (cur.length + b.length > limit) {
      parts.push(cur);
      cur = '';
    }
    cur += b;
  }
  parts.push(cur + footer);
  const nav = (n: number) => (n < parts.length ? `\n<sub>Continued in the next comment (part ${n + 1}/${parts.length}).</sub>\n` : '');
  const [first = '', ...rest] = parts;
  return [
    first + nav(1),
    ...rest.map((p, idx) => {
      const n = idx + 2;
      return `${partMarker(n)}\n${HEADING} · part ${n}/${parts.length}\n\n${p}${nav(n)}`;
    }),
  ];
}

// What the report says goes into Markdown that GitHub renders, and the report can come from a run
// of the pull request's own code: every string from it is escaped, kept on one line (so nothing
// from it starts a line of the comment), and every number is checked.

/** Markdown-safe text: no HTML, no links or images, no code spans or table cells broken, no line breaks, no @mentions. */
const plain = (text: unknown): string =>
  String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[`|]/g, "'")
    // A word joiner: @org/team, a@b.c, a/b#1 and a/b/issues/1 are shown, but no one is notified and GitHub links nothing.
    .replace(/@|(?<=#|GH-|\/(?:issues|pull|discussions)\/)(?=\d)/gi, '$&\u2060')
    // The characters that make a link, only shown: [x](y), https://x, www.x. And \, which would break the escape after it.
    .replace(/[[\]\\]|:(?=\/\/)|(?<=www)\./gi, (c) => `&#${c.charCodeAt(0)};`)
    .replace(/\s+/g, ' ')
    .trim();
/** A code span that shows `text` exactly as written (on one line), backticks included. */
const literal = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  const ticks = '`'.repeat(Math.max(0, ...(line.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  const pad = line.startsWith('`') || line.endsWith('`') ? ' ' : '';
  return `${ticks}${pad}${line}${pad}${ticks}`;
};
/** A URL in an HTML attribute, a Markdown link or a table cell: nothing in it ends any of them early. */
const url = (href: unknown): string =>
  String(href)
    .replace(/[\s"'<>()[\]\\`|]/g, (c) => encodeURIComponent(c).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29'))
    .replace(/&/g, '&amp;');
/** The address of an artifact of this repository, as actions/upload-artifact gives it, or undefined for any other. */
const artifactUrl = (href: unknown, runsUrl: string): string | undefined =>
  typeof href === 'string' && href.startsWith(runsUrl) && /^\d+\/artifacts\/\d+$/.test(href.slice(runsUrl.length)) ? href : undefined;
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
/** A count from the report, or 0. */
const num = (n: unknown): number => (Number.isFinite(Number(n)) ? Number(n) : 0);

/** What the comment says when the pull request comes from a fork (STORYDIFF_FORK). */
export const FORK_NOTE =
  "> [!WARNING]\n> This pull request comes from a fork. Its screenshots were taken by the fork's own code and workflow, so they show what its author chose to show: check the code before you approve, and do not rely on this status alone.\n\n";

export type RenderOptions = {
  /** What the reviews decided about the changed stories. */
  decision: PullDecision;
  /** The head commit, shown shortened in the summary line. */
  headSha?: string;
  /** How many "needs approval" stories start expanded. */
  maxOpen?: number;
  /** Whether the pull request comes from a fork, whose run took the screenshots (FORK_NOTE). */
  isFork?: boolean;
  /** The hidden line that names the newest report (latest-build.ts), for the reports that are open. */
  latestBuild?: LatestBuild;
  /** The address of this repository's workflow runs, up to a run's number: the HTML report is linked only there. */
  runsUrl?: string;
  /** An image file's hosted URL (throws for a missing one outside dry runs). */
  imgUrl(file: string): string;
  limit?: number;
};

export type Rendered = {
  /** The comment bodies: the first is the sticky report, the rest its continuations. */
  bodies: [string, ...string[]];
  /** The commit status, and its description. */
  state: 'success' | 'failure' | 'pending' | 'error';
  description: string;
};

/** At most this many reviewers, and this many of each kind of problem, are in the comment. */
const [MAX_REVIEWERS, MAX_PROBLEMS] = [30, 5];

/** Who reviewed, with what stands of it; then what does not count although it was meant to. */
function reviewLines({ stories, unreadable, unreadableLines }: PullDecision, items: CheckedItem[]): string {
  const names = new Map(items.map((i) => [i.key, `${i.title}\0${i.name}`]));
  // Those whose word counts first: any number of others can write a review, and the lists are cut.
  const reviewers = reviewersOf(stories, (key) => names.get(key) ?? key).toSorted((a, b) => Number(b.isCounting) - Number(a.isCounting));
  const awaited = new Set(stories.flatMap((story) => story.awaited));
  const isAwaited = ({ comment }: PullDecision['unreadable'][number]): number => Number(awaited.has(comment.login));
  const shown = reviewers.slice(0, MAX_REVIEWERS).map((reviewer) => {
    const { login, avatar, profile, approved, rejected } = reviewer;
    const mark = rejected ? '❌' : approved ? '✅' : '➖';
    return `<img src="${url(avatar)}" width="20" height="20" alt=""> <a href="${url(profile)}">${plain(login)}</a> ${mark} ${formatVerdicts(reviewer)}`;
  });
  if (reviewers.length > shown.length) shown.push(`…and ${reviewers.length - shown.length} more, in the report`);
  const problems = [
    ...unreadable
      .toSorted((a, b) => isAwaited(b) - isAwaited(a))
      .slice(0, MAX_PROBLEMS)
      .map(
        ({ comment, reason }) => `> ⚠️ <a href="${url(comment.url)}">A review by ${plain(comment.login)}</a> does not count: ${reason}.\n`,
      ),
    ...unreadableLines
      .slice(0, MAX_PROBLEMS)
      .map(({ line, text }) => `> ⚠️ Line ${line} of CODEOWNERS on the base branch cannot be read: ${literal(text.slice(0, 200))}\n`),
  ];
  return (shown.length ? `**Reviewers**\n\n${shown.join('<br>\n')}\n\n` : '') + (problems.length ? `${problems.join('>\n')}\n` : '');
}

/** Who rejected a story and why, or whom it waits for. */
function waitsFor(story: PullDecision['stories'][number]): string {
  if (story.state === 'rejected') {
    return story.feedback
      .filter((f) => f.isDeciding && f.entry.verdict === 'rejected')
      .slice(0, MAX_PROBLEMS)
      .map(({ comment, entry }) => {
        const why = entry.message ? `: ${plain(entry.message.slice(0, 300))}` : '';
        return `❌ <a href="${url(comment.url)}">${plain(comment.login)}</a>${why}\n\n`;
      })
      .join('');
  }
  const why = whyBlocked(story) ?? (story.rule === 'owners' ? `It waits for ${plain(story.owners.users.join(' or '))}.` : '');
  return why && `${why}\n\n`;
}

export function renderComment(report: CheckedReport, opts: RenderOptions): Rendered {
  const { totals, items } = report;
  const short = opts.headSha ? opts.headSha.slice(0, 7) : '';
  const maxOpen = opts.maxOpen ?? 8;
  const img = (f: string, w = 260): string => `<img src="${url(opts.imgUrl(f))}" width="${w}" alt="">`;
  const titleOf = (i: CheckedItem | CheckedError): string => `${plain(i.title)} › ${plain(i.name)} · <i>${plain(i.theme)}</i>`;
  const tableRow = (i: CheckedItem): string =>
    `| Before | After | Diff |\n| :--: | :--: | :--: |\n| ${img(i.images!.before!)} | ${img(i.images!.after!)} | ${img(i.images!.diff!)} |\n\n`;

  const decided = new Map(opts.decision.stories.map((story) => [story.key, story]));
  const changed = items.filter((i) => i.status === 'changed');
  const added = items.filter((i) => i.status === 'added');
  const removed = items.filter((i) => i.status === 'removed');
  const okChanged = changed.filter((i) => decided.get(i.key)?.state === 'approved');
  const rejected = changed.filter((i) => decided.get(i.key)?.state === 'rejected');
  const needs = changed.filter((i) => !okChanged.includes(i) && !rejected.includes(i));
  // A story that could not be captured may have changed: it blocks, and no approval covers it.
  const errors = report.errors ?? [];
  const reportUrl = opts.runsUrl && artifactUrl(report.htmlReportUrl, opts.runsUrl);
  const hasDiffs = changed.length + added.length + removed.length > 0;

  // The head always stays in the first comment; story blocks fill it and any continuation comments.
  let head =
    `${MARKER}\n${opts.latestBuild ? `${latestBuildLine(opts.latestBuild)}\n` : ''}${HEADING}\n\n` + (opts.isFork ? FORK_NOTE : '');
  const blocks: string[] = [];
  // Attach the section heading to its first block so a heading never ends a comment on its own.
  const section = (heading: string, list: string[]): void => {
    if (list.length) blocks.push(`${heading}\n\n${list[0]}`, ...list.slice(1));
  };

  // Informational, like Storybook's default "todo" mode: it never changes the status.
  const a11yLine = ((): string => {
    const t = report.a11yTotals;
    if (!isRecord(t)) return '';
    const [violations, stories] = [num(t.violations), num(t.stories)];
    if (violations <= 0) return '';
    return `♿ **${violations}** accessibility issue${violations === 1 ? '' : 's'} in **${stories}** ${stories === 1 ? 'story' : 'stories'} (${num(t.new)} new) — see the HTML report\n\n`;
  })();

  if (!hasDiffs && !errors.length) {
    head += `✅ **No visual changes** across ${num(totals.unchanged)} stories${short ? ` · \`${short}\`` : ''}\n${a11yLine && `\n${a11yLine}`}`;
  } else {
    const parts: string[] = [];
    if (errors.length) parts.push(`⚠️ **${errors.length}** not captured`);
    if (changed.length) parts.push(`🔴 **${changed.length}** changed`);
    if (added.length) parts.push(`🟢 **${added.length}** added`);
    if (removed.length) parts.push(`⚪ **${removed.length}** removed`);
    parts.push(`${num(totals.unchanged)} unchanged`);
    head += `${parts.join(' · ')}${short ? ` · \`${short}\`` : ''}\n\n${a11yLine}`;

    if (errors.length) {
      const noun = errors.length > 1 ? 'screenshots' : 'screenshot';
      const onBase = errors.some((e) => e.side !== 'head')
        ? ' If a story always fails on the base, fix it there first, or skip it with `ignore-story-names`.'
        : '';
      head += `> [!CAUTION]\n> ⛔ **${errors.length} ${noun} could not be taken**, so nothing says whether ${errors.length > 1 ? 'those stories' : 'that story'} changed. This cannot be approved: fix the cause below, or re-run the job.${onBase}\n\n`;
    }
    if (rejected.length) {
      head += `> [!CAUTION]\n> ❌ **${rejected.length} visual change${rejected.length > 1 ? 's were' : ' was'} rejected.** The reasons are below.\n\n`;
    }
    if (needs.length) {
      const noun = needs.length > 1 ? 'changes need' : 'change needs';
      // NOTE: only a report with review data has the review in it, and it has the hidden line too.
      const how =
        reportUrl && opts.latestBuild
          ? `<a href="${url(reportUrl)}">Open the report</a>, decide there, and post the comment it gives you here.`
          : 'This commit has no report to review in. Push to the pull request to get one.';
      head += `> [!IMPORTANT]\n> ⛔ **${needs.length} visual ${noun} approval** before this PR can merge. ${how}\n\n`;
    } else if (changed.length && !rejected.length) {
      head += `✅ All ${changed.length} visual change${changed.length > 1 ? 's' : ''} approved.\n\n`;
    }
    head += reviewLines(opts.decision, items);

    const where = { head: 'on this PR', base: 'on the base', both: 'on this PR and its base' };
    section(
      '### ⚠️ Not captured',
      errors.map((e, idx) => {
        const [firstLine = ''] = String(e.error).split('\n');
        const reason = plain(firstLine.slice(0, 300));
        return `- <b>${titleOf(e)}</b>, ${where[e.side]}: ${reason}\n${idx === errors.length - 1 ? '\n' : ''}`;
      }),
    );
    const details = (i: CheckedItem, idx: number): string => {
      const story = decided.get(i.key);
      const wasApproved = story?.feedback.some((f) => f.isCounting && !f.isCurrent && f.entry.verdict === 'approved');
      const suffix =
        (i.sizeChanged ? ' — size changed' : '') + (story?.state === 'pending' && wasApproved ? ' — changed since it was approved' : '');
      return (
        `<details${idx < maxOpen ? ' open' : ''}>\n<summary><b>${titleOf(i)}</b>${suffix}</summary>\n\n` +
        tableRow(i) +
        `${story ? waitsFor(story) : ''}</details>\n\n`
      );
    };
    section('### ❌ Changed — rejected', rejected.map(details));
    section('### 🔴 Changed — needs approval', needs.map(details));
    section(
      '### ✅ Changed — approved',
      okChanged.map((i) => `<details>\n<summary>✅ <b>${titleOf(i)}</b></summary>\n\n` + tableRow(i) + `</details>\n\n`),
    );
    section(
      `### 🟢 Added <sub>(won't block)</sub>`,
      added.map((i) => `<details>\n<summary><b>${titleOf(i)}</b> — new story</summary>\n\n${img(i.images!.after!, 320)}\n\n</details>\n\n`),
    );
    section(
      `### ⚪ Removed <sub>(won't block)</sub>`,
      removed.map(
        (i) => `<details>\n<summary><b>${titleOf(i)}</b> — removed</summary>\n\n${img(i.images!.before!, 320)}\n\n</details>\n\n`,
      ),
    );
  }
  const htmlReport = reportUrl ? ` · <a href="${url(reportUrl)}">Open the HTML report</a>` : '';
  const footer = `\n<sub>🤖 Storydiff · compares against the base branch · updates on every push and review${htmlReport}</sub>`;
  const bodies = paginate({ head, blocks, footer }, opts.limit);

  const open = [
    ...(errors.length ? [`${errors.length} screenshot(s) could not be taken`] : []),
    ...(rejected.length ? [`${rejected.length} visual change(s) rejected`] : []),
    ...(needs.length ? [`${needs.length} visual change(s) need approval`] : []),
  ];
  let description = 'No changes needing approval';
  if (open.length) description = open.join(', ');
  else if (!hasDiffs) description = 'No visual changes';
  else if (changed.length) description = `All ${changed.length} visual change(s) approved`;

  return { bodies, state: errors.length ? 'error' : opts.decision.status, description };
}

/**
 * Add its look to each changed story whose head screenshot is next to the report: the approval
 * job gets report.json alone, so the look must travel in it. Returns how many it added.
 */
function addLooks(report: CheckedReport, dir: string): number {
  let added = 0;
  for (const i of report.items) {
    const file = i.images?.after;
    if (i.status !== 'changed' || hasLook(i) || !file || path.basename(file) !== file) continue;
    const screenshot = path.join(dir, file);
    if (!fs.lstatSync(screenshot, { throwIfNoEntry: false })?.isFile()) continue;
    i.look = lookOf(i.key, fs.readFileSync(screenshot));
    added++;
  }
  return added;
}

const main = Effect.gen(function* () {
  const files = yield* FileSystem;
  const reportPath = process.env.REPORT || '.storydiff/out/report.json';
  const readReport = Effect.flatMap(files.readFileString(reportPath), (json) => attempt(() => parseReport(json)));
  if (process.argv.includes('--record-looks')) {
    // The next step runs evaluate.ts on this same file: it stops there, and can set the status.
    const report = yield* readReport.pipe(
      Effect.catch((error) => Effect.sync(() => console.log(`left ${reportPath} as it is: ${error.message}`))),
    );
    if (!report) return;
    const added = yield* attempt(() => addLooks(report, path.dirname(reportPath)));
    yield* files.writeFileString(reportPath, JSON.stringify(report, null, 2));
    console.log(`recorded the look of ${added} changed stor${added === 1 ? 'y' : 'ies'} in ${reportPath}`);
    return;
  }

  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const pr = process.env.PR_NUMBER;
  const server = process.env.GITHUB_SERVER_URL || 'https://github.com';
  const headSha = process.env.HEAD_SHA || process.env.COMMIT_SHA || '';
  if (!token || !repo || !pr) return yield* new Failure({ message: 'Missing GITHUB_TOKEN / GITHUB_REPOSITORY / PR_NUMBER' });

  // Someone whose word does not count can add to the comment, but the status is not theirs: their run is at the
  // same time as others, and an older answer must not replace a newer one.
  const gh = github({ token, repo, pr, headSha: process.env.STORYDIFF_KEEP_STATUS ? '' : headSha });

  // Update the report's own comments in place, create missing parts, and delete the rest: parts no
  // longer needed, and the other copies of a part, which two overlapping first runs leave.
  const upsert = Effect.fnUntraced(function* (parts: string[], own: GhComment[], login: string) {
    let firstUrl: string | undefined;
    const kept = new Set<number>();
    for (const [i, body] of parts.entries()) {
      const n = i + 1;
      const existing = own.find((c) => reportPart(c.body) === n); // the same one for every run
      if (existing) kept.add(existing.id);
      if (existing?.body === body) {
        // Unchanged: leave it, so that no edit event starts another run.
        console.log(`comment ${existing.id} (part ${n}/${parts.length}) is up to date`);
        if (n === 1) firstUrl = existing.html_url;
        continue;
      }
      const c = yield* existing ? gh.editComment(existing.id, body) : gh.createComment(body);
      console.log(`${existing ? 'updated' : 'created'} comment ${c.id} (part ${n}/${parts.length})`);
      if (c.user?.login && !sameLogin(c.user.login, login)) {
        console.log(`::warning::The comment was written as ${c.user.login}, not ${login}: the next run will not find it.`);
      }
      if (n === 1) firstUrl = c.html_url;
    }
    for (const c of own) {
      if (kept.has(c.id)) continue;
      yield* gh.deleteComment(c.id); // another run may have deleted it already
      const n = reportPart(c.body);
      console.log(`deleted ${n > parts.length ? 'stale' : 'duplicate'} comment ${c.id} (part ${n})`);
    }
    return firstUrl;
  });

  // DRY_RUN avoids the network: nothing is reviewed then.
  const isDryRun = Boolean(process.env.DRY_RUN);

  /** The report's own comments, and what the others decide. */
  const review = Effect.fnUntraced(function* (report: CheckedReport) {
    const comments = yield* gh.fetchComments;
    const me = yield* gh.whoAmI;
    const own = reportComments(comments, me);
    const { baseRef, isPrivate } = yield* gh.pullRequest;
    const others = comments.filter((c) => !own.includes(c));
    return { me, own, isPrivate, decision: yield* reviewPullRequest(gh, report.items, others, baseRef) };
  });

  const runsUrl = `${server}/${repo}/actions/runs/`;
  /** The newest HTML report of this commit. After a review it is one that only the comment knows. */
  const newestBuild = (report: CheckedReport, own: GhComment[]): LatestBuild | undefined =>
    [buildOf(report, runsUrl), ...own.map(({ body }) => readLatestBuild(body, { server, repository: repo }))]
      .filter((build) => build != null)
      .filter(({ commit }) => commit === headSha)
      .toSorted((a, b) => b.at - a.at)[0];

  /** Read the report and the reviews, write the comment and set the status. */
  const evaluate = Effect.gen(function* () {
    const report = yield* readReport;
    if (process.env.HTML_REPORT_URL) report.htmlReportUrl = process.env.HTML_REPORT_URL;
    yield* attempt(() => addLooks(report, path.dirname(reportPath))); // a report from before --record-looks, with its screenshots
    const unknown = report.items.filter((i) => i.status === 'changed' && !hasLook(i)).length;
    if (unknown) {
      console.log(
        `::warning::${unknown} changed ${unknown === 1 ? 'story has' : 'stories have'} no look in the report (made by an older version?) and cannot be approved: run the workflow again for this commit.`,
      );
    }
    const { me, own, decision } = isDryRun ? { me: '', own: [], decision: unreviewed(report.items) } : yield* review(report);
    const latestBuild = newestBuild(report, own);
    if (latestBuild) report.htmlReportUrl = latestBuild.url;
    const { bodies, state, description } = yield* attempt(() =>
      renderComment(report, {
        decision,
        headSha,
        maxOpen: parseInt(process.env.MAX_OPEN || '8', 10),
        isFork: Boolean(process.env.STORYDIFF_FORK),
        latestBuild,
        runsUrl,
        imgUrl: (f) => {
          const url = isRecord(report.imageUrls) ? report.imageUrls[f] : undefined;
          if (typeof url === 'string' && url) return url;
          if (!isDryRun) throw new Error(`Missing attachment URL: ${f}`);
          return f;
        },
      }),
    );

    if (isDryRun) {
      console.log(bodies.join('\n\n===== next comment =====\n\n'));
      console.log(`\n---\nstatus=${state} · ${description}`);
      return;
    }

    const htmlUrl = yield* upsert(bodies, own, me);
    yield* gh.setStatus(state, description, htmlUrl || `${server}/${repo}/pull/${pr}`);
  });

  /** The comment must be there before the HTML report is, which links to it. */
  const start = Effect.gen(function* () {
    if (isDryRun) return;
    const report = yield* readReport;
    const { own, decision: decided, isPrivate } = yield* review(report);
    const decision = forReport(decided);
    const said = createHash('sha256').update(JSON.stringify(decision)).digest('hex').slice(0, 16);
    if (report.htmlReportUrl && newestBuild(report, own)?.review === said) {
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
    yield* files.writeFileString(path.join(path.dirname(reportPath), 'review-data.json'), JSON.stringify(data));
    yield* files.writeFileString(reportPath, JSON.stringify({ ...report, build: { ...build, commit: headSha, review: said } }, null, 2));
  });

  // The run goes on after a failure of this step, and the last step sets the status.
  if (process.argv.includes('--start')) return yield* start;
  yield* evaluate.pipe(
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
