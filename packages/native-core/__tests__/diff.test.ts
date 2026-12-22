import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ManifestEntry, Report } from '../scripts/lib.ts';
import { FLAVORS, type FlavorName } from '../scripts/platforms.ts';
import { runScript, tempDir, writeScenario } from './helpers.ts';

for (const name of Object.keys(FLAVORS) as FlavorName[]) {
  const flavor = FLAVORS[name];
  test(`diff.ts (${name}): every outcome, per platform`, () => {
    const dir = tempDir();
    writeScenario(path.join(dir, 'captures'), flavor.platforms);
    const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: name }, dir);
    assert.equal(res.code, 0, res.stderr);
    const report = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'report.json'), 'utf8')) as Report;
    const n = flavor.platforms.length;
    // Per platform and theme: Primary and Card changed; Ghost and Tiny unchanged; New added;
    // Old and Broken (failed in head, so not in the head manifest's files) removed.
    assert.deepEqual(report.totals, { changed: 4 * n, added: 2 * n, removed: 4 * n, unchanged: 4 * n });
    assert.equal(report.minPixels, 20);
    assert.equal(report.threshold, 0.03);

    for (const platform of flavor.platforms) {
      const item = (id: string, theme = 'light') => report.items.find((i) => i.platform === platform && i.id === id && i.theme === theme)!;
      const primary = item('button--primary');
      assert.equal(primary.status, 'changed');
      assert.equal(primary.diffPixels, 100);
      assert.equal(primary.sizeChanged, false);
      assert.equal(primary.key, `${platform}__button--primary__light`);
      assert.deepEqual(primary.images, {
        before: `${platform}__button--primary__light.before.png`,
        after: `${platform}__button--primary__light.after.png`,
        diff: `${platform}__button--primary__light.diff.png`,
      });
      for (const f of Object.values(primary.images!)) assert.ok(fs.existsSync(path.join(dir, 'out', f)), f);

      const card = item('card--default', 'dark');
      assert.equal(card.status, 'changed');
      assert.equal(card.sizeChanged, true);
      // The base is padded with transparent pixels to the head's 40×36: the new 40×6 strip differs.
      assert.equal(card.diffPixels, 240);

      assert.equal(item('chip--tiny').status, 'unchanged');
      assert.equal(item('chip--tiny').diffPixels, 4);
      assert.equal(item('badge--new').status, 'added');
      assert.deepEqual(item('badge--new').images, { after: `${platform}__badge--new__light.after.png` });
      assert.equal(item('badge--old').status, 'removed');
      assert.equal(item('broken--story').status, 'removed');
    }
    assert.match(res.stdout, new RegExp(`${flavor.platforms[0]} diff totals: `));
  });
}

test('diff.ts: MIN_DIFF_PIXELS decides what counts as changed', () => {
  const dir = tempDir();
  writeScenario(path.join(dir, 'captures'), ['ios']);
  const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'ios', MIN_DIFF_PIXELS: '4' }, dir);
  assert.equal(res.code, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'report.json'), 'utf8')) as Report;
  assert.equal(report.items.find((i) => i.id === 'chip--tiny')!.status, 'changed');
});

test("diff.ts: only the flavor's platforms are compared", () => {
  const dir = tempDir();
  writeScenario(path.join(dir, 'captures'), ['android']);
  const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'ios' }, dir);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /No platform captures in captures/);
});

test('diff.ts: usage and a missing flavor', () => {
  const dir = tempDir();
  assert.match(runScript('diff.ts', [], { STORYDIFF_FLAVOR: 'ios' }, dir).stderr, /Usage: diff.ts --captures <dir> --out <dir>/);
  writeScenario(path.join(dir, 'captures'), ['ios']);
  const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], {}, dir);
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /Set STORYDIFF_FLAVOR/);
});

test('diff.ts (react-native): accessibility results, and which issues are new', () => {
  const dir = tempDir();
  const captures = path.join(dir, 'captures');
  writeScenario(captures, ['ios']);
  const rule = (id: string, targets: string[]) => ({
    id,
    impact: 'serious',
    help: 'h',
    helpUrl: 'u',
    nodes: targets.map((t) => ({ target: [t], html: '', failureSummary: '' })),
  });
  // Primary had the close button's issue in the base; the head adds the caption's.
  const withA11y = (side: string, results: Record<string, ReturnType<typeof rule>[]>) => {
    const file = path.join(captures, 'ios', side, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as ManifestEntry[];
    for (const m of manifest) if (m.file) m.a11y = { violations: results[`${m.id}__${m.theme}`] ?? [], incomplete: [] };
    fs.writeFileSync(file, JSON.stringify(manifest));
  };
  withA11y('base', { 'button--primary__light': [rule('native-touchable-name', ['close'])] });
  withA11y('head', {
    'button--primary__light': [rule('native-touchable-name', ['close']), rule('native-text-contrast', ['caption'])],
    'badge--new__light': [rule('native-target-size', ['x'])],
  });
  const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'react-native' }, dir);
  assert.equal(res.code, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'report.json'), 'utf8')) as Report;
  const item = (id: string, theme = 'light') => report.items.find((i) => i.id === id && i.theme === theme)!;
  assert.deepEqual(item('button--primary').a11y!.newViolations, ['native-text-contrast']);
  assert.equal(item('button--primary').a11y!.newNodes, 1);
  assert.deepEqual(item('badge--new').a11y!.newViolations, ['native-target-size'], 'a new story: all new');
  assert.equal(item('badge--old').a11y!.violations.length, 0, "removed: the base's results");
  assert.deepEqual(report.a11yTotals, { stories: 2, violations: 3, new: 2 });
  // Without results in the manifests, the report has none either.
  const plain = tempDir();
  writeScenario(path.join(plain, 'captures'), ['ios']);
  assert.equal(runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'react-native' }, plain).code, 0);
  const without = JSON.parse(fs.readFileSync(path.join(plain, 'out', 'report.json'), 'utf8')) as Report;
  assert.equal(without.a11yTotals, undefined);
  assert.ok(without.items.every((i) => !i.a11y));
});
