// evaluate.ts against the API: the report's own comments among all those of the pull request.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FORK_NOTE } from '../scripts/comment.ts';
import { evaluate, gh, item, reportOf } from './evaluate-api.ts';

describe('evaluate.ts against the API', () => {
  it('writes one sticky comment, updates it in place, and sets the status', async () => {
    const report = reportOf([item({})]);
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1);
    assert.match(gh.bodiesBy()[0] ?? '', /^<!-- storydiff-ios-bot -->\n## 🍎 Storydiff · SwiftUI\n/);
    assert.deepEqual(
      gh.statuses.map((s) => [s.sha, s.state, s.context, s.description]),
      [['abcdef1234', 'failure', 'storydiff-ios', '1 visual change(s) need approval']],
    );
    gh.comment('maintainer', 'approve changes UI/Button');
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1, 'the same comment, updated');
    assert.match(gh.bodiesBy()[0] ?? '', /✅ All 1 visual change approved\./);
    assert.equal(gh.statuses.at(-1)!.state, 'success');
  });

  it('leaves a report comment that has not changed as it is', async () => {
    const report = reportOf([item({})]);
    await evaluate(report); // writes the comment, with the new look's time still to come
    await evaluate(report); // writes the time down
    const own = gh.comments.find((c) => c.user?.login === gh.me.login)!;
    const written = own.updated_at;
    gh.sent = [];
    await evaluate(report);
    await evaluate(report);
    assert.deepEqual(
      gh.sent.filter((r) => r.method !== 'GET' && r.path !== '/graphql').map((r) => r.method),
      ['POST', 'POST'],
      'two statuses, and no edit',
    );
    assert.equal(own.updated_at, written);
  });

  it('continues a long report in more comments, and deletes the parts it no longer needs', async () => {
    const many = Array.from({ length: 400 }, (_, i) => item({ id: `s${i}`, name: `Story ${i}`, key: `k${i}` }));
    await evaluate(reportOf(many));
    const parts = gh.bodiesBy();
    assert.ok(parts.length > 1);
    assert.ok(parts.every((b) => b.length <= 65536));
    await evaluate(reportOf([item({})]));
    assert.equal(gh.bodiesBy().length, 1);
  });

  it("updates only the token's own report comments: a copied marker is someone else's comment", async () => {
    const report = reportOf([item({})]);
    const spoof = gh.comment('mallory', '<!-- storydiff-ios-bot -->\n## 🍎 Storydiff · SwiftUI\n\n✅ All approved');
    const part = gh.comment('mallory', '<!-- storydiff-ios-bot part=99 -->\nmine');
    await evaluate(report);
    assert.equal(spoof.body?.endsWith('✅ All approved'), true, 'not rewritten');
    assert.ok(gh.comments.includes(part), 'not deleted');
    assert.equal(gh.bodiesBy().length, 1, 'a report comment of its own');
    assert.ok(!gh.sent.some((r) => r.method !== 'GET' && r.path.endsWith(`/comments/${spoof.id}`)));
    assert.ok(!gh.sent.some((r) => r.path.endsWith(`/comments/${part.id}`)));
  });

  it('knows its own account: a user token, a GitHub App token, the workflow token', async () => {
    const report = reportOf([item({})]);
    // A user's token (PAT): GET /user.
    gh.me = { login: 'Release-Bot-User', type: 'User' };
    await evaluate(report);
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1);
    // A GitHub App's token: GET /user refuses it, GraphQL's viewer names the app.
    gh.comments = [];
    gh.me = { login: 'my-app[bot]', type: 'Bot' };
    await evaluate(report);
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1);
    // The workflow token: the action says so, and no request is needed.
    gh.comments = [];
    gh.me = { login: 'github-actions[bot]', type: 'Bot' };
    gh.graphql = false;
    await evaluate(report, { STORYDIFF_DEFAULT_TOKEN: 'true' });
    gh.sent = [];
    await evaluate(report, { STORYDIFF_DEFAULT_TOKEN: 'true' });
    assert.equal(gh.bodiesBy().length, 1);
    assert.ok(!gh.sent.some((r) => r.path === '/user' || r.path === '/graphql'));
  });

  it('stops when it cannot tell whose comments are its own', async () => {
    gh.graphql = false;
    const res = await evaluate(reportOf([item({})]), {}, { ok: false });
    assert.notEqual(res.code, 0);
    assert.match(res.stderr, /Cannot tell which account github-token belongs to/);
    assert.equal(gh.comments.length, 0);
    assert.deepEqual(
      gh.statuses.map((s) => s.state),
      ['error'],
    );
  });

  it('reads every page of comments: the report and the approvals can be anywhere', async () => {
    const report = reportOf([item({})]);
    for (let i = 0; i < 150; i++) gh.comment('chatter', `comment ${i}`);
    await evaluate(report);
    for (let i = 0; i < 150; i++) gh.comment('chatter', `comment ${i}`);
    gh.comment('maintainer', 'approve changes UI/Button');
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1, 'found on page 2, updated');
    assert.equal(gh.statuses.at(-1)!.state, 'success', 'the approval on page 4 counts');
  });

  it('reads 10,000 comments, and stops rather than read only some of more', async () => {
    for (let i = 0; i < 10_000; i++) gh.comment('chatter', 'x');
    await evaluate(reportOf([]));
    assert.deepEqual(
      gh.statuses.map((s) => s.state),
      ['success'],
    );
    const res = await evaluate(reportOf([]), {}, { ok: false }); // its own report is the 10,001st
    assert.notEqual(res.code, 0);
    assert.equal(
      gh.statuses.at(-1)!.description,
      '#1 has more than 10000 comments: too many to read them all. Delete some, or open a new pull request.',
    );
    assert.equal(gh.statuses.at(-1)!.state, 'error');
  });

  it('warns in the comment when the pull request comes from a fork', async () => {
    const report = reportOf([item({})]);
    await evaluate(report);
    assert.equal(gh.bodiesBy()[0]?.includes(FORK_NOTE), false);
    await evaluate(report, { STORYDIFF_FORK: '1' });
    assert.equal(gh.bodiesBy()[0]?.includes(FORK_NOTE), true);
    assert.match(gh.bodiesBy()[0] ?? '', /^> \[!WARNING\]\n> This pull request comes from a fork\./m);
  });
});
