// The comment that holds the report (report-comments.ts): which ones are the action's own.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { GhComment } from '../src/github.ts';
import { reportComments } from '../src/report-comments.ts';

const user = (login: string, type = 'User'): NonNullable<GhComment['user']> => ({
  type,
  login,
  avatar_url: `https://avatars.example/${login}`,
  html_url: `https://github.example/${login}`,
});
const comment = (body: string, extra: Partial<GhComment> = {}): GhComment => ({
  id: 1,
  body,
  html_url: '',
  user: user('dev'),
  ...extra,
});

describe('evaluate.ts: the pure half', () => {
  it("reportComments: the token's own marked comments, part 1 first, the legacy marker too", () => {
    const own = user('github-actions[bot]', 'Bot');
    const found = reportComments(
      [
        comment('<!-- storydiff-bot part=2 -->\nsecond', { id: 2, user: own }),
        comment('<!-- visual-regression-bot -->\nfirst, from v2.3.0', { id: 1, user: own }),
        comment('<!-- storydiff-bot -->\nspoofed', { id: 3 }),
        comment('<!-- storydiff-bot part=99 -->\nspoofed', { id: 4 }),
        comment("<!-- storydiff-ios-bot -->\niOS's", { id: 5, user: own }),
        comment('hello', { id: 6, user: own }),
      ],
      'GitHub-Actions[bot]',
    );
    assert.deepEqual(
      found.map((c) => c.id),
      [1, 2],
    );
  });
});
