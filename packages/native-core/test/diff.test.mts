import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Report } from '../scripts/lib.mts';
import { FLAVORS, type FlavorName } from '../scripts/platforms.mts';
import { runScript, tempDir, writeScenario } from './helpers.mts';

for (const name of Object.keys(FLAVORS) as FlavorName[]) {
  const flavor = FLAVORS[name];
  test(`diff.mts (${name}): every outcome, per platform`, () => {
    const dir = tempDir();
    writeScenario(path.join(dir, 'captures'), flavor.platforms);
    const res = runScript('diff.mts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: name }, dir);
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

test('diff.mts: MIN_DIFF_PIXELS decides what counts as changed', () => {
  const dir = tempDir();
  writeScenario(path.join(dir, 'captures'), ['ios']);
  const res = runScript('diff.mts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'ios', MIN_DIFF_PIXELS: '4' }, dir);
  assert.equal(res.code, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'report.json'), 'utf8')) as Report;
  assert.equal(report.items.find((i) => i.id === 'chip--tiny')!.status, 'changed');
});

test('diff.mts: only the flavor\'s platforms are compared', () => {
  const dir = tempDir();
  writeScenario(path.join(dir, 'captures'), ['android']);
  const res = runScript('diff.mts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'ios' }, dir);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /No platform captures in captures/);
});

test('diff.mts: usage and a missing flavor', () => {
  const dir = tempDir();
  assert.match(runScript('diff.mts', [], { STORYDIFF_FLAVOR: 'ios' }, dir).stderr, /Usage: diff.mts --captures <dir> --out <dir>/);
  writeScenario(path.join(dir, 'captures'), ['ios']);
  const res = runScript('diff.mts', ['--captures', 'captures', '--out', 'out'], {}, dir);
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /Set STORYDIFF_FLAVOR/);
});
