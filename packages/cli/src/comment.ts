// Renders the comment of the report for evaluate.ts. No I/O, so it is unit-tested. Part of the approval path:
// from npm only effect.

import { artifactUrl, latestBuildLine, type LatestBuild } from './latest-build.ts';
import { literal, num, plain, url } from './markdown.ts';
import type { PullDecision } from './pull-review.ts';
import { isRecord, type CheckedError, type CheckedItem, type CheckedReport } from './report-check.ts';
import { HEADING, MARKER, paginate } from './report-comments.ts';
import { formatVerdicts, reviewersOf, whyBlocked } from './review-data.ts';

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

/** The stories of a report, by what the comment says of them. */
type Stories = {
  /** A story that could not be captured may have changed: it blocks, and no approval covers it. */
  errors: CheckedError[];
  changed: CheckedItem[];
  /** The changed stories by what the reviews say of them: approved, rejected, and waiting. */
  okChanged: CheckedItem[];
  rejected: CheckedItem[];
  needs: CheckedItem[];
  added: CheckedItem[];
  removed: CheckedItem[];
  /** What the reviews decided about each changed story, by its key. */
  decided: Map<string, PullDecision['stories'][number]>;
};

const hasDiffs = ({ changed, added, removed }: Stories): boolean => changed.length + added.length + removed.length > 0;

const titleOf = (i: CheckedItem | CheckedError): string => `${plain(i.title)} › ${plain(i.name)} · <i>${plain(i.theme)}</i>`;

/** The accessibility line. Informational, like Storybook's default "todo" mode: it never changes the status. */
function a11yLine(t: unknown): string {
  if (!isRecord(t)) return '';
  const [violations, stories] = [num(t.violations), num(t.stories)];
  if (violations <= 0) return '';
  return `♿ **${violations}** accessibility issue${violations === 1 ? '' : 's'} in **${stories}** ${stories === 1 ? 'story' : 'stories'} (${num(t.new)} new) — see the HTML report\n\n`;
}

/** What blocks the pull request and what to do about it, or that every change is approved. */
function verdict({ errors, changed, rejected, needs }: Stories, opts: RenderOptions, reportUrl: string | undefined): string {
  let text = '';
  if (errors.length) {
    const noun = errors.length > 1 ? 'screenshots' : 'screenshot';
    const onBase = errors.some((e) => e.side !== 'head')
      ? ' If a story always fails on the base, fix it there first, or skip it with `ignore-story-names`.'
      : '';
    text += `> [!CAUTION]\n> ⛔ **${errors.length} ${noun} could not be taken**, so nothing says whether ${errors.length > 1 ? 'those stories' : 'that story'} changed. This cannot be approved: fix the cause below, or re-run the job.${onBase}\n\n`;
  }
  if (rejected.length) {
    text += `> [!CAUTION]\n> ❌ **${rejected.length} visual change${rejected.length > 1 ? 's were' : ' was'} rejected.** The reasons are below.\n\n`;
  }
  if (needs.length) {
    const noun = needs.length > 1 ? 'changes need' : 'change needs';
    // NOTE: only a report with review data has the review in it, and it has the hidden line too.
    const how =
      reportUrl && opts.latestBuild
        ? `<a href="${url(reportUrl)}">Open the report</a>, decide there, and post the comment it gives you here.`
        : 'This commit has no report to review in. Push to the pull request to get one.';
    text += `> [!IMPORTANT]\n> ⛔ **${needs.length} visual ${noun} approval** before this PR can merge. ${how}\n\n`;
  } else if (changed.length && !rejected.length) {
    text += `✅ All ${changed.length} visual change${changed.length > 1 ? 's' : ''} approved.\n\n`;
  }
  return text;
}

/** What the first comment says before the stories. */
function summary(report: CheckedReport, stories: Stories, opts: RenderOptions, reportUrl: string | undefined): string {
  const { totals, items } = report;
  const { errors, changed, added, removed } = stories;
  const short = opts.headSha ? opts.headSha.slice(0, 7) : '';
  const a11y = a11yLine(report.a11yTotals);

  if (!hasDiffs(stories) && !errors.length)
    return `✅ **No visual changes** across ${num(totals.unchanged)} stories${short ? ` · \`${short}\`` : ''}\n${a11y && `\n${a11y}`}`;

  const parts: string[] = [];
  if (errors.length) parts.push(`⚠️ **${errors.length}** not captured`);
  if (changed.length) parts.push(`🔴 **${changed.length}** changed`);
  if (added.length) parts.push(`🟢 **${added.length}** added`);
  if (removed.length) parts.push(`⚪ **${removed.length}** removed`);
  parts.push(`${num(totals.unchanged)} unchanged`);
  return (
    `${parts.join(' · ')}${short ? ` · \`${short}\`` : ''}\n\n${a11y}` +
    verdict(stories, opts, reportUrl) +
    reviewLines(opts.decision, items)
  );
}

/** Attach the section heading to its first block so a heading never ends a comment on its own. */
const section = (heading: string, list: string[]): string[] => (list.length ? [`${heading}\n\n${list[0]}`, ...list.slice(1)] : []);

/** A block for each story that failed, changed, was added or was removed, under their headings. */
function storyBlocks(stories: Stories, opts: RenderOptions): string[] {
  const { errors, okChanged, rejected, needs, added, removed, decided } = stories;
  const maxOpen = opts.maxOpen ?? 8;
  /** parseReport() has made sure that a story has the images of its status. */
  const img = (f: string | undefined, w = 260): string => {
    if (f === undefined) throw new Error('report.json: an image that the comment shows is missing');
    return `<img src="${url(opts.imgUrl(f))}" width="${w}" alt="">`;
  };
  const tableRow = (i: CheckedItem): string =>
    `| Before | After | Diff |\n| :--: | :--: | :--: |\n| ${img(i.images?.before)} | ${img(i.images?.after)} | ${img(i.images?.diff)} |\n\n`;
  const where = { head: 'on this PR', base: 'on the base', both: 'on this PR and its base' };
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
  return [
    ...section(
      '### ⚠️ Not captured',
      errors.map((e, idx) => {
        const [firstLine = ''] = String(e.error).split('\n');
        const reason = plain(firstLine.slice(0, 300));
        return `- <b>${titleOf(e)}</b>, ${where[e.side]}: ${reason}\n${idx === errors.length - 1 ? '\n' : ''}`;
      }),
    ),
    ...section('### ❌ Changed — rejected', rejected.map(details)),
    ...section('### 🔴 Changed — needs approval', needs.map(details)),
    ...section(
      '### ✅ Changed — approved',
      okChanged.map((i) => `<details>\n<summary>✅ <b>${titleOf(i)}</b></summary>\n\n` + tableRow(i) + `</details>\n\n`),
    ),
    ...section(
      `### 🟢 Added <sub>(won't block)</sub>`,
      added.map((i) => `<details>\n<summary><b>${titleOf(i)}</b> — new story</summary>\n\n${img(i.images?.after, 320)}\n\n</details>\n\n`),
    ),
    ...section(
      `### ⚪ Removed <sub>(won't block)</sub>`,
      removed.map((i) => `<details>\n<summary><b>${titleOf(i)}</b> — removed</summary>\n\n${img(i.images?.before, 320)}\n\n</details>\n\n`),
    ),
  ];
}

/** The commit status description. */
function descriptionOf(stories: Stories): string {
  const { errors, changed, rejected, needs } = stories;
  const open = [
    ...(errors.length ? [`${errors.length} screenshot(s) could not be taken`] : []),
    ...(rejected.length ? [`${rejected.length} visual change(s) rejected`] : []),
    ...(needs.length ? [`${needs.length} visual change(s) need approval`] : []),
  ];
  if (open.length) return open.join(', ');
  if (!hasDiffs(stories)) return 'No visual changes';
  if (changed.length) return `All ${changed.length} visual change(s) approved`;
  return 'No changes needing approval';
}

export function renderComment(report: CheckedReport, opts: RenderOptions): Rendered {
  const { items } = report;
  const errors = report.errors ?? [];
  const decided = new Map(opts.decision.stories.map((story) => [story.key, story]));
  const changed = items.filter((i) => i.status === 'changed');
  const okChanged = changed.filter((i) => decided.get(i.key)?.state === 'approved');
  const rejected = changed.filter((i) => decided.get(i.key)?.state === 'rejected');
  const stories: Stories = {
    errors,
    changed,
    okChanged,
    rejected,
    needs: changed.filter((i) => !okChanged.includes(i) && !rejected.includes(i)),
    added: items.filter((i) => i.status === 'added'),
    removed: items.filter((i) => i.status === 'removed'),
    decided,
  };
  const reportUrl = opts.runsUrl && artifactUrl(report.htmlReportUrl, opts.runsUrl);

  // The head always stays in the first comment; story blocks fill it and any continuation comments.
  const head =
    `${MARKER}\n${opts.latestBuild ? `${latestBuildLine(opts.latestBuild)}\n` : ''}${HEADING}\n\n` +
    (opts.isFork ? FORK_NOTE : '') +
    summary(report, stories, opts, reportUrl);
  const htmlReport = reportUrl ? ` · <a href="${url(reportUrl)}">Open the HTML report</a>` : '';
  const footer = `\n<sub>🤖 Storydiff · compares against the base branch · updates on every push and review${htmlReport}</sub>`;
  const bodies = paginate({ head, blocks: storyBlocks(stories, opts), footer }, opts.limit);
  return { bodies, state: errors.length ? 'error' : opts.decision.status, description: descriptionOf(stories) };
}
