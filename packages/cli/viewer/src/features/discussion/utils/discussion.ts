// What was said about a story on its pull request, for the page. The action decided what counts
// (packages/cli/src/review-decision.ts); this only puts it in order and in words.

import type { DecidedCapture, ReviewData } from '@storydiff/review-data';

import { whyBlocked } from '../../../../../src/review-data.ts';

type Feedback = DecidedCapture['feedback'][number];
/** A review's entry about a story, once for all the themes it was said for. */
type Remark = Feedback & { keys: string[] };

/** The entries about these captures (a story's themes), oldest first. */
export const getRemarks = (captures: readonly DecidedCapture[]): Remark[] => {
  const remarks = new Map<string, Remark>();
  for (const { key, feedback } of captures) {
    for (const one of feedback) {
      const { comment, entry, standing, isCurrent, isDeciding } = one;
      const id = JSON.stringify([comment.url, entry.verdict, entry.message, standing, isCurrent, isDeciding]);
      const known = remarks.get(id);
      if (known) known.keys.push(key);
      else remarks.set(id, { ...one, keys: [key] });
    }
  }
  return [...remarks.values()].sort((a, b) => a.comment.editedAt - b.comment.editedAt);
};

const STANDING = {
  owner: '',
  writer: '',
  'not-owner': 'CODEOWNERS does not name them for this story',
  'no-write-access': 'no write access',
  bot: 'a bot',
  'story-blocked': 'nobody can approve this story now',
} as const satisfies Record<Feedback['standing'], string>;

/** Why an entry does not count toward the review; empty when it does. */
export const formatUncounted = ({ standing, entry, isCounting, isCurrent, isDeciding }: Feedback): string => {
  if (!isCounting) return `Does not count: ${STANDING[standing]}`;
  if (!isCurrent) return 'About an earlier look';
  return isDeciding || entry.verdict === 'comment' ? '' : 'No longer counts';
};

/** Why a story cannot be approved now: each reason once. */
export const getBlocks = (captures: readonly DecidedCapture[]): string[] => [
  ...new Set(captures.map(whyBlocked).filter((why) => why !== null)),
];

/** Pictures come from GitHub alone: from its image host, or from the GitHub server the report is of. */
export const getAvatar = ({ server }: Pick<ReviewData, 'server'>, address: string): string | undefined => {
  const { protocol, host } = new URL(address);
  const home = new URL(server);
  const isGithubs = protocol === 'https:' && host === 'avatars.githubusercontent.com';
  return isGithubs || (protocol === home.protocol && host === home.host) ? address : undefined;
};
