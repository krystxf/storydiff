// Whose word counts for a story when the review blocks decide: its owners in CODEOWNERS, the people who
// can write, and nobody when neither can be told.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { decide, loginsToCheck } from '../src/review-decision.ts';
import { button, canWrite, card, commentsOf, decideOn, type Said } from './review-decision.ts';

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

  it('names only the owners who can write when one of them can', () => {
    assert.deepEqual(decideOn([], '* @eve @ann').stories[0]?.owners.users, ['ann']);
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
