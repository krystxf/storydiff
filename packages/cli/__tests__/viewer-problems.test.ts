/* oxlint-disable typescript/no-unsafe-type-assertion */
// The HTML report in a browser when something is missing, broken or late: the link, its data, a story
// that was not captured, the review and its server, the font.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import type { Browser, Page } from 'playwright';

import type { ReviewData } from '../src/review-data.ts';
import { ok, script } from './helpers.ts';
import { file, makeReport, out, reportPage, variant } from './viewer-report.ts';

describe('HTML report viewer', () => {
  before(makeReport);

  describe('in the browser', () => {
    const { errors, setUp, tearDown } = reportPage();
    let browser: Browser;
    let page: Page;
    before(async () => {
      ({ browser, page } = await setUp());
    });
    after(tearDown);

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
        variant('review', (data) => Object.assign(data.meta, { review: { api: '/api', token: 'token' } })),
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
      // Up and Down scroll the box of the reviewers, they do not go to another story.
      const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await tab.goto(`file://${path.join(out, 'review-good.html')}`);
      const title = await tab.locator('#story-title').innerText();
      await tab.getByRole('group', { name: 'Reviewers' }).press('ArrowDown');
      assert.equal(await tab.locator('#story-title').innerText(), title);
      await tab.close();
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
      await tab.goto(`file://${variant('failures', (data) => Object.assign(data, { errors: failures }))}`);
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

    it('logs no errors', () => {
      assert.deepEqual(errors, []);
    });
  });
});
