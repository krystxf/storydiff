// The scripts that call GitHub, against a fake API (github.ts).
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Report, ReportItem } from '../scripts/lib.ts';
import { FakeGitHub, run } from './github.ts';
import { tempDir } from './helpers.ts';

let gh: FakeGitHub;
before(async () => (gh = await new FakeGitHub().start()));
after(async () => gh.close());

const item = (over: Partial<ReportItem>): ReportItem => ({
  id: 'ui-button--primary',
  title: 'UI/Button',
  name: 'Primary',
  platform: 'ios',
  theme: 'light',
  key: 'ios__ui-button--primary__light',
  status: 'changed',
  images: { before: 'b.png', after: 'a.png', diff: 'd.png' },
  ...over,
});
const reportOf = (items: ReportItem[]): Report => {
  const totals = { changed: 0, added: 0, removed: 0, unchanged: 0 };
  for (const i of items) totals[i.status]++;
  const imageUrls = Object.fromEntries(
    items.flatMap((i) => Object.values(i.images ?? {})).map((f) => [f, `https://github.example/user-attachments/${f}`]),
  );
  return { totals, items, minPixels: 20, threshold: 0.03, imageUrls };
};

describe('status.ts', () => {
  it('calls the API that GITHUB_API_URL names (GitHub Enterprise Server)', async () => {
    const res = await run(
      'status.ts',
      {
        STORYDIFF_FLAVOR: 'android',
        STATUS_TOKEN: 't',
        GITHUB_REPOSITORY: 'o/r',
        HEAD_SHA: 'abc123',
        GITHUB_API_URL: gh.url,
        GITHUB_SERVER_URL: 'https://ghe.example',
        GITHUB_RUN_ID: '9',
      },
      { cwd: tempDir(), args: ['pending', 'Taking Android screenshots…'] },
    );
    assert.equal(res.code, 0, res.stderr);
    assert.deepEqual(gh.statuses.at(-1), {
      sha: 'abc123',
      state: 'pending',
      context: 'storydiff-android',
      description: 'Taking Android screenshots…',
      target_url: 'https://ghe.example/o/r/actions/runs/9',
    });
  });
});

describe('evaluate.ts against the API', () => {
  const dir = tempDir();
  const reportFile = path.join(dir, 'report.json');
  const evaluate = async (report: Report, env: Record<string, string> = {}, opts = { ok: true }) => {
    fs.writeFileSync(reportFile, JSON.stringify(report));
    const res = await run(
      'evaluate.ts',
      {
        STORYDIFF_FLAVOR: 'ios',
        GITHUB_TOKEN: 't',
        GITHUB_REPOSITORY: 'o/r',
        PR_NUMBER: '1',
        HEAD_SHA: 'abcdef1234',
        GITHUB_API_URL: gh.url,
        REPORT: reportFile,
        ...env,
      },
      { cwd: dir },
    );
    if (opts.ok) assert.equal(res.code, 0, res.stderr);
    return res;
  };
  beforeEach(() => {
    gh.comments = [];
    gh.statuses = [];
    gh.me = { login: 'github-actions[bot]', type: 'Bot' };
    gh.graphql = true;
    gh.permissions = { maintainer: 'write' };
  });

  it('writes one sticky comment, updates it in place, and sets the status', async () => {
    const report = reportOf([item({})]);
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1);
    assert.match(gh.bodiesBy()[0], /^<!-- storydiff-ios-bot -->\n## 🍎 Storydiff · SwiftUI\n/);
    assert.deepEqual(
      gh.statuses.map((s) => [s.sha, s.state, s.context, s.description]),
      [['abcdef1234', 'failure', 'storydiff-ios', '1 visual change(s) need approval']],
    );
    gh.comment('maintainer', 'approve changes UI/Button');
    await evaluate(report);
    assert.equal(gh.bodiesBy().length, 1, 'the same comment, updated');
    assert.match(gh.bodiesBy()[0], /✅ All 1 visual change approved\./);
    assert.equal(gh.statuses.at(-1)!.state, 'success');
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
    assert.equal(spoof.body.endsWith('✅ All approved'), true, 'not rewritten');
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
    assert.equal(gh.statuses.length, 0);
  });

  it('counts only the approvals of people with write access, asking once per person', async () => {
    const report = reportOf([
      item({}),
      item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k2' }),
      item({ id: 'chip', title: 'UI/Chip', name: 'Default', key: 'k3' }),
    ]);
    gh.permissions = { reader: 'read', admin: 'admin', flaky: 500 };
    gh.comment('reader', 'approve changes UI/Button\napprove changes UI/Card');
    gh.comment('stranger', 'approve changes UI/Button');
    gh.comment('flaky', 'approve changes UI/Button');
    gh.comment('admin', 'approve changes UI/Chip');
    gh.comment('reader', 'approve changes UI/Chip');
    gh.sent = [];
    const res = await evaluate(report);
    assert.equal(gh.statuses.at(-1)!.description, '2 visual change(s) need approval');
    const asked = gh.sent.filter((r) => r.path.endsWith('/permission')).map((r) => r.path.split('/').at(-2));
    assert.deepEqual(asked.sort(), ['admin', 'flaky', 'reader', 'stranger']);
    assert.match(res.stdout, /Ignoring the approvals of reader: read access to o\/r; approving needs write access\./);
    assert.match(res.stdout, /Ignoring the approvals of stranger: not a collaborator of o\/r\./);
    assert.match(res.stdout, /Ignoring the approvals of flaky: cannot check their access to o\/r \(GET .* -> 500/);

    // Access given (maintain shows as write) or taken away counts from the next evaluation.
    gh.permissions = { reader: 'write', admin: 'read' };
    await evaluate(report);
    assert.equal(gh.statuses.at(-1)!.description, 'All 3 visual change(s) approved');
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

  it('stops rather than read only some of more than 10,000 comments', async () => {
    for (let i = 0; i < 10_001; i++) gh.comment('chatter', 'x');
    const res = await evaluate(reportOf([item({})]), {}, { ok: false });
    assert.notEqual(res.code, 0);
    assert.match(res.stderr, /#1 has more than 10000 comments: too many to read them all\./);
    assert.equal(gh.statuses.length, 0);
  });
});
