// End-to-end tests: a fixture Storybook with known components goes through the real scripts
// (Chromium screenshots included) and the results are compared with exact expected values.
//
//   npm test        (needs Chromium: npx playwright install chromium)
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pad, parseArgs, readPng, safe, type ManifestEntry, type Snapshot, type Report, type ReportItem } from '../scripts/lib.mts';
import { PNG } from 'pngjs';
import { chromium, type Browser, type Page } from 'playwright';
import sharp from 'sharp';
import { terminalApp } from '../scripts/review.mts';

const root = path.resolve(import.meta.dirname, '..');
const fixtureBuild = path.join(import.meta.dirname, 'fixture', 'build.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

interface FixtureStory {
  id: string;
  title: string;
  name: string;
  width: number;
  height: number;
  color: string;
  darkColor?: string;
  page?: string;
  darkPage?: string;
  dot?: number;
  overflow?: number;
  a11y?: 'img' | 'button';
}

// The components on the base branch…
const BASE: FixtureStory[] = [
  { id: 'button--primary', title: 'UI/Button', name: 'Primary', width: 200, height: 40, color: '#ff0000' },
  { id: 'button--ghost', title: 'UI/Button', name: 'Ghost', width: 200, height: 40, color: '#808080', overflow: 60, a11y: 'button' }, // a violation on both sides
  { id: 'button--all-variants', title: 'UI/Button', name: 'All Variants', width: 400, height: 40, color: '#ff0000' },
  { id: 'card--default', title: 'UI/Card', name: 'Default', width: 300, height: 100, color: '#00aa00' },
  { id: 'badge--tiny', title: 'UI/Badge', name: 'Tiny', width: 100, height: 20, color: '#ffcc00' },
  { id: 'switch--on', title: 'UI/Switch', name: 'On', width: 64, height: 32, color: '#2222ff', darkColor: '#111111', page: '#f0f0f0', darkPage: '#202020' },
  { id: 'legacy--old', title: 'UI/Legacy', name: 'Old', width: 80, height: 80, color: '#aa00aa', a11y: 'img' },
];
// …and what the pull request does to them.
const HEAD: FixtureStory[] = [
  { ...BASE[0], color: '#0000ff' }, // Button/Primary: recolored
  BASE[1], // Button/Ghost: untouched
  { ...BASE[2], color: '#0000ff' }, // "All Variants": recolored, but ignored by name
  { ...BASE[3], height: 140, a11y: 'img' }, // Card: 40px taller, and with a new violation
  { ...BASE[4], dot: 2 }, // Badge: a 2×2px mark, below the reporting threshold
  { ...BASE[5], darkColor: '#eeeeee' }, // Switch: changed in the dark theme only
  // Legacy/Old: deleted
  { id: 'tooltip--new', title: 'UI/Tooltip', name: 'New <b>&', width: 120, height: 30, color: '#00aaaa', a11y: 'button' }, // added
];
// Screenshots are taken at 2x on a 1280px wide page, and a story's root spans the page.
const SCALE = 2;
const PAGE_WIDTH = 1280 * SCALE;

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}
function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Result {
  const r = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '--disable-warning=ExperimentalWarning', ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const script = (name: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Result =>
  run(process.execPath, [path.join(root, 'scripts', name), ...args], cwd, env);
function ok(r: Result): Result {
  assert.equal(r.status, 0, `exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  return r;
}
/** Build the fixture Storybook for `stories` in `dir` (into dir/storybook-static). */
function buildStorybook(dir: string, stories: FixtureStory[]): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'stories.json'), JSON.stringify(stories, null, 2));
  ok(run(process.execPath, [fixtureBuild], dir));
}

describe('lib', () => {
  it('safe() keeps only filename-safe characters', () => {
    assert.equal(safe('ui/button--primary__dark mode'), 'ui-button--primary__dark-mode');
  });
  it('parseArgs() reads values and bare flags', () => {
    assert.deepEqual(parseArgs(['--out', 'dir', '--cleanup', '--themes', 'light,dark']), {
      out: 'dir',
      cleanup: true,
      themes: 'light,dark',
    });
  });
  it('pad() keeps the image top-left and fills the rest', () => {
    const src = new PNG({ width: 1, height: 1 });
    src.data.set([10, 20, 30, 255]);
    const out = pad(src, 2, 2, [1, 2, 3, 4]);
    assert.deepEqual([...out.data.subarray(0, 4)], [10, 20, 30, 255]);
    assert.deepEqual([...out.data.subarray(12, 16)], [1, 2, 3, 4]);
  });
});

describe('capture → diff → reports', () => {
  const work = path.join(tmp, 'pipeline');
  const out = path.join(work, 'out');
  let report: Report;
  const item = (id: string, theme: string): ReportItem => {
    const found = report.items.find((i) => i.id === id && i.theme === theme);
    assert.ok(found, `${id} [${theme}] is missing from the report`);
    return found;
  };

  before(() => {
    for (const [side, stories] of [['base', BASE], ['head', HEAD]] as const) {
      buildStorybook(path.join(work, side), stories);
      ok(script('capture.mts', ['--static', path.join(work, side, 'storybook-static'), '--out', path.join(work, `shots-${side}`), '--themes', 'light,dark'], work));
    }
    ok(script('diff.mts', ['--base', path.join(work, 'shots-base'), '--head', path.join(work, 'shots-head'), '--out', out], work));
    report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')) as Report;
  });

  it('captures every story in every theme, except docs and ignored names', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(work, 'shots-base', 'manifest.json'), 'utf8')) as ManifestEntry[];
    const captured = manifest.map((m) => `${m.id}__${m.theme}`).sort();
    const expected = BASE.filter((s) => s.name !== 'All Variants').flatMap((s) => [`${s.id}__dark`, `${s.id}__light`]).sort();
    assert.deepEqual(captured, expected);
    assert.ok(manifest.every((m) => m.file && !m.error));
  });

  it('screenshots the story root at 2x', () => {
    const png = readPng(path.join(work, 'shots-base', 'button--primary__light.png'));
    assert.deepEqual([png.width, png.height], [PAGE_WIDTH, 40 * SCALE]);
    assert.deepEqual([...png.data.subarray(0, 4)], [255, 0, 0, 255]); // the red button
  });

  it('saves a static snapshot of every captured story', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(work, 'shots-base', 'manifest.json'), 'utf8')) as ManifestEntry[];
    for (const m of manifest.filter((e) => e.file)) {
      assert.equal(m.snapshot, m.file!.replace(/\.png$/, '.snapshot.json'));
      const snap = JSON.parse(fs.readFileSync(path.join(work, 'shots-base', m.snapshot!), 'utf8')) as Snapshot;
      assert.ok(snap.html.length > 0 && snap.css.length > 0, m.id);
      assert.equal(typeof snap.w, 'number');
      assert.equal(typeof snap.h, 'number');
      assert.doesNotMatch(snap.html, /<script/i);
    }
    const primary = JSON.parse(fs.readFileSync(path.join(work, 'shots-base', 'button--primary__light.snapshot.json'), 'utf8')) as Snapshot;
    assert.deepEqual([primary.w, primary.h], [PAGE_WIDTH / SCALE, 40]); // CSS pixels
    assert.ok(primary.html.includes('rgb(255, 0, 0)') || primary.css.join().includes('rgb(255, 0, 0)'));
  });

  it('carries snapshots through the diff, next to the images', () => {
    const i = item('button--primary', 'light');
    assert.deepEqual(i.snapshots, { before: 'button--primary__light.before.snapshot.json', after: 'button--primary__light.after.snapshot.json' });
    for (const file of Object.values(i.snapshots!)) assert.ok(fs.existsSync(path.join(out, file)), file);
    assert.deepEqual(item('tooltip--new', 'light').snapshots?.before, undefined);
    assert.ok(item('tooltip--new', 'light').snapshots?.after);
  });

  it('applies the theme', () => {
    const light = readPng(path.join(work, 'shots-base', 'switch--on__light.png'));
    const dark = readPng(path.join(work, 'shots-base', 'switch--on__dark.png'));
    assert.deepEqual([...light.data.subarray(0, 4)], [0x22, 0x22, 0xff, 255]);
    assert.deepEqual([...dark.data.subarray(0, 4)], [0x11, 0x11, 0x11, 255]);
  });

  it('counts the totals', () => {
    assert.deepEqual(report.totals, { changed: 5, added: 2, removed: 2, unchanged: 5 });
  });

  it('reports a recolored component with the exact number of changed pixels', () => {
    for (const theme of ['light', 'dark']) {
      const i = item('button--primary', theme);
      assert.equal(i.status, 'changed');
      assert.equal(i.diffPixels, 200 * 40 * SCALE * SCALE);
      assert.equal(i.sizeChanged, false);
      for (const file of Object.values(i.images!)) assert.ok(fs.existsSync(path.join(out, file)), file);
    }
  });

  it('leaves an untouched component unchanged', () => {
    const i = item('button--ghost', 'light');
    assert.equal(i.status, 'unchanged');
    assert.equal(i.diffPixels, 0);
    assert.equal(i.images, undefined);
  });

  it('carries the head snapshot, and no images, for every unchanged story', () => {
    const same = report.items.filter((i) => i.status === 'unchanged');
    assert.equal(same.length, 5);
    for (const i of same) {
      assert.equal(i.images, undefined, i.key);
      assert.deepEqual(i.snapshots, { after: `${i.key}.after.snapshot.json` }, i.key);
      assert.ok(fs.existsSync(path.join(out, i.snapshots!.after!)), i.key);
    }
  });

  it('flags a resized component and pads the diff to the larger size', () => {
    const i = item('card--default', 'light');
    assert.equal(i.status, 'changed');
    assert.equal(i.sizeChanged, true);
    const diff = readPng(path.join(out, i.images!.diff!));
    assert.deepEqual([diff.width, diff.height], [PAGE_WIDTH, 140 * SCALE]);
    assert.equal(readPng(path.join(out, i.images!.before!)).height, 100 * SCALE);
  });

  it('ignores a change below min-diff-pixels', () => {
    const i = item('badge--tiny', 'light');
    assert.equal(i.diffPixels, 2 * 2 * SCALE * SCALE); // 16 < 20
    assert.equal(i.status, 'unchanged');
  });

  it('reports that small change once the threshold is lowered', () => {
    const strict = path.join(work, 'out-strict');
    ok(script('diff.mts', ['--base', path.join(work, 'shots-base'), '--head', path.join(work, 'shots-head'), '--out', strict], work, { MIN_DIFF_PIXELS: '10' }));
    const strictReport = JSON.parse(fs.readFileSync(path.join(strict, 'report.json'), 'utf8')) as Report;
    assert.equal(strictReport.items.find((i) => i.id === 'badge--tiny' && i.theme === 'light')!.status, 'changed');
    assert.equal(strictReport.totals.changed, 7);
  });

  it('diffs each theme on its own', () => {
    assert.equal(item('switch--on', 'light').status, 'unchanged');
    const dark = item('switch--on', 'dark');
    assert.equal(dark.status, 'changed');
    assert.equal(dark.diffPixels, 64 * 32 * SCALE * SCALE);
  });

  it('reports added and removed stories', () => {
    assert.deepEqual(item('tooltip--new', 'dark').images, { after: 'tooltip--new__dark.after.png' });
    assert.equal(item('tooltip--new', 'dark').status, 'added');
    assert.deepEqual(item('legacy--old', 'light').images, { before: 'legacy--old__light.before.png' });
    assert.equal(item('legacy--old', 'light').status, 'removed');
  });

  describe('accessibility', () => {
    const rules = (i: ReportItem): string[] => (i.a11y?.violations ?? []).map((r) => r.id);

    it('records axe results on the manifest, trimmed to what the report shows', () => {
      const manifest = JSON.parse(fs.readFileSync(path.join(work, 'shots-head', 'manifest.json'), 'utf8')) as ManifestEntry[];
      const card = manifest.find((m) => m.id === 'card--default' && m.theme === 'light')!;
      assert.deepEqual(card.a11y!.violations.map((r) => r.id), ['image-alt']);
      const [rule] = card.a11y!.violations;
      assert.equal(rule.impact, 'critical');
      assert.match(rule.helpUrl, /^https:\/\/dequeuniversity\.com\/rules\/axe\//);
      assert.equal(rule.nodes.length, 1);
      assert.deepEqual(rule.nodes[0].target, ['#a11y-img']);
      assert.ok(rule.nodes[0].html.startsWith('<img') && rule.nodes[0].failureSummary.length > 0);
      assert.deepEqual(card.a11y!.incomplete, []);
      // A story without a problem has empty lists, not nothing; the page-level rules (title, lang, region) never run.
      const clean = manifest.find((m) => m.id === 'badge--tiny')!;
      assert.deepEqual(clean.a11y, { violations: [], incomplete: [] });
    });

    it('marks the violations that the base did not have as new', () => {
      assert.deepEqual(rules(item('card--default', 'light')), ['image-alt']);
      assert.deepEqual(item('card--default', 'light').a11y!.newViolations, ['image-alt']); // only in the head
      assert.deepEqual(rules(item('button--ghost', 'dark')), ['button-name']);
      assert.deepEqual(item('button--ghost', 'dark').a11y!.newViolations, []); // on both sides
      assert.deepEqual(item('badge--tiny', 'light').a11y, { violations: [], incomplete: [], newViolations: [], newNodes: 0 });
    });

    it('treats every violation of an added story as new, and none of a removed one', () => {
      assert.deepEqual(item('tooltip--new', 'light').a11y!.newViolations, ['button-name']);
      const gone = item('legacy--old', 'dark');
      assert.deepEqual(rules(gone), ['image-alt']); // from the base
      assert.deepEqual(gone.a11y!.newViolations, []);
    });

    it('totals the head stories only', () => {
      // card, ghost and tooltip, in 2 themes each; the card's and the tooltip's are new; the removed story is not counted.
      assert.deepEqual(report.a11yTotals, { stories: 6, violations: 6, new: 4 });
    });

    it('leaves it out with --no-a11y or STORYDIFF_A11Y=false', () => {
      for (const [name, args, env] of [['flag', ['--no-a11y'], {}], ['env', [], { STORYDIFF_A11Y: 'false' }]] as const) {
        const dir = path.join(work, `shots-${name}`);
        ok(script('capture.mts', ['--static', path.join(work, 'head', 'storybook-static'), '--out', dir, '--themes', 'light', ...args], work, env));
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as ManifestEntry[];
        assert.ok(manifest.length > 0 && manifest.every((m) => m.a11y === undefined), name);
      }
      const diffed = path.join(work, 'out-no-a11y');
      ok(script('diff.mts', ['--base', path.join(work, 'shots-flag'), '--head', path.join(work, 'shots-env'), '--out', diffed], work));
      const none = JSON.parse(fs.readFileSync(path.join(diffed, 'report.json'), 'utf8')) as Report;
      assert.equal(none.a11yTotals, undefined);
      assert.ok(none.items.every((i) => i.a11y === undefined));
    });
  });

  it('never reports an ignored story', () => {
    assert.ok(!report.items.some((i) => i.id === 'button--all-variants'));
  });

  describe('HTML report', () => {
    interface ReportData {
      meta: { prUrl: string; prLabel: string; sha: string; label: string; approvals: boolean };
      styles: Record<string, string>;
      items: {
        key: string; look?: string; title: string; name: string; status: string;
        images?: Record<string, { src: string; w: number; h: number } | undefined>;
        snapshots?: Record<string, { css: string[]; html: string; w: number; h: number } | undefined>;
        a11y?: { violations: { id: string }[]; newViolations: string[] };
      }[];
      a11yTotals?: { stories: number; violations: number; new: number };
    }
    const file = path.join(out, 'storydiff-report.html');
    const dataOf = (html: string): ReportData =>
      JSON.parse(html.match(/<script type="application\/json" id="report-data">(.*?)<\/script>/s)![1]) as ReportData;
    let html: string;
    let data: ReportData;

    before(() => {
      ok(script('html-report.mts', ['--report', path.join(out, 'report.json')], work, {
        GITHUB_REPOSITORY: 'acme/app', PR_NUMBER: '7', HEAD_SHA: 'abcdef1234567890', GITHUB_STEP_SUMMARY: '',
      }));
      html = fs.readFileSync(file, 'utf8');
      data = dataOf(html);
    });

    it('embeds every story, with its screenshots and their sizes', () => {
      assert.equal(data.items.length, 14);
      const images = data.items.flatMap((i) => Object.values(i.images ?? {}).filter((s) => s !== undefined));
      assert.equal(images.length, 5 * 3 + 2 + 2); // 5 changed × (before, after, diff) + 2 added + 2 removed
      assert.ok(images.every((s) => /^data:image\/(webp|png);base64,/.test(s.src)));
      const card = data.items.find((i) => i.key === 'card--default__light')!.images!;
      assert.deepEqual([card.before!.w, card.before!.h, card.after!.h], [PAGE_WIDTH, 100 * SCALE, 140 * SCALE]);
    });

    it('stores the screenshots as lossless WebP: smaller, and the same pixels', async () => {
      const item = data.items.find((i) => i.key === 'card--default__light')!;
      const source = report.items.find((i) => i.key === item.key)!;
      for (const which of ['before', 'after', 'diff'] as const) {
        const png = fs.readFileSync(path.join(out, source.images![which]!));
        const [type, base64] = item.images![which]!.src.match(/^data:image\/(\w+);base64,(.*)$/)!.slice(1);
        const embedded = Buffer.from(base64, 'base64');
        assert.equal(type, 'webp', which);
        assert.ok(embedded.length < png.length, `${which}: ${embedded.length} < ${png.length}`);
        const pixels = (image: Buffer): Promise<Buffer> => sharp(image).ensureAlpha().raw().toBuffer();
        assert.ok((await pixels(embedded)).equals(await pixels(png)), `${which} has the same pixels`);
      }
    });

    it('embeds the snapshots, with each distinct stylesheet stored once', () => {
      const withSnapshots = data.items.filter((i) => i.snapshots);
      assert.equal(withSnapshots.length, 14);
      const snaps = withSnapshots.flatMap((i) => Object.values(i.snapshots!).filter((x) => x !== undefined));
      assert.equal(snaps.length, 5 * 2 + 2 + 2 + 5); // the 5 unchanged ones carry their head snapshot only
      const used = snaps.flatMap((x) => x.css);
      const styles = Object.keys(data.styles);
      assert.ok(used.length >= snaps.length);
      assert.ok(styles.length >= 1 && styles.length <= 5, `${styles.length} style blocks`);
      assert.ok(used.every((id) => id in data.styles));
      assert.ok(snaps.every((x) => x.html.length > 0 && x.w > 0 && x.h > 0));
    });

    it('names each look, so a viewed mark ends when a story changes', () => {
      const looks = data.items.filter((i) => i.images).map((i) => i.look);
      assert.equal(looks.length, 9);
      assert.ok(looks.every((l) => /^[0-9a-f]{16}$/.test(l ?? '')));
      assert.equal(new Set(looks).size, 9);
      assert.ok(data.items.filter((i) => !i.images).every((i) => i.look === undefined));
    });

    it('embeds the accessibility results as they are', () => {
      assert.deepEqual(data.a11yTotals, { stories: 6, violations: 6, new: 4 });
      const card = data.items.find((i) => i.key === 'card--default__dark')!;
      assert.deepEqual(card.a11y!.violations.map((r) => r.id), ['image-alt']);
      assert.deepEqual(card.a11y!.newViolations, ['image-alt']);
    });

    it('is one self-contained file', () => {
      assert.doesNotMatch(html, /<(img|script|link)[^>]+(src|href)="(?!data:)/);
      assert.doesNotMatch(html, /__(TITLE|CSS|JS|DATA)__/);
      assert.doesNotMatch(html, /@import|url\(\s*['"]?https?:/);
    });

    it('keeps story names from breaking out of the page', () => {
      assert.ok(data.items.some((i) => i.name === 'New <b>&'));
      assert.ok(!html.includes('New <b>&'));
    });

    it('knows the pull request, and that it can be approved there', () => {
      assert.deepEqual(
        { ...data.meta, generated: undefined, scale: undefined },
        { label: '', prLabel: 'acme/app #7', prUrl: 'https://github.com/acme/app/pull/7', sha: 'abcdef1', approvals: true, generated: undefined, scale: undefined },
      );
    });

    it('offers no approval outside a pull request', () => {
      const local = path.join(work, 'local.html');
      ok(script('html-report.mts', ['--report', path.join(out, 'report.json'), '--out', local], work, {
        GITHUB_REPOSITORY: '', PR_NUMBER: '', HEAD_SHA: '', STORYDIFF_LABEL: 'working tree vs main',
      }));
      const { meta } = dataOf(fs.readFileSync(local, 'utf8'));
      assert.equal(meta.approvals, false);
      assert.equal(meta.label, 'working tree vs main');
    });


    describe('on a phone', () => {
      let browser: Browser;
      before(async () => {
        browser = await chromium.launch();
      });
      after(() => browser.close());

      it('uses the whole screen, and pinch and double tap zoom the stage, also over a rendered story', async () => {
        const context = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
        const page = await context.newPage();
        await page.goto(`file://${file}#card--default__light:overlay`);
        assert.equal(await page.locator('#stage iframe').count(), 2); // rendered
        assert.equal(await page.locator('.app').evaluate((el) => getComputedStyle(el).padding), '0px');
        const stage = (await page.locator('#stage').boundingBox())!;
        assert.ok(stage.x <= 1 && stage.width >= 388, JSON.stringify(stage));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        assert.equal(await page.locator('#stage iframe').first().evaluate((el) => getComputedStyle(el).pointerEvents), 'none');

        const zoom = async (): Promise<number> => parseInt(await page.locator('#zoom-value').innerText(), 10);
        const cdp = await context.newCDPSession(page);
        const touch = (type: string, points: { x: number; y: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) } as never);
        const cy = stage.y + stage.height / 2;
        const before = await zoom();
        await touch('touchStart', [{ x: 170, y: cy }, { x: 220, y: cy }]);
        for (let n = 1; n <= 8; n++) await touch('touchMove', [{ x: 170 - n * 8, y: cy }, { x: 220 + n * 8, y: cy }]);
        await touch('touchEnd', []);
        const pinched = await zoom();
        assert.ok(pinched > before, `${before}% -> ${pinched}%`);

        // Double tap: fit again.
        const tap = async (): Promise<void> => {
          await touch('touchStart', [{ x: 195, y: cy }]);
          await touch('touchEnd', []);
        };
        await tap();
        await tap();
        await page.waitForFunction((z) => parseInt(document.querySelector('#zoom-value')!.textContent!, 10) !== z, pinched);
        assert.notEqual(await zoom(), pinched);
        assert.equal(await page.locator('#zoom-value').innerText(), '100%'); // a wide story opens at actual size and scrolls

        // Pinch in: down to Fit, and no further.
        for (let n = 0; n < 2; n++) {
          await page.waitForTimeout(400); // not a double tap
          await touch('touchStart', [{ x: 100, y: cy }, { x: 290, y: cy }]);
          for (let k = 1; k <= 8; k++) await touch('touchMove', [{ x: 100 + k * 11, y: cy }, { x: 290 - k * 11, y: cy }]);
          await touch('touchEnd', []);
        }
        assert.equal(await page.locator('#zoom-value').innerText(), 'Fit');
        await context.close();
      });

      it('fits a phone on its side: a drawer for the list, one row each for the toolbar, and a tall stage', async () => {
        const context = await browser.newContext({ viewport: { width: 874, height: 402 }, hasTouch: true, isMobile: true });
        const page = await context.newPage();
        await page.goto(`file://${file}`);
        assert.equal(await page.locator('#show-list').isVisible(), true);
        const sidebar = (await page.locator('.sidebar').boundingBox())!;
        assert.ok(sidebar.x + sidebar.width <= 1, `the list is off-canvas: ${JSON.stringify(sidebar)}`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        const toolbar = (await page.locator('.toolbar').boundingBox())!;
        assert.ok(toolbar.x + toolbar.width <= 874, JSON.stringify(toolbar));
        const stage = (await page.locator('#stage').boundingBox())!;
        assert.ok(stage.height >= 240, `stage is ${stage.height}px tall`);
        for (const sel of ['.detail-head', '.toolbar', '.detail-foot']) {
          const box = await page.locator(sel).evaluate((el) => ({ right: el.getBoundingClientRect().right }));
          assert.ok(box.right <= 874, sel);
        }
        await context.close();
      });

      it('keeps the header and toolbar inside the screen', async () => {
        const context = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
        const page = await context.newPage();
        await page.goto(`file://${file}`);
        for (const sel of ['.detail-head', '.toolbar', '.detail-foot']) {
          assert.equal(await page.locator(sel).evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true, sel);
        }
        await context.close();
      });
    });

    describe('in the browser', () => {
      let browser: Browser;
      let page: Page;
      const errors: string[] = [];
      const text = (selector: string): Promise<string> => page.locator(selector).innerText();
      const pressed = (selector: string): Promise<string | null> => page.locator(selector).getAttribute('aria-pressed');

      before(async () => {
        browser = await chromium.launch();
        page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        page.on('pageerror', (e) => errors.push(String(e)));
        page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
        await page.goto(`file://${file}`);
      });
      after(() => browser.close());

      it('opens on the first changed story, in 2 up', async () => {
        assert.equal(await text('#story-title'), 'UI / Button › Primary');
        assert.equal(await text('#position'), '1 of 7'); // stories, not captures: each is in two themes
        assert.equal(await page.locator('#stage .pane').count(), 2);
        assert.equal(await text('#approve-text'), 'approve changes UI/Button › Primary');
        assert.equal(await text('h1'), 'storydiff');
        assert.match(await text('#story-facts'), /^Changed\s+32,000 px differ \(15\.63%\)$/); // no theme, no sizes
      });

      it('shows the story name as text, not as markup', async () => {
        assert.equal(await page.locator('.row .name', { hasText: 'New <b>&' }).count(), 1); // one row for both themes
        assert.equal(await page.locator('.row b').count(), 0);
      });

      it('filters by result from the tally', async () => {
        assert.deepEqual(await page.locator('#tally .count').allInnerTexts(), ['5', '2', '2', '5']);
        await page.click('#tally button[data-status="added"]');
        assert.equal(await page.locator('.row').count(), 1);
        assert.equal(await text('#story-title'), 'UI / Tooltip › New <b>&');
        assert.equal(await page.locator('#modes').isHidden(), true); // nothing to compare a new story with
        await page.click('#tally button[data-status="added"]'); // again: back to all
        assert.equal(await page.locator('.row').count(), 7); // every story, unchanged ones included
      });

      it('finds a story by name', async () => {
        await page.fill('#search', 'switch');
        assert.equal(await page.locator('.row').count(), 1); // one row: dark (changed) and light (unchanged) are its themes
        assert.equal(await text('#story-title'), 'UI / Switch › On');
        await page.fill('#search', '');
      });

      it('moves between stories and compare modes from the keyboard', async () => {
        await page.click('.row >> nth=0');
        await page.keyboard.press('j');
        assert.equal(await text('#position'), '2 of 7');
        await page.keyboard.press('k');
        assert.equal(await text('#position'), '1 of 7');
        assert.deepEqual(await page.locator('#modes button').allInnerTexts(), ['2 up', '1 up', 'Swipe', 'Overlay']);
        await page.keyboard.press('4');
        assert.equal(await pressed('#modes [data-mode="overlay"]'), 'true');
        assert.equal(await page.locator('#stage .pane').count(), 1);
        assert.match(page.url(), /#button--primary__dark:overlay$/);
      });

      it('blends before and after with the opacity slider', async () => {
        const opacity = (): Promise<string> => page.locator('#stage .layer-after').evaluate((el) => getComputedStyle(el).opacity);
        assert.equal(await opacity(), '0.5');
        await page.locator('#opacity').fill('20');
        assert.equal(await opacity(), '0.2');
        assert.equal(await text('#opacity-value'), '20%');
      });

      it('shows the old version while B is held', async () => {
        const visibility = (): Promise<string> => page.locator('#stage .layer-after').evaluate((el) => getComputedStyle(el).visibility);
        await page.keyboard.down('b');
        assert.equal(await visibility(), 'hidden');
        await page.keyboard.up('b');
        assert.equal(await visibility(), 'visible');
      });

      it('swipes between before and after', async () => {
        await page.keyboard.press('3');
        const clip = (): Promise<string> => page.locator('#stage .layer-after').evaluate((el) => (el as HTMLElement).style.clipPath);
        assert.equal(await clip(), 'inset(0px 0px 0px 640px)'); // the middle of a 1280px wide screenshot
        await page.locator('#stage .divider').focus();
        await page.keyboard.press('ArrowLeft');
        assert.equal(await clip(), 'inset(0px 0px 0px 614.4px)');
      });

      it('zooms in, and back to actual size', async () => {
        const fitted = await text('#zoom-value');
        await page.keyboard.press('+');
        assert.notEqual(await text('#zoom-value'), fitted);
        await page.keyboard.press('0');
        assert.equal(await text('#zoom-value'), fitted);
      });

      it('runs commands from the command menu', async () => {
        const run = async (query: string): Promise<void> => {
          await page.keyboard.press('ControlOrMeta+k');
          await page.keyboard.type(query);
          await page.keyboard.press('Enter');
        };
        await run('removed');
        assert.equal(await pressed('#tally button[data-status="removed"]'), 'true');
        assert.equal(await text('#story-title'), 'UI / Legacy › Old');
        assert.equal(await page.locator('#palette').evaluate((el) => (el as HTMLDialogElement).open), false);
        await run('all stories');
        assert.equal(await page.locator('.row').count(), 7);
        await run('card light');
        assert.equal(await text('#story-title'), 'UI / Card › Default');
        assert.equal(await pressed('#diff-toggle'), 'true');
        await run('changed pixels');
        assert.equal(await pressed('#diff-toggle'), 'false');
        await run('changed pixels');
        assert.equal(await pressed('#diff-toggle'), 'true');
        await run('unchanged');
        assert.equal(await page.locator('.row').count(), 3); // Ghost, Badge and Switch (light)
        assert.equal(await page.locator('.unchanged-list li').count(), 0); // all have a snapshot
        await run('switch on'); // the Stories group lists unchanged stories too
        assert.match(await text('#story-title'), /UI \/ Switch › On/);
      });

      it('marks stories as viewed, for this browser only', async () => {
        await page.goto(`file://${file}`);
        await page.reload();
        assert.equal(await text('#progress-text'), '0 of 9 viewed'); // captures: story x theme
        assert.match(await text('#progress-note'), /saved in this browser only.*do not approve/i);
        assert.equal(await pressed('#viewed'), 'false');
        await page.keyboard.press('v');
        assert.equal(await pressed('#viewed'), 'true');
        assert.equal(await text('#progress-text'), '1 of 9 viewed');
        // The story has two themes to look at and only one is viewed: its row is not viewed yet.
        assert.equal(await page.locator('.row[data-viewed]').count(), 0);
        assert.match(await text('.row[aria-current="true"] .sub'), /^dark \+ light · /);
        await page.keyboard.press('t'); // the other theme of the same story
        assert.equal(await page.locator('#themes').getAttribute('data-value'), 'light');
        assert.equal(await pressed('#viewed'), 'false'); // a mark belongs to a capture
        await page.locator('#viewed').click();
        assert.equal(await page.locator('.row[data-viewed]').count(), 1);
        assert.match(await text('.row[aria-current="true"] .sub'), /^Viewed · dark \+ light/);
        await page.keyboard.press('n'); // the next one that is not viewed: not Primary again
        assert.equal(await text('#story-title'), 'UI / Card › Default');

        await page.reload(); // the marks are still there
        assert.equal(await text('#progress-text'), '2 of 9 viewed');
        assert.equal(await page.locator('.row[data-viewed]').count(), 1);
        assert.equal(await text('#story-title'), 'UI / Card › Default'); // the link reopened Card
        await page.keyboard.press('v');
        assert.equal(await text('#progress-text'), '3 of 9 viewed');
        await page.keyboard.press('v'); // and takes its mark back
        assert.equal(await text('#progress-text'), '2 of 9 viewed');
        await page.locator('#clear-viewed').click();
        assert.equal(await text('#progress-text'), '0 of 9 viewed');
        assert.equal(await page.locator('#clear-viewed').isHidden(), true);
      });

      it('shows each control\'s shortcut in a tooltip', async () => {
        await page.goto(`file://${file}`);
        const tip = page.locator('[role="tooltip"]');
        await page.locator('#modes [data-mode="overlay"]').hover();
        await tip.waitFor({ state: 'visible' });
        assert.ok((await tip.innerText()).includes('Overlay'));
        assert.equal(await tip.locator('kbd').innerText(), '4');
        await page.locator('#viewed').hover();
        await page.waitForFunction(() => document.querySelector('[role="tooltip"]')?.textContent?.includes('Mark as viewed'));
        await tip.waitFor({ state: 'visible' });
        const first = await tip.innerText();
        assert.ok(first.includes('Mark as viewed') && first.includes('V') && first.includes('this browser only'));
        await page.keyboard.press('v');
        await page.waitForFunction(() => document.querySelector('[role="tooltip"]')?.textContent?.includes('Mark as not viewed'));
        await page.keyboard.press('v');
        await page.mouse.move(0, 0);
        await tip.waitFor({ state: 'hidden' });
        assert.equal(await page.locator('#app [title]').count(), 0);
      });

      it('shows the rendered stories in every mode', async () => {
        await page.goto(`file://${file}`);
        await page.reload();
        const stage = page.locator('#stage');
        assert.equal(await page.locator('#rendered').count(), 0); // no screenshot mode to switch to
        assert.equal(await stage.locator('iframe').count(), 2);
        assert.equal(await stage.locator('img').count(), 0);
        for (const frame of await stage.locator('iframe').all()) {
          assert.equal(await frame.getAttribute('sandbox'), 'allow-same-origin'); // and never allow-scripts
          assert.equal(await frame.getAttribute('scrolling'), 'no');
          const doc = (await frame.getAttribute('srcdoc'))!;
          assert.ok(doc.length > 0);
          assert.doesNotMatch(doc, /<script/i);
        }
        // The frame shows the story: a red box on the left, a blue one on the right.
        const red = page.frameLocator('#stage iframe').first().locator('#storybook-root > div');
        await red.waitFor();
        assert.equal(await red.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(255, 0, 0)');
        // The same keys keep working in the other modes, which show the stories rendered too.
        for (const key of ['2', '3', '4']) {
          await page.keyboard.press(key);
          assert.equal(await stage.locator('iframe').count(), 2);
          assert.equal(await stage.locator('.pane').count(), 1);
        }
        assert.equal(await stage.locator('img').count(), 0);
        await page.keyboard.press('1');
        assert.equal(await stage.locator('iframe').count(), 2);
        await page.keyboard.press('r'); // R does nothing now
        assert.equal(await stage.locator('iframe').count(), 2);
      });

      it('fits every rendered frame to its whole story, without scrollbars', async () => {
        // Ghost sticks 60px out below its 40px box.
        await page.goto(`file://${file}#button--ghost__light`);
        await page.reload();
        const frame = page.locator('#stage iframe');
        assert.equal(await frame.count(), 1);
        await page.waitForFunction(() => (document.querySelector('#stage iframe') as HTMLElement).offsetHeight >= 100);
        for (const which of ['#button--ghost__light', '#card--default__light:swipe', '#card--default__light:overlay', '#card--default__light']) {
          await page.goto(`file://${file}${which}`);
          await page.reload();
          for (const el of await page.locator('#stage iframe').elementHandles()) {
            const inner = (await el.contentFrame())!;
            await inner.waitForLoadState('load');
            const m = await inner.evaluate(() => {
              const d = document.documentElement;
              return { sw: d.scrollWidth, cw: d.clientWidth, sh: d.scrollHeight, ch: d.clientHeight, bh: document.body.scrollHeight, bw: document.body.scrollWidth };
            });
            const box = await el.evaluate((f) => ({ w: (f as HTMLElement).offsetWidth, h: (f as HTMLElement).offsetHeight }));
            assert.ok(m.sh <= m.ch && m.sw <= m.cw, `${which} scrolls: ${JSON.stringify(m)}`);
            assert.ok(box.w >= Math.max(m.sw, m.bw) && box.h >= Math.max(m.sh, m.bh), `${which} frame ${JSON.stringify(box)} < content ${JSON.stringify(m)}`);
          }
        }
        // The canvas grew with the frame, and the swipe still clips at half of it.
        await page.goto(`file://${file}#button--ghost__light`);
        await page.reload();
        await page.waitForFunction(() => (document.querySelector('#stage .canvas') as HTMLElement).offsetHeight >= 100);
        await page.goto(`file://${file}#card--default__light:swipe`);
        await page.reload();
        const swipe = await page.locator('#stage .layer-after').evaluate((el) => ({ clip: (el as HTMLElement).style.clipPath, canvas: (el.parentElement as HTMLElement).offsetWidth }));
        assert.equal(swipe.clip, `inset(0px 0px 0px ${swipe.canvas / 2}px)`);
      });

      it('shows every unchanged story, rendered, without screenshots or a Viewed button', async () => {
        await page.goto(`file://${file}`);
        await page.reload();
        await page.click('#tally button[data-status="unchanged"]');
        assert.equal(await page.locator('.row').count(), 3); // Ghost, Badge and Switch (light)
        // Rows have no preview: no thumbnail and no frame in the list.
        assert.equal(await page.locator('#list img, #list iframe, #list .thumb').count(), 0);
        assert.equal(await text('#position'), '1 of 3');
        assert.match(await text('#story-facts'), /Unchanged/);
        assert.equal(await page.locator('#stage iframe').count(), 1);
        assert.equal(await page.locator('#stage img').count(), 0);
        assert.equal(await page.locator('#viewed').isHidden(), true);
        assert.equal(await page.locator('#modes').isHidden(), true);
        const first = page.url();
        await page.keyboard.press('j');
        assert.equal(await text('#position'), '2 of 3');
        assert.notEqual(page.url(), first);
        assert.equal(await page.locator('#stage iframe').count(), 1);
        assert.equal(await text('#progress-text'), '0 of 9 viewed'); // progress is for what changed
      });

      it('opens at 100%, keeps a story that fits in place, and limits the zoom to the stops', async () => {
        await page.goto(`file://${file}`);
        await page.reload();
        await page.keyboard.press('f'); // hide the list: the pane is then wide enough for the 1280px story
        await page.keyboard.press('2'); // 1 up
        await page.waitForTimeout(600);
        assert.equal(await text('#zoom-value'), '100%');
        assert.equal(await page.locator('#zoom-out').isDisabled(), true); // it fits: nothing below 100%
        const pane = page.locator('#stage .pane').first();
        const box = (await pane.boundingBox())!;
        const canvas = page.locator('#stage .canvas').first();
        const drag = async (dx: number, dy: number): Promise<void> => {
          // From the top of the pane, so the drag starts on the stage and not on a rendered frame.
          const [x, y] = [box.x + box.width / 2, box.y + 20];
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x + dx, y + dy, { steps: 4 });
          await page.mouse.up();
        };
        // Sent directly: Playwright's mouse.wheel waits for a scroll that the stage cancels.
        const wheel = (dx: number, dy: number) =>
          page.locator('#stage').evaluate((el, [x, y]) => el.dispatchEvent(new WheelEvent('wheel', { deltaX: x, deltaY: y, bubbles: true, cancelable: true })), [dx, dy]);

        // At 100% the story is centred at its actual size (1280 × 40), and cannot be moved.
        const actual = (await canvas.boundingBox())!;
        assert.equal(Math.round(actual.width), 1280);
        assert.ok(Math.abs(actual.x - box.x - (box.width - 1280) / 2) < 1, 'centred');
        assert.equal(await page.locator('#stage.pannable').count(), 0);
        await drag(-300, -200);
        await wheel(300, 300);
        assert.deepEqual(await canvas.boundingBox(), actual);

        // 200%, then 400%, and no further; it moves only up to its edges.
        await page.keyboard.press('+');
        assert.equal(await text('#zoom-value'), '200%');
        await page.keyboard.press('+');
        assert.equal(await text('#zoom-value'), '400%');
        assert.equal(await page.locator('#zoom-in').isDisabled(), true);
        await page.keyboard.press('+');
        assert.equal(await text('#zoom-value'), '400%');
        assert.equal(await page.locator('#stage.pannable').count(), 1);
        const zoomed = (await canvas.boundingBox())!;
        await drag(-5000, 0);
        const left = (await canvas.boundingBox())!;
        assert.notEqual(left.x, zoomed.x, 'a zoomed-in story can be moved');
        assert.ok(left.x + left.width > box.x + box.width - 60 && left.x + left.width <= box.x + box.width, `right edge ${left.x + left.width} stops at the pane's ${box.x + box.width}`);
        await wheel(-9000, 0);
        const right = (await canvas.boundingBox())!;
        assert.ok(right.x >= box.x && right.x < box.x + 60, `left edge ${right.x} stops at the pane's ${box.x}`);
        await page.keyboard.press('-');
        assert.equal(await text('#zoom-value'), '200%');
        await page.keyboard.press('0');
        assert.equal(await text('#zoom-value'), '100%');
        await page.keyboard.press('f'); // the list again
        await page.keyboard.press('1');
      });

      it('offers Fit for a story wider than the pane, and no zoom below it', async () => {
        await page.goto(`file://${file}#button--primary__dark`);
        await page.reload();
        await page.waitForTimeout(600);
        assert.equal(await text('#zoom-value'), '100%'); // 1280px in a pane of about 640: it scrolls
        assert.equal(await page.locator('#stage.pannable').count(), 1);
        const canvas = (await page.locator('#stage .canvas').first().boundingBox())!;
        assert.equal(Math.round(canvas.width), 1280);
        await page.keyboard.press('-');
        assert.equal(await text('#zoom-value'), 'Fit');
        assert.equal(await page.locator('#zoom-out').isDisabled(), true);
        assert.equal(await page.locator('#stage.pannable').count(), 0);
        await page.keyboard.press('-');
        assert.equal(await text('#zoom-value'), 'Fit');
        await page.keyboard.press('+');
        assert.equal(await text('#zoom-value'), '100%');
        await page.keyboard.press('-');
        await page.keyboard.press('0'); // back to actual size
        assert.equal(await text('#zoom-value'), '100%');
        // Ctrl-wheel stays within [Fit, 400%].
        const ctrlWheel = (dy: number) => page.locator('#stage').evaluate((el, d) => el.dispatchEvent(new WheelEvent('wheel', { deltaY: d, ctrlKey: true, bubbles: true, cancelable: true })), dy);
        await ctrlWheel(-5000);
        assert.equal(await text('#zoom-value'), '400%');
        await ctrlWheel(5000);
        assert.equal(await text('#zoom-value'), 'Fit');
        await page.keyboard.press('0');
      });

      it('reopens on the story and mode in the link', async () => {
        await page.goto(`file://${file}#card--default__light:swipe`);
        await page.reload();
        assert.equal(await text('#story-title'), 'UI / Card › Default');
        assert.equal(await pressed('#modes [data-mode="swipe"]'), 'true');
      });

      describe('diff controls', () => {
        const open = async (hash: string): Promise<void> => {
          await page.goto(`file://${file}${hash}`);
          await page.evaluate(() => localStorage.clear());
          await page.reload();
        };

        it('paints exactly the changed pixels over the new version, by default', async () => {
          await open('#button--primary__dark');
          assert.equal(await pressed('#diff-toggle'), 'true');
          const mask = page.locator('#stage .layer-diff[data-ready]');
          await mask.waitFor();
          assert.equal(await page.locator('#stage .layer-diff').count(), 1);
          assert.equal(await page.locator('#stage .pane >> nth=1').locator('.layer-diff').count(), 1); // in the After pane only
          assert.equal(await page.locator('#stage .pane >> nth=0').locator('.layer-diff').count(), 0);
          const info = await mask.evaluate((el) => {
            const c = el as HTMLCanvasElement;
            const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
            let opaque = 0;
            for (let n = 3; n < d.length; n += 4) if (d[n] === 255) opaque++;
            const s = getComputedStyle(c);
            return { opaque, w: c.width, h: c.height, cssW: s.width, cssH: s.height, events: s.pointerEvents, opacity: s.opacity, rgb: [d[0], d[1], d[2]] };
          });
          assert.equal(info.opaque, 32000);
          assert.deepEqual([info.w, info.h, info.cssW, info.cssH], [PAGE_WIDTH, 40 * SCALE, '1280px', '40px']);
          assert.equal(info.events, 'none');
          assert.equal(info.opacity, '0.85');
        });

        it('hides and shows it with D, and remembers that', async () => {
          await page.keyboard.press('d');
          assert.equal(await page.locator('#stage .layer-diff').count(), 0);
          assert.equal(await pressed('#diff-toggle'), 'false');
          await page.reload();
          assert.equal(await pressed('#diff-toggle'), 'false');
          assert.equal(await page.locator('#stage .layer-diff').count(), 0);
          await page.keyboard.press('d');
          assert.equal(await page.locator('#stage .layer-diff').count(), 1);
          await page.reload();
          assert.equal(await pressed('#diff-toggle'), 'true');
        });

        it('follows the swipe, and is over the after version in 1 up and overlay', async () => {
          for (const key of ['2', '3', '4']) {
            await page.keyboard.press(key);
            assert.equal(await page.locator('#stage .layer-diff').count(), 1, key);
          }
          await page.keyboard.press('3');
          const clips = await page.evaluate(() => ['.layer-after', '.layer-diff'].map((s) => (document.querySelector(`#stage ${s}`) as HTMLElement).style.clipPath));
          assert.equal(clips[0], clips[1]);
          assert.notEqual(clips[1], '');
          await page.keyboard.press('1');
        });

        it('focuses on the changes with X', async () => {
          assert.equal(await page.locator('#stage .layer-focus').count(), 0);
          await page.keyboard.press('x');
          assert.equal(await pressed('#diff-focus'), 'true');
          assert.equal(await page.locator('#stage .layer-focus').count(), 1);
          await page.locator('#stage .layer-focus[data-ready]').waitFor();
          const alphas = await page.locator('#stage .layer-focus').evaluate((el) => {
            const c = el as HTMLCanvasElement;
            const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
            return { first: d[3], last: d[d.length - 1] };
          });
          assert.equal(alphas.first, 0); // the 200px box on the left changed: clear
          assert.ok(alphas.last > 100, `the far right is dimmed: ${alphas.last}`);
          await page.keyboard.press('x');
          assert.equal(await page.locator('#stage .layer-focus').count(), 0);
        });

        it('flashes the changes with S, which turns Diff on', async () => {
          await page.keyboard.press('d');
          assert.equal(await page.locator('#stage .layer-diff').count(), 0);
          await page.keyboard.press('s');
          assert.equal(await pressed('#diff-flash'), 'true');
          assert.equal(await pressed('#diff-toggle'), 'true');
          assert.equal(await page.locator('#stage.flashing').count(), 1);
          // The highlight alternates between green and purple, in steps; one of the two is always showing.
          await page.locator('#stage .layer-alt[data-ready]').waitFor();
          const colors = new Set<string>();
          for (let n = 0; n < 40; n++) {
            colors.add(await page.evaluate(() => {
              const [a, b] = ['.layer-diff', '.layer-alt'].map((s) => Number(getComputedStyle(document.querySelector(`#stage ${s}`)!).opacity));
              return a > 0 && b === 0 ? 'green' : b > 0 && a === 0 ? 'purple' : `mixed ${a} ${b}`;
            }));
            await page.waitForTimeout(37);
          }
          assert.deepEqual([...colors].sort(), ['green', 'purple']);
          const purple = await page.locator('#stage .layer-alt').evaluate((el) => {
            const c = el as HTMLCanvasElement;
            const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
            for (let n = 0; n < d.length; n += 4) if (d[n + 3] === 255) return [d[n], d[n + 1], d[n + 2]];
            return null;
          });
          assert.deepEqual(purple, [180, 77, 255]);
          await page.keyboard.press('d'); // no highlight, nothing to blink
          assert.equal(await pressed('#diff-flash'), 'false');
          assert.equal(await page.locator('#stage.flashing').count(), 0);
          assert.equal(await page.locator('#stage .layer-alt').count(), 0);
          await page.keyboard.press('d');
        });

        it('lists the three in the command menu and shows their keys in tooltips', async () => {
          await page.keyboard.press('ControlOrMeta+k');
          await page.keyboard.type('diff');
          assert.equal(await page.locator('.palette-item .label').count(), 3);
          await page.evaluate(() => (document.getElementById('palette') as HTMLDialogElement).close());
          const tip = page.locator('[role="tooltip"]');
          for (const [id, key] of [['#diff-toggle', 'D'], ['#diff-focus', 'X'], ['#diff-flash', 'S']]) {
            await page.locator(id).hover();
            await page.waitForFunction((k) => document.querySelector('[role="tooltip"]')?.querySelector('kbd')?.textContent === k, key);
            await tip.waitFor({ state: 'visible' });
          }
          await page.mouse.move(0, 0);
        });

        it('is hidden, and does nothing, unless the story changed and has a diff', async () => {
          const group = page.locator('.diff-controls');
          await open('#button--primary__dark');
          assert.equal(await group.isVisible(), true);
          for (const hash of ['#button--ghost__light', '#tooltip--new__light', '#legacy--old__light']) { // unchanged, added, removed
            await open(hash);
            assert.equal(await group.isHidden(), true, hash);
            await page.keyboard.press('d');
            await page.keyboard.press('x');
            await page.keyboard.press('s');
            assert.equal(await page.locator('#stage .layer-diff, #stage .layer-focus, #stage .layer-alt').count(), 0, hash);
            await page.locator('#stage iframe').first().waitFor();
          }
          await open('#button--primary__dark'); // and back
          assert.equal(await group.isVisible(), true);
        });

        it('maps the old Differences link to 2 up with the highlight on', async () => {
          await open('#button--primary__dark:diff');
          assert.equal(await pressed('#modes [data-mode="2up"]'), 'true');
          assert.equal(await page.locator('#stage .layer-diff').count(), 1);
          await open('#card--default__light:side');
          assert.equal(await pressed('#modes [data-mode="2up"]'), 'true');
        });
      });

      describe('scrollbars', () => {
        const bars = (axis: string): ReturnType<Page['locator']> => page.locator(`#stage .pane >> nth=0`).locator(`.scrollbar.${axis}`);
        it('are not there while the story is fitted', async () => {
          await page.goto(`file://${file}#button--primary__dark`);
          await page.reload();
          await page.waitForTimeout(500);
          await page.keyboard.press('-'); // Fit
          assert.equal(await text('#zoom-value'), 'Fit');
          assert.equal(await page.locator('#stage .scrollbar:visible').count(), 0);
        });

        it('show on the axis that overflows, and drag the story', async () => {
          await page.keyboard.press('0'); // 100%: the 1280px story is wider than the pane
          assert.equal(await bars('x').isVisible(), true);
          assert.equal(await bars('y').isVisible(), false); // 40px tall: it fits
          assert.equal(await page.locator('#stage .pane >> nth=1').locator('.scrollbar.x').isVisible(), true); // every pane has one
          assert.equal(await bars('x').getAttribute('aria-hidden'), 'true');
          const pane = (await page.locator('#stage .pane >> nth=0').boundingBox())!;
          const canvas = page.locator('#stage .pane >> nth=0').locator('.canvas');
          const thumb = bars('x').locator('.thumb');
          const t0 = (await thumb.boundingBox())!;
          const c0 = (await canvas.boundingBox())!;
          // The wheel pans, and the thumb follows.
          await page.locator('#stage').evaluate((el) => el.dispatchEvent(new WheelEvent('wheel', { deltaX: 200, deltaY: 0, bubbles: true, cancelable: true })));
          const t1 = (await thumb.boundingBox())!;
          assert.notEqual(t1.x, t0.x);
          // Dragging the thumb to its end brings the story's far edge to the pane's, within the margin.
          await page.mouse.move(t1.x + t1.width / 2, t1.y + t1.height / 2);
          await page.mouse.down();
          await page.mouse.move(t1.x + 5000, t1.y + t1.height / 2, { steps: 5 });
          await page.mouse.up();
          const c1 = (await canvas.boundingBox())!;
          assert.notEqual(c1.x, c0.x);
          const gap = pane.x + pane.width - (c1.x + c1.width);
          assert.ok(gap >= 0 && gap <= 42, `far edge is ${gap}px from the pane's`);
          const t2 = (await thumb.boundingBox())!;
          const track = (await bars('x').boundingBox())!;
          assert.ok(Math.abs(t2.x + t2.width - (track.x + track.width)) < 1.5);
        });
      });

      describe('accessibility', () => {
        const open = async (hash: string): Promise<void> => {
          await page.goto(`file://${file}${hash}`);
          await page.reload();
        };

        it('badges the rows of the stories with violations, the new ones apart', async () => {
          await open('');
          const badge = (story: string): ReturnType<Page['locator']> => page.locator(`.row[data-story="${story}"] .a11y-badge`);
          assert.equal(await page.locator('.a11y-badge').count(), 4); // Card, Ghost, Legacy (its issues were in the base) and Tooltip
          assert.equal(await page.locator('.a11y-badge[data-new]').count(), 2); // Card and Tooltip
          assert.equal((await badge('card--default').innerText()).trim().replace(/\D/g, ''), '1');
          assert.equal(await badge('card--default').getAttribute('data-new'), '');
          assert.equal(await badge('button--ghost').count(), 1);
          assert.equal(await badge('button--ghost').getAttribute('data-new'), null);
          assert.equal(await badge('badge--tiny').count(), 0);
        });

        it('says so in the facts line', async () => {
          await open('#card--default__light');
          assert.match(await text('#story-facts'), /1 accessibility issue \(1 new\)/);
          await open('#button--ghost__light');
          assert.match(await text('#story-facts'), /1 accessibility issue(?! \()/);
          await open('#badge--tiny__light');
          assert.doesNotMatch(await text('#story-facts'), /accessibility/);
        });

        it('opens the panel with A, listing the rule with its New chip', async () => {
          await open('#card--default__light');
          assert.equal(await pressed('#a11y'), 'false');
          assert.equal(await page.locator('#a11y-panel').isHidden(), true);
          await page.keyboard.press('a');
          assert.equal(await pressed('#a11y'), 'true');
          const panel = page.locator('#a11y-panel');
          await panel.waitFor();
          const rule = panel.locator('.a11y-rule');
          assert.equal(await rule.count(), 1);
          assert.match(await rule.locator('.a11y-rule-title').innerText(), /Images must have alternative text/);
          assert.equal(await rule.locator('.a11y-impact').textContent(), 'critical');
          assert.equal(await rule.locator('.a11y-new').innerText(), 'New');
          const link = rule.locator('a');
          assert.match((await link.getAttribute('href'))!, /image-alt/);
          assert.equal(await link.getAttribute('target'), '_blank');
          assert.match((await link.getAttribute('rel'))!, /noopener/);
          assert.equal(await rule.locator('details').getAttribute('open'), null); // collapsed
          assert.match(await rule.locator('.a11y-target').innerText(), /#a11y-img/);
          // The state is remembered, and the old one is not new.
          await page.reload();
          assert.equal(await pressed('#a11y'), 'true');
          await open('#button--ghost__light');
          assert.equal(await page.locator('#a11y-panel .a11y-new').count(), 0);
          assert.equal(await page.locator('#a11y-panel .a11y-rule').count(), 1);
        });

        it('highlights the element in the rendered frame on hover, and keeps it on click', async () => {
          await open('#card--default__light');
          const panel = page.locator('#a11y-panel');
          await panel.waitFor();
          const frame = page.frameLocator('#stage .layer-after');
          const target = frame.locator('#a11y-img');
          await target.waitFor({ state: 'attached' });
          // While the panel is open every violating element is outlined faintly.
          await page.waitForFunction(() => (document.querySelector('#stage .layer-after') as HTMLIFrameElement).contentDocument?.querySelector('#a11y-img')?.hasAttribute('data-storydiff-a11y'));
          assert.equal(await target.getAttribute('data-storydiff-a11y'), 'all');
          const node = panel.locator('.a11y-node').first();
          await node.hover();
          assert.equal(await target.getAttribute('data-storydiff-a11y'), 'active');
          await page.mouse.move(5, 5);
          assert.equal(await target.getAttribute('data-storydiff-a11y'), 'all');
          await node.click();
          await page.mouse.move(5, 5);
          assert.equal(await target.getAttribute('data-storydiff-a11y'), 'active'); // pinned
          await page.keyboard.press('a'); // closing the panel clears it all
          assert.equal(await target.getAttribute('data-storydiff-a11y'), null);
          assert.equal(await page.locator('#a11y-panel').isHidden(), true);
          await page.keyboard.press('a');
        });

        it('highlights on the before frame of a removed story, and on the story of a rule', async () => {
          await open('#legacy--old__light');
          const frame = page.frameLocator('#stage .layer-only');
          await frame.locator('#a11y-img').waitFor({ state: 'attached' });
          await page.locator('#a11y-panel .a11y-rule-head').hover();
          assert.equal(await frame.locator('#a11y-img').getAttribute('data-storydiff-a11y'), 'active');
        });

        it('shows a story with nothing found, and one with no data', async () => {
          await open('#badge--tiny__light');
          assert.match(await text('#a11y-panel'), /No accessibility issues found by axe/);
          assert.match(await text('#a11y-panel'), /only some issues/);
          const missing = path.join(work, 'missing-a11y.html');
          const stripped = fs.readFileSync(file, 'utf8').replace(/"a11y":\{"violations":\[\],"incomplete":\[\],"newViolations":\[\],"newNodes":0\}/g, '"a11y":null');
          fs.writeFileSync(missing, stripped);
          await page.goto(`file://${missing}#badge--tiny__light`);
          await page.reload();
          assert.match(await text('#a11y-panel'), /Accessibility was not checked for this story/);
        });

        it('filters the list to stories with issues from the command menu', async () => {
          await open('');
          await page.keyboard.press('ControlOrMeta+k');
          await page.keyboard.type('accessibility issues');
          await page.keyboard.press('Enter');
          assert.equal(await page.locator('.row').count(), 4);
          await page.keyboard.press('ControlOrMeta+k');
          await page.keyboard.type('all stories');
          await page.keyboard.press('Enter');
          assert.equal(await page.locator('.row').count(), 7);
          await page.keyboard.press('ControlOrMeta+k');
          await page.keyboard.type('hide accessibility');
          assert.equal(await page.locator('.palette-item .label').first().innerText(), 'Hide accessibility issues');
          await page.keyboard.press('Escape');
        });

        it('becomes a bottom sheet over the stage on a narrow screen', async () => {
          const narrow = await browser.newPage({ viewport: { width: 390, height: 800 } });
          await narrow.goto(`file://${file}#card--default__light`);
          await narrow.locator('#a11y').click();
          const [panel, stage] = await Promise.all([narrow.locator('#a11y-panel').boundingBox(), narrow.locator('#stage').boundingBox()]);
          assert.ok(panel && stage);
          assert.ok(panel.width >= 388 && panel.y > stage.y && panel.y + panel.height <= stage.y + stage.height + 1, JSON.stringify({ panel, stage }));
          assert.equal(await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          await narrow.close();
        });
      });

      describe('sidebar tree, themes and header', () => {
        const open = async (hash: string): Promise<void> => {
          await page.goto(`file://${file}${hash}`);
          await page.evaluate(() => localStorage.clear());
          await page.reload();
        };
        const heading = (title: string): ReturnType<Page['locator']> => page.locator(`.group-toggle[data-title="${title}"]`);
        const collapsedStored = (): Promise<string[]> => page.evaluate(() => JSON.parse(localStorage.getItem('storydiff-collapsed') || '[]') as string[]);

        it('files the stories as folder, component and story, with counts', async () => {
          await open('');
          assert.deepEqual(await page.locator('.group-toggle').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.title).sort()),
            ['UI', 'UI/Badge', 'UI/Button', 'UI/Card', 'UI/Legacy', 'UI/Switch', 'UI/Tooltip']);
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
          // A search shows every match, collapsed or not.
          await page.fill('#search', 'card');
          assert.equal(await page.locator('.row[data-story="card--default"]').count(), 1);
          await page.fill('#search', ''); // it opened the story it found, and so its section
          assert.equal(await heading('UI/Card').getAttribute('aria-expanded'), 'true');
          assert.equal(await page.locator('.row').count(), 7);
          assert.deepEqual(await collapsedStored(), []);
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

        it('switches the theme from the select and with T, keeping the story and its row', async () => {
          await open('#switch--on__dark');
          assert.equal(await page.locator('#theme-field').isVisible(), true);
          assert.deepEqual(await page.locator('#theme-menu [role="option"]').allTextContents(), ['Dark', 'Light']);
          assert.equal(await page.locator('#themes').getAttribute('data-value'), 'dark');
          assert.match(await text('#story-facts'), /^Changed\s+\d[\d,]* px differ/);
          await page.click('#themes');
          assert.equal(await page.locator('#theme-menu').isVisible(), true);
          assert.equal(await page.locator('#theme-menu [aria-selected="true"]').textContent(), 'Dark');
          await page.keyboard.press('ArrowDown'); // the page's own keys wait while the menu is open
          await page.keyboard.press('Enter');
          assert.equal(await page.locator('#theme-menu').isVisible(), false);
          assert.match(page.url(), /#switch--on__light/);
          assert.equal(await text('#story-title'), 'UI / Switch › On');
          assert.match(await text('#story-facts'), /^Unchanged$/);
          assert.equal(await page.locator('.row[aria-current="true"]').getAttribute('data-story'), 'switch--on');
          assert.equal(await page.locator('.row[aria-current="true"]').count(), 1);
          assert.equal(await page.locator('.row').count(), 7);
          assert.equal(await text('#position'), `${(await page.locator('.row[aria-current="true"]').evaluate((el) => [...document.querySelectorAll('.row')].indexOf(el))) + 1} of 7`);
          await page.keyboard.press('t');
          assert.match(page.url(), /#switch--on__dark/);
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
          assert.equal(await page.locator('.palette-item .label').first().innerText(), 'Light theme');
          await page.keyboard.press('Enter');
          assert.match(page.url(), /#switch--on__light/);
        });

        it('goes to the next story that is not viewed with N, switching theme where needed', async () => {
          await open('#button--primary__light');
          await page.click('#tally button[data-status="changed"]'); // Switch then shows its dark capture: the light one did not change
          assert.equal(await page.locator('#themes').getAttribute('data-value'), 'light');
          let reached = false;
          for (let n = 0; n < 6 && !reached; n++) {
            await page.keyboard.press('n');
            reached = (await text('#story-title')) === 'UI / Switch › On';
          }
          assert.equal(reached, true);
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
          assert.equal(await page.locator('#stage').getByText(/^(Before|After|New story|Unchanged)$/).count(), 0);
          assert.doesNotMatch(await text('#stage'), /×/);
        });

        it('takes the pane background from the story page', async () => {
          await open('#switch--on__dark');
          const bg = (n: number): Promise<string> => page.locator('#stage .pane').nth(n).evaluate((el) => getComputedStyle(el).backgroundColor);
          await page.waitForFunction(() => document.querySelectorAll('#stage .pane[style*="--story-bg"]').length === 2);
          assert.deepEqual([await bg(0), await bg(1)], ['rgb(32, 32, 32)', 'rgb(32, 32, 32)']); // the dark theme's page
          await page.keyboard.press('t');
          await page.waitForFunction(() => document.querySelectorAll('#stage .pane[style*="--story-bg"]').length === 1);
          assert.equal(await bg(0), 'rgb(240, 240, 240)'); // and the light theme's
          // A story without a page color of its own gets white.
          await open('#card--default__light');
          await page.waitForFunction(() => document.querySelectorAll('#stage .pane[style*="--story-bg"]').length === 2);
          assert.equal(await page.locator('#stage .pane').first().evaluate((el) => (el as HTMLElement).style.getPropertyValue('--story-bg')), '#fff');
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
          const widths = async (): Promise<number[]> => page.locator('#tally button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
          const before = await widths();
          await page.click('#tally button[data-status="changed"]');
          assert.equal(await page.locator('.row').count(), 3); // Primary, Card and Switch
          await page.click('#tally button[data-status="removed"]');
          await page.click('#tally button[data-status="removed"]');
          const same = await page.evaluate(() => {
            const old = (window as unknown as { __tally: Element[] }).__tally;
            return [...document.querySelectorAll('#tally button')].every((el, n) => el === old[n]) && old.every((el) => el.isConnected);
          });
          assert.equal(same, true);
          await page.click('#tally button[data-status="changed"]');
          assert.equal(await pressed('#tally button[data-status="changed"]'), 'true');
          const during = await widths();
          assert.equal(during[0], before[0], 'the selected one does not change width');
          await page.click('#tally button[data-status="changed"]');
        });

        it('shows the drag cursor only while dragging a story that can move', async () => {
          await open('#button--primary__dark');
          await page.waitForTimeout(500);
          const cursor = (): Promise<string> => page.locator('#stage').evaluate((el) => getComputedStyle(el).cursor);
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

  describe('PR comment and status (dry run)', () => {
    const evaluate = (approvals?: string): string =>
      ok(script('evaluate.mts', [], work, {
        REPORT: path.join(out, 'report.json'), DRY_RUN: '1', GITHUB_TOKEN: 'x', GITHUB_REPOSITORY: 'acme/app', PR_NUMBER: '7',
        HEAD_SHA: 'abcdef1234567890', ...(approvals ? { APPROVALS: approvals } : {}),
      })).stdout;

    it('blocks until the changes are approved', () => {
      const body = evaluate();
      assert.match(body, /🔴 \*\*5\*\* changed · 🟢 \*\*2\*\* added · ⚪ \*\*2\*\* removed · 5 unchanged · `abcdef1`/);
      assert.match(body, /\*\*5 visual changes need approval\*\*/);
      assert.ok(body.includes('```\napprove changes UI/Button\napprove changes UI/Card\napprove changes UI/Switch\n```'));
      assert.match(body, /status=failure · 5 visual change\(s\) need approval/);
    });

    it('adds one line about accessibility, and does not let it change the status', () => {
      const body = evaluate();
      assert.ok(body.includes('♿ **6** accessibility issues in **6** stories (4 new) — see the HTML report'), body);
      assert.match(body, /status=failure · 5 visual change\(s\) need approval/);
      assert.ok(body.indexOf('♿') < body.indexOf('approve changes UI/Button\n'), 'the line sits under the summary');
      assert.ok(!evaluate('ui/button,UI/Card > Default,UI/Switch › On').includes('failure'));
      const quiet = path.join(work, 'no-a11y.json');
      fs.writeFileSync(quiet, JSON.stringify({ ...report, a11yTotals: undefined }));
      const plain = ok(script('evaluate.mts', [], work, { REPORT: quiet, DRY_RUN: '1', GITHUB_TOKEN: 'x', GITHUB_REPOSITORY: 'acme/app', PR_NUMBER: '7' })).stdout;
      assert.ok(!plain.includes('♿'));
    });

    it('counts a component approval for all its stories and themes', () => {
      const body = evaluate('UI/Button');
      assert.match(body, /\*\*3 visual changes need approval\*\*/);
      assert.match(body, /### ✅ Changed — approved/);
      assert.match(body, /status=failure · 3 visual change\(s\) need approval/);
    });

    it('passes once everything is approved, however the approval is written', () => {
      const body = evaluate('ui/button,UI/Card > Default,UI/Switch › On');
      assert.match(body, /✅ All 5 visual changes approved\./);
      assert.match(body, /status=success · All 5 visual change\(s\) approved/);
    });

    it('never blocks on added or removed stories alone', () => {
      const only = path.join(work, 'added-removed.json');
      const items = report.items.filter((i) => i.status !== 'changed');
      fs.writeFileSync(only, JSON.stringify({ ...report, items, totals: { ...report.totals, changed: 0 } }));
      const body = ok(script('evaluate.mts', [], work, {
        REPORT: only, DRY_RUN: '1', GITHUB_TOKEN: 'x', GITHUB_REPOSITORY: 'acme/app', PR_NUMBER: '7',
      })).stdout;
      assert.match(body, /status=success · No changes needing approval/);
    });
  });
});

describe('upload cleanup', () => {
  // A stand-in for the GitHub CLI that records how it was called.
  const bin = path.join(tmp, 'bin');
  const calls = path.join(tmp, 'gh-calls.log');
  const cleanup = (cwd: string): Result =>
    script('publish-attachments.mts', ['--cleanup'], cwd, {
      PATH: `${bin}${path.delimiter}${process.env.PATH}`, GH_CALLS: calls, GITHUB_REPOSITORY: 'acme/app', PR_NUMBER: '7',
    });

  before(() => {
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(
      path.join(bin, 'gh'),
      '#!/bin/sh\nif [ "$1 $2 $3" = "pr comment --help" ]; then echo "--attach"; exit 0; fi\necho "$*" >> "$GH_CALLS"\n',
      { mode: 0o755 },
    );
  });

  it('does nothing when the run failed before a report existed', () => {
    const cwd = path.join(tmp, 'no-report');
    fs.mkdirSync(cwd);
    ok(cleanup(cwd));
    assert.ok(!fs.existsSync(calls));
  });

  it('deletes the temporary upload comments', () => {
    const cwd = path.join(tmp, 'uploaded');
    fs.mkdirSync(path.join(cwd, '.storydiff', 'out'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.storydiff', 'out', 'upload-comments.json'), '["101","102"]');
    ok(cleanup(cwd));
    assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'), [
      'api --method DELETE repos/acme/app/issues/comments/101',
      'api --method DELETE repos/acme/app/issues/comments/102',
    ]);
  });
});

describe('storydiff CLI', () => {
  const repo = path.join(tmp, 'repo');
  const app = path.join(repo, 'apps', 'web'); // a package inside the repo, like a monorepo
  const git = (...args: string[]): Result =>
    ok(run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], repo));
  const cli = (...args: string[]): Result =>
    script('cli.mts', [...args, '--build-command', 'node build.mjs', '--no-open'], app);
  const SUMMARY = '5 changed · 2 added · 2 removed · 5 unchanged';

  before(() => {
    fs.mkdirSync(app, { recursive: true });
    fs.copyFileSync(fixtureBuild, path.join(app, 'build.mjs'));
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(BASE, null, 2));
    fs.writeFileSync(path.join(repo, '.gitignore'), '.storydiff/\nstorybook-static/\n');
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'feature');
    // The pull request's changes, left uncommitted.
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(HEAD, null, 2));
  });

  it('compares the working tree with the default branch', () => {
    const r = ok(cli());
    assert.ok(r.stdout.includes(SUMMARY), r.stdout);
    const report = JSON.parse(fs.readFileSync(path.join(app, '.storydiff', 'out', 'report.json'), 'utf8')) as Report;
    assert.deepEqual(report.totals, { changed: 5, added: 2, removed: 2, unchanged: 5 });
    const html = fs.readFileSync(path.join(app, '.storydiff', 'out', 'storydiff-report.html'), 'utf8');
    assert.match(html, /"label":"working tree \(feature\) vs main @ [0-9a-f]{7}"/);
  });

  it('leaves the working tree and the worktree list as they were', () => {
    assert.equal(git('status', '--short').stdout.trim(), 'M apps/web/stories.json');
    assert.equal(git('worktree', 'list').stdout.trim().split('\n').length, 1);
  });

  it('takes the branch as an argument and reuses the cached base', () => {
    const r = ok(cli('main'));
    assert.match(r.stdout, /Reusing the cached screenshots/);
    assert.ok(r.stdout.includes(SUMMARY), r.stdout);
  });

  it('compares with the fork point of the branch, not its tip', () => {
    // main moves on after the feature branch forked off; the report must not change.
    git('stash', '-q');
    git('checkout', '-q', 'main');
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify([BASE[1]], null, 2));
    git('commit', '-q', '-am', 'main moves on');
    git('checkout', '-q', 'feature');
    git('stash', 'pop', '-q');
    assert.ok(ok(cli('main')).stdout.includes(SUMMARY));
  });

  it('exits 1 with --fail-on-changes when stories changed', () => {
    const r = cli('--fail-on-changes');
    assert.equal(r.status, 1);
    assert.ok(r.stdout.includes(SUMMARY), r.stdout);
  });

  it('reports no changes for a clean tree', () => {
    git('stash', '-q');
    try {
      const r = ok(cli('--fail-on-changes'));
      assert.ok(r.stdout.includes('0 changed · 0 added · 0 removed · 12 unchanged'), r.stdout);
    } finally {
      git('stash', 'pop', '-q');
    }
  });

  it('rejects an unknown branch', () => {
    const r = cli('no-such-branch');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Unknown branch or ref: no-such-branch/);
  });

  it('prints help', () => {
    assert.match(ok(cli('--help')).stdout, /Usage: storydiff \[branch\] \[options\]/);
  });
});

describe('terminal focus', () => {
  it('maps TERM_PROGRAM to the app to activate', () => {
    assert.equal(terminalApp('Apple_Terminal'), 'Terminal');
    assert.equal(terminalApp('iTerm.app'), 'iTerm');
    assert.equal(terminalApp('ghostty'), 'Ghostty');
    assert.equal(terminalApp('WezTerm'), 'WezTerm');
    assert.equal(terminalApp('vscode'), 'Visual Studio Code');
    assert.equal(terminalApp('WarpTerminal'), 'Warp');
    assert.equal(terminalApp('tmux', 'iTerm2'), 'iTerm');
    assert.equal(terminalApp('tmux'), undefined);
    assert.equal(terminalApp('toString'), undefined);
    assert.equal(terminalApp(undefined), undefined);
  });
});

describe('storydiff --review', () => {
  const repo = path.join(tmp, 'review-repo');
  const app = path.join(repo, 'apps', 'web');
  const isolated = path.join(tmp, 'review-tmp'); // the CLI's os.tmpdir(), so the real approvals are never touched
  const git = (...args: string[]): Result =>
    ok(run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], repo));
  const cliArgs = (...args: string[]): string[] => [path.join(root, 'scripts', 'cli.mts'), 'HEAD', ...args, '--build-command', 'node build.mjs', '--no-open'];
  const env = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_OPTIONS: '--disable-warning=ExperimentalWarning', TMPDIR: isolated });
  const sync = (...args: string[]): Result => {
    const r = spawnSync(process.execPath, cliArgs(...args), { cwd: app, encoding: 'utf8', env: env() });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const children = new Set<ReturnType<typeof spawn>>();
  /** Start the CLI and keep it running; resolves once it printed the review URL. */
  async function start(...args: string[]) {
    const child = spawn(process.execPath, cliArgs(...args), { cwd: app, env: env() });
    children.add(child); // a failed test must not leave it running (the file would never end)
    child.on('close', () => children.delete(child));
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c));
    child.stderr.on('data', (c: Buffer) => (stderr += c));
    let code: number | null | undefined;
    const exited = new Promise<number | null>((resolve) => child.on('close', (c) => resolve((code = c))));
    const deadline = Date.now() + 120_000;
    let url = '';
    while (!url) {
      url = (stdout + stderr).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0] ?? '';
      if (!url && (code !== undefined || Date.now() > deadline)) assert.fail(`no review URL\n${stdout}\n${stderr}`);
      if (!url) await new Promise((r) => setTimeout(r, 50));
    }
    return { child, url, exited, out: () => stdout, err: () => stderr, running: () => code === undefined };
  }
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
  const approvalsFile = (): string => {
    const top = git('rev-parse', '--show-toplevel').stdout.trim();
    return path.join(isolated, 'storydiff', crypto.createHash('sha256').update(top).digest('hex').slice(0, 12), 'approvals.json');
  };
  let browser: Browser;
  let page: Page;
  const text = async (selector: string): Promise<string> => (await page.locator(selector).innerText()).trim();
  // A story's title is the same in both themes, and its list row is one for all of them: the open
  // capture (story and theme) is the one in the link.
  const openKey = (): Promise<string> => page.evaluate(() => decodeURIComponent(location.hash.slice(1)).split(':')[0]);
  const movedFrom = (key: string): Promise<unknown> =>
    page.waitForFunction((k) => decodeURIComponent(location.hash.slice(1)).split(':')[0] !== k, key);
  /** The story title as the CLI prints it: "UI/Button › Primary", where the page shows "UI / Button › Primary". */
  const asPrinted = (title: string): string => title.replace(/ \/ /g, '/');
  const progress = (t: string): Promise<unknown> => page.waitForFunction((want) => document.querySelector('#progress-text')?.textContent === want, t);
  /** Open the review page on a capture. (The page reads the link once, when it loads.) */
  const openAt = async (url: string, key: string): Promise<void> => {
    await page.goto('about:blank');
    await page.goto(`${url}#${key}`);
    await page.waitForFunction((k) => decodeURIComponent(location.hash.slice(1)).split(':')[0] === k && document.querySelector('#progress-text')?.textContent?.includes('decided'), key);
  };

  before(async () => {
    fs.mkdirSync(app, { recursive: true });
    fs.mkdirSync(isolated, { recursive: true });
    fs.copyFileSync(fixtureBuild, path.join(app, 'build.mjs'));
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(BASE, null, 2));
    fs.writeFileSync(path.join(repo, '.gitignore'), '.storydiff/\nstorybook-static/\n');
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    // Like a pre-commit hook: the working tree against the last commit.
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(HEAD, null, 2));
    browser = await chromium.launch();
    page = await browser.newPage();
  });
  after(async () => {
    for (const child of children) child.kill('SIGKILL');
    await browser?.close();
  });

  it('exits 0 at once when there is nothing to review', () => {
    git('stash', '-q');
    try {
      const r = ok(sync('--review'));
      assert.match(r.stdout, /Nothing to review/);
      assert.ok(!/127\.0\.0\.1/.test(r.stdout), r.stdout);
    } finally {
      git('stash', 'pop', '-q');
    }
  });

  it('keeps a normal report browser-only: Viewed, and no network requests', async () => {
    ok(sync());
    const requests: string[] = [];
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) requests.push(r.url());
    });
    await page.goto(`file://${path.join(app, '.storydiff', 'out', 'storydiff-report.html')}`);
    assert.equal(await text('#viewed span'), 'Viewed');
    assert.match(await text('#progress-text'), /^0 of 9 viewed$/);
    assert.match(await text('#progress-note'), /this browser only/);
    assert.equal(await page.locator('#reject-story').isHidden(), true, 'no Reject outside a review');
    assert.equal(await page.locator('#live-toggle').isHidden(), true, 'no Live toggle in a file report');
    assert.equal(await page.locator('iframe.live').count(), 0);
    await page.waitForTimeout(300);
    assert.deepEqual(requests, []);
    page.removeAllListeners('request');
  });

  it('moves on to the next undecided change after each approval, and exits 0 once all 9 are approved', async () => {
    const cli = await start('--review');
    assert.match(cli.out(), /Approvals are saved in .*approvals\.json/);
    assert.ok(cli.out().includes(approvalsFile()), 'prints the approvals file path');
    await page.goto(cli.url);
    const other = await browser.newPage();
    await other.goto(cli.url);

    assert.equal(await text('#viewed span'), 'Approve');
    assert.equal(await text('#reject-story span'), 'Reject');
    assert.equal(await page.locator('#reject').count(), 0, 'no global Reject button');
    assert.equal(await text('#progress-text'), '0 of 9 decided: 0 approved, 0 rejected');
    assert.match(await text('#progress-note'), /Decisions are saved on this computer\. When every change is approved the command that opened this report continues\. Otherwise press Submit review to send your decisions\./);
    assert.equal(await page.locator('#approve').isHidden(), true); // the CI comment footer
    assert.equal(await page.locator('#approve-all').isVisible(), true);
    await page.locator('#viewed').hover();
    await page.waitForFunction(() => document.querySelector('[role="tooltip"]')?.textContent?.includes('Approve this change'));

    const count = (n: number): Promise<unknown> =>
      page.waitForFunction((t) => document.querySelector('#progress-text')?.textContent === t, `${n} of 9 decided: ${n} approved, 0 rejected`);
    const seen: string[] = [await openKey()];
    for (let n = 1; n <= 8; n++) {
      await page.keyboard.press('v');
      await count(n);
      await movedFrom(seen[seen.length - 1]);
      seen.push(await openKey());
      if (n === 1) {
        // A row is a story, and the story is approved once all its themes are.
        assert.equal(await page.locator('.row[data-viewed]').count(), 0);
        await other.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '1 of 9 decided: 1 approved, 0 rejected'); // the other tab follows
      }
      if (n === 2) assert.match(await text('.row[data-viewed] .sub'), /^Approved · /);
    }
    assert.equal(new Set(seen).size, 9, 'every approval moved to a different, undecided change');
    await page.waitForTimeout(500);
    assert.equal(cli.running(), true, 'still waiting with one change left');

    await page.keyboard.press('v'); // the last one: nowhere left to go
    assert.equal(await cli.exited, 0, `${cli.out()}\n${cli.err()}`);
    assert.match(cli.out(), /All 9 changes approved/);
    const saved = JSON.parse(fs.readFileSync(approvalsFile(), 'utf8')) as { version: number; approved: Record<string, { key: string; at: string }>; lastRejected: unknown[] };
    assert.equal(saved.version, 1);
    assert.equal(Object.keys(saved.approved).length, 9);
    assert.deepEqual(saved.lastRejected, []);
    assert.ok(Object.values(saved.approved).every((a) => a.key && !Number.isNaN(Date.parse(a.at))));

    // The CLI is gone: the page says so and can no longer decide.
    await page.waitForSelector('#review-end');
    assert.equal(await text('#review-end-result'), 'All 9 changes approved');
    assert.match(await text('#review-end'), /You can close this tab and go back to your terminal\./);
    for (const gone of ['#approve-all', '#viewed', '#reject-story', '#submit-review', '#list']) assert.equal(await page.locator(gone).isVisible(), false, gone);
    assert.equal(await page.locator('#review-end button, #review-end a, #review-end input').count(), 0, 'nothing to press');
    await other.close();
  });

  it('passes straight away when the same pixels were approved before', () => {
    const r = ok(sync('--review'));
    assert.match(r.stdout, /All 9 changes were already approved/);
    assert.ok(!/127\.0\.0\.1/.test(r.stdout), 'no server was started');
  });

  it('clears the saved approvals on request', () => {
    const file = approvalsFile();
    assert.ok(fs.existsSync(file));
    assert.match(ok(sync('--clear-approvals')).stdout, /Cleared the approvals/);
    assert.ok(!fs.existsSync(file));
  });

  it('decides each theme of a story on its own: the row follows all of them, and the next change can be the other theme', async () => {
    const cli = await start('--review');
    // Button/Primary changed in both themes: two decisions for one row.
    await openAt(cli.url, 'button--primary__dark');
    const row = page.locator('.row[data-story="button--primary"]');
    const option = (theme: string): ReturnType<Page['locator']> => page.locator(`#theme-option-${theme}`);
    assert.equal(await page.locator('#themes').getAttribute('data-decision'), 'open', 'the other theme is still to decide');
    assert.equal(await option('light').getAttribute('data-decision'), 'open');
    await page.locator('#viewed').hover();
    await page.waitForFunction(() => document.querySelector('[role="tooltip"]')?.textContent?.includes('Dark theme only'));

    // Approving the dark one opens the light one of the same story; the row is not approved yet.
    await page.keyboard.press('v');
    await progress('1 of 9 decided: 1 approved, 0 rejected');
    assert.equal(await openKey(), 'button--primary__light');
    assert.equal(await page.locator('#themes').getAttribute('data-value'), 'light');
    assert.equal(await row.getAttribute('aria-current'), 'true');
    assert.equal(await row.getAttribute('data-viewed'), null);
    assert.doesNotMatch(await row.locator('.sub').innerText(), /Approved/);
    assert.equal(await text('#viewed span'), 'Approve', 'the buttons act on the capture on screen');
    assert.equal(await option('dark').getAttribute('data-decision'), null, 'dark is decided');
    assert.equal(await option('light').getAttribute('data-decision'), 'open');
    assert.equal(await page.locator('#themes').getAttribute('data-decision'), null);

    // Approving the light one approves the row, and moves on to the next story.
    await page.keyboard.press('v');
    await progress('2 of 9 decided: 2 approved, 0 rejected');
    assert.equal(await openKey(), 'card--default__dark', 'the next story (its themes in order)');
    assert.equal(await row.getAttribute('data-viewed'), '');
    assert.match(await row.locator('.sub').innerText(), /^Approved · dark \+ light · /);

    // One rejected theme makes the row rejected, while the other is still to decide.
    await page.keyboard.press('r');
    await page.keyboard.type('Too tall.');
    await page.keyboard.press('Control+Enter');
    await progress('3 of 9 decided: 2 approved, 1 rejected');
    assert.equal(await openKey(), 'card--default__light');
    const card = page.locator('.row[data-story="card--default"]');
    assert.equal(await card.getAttribute('data-rejected'), '');
    assert.equal(await card.getAttribute('data-viewed'), null);
    assert.match(await card.locator('.sub').innerText(), /^Rejected · /);
    assert.equal(await page.locator('#themes').getAttribute('data-decision'), 'rejected');
    assert.equal(await option('dark').getAttribute('data-decision'), 'rejected');
    assert.equal(await option('light').getAttribute('data-decision'), 'open');

    // N goes through every capture still to decide, also the themes a row does not show, and comes back.
    const undecided = new Set(['card--default__light', 'switch--on__dark', 'tooltip--new__dark', 'tooltip--new__light', 'legacy--old__dark', 'legacy--old__light']);
    const visited: string[] = [];
    for (let n = 0; n < undecided.size; n++) {
      const from = await openKey();
      await page.keyboard.press('n');
      await movedFrom(from);
      visited.push(await openKey());
    }
    assert.deepEqual(new Set(visited), undecided, visited.join(', '));
    assert.equal(visited[visited.length - 1], 'card--default__light', 'round to where it started');

    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished: 3 of 9 changes decided \(2 approved, 1 rejected, 6 not reviewed\)/);
    ok(sync('--clear-approvals'));
  });

  let rejectedStories: string[] = [];
  it('rejects changes one by one in a dialog, and waits for Submit before exiting 1 with the reasons', async () => {
    const cli = await start('--review');
    await page.goto(cli.url);
    const dialog = page.locator('#reject-dialog');

    // First story: Esc leaves it undecided, and focus returns to where it was.
    await page.locator('#reject-story').focus();
    await page.keyboard.press('Enter');
    assert.equal(await dialog.evaluate((d) => (d as HTMLDialogElement).open), true);
    assert.match(await text('#reject-title'), /^Reject /);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'reject-reason');
    assert.equal(await page.locator('#reject-withdraw').isHidden(), true);
    await page.keyboard.press('Escape');
    assert.equal(await dialog.evaluate((d) => (d as HTMLDialogElement).open), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'reject-story');
    assert.equal(await text('#progress-text'), '0 of 9 decided: 0 approved, 0 rejected');

    // Reject it with a multi-line reason (Ctrl+Enter submits): the next change opens.
    const first = `${asPrinted(await text('#story-title'))} (${await page.locator('#themes').getAttribute('data-value')})`;
    const firstKey = await openKey();
    await page.keyboard.press('r');
    await page.keyboard.type('The padding is too tight.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Check the left edge.');
    await page.keyboard.press('Control+Enter');
    await movedFrom(firstKey);
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '1 of 9 decided: 0 approved, 1 rejected');
    assert.match(await text('.row[data-rejected] .sub'), /^Rejected · /);

    // Second change: an empty reason is fine, via the button.
    const second = `${asPrinted(await text('#story-title'))} (${await page.locator('#themes').getAttribute('data-value')})`;
    const secondKey = await openKey();
    await page.locator('#reject-story').click();
    await page.locator('#reject-submit').click();
    await movedFrom(secondKey);
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '2 of 9 decided: 0 approved, 2 rejected');
    rejectedStories = [first, second];

    // Re-opening a rejected story shows its reason.
    await page.locator(`.row[data-rejected]`).first().click();
    assert.equal(await text('#reject-story span'), 'Rejected');
    await page.keyboard.press('r');
    assert.equal(await page.locator('#reject-reason').inputValue(), 'The padding is too tight.\nCheck the left edge.');
    assert.equal(await page.locator('#reject-withdraw').isVisible(), true);
    await page.keyboard.press('Escape');

    // Something is undecided: Submit asks first, and "Keep reviewing" goes back.
    await page.locator('#submit-review').click();
    assert.equal(await page.locator('#submit-dialog').evaluate((d) => (d as HTMLDialogElement).open), true);
    assert.equal(await text('#submit-title'), 'Submit review?');
    assert.equal(await text('#submit-text'), '7 changes are not reviewed yet. They will be reported as not reviewed.');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'submit-keep');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#submit-dialog').evaluate((d) => (d as HTMLDialogElement).open), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'submit-review', 'focus returns to the button');

    // Deciding the last undecided story, with rejections among them, does not end the review.
    await page.locator('#approve-all').click();
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '9 of 9 decided: 7 approved, 2 rejected');
    await page.waitForTimeout(500);
    assert.equal(cli.running(), true, 'waits for Submit');
    await page.locator('#submit-review').click(); // nothing undecided: no question
    assert.equal(await page.locator('#submit-dialog').evaluate((d) => (d as HTMLDialogElement).open), false);
    assert.equal(await cli.exited, 1, `${cli.out()}\n${cli.err()}`);
    const err = cli.err();
    assert.match(err, /storydiff: review submitted: 7 approved, 2 rejected\n/);
    assert.ok(err.includes(`✗ ${first}\n`) && err.includes(`✗ ${second}\n`), err);
    assert.match(err, /Rejected:\n  ✗ [^\n]+\n      The padding is too tight\.\n      Check the left edge\./);
    assert.match(err, /\(no reason given\)/);
    assert.ok(!err.includes('Not reviewed:'), 'an empty section is left out');
    assert.equal((err.match(/^  ✓ /gm) ?? []).length, 7);
    assert.match(err, /Fix the rejected changes and run again\. Approved changes stay approved; rejected and unreviewed ones are asked again\./);
    await page.waitForSelector('#review-end');
    assert.equal(await text('#review-end-result'), 'Review submitted: 7 approved, 2 rejected');
    assert.equal(await page.locator('#submit-review').isVisible(), false);

    const saved = JSON.parse(fs.readFileSync(approvalsFile(), 'utf8')) as {
      approved: Record<string, unknown>;
      lastRejected: { key: string; title: string; name: string; theme: string; reason: string; at: string }[];
    };
    assert.equal(Object.keys(saved.approved).length, 7);
    assert.equal(saved.lastRejected.length, 2);
    assert.ok(saved.lastRejected.every((r) => r.key && r.title && r.name && r.theme && Date.parse(r.at)));
    assert.deepEqual(saved.lastRejected.map((r) => r.reason).sort(), ['', 'The padding is too tight.\nCheck the left edge.']);
  });

  it('asks again only for the rejected stories, and exits 0 when they are approved', async () => {
    const cli = await start('--review');
    const file = JSON.parse(fs.readFileSync(approvalsFile(), 'utf8')) as { approved: Record<string, unknown>; lastRejected: unknown[] };
    assert.deepEqual(file.lastRejected, [], 'the last run\'s rejections are cleared when a run starts');
    assert.equal(Object.keys(file.approved).length, 7);
    await page.goto(cli.url);
    assert.equal(await text('#progress-text'), '7 of 9 decided: 7 approved, 0 rejected');
    await page.locator('#approve-all').click();
    assert.equal(await cli.exited, 0, `${cli.out()}\n${cli.err()}`);
    assert.match(cli.out(), /All 9 changes approved\n\nApproved:\n  ✓ /);
    assert.equal((cli.out().match(/^  ✓ /gm) ?? []).length, 9, 'lists the approvals on stdout');
    assert.deepEqual(JSON.parse(fs.readFileSync(approvalsFile(), 'utf8')).lastRejected, []);
  });

  it('prints one JSON object on stdout with --json, for a plain run and a review with a rejection', async () => {
    interface Json {
      version: number; base: string; report: string; reportJson: string; totals: Record<string, number>;
      changes: { key: string; title: string; name: string; theme: string; status: string; images: Record<string, string | undefined> }[];
      a11y?: { stories: number; violations: number; new: number; issues: { key: string; rule: string; isNew: boolean; targets: string[]; helpUrl: string }[] };
      review: { result: string; approved: string[]; rejected: { key: string; title: string; name: string; theme: string; reason: string }[]; notReviewed: string[] };
    }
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
    assert.ok(j.a11y && j.a11y.issues.length > 0 && j.a11y.issues.some((i) => i.isNew) && j.a11y.issues.every((i) => i.rule && i.helpUrl && i.targets.length));
    assert.deepEqual(j.review, { result: 'not-run', approved: [], rejected: [], notReviewed: [] });
    assert.equal(JSON.parse(ok(sync('--json', '--no-a11y')).stdout).a11y, undefined);

    ok(sync('--clear-approvals'));
    const cli = await start('--review', '--json');
    await page.goto(cli.url);
    await page.keyboard.press('r');
    await page.keyboard.type('Wrong color.');
    await page.keyboard.press('Control+Enter');
    await page.locator('#approve-all').click();
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '9 of 9 decided: 8 approved, 1 rejected');
    await page.locator('#submit-review').click();
    assert.equal(await cli.exited, 1);
    const r = JSON.parse(cli.out()) as Json;
    assert.equal(r.review.result, 'rejected');
    assert.equal(r.review.rejected.length, 1);
    assert.equal(r.review.rejected[0].reason, 'Wrong color.');
    assert.equal(r.review.approved.length, 8);
    assert.deepEqual(r.review.notReviewed, []);
    assert.ok(r.changes.some((c) => c.key === r.review.rejected[0].key));
    assert.match(cli.err(), /review submitted: 8 approved, 1 rejected/);
    ok(sync('--clear-approvals'));
  });

  it('serves the built Storybooks on a second port, and runs the stories live in the compare view', async () => {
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
    assert.equal(a.port, b.port);
    assert.match(a.pathname, /^\/head\/iframe\.html$/);
    assert.match(b.pathname, /^\/base\/iframe\.html$/);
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

    // In the stage as a snapshot is: at the recorded size, on the page background of the story's snapshot (a
    // frame from another origin can be neither measured nor read), under the Diff layer, in every mode.
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await openAt(cli.url, 'switch--on__dark');
    await page.waitForSelector('.pane iframe.layer-after.live');
    const bg = (n: number): Promise<string> => page.evaluate((i) => (document.querySelectorAll('.pane')[i] as HTMLElement).style.getPropertyValue('--story-bg'), n);
    await page.waitForFunction(() => [...document.querySelectorAll('.pane')].every((p) => (p as HTMLElement).style.getPropertyValue('--story-bg') === 'rgb(32, 32, 32)'));
    assert.deepEqual([await bg(0), await bg(1)], ['rgb(32, 32, 32)', 'rgb(32, 32, 32)']);
    assert.deepEqual(await page.locator('iframe.layer-after.live').evaluate((f) => [(f as HTMLElement).style.width, (f as HTMLElement).style.height]), [`${PAGE_WIDTH / SCALE}px`, '32px']); // the root spans the page
    assert.equal(await text('#zoom-value'), '100%');
    await page.waitForSelector('.canvas:has(iframe.layer-after.live) canvas.layer-diff[data-ready]');
    assert.equal(await page.locator('iframe.snapshot-probe').count(), 0, 'the hidden copy is gone once read');
    await page.keyboard.press('3'); // swipe: the new version, and its highlight, from the divider on
    await page.waitForSelector('.divider');
    assert.match(await page.locator('iframe.layer-after.live').evaluate((f) => (f as HTMLElement).style.clipPath), /^inset\(/);
    await page.keyboard.press('4'); // overlay
    assert.equal(await page.locator('iframe.layer-after.live').evaluate((f) => (f as HTMLElement).style.opacity), '0.5');
    await page.keyboard.press('2'); // 1 up
    assert.equal(await page.locator('iframe.layer-before.live').evaluate((f) => getComputedStyle(f).visibility), 'hidden');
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
    const get = (route: string, host?: string): Promise<{ status: number; type: string }> =>
      new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port: a.port, path: route, headers: host ? { host } : {} }, (res) => {
          res.resume();
          resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type']) });
        }).on('error', reject);
      });
    assert.deepEqual(await get('/head/iframe.html'), { status: 200, type: 'text/html; charset=utf-8' });
    assert.equal((await get('/base/index.json')).status, 200);
    assert.equal((await get('/head/iframe.html', 'evil.example')).status, 403);
    for (const bad of ['/head/../../package.json', '/head/%2e%2e/%2e%2e/package.json', '/head/..%2f..%2fpackage.json', '/head/', '/head', '/', '/other/iframe.html']) {
      const r = await get(bad);
      assert.ok(r.status === 403 || r.status === 404, `${bad} -> ${r.status}`);
    }
    assert.equal((await fetch(`${root}/head/iframe.html`, { method: 'POST' })).status, 405);
    assert.ok(fs.readdirSync(path.join(app, '.storydiff', 'cache')).some((d) => fs.existsSync(path.join(app, '.storydiff', 'cache', d, 'storybook', 'iframe.html'))), 'the base build is kept');

    // Live off: the static snapshots again, remembered.
    await page.locator('#live-toggle').click(); // (the key L works too, but the keyboard focus is in the story now)
    await page.waitForSelector('iframe.layer-after:not(.live)');
    assert.equal(await page.locator('iframe.live').count(), 0);
    assert.notEqual(await page.locator('iframe.layer-after').getAttribute('srcdoc'), null);
    assert.equal(await page.locator('#live-toggle').getAttribute('aria-pressed'), 'false');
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
    await page.goto(cli.url);
    await page.keyboard.press('r');
    await page.keyboard.type('The icon is cut off on the right.');
    await page.keyboard.press('Control+Enter');
    await page.locator('#approve-all').click();
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '9 of 9 decided: 8 approved, 1 rejected');
    await page.keyboard.press('v'); // the open story was approved: take it back
    await page.waitForFunction(() => document.querySelector('#progress-text')?.textContent === '8 of 9 decided: 7 approved, 1 rejected');
    await page.locator('#submit-review').click();
    assert.equal(await text('#submit-text'), '1 change is not reviewed yet. It will be reported as not reviewed.');
    await page.locator('#submit-yes').click();
    assert.equal(await cli.exited, 1);
    const err = cli.err();
    assert.match(err, /storydiff: review submitted: 7 approved, 1 rejected, 1 not reviewed\n\nRejected:\n  ✗ .+\n      The icon is cut off on the right\.\n\nNot reviewed:\n  \? .+\n\nApproved:\n(  ✓ .+\n){6}  ✓ .+\n\nFix the rejected/);
    await page.waitForSelector('#review-end');
    assert.equal(await text('#review-end-result'), 'Review submitted: 7 approved, 1 rejected, 1 not reviewed');
    console.log(`--- submitted review (stderr) ---\n${err}`);
  });

  it('refuses requests without the token or from another host', async () => {
    ok(sync('--clear-approvals'));
    const cli = await start('--review');
    const url = cli.url;
    const html = await (await fetch(url)).text();
    const token = html.match(/"review":\{"api":"\/api","token":"([0-9a-f]+)"\}/)![1];
    const looks = (JSON.parse(html.match(/<script type="application\/json" id="report-data">(.*?)<\/script>/s)![1]) as { items: { look?: string }[] }).items
      .map((i) => i.look)
      .filter((l): l is string => !!l);
    const decide = { look: looks[0], decision: 'approved' };
    assert.equal((await post(url, '/api/approve-all', {})).status, 403);
    assert.equal((await post(url, '/api/submit', {})).status, 403);
    assert.equal((await post(url, '/api/submit', { 'x-storydiff-token': token, host: 'evil.example' })).status, 403);
    assert.equal((await post(url, '/api/decide', {}, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': 'wrong' }, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token, host: 'evil.example' }, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token, origin: 'http://evil.example' }, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token }, { look: 'nope', decision: 'approved' })).status, 400);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token }, { look: looks[0], decision: 'maybe' })).status, 400);
    assert.equal((await post(url, '/api/reject', { 'x-storydiff-token': token })).status, 404);
    const foreign = await new Promise<number>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: new URL(url).port, path: '/api/state', headers: { host: 'evil.example' } }, (res) => resolve(res.statusCode ?? 0)).on('error', reject);
    });
    assert.equal(foreign, 403);
    const state = (await (await fetch(`${url}api/state`)).json()) as { approved: string[]; rejected: object; total: number; remaining: number };
    assert.deepEqual([state.approved.length, state.rejected, state.total, state.remaining], [0, {}, 9, 9]);
    assert.equal(cli.running(), true);

    // With the token a decision goes through, and a reason is capped at 2000 characters.
    const good = await post(url, '/api/decide', { 'x-storydiff-token': token }, { look: looks[0], decision: 'rejected', reason: 'x'.repeat(5000) });
    assert.equal(good.status, 200);
    assert.equal(Object.values((JSON.parse(good.body) as { rejected: Record<string, string> }).rejected)[0].length, 2000);
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished: 1 of 9 changes decided \(0 approved, 1 rejected, 8 not reviewed\)/);
    assert.match(cli.err(), /Rejected:\n  ✗ .* \(\w+\)\n      x{100}/, 'lists the rejections made so far');
    assert.match(cli.err(), /Not reviewed:\n  \? /);
  });

  it('gives up with exit 1 after --timeout, saying how far it got', async () => {
    const cli = await start('--review', '--timeout', '0.02');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished after 0\.02 minutes: 0 of 9 changes decided \(0 approved, 0 rejected, 9 not reviewed\)/);
  });

  it('exits 1 on SIGTERM', async () => {
    const cli = await start('--review');
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished: 0 of 9 changes decided \(0 approved, 0 rejected, 9 not reviewed\)/);
  });
});

describe('npm package', () => {
  it('builds a runnable dist/cli.mjs', () => {
    ok(run('npm', ['run', 'build'], root));
    const built = fs.readFileSync(path.join(root, 'dist', 'cli.mjs'), 'utf8');
    assert.ok(built.startsWith('#!/usr/bin/env node'));
    assert.ok(built.includes('./lib.mjs') && !built.includes('./lib.mts'));
    for (const asset of ['report.html', 'report.css', 'report.js']) assert.ok(fs.existsSync(path.join(root, 'dist', 'report', asset)), asset);
    assert.ok(fs.existsSync(path.join(root, 'dist', 'review.mjs')), 'review.mjs');
    assert.match(ok(run(process.execPath, [path.join(root, 'dist', 'cli.mjs'), '--help'], root)).stdout, /Usage: storydiff/);
  });

  it('stays on 0.x.x', () => {
    const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
    assert.match(version, /^0\.\d+\.\d+/);
  });
});
