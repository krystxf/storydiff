// What the tests of evaluate.ts against the API share: the fake GitHub (github.ts), without comments,
// statuses and errors before each test, a report, and a run of the script on it. Not a test file itself.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach } from 'node:test';

import type { Report, ReportItem } from '../scripts/lib.ts';
import { FakeGitHub, run } from './github.ts';
import { tempDir } from './helpers.ts';

export const gh = new FakeGitHub();
before(async () => gh.start());
after(async () => gh.close());
beforeEach(() => {
  gh.comments = [];
  gh.statuses = [];
  gh.me = { login: 'github-actions[bot]', type: 'Bot' };
  gh.graphql = true;
  gh.permissions = { maintainer: 'write' };
  gh.deleteError = 0;
  gh.createsLeft = Infinity;
  gh.commentsError = 0;
  gh.statusError = 0;
});

export const [LOOK_A, LOOK_B] = ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'];
export const item = (over: Partial<ReportItem>): ReportItem => ({
  id: 'ui-button--primary',
  title: 'UI/Button',
  name: 'Primary',
  platform: 'ios',
  theme: 'light',
  key: 'ios__ui-button--primary__light',
  status: 'changed',
  images: { before: 'b.png', after: 'a.png', diff: 'd.png' },
  look: LOOK_A,
  ...over,
});
export const reportOf = (items: ReportItem[]): Report => {
  const totals = { changed: 0, added: 0, removed: 0, unchanged: 0 };
  for (const i of items) totals[i.status]++;
  const imageUrls = Object.fromEntries(
    items.flatMap((i) => Object.values(i.images ?? {})).map((f) => [f, `https://github.example/user-attachments/${f}`]),
  );
  return { totals, items, minPixels: 20, threshold: 0.03, imageUrls };
};

export const dir = tempDir();
const reportFile = path.join(dir, 'report.json');
export const evaluate = async (report: Report | string, env: Record<string, string> = {}, opts = { ok: true }) => {
  fs.writeFileSync(reportFile, typeof report === 'string' ? report : JSON.stringify(report));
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
