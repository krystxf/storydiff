import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FLAVORS } from '../scripts/platforms.ts';
import { markers, paginate, reportComments } from '../scripts/report-comments.ts';
import { comment, ios, m } from './comments.ts';

test('markers: per flavor', () => {
  assert.equal(m.marker, '<!-- storydiff-ios-bot -->');
  assert.equal(markers(FLAVORS['react-native']).partMarker(2), '<!-- storydiff-rn-bot part=2 -->');
  assert.ok(markers(FLAVORS.android).partRe.test('<!-- storydiff-android-bot part=3 -->\nrest'));
  assert.equal(m.partMarker(1), m.marker);
});

test("reportComments: the token's own marked comments, part 1 first", () => {
  const own = { type: 'Bot', login: 'github-actions[bot]' };
  const found = reportComments(
    [
      comment(`${m.partMarker(2)}\nsecond`, { id: 2, user: own }),
      comment(`${m.marker}\nfirst`, { id: 1, user: own }),
      comment(`${m.marker}\nspoofed`, { id: 3 }),
      comment(`${m.partMarker(99)}\nspoofed`, { id: 4 }),
      comment(`${markers(FLAVORS.android).marker}\nandroid's`, { id: 5, user: own }),
      comment('approve changes UI/Button', { id: 6, user: own }),
    ],
    m,
    'GitHub-Actions[bot]',
  );
  assert.deepEqual(
    found.map((c) => c.id),
    [1, 2],
  );
});

test('paginate: blocks are never split; parts carry markers and navigation', () => {
  const opts = { m, heading: ios.heading, limit: 100 };
  assert.deepEqual(paginate({ head: 'H', blocks: ['a', 'b'], footer: 'F' }, opts), ['HabF']);
  const parts = paginate({ head: 'HEAD\n', blocks: ['x'.repeat(40), 'y'.repeat(40), 'z'.repeat(40)], footer: '\nFOOT' }, opts);
  assert.equal(parts.length, 2);
  assert.ok(parts[0].startsWith('HEAD\n' + 'x'.repeat(40) + 'y'.repeat(40)));
  assert.ok(parts[0].endsWith('<sub>Continued in the next comment (part 2/2).</sub>\n'));
  assert.ok(parts[1]?.startsWith(`${m.partMarker(2)}\n${ios.heading} · part 2/2\n\n${'z'.repeat(40)}\nFOOT`));
});

test('paginate: a block too long for any comment is left out with a note', () => {
  const parts = paginate({ head: 'H\n', blocks: ['a', 'x'.repeat(500), 'b'], footer: 'F' }, { m, heading: ios.heading, limit: 100 });
  assert.ok(parts.every((p) => p.length < 300));
  assert.match(parts.join(''), /A story's section is too long for a GitHub comment \(500 characters\) and is left out/);
  assert.match(parts.at(-1) ?? '', /bF$/);
});
