// capture.ts and diff.ts on stories that the shared fixture does not have: ids that are not ASCII.
//
//   npm test        (needs Chromium: npx playwright install chromium)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { readPng, safeId, storyKey, type ManifestEntry, type Report } from '../src/lib.ts';
import { buildStorybook, ok, script, tempDir, type FixtureStory } from './helpers.ts';

const tmp = tempDir('storydiff-capture-');
const manifestOf = (dir: string): ManifestEntry[] =>
  JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as ManifestEntry[];
const reportOf = (dir: string): Report => JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8')) as Report;
const corner = (file: string): number[] => [...readPng(file).data.subarray(0, 3)];

describe('story ids that are not filename-safe', () => {
  const STORIES: FixtureStory[] = [
    { id: 'ボタン--primary', title: 'UI/ボタン', name: 'Primary', width: 100, height: 20, color: '#ff0000' },
    { id: 'カード--primary', title: 'UI/カード', name: 'Primary', width: 100, height: 20, color: '#00ff00' },
    { id: 'button--primary', title: 'UI/Button', name: 'Primary', width: 100, height: 20, color: '#0000ff' },
  ];

  it('keeps ids that are safe already, and tells apart the others', () => {
    assert.equal(safeId('button--primary'), 'button--primary');
    assert.equal(storyKey('button--primary', 'dark'), 'button--primary__dark');
    assert.notEqual(safeId('ボタン--primary'), safeId('カード--primary'));
    assert.equal(safeId('ボタン--primary'), safeId('ボタン--primary'));
    assert.match(safeId('ボタン--primary'), /^-----primary_[0-9a-f]{8}$/);
  });

  it('captures each into a file of its own, and reports each under a key of its own', () => {
    const dir = path.join(tmp, 'unicode');
    buildStorybook(dir, STORIES);
    const shots = path.join(dir, 'shots');
    ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--themes', 'light', '--no-a11y'], dir));
    const manifest = manifestOf(shots);
    assert.equal(new Set(manifest.map((m) => m.file)).size, 3);
    assert.equal(manifest.find((m) => m.id === 'button--primary')!.file, 'button--primary__light.png');
    const colors = Object.fromEntries(manifest.map((m) => [m.id, corner(path.join(shots, m.file!))]));
    assert.deepEqual(colors, { 'ボタン--primary': [255, 0, 0], 'カード--primary': [0, 255, 0], 'button--primary': [0, 0, 255] });

    const out = path.join(dir, 'out');
    ok(script('diff.ts', ['--base', shots, '--head', shots, '--out', out], dir));
    const report = reportOf(out);
    assert.deepEqual(report.totals, { changed: 0, added: 0, removed: 0, unchanged: 3 });
    const keys = report.items.map((i) => i.key);
    assert.equal(new Set(keys).size, 3);
    assert.ok(keys.includes('button--primary__light'));
    // The report groups a story's themes by stripping `__<theme>` from its key.
    assert.ok(report.items.every((i) => i.key === `${safeId(i.id)}__light`));
  });
});
