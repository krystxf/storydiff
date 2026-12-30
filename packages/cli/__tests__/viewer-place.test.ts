// Where the HTML report shows a story: each pixel where its screenshot has it, or the highlight of the changes, which
// comes from the screenshots, is in the wrong place.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { chromium, type Browser, type Page } from 'playwright';
import { PNG } from 'pngjs';

import { startStatic } from '../src/review/static.ts';
import { PR_ENV, SCALE, buildStorybook, ok, readPng, script, tempDir, untilDone, type FixtureStory } from './helpers.ts';

const dir = tempDir('storydiff-viewer-place-');
// Wide enough for the swipe's divider, which is in the middle, to be over it.
const story = { title: 'Box', width: 1000, height: 40, color: '#ff0000', padded: true, page: '#f0f0f0', darkPage: '#202020' };
/** Moves the story down: the margin of a first child is one of its root. */
const around = 'margin-top:20px;height:1px';
const child = 'position:absolute;width:28px;height:28px;background:#000;';
const STORIES: FixtureStory[] = [
  { ...story, id: 'box--margin', name: 'Margin', around, child },
  { ...story, id: 'box--dialog', name: 'Dialog', around, child, portal: '#00aa00' },
  { ...story, id: 'box--corner', name: 'Corner', around, child: `${child}left:-12px;top:-12px` },
  { ...story, id: 'box--banner', name: 'Banner', above: '#ffff00' },
  { ...story, id: 'box--window', name: 'Window', child: `${child}top:10px;width:50vw;height:50vh` },
  { ...story, id: 'box--low', name: 'Low', around: 'margin-top:20vh;height:1px', child },
  { ...story, id: 'box--bottom', name: 'Bottom', child: `${child}position:fixed;right:8px;bottom:600px` },
  // Larger than the window.
  { ...story, id: 'box--large', name: 'Large', width: 1400, height: 900, child: `${child}position:fixed;right:8px;bottom:8px` },
];
/** What goes by the size of the window: a live story has another one than its screenshot. */
const BY_WINDOW = ['box--window', 'box--low', 'box--bottom', 'box--large'];

describe('a story in the HTML report', () => {
  const start = untilDone();
  let browser: Browser;
  before(async () => {
    const ports: Record<string, number> = {};
    for (const [side, color] of Object.entries({ base: '#ff0000', head: '#0000ff' })) {
      buildStorybook(
        path.join(dir, side),
        STORIES.map((s) => ({ ...s, color })),
      );
      const built = path.join(dir, side, 'storybook-static');
      ok(script('capture.ts', ['--static', built, '--out', side, '--themes', 'light,dark', '--no-a11y'], dir));
      ports[side] = await start(startStatic(built));
    }
    ok(script('diff.ts', ['--base', 'base', '--head', 'head', '--out', 'out'], dir));
    const live = { STORYDIFF_LIVE_HEAD: `http://127.0.0.1:${ports.head}`, STORYDIFF_LIVE_BASE: `http://127.0.0.1:${ports.base}` };
    ok(script('html-report.ts', ['--report', 'out/report.json'], dir, { ...PR_ENV, ...live }));
    browser = await chromium.launch();
  });
  after(() => browser.close());

  /** How many pixels of the open story are not those of the screenshot: of the old one up to `split`, of the new one from there on. */
  const countWrong = async (page: Page, key: string, split: number): Promise<number> => {
    const [old, now] = [readPng(path.join(dir, 'base', `${key}.png`)), readPng(path.join(dir, 'head', `${key}.png`))];
    const clip = (await page.locator('#stage .canvas').boundingBox())!;
    const shown = PNG.sync.read(await page.screenshot({ clip }));
    assert.deepEqual([shown.width, shown.height], [now.width / SCALE, now.height / SCALE], key);
    let wrong = 0;
    // Without the edge: the stage itself can be on half a pixel.
    for (let y = 1; y < shown.height - 1; y++) {
      for (let x = 1; x < shown.width - 1; x++) {
        const shot = x < shown.width * split ? old : now;
        const at = (shot.width * y + x) * SCALE * 4;
        const is = (shown.width * y + x) * 4;
        if (!shown.data.subarray(is, is + 3).equals(shot.data.subarray(at, at + 3))) wrong++;
      }
    }
    return wrong;
  };

  const open = async (kind: 'snapshot' | 'live', view: string): Promise<Page> => {
    const page = await browser.newPage({ viewport: { width: 2200, height: 1400 } }); // the stories fit at 100%
    await page.goto(`file://${path.join(dir, 'out', 'storydiff-report.html')}#${view}`);
    await page.addStyleTag({ content: '.canvas canvas,.divider{display:none!important}' });
    await page.locator('iframe.layer-after').waitFor();
    const isLive = (await page.locator('iframe.layer-after.live').count()) > 0;
    if (isLive !== (kind === 'live')) await page.locator('#live-toggle').click();
    await page.locator(kind === 'live' ? 'iframe.layer-after.live' : 'iframe.layer-after:not(.live)').waitFor();
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running')); // the story has settled
    return page;
  };

  for (const kind of ['snapshot', 'live'] as const) {
    const check = async (key: string, mode: string, split: number): Promise<void> => {
      const page = await open(kind, `${key}:${mode}`);
      let wrong = await countWrong(page, key, split);
      for (let n = 0; wrong && n < 20; n++) {
        await page.waitForTimeout(100); // its frame is still loading
        wrong = await countWrong(page, key, split);
      }
      assert.equal(wrong, 0, `${key}, ${mode}`);
      await page.close();
    };

    describe(`is where its screenshot has it, as a ${kind} story`, { concurrency: 4 }, () => {
      for (const { id } of STORIES) {
        if (kind === 'live' && BY_WINDOW.includes(id)) continue;
        it(`${id}, alone`, () => check(`${id}__light`, '1up', 0));
        it(`${id}, with the old one`, () => check(`${id}__dark`, 'swipe', 0.5));
      }
    });
  }

  it('shows a dialog that opens in a live story, and a live story that is further up than in its screenshot', async () => {
    /** Waits until the stage has a box of a color, of this size at least. */
    const waitForBox = async (page: Page, [r, g, b]: number[], size: number): Promise<void> => {
      for (let found = 0, n = 0; found < size; n++) {
        assert.ok(n < 50, `${found} of ${size} pixels`);
        await page.waitForTimeout(100);
        const { data } = PNG.sync.read(await page.locator('#stage').screenshot());
        found = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] === r && data[i + 1] === g && data[i + 2] === b) found++;
      }
    };
    const page = await open('live', 'box--low__light:1up');
    await waitForBox(page, [0, 0, 255], 998 * 38 - 28 * 28); // without the edge, and the child on it
    const inStory = page.frameLocator('iframe.layer-after.live').locator('body');
    await inStory.evaluate((body) =>
      body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0;margin:auto;width:90px;height:20px;background:#0f0"></div>'),
    );
    await waitForBox(page, [0, 255, 0], 88 * 18);
    await page.close();
  });
});
