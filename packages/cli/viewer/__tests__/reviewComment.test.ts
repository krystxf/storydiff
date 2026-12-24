// The comments a review in the report ends in (src/features/review/utils/reviewComment.ts).
import assert from 'node:assert/strict';
import { it } from 'node:test';

import { read, type ReviewEntry } from '../../src/review-block.ts';
import { formatComments } from '../src/features/review/utils/reviewComment.ts';

const commit = 'c'.repeat(40);
const reportLink = 'https://github.com/acme/app/pull/7#issuecomment-42';
const entries = Array.from({ length: 40 }, (_, n): ReviewEntry => ({
  story: `button-${n}__light`,
  look: String(n).padStart(16, '0'),
  verdict: n % 2 ? 'approved' : 'rejected',
  ...(n % 3 === 0 && { message: 'Too “dark”.\n```\n<!-- '.repeat(n) }),
}));
const readBack = (comment: string): ReviewEntry[] => {
  const result = read(comment);
  assert.equal(result.kind, 'block', JSON.stringify(result));
  return result.kind === 'block' ? result.block.stories : [];
};

it('a review is one comment that the action reads, with the way to the latest report under it', () => {
  const [comment = '', ...more] = formatComments({ commit, entries, reportLink });
  assert.deepEqual(more, []);
  assert.deepEqual(readBack(comment), entries);
  assert.ok(comment.endsWith(`\n\n[Latest report](${reportLink})\n`));
  assert.deepEqual(formatComments({ commit, entries: [], reportLink }), []);
});

it('a review too long for one comment is several, each within the limit, with every entry once', () => {
  const limit = 3000;
  const comments = formatComments({ commit, entries, reportLink }, limit);
  assert.ok(comments.length > 1);
  assert.ok(comments.every((comment) => comment.length <= limit));
  assert.deepEqual(comments.flatMap(readBack), entries);
});
