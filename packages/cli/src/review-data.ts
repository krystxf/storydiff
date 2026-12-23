// What a report knows about the review of its pull request: the JSON in its
// <script type="application/json" id="review-data">, written by the action when it builds the report
// and again after every review (review-slot.ts), and shown by the viewer, which decides nothing itself.
//
// The approval path writes it, so nothing from npm checks it here. The viewer reads it with a schema
// (packages/cli/viewer/src/lib/reviewData.ts) that does not compile when it differs from these types.

import type { Decision, ReviewComment } from './review-decision.ts';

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
  stories: (Omit<Story, 'feedback'> & { feedback: (Omit<Feedback, 'comment'> & { comment: ReportComment })[] })[];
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
