// Reviewing a pull request in its report, in a browser: the action has written the review data into the
// file, the reviewer decides in it, and ends with the comment to post.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';

import { chromium, type Browser, type Page } from 'playwright';

import { latestBuildLine } from '../src/latest-build.ts';
import { hasLook } from '../src/pull-review.ts';
import { parseReport } from '../src/report-check.ts';
import { read, write, type ReviewEntry } from '../src/review-block.ts';
import { forReport, type ReviewData } from '../src/review-data.ts';
import { decide } from '../src/review-decision.ts';
import { PR_ENV, captureAndDiff, ok, script, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-comment-review-');
const COMMIT = 'c'.repeat(40);

const REVIEW: ReviewData = {
  build: { run: 1, attempt: 1, at: 1000 },
  api: 'https://api.github.test',
  server: 'https://github.test',
  repository: 'acme/app',
  isPrivate: false,
  pullRequest: 7,
  commit: COMMIT,
  commentId: 42,
  decision: { status: 'pending', hasAllComments: true, stories: [], unreadable: [], unreadableLines: [] },
};

describe('a review in the report of a pull request', () => {
  const out = path.join(tmp, 'out');
  let looks: Map<string, string>;
  let browser: Browser;
  let page: Page;

  /** The report with this review data, as the action fills it. Returns its address. */
  const reportWith = (name: string, data: ReviewData): string => {
    const file = path.join(out, `${name}.html`);
    fs.copyFileSync(path.join(out, 'storydiff-report.html'), file);
    fs.writeFileSync(`${file}.json`, JSON.stringify(data));
    ok(script('review-slot.ts', ['--report', file, '--data', `${file}.json`], tmp));
    return `file://${file}`;
  };
  const text = async (selector: string): Promise<string> => (await page.locator(selector).innerText()).trim();
  /** The entries of the comment in the dialog, as the action reads them. */
  const posted = async (): Promise<ReviewEntry[]> => {
    const result = read(await page.locator('#comment-dialog textarea').inputValue());
    if (result.kind !== 'block') return assert.fail(JSON.stringify(result));
    assert.equal(result.block.commit, COMMIT);
    return result.block.stories;
  };
  const entry = (story: string, verdict: ReviewEntry['verdict'], message?: string): ReviewEntry => ({
    story,
    look: looks.get(story) ?? assert.fail(`no look of ${story}`),
    verdict,
    ...(message !== undefined && { message }),
  });

  /** The review data after these comments, on a pull request where octocat and ann own every story. */
  const reviewOf = (comments: { login: string; entries: ReviewEntry[]; editor?: string }[]): ReviewData => ({
    ...REVIEW,
    decision: forReport(
      decide({
        stories: [...looks].filter(([key]) => !/new|gone/.test(key)).map(([key, look]) => ({ key, look, file: 'src/a.stories.tsx' })),
        codeowners: '* @octocat @ann',
        canWrite: new Map([
          ['octocat', true],
          ['ann', true],
          ['guest', false],
        ]),
        comments: comments.map(({ login, entries, editor }, n) => ({
          login,
          ...(editor && { editor }),
          body: write({ commit: COMMIT, stories: entries }),
          editedAt: Date.UTC(2026, 0, 1, 12, n),
          url: `https://github.test/acme/app/pull/7#issuecomment-${n}`,
          avatar: `https://avatars.githubusercontent.com/${login}`,
          profile: `https://github.test/${login}`,
        })),
      }),
    ),
  });

  before(async () => {
    captureAndDiff(tmp, out);
    const env = { ...PR_ENV, REPORT: path.join(out, 'report.json') };
    ok(script('evaluate.ts', ['--record-looks'], tmp, env));
    ok(script('html-report.ts', [], tmp, env));
    looks = new Map(
      parseReport(fs.readFileSync(env.REPORT, 'utf8'))
        .items.filter(hasLook)
        .map((i) => [i.key, i.look]),
    );
    browser = await chromium.launch();
  });
  beforeEach(async () => {
    await page?.close();
    page = await browser.newPage();
    page.setDefaultTimeout(10_000);
  });
  after(() => browser?.close());

  it('ends in a comment that the action reads, and goes on after it', async () => {
    await page.goto(reportWith('plain', REVIEW));
    // Primary, Card and Switch changed; the added and the removed story need no decision.
    assert.equal(await text('#progress-text'), '0 of 3 decided: 0 approved, 0 rejected');
    assert.equal(await page.locator('#submit-review').isDisabled(), true);
    await page.keyboard.press('v');
    await page.locator('.row[aria-current="true"][data-story="card--default"]').waitFor();
    await page.keyboard.press('r');
    await page.keyboard.type('Too "tall" <b>');
    await page.keyboard.press('Control+Enter');
    await page.locator('.row[aria-current="true"][data-story="switch--on"]').waitFor();
    await page.locator('#submit-review').click();
    assert.match(await text('#comment-text'), /1 story is not decided yet/);
    assert.deepEqual(await posted(), [
      entry('button--primary__dark', 'approved'),
      entry('button--primary__light', 'approved'),
      entry('card--default__dark', 'rejected', 'Too "tall" <b>'),
      entry('card--default__light', 'rejected', 'Too "tall" <b>'),
    ]);
    assert.equal(await page.locator('#comment-link').getAttribute('href'), 'https://github.test/acme/app/pull/7');
    await page.keyboard.press('Escape');
    await page.keyboard.press('v');
    assert.equal(await text('#progress-text'), '3 of 3 decided: 2 approved, 1 rejected');
  });

  it('takes a comment with an approval, or alone, and edits it', async () => {
    const save = async (key: string, message: string): Promise<void> => {
      await page.keyboard.press(key);
      await page.locator('#reject-reason').fill(message);
      await page.keyboard.press('Control+Enter');
    };
    await page.goto(reportWith('messages', REVIEW));
    await save('c', 'Nice blue');
    assert.equal(await text('#progress-text'), '0 of 3 decided: 0 approved, 0 rejected', 'a comment decides nothing');
    assert.match(await text('.row[aria-current="true"]'), /Commented/);
    await page.keyboard.press('v');
    await page.locator('.row[aria-current="true"][data-story="card--default"]').waitFor();
    await save('c', 'Is this meant?');
    await page.keyboard.press('j');
    // The reason of a rejection takes the place of a comment, and is what C edits then.
    await save('c', 'Hm');
    await save('r', 'No');
    await page.locator('.row[aria-current="true"][data-story="card--default"]').waitFor(); // on to what is undecided
    await page.keyboard.press('j');
    await save('c', 'Not this');
    await page.locator('.row[aria-current="true"][data-story="card--default"]').waitFor();
    assert.equal(await text('#progress-text'), '2 of 3 decided: 1 approved, 1 rejected');
    await page.locator('#submit-review').click();
    assert.deepEqual(await posted(), [
      entry('button--primary__dark', 'approved', 'Nice blue'),
      entry('button--primary__light', 'approved', 'Nice blue'),
      entry('card--default__dark', 'comment', 'Is this meant?'),
      entry('card--default__light', 'comment', 'Is this meant?'),
      entry('switch--on__dark', 'rejected', 'Not this'),
    ]);
    await page.keyboard.press('Escape');
    await save('c', ' ');
    await page.locator('#submit-review').click();
    assert.equal((await posted()).length, 3, 'an empty comment is taken back');
  });

  it('shows each entry of a comment that names a story again and again, and only there', async () => {
    const again = ['One', 'Two', 'Three'].map((message) => entry('button--primary__dark', 'rejected', message));
    const data = reviewOf([{ login: 'guest', entries: [...again, entry('card--default__dark', 'comment', 'Card')] }]);
    await page.goto(`${reportWith('repeated', data)}#button--primary__dark`);
    const remarks = page.locator('#discussion article');
    assert.deepEqual(await remarks.locator('p + p').allInnerTexts(), ['One', 'Two', 'Three']);
    await page.locator('[data-story="card--default"]').click();
    await page.locator('.row[aria-current="true"][data-story="card--default"]').waitFor();
    assert.deepEqual(await remarks.locator('p + p').allInnerTexts(), ['Card']);
  });

  it('has no buttons on a story that needs no decision', async () => {
    await page.goto(`${reportWith('added', REVIEW)}#tooltip--new__light`);
    assert.equal(await page.locator('#viewed').isVisible(), false);
    assert.equal(await page.locator('#reject-story').isVisible(), false);
  });

  it('asks before the page is left with decisions that were not copied', async () => {
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.type());
      void dialog.accept();
    });
    const url = reportWith('leave', REVIEW);
    await page.goto(url);
    await page.keyboard.press('v');
    await page.goto('about:blank');
    assert.deepEqual(dialogs, ['beforeunload']);
    await page.goto(url);
    await page.keyboard.press('v');
    await page.locator('#submit-review').click();
    await page.getByRole('button', { name: 'Copy' }).click();
    await page.getByRole('button', { name: 'Copied' }).waitFor();
    await page.goto('about:blank');
    assert.equal(dialogs.length, 1, 'copied: nothing is lost');
  });

  it('shows who said what, and asks only about what is not approved yet', async () => {
    const data = reviewOf([
      {
        login: 'octocat',
        entries: [entry('button--primary__dark', 'approved', 'Fine'), entry('button--primary__light', 'approved', 'Fine')],
      },
      { login: 'guest', entries: [entry('button--primary__dark', 'rejected', '<img src=x>\nNo')] },
      { login: 'ann', entries: [entry('card--default__dark', 'rejected', 'Too tall')] },
      { login: 'ann', entries: [{ ...entry('card--default__light', 'approved'), look: 'f'.repeat(16) }] },
      { login: 'octocat', editor: 'ann', entries: [entry('switch--on__dark', 'approved')] },
    ]);
    const asked: string[] = [];
    await page.route(/^https?:/, (route) => {
      asked.push(new URL(route.request().url()).host);
      return route.abort();
    });
    await page.goto(reportWith('discussion', data));
    // octocat's edited comment puts their approval in doubt, so Primary waits for them again.
    assert.equal(await text('#progress-text'), '0 of 3 decided: 0 approved, 0 rejected');
    const remarks = page.locator('#discussion article');
    assert.equal(await remarks.count(), 2, 'the same entry for two themes is there once');
    assert.match(await remarks.nth(0).innerText(), /octocat\s+Approved\s+No longer counts[^]*Fine/);
    assert.match(await remarks.nth(1).innerText(), /guest\s+Rejected\s+Does not count: not an owner[^]*dark only[^]*<img src=x>\nNo/);
    assert.match(await text('#discussion'), /It waits for a new review by octocat/);
    assert.match(
      await text('#reviewers'),
      /guest\s+does not count[^]*ann\s+1 rejected[^]*A review by octocat does not count: the comment was last edited/,
    );
    await page.locator('[data-story="card--default"]').click();
    assert.match(await text('#discussion'), /Too tall[^]*About an earlier look/);
    assert.equal(await page.locator('[data-story="card--default"] [data-posted]').getAttribute('data-posted'), 'rejected');
    assert.deepEqual(
      [...new Set(asked)].filter((host) => !host.startsWith('fonts.')),
      ['api.github.test', 'avatars.githubusercontent.com'],
    );
  });

  it('starts on what is not approved on the pull request, and still lets that be decided', async () => {
    const approved = ['button--primary__dark', 'button--primary__light'].map((story) => entry(story, 'approved'));
    await page.goto(reportWith('approved', reviewOf([{ login: 'octocat', entries: approved }])));
    await page.locator('.row[aria-current="true"][data-story="card--default"]').waitFor();
    assert.equal(await text('#progress-text'), '0 of 2 decided: 0 approved, 0 rejected (1 more approved on the pull request)');
    await page.locator('#approve-all').click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^Approve/ })
      .click();
    assert.match(await text('#progress-text'), /^2 of 2 decided: 2 approved/);
    await page.locator('[data-story="button--primary"]').click();
    await page.keyboard.press('r');
    await page.keyboard.press('Control+Enter');
    assert.equal(await text('#progress-text'), '3 of 3 decided: 2 approved, 1 rejected');
    await page.locator('#submit-review').click();
    assert.equal((await posted()).filter(({ verdict }) => verdict === 'rejected').length, 2);
  });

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
    /** The page lost the focus and got it again, `minutes` after it opened. */
    const comeBack = async (minutes: number): Promise<void> => {
      await page.clock.runFor(minutes * 60_000);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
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
      await page.clock.install();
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
      await comeBack(2);
      await page.waitForURL(`${ARTIFACT}*`);
    });

    it('opens without the decisions that were copied to be posted', async () => {
      await github({ report: '', at: 1000 });
      await page.clock.install();
      await page.goto(reportWith('older', buildAt(1000)));
      await page.keyboard.press('v');
      await page.locator('#submit-review').click();
      await page.getByRole('button', { name: 'Copy' }).click();
      await page.getByRole('button', { name: 'Copied' }).waitFor();
      await page.keyboard.press('Escape');
      await page.unrouteAll();
      await github({ report: reportWith('current', buildAt(2000)) });
      await comeBack(2);
      await page.waitForURL(`${ARTIFACT}*`);
      assert.equal(await text('#progress-text'), '0 of 3 decided: 0 approved, 0 rejected');
      await page.goBack(); // it can return before that: the newer page writes its own address once more
      await page.waitForURL(/older\.html/);
      assert.equal(await text('#progress-text'), '1 of 3 decided: 1 approved, 0 rejected', 'copied, but maybe not posted');
    });

    it('leaves the decisions safe when the reader goes back, to a page that the browser kept', async () => {
      // NOTE: only the whole browser keeps pages, not Playwright's headless shell, and only those of a server.
      let older = '';
      let answer = (): void => {};
      const loaded = new Promise<void>((resolve) => (answer = resolve)); // Back goes only to a page that had loaded
      const server = createServer((request, response) => {
        if (request.url === '/older') return void response.setHeader('content-type', 'text/html').end(fs.readFileSync(older));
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
        page = await kept.newPage();
        page.setDefaultTimeout(10_000);
        await page.addInitScript(() => window.addEventListener('pageshow', (event) => console.log(`kept: ${event.persisted}`)));
        await page.goto(link(`${home}/older`, { approved: ['dark', 'light'].map((theme) => lookOf(`button--primary__${theme}`)) }));
        answer();
        await page.waitForURL(`${home}/acme/**`);
        let isKept = false;
        const reloaded = page.waitForEvent('console', {
          predicate: (message) => {
            isKept ||= message.text() === 'kept: true';
            return isKept && message.text() === 'kept: false';
          },
        });
        await page.evaluate(() => history.back());
        await reloaded;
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

  it('numbers the comments of a long review, and their buttons', async () => {
    await page.goto(`${reportWith('long', REVIEW)}#card--default__dark`);
    await page.keyboard.press('r');
    await page.locator('#reject-reason').evaluate((area) => area.removeAttribute('maxlength'));
    await page.locator('#reject-reason').fill('a'.repeat(40_000)); // in both themes: too much for one comment
    await page.keyboard.press('Control+Enter');
    await page.locator('#submit-review').click();
    await page.getByRole('button', { name: 'Copy comment 2' }).click();
    await page.getByRole('button', { name: 'Copied comment 2' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Copy comment 1' }).count(), 1);
  });

  it('copies without the clipboard API, and says so when the browser refuses that too', async () => {
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.type());
      void dialog.accept();
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('refused')) } });
    });
    const url = reportWith('clipboard', REVIEW);
    const copy = async (): Promise<string> => {
      await page.goto(url);
      await page.keyboard.press('v');
      await page.locator('#submit-review').click();
      await page.getByRole('button', { name: 'Copy' }).click();
      return page.locator('#comment-dialog textarea').inputValue();
    };
    const comment = await copy();
    await page.getByRole('button', { name: 'Copied' }).waitFor();
    await page.goto('about:blank');
    await page.setContent('<textarea></textarea>');
    await page.locator('textarea').press('ControlOrMeta+V');
    assert.equal(await page.locator('textarea').inputValue(), comment);
    assert.deepEqual(dialogs, []);

    await page.addInitScript(() => {
      document.execCommand = () => false;
    });
    await copy();
    assert.match(await text('#comment-dialog [role="alert"]'), /copy it by hand/);
    assert.equal(await page.getByRole('button', { name: 'Copied' }).count(), 0);
    await page.goto('about:blank');
    assert.deepEqual(dialogs, ['beforeunload'], 'the decisions are in no comment that was copied');
  });
});
