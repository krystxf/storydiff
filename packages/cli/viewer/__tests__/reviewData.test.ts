// The review of the pull request as the viewer reads it from the page, and keeps it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { ReviewData } from '@storydiff/review-data';

import { readReviewData } from '../src/lib/reviewData.ts';
import { initViewer } from '../src/stores/report.ts';
import { getCurrent } from '../src/stores/selectors.ts';
import { viewerStore } from '../src/stores/viewer.ts';

const comment = {
  login: 'ann',
  editedAt: 1_790_000_000_000,
  url: 'https://github.com/acme/app/pull/7#issuecomment-1',
  avatar: 'https://avatars.githubusercontent.com/u/1?v=4',
  profile: 'https://github.com/ann',
};
const DATA: ReviewData = {
  build: { run: 123, attempt: 1, at: 1_790_000_000_001 },
  api: 'https://api.github.com',
  server: 'https://github.com',
  repository: 'acme/app',
  isPrivate: false,
  pullRequest: 7,
  commit: 'c'.repeat(40),
  commentId: 42,
  decision: {
    status: 'failure',
    hasAllComments: true,
    stories: [
      {
        key: 'button__light',
        state: 'rejected',
        rule: 'owners',
        owners: { users: ['ann'], teams: ['acme/web'], emails: ['web@acme.test'] },
        awaited: ['ben'],
        feedback: [
          {
            comment,
            entry: { story: 'button__light', look: 'a'.repeat(16), verdict: 'rejected', message: '<b>no</b>' },
            standing: 'owner',
            isCounting: true,
            isCurrent: true,
            isDeciding: true,
          },
          {
            comment,
            entry: { story: 'button__light', look: 'b'.repeat(16), verdict: 'comment' },
            standing: 'not-owner',
            isCounting: false,
            isCurrent: false,
            isDeciding: false,
          },
        ],
      },
    ],
    unreadable: [{ comment, reason: 'its fence is not closed with ```' }],
    unreadableLines: [{ line: 2, text: 'docs ben' }],
  },
};

const text = JSON.stringify(DATA);
/** DATA with one piece of its JSON written differently. */
const edited = (from: string, to: string): string => {
  assert.ok(text.includes(from), from);
  return text.replace(from, () => to);
};

describe('readReviewData()', () => {
  it('reads all of what the action writes', () => {
    assert.deepEqual(readReviewData(text), { kind: 'data', data: DATA });
  });

  it('finds none in an empty or missing element', () => {
    assert.deepEqual(readReviewData(''), { kind: 'none' });
    assert.deepEqual(readReviewData('\n'), { kind: 'none' });
  });

  it('leaves out what a newer action added', () => {
    assert.deepEqual(readReviewData(edited('"build":{', '"new":1,"build":{"new":1,')), { kind: 'data', data: DATA });
  });

  const bad: [what: string, json: string, where: RegExp][] = [
    ['text that is not JSON', '{"build":', /JSON/],
    ['null', 'null', /Expected object/],
    ['a missing field', edited('"commentId":42,', ''), /at \["commentId"\]/],
    ['a field of another type', edited('"run":123', '"run":"123"'), /at \["build"\]\["run"\]/],
    ['a verdict it does not know', edited('"verdict":"comment"', '"verdict":"maybe"'), /\["feedback"\]\[1\]\["entry"\]\["verdict"\]/],
    ['a script as the profile link', edited(comment.profile, 'javascript:alert(1)'), /\["comment"\]\["profile"\]/],
    ['a script as the comment link', edited(comment.url, 'javascript:alert(1)'), /\["comment"\]\["url"\]/],
    ['a script as the avatar', edited(comment.avatar, 'javascript:alert(1)'), /\["comment"\]\["avatar"\]/],
    ['a script as the API address', edited(DATA.api, 'javascript:alert(1)'), /at \["api"\]/],
    ['a script as the server address', edited(`"${DATA.server}"`, '"javascript:alert(1)"'), /at \["server"\]/],
  ];
  for (const [what, json, where] of bad) {
    it(`cannot read ${what}, and says where`, () => {
      const result = readReviewData(json);
      assert.equal(result.kind, 'unreadable');
      assert.match(result.kind === 'unreadable' ? result.reason : '', where);
    });
  }
});

describe('the viewer', () => {
  const report: Parameters<typeof initViewer>[0] = {
    meta: { label: '', prLabel: '', prUrl: '', sha: '', generated: '' },
    totals: { changed: 1, added: 0, removed: 0, unchanged: 0 },
    items: [{ key: 'button__light', id: 'button', title: 'Button', name: 'Primary', theme: 'light', status: 'changed' }],
    styles: {},
  };

  it('keeps the review data, readable or not, and opens the report all the same', () => {
    for (const json of [text, 'null', '']) {
      const reviewData = readReviewData(json);
      initViewer(report, reviewData, '');
      assert.deepEqual(viewerStore.get().reviewData, reviewData);
      assert.equal(getCurrent()?.key, 'button__light');
      assert.equal(viewerStore.get().review, null, 'not a local review');
    }
  });
});
