/* oxlint-disable typescript/no-unsafe-type-assertion */
// What the HTML report marks on a story in a browser: the pixels that changed, and the elements with
// accessibility issues, with their panel and their badges.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import type { Browser, Page } from 'playwright';

import { PAGE_WIDTH, SCALE } from './helpers.ts';
import { file, makeReport, reportPage, work } from './viewer-report.ts';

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

    it('logs no errors', () => {
      assert.deepEqual(errors, []);
    });
  });
});
