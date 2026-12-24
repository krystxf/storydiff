// evaluate.ts against the API: two runs at once that both posted the report.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Report } from '../scripts/lib.ts';
import { evaluate, gh, item, LOOK_A, LOOK_B, reportOf } from './evaluate-api.ts';

describe('evaluate.ts against the API', () => {
  describe('two first runs overlapped and both posted the report', () => {
    /** The comments of two runs that both saw no report comment. */
    const postTwice = async (first: Report, second = first) => {
      await evaluate(second);
      const later = gh.comments.pop()!;
      await evaluate(first);
      const earlier = gh.comments.at(-1)!;
      return [earlier, gh.comment(gh.me, later.body ?? '')] as const;
    };

    it('an approval after both counts, and the later copy of each part is deleted', async () => {
      const report = reportOf([item({})]);
      const [first, second] = await postTwice(report);
      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(report);
      assert.equal(gh.statuses.at(-1)!.state, 'success');
      assert.ok(gh.comments.includes(first), 'the first one is updated');
      assert.ok(!gh.comments.includes(second), 'the other is gone');
      await evaluate(report);
      assert.equal(gh.statuses.at(-1)!.state, 'success', 'and it stays approved');
    });

    it('an approval between the two copies does not count: the look was shown again after it', async () => {
      const report = reportOf([item({})]);
      const [first, second] = await postTwice(report);
      const approval = gh.comment('maintainer', 'approve changes UI/Button');
      approval.updated_at = second.updated_at;
      assert.ok(Date.parse(first.updated_at) < Date.parse(approval.updated_at));
      await evaluate(report);
      await evaluate(report);
      assert.equal(gh.statuses.at(-1)!.state, 'failure');
    });

    it('copies that show different looks start the look over, then a new approval counts', async () => {
      const [old, head] = [reportOf([item({ look: LOOK_A })]), reportOf([item({ look: LOOK_B })])];
      await postTwice(old, head);
      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(head);
      assert.equal(gh.statuses.at(-1)!.state, 'failure', 'which look it was for is not known');
      assert.equal(gh.bodiesBy().length, 1);
      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(head);
      assert.equal(gh.statuses.at(-1)!.state, 'success');
    });

    it('also when the first copy shows the look of the head already', async () => {
      const [head, other] = [reportOf([item({ look: LOOK_A })]), reportOf([item({ look: LOOK_B })])];
      const [first, second] = await postTwice(head, other);
      await evaluate(head); // it read the comments before the approval below was there
      assert.ok(!gh.comments.includes(first), 'posted again, for a new time');
      const approval = gh.comment('maintainer', 'approve changes UI/Button');
      approval.updated_at = second.updated_at; // written with the other look on screen
      await evaluate(head);
      assert.equal(gh.statuses.at(-1)!.state, 'failure');
      assert.equal(gh.bodiesBy().length, 1);
      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(head);
      assert.equal(gh.statuses.at(-1)!.state, 'success');
    });

    it('deletes the copies of every part of a long report', async () => {
      const long = reportOf(Array.from({ length: 400 }, (_, i) => item({ id: `s${i}`, name: `Story ${i}`, key: `k${i}` })));
      await evaluate(long);
      const parts = gh.bodiesBy();
      assert.ok(parts.length > 1);
      for (const body of parts) gh.comment(gh.me, body);
      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(long);
      assert.equal(gh.statuses.at(-1)!.state, 'success');
      const markers = gh.bodiesBy().map((b) => b.split('\n')[0]);
      assert.equal(new Set(markers).size, markers.length, 'one comment per part');
    });

    it('a copy that another run deleted first is no error; any other failure ends as an error', async () => {
      const report = reportOf([item({})]);
      await postTwice(report);
      gh.comment('maintainer', 'approve changes UI/Button');
      gh.statuses = [];
      gh.deleteError = 500;
      const res = await evaluate(report, {}, { ok: false });
      assert.notEqual(res.code, 0);
      assert.deepEqual(
        gh.statuses.map((s) => s.state),
        ['error'],
      );
      gh.deleteError = 404;
      await evaluate(report);
      assert.equal(gh.statuses.at(-1)!.state, 'success');
    });

    it("leaves other people's comments with the marker alone", async () => {
      const report = reportOf([item({})]);
      const theirs = gh.comment('mallory', '<!-- storydiff-ios-bot -->\nmine');
      await postTwice(report);
      await evaluate(report);
      assert.ok(gh.comments.includes(theirs));
      assert.equal(gh.bodiesBy().length, 1);
    });
  });
});
