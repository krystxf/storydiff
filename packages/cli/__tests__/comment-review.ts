// What the tests of a review in the report of a pull request share: the report that the action makes of
// the fixture, filled with review data, and a browser to decide in. Not a test file itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { chromium, type Browser, type Page } from 'playwright';

import { hasLook } from '../src/pull-review.ts';
import { parseReport } from '../src/report-check.ts';
import { read, type ReviewEntry } from '../src/review-block.ts';
import type { ReviewData } from '../src/review-data.ts';
import { PR_ENV, captureAndDiff, ok, script } from './helpers.ts';

export const COMMIT = 'c'.repeat(40);

export const REVIEW: ReviewData = {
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

export function commentReview(tmp: string) {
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

  /** The report and a browser. Returns what each capture that takes a decision looks like, by its key. */
  async function setUp(): Promise<Map<string, string>> {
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
    return looks;
  }
  /** A new page for a test, in place of the one before. */
  async function newPage(from = browser): Promise<Page> {
    await page?.close();
    page = await from.newPage();
    page.setDefaultTimeout(10_000);
    // Off the network, whose slowness is no failure: the page waits for the pictures of who commented.
    await page.context().route(/^https:/, (route) => route.abort());
    return page;
  }
  const tearDown = (): Promise<void> => browser?.close();

  return { reportWith, text, posted, entry, setUp, newPage, tearDown };
}
