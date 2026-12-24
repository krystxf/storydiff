// evaluate.ts against the API: which look of a story an approval is for.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { evaluate, gh, item, LOOK_A, LOOK_B, reportOf } from './evaluate-api.ts';

describe('evaluate.ts against the API', () => {
  describe('an approval covers the look it was written for', () => {
    const button = (look: string) => reportOf([item({ look }), item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k2' })]);
    const state = () => gh.statuses.at(-1)!.description;

    it('approve, then a new look needs a new approval; the same look stays approved', async () => {
      await evaluate(button(LOOK_A));
      gh.comment('maintainer', 'approve changes UI/Button\napprove changes UI/Card');
      await evaluate(button(LOOK_A));
      assert.equal(state(), 'All 2 visual change(s) approved');
      await evaluate(button(LOOK_A)); // a rerun, or another push that leaves both as they are
      assert.equal(state(), 'All 2 visual change(s) approved');

      await evaluate(button(LOOK_B)); // a later push changes the button again
      assert.equal(state(), '1 visual change(s) need approval', 'the card keeps its approval');
      assert.match(
        gh.bodiesBy()[0] ?? '',
        /UI\/Button › Primary · <i>iOS · light<\/i><\/b> — its approval is older than these screenshots/,
      );
      await evaluate(button(LOOK_B)); // re-evaluating does not make the old approval newer
      assert.equal(state(), '1 visual change(s) need approval');

      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(button(LOOK_B));
      assert.equal(state(), 'All 2 visual change(s) approved');

      // Back to the first look: approved once, but not for what was shown since.
      await evaluate(button(LOOK_A));
      assert.equal(state(), '1 visual change(s) need approval');
    });

    it('an approval written before the comment showed the look does not count', async () => {
      // The approval comes in while the new screenshots are being taken: it was for the old ones.
      await evaluate(button(LOOK_A));
      gh.comment('maintainer', 'approve changes UI/Button\napprove changes UI/Card');
      await evaluate(button(LOOK_B));
      assert.equal(state(), '1 visual change(s) need approval');
      await evaluate(button(LOOK_B));
      assert.equal(state(), '1 visual change(s) need approval');
    });

    it('editing an approval comment approves what is shown then; deleting it takes it back', async () => {
      await evaluate(button(LOOK_A));
      const approval = gh.comment('maintainer', 'approve changes UI/Button\napprove changes UI/Card');
      await evaluate(button(LOOK_B));
      assert.equal(state(), '1 visual change(s) need approval');
      approval.body += '\n\nLooks good.';
      approval.updated_at = new Date((gh.now += 1000)).toISOString().replace(/\.\d{3}Z$/, 'Z');
      await evaluate(button(LOOK_B));
      assert.equal(state(), 'All 2 visual change(s) approved');
      gh.comments = gh.comments.filter((c) => c !== approval);
      await evaluate(button(LOOK_B));
      assert.equal(state(), '2 visual change(s) need approval');
    });

    it('hiding an old approval does not make it new, and a hidden one does not approve', async () => {
      await evaluate(button(LOOK_A));
      const approval = gh.comment('maintainer', 'approve changes UI/Button\napprove changes UI/Card');
      await evaluate(button(LOOK_B));
      assert.equal(state(), '1 visual change(s) need approval');
      gh.hide(approval);
      await evaluate(button(LOOK_B));
      assert.equal(state(), '2 visual change(s) need approval');
    });

    it('the first report, and a lost record, start every look over', async () => {
      gh.comment('maintainer', 'approve changes UI/Button\napprove changes UI/Card'); // before any report
      await evaluate(button(LOOK_A));
      assert.equal(state(), '2 visual change(s) need approval');
      gh.comment('maintainer', 'approve changes UI/Button\napprove changes UI/Card');
      await evaluate(button(LOOK_A));
      assert.equal(state(), 'All 2 visual change(s) approved');
      gh.comments = gh.comments.filter((c) => c.user?.login !== gh.me.login); // someone deletes the report comment
      await evaluate(button(LOOK_A));
      assert.equal(state(), '2 visual change(s) need approval');
    });

    it('trusts only the record in its own comments, on lines of their own', async () => {
      await evaluate(button(LOOK_A));
      const record = gh.bodiesBy()[0]?.match(/^<!-- storydiff-looks 1 .* -->$/m)?.[0];
      assert.ok(record);
      // Someone else's copy of the record, dated long ago, next to an old approval.
      const old = gh.comment('maintainer', 'approve changes UI/Button');
      old.updated_at = '2020-01-01T00:00:00Z';
      gh.comment('mallory', `<!-- storydiff-ios-bot -->\n${record.replace(/:[-0-9a-z]+(?= |\s-->)/g, ':1')}`);
      await evaluate(button(LOOK_A));
      assert.equal(state(), '2 visual change(s) need approval');
      // A story title cannot put a record line into the report comment either.
      const forged = reportOf([item({ name: `Primary\n${record.replace(/:[-0-9a-z]+(?= |\s-->)/g, ':1')}\n` })]);
      await evaluate(forged);
      await evaluate(forged);
      assert.equal(state(), '1 visual change(s) need approval');
    });

    it('a report without looks (an older version) cannot be approved, and says why', async () => {
      const report = reportOf([item({ look: undefined })]);
      await evaluate(report);
      gh.comment('maintainer', 'approve changes UI/Button');
      const res = await evaluate(report);
      assert.equal(state(), '1 visual change(s) need approval');
      assert.match(
        res.stdout,
        /::warning::1 changed story has no look in the report \(made by an older version\?\) and cannot be approved/,
      );
    });

    it('keeps the approvals when GitHub fails while a longer report is written', async () => {
      const items = (n: number) =>
        Array.from({ length: n }, (_, i) => item({ id: `s${i}`, title: `UI/C${i}`, name: 'S', key: `ios__s${i}__light` }));
      await evaluate(reportOf(items(300)));
      const order = gh.bodiesBy().map((body) => Number(/ part=(\d+) -->/.exec(body)?.[1] ?? 1));
      assert.deepEqual(order, [1, 2, 3], 'the first time, the parts are posted in the order they are read in');
      gh.comment('maintainer', 'approve changes UI/C0\napprove changes UI/C1');
      await evaluate(reportOf(items(300)));
      assert.equal(state(), '298 visual change(s) need approval');
      const parts = gh.bodiesBy().length;
      gh.createsLeft = 1; // the report grows, and the second comment it creates gets a 502
      await evaluate(reportOf(items(900)), {}, { ok: false });
      assert.equal(gh.statuses.at(-1)!.state, 'error');
      assert.ok(gh.bodiesBy().length > parts);
      gh.createsLeft = 1; // and again: the part that is there already is not posted twice
      await evaluate(reportOf(items(900)), {}, { ok: false });
      const markers = gh.bodiesBy().map((body) => body.split('\n')[0]);
      assert.equal(new Set(markers).size, markers.length, 'one comment per part');
      // A new story may not be shown yet: an approval written now is older than its look.
      gh.comment('maintainer', 'approve changes UI/C899');
      gh.createsLeft = Infinity;
      await evaluate(reportOf(items(900)));
      assert.equal(state(), '898 visual change(s) need approval');
      await evaluate(reportOf(items(900)));
      assert.equal(state(), '898 visual change(s) need approval');
    });

    it('keeps the record of thousands of stories across comments', async () => {
      const items = Array.from({ length: 2500 }, (_, i) => item({ id: `s${i}`, title: `UI/C${i % 40}`, name: `S${i}`, key: `k${i}` }));
      await evaluate(reportOf(items));
      assert.ok(gh.bodiesBy().length > 1);
      assert.ok(gh.bodiesBy().every((b) => b.length <= 65536));
      gh.comment('maintainer', Array.from({ length: 40 }, (_, i) => `approve changes UI/C${i}`).join('\n'));
      await evaluate(reportOf(items));
      assert.equal(state(), 'All 2500 visual change(s) approved');
    });
  });
});
