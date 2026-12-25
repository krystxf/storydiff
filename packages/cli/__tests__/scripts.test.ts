/* oxlint-disable typescript/no-unsafe-type-assertion */
// The scripts the GitHub Action runs, on a fixture Storybook with known components: capture
// (Chromium screenshots, snapshots, accessibility), diff, the data in the HTML report, and the PR
// comment and status (dry run). The tests share one captured result and compare it with exact
// expected values. The report in a browser is viewer-*.test.ts.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import { PNG } from 'pngjs';
import sharp from 'sharp';

import type { ManifestEntry, Snapshot, Report, ReportItem } from '../src/report.ts';
import {
  BASE,
  PAGE_WIDTH,
  PR_ENV,
  SCALE,
  buildStorybook,
  captureAndDiff,
  manifestOf,
  ok,
  readJson,
  readPng,
  reportOf,
  root,
  run,
  script,
  tempDir,
  type Result,
} from './helpers.ts';

const tmp = tempDir('storydiff-scripts-');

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
    captureAndDiff(work, out);
    report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')) as Report;
  });

  it('captures every story in every theme, except docs and ignored names', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(work, 'shots-base', 'manifest.json'), 'utf8')) as ManifestEntry[];
    const captured = manifest.map((m) => `${m.id}__${m.theme}`).sort();
    const expected = BASE.filter((s) => s.name !== 'All Variants')
      .flatMap((s) => [`${s.id}__dark`, `${s.id}__light`])
      .sort();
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
      const snap = JSON.parse(fs.readFileSync(path.join(work, 'shots-base', m.snapshot), 'utf8')) as Snapshot;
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
    assert.deepEqual(i.snapshots, {
      before: 'button--primary__light.before.snapshot.json',
      after: 'button--primary__light.after.snapshot.json',
    });
    for (const file of Object.values(i.snapshots)) assert.ok(fs.existsSync(path.join(out, file)), file);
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

  it('stops for a screenshot that is empty or cut short, even when it is the same on both sides', () => {
    const dir = path.join(work, 'shots-damaged');
    fs.mkdirSync(dir);
    fs.writeFileSync(
      path.join(dir, 'manifest.json'),
      JSON.stringify([{ id: 'button--ghost', title: 'UI/Button', name: 'Ghost', theme: 'light', file: 'ghost.png' }]),
    );
    const whole = fs.readFileSync(path.join(work, 'shots-base', 'button--ghost__light.png'));
    for (const [size, status] of [
      [whole.length, 0],
      [whole.length - 1, 1],
      [0, 1],
    ]) {
      fs.writeFileSync(path.join(dir, 'ghost.png'), whole.subarray(0, size));
      const r = script('diff.ts', ['--base', dir, '--head', dir, '--out', path.join(work, 'out-damaged')], work);
      assert.equal(r.status, status, `${size} bytes\n${r.stdout}\n${r.stderr}`);
    }
  });

  it('carries the head snapshot, and no images, for every unchanged story', () => {
    const same = report.items.filter((i) => i.status === 'unchanged');
    assert.equal(same.length, 5);
    for (const i of same) {
      assert.equal(i.images, undefined, i.key);
      assert.deepEqual(i.snapshots, { after: `${i.key}.after.snapshot.json` }, i.key);
      assert.ok(fs.existsSync(path.join(out, i.snapshots.after)), i.key);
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
    ok(
      script('diff.ts', ['--base', path.join(work, 'shots-base'), '--head', path.join(work, 'shots-head'), '--out', strict], work, {
        MIN_DIFF_PIXELS: '10',
      }),
    );
    const strictReport = JSON.parse(fs.readFileSync(path.join(strict, 'report.json'), 'utf8')) as Report;
    assert.equal(strictReport.items.find((i) => i.id === 'badge--tiny' && i.theme === 'light')!.status, 'changed');
    assert.equal(strictReport.totals.changed, 7);
  });

  it('reports every differing pixel with MIN_DIFF_PIXELS=0, and no story without one', () => {
    const zero = path.join(work, 'out-zero');
    ok(
      script('diff.ts', ['--base', path.join(work, 'shots-base'), '--head', path.join(work, 'shots-head'), '--out', zero], work, {
        MIN_DIFF_PIXELS: '0',
      }),
    );
    const zeroReport = readJson<Report>(path.join(zero, 'report.json'));
    const status = (id: string): string | undefined => zeroReport.items.find((i) => i.id === id && i.theme === 'light')?.status;
    assert.equal(status('badge--tiny'), 'changed'); // 16 pixels
    assert.equal(status('button--ghost'), 'unchanged'); // 0 pixels
    assert.equal(zeroReport.totals.changed, 7);
  });

  it('takes an empty MIN_DIFF_PIXELS or PIXELMATCH_THRESHOLD (a blank action input) as the default', () => {
    const blank = path.join(work, 'out-blank');
    ok(
      script('diff.ts', ['--base', path.join(work, 'shots-base'), '--head', path.join(work, 'shots-head'), '--out', blank], work, {
        MIN_DIFF_PIXELS: '',
        PIXELMATCH_THRESHOLD: ' ',
      }),
    );
    const blankReport = readJson<Report>(path.join(blank, 'report.json'));
    assert.deepEqual(blankReport.totals, report.totals);
    assert.deepEqual([blankReport.minPixels, blankReport.threshold], [20, 0.1]);
  });

  it('tells near colors apart at the default threshold as pixelmatch 8 does', () => {
    const dir = path.join(work, 'near-colors');
    const pairs = [
      ['#ffffff', '#e5e5e5', 'unchanged'],
      ['#ef4444', '#dc2626', 'unchanged'],
      ['#1d4ed8', '#1e40af', 'changed'],
    ] as const;
    for (const side of ['base', 'head']) {
      fs.mkdirSync(path.join(dir, side), { recursive: true });
      const manifest = pairs.map(([before, after]) => {
        const image = new PNG({ width: 20, height: 20 });
        image.data.fill(Buffer.from(`${(side === 'base' ? before : after).slice(1)}ff`, 'hex'));
        const id = before.slice(1);
        fs.writeFileSync(path.join(dir, side, `${id}.png`), PNG.sync.write(image));
        return { id, title: 'Box', name: id, theme: 'light', file: `${id}.png` };
      });
      fs.writeFileSync(path.join(dir, side, 'manifest.json'), JSON.stringify(manifest));
    }
    ok(script('diff.ts', ['--base', 'base', '--head', 'head', '--out', 'out'], dir));
    const { items } = readJson<Report>(path.join(dir, 'out', 'report.json'));
    for (const [before, after, status] of pairs)
      assert.equal(items.find((i) => i.id === before.slice(1))?.status, status, `${before} to ${after}`);
  });

  it('stops for a MIN_DIFF_PIXELS or PIXELMATCH_THRESHOLD that is not a number in range', () => {
    const diff = (env: NodeJS.ProcessEnv): Result =>
      script(
        'diff.ts',
        ['--base', path.join(work, 'shots-base'), '--head', path.join(work, 'shots-head'), '--out', path.join(work, 'out-bad')],
        work,
        env,
      );
    for (const bad of ['abc', '1.5', '-1', '20px']) {
      const r = diff({ MIN_DIFF_PIXELS: bad });
      assert.equal(r.status, 1, bad);
      assert.ok(r.stderr.includes(`min-diff-pixels must be a whole number of pixels, 0 or more (got "${bad}")`), r.stderr);
    }
    for (const bad of ['abc', '2', '-0.1', 'NaN', '0x1']) {
      const r = diff({ PIXELMATCH_THRESHOLD: bad });
      assert.equal(r.status, 1, bad);
      assert.ok(r.stderr.includes(`pixelmatch-threshold must be a number from 0 to 1 (got "${bad}")`), r.stderr);
    }
    for (const good of ['0', '1', '.5', '0.25']) ok(diff({ PIXELMATCH_THRESHOLD: good }));
  });

  it('stops for a theme name that cannot go into a file name', () => {
    const r = script(
      'capture.ts',
      ['--static', path.join(work, 'base', 'storybook-static'), '--out', path.join(work, 'shots-bad-theme'), '--themes', 'high contrast'],
      work,
    );
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes('theme "high contrast" cannot be used'), r.stderr);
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

  it('stops when the head has no story, and not when only the base has none', () => {
    const empty = path.join(work, 'shots-none');
    fs.mkdirSync(empty);
    fs.writeFileSync(path.join(empty, 'manifest.json'), '[]');
    const diff = (base: string, head: string) =>
      script('diff.ts', ['--base', base, '--head', head, '--out', path.join(work, 'out-none')], work);
    for (const base of ['shots-base', empty]) {
      const r = diff(base, empty);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /No stories found in the pull request/);
    }
    ok(diff(empty, 'shots-head'));
  });

  describe('accessibility', () => {
    const rules = (i: ReportItem): string[] => (i.a11y?.violations ?? []).map((r) => r.id);

    it('records axe results on the manifest, trimmed to what the report shows', () => {
      const manifest = JSON.parse(fs.readFileSync(path.join(work, 'shots-head', 'manifest.json'), 'utf8')) as ManifestEntry[];
      const card = manifest.find((m) => m.id === 'card--default' && m.theme === 'light')!;
      assert.deepEqual(
        card.a11y!.violations.map((r) => r.id),
        ['image-alt'],
      );
      const [rule] = card.a11y!.violations;
      assert.equal(rule?.impact, 'critical');
      assert.match(rule?.helpUrl, /^https:\/\/dequeuniversity\.com\/rules\/axe\//);
      const [element, ...others] = rule?.nodes ?? [];
      assert.equal(others.length, 0);
      assert.deepEqual(element?.target, ['#a11y-img']);
      assert.ok(element.html.startsWith('<img') && element.failureSummary.length > 0);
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

    it('compares every element of a rule, also those after the 20 that it stores', () => {
      const dir = path.join(work, 'many');
      const image = (id: string) => `<img id="${id}" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">`;
      const images = Array.from({ length: 24 }, (_, i) => image(`image-${i}`));
      const inShadow = `<div id="host"><template shadowrootmode="open">${image('inner')}</template></div>`;
      const story = { id: 'gallery--default', title: 'Gallery', name: 'Default', width: 1, height: 1, color: '#fff' };
      // The head fixes the first of 25, so the 21st is among its first 20.
      for (const [side, shown] of [
        ['base', images],
        ['head', images.slice(1)],
      ] as const) {
        buildStorybook(path.join(dir, side), [story]);
        const built = path.join(dir, side, 'storybook-static');
        fs.writeFileSync(
          path.join(built, 'iframe.html'),
          `<!doctype html><body><div id="storybook-root">${shown.join('')}${inShadow}</div></body>`,
        );
        ok(script('capture.ts', ['--static', built, '--out', path.join(dir, `shots-${side}`), '--themes', 'light'], dir));
      }
      const [rule] = manifestOf(path.join(dir, 'shots-base'))[0]?.a11y?.violations ?? [];
      assert.equal(rule?.nodes.length, 20);
      assert.equal(rule.allTargets?.length, 25);
      assert.deepEqual(rule.allTargets.at(-1), [['#host', '#inner']]); // a shadow root
      ok(script('diff.ts', ['--base', 'shots-base', '--head', 'shots-head', '--out', 'out'], dir));
      assert.deepEqual(reportOf(path.join(dir, 'out')).a11yTotals, { stories: 1, violations: 24, new: 0 });
    });

    it('leaves it out with --no-a11y or STORYDIFF_A11Y=false', () => {
      for (const [name, args, env] of [
        ['flag', ['--no-a11y'], {}],
        ['env', [], { STORYDIFF_A11Y: 'false' }],
      ] as const) {
        const dir = path.join(work, `shots-${name}`);
        ok(
          script(
            'capture.ts',
            ['--static', path.join(work, 'head', 'storybook-static'), '--out', dir, '--themes', 'light', ...args],
            work,
            env,
          ),
        );
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as ManifestEntry[];
        assert.ok(manifest.length > 0 && manifest.every((m) => m.a11y === undefined), name);
      }
      const diffed = path.join(work, 'out-no-a11y');
      ok(script('diff.ts', ['--base', path.join(work, 'shots-flag'), '--head', path.join(work, 'shots-env'), '--out', diffed], work));
      const none = JSON.parse(fs.readFileSync(path.join(diffed, 'report.json'), 'utf8')) as Report;
      assert.equal(none.a11yTotals, undefined);
      assert.ok(none.items.every((i) => i.a11y === undefined));
    });
  });

  it('never reports an ignored story', () => {
    assert.ok(!report.items.some((i) => i.id === 'button--all-variants'));
  });

  describe('HTML report', () => {
    type ReportData = {
      meta: { prUrl: string; prLabel: string; sha: string; label: string; approvals: boolean };
      styles: Record<string, string>;
      items: {
        key: string;
        look?: string;
        title: string;
        name: string;
        status: string;
        images?: Record<string, { src: string; w: number; h: number } | undefined>;
        snapshots?: Record<string, { css: string[]; html: string; w: number; h: number } | undefined>;
        a11y?: { violations: { id: string }[]; newViolations: string[] };
      }[];
      a11yTotals?: { stories: number; violations: number; new: number };
    };
    const file = path.join(out, 'storydiff-report.html');
    const dataOf = (html: string): ReportData =>
      JSON.parse(html.match(/<script type="application\/json" id="report-data">(.*?)<\/script>/s)?.[1] ?? '') as ReportData;
    let html: string;
    let data: ReportData;

    before(() => {
      ok(script('html-report.ts', ['--report', path.join(out, 'report.json')], work, PR_ENV));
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
        const [type, base64 = ''] = item.images![which]!.src.match(/^data:image\/(\w+);base64,(.*)$/)!.slice(1);
        const embedded = Buffer.from(base64, 'base64');
        assert.equal(type, 'webp', which);
        assert.match(source.images![which]!, /\.png$/);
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

    it('has the look that the approval check recorded', () => {
      const dir = path.join(work, 'recorded');
      fs.cpSync(out, dir, { recursive: true });
      const recorded = path.join(dir, 'report.json');
      ok(script('evaluate.ts', ['--record-looks'], work, { REPORT: recorded }));
      ok(script('html-report.ts', ['--report', recorded], work, PR_ENV));
      const looksOf = (items: readonly { key: string; status: string; look?: string }[]) =>
        items.filter((i) => i.status === 'changed').map((i) => [i.key, i.look]);
      const { items } = JSON.parse(fs.readFileSync(recorded, 'utf8')) as Report;
      assert.equal(looksOf(items).filter(([, look]) => look).length, 5);
      assert.deepEqual(looksOf(dataOf(fs.readFileSync(path.join(dir, 'storydiff-report.html'), 'utf8')).items), looksOf(items));
    });

    it('embeds the accessibility results as they are', () => {
      assert.deepEqual(data.a11yTotals, { stories: 6, violations: 6, new: 4 });
      const card = data.items.find((i) => i.key === 'card--default__dark')!;
      assert.deepEqual(
        card.a11y!.violations.map((r) => r.id),
        ['image-alt'],
      );
      assert.deepEqual(card.a11y!.newViolations, ['image-alt']);
    });

    it('is one self-contained file, apart from the wordmark font', () => {
      const withoutFont = html.replace(/<link rel="(preconnect|stylesheet)" href="https:\/\/fonts\.(googleapis|gstatic)\.com[^>]*>/g, '');
      assert.equal(html.length - withoutFont.length > 0, true, 'the font links are there');
      assert.doesNotMatch(withoutFont, /<(img|script|link)[^>]+(src|href)="(?!data:)/);
      assert.doesNotMatch(html, /__(TITLE|CSS|JS|DATA)__/);
      assert.doesNotMatch(html, /@import|url\(\s*['"]?https?:/);
    });

    it('keeps story names from breaking out of the page', () => {
      assert.ok(data.items.some((i) => i.name === 'New <b>&'));
      assert.ok(!html.includes('New <b>&'));
    });

    it('knows the pull request', () => {
      assert.deepEqual(
        { ...data.meta, generated: undefined, scale: undefined },
        {
          label: '',
          prLabel: 'acme/app #7',
          prUrl: 'https://github.com/acme/app/pull/7',
          sha: 'abcdef1',
          generated: undefined,
          scale: undefined,
        },
      );
    });

    it('has the label of a local run', () => {
      const local = path.join(work, 'local.html');
      ok(
        script('html-report.ts', ['--report', path.join(out, 'report.json'), '--out', local], work, {
          GITHUB_REPOSITORY: '',
          PR_NUMBER: '',
          HEAD_SHA: '',
          STORYDIFF_LABEL: 'working tree vs main',
        }),
      );
      const { meta } = dataOf(fs.readFileSync(local, 'utf8'));
      assert.equal(meta.label, 'working tree vs main');
    });

    it('has few files open at once, however many stories changed', { skip: process.platform === 'win32' }, () => {
      const report = readJson<Report>(path.join(out, 'report.json'));
      const card = report.items.find((i) => i.key === 'card--default__light')!;
      const items = Array.from({ length: 300 }, (_, i) => ({ ...card, key: `${card.key}-${i}` }));
      const [json, many] = [path.join(out, 'many.json'), path.join(work, 'many.html')];
      fs.writeFileSync(json, JSON.stringify({ ...report, items }));
      const limited = ['-c', 'ulimit -n 128 && exec "$@"', 'sh', process.execPath, path.join(root, 'src', 'html-report.ts')];
      ok(run('sh', [...limited, '--report', json, '--out', many], work, PR_ENV));
      assert.equal(dataOf(fs.readFileSync(many, 'utf8')).items.length, items.length);
    });

    it('embeds the same images when it runs again on the WebP files of a local run', () => {
      const images = ['once.html', 'twice.html'].map((name) => {
        const local = path.join(work, name);
        ok(script('html-report.ts', ['--report', path.join(out, 'report.json'), '--out', local], work, { PR_NUMBER: '' }));
        return dataOf(fs.readFileSync(local, 'utf8')).items.map((i) => i.images);
      });
      const saved = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')) as Report;
      assert.match(saved.items.find((i) => i.key === 'card--default__light')!.images!.after!, /\.webp$/);
      assert.deepEqual(images[1], images[0]);
      assert.deepEqual(
        images[0],
        data.items.map((i) => i.images), // as on the pull request
      );
    });
  });

  describe('PR comment and status (dry run)', () => {
    const evaluate = (from = path.join(out, 'report.json')): string =>
      ok(
        script('evaluate.ts', [], work, {
          REPORT: from,
          DRY_RUN: '1',
          GITHUB_TOKEN: 'x',
          GITHUB_REPOSITORY: 'acme/app',
          PR_NUMBER: '7',
          HEAD_SHA: 'abcdef1234567890',
        }),
      ).stdout;

    it('waits until the changes are approved', () => {
      const body = evaluate();
      assert.match(body, /> \[!WARNING\]\n> \*\*3 stories need approval: they look different\.\*\*/);
      assert.match(body, /1 new story · 1 removed · .* · `abcdef1`\n/);
      assert.match(body, /status=pending · 3 stories need approval/);
    });

    it('counts the accessibility issues, and does not let it change the status', () => {
      const body = evaluate();
      assert.match(body, /> 4 new accessibility issues · /);
      const quiet = path.join(work, 'no-a11y.json');
      fs.writeFileSync(quiet, JSON.stringify({ ...report, a11yTotals: undefined }));
      const plain = evaluate(quiet);
      assert.ok(!plain.includes('Accessibility'));
      assert.match(plain, /status=pending · 3 stories need approval/);
    });

    it('never blocks on added or removed stories alone', () => {
      const only = path.join(work, 'added-removed.json');
      const items = report.items.filter((i) => i.status !== 'changed');
      fs.writeFileSync(only, JSON.stringify({ ...report, items, totals: { ...report.totals, changed: 0 } }));
      const body = evaluate(only);
      assert.match(body, /status=success · Nothing needs approval/);
    });
  });
});
