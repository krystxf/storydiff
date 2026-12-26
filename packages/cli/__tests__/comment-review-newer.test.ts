// Going from the report of a pull request to the newer one of a later build, in a browser: the decisions
// made so far come along, and the reader stays while something would be lost.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';

import { chromium, type Page } from 'playwright';

import { latestBuildLine } from '../src/latest-build.ts';
import type { ReviewData } from '../src/review-data.ts';
import { commentReview, REVIEW } from './comment-review.ts';
import { tempDir } from './helpers.ts';

describe('a review in the report of a pull request', () => {
  const { reportWith, text, posted, entry, setUp, newPage, tearDown } = commentReview(tempDir('storydiff-comment-review-newer-'));
  let page: Page;

  before(async () => {
    await setUp();
  });
  beforeEach(async () => {
    page = await newPage();
  });
  after(tearDown);

  describe('a newer report', () => {
    const ARTIFACT = 'https://github.test/acme/app/actions/runs/9/artifacts/5';
    /** GitHub: the action's comment names a build made `at` this time, and its address serves `report`. */
    const github = async ({ report, at = 2000, url = ARTIFACT }: { report: string; at?: number; url?: string }): Promise<string[]> => {
      const asked: string[] = [];
      await page.route(/^https:\/\/(api\.)?github\.test\//, (route) => {
        const address = route.request().url();
        asked.push(address);
        if (!address.startsWith('https://api.')) return route.fulfill({ contentType: 'text/html', path: report.slice('file://'.length) });
        const line = latestBuildLine({ run: 9, attempt: 1, at, commit: 'abc', review: 'def', url });
        return route.fulfill({ json: { body: `<!-- marker -->\n${line}\nText` }, headers: { 'access-control-allow-origin': '*' } });
      });
      return asked;
    };
    const buildAt = (at: number): ReviewData => ({ ...REVIEW, build: { run: 1, attempt: 1, at } });
    /** A link that carries decisions. Anyone can write one. */
    const link = (address: string, draft: { to?: number; approved?: string[]; messages?: Record<string, string> }): string =>
      `${address}#&review=${encodeURIComponent(JSON.stringify({ to: 1000, approved: [], rejected: {}, messages: {}, ...draft }))}`;
    const lookOf = (story: string): string => entry(story, 'approved').look;
    /** Only the test moves the clock of the page: with real time in it, the reader pauses on a slow machine. */
    const holdClock = async (): Promise<void> => {
      await page.clock.install({ time: 0 });
      await page.clock.pauseAt(1000);
    };
    /** The page lost the focus and got it again, `minutes` after it opened. */
    const comeBack = async (minutes: number): Promise<void> => {
      await page.clock.runFor(minutes * 60_000);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    };

    /** Do what asks GitHub, and wait for the answer: the next look is a minute after it. */
    const answered = async (ask: () => Promise<unknown>): Promise<void> => {
      await Promise.all([page.waitForEvent('requestfinished', (request) => request.url().startsWith('https://api.')), ask()]);
    };

    /** The newer report does not answer until the function that this returns is called. */
    const hold = async (): Promise<() => void> => {
      let answer = (): void => {};
      const isReady = new Promise<void>((resolve) => (answer = resolve));
      await page.route(ARTIFACT, async (route) => {
        await isReady;
        await route.fallback();
      });
      return () => answer();
    };

    it('opens with the decisions made so far, once nobody is typing', async () => {
      const older = reportWith('older', buildAt(1000));
      const asked = await github({ report: reportWith('current', buildAt(2000)), at: 1000 });
      await page.clock.install();
      await page.goto(`${older}#button--primary__dark:swipe`);
      await page.waitForFunction(() => location.hash.includes('swipe'));
      await page.keyboard.press('v');
      await page.locator('.row[aria-current="true"][data-story="card--default"]').waitFor();
      await page.keyboard.press('r');
      await page.locator('#reject-reason').fill('Too "tall" ž & <b>');
      await page.unrouteAll();
      const later = await github({ report: reportWith('current', buildAt(2000)) });
      await comeBack(2);
      await page.keyboard.press('Control+Enter');
      assert.deepEqual([asked.length, later.length], [1, 0], 'not while the dialog is open');
      await page.waitForFunction(() => location.hash.includes('switch'));
      await comeBack(0);
      await page.waitForURL(`${ARTIFACT}*`);
      await page.locator('.row[aria-current="true"][data-story="switch--on"]').waitFor();
      assert.equal(await text('#progress-text'), '2 of 3 decided: 1 approved, 1 rejected');
      assert.match(await text('#carried-notice'), /^Decisions on 2 stories came with the link/);
      await page.locator('#submit-review').click();
      assert.equal((await posted())[2]?.message, 'Too "tall" ž & <b>');
      await page.clock.runFor(1000);
      assert.doesNotMatch(page.url(), /review=/, 'the address is a plain link again');
    });

    it('opens for a reader who waits on the page for the review they just posted', async () => {
      await github({ report: '', at: 1000 });
      await holdClock();
      await answered(() => page.goto(reportWith('older', buildAt(1000))));
      await page.unrouteAll();
      await github({ report: reportWith('current', buildAt(2000)) });
      await page.clock.runFor(61_000);
      await page.waitForURL(`${ARTIFACT}*`);
    });

    it('does not take the page away from a reader who is at work, or ask while it is hidden', async () => {
      const asked = await github({ report: '', at: 1000 });
      await holdClock();
      await answered(() => page.goto(reportWith('older', buildAt(1000))));
      await page.unrouteAll();
      const later = await github({ report: reportWith('current', buildAt(2000)) });
      await page.clock.runFor(55_000);
      await page.keyboard.press('v');
      await page.clock.runFor(10_000);
      assert.equal(await text('#progress-text'), '1 of 3 decided: 1 approved, 0 rejected');
      await page.mouse.move(700, 400); // as in a drag
      await page.clock.runFor(9_000);
      // A click in a story and one next to it: the window loses the focus to a frame of the page.
      await page.evaluate(() => ['blur', 'focus'].forEach((type) => window.dispatchEvent(new Event(type))));
      const hide = (isHidden: boolean): Promise<unknown> =>
        page.evaluate((isIt) => Object.defineProperty(document, 'hidden', { value: isIt, configurable: true }), isHidden);
      await hide(true);
      await page.clock.runFor(300_000);
      assert.deepEqual([asked.length, later.length], [1, 0]);
      await hide(false);
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))); // Back: no focus
      await page.waitForURL(`${ARTIFACT}*`);
    });

    it('opens once a reader who was at work has done nothing for ten seconds', async () => {
      await github({ report: '', at: 1000 });
      await holdClock();
      await answered(() => page.goto(reportWith('older', buildAt(1000))));
      await page.unrouteAll();
      await github({ report: reportWith('current', buildAt(2000)) });
      await page.clock.runFor(55_000);
      await page.keyboard.press('j');
      await page.clock.runFor(16_000);
      await page.waitForURL(`${ARTIFACT}*`);
    });

    it('opens for a reader who worked for longer than it looks for it', async () => {
      await github({ report: '', at: 1000 });
      await holdClock();
      await answered(() => page.goto(reportWith('older', buildAt(1000))));
      await page.unrouteAll();
      const later = await github({ report: reportWith('current', buildAt(2000)) });
      for (let key = 0; key < 30; key++) {
        await page.keyboard.press('j');
        await page.clock.runFor(8000);
      }
      assert.deepEqual(later, []);
      await page.clock.runFor(21_000);
      await page.waitForURL(`${ARTIFACT}*`);
    });

    it('stays for what is decided while it loads, and goes with it in the next pause', async () => {
      await github({ report: reportWith('current', buildAt(2000)) });
      const answer = await hold();
      await holdClock();
      await Promise.all([page.waitForRequest(ARTIFACT), page.goto(reportWith('older', buildAt(1000)), { waitUntil: 'commit' })]);
      await page.keyboard.press('v');
      answer();
      await page.keyboard.press('v');
      assert.equal(await text('#progress-text'), '2 of 3 decided: 2 approved, 0 rejected');
      assert.match(page.url(), /older\.html/);
      await page.clock.runFor(21_000);
      await page.waitForURL(`${ARTIFACT}*`);
      assert.equal(await text('#progress-text'), '2 of 3 decided: 2 approved, 0 rejected');
      await page.goBack();
      await page.waitForURL(/older\.html/);
      assert.equal(await text('#progress-text'), '2 of 3 decided: 2 approved, 0 rejected', 'Back has them too');
    });

    it('opens on the story that the reader moved on to while it loaded', async () => {
      await github({ report: reportWith('current', buildAt(2000)) });
      const answer = await hold();
      await holdClock();
      await Promise.all([page.waitForRequest(ARTIFACT), page.goto(reportWith('older', buildAt(1000)), { waitUntil: 'commit' })]);
      await page.keyboard.press('j');
      answer();
      await page.locator('.row[aria-current="true"][data-story="button--ghost"]').waitFor();
      await page.clock.runFor(21_000);
      await page.waitForURL(`${ARTIFACT}*`);
      await page.locator('.row[aria-current="true"][data-story="button--ghost"]').waitFor();
    });

    it('leaves no decisions in the address when the reader stops the load', async () => {
      await github({ report: reportWith('current', buildAt(2000)) });
      await hold();
      await holdClock();
      await Promise.all([page.waitForRequest(ARTIFACT), page.goto(reportWith('older', buildAt(1000)), { waitUntil: 'commit' })]);
      await page.keyboard.press('v');
      for (const key of ['k', 'k']) await page.keyboard.press(key); // back to the approved story
      await Promise.all([page.waitForRequest(ARTIFACT), page.clock.runFor(21_000)]);
      await page.keyboard.press('/');
      await page.keyboard.press('Escape');
      await page.locator('#withdraw-approval').click();
      await page.clock.runFor(1000); // the page writes its address late
      await page.unrouteAll();
      await github({ report: '', at: 1000 });
      await page.reload();
      assert.equal(await text('#progress-text'), '0 of 3 decided: 0 approved, 0 rejected');
    });

    it('stays for a click and the wheel while it loads, not for a move of the mouse', async () => {
      await github({ report: reportWith('current', buildAt(2000)) });
      await holdClock();
      let answer = await hold();
      await Promise.all([page.waitForRequest(ARTIFACT), page.goto(reportWith('older', buildAt(1000)), { waitUntil: 'commit' })]);
      await page.mouse.move(700, 5);
      // The last one ends a press that began before the load: its click comes in the load.
      for (const use of [() => page.mouse.wheel(0, 10), () => page.mouse.down(), () => page.mouse.up()]) {
        await Promise.all([page.waitForEvent('requestfailed', (request) => request.url() === ARTIFACT), use()]);
        answer();
        answer = await hold();
        await Promise.all([page.waitForRequest(ARTIFACT), page.clock.runFor(21_000)]);
      }
      await page.mouse.move(700, 400);
      answer();
      await page.waitForURL(`${ARTIFACT}*`);
    });

    it('takes what is done in a story, which is a frame, for work on the page', async () => {
      await github({ report: '', at: 1000 });
      await holdClock();
      await answered(() => page.goto(`${reportWith('older', buildAt(1000))}#card--default__light`));
      const story = page.locator('#stage iframe.layer-after');
      const root = page.frameLocator('#stage iframe.layer-after').locator('#storybook-root');
      await root.waitFor();
      await story.evaluate((el) => {
        if (el instanceof HTMLIFrameElement) el.contentDocument?.body.insertAdjacentHTML('afterbegin', '<input id="field">');
      });
      await page.unrouteAll();
      const later = await github({ report: reportWith('current', buildAt(2000)) });
      // Not the box of the frame, which is as large as the window of the capture: its middle can be out of sight.
      const box = (await root.boundingBox()) ?? assert.fail('no story');
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.move(x, y);
      await page.clock.runFor(55_000);
      // The call for the wheel returns before the page has the event.
      await page.evaluate(() => window.addEventListener('story-wheel', () => document.body.setAttribute('data-wheel', ''), true));
      const wheel = async () => {
        await page.mouse.wheel(0, 1);
        await page.locator('body[data-wheel]').waitFor();
      };
      for (const use of [() => page.mouse.move(x + 5, y), wheel, () => page.mouse.down()]) {
        await use();
        await page.clock.runFor(9000);
        assert.deepEqual(later, []);
      }
      await page.mouse.up();
      await page.frameLocator('#stage iframe.layer-after').locator('#field').focus();
      const answer = await hold();
      await Promise.all([page.waitForRequest(ARTIFACT), page.clock.runFor(21_000)]);
      await page.mouse.move(x, y);
      await Promise.all([page.waitForEvent('requestfailed', (request) => request.url() === ARTIFACT), page.keyboard.press('v')]);
      answer();
      assert.equal(await text('#progress-text'), '0 of 3 decided: 0 approved, 0 rejected', 'typed in the story');
    });

    it('stays for a reason that is typed while it loads, and goes with it later', async () => {
      await github({ report: reportWith('current', buildAt(2000)) });
      const answer = await hold();
      await holdClock();
      await Promise.all([page.waitForRequest(ARTIFACT), page.goto(reportWith('older', buildAt(1000)), { waitUntil: 'commit' })]);
      await page.keyboard.press('r');
      answer();
      await page.keyboard.type('The heading is very tall');
      assert.equal(await page.locator('#reject-reason').inputValue(), 'The heading is very tall');
      await page.keyboard.press('Control+Enter');
      assert.equal(await text('#progress-text'), '1 of 3 decided: 0 approved, 1 rejected');
      await page.clock.runFor(21_000);
      await page.waitForURL(`${ARTIFACT}*`);
      assert.equal(await text('#progress-text'), '1 of 3 decided: 0 approved, 1 rejected');
    });

    it('stays for a search that is typed while it loads, and asks again before decisions are left', async () => {
      await github({ report: reportWith('current', buildAt(2000)) });
      const answer = await hold();
      await Promise.all([page.waitForRequest(ARTIFACT), page.goto(reportWith('older', buildAt(1000)), { waitUntil: 'commit' })]);
      await page.keyboard.press('v');
      await page.keyboard.press('/');
      await page.locator('#search:focus').waitFor(); // it gets the focus in the next frame
      answer();
      await page.keyboard.type('overview');
      assert.equal(await page.locator('#search').inputValue(), 'overview');
      assert.equal(await text('#progress-text'), '1 of 3 decided: 1 approved, 0 rejected');
      const asked = page.waitForEvent('dialog');
      const leaving = page.goto('about:blank');
      const dialog = await asked;
      assert.equal(dialog.type(), 'beforeunload');
      await dialog.accept();
      await leaving;
    });

    it('is looked for again when it did not load', async () => {
      await github({ report: reportWith('current', buildAt(2000)) });
      await page.route(ARTIFACT, (route) => route.fulfill({ status: 204 }), { times: 1 }); // the page stays
      await holdClock();
      await Promise.all([page.waitForResponse(ARTIFACT), page.goto(reportWith('older', buildAt(1000)), { waitUntil: 'commit' })]);
      await page.clock.runFor(75_000);
      await page.waitForURL(`${ARTIFACT}*`);
    });

    it('is asked for three times, not for as long as the page is open', async () => {
      const asked = await github({ report: '', at: 1000 });
      await holdClock();
      await answered(() => page.goto(reportWith('older', buildAt(1000))));
      for (let look = 0; look < 2; look++) await answered(() => page.clock.runFor(61_000));
      for (let minute = 0; minute < 3; minute++) await page.clock.runFor(61_000);
      assert.equal(asked.length, 3);
    });

    it('is gone to once, and only for an address of this repository', async () => {
      // The comment promises a newer build than the one its link opens.
      const older = reportWith('older', buildAt(1000));
      const asked = await github({ report: older });
      await page.goto(older);
      await page.waitForURL(`${ARTIFACT}*`);
      await page.waitForLoadState('networkidle');
      assert.equal(asked.filter((url) => url === ARTIFACT).length, 1);
      for (const url of ['https://evil.test/acme/app/actions/runs/9/artifacts/5', 'https://github.test/acme/app/actions/runs/9/../../x']) {
        await page.unrouteAll();
        const others = await github({ report: older, url });
        await page.goto(older);
        await page.waitForLoadState('networkidle');
        assert.equal(others.length, 1);
        assert.equal(page.url().split('#')[0], older);
      }
    });

    it('shows a comment that came along for one theme only', async () => {
      await github({ report: '', at: 1000 });
      await page.goto(link(reportWith('one-theme', buildAt(1000)), { messages: { [lookOf('card--default__light')]: 'Old note' } }));
      assert.match(await text('.row[data-story="card--default"]'), /Commented/);
    });

    it('waits for a reason that was typed and not sent', async () => {
      const older = reportWith('older', buildAt(1000));
      await github({ report: '', at: 1000 });
      await page.clock.install();
      await page.goto(`${older}#button--primary__dark`);
      await page.keyboard.press('r');
      await page.locator('#reject-reason').fill('Too tall');
      await page.keyboard.press('Escape');
      await page.unrouteAll();
      const later = await github({ report: reportWith('current', buildAt(2000)) });
      await comeBack(2);
      await page.keyboard.press('r');
      assert.equal(await page.locator('#reject-reason').inputValue(), 'Too tall');
      assert.deepEqual(later, []);
      await page.keyboard.press('Control+Enter');
      await page.waitForFunction(() => location.hash.includes('card'));
      await comeBack(0);
      await page.waitForURL(`${ARTIFACT}*`);
    });

    it('does not wait for a typed reason after Approve all', async () => {
      await github({ report: '', at: 1000 });
      await holdClock();
      await page.goto(`${reportWith('older', buildAt(1000))}#button--primary__dark`);
      await page.keyboard.press('r');
      await page.locator('#reject-reason').fill('Too tall');
      await page.keyboard.press('Escape');
      await page.locator('#approve-all').click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: /^Approve/ })
        .click();
      assert.match(await text('#progress-text'), /^3 of 3 decided/);
      await page.unrouteAll();
      await github({ report: reportWith('current', buildAt(2000)) });
      await page.clock.runFor(75_000);
      await page.waitForURL(`${ARTIFACT}*`);
    });

    /** Approve a story and copy the comment for it. The newer report is there after that. */
    const copyApproval = async (): Promise<void> => {
      await github({ report: '', at: 1000 });
      await holdClock();
      await page.goto(reportWith('older', buildAt(1000)));
      await page.keyboard.press('v');
      await page.locator('#submit-review').click();
      await page.getByRole('button', { name: 'Copy' }).click();
      await page.getByRole('button', { name: 'Copied' }).waitFor();
      await page.keyboard.press('Escape');
      await page.unrouteAll();
      await github({ report: reportWith('current', buildAt(2000)) });
    };

    it('opens with the decisions that were copied when the reader did not leave the page to post them', async () => {
      await copyApproval();
      await page.clock.runFor(75_000);
      await page.waitForURL(`${ARTIFACT}*`);
      assert.equal(await text('#progress-text'), '1 of 3 decided: 1 approved, 0 rejected');
    });

    const LEAVE = {
      'in another window': () => {
        document.hasFocus = () => false;
        window.dispatchEvent(new Event('blur'));
      },
      'in the same tab': () => void window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })), // Back: no blur
    };
    for (const [where, leave] of Object.entries(LEAVE)) {
      it(`opens without the decisions that were copied and posted ${where}`, async () => {
        await copyApproval();
        await page.evaluate(leave);
        await page.clock.runFor(75_000);
        await page.waitForURL(`${ARTIFACT}*`);
        assert.equal(await text('#progress-text'), '0 of 3 decided: 0 approved, 0 rejected');
        await page.goBack(); // it can return before that: the newer page writes its own address once more
        await page.waitForURL(/older\.html/);
        assert.equal(await text('#progress-text'), '1 of 3 decided: 1 approved, 0 rejected', 'copied, but maybe not posted');
      });
    }

    it('leaves the decisions safe when the reader goes back, to a page that the browser kept', async () => {
      // NOTE: only the whole browser keeps pages, not Playwright's headless shell, and only those of a server.
      let older = '';
      let answer = (): void => {};
      const loaded = new Promise<void>((resolve) => (answer = resolve)); // Back goes only to a page that had loaded
      const requests: string[] = [];
      const server = createServer((request, response) => {
        const [, name = ''] = request.url?.split('/', 2) ?? [];
        if (name !== 'favicon.ico') requests.push(name);
        if (name === 'older') return void response.setHeader('content-type', 'text/html').end(fs.readFileSync(older));
        if (!request.url?.startsWith('/repos/')) return void response.writeHead(404).end('Expired');
        const url = `${home}/acme/app/actions/runs/9/artifacts/5`;
        const body = latestBuildLine({ run: 9, attempt: 1, at: 2000, commit: 'abc', review: 'def', url });
        void loaded.then(() => response.end(JSON.stringify({ body })));
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      const home = `http://127.0.0.1:${typeof address === 'object' ? address?.port : ''}`;
      older = reportWith('older', { ...buildAt(1000), api: home, server: home }).slice('file://'.length);
      const kept = await chromium.launch({ channel: 'chromium', ignoreDefaultArgs: ['--disable-back-forward-cache'] });
      try {
        page = await newPage(kept);
        await page.addInitScript(() => {
          const now = performance.now.bind(performance);
          performance.now = () => now() * 100_000; // more than a minute passes at once
          window.addEventListener('pageshow', (event) => console.log(`kept: ${event.persisted}`));
        });
        await page.goto(link(`${home}/older`, { approved: ['dark', 'light'].map((theme) => lookOf(`button--primary__${theme}`)) }));
        answer();
        await page.waitForURL(`${home}/acme/**`);
        const isKept = page.waitForEvent('console', (message) => message.text() === 'kept: true');
        await page.evaluate(() => history.back());
        await isKept;
        await page.waitForTimeout(500); // it asks again, and the answer is the report that the reader came back from
        assert.deepEqual(requests, ['older', 'repos', 'acme', 'repos']);
        assert.equal(await text('#progress-text'), '1 of 3 decided: 1 approved, 0 rejected');
        await page.keyboard.press('v'); // the browser asks only after the reader did something
        const asked = page.waitForEvent('dialog');
        const leaving = page.goto('about:blank');
        const dialog = await asked;
        assert.equal(dialog.type(), 'beforeunload');
        await dialog.accept();
        await leaving;
      } finally {
        await kept.close();
        server.close();
      }
    });

    it('says which decisions came with the link, and drops them', async () => {
      await github({ report: '', at: 1000 });
      const approved = ['dark', 'light'].map((theme) => lookOf(`button--primary__${theme}`));
      await page.goto(link(reportWith('older', buildAt(1000)), { approved }));
      await page.locator('.row[aria-current="true"][data-story="card--default"]').waitFor();
      assert.match(await text('#carried-notice'), /^Decisions on 1 story came with the link you opened\./);
      await page.keyboard.press('v');
      assert.equal(await text('#progress-text'), '2 of 3 decided: 2 approved, 0 rejected');
      await page.locator('#drop-carried').click();
      assert.equal(await text('#progress-text'), '1 of 3 decided: 1 approved, 0 rejected', "the reader's own stays");
      assert.equal(await page.locator('#carried-notice').count(), 0);
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'treeitem');
    });

    it('is gone to whatever the link says was the newest', async () => {
      await github({ report: reportWith('current', buildAt(2000)) });
      await page.goto(link(reportWith('older', buildAt(1000)), { to: 8e15 }));
      await page.waitForURL(`${ARTIFACT}*`);
    });

    it('is not asked for in a private repository, which has the link', async () => {
      const asked = await github({ report: '' });
      await page.goto(reportWith('private', { ...buildAt(1000), isPrivate: true }));
      assert.equal(await page.locator('#latest-report').getAttribute('href'), 'https://github.test/acme/app/pull/7#issuecomment-42');
      await page.waitForLoadState('networkidle');
      assert.deepEqual(asked, []);
    });
  });
});
