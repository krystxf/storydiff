// What a report carries of a decision.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import { it } from 'node:test';

import { write } from '../src/review-block.ts';
import { forReport, type ReviewData } from '../src/review-data.ts';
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
