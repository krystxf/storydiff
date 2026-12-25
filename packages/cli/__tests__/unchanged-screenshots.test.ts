/* oxlint-disable typescript/no-unsafe-type-assertion */
// Which unchanged stories keep a screenshot in diff.ts, and what the HTML report makes of it.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import { chromium } from 'playwright';
import { PNG } from 'pngjs';

import type { ReportData } from '../src/report-data.ts';
import type { ManifestEntry, Report, ReportItem } from '../src/report.ts';
import { item, reportOf } from './evaluate.ts';
import { ok, readJson, script, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-unchanged-');

const VIOLATION = {
  id: 'native-name',
  impact: 'serious' as const,
  help: 'Elements must have a name',
  helpUrl: '',
  nodes: [{ target: ['button'], html: '', failureSummary: '' }],
};

/** The captures of one side: a plain story, one with a snapshot (web) and one with accessibility issues. */
function captures(side: string, extra: { name: string; shade: number }[] = []): string {
  const dir = path.join(tmp, side);
  fs.mkdirSync(dir, { recursive: true });
  const png = new PNG({ width: 8, height: 8 });
  const entry = (name: string, extra: Partial<ManifestEntry> = {}, shade = 255): ManifestEntry => {
    png.data.fill(shade);
    // One pixel apart, under the limit: the story is unchanged, but the two sides' files differ.
    if (name === 'plain' && side.endsWith('head')) png.data[0] = 0;
    fs.writeFileSync(path.join(dir, `${name}.png`), PNG.sync.write(png));
    return { id: `ui--${name}`, title: 'UI', name, theme: 'light', file: `${name}.png`, ...extra };
  };
  fs.writeFileSync(
    path.join(dir, 'web.snapshot.json'),
    JSON.stringify({ html: '<p>web</p>', css: [], htmlAttrs: {}, bodyAttrs: {}, w: 8, h: 8, page: { x: 0, y: 0, w: 1280, h: 720 } }),
  );
  const manifest = [
    entry('plain'),
    entry('web', { snapshot: 'web.snapshot.json' }),
    entry('issues', { a11y: { violations: [VIOLATION], incomplete: [] } }),
    ...extra.map((s) => entry(s.name, {}, s.shade)),
  ];
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
}

function diff(name: string, ...args: string[]): { out: string; items: Map<string, ReportItem> } {
  const out = path.join(tmp, name);
  ok(script('diff.ts', ['--base', captures('base'), '--head', captures('head'), '--out', out, ...args], tmp));
  const report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')) as Report;
  assert.equal(report.totals.unchanged, 3);
  return { out, items: new Map(report.items.map((i) => [i.name, i])) };
}

const pngs = (dir: string): string[] => fs.readdirSync(dir).filter((f) => f.endsWith('.png'));

describe('screenshots of unchanged stories', () => {
  let kept: ReturnType<typeof diff>;
  before(() => {
    kept = diff('kept', '--unchanged-screenshots');
  });

  it('keeps one image, the head screenshot, of a story without a snapshot', () => {
    assert.deepEqual(kept.items.get('plain')!.images, { after: 'ui--plain__light.after.png' });
    const file = (dir: string, name: string): Buffer => fs.readFileSync(path.join(tmp, dir, name));
    assert.deepEqual(file('kept', 'ui--plain__light.after.png'), file('head', 'plain.png'));
    assert.notDeepEqual(file('head', 'plain.png'), file('base', 'plain.png'));
  });

  it('keeps no image of a story that has its snapshot (web)', () => {
    assert.equal(kept.items.get('web')!.images, undefined);
    assert.ok(kept.items.get('web')!.snapshots?.after);
    assert.deepEqual(pngs(kept.out).toSorted(), ['ui--issues__light.after.png', 'ui--plain__light.after.png']);
  });

  it('keeps none unless asked to, as in the actions, except to outline accessibility issues on', () => {
    const { out, items } = diff('off');
    assert.equal(items.get('plain')!.images, undefined);
    assert.deepEqual(pngs(out), ['ui--issues__light.after.png']);
  });

  it('puts the screenshot into the report without a look, so there is nothing to approve', () => {
    const html = path.join(kept.out, 'report.html');
    ok(
      script('html-report.ts', ['--report', path.join(kept.out, 'report.json'), '--out', html], tmp, {
        STORYDIFF_REVIEW_TOKEN: 'token',
      }),
    );
    const data = JSON.parse(/id="report-data"[^>]*>([^]*?)<\/script>/.exec(fs.readFileSync(html, 'utf8'))?.[1] ?? '') as ReportData;
    const plain = data.items.find((i) => i.name === 'plain')!;
    assert.match(plain.images!.after!.src, /^data:image\/(png|webp);base64,/);
    assert.equal(plain.look, undefined);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(kept.out, 'review.json'), 'utf8')), { items: [] });
  });

  it('leaves a changed story without a look in the list to review, whose schema refuses it', () => {
    const dir = path.join(tmp, 'no-look');
    fs.mkdirSync(dir);
    const report = path.join(dir, 'report.json');
    fs.writeFileSync(report, JSON.stringify(reportOf([item({ images: undefined })])));
    ok(script('html-report.ts', ['--report', report], tmp, { STORYDIFF_REVIEW_TOKEN: 'token' }));
    const { key, id, title, name, theme } = item({});
    assert.deepEqual(readJson(path.join(dir, 'review.json')), { items: [{ key, id, title, name, theme }] });
  });

  it('shows it on the stage alone: in the list, reachable with J and K, with nothing to compare', async () => {
    const out = path.join(tmp, 'viewer');
    const base = captures('viewer-base', [{ name: 'changed', shade: 0 }]);
    const head = captures('viewer-head', [{ name: 'changed', shade: 128 }]);
    ok(script('diff.ts', ['--base', base, '--head', head, '--out', out, '--unchanged-screenshots'], tmp));
    const html = path.join(out, 'report.html');
    ok(script('html-report.ts', ['--report', path.join(out, 'report.json'), '--out', html], tmp));

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(`file://${html}#ui--changed__light`);
      const current = page.locator('.row[aria-current="true"] .name');
      assert.equal(await current.innerText(), 'changed');
      assert.equal(await page.locator('#modes').isVisible(), true);
      assert.equal(await page.locator('.unchanged-list').count(), 0); // none is left as a name only

      const reached = new Set<string>();
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press('j');
        reached.add(await current.innerText());
        await page.keyboard.press('2');
        await page.keyboard.press('d');
        // The web story is rendered from its snapshot, the others show their screenshot.
        const layer = (await current.innerText()) === 'web' ? 'iframe' : 'img';
        await page.locator(`#stage ${layer}.layer-only`).waitFor();
        assert.equal(await page.locator('#stage :is(img, iframe)').count(), 1);
        assert.equal(await page.locator('#modes').isHidden(), true);
        assert.equal(await page.locator('#foot').isHidden(), true);
      }
      assert.ok(reached.has('plain'), [...reached].join());
      await page.keyboard.press('k');
      assert.notEqual(await current.innerText(), 'changed');
    } finally {
      await browser.close();
    }
  });
});
