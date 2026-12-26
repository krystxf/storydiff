/* oxlint-disable typescript/no-unsafe-type-assertion */
// The stage of the HTML report in a browser: the rendered stories, and the ways to compare before and
// after.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import type { Browser, Page } from 'playwright';

import { file, makeReport, reportPage, variant } from './viewer-report.ts';

describe('HTML report viewer', () => {
  before(makeReport);

  describe('in the browser', () => {
    const { errors, text, checked, setUp, tearDown } = reportPage();
    let browser: Browser;
    let page: Page;
    before(async () => {
      ({ browser, page } = await setUp('#button--primary__dark:overlay'));
    });
    after(tearDown);

    it('blends before and after with the opacity slider', async () => {
      const opacity = (): Promise<string> => page.locator('#stage .layer-after').evaluate((el) => getComputedStyle(el).opacity);
      assert.equal(await opacity(), '0.5');
      await page.locator('#opacity').fill('20');
      assert.equal(await opacity(), '0.2');
      assert.equal(await text('#opacity-value'), '20%');
    });

    it('leaves Up and Down to the opacity slider', async () => {
      const title = await text('#story-title');
      await page.locator('#opacity').fill('50');
      await page.locator('#opacity').press('ArrowDown');
      assert.equal(await text('#opacity-value'), '49%');
      assert.equal(await text('#story-title'), title);
      await page.locator('#opacity').blur();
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
      await page.keyboard.press('Alt+ArrowLeft'); // the browser's Back
      assert.equal(await clip(), 'inset(0px 0px 0px 614.4px)');
      await page.keyboard.press('ArrowUp');
      assert.equal(await clip(), 'inset(0px 0px 0px 640px)');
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
            Object.assign(snapshot, {
              html: snapshot.html.replace('id="storybook-root"', 'id="storybook-root" style="min-height:100vh;padding-bottom:10px"'),
            });
          }),
        ),
      );
      const size = async (): Promise<unknown[]> => {
        await page.frameLocator('#stage iframe').locator('#storybook-root').waitFor();
        await page.waitForTimeout(300); // the load, and the fonts
        return page.locator('#stage iframe').evaluate((el) => [(el as HTMLElement).offsetHeight, (el as HTMLElement).style.clip]);
      };
      await page.goto(`file://${tall}#badge--tiny__light`);
      const grown = [910, 'rect(0px, 1280px, 910px, 0px)']; // the window of the capture, and the 10
      assert.deepEqual(await size(), grown);
      await page.keyboard.press('k');
      await page.keyboard.press('j');
      assert.equal(await text('#story-title'), 'UI / Badge › Tiny');
      assert.deepEqual(await size(), grown);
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
      await page.goto('about:blank'); // a reload can open the story of the J above: its address is written late
      await page.goto(`file://${file}#card--default__light`);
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
            Object.assign(snapshot, { html: snapshot.html.replace('id="storybook-root">', `id="storybook-root">${link}`) });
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

    it('logs no errors', () => {
      assert.deepEqual(errors, []);
    });
  });
});
