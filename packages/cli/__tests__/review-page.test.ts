// How the page of `storydiff --review` behaves while the reviewer decides: what a button acts on,
// what a key does twice, what happens when a decision cannot be saved.
// The decisions themselves, from run to run, are review.test.ts.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { Page } from 'playwright';
import { ok, reviewSession, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-review-page-');

describe('the page of storydiff --review', () => {
  const { sync, start, text, openAt, setUp, tearDown } = reviewSession(tmp);
  let page: Page;
  let cli: Awaited<ReturnType<typeof start>>;

  before(async () => {
    ({ page } = await setUp());
    page.setDefaultTimeout(10_000);
  });
  beforeEach(async () => {
    ok(sync('--clear-approvals'));
    cli = await start('--review');
    await openAt(cli.url, 'button--primary__dark');
  });
  afterEach(async () => {
    cli.child.kill('SIGTERM');
    await cli.exited;
  });
  after(tearDown);

  it('asks before Approve all, with how many stories that is and how many the filter hides', async () => {
    const dialog = page.locator('#approve-all-dialog');
    await page.locator('#approve-all').click();
    assert.equal(await text('#approve-all-title'), 'Approve all 5 undecided stories?');
    assert.equal(await text('#approve-all-text'), 'Each is approved in every theme.');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'approve-all-keep');
    await page.keyboard.press('v'); // the dialog has the keyboard
    await page.keyboard.press('Escape');
    assert.equal(await dialog.count(), 0);
    assert.equal(await text('#progress-text'), '0 of 5 decided: 0 approved, 0 rejected');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'approve-all', 'focus returns to the button');

    await page.click('#tally button[data-status="changed"]'); // Primary, Card and Switch
    await page.locator('#approve-all').click();
    assert.equal(await text('#approve-all-title'), 'Approve all 5 undecided stories?');
    assert.equal(await text('#approve-all-text'), 'That includes 2 stories the filter hides now. Each is approved in every theme.');
    await page.keyboard.press('Escape');

    // From the command menu it is the same question.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('approve all');
    await page.keyboard.press('Enter');
    await dialog.waitFor();
    assert.equal(await text('#progress-text'), '0 of 5 decided: 0 approved, 0 rejected');
    await page.locator('#approve-all-yes').click();
    assert.equal(await cli.exited, 0);
  });
});
