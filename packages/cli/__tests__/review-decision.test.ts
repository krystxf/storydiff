// What the review blocks on a pull request decide: whose word counts, each story's state, the status.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { write, type ReviewEntry } from '../src/review-block.ts';
import { decide, loginsToCheck, type ReviewComment } from '../src/review-decision.ts';

const NOW = 'aaaaaaaaaaaaaaaa';
const OLD = 'bbbbbbbbbbbbbbbb';
const button = { key: 'button__light', look: NOW, file: 'src/ui/Button.stories.tsx' };
const card = { key: 'card__light', look: NOW, file: 'src/Card.stories.tsx' };
const canWrite = new Map([
  ...['ann', 'Ben', 'cat', 'ci[bot]', 'Other[BOT]'].map((login) => [login, true] as const),
  ...['eve', 'Mal'].map((login) => [login, false] as const),
]);

/** `ann approved`, `ann rejected card__light bbbb…`: the story is the button's and the look the current one unless said. */
type Said = [login: string, verdict: ReviewEntry['verdict'], more?: { at?: number; look?: string; story?: string }];
const commentOf = ([login, verdict, { at = 0, look = NOW, story = button.key } = {}]: Said): ReviewComment => ({
  login,
  body: write({ commit: 'c'.repeat(40), stories: [{ story, look, verdict }] }),
  editedAt: at,
});
const commentsOf = (said: Said[]): ReviewComment[] => said.map(commentOf);
const decideOn = (said: Said[], codeowners?: string) => decide({ stories: [button], comments: commentsOf(said), codeowners, canWrite });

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

describe('who counts', () => {
  const table: [codeowners: string | undefined, login: string, rule: string, standing: string][] = [
    [undefined, 'ann', 'no-owners', 'writer'],
    [undefined, 'eve', 'no-owners', 'no-write-access'],
    [undefined, 'ci[bot]', 'no-owners', 'bot'],
    [undefined, 'Other[BOT]', 'no-owners', 'bot'],
    ['/docs/ @ann', 'ben', 'no-owners', 'writer'],
    ['* @ann\n/src/ui/', 'ben', 'no-owners', 'writer'],
    ['* @ann', 'ann', 'owners', 'owner'],
    ['* @ANN', 'ann', 'owners', 'owner'],
    ['* @ann', 'ben', 'owners', 'not-owner'],
    ['* @ann\n/src/ui/ @ben', 'ann', 'owners', 'not-owner'],
    ['* @ann\n/src/ui/ @ben', 'ben', 'owners', 'owner'],
    ['* @ann @ben', 'ben', 'owners', 'owner'],
    // An owner who cannot write does not count, and nobody takes their place.
    ['* @eve', 'eve', 'owners-cannot-write', 'no-write-access'],
    ['* @eve', 'ann', 'owners-cannot-write', 'not-owner'],
    ['* @eve @org/team', 'ann', 'owners-cannot-write', 'not-owner'],
    ['* @eve @ann', 'eve', 'owners', 'no-write-access'],
    ['* @eve @ann', 'ann', 'owners', 'owner'],
    ['* @org/team', 'ann', 'unresolved-owners', 'writer'],
    ['* @org/team', 'eve', 'unresolved-owners', 'no-write-access'],
    ['* ann@example.com', 'ann', 'unresolved-owners', 'writer'],
    ['* @org/team @ann', 'ann', 'owners', 'owner'],
    ['* @org/team @ann', 'ben', 'owners', 'not-owner'],
  ];
  for (const [codeowners, login, rule, standing] of table) {
    it(`${JSON.stringify(codeowners)}: ${login} -> ${standing}`, () => {
      const isCounting = standing === 'owner' || standing === 'writer';
      for (const verdict of ['approved', 'rejected'] as const) {
        const [story] = decideOn([[login, verdict]], codeowners).stories;
        assert.equal(story?.rule, rule);
        assert.equal(story?.feedback[0]?.standing, standing);
        assert.equal(story?.feedback[0]?.isCounting, isCounting);
        const otherwise = rule === 'owners-cannot-write' ? 'blocked' : 'pending';
        assert.equal(story?.state, isCounting ? verdict : otherwise);
      }
    });
  }

  it('one owner is enough', () => assert.equal(decideOn([['ben', 'approved']], '* @ann @ben').status, 'success'));

  it('names the owners who cannot write, and blocks the story before anyone says anything', () => {
    const { status, stories } = decideOn([], '* @eve @Mal');
    assert.equal(status, 'pending');
    assert.equal(stories[0]?.state, 'blocked');
    assert.deepEqual(stories[0]?.owners.users, ['eve', 'Mal']);
  });

  it('asks for the access of the reviewers and the owners, each once', () => {
    const comments = [
      ...commentsOf([
        ['ann', 'approved'],
        ['Ben', 'approved'],
        ['ci[bot]', 'approved'],
      ]),
      { login: 'mal', body: 'nice', editedAt: 0 },
      { login: 'zed', body: 'storydiff-review: 1', editedAt: 0 },
    ];
    const stories = [button, { ...card, file: './docs/a' }];
    assert.deepEqual(loginsToCheck({ stories, comments, codeowners: '* @ben @eve @org/team\n**/docs/ @zoe' }).sort(), [
      'ann',
      'ben',
      'eve',
      'zed',
    ]);
  });

  it('names the owners it could not resolve', () => {
    assert.deepEqual(decideOn([], '* @org/team me@example.com').stories[0]?.owners, {
      users: [],
      teams: ['org/team'],
      emails: ['me@example.com'],
    });
  });
});

describe('a line of CODEOWNERS that cannot be read', () => {
  const table: [what: string, codeowners: string, rule: string][] = [
    ['may have named an owner: nobody can approve', '* @first.last', 'unreadable-owners'],
    ['names one owner who could be read', '* @ann @bad.name', 'unreadable-owners'],
    ['after a line that names only a team', '* @org/team\n/src/[ab]/ @ben', 'unreadable-owners'],
    ['after a line that names an owner: that owner', '* @ann\n/src/[ab]/ @ben', 'owners'],
    ['for other files: no matter', '/app/[id]/ @ben', 'no-owners'],
    ['before a line that names nobody: no matter', '* @first.last\n/src/', 'no-owners'],
  ];
  for (const [what, codeowners, rule] of table) {
    it(what, () => {
      const { stories, unreadableLines } = decideOn([['ann', 'approved']], codeowners);
      const isBlocked = rule === 'unreadable-owners';
      assert.deepEqual([stories[0]?.rule, stories[0]?.state], [rule, isBlocked ? 'blocked' : 'approved']);
      if (isBlocked) assert.equal(stories[0]?.feedback[0]?.standing, 'story-blocked');
      assert.equal(unreadableLines.length, 1);
    });
  }
});

it('a bot is a bot on a blocked story too', () => {
  for (const codeowners of ['* @first.last', '* @eve']) {
    assert.equal(decideOn([['ci[bot]', 'approved']], codeowners).stories[0]?.feedback[0]?.standing, 'bot');
  }
});

describe('a path in another form', () => {
  const paths = [
    '',
    './src/a.tsx',
    '/src/a.tsx',
    '../src/a.tsx',
    'src/./a.tsx',
    'docs/../src/a.tsx',
    'src//a.tsx',
    'src/',
    'src\\a.tsx',
    'src/\na.tsx',
  ];
  for (const file of paths) {
    it(`${JSON.stringify(file)}: nobody can approve`, () => {
      const comments = commentsOf([['ann', 'approved']]);
      for (const codeowners of ['* @ann', '/src/ @ben\n/docs/ @ann']) {
        const { status, stories } = decide({ stories: [{ ...button, file }], comments, codeowners, canWrite });
        assert.equal(status, 'pending');
        assert.deepEqual(
          [stories[0]?.state, stories[0]?.rule, stories[0]?.feedback[0]?.standing],
          ['blocked', 'unusable-path', 'story-blocked'],
        );
      }
    });
  }

  it('does not matter without a CODEOWNERS: nobody owns any file', () => {
    const comments = commentsOf([['ann', 'approved']]);
    const { status, stories } = decide({ stories: [{ ...button, file: '' }], comments, codeowners: undefined, canWrite });
    assert.deepEqual([status, stories[0]?.rule], ['success', 'no-owners']);
  });

  it('dots inside a name are fine', () => {
    const file = '.storybook/..a/b...tsx';
    assert.equal(decide({ stories: [{ ...button, file }], comments: [], codeowners: '* @ann', canWrite }).stories[0]?.state, 'pending');
  });
});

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

describe('a login whose access is not known', () => {
  const without = (login: string) => new Map([...canWrite].filter(([known]) => known !== login));
  const said: Said[] = [
    ['ann', 'rejected'],
    ['ci[bot]', 'approved'],
    ['Ben', 'approved'],
  ];
  const on = (login: string, codeowners?: string) =>
    decide({ stories: [button], comments: commentsOf(said), codeowners, canWrite: without(login) });

  for (const codeowners of [undefined, '* @ann @ben']) {
    for (const login of ['ann', 'Ben']) {
      it(`stops when it needs ${login} (${codeowners})`, () => assert.throws(() => on(login, codeowners), /access of ann|access of ben/i));
    }
  }

  it('goes on when it does not need them', () => {
    assert.equal(on('ann', '* @ben').status, 'success');
    assert.equal(on('ci[bot]').status, 'failure');
  });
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
    assert.deepEqual(unreadable, [{ comment: broken, reason: "line 6 of the block is not the entry's verdict" }]);
    assert.equal(status, 'success');
    assert.equal(decide({ stories: [button], comments: [broken], codeowners: undefined, canWrite }).status, 'pending');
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
