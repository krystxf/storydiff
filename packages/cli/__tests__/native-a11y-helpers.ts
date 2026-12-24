// What the tests of the React Native accessibility checks share: element trees, and small synthetic
// screenshots with text drawn in them.

import { parseColor } from '../src/native-a11y/color.ts';
import type { Image } from '../src/native-a11y/measure.ts';
import type { NativeA11yResults, NativeElement, NativeTextElement, NativeTree } from '../src/native-a11y/types.ts';

export type Rgb = [number, number, number];
export const SCALE = 3;

export function hexRgb(hex: string): Rgb {
  const c = parseColor(hex)!;
  return [c.r, c.g, c.b];
}

/** A width×height (pt) screenshot at 3x, filled with `bg`. */
export function canvas(width: number, height: number, bg: Rgb): Image {
  const w = width * SCALE;
  const h = height * SCALE;
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([...bg, 255], i * 4);
  return { width: w, height: h, data };
}

export function set(img: Image, x: number, y: number, c: Rgb) {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  img.data.set([Math.round(c[0]), Math.round(c[1]), Math.round(c[2]), 255], (y * img.width + x) * 4);
}

export function blend(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/**
 * Fake glyphs inside a text frame (pt): `stroke` px wide strokes (3 by default) with anti-aliased
 * 1 px edges, inset from the frame like real text in a React Native text box. `coverage` < 1 draws
 * strokes that never reach the full text color (thin fonts at a low scale).
 */
export function drawText(
  img: Image,
  frame: { x: number; y: number; width: number; height: number },
  [fg, bg]: [Rgb, Rgb],
  { coverage = 1, stroke = 3 } = {},
) {
  const x0 = frame.x * SCALE + 6;
  const x1 = (frame.x + frame.width) * SCALE - 6;
  const y0 = frame.y * SCALE + 8;
  const y1 = (frame.y + frame.height) * SCALE - 8;
  for (let x = x0; x + stroke + 2 < x1; x += stroke + 6) {
    for (let y = y0; y < y1; y++) {
      set(img, x, y, blend(bg, fg, 0.5 * coverage));
      for (let k = 1; k <= stroke; k++) set(img, x + k, y, blend(bg, fg, coverage));
      set(img, x + stroke + 1, y, blend(bg, fg, 0.3 * coverage));
    }
  }
}

/** Solid 20×24 px blocks of `fg` inside a text frame (pt): glyphs as thick as they get. */
export function drawBlocks(img: Image, frame: { x: number; y: number; width: number; height: number }, fg: Rgb) {
  const y0 = frame.y * SCALE + 12;
  for (let x = frame.x * SCALE + 8; x + 20 < (frame.x + frame.width) * SCALE - 8; x += 30) {
    for (let y = y0; y < y0 + 24; y++) for (let k = 0; k < 20; k++) set(img, x + k, y, fg);
  }
}

export function text(overrides: Partial<NativeTextElement> & { frame: NativeTextElement['frame'] }): NativeTextElement {
  return {
    id: 't',
    kind: 'text',
    hostType: 'RCTText',
    path: 'Story > RCTView > RCTText',
    text: 'Hello',
    fontSize: 16,
    fontWeight: '400',
    ...overrides,
  };
}

export function tree(elements: NativeElement[], platform = 'ios'): NativeTree {
  return { source: 'rn-fiber-probe', platform, storyId: 'test--story', elements };
}

export const ids = (r: NativeA11yResults['violations']) => r.map((rule) => `${rule.id}:${rule.nodes.length}`).sort();
