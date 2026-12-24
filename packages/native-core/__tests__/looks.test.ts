import assert from 'node:assert/strict';
import { test } from 'node:test';

import { approvalCheck, norm } from '../scripts/approvals.ts';
import { looksBlocks, nextLooks, readLooks } from '../scripts/looks.ts';
import type { GhComment } from '../scripts/report-comments.ts';
import { comment, item, m } from './comments.ts';

test('looks: the record round-trips, keeps the time of a look it knows, and starts a new one over', () => {
  const at = (iso: string) => Date.parse(iso);
  const own = (body: string, updated = '2026-06-01T12:00:00Z'): GhComment => comment(`${m.marker}\n${body}`, { updated_at: updated });
  const a = item({ look: 'aaaaaaaaaaaaaaaa' });
  const card = item({ title: 'UI/Card', name: 'Default', key: 'k2', look: 'cccccccccccccccc' });
  // The first report: no record, so nothing is known yet.
  let looks = nextLooks(readLooks([]), [a, card, item({ key: 'k3', status: 'added' }), item({ key: 'k4', look: 'not a look' })]);
  assert.deepEqual(
    [...looks.values()],
    [
      { look: 'aaaaaaaaaaaaaaaa', since: undefined },
      { look: 'cccccccccccccccc', since: undefined },
    ],
  );
  // Written to a comment at 12:00:00: a new look's time is when that comment was written.
  const written = own(looksBlocks(looks).join(''));
  looks = readLooks([written]);
  assert.deepEqual(
    [...looks.values()].map((l) => l.since),
    [at('2026-06-01T12:00:00Z'), at('2026-06-01T12:00:00Z')],
  );
  // Written again later: the times stay, whatever the comment's own time.
  const again = own(looksBlocks(nextLooks(looks, [a, card])).join(''), '2026-06-02T08:00:00Z');
  looks = readLooks([again]);
  assert.deepEqual(
    [...looks.values()].map((l) => l.since),
    [at('2026-06-01T12:00:00Z'), at('2026-06-01T12:00:00Z')],
  );
  // The button changes: its time starts over; the card keeps its own.
  const b = { ...a, look: 'bbbbbbbbbbbbbbbb' };
  const next = nextLooks(looks, [b, card]);
  assert.deepEqual(
    [...next.values()].map((l) => l.since),
    [undefined, at('2026-06-01T12:00:00Z')],
  );

  // Approvals: only after the look's time, by a story's component or its own name.
  const approval = (target: string, iso: string) => ({ login: 'dev', target: norm(target), at: at(iso) });
  const check = approvalCheck(
    [approval('UI/Button', '2026-06-01T12:00:00Z'), approval('UI/Card › Default', '2026-06-01T12:00:01Z')],
    looks,
  );
  assert.equal(check.isApproved(a), false, 'written in the same second as the comment: not after it');
  assert.equal(check.wasApproved?.(a), true);
  assert.equal(check.isApproved(card), true);
  const edited = [approval('UI/Button', '2026-06-01T12:00:01Z'), approval('UI/Button', '2026-05-31T12:00:00Z')];
  assert.equal(approvalCheck(edited, looks).isApproved(a), true, 'an earlier comment, edited after a later one was written');
  assert.equal(approvalCheck([approval('UI/Button', '2026-06-01T12:00:01Z')], next).isApproved(b), false, 'a new look');
});

test('looks: only whole record lines count; a story recorded twice keeps its later time; lines stay short', () => {
  const story = (n: number) => item({ key: `k${n}`, look: 'aaaaaaaaaaaaaaaa' });
  const lines = looksBlocks(nextLooks(new Map(), [story(1)]));
  const [, entry = ''] = lines[0]?.match(/ ([0-9a-f]{12}:[0-9a-f]{16}):- /) ?? [];
  const read = (body: string) => readLooks([comment(body, { updated_at: '2026-06-01T12:00:00Z' })]);
  assert.equal(read(`x <!-- storydiff-looks 1 ${entry}:1 -->`).size, 0, 'not at the start of a line');
  assert.equal(read(`<!-- storydiff-looks 1 ${entry}:1 --> x`).size, 0, 'not the whole line');
  assert.equal(read(`<!-- storydiff-looks 1 ${entry}:1 zz:1 -->`).size, 1, 'a malformed entry is skipped');
  const twice = (a: string, b: string) => [...read(`<!-- storydiff-looks 1 ${a} -->\n<!-- storydiff-looks 1 ${b} -->`).values()];
  const look = 'aaaaaaaaaaaaaaaa';
  assert.deepEqual(twice(`${entry}:1`, `${entry}:2`), [{ look, since: 2000 }], 'twice: the later time');
  assert.deepEqual(twice(`${entry}:2`, `${entry}:1`), [{ look, since: 2000 }], 'in either order');
  const other = entry.replace(look, 'bbbbbbbbbbbbbbbb');
  assert.deepEqual(twice(`${entry}:1`, `${other}:2`), [], 'twice with two looks: dropped');
  assert.deepEqual(twice(`${entry}:1 ${other}:2`, `${entry}:3`), [], 'also when the first look comes back');
  const record = (n: number) =>
    looksBlocks(
      nextLooks(
        new Map(),
        Array.from({ length: n }, (_, k) => story(k)),
      ),
    );
  assert.equal(record(1600).length, 1, 'in one line, a write that fails between two comments cannot lose a half');
  const many = record(2000);
  assert.ok(many.length > 1 && many.every((l) => l.length <= 60000 + 40));
  assert.equal(readLooks([comment(many.join(''), { updated_at: '2026-06-01T12:00:00Z' })]).size, 2000);
});
