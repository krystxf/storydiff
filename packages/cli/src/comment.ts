// Renders the comment of the report for evaluate.ts: what a reader needs at a glance. The rest is in the HTML
// report. No I/O, so it is unit-tested. Part of the approval path: from npm only effect.

import { artifactUrl, latestBuildLine, type LatestBuild } from './latest-build.ts';
import { literal, num, plain, url } from './markdown.ts';
import type { PullDecision } from './pull-review.ts';
import { isRecord, type CheckedError, type CheckedItem, type CheckedReport } from './report-check.ts';
import { ASSETS, HEADING, MARKER } from './report-comments.ts';
import { formatVerdicts, reviewersOf, whyBlocked } from './review-data.ts';

/** What the comment says when the pull request comes from a fork (STORYDIFF_FORK). */
export const FORK_NOTE =
  '> [!WARNING]\n> **This pull request comes from a fork**, and its own code took the screenshots. Read the code before you approve.\n\n';

export type RenderOptions = {
  /** What the reviews decided about the changed stories. */
  decision: PullDecision;
  /** The head commit, shown shortened. */
  headSha?: string;
  /** Whether the pull request comes from a fork, whose run took the screenshots (FORK_NOTE). */
  isFork?: boolean;
  /** The hidden line that names the newest report (latest-build.ts), for the reports that are open. */
  latestBuild?: LatestBuild;
  /** The address of this repository's workflow runs, up to a run's number: the HTML report is linked only there. */
  runsUrl?: string;
};

export type Rendered = {
  body: string;
  /** The commit status, and its description. */
  state: 'success' | 'failure' | 'pending' | 'error';
  description: string;
};

/** At most this many stories in a box, reviewers, and of each kind of problem: the report has them all. */
const [MAX_LISTED, MAX_REVIEWERS, MAX_PROBLEMS] = [10, 10, 5];
/** GitHub takes 65536 characters. */
const COMMENT_LIMIT = 65_000;

const cut = (text: string, length: number): string => (text.length > length ? `${text.slice(0, length)}…` : text);

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const countStories = (n: number): string => count(n, 'story', 'stories');

const nameOf = (i: CheckedItem | CheckedError): string => `<b>${plain(cut(`${i.title} › ${i.name}`, 200))}</b>`;

/** A changed story in all its themes: rejected in one it is rejected, and approved it is only in all. */
type Story = { name: string; state: 'rejected' | 'waiting' | 'approved'; notes: Set<string> };

/** Who rejected a story and why, or what it waits for. */
function notesOf({ feedback, ...story }: PullDecision['stories'][number]): string[] {
  if (story.state === 'rejected') {
    return feedback
      .filter(({ isDeciding, entry }) => isDeciding && entry.verdict === 'rejected')
      .slice(0, MAX_PROBLEMS)
      .map(({ comment, entry }) => {
        const why = entry.message ? `: ${plain(cut(entry.message, 100))}` : '';
        return `<a href="${url(comment.url)}">${plain(comment.login)}</a>${why}`;
      });
  }
  if (story.state === 'approved') return [];
  const wasApproved = feedback.some((f) => f.isCounting && !f.isCurrent && f.entry.verdict === 'approved');
  const blocked = whyBlocked(story);
  return [
    ...(wasApproved ? ['changed since it was approved'] : []),
    ...(blocked ? [plain(blocked)] : []),
    ...(!blocked && story.rule === 'owners' ? [`waits for ${plain(cut(story.owners.users.join(' or '), 200))}`] : []),
  ];
}

function changedStories(items: CheckedItem[], decision: PullDecision): Story[] {
  const decided = new Map(decision.stories.map((story) => [story.key, story]));
  const stories = new Map<string, Story>();
  for (const i of items) {
    if (i.status !== 'changed') continue;
    const id = `${i.title}\0${i.name}`;
    const story = stories.get(id) ?? { name: nameOf(i), state: 'approved', notes: new Set() };
    stories.set(id, story);
    const said = decided.get(i.key);
    if (said?.state === 'rejected') story.state = 'rejected';
    else if (said?.state !== 'approved' && story.state !== 'rejected') story.state = 'waiting';
    for (const note of said ? notesOf(said) : []) story.notes.add(note);
  }
  return [...stories.values()];
}

/** One of GitHub's colored boxes: a sentence, and the first of the stories it is about. */
function box(color: 'CAUTION' | 'WARNING' | 'TIP', text: string, lines: string[], maxListed: number): string {
  const more = lines.length - maxListed;
  const list = [...lines.slice(0, maxListed), ...(more > 0 ? [`…and ${more} more`] : [])];
  return `${[`[!${color}]`, text, ...list.map((line) => `- ${line}`)].map((line) => `> ${line}`).join('\n')}\n\n`;
}

const storyLine = ({ name, notes }: Story): string => [name, ...notes].join(' — ');

/** Who reviewed; then what does not count although it was meant to. */
function reviewLines({ stories, unreadable, unreadableLines }: PullDecision, items: CheckedItem[]): string {
  const names = new Map(items.map((i) => [i.key, `${i.title}\0${i.name}`]));
  // Those whose word counts first: any number of others can write a review, and the lists are cut.
  const reviewers = reviewersOf(stories, (key) => names.get(key) ?? key).toSorted((a, b) => Number(b.isCounting) - Number(a.isCounting));
  const awaited = new Set(stories.flatMap((story) => story.awaited));
  const isAwaited = ({ comment }: PullDecision['unreadable'][number]): number => Number(awaited.has(comment.login));
  const shown = reviewers.slice(0, MAX_REVIEWERS).map((reviewer) => {
    const { login, avatar, profile, approved, rejected } = reviewer;
    const mark = rejected ? '❌' : approved ? '✅' : `➖ ${formatVerdicts(reviewer)}`;
    return `<img src="${url(avatar)}" width="20" height="20" alt=""> <a href="${url(profile)}">${plain(login)}</a> ${mark}`;
  });
  if (reviewers.length > shown.length) shown.push(`${reviewers.length - shown.length} more`);
  const problems = [
    ...unreadable
      .toSorted((a, b) => isAwaited(b) - isAwaited(a))
      .slice(0, MAX_PROBLEMS)
      .map(({ comment, reason }) => `⚠️ <a href="${url(comment.url)}">A review by ${plain(comment.login)}</a> does not count: ${reason}.`),
    ...unreadableLines
      .slice(0, MAX_PROBLEMS)
      .map(({ line, text }) => `⚠️ Line ${line} of CODEOWNERS on the base branch cannot be read: ${literal(text.slice(0, 200))}`),
  ];
  return [shown.join(' · '), ...problems]
    .filter(Boolean)
    .map((line) => `${line}\n\n`)
    .join('');
}

/** The accessibility issues. Informational, like Storybook's default "todo" mode: they never change the status. */
function a11yCount(t: unknown): string[] {
  const violations = isRecord(t) ? num(t.violations) : 0;
  if (!isRecord(t) || violations <= 0) return [];
  return [
    `<img src="${ASSETS}/a11y.svg" width="16" height="16" alt="Accessibility:"> ${count(violations, 'issue', 'issues')}, ${num(t.new)} new`,
  ];
}

const WHERE = { head: 'on this PR', base: 'on the base', both: 'on this PR and its base' };

export function renderComment(report: CheckedReport, opts: RenderOptions): Rendered {
  const { items, totals } = report;
  const errors = report.errors ?? [];
  const changed = changedStories(items, opts.decision);
  const inState = (state: Story['state']): Story[] => changed.filter((story) => story.state === state);
  const [rejected, waiting, approved] = [inState('rejected'), inState('waiting'), inState('approved')];
  const storiesOf = (status: CheckedItem['status']): number =>
    new Set(items.filter((i) => i.status === status).map((i) => `${i.title}\0${i.name}`)).size;
  const [added, removed] = [storiesOf('added'), storiesOf('removed')];

  const reportUrl = opts.runsUrl && artifactUrl(report.htmlReportUrl, opts.runsUrl);
  const notCaptured = `${count(errors.length, 'screenshot', 'screenshots')} could not be taken`;
  const allApproved = `${changed.length > 1 ? 'All ' : ''}${countStories(changed.length)} approved`;
  const isQuiet = !changed.length && !errors.length;
  const quiet = added + removed ? 'Nothing to review' : 'No visual changes';

  // NOTE: only a report with review data has the review in it, and it has the hidden line too.
  const how =
    reportUrl && opts.latestBuild
      ? `Decide in <a href="${url(reportUrl)}">the report</a>, then post the comment it gives you here.`
      : 'This commit has no report to review in: push again to get one.';
  const onBase = errors.some((e) => e.side !== 'head')
    ? ' One that always fails on the base can be skipped with `ignore-story-names`.'
    : '';
  const boxes = (maxListed: number): string =>
    [
      errors.length &&
        box(
          'CAUTION',
          `**${notCaptured}**, so this cannot be approved. Fix the cause, or run the job again.${onBase}`,
          errors.map((e) => `${nameOf(e)} · ${plain(e.theme)}, ${WHERE[e.side]}: ${plain(cut(String(e.error).split('\n')[0] ?? '', 200))}`),
          maxListed,
        ),
      rejected.length && box('CAUTION', `**${countStories(rejected.length)} rejected**`, rejected.map(storyLine), maxListed),
      waiting.length && box('WARNING', `**${countStories(waiting.length)} to review.** ${how}`, waiting.map(storyLine), maxListed),
      approved.length &&
        box('TIP', `**${approved.length === changed.length ? allApproved : `${countStories(approved.length)} approved`}**`, [], 0),
    ]
      .filter(Boolean)
      .join('');

  const facts = [
    ...(isQuiet ? [`✅ **${quiet}**${added + removed ? '' : ` in ${count(num(totals.unchanged), 'screenshot', 'screenshots')}`}`] : []),
    ...(reportUrl ? [`<a href="${url(reportUrl)}"><b>Open the report</b></a>`] : []),
    ...(added ? [`${added} new`] : []),
    ...(removed ? [`${removed} removed`] : []),
    ...a11yCount(report.a11yTotals),
    ...(opts.headSha ? [`\`${opts.headSha.slice(0, 7)}\``] : []),
  ];
  const write = (maxListed: number): string =>
    `${MARKER}\n${opts.latestBuild ? `${latestBuildLine(opts.latestBuild)}\n` : ''}${HEADING}\n\n` +
    (opts.isFork ? FORK_NOTE : '') +
    boxes(maxListed) +
    `${facts.join(' · ')}\n\n` +
    reviewLines(opts.decision, items);
  const body = write(MAX_LISTED);

  const open = [
    ...(errors.length ? [notCaptured] : []),
    ...(rejected.length ? [`${countStories(rejected.length)} rejected`] : []),
    ...(waiting.length ? [`${countStories(waiting.length)} to review`] : []),
  ];
  return {
    body: body.length > COMMENT_LIMIT ? write(0) : body, // stories with enormous names
    state: errors.length ? 'error' : opts.decision.status,
    description: open.join(', ') || (changed.length ? allApproved : quiet),
  };
}
