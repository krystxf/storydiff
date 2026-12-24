// How the page of `storydiff --review` behaves while the reviewer decides: what a button acts on,
// what a key does twice, what happens when a decision cannot be saved.
// The decisions themselves, from run to run, are review.test.ts.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import type { Page } from 'playwright';

import { ok, tempDir } from './helpers.ts';
import { reviewSession } from './review-session.ts';

const tmp = tempDir('storydiff-review-page-');

describe('the page of storydiff --review', () => {
  const { sync, start, approvalsFile, text, openKey, progress, openAt, setUp, tearDown } = reviewSession(tmp);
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
    await page.unrouteAll({ behavior: 'ignoreErrors' });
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

  it('stays on the story when its decision cannot be saved, says why in full, and tries again', async () => {
    const folder = path.dirname(approvalsFile());
    fs.mkdirSync(folder, { recursive: true });
    const failure = page.locator('#save-failure');
    fs.chmodSync(folder, 0o500);
    try {
      await page.keyboard.press('v');
      await failure.waitFor();
      const said = await failure.locator('p').innerText();
      assert.ok(said.startsWith('UI/Button › Primary was not approved. The decision could not be saved: EACCES'), said);
      assert.ok(said.includes(`${approvalsFile()}.`), said);
      assert.ok(await failure.locator('p').evaluate((el) => el.scrollWidth <= el.clientWidth), 'the path wraps');
      assert.equal(await openKey(), 'button--primary__dark', 'still on the story');
      assert.equal(await text('#progress-text'), '0 of 5 decided: 0 approved, 0 rejected');
      // A rejection keeps its reason for the next try.
      await page.keyboard.press('r');
      await page.keyboard.type('Too dark.');
      await page.keyboard.press('Control+Enter');
      await page.waitForFunction(() => document.querySelector('#save-failure p')?.textContent?.includes('was not rejected'));
      assert.equal(await openKey(), 'button--primary__dark');
    } finally {
      fs.chmodSync(folder, 0o700);
    }
    await failure.getByRole('button', { name: 'Try again' }).click();
    await progress('1 of 5 decided: 0 approved, 1 rejected');
    await failure.waitFor({ state: 'detached' });
    assert.equal(await openKey(), 'card--default__dark', 'saved: on to the next story');
    await openAt(cli.url, 'button--primary__light');
    await page.keyboard.press('r');
    assert.equal(await page.locator('#reject-reason').inputValue(), 'Too dark.');
  });

  it('says that a decision is being saved while the command does not answer', async () => {
    const note = page.locator('#progress-note');
    let answer = (): void => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route('**/api/decide', async (route) => {
      await held;
      await route.continue();
    });
    // The route holds for sure only in a page loaded after it: on a slow machine an open one sent its request past it.
    await page.reload();
    await progress('0 of 5 decided: 0 approved, 0 rejected');
    await page.keyboard.press('v');
    await page.waitForFunction(() => document.querySelector('#progress-note')?.textContent?.startsWith('Saving'));
    assert.equal(await note.innerText(), 'Saving… The command that opened this report has not answered yet.');
    assert.equal(await openKey(), 'button--primary__dark');
    answer();
    await progress('1 of 5 decided: 1 approved, 0 rejected');
    await page.waitForFunction(() => document.querySelector('#progress-note')?.textContent?.startsWith('Decisions are saved'));
  });

  it('opens on the first story that needs a decision, unless a link names another', async () => {
    await page.keyboard.press('v');
    await progress('1 of 5 decided: 1 approved, 0 rejected');
    await page.goto('about:blank');
    await page.goto(cli.url);
    await page.waitForFunction(() => location.hash.startsWith('#card--default'));
    await openAt(cli.url, 'button--primary__dark');
    await page.reload();
    await progress('1 of 5 decided: 1 approved, 0 rejected');
    assert.equal(await openKey(), 'button--primary__dark', 'the story in the link');
  });

  it('keeps an approval when V or Approve is pressed again, and takes it back only with Withdraw', async () => {
    const hint = page.locator('#hint');
    const withdraw = page.locator('#withdraw-approval');
    assert.equal(await withdraw.isVisible(), false);
    await page.keyboard.press('v');
    await progress('1 of 5 decided: 1 approved, 0 rejected');
    await openAt(cli.url, 'button--primary__dark');
    assert.equal(await text('#viewed span'), 'Approved');
    for (const press of [() => page.keyboard.press('v'), () => page.locator('#viewed').click()]) {
      await press();
      await page.waitForFunction(() => document.querySelector('#hint')?.textContent);
      assert.match(await hint.innerText(), /^This story is approved already\. Press N for the next undecided story/);
      assert.equal(await text('#progress-text'), '1 of 5 decided: 1 approved, 0 rejected');
      assert.equal(await openKey(), 'button--primary__dark');
    }
    await withdraw.click();
    await progress('0 of 5 decided: 0 approved, 0 rejected');
    assert.equal(await openKey(), 'button--primary__dark', 'stays on the story');
    assert.equal(await withdraw.isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'viewed', 'the focus is not lost with the button');

    // The command menu offers it too.
    await page.keyboard.press('v');
    await progress('1 of 5 decided: 1 approved, 0 rejected');
    await openAt(cli.url, 'button--primary__dark');
    await page.keyboard.press('Control+k');
    await page.keyboard.type('withdraw approval');
    await page.keyboard.press('Enter');
    await progress('0 of 5 decided: 0 approved, 0 rejected');
  });

  it('says why N goes nowhere: all is decided, or the filter hides what is not', async () => {
    const hint = (): Promise<string> => text('#hint');
    await page.click('#tally button[data-status="added"]'); // Tooltip only
    await page.keyboard.press('v');
    await progress('1 of 5 decided: 1 approved, 0 rejected');
    await page.waitForFunction(() => document.querySelector('#hint')?.textContent);
    assert.equal(await hint(), 'Every story shown here is decided. The filter hides 4 undecided stories.');
    await page.click('#tally button[data-status="added"]');
    await page.keyboard.press('n');
    await page.keyboard.press('r');
    await page.keyboard.press('Control+Enter');
    await progress('2 of 5 decided: 1 approved, 1 rejected');
    await page.locator('#approve-all').click();
    await page.locator('#approve-all-yes').click();
    await progress('5 of 5 decided: 4 approved, 1 rejected');
    await page.keyboard.press('n');
    await page.waitForFunction(() => document.querySelector('#hint')?.textContent);
    assert.equal(await hint(), 'Every story is decided. Press Submit review to send your decisions.');
    assert.equal(await page.locator('#hint').evaluate((el) => getComputedStyle(el).position), 'fixed', 'it is over the page');
  });

  it('shows the Reject button of a rejected story in the danger colour, in both color schemes', async () => {
    await page.keyboard.press('r');
    await page.keyboard.press('Control+Enter');
    await progress('1 of 5 decided: 0 approved, 1 rejected');
    await openAt(cli.url, 'button--primary__dark');
    await page.mouse.move(0, 0);
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      const [button, danger] = await page.locator('#reject-story').evaluate(async (el) => {
        const probe = document.body.appendChild(document.createElement('i'));
        probe.style.background = 'var(--danger-container)';
        const color = getComputedStyle(probe).backgroundColor; // starts the fade of the button too
        await Promise.all(el.getAnimations().map((fade) => fade.finished));
        probe.remove();
        return [getComputedStyle(el).backgroundColor, color];
      });
      assert.equal(button, danger, colorScheme);
    }
    await page.emulateMedia({ colorScheme: null });
  });

  it('keeps a reason typed in the reject dialog until the story is decided', async () => {
    const reason = page.locator('#reject-reason');
    await page.keyboard.press('r');
    await page.keyboard.type('Half a thought');
    await page.keyboard.press('Escape');
    await page.keyboard.press('n');
    await page.keyboard.press('r');
    assert.equal(await reason.inputValue(), '', 'each story has its own');
    await page.keyboard.press('Escape');
    await openAt(cli.url, 'button--primary__dark');
    await page.keyboard.press('r');
    assert.equal(await reason.inputValue(), 'Half a thought');
    await page.keyboard.press('Escape');
    await page.keyboard.press('v');
    await progress('1 of 5 decided: 1 approved, 0 rejected');
    await openAt(cli.url, 'button--primary__dark');
    await page.keyboard.press('r');
    assert.equal(await reason.inputValue(), '', 'decided: the draft is gone');
    await page.keyboard.press('Escape');
  });

  describe('with an interactive story', () => {
    const frame = 'iframe.layer-after.live';
    const active = (): Promise<string | undefined> => page.evaluate(() => document.activeElement?.tagName);
    const isInStory = (): Promise<boolean> => page.locator('#keyboard-notice').isVisible();
    /** The live story is loaded, and has the size that its snapshot was measured to have. */
    const settled = async (): Promise<void> => {
      await page.waitForFunction((selector) => {
        const pane = document.querySelector(selector)?.closest<HTMLElement>('.pane');
        return pane?.style.getPropertyValue('--story-bg') && !document.querySelector('.snapshot-probe');
      }, frame);
      const story = await (await page.waitForSelector(frame)).contentFrame();
      await story!.waitForFunction(() => document.readyState === 'complete' && document.querySelector('#extra'));
    };
    /** Open the story with `html` in it, as the built Storybook would serve it. */
    const openWith = async (html: string): Promise<void> => {
      await page.route('**/iframe.html?id=button--primary&**', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replace('</body>', `${html}</body>`) });
      });
      await page.reload();
      await progress('0 of 5 decided: 0 approved, 0 rejected');
      await settled();
    };
    const clickExtra = async (): Promise<void> => {
      await page.frameLocator(frame).locator('#extra').click();
      await page.locator('#keyboard-notice').waitFor();
      assert.equal(await active(), 'IFRAME');
    };
    /** The page has handled what the story told it so far: a message sent now has come, and they come in order. */
    const heard = async (): Promise<void> => {
      const came = page.evaluate(
        () => new Promise<void>((resolve) => addEventListener('message', (e) => e.data === 'last' && setTimeout(resolve))),
      );
      const story = await (await page.waitForSelector(frame)).contentFrame();
      await story!.evaluate(() => parent.postMessage('last', '*'));
      await came;
    };
    const AT = 'position:absolute;left:0;top:0;width:60px;height:30px';
    const returned = (): Promise<unknown> => page.locator('#keyboard-notice').waitFor({ state: 'detached' });

    it('says that a story has the keyboard, and gets it back with Esc or when the pointer leaves', async () => {
      await openWith(`<button id="extra" style="${AT}">More</button>`);
      assert.equal(await isInStory(), false);
      await clickExtra();
      await page.keyboard.press('v'); // the story's
      await page.waitForTimeout(200);
      assert.equal(await text('#progress-text'), '0 of 5 decided: 0 approved, 0 rejected');
      await page.keyboard.press('Escape');
      await returned();
      await page.keyboard.press('4');
      assert.equal(await page.locator('#modes [data-mode="overlay"]').getAttribute('aria-checked'), 'true');
      await page.keyboard.press('1');

      assert.equal(await page.locator('#modes [data-mode="overlay"]').getAttribute('aria-checked'), 'false');
      await settled(); // the frames load again
      await clickExtra();
      await page.mouse.move(700, 20); // off the stage
      await returned();
      await page.keyboard.press('v');
      await progress('1 of 5 decided: 1 approved, 0 rejected');
    });

    it('leaves the keyboard in a text field and in an open menu when the pointer leaves, until a click on the notice', async () => {
      await openWith(
        `<input id="extra" style="${AT}"><div role="menu" id="menu" style="${AT};left:80px"><button id="item">Item</button></div>`,
      );
      await clickExtra();
      await page.mouse.move(700, 20);
      await page.waitForTimeout(200);
      await page.keyboard.type('v r');
      assert.equal(await page.frameLocator(frame).locator('#extra').inputValue(), 'v r');
      assert.equal(await isInStory(), true);
      await page.frameLocator(frame).locator('#item').click();
      await page.mouse.move(700, 20);
      await page.waitForTimeout(200);
      assert.equal(await isInStory(), true);
      assert.equal(await text('#progress-text'), '0 of 5 decided: 0 approved, 0 rejected');
      await page.locator('#keyboard-notice').click();
      await returned();
      assert.notEqual(await active(), 'IFRAME');
    });

    it('leaves an Esc that the story uses to the story', async () => {
      await openWith(
        `<button id="extra" style="${AT}">Open</button><script>let n = 0; document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !n++) e.preventDefault(); });</script>`,
      );
      await clickExtra();
      await page.keyboard.press('Escape'); // closes the story's own dialog, say
      await page.waitForTimeout(200);
      assert.equal(await isInStory(), true);
      await page.keyboard.press('Escape');
      await returned();
    });

    it('does not let a story take the keyboard as it loads, but lets the reader Tab into it', async () => {
      await openWith(
        `<input id="extra" autofocus style="${AT}"><script>const f = () => document.getElementById('extra').focus(); f(); setTimeout(() => { f(); document.body.dataset.tried = 'twice'; }, 200);</script>`,
      );
      await page.frameLocator(frame).locator('body[data-tried]').waitFor();
      await heard();
      assert.equal(await active(), 'BODY');
      await page.locator('#search').focus();
      await page
        .frames()
        .find((f) => f.url().includes('button--primary') && f.parentFrame())!
        .evaluate('f()');
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'search', 'back to the field it was in');
      await page.locator('#stage').focus();
      await page.keyboard.press('Tab');
      await page.waitForTimeout(200);
      assert.equal(await active(), 'IFRAME');
      assert.equal(await isInStory(), true);
    });
  });
});
