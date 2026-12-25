// That a picture depends on the story alone: not on the ones that capture.ts takes before it, the date or chance.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { buildStorybook, corner, manifestOf, ok, readPng, script, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-capture-isolation-');

describe('a story that saves something in the browser', () => {
  it('does not change the ones after it', () => {
    const dir = path.join(tmp, 'saves');
    const box = { title: 'Box', width: 100, height: 20, color: '#ff0000', saves: true };
    buildStorybook(dir, [
      { ...box, id: 'saves--one', name: 'One' },
      { ...box, id: 'saves--two', name: 'Two' },
    ]);
    const shots = path.join(dir, 'shots');
    ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y', '--concurrency', '1'], dir));
    for (const { id, file } of manifestOf(shots)) assert.deepEqual(corner(path.join(shots, file ?? '')), [255, 0, 0], id);
  });
});

describe('a story that shows the date and something random', () => {
  it('is the same in every capture, whatever the time zone of the machine', () => {
    const dir = path.join(tmp, 'drifts');
    const box = { title: 'Box', width: 100, height: 20, color: '#ff0000', drifts: true };
    buildStorybook(dir, [
      { ...box, id: 'drifts--one', name: 'One' },
      { ...box, id: 'drifts--two', name: 'Two' },
    ]);
    const shots = path.join(dir, 'shots');
    const args = ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y'];
    ok(script('capture.ts', args, dir, { TZ: 'America/New_York' }));
    const [one, two] = ['one', 'two'].map((name) => path.join(shots, `drifts--${name}__light.png`));
    assert.ok(one && two);
    assert.deepEqual(corner(one), [255, 0, 0]);
    assert.ok(readPng(one).data.equals(readPng(two).data));
  });
});

describe('a story that extends Date, or uses what else the browser has for time, or sets a cookie that expires', () => {
  it('finds it as in any page', () => {
    const dir = path.join(tmp, 'time');
    const box = { title: 'Box', width: 100, height: 20, color: '#ff0000' };
    buildStorybook(dir, [
      { ...box, id: 'time--extends', name: 'Extends', extendsDate: true },
      { ...box, id: 'time--timers', name: 'Timers', timers: true },
      { ...box, id: 'time--cookie', name: 'Cookie', setsCookie: true },
    ]);
    const shots = path.join(dir, 'shots');
    ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y'], dir));
    for (const { id, file } of manifestOf(shots)) assert.deepEqual(corner(path.join(shots, file ?? '')), [255, 0, 0], id);
  });
});

describe('a story taller than the window', () => {
  it('does not change how the next one is drawn', () => {
    const dir = path.join(tmp, 'tall');
    const box = { title: 'Text', width: 400, height: 20, color: '#ffffff', text: 'The quick brown fox jumps over the lazy dog' };
    buildStorybook(dir, [
      { ...box, id: 'text--before', name: 'Before' },
      { ...box, id: 'page--tall', name: 'Tall', height: 2000 },
      { ...box, id: 'text--after', name: 'After' },
      // Its root has no height: the whole page is captured.
      { ...box, id: 'page--absolute', name: 'Absolute', height: 0, text: '', child: 'position:absolute;top:0;width:9px;height:2500px' },
      { ...box, id: 'text--last', name: 'Last' },
    ]);
    const shots = path.join(dir, 'shots');
    const args = ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--themes', 'light', '--no-a11y', '--concurrency', '1'];
    ok(script('capture.ts', args, dir));
    const [first, ...others] = ['before', 'after', 'last'].map((name) => readPng(path.join(shots, `text--${name}__light.png`)));
    assert.ok(readPng(path.join(shots, 'page--absolute__light.png')).height >= 2 * 2500);
    assert.deepEqual(
      others.map((other) => first?.data.equals(other.data)),
      [true, true],
    );
  });
});
