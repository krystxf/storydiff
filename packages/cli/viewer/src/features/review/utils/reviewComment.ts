// A review as the comments to post on the pull request: the block that the action reads
// (packages/cli/src/review-block.ts), and the way back to the report.

import type { ReviewData } from '@storydiff/review-data';

import { write, type ReviewEntry } from '../../../../../src/review-block.ts';

/** GitHub takes 65,536 characters in a comment. */
const LIMIT = 65_000;

type Review = {
  commit: string;
  entries: readonly ReviewEntry[];
  /** The action's comment, which links to the latest report. */
  reportLink: string;
};

/** The action's comment on the pull request, which links to the latest report. */
export const getReportLink = ({
  server,
  repository,
  pullRequest,
  commentId,
}: Pick<ReviewData, 'server' | 'repository' | 'pullRequest' | 'commentId'>): string =>
  `${server}/${repository}/pull/${pullRequest}#issuecomment-${commentId}`;

/** One comment, or as many as the entries need: each holds a review of its own. */
export const formatComments = ({ commit, entries, reportLink }: Review, limit = LIMIT): string[] => {
  const format = (stories: ReviewEntry[]): string => `${write({ commit, stories })}\n\n[Latest report](${reportLink})\n`;
  const parts: { stories: ReviewEntry[]; length: number }[] = [];
  for (const entry of entries) {
    const one = write({ commit, stories: [entry] }).length;
    const added = write({ commit, stories: [entry, entry] }).length - one;
    const last = parts.at(-1);
    if (last && last.length + added <= limit) {
      last.stories.push(entry);
      last.length += added;
    } else parts.push({ stories: [entry], length: format([entry]).length });
  }
  return parts.map(({ stories }) => format(stories));
};
