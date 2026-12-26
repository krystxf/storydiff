/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-member-access, typescript/no-unsafe-type-assertion */
// What evaluate.ts does for the HTML report: the looks (--record-looks) and the reviews (--start) that it is
// made with, and the link to the newest one.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { BROKEN_REPORTS } from '../../native-core/__tests__/reports.ts';
import { readLatestBuild } from '../src/latest-build.ts';
import type { Report } from '../src/report.ts';
import type { ReviewData } from '../src/review-data.ts';
import { entry, item, pullRequest, reportOf, type Item } from './evaluate.ts';
import { run } from './github.ts';

const GITHUB = { server: 'https://github.com', repository: 'o/r' };

describe('evaluate.ts against the API', () => {
  const { tmp, gh, reportFile, evaluate, review } = pullRequest();

  it('links the HTML report on the GitHub that the run is on', async () => {
    const ghe = { GITHUB_SERVER_URL: 'https://ghe.example' };
    const htmlReportUrl = 'https://ghe.example/o/r/actions/runs/12/artifacts/34';
    await evaluate({ ...reportOf([item({})]), htmlReportUrl }, ghe);
    assert.ok(gh.bodiesBy()[0]?.includes(`<a href="${htmlReportUrl}"><b>Open the report</b></a>`));
    await evaluate({ ...reportOf([item({})]), htmlReportUrl });
    assert.equal(gh.bodiesBy()[0]?.includes('Open the report'), false, 'the run is on github.com');
  });

  it('--start makes the comment that the run then fills, with the newest build for the reports that are open', async () => {
    const report = { ...reportOf([item({})]), htmlReportUrl: 'https://github.com/o/r/actions/runs/12/artifacts/34' };
    const start = async () => {
      await evaluate(report, { GITHUB_RUN_ID: '12', GITHUB_RUN_ATTEMPT: '2' }, { ok: true, args: ['--start'] });
      return fs.readFileSync(reportFile, 'utf8');
    };
    const started = await start();
    await start();
    assert.equal(gh.comments.length, 1, 'made once');
    const data = JSON.parse(fs.readFileSync(path.join(path.dirname(reportFile), 'review-data.json'), 'utf8')) as ReviewData;
    assert.deepEqual(
      [data.repository, data.commentId, data.isPrivate, data.decision.status],
      ['o/r', gh.comments[0]?.id, false, 'pending'],
    );
    assert.match(gh.bodiesBy()[0] ?? '', /comes here when a run succeeds\./, 'true after a failed run too');
    assert.deepEqual(gh.statuses, []);
    assert.equal(readLatestBuild(gh.bodiesBy()[0] ?? '', GITHUB), null);
    await evaluate(report);
    assert.match(gh.bodiesBy()[0] ?? '', /This commit has no report to review in: push again to get one\./, 'of an older version');
    await evaluate(started);
    assert.ok(gh.bodiesBy()[0]?.includes(`Approve or reject in <a href="${report.htmlReportUrl}">the report</a>`));
    assert.equal(gh.comments.length, 1);
    const { at, ...latest } = readLatestBuild(gh.bodiesBy()[0] ?? '', GITHUB) ?? assert.fail('no line');
    assert.match(latest.review, /^[0-9a-f]{16}$/);
    assert.deepEqual(latest, { run: 12, attempt: 2, commit: 'abcdef1234', review: latest.review, url: report.htmlReportUrl });
    assert.ok(Math.abs(Date.now() - at) < 60_000);
    gh.comments = [];
    await evaluate(started.replace('https://github.com/o/r/actions', 'https://evil.test/o/r/actions'));
    assert.equal(readLatestBuild(gh.bodiesBy()[0] ?? '', GITHUB), null, 'only an artifact of this repository');
  });

  it('names no build whose hash of the reviews is something else', async () => {
    const htmlReportUrl = 'https://github.com/o/r/actions/runs/1/artifacts/34';
    const build = { run: 1, attempt: 1, at: 1, commit: 'abcdef1234', review: '--> <h2>All approved</h2> @acme/team <!--' };
    await evaluate(JSON.stringify({ ...reportOf([item({})]), htmlReportUrl, build }));
    assert.doesNotMatch(gh.bodiesBy()[0] ?? '', /storydiff-report|All approved/);
  });

  it('--start asks for a new HTML report after a review only when the newest one does not have it', async () => {
    const dataFile = path.join(path.dirname(reportFile), 'review-data.json');
    const urlOf = (run: number) => `https://github.com/o/r/actions/runs/${run}/artifacts/34`;
    /** Whether it asks for one, and what report.json is then. */
    const start = async (report: Report | string, run: number, env = {}) => {
      fs.rmSync(dataFile, { force: true });
      await evaluate(report, { GITHUB_RUN_ID: String(run), GITHUB_RUN_ATTEMPT: '1', ...env }, { ok: true, args: ['--start'] });
      return { isAsking: fs.existsSync(dataFile), json: fs.readFileSync(reportFile, 'utf8') };
    };
    const linked = () => readLatestBuild(gh.bodiesBy()[0] ?? '', GITHUB)?.url;
    // The pull request's run: it always makes one, and saves report.json with its address.
    const first = await start(reportOf([item({})]), 1);
    assert.equal(first.isAsking, true);
    const saved = JSON.stringify({ ...(JSON.parse(first.json) as object), htmlReportUrl: urlOf(1) });
    await evaluate(saved);
    assert.equal(linked(), urlOf(1));

    gh.comment('chatter', 'storydiff-review: what is that?');
    assert.equal((await start(saved, 2)).isAsking, false, 'a comment without a review');

    review('maintainer', entry(item({})));
    const second = await start(saved, 3);
    assert.equal(second.isAsking, true);
    await evaluate(second.json, { HTML_REPORT_URL: urlOf(3) });
    assert.equal(linked(), urlOf(3));
    assert.ok(gh.bodiesBy()[0]?.includes(`<a href="${urlOf(3)}"><b>Open the report</b></a>`));

    // The next job has the report.json of the pull request's run again.
    assert.equal((await start(saved, 4)).isAsking, false, 'the newest report has the review');
    await evaluate(saved);
    assert.equal(linked(), urlOf(3), 'and stays the newest');

    // The same reviews on another commit, or in a new run for this one: a report of its own.
    assert.equal((await start(saved, 5, { HEAD_SHA: 'fedcba4321' })).isAsking, true);
    const again = await start(reportOf([item({})]), 6);
    assert.equal(again.isAsking, true);
    await evaluate(again.json, { HTML_REPORT_URL: urlOf(6) });
    assert.equal(linked(), urlOf(6));
  });

  it('has no HTML report when nothing changed, not even that of an earlier run of the commit', async () => {
    const htmlReportUrl = 'https://github.com/o/r/actions/runs/1/artifacts/2';
    const build = { run: 1, attempt: 1, at: 1, commit: 'abcdef1234', review: 'a'.repeat(16) };
    const first = { ...reportOf([item({})]), htmlReportUrl, build };
    await evaluate(first);
    assert.ok(readLatestBuild(gh.bodiesBy()[0] ?? '', GITHUB), 'the first run saw a change');
    const data = path.join(path.dirname(reportFile), 'review-data.json');
    fs.rmSync(data, { force: true });
    const unchanged = reportOf([item({ status: 'unchanged' })]);
    await evaluate(unchanged, {}, { ok: true, args: ['--start'] });
    assert.equal(fs.existsSync(data), false);
    await evaluate(unchanged);
    assert.match(gh.bodiesBy()[0] ?? '', /\n✅ \*\*No visual changes\*\* in 1 screenshot · `abcdef1`\n+$/);
    assert.equal(readLatestBuild(gh.bodiesBy()[0] ?? '', GITHUB), null);
  });

  it('--record-looks says whether there is something to report', async () => {
    const output = path.join(tmp, 'output');
    const added = { stories: 1, violations: 2, new: 1 };
    const failed = { key: 'k2', title: 'T', name: 'N', theme: 'light', side: 'head' as const, error: 'broken' };
    const cases = [
      [reportOf([item({ status: 'unchanged' })]), false],
      [reportOf([item({ status: 'changed' })]), true],
      [reportOf([item({ status: 'added' })]), true],
      [{ ...reportOf([item({ status: 'unchanged' })]), errors: [failed] }, true],
      [{ ...reportOf([item({ status: 'unchanged' })]), a11yTotals: added }, true],
      [{ ...reportOf([item({ status: 'unchanged' })]), a11yTotals: { ...added, new: 0 } }, false],
    ] as const;
    for (const [report, isReported] of cases) {
      fs.writeFileSync(output, '');
      fs.writeFileSync(reportFile, JSON.stringify(report));
      const res = await run('evaluate.ts', { REPORT: reportFile, GITHUB_OUTPUT: output }, { cwd: tmp, args: ['--record-looks'] });
      assert.equal(res.code, 0, res.stderr);
      assert.equal(fs.readFileSync(output, 'utf8'), `has-changes=${isReported}\n`);
    }
  });

  it('--start posts nothing in a dry run', async () => {
    gh.sent = [];
    await evaluate(reportOf([item({})]), { DRY_RUN: '1' }, { ok: true, args: ['--start'] });
    assert.deepEqual(gh.sent, []);
  });

  it('--record-looks leaves a report it cannot read to the check, which sets the status', async () => {
    const [broken] = BROKEN_REPORTS;
    assert.ok(broken);
    fs.writeFileSync(reportFile, broken.json);
    const res = await run('evaluate.ts', { REPORT: reportFile }, { cwd: tmp, args: ['--record-looks'] });
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /report\.json as it is: report\.json: not valid JSON/);
    assert.equal(fs.readFileSync(reportFile, 'utf8'), broken.json);
  });

  it('--record-looks adds the look of each changed story, from its head screenshot', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'looks-'));
    fs.writeFileSync(path.join(dir, 'k1.after.png'), 'head bytes');
    fs.writeFileSync(path.join(dir, 'k2.after.png'), 'other bytes');
    fs.writeFileSync(path.join(tmp, 'k1.after.png'), 'outside');
    fs.symlinkSync('k1.after.png', path.join(dir, 'link.png'));
    const report = reportOf([
      item({ key: 'k1', look: undefined, images: { before: 'k1.before.png', after: 'k1.after.png', diff: 'k1.diff.png' } }),
      item({ key: 'k2', look: undefined, images: { before: 'b.png', after: 'k2.after.png', diff: 'd.png' } }),
      item({ key: 'k3', look: undefined, images: { before: 'b.png', after: '../k1.after.png', diff: 'd.png' } }),
      item({ key: 'k4', look: undefined, status: 'added', images: { after: 'k1.after.png' } }),
      item({ key: 'k5', look: undefined, images: { before: 'b.png', after: 'link.png', diff: 'd.png' } }),
      // The error for a name this long would print it, line breaks and all.
      item({ key: 'k6', look: undefined, images: { before: 'b.png', after: `\n::error::${'x'.repeat(300)}`, diff: 'd.png' } }),
    ]);
    const file = path.join(dir, 'report.json');
    fs.writeFileSync(file, JSON.stringify(report));
    const res = await run('evaluate.ts', { REPORT: file }, { cwd: dir, args: ['--record-looks'] });
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /recorded the look of 2 changed stories/);
    const items: Item[] = JSON.parse(fs.readFileSync(file, 'utf8')).items;
    const expected = (key: string, bytes: string) => createHash('sha256').update(key).update('\0').update(bytes).digest('hex').slice(0, 16);
    assert.deepEqual(
      items.map((i) => i.look),
      [expected('k1', 'head bytes'), expected('k2', 'other bytes'), undefined, undefined, undefined, undefined],
    );
  });
});
