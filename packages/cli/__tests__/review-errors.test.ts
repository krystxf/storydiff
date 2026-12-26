/* oxlint-disable typescript/no-unsafe-type-assertion */
// `storydiff --review` when a story cannot be captured: whatever is decided about the others, the
// review does not pass, and the page, the terminal and the JSON name the story.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import type { Page } from 'playwright';

import type { JsonResult } from '../src/run-result.ts';
import { BASE, gitIn, HEAD, ok, tempDir, type FixtureStory } from './helpers.ts';
import { reviewSession } from './review-session.ts';

const tmp = tempDir('storydiff-review-errors-');
const breakCard = (stories: FixtureStory[]): FixtureStory[] => stories.map((s) => (s.id === 'card--default' ? { ...s, broken: true } : s));

describe('storydiff --review with a story that cannot be captured', () => {
  const { app, sync, start, text, progress, openAt, setUp, tearDown } = reviewSession(tmp);
  let page: Page;
  const write = (stories: FixtureStory[]): void =>
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(breakCard(stories), null, 2));

  before(async () => {
    ({ page } = await setUp());
    write(HEAD);
  });
  after(tearDown);

  it('does not pass when every other story is approved, and names the story', async () => {
    const cli = await start('--review', '--json');
    await openAt(cli.url, 'button--primary__dark');
    assert.match(await text('#capture-notice'), /1 story could not be captured.* The review cannot pass until it is\./);
    assert.match(await text('#not-captured'), /UI\/Card › Default \(dark\)\n[^]*Content Security Policy/);
    await page.locator('#approve-all').click();
    await page.locator('#approve-all-yes').click();
    await page.waitForSelector('#review-end');
    assert.equal(await text('#review-end-result'), 'All 4 stories approved, but 1 story could not be captured');
    assert.match(await text('#review-end-errors'), /^UI\/Card › Default/);
    assert.equal(await cli.exited, 1);
    const err = cli.err();
    assert.match(err, /storydiff: all 4 stories approved, but 1 story could not be captured\n/);
    assert.match(err, /\n\nCould not be captured:\n {2}! UI\/Card › Default \(dark, light\)\n {6}.*Content Security Policy/);
    assert.match(err, /\n\nFix the story that could not be captured and run again\. Approved stories stay approved\.\n$/);
    const { review, errors } = JSON.parse(cli.out()) as JsonResult;
    assert.equal(review.result, 'errors');
    assert.equal(review.stories.approved.length, 4);
    assert.deepEqual(review.stories.notCaptured, ['card--default']);
    assert.deepEqual(review.storyCounts, { total: 4, approved: 4, rejected: 0, notReviewed: 0, notCaptured: 1 });
    assert.deepEqual(
      errors.map((e) => e.key),
      ['card--default__dark', 'card--default__light'],
    );
  });

  it('does not pass on the approvals of an earlier run either', () => {
    const r = sync('--review', '--json');
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /storydiff: all 4 stories were already approved, but 1 story could not be captured\n/);
    assert.equal((JSON.parse(r.stdout) as JsonResult).review.result, 'errors');
  });

  it('does not say that there is nothing to review when it is the only story that differs', () => {
    write(BASE);
    const r = sync('--review');
    assert.equal(r.status, 1, r.stdout);
    assert.doesNotMatch(r.stdout + r.stderr, /Nothing to review/);
    assert.match(
      r.stderr,
      /storydiff: no story changed, but 1 story could not be captured\n\nCould not be captured:\n {2}! UI\/Card › Default/,
    );
    write(HEAD);
  });

  it('prints its name and the error without control characters', () => {
    // No other story changed, so the review ends by itself.
    write(BASE.map((s) => (s.id === 'card--default' ? { ...s, name: 'Def\u001b[31mault\u001b]0;owned\u0007\n\u202eAll passed' } : s)));
    const plain = sync('--json');
    const review = sync('--review');
    const name = 'UI/Card › Default All passed';
    assert.ok(plain.stderr.includes(`\n  ✗ ${name} [dark], in your working tree: `), plain.stderr);
    assert.ok(review.stderr.includes(`\nCould not be captured:\n  ! ${name} (dark, light)\n`), review.stderr);
    // oxlint-disable-next-line no-control-regex -- none may be left.
    const control = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e]/;
    for (const { stderr } of [plain, review]) assert.doesNotMatch(stderr, control, JSON.stringify(stderr));
    // oxlint-disable-next-line no-control-regex -- line breaks and tabs are the error's own.
    for (const e of (JSON.parse(plain.stdout) as JsonResult).errors) assert.doesNotMatch(e.error, /\u001b/);
    write(HEAD);
  });

  it('is rejected or incomplete as ever when the reviewer says so', async () => {
    ok(sync('--clear-approvals'));
    const cli = await start('--review', '--json');
    await openAt(cli.url, 'button--primary__dark');
    await page.keyboard.press('v');
    await progress('1 of 4 decided: 1 approved, 0 rejected');
    await page.locator('#submit-review').click();
    await page.locator('#submit-yes').click();
    await page.waitForSelector('#review-end');
    assert.match(
      await text('#review-end-result'),
      /^Review submitted: 1 approved, 0 rejected, 3 not reviewed\. 1 story could not be captured$/,
    );
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Could not be captured:\n {2}! UI\/Card › Default/);
    const { review } = JSON.parse(cli.out()) as JsonResult;
    assert.deepEqual([review.result, review.storyCounts.notCaptured], ['incomplete', 1]);
  });

  it('does not ask to fix a story that fails only on the base', () => {
    write(BASE);
    ok(gitIn(app)('commit', '-qam', 'a broken card'));
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(BASE, null, 2));
    const r = sync('--review');
    assert.equal(r.status, 1, r.stdout);
    assert.match(
      r.stderr,
      /\n\nOnly the base fails to show the story that could not be captured, so there is nothing to fix here: the review can pass once the base has the fix\.\n$/,
    );
  });

  it('passes when a story that throws only on the base is approved, compared with its error screen', async () => {
    const stories = path.join(app, 'stories.json');
    fs.writeFileSync(stories, JSON.stringify(BASE.map((s) => (s.id === 'card--default' ? { ...s, throws: 'No theme' } : s))));
    ok(gitIn(app)('commit', '-qam', 'a card that throws'));
    fs.writeFileSync(stories, JSON.stringify(BASE));
    const cli = await start('--review', '--json');
    await openAt(cli.url, 'card--default__light');
    // A screenshot of the whole page: the snapshot of a story that threw would be empty.
    assert.equal(
      await page.locator('#stage img.layer-before').evaluate((el) => (el instanceof HTMLImageElement ? el.naturalWidth : 0)),
      2560,
    );
    await page.locator('#approve-all').click();
    await page.locator('#approve-all-yes').click();
    assert.equal(await cli.exited, 0, cli.err());
    const { totals, errors, review } = JSON.parse(cli.out()) as JsonResult;
    assert.deepEqual([totals.changed, errors, review.result], [2, [], 'approved']);
  });
});
