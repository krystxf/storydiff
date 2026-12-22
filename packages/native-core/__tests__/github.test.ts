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
  const evaluate = async (report: Report, env: Record<string, string> = {}) => {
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
    assert.equal(res.code, 0, res.stderr);
    return res;
  };
  beforeEach(() => {
    gh.comments = [];
    gh.statuses = [];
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
});
