/* oxlint-disable typescript/no-unsafe-member-access, typescript/no-unsafe-type-assertion */
// Rejecting in `storydiff --review`: the dialog for the reason, Submit, which ends the review with the
// reasons, and the next run, which asks about the rejected stories again.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, it } from 'node:test';

import type { Browser, Page } from 'playwright';

import { ok, tempDir } from './helpers.ts';
import { reviewSession } from './review-session.ts';

const tmp = tempDir('storydiff-review-reject-');

describe('storydiff --review', () => {
  const { sync, start, approvalsFile, text, openKey, movedFrom, asPrinted, progress, setUp, tearDown } = reviewSession(tmp);
  let browser: Browser;
  let page: Page;

  before(async () => {
    ({ browser, page } = await setUp());
  });
  after(tearDown);

  it('rejects stories one by one in a dialog, and waits for Submit before exiting 1 with the reasons', async () => {
    const cli = await start('--review');
    await page.goto(cli.url);
    const dialog = page.locator('#reject-dialog');

    // First story: Esc leaves it undecided, and focus returns to where it was.
    await page.locator('#reject-story').focus();
    await page.keyboard.press('Enter');
    assert.equal(await dialog.isVisible(), true);
    assert.match(await text('#reject-title'), /^Reject /);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'reject-reason');
    assert.equal(await page.locator('#reject-withdraw').isHidden(), true);
    await page.keyboard.press('Escape');
    assert.equal(await dialog.isHidden(), true);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'reject-story');
    assert.equal(await text('#progress-text'), '0 of 5 decided: 0 approved, 0 rejected');

    // Reject it with a multi-line reason (Ctrl+Enter submits): the next story opens.
    const first = `${asPrinted(await text('#story-title'))} (dark, light)`;
    const firstKey = await openKey();
    await page.keyboard.press('r');
    await page.keyboard.type('The padding is too tight.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Check the left edge.');
    await page.keyboard.press('Control+Enter');
    await movedFrom(firstKey);
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '1 of 5 decided: 0 approved, 1 rejected');
    assert.match(await text('.row[data-rejected] .sub'), /^Rejected · /);

    // Second story: an empty reason is fine, via the button.
    const second = `${asPrinted(await text('#story-title'))} (dark, light)`;
    const secondKey = await openKey();
    await page.locator('#reject-story').click();
    await page.locator('#reject-submit').click();
    await movedFrom(secondKey);
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '2 of 5 decided: 0 approved, 2 rejected');

    // Re-opening a rejected story shows its reason.
    await page.locator(`.row[data-rejected]`).first().click();
    assert.equal(await text('#reject-story span'), 'Rejected');
    await page.keyboard.press('r');
    assert.equal(await page.locator('#reject-reason').inputValue(), 'The padding is too tight.\nCheck the left edge.');
    assert.equal(await page.locator('#reject-withdraw').isVisible(), true);
    await page.keyboard.press('Escape');

    // Something is undecided: Submit asks first, and "Keep reviewing" goes back.
    await page.locator('#submit-review').click();
    assert.equal(await page.locator('#submit-dialog').isVisible(), true);
    assert.equal(await text('#submit-title'), 'Submit review?');
    assert.equal(await text('#submit-text'), '3 stories are not reviewed yet. They will be reported as not reviewed.');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'submit-keep');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#submit-dialog').isHidden(), true);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'submit-review', 'focus returns to the button');

    // Deciding the last undecided story, with rejections among them, does not end the review.
    await page.locator('#approve-all').click();
    assert.equal(await text('#approve-all-title'), 'Approve all 3 undecided stories?');
    await page.locator('#approve-all-yes').click();
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '5 of 5 decided: 3 approved, 2 rejected');
    await page.waitForTimeout(500);
    assert.equal(cli.running(), true, 'waits for Submit');
    await page.locator('#submit-review').click(); // nothing undecided: no question
    assert.equal(await page.locator('#submit-dialog').isHidden(), true);
    assert.equal(await cli.exited, 1, `${cli.out()}\n${cli.err()}`);
    const err = cli.err();
    assert.match(err, /storydiff: review submitted: 5 of 5 stories decided \(3 approved, 2 rejected\)\n/);
    assert.ok(err.includes(`✗ ${first}\n`) && err.includes(`✗ ${second}\n`), err);
    assert.match(err, /Rejected:\n {2}✗ [^\n]+\n {6}The padding is too tight\.\n {6}Check the left edge\./);
    assert.match(err, /\(no reason given\)/);
    assert.ok(!err.includes('Not reviewed:'), 'an empty section is left out');
    assert.equal((err.match(/^ {2}✗ /gm) ?? []).length, 2, 'each story once');
    assert.equal((err.match(/^ {2}✓ /gm) ?? []).length, 3);
    assert.match(
      err,
      /Fix the rejected changes and run again\. Approved changes stay approved; rejected and unreviewed ones are asked again\./,
    );
    await page.waitForSelector('#review-end');
    assert.equal(await text('#review-end-result'), 'Review submitted: 3 approved, 2 rejected');
    assert.equal(await page.locator('#submit-review').isVisible(), false);

    const saved = JSON.parse(fs.readFileSync(approvalsFile(), 'utf8')) as {
      approved: Record<string, unknown>;
      lastRejected: { key: string; title: string; name: string; theme: string; reason: string; at: string }[];
    };
    assert.equal(Object.keys(saved.approved).length, 5); // captures: 9, less the 2 themes of each rejected story
    assert.equal(saved.lastRejected.length, 4);
    assert.ok(saved.lastRejected.every((r) => r.key && r.title && r.name && r.theme && Date.parse(r.at)));
    assert.deepEqual(saved.lastRejected.map((r) => r.reason).sort(), [
      '',
      '',
      'The padding is too tight.\nCheck the left edge.',
      'The padding is too tight.\nCheck the left edge.',
    ]);
  });

  it('asks again only for the rejected stories, and exits 0 when they are approved', async () => {
    const cli = await start('--review');
    const file = JSON.parse(fs.readFileSync(approvalsFile(), 'utf8')) as { approved: Record<string, unknown>; lastRejected: unknown[] };
    assert.deepEqual(file.lastRejected, [], "the last run's rejections are cleared when a run starts");
    assert.equal(Object.keys(file.approved).length, 5);
    await page.goto(cli.url);
    await progress('3 of 5 decided: 3 approved, 0 rejected');
    await page.locator('#approve-all').click();
    await page.locator('#approve-all-yes').click();
    assert.equal(await cli.exited, 0, `${cli.out()}\n${cli.err()}`);
    assert.match(cli.out(), /All 5 stories approved\n\nApproved:\n {2}✓ /);
    assert.equal((cli.out().match(/^ {2}✓ /gm) ?? []).length, 5, 'lists the approvals on stdout, each story once');
    assert.deepEqual(JSON.parse(fs.readFileSync(approvalsFile(), 'utf8')).lastRejected, []);
  });

  it("shows the keys of the reviewer's own platform in the reject dialog", async () => {
    ok(sync('--clear-approvals'));
    const cli = await start('--review');
    for (const [platform, keys] of [
      ['Win32', 'Ctrl↵'],
      ['MacIntel', '⌘↵'],
    ]) {
      const tab = await browser.newPage();
      await tab.addInitScript((name) => Object.defineProperty(navigator, 'platform', { get: () => name }), platform);
      await tab.goto(cli.url);
      await tab.keyboard.press('r');
      assert.equal(await tab.locator('#reject-submit kbd').innerText(), keys, platform);
      await tab.close();
    }
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
  });
});
