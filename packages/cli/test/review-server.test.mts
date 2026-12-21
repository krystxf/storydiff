// `storydiff --review` beyond the decisions: the --json result, the built Storybooks served on
// a second port and run live in the compare view, a partial submit, the server refusing
// requests without its token or from another host, --timeout and SIGTERM.
//
//   npm test        (needs Chromium: npx playwright install chromium)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Page } from 'playwright';
import { PAGE_WIDTH, SCALE, ok, reviewSession, tempDir } from './helpers.mts';

const tmp = tempDir('storydiff-review-server-');

describe('storydiff --review', () => {
  const { app, sync, start, post, text, openKey, progress, openAt, setUp, tearDown } = reviewSession(tmp);
  let page: Page;

  before(async () => {
    ({ page } = await setUp());
  });
  after(tearDown);

  it('prints one JSON object on stdout with --json, for a plain run and a review with a rejection', async () => {
    interface Json {
      version: number; base: string; report: string; reportJson: string; totals: Record<string, number>;
      changes: { key: string; title: string; name: string; theme: string; status: string; images: Record<string, string | undefined> }[];
      a11y?: { stories: number; violations: number; new: number; issues: { key: string; rule: string; isNew: boolean; targets: string[]; helpUrl: string }[] };
      review: { result: string; approved: string[]; rejected: { key: string; title: string; name: string; theme: string; reason: string }[]; notReviewed: string[] };
    }
    const plain = ok(sync('--json'));
    const j = JSON.parse(plain.stdout) as Json; // stdout is the JSON and nothing else
    assert.equal(plain.stdout.trim().split('\n').length, 1);
    assert.match(plain.stderr + '', /^$|./); // progress goes to stderr
    assert.ok(plain.stderr.includes('Comparing'));
    assert.equal(j.version, 1);
    assert.match(j.base, /^HEAD@[0-9a-f]{40}$/);
    assert.deepEqual(j.totals, { changed: 5, added: 2, removed: 2, unchanged: 5 });
    assert.equal(j.changes.length, 9);
    assert.ok(fs.existsSync(j.report) && fs.existsSync(j.reportJson));
    for (const c of j.changes) {
      assert.ok(c.key && c.title && c.name && c.theme && c.status);
      for (const f of Object.values(c.images)) if (f) assert.ok(path.isAbsolute(f) && fs.existsSync(f), f);
    }
    assert.ok(j.a11y && j.a11y.issues.length > 0 && j.a11y.issues.some((i) => i.isNew) && j.a11y.issues.every((i) => i.rule && i.helpUrl && i.targets.length));
    assert.deepEqual(j.review, { result: 'not-run', approved: [], rejected: [], notReviewed: [] });
    assert.equal(JSON.parse(ok(sync('--json', '--no-a11y')).stdout).a11y, undefined);

    ok(sync('--clear-approvals'));
    const cli = await start('--review', '--json');
    await page.goto(cli.url);
    await page.keyboard.press('r');
    await page.keyboard.type('Wrong color.');
    await page.keyboard.press('Control+Enter');
    await page.locator('#approve-all').click();
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '9 of 9 decided: 8 approved, 1 rejected');
    await page.locator('#submit-review').click();
    assert.equal(await cli.exited, 1);
    const r = JSON.parse(cli.out()) as Json;
    assert.equal(r.review.result, 'rejected');
    assert.equal(r.review.rejected.length, 1);
    assert.equal(r.review.rejected[0].reason, 'Wrong color.');
    assert.equal(r.review.approved.length, 8);
    assert.deepEqual(r.review.notReviewed, []);
    assert.ok(r.changes.some((c) => c.key === r.review.rejected[0].key));
    assert.match(cli.err(), /review submitted: 8 approved, 1 rejected/);
    ok(sync('--clear-approvals'));
  });

  it('serves the built Storybooks on a second port, and runs the stories live in the compare view', async () => {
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
    assert.equal(a.port, b.port);
    assert.match(a.pathname, /^\/head\/iframe\.html$/);
    assert.match(b.pathname, /^\/base\/iframe\.html$/);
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

    // In the stage as a snapshot is: at the recorded size, on the page background of the story's snapshot (a
    // frame from another origin can be neither measured nor read), under the Diff layer, in every mode.
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await openAt(cli.url, 'switch--on__dark');
    await page.waitForSelector('.pane iframe.layer-after.live');
    const bg = (n: number): Promise<string> => page.evaluate((i) => (document.querySelectorAll('.pane')[i] as HTMLElement).style.getPropertyValue('--story-bg'), n);
    await page.waitForFunction(() => [...document.querySelectorAll('.pane')].every((p) => (p as HTMLElement).style.getPropertyValue('--story-bg') === 'rgb(32, 32, 32)'));
    assert.deepEqual([await bg(0), await bg(1)], ['rgb(32, 32, 32)', 'rgb(32, 32, 32)']);
    assert.deepEqual(await page.locator('iframe.layer-after.live').evaluate((f) => [(f as HTMLElement).style.width, (f as HTMLElement).style.height]), [`${PAGE_WIDTH / SCALE}px`, '32px']); // the root spans the page
    assert.equal(await text('#zoom-value'), '100%');
    await page.waitForSelector('.canvas:has(iframe.layer-after.live) canvas.layer-diff[data-ready]');
    assert.equal(await page.locator('iframe.snapshot-probe').count(), 0, 'the hidden copy is gone once read');
    await page.keyboard.press('3'); // swipe: the new version, and its highlight, from the divider on
    await page.waitForSelector('.divider');
    assert.match(await page.locator('iframe.layer-after.live').evaluate((f) => (f as HTMLElement).style.clipPath), /^inset\(/);
    await page.keyboard.press('4'); // overlay
    assert.equal(await page.locator('iframe.layer-after.live').evaluate((f) => (f as HTMLElement).style.opacity), '0.5');
    await page.keyboard.press('2'); // 1 up
    assert.equal(await page.locator('iframe.layer-before.live').evaluate((f) => getComputedStyle(f).visibility), 'hidden');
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
    const get = (route: string, host?: string): Promise<{ status: number; type: string }> =>
      new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port: a.port, path: route, headers: host ? { host } : {} }, (res) => {
          res.resume();
          resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type']) });
        }).on('error', reject);
      });
    assert.deepEqual(await get('/head/iframe.html'), { status: 200, type: 'text/html; charset=utf-8' });
    assert.equal((await get('/base/index.json')).status, 200);
    assert.equal((await get('/head/iframe.html', 'evil.example')).status, 403);
    for (const bad of ['/head/../../package.json', '/head/%2e%2e/%2e%2e/package.json', '/head/..%2f..%2fpackage.json', '/head/', '/head', '/', '/other/iframe.html']) {
      const r = await get(bad);
      assert.ok(r.status === 403 || r.status === 404, `${bad} -> ${r.status}`);
    }
    assert.equal((await fetch(`${root}/head/iframe.html`, { method: 'POST' })).status, 405);
    assert.ok(fs.readdirSync(path.join(app, '.storydiff', 'cache')).some((d) => fs.existsSync(path.join(app, '.storydiff', 'cache', d, 'storybook', 'iframe.html'))), 'the base build is kept');

    // Live off: the static snapshots again, remembered.
    await page.locator('#live-toggle').click(); // (the key L works too, but the keyboard focus is in the story now)
    await page.waitForSelector('iframe.layer-after:not(.live)');
    assert.equal(await page.locator('iframe.live').count(), 0);
    assert.notEqual(await page.locator('iframe.layer-after').getAttribute('srcdoc'), null);
    assert.equal(await page.locator('#live-toggle').getAttribute('aria-pressed'), 'false');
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

  it('submits a partial review: rejected, not reviewed and approved all come back on stderr', async () => {
    ok(sync('--clear-approvals'));
    const cli = await start('--review');
    await page.goto(cli.url);
    await page.keyboard.press('r');
    await page.keyboard.type('The icon is cut off on the right.');
    await page.keyboard.press('Control+Enter');
    await page.locator('#approve-all').click();
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '9 of 9 decided: 8 approved, 1 rejected');
    await page.keyboard.press('v'); // the open story was approved: take it back
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '8 of 9 decided: 7 approved, 1 rejected');
    await page.locator('#submit-review').click();
    assert.equal(await text('#submit-text'), '1 change is not reviewed yet. It will be reported as not reviewed.');
    await page.locator('#submit-yes').click();
    assert.equal(await cli.exited, 1);
    const err = cli.err();
    assert.match(err, /storydiff: review submitted: 7 approved, 1 rejected, 1 not reviewed\n\nRejected:\n  ✗ .+\n      The icon is cut off on the right\.\n\nNot reviewed:\n  \? .+\n\nApproved:\n(  ✓ .+\n){6}  ✓ .+\n\nFix the rejected/);
    await page.waitForSelector('#review-end');
    assert.equal(await text('#review-end-result'), 'Review submitted: 7 approved, 1 rejected, 1 not reviewed');
    console.log(`--- submitted review (stderr) ---\n${err}`);
  });

  it('refuses requests without the token or from another host', async () => {
    ok(sync('--clear-approvals'));
    const cli = await start('--review');
    const url = cli.url;
    const html = await (await fetch(url)).text();
    const token = html.match(/"review":\{"api":"\/api","token":"([0-9a-f]+)"\}/)![1];
    const looks = (JSON.parse(html.match(/<script type="application\/json" id="report-data">(.*?)<\/script>/s)![1]) as { items: { look?: string }[] }).items
      .map((i) => i.look)
      .filter((l): l is string => !!l);
    const decide = { look: looks[0], decision: 'approved' };
    assert.equal((await post(url, '/api/approve-all', {})).status, 403);
    assert.equal((await post(url, '/api/submit', {})).status, 403);
    assert.equal((await post(url, '/api/submit', { 'x-storydiff-token': token, host: 'evil.example' })).status, 403);
    assert.equal((await post(url, '/api/decide', {}, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': 'wrong' }, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token, host: 'evil.example' }, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token, origin: 'http://evil.example' }, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token }, { look: 'nope', decision: 'approved' })).status, 400);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token }, { look: looks[0], decision: 'maybe' })).status, 400);
    assert.equal((await post(url, '/api/reject', { 'x-storydiff-token': token })).status, 404);
    const foreign = await new Promise<number>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: new URL(url).port, path: '/api/state', headers: { host: 'evil.example' } }, (res) => resolve(res.statusCode ?? 0)).on('error', reject);
    });
    assert.equal(foreign, 403);
    const state = (await (await fetch(`${url}api/state`)).json()) as { approved: string[]; rejected: object; total: number; remaining: number };
    assert.deepEqual([state.approved.length, state.rejected, state.total, state.remaining], [0, {}, 9, 9]);
    assert.equal(cli.running(), true);

    // With the token a decision goes through, and a reason is capped at 2000 characters.
    const good = await post(url, '/api/decide', { 'x-storydiff-token': token }, { look: looks[0], decision: 'rejected', reason: 'x'.repeat(5000) });
    assert.equal(good.status, 200);
    assert.equal(Object.values((JSON.parse(good.body) as { rejected: Record<string, string> }).rejected)[0].length, 2000);
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished: 1 of 9 changes decided \(0 approved, 1 rejected, 8 not reviewed\)/);
    assert.match(cli.err(), /Rejected:\n  ✗ .* \(\w+\)\n      x{100}/, 'lists the rejections made so far');
    assert.match(cli.err(), /Not reviewed:\n  \? /);
  });

  it('gives up with exit 1 after --timeout, saying how far it got', async () => {
    const cli = await start('--review', '--timeout', '0.02');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished after 0\.02 minutes: 0 of 9 changes decided \(0 approved, 0 rejected, 9 not reviewed\)/);
  });

  it('exits 1 on SIGTERM', async () => {
    const cli = await start('--review');
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished: 0 of 9 changes decided \(0 approved, 0 rejected, 9 not reviewed\)/);
  });
});
