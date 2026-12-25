// capture.ts and diff.ts on stories with an id that cannot be a file name, such as one that is not ASCII.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { safeId as nativeSafeId, storyKey as nativeStoryKey } from '../../native-core/scripts/story-key.ts';
import { safeId, storyKey } from '../src/lib.ts';
import { buildStorybook, corner, manifestOf, ok, reportOf, script, tempDir, type FixtureStory } from './helpers.ts';

const tmp = tempDir('storydiff-story-ids-');

describe('story ids that are not filename-safe', () => {
  const STORIES = [
    { id: 'ボタン--primary', title: 'UI/ボタン', name: 'Primary', width: 100, height: 20, color: '#ff0000' },
    { id: 'カード--primary', title: 'UI/カード', name: 'Primary', width: 100, height: 20, color: '#00ff00' },
    { id: 'button--primary', title: 'UI/Button', name: 'Primary', width: 100, height: 20, color: '#0000ff' },
    { id: `${'long-'.repeat(60)}-story`, title: 'UI/Long', name: 'Story', width: 100, height: 20, color: '#ffffff' },
  ] satisfies [FixtureStory, ...FixtureStory[]];

  it('keeps ids that are safe already, and tells apart the others', () => {
    assert.equal(safeId('button--primary'), 'button--primary');
    assert.equal(storyKey('button--primary', 'dark'), 'button--primary__dark');
    assert.equal(storyKey('button--primary', 'dark', 'iPhone 17'), 'button--primary__iPhone-17__dark');
    assert.notEqual(safeId('ボタン--primary'), safeId('カード--primary'));
    assert.equal(safeId('ボタン--primary'), safeId('ボタン--primary'));
    assert.match(safeId('ボタン--primary'), /^-----primary_[0-9a-f]{8}$/);
    const long = 'a'.repeat(200);
    assert.equal(safeId(long), long);
    assert.match(safeId(`${long}b`), /^a{180}_[0-9a-f]{8}$/);
    assert.notEqual(safeId(`${long}b`), safeId(`${long}c`));
  });

  it('names them the same in native-core, which has its own copy of safeId()', () => {
    // The React Native capture and the native diff name files with the copy, the CLI's diff with this one.
    const ids = [
      'button--primary',
      'Button--Primary',
      'BUTTON--primary',
      'v1.0_beta--a-b',
      'ボタン--primary',
      'カード--primary',
      '按钮--默认',
      '🙂--primary',
      '👩‍👩‍👧--family',
      'é--composed',
      'e\u0301--decomposed',
      'ui/button--primary',
      '../up--one',
      'with space--a b',
      `${'long-'.repeat(60)}--name`,
      `${'ボ'.repeat(300)}--name`,
      '',
    ];
    for (const id of ids) {
      assert.equal(nativeSafeId(id), safeId(id), id);
      for (const theme of ['light', 'dark']) assert.equal(nativeStoryKey('ios', id, theme), `ios__${storyKey(id, theme)}`, id);
    }
    assert.equal(new Set(ids.map(nativeSafeId)).size, ids.length, 'and no two share a name');
  });

  it('captures each into a file of its own, and reports each under a key of its own', () => {
    const dir = path.join(tmp, 'unicode');
    buildStorybook(dir, STORIES);
    const shots = path.join(dir, 'shots');
    ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--themes', 'light', '--no-a11y'], dir));
    const manifest = manifestOf(shots);
    assert.equal(new Set(manifest.map((m) => m.file)).size, 4);
    assert.equal(manifest.find((m) => m.id === 'button--primary')!.file, 'button--primary__light.png');
    const colors = Object.fromEntries(manifest.map((m) => [m.id, corner(path.join(shots, m.file!))]));
    delete colors[STORIES[3].id];
    assert.deepEqual(colors, { 'ボタン--primary': [255, 0, 0], 'カード--primary': [0, 255, 0], 'button--primary': [0, 0, 255] });

    const out = path.join(dir, 'out');
    ok(script('diff.ts', ['--base', shots, '--head', shots, '--out', out], dir));
    const report = reportOf(out);
    assert.deepEqual(report.totals, { changed: 0, added: 0, removed: 0, unchanged: 4 });
    const keys = report.items.map((i) => i.key);
    assert.equal(new Set(keys).size, 4);
    assert.ok(keys.includes('button--primary__light'));
    // The report groups a story's themes by stripping `__<theme>` from its key.
    assert.ok(report.items.every((i) => i.key === `${safeId(i.id)}__light`));
  });
});
