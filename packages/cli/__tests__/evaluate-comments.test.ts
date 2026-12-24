// How evaluate.ts keeps the comments of the report on the pull request: it finds its own among all the others,
// updates them in place, and deletes what is left over.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FORK_NOTE } from '../src/comment.ts';
import type { Report } from '../src/report.ts';
import { entry, item, pullRequest, reportOf } from './evaluate.ts';

describe('evaluate.ts against the API', () => {
  const { gh, evaluate, review } = pullRequest();

  it('writes one sticky comment, updates it in place, and sets the status', async () => {
    const report = reportOf([item({})]);
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1);
    assert.match(gh.bodiesBy()[0] ?? '', /^<!-- storydiff-bot -->\n## 🖼️ Storydiff\n/);
    assert.deepEqual(
      gh.statuses.map((s) => [s.sha, s.state, s.context, s.description]),
      [['abcdef1234', 'pending', 'storydiff', '1 visual change(s) need approval']],
    );
    review('maintainer', entry(item({})));
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1, 'the same comment, updated');
    assert.match(gh.bodiesBy()[0] ?? '', /✅ All 1 visual change approved\./);
    assert.equal(gh.statuses.at(-1)!.state, 'success');
  });

  it('leaves a report comment that has not changed as it is', async () => {
    const report = reportOf([item({})]);
    await evaluate(report);
    const own = gh.comments.find((c) => c.user.login === gh.me.login)!;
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
    const spoof = gh.comment('mallory', '<!-- storydiff-bot -->\n## 🖼️ Storydiff\n\n✅ All approved');
    const part = gh.comment('mallory', '<!-- storydiff-bot part=99 -->\nmine');
    await evaluate(report);
    assert.ok(spoof.body.endsWith('✅ All approved'), 'not rewritten');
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
    assert.ok(!gh.sent.some((r) => r.path === '/user' || JSON.stringify(r.body)?.includes('viewer')));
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

  it("skips a comment without a body, which GitHub's schema allows", async () => {
    gh.comment('dev', '', { body: undefined });
    await evaluate(reportOf([]));
    assert.equal(gh.statuses.at(-1)!.state, 'success');
  });

  it('reads every page of comments: the report and the reviews can be anywhere', async () => {
    const report = reportOf([item({})]);
    for (let i = 0; i < 150; i++) gh.comment('chatter', `comment ${i}`);
    await evaluate(report);
    for (let i = 0; i < 150; i++) gh.comment('chatter', `comment ${i}`);
    review('maintainer', entry(item({})));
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
    assert.ok(gh.bodiesBy()[0]?.includes(FORK_NOTE));
    assert.match(gh.bodiesBy()[0] ?? '', /^> \[!WARNING\]\n> This pull request comes from a fork\./m);
  });

  describe('two first runs overlapped and both posted the report', () => {
    /** The comments of two runs that both saw no report comment. */
    const postTwice = async (report: Report) => {
      await evaluate(report);
      const first = gh.comments.at(-1)!;
      return [first, gh.comment(gh.me, first.body)] as const;
    };

    it('the later copy of each part is deleted', async () => {
      const report = reportOf([item({})]);
      const [first, second] = await postTwice(report);
      review('maintainer', entry(item({})));
      await evaluate(report);
      assert.equal(gh.statuses.at(-1)!.state, 'success');
      assert.ok(gh.comments.includes(first), 'the first one is updated');
      assert.ok(!gh.comments.includes(second), 'the other is gone');
      await evaluate(report);
      assert.equal(gh.statuses.at(-1)!.state, 'success', 'and it stays approved');
    });

    it('deletes the copies of every part of a long report', async () => {
      const long = reportOf(Array.from({ length: 400 }, (_, i) => item({ id: `s${i}`, name: `Story ${i}`, key: `k${i}` })));
      await evaluate(long);
      const parts = gh.bodiesBy();
      assert.ok(parts.length > 1);
      for (const body of parts) gh.comment(gh.me, body);
      await evaluate(long);
      const markers = gh.bodiesBy().map((b) => b.split('\n')[0]);
      assert.equal(new Set(markers).size, markers.length, 'one comment per part');
    });

    it('a copy that another run deleted first is no error; any other failure ends as an error', async () => {
      const report = reportOf([item({})]);
      await postTwice(report);
      review('maintainer', entry(item({})));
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
      const theirs = gh.comment('mallory', '<!-- storydiff-bot -->\nmine');
      await postTwice(report);
      await evaluate(report);
      assert.ok(gh.comments.includes(theirs));
      assert.equal(gh.bodiesBy().length, 1);
    });
  });
});
