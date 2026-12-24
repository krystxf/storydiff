/* oxlint-disable typescript/no-unsafe-member-access, typescript/no-unsafe-type-assertion */
// What `storydiff` and `storydiff --review` print when they are done: one JSON object on stdout with
// --json, and on stderr what was rejected, what is still to review and the line that says how to finish.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import type { Page } from 'playwright';

import { ok, tempDir } from './helpers.ts';
import { reviewSession } from './review-session.ts';

const tmp = tempDir('storydiff-review-output-');

type Json = {
  version: number;
  base: string;
  report: string;
  reportJson: string;
  totals: Record<string, number>;
  changes: { key: string; title: string; name: string; theme: string; status: string; images: Record<string, string | undefined> }[];
  a11y?: {
    stories: number;
    violations: number;
    new: number;
    issues: { key: string; rule: string; isNew: boolean; targets: string[]; helpUrl: string }[];
  };
  review: {
    result: string;
    approved: string[];
    rejected: { key: string; title: string; name: string; theme: string; reason: string }[];
    notReviewed: string[];
    stories: {
      approved: string[];
      rejected: { id: string; title: string; name: string; themes: string[]; reason: string }[];
      notReviewed: string[];
      notCaptured: string[];
    };
    storyCounts: { total: number; approved: number; rejected: number; notReviewed: number; notCaptured: number };
  };
};

describe('storydiff --review', () => {
  const { sync, start, text, progress, openAt, setUp, tearDown } = reviewSession(tmp);
  let page: Page;

  before(async () => {
    ({ page } = await setUp());
  });
  after(tearDown);

  it('prints one JSON object on stdout with --json, for a plain run', () => {
    const plain = ok(sync('--json'));
    const j = JSON.parse(plain.stdout) as Json; // stdout is the JSON and nothing else
    assert.equal(plain.stdout.trim().split('\n').length, 1);
    assert.match(plain.stderr + '', /^$|./); // progress goes to stderr
    assert.ok(plain.stderr.includes('Comparing'));
    assert.equal(j.version, 1);
    assert.match(j.base, /^HEAD@[0-9a-f]{40}$/);
    assert.deepEqual(j.totals, { changed: 5, added: 2, removed: 2, unchanged: 5 });
    assert.equal(j.changes.length, 9);
    assert.ok(fs.existsSync(j.report) && fs.existsSync(j.reportJson));
    for (const c of j.changes) {
      assert.ok(c.key && c.title && c.name && c.theme && c.status);
      for (const f of Object.values(c.images)) if (f) assert.ok(path.isAbsolute(f) && fs.existsSync(f), f);
    }
    assert.ok(
      j.a11y &&
        j.a11y.issues.length > 0 &&
        j.a11y.issues.some((i) => i.isNew) &&
        j.a11y.issues.every((i) => i.rule && i.helpUrl && i.targets.length),
    );
    assert.deepEqual(j.review, {
      result: 'not-run',
      approved: [],
      rejected: [],
      notReviewed: [],
      stories: { approved: [], rejected: [], notReviewed: [], notCaptured: [] },
      storyCounts: { total: 0, approved: 0, rejected: 0, notReviewed: 0, notCaptured: 0 },
    });
    assert.equal(JSON.parse(ok(sync('--json', '--no-a11y')).stdout).a11y, undefined);
  });

  it('prints one JSON object on stdout with --json, for a review with a rejection', async () => {
    ok(sync('--clear-approvals'));
    const cli = await start('--review', '--json');
    await openAt(cli.url, 'button--primary__dark');
    await page.keyboard.press('r');
    await page.keyboard.type('Wrong color.');
    await page.keyboard.press('Control+Enter');
    await progress('1 of 5 decided: 0 approved, 1 rejected');
    await page.locator('#approve-all').click();
    await page.locator('#approve-all-yes').click();
    await progress('5 of 5 decided: 4 approved, 1 rejected');
    await page.locator('#submit-review').click();
    assert.equal(await cli.exited, 1);
    const r = JSON.parse(cli.out()) as Json;
    assert.equal(r.review.result, 'rejected');
    // Per capture, as before: the rejected story in both its themes, each with the reason.
    assert.deepEqual(r.review.rejected.map((x) => [x.key, x.title, x.name, x.theme, x.reason]).sort(), [
      ['button--primary__dark', 'UI/Button', 'Primary', 'dark', 'Wrong color.'],
      ['button--primary__light', 'UI/Button', 'Primary', 'light', 'Wrong color.'],
    ]);
    assert.equal(r.review.approved.length, 7);
    assert.deepEqual(r.review.notReviewed, []);
    assert.ok(r.review.rejected.every((x) => r.changes.some((c) => c.key === x.key)));
    // Per story: what the reviewer decided.
    assert.deepEqual(r.review.stories.rejected, [
      { id: 'button--primary', title: 'UI/Button', name: 'Primary', themes: ['dark', 'light'], reason: 'Wrong color.' },
    ]);
    assert.deepEqual([...r.review.stories.approved].sort(), ['card--default', 'legacy--old', 'switch--on', 'tooltip--new']);
    assert.deepEqual(r.review.stories.notReviewed, []);
    assert.deepEqual(r.review.storyCounts, { total: 5, approved: 4, rejected: 1, notReviewed: 0, notCaptured: 0 });
    assert.match(cli.err(), /review submitted: 5 of 5 stories decided \(4 approved, 1 rejected\)/);
    assert.match(cli.err(), /Rejected:\n {2}✗ UI\/Button › Primary \(dark, light\)\n {6}Wrong color\.\n/);
    assert.match(cli.err(), /Fix the rejected changes and run again\./);
    ok(sync('--clear-approvals'));
  });

  it('submits a partial review: rejected, not reviewed and approved all come back on stderr', async () => {
    ok(sync('--clear-approvals'));
    const cli = await start('--review');
    await openAt(cli.url, 'button--primary__dark');
    await page.keyboard.press('r');
    await page.keyboard.type('The icon is cut off on the right.');
    await page.keyboard.press('Control+Enter');
    await progress('1 of 5 decided: 0 approved, 1 rejected');
    await page.locator('#approve-all').click();
    await page.locator('#approve-all-yes').click();
    await progress('5 of 5 decided: 4 approved, 1 rejected');
    await page.locator('#withdraw-approval').click(); // the open story was approved: take it back
    await progress('4 of 5 decided: 3 approved, 1 rejected');
    await page.locator('#submit-review').click();
    assert.equal(await text('#submit-text'), '1 story is not reviewed yet. It will be reported as not reviewed.');
    await page.locator('#submit-yes').click();
    assert.equal(await cli.exited, 1);
    const err = cli.err();
    assert.match(
      err,
      /storydiff: review submitted: 4 of 5 stories decided \(3 approved, 1 rejected, 1 not reviewed\)\n\nRejected:\n {2}✗ UI\/Button › Primary \(dark, light\)\n {6}The icon is cut off on the right\.\n\nNot reviewed:\n {2}\? UI\/Card › Default \(dark, light\)\n\nApproved:\n( {2}✓ .+\n){2} {2}✓ .+\n\n/,
    );
    assert.match(
      err,
      /\n\nFix the rejected stories, then run again to finish the review: 1 story was not reviewed\. Approved stories stay approved; rejected and unreviewed ones are asked again\.\n$/,
    );
    await page.waitForSelector('#review-end');
    assert.equal(await text('#review-end-result'), 'Review submitted: 3 approved, 1 rejected, 1 not reviewed');
    console.log(`--- submitted review (stderr) ---\n${err}`);
  });

  it('closes a review submitted with nothing rejected by saying how to finish it', async () => {
    ok(sync('--clear-approvals'));
    const cli = await start('--review', '--json');
    await openAt(cli.url, 'button--primary__dark');
    await page.keyboard.press('v');
    await progress('1 of 5 decided: 1 approved, 0 rejected');
    await page.locator('#submit-review').click();
    assert.equal(await text('#submit-text'), '4 stories are not reviewed yet. They will be reported as not reviewed.');
    await page.locator('#submit-yes').click();
    assert.equal(await cli.exited, 1);
    const err = cli.err();
    assert.match(err, /storydiff: review submitted: 1 of 5 stories decided \(1 approved, 0 rejected, 4 not reviewed\)\n/);
    assert.ok(!err.includes('Fix the rejected'), err);
    assert.match(err, /\n\n4 stories were not reviewed\. Run again to finish: approved stories stay approved\.\n$/);
    const r = JSON.parse(cli.out()) as {
      review: { result: string; notReviewed: string[]; stories: { approved: string[]; notReviewed: string[] }; storyCounts: object };
    };
    assert.equal(r.review.result, 'incomplete');
    assert.equal(r.review.notReviewed.length, 7, 'per capture');
    assert.deepEqual(r.review.stories.approved, ['button--primary']);
    assert.deepEqual([...r.review.stories.notReviewed].sort(), ['card--default', 'legacy--old', 'switch--on', 'tooltip--new']);
    assert.deepEqual(r.review.storyCounts, { total: 5, approved: 1, rejected: 0, notReviewed: 4, notCaptured: 0 });
    ok(sync('--clear-approvals'));
  });
});
