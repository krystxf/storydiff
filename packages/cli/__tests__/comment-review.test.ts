// Reviewing a pull request in its report, in a browser: the action has written the review data into the
// file, the reviewer decides in it, and ends with the comment to post. Going to a newer report is
// comment-review-newer.test.ts.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { Page } from 'playwright';

import { write, type ReviewEntry } from '../src/review-block.ts';
import { forReport, type ReviewData } from '../src/review-data.ts';
import { decide } from '../src/review-decision.ts';
import { COMMIT, commentReview, REVIEW } from './comment-review.ts';
import { tempDir } from './helpers.ts';

describe('a review in the report of a pull request', () => {
  const { reportWith, text, posted, entry, setUp, newPage, tearDown } = commentReview(tempDir('storydiff-comment-review-'));
  let looks: Map<string, string>;
  let page: Page;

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
    looks = await setUp();
  });
  beforeEach(async () => {
    page = await newPage();
  });
  after(tearDown);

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

  it('shows the comments under the list, or above the story where the sidebar has no place for them', async () => {
    const data = reviewOf([{ login: 'ann', entries: [entry('card--default__dark', 'rejected', 'Too tall')] }]);
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${reportWith('place', data)}#card--default__dark`);
    const underList = page.locator('.sidebar #discussion');
    const aboveStory = page.locator('.detail #discussion');
    await underList.waitFor();
    await page.locator('#focus').click();
    await aboveStory.waitFor();
    await page.locator('#focus').click();
    await underList.waitFor();
    await page.setViewportSize({ width: 1400, height: 600 });
    await aboveStory.waitFor();
    // The keyboard scrolls the list alone: in a sidebar that overflows, the open story's row could end up out of sight.
    assert.equal(await page.locator('.sidebar').evaluate((el) => el.scrollHeight - el.clientHeight), 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await aboveStory.waitFor();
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
