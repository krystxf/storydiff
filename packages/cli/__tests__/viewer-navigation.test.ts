// How to get around the HTML report in a browser: the tally, the search, the keyboard, the links, the
// command menu, and the marks of what was viewed.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import type { Browser, Page } from 'playwright';

import { file, makeReport, reportPage } from './viewer-report.ts';

describe('HTML report viewer', () => {
  before(makeReport);

  describe('in the browser', () => {
    const { errors, text, pressed, checked, setUp, tearDown } = reportPage();
    let browser: Browser;
    let page: Page;
    before(async () => {
      ({ browser, page } = await setUp());
    });
    after(tearDown);

    it('opens on the first changed story, in 2 up', async () => {
      assert.equal(await text('#story-title'), 'UI / Button › Primary');
      assert.equal(await text('#position'), '1 of 7'); // stories, not captures: each is in two themes
      assert.equal(await page.locator('#stage .pane').count(), 2);
      assert.equal(await text('h1'), 'storydiff');
      assert.match(await text('#story-facts'), /^Changed\s+32,000 px differ \(15\.63%\)$/); // no theme, no sizes
    });

    it('shows the story name as text, not as markup', async () => {
      assert.equal(await page.locator('.row .name', { hasText: 'New <b>&' }).count(), 1); // one row for both themes
      assert.equal(await page.locator('.row b').count(), 0);
    });

    it('filters by result from the tally', async () => {
      // Stories by their worst theme, as their rows show: Primary, Card and Switch changed (Switch in dark only),
      // Tooltip added, Legacy removed, Ghost and Badge unchanged. 7 in all, as the pager counts them.
      assert.deepEqual(await page.locator('#tally .count').allInnerTexts(), ['3', '1', '1', '2']);
      await page.click('#tally button[data-status="changed"]');
      assert.equal(await page.locator('.row').count(), 3);
      await page.click('#tally button[data-status="changed"]');
      await page.click('#tally button[data-status="added"]');
      assert.equal(await page.locator('.row').count(), 1);
      assert.equal(await text('#story-title'), 'UI / Tooltip › New <b>&');
      assert.equal(await page.locator('#modes').isHidden(), true); // nothing to compare a new story with
      await page.click('#tally button[data-status="added"]'); // again: back to all
      assert.equal(await page.locator('.row').count(), 7); // every story, unchanged ones included
    });

    it('finds a story by name', async () => {
      await page.fill('#search', 'switch');
      assert.equal(await page.locator('.row').count(), 1); // one row: dark (changed) and light (unchanged) are its themes
      assert.equal(await text('#story-title'), 'UI / Switch › On');
      await page.fill('#search', '');
    });

    it('moves between stories and compare modes from the keyboard', async () => {
      await page.click('.row >> nth=0');
      await page.keyboard.press('j');
      assert.equal(await text('#position'), '2 of 7');
      await page.keyboard.press('k');
      assert.equal(await text('#position'), '1 of 7');
      assert.deepEqual(await page.locator('#modes button').allInnerTexts(), ['2 up', '1 up', 'Swipe', 'Overlay']);
      await page.keyboard.press('4');
      assert.equal(await checked('#modes [data-mode="overlay"]'), 'true');
      assert.equal(await page.locator('#stage .pane').count(), 1);
      await page.waitForURL(/#button--primary__dark:overlay$/);
    });

    // Safari throws at more than 100 history writes in 10 seconds, which took the whole report down.
    it('writes the address once while a key is held, with the last story', async () => {
      const held = await browser.newPage();
      await held.clock.install();
      await held.goto(`file://${file}#button--primary__dark`);
      await held.clock.pauseAt(Date.now() + 60_000);
      await held.evaluate(() => {
        const replaceState = history.replaceState.bind(history);
        history.replaceState = (...args) => {
          document.body.dataset.writes = String(Number(document.body.dataset.writes ?? 0) + 1);
          replaceState(...args);
        };
      });
      const writes = (): Promise<string | null> => held.locator('body').getAttribute('data-writes');
      for (let n = 0; n < 75; n++) {
        await held.keyboard.press('j');
        await held.keyboard.press('k');
      }
      await held.keyboard.press('j');
      assert.equal(await writes(), null);
      await held.clock.runFor(1000);
      assert.equal(await writes(), '1');
      assert.equal(await held.locator('#position').innerText(), '2 of 7');
      assert.match(held.url(), /#button--ghost__dark$/);
      await held.close();
    });

    it('opens a link that arrives while the address of the last story still waits', async () => {
      await page.goto(`file://${file}#button--primary__dark`);
      await page.reload();
      await page.evaluate(async () => {
        const setTimeout = window.setTimeout.bind(window);
        const waiting: (() => void)[] = [];
        Object.assign(window, { setTimeout: (run: () => void) => waiting.push(run) });
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 50)); // rendered
        Object.assign(window, { setTimeout });
        location.hash = '#switch--on__dark';
        for (const run of waiting) run(); // the write is due before the page hears of the link
      });
      await page.waitForTimeout(300);
      assert.equal(await text('#story-title'), 'UI / Switch › On');
      assert.match(page.url(), /#switch--on__dark$/);
    });

    it('runs commands from the command menu', async () => {
      const run = async (query: string): Promise<void> => {
        await page.keyboard.press('ControlOrMeta+k');
        await page.keyboard.type(query);
        await page.keyboard.press('Enter');
      };
      // The menu counts the stories as the tally does.
      await page.keyboard.press('ControlOrMeta+k');
      const hint = (id: string): Promise<string> =>
        page.locator(`[cmdk-item][data-value="${id}"] [data-slot="command-shortcut"]`).innerText();
      assert.deepEqual(await Promise.all(['show:all', 'show:changed', 'show:added', 'show:removed', 'show:unchanged'].map(hint)), [
        '7',
        '3',
        '1',
        '1',
        '2',
      ]);
      const outside = await page.locator('[cmdk-item] .hint').evaluateAll((hints) =>
        hints
          .filter((el) => {
            const own = el.getBoundingClientRect();
            const item = el.closest('[cmdk-item]')!.getBoundingClientRect();
            return own.left < item.left || own.right > item.right || own.top < item.top || own.bottom > item.bottom;
          })
          .map((el) => el.textContent),
      );
      assert.deepEqual(outside, [], 'each hint is in the row of its command');
      await page.keyboard.press('Escape');
      await run('removed');
      assert.equal(await checked('#tally button[data-status="removed"]'), 'true');
      assert.equal(await text('#story-title'), 'UI / Legacy › Old');
      assert.equal(await page.locator('#palette').isHidden(), true);
      await run('all stories');
      assert.equal(await page.locator('.row').count(), 7);
      await run('card light');
      assert.equal(await text('#story-title'), 'UI / Card › Default');
      assert.equal(await pressed('#diff-toggle'), 'true');
      await run('changed pixels');
      assert.equal(await pressed('#diff-toggle'), 'false');
      await run('changed pixels');
      assert.equal(await pressed('#diff-toggle'), 'true');
      await run('unchanged');
      assert.equal(await page.locator('.row').count(), 2); // Ghost and Badge (Switch changed in dark)
      assert.equal(await page.locator('.unchanged-list li').count(), 0); // all have a snapshot
      await run('switch on'); // the Stories group lists unchanged stories too
      assert.match(await text('#story-title'), /UI \/ Switch › On/);
    });

    it('repeats only the next story and the zoom while a key is held down', async () => {
      await page.goto(`file://${file}`);
      await page.reload();
      /** A key held down: the browser repeats its keydown, and lets it go. */
      const hold = async (key: string, times: number): Promise<void> => {
        for (let n = 0; n < times; n++) {
          await page.keyboard.down(key); // the second and later: repeat
          await page.waitForTimeout(50);
        }
        await page.keyboard.up(key);
      };
      await hold('v', 2);
      assert.equal(await text('#progress-text'), '1 of 9 viewed'); // marked once, not marked and taken back
      await hold('/', 3);
      assert.equal(await page.locator('#search').inputValue(), ''); // focused, and nothing typed
      await page.keyboard.press('Escape');
      await hold('j', 3);
      assert.equal(await text('#position'), '4 of 7');
      // ⌘K on a Mac: the K let go before the ⌘ has no keyup.
      await page.evaluate(() => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, ctrlKey: true, bubbles: true }));
      });
      await page.getByRole('dialog').waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'detached' });
      await hold('k', 3);
      assert.equal(await text('#position'), '1 of 7');
      await hold('+', 3);
      assert.equal(await text('#zoom-value'), '400%'); // Fit, 100%, 200%, 400%
      await page.keyboard.press('0');
      await page.locator('#clear-viewed').click();
    });

    it('keeps the marks and the collapsed sections of the same report open in two tabs', async () => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const [one, two] = [await context.newPage(), await context.newPage()];
      await one.goto(`file://${file}#button--primary__dark`);
      await two.goto(`file://${file}#card--default__light`);
      // NOTE: the other tab hears of a change a moment later (the tabs' storage is shared, not at once).
      const progress = (tab: Page, want: string): Promise<unknown> =>
        tab.waitForFunction((t) => document.querySelector('#progress-text')?.textContent === t, want, { timeout: 2000 });
      await one.keyboard.press('v');
      await progress(two, '1 of 9 viewed'); // it shows the other tab's mark
      await two.keyboard.press('v'); // and keeps it with its own
      await progress(two, '2 of 9 viewed');
      await progress(one, '2 of 9 viewed');
      const collapsed = (tab: Page, titles: string[]): Promise<unknown> =>
        tab.waitForFunction(
          (list) =>
            list.every((t) => document.querySelector(`.group-toggle[data-title="${t}"]`)?.getAttribute('aria-expanded') === 'false'),
          titles,
          { timeout: 2000 },
        );
      await one.locator('.group-toggle[data-title="UI/Badge"]').click();
      await collapsed(two, ['UI/Badge']);
      await two.locator('.group-toggle[data-title="UI/Switch"]').click();
      await collapsed(two, ['UI/Badge', 'UI/Switch']);
      await collapsed(one, ['UI/Badge', 'UI/Switch']);
      await one.reload();
      await progress(one, '2 of 9 viewed');
      await context.close();
    });

    it('marks stories as viewed, for this browser only', async () => {
      await page.goto(`file://${file}#button--primary__dark`);
      await page.reload();
      assert.equal(await text('#progress-text'), '0 of 9 viewed'); // captures: story x theme
      assert.match(await text('#progress-note'), /saved in this browser only.*do not approve/i);
      assert.equal(await pressed('#viewed'), 'false');
      await page.keyboard.press('v');
      assert.equal(await pressed('#viewed'), 'true');
      assert.equal(await text('#progress-text'), '1 of 9 viewed');
      // The story has two themes to look at and only one is viewed: its row is not viewed yet.
      assert.equal(await page.locator('.row[data-viewed]').count(), 0);
      assert.match(await text('.row[aria-current="true"] .sub'), /^dark \+ light · /);
      await page.keyboard.press('t'); // the other theme of the same story
      assert.equal(await page.locator('#themes').getAttribute('data-value'), 'light');
      assert.equal(await pressed('#viewed'), 'false'); // a mark belongs to a capture
      await page.locator('#viewed').click();
      assert.equal(await page.locator('.row[data-viewed]').count(), 1);
      assert.match(await text('.row[aria-current="true"] .sub'), /^Viewed · dark \+ light/);
      await page.keyboard.press('n'); // the next one that is not viewed: not Primary again
      assert.equal(await text('#story-title'), 'UI / Card › Default');
      await page.waitForURL(/#card--default__/);

      await page.reload(); // the marks are still there
      assert.equal(await text('#progress-text'), '2 of 9 viewed');
      assert.equal(await page.locator('.row[data-viewed]').count(), 1);
      assert.equal(await text('#story-title'), 'UI / Card › Default'); // the link reopened Card
      await page.keyboard.press('v');
      assert.equal(await text('#progress-text'), '3 of 9 viewed');
      await page.keyboard.press('v'); // and takes its mark back
      assert.equal(await text('#progress-text'), '2 of 9 viewed');
      await page.locator('#clear-viewed').click();
      assert.equal(await text('#progress-text'), '0 of 9 viewed');
      assert.equal(await page.locator('#clear-viewed').isHidden(), true);
      const isInTree = (): Promise<boolean> => page.evaluate(() => !!document.activeElement?.closest('[role="tree"]'));
      assert.equal(await isInTree(), true, 'the focus is not lost with the button');
      await page.locator('#search').fill('no such story');
      await page.getByRole('button', { name: 'Show all stories' }).press('Enter');
      await page.waitForFunction(() => document.activeElement?.closest('[role="tree"]'));
      await page.keyboard.press('v');
      await page.locator('#search').fill('no such story');
      await page.locator('#clear-viewed').click();
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'search', 'the list has no line to go on in');
    });

    it("shows each control's shortcut in a tooltip", async () => {
      await page.goto(`file://${file}`);
      const tip = page.locator('[role="tooltip"]');
      await page.locator('#modes [data-mode="overlay"]').hover();
      await tip.waitFor({ state: 'visible' });
      assert.ok((await tip.innerText()).includes('Overlay'));
      assert.equal(await tip.locator('[data-slot="kbd"]').innerText(), '4');
      await page.locator('#viewed').hover();
      await page.waitForFunction(() => document.querySelector('[role="tooltip"]')?.textContent?.includes('Mark as viewed'));
      await tip.waitFor({ state: 'visible' });
      const first = await tip.innerText();
      assert.ok(first.includes('Mark as viewed') && first.includes('V') && first.includes('this browser only'));
      await page.keyboard.press('v');
      await page.waitForFunction(() => document.querySelector('[role="tooltip"]')?.textContent?.includes('Mark as not viewed'));
      await page.keyboard.press('v');
      await page.mouse.move(0, 0);
      await tip.waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#app [title]').count(), 0);
    });

    it('reopens on the story and mode in the link, and follows a link pasted into the open report', async () => {
      // A hash-only navigation loads nothing, so goto returns before the viewer has rendered the new story: wait for it.
      // If it never comes, fail with what the page shows and not with a bare timeout.
      const follow = async (hash: string, title: string, mode: string): Promise<void> => {
        await page.goto(`file://${file}#${hash}`);
        await page
          .waitForFunction(
            ([t, m]) =>
              document.querySelector('#story-title')?.textContent === t &&
              document.querySelector(`#modes [data-mode="${m}"]`)?.getAttribute('aria-checked') === 'true',
            [title, mode],
            { timeout: 5000 },
          )
          .catch(async () => {
            assert.deepEqual(
              { title: await text('#story-title'), [mode]: await checked(`#modes [data-mode="${mode}"]`) },
              { title, [mode]: 'true' },
            );
          });
      };
      await page.goto(`file://${file}`);
      await follow('card--default__light:swipe', 'UI / Card › Default', 'swipe');
      await follow('card--default__light', 'UI / Card › Default', '2up'); // the same story, in 2 up
      await page.locator('#search').fill('badge');
      await follow('button--primary__dark', 'UI / Button › Primary', '2up'); // a story the search hides
      assert.equal(await page.locator('#search').inputValue(), '');
    });

    it('shows the keyboard shortcuts with ?, and holds the page keys while it is open', async () => {
      await page.goto(`file://${file}#button--primary__dark`);
      await page.reload();
      await page.keyboard.press('?');
      const sheet = page.locator('#shortcuts');
      await sheet.waitFor();
      assert.equal(await sheet.getByRole('heading', { name: 'Keyboard shortcuts' }).count(), 1);
      const labels = await sheet.locator('dt').allInnerTexts();
      for (const label of ['Show the keyboard shortcuts', 'Next story', 'Previous story', 'Find a story']) {
        assert.ok(labels.includes(label), label);
      }
      assert.ok(!labels.includes('Reject the story'), 'a review key, not in a file');
      await page.keyboard.press('j'); // the sheet has the keyboard
      assert.equal(await text('#position'), '1 of 7');
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'hidden' });
      await page.keyboard.press('j');
      assert.equal(await text('#position'), '2 of 7');
    });

    it('logs no errors', () => {
      assert.deepEqual(errors, []);
    });
  });
});
