// The diff mask: the changed pixels read from pixelmatch's diff image, in chunks with the same result
// as in one go, and kept for the latest stories only (a mask is as large as the screenshot).

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { getMask, paintChangedRows } from '../src/features/stage/utils/mask.ts';
import type { Item } from '../src/lib/model.ts';

const RED = [255, 0, 0, 255];
const YELLOW = [255, 255, 0, 255];
const GRAY = [128, 128, 128, 255];

/** A w × h image, gray but for the pixels given, by [x, y]. */
const image = (w: number, h: number, marks: readonly [number, number, number[]][]): Uint8ClampedArray => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let n = 0; n < w * h; n++) d.set(GRAY, n * 4);
  marks.forEach(([x, y, color]) => d.set(color, (y * w + x) * 4));
  return d;
};

describe('diff mask', () => {
  it('turns changed pixels green and opaque, anti-aliased ones faint, the rest clear', () => {
    const d = image(20, 10, [
      [9, 3, RED],
      [1, 1, YELLOW],
    ]);
    const blocks = new Uint8Array(3 * 2);
    paintChangedRows(d, { width: 20, from: 0, to: 10, blocks, bw: 3 });
    const at = (x: number, y: number): number[] => [...d.subarray((y * 20 + x) * 4, (y * 20 + x) * 4 + 4)];
    assert.deepEqual(at(9, 3), [92, 240, 79, 255]);
    assert.deepEqual(at(1, 1), [92, 240, 79, 110]);
    assert.deepEqual(at(0, 0), [92, 240, 79, 0]);
    assert.deepEqual([...blocks], [0, 1, 0, 0, 0, 0]); // only the block with the changed pixel
  });

  it('reads the same in chunks of rows as in one go', () => {
    const marks: [number, number, number[]][] = [
      [3, 0, RED],
      [17, 9, RED],
      [5, 6, YELLOW],
      [12, 13, RED],
    ];
    const whole = image(20, 14, marks);
    const chunked = image(20, 14, marks);
    const [a, b] = [new Uint8Array(3 * 2), new Uint8Array(3 * 2)];
    paintChangedRows(whole, { width: 20, from: 0, to: 14, blocks: a, bw: 3 });
    for (let from = 0; from < 14; from += 3) paintChangedRows(chunked, { width: 20, from, to: Math.min(from + 3, 14), blocks: b, bw: 3 });
    assert.deepEqual(chunked, whole);
    assert.deepEqual(b, a);
  });

  describe('the masks kept', () => {
    const made: string[] = [];
    const globals = globalThis as Record<string, unknown>;
    const saved = { Image: globals.Image, document: globals.document };

    beforeEach(() => {
      made.length = 0;
      // NOTE: as much of an image and a canvas as getMask uses.
      globals.Image = class {
        onload: () => void = () => {};
        set src(value: string) {
          made.push(value);
          setTimeout(() => this.onload(), 0);
        }
      };
      globals.document = {
        createElement: () => ({
          getContext: () => ({
            drawImage: () => {},
            getImageData: (...[, , w = 0, h = 0]: number[]) => ({ data: new Uint8ClampedArray(w * h * 4) }),
            putImageData: () => {},
          }),
        }),
      };
    });
    afterEach(() => Object.assign(globals, saved));

    const story = (key: string, size = { w: 4, h: 4 }): Item => ({
      key,
      id: key,
      title: 'UI/Button',
      name: key,
      theme: 'light',
      status: 'changed',
      images: { diff: { src: `${key}.png`, ...size } },
    });

    it('keeps the open story and the one before it, and makes the others again', async () => {
      const [a, b, c] = [story('a'), story('b'), story('c')];
      const first = getMask(a);
      assert.equal(getMask(a), first, 'asked again: the same');
      assert.ok(await first);
      const second = getMask(b);
      assert.equal(getMask(a), first, 'back to the one before: still kept');
      const third = getMask(c); // b is now the oldest of three: it goes
      assert.equal(getMask(a), first);
      const again = getMask(b);
      assert.notEqual(again, second, 'made again');
      assert.deepEqual(made, ['a.png', 'b.png', 'c.png', 'b.png']);
      await Promise.all([second, third, again]);
    });

    it('reads a tall image in chunks, with the page getting its turn between them', async () => {
      const tall = story('tall', { w: 1024, h: 3000 });
      const timers = mock.method(globalThis, 'setTimeout');
      const mask = await getMask(tall);
      assert.ok(mask);
      assert.equal(mask.bw * mask.bh, 128 * 375);
      // NOTE: the image's load, then a pause before each chunk but the first: rows 1024 and 2048.
      assert.equal(timers.mock.callCount(), 3);
      timers.mock.restore();
    });
  });
});
