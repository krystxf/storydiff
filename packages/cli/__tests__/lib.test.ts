// The functions of lib.ts for file names, theme names and image sizes.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PNG } from 'pngjs';

import { pad, safe, themesProblem } from '../src/lib.ts';

describe('lib', () => {
  it('safe() keeps only filename-safe characters', () => {
    assert.equal(safe('ui/button--primary__dark mode'), 'ui-button--primary__dark-mode');
  });
  it('themesProblem() accepts letters, digits, - and _ only', () => {
    assert.equal(themesProblem('light,dark'), null);
    assert.equal(themesProblem(' light , high-contrast,dark_2 ,'), null);
    assert.match(themesProblem('light,high contrast') ?? '', /^theme "high contrast" cannot be used/);
    assert.match(themesProblem('a/b') ?? '', /^theme "a\/b" cannot be used/);
    assert.match(themesProblem('../dark mode/') ?? '', /\(for example dark-mode\)/);
    assert.doesNotMatch(themesProblem('ダーク') ?? '', /for example/);
    assert.equal(themesProblem(' , '), 'themes needs at least one theme name');
  });
  it('pad() keeps the image top-left and fills the rest', () => {
    const src = new PNG({ width: 1, height: 1 });
    src.data.set([10, 20, 30, 255]);
    const out = pad(src, 2, 2, [1, 2, 3, 4]);
    assert.deepEqual([...out.data.subarray(0, 4)], [10, 20, 30, 255]);
    assert.deepEqual([...out.data.subarray(12, 16)], [1, 2, 3, 4]);
  });
});
