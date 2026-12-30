// What the review blocks on a pull request decide: each story's state, the status, and the discussion
// that the report shows. Whose word counts is review-decision-owners.test.ts, and the comments that
// nobody can be sure of are review-decision-unclear.test.ts.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { write, type ReviewEntry } from '../src/review-block.ts';
import { decide } from '../src/review-decision.ts';
import { button, canWrite, card, commentOf, commentsOf, decideOn, NOW, OLD, type Said } from './review-decision.ts';

describe('a story', () => {
  const table: [what: string, said: Said[], state: string][] = [
    ['nobody said anything', [], 'pending'],
    ['approved', [['ann', 'approved']], 'approved'],
    ['rejected', [['ann', 'rejected']], 'rejected'],
    ['only commented on', [['ann', 'comment']], 'pending'],
    [
      'approved, rejected by another',
      [
        ['ann', 'approved'],
        ['ben', 'rejected'],
      ],
      'rejected',
    ],
    [
      'rejected, approved later by another',
      [
        ['ann', 'rejected', { at: 1 }],
        ['ben', 'approved', { at: 2 }],
      ],
      'rejected',
    ],
    [
      'rejected, then approved by the same person',
      [
        ['ann', 'rejected', { at: 1 }],
        ['ann', 'approved', { at: 2 }],
      ],
      'approved',
    ],
    [
      'approved, then rejected by the same person',
      [
        ['ann', 'approved', { at: 1 }],
        ['ann', 'rejected', { at: 2 }],
      ],
      'rejected',
    ],
    [
      'a rejection edited after a later approval',
      [
        ['ann', 'rejected', { at: 3 }],
        ['ann', 'approved', { at: 2 }],
      ],
      'rejected',
    ],
    [
      'two in the same second: the later in the list',
      [
        ['ann', 'rejected'],
        ['ann', 'approved'],
      ],
      'approved',
    ],
    [
      'the same person in another case',
      [
        ['ann', 'rejected', { at: 1 }],
        ['Ann', 'approved', { at: 2 }],
      ],
      'approved',
    ],
    [
      'approved, then commented on',
      [
        ['ann', 'approved', { at: 1 }],
        ['ann', 'comment', { at: 2 }],
      ],
      'approved',
    ],
    [
      'rejected, then commented on',
      [
        ['ann', 'rejected', { at: 1 }],
        ['ann', 'comment', { at: 2 }],
      ],
      'rejected',
    ],
    ['approved for another look', [['ann', 'approved', { look: OLD }]], 'pending'],
    ['rejected for another look', [['ann', 'rejected', { look: OLD }]], 'pending'],
    [
      'approved, later rejected for another look',
      [
        ['ann', 'approved', { at: 1 }],
        ['ann', 'rejected', { at: 2, look: OLD }],
      ],
      'approved',
    ],
    ['approved for another story', [['ann', 'approved', { story: card.key }]], 'pending'],
    ['approved without write access', [['eve', 'approved']], 'pending'],
    [
      'rejected without write access',
      [
        ['ann', 'approved'],
        ['eve', 'rejected'],
      ],
      'approved',
    ],
    ['approved by a bot that can write', [['ci[bot]', 'approved']], 'pending'],
  ];
  for (const [what, said, state] of table) it(`${what} -> ${state}`, () => assert.equal(decideOn(said).stories[0]?.state, state));
});

describe('the status', () => {
  const on = (...verdicts: ReviewEntry['verdict'][]): Said[] =>
    verdicts.map((verdict, at) => ['ann', verdict, { story: (at ? card : button).key }]);
  const table: [what: string, said: Said[], status: string][] = [
    ['every story approved', on('approved', 'approved'), 'success'],
    ['one still open', on('approved'), 'pending'],
    ['one only commented on', on('approved', 'comment'), 'pending'],
    ['one rejected, one approved', on('approved', 'rejected'), 'failure'],
    ['one rejected, one open', on('rejected'), 'failure'],
  ];
  for (const [what, said, status] of table) {
    it(`${what} -> ${status}`, () => {
      assert.equal(decide({ stories: [button, card], comments: commentsOf(said), codeowners: undefined, canWrite }).status, status);
    });
  }

  it('nothing changed -> success', () => {
    assert.equal(decide({ stories: [], comments: [], codeowners: undefined, canWrite }).status, 'success');
  });
});

describe('the discussion', () => {
  it('keeps everything said, oldest first, and marks what decides', () => {
    const { stories } = decideOn([
      ['ann', 'approved', { at: 4 }],
      ['ann', 'rejected', { at: 1 }],
      ['eve', 'rejected', { at: 3 }],
      ['ben', 'approved', { at: 2, look: OLD }],
      ['ann', 'comment', { at: 5 }],
    ]);
    assert.deepEqual(
      stories[0]?.feedback.map((f) => [f.comment.login, f.entry.verdict, f.isCounting, f.isCurrent, f.isDeciding]),
      [
        ['ann', 'rejected', true, true, false],
        ['ben', 'approved', true, false, false],
        ['eve', 'rejected', false, true, false],
        ['ann', 'approved', true, true, true],
        ['ann', 'comment', true, true, false],
      ],
    );
  });

  it("gives back the caller's comments, lists unreadable blocks and skips plain comments", () => {
    const approval = commentOf(['ann', 'approved']);
    const good = { ...approval, url: 'https://example.com/1' };
    const broken = { ...good, body: good.body.replace('"approved"', 'approved') };
    const comments = [{ ...good, body: 'approve all' }, broken, good];
    const { stories, unreadable, status } = decide({ stories: [button], comments, codeowners: undefined, canWrite });
    assert.equal(stories[0]?.feedback.length, 1);
    assert.equal(stories[0]?.feedback[0]?.comment, good);
    assert.deepEqual(unreadable, [], 'its author has posted a good one since');
    assert.equal(status, 'success');
    const alone = decide({ stories: [button], comments: [good, broken], codeowners: undefined, canWrite });
    assert.deepEqual(alone.unreadable, [{ comment: broken, reason: "line 6 of the block is not the entry's verdict" }]);
    assert.equal(alone.status, 'pending');
  });

  it('takes the later of two entries about a story in one block', () => {
    const entry = { story: button.key, look: NOW };
    const body = write({
      commit: 'c'.repeat(40),
      stories: [
        { ...entry, verdict: 'approved' },
        { ...entry, verdict: 'rejected' },
      ],
    });
    const comments = [{ login: 'ann', body, editedAt: 0 }];
    assert.equal(decide({ stories: [button], comments, codeowners: undefined, canWrite }).status, 'failure');
  });
});

it('stays fast with many large comments and many stories', () => {
  const stories = Array.from({ length: 3000 }, (_, i) => ({ ...button, key: `s${i}` }));
  const entries = Array.from({ length: 400 }, (): ReviewEntry => ({ story: 'gone', look: NOW, verdict: 'approved' }));
  const body = write({ commit: 'c'.repeat(40), stories: entries });
  const comments = Array.from({ length: 300 }, () => ({ login: 'eve', body, editedAt: 0 }));
  const start = performance.now();
  decide({ stories, comments, codeowners: '* @ann', canWrite });
  // Below a second; looking through every entry for every story takes about 15 s.
  const took = performance.now() - start;
  assert.ok(took < 6000, `${took} ms`);
});
