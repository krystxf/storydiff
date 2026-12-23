// Reviewing a pull request in its report, in a browser: the action has written the review data into the
// file, the reviewer decides in it, and ends with the comment to post.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';

import { chromium, type Browser, type Page } from 'playwright';

import { hasLook } from '../src/evaluate.ts';
import { parseReport } from '../src/report-check.ts';
import { read, type ReviewEntry } from '../src/review-block.ts';
import type { ReviewData } from '../src/review-data.ts';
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
