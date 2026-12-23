/* oxlint-disable typescript/no-unsafe-member-access, typescript/no-unsafe-type-assertion */
// `storydiff --review`: deciding each story (in all its themes at once) in the browser, the approvals
// kept between runs, rejecting with a reason and submitting; and which terminal app is brought back to
// the front.
//
// The fixture's review: 9 changed captures in 5 stories. Button/Primary, Card/Default, Tooltip/New
// (added) and Legacy/Old (removed) changed in both themes, Switch/On in the dark theme only.
// The JSON result, live stories and the review server are review-server.test.ts.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import type { Browser, Page } from 'playwright';

import { terminalApp } from '../src/review/terminal.ts';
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
  const { app, git, sync, start, approvalsFile, text, openKey, movedFrom, asPrinted, progress, openAt, setUp, tearDown } =
    reviewSession(tmp);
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

  it('moves on to the next undecided story after each approval, and exits 0 once all 5 are approved', async () => {
    const cli = await start('--review');
    assert.match(cli.out(), /Approvals are saved in .*approvals\.json/);
    assert.ok(cli.out().includes(approvalsFile()), 'prints the approvals file path');
    await page.goto(cli.url);
    const other = await browser.newPage();
    await other.goto(cli.url);

    assert.equal(await text('#viewed span'), 'Approve');
    assert.equal(await text('#reject-story span'), 'Reject');
    assert.equal(await page.locator('#reject').count(), 0, 'no global Reject button');
    assert.equal(await text('#progress-text'), '0 of 5 decided: 0 approved, 0 rejected');
    assert.match(
      await text('#progress-note'),
      /Decisions are saved on this computer\. A decision is for the whole story, in every theme\. When every story is approved the command that opened this report continues\. Otherwise press Submit review to send your decisions\./,
    );
    assert.equal(await page.locator('#approve').isHidden(), true); // the CI comment footer
    assert.equal(await page.locator('#approve-all').isVisible(), true);
    await page.locator('#viewed').hover();
    await page.waitForFunction(() => document.querySelector('[role="tooltip"]')?.textContent?.includes('Approve this story'));

    const count = (n: number): Promise<unknown> =>
      page.waitForFunction(
        (t) => document.querySelector('#progress-text')?.textContent === t,
        `${n} of 5 decided: ${n} approved, 0 rejected`,
      );
    const storyOf = (key: string): string => key.replace(/__(dark|light)$/, '');
    const seen: string[] = [storyOf(await openKey())];
    for (let n = 1; n <= 4; n++) {
      await page.keyboard.press('v');
      await count(n);
      await movedFrom(seen[seen.length - 1]);
      seen.push(storyOf(await openKey()));
      if (n === 1) {
        // One approval approves the story in all its themes: its row is approved at once.
        assert.equal(await page.locator('.row[data-viewed]').count(), 1);
        assert.match(await text('.row[data-viewed] .sub'), /^Approved · dark \+ light · /);
        await other.waitForFunction(
          () => document.querySelector('#progress-text')?.textContent === '1 of 5 decided: 1 approved, 0 rejected',
        ); // the other tab follows
      }
    }
    assert.equal(new Set(seen).size, 5, `every approval moved to another, undecided story: ${seen.join(', ')}`);
    await page.waitForTimeout(500);
    assert.equal(cli.running(), true, 'still waiting with one story left');

    await page.keyboard.press('v'); // the last one: nowhere left to go
    assert.equal(await cli.exited, 0, `${cli.out()}\n${cli.err()}`);
    assert.match(cli.out(), /Review 5 stories \(0 approved already\)/);
    assert.match(cli.out(), /All 5 stories approved\n\nApproved:\n {2}✓ UI\/Button › Primary \(dark, light\)\n/);
    assert.match(cli.out(), / {2}✓ UI\/Switch › On \(dark\)\n/);
    assert.equal((cli.out().match(/^ {2}✓ /gm) ?? []).length, 5, 'each story once');
    const saved = JSON.parse(fs.readFileSync(approvalsFile(), 'utf8')) as {
      version: number;
      approved: Record<string, { key: string; at: string }>;
      lastRejected: unknown[];
    };
    assert.equal(saved.version, 1);
    assert.equal(Object.keys(saved.approved).length, 9);
    assert.deepEqual(saved.lastRejected, []);
    assert.ok(Object.values(saved.approved).every((a) => a.key && !Number.isNaN(Date.parse(a.at))));

    // The CLI is gone: the page says so and can no longer decide.
    await page.waitForSelector('#review-end');
    assert.equal(await text('#review-end-result'), 'All 5 stories approved');
    assert.match(await text('#review-end'), /You can close this tab and go back to your terminal\./);
    for (const gone of ['#approve-all', '#viewed', '#reject-story', '#submit-review', '#list'])
      assert.equal(await page.locator(gone).isVisible(), false, gone);
    assert.equal(await page.locator('#review-end button, #review-end a, #review-end input').count(), 0, 'nothing to press');
    await other.close();
  });

  it('passes straight away when the same pixels were approved before', () => {
    const r = ok(sync('--review'));
    assert.match(r.stdout, /All 5 stories were already approved/);
    assert.ok(!/127\.0\.0\.1/.test(r.stdout), 'no server was started');
  });

  it('clears the saved approvals on request', () => {
    const file = approvalsFile();
    assert.ok(fs.existsSync(file));
    assert.match(ok(sync('--clear-approvals')).stdout, /Cleared the approvals/);
    assert.ok(!fs.existsSync(file));
  });

  it('decides a story in all its themes at once: the theme menu is for looking, N goes from story to story', async () => {
    const cli = await start('--review');
    // Button/Primary changed in both themes: one decision for both.
    await openAt(cli.url, 'button--primary__dark');
    const row = page.locator('.row[data-story="button--primary"]');
    assert.equal(await page.locator('#themes[data-decision], .menu-item[data-decision]').count(), 0, 'no decision marks on the themes');
    await page.locator('#viewed').hover();
    await page.waitForFunction(() => document.querySelector('[role="tooltip"]')?.textContent?.includes('For the dark and light themes'));
    assert.doesNotMatch(await text('[role="tooltip"]'), /theme only/);

    // Approve: the story is approved in both themes, and the next story opens (in the same theme).
    await page.keyboard.press('v');
    await progress('1 of 5 decided: 1 approved, 0 rejected');
    assert.equal(await openKey(), 'card--default__dark', 'the next story');
    assert.equal(await row.getAttribute('data-viewed'), '');
    assert.match(await row.locator('.sub').innerText(), /^Approved · dark \+ light · /);

    // Reject: one reason for the story, in both themes; then the next story, which changed in dark only.
    await page.keyboard.press('r');
    assert.equal(await text('#reject-story-name'), 'UI / Card › Default · Dark and light themes');
    await page.keyboard.type('Too tall.');
    await page.keyboard.press('Control+Enter');
    await progress('2 of 5 decided: 1 approved, 1 rejected');
    assert.equal(await openKey(), 'switch--on__dark');
    const card = page.locator('.row[data-story="card--default"]');
    assert.equal(await card.getAttribute('data-rejected'), '');
    assert.match(await card.locator('.sub').innerText(), /^Rejected · /);

    // Back on the card, in its other theme: still rejected, with its reason; the buttons follow the story.
    await card.click();
    await page.keyboard.press('t');
    await page.waitForFunction(() => decodeURIComponent(location.hash.slice(1)).startsWith('card--default__light'));
    assert.equal(await text('#reject-story span'), 'Rejected');
    assert.equal(await page.locator('#reject-story').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('r');
    assert.equal(await page.locator('#reject-reason').inputValue(), 'Too tall.');
    await page.keyboard.press('Escape');
    // The theme Switch/On did not change in still decides the story: its buttons are there.
    await openAt(cli.url, 'switch--on__light');
    assert.equal(await page.locator('#viewed').isVisible(), true);

    // N goes through the stories still to decide, and comes back.
    const undecided = new Set(['switch--on', 'tooltip--new', 'legacy--old']);
    const visited: string[] = [];
    for (let n = 0; n < undecided.size; n++) {
      const from = await openKey();
      await page.keyboard.press('n');
      await movedFrom(from);
      visited.push((await openKey()).replace(/__(dark|light)$/, ''));
    }
    assert.deepEqual(new Set(visited), undecided, visited.join(', '));
    assert.equal(await openKey(), 'switch--on__dark', 'round to where it started, in the theme it changed in');

    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    const err = cli.err();
    assert.match(err, /Review not finished: 2 of 5 stories decided \(1 approved, 1 rejected, 3 not reviewed\)/);
    assert.match(err, /Rejected:\n {2}✗ UI\/Card › Default \(dark, light\)\n {6}Too tall\.\n/);
    assert.match(
      err,
      /Not reviewed:\n( {2}\? .+\n)* {2}\? UI\/Switch › On \(dark\)\n/,
      'a story that changed in one theme names that theme',
    );
    const saved = JSON.parse(fs.readFileSync(approvalsFile(), 'utf8')) as {
      approved: Record<string, { key: string }>;
      lastRejected: { key: string; reason: string }[];
    };
    assert.deepEqual(
      Object.values(saved.approved)
        .map((a) => a.key)
        .sort(),
      ['button--primary__dark', 'button--primary__light'],
      'stored per capture',
    );
    assert.deepEqual(
      saved.lastRejected.map((r) => [r.key, r.reason]).sort(),
      [
        ['card--default__dark', 'Too tall.'],
        ['card--default__light', 'Too tall.'],
      ],
      'the reason on each capture',
    );
    ok(sync('--clear-approvals'));
  });

  it('asks about an approved story again when one of its themes changes, and reads per-theme approvals of 0.3.0', async () => {
    // A story approved in both themes, then changed again in the dark theme only.
    let cli = await start('--review');
    await openAt(cli.url, 'button--primary__dark');
    await page.keyboard.press('v');
    await progress('1 of 5 decided: 1 approved, 0 rejected');
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    const stories = path.join(app, 'stories.json');
    const head = fs.readFileSync(stories, 'utf8');
    const changed = (JSON.parse(head) as { id: string; darkColor?: string }[]).map((s) =>
      s.id === 'button--primary' ? { ...s, darkColor: '#00aa00' } : s,
    );
    fs.writeFileSync(stories, JSON.stringify(changed, null, 2));
    try {
      cli = await start('--review');
      await page.goto(cli.url);
      await progress('0 of 5 decided: 0 approved, 0 rejected');
      const row = page.locator('.row[data-story="button--primary"]');
      await page.waitForFunction(() =>
        document.querySelector('.row[data-story="button--primary"] .sub')?.textContent?.startsWith('dark changed since you approved · '),
      );
      assert.equal(await row.getAttribute('data-viewed'), null, 'not approved: its dark theme changed');
      cli.child.kill('SIGTERM');
      assert.equal(await cli.exited, 1);
      assert.match(cli.err(), /Not reviewed:\n {2}\? UI\/Button › Primary \(dark, light\)\n/);
    } finally {
      fs.writeFileSync(stories, head);
    }

    // An approvals file written by 0.3.0, which decided each theme on its own: a story with one theme
    // approved there is undecided, and one approval approves the rest.
    ok(sync('--clear-approvals'));
    const items = (JSON.parse(fs.readFileSync(path.join(cli.outDir, 'review.json'), 'utf8')) as { items: { look: string; key: string }[] })
      .items;
    const look = (key: string): string => items.find((i) => i.key === key)!.look;
    fs.mkdirSync(path.dirname(approvalsFile()), { recursive: true });
    fs.writeFileSync(
      approvalsFile(),
      JSON.stringify({
        version: 1,
        approved: {
          [look('card--default__dark')]: { key: 'card--default__dark', at: '2026-12-01T10:00:00.000Z' },
          [look('switch--on__dark')]: { key: 'switch--on__dark', at: '2026-12-01T10:00:01.000Z' },
        },
        lastRejected: [],
      }),
    );
    cli = await start('--review');
    assert.match(cli.out(), /Review 5 stories \(1 approved already\)/);
    await openAt(cli.url, 'card--default__light');
    await progress('1 of 5 decided: 1 approved, 0 rejected'); // Switch/On: its one changed theme
    const card = page.locator('.row[data-story="card--default"]');
    await page.waitForFunction(() =>
      document.querySelector('.row[data-story="card--default"] .sub')?.textContent?.startsWith('light not approved yet · '),
    );
    assert.equal(await card.getAttribute('data-viewed'), null);
    assert.equal(await text('#viewed span'), 'Approve');
    await page.keyboard.press('v');
    await progress('2 of 5 decided: 2 approved, 0 rejected');
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    ok(sync('--clear-approvals'));
  });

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
