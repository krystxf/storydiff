// What the tests of the approval check (evaluate.ts) share: reports and reviews written by hand, and a pull
// request on a fake GitHub (github.ts) to run the script on. No browser and no Storybook.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach } from 'node:test';

import type { Report, ReportItem } from '../src/report.ts';
import { write, type ReviewEntry } from '../src/review-block.ts';
import { FakeGitHub, run, type FakeUser } from './github.ts';

/** A story as report.json has it once --record-looks has run. */
export type Item = ReportItem & { look?: string };
export const [LOOK_A, LOOK_B] = ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'];
export const item = (over: Partial<Item>): Item => ({
  id: 'ui-button--primary',
  title: 'UI/Button',
  name: 'Primary',
  theme: 'light',
  key: 'ui-button--primary__light',
  status: 'changed',
  images: { before: 'b.png', after: 'a.png', diff: 'd.png' },
  look: LOOK_A,
  ...over,
});
export const reportOf = (items: ReportItem[]) => {
  const totals = { changed: 0, added: 0, removed: 0, unchanged: 0 };
  for (const i of items) totals[i.status]++;
  const imageUrls = Object.fromEntries(
    items.flatMap((i) => Object.values(i.images ?? {})).map((f) => [f, `https://github.example/user-attachments/${f}`]),
  );
  return { totals, items, minPixels: 20, threshold: 0.1, imageUrls } satisfies Report;
};
export const COMMIT = 'c'.repeat(40);
export const entry = (i: Item, verdict: ReviewEntry['verdict'] = 'approved', message?: string): ReviewEntry => ({
  story: i.key,
  look: i.look ?? LOOK_A,
  verdict,
  ...(message !== undefined && { message }),
});

/** A pull request on a fake GitHub for the tests of one file, and evaluate.ts to run on it. Each test starts without comments. */
export function pullRequest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-github-'));
  const gh = new FakeGitHub();
  before(async () => gh.start());
  after(async () => {
    await gh.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const reportFile = path.join(tmp, 'report.json');
  const evaluate = async (
    report: Report | string,
    env: Record<string, string> = {},
    opts: { ok: boolean; args?: string[] } = { ok: true },
  ) => {
    fs.writeFileSync(reportFile, typeof report === 'string' ? report : JSON.stringify(report));
    const res = await run(
      'evaluate.ts',
      {
        GITHUB_TOKEN: 't',
        GITHUB_REPOSITORY: 'o/r',
        PR_NUMBER: '1',
        HEAD_SHA: 'abcdef1234',
        GITHUB_API_URL: gh.url,
        REPORT: reportFile,
        ...env,
      },
      { cwd: tmp, args: opts.args },
    );
    if (opts.ok) assert.equal(res.code, 0, res.stderr);
    return res;
  };
  /** A review comment of these entries, as the report writes it. */
  const review = (who: FakeUser | string, ...entries: ReviewEntry[]) => gh.comment(who, write({ commit: COMMIT, stories: entries }));
  const last = () => [gh.statuses.at(-1)?.state, gh.statuses.at(-1)?.description];
  beforeEach(() => {
    gh.codeowners = undefined;
    gh.canReadFiles = true;
    gh.comments = [];
    gh.statuses = [];
    gh.me = { login: 'github-actions[bot]', type: 'Bot' };
    gh.graphql = true;
    gh.permissions = { maintainer: 'write' };
    gh.deleteError = 0;
    gh.createsLeft = Infinity;
    gh.commentsError = 0;
    gh.afterComments = () => {};
    gh.pageInfo = undefined;
    gh.statusError = 0;
  });
  return { tmp, gh, reportFile, evaluate, review, last };
}
