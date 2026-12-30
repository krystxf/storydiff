// What a report knows about the review of its pull request: the JSON in its
// <script type="application/json" id="review-data">, written by the action when it builds the report
// and again after every review (review-slot.ts), and shown by the viewer, which decides nothing itself.
//
// The viewer reads it with a schema (packages/cli/viewer/src/lib/reviewData.ts) that does not compile
// when it differs from these types.

import { BLOCKED_BY, type Decision, type ReviewComment } from './review-decision.ts';

/** A comment without its text and its editor: the decision has its entries, and says when an edit made it count for nothing. */
type ReportComment = Pick<ReviewComment, 'login' | 'editedAt'> & {
  /** The comment on GitHub. */
  url: string;
  /** Its author's picture and profile page. */
  avatar: string;
  profile: string;
};

type Decided = Decision<ReviewComment>;
type Story = Decided['stories'][number];
type Feedback = Story['feedback'][number];
type Unreadable = Decided['unreadable'][number];
/** What was decided about one capture: a story in one theme. Readonly, as the viewer's schema reads it. */
export type DecidedCapture = Omit<Story, 'feedback' | 'owners' | 'awaited'> & {
  owners: { [K in keyof Story['owners']]: readonly string[] };
  awaited: readonly string[];
  feedback: readonly (Omit<Feedback, 'comment'> & { comment: ReportComment })[];
};

/**
 * A Decision whose comments are ReportComments. Only forReport() makes one: what decide() returns is
 * none, since `hasAllComments` is missing, so the comments' text cannot get into a report by mistake.
 */
type ReportDecision = Omit<Decided, 'stories' | 'unreadable'> & {
  /**
   * False when the comments were too much for a report (review-slot.ts): `unreadable` is empty then, and
   * each `feedback` has only what counts, or nothing when that was too much as well.
   */
  hasAllComments: boolean;
  stories: DecidedCapture[];
  unreadable: (Omit<Unreadable, 'comment'> & { comment: ReportComment })[];
};

export type ReviewData = {
  /** The run and attempt that built the report, and when, in milliseconds: the newer of two was built later. */
  build: { run: number; attempt: number; at: number };
  /** GitHub's API and its website, without a slash at the end: `https://api.github.com`, `https://github.com`. */
  api: string;
  server: string;
  /** `owner/name` */
  repository: string;
  isPrivate: boolean;
  pullRequest: number;
  /** The full sha of the head commit the report was built for: a review block names it. */
  commit: string;
  /** The id of the action's own comment, which links to the latest report. */
  commentId: number;
  decision: ReportDecision;
};

/**
 * What decide() returned, as the report carries it. A comment is repeated on each of its entries, so
 * its text (up to 64 kB, with a line for every entry) must not be.
 */
export function forReport(decision: Decision<ReviewComment & ReportComment>): ReportDecision {
  const slim = <T extends { comment: ReportComment }>({ comment, ...rest }: T) => {
    const { login, editedAt, url, avatar, profile } = comment;
    return { ...rest, comment: { login, editedAt, url, avatar, profile } };
  };
  return {
    ...decision,
    hasAllComments: true,
    stories: decision.stories.map((story) => ({ ...story, feedback: story.feedback.map(slim) })),
    unreadable: decision.unreadable.map(slim),
  };
}

export type Reviewer = Pick<ReportComment, 'login' | 'avatar' | 'profile'> & {
  /** The stories their verdict stands on: rejected in one theme is rejected. */
  approved: number;
  rejected: number;
  /** The stories they approved or rejected as they look now, where their word does not count. */
  uncounted: number;
  /** Whether anything they said is from someone whose word counts. */
  isCounting: boolean;
};

/** Who said something in a review, in the order in which they first did. `storyOf` names a capture's story. */
export function reviewersOf(captures: readonly DecidedCapture[], storyOf: (key: string) => string): Reviewer[] {
  const people = new Map<string, Reviewer & { verdicts: Map<string, 'approved' | 'rejected'>; others: Set<string> }>();
  const all = captures.flatMap(({ key, feedback }) => feedback.map((one) => ({ ...one, story: storyOf(key) })));
  for (const { comment, entry, story, isCounting, isCurrent, isDeciding } of all.toSorted(
    (a, b) => a.comment.editedAt - b.comment.editedAt,
  )) {
    const { login, avatar, profile } = comment;
    const none = { approved: 0, rejected: 0, uncounted: 0, isCounting: false };
    const person = people.get(login) ?? { login, avatar, profile, ...none, verdicts: new Map(), others: new Set() };
    people.set(login, person);
    person.isCounting ||= isCounting;
    if (entry.verdict === 'comment') continue;
    if (isDeciding && person.verdicts.get(story) !== 'rejected') person.verdicts.set(story, entry.verdict);
    if (isCurrent && !isCounting) person.others.add(story);
  }
  return Array.from(people.values(), ({ verdicts, others, ...person }) => {
    const rejected = [...verdicts.values()].filter((verdict) => verdict === 'rejected').length;
    return { ...person, approved: verdicts.size - rejected, rejected, uncounted: others.size };
  });
}

/** What a reviewer's verdicts come to, in words. */
export function formatVerdicts({ approved, rejected, uncounted, isCounting }: Reviewer): string {
  if (!isCounting) return 'does not count';
  const parts = [...(rejected ? [`${rejected} rejected`] : []), ...(approved ? [`${approved} approved`] : [])];
  const verdicts = parts.join(', ') || 'no verdict on how it looks now';
  return uncounted ? `${verdicts}, ${uncounted} not counted` : verdicts;
}

/** Why a capture cannot be approved now; null when it can. */
export function whyBlocked({ state, rule, awaited }: Pick<DecidedCapture, 'state' | 'rule' | 'awaited'>): string | null {
  if (state !== 'blocked') return null;
  return (
    BLOCKED_BY[rule] ?? `It waits for a new review by ${awaited.join(', ')}: an earlier one cannot be read, or someone else edited it.`
  );
}
