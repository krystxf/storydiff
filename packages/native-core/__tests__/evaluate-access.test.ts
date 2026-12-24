// evaluate.ts against the API: whose approvals count.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { evaluate, gh, item, reportOf } from './evaluate-api.ts';

describe('evaluate.ts against the API', () => {
  it('counts only the approvals of people with write access, asking once per person who names a changed story', async () => {
    const report = reportOf([
      item({}),
      item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k2' }),
      item({ id: 'chip', title: 'UI/Chip', name: 'Default', key: 'k3' }),
    ]);
    gh.permissions = { reader: 'read', admin: 'admin' };
    await evaluate(report);
    gh.comment('reader', 'approve changes UI/Button\napprove changes UI/Card');
    gh.comment('stranger', 'approve changes UI/Button');
    gh.comment('admin', 'approve changes UI/Chip');
    gh.comment('reader', 'approve changes UI/Chip');
    gh.comment('bystander', 'approve changes UI/Gone\napprove changes UI/Button › Other'); // no changed story
    gh.sent = [];
    const res = await evaluate(report);
    assert.equal(gh.statuses.at(-1)!.description, '2 visual change(s) need approval');
    const asked = gh.sent.filter((r) => r.path.endsWith('/permission')).map((r) => r.path.split('/').at(-2));
    assert.deepEqual(asked.sort(), ['admin', 'reader', 'stranger']);
    assert.match(res.stdout, /Ignoring the approvals of reader: read access to o\/r; approving needs write access\./);
    assert.match(res.stdout, /Ignoring the approvals of stranger: not a collaborator of o\/r\./);

    // Access given (maintain shows as write) or taken away counts from the next evaluation.
    gh.permissions = { reader: 'write', admin: 'read' };
    await evaluate(report);
    assert.equal(gh.statuses.at(-1)!.description, 'All 3 visual change(s) approved');
  });

  describe('GitHub does not say who has access', () => {
    const report = reportOf([item({})]);
    const approve = async () => {
      gh.permissions = { maintainer: 'write' };
      await evaluate(report);
      gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(report);
      assert.equal(gh.statuses.at(-1)!.state, 'success');
    };

    for (const [name, answer] of Object.entries({
      'a server error': 502,
      'a rate limit': 429,
      'a rate limit that is a 403': { status: 403, body: { message: 'You have exceeded a secondary rate limit.' } },
      'a 403 without a known reason': 403,
      'an answer without a permission': { status: 200, body: {} },
      'a permission that is not a string': { status: 200, body: { permission: ['admin'] } },
    })) {
      it(`${name} is an error, not a missing approval`, async () => {
        await approve();
        gh.permissions = { maintainer: answer };
        const res = await evaluate(report, {}, { ok: false });
        assert.equal(res.code, 1);
        assert.equal(gh.statuses.at(-1)!.state, 'error');
        assert.match(
          gh.statuses.at(-1)!.description,
          /^GET .*\/maintainer\/permission(?: -> |: the answer cannot be read: )|^GitHub's answer has no permission$/,
        );
        gh.permissions = { maintainer: 'write' };
        await evaluate(report);
        assert.equal(gh.statuses.at(-1)!.state, 'success', 'the next run decides again');
      });
    }

    for (const message of ['Must have push access to view collaborator permission.', 'Resource not accessible by integration']) {
      it(`a token that may not ask approves nothing: ${message}`, async () => {
        await approve();
        gh.permissions = { maintainer: { status: 403, body: { message } } };
        const res = await evaluate(report);
        assert.equal(gh.statuses.at(-1)!.description, '1 visual change(s) need approval');
        assert.match(res.stdout, /Ignoring the approvals of maintainer: cannot check their access to o\/r \(GET .* -> 403/);
      });
    }
  });
});
