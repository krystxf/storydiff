import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatDraft, getPlainHash, keepLooks, readDraft } from '../src/lib/reviewDraft.ts';

const DRAFT = { to: 5, approved: ['a', 'b'], rejected: { c: 'No & "ž"\n<b>' }, messages: { d: '#' } };

describe('decisions in a link', () => {
  it('come back as they were, beside the story and the mode', () => {
    const hash = formatDraft('#ui--a%26b:swipe', DRAFT);
    assert.equal(getPlainHash(hash), '#ui--a%26b:swipe');
    assert.deepEqual(readDraft(hash), DRAFT);
    assert.deepEqual(readDraft(formatDraft(hash, { ...DRAFT, to: 6 })), { ...DRAFT, to: 6 }, 'the new ones take the place of the old');
    assert.deepEqual(readDraft(formatDraft('', DRAFT)), DRAFT);
  });

  it('are nothing when the link has none, or is broken', () => {
    for (const hash of ['', '#a', '#a&review=', '#a&review=%', '#a&review=%7B%7D', '#a&review=%7B%22to%22%3A1%2C%22approved%22%3A1%7D'])
      assert.equal(readDraft(hash), null, hash);
  });

  it('keep only the looks this report has', () => {
    assert.deepEqual(keepLooks(DRAFT, new Set(['b', 'd'])), { to: 5, approved: ['b'], rejected: {}, messages: { d: '#' } });
  });
});
