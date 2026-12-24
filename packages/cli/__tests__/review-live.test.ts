/* oxlint-disable typescript/no-unsafe-type-assertion */
// The stories live in the compare view of `storydiff --review`: each built Storybook served on a port of
// its own, and its stories run on the stage in place of their snapshots. The server of a built Storybook
// on its own is review-static.test.ts.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import type { Page } from 'playwright';

import { PAGE_WIDTH, SCALE, ok, tempDir } from './helpers.ts';
import { reviewSession } from './review-session.ts';

const tmp = tempDir('storydiff-review-live-');

describe('storydiff --review', () => {
  const { app, sync, start, text, openKey, openAt, setUp, tearDown } = reviewSession(tmp);
  let page: Page;

  before(async () => {
    ({ page } = await setUp());
  });
  after(tearDown);

  it('serves each built Storybook at the root of its own port, and runs the stories live in the compare view', async () => {
    ok(sync('--clear-approvals'));
    const cli = await start('--review', '--json');
    const reviewPort = new URL(cli.url).port;
    await page.goto(cli.url);
    await page.waitForSelector('iframe.layer-after.live');
    assert.equal(await page.locator('#live-toggle').getAttribute('aria-pressed'), 'true');
    const after = (await page.locator('iframe.layer-after.live').getAttribute('src'))!;
    const before = (await page.locator('iframe.layer-before.live').getAttribute('src'))!;
    const a = new URL(after);
    const b = new URL(before);
    assert.notEqual(a.port, reviewPort, 'another origin than the review server');
    assert.notEqual(b.port, reviewPort);
    assert.notEqual(a.port, b.port, 'the base build on a port of its own');
    // At the root, as capture.ts serves a build: absolute URLs (/fonts/...) resolve as they did for the screenshots.
    assert.equal(a.pathname, '/iframe.html');
    assert.equal(b.pathname, '/iframe.html');
    const key = await openKey();
    const [id, theme] = key.split('__');
    assert.equal(a.searchParams.get('id'), id);
    assert.equal(a.searchParams.get('viewMode'), 'story');
    assert.equal(a.searchParams.get('globals'), `theme:${theme}`);
    assert.equal(await page.locator('iframe.layer-after.live').getAttribute('sandbox'), 'allow-scripts allow-same-origin allow-forms');

    // A click reaches the real story.
    const box = page.frameLocator('iframe.layer-after.live').locator('#storybook-root > div');
    await box.click();
    await box.click();
    assert.equal(await box.getAttribute('data-clicked'), '2');

    // The story's own files load in the live frame as in capture: a stylesheet and a font, each by an
    // absolute and by a relative URL. (Under a path prefix the absolute ones were 404s, and a story
    // fell back to another font.)
    for (const which of ['after', 'before']) {
      const frame = page.frames().find((f) => f.url().startsWith((which === 'after' ? after : before).replace(/\?.*/s, '')))!;
      const loaded = await frame.evaluate(async () => {
        const css = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        const font = async (family: string): Promise<string> => {
          await document.fonts.load(`16px "${family}"`).catch(() => null);
          const faces = [...document.fonts].filter((f) => f.family.replace(/"/g, '') === family);
          return faces.map((f) => f.status).join(',') + (document.fonts.check(`16px "${family}"`) ? ' usable' : '');
        };
        return {
          absoluteSheet: css('--fixture-absolute-sheet'),
          relativeSheet: css('--fixture-relative-sheet'),
          absoluteFont: await font('Fixture Absolute'),
          relativeFont: await font('Fixture Relative'),
        };
      });
      assert.deepEqual(
        loaded,
        { absoluteSheet: 'loaded', relativeSheet: 'loaded', absoluteFont: 'loaded usable', relativeFont: 'loaded usable' },
        which,
      );
    }

    // In the stage as a snapshot is: at the recorded size, on the page background of the story's snapshot (a
    // frame from another origin can be neither measured nor read), in every mode. The changed pixels are
    // not drawn over it: nothing guarantees that a live story sits exactly where its screenshot did.
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await openAt(cli.url, 'switch--on__dark');
    await page.waitForSelector('.pane iframe.layer-after.live');
    const bg = (n: number): Promise<string> =>
      page.evaluate((i) => (document.querySelectorAll('.pane')[i] as HTMLElement).style.getPropertyValue('--story-bg'), n);
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.pane')].every((p) => (p as HTMLElement).style.getPropertyValue('--story-bg') === 'rgb(32, 32, 32)'),
    );
    assert.deepEqual([await bg(0), await bg(1)], ['rgb(32, 32, 32)', 'rgb(32, 32, 32)']);
    assert.deepEqual(
      await page.locator('iframe.layer-after.live').evaluate((f) => [(f as HTMLElement).style.width, (f as HTMLElement).style.height]),
      [`${PAGE_WIDTH / SCALE}px`, '32px'],
    ); // the root spans the page
    assert.equal(await text('#zoom-value'), 'Fit', 'wider than its pane: it opens at Fit');
    await page.waitForFunction(() => !document.querySelector('iframe.snapshot-probe'));
    assert.equal(await page.locator('iframe.snapshot-probe').count(), 0, 'the hidden copy is gone once read');
    assert.equal(
      await page.locator('#stage canvas.layer-diff, #stage canvas.layer-focus, #stage canvas.layer-alt').count(),
      0,
      'no highlight over a live story',
    );
    for (const id of ['diff-toggle', 'diff-focus', 'diff-flash']) {
      assert.equal(await page.locator(`#${id}`).getAttribute('aria-disabled'), 'true', id);
      assert.equal(await page.locator(`#${id}`).getAttribute('aria-pressed'), 'false', id);
    }
    await page.keyboard.press('d'); // does nothing while live
    await page.keyboard.press('x');
    assert.equal(await page.locator('#stage canvas.layer-diff, #stage canvas.layer-focus').count(), 0);
    await page.locator('#diff-toggle').hover();
    await page.waitForFunction(() =>
      /off for live stories.*would not line up\. Press L for the snapshots\./.test(
        document.querySelector('[role="tooltip"]')?.textContent ?? '',
      ),
    );
    await page.keyboard.press('3'); // swipe: the new version, and its highlight, from the divider on
    await page.waitForSelector('.divider');
    assert.match(await page.locator('iframe.layer-after.live').evaluate((f) => (f as HTMLElement).style.clipPath), /^inset\(/);
    await page.keyboard.press('4'); // overlay
    assert.equal(await page.locator('iframe.layer-after.live').evaluate((f) => (f as HTMLElement).style.opacity), '0.5');
    await page.keyboard.press('2'); // 1 up
    assert.equal(await page.locator('iframe.layer-before.live').evaluate((f) => getComputedStyle(f).visibility), 'hidden');
    await page.keyboard.press('+');
    assert.equal(await text('#zoom-value'), '100%');
    await page.keyboard.press('+');
    assert.equal(await text('#zoom-value'), '200%');
    await page.keyboard.press('1');
    // Outlining the elements with accessibility issues needs a snapshot: the panel says so.
    await page.keyboard.press('a');
    assert.match(await text('#a11y-panel'), /Elements are outlined on the snapshots only/);
    await page.keyboard.press('a');
    assert.deepEqual(errors, []);
    page.removeAllListeners('pageerror');
    page.removeAllListeners('console');

    // The second server: the Storybook, and nothing else.
    const root = `http://127.0.0.1:${a.port}`;
    const get = (route: string, host?: string, port = a.port): Promise<{ status: number; type: string }> =>
      new Promise((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port, path: route, headers: host ? { host } : {} }, (res) => {
            res.resume();
            resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type']) });
          })
          .on('error', reject);
      });
    assert.deepEqual(await get('/iframe.html?id=x&viewMode=story'), { status: 200, type: 'text/html; charset=UTF-8' });
    assert.deepEqual(await get('/fonts/fixture.woff2?v=1'), { status: 200, type: 'font/woff2' });
    assert.deepEqual(await get('/styles/absolute.css'), { status: 200, type: 'text/css; charset=utf-8' });
    assert.equal((await get('/index.json', undefined, b.port)).status, 200);
    assert.equal((await get('/iframe.html', 'evil.example')).status, 403);
    for (const bad of [
      '/../../package.json',
      '/%2e%2e/%2e%2e/package.json',
      '/..%2f..%2fpackage.json',
      '/fonts/',
      '/fonts',
      '/',
      '/head/iframe.html',
      '/stories.json/x',
    ]) {
      const r = await get(bad);
      assert.ok([400, 403, 404].includes(r.status), `${bad} -> ${r.status}`);
    }
    assert.equal((await fetch(`${root}/iframe.html`, { method: 'POST' })).status, 405);
    assert.ok(
      fs
        .readdirSync(path.join(app, '..', '..', '.storydiff', 'cache'))
        .some((d) => fs.existsSync(path.join(app, '..', '..', '.storydiff', 'cache', d, 'storybook', 'iframe.html'))),
      'the base build is kept',
    );

    // Live off: the static snapshots again, remembered.
    await page.locator('#live-toggle').click(); // (the key L works too, but the keyboard focus is in the story now)
    await page.waitForSelector('iframe.layer-after:not(.live)');
    assert.equal(await page.locator('iframe.live').count(), 0);
    assert.notEqual(await page.locator('iframe.layer-after').getAttribute('srcdoc'), null);
    assert.equal(await page.locator('#live-toggle').getAttribute('aria-pressed'), 'false');
    // On the snapshots the changes are highlighted again.
    await page.waitForSelector('.canvas:has(iframe.layer-after:not(.live)) canvas.layer-diff[data-ready]');
    assert.equal(await page.locator('#diff-toggle').getAttribute('aria-disabled'), null);
    assert.equal(await page.locator('#diff-toggle').getAttribute('aria-pressed'), 'true');
    await page.reload();
    await page.waitForSelector('iframe.layer-after');
    assert.equal(await page.locator('iframe.live').count(), 0);
    await page.locator('#live-toggle').focus();
    await page.keyboard.press('l');
    await page.waitForSelector('iframe.layer-after.live');

    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    await page.evaluate(() => localStorage.removeItem('storydiff-live'));
  });
});
