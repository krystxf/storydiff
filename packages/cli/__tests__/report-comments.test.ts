// The comments that hold the report (report-comments.ts): which ones are its own, and how it is cut into them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { GhComment } from '../src/github.ts';
import { paginate, reportComments } from '../src/report-comments.ts';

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

  it('paginate: blocks are never split; parts carry markers and navigation', () => {
    assert.deepEqual(paginate({ head: 'H', blocks: ['a', 'b'], footer: 'F' }, 100), ['HabF']);
    const parts = paginate({ head: 'HEAD\n', blocks: ['x'.repeat(40), 'y'.repeat(40), 'z'.repeat(40)], footer: '\nFOOT' }, 100);
    assert.equal(parts.length, 2);
    assert.ok(parts[0].startsWith('HEAD\n' + 'x'.repeat(40) + 'y'.repeat(40)));
    assert.ok(parts[0].endsWith('<sub>Continued in the next comment (part 2/2).</sub>\n'));
    assert.ok(parts[1]?.startsWith(`<!-- storydiff-bot part=2 -->\n## 🖼️ Storydiff · part 2/2\n\n${'z'.repeat(40)}\nFOOT`));
  });

  it('paginate: a block too long for any comment is left out with a note', () => {
    const parts = paginate({ head: 'H\n', blocks: ['a', 'x'.repeat(500), 'b'], footer: 'F' }, 100);
    assert.ok(parts.every((p) => p.length < 300));
    assert.match(parts.join(''), /A story's section is too long for a GitHub comment \(500 characters\) and is left out/);
    assert.match(parts.at(-1)!, /bF$/);
  });
});
