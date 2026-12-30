// What a report carries of a decision, and who took part in it.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import { it } from 'node:test';

import { write } from '../src/review-block.ts';
import { formatVerdicts, forReport, reviewersOf, type ReviewData } from '../src/review-data.ts';
import { decide } from '../src/review-decision.ts';

it('forReport() keeps the decision and who said what, without the text of the comments', () => {
  const look = 'a'.repeat(16);
  const entry = { story: 'button__light', look, verdict: 'approved', message: 'nice' } as const;
  const ann = { login: 'ann', editedAt: 1, url: 'https://x.test/1', avatar: 'https://x.test/ann.png', profile: 'https://x.test/ann' };
  const ben = { login: 'ben', editedAt: 2, url: 'https://x.test/2', avatar: 'https://x.test/ben.png', profile: 'https://x.test/ben' };
  const decision = decide({
    stories: [{ key: entry.story, look, file: 'Button.stories.tsx' }],
    comments: [
      { ...ann, body: write({ commit: 'c'.repeat(40), stories: [entry] }) },
      { ...ben, body: 'storydiff-review: 1' },
    ],
    codeowners: '* @ann\ndocs ben',
    canWrite: new Map([
      ['ann', true],
      ['ben', true],
    ]),
  });
  // @ts-expect-error: a decision with the comments' text is not one for a report.
  const uncut: ReviewData['decision'] = decision;
  assert.ok('body' in (uncut.unreadable[0]?.comment ?? {}));
  const carried: ReviewData['decision'] = forReport(decision);
  assert.deepEqual(carried, {
    status: 'success',
    hasAllComments: true,
    stories: [
      {
        key: entry.story,
        state: 'approved',
        rule: 'owners',
        owners: { users: ['ann'], teams: [], emails: [] },
        awaited: [],
        feedback: [{ comment: ann, entry, standing: 'owner', isCounting: true, isCurrent: true, isDeciding: true }],
      },
    ],
    unreadable: [{ comment: ben, reason: decision.unreadable[0]?.reason }],
    unreadableLines: [{ line: 2, text: 'docs ben' }],
  });
});

it('reviewersOf() counts stories, by what stands: rejected in one theme is rejected', () => {
  const person = (login: string) => ({ login, avatar: `https://x.test/${login}.png`, profile: `https://x.test/${login}` });
  const by = (login: string, story: string, verdict: 'approved' | 'rejected' | 'comment', editedAt = 1, look = 'a') => ({
    ...person(login),
    editedAt,
    url: 'https://x.test/1',
    body: write({ commit: 'c'.repeat(40), stories: [{ story, look: look.repeat(16), verdict }] }),
  });
  const said = [
    by('ann', 'a__dark', 'approved'),
    by('ann', 'a__light', 'rejected', 2),
    by('ann', 'b__dark', 'rejected', 3),
    by('ann', 'b__dark', 'approved', 4),
    by('ben', 'b__dark', 'comment', 5),
    by('guest', 'b__dark', 'rejected', 6),
    by('ann', 'c__dark', 'rejected', 7),
    by('ann', 'd__dark', 'rejected', 8, 'b'), // on an earlier look
  ];
  const { stories } = forReport(
    decide({
      stories: ['a__dark', 'a__light', 'b__dark', 'c__dark', 'd__dark'].map((key) => ({
        key,
        look: 'a'.repeat(16),
        file: `${key}.stories.tsx`,
      })),
      comments: said,
      codeowners: 'c* @ben\nd* @ben',
      canWrite: new Map([
        ['ann', true],
        ['ben', true],
        ['guest', false],
      ]),
    }),
  );
  const reviewers = reviewersOf(stories, (key) => key.split('__')[0] ?? key);
  assert.deepEqual(reviewers, [
    { ...person('ann'), approved: 1, rejected: 1, uncounted: 1, isCounting: true },
    { ...person('ben'), approved: 0, rejected: 0, uncounted: 0, isCounting: true },
    { ...person('guest'), approved: 0, rejected: 0, uncounted: 1, isCounting: false },
  ]);
  assert.deepEqual(reviewers.map(formatVerdicts), [
    '1 rejected, 1 approved, 1 not counted',
    'no verdict on how it looks now',
    'does not count',
  ]);
  assert.equal(formatVerdicts({ ...person('ann'), approved: 0, rejected: 0, uncounted: 1, isCounting: true }), '1 not counted');
});
