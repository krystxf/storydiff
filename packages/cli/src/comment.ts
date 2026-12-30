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
  '> [!WARNING]\n> **This pull request comes from a fork**, and its own code took the screenshots. Read the code before you approve, and do not rely on this status alone.\n\n';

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

const nameOf = (i: CheckedItem | CheckedError): string => cut(`${i.title} › ${i.name}`, 200);
/** What the captures of one story have in common, in all themes. Two stories can have the same name. */
const storyOf = (i: CheckedItem): string => `${i.title}\0${i.name}\0${String(i.id)}`;

/** A changed story in all its themes: rejected in one it is rejected, and approved it is only in all. */
type Story = { name: string; state: 'rejected' | 'waiting' | 'approved'; notes: Set<string>; owners?: string };
const RANK = { approved: 0, waiting: 1, rejected: 2 };

/** Who rejected a story and why, or what keeps it waiting. */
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
  return [...(wasApproved ? ['changed since it was approved'] : []), ...(blocked ? [plain(blocked)] : [])];
}

/** Whose approval a story needs, when CODEOWNERS says anything about it. */
function approversOf({ rule, owners }: PullDecision['stories'][number]): string | undefined {
  if (rule === 'owners') return plain(cut(owners.users.join(' or '), 200));
  if (rule !== 'unresolved-owners') return undefined;
  const names = [...owners.teams.map((team) => `@${team}`), ...owners.emails].join(' or ');
  return `anyone with write access (storydiff cannot tell who ${plain(cut(names, 200))} is)`;
}

function changedStories(items: CheckedItem[], decision: PullDecision): Story[] {
  const decided = new Map(decision.stories.map((story) => [story.key, story]));
  const stories = new Map<string, Story>();
  for (const i of items) {
    if (i.status !== 'changed') continue;
    const said = decided.get(i.key);
    const state = said?.state === 'rejected' || said?.state === 'approved' ? said.state : 'waiting';
    let story = stories.get(storyOf(i)) ?? { name: nameOf(i), state: 'approved', notes: new Set() };
    if (RANK[state] > RANK[story.state]) story = { name: story.name, state, notes: new Set() };
    stories.set(storyOf(i), story);
    if (!said || state !== story.state) continue;
    for (const note of notesOf(said)) story.notes.add(note);
    if (said.state === 'pending') story.owners = approversOf(said);
  }
  // Themes are not named here, so a story that somebody has approved must say why it still waits.
  for (const i of items) {
    const story = stories.get(storyOf(i));
    if (story?.state === 'waiting' && decided.get(i.key)?.state === 'approved') story.notes.add('approved in some themes only');
  }
  return [...stories.values()];
}

/** One of GitHub's colored boxes: a sentence, and the first of the stories it is about. */
function box(color: 'CAUTION' | 'WARNING' | 'TIP', text: string, lines: string[], maxListed: number): string {
  const more = lines.length - maxListed;
  const list = [...lines.slice(0, maxListed), ...(maxListed && more > 0 ? [`…and ${more} more`] : [])];
  return `${[`[!${color}]`, text, ...list.map((line) => `- ${line}`)].map((line) => `> ${line}`).join('\n')}\n\n`;
}

const storyLine = ({ name, notes }: Story): string => [`<b>${plain(name)}</b>`, ...notes].join(' — ');

/** Who reviewed; then what does not count although it was meant to. */
function reviewLines({ stories, unreadable, unreadableLines }: PullDecision, items: CheckedItem[]): string {
  const names = new Map(items.map((i) => [i.key, storyOf(i)]));
  // The list is cut, and any number of people can write a review: first who rejected, then whose word counts.
  const reviewers = reviewersOf(stories, (key) => names.get(key) ?? key).toSorted(
    (a, b) => Number(b.rejected > 0) - Number(a.rejected > 0) || Number(b.isCounting) - Number(a.isCounting),
  );
  const awaited = new Set(stories.flatMap((story) => story.awaited));
  const isAwaited = ({ comment }: PullDecision['unreadable'][number]): number => Number(awaited.has(comment.login));
  const shown = reviewers.slice(0, MAX_REVIEWERS).map((reviewer) => {
    const { login, avatar, profile, approved, rejected } = reviewer;
    const mark = rejected ? '❌' : approved ? '✅' : '➖';
    return `<img src="${url(avatar)}" width="20" height="20" alt=""> <a href="${url(profile)}">${plain(login)}</a> ${mark} ${formatVerdicts(reviewer)}`;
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

/** What a pull request that upgrades packages must know: "no visual changes" says nothing about them. */
function packagesBox(files: unknown): string {
  if (!Array.isArray(files) || !files.length) return '';
  const names = files.slice(0, MAX_PROBLEMS).map((file) => literal(cut(String(file), 200)));
  return box(
    'WARNING',
    `**Changes from upgraded packages do not show**, unless \`--build-command\` installs them. ${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} not the same at the base, but the base was built with the packages of this pull request. Set \`--base-install "<command that installs them>"\` in the \`args\` of the action, in each web or React Native job without it.`,
    [],
    0,
  );
}

/** The new accessibility issues. Informational, like Storybook's default "todo" mode: they never change the status. */
function a11yCount(t: unknown): string[] {
  const added = isRecord(t) ? num(t.new) : 0;
  if (added <= 0) return [];
  return [
    `<img src="${ASSETS}/a11y.svg" width="16" height="16" alt=""> ${count(added, 'new accessibility issue', 'new accessibility issues')}`,
  ];
}

const WHERE = { head: 'on this PR', base: 'on the base', both: 'on this PR and its base' };

export function renderComment(report: CheckedReport, opts: RenderOptions): Rendered {
  const { items, totals } = report;
  const errors = report.errors ?? [];
  const changed = changedStories(items, opts.decision);
  const inState = (state: Story['state']): Story[] => changed.filter((story) => story.state === state);
  const [rejected, waiting, approved] = [inState('rejected'), inState('waiting'), inState('approved')];
  const storiesOf = (status: CheckedItem['status']): number => new Set(items.filter((i) => i.status === status).map(storyOf)).size;
  const [added, removed] = [storiesOf('added'), storiesOf('removed')];

  const reportUrl = opts.runsUrl && artifactUrl(report.htmlReportUrl, opts.runsUrl);
  const notCaptured = `${count(errors.length, 'screenshot', 'screenshots')} could not be taken`;
  const allApproved = `${changed.length > 1 ? 'All ' : ''}${countStories(changed.length)} approved`;
  const isQuiet = !changed.length && !errors.length;
  const quiet = added + removed ? 'Nothing needs approval' : 'No visual changes';
  const need = (n: number): string => `${countStories(n)} ${n === 1 ? 'needs' : 'need'} approval`;
  // Said once when it is the same for all of them.
  const [owners, ...otherOwners] = new Set(waiting.map((story) => story.owners));
  const waitingLines = waiting.map((story) =>
    storyLine(otherOwners.length && story.owners ? { ...story, notes: new Set([...story.notes, `waits for ${story.owners}`]) } : story),
  );

  // NOTE: only a report with review data has the review in it, and it has the hidden line too.
  const how =
    reportUrl && opts.latestBuild
      ? ` Approve or reject in <a href="${url(reportUrl)}">the report</a>, then post the comment it gives you here.`
      : ' This commit has no report to review in: push again to get one.';
  // When nobody can approve any of them, each says why, and a review would change nothing.
  const canReview = opts.decision.stories.some(({ state, awaited }) => state === 'pending' || (state === 'blocked' && awaited.length > 0));
  const onBase = errors.some((e) => e.side !== 'head')
    ? ' One that always fails on the base can be skipped with `--ignore-story-names`.'
    : '';
  const boxes = (maxListed: number): string =>
    [
      errors.length &&
        box(
          'CAUTION',
          `**${notCaptured}**, so this cannot be approved. Fix the cause, or re-run the job that takes the screenshots.${onBase}`,
          errors.map((e) => {
            const reason = literal(cut(String(e.error).split('\n')[0] ?? '', 200));
            return `<b>${plain(nameOf(e))} · ${plain(cut(e.theme, 50))}</b>, ${WHERE[e.side]}: ${reason}`;
          }),
          maxListed,
        ),
      rejected.length && box('CAUTION', `**${countStories(rejected.length)} rejected**`, rejected.map(storyLine), maxListed),
      waiting.length &&
        box(
          'WARNING',
          `**${need(waiting.length)}${owners && !otherOwners.length ? ` by ${owners}` : ''}: ${waiting.length === 1 ? 'it looks' : 'they look'} different.**${canReview ? how : ''}`,
          waitingLines,
          maxListed,
        ),
      approved.length &&
        box('TIP', `**${approved.length === changed.length ? allApproved : `${countStories(approved.length)} approved`}**`, [], 0),
    ]
      .filter(Boolean)
      .join('');

  const facts = [
    ...(isQuiet
      ? [added + removed ? `**${quiet}**` : `✅ **${quiet}** in ${count(num(totals.unchanged), 'screenshot', 'screenshots')}`]
      : []),
    ...(reportUrl ? [`<a href="${url(reportUrl)}"><b>Open the report</b></a>`] : []),
    ...(added ? [count(added, 'new story', 'new stories')] : []),
    ...(removed ? [`${removed} removed`] : []),
    ...a11yCount(report.a11yTotals),
    ...(opts.headSha ? [`\`${opts.headSha.slice(0, 7)}\``] : []),
  ];
  const write = (maxListed: number): string =>
    `${MARKER}\n${opts.latestBuild ? `${latestBuildLine(opts.latestBuild)}\n` : ''}${HEADING}\n\n` +
    (opts.isFork ? FORK_NOTE : '') +
    packagesBox(report.changedLockfiles) +
    boxes(maxListed) +
    `${facts.join(' · ')}\n\n` +
    (changed.length ? reviewLines(opts.decision, items) : '');
  const body = write(MAX_LISTED);

  const open = [
    ...(errors.length ? [notCaptured] : []),
    ...(rejected.length ? [`${countStories(rejected.length)} rejected`] : []),
    ...(waiting.length ? [need(waiting.length)] : []),
  ];
  return {
    body: body.length > COMMENT_LIMIT ? write(0) : body, // stories with enormous names
    state: errors.length ? 'error' : opts.decision.status,
    description: open.join(', ') || (changed.length ? allApproved : quiet),
  };
}
