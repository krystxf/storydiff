// Comments that may have said something else, a rejection too: a review that cannot be read, and a comment
// that someone else edited. A story then waits for the author, and the result never becomes greener.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { write, type ReviewEntry } from '../src/review-block.ts';
import { decide, loginsToCheck, type ReviewComment } from '../src/review-decision.ts';
import { button, canWrite, card, commentOf, NOW } from './review-decision.ts';

describe('a review that cannot be read', () => {
  const approval = commentOf(['ann', 'approved', { at: 1 }]);
  const rejection = commentOf(['ann', 'rejected', { at: 2 }]);
  const refused = { ...rejection, body: `<details></details>\n\n${rejection.body}` };
  const on = (comments: ReviewComment[], codeowners?: string) => decide({ stories: [button], comments, codeowners, canWrite });

  it('leaves no older approval in force, and the story waits for its author', () => {
    const { status, stories, unreadable } = on([approval, refused]);
    assert.equal(status, 'pending');
    assert.equal(stories[0]?.state, 'blocked');
    assert.deepEqual(stories[0]?.awaited, ['ann']);
    assert.equal(stories[0]?.feedback[0]?.isDeciding, false);
    assert.equal(unreadable[0]?.comment, refused);
    assert.match(unreadable[0]?.reason, /there is HTML/);
  });

  it('is seen after HTML and a fence that is never closed', () => {
    const body = `<!--\n\`\`\`md\n-->\n\n${rejection.body}`;
    const { status, stories, unreadable } = on([approval, { ...rejection, body }], '* @ann');
    assert.equal(status, 'pending');
    assert.deepEqual(stories[0]?.awaited, ['ann']);
    assert.match(unreadable[0]?.reason ?? '', /there is HTML/);
  });

  it('is settled by a new verdict', () => {
    for (const login of ['ann', 'Ann']) {
      const { status, stories } = on([
        { ...refused, login },
        { ...approval, editedAt: 3 },
      ]);
      assert.equal(status, 'success', login);
      assert.deepEqual(stories[0]?.awaited, []);
    }
  });

  it('changes nothing when its author does not count', () => {
    for (const login of ['eve', 'cat', 'ci[bot]']) {
      const { status, stories, unreadable } = on([approval, { ...refused, login }], '* @ann');
      assert.equal(status, 'success', login);
      assert.deepEqual(stories[0]?.awaited, []);
      assert.equal(unreadable.length, 1);
    }
  });

  const block = rejection.body;
  const example = '```yaml\nstorydiff-review: 1\ncommit: "<sha>"\n```';
  const table: [what: string, body: string, isAttempt: boolean][] = [
    ['an example in a yaml fence', example, true],
    ['a review in a longer fence without a language', `\`\`\`\`\n${block}\n\`\`\`\``, true],
    ['a line that starts like a review', 'storydiff-review: 1 is what it starts with', true],
    ['a review without its fence', block.replaceAll(/^```.*$/gm, ''), true],
    ['a review in a list item', `- ${block.replaceAll('\n', '\n  ')}`, true],
    ['a review indented by four spaces', block.replaceAll(/^/gm, '    '), true],
    ["a stranger's review pasted after HTML", `<details>\n\n${block}\n\n</details>`, true],
    ['a workflow with a job of that name', '```yaml\njobs:\n  storydiff-review:\n    runs-on: ubuntu-latest\n```', false],
    ['the first line in a sentence', 'A review starts with `storydiff-review: 1`.', false],
    ['a quoted review', block.replaceAll(/^/gm, '> '), false],
    ['an example in a markdown fence', `\`\`\`\`md\n${block}\n\`\`\`\``, false],
    ['an example in a text fence', '```text\nstorydiff-review: 1\n```', false],
  ];
  for (const [what, body, isAttempt] of table) {
    it(`${what} is ${isAttempt ? 'an' : 'no'} attempt at a review`, () => {
      const { status, unreadable } = on([approval, { ...rejection, body }]);
      assert.deepEqual([status, unreadable.length], isAttempt ? ['pending', 1] : ['success', 0]);
    });
  }
});

describe('a comment that someone else edited', () => {
  type Edited = [login: string, verdict: ReviewEntry['verdict'] | 'nothing', more?: { by?: string; story?: string }];
  /** The comments in the order of their last edit; `by` is who made it. */
  const on = (all: Edited[], codeowners?: string) => {
    const comments = all.map(([login, verdict, { by, story = button.key } = {}], editedAt): ReviewComment => {
      const comment = commentOf([login, verdict === 'nothing' ? 'comment' : verdict, { at: editedAt, story }]);
      return { ...comment, ...(verdict === 'nothing' && { body: 'nice' }), ...(by !== undefined && { editor: by }) };
    });
    return { comments, ...decide({ stories: [button, card], comments, codeowners, canWrite }) };
  };
  const both = (login: string, verdict: ReviewEntry['verdict']): Edited[] => [
    [login, verdict],
    [login, verdict, { story: card.key }],
  ];
  const by = 'ben';

  const table: [what: string, codeowners: string | undefined, all: Edited[], states: string[], status: string][] = [
    [
      'its own author did: counts',
      '* @ann',
      [...both('ann', 'approved'), ['ann', 'approved', { by: 'Ann' }]],
      ['approved', 'approved'],
      'success',
    ],
    // Ben owns nothing and edits the rejection that followed Ann's approval.
    [
      'a rejection after an approval',
      '* @ann',
      [...both('ann', 'approved'), ['ann', 'rejected', { by }]],
      ['blocked', 'blocked'],
      'pending',
    ],
    [
      'a rejection made an approval',
      '* @ann',
      [...both('ann', 'approved'), ['ann', 'approved', { by }]],
      ['blocked', 'blocked'],
      'pending',
    ],
    ['a rejection taken out of it', '* @ann', [...both('ann', 'approved'), ['ann', 'nothing', { by }]], ['blocked', 'blocked'], 'pending'],
    [
      'the only one, others approve',
      undefined,
      [['ann', 'rejected', { by }], ...both('cat', 'approved')],
      ['blocked', 'blocked'],
      'pending',
    ],
    [
      'another person rejects',
      undefined,
      [
        ['ann', 'approved', { by }],
        ['cat', 'rejected'],
      ],
      ['rejected', 'blocked'],
      'failure',
    ],
    [
      'the author posts a new block',
      '* @ann',
      [['ann', 'rejected', { by }], ...both('ann', 'approved')],
      ['approved', 'approved'],
      'success',
    ],
    [
      'the new verdict is on one story',
      '* @ann',
      [...both('ann', 'approved'), ['ann', 'rejected', { by }], ['ann', 'approved']],
      ['approved', 'blocked'],
      'pending',
    ],
    // Ann rejects one story, Ben edits that away, and Ann's next review does not repeat it.
    [
      'the new review leaves the rejected story out',
      '* @ann @cat',
      [...both('cat', 'approved'), ['ann', 'rejected', { by }], ['ann', 'approved', { story: card.key }]],
      ['blocked', 'approved'],
      'pending',
    ],
    [
      'the new review only comments',
      '* @ann @cat',
      [...both('cat', 'approved'), ['ann', 'rejected', { by }], ...both('ann', 'comment')],
      ['blocked', 'blocked'],
      'pending',
    ],
    [
      'the new comment is no block',
      '* @ann',
      [...both('ann', 'approved'), ['ann', 'rejected', { by }], ['ann', 'nothing']],
      ['blocked', 'blocked'],
      'pending',
    ],
    [
      'a new block, edited again',
      '* @ann',
      [['ann', 'approved', { by }], ...both('ann', 'approved'), ['ann', 'comment', { by }]],
      ['blocked', 'blocked'],
      'pending',
    ],
    [
      'its author does not count',
      '* @ann',
      [...both('ann', 'approved'), ['cat', 'rejected', { by }], ['eve', 'rejected', { by }]],
      ['approved', 'approved'],
      'success',
    ],
    [
      'its author owns one story',
      '/src/ui/ @ann',
      [...both('cat', 'approved'), ['cat', 'approved', { by }]],
      ['pending', 'blocked'],
      'pending',
    ],
    ['its author is a bot', undefined, [...both('cat', 'approved'), ['ci[bot]', 'approved', { by }]], ['approved', 'approved'], 'success'],
  ];
  for (const [what, codeowners, all, states, status] of table) {
    it(`${what} -> ${states.join(', ')}`, () => {
      const result = on(all, codeowners);
      if (states.includes('blocked')) assert.ok(result.unreadable.length, 'the comment that it waits for is named');
      assert.deepEqual(
        result.stories.map(({ state }) => state),
        states,
      );
      assert.equal(result.status, status);
    });
  }

  it('says whom the story waits for, and which comment is the reason', () => {
    const reason = 'the comment was last edited by someone other than its author';
    const { comments, stories, unreadable } = on(
      [
        ['ann', 'approved'],
        ['Ann', 'nothing', { by }],
        ['eve', 'nothing', { by }],
      ],
      '* @ann',
    );
    assert.deepEqual(
      stories.map(({ awaited }) => awaited),
      [['Ann'], ['Ann']],
    );
    assert.deepEqual(unreadable, [{ comment: comments[1], reason }]);
    assert.deepEqual(
      stories[0]?.feedback.map((f) => [f.isCounting, f.isCurrent, f.isDeciding]),
      [[true, true, false]],
    );
  });

  it('is listed with a block whoever wrote it, and a story then waits for nobody', () => {
    const { stories, unreadable } = on([['eve', 'approved', { by }]]);
    assert.equal(unreadable.length, 1);
    assert.deepEqual(stories[0]?.awaited, []);
    assert.deepEqual(stories[0]?.feedback, []);
  });

  it('is listed with a block that cannot be read as well', () => {
    const comment = { login: 'eve', editor: by, body: 'storydiff-review: 1', editedAt: 0 };
    const { unreadable } = decide({ stories: [button], comments: [comment], codeowners: undefined, canWrite });
    assert.deepEqual(unreadable, [{ comment, reason: 'the comment was last edited by someone other than its author' }]);
  });

  it('needs the access of its author, block or not', () => {
    const { comments } = on([
      ['ann', 'nothing', { by }],
      ['ci[bot]', 'nothing', { by }],
      ['cat', 'nothing'],
    ]);
    assert.deepEqual(loginsToCheck({ stories: [button], comments, codeowners: undefined }), ['ann']);
  });

  // The rule itself, over short histories with the edit at any place in them.
  it('never makes the result greener than the untouched history', () => {
    const entry = { look: NOW };
    const bodyOf = (...entries: Omit<ReviewEntry, 'look'>[]): string =>
      write({ commit: 'c'.repeat(40), stories: entries.map((one) => ({ ...entry, ...one })) });
    const approval = { story: button.key, verdict: 'approved' } as const;
    const cardApproval = { story: card.key, verdict: 'approved' } as const;
    const all = bodyOf(approval, cardApproval);
    const bodies = [all, bodyOf(cardApproval), bodyOf({ ...approval, verdict: 'rejected' }), bodyOf({ ...approval, verdict: 'comment' })];
    const steps = ['ann', 'cat'].flatMap((login) => bodies.map((body) => ({ login, body })));
    /**
     * What can happen to a comment: someone else takes the review out of it or makes it an approval, or its
     * author posts it in a form that cannot be read.
     */
    const changes = [{ body: 'nice', editor: by }, { body: all, editor: by }, { body: 'storydiff-review: 1' }];
    let checked = 0;
    for (const codeowners of [undefined, '* @ann', '* @ann @cat']) {
      const statusOf = (history: Omit<ReviewComment, 'editedAt'>[]) =>
        decide({ stories: [button, card], comments: history.map((one, editedAt) => ({ ...one, editedAt })), codeowners, canWrite }).status;
      for (const first of steps) {
        for (const second of steps) {
          for (const third of steps) {
            const history = [first, second, third];
            if (statusOf(history) === 'success') continue;
            for (const [at, one] of history.entries()) {
              for (const change of changes) {
                const changed = history.with(at, { ...one, ...change });
                // Red can become yellow (nobody can merge either way), nothing becomes green.
                assert.notEqual(statusOf(changed), 'success', JSON.stringify([codeowners, changed]));
                checked++;
              }
            }
          }
        }
      }
    }
    assert.ok(checked > 5000, `${checked}`);
  });
});
