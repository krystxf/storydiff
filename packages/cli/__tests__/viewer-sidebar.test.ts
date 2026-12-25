/* oxlint-disable typescript/no-unsafe-type-assertion */
// The sidebar of the HTML report in a browser, with its tree and its tally, and the header of a story:
// its title, its facts and its theme. Also the background, the labels and the drag cursor of its panes.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import type { Browser, Page } from 'playwright';

import { file, makeReport, reportPage, variant } from './viewer-report.ts';

describe('HTML report viewer', () => {
  before(makeReport);

  describe('in the browser', () => {
    const { errors, text, checked, setUp, tearDown } = reportPage();
    let browser: Browser;
    let page: Page;
    before(async () => {
      ({ browser, page } = await setUp());
    });
    after(tearDown);

    describe('sidebar tree, themes and header', () => {
      const open = async (hash: string): Promise<void> => {
        await page.goto('about:blank'); // the page writes its link late: it could write the last story over this one
        await page.goto(`file://${file}${hash}`);
        await page.evaluate(() => localStorage.clear());
        await page.reload();
      };
      const heading = (title: string): ReturnType<Page['locator']> => page.locator(`.group-toggle[data-title="${title}"]`);
      // NOTE: kept per Storybook: here the repository of the pull request (PR_ENV).
      const collapsedStored = (): Promise<string[]> =>
        page.evaluate(() => JSON.parse(localStorage.getItem('storydiff-collapsed:acme/app') || '[]') as string[]);

      it('files the stories as folder, component and story, with counts', async () => {
        await open('');
        assert.deepEqual(
          await page.locator('.group-toggle').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.title).sort()),
          ['UI', 'UI/Badge', 'UI/Button', 'UI/Card', 'UI/Legacy', 'UI/Switch', 'UI/Tooltip'],
        );
        await assert.doesNotReject(heading('UI').and(page.locator('.tree-folder')).waitFor());
        for (const c of ['Badge', 'Button', 'Card', 'Legacy', 'Switch', 'Tooltip']) {
          assert.equal(await heading(`UI/${c}`).evaluate((el) => el.classList.contains('tree-component')), true, c);
        }
        assert.equal(await heading('UI').getAttribute('aria-expanded'), 'true');
        assert.equal(await heading('UI').locator('.group-count').innerText(), '7');
        assert.equal(await heading('UI/Button').locator('.group-count').innerText(), '2'); // Primary and Ghost
        assert.equal(await heading('UI/Card').locator('.group-count').innerText(), '1');
        assert.equal(await heading('UI/Button').locator('.group-name').innerText(), 'Button');
        assert.equal(await page.locator('#list .thumb, #list iframe').count(), 0);
        // Stories sit under their component.
        assert.equal(await page.locator('.group-toggle[data-title="UI/Button"] ~ .row').first().locator('.name').innerText(), 'Primary');
      });

      it('does not scroll sideways', async () => {
        assert.equal(await page.locator('.sidebar').evaluate((el) => el.scrollWidth - el.clientWidth), 0);
      });

      it('has one row per story, with its themes and worst result', async () => {
        assert.equal(await page.locator('.row').count(), 7);
        const stories = await page.locator('.row').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.story));
        assert.equal(new Set(stories).size, 7);
        assert.equal(await text('#position'), '1 of 7');
        const sub = (story: string): Promise<string> => page.locator(`.row[data-story="${story}"] .sub`).innerText();
        assert.match(await sub('button--primary'), /^dark \+ light · 32,000 px/);
        assert.match(await sub('switch--on'), /^dark · [\d,]+ px/); // changed in dark only
        assert.equal(await page.locator('.row[data-story="switch--on"]').getAttribute('data-status'), 'changed'); // its worst
        assert.equal(await page.locator('.row[data-story="button--ghost"]').getAttribute('data-status'), 'unchanged');
        assert.equal(await page.locator('.row[data-story="tooltip--new"]').getAttribute('data-status'), 'added');
      });

      it('collapses and expands a section, and remembers it', async () => {
        await open('#button--primary__dark');
        assert.equal(await page.locator('#toggle-sections').count(), 0);
        await heading('UI/Card').click();
        assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator('.row[data-story="card--default"]').count(), 0);
        assert.equal(await page.locator('.row').count(), 6);
        assert.deepEqual(await collapsedStored(), ['UI/Card']);
        await page.reload();
        assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator('.row').count(), 6);
        // A folder takes its components with it.
        await heading('UI').click();
        assert.equal(await page.locator('.row').count(), 0);
        assert.equal(await page.locator('.group-toggle').count(), 1);
        assert.deepEqual((await collapsedStored()).sort(), ['UI', 'UI/Card']);
        await heading('UI').click();
        assert.equal(await page.locator('.row').count(), 6);
        // A search shows every match, collapsed or not, and leaves the sections as they were.
        await page.fill('#search', 'card');
        assert.equal(await page.locator('.row[data-story="card--default"]').count(), 1);
        await heading('UI/Card').click(); // nothing to see: it is not kept either
        await page.fill('#search', ''); // back to Primary, where the search began
        assert.equal(await text('#story-title'), 'UI / Button › Primary');
        assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator('.row').count(), 6);
        assert.deepEqual(await collapsedStored(), ['UI/Card']);
        // A story chosen in the search stays open, and its section opens.
        await page.fill('#search', 'card');
        await page.locator('.row[data-story="card--default"]').click();
        await page.fill('#search', '');
        assert.equal(await text('#story-title'), 'UI / Card › Default');
        assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'true');
        assert.deepEqual(await collapsedStored(), []);
      });

      it('goes back to where the search began when it is cleared, even after a search with no match', async () => {
        await open('#switch--on__dark');
        await page.fill('#search', 'b');
        await page.fill('#search', 'ba'); // opens Badge, as Switch does not match
        assert.equal(await text('#story-title'), 'UI / Badge › Tiny');
        await page.fill('#search', 'bazooka'); // no match: nothing open
        assert.equal(await page.locator('.row').count(), 0);
        await page.fill('#search', '');
        assert.equal(await text('#story-title'), 'UI / Switch › On');
        await page.waitForURL(/#switch--on__dark$/);
      });

      it("keeps each Storybook's collapsed sections apart, and only so many", async () => {
        await open('#button--primary__dark');
        await heading('UI/Card').click();
        // Another Storybook's report, opened from disk too (one storage for both), with no pull request.
        const other = variant('other-storybook', (data) => {
          Object.assign(data.meta, { prUrl: '' });
          data.items.forEach((item) => Object.assign(item, { title: item.title.replace(/^UI\//, 'Kit/') }));
        });
        await page.goto(`file://${other}`);
        assert.equal(await heading('Kit/Card').getAttribute('aria-expanded'), 'true');
        await heading('Kit/Badge').click();
        await page.goto(`file://${file}`);
        assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'false');
        assert.equal(await heading('UI/Badge').getAttribute('aria-expanded'), 'true');
        assert.deepEqual(await collapsedStored(), ['UI/Card']);
        // The list of an older report, shared by all: each report takes its own folders from it.
        await page.evaluate(() => {
          localStorage.clear();
          localStorage.setItem('storydiff-collapsed', JSON.stringify(['UI/Switch', 'Kit/Badge']));
        });
        await page.reload();
        assert.equal(await heading('UI/Switch').getAttribute('aria-expanded'), 'false');
        await page.goto(`file://${other}`);
        assert.equal(await heading('Kit/Badge').getAttribute('aria-expanded'), 'false');
        assert.equal(await heading('Kit/Switch').getAttribute('aria-expanded'), 'true');
        // Only the last 500 are kept.
        await page.goto(`file://${file}`);
        await page.evaluate(() => {
          const old = Array.from({ length: 600 }, (_, n) => `Gone/${n}`);
          localStorage.setItem('storydiff-collapsed:acme/app', JSON.stringify(old));
        });
        await page.reload();
        await heading('UI/Card').click();
        const kept = await collapsedStored();
        assert.equal(kept.length, 500);
        assert.equal(kept.at(-1), 'UI/Card');
      });

      it('moves through the tree with the keyboard, with one Tab stop that follows the open story', async () => {
        await open('#button--primary__dark');
        const focused = (): Promise<string | null> =>
          page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.line ?? null);
        const tabStops = (): Promise<(string | undefined)[]> =>
          page.locator('[role="tree"] [tabindex="0"]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.line));
        assert.deepEqual(await tabStops(), ['s:button--primary']); // the open story's line
        await page.locator('[role="tree"] [tabindex="0"]').focus();
        await page.keyboard.press('ArrowDown'); // the next line, whose story opens
        assert.equal(await focused(), 's:button--ghost');
        assert.equal(await text('#story-title'), 'UI / Button › Ghost');
        assert.deepEqual(await tabStops(), ['s:button--ghost']);
        await page.keyboard.press('ArrowLeft'); // a story: to its component
        assert.equal(await focused(), 'g:UI/Button');
        await page.keyboard.press('ArrowLeft'); // an open component: it closes
        assert.equal(await heading('UI/Button').getAttribute('aria-expanded'), 'false');
        await page.keyboard.press('ArrowRight'); // a closed one: it opens
        assert.equal(await heading('UI/Button').getAttribute('aria-expanded'), 'true');
        await page.keyboard.press('ArrowRight'); // an open one: to its first line
        assert.equal(await focused(), 's:button--primary');
        await page.keyboard.press('Home');
        assert.equal(await focused(), 'g:UI');
        await page.keyboard.press('End');
        assert.equal(await focused(), await page.locator('[role="tree"] [role="treeitem"]').last().getAttribute('data-line'));
        // K, from the tree (End opened the last story): the focus goes on with the open story.
        await page.keyboard.press('Home');
        await page.keyboard.press('k');
        const current = await page.locator('.row[aria-current="true"]').getAttribute('data-line');
        assert.equal(await focused(), current);
        assert.deepEqual(await tabStops(), [current]);
        // A command that filters out the line with the focus: the focus stays in the tree, on the open story.
        await page.keyboard.press('ControlOrMeta+k');
        await page.keyboard.type('added stories');
        await page.keyboard.press('Enter');
        assert.equal(await text('#story-title'), 'UI / Tooltip › New <b>&');
        assert.equal(await focused(), 's:tooltip--new');
        await page.click('#tally button[data-status="added"]');
      });

      it('opens a collapsed section when stepping into it', async () => {
        await open('#button--primary__dark');
        await heading('UI/Card').click();
        assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'false');
        for (let n = 0; n < 7 && (await text('#story-title')) !== 'UI / Card › Default'; n++) await page.keyboard.press('j');
        assert.equal(await text('#story-title'), 'UI / Card › Default');
        assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'true');
        assert.equal(await page.locator('.row[data-story="card--default"]').getAttribute('aria-current'), 'true');
      });

      it('opens a report with no link in the theme last looked at', async () => {
        await open('');
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'dark'); // the first theme
        await page.keyboard.press('t');
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'light');
        await page.goto('about:blank');
        await page.goto(`file://${file}`);
        assert.equal(await text('#story-title'), 'UI / Button › Primary');
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'light');
        assert.equal(await page.evaluate(() => localStorage.getItem('storydiff-theme')), 'light');
      });

      it('switches the theme from the select and with T, keeping the story and its row', async () => {
        await open('#switch--on__dark');
        assert.equal(await page.locator('#theme-field').isVisible(), true);
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'dark');
        assert.match(await text('#story-facts'), /^Changed\s+\d[\d,]* px differ/);
        await page.click('#themes');
        assert.equal(await page.locator('#theme-menu').isVisible(), true);
        // NOTE: the menu's options exist while it is open.
        assert.deepEqual(await page.locator('#theme-menu [role="option"]').allTextContents(), ['Dark', 'Light']);
        assert.equal(await page.locator('#theme-menu [aria-selected="true"]').textContent(), 'Dark');
        await page.keyboard.press('ArrowDown'); // the page's own keys wait while the menu is open
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('#theme-menu').isVisible(), false);
        await page.waitForURL(/#switch--on__light/);
        assert.equal(await text('#story-title'), 'UI / Switch › On');
        assert.match(await text('#story-facts'), /^Unchanged$/);
        assert.equal(await page.locator('.row[aria-current="true"]').getAttribute('data-story'), 'switch--on');
        assert.equal(await page.locator('.row[aria-current="true"]').count(), 1);
        assert.equal(await page.locator('.row').count(), 7);
        assert.equal(
          await text('#position'),
          `${(await page.locator('.row[aria-current="true"]').evaluate((el) => [...document.querySelectorAll('.row')].indexOf(el))) + 1} of 7`,
        );
        await page.keyboard.press('t');
        await page.waitForURL(/#switch--on__dark/);
        assert.match(await text('#story-facts'), /^Changed/);
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'dark');
        assert.equal(await page.locator('.row[aria-current="true"]').getAttribute('data-story'), 'switch--on');
        // J and K keep the theme.
        await page.keyboard.press('j');
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'dark');
        await page.keyboard.press('k');
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'dark');
        // And the command menu offers the other one.
        await page.keyboard.press('ControlOrMeta+k');
        await page.keyboard.type('light theme');
        assert.equal(await page.locator('[data-slot="command-item-label"]').first().innerText(), 'Light theme');
        await page.keyboard.press('Enter');
        await page.waitForURL(/#switch--on__light/);
      });

      it('switches the device apart from the theme, and names it where captures are listed', async () => {
        const devices = ['iPhone 17', 'Pixel 9'];
        const copy = variant('devices', (data) => {
          const items = devices.flatMap((device) =>
            data.items.map((item) => ({ ...item, device, key: `${item.id}__${device}__${item.theme}` })),
          );
          Object.assign(data, { items, meta: { ...data.meta, devices: devices.map((name) => ({ name, scale: 2 })) } });
        });
        await page.goto(`file://${copy}#switch--on__iPhone 17__dark`);
        const device = page.locator('#devices');
        assert.equal(await device.innerText(), 'iPhone 17');
        assert.equal(await page.locator('.row').count(), 7, 'a story has one row for all its devices');
        await page.keyboard.press('p');
        assert.equal(await device.innerText(), 'Pixel 9');
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'dark');
        await page.keyboard.press('t');
        assert.equal(await device.innerText(), 'Pixel 9');
        assert.equal(await text('#story-title'), 'UI / Switch › On');
        await device.click();
        assert.deepEqual(await page.locator('#device-menu [role="option"]').allTextContents(), devices);
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('Enter');
        await page.waitForURL(/#switch--on__iPhone%2017__light/);
        await page.keyboard.press('ControlOrMeta+k');
        await page.keyboard.type('pixel');
        assert.equal(await page.locator('[data-slot="command-item-label"]').first().innerText(), 'Pixel 9');
        await page.keyboard.press('Escape');
        await page.setViewportSize({ width: 880, height: 800 });
        const last = await page.locator('#toolbar button').last().boundingBox();
        assert.ok(last && last.x + last.width <= 880, `the toolbar fits: ${JSON.stringify(last)}`);
        assert.equal((await device.boundingBox())?.height, 44);
        await page.setViewportSize({ width: 1440, height: 900 });
        await open('');
        assert.equal(await page.locator('#device-field').isVisible(), false, 'a web report has none');
      });

      it('goes to the next story that is not viewed with N, switching theme where needed', async () => {
        await open('#button--primary__light');
        await page.click('#tally button[data-status="changed"]'); // Switch then shows its dark capture: the light one did not change
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'light');
        let isReached = false;
        for (let n = 0; n < 6 && !isReached; n++) {
          await page.keyboard.press('n');
          isReached = (await text('#story-title')) === 'UI / Switch › On';
        }
        assert.equal(isReached, true);
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'dark');
        assert.match(await text('#story-facts'), /^Changed/);
        assert.equal(await page.locator('.row[aria-current="true"]').getAttribute('data-story'), 'switch--on');
      });

      it('shows the facts: the result, what differs and the issues, but no theme or size', async () => {
        await open('#card--default__light');
        assert.match(await text('#story-facts'), /^Changed\s+\d[\d,]* px differ \(\d+\.\d\d%\)\s+1 accessibility issue \(1 new\)$/);
        await open('#tooltip--new__light');
        assert.match(await text('#story-facts'), /^Added\s+1 accessibility issue \(1 new\)$/);
        await open('#badge--tiny__light');
        assert.equal((await text('#story-facts')).trim(), 'Unchanged');
        await open('#legacy--old__dark');
        assert.match(await text('#story-facts'), /^Removed\s+1 accessibility issue$/);
        for (const hash of ['#button--primary__dark', '#card--default__light']) {
          await open(hash);
          assert.doesNotMatch(await text('#story-facts'), /theme|\d+ × \d+/);
        }
      });

      it('has no pane labels, size note, story outline or background switcher', async () => {
        await open('#card--default__light');
        assert.equal(await page.locator('.pane-label, .pane-tag, .size-note, .pill, #background, .backgrounds').count(), 0);
        assert.equal(
          await page
            .locator('#stage')
            .getByText(/^(Before|After|New story|Unchanged)$/)
            .count(),
          0,
        );
        assert.doesNotMatch(await text('#stage'), /×/);
      });

      it('takes the pane background from the story page', async () => {
        await open('#switch--on__dark');
        const bg = (n: number): Promise<string> =>
          page
            .locator('#stage .pane')
            .nth(n)
            .evaluate((el) => getComputedStyle(el).backgroundColor);
        await page.waitForFunction(() => document.querySelectorAll('#stage .pane[style*="--story-bg"]').length === 2);
        assert.deepEqual([await bg(0), await bg(1)], ['rgb(32, 32, 32)', 'rgb(32, 32, 32)']); // the dark theme's page
        await page.keyboard.press('t');
        await page.waitForFunction(() => document.querySelectorAll('#stage .pane[style*="--story-bg"]').length === 1);
        assert.equal(await bg(0), 'rgb(240, 240, 240)'); // and the light theme's
        // A story without a page color of its own gets white.
        await open('#card--default__light');
        await page.waitForFunction(() => document.querySelectorAll('#stage .pane[style*="--story-bg"]').length === 2);
        assert.equal(
          await page
            .locator('#stage .pane')
            .first()
            .evaluate((el) => (el as HTMLElement).style.getPropertyValue('--story-bg')),
          '#fff',
        );
      });

      it("takes the new version's page background where both versions share a pane", async () => {
        // The old Card on a page of its own color, and slower to load than the new one.
        const colored = variant('colored-before', (data) =>
          data.items
            .filter((item) => item.key.startsWith('card--default'))
            .forEach((item) => {
              const before = item.snapshots!.before!;
              Object.assign(before.bodyAttrs, { style: 'background:#123456' });
              Object.assign(before, { html: `${before.html}<div hidden>${'<b>slow</b>'.repeat(100_000)}</div>` });
            }),
        );
        const backgrounds = async (count: number): Promise<string[]> => {
          await page.waitForFunction(
            (n) =>
              document.querySelectorAll('#stage iframe').length === 2 &&
              document.querySelectorAll('#stage .pane[style*="--story-bg"]').length === n,
            count,
          );
          await page.waitForTimeout(200); // both frames loaded
          return page
            .locator('#stage .pane')
            .evaluateAll((els) => els.map((el) => (el as HTMLElement).style.getPropertyValue('--story-bg')));
        };
        await page.goto(`file://${colored}#card--default__light`);
        assert.deepEqual(await backgrounds(2), ['rgb(18, 52, 86)', '#fff']); // 2 up: each its own
        for (const mode of ['2', '3', '4']) {
          await page.keyboard.press(mode);
          assert.deepEqual(await backgrounds(1), ['#fff'], mode);
        }
        await page.keyboard.press('1');
      });

      it('makes each folder of the title a button that scrolls the list to its heading', async () => {
        const small = await browser.newPage({ viewport: { width: 1440, height: 640 } });
        await small.goto(`file://${file}#badge--tiny__light`);
        await small.evaluate(() => localStorage.clear());
        await small.reload();
        assert.deepEqual(await small.locator('#story-title .crumb').allInnerTexts(), ['UI', 'Badge']);
        assert.equal(await small.locator('#story-title').innerText(), 'UI / Badge › Tiny');
        const list = small.locator('#list');
        assert.ok((await list.evaluate((el) => el.scrollTop)) > 0, 'the list is scrolled down to the current row');
        await small.locator('#story-title .crumb', { hasText: 'UI' }).click();
        await small.waitForFunction(() => document.getElementById('list')!.scrollTop < 2);
        // A collapsed section opens first.
        await small.locator('.group-toggle[data-title="UI/Badge"]').click();
        assert.equal(await small.locator('.group-toggle[data-title="UI/Badge"]').getAttribute('aria-expanded'), 'false');
        await small.locator('#story-title .crumb', { hasText: 'Badge' }).click();
        assert.equal(await small.locator('.group-toggle[data-title="UI/Badge"]').getAttribute('aria-expanded'), 'true');
        await small.waitForFunction(() => {
          const el = document.querySelector('.group-toggle[data-title="UI/Badge"]')!.getBoundingClientRect();
          const list = document.getElementById('list')!.getBoundingClientRect();
          return el.top >= list.top - 1 && el.bottom <= list.bottom + 1; // in view (the last one cannot reach the top)
        });
        await small.close();
      });

      it('updates the tally in place, and a selected button keeps its width', async () => {
        await open('');
        await page.evaluate(() => {
          (window as unknown as { __tally: Element[] }).__tally = [...document.querySelectorAll('#tally button')];
        });
        const widths = async (): Promise<number[]> =>
          page.locator('#tally button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
        const before = await widths();
        await page.click('#tally button[data-status="changed"]');
        assert.equal(await page.locator('.row').count(), 3); // Primary, Card and Switch
        await page.click('#tally button[data-status="removed"]');
        await page.click('#tally button[data-status="removed"]');
        const areSame = await page.evaluate(() => {
          const old = (window as unknown as { __tally: Element[] }).__tally;
          return [...document.querySelectorAll('#tally button')].every((el, n) => el === old[n]) && old.every((el) => el.isConnected);
        });
        assert.equal(areSame, true);
        await page.click('#tally button[data-status="changed"]');
        assert.equal(await checked('#tally button[data-status="changed"]'), 'true');
        const during = await widths();
        assert.equal(during[0], before[0], 'the selected one does not change width');
        await page.click('#tally button[data-status="changed"]');
      });

      it('shows the drag cursor only while dragging a story that can move', async () => {
        await open('#button--primary__dark');
        await page.waitForTimeout(500);
        const cursor = (): Promise<string> => page.locator('#stage').evaluate((el) => getComputedStyle(el).cursor);
        assert.equal(await cursor(), 'auto'); // it opens at Fit: nothing to move
        await page.keyboard.press('0');
        assert.equal(await page.locator('#stage.pannable').count(), 1); // 1280px in a narrow pane at 100%
        assert.equal(await cursor(), 'grab');
        const box = (await page.locator('#stage .pane').first().boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + 10);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 - 30, box.y + 10, { steps: 3 });
        assert.equal(await page.locator('#stage.pannable.dragging').count(), 1);
        assert.equal(await cursor(), 'grabbing');
        await page.mouse.up();
        assert.equal(await page.locator('#stage.dragging').count(), 0);
        await page.keyboard.press('-'); // Fit: it cannot move
        await page.mouse.move(box.x + box.width / 2, box.y + 10);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 - 30, box.y + 10, { steps: 3 });
        assert.equal(await cursor(), 'auto');
        await page.mouse.up();
      });
    });

    it('logs no errors', () => {
      assert.deepEqual(errors, []);
    });
  });
});
