/* oxlint-disable typescript/no-unsafe-type-assertion */
// The HTML report in a browser: the viewer (packages/cli/viewer) on the report of the fixture
// Storybook, on a desktop and on a phone. The report's data is checked in scripts.test.ts.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { chromium, type Browser, type Page } from 'playwright';

import type { ReportData } from '../src/report-data.ts';
import type { ReviewData } from '../src/review-data.ts';
import { PAGE_WIDTH, PR_ENV, SCALE, captureAndDiff, ok, script, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-viewer-');

describe('HTML report viewer', () => {
  const work = path.join(tmp, 'pipeline');
  const out = path.join(work, 'out');
  const file = path.join(out, 'storydiff-report.html');

  before(() => {
    captureAndDiff(work, out);
    ok(script('html-report.ts', ['--report', path.join(out, 'report.json')], work, PR_ENV));
  });

  /** A copy of the report, next to it, with its data changed by `edit`. */
  const variant = (name: string, edit: (data: ReportData) => void): string => {
    const html = fs.readFileSync(file, 'utf8');
    const start = html.indexOf('>', html.indexOf('id="report-data"')) + 1;
    const end = html.indexOf('</script>', start);
    const data: unknown = JSON.parse(html.slice(start, end));
    edit(data as ReportData);
    const copy = path.join(out, `${name}.html`);
    fs.writeFileSync(copy, html.slice(0, start) + JSON.stringify(data).replace(/</g, '\\u003c') + html.slice(end));
    return copy;
  };

  describe('on a phone', () => {
    let browser: Browser;
    before(async () => {
      browser = await chromium.launch();
    });
    after(() => browser.close());

    it('uses the whole screen, and pinch and double tap zoom the stage, also over a rendered story', async () => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 800 },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 2,
      });
      const page = await context.newPage();
      await page.goto(`file://${file}#card--default__light:overlay`);
      assert.equal(await page.locator('#stage iframe').count(), 2); // rendered
      assert.equal(await page.locator('.app').evaluate((el) => getComputedStyle(el).padding), '0px');
      const stage = (await page.locator('#stage').boundingBox())!;
      assert.ok(stage.x <= 1 && stage.width >= 388, JSON.stringify(stage));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(
        await page
          .locator('#stage iframe')
          .first()
          .evaluate((el) => getComputedStyle(el).pointerEvents),
        'none',
      );

      // The zoom as a number (the label says "Fit" at the Fit stop).
      const zoom = (): Promise<number> =>
        page
          .locator('#stage .canvas')
          .first()
          .evaluate((el) => Number((el as HTMLElement).style.getPropertyValue('--zoom')));
      const cdp = await context.newCDPSession(page);
      const touch = (type: string, points: { x: number; y: number }[]) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) } as never);
      const cy = stage.y + stage.height / 2;
      assert.equal(await page.locator('#zoom-value').innerText(), 'Fit'); // a 1280px story on a phone opens whole
      const before = await zoom();
      // Pinches, one right after the other: a pinch is never half of a double tap.
      for (let n = 0; n < 2; n++) {
        await touch('touchStart', [
          { x: 170, y: cy },
          { x: 220, y: cy },
        ]);
        for (let k = 1; k <= 8; k++)
          await touch('touchMove', [
            { x: 170 - k * 8, y: cy },
            { x: 220 + k * 8, y: cy },
          ]);
        await touch('touchEnd', []);
      }
      const pinched = await zoom();
      assert.ok(pinched > 1 && pinched > before, `${before} -> ${pinched}`);

      // Double tap: back to actual size.
      const tap = async (): Promise<void> => {
        await touch('touchStart', [{ x: 195, y: cy }]);
        await touch('touchEnd', []);
      };
      await tap();
      await tap();
      await page.waitForFunction(
        (z) => Number((document.querySelector('#stage .canvas') as HTMLElement).style.getPropertyValue('--zoom')) !== z,
        pinched,
      );
      assert.equal(await page.locator('#zoom-value').innerText(), '100%'); // and it scrolls

      // Pinch in: down to Fit, and no further.
      for (let n = 0; n < 2; n++) {
        await touch('touchStart', [
          { x: 100, y: cy },
          { x: 290, y: cy },
        ]);
        for (let k = 1; k <= 8; k++)
          await touch('touchMove', [
            { x: 100 + k * 11, y: cy },
            { x: 290 - k * 11, y: cy },
          ]);
        await touch('touchEnd', []);
      }
      assert.equal(await page.locator('#zoom-value').innerText(), 'Fit');
      await context.close();
    });

    it('lets a finger move a rendered story on a touch screen with a fine pointer too, such as a laptop', async () => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      await page.goto(`file://${file}#button--primary__dark:1up`);
      assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), false);
      await page.locator('#stage iframe.layer-after').waitFor();
      await page.keyboard.press('+');
      await page.keyboard.press('+'); // 200%: it can move
      const frame = page.locator('#stage iframe.layer-after');
      const events = (): Promise<string> => frame.evaluate((el) => getComputedStyle(el).pointerEvents);
      const canvas = page.locator('#stage .canvas').first();
      const cdp = await context.newCDPSession(page);
      const touch = (type: string, points: { x: number; y: number }[]) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) } as never);
      const box = (await frame.boundingBox())!;
      const [x, y] = [720, box.y + Math.min(box.height, 60) / 2];
      assert.equal(await events(), 'auto'); // with the mouse, hover works in the story
      await touch('touchStart', [{ x, y }]);
      await touch('touchEnd', []);
      assert.equal(await events(), 'none'); // a finger: the next ones go to the stage
      const before = (await canvas.boundingBox())!;
      await touch('touchStart', [{ x, y }]);
      for (let k = 1; k <= 6; k++) await touch('touchMove', [{ x: x - k * 20, y }]);
      await touch('touchEnd', []);
      assert.ok((await canvas.boundingBox())!.x < before.x - 60, 'moved by the finger');
      await page.mouse.move(x, y);
      await page.mouse.move(x + 10, y);
      assert.equal(await events(), 'auto'); // the mouse again
      await context.close();
    });

    it('fits a phone on its side: a drawer for the list, one row each for the toolbar, and a tall stage', async () => {
      const context = await browser.newContext({ viewport: { width: 874, height: 402 }, hasTouch: true, isMobile: true });
      const page = await context.newPage();
      await page.goto(`file://${file}`);
      assert.equal(await page.locator('#show-list').isVisible(), true);
      const sidebar = (await page.locator('.sidebar').boundingBox())!;
      assert.ok(sidebar.x + sidebar.width <= 1, `the list is off-canvas: ${JSON.stringify(sidebar)}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const toolbar = (await page.locator('.toolbar').boundingBox())!;
      assert.ok(toolbar.x + toolbar.width <= 874, JSON.stringify(toolbar));
      const stage = (await page.locator('#stage').boundingBox())!;
      assert.ok(stage.height >= 240, `stage is ${stage.height}px tall`);
      for (const sel of ['.detail-head', '.toolbar', '.detail-foot']) {
        const box = await page.locator(sel).evaluate((el) => ({ right: el.getBoundingClientRect().right }));
        assert.ok(box.right <= 874, sel);
      }
      await context.close();
    });

    it('keeps the header and toolbar inside the screen', async () => {
      const context = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
      const page = await context.newPage();
      await page.goto(`file://${file}`);
      for (const sel of ['.detail-head', '.toolbar', '.detail-foot']) {
        assert.equal(await page.locator(sel).evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true, sel);
      }
      await context.close();
    });
  });

  describe('in the browser', () => {
    let browser: Browser;
    let page: Page;
    const errors: string[] = [];
    const text = (selector: string): Promise<string> => page.locator(selector).innerText();
    const pressed = (selector: string): Promise<string | null> => page.locator(selector).getAttribute('aria-pressed');
    // The tally and the compare modes are radio groups: one choice at a time.
    const checked = (selector: string): Promise<string | null> => page.locator(selector).getAttribute('aria-checked');

    before(async () => {
      browser = await chromium.launch();
      page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await page.goto(`file://${file}`);
    });
    after(() => browser.close());

    it('opens on the first changed story, in 2 up', async () => {
      assert.equal(await text('#story-title'), 'UI / Button › Primary');
      assert.equal(await text('#position'), '1 of 7'); // stories, not captures: each is in two themes
      assert.equal(await page.locator('#stage .pane').count(), 2);
      assert.equal(await text('#approve-text'), 'approve changes UI/Button › Primary');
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
      await page.goto(`file://${file}#button--primary__dark:overlay`); // as the test above left it
    });

    it('blends before and after with the opacity slider', async () => {
      const opacity = (): Promise<string> => page.locator('#stage .layer-after').evaluate((el) => getComputedStyle(el).opacity);
      assert.equal(await opacity(), '0.5');
      await page.locator('#opacity').fill('20');
      assert.equal(await opacity(), '0.2');
      assert.equal(await text('#opacity-value'), '20%');
    });

    it('shows the old version while B is held', async () => {
      const visibility = (): Promise<string> => page.locator('#stage .layer-after').evaluate((el) => getComputedStyle(el).visibility);
      await page.keyboard.down('b');
      assert.equal(await visibility(), 'hidden');
      await page.keyboard.up('b');
      assert.equal(await visibility(), 'visible');
    });

    it('shows the old version only where it has a place, and lets go of B with the window', async () => {
      const isHeld = (): Promise<number> => page.locator('#stage.showing-before').count();
      await page.keyboard.press('2'); // 1 up
      await page.keyboard.down('b');
      assert.equal(await isHeld(), 1);
      // B let go in another window (after Alt-Tab) never comes back up here.
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      assert.equal(await isHeld(), 0);
      await page.keyboard.up('b');
      // 2 up shows both already: B there blanked the new version.
      await page.keyboard.press('1');
      await page.keyboard.down('b');
      assert.equal(await isHeld(), 0);
      assert.equal(
        await page
          .locator('#stage .pane >> nth=1')
          .locator('.layer-after')
          .evaluate((el) => getComputedStyle(el).visibility),
        'visible',
      );
      await page.keyboard.up('b');
      await page.keyboard.press('4');
    });

    it('swipes between before and after', async () => {
      await page.keyboard.press('3');
      const clip = (): Promise<string> => page.locator('#stage .layer-after').evaluate((el) => (el as HTMLElement).style.clipPath);
      assert.equal(await clip(), 'inset(0px 0px 0px 640px)'); // the middle of a 1280px wide screenshot
      await page.locator('#stage .divider').focus();
      await page.keyboard.press('ArrowLeft');
      assert.equal(await clip(), 'inset(0px 0px 0px 614.4px)');
    });

    it('moves the divider with the pointer', async () => {
      await page.goto(`file://${file}#button--primary__dark:swipe`);
      await page.reload();
      const clipLeft = async (): Promise<number> =>
        Number(
          /^inset\(0px 0px 0px ([\d.]+)px\)$/.exec(
            await page.locator('#stage .layer-after').evaluate((el) => (el as HTMLElement).style.clipPath),
          )?.[1],
        );
      await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running')); // the story has settled
      const handle = (await page.locator('#stage .divider').boundingBox())!;
      const story = (await page.locator('#stage .layer-after').boundingBox())!;
      const y = handle.y + handle.height / 2;
      await page.mouse.move(handle.x + handle.width / 2, y);
      await page.mouse.down();
      await page.mouse.move(story.x + story.width / 4, y, { steps: 5 }); // a quarter into the story
      await page.mouse.up();
      const left = await clipLeft();
      assert.ok(Math.abs(left - 320) < 2, `a quarter of the 1280px screenshot: ${left}`);
    });

    it('zooms in, and back to actual size', async () => {
      assert.equal(await text('#zoom-value'), 'Fit'); // the 1280px story is wider than its pane
      await page.keyboard.press('+');
      assert.equal(await text('#zoom-value'), '100%');
      await page.keyboard.press('+');
      assert.equal(await text('#zoom-value'), '200%');
      await page.keyboard.press('0');
      assert.equal(await text('#zoom-value'), '100%');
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

    it('shows the rendered stories in every mode', async () => {
      await page.goto(`file://${file}`);
      await page.reload();
      const stage = page.locator('#stage');
      assert.equal(await page.locator('#rendered').count(), 0); // no screenshot mode to switch to
      assert.equal(await stage.locator('iframe').count(), 2);
      assert.equal(await stage.locator('img').count(), 0);
      for (const frame of await stage.locator('iframe').all()) {
        assert.equal(await frame.getAttribute('sandbox'), 'allow-same-origin'); // and never allow-scripts
        assert.equal(await frame.getAttribute('scrolling'), 'no');
        const doc = (await frame.getAttribute('srcdoc'))!;
        assert.ok(doc.length > 0);
        assert.doesNotMatch(doc, /<script/i);
        assert.match(doc, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; /);
      }
      // The frame shows the story: a red box on the left, a blue one on the right.
      const red = page.frameLocator('#stage iframe').first().locator('#storybook-root > div');
      await red.waitFor();
      assert.equal(await red.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(255, 0, 0)');
      // The same keys keep working in the other modes, which show the stories rendered too.
      for (const key of ['2', '3', '4']) {
        await page.keyboard.press(key);
        assert.equal(await stage.locator('iframe').count(), 2);
        assert.equal(await stage.locator('.pane').count(), 1);
      }
      assert.equal(await stage.locator('img').count(), 0);
      await page.keyboard.press('1');
      assert.equal(await stage.locator('iframe').count(), 2);
      await page.keyboard.press('r'); // R does nothing now
      assert.equal(await stage.locator('iframe').count(), 2);
    });

    it('fits every rendered frame to its whole story, without scrollbars', async () => {
      // Ghost sticks 60px out below its 40px box.
      await page.goto(`file://${file}#button--ghost__light`);
      await page.reload();
      const frame = page.locator('#stage iframe');
      assert.equal(await frame.count(), 1);
      await page.waitForFunction(() => (document.querySelector('#stage iframe') as HTMLElement).offsetHeight >= 100);
      for (const which of [
        '#button--ghost__light',
        '#card--default__light:swipe',
        '#card--default__light:overlay',
        '#card--default__light',
      ]) {
        await page.goto(`file://${file}${which}`);
        await page.reload();
        for (const el of await page.locator('#stage iframe').elementHandles()) {
          const inner = (await el.contentFrame())!;
          await inner.waitForLoadState('load');
          const m = await inner.evaluate(() => {
            const d = document.documentElement;
            return {
              sw: d.scrollWidth,
              cw: d.clientWidth,
              sh: d.scrollHeight,
              ch: d.clientHeight,
              bh: document.body.scrollHeight,
              bw: document.body.scrollWidth,
            };
          });
          const box = await el.evaluate((f) => ({ w: (f as HTMLElement).offsetWidth, h: (f as HTMLElement).offsetHeight }));
          assert.ok(m.sh <= m.ch && m.sw <= m.cw, `${which} scrolls: ${JSON.stringify(m)}`);
          assert.ok(
            box.w >= Math.max(m.sw, m.bw) && box.h >= Math.max(m.sh, m.bh),
            `${which} frame ${JSON.stringify(box)} < content ${JSON.stringify(m)}`,
          );
        }
      }
      // The canvas grew with the frame, and the swipe still clips at half of it.
      await page.goto(`file://${file}#button--ghost__light`);
      await page.reload();
      await page.waitForFunction(() => (document.querySelector('#stage .canvas') as HTMLElement).offsetHeight >= 100);
      await page.goto(`file://${file}#card--default__light:swipe`);
      await page.reload();
      const swipe = await page
        .locator('#stage .layer-after')
        .evaluate((el) => ({ clip: (el as HTMLElement).style.clipPath, canvas: (el.parentElement as HTMLElement).offsetWidth }));
      assert.equal(swipe.clip, `inset(0px 0px 0px ${swipe.canvas / 2}px)`);
    });

    it('measures a story as tall as its frame at its captured size, so that it does not grow each time it opens', async () => {
      // A story at least as tall as its viewport, and 10 px more.
      const tall = variant('viewport-tall', (data) =>
        data.items.forEach((item) =>
          Object.values(item.snapshots ?? {}).forEach((snapshot) => {
            snapshot.html = snapshot.html.replace(
              'id="storybook-root"',
              'id="storybook-root" style="min-height:100vh;padding-bottom:10px"',
            );
          }),
        ),
      );
      const height = async (): Promise<number> => {
        await page.frameLocator('#stage iframe').locator('#storybook-root').waitFor();
        await page.waitForTimeout(300); // the load, and the fonts
        return page.locator('#stage iframe').evaluate((el) => (el as HTMLElement).offsetHeight);
      };
      await page.goto(`file://${tall}#badge--tiny__light`);
      assert.equal(await height(), 30); // 20 px, as captured, and the 10
      await page.keyboard.press('k');
      await page.keyboard.press('j');
      assert.equal(await text('#story-title'), 'UI / Badge › Tiny');
      assert.equal(await height(), 30);
    });

    it("keeps the page's keys after a click in a rendered story", async () => {
      const clickStory = async (): Promise<void> => {
        await page.frameLocator('#stage iframe.layer-after').locator('#storybook-root').waitFor();
        const box = (await page.locator('#stage iframe.layer-after').boundingBox())!;
        await page.mouse.click(box.x + 10, box.y + 10);
        assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'IFRAME'); // the story has the keyboard
      };
      await page.goto(`file://${file}#card--default__light`);
      await page.reload();
      await clickStory();
      await page.keyboard.press('4');
      assert.equal(await checked('#modes [data-mode="overlay"]'), 'true');
      await clickStory();
      const at = await text('#position');
      await page.keyboard.press('j');
      assert.notEqual(await text('#position'), at);
    });

    it('keeps a rendered story in place when a link or a form in it is used', async () => {
      await page.goto(`file://${file}#card--default__light`);
      await page.reload();
      const inner = page.frameLocator('#stage iframe.layer-after');
      await inner.locator('#storybook-root').waitFor();
      const requests: string[] = [];
      await page.route('https://example.com/**', async (route) => {
        requests.push(route.request().url());
        await route.fulfill({ contentType: 'text/html', body: '<p>Another page</p>' });
      });
      // A link and a form, as a story can have.
      await page
        .locator('#stage iframe.layer-after')
        .evaluate((el) =>
          (el as HTMLIFrameElement).contentDocument!.body.insertAdjacentHTML(
            'afterbegin',
            '<a id="link" href="https://example.com/pricing" style="position:absolute;z-index:9;left:0;top:0;width:60px;height:30px">Pricing</a>' +
              '<form action="https://example.com/signup"><input id="field" style="position:absolute;z-index:9;left:80px;top:0;width:60px">' +
              '<button id="send" style="position:absolute;z-index:9;left:160px;top:0">Send</button></form>',
          ),
        );
      await inner.locator('#link').click();
      await inner.locator('#send').click();
      await inner.locator('#field').fill('hello'); // typed into the story, not the page's keys
      await inner.locator('#field').press('Enter');
      assert.equal(await page.locator('#story-title').innerText(), 'UI / Card › Default');
      await page.waitForTimeout(300);
      assert.equal(await inner.locator('#storybook-root').count(), 1, 'still the story');
      assert.deepEqual(requests, []);
      await page.unroute('https://example.com/**');
    });

    it("keeps its keys, and a story's links shut, where a frame without scripts runs no listeners (Safari)", async () => {
      const safari = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      // The suite runs in Chromium: a listener added to a frame's document does nothing, as in WebKit.
      await safari.addInitScript(() => {
        const original = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentDocument')!;
        Object.defineProperty(HTMLIFrameElement.prototype, 'contentDocument', {
          get(this: HTMLIFrameElement) {
            const doc = original.get!.call(this) as Document | null;
            if (doc) Object.defineProperty(doc, 'addEventListener', { value: () => {}, configurable: true });
            return doc;
          },
        });
      });
      const linked = variant('linked', (data) =>
        data.items.forEach((item) =>
          Object.values(item.snapshots ?? {}).forEach((snapshot) => {
            const link = '<a href="https://example.com/pricing" style="position:absolute;z-index:9;inset:0">Pricing</a>';
            snapshot.html = snapshot.html.replace('id="storybook-root">', `id="storybook-root">${link}`);
          }),
        ),
      );
      await safari.goto(`file://${linked}#card--default__light`);
      const frame = safari.locator('#stage iframe.layer-after');
      await safari.frameLocator('#stage iframe.layer-after').locator('a').waitFor();
      await safari.waitForTimeout(300);
      const box = (await frame.boundingBox())!;
      await safari.mouse.click(box.x + 10, box.y + 10);
      await safari.waitForTimeout(300);
      assert.equal(await safari.frameLocator('#stage iframe.layer-after').locator('#storybook-root').count(), 1, 'still the story');
      await safari.keyboard.press('4');
      assert.equal(await safari.locator('#modes [data-mode="overlay"]').getAttribute('aria-checked'), 'true');
      await safari.close();
    });

    it('shows every unchanged story, rendered, without screenshots or a Viewed button', async () => {
      await page.goto(`file://${file}`);
      await page.reload();
      await page.click('#tally button[data-status="unchanged"]');
      assert.equal(await page.locator('.row').count(), 2); // Ghost and Badge (Switch changed in dark)
      // Rows have no preview: no thumbnail and no frame in the list.
      assert.equal(await page.locator('#list img, #list iframe, #list .thumb').count(), 0);
      assert.equal(await text('#position'), '1 of 2');
      assert.match(await text('#story-facts'), /Unchanged/);
      assert.equal(await page.locator('#stage iframe').count(), 1);
      assert.equal(await page.locator('#stage img').count(), 0);
      assert.equal(await page.locator('#viewed').isHidden(), true);
      assert.equal(await page.locator('#modes').isHidden(), true);
      await page.waitForURL(/#button--ghost__/);
      const first = page.url();
      await page.keyboard.press('j');
      assert.equal(await text('#position'), '2 of 2');
      await page.waitForURL((url) => url.href !== first);
      assert.equal(await page.locator('#stage iframe').count(), 1);
      assert.equal(await text('#progress-text'), '0 of 9 viewed'); // progress is for what changed
    });

    it('opens at 100%, keeps a story that fits in place, and limits the zoom to the stops', async () => {
      await page.goto(`file://${file}`);
      await page.reload();
      await page.keyboard.press('f'); // hide the list: the pane is then wide enough for the 1280px story
      await page.keyboard.press('2'); // 1 up
      await page.waitForTimeout(600);
      assert.equal(await text('#zoom-value'), '100%');
      assert.equal(await page.locator('#zoom-out').isDisabled(), true); // it fits: nothing below 100%
      const pane = page.locator('#stage .pane').first();
      const box = (await pane.boundingBox())!;
      const canvas = page.locator('#stage .canvas').first();
      const drag = async (dx: number, dy: number): Promise<void> => {
        // From the top of the pane, so the drag starts on the stage and not on a rendered frame.
        const [x, y] = [box.x + box.width / 2, box.y + 20];
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 4 });
        await page.mouse.up();
      };
      // Sent directly: Playwright's mouse.wheel waits for a scroll that the stage cancels.
      const wheel = (dx: number, dy: number) =>
        page
          .locator('#stage')
          .evaluate(
            (el, [x, y]) => el.dispatchEvent(new WheelEvent('wheel', { deltaX: x, deltaY: y, bubbles: true, cancelable: true })),
            [dx, dy],
          );

      // At 100% the story is centred at its actual size (1280 × 40), and cannot be moved.
      const actual = (await canvas.boundingBox())!;
      assert.equal(Math.round(actual.width), 1280);
      assert.ok(Math.abs(actual.x - box.x - (box.width - 1280) / 2) < 1, 'centred');
      assert.equal(await page.locator('#stage.pannable').count(), 0);
      await drag(-300, -200);
      await wheel(300, 300);
      assert.deepEqual(await canvas.boundingBox(), actual);

      // 200%, then 400%, and no further; it moves only up to its edges.
      await page.keyboard.press('+');
      assert.equal(await text('#zoom-value'), '200%');
      await page.keyboard.press('+');
      assert.equal(await text('#zoom-value'), '400%');
      assert.equal(await page.locator('#zoom-in').isDisabled(), true);
      await page.keyboard.press('+');
      assert.equal(await text('#zoom-value'), '400%');
      assert.equal(await page.locator('#stage.pannable').count(), 1);
      const zoomed = (await canvas.boundingBox())!;
      await drag(-5000, 0);
      const left = (await canvas.boundingBox())!;
      assert.notEqual(left.x, zoomed.x, 'a zoomed-in story can be moved');
      assert.ok(
        left.x + left.width > box.x + box.width - 60 && left.x + left.width <= box.x + box.width,
        `right edge ${left.x + left.width} stops at the pane's ${box.x + box.width}`,
      );
      await wheel(-9000, 0);
      const right = (await canvas.boundingBox())!;
      assert.ok(right.x >= box.x && right.x < box.x + 60, `left edge ${right.x} stops at the pane's ${box.x}`);
      await page.keyboard.press('-');
      assert.equal(await text('#zoom-value'), '200%');
      await page.keyboard.press('0');
      assert.equal(await text('#zoom-value'), '100%');
      await page.keyboard.press('f'); // the list again
      await page.keyboard.press('1');
    });

    it('opens a story wider than the pane at Fit, and offers no zoom below it', async () => {
      await page.goto(`file://${file}#button--primary__dark`);
      await page.reload();
      await page.waitForTimeout(600);
      assert.equal(await text('#zoom-value'), 'Fit'); // 1280px in a pane of about 640: whole, not a cropped corner
      assert.equal(await page.locator('#zoom-out').isDisabled(), true);
      assert.equal(await page.locator('#stage.pannable').count(), 0);
      const pane = (await page.locator('#stage .pane').first().boundingBox())!;
      const fitted = (await page.locator('#stage .canvas').first().boundingBox())!;
      assert.ok(fitted.width < pane.width && fitted.x >= pane.x, 'all of it in the pane');
      await page.keyboard.press('-');
      assert.equal(await text('#zoom-value'), 'Fit');
      await page.keyboard.press('+');
      assert.equal(await text('#zoom-value'), '100%'); // it scrolls
      assert.equal(await page.locator('#stage.pannable').count(), 1);
      const canvas = (await page.locator('#stage .canvas').first().boundingBox())!;
      assert.equal(Math.round(canvas.width), 1280);
      await page.keyboard.press('-');
      assert.equal(await text('#zoom-value'), 'Fit');
      await page.keyboard.press('0'); // actual size
      assert.equal(await text('#zoom-value'), '100%');
      // Ctrl-wheel stays within [Fit, 400%].
      const ctrlWheel = (dy: number) =>
        page
          .locator('#stage')
          .evaluate(
            (el, d) => el.dispatchEvent(new WheelEvent('wheel', { deltaY: d, ctrlKey: true, bubbles: true, cancelable: true })),
            dy,
          );
      await ctrlWheel(-5000);
      assert.equal(await text('#zoom-value'), '400%');
      await ctrlWheel(5000);
      assert.equal(await text('#zoom-value'), 'Fit');
      await page.keyboard.press('0');
    });

    it('keeps the zoom when the mode shown is chosen again, and when the window changes size', async () => {
      await page.goto(`file://${file}#button--primary__dark`);
      await page.reload();
      await page.keyboard.press('+');
      await page.keyboard.press('+');
      assert.equal(await text('#zoom-value'), '200%');
      await page.keyboard.press('1'); // 2 up, as it is
      await page.setViewportSize({ width: 1400, height: 880 });
      await page.waitForTimeout(200);
      assert.equal(await text('#zoom-value'), '200%');
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.keyboard.press('0');
    });

    it('keeps the focus on a zoom button that reaches its limit', async () => {
      await page.goto(`file://${file}#button--primary__dark`);
      await page.reload();
      await page.locator('#zoom-in').focus();
      for (let n = 0; n < 3; n++) await page.keyboard.press('Enter'); // Fit, 100%, 200%, 400%
      assert.equal(await text('#zoom-value'), '400%');
      assert.equal(await page.locator('#zoom-in').getAttribute('aria-disabled'), 'true');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'zoom-in');
      await page.keyboard.press('Enter');
      assert.equal(await text('#zoom-value'), '400%');
      await page.keyboard.press('0');
    });

    it('leaves the wheel and an up or down drag to the page, unless they zoom or move the story', async () => {
      await page.goto(`file://${file}#button--primary__dark`);
      await page.reload();
      await page.waitForTimeout(600);
      // NOTE: a plain object type: Playwright's serializable type for WheelEventInit is too deep for tsc.
      const wheel = (init: { deltaX?: number; deltaY?: number; ctrlKey?: boolean }): Promise<boolean> =>
        page.locator('#stage').evaluate((el, i) => {
          const event = new WheelEvent('wheel', { ...i, bubbles: true, cancelable: true });
          el.dispatchEvent(event);
          return event.defaultPrevented;
        }, init);
      const touchAction = (): Promise<string> => page.locator('#stage').evaluate((el) => getComputedStyle(el).touchAction);
      assert.equal(await text('#zoom-value'), 'Fit');
      assert.equal(await wheel({ deltaY: 100 }), false, 'the story fits: the page scrolls');
      assert.equal(await touchAction(), 'pan-y');
      await page.keyboard.press('0'); // 100%: wider than the pane
      assert.equal(await touchAction(), 'none');
      assert.equal(await wheel({ deltaX: 100 }), true, 'moves the story');
      assert.equal(await wheel({ deltaX: -100000 }), true, 'back to its edge');
      assert.equal(await wheel({ deltaX: -100 }), false, 'at its edge: the page scrolls');
      assert.equal(await wheel({ deltaY: 100 }), false, '40 px tall: up and down are the page');
      await page.keyboard.press('-'); // Fit
      assert.equal(await wheel({ deltaY: -50, ctrlKey: true }), true, 'zooms');
      await page.keyboard.press('-');
      // Ctrl and the wheel over the rendered story zoom the story too, not the page.
      const isZoomPrevented = await page.locator('#stage iframe.layer-after').evaluate((el) => {
        const win = (el as HTMLIFrameElement).contentWindow as Window & typeof globalThis;
        const event = new win.WheelEvent('wheel', {
          deltaY: -50,
          ctrlKey: true,
          clientX: 10,
          clientY: 10,
          bubbles: true,
          cancelable: true,
        });
        win.document.body.dispatchEvent(event);
        return event.defaultPrevented;
      });
      assert.equal(isZoomPrevented, true);
      assert.notEqual(await text('#zoom-value'), 'Fit');
      await page.keyboard.press('0');

      // In another page's frame (the website's sample), the wheel over the stage scrolls that page.
      const embed = path.join(out, 'embed.html');
      fs.writeFileSync(
        embed,
        '<!doctype html><body style="margin:0"><iframe src="storydiff-report.html#button--primary__dark" style="width:1200px;height:700px;border:0"></iframe><div style="height:3000px"></div></body>',
      );
      const host = await browser.newPage({ viewport: { width: 1300, height: 800 } });
      await host.goto(`file://${embed}`);
      const report = host.frameLocator('iframe');
      await report.locator('#stage iframe').first().waitFor();
      const stage = (await report.locator('#stage').boundingBox())!;
      await host.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
      await host.mouse.wheel(0, 150);
      await host.waitForFunction(() => scrollY > 0);
      await host.close();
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

    describe('diff controls', () => {
      const open = async (hash: string): Promise<void> => {
        await page.goto('about:blank'); // the page writes its link late: it could write the last story over this one
        await page.goto(`file://${file}${hash}`);
        await page.evaluate(() => localStorage.clear());
        await page.reload();
      };

      it('paints exactly the changed pixels over the new version, by default', async () => {
        await open('#button--primary__dark');
        assert.equal(await pressed('#diff-toggle'), 'true');
        const mask = page.locator('#stage .layer-diff[data-ready]');
        await mask.waitFor();
        assert.equal(await page.locator('#stage .layer-diff').count(), 1);
        assert.equal(await page.locator('#stage .pane >> nth=1').locator('.layer-diff').count(), 1); // in the After pane only
        assert.equal(await page.locator('#stage .pane >> nth=0').locator('.layer-diff').count(), 0);
        const info = await mask.evaluate((el) => {
          const c = el as HTMLCanvasElement;
          const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
          let opaque = 0;
          for (let n = 3; n < d.length; n += 4) if (d[n] === 255) opaque++;
          const s = getComputedStyle(c);
          return {
            opaque,
            w: c.width,
            h: c.height,
            cssW: s.width,
            cssH: s.height,
            events: s.pointerEvents,
            opacity: s.opacity,
            rgb: [d[0], d[1], d[2]],
          };
        });
        assert.equal(info.opaque, 32000);
        assert.deepEqual([info.w, info.h, info.cssW, info.cssH], [PAGE_WIDTH, 40 * SCALE, '1280px', '40px']);
        assert.equal(info.events, 'none');
        assert.equal(info.opacity, '0.85');
      });

      it('hides and shows it with D, and remembers that', async () => {
        await page.keyboard.press('d');
        assert.equal(await page.locator('#stage .layer-diff').count(), 0);
        assert.equal(await pressed('#diff-toggle'), 'false');
        await page.reload();
        assert.equal(await pressed('#diff-toggle'), 'false');
        assert.equal(await page.locator('#stage .layer-diff').count(), 0);
        await page.keyboard.press('d');
        assert.equal(await page.locator('#stage .layer-diff').count(), 1);
        await page.reload();
        assert.equal(await pressed('#diff-toggle'), 'true');
      });

      it('follows the swipe, and is over the after version in 1 up and overlay', async () => {
        for (const key of ['2', '3', '4']) {
          await page.keyboard.press(key);
          assert.equal(await page.locator('#stage .layer-diff').count(), 1, key);
        }
        await page.keyboard.press('3');
        const clips = await page.evaluate(() =>
          ['.layer-after', '.layer-diff'].map((s) => (document.querySelector(`#stage ${s}`) as HTMLElement).style.clipPath),
        );
        assert.equal(clips[0], clips[1]);
        assert.notEqual(clips[1], '');
        await page.keyboard.press('1');
      });

      it('focuses on the changes with X', async () => {
        assert.equal(await page.locator('#stage .layer-focus').count(), 0);
        await page.keyboard.press('x');
        assert.equal(await pressed('#diff-focus'), 'true');
        assert.equal(await page.locator('#stage .layer-focus').count(), 1);
        await page.locator('#stage .layer-focus[data-ready]').waitFor();
        const alphas = await page.locator('#stage .layer-focus').evaluate((el) => {
          const c = el as HTMLCanvasElement;
          const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
          return { first: d[3], last: d.at(-1) ?? 0 };
        });
        assert.equal(alphas.first, 0); // the 200px box on the left changed: clear
        assert.ok(alphas.last > 100, `the far right is dimmed: ${alphas.last}`);
        await page.keyboard.press('x');
        assert.equal(await page.locator('#stage .layer-focus').count(), 0);
      });

      it('flashes the changes with S, which turns Diff on', async () => {
        await page.keyboard.press('d');
        assert.equal(await page.locator('#stage .layer-diff').count(), 0);
        await page.keyboard.press('s');
        assert.equal(await pressed('#diff-flash'), 'true');
        assert.equal(await pressed('#diff-toggle'), 'true');
        assert.equal(await page.locator('#stage.flashing').count(), 1);
        // The highlight alternates between green and purple, in steps; one of the two is always showing.
        await page.locator('#stage .layer-alt[data-ready]').waitFor();
        const colors = new Set<string>();
        for (let n = 0; n < 40; n++) {
          colors.add(
            await page.evaluate(() => {
              const [a = 0, b = 0] = ['.layer-diff', '.layer-alt'].map((s) =>
                Number(getComputedStyle(document.querySelector(`#stage ${s}`)!).opacity),
              );
              return a > 0 && b === 0 ? 'green' : b > 0 && a === 0 ? 'purple' : `mixed ${a} ${b}`;
            }),
          );
          await page.waitForTimeout(37);
        }
        assert.deepEqual([...colors].sort(), ['green', 'purple']);
        const purple = await page.locator('#stage .layer-alt').evaluate((el) => {
          const c = el as HTMLCanvasElement;
          const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
          for (let n = 0; n < d.length; n += 4) if (d[n + 3] === 255) return [d[n], d[n + 1], d[n + 2]];
          return null;
        });
        assert.deepEqual(purple, [180, 77, 255]);
        await page.keyboard.press('d'); // no highlight, nothing to blink
        assert.equal(await pressed('#diff-flash'), 'false');
        assert.equal(await page.locator('#stage.flashing').count(), 0);
        assert.equal(await page.locator('#stage .layer-alt').count(), 0);
        await page.keyboard.press('d');
      });

      it('flashes slowly with reduced motion, still in turns', async () => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await open('#button--primary__dark');
        await page.keyboard.press('s');
        await page.locator('#stage .layer-alt[data-ready]').waitFor();
        const timing = (selector: string): Promise<string[]> =>
          page.locator(selector).evaluate((el) => [getComputedStyle(el).animationName, getComputedStyle(el).animationDuration]);
        assert.deepEqual(await timing('#stage .layer-diff'), ['flash-a', '2s']);
        assert.deepEqual(await timing('#stage .layer-alt'), ['flash-b', '2s']);
        await page.keyboard.press('s');
        await page.emulateMedia({ reducedMotion: null });
      });

      it('lists the three in the command menu and shows their keys in tooltips', async () => {
        await page.keyboard.press('ControlOrMeta+k');
        await page.keyboard.type('diff');
        assert.equal(await page.locator('[data-slot="command-item-label"]').count(), 3);
        await page.keyboard.press('Escape');
        await page.locator('#palette').waitFor({ state: 'hidden' });
        const tip = page.locator('[role="tooltip"]');
        for (const [id, key] of [
          ['#diff-toggle', 'D'],
          ['#diff-focus', 'X'],
          ['#diff-flash', 'S'],
        ] as const) {
          await page.locator(id).hover();
          await page.waitForFunction(
            (k) => document.querySelector('[role="tooltip"]')?.querySelector('[data-slot="kbd"]')?.textContent === k,
            key,
          );
          await tip.waitFor({ state: 'visible' });
        }
        await page.mouse.move(0, 0);
      });

      it('is hidden, and does nothing, unless the story changed and has a diff', async () => {
        const group = page.locator('.diff-controls');
        await open('#button--primary__dark');
        assert.equal(await group.isVisible(), true);
        for (const hash of ['#button--ghost__light', '#tooltip--new__light', '#legacy--old__light']) {
          // unchanged, added, removed
          await open(hash);
          assert.equal(await group.isHidden(), true, hash);
          await page.keyboard.press('d');
          await page.keyboard.press('x');
          await page.keyboard.press('s');
          assert.equal(await page.locator('#stage .layer-diff, #stage .layer-focus, #stage .layer-alt').count(), 0, hash);
          await page.locator('#stage iframe').first().waitFor();
        }
        await open('#button--primary__dark'); // and back
        assert.equal(await group.isVisible(), true);
      });

      it('maps the old Differences link to 2 up with the highlight on', async () => {
        await open('#button--primary__dark:diff');
        assert.equal(await checked('#modes [data-mode="2up"]'), 'true');
        assert.equal(await page.locator('#stage .layer-diff').count(), 1);
        await open('#card--default__light:side');
        assert.equal(await checked('#modes [data-mode="2up"]'), 'true');
      });
    });

    describe('scrollbars', () => {
      const bars = (axis: string): ReturnType<Page['locator']> => page.locator(`#stage .pane >> nth=0`).locator(`.scrollbar.${axis}`);
      it('are not there while the story is fitted', async () => {
        await page.goto(`file://${file}#button--primary__dark`);
        await page.reload();
        await page.waitForTimeout(500);
        await page.keyboard.press('-'); // Fit
        assert.equal(await text('#zoom-value'), 'Fit');
        assert.equal(await page.locator('#stage .scrollbar:visible').count(), 0);
      });

      it('show on the axis that overflows, and drag the story', async () => {
        await page.keyboard.press('0'); // 100%: the 1280px story is wider than the pane
        assert.equal(await bars('x').isVisible(), true);
        assert.equal(await bars('y').isVisible(), false); // 40px tall: it fits
        assert.equal(await page.locator('#stage .pane >> nth=1').locator('.scrollbar.x').isVisible(), true); // every pane has one
        assert.equal(await bars('x').getAttribute('aria-hidden'), 'true');
        const pane = (await page.locator('#stage .pane >> nth=0').boundingBox())!;
        const canvas = page.locator('#stage .pane >> nth=0').locator('.canvas');
        const thumb = bars('x').locator('.thumb');
        const t0 = (await thumb.boundingBox())!;
        const c0 = (await canvas.boundingBox())!;
        // The wheel pans, and the thumb follows.
        await page
          .locator('#stage')
          .evaluate((el) => el.dispatchEvent(new WheelEvent('wheel', { deltaX: 200, deltaY: 0, bubbles: true, cancelable: true })));
        const t1 = (await thumb.boundingBox())!;
        assert.notEqual(t1.x, t0.x);
        // Dragging the thumb to its end brings the story's far edge to the pane's, within the margin.
        await page.mouse.move(t1.x + t1.width / 2, t1.y + t1.height / 2);
        await page.mouse.down();
        await page.mouse.move(t1.x + 5000, t1.y + t1.height / 2, { steps: 5 });
        await page.mouse.up();
        const c1 = (await canvas.boundingBox())!;
        assert.notEqual(c1.x, c0.x);
        const gap = pane.x + pane.width - (c1.x + c1.width);
        assert.ok(gap >= 0 && gap <= 42, `far edge is ${gap}px from the pane's`);
        const t2 = (await thumb.boundingBox())!;
        const track = (await bars('x').boundingBox())!;
        assert.ok(Math.abs(t2.x + t2.width - (track.x + track.width)) < 1.5);
      });
    });

    describe('accessibility', () => {
      const open = async (hash: string): Promise<void> => {
        await page.goto('about:blank'); // the page writes its link late: it could write the last story over this one
        await page.goto(`file://${file}${hash}`);
        await page.reload();
      };

      it('badges the rows of the stories with violations, the new ones apart', async () => {
        await open('');
        const badge = (story: string): ReturnType<Page['locator']> => page.locator(`.row[data-story="${story}"] .a11y-badge`);
        assert.equal(await page.locator('.a11y-badge').count(), 4); // Card, Ghost, Legacy (its issues were in the base) and Tooltip
        assert.equal(await page.locator('.a11y-badge[data-new]').count(), 2); // Card and Tooltip
        assert.equal((await badge('card--default').innerText()).trim().replace(/\D/g, ''), '1');
        assert.equal(await badge('card--default').getAttribute('data-new'), '');
        assert.equal(await badge('button--ghost').count(), 1);
        assert.equal(await badge('button--ghost').getAttribute('data-new'), null);
        assert.equal(await badge('badge--tiny').count(), 0);
      });

      it('says so in the facts line', async () => {
        await open('#card--default__light');
        assert.match(await text('#story-facts'), /1 accessibility issue \(1 new\)/);
        await open('#button--ghost__light');
        assert.match(await text('#story-facts'), /1 accessibility issue(?! \()/);
        await open('#badge--tiny__light');
        assert.doesNotMatch(await text('#story-facts'), /accessibility/);
      });

      it('opens the panel with A, listing the rule with its New chip', async () => {
        await open('#card--default__light');
        assert.equal(await pressed('#a11y'), 'false');
        assert.equal(await page.locator('#a11y-panel').isHidden(), true);
        await page.keyboard.press('a');
        assert.equal(await pressed('#a11y'), 'true');
        const panel = page.locator('#a11y-panel');
        await panel.waitFor();
        const rule = panel.locator('.a11y-rule');
        assert.equal(await rule.count(), 1);
        assert.match(await rule.locator('.a11y-rule-title').innerText(), /Images must have alternative text/);
        assert.equal(await rule.locator('.a11y-impact').textContent(), 'critical');
        assert.equal(await rule.locator('.a11y-new').innerText(), 'New');
        const link = rule.locator('a');
        assert.match((await link.getAttribute('href'))!, /image-alt/);
        assert.equal(await link.getAttribute('target'), '_blank');
        assert.match((await link.getAttribute('rel'))!, /noopener/);
        assert.equal(await rule.locator('details').getAttribute('open'), null); // collapsed
        assert.match(await rule.locator('.a11y-target').innerText(), /#a11y-img/);
        // The state is remembered, and the old one is not new.
        await page.reload();
        assert.equal(await pressed('#a11y'), 'true');
        await open('#button--ghost__light');
        assert.equal(await page.locator('#a11y-panel .a11y-new').count(), 0);
        assert.equal(await page.locator('#a11y-panel .a11y-rule').count(), 1);
      });

      it('highlights the element in the rendered frame on hover, and keeps it on click', async () => {
        await open('#card--default__light');
        const panel = page.locator('#a11y-panel');
        await panel.waitFor();
        const frame = page.frameLocator('#stage .layer-after');
        const target = frame.locator('#a11y-img');
        await target.waitFor({ state: 'attached' });
        // While the panel is open every violating element is outlined faintly.
        await page.waitForFunction(() =>
          (document.querySelector('#stage .layer-after') as HTMLIFrameElement).contentDocument
            ?.querySelector('#a11y-img')
            ?.hasAttribute('data-storydiff-a11y'),
        );
        assert.equal(await target.getAttribute('data-storydiff-a11y'), 'all');
        const node = panel.locator('.a11y-node').first();
        await node.hover();
        assert.equal(await target.getAttribute('data-storydiff-a11y'), 'active');
        await page.mouse.move(5, 5);
        assert.equal(await target.getAttribute('data-storydiff-a11y'), 'all');
        await node.click();
        await page.mouse.move(5, 5);
        assert.equal(await target.getAttribute('data-storydiff-a11y'), 'active'); // pinned
        await page.keyboard.press('a'); // closing the panel clears it all
        assert.equal(await target.getAttribute('data-storydiff-a11y'), null);
        assert.equal(await page.locator('#a11y-panel').isHidden(), true);
        await page.keyboard.press('a');
      });

      it('keeps the outlines in the rendered frame the same width on screen at any zoom', async () => {
        await open('#card--default__light');
        await page.locator('#a11y-panel').waitFor();
        const frame = page.locator('#stage .layer-after');
        await page.frameLocator('#stage .layer-after').locator('#a11y-img[data-storydiff-a11y]').waitFor({ state: 'attached' });
        const zooms = (): Promise<[number, number]> =>
          frame.evaluate((el) => {
            const doc = (el as HTMLIFrameElement).contentDocument!;
            const canvas = el.parentElement as HTMLElement;
            return [
              Number(getComputedStyle(doc.documentElement).getPropertyValue('--storydiff-zoom')),
              Number(canvas.style.getPropertyValue('--zoom')),
            ];
          });
        const [inFrame, onStage] = await zooms();
        assert.ok(inFrame < 1 && inFrame === onStage, `${inFrame} ${onStage}`); // Fit
        await page.keyboard.press('+');
        await page.keyboard.press('+');
        assert.deepEqual(await zooms(), [2, 2]);
        const style = await frame.evaluate(
          (el) => (el as HTMLIFrameElement).contentDocument!.getElementById('storydiff-a11y-style')!.textContent,
        );
        assert.match(style, /outline:calc\(1px \/ var\(--storydiff-zoom, 1\)\) dashed/);
        await page.keyboard.press('0');
      });

      it('leaves Space to an element of the panel that has the focus', async () => {
        await open('#card--default__light');
        const panel = page.locator('#a11y-panel');
        if (await panel.isHidden()) await page.keyboard.press('a');
        const summary = panel.locator('.a11y-node summary').first();
        await summary.focus();
        await page.keyboard.down(' ');
        assert.equal(await page.locator('#stage.panning').count(), 0, 'not held for the stage');
        await page.keyboard.up(' ');
        assert.equal(
          await panel
            .locator('.a11y-node')
            .first()
            .evaluate((el) => (el as HTMLDetailsElement).open),
          true,
        );
        await page.keyboard.press(' ');
        assert.equal(
          await panel
            .locator('.a11y-node')
            .first()
            .evaluate((el) => (el as HTMLDetailsElement).open),
          false,
        );
      });

      it('highlights on the before frame of a removed story, and on the story of a rule', async () => {
        await open('#legacy--old__light');
        const frame = page.frameLocator('#stage .layer-only');
        await frame.locator('#a11y-img').waitFor({ state: 'attached' });
        await page.locator('#a11y-panel .a11y-rule-head').hover();
        assert.equal(await frame.locator('#a11y-img').getAttribute('data-storydiff-a11y'), 'active');
      });

      it('shows a story with nothing found, and one with no data', async () => {
        await open('#badge--tiny__light');
        assert.match(await text('#a11y-panel'), /No accessibility issues found by axe/);
        assert.match(await text('#a11y-panel'), /only some issues/);
        const missing = path.join(work, 'missing-a11y.html');
        const stripped = fs
          .readFileSync(file, 'utf8')
          .replace(/"a11y":\{"violations":\[\],"incomplete":\[\],"newViolations":\[\],"newNodes":0\}/g, '"a11y":null');
        fs.writeFileSync(missing, stripped);
        await page.goto(`file://${missing}#badge--tiny__light`);
        await page.reload();
        assert.match(await text('#a11y-panel'), /Accessibility was not checked for this story/);
      });

      it('filters the list to stories with issues from the command menu', async () => {
        await open('');
        await page.keyboard.press('ControlOrMeta+k');
        await page.keyboard.type('accessibility issues');
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('.row').count(), 4);
        await page.keyboard.press('ControlOrMeta+k');
        await page.keyboard.type('all stories');
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('.row').count(), 7);
        await page.keyboard.press('ControlOrMeta+k');
        await page.keyboard.type('hide accessibility');
        assert.equal(await page.locator('[data-slot="command-item-label"]').first().innerText(), 'Hide accessibility issues');
        await page.keyboard.press('Escape');
      });

      it('becomes a bottom sheet over the stage on a narrow screen', async () => {
        const narrow = await browser.newPage({ viewport: { width: 390, height: 800 } });
        await narrow.goto(`file://${file}#card--default__light`);
        await narrow.locator('#a11y').click();
        const [panel, stage] = await Promise.all([narrow.locator('#a11y-panel').boundingBox(), narrow.locator('#stage').boundingBox()]);
        assert.ok(panel && stage);
        assert.ok(
          panel.width >= 388 && panel.y > stage.y && panel.y + panel.height <= stage.y + stage.height + 1,
          JSON.stringify({ panel, stage }),
        );
        assert.equal(await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await narrow.close();
      });
    });

    describe('sidebar tree, themes and header', () => {
      const open = async (hash: string): Promise<void> => {
        await page.goto('about:blank'); // the page writes its link late: it could write the last story over this one
        await page.goto(`file://${file}${hash}`);
        await page.evaluate(() => localStorage.clear());
        await page.reload();
      };
      const heading = (title: string): ReturnType<Page['locator']> => page.locator(`.group-toggle[data-title="${title}"]`);
      // NOTE: kept per Storybook: here the repository of the pull request (PR_ENV).
      const collapsedStored = (): Promise<string[]> =>
        page.evaluate(() => JSON.parse(localStorage.getItem('storydiff-collapsed:acme/app') || '[]') as string[]);

      it('files the stories as folder, component and story, with counts', async () => {
        await open('');
        assert.deepEqual(
          await page.locator('.group-toggle').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.title).sort()),
          ['UI', 'UI/Badge', 'UI/Button', 'UI/Card', 'UI/Legacy', 'UI/Switch', 'UI/Tooltip'],
        );
        await assert.doesNotReject(heading('UI').and(page.locator('.tree-folder')).waitFor());
        for (const c of ['Badge', 'Button', 'Card', 'Legacy', 'Switch', 'Tooltip']) {
          assert.equal(await heading(`UI/${c}`).evaluate((el) => el.classList.contains('tree-component')), true, c);
        }
        assert.equal(await heading('UI').getAttribute('aria-expanded'), 'true');
        assert.equal(await heading('UI').locator('.group-count').innerText(), '7');
        assert.equal(await heading('UI/Button').locator('.group-count').innerText(), '2'); // Primary and Ghost
        assert.equal(await heading('UI/Card').locator('.group-count').innerText(), '1');
        assert.equal(await heading('UI/Button').locator('.group-name').innerText(), 'Button');
        assert.equal(await page.locator('#list .thumb, #list iframe').count(), 0);
        // Stories sit under their component.
        assert.equal(await page.locator('.group-toggle[data-title="UI/Button"] ~ .row').first().locator('.name').innerText(), 'Primary');
      });

      it('has one row per story, with its themes and worst result', async () => {
        assert.equal(await page.locator('.row').count(), 7);
        const stories = await page.locator('.row').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.story));
        assert.equal(new Set(stories).size, 7);
        assert.equal(await text('#position'), '1 of 7');
        const sub = (story: string): Promise<string> => page.locator(`.row[data-story="${story}"] .sub`).innerText();
        assert.match(await sub('button--primary'), /^dark \+ light · 32,000 px/);
        assert.match(await sub('switch--on'), /^dark · [\d,]+ px/); // changed in dark only
        assert.equal(await page.locator('.row[data-story="switch--on"]').getAttribute('data-status'), 'changed'); // its worst
        assert.equal(await page.locator('.row[data-story="button--ghost"]').getAttribute('data-status'), 'unchanged');
        assert.equal(await page.locator('.row[data-story="tooltip--new"]').getAttribute('data-status'), 'added');
      });

      it('collapses and expands a section, and remembers it', async () => {
        await open('#button--primary__dark');
        assert.equal(await page.locator('#toggle-sections').count(), 0);
        await heading('UI/Card').click();
        assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator('.row[data-story="card--default"]').count(), 0);
        assert.equal(await page.locator('.row').count(), 6);
        assert.deepEqual(await collapsedStored(), ['UI/Card']);
        await page.reload();
        assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator('.row').count(), 6);
        // A folder takes its components with it.
        await heading('UI').click();
        assert.equal(await page.locator('.row').count(), 0);
        assert.equal(await page.locator('.group-toggle').count(), 1);
        assert.deepEqual((await collapsedStored()).sort(), ['UI', 'UI/Card']);
        await heading('UI').click();
        assert.equal(await page.locator('.row').count(), 6);
        // A search shows every match, collapsed or not, and leaves the sections as they were.
        await page.fill('#search', 'card');
        assert.equal(await page.locator('.row[data-story="card--default"]').count(), 1);
        await heading('UI/Card').click(); // nothing to see: it is not kept either
        await page.fill('#search', ''); // back to Primary, where the search began
        assert.equal(await text('#story-title'), 'UI / Button › Primary');
        assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator('.row').count(), 6);
        assert.deepEqual(await collapsedStored(), ['UI/Card']);
        // A story chosen in the search stays open, and its section opens.
        await page.fill('#search', 'card');
        await page.locator('.row[data-story="card--default"]').click();
        await page.fill('#search', '');
        assert.equal(await text('#story-title'), 'UI / Card › Default');
        assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'true');
        assert.deepEqual(await collapsedStored(), []);
      });

      it('goes back to where the search began when it is cleared, even after a search with no match', async () => {
        await open('#switch--on__dark');
        await page.fill('#search', 'b');
        await page.fill('#search', 'ba'); // opens Badge, as Switch does not match
        assert.equal(await text('#story-title'), 'UI / Badge › Tiny');
        await page.fill('#search', 'bazooka'); // no match: nothing open
        assert.equal(await page.locator('.row').count(), 0);
        await page.fill('#search', '');
        assert.equal(await text('#story-title'), 'UI / Switch › On');
        await page.waitForURL(/#switch--on__dark$/);
      });

      it("keeps each Storybook's collapsed sections apart, and only so many", async () => {
        await open('#button--primary__dark');
        await heading('UI/Card').click();
        // Another Storybook's report, opened from disk too (one storage for both), with no pull request.
        const other = variant('other-storybook', (data) => {
          data.meta.prUrl = '';
          data.items.forEach((item) => (item.title = item.title.replace(/^UI\//, 'Kit/')));
        });
        await page.goto(`file://${other}`);
        assert.equal(await heading('Kit/Card').getAttribute('aria-expanded'), 'true');
        await heading('Kit/Badge').click();
        await page.goto(`file://${file}`);
        assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'false');
        assert.equal(await heading('UI/Badge').getAttribute('aria-expanded'), 'true');
        assert.deepEqual(await collapsedStored(), ['UI/Card']);
        // The list of an older report, shared by all: each report takes its own folders from it.
        await page.evaluate(() => {
          localStorage.clear();
          localStorage.setItem('storydiff-collapsed', JSON.stringify(['UI/Switch', 'Kit/Badge']));
        });
        await page.reload();
        assert.equal(await heading('UI/Switch').getAttribute('aria-expanded'), 'false');
        await page.goto(`file://${other}`);
        assert.equal(await heading('Kit/Badge').getAttribute('aria-expanded'), 'false');
        assert.equal(await heading('Kit/Switch').getAttribute('aria-expanded'), 'true');
        // Only the last 500 are kept.
        await page.goto(`file://${file}`);
        await page.evaluate(() => {
          const old = Array.from({ length: 600 }, (_, n) => `Gone/${n}`);
          localStorage.setItem('storydiff-collapsed:acme/app', JSON.stringify(old));
        });
        await page.reload();
        await heading('UI/Card').click();
        const kept = await collapsedStored();
        assert.equal(kept.length, 500);
        assert.equal(kept.at(-1), 'UI/Card');
      });

      it('moves through the tree with the keyboard, with one Tab stop that follows the open story', async () => {
        await open('#button--primary__dark');
        const focused = (): Promise<string | null> =>
          page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.line ?? null);
        const tabStops = (): Promise<(string | undefined)[]> =>
          page.locator('[role="tree"] [tabindex="0"]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.line));
        assert.deepEqual(await tabStops(), ['s:button--primary']); // the open story's line
        await page.locator('[role="tree"] [tabindex="0"]').focus();
        await page.keyboard.press('ArrowDown'); // the next line, whose story opens
        assert.equal(await focused(), 's:button--ghost');
        assert.equal(await text('#story-title'), 'UI / Button › Ghost');
        assert.deepEqual(await tabStops(), ['s:button--ghost']);
        await page.keyboard.press('ArrowLeft'); // a story: to its component
        assert.equal(await focused(), 'g:UI/Button');
        await page.keyboard.press('ArrowLeft'); // an open component: it closes
        assert.equal(await heading('UI/Button').getAttribute('aria-expanded'), 'false');
        await page.keyboard.press('ArrowRight'); // a closed one: it opens
        assert.equal(await heading('UI/Button').getAttribute('aria-expanded'), 'true');
        await page.keyboard.press('ArrowRight'); // an open one: to its first line
        assert.equal(await focused(), 's:button--primary');
        await page.keyboard.press('Home');
        assert.equal(await focused(), 'g:UI');
        await page.keyboard.press('End');
        assert.equal(await focused(), await page.locator('[role="tree"] [role="treeitem"]').last().getAttribute('data-line'));
        // K, from the tree (End opened the last story): the focus goes on with the open story.
        await page.keyboard.press('Home');
        await page.keyboard.press('k');
        const current = await page.locator('.row[aria-current="true"]').getAttribute('data-line');
        assert.equal(await focused(), current);
        assert.deepEqual(await tabStops(), [current]);
        // A command that filters out the line with the focus: the focus stays in the tree, on the open story.
        await page.keyboard.press('ControlOrMeta+k');
        await page.keyboard.type('added stories');
        await page.keyboard.press('Enter');
        assert.equal(await text('#story-title'), 'UI / Tooltip › New <b>&');
        assert.equal(await focused(), 's:tooltip--new');
        await page.click('#tally button[data-status="added"]');
      });

      it('opens a collapsed section when stepping into it', async () => {
        await open('#button--primary__dark');
        await heading('UI/Card').click();
        assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'false');
        for (let n = 0; n < 7 && (await text('#story-title')) !== 'UI / Card › Default'; n++) await page.keyboard.press('j');
        assert.equal(await text('#story-title'), 'UI / Card › Default');
        assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'true');
        assert.equal(await page.locator('.row[data-story="card--default"]').getAttribute('aria-current'), 'true');
      });

      it('opens a report with no link in the theme last looked at', async () => {
        await open('');
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'dark'); // the first theme
        await page.keyboard.press('t');
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'light');
        await page.goto('about:blank');
        await page.goto(`file://${file}`);
        assert.equal(await text('#story-title'), 'UI / Button › Primary');
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'light');
        assert.equal(await page.evaluate(() => localStorage.getItem('storydiff-theme')), 'light');
      });

      it('switches the theme from the select and with T, keeping the story and its row', async () => {
        await open('#switch--on__dark');
        assert.equal(await page.locator('#theme-field').isVisible(), true);
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'dark');
        assert.match(await text('#story-facts'), /^Changed\s+\d[\d,]* px differ/);
        await page.click('#themes');
        assert.equal(await page.locator('#theme-menu').isVisible(), true);
        // NOTE: the menu's options exist while it is open.
        assert.deepEqual(await page.locator('#theme-menu [role="option"]').allTextContents(), ['Dark', 'Light']);
        assert.equal(await page.locator('#theme-menu [aria-selected="true"]').textContent(), 'Dark');
        await page.keyboard.press('ArrowDown'); // the page's own keys wait while the menu is open
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('#theme-menu').isVisible(), false);
        await page.waitForURL(/#switch--on__light/);
        assert.equal(await text('#story-title'), 'UI / Switch › On');
        assert.match(await text('#story-facts'), /^Unchanged$/);
        assert.equal(await page.locator('.row[aria-current="true"]').getAttribute('data-story'), 'switch--on');
        assert.equal(await page.locator('.row[aria-current="true"]').count(), 1);
        assert.equal(await page.locator('.row').count(), 7);
        assert.equal(
          await text('#position'),
          `${(await page.locator('.row[aria-current="true"]').evaluate((el) => [...document.querySelectorAll('.row')].indexOf(el))) + 1} of 7`,
        );
        await page.keyboard.press('t');
        await page.waitForURL(/#switch--on__dark/);
        assert.match(await text('#story-facts'), /^Changed/);
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'dark');
        assert.equal(await page.locator('.row[aria-current="true"]').getAttribute('data-story'), 'switch--on');
        // J and K keep the theme.
        await page.keyboard.press('j');
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'dark');
        await page.keyboard.press('k');
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'dark');
        // And the command menu offers the other one.
        await page.keyboard.press('ControlOrMeta+k');
        await page.keyboard.type('light theme');
        assert.equal(await page.locator('[data-slot="command-item-label"]').first().innerText(), 'Light theme');
        await page.keyboard.press('Enter');
        await page.waitForURL(/#switch--on__light/);
      });

      it('goes to the next story that is not viewed with N, switching theme where needed', async () => {
        await open('#button--primary__light');
        await page.click('#tally button[data-status="changed"]'); // Switch then shows its dark capture: the light one did not change
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'light');
        let isReached = false;
        for (let n = 0; n < 6 && !isReached; n++) {
          await page.keyboard.press('n');
          isReached = (await text('#story-title')) === 'UI / Switch › On';
        }
        assert.equal(isReached, true);
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'dark');
        assert.match(await text('#story-facts'), /^Changed/);
        assert.equal(await page.locator('.row[aria-current="true"]').getAttribute('data-story'), 'switch--on');
      });

      it('shows the facts: the result, what differs and the issues, but no theme or size', async () => {
        await open('#card--default__light');
        assert.match(await text('#story-facts'), /^Changed\s+\d[\d,]* px differ \(\d+\.\d\d%\)\s+1 accessibility issue \(1 new\)$/);
        await open('#tooltip--new__light');
        assert.match(await text('#story-facts'), /^Added\s+1 accessibility issue \(1 new\)$/);
        await open('#badge--tiny__light');
        assert.equal((await text('#story-facts')).trim(), 'Unchanged');
        await open('#legacy--old__dark');
        assert.match(await text('#story-facts'), /^Removed\s+1 accessibility issue$/);
        for (const hash of ['#button--primary__dark', '#card--default__light']) {
          await open(hash);
          assert.doesNotMatch(await text('#story-facts'), /theme|\d+ × \d+/);
        }
      });

      it('has no pane labels, size note, story outline or background switcher', async () => {
        await open('#card--default__light');
        assert.equal(await page.locator('.pane-label, .pane-tag, .size-note, .pill, #background, .backgrounds').count(), 0);
        assert.equal(
          await page
            .locator('#stage')
            .getByText(/^(Before|After|New story|Unchanged)$/)
            .count(),
          0,
        );
        assert.doesNotMatch(await text('#stage'), /×/);
      });

      it('takes the pane background from the story page', async () => {
        await open('#switch--on__dark');
        const bg = (n: number): Promise<string> =>
          page
            .locator('#stage .pane')
            .nth(n)
            .evaluate((el) => getComputedStyle(el).backgroundColor);
        await page.waitForFunction(() => document.querySelectorAll('#stage .pane[style*="--story-bg"]').length === 2);
        assert.deepEqual([await bg(0), await bg(1)], ['rgb(32, 32, 32)', 'rgb(32, 32, 32)']); // the dark theme's page
        await page.keyboard.press('t');
        await page.waitForFunction(() => document.querySelectorAll('#stage .pane[style*="--story-bg"]').length === 1);
        assert.equal(await bg(0), 'rgb(240, 240, 240)'); // and the light theme's
        // A story without a page color of its own gets white.
        await open('#card--default__light');
        await page.waitForFunction(() => document.querySelectorAll('#stage .pane[style*="--story-bg"]').length === 2);
        assert.equal(
          await page
            .locator('#stage .pane')
            .first()
            .evaluate((el) => (el as HTMLElement).style.getPropertyValue('--story-bg')),
          '#fff',
        );
      });

      it("takes the new version's page background where both versions share a pane", async () => {
        // The old Card on a page of its own color, and slower to load than the new one.
        const colored = variant('colored-before', (data) =>
          data.items
            .filter((item) => item.key.startsWith('card--default'))
            .forEach((item) => {
              const before = item.snapshots!.before!;
              Object.assign(before.bodyAttrs, { style: 'background:#123456' });
              before.html += `<div hidden>${'<b>slow</b>'.repeat(100_000)}</div>`;
            }),
        );
        const backgrounds = async (count: number): Promise<string[]> => {
          await page.waitForFunction(
            (n) =>
              document.querySelectorAll('#stage iframe').length === 2 &&
              document.querySelectorAll('#stage .pane[style*="--story-bg"]').length === n,
            count,
          );
          await page.waitForTimeout(200); // both frames loaded
          return page
            .locator('#stage .pane')
            .evaluateAll((els) => els.map((el) => (el as HTMLElement).style.getPropertyValue('--story-bg')));
        };
        await page.goto(`file://${colored}#card--default__light`);
        assert.deepEqual(await backgrounds(2), ['rgb(18, 52, 86)', '#fff']); // 2 up: each its own
        for (const mode of ['2', '3', '4']) {
          await page.keyboard.press(mode);
          assert.deepEqual(await backgrounds(1), ['#fff'], mode);
        }
        await page.keyboard.press('1');
      });

      it('makes each folder of the title a button that scrolls the list to its heading', async () => {
        const small = await browser.newPage({ viewport: { width: 1440, height: 640 } });
        await small.goto(`file://${file}#badge--tiny__light`);
        await small.evaluate(() => localStorage.clear());
        await small.reload();
        assert.deepEqual(await small.locator('#story-title .crumb').allInnerTexts(), ['UI', 'Badge']);
        assert.equal(await small.locator('#story-title').innerText(), 'UI / Badge › Tiny');
        const list = small.locator('#list');
        assert.ok((await list.evaluate((el) => el.scrollTop)) > 0, 'the list is scrolled down to the current row');
        await small.locator('#story-title .crumb', { hasText: 'UI' }).click();
        await small.waitForFunction(() => document.getElementById('list')!.scrollTop < 2);
        // A collapsed section opens first.
        await small.locator('.group-toggle[data-title="UI/Badge"]').click();
        assert.equal(await small.locator('.group-toggle[data-title="UI/Badge"]').getAttribute('aria-expanded'), 'false');
        await small.locator('#story-title .crumb', { hasText: 'Badge' }).click();
        assert.equal(await small.locator('.group-toggle[data-title="UI/Badge"]').getAttribute('aria-expanded'), 'true');
        await small.waitForFunction(() => {
          const el = document.querySelector('.group-toggle[data-title="UI/Badge"]')!.getBoundingClientRect();
          const list = document.getElementById('list')!.getBoundingClientRect();
          return el.top >= list.top - 1 && el.bottom <= list.bottom + 1; // in view (the last one cannot reach the top)
        });
        await small.close();
      });

      it('updates the tally in place, and a selected button keeps its width', async () => {
        await open('');
        await page.evaluate(() => {
          (window as unknown as { __tally: Element[] }).__tally = [...document.querySelectorAll('#tally button')];
        });
        const widths = async (): Promise<number[]> =>
          page.locator('#tally button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
        const before = await widths();
        await page.click('#tally button[data-status="changed"]');
        assert.equal(await page.locator('.row').count(), 3); // Primary, Card and Switch
        await page.click('#tally button[data-status="removed"]');
        await page.click('#tally button[data-status="removed"]');
        const areSame = await page.evaluate(() => {
          const old = (window as unknown as { __tally: Element[] }).__tally;
          return [...document.querySelectorAll('#tally button')].every((el, n) => el === old[n]) && old.every((el) => el.isConnected);
        });
        assert.equal(areSame, true);
        await page.click('#tally button[data-status="changed"]');
        assert.equal(await checked('#tally button[data-status="changed"]'), 'true');
        const during = await widths();
        assert.equal(during[0], before[0], 'the selected one does not change width');
        await page.click('#tally button[data-status="changed"]');
      });

      it('shows the drag cursor only while dragging a story that can move', async () => {
        await open('#button--primary__dark');
        await page.waitForTimeout(500);
        const cursor = (): Promise<string> => page.locator('#stage').evaluate((el) => getComputedStyle(el).cursor);
        assert.equal(await cursor(), 'auto'); // it opens at Fit: nothing to move
        await page.keyboard.press('0');
        assert.equal(await page.locator('#stage.pannable').count(), 1); // 1280px in a narrow pane at 100%
        assert.equal(await cursor(), 'grab');
        const box = (await page.locator('#stage .pane').first().boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + 10);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 - 30, box.y + 10, { steps: 3 });
        assert.equal(await page.locator('#stage.pannable.dragging').count(), 1);
        assert.equal(await cursor(), 'grabbing');
        await page.mouse.up();
        assert.equal(await page.locator('#stage.dragging').count(), 0);
        await page.keyboard.press('-'); // Fit: it cannot move
        await page.mouse.move(box.x + box.width / 2, box.y + 10);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 - 30, box.y + 10, { steps: 3 });
        assert.equal(await cursor(), 'auto');
        await page.mouse.up();
      });
    });

    it('opens the first story from a link cut short, and says so when it cannot read the report', async () => {
      const other = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const thrown: string[] = [];
      other.on('pageerror', (e) => thrown.push(String(e)));
      await other.goto(`file://${file}#button--primary__dark%`);
      assert.equal(await other.locator('#story-title').innerText(), 'UI / Button › Primary');
      assert.ok((await other.locator('.row').count()) > 0);
      const unreadable = variant('unreadable', (data) => Object.assign(data, { items: null }));
      await other.goto(`file://${unreadable}`);
      assert.match(await other.getByRole('alert').innerText(), /^This report could not be shown\.\n+\S/);
      assert.deepEqual(thrown, []);
      await other.close();
    });

    it('follows a review again when its events stop, and ends it only when the CLI does not answer', async () => {
      // A stand-in for the server of `storydiff --review`: the page, its state, and its events.
      const html = fs.readFileSync(
        variant('review', (data) => (data.meta.review = { api: '/api', token: 'token' })),
        'utf8',
      );
      const state = { revision: 0, approved: [], rejected: {}, changedSince: [], total: 5, remaining: 5, ended: null };
      let followed = 0;
      let stateError = '';
      const sockets = new Set<Socket>();
      const server = http.createServer((req, res) => {
        if (req.url === '/') return void res.writeHead(200, { 'content-type': 'text/html' }).end(html);
        if (req.url === '/api/state') {
          const body = stateError ? { error: stateError } : state;
          return void res.writeHead(stateError ? 500 : 200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        }
        if (req.url !== '/api/events') return void res.writeHead(404).end();
        // A state it cannot give comes from neither: the events would clear the message.
        if (stateError) return void res.writeHead(500).end();
        followed += 1;
        res.writeHead(200, { 'content-type': 'text/event-stream' }).write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
        if (followed === 1) setTimeout(() => res.destroy(), 200); // the first connection drops
      });
      server.on('connection', (socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
      const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        await tab.goto(url);
        await tab.waitForFunction(() => document.querySelector('#progress-text')?.textContent?.includes('decided'));
        // The events stopped, the CLI still answers: the page follows it again.
        for (let n = 0; n < 50 && followed < 2; n++) await tab.waitForTimeout(100);
        assert.equal(followed, 2);
        assert.equal(await tab.getByText('The review has ended').count(), 0);
        // A state the server could not give is said, not taken for an empty one.
        stateError = 'The decisions file is not readable';
        await tab.reload();
        await tab.waitForFunction(() => document.querySelector('#progress-note')?.textContent?.startsWith('Could not load the review'));
        assert.equal(await tab.locator('#progress-note').innerText(), 'Could not load the review: The decisions file is not readable');
        // It keeps trying, and shows the state once the server can give it.
        stateError = '';
        await tab.waitForFunction(() => !document.querySelector('#progress-note')?.textContent?.startsWith('Could not load the review'));
        // The CLI is gone: the review has ended.
        server.close();
        sockets.forEach((socket) => socket.destroy());
        await tab.getByText('The review has ended').first().waitFor({ timeout: 5000 });
      } finally {
        await tab.close();
        server.close();
        sockets.forEach((socket) => socket.destroy());
      }
    });

    it('is a review with review data in it, and without what it cannot read, which the page and the console say', async () => {
      const comment = { login: 'ann', editedAt: 1, url: 'https://x.test/1', avatar: 'https://x.test/a.png', profile: 'https://x.test/ann' };
      const reviewData: ReviewData = {
        build: { run: 1, attempt: 1, at: 1 },
        api: 'https://api.github.test',
        server: 'https://github.com',
        repository: 'acme/app',
        isPrivate: false,
        pullRequest: 7,
        commit: 'c'.repeat(40),
        commentId: 1,
        decision: {
          status: 'pending',
          hasAllComments: true,
          stories: [],
          unreadable: [{ comment, reason: '</script><!--' }],
          unreadableLines: [],
        },
      };
      const open = async (name: string, value?: unknown): Promise<{ shown: string; warnings: string[] }> => {
        const copy = path.join(out, `${name}.html`);
        fs.copyFileSync(file, copy);
        if (value !== undefined) {
          const json = path.join(out, `${name}.json`);
          fs.writeFileSync(json, JSON.stringify(value));
          ok(script('review-slot.ts', ['--report', copy, '--data', json], out));
        }
        const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        const warnings: string[] = [];
        tab.on('pageerror', (e) => warnings.push(String(e)));
        tab.on('console', (m) => m.text().startsWith('storydiff') && warnings.push(m.text()));
        await tab.goto(`file://${copy}`);
        const shown = await tab.locator('.app').innerText();
        await tab.close();
        return { shown, warnings };
      };
      const plain = await open('review-none');
      assert.match(plain.shown, /Primary/);
      assert.deepEqual(plain.warnings, []);
      const good = await open('review-good', reviewData);
      assert.match(good.shown, /Submit review/);
      assert.deepEqual(good.warnings, []);
      const bad = await open('review-bad', { ...reviewData, build: 1 });
      assert.match(bad.shown, /This report cannot show the review of its pull request[^]*Primary/);
      assert.doesNotMatch(bad.shown, /Submit review/);
      assert.equal(bad.warnings.length, 1);
      assert.match(bad.warnings[0] ?? '', /cannot read this report's review data:.*at \["build"\]/s);
    });

    it('names the stories that could not be captured, and why, above the list and the open story', async () => {
      const reason = `page.screenshot: Timeout 30000ms exceeded. ${'/a/very/long/path'.repeat(12)}`;
      const failure = { id: 'gauge--live', title: 'UI/Gauge', name: 'Live <i>', side: 'head' as const, error: reason };
      const failures = ['dark', 'light'].map((theme) => ({ ...failure, key: `gauge--live__${theme}`, theme }));
      const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await tab.goto(`file://${variant('failures', (data) => (data.errors = failures))}`);
      const banner = tab.locator('#capture-notice');
      assert.match(await banner.innerText(), /^1 story could not be captured, so it was not compared\./);
      const list = tab.locator('#not-captured');
      assert.match(await list.locator('summary').innerText(), /^2 not captured, so not compared$/);
      assert.equal(await list.locator('li').count(), 2);
      const entry = await list.locator('li').first().innerText();
      assert.ok(entry.includes('UI/Gauge › Live <i> (dark)') && entry.includes(reason), entry);
      const [box, item] = [(await tab.locator('#list').boundingBox())!, (await list.locator('li').first().boundingBox())!];
      assert.ok(item.x + item.width <= box.x + box.width + 1, 'the reason wraps');
      // The button brings the section back from a hidden list.
      await tab.keyboard.press('f');
      assert.equal(await list.isVisible(), false);
      await banner.getByRole('button').click();
      assert.equal(await list.isVisible(), true);
      // Nothing else to show: the stage does not say that all is the same.
      await tab.goto(`file://${variant('failures-only', (data) => Object.assign(data, { errors: failures, items: [] }))}`);
      assert.match(await tab.locator('#stage').innerText(), /^Not everything was compared\n/);
      assert.equal(await tab.locator('#not-captured li').count(), 2);
      await tab.close();

      assert.equal(await page.locator('#capture-notice, #not-captured').count(), 0, 'nothing of it in a report without errors');
    });

    it('shows the report while the wordmark font is still on its way', async () => {
      const slow = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await slow.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, () => {}); // never answers
      await slow.goto(`file://${file}`, { waitUntil: 'commit' });
      await slow.locator('.row').first().waitFor({ timeout: 1000 });
      assert.equal(await slow.locator('#story-title').innerText(), 'UI / Button › Primary');
      await slow.close();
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
