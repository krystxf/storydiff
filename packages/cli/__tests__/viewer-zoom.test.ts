/* oxlint-disable typescript/no-unsafe-type-assertion */
// The zoom of the HTML report in a browser, and what moves a zoomed story: the keys, the buttons, the
// wheel, the scrollbars, and the fingers on a phone, whose screen the page fits.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { chromium, type Browser, type Page } from 'playwright';

import { file, makeReport, out, reportPage } from './viewer-report.ts';

describe('HTML report viewer', () => {
  before(makeReport);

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

    it('keeps the list of a phone open for the arrow keys, until Enter chooses the story', async () => {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.goto(`file://${file}`);
      await page.locator('#show-list').click();
      const row = page.locator('.sidebar .row[aria-current="true"]');
      await row.focus();
      const first = await row.innerText();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      assert.notEqual(await row.innerText(), first);
      assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.sidebar')), true);
      assert.equal(await page.locator('#app.list-open').count(), 1);
      await row.focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('#app.list-open').count(), 0);
      await page.close();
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
    const { errors, text, setUp, tearDown } = reportPage();
    let browser: Browser;
    let page: Page;
    before(async () => {
      ({ browser, page } = await setUp());
    });
    after(tearDown);

    it('zooms in, and back to actual size', async () => {
      assert.equal(await text('#zoom-value'), 'Fit'); // the 1280px story is wider than its pane
      await page.keyboard.press('+');
      assert.equal(await text('#zoom-value'), '100%');
      await page.keyboard.press('+');
      assert.equal(await text('#zoom-value'), '200%');
      await page.keyboard.press('0');
      assert.equal(await text('#zoom-value'), '100%');
    });

    it('opens at 100%, keeps a story that fits in place, and limits the zoom to the stops', async () => {
      await page.goto(`file://${file}`);
      await page.reload();
      await page.keyboard.press('f'); // hide the list: the pane is then wide enough for the 1280px story
      await page.keyboard.press('2'); // 1 up
      await page.waitForTimeout(600);
      await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running')); // slow machines need longer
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

    it('keeps the focus on the next button at the last story', async () => {
      const [, total] = (await text('#position')).split(' of ');
      await page.locator('#next').focus();
      for (let n = 1; n < Number(total); n++) await page.keyboard.press('Enter');
      assert.equal(await text('#position'), `${total} of ${total}`);
      assert.equal(await page.locator('#next').getAttribute('aria-disabled'), 'true');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'next');
      await page.keyboard.press('Enter');
      assert.equal(await text('#position'), `${total} of ${total}`);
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

    it('logs no errors', () => {
      assert.deepEqual(errors, []);
    });
  });
});
