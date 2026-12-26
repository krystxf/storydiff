/* oxlint-disable typescript/no-unsafe-type-assertion */
// React Native accessibility results through the report: capture folders as the React Native capture
// script leaves them (manifest entries with `a11y` from src/native-a11y), diffed and written into an
// HTML report, then opened in a browser to check the panel and the boxes over the screenshot. No
// simulator needed.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { chromium, type Browser, type Page } from 'playwright';
import { PNG } from 'pngjs';

import { a11yIssues } from '../src/lib.ts';
import { RULES } from '../src/native-a11y/rules.ts';
import type { NativeA11yNode, NativeA11yResults } from '../src/native-a11y/types.ts';
import type { ManifestEntry, Report } from '../src/report.ts';
import { ok, script, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-native-a11y-');
const SCALE = 3;
/** The screenshots: 100×80 pt at 3x. */
const W = 300;
const H = 240;
const device = { name: 'iPhone 17e', os: 'iOS 26.5', udid: '00000000-0000-4000-8000-000000000017', scale: SCALE };

const node = (target: string, rect: NativeA11yNode['rect']): NativeA11yNode => ({
  target: [target],
  html: `<RCTView />`,
  failureSummary: `${target} fails`,
  rect,
});
/** As check.ts reports a rule: the first 20 elements, and every target when there are more. */
const rule = (id: keyof typeof RULES, nodes: NativeA11yNode[]) => ({
  id,
  impact: RULES[id].impact,
  help: RULES[id].help,
  helpUrl: RULES[id].helpUrl,
  nodes: nodes.slice(0, 20),
  ...(nodes.length > 20 && { allTargets: nodes.map((n) => n.target[0]) }),
});
const results = (...violations: ReturnType<typeof rule>[]): NativeA11yResults => ({ violations, incomplete: [] });

const CLOSE = node('Story > RCTView > RCTView#close', { x: 30, y: 60, width: 60, height: 60 });
const CAPTION = node('Story > RCTView > RCTText "Saved"', { x: 120, y: 150, width: 150, height: 45 });

type Shot = {
  id: string;
  /** The color of the band that tells the versions apart. */
  color: number;
  a11y?: NativeA11yResults;
};

/** A capture folder: one screenshot per story in light, and the manifest with the results. */
function captures(dir: string, shots: Shot[]): string {
  fs.mkdirSync(dir, { recursive: true });
  const manifest: ManifestEntry[] = shots.map((s) => {
    const png = new PNG({ width: W, height: H });
    png.data.fill(255);
    for (let i = 0; i < W * 30 * 4; i += 4) png.data[i] = s.color;
    const file = `${s.id}__light.png`;
    fs.writeFileSync(path.join(dir, file), PNG.sync.write(png));
    const [title = '', name = ''] = s.id.split('--');
    return { id: s.id, title, name, theme: 'light', device: device.name, file, ...(s.a11y && { a11y: s.a11y }) };
  });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
}

/** Diff two capture folders as the CLI does for a React Native run, and write the HTML report. */
function report(name: string, base: Shot[], head: Shot[], a11yNote?: string): { report: Report; html: string } {
  const dir = path.join(tmp, name);
  const out = path.join(dir, 'out');
  const capture = JSON.stringify({ platform: 'react-native', devices: [device], ...(a11yNote && { a11yNote }) });
  ok(
    script(
      'diff.ts',
      ['--base', captures(path.join(dir, 'base'), base), '--head', captures(path.join(dir, 'head'), head), '--out', out],
      dir,
      { STORYDIFF_CAPTURE: capture },
    ),
  );
  const html = path.join(out, 'storydiff-report.html');
  ok(
    script('html-report.ts', ['--report', path.join(out, 'report.json'), '--out', html], dir, {
      STORYDIFF_LABEL: 'native',
      GITHUB_REPOSITORY: '',
      PR_NUMBER: '',
    }),
  );
  return { report: JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')) as Report, html };
}

describe('React Native accessibility results in the report', () => {
  // Button: its unnamed close button was in the base; the low-contrast caption is new.
  // Card: checked, nothing found. Icon: a new story, so its issue is new.
  const checked = report(
    'checked',
    [
      { id: 'button--primary', color: 0, a11y: results(rule('native-touchable-name', [CLOSE])) },
      { id: 'card--default', color: 0, a11y: results() },
      { id: 'link--primary', color: 0, a11y: results(rule('native-text-contrast', [CAPTION])) },
    ],
    [
      { id: 'button--primary', color: 200, a11y: results(rule('native-touchable-name', [CLOSE]), rule('native-text-contrast', [CAPTION])) },
      { id: 'card--default', color: 0, a11y: results() },
      { id: 'icon--close', color: 0, a11y: results(rule('native-target-size', [CLOSE])) },
      { id: 'link--primary', color: 0, a11y: results(rule('native-text-contrast', [CAPTION])) },
    ],
  );
  const item = (key: string) => checked.report.items.find((i) => i.key === key)!;

  it('tells the new issues from the ones the base had, by rule and element', () => {
    assert.deepEqual(item('button--primary__iPhone-17e__light').a11y!.newViolations, ['native-text-contrast']);
    assert.equal(item('button--primary__iPhone-17e__light').a11y!.newNodes, 1);
    assert.deepEqual(item('icon--close__iPhone-17e__light').a11y!.newViolations, ['native-target-size']);
    assert.deepEqual(item('card--default__iPhone-17e__light').a11y, { violations: [], incomplete: [], newViolations: [], newNodes: 0 });
    assert.deepEqual(item('link--primary__iPhone-17e__light').a11y!.newViolations, [], 'the same issue as in the base');
    assert.deepEqual(checked.report.a11yTotals, { stories: 3, violations: 4, new: 2 });
    assert.equal(checked.report.a11yNote, undefined, 'checked: no note');
  });

  it('compares every element of a rule that found more than the 20 it lists', () => {
    const buttons = Array.from({ length: 25 }, (_, i) => node(`Story > RCTView#button${i + 1}`, { x: i, y: 0, width: 9, height: 9 }));
    const crowded = (name: string, before: NativeA11yNode[], after: NativeA11yNode[]) => {
      const shot = (nodes: NativeA11yNode[]) => [{ id: 'list--long', color: 0, a11y: results(rule('native-touchable-name', nodes)) }];
      const { items, a11yTotals } = report(name, shot(before), shot(after)).report;
      return { newViolations: items[0]?.a11y?.newViolations, a11yTotals };
    };
    // The third one fixed: the 21st, listed now, was there before.
    assert.deepEqual(crowded('fixed-one', buttons, buttons.toSpliced(2, 1)), {
      newViolations: [],
      a11yTotals: { stories: 1, violations: 24, new: 0 },
    });
    // Down to a list that holds them all, and one more than before beyond the list.
    assert.deepEqual(crowded('fixed-many', buttons, buttons.slice(10)).a11yTotals, { stories: 1, violations: 15, new: 0 });
    assert.deepEqual(crowded('one-more', buttons.slice(0, 24), buttons), {
      newViolations: ['native-touchable-name'],
      a11yTotals: { stories: 1, violations: 25, new: 1 },
    });
  });

  it('gives --json every element of a rule', () => {
    const buttons = Array.from({ length: 25 }, (_, i) => node(`Story > RCTView#button${i + 1}`, { x: i, y: 0, width: 9, height: 9 }));
    const long = [{ id: 'list--long', color: 0, a11y: results(rule('native-touchable-name', buttons)) }];
    const [issue, ...others] = a11yIssues(report('json', long, long).report.items);
    assert.deepEqual(others, []);
    assert.equal(issue?.isNew, false);
    assert.deepEqual(
      issue?.targets,
      buttons.map((b) => b.target[0]),
    );
  });

  it('keeps the screenshot of an unchanged story with issues, to outline them on, and of no other', () => {
    assert.equal(item('link--primary__iPhone-17e__light').status, 'unchanged');
    assert.deepEqual(item('link--primary__iPhone-17e__light').images, { after: 'link--primary__iPhone-17e__light.after.webp' });
    assert.equal(item('card--default__iPhone-17e__light').images, undefined);
  });

  it("keeps each element's rectangle for the page, and no note", () => {
    const html = fs.readFileSync(checked.html, 'utf8');
    assert.match(html, /"rect":\{"x":120,"y":150,"width":150,"height":45\}/);
    assert.doesNotMatch(html, /"a11yNote"/);
  });

  it('tells the review the device of each capture', () => {
    const dir = path.dirname(checked.html);
    const args = ['--report', path.join(dir, 'report.json'), '--out', path.join(dir, 'review.html')];
    ok(script('html-report.ts', args, dir, { STORYDIFF_REVIEW_TOKEN: 'token' }));
    const { items } = JSON.parse(fs.readFileSync(path.join(dir, 'review.json'), 'utf8')) as { items: { id: string; device?: string }[] };
    assert.deepEqual(items.map((i) => [i.id, i.device]).toSorted(), [
      ['button--primary', device.name],
      ['icon--close', device.name],
    ]);
  });

  it('says why a run that checked nothing has no results', () => {
    const note = "The app did not answer storydiff's accessibility probe.";
    const unchecked = report('unchecked', [{ id: 'button--primary', color: 0 }], [{ id: 'button--primary', color: 200 }], note);
    assert.equal(unchecked.report.a11yTotals, undefined);
    assert.equal(unchecked.report.a11yNote, note);
    assert.match(fs.readFileSync(unchecked.html, 'utf8'), /"a11yNote":"The app did not answer storydiff's accessibility probe\."/);
  });

  describe('in the browser', () => {
    let browser: Browser;
    let page: Page;
    const errors: string[] = [];
    const open = async (file: string, hash: string): Promise<void> => {
      await page.goto('about:blank'); // the page writes its link late: it could write the last story over this one
      await page.goto(`file://${file}${hash}`);
    };
    /** Where each box is on screen, relative to the screenshot it outlines, in screenshot pixels. */
    const boxesOnShot = (shot: string) =>
      page.evaluate((shot) => {
        const img = document.querySelector(shot)!.getBoundingClientRect();
        const perPixel = img.width / 300;
        return [...document.querySelectorAll('#stage .a11y-box')].map((el) => {
          const r = el.getBoundingClientRect();
          const round = (n: number) => Math.round(n);
          return {
            x: round((r.left - img.left) / perPixel),
            y: round((r.top - img.top) / perPixel),
            width: round(r.width / perPixel),
            height: round(r.height / perPixel),
            active: el.hasAttribute('data-active'),
          };
        });
      }, shot);

    before(async () => {
      browser = await chromium.launch();
      page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await page.goto(`file://${checked.html}`);
      await page.evaluate(() => localStorage.clear());
    });
    after(() => browser.close());

    it('outlines the violating elements over the new screenshot when the panel is open', async () => {
      await open(checked.html, '#button--primary__iPhone-17e__light');
      assert.equal(await page.locator('#stage .a11y-box').count(), 0, 'no boxes while the panel is closed');
      await page.keyboard.press('a');
      await page.locator('#a11y-panel').waitFor();
      assert.equal(await page.locator('#stage .pane').count(), 2, '2 up');
      // Only in the new version's pane, at the elements' rectangles.
      assert.equal(await page.locator('#stage .pane:first-child .a11y-box').count(), 0);
      assert.deepEqual(await boxesOnShot('#stage .layer-after'), [
        { x: 30, y: 60, width: 60, height: 60, active: false },
        { x: 120, y: 150, width: 150, height: 45, active: false },
      ]);
      assert.equal(await page.locator('#stage .a11y-boxes').getAttribute('aria-hidden'), 'true');
    });

    it("lists the issues as for the web, the new one marked, with storydiff's rule ids", async () => {
      const rules = page.locator('#a11y-panel .a11y-rule');
      assert.deepEqual(await rules.evaluateAll((els) => els.map((el) => el.getAttribute('data-rule'))), [
        'native-touchable-name',
        'native-text-contrast',
      ]);
      assert.equal(await page.locator('#a11y-panel .a11y-rule[data-rule="native-text-contrast"] .a11y-new').count(), 1);
      assert.equal(await page.locator('#a11y-panel .a11y-rule[data-rule="native-touchable-name"] .a11y-new').count(), 0);
      assert.match(
        (await page.locator('#a11y-panel .a11y-rule[data-rule="native-text-contrast"] a').getAttribute('href'))!,
        /w3\.org\/WAI\/WCAG22\/Understanding\/contrast-minimum/,
      );
      assert.equal(
        await page.locator('#a11y-panel .a11y-rule[data-rule="native-text-contrast"] .a11y-target').innerText(),
        'Story > RCTView > RCTText "Saved"',
      );
    });

    it('makes the box of the issue pointed at strong, and keeps a clicked one', async () => {
      const caption = page.locator('#a11y-panel .a11y-rule[data-rule="native-text-contrast"] .a11y-node');
      await caption.hover();
      assert.deepEqual(
        (await boxesOnShot('#stage .layer-after')).filter((b) => b.active),
        [{ x: 120, y: 150, width: 150, height: 45, active: true }],
      );
      await page.mouse.move(5, 5);
      assert.equal(await page.locator('#stage .a11y-box[data-active]').count(), 0);
      // The keyboard: focusing an issue does what pointing at it does.
      await page.locator('#a11y-panel .a11y-rule[data-rule="native-touchable-name"] .a11y-node summary').focus();
      assert.deepEqual(
        (await boxesOnShot('#stage .layer-after')).filter((b) => b.active).map((b) => b.x),
        [30],
      );
      await page.locator('#a11y-close').focus();
      await caption.locator('summary').click();
      await page.mouse.move(5, 5);
      assert.deepEqual(
        (await boxesOnShot('#stage .layer-after')).filter((b) => b.active).map((b) => b.x),
        [120],
        'pinned',
      );
      await caption.locator('summary').click();
    });

    it('opens the details of the pinned element, and only of it', async () => {
      const summary = (rule: string) => page.locator(`#a11y-panel .a11y-rule[data-rule="${rule}"] .a11y-node summary`);
      const open = (): Promise<boolean[]> =>
        page.locator('#a11y-panel .a11y-node').evaluateAll((els) => els.map((el) => (el as HTMLDetailsElement).open));
      assert.deepEqual(await open(), [false, false]);
      await summary('native-touchable-name').click();
      assert.deepEqual(await open(), [true, false]);
      await summary('native-text-contrast').click(); // pins the other one
      assert.deepEqual(await open(), [false, true]);
      await summary('native-text-contrast').click(); // and lets it go
      assert.deepEqual(await open(), [false, false]);
      await page.mouse.move(5, 5);
      assert.equal(await page.locator('#stage .a11y-box[data-active]').count(), 0);
    });

    it('keeps the boxes on their elements when zoomed and in every compare mode', async () => {
      await page.keyboard.press('+');
      await page.keyboard.press('+');
      assert.deepEqual(
        (await boxesOnShot('#stage .layer-after')).map((b) => [b.x, b.y, b.width, b.height]),
        [
          [30, 60, 60, 60],
          [120, 150, 150, 45],
        ],
      );
      for (const key of ['2', '3', '4']) {
        await page.keyboard.press(key);
        assert.deepEqual(
          (await boxesOnShot('#stage .layer-after')).map((b) => [b.x, b.y, b.width, b.height]),
          [
            [30, 60, 60, 60],
            [120, 150, 150, 45],
          ],
          `mode ${key}`,
        );
      }
      // Swipe: the boxes go with the new version, cut at the divider like it.
      await page.keyboard.press('3');
      const clips = await page.evaluate(() =>
        ['.layer-after', '.a11y-boxes'].map((s) => (document.querySelector(`#stage ${s}`) as HTMLElement).style.clipPath),
      );
      assert.match(clips[0] ?? '', /^inset\(/);
      assert.equal(clips[1], clips[0]);
      // Holding B shows the old version, without the new one's boxes.
      await page.keyboard.down('b');
      assert.equal(await page.locator('#stage .a11y-boxes').evaluate((el) => getComputedStyle(el).visibility), 'hidden');
      await page.keyboard.up('b');
      await page.keyboard.press('1');
      await page.keyboard.press('0');
    });

    it('outlines a new story, and none for a story without issues', async () => {
      await open(checked.html, '#icon--close__iPhone-17e__light');
      assert.deepEqual(
        (await boxesOnShot('#stage .layer-only')).map((b) => [b.x, b.y, b.width, b.height]),
        [[30, 60, 60, 60]],
      );
      // Unchanged, with the issue the base had too: on its screenshot.
      await open(checked.html, '#link--primary__iPhone-17e__light');
      assert.deepEqual(
        (await boxesOnShot('#stage .layer-only')).map((b) => [b.x, b.y, b.width, b.height]),
        [[120, 150, 150, 45]],
      );
      assert.equal(await page.locator('#a11y-panel .a11y-new').count(), 0);
      // Unchanged and nothing found: listed as text, nothing to open.
      assert.equal(await page.locator('.unchanged-list').getByText('default').count(), 1);
    });

    it('says how many elements of a rule it does not list', async () => {
      // 25 found, 20 listed: the report of the --json test.
      await open(path.join(tmp, 'json', 'out', 'storydiff-report.html'), '#list--long__iPhone-17e__light');
      const crowded = page.locator('#a11y-panel .a11y-rule');
      assert.equal(await crowded.locator('.a11y-count').innerText(), '25 elements');
      assert.equal(await crowded.locator('.a11y-node').count(), 20);
      assert.equal(await crowded.locator('.a11y-more').innerText(), 'and 5 more');
      // A rule that lists all of its elements says nothing.
      await open(checked.html, '#link--primary__iPhone-17e__light');
      assert.equal(await crowded.locator('.a11y-node').count(), 1);
      assert.equal(await crowded.locator('.a11y-more').count(), 0);
    });

    it('fits a phone, with the boxes over the screenshot', async () => {
      const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await phone.goto(`file://${checked.html}#button--primary__light`);
      await phone.keyboard.press('a');
      await phone.waitForSelector('#a11y-panel:not([hidden])');
      assert.equal(await phone.locator('#stage .a11y-box').count(), 2);
      await phone.close();
    });

    it('cuts the boxes at the divider as soon as they show, on a narrow screen too', async () => {
      // NOTE: there the panel is a sheet over the stage, so opening it does not resize the stage.
      const context = await browser.newContext({ viewport: { width: 800, height: 900 } });
      const narrow = await context.newPage();
      await narrow.goto(`file://${checked.html}#button--primary__iPhone-17e__light:swipe`);
      await narrow.locator('#stage .divider').waitFor();
      await narrow.keyboard.press('a');
      await narrow.locator('#stage .a11y-boxes').waitFor();
      const clips = await narrow.evaluate(() =>
        ['.layer-after', '.a11y-boxes'].map((s) => (document.querySelector(`#stage ${s}`) as HTMLElement).style.clipPath),
      );
      assert.match(clips[0] ?? '', /^inset\(/);
      assert.equal(clips[1], clips[0]);
      await context.close();
    });

    it('shows why a story was not checked', async () => {
      const unchecked = path.join(tmp, 'unchecked', 'out', 'storydiff-report.html');
      await open(unchecked, '#button--primary__iPhone-17e__light');
      const panel = await page.locator('#a11y-panel').innerText();
      assert.match(panel, /Accessibility was not checked for this story/);
      assert.match(panel, /The app did not answer storydiff's accessibility probe\./);
      assert.match(await page.locator('#a11y-sub').innerText(), /Not checked/);
    });

    it('asks each story who checked it, in a report with web stories too', async () => {
      const dir = path.dirname(checked.html);
      const { a11y: _checked, ...app } = item('button--primary__iPhone-17e__light');
      const { device: _device, ...web } = { ...app, id: 'web', key: 'web', a11y: { ...results(), newViolations: [], newNodes: 0 } };
      const mixed = { ...checked.report, items: [app, web], a11yNote: 'Only web stories are checked.' };
      fs.writeFileSync(path.join(dir, 'mixed.json'), JSON.stringify(mixed));
      const file = path.join(dir, 'mixed.html');
      ok(script('html-report.ts', ['--report', path.join(dir, 'mixed.json'), '--out', file], dir));
      await open(file, `#${app.key}`);
      assert.equal(await page.locator('#a11y-sub').textContent(), 'Not checked');
      assert.match((await page.locator('#a11y-body').textContent()) ?? '', /Only web stories are checked\./);
      await open(file, '#web');
      assert.equal(await page.locator('#a11y-sub').textContent(), 'axe found no issues');
    });

    it('logs no errors', () => {
      assert.deepEqual(errors, []);
    });
  });
});
