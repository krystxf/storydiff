// What the tests of the review's decision share: two changed stories, who can write, and comments with
// a review of them. Not a test file itself.
import { write, type ReviewEntry } from '../src/review-block.ts';
import { decide, type ReviewComment } from '../src/review-decision.ts';

export const NOW = 'aaaaaaaaaaaaaaaa';
export const OLD = 'bbbbbbbbbbbbbbbb';
export const button = { key: 'button__light', look: NOW, file: 'src/ui/Button.stories.tsx' };
export const card = { key: 'card__light', look: NOW, file: 'src/Card.stories.tsx' };
export const canWrite = new Map([
  ...['ann', 'Ben', 'cat', 'ci[bot]', 'Other[BOT]'].map((login) => [login, true] as const),
  ...['eve', 'Mal'].map((login) => [login, false] as const),
]);

/** `ann approved`, `ann rejected card__light bbbb…`: the story is the button's and the look the current one unless said. */
export type Said = [login: string, verdict: ReviewEntry['verdict'], more?: { at?: number; look?: string; story?: string }];
export const commentOf = ([login, verdict, { at = 0, look = NOW, story = button.key } = {}]: Said): ReviewComment => ({
  login,
  body: write({ commit: 'c'.repeat(40), stories: [{ story, look, verdict }] }),
  editedAt: at,
});
export const commentsOf = (said: Said[]): ReviewComment[] => said.map(commentOf);
export const decideOn = (said: Said[], codeowners?: string) =>
  decide({ stories: [button], comments: commentsOf(said), codeowners, canWrite });
