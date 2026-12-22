// `storydiff --review`: deciding each change in the browser, the approvals kept between runs,
// rejecting with a reason and submitting; and which terminal app is brought back to the front.
// The JSON result, live stories and the review server are review-server.test.ts.
//
//   npm test        (needs Chromium: npx playwright install chromium)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Browser, Page } from 'playwright';
import { terminalApp } from '../src/review.ts';
import { ok, reviewSession, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-review-');

describe('terminal focus', () => {
  it('maps TERM_PROGRAM to the app to activate', () => {
    assert.equal(terminalApp('Apple_Terminal'), 'Terminal');
    assert.equal(terminalApp('iTerm.app'), 'iTerm');
    assert.equal(terminalApp('ghostty'), 'Ghostty');
    assert.equal(terminalApp('WezTerm'), 'WezTerm');
    assert.equal(terminalApp('vscode'), 'Visual Studio Code');
    assert.equal(terminalApp('WarpTerminal'), 'Warp');
    assert.equal(terminalApp('tmux', 'iTerm2'), 'iTerm');
    assert.equal(terminalApp('tmux'), undefined);
    assert.equal(terminalApp('toString'), undefined);
    assert.equal(terminalApp(undefined), undefined);
  });
});

describe('storydiff --review', () => {
  const { app, git, sync, start, approvalsFile, text, openKey, movedFrom, asPrinted, progress, openAt, setUp, tearDown } = reviewSession(tmp);
  let browser: Browser;
  let page: Page;

  before(async () => {
    ({ browser, page } = await setUp());
  });
  after(tearDown);

  it('exits 0 at once when there is nothing to review', () => {
    git('stash', '-q');
    try {
      const r = ok(sync('--review'));
      assert.match(r.stdout, /Nothing to review/);
      assert.ok(!/127\.0\.0\.1/.test(r.stdout), r.stdout);
    } finally {
      git('stash', 'pop', '-q');
    }
  });

  it('keeps a normal report browser-only: Viewed, and no network requests but the wordmark font', async () => {
    ok(sync());
    const requests: string[] = [];
    page.on('request', (r) => {
      if (/^https?:/.test(r.url()) && !/^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(r.url())) requests.push(r.url());
    });
    await page.goto(`file://${path.join(app, '.storydiff', 'out', 'storydiff-report.html')}`);
    assert.equal(await text('#viewed span'), 'Viewed');
    assert.match(await text('#progress-text'), /^0 of 9 viewed$/);
    assert.match(await text('#progress-note'), /this browser only/);
    assert.equal(await page.locator('#reject-story').isHidden(), true, 'no Reject outside a review');
    assert.equal(await page.locator('#live-toggle').isHidden(), true, 'no Live toggle in a file report');
    assert.equal(await page.locator('iframe.live').count(), 0);
    await page.waitForTimeout(300);
    assert.deepEqual(requests, []);
    page.removeAllListeners('request');
  });

  it('moves on to the next undecided change after each approval, and exits 0 once all 9 are approved', async () => {
    const cli = await start('--review');
    assert.match(cli.out(), /Approvals are saved in .*approvals\.json/);
    assert.ok(cli.out().includes(approvalsFile()), 'prints the approvals file path');
    await page.goto(cli.url);
    const other = await browser.newPage();
    await other.goto(cli.url);

    assert.equal(await text('#viewed span'), 'Approve');
    assert.equal(await text('#reject-story span'), 'Reject');
    assert.equal(await page.locator('#reject').count(), 0, 'no global Reject button');
    assert.equal(await text('#progress-text'), '0 of 9 decided: 0 approved, 0 rejected');
    assert.match(await text('#progress-note'), /Decisions are saved on this computer\. When every change is approved the command that opened this report continues\. Otherwise press Submit review to send your decisions\./);
    assert.equal(await page.locator('#approve').isHidden(), true); // the CI comment footer
    assert.equal(await page.locator('#approve-all').isVisible(), true);
    await page.locator('#viewed').hover();
    await page.waitForFunction(() => document.querySelector('[role="tooltip"]')?.textContent?.includes('Approve this change'));

    const count = (n: number): Promise<unknown> =>
      page.waitForFunction((t) => document.querySelector('#progress-text')?.textContent === t, `${n} of 9 decided: ${n} approved, 0 rejected`);
    const seen: string[] = [await openKey()];
    for (let n = 1; n <= 8; n++) {
      await page.keyboard.press('v');
      await count(n);
      await movedFrom(seen[seen.length - 1]);
      seen.push(await openKey());
      if (n === 1) {
        // A row is a story, and the story is approved once all its themes are.
        assert.equal(await page.locator('.row[data-viewed]').count(), 0);
        await other.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '1 of 9 decided: 1 approved, 0 rejected'); // the other tab follows
      }
      if (n === 2) assert.match(await text('.row[data-viewed] .sub'), /^Approved · /);
    }
    assert.equal(new Set(seen).size, 9, 'every approval moved to a different, undecided change');
    await page.waitForTimeout(500);
    assert.equal(cli.running(), true, 'still waiting with one change left');

    await page.keyboard.press('v'); // the last one: nowhere left to go
    assert.equal(await cli.exited, 0, `${cli.out()}\n${cli.err()}`);
    assert.match(cli.out(), /All 9 changes approved/);
    const saved = JSON.parse(fs.readFileSync(approvalsFile(), 'utf8')) as { version: number; approved: Record<string, { key: string; at: string }>; lastRejected: unknown[] };
    assert.equal(saved.version, 1);
    assert.equal(Object.keys(saved.approved).length, 9);
    assert.deepEqual(saved.lastRejected, []);
    assert.ok(Object.values(saved.approved).every((a) => a.key && !Number.isNaN(Date.parse(a.at))));

    // The CLI is gone: the page says so and can no longer decide.
    await page.waitForSelector('#review-end');
    assert.equal(await text('#review-end-result'), 'All 9 changes approved');
    assert.match(await text('#review-end'), /You can close this tab and go back to your terminal\./);
    for (const gone of ['#approve-all', '#viewed', '#reject-story', '#submit-review', '#list']) assert.equal(await page.locator(gone).isVisible(), false, gone);
    assert.equal(await page.locator('#review-end button, #review-end a, #review-end input').count(), 0, 'nothing to press');
    await other.close();
  });

  it('passes straight away when the same pixels were approved before', () => {
    const r = ok(sync('--review'));
    assert.match(r.stdout, /All 9 changes were already approved/);
    assert.ok(!/127\.0\.0\.1/.test(r.stdout), 'no server was started');
  });

  it('clears the saved approvals on request', () => {
    const file = approvalsFile();
    assert.ok(fs.existsSync(file));
    assert.match(ok(sync('--clear-approvals')).stdout, /Cleared the approvals/);
    assert.ok(!fs.existsSync(file));
  });

  it('decides each theme of a story on its own: the row follows all of them, and the next change can be the other theme', async () => {
    const cli = await start('--review');
    // Button/Primary changed in both themes: two decisions for one row.
    await openAt(cli.url, 'button--primary__dark');
    const row = page.locator('.row[data-story="button--primary"]');
    const option = (theme: string): ReturnType<Page['locator']> => page.locator(`#theme-option-${theme}`);
    assert.equal(await page.locator('#themes').getAttribute('data-decision'), 'open', 'the other theme is still to decide');
    assert.equal(await option('light').getAttribute('data-decision'), 'open');
    await page.locator('#viewed').hover();
    await page.waitForFunction(() => document.querySelector('[role="tooltip"]')?.textContent?.includes('Dark theme only'));

    // Approving the dark one opens the light one of the same story; the row is not approved yet.
    await page.keyboard.press('v');
    await progress('1 of 9 decided: 1 approved, 0 rejected');
    assert.equal(await openKey(), 'button--primary__light');
    assert.equal(await page.locator('#themes').getAttribute('data-value'), 'light');
    assert.equal(await row.getAttribute('aria-current'), 'true');
    assert.equal(await row.getAttribute('data-viewed'), null);
    assert.doesNotMatch(await row.locator('.sub').innerText(), /Approved/);
    assert.equal(await text('#viewed span'), 'Approve', 'the buttons act on the capture on screen');
    assert.equal(await option('dark').getAttribute('data-decision'), null, 'dark is decided');
    assert.equal(await option('light').getAttribute('data-decision'), 'open');
    assert.equal(await page.locator('#themes').getAttribute('data-decision'), null);

    // Approving the light one approves the row, and moves on to the next story.
    await page.keyboard.press('v');
    await progress('2 of 9 decided: 2 approved, 0 rejected');
    assert.equal(await openKey(), 'card--default__dark', 'the next story (its themes in order)');
    assert.equal(await row.getAttribute('data-viewed'), '');
    assert.match(await row.locator('.sub').innerText(), /^Approved · dark \+ light · /);

    // One rejected theme makes the row rejected, while the other is still to decide.
    await page.keyboard.press('r');
    await page.keyboard.type('Too tall.');
    await page.keyboard.press('Control+Enter');
    await progress('3 of 9 decided: 2 approved, 1 rejected');
    assert.equal(await openKey(), 'card--default__light');
    const card = page.locator('.row[data-story="card--default"]');
    assert.equal(await card.getAttribute('data-rejected'), '');
    assert.equal(await card.getAttribute('data-viewed'), null);
    assert.match(await card.locator('.sub').innerText(), /^Rejected · /);
    assert.equal(await page.locator('#themes').getAttribute('data-decision'), 'rejected');
    assert.equal(await option('dark').getAttribute('data-decision'), 'rejected');
    assert.equal(await option('light').getAttribute('data-decision'), 'open');

    // N goes through every capture still to decide, also the themes a row does not show, and comes back.
    const undecided = new Set(['card--default__light', 'switch--on__dark', 'tooltip--new__dark', 'tooltip--new__light', 'legacy--old__dark', 'legacy--old__light']);
    const visited: string[] = [];
    for (let n = 0; n < undecided.size; n++) {
      const from = await openKey();
      await page.keyboard.press('n');
      await movedFrom(from);
      visited.push(await openKey());
    }
    assert.deepEqual(new Set(visited), undecided, visited.join(', '));
    assert.equal(visited[visited.length - 1], 'card--default__light', 'round to where it started');

    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished: 3 of 9 changes decided \(2 approved, 1 rejected, 6 not reviewed\)/);
    ok(sync('--clear-approvals'));
  });

  let rejectedStories: string[] = [];
  it('rejects changes one by one in a dialog, and waits for Submit before exiting 1 with the reasons', async () => {
    const cli = await start('--review');
    await page.goto(cli.url);
    const dialog = page.locator('#reject-dialog');

    // First story: Esc leaves it undecided, and focus returns to where it was.
    await page.locator('#reject-story').focus();
    await page.keyboard.press('Enter');
    assert.equal(await dialog.evaluate((d) => (d as HTMLDialogElement).open), true);
    assert.match(await text('#reject-title'), /^Reject /);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'reject-reason');
    assert.equal(await page.locator('#reject-withdraw').isHidden(), true);
    await page.keyboard.press('Escape');
    assert.equal(await dialog.evaluate((d) => (d as HTMLDialogElement).open), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'reject-story');
    assert.equal(await text('#progress-text'), '0 of 9 decided: 0 approved, 0 rejected');

    // Reject it with a multi-line reason (Ctrl+Enter submits): the next change opens.
    const first = `${asPrinted(await text('#story-title'))} (${await page.locator('#themes').getAttribute('data-value')})`;
    const firstKey = await openKey();
    await page.keyboard.press('r');
    await page.keyboard.type('The padding is too tight.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Check the left edge.');
    await page.keyboard.press('Control+Enter');
    await movedFrom(firstKey);
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '1 of 9 decided: 0 approved, 1 rejected');
    assert.match(await text('.row[data-rejected] .sub'), /^Rejected · /);

    // Second change: an empty reason is fine, via the button.
    const second = `${asPrinted(await text('#story-title'))} (${await page.locator('#themes').getAttribute('data-value')})`;
    const secondKey = await openKey();
    await page.locator('#reject-story').click();
    await page.locator('#reject-submit').click();
    await movedFrom(secondKey);
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '2 of 9 decided: 0 approved, 2 rejected');
    rejectedStories = [first, second];

    // Re-opening a rejected story shows its reason.
    await page.locator(`.row[data-rejected]`).first().click();
    assert.equal(await text('#reject-story span'), 'Rejected');
    await page.keyboard.press('r');
    assert.equal(await page.locator('#reject-reason').inputValue(), 'The padding is too tight.\nCheck the left edge.');
    assert.equal(await page.locator('#reject-withdraw').isVisible(), true);
    await page.keyboard.press('Escape');

    // Something is undecided: Submit asks first, and "Keep reviewing" goes back.
    await page.locator('#submit-review').click();
    assert.equal(await page.locator('#submit-dialog').evaluate((d) => (d as HTMLDialogElement).open), true);
    assert.equal(await text('#submit-title'), 'Submit review?');
    assert.equal(await text('#submit-text'), '7 changes are not reviewed yet. They will be reported as not reviewed.');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'submit-keep');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#submit-dialog').evaluate((d) => (d as HTMLDialogElement).open), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'submit-review', 'focus returns to the button');

    // Deciding the last undecided story, with rejections among them, does not end the review.
    await page.locator('#approve-all').click();
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '9 of 9 decided: 7 approved, 2 rejected');
    await page.waitForTimeout(500);
    assert.equal(cli.running(), true, 'waits for Submit');
    await page.locator('#submit-review').click(); // nothing undecided: no question
    assert.equal(await page.locator('#submit-dialog').evaluate((d) => (d as HTMLDialogElement).open), false);
    assert.equal(await cli.exited, 1, `${cli.out()}\n${cli.err()}`);
    const err = cli.err();
    assert.match(err, /storydiff: review submitted: 7 approved, 2 rejected\n/);
    assert.ok(err.includes(`✗ ${first}\n`) && err.includes(`✗ ${second}\n`), err);
    assert.match(err, /Rejected:\n  ✗ [^\n]+\n      The padding is too tight\.\n      Check the left edge\./);
    assert.match(err, /\(no reason given\)/);
    assert.ok(!err.includes('Not reviewed:'), 'an empty section is left out');
    assert.equal((err.match(/^  ✓ /gm) ?? []).length, 7);
    assert.match(err, /Fix the rejected changes and run again\. Approved changes stay approved; rejected and unreviewed ones are asked again\./);
    await page.waitForSelector('#review-end');
    assert.equal(await text('#review-end-result'), 'Review submitted: 7 approved, 2 rejected');
    assert.equal(await page.locator('#submit-review').isVisible(), false);

    const saved = JSON.parse(fs.readFileSync(approvalsFile(), 'utf8')) as {
      approved: Record<string, unknown>;
      lastRejected: { key: string; title: string; name: string; theme: string; reason: string; at: string }[];
    };
    assert.equal(Object.keys(saved.approved).length, 7);
    assert.equal(saved.lastRejected.length, 2);
    assert.ok(saved.lastRejected.every((r) => r.key && r.title && r.name && r.theme && Date.parse(r.at)));
    assert.deepEqual(saved.lastRejected.map((r) => r.reason).sort(), ['', 'The padding is too tight.\nCheck the left edge.']);
  });

  it('asks again only for the rejected stories, and exits 0 when they are approved', async () => {
    const cli = await start('--review');
    const file = JSON.parse(fs.readFileSync(approvalsFile(), 'utf8')) as { approved: Record<string, unknown>; lastRejected: unknown[] };
    assert.deepEqual(file.lastRejected, [], 'the last run\'s rejections are cleared when a run starts');
    assert.equal(Object.keys(file.approved).length, 7);
    await page.goto(cli.url);
    assert.equal(await text('#progress-text'), '7 of 9 decided: 7 approved, 0 rejected');
    await page.locator('#approve-all').click();
    assert.equal(await cli.exited, 0, `${cli.out()}\n${cli.err()}`);
    assert.match(cli.out(), /All 9 changes approved\n\nApproved:\n  ✓ /);
    assert.equal((cli.out().match(/^  ✓ /gm) ?? []).length, 9, 'lists the approvals on stdout');
    assert.deepEqual(JSON.parse(fs.readFileSync(approvalsFile(), 'utf8')).lastRejected, []);
  });
});
