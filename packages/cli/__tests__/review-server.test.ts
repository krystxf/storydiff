/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-member-access, typescript/no-unsafe-type-assertion */
// `storydiff --review` beyond the decisions: the --json result, the built Storybooks served each on
// a port of its own and run live in the compare view, a partial submit and the line that closes it,
// the server refusing requests without its token or from another host, --timeout, SIGTERM and Ctrl+C.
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

const tmp = tempDir('storydiff-review-server-');

const post = (url: string, route: string, headers: Record<string, string>, body: unknown = {}): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    const u = new URL(route, url);
    const req = http.request(
      { host: '127.0.0.1', port: u.port, path: u.pathname, method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
      (res) => {
        let data = '';
        res.on('data', (c: Buffer) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });

describe('storydiff --review', () => {
  const { app, sync, start, text, openKey, progress, openAt, approvalsFile, setUp, tearDown } = reviewSession(tmp);
  let page: Page;

  before(async () => {
    ({ page } = await setUp());
  });
  after(tearDown);

  it('prints one JSON object on stdout with --json, for a plain run and a review with a rejection', async () => {
    type Json = {
      version: number;
      base: string;
      report: string;
      reportJson: string;
      totals: Record<string, number>;
      changes: { key: string; title: string; name: string; theme: string; status: string; images: Record<string, string | undefined> }[];
      a11y?: {
        stories: number;
        violations: number;
        new: number;
        issues: { key: string; rule: string; isNew: boolean; targets: string[]; helpUrl: string }[];
      };
      review: {
        result: string;
        approved: string[];
        rejected: { key: string; title: string; name: string; theme: string; reason: string }[];
        notReviewed: string[];
        stories: {
          approved: string[];
          rejected: { id: string; title: string; name: string; themes: string[]; reason: string }[];
          notReviewed: string[];
          notCaptured: string[];
        };
        storyCounts: { total: number; approved: number; rejected: number; notReviewed: number; notCaptured: number };
      };
    };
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
    assert.ok(
      j.a11y &&
        j.a11y.issues.length > 0 &&
        j.a11y.issues.some((i) => i.isNew) &&
        j.a11y.issues.every((i) => i.rule && i.helpUrl && i.targets.length),
    );
    assert.deepEqual(j.review, {
      result: 'not-run',
      approved: [],
      rejected: [],
      notReviewed: [],
      stories: { approved: [], rejected: [], notReviewed: [], notCaptured: [] },
      storyCounts: { total: 0, approved: 0, rejected: 0, notReviewed: 0, notCaptured: 0 },
    });
    assert.equal(JSON.parse(ok(sync('--json', '--no-a11y')).stdout).a11y, undefined);

    ok(sync('--clear-approvals'));
    const cli = await start('--review', '--json');
    await openAt(cli.url, 'button--primary__dark');
    await page.keyboard.press('r');
    await page.keyboard.type('Wrong color.');
    await page.keyboard.press('Control+Enter');
    await progress('1 of 5 decided: 0 approved, 1 rejected');
    await page.locator('#approve-all').click();
    await page.locator('#approve-all-yes').click();
    await progress('5 of 5 decided: 4 approved, 1 rejected');
    await page.locator('#submit-review').click();
    assert.equal(await cli.exited, 1);
    const r = JSON.parse(cli.out()) as Json;
    assert.equal(r.review.result, 'rejected');
    // Per capture, as before: the rejected story in both its themes, each with the reason.
    assert.deepEqual(r.review.rejected.map((x) => [x.key, x.title, x.name, x.theme, x.reason]).sort(), [
      ['button--primary__dark', 'UI/Button', 'Primary', 'dark', 'Wrong color.'],
      ['button--primary__light', 'UI/Button', 'Primary', 'light', 'Wrong color.'],
    ]);
    assert.equal(r.review.approved.length, 7);
    assert.deepEqual(r.review.notReviewed, []);
    assert.ok(r.review.rejected.every((x) => r.changes.some((c) => c.key === x.key)));
    // Per story: what the reviewer decided.
    assert.deepEqual(r.review.stories.rejected, [
      { id: 'button--primary', title: 'UI/Button', name: 'Primary', themes: ['dark', 'light'], reason: 'Wrong color.' },
    ]);
    assert.deepEqual([...r.review.stories.approved].sort(), ['card--default', 'legacy--old', 'switch--on', 'tooltip--new']);
    assert.deepEqual(r.review.stories.notReviewed, []);
    assert.deepEqual(r.review.storyCounts, { total: 5, approved: 4, rejected: 1, notReviewed: 0, notCaptured: 0 });
    assert.match(cli.err(), /review submitted: 5 of 5 stories decided \(4 approved, 1 rejected\)/);
    assert.match(cli.err(), /Rejected:\n {2}✗ UI\/Button › Primary \(dark, light\)\n {6}Wrong color\.\n/);
    assert.match(cli.err(), /Fix the rejected changes and run again\./);
    ok(sync('--clear-approvals'));
  });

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

  it('submits a partial review: rejected, not reviewed and approved all come back on stderr', async () => {
    ok(sync('--clear-approvals'));
    const cli = await start('--review');
    await openAt(cli.url, 'button--primary__dark');
    await page.keyboard.press('r');
    await page.keyboard.type('The icon is cut off on the right.');
    await page.keyboard.press('Control+Enter');
    await progress('1 of 5 decided: 0 approved, 1 rejected');
    await page.locator('#approve-all').click();
    await page.locator('#approve-all-yes').click();
    await progress('5 of 5 decided: 4 approved, 1 rejected');
    await page.locator('#withdraw-approval').click(); // the open story was approved: take it back
    await progress('4 of 5 decided: 3 approved, 1 rejected');
    await page.locator('#submit-review').click();
    assert.equal(await text('#submit-text'), '1 story is not reviewed yet. It will be reported as not reviewed.');
    await page.locator('#submit-yes').click();
    assert.equal(await cli.exited, 1);
    const err = cli.err();
    assert.match(
      err,
      /storydiff: review submitted: 4 of 5 stories decided \(3 approved, 1 rejected, 1 not reviewed\)\n\nRejected:\n {2}✗ UI\/Button › Primary \(dark, light\)\n {6}The icon is cut off on the right\.\n\nNot reviewed:\n {2}\? UI\/Card › Default \(dark, light\)\n\nApproved:\n( {2}✓ .+\n){2} {2}✓ .+\n\n/,
    );
    assert.match(
      err,
      /\n\nFix the rejected stories, then run again to finish the review: 1 story was not reviewed\. Approved stories stay approved; rejected and unreviewed ones are asked again\.\n$/,
    );
    await page.waitForSelector('#review-end');
    assert.equal(await text('#review-end-result'), 'Review submitted: 3 approved, 1 rejected, 1 not reviewed');
    console.log(`--- submitted review (stderr) ---\n${err}`);
  });

  it('closes a review submitted with nothing rejected by saying how to finish it', async () => {
    ok(sync('--clear-approvals'));
    const cli = await start('--review', '--json');
    await openAt(cli.url, 'button--primary__dark');
    await page.keyboard.press('v');
    await progress('1 of 5 decided: 1 approved, 0 rejected');
    await page.locator('#submit-review').click();
    assert.equal(await text('#submit-text'), '4 stories are not reviewed yet. They will be reported as not reviewed.');
    await page.locator('#submit-yes').click();
    assert.equal(await cli.exited, 1);
    const err = cli.err();
    assert.match(err, /storydiff: review submitted: 1 of 5 stories decided \(1 approved, 0 rejected, 4 not reviewed\)\n/);
    assert.ok(!err.includes('Fix the rejected'), err);
    assert.match(err, /\n\n4 stories were not reviewed\. Run again to finish: approved stories stay approved\.\n$/);
    const r = JSON.parse(cli.out()) as {
      review: { result: string; notReviewed: string[]; stories: { approved: string[]; notReviewed: string[] }; storyCounts: object };
    };
    assert.equal(r.review.result, 'incomplete');
    assert.equal(r.review.notReviewed.length, 7, 'per capture');
    assert.deepEqual(r.review.stories.approved, ['button--primary']);
    assert.deepEqual([...r.review.stories.notReviewed].sort(), ['card--default', 'legacy--old', 'switch--on', 'tooltip--new']);
    assert.deepEqual(r.review.storyCounts, { total: 5, approved: 1, rejected: 0, notReviewed: 4, notCaptured: 0 });
    ok(sync('--clear-approvals'));
  });

  it('refuses requests without the token or from another host', async () => {
    ok(sync('--clear-approvals'));
    const cli = await start('--review');
    const url = cli.url;
    const html = await (await fetch(url)).text();
    const token = html.match(/"review":\{"api":"\/api","token":"([0-9a-f]+)"\}/)?.[1];
    assert.ok(token);
    // Served from memory only: the report on disk is a plain one, with no token in it.
    const disk = fs.readFileSync(path.join(cli.outDir, 'storydiff-report.html'), 'utf8');
    assert.equal(disk.includes(token), false, 'no token on disk');
    assert.equal(disk.includes('"review":'), false, 'not a review page');
    // The servers of the live stories stop with the review: opened later, the file must not ask them.
    assert.match(html, /"live":\{"head":"http:/);
    assert.equal(disk.includes('"live":'), false, 'no address of a server that will be gone');
    assert.doesNotMatch(disk, /http:\/\/127\.0\.0\.1/);
    assert.ok(disk.includes('id="report-data"'), 'still the report');
    const changed = (
      JSON.parse(html.match(/<script type="application\/json" id="report-data">(.*?)<\/script>/s)?.[1] ?? '') as {
        items: { title: string; name: string; look?: string }[];
      }
    ).items.filter((i) => i.look);
    const [first] = changed;
    const looks = changed.filter((i) => i.title === first?.title && i.name === first.name).map((i) => i.look);
    assert.equal(looks.length, 2, 'the first story to review, in both themes');
    const decide = { looks, decision: 'approved' };
    assert.equal((await post(url, '/api/approve-all', {})).status, 403);
    assert.equal((await post(url, '/api/submit', {})).status, 403);
    assert.equal((await post(url, '/api/submit', { 'x-storydiff-token': token, host: 'evil.example' })).status, 403);
    assert.equal((await post(url, '/api/decide', {}, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': 'wrong' }, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token, host: 'evil.example' }, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token, origin: 'http://evil.example' }, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token }, { look: 'nope', decision: 'approved' })).status, 400);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token }, { looks, decision: 'maybe' })).status, 400);
    assert.equal(
      (await post(url, '/api/decide', { 'x-storydiff-token': token }, { looks: [...looks, 'nope'], decision: 'approved' })).status,
      400,
      'all or nothing',
    );
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token }, { looks: [], decision: 'approved' })).status, 400);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token }, { looks: looks[0], decision: 'approved' })).status, 400);
    assert.equal((await post(url, '/api/reject', { 'x-storydiff-token': token })).status, 404);
    const foreign = await new Promise<number>((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port: new URL(url).port, path: '/api/state', headers: { host: 'evil.example' } }, (res) =>
          resolve(res.statusCode ?? 0),
        )
        .on('error', reject);
    });
    assert.equal(foreign, 403);
    const state = (await (await fetch(`${url}api/state`)).json()) as {
      approved: string[];
      rejected: object;
      total: number;
      remaining: number;
    };
    assert.deepEqual([state.approved.length, state.rejected, state.total, state.remaining], [0, {}, 9, 9]);
    assert.equal(cli.running(), true);

    // With the token a decision goes through, and a reason is capped at 2000 characters.
    const good = await post(url, '/api/decide', { 'x-storydiff-token': token }, { looks, decision: 'rejected', reason: 'x'.repeat(5000) });
    assert.equal(good.status, 200);
    assert.equal(Object.values((JSON.parse(good.body) as { rejected: Record<string, string> }).rejected)[0]?.length, 2000);
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished: 1 of 5 stories decided \(0 approved, 1 rejected, 4 not reviewed\)/);
    assert.match(cli.err(), /Rejected:\n {2}✗ .* \([\w, ]+\)\n {6}x{100}/, 'lists the rejections made so far');
    assert.match(cli.err(), /Not reviewed:\n {2}\? /);
  });

  it('gives up with exit 1 after --timeout, saying how far it got', async () => {
    const cli = await start('--review', '--timeout', '0.02');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished after 0\.02 minutes: 0 of 5 stories decided \(0 approved, 0 rejected, 5 not reviewed\)/);
  });

  it('waits as long as it takes with --timeout 0', async () => {
    const cli = await start('--review', '--timeout', '0');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(cli.running(), true);
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished: 0 of 5/);
  });

  it('exits 1 on SIGTERM', async () => {
    const cli = await start('--review');
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished: 0 of 5 stories decided \(0 approved, 0 rejected, 5 not reviewed\)/);
  });

  it('exits 1 before it builds anything when the --port asked for is taken or not a port', async () => {
    const taken = http.createServer();
    await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve));
    const port = (taken.address() as { port: number }).port;
    try {
      const r = sync('--review', '--port', String(port));
      assert.equal(r.status, 1);
      assert.match(r.stderr, new RegExp(`storydiff: port ${port} is in use: pass another --port, or leave it out to take a free one\\.`));
      assert.doesNotMatch(r.stdout, /Building Storybook/, 'said before the build and the screenshots, which take minutes');
    } finally {
      await new Promise((resolve) => taken.close(resolve));
    }
  });

  it('exits 1 for an approvals file of another version, before building anything, and leaves it as it is', () => {
    const content = '{"version":2,"approved":{}}';
    fs.mkdirSync(path.dirname(approvalsFile()), { recursive: true });
    fs.writeFileSync(approvalsFile(), content);
    const r = sync('--review');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /storydiff: Cannot keep approvals: .* is not an approvals file this version of storydiff can read\./);
    assert.ok(r.stderr.includes(approvalsFile()));
    assert.equal(r.stdout, '');
    assert.equal(fs.readFileSync(approvalsFile(), 'utf8'), content);
    ok(sync('--clear-approvals'));
    assert.equal(fs.existsSync(approvalsFile()), false);
  });

  it('exits 1, without a stack, for an approvals file that turns unreadable during the build, and leaves it as it is', () => {
    const content = '{"version":2,"approved":{}}';
    const build = path.join(app, 'build.ts');
    const source = fs.readFileSync(build, 'utf8');
    fs.appendFileSync(build, `\nfs.writeFileSync(${JSON.stringify(approvalsFile())}, ${JSON.stringify(content)});\n`);
    try {
      const r = sync('--review');
      assert.equal(r.status, 1);
      assert.match(r.stdout, /Comparing/, 'it could still be read before the build');
      assert.match(r.stderr, /storydiff: Cannot keep approvals: .* is not an approvals file this version of storydiff can read\./);
      assert.doesNotMatch(r.stderr, /\n +at /);
      assert.equal(fs.readFileSync(approvalsFile(), 'utf8'), content);
    } finally {
      fs.writeFileSync(build, source);
      ok(sync('--clear-approvals'));
    }
  });

  it('exits 1 for a --port that is not one, before building anything', () => {
    for (const port of ['70000', '80.5']) {
      const r = sync('--review', '--port', port);
      assert.equal(r.status, 1);
      assert.equal(r.stderr.trim(), `storydiff: --port ${port} is not a port: pass a whole number from 1 to 65535.`);
      assert.doesNotMatch(r.stdout, /Building Storybook/);
    }
  });

  it('exits 1 on Ctrl+C, and prints the result once when more signals come while it stops', async () => {
    const cli = await start('--review', '--json');
    cli.child.kill('SIGINT');
    await new Promise((r) => setTimeout(r, 30)); // within the time it takes to close the server
    cli.child.kill('SIGINT');
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    assert.equal((cli.err().match(/Review not finished/g) ?? []).length, 1, cli.err());
    assert.equal((cli.err().match(/^Not reviewed:$/gm) ?? []).length, 1);
    assert.equal(cli.out().trim().split('\n').length, 1, 'one JSON result');
    const json: { review: { result: string } } = JSON.parse(cli.out());
    assert.equal(json.review.result, 'incomplete');
  });
});
