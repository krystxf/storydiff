// Text and background colors measured from the screenshot, inside one text element's frame.
//
// The frame comes from the element information (never guessed from pixels). Inside it:
//   1. Background: the dominant color of a 2 px ring along the frame's edge. Text boxes in React
//      Native include line height, so glyphs rarely touch the edge; if the ring is not one color
//      (gradient, image, another element across it), give up.
//   2. Text: the pixels that differ from the background. The text color is the median of the ones
//      farthest from it (fully covered glyph pixels); anti-aliased edge pixels lie between the two.
//   3. Two colors only: every text pixel must be a blend of background and text color (in sRGB or
//      linear light). An icon, emoji, image or nested text of another color breaks that: give up.
//   4. Stroke width: how thick the glyphs' core (the pixels at the text color) is, in pixels. Strokes
//      about one pixel wide may never reach the declared color; thicker ones do.
// "Give up" is an `undetermined` result with the reason, never a guess.

import { distance, type Rgb } from './color.ts';
import type { PixelRect } from './types.ts';

export type { PixelRect };

export type Image = {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel. */
  data: Uint8Array;
};

export type ColorMeasurement =
  | {
      status: 'measured';
      fg: Rgb;
      bg: Rgb;
      textPixels: number;
      backgroundShare: number;
      /** The median width of the glyphs' core, in screenshot pixels (see strokeWidth). */
      strokeWidth: number;
    }
  | { status: 'undetermined'; code: 'offscreen' | 'background' | 'no-text' | 'colors'; reason: string; bg?: Rgb };

/** Two colors closer than this (RGB distance, 0..441) are the same color (simulator renders exactly). */
const SAME = 10;
/** Share of the edge ring that must be the background color. */
const MIN_RING_SHARE = 0.85;
/** A pixel farther than this from every bg→fg blend is a third color. */
const OFF_BLEND = 22;
/** Share of text pixels that may be a third color (stray pixels, rounding) before giving up. */
const MAX_OFF_BLEND_SHARE = 0.08;

function px(img: Image, x: number, y: number): Rgb {
  const i = (y * img.width + x) * 4;
  // Outside the image there is no color, not black: nothing is measured there.
  return { r: img.data[i] ?? NaN, g: img.data[i + 1] ?? NaN, b: img.data[i + 2] ?? NaN };
}

const key = (c: Rgb) => (c.r << 16) | (c.g << 8) | c.b;

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

const toLinear = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const toSrgb = (l: number) => 255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);

/** Points on the bg→fg blend, both as sRGB-space and as linear-light mixing. */
function blendCurve(bg: Rgb, fg: Rgb, steps = 48): Rgb[] {
  const out: Rgb[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    out.push({ r: bg.r + (fg.r - bg.r) * t, g: bg.g + (fg.g - bg.g) * t, b: bg.b + (fg.b - bg.b) * t });
    const lin = (a: number, b: number) => toSrgb(toLinear(a) + (toLinear(b) - toLinear(a)) * t);
    out.push({ r: lin(bg.r, fg.r), g: lin(bg.g, fg.g), b: lin(bg.b, fg.b) });
  }
  return out;
}

/** How far `c` is from every blend of bg and fg. */
export function offBlend(c: Rgb, curve: Rgb[]): number {
  let best = Infinity;
  for (const p of curve) best = Math.min(best, distance(c, p));
  return best;
}

/** The frame in pixels, clipped to the image; null when (nearly) nothing of it is on screen. */
function clip(img: Image, r: PixelRect): PixelRect | null {
  const x0 = Math.max(0, Math.round(r.x));
  const y0 = Math.max(0, Math.round(r.y));
  const x1 = Math.min(img.width, Math.round(r.x + r.width));
  const y1 = Math.min(img.height, Math.round(r.y + r.height));
  if (x1 - x0 < 6 || y1 - y0 < 6) return null;
  if ((x1 - x0) * (y1 - y0) < 0.5 * r.width * r.height) return null; // mostly off screen
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function measureTextColors(img: Image, frame: PixelRect): ColorMeasurement {
  const r = clip(img, frame);
  if (!r) return { status: 'undetermined', code: 'offscreen', reason: 'the text is (mostly) off screen or too small to measure' };
  const x1 = r.x + r.width;
  const y1 = r.y + r.height;

  // 1. Background from the edge ring.
  const ring: Rgb[] = [];
  for (let x = r.x; x < x1; x++) for (const y of [r.y, r.y + 1, y1 - 2, y1 - 1]) ring.push(px(img, x, y));
  for (let y = r.y + 2; y < y1 - 2; y++) for (const x of [r.x, r.x + 1, x1 - 2, x1 - 1]) ring.push(px(img, x, y));
  const counts = new Map<number, { c: Rgb; n: number }>();
  for (const c of ring) {
    const k = key(c);
    const e = counts.get(k);
    if (e) e.n++;
    else counts.set(k, { c, n: 1 });
  }
  const mode = [...counts.values()].sort((a, b) => b.n - a.n)[0]?.c ?? px(img, r.x, r.y);
  const near = ring.filter((c) => distance(c, mode) <= SAME);
  const share = near.length / ring.length;
  const bg: Rgb = {
    r: near.reduce((s, c) => s + c.r, 0) / near.length,
    g: near.reduce((s, c) => s + c.g, 0) / near.length,
    b: near.reduce((s, c) => s + c.b, 0) / near.length,
  };
  if (share < MIN_RING_SHARE) {
    return {
      status: 'undetermined',
      code: 'background',
      reason: `the background around the text is not one color (${Math.round(share * 100)}% of its edge matches the most common color): an image, gradient or another element`,
    };
  }

  // 2. Text pixels and the text color.
  const text: { c: Rgb; d: number; x: number; y: number }[] = [];
  let area = 0;
  for (let y = r.y; y < y1; y++) {
    for (let x = r.x; x < x1; x++) {
      area++;
      const c = px(img, x, y);
      const d = distance(c, bg);
      if (d > SAME) text.push({ c, d, x, y });
    }
  }
  if (text.length < Math.max(8, area * 0.002)) {
    return {
      status: 'undetermined',
      code: 'no-text',
      reason: 'no text pixels in the frame (empty, clipped, covered, or the same color as the background)',
      bg,
    };
  }
  const far = median(
    text
      .map((t) => t.d)
      .sort((a, b) => b - a)
      .slice(0, Math.max(4, Math.ceil(text.length * 0.1))),
  );
  const core = text.filter((t) => t.d >= far * 0.85);
  const fg: Rgb = { r: median(core.map((t) => t.c.r)), g: median(core.map((t) => t.c.g)), b: median(core.map((t) => t.c.b)) };

  // 3. Everything else must be a blend of the two.
  const curve = blendCurve(bg, fg);
  // Thousands of pixels share a few hundred colors: each color is compared with the curve once.
  const known = new Map<number, boolean>();
  const isOff = (c: Rgb): boolean => {
    const k = key(c);
    const is = known.get(k) ?? offBlend(c, curve) > OFF_BLEND;
    known.set(k, is);
    return is;
  };
  const off = text.filter((t) => isOff(t.c)).length;
  if (off / text.length > MAX_OFF_BLEND_SHARE) {
    return {
      status: 'undetermined',
      code: 'colors',
      reason: `more than two colors in the frame (${Math.round((off / text.length) * 100)}% of the text pixels are neither text nor background): an icon, emoji, image or differently colored text`,
      bg,
    };
  }
  return { status: 'measured', fg, bg, textPixels: text.length, backgroundShare: share, strokeWidth: strokeWidth(core, r) };
}

/**
 * How thick the strokes of a set of pixels are: for each pixel, the shorter of the horizontal and
 * the vertical run of set pixels through it; the median of those. 1 for hairlines, 3 for a 3 px
 * stem, the block's smaller side for a solid block.
 */
function strokeWidth(pixels: { x: number; y: number }[], r: PixelRect): number {
  const w = r.width;
  const h = r.height;
  const set = new Uint8Array(w * h);
  for (const p of pixels) set[(p.y - r.y) * w + (p.x - r.x)] = 1;
  const across = new Uint16Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w;) {
      if (!set[y * w + x]) {
        x++;
        continue;
      }
      let end = x;
      while (end < w && set[y * w + end]) end++;
      for (let i = x; i < end; i++) across[y * w + i] = end - x;
      x = end;
    }
  }
  const widths: number[] = [];
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h;) {
      if (!set[y * w + x]) {
        y++;
        continue;
      }
      let end = y;
      while (end < h && set[end * w + x]) end++;
      for (let i = y; i < end; i++) widths.push(Math.min(end - y, across[i * w + x] ?? 0));
      y = end;
    }
  }
  return median(widths);
}
