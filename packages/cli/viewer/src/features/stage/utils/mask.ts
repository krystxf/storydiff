// The diff overlays, built in the browser from the diff image, which pixelmatch paints red where a
// pixel changed and yellow where it only differs by anti-aliasing: the highlight (the changed pixels
// in one vivid color) and Focus (a coarse map of where, which dims all but the changed areas).
// NOTE: the pixel loops stay imperative for speed: a diff can have millions of pixels.

import type { Item } from '../../../lib/model.ts';
import type { Size } from '../../../lib/zoom.ts';

/** The changed pixels are painted in this color (Chromatic's green) over the new version. */
const HIGHLIGHT = [92, 240, 79] as const;
/** Flash alternates the highlight between green and this purple. */
const FLASH = [180, 77, 255] as const;
/** Css px: the grid that Focus cuts its clear areas from. */
const FOCUS_CELL = 16;
const FOCUS_DIM = 'rgba(14, 15, 22, 0.6)';
/** Image px per block of the changed-pixel map that Focus reads. */
const BLOCK = 8;

export type Mask = {
  canvas: HTMLCanvasElement;
  blocks: Uint8Array;
  bw: number;
  bh: number;
};

/** How many stories keep their mask: a mask is a canvas the size of the diff image (16 MB for 1280 × 800 at
 *  2x), so only the open story's, and the one before it to go back to, are kept. */
const KEPT_MASKS = 2;
/** About this many pixels are read at a time, a few milliseconds' work, so that a large diff does not hold up
 *  the page while the story opens. */
const CHUNK_PIXELS = 1 << 20;

type Rows = { width: number; from: number; to: number; blocks: Uint8Array; bw: number };

/** Turn rows [from, to) of the diff image into the mask, in place: the highlight color where a pixel changed
 *  (fainter where it is anti-aliased) and transparent elsewhere, and mark the blocks with changes. */
export const paintChangedRows = (d: Uint8ClampedArray, { width, from, to, blocks, bw }: Rows): void => {
  for (let y = from, at = from * width * 4; y < to; y++) {
    for (let x = 0; x < width; x++, at += 4) {
      const [r = 0, g = 0, b = 0] = [d[at], d[at + 1], d[at + 2]];
      let alpha = 0;
      if (r > 200 && g < 60 && b < 60) {
        alpha = 255;
        blocks[Math.floor(y / BLOCK) * bw + Math.floor(x / BLOCK)] = 1;
      } else if (r > 200 && g > 200 && b < 60) alpha = 110;
      d[at] = HIGHLIGHT[0];
      d[at + 1] = HIGHLIGHT[1];
      d[at + 2] = HIGHLIGHT[2];
      d[at + 3] = alpha;
    }
  }
};

const loadImage = (src: string): Promise<HTMLImageElement | null> =>
  new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const getContext = (canvas: HTMLCanvasElement, settings?: CanvasRenderingContext2DSettings): CanvasRenderingContext2D => {
  const context = canvas.getContext('2d', settings);
  if (!context) throw new Error('The browser cannot draw on a canvas');
  return context;
};

const makeMask = async ({ src, w, h }: { src: string; w: number; h: number }): Promise<Mask | null> => {
  const img = await loadImage(src);
  if (!img) return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = getContext(canvas, { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const pixels = ctx.getImageData(0, 0, w, h);
  const bw = Math.ceil(w / BLOCK);
  const bh = Math.ceil(h / BLOCK);
  const blocks = new Uint8Array(bw * bh);
  const rows = Math.max(1, Math.floor(CHUNK_PIXELS / w));
  for (let from = 0; from < h; from += rows) {
    // NOTE: the page gets its turn between chunks; the result is the same as in one go.
    if (from) await pause();
    paintChangedRows(pixels.data, { width: w, from, to: Math.min(from + rows, h), blocks, bw });
  }
  ctx.putImageData(pixels, 0, 0);
  return { canvas, blocks, bw, bh };
};

/** The latest masks asked for, oldest first. */
const masks = new Map<string, Promise<Mask | null>>();
/** The diff image reduced to the changed pixels: the highlight color where a pixel changed (fainter where it is
 *  anti-aliased) and transparent elsewhere, and a coarse map of where. */
export const getMask = (item: Item): Promise<Mask | null> => {
  const diff = item.images?.diff;
  if (!diff) return Promise.resolve(null);
  const found = masks.get(item.key) ?? makeMask(diff);
  masks.delete(item.key);
  masks.set(item.key, found);
  [...masks.keys()].slice(0, -KEPT_MASKS).forEach((key) => masks.delete(key));
  return found;
};

/** Paint the highlight (or, `alt`, the same mask in the flash color) on a canvas at image scale. */
export const paintHighlight = (el: HTMLCanvasElement, { mask, color }: { mask: Mask; color: 'highlight' | 'flash' }): void => {
  const ctx = getContext(el);
  ctx.drawImage(mask.canvas, 0, 0);
  if (color === 'flash') {
    // NOTE: the same mask in the other color, pixel for pixel: keep the alpha, swap the color.
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = `rgb(${FLASH.join(',')})`;
    ctx.fillRect(0, 0, el.width, el.height);
  }
};

/** The dim layer: a small canvas with a pixel per cell of a grid of about FOCUS_CELL css px over the whole canvas,
 *  stretched to the canvas (so the browser smooths its edges). A cell with changes, and the eight around it, is
 *  clear; the others are dim. False when nothing changed. */
export const paintFocus = (
  el: HTMLCanvasElement,
  { mask, canvasSize, scale }: { mask: Mask; canvasSize: Size; scale: number },
): boolean => {
  const gw = Math.max(1, Math.round(canvasSize.w / FOCUS_CELL));
  const gh = Math.max(1, Math.round(canvasSize.h / FOCUS_CELL));
  const [cw, ch] = [canvasSize.w / gw, canvasSize.h / gh];
  const changed = new Uint8Array(gw * gh);
  const blockCss = BLOCK / scale;
  for (let by = 0; by < mask.bh; by++) {
    for (let bx = 0; bx < mask.bw; bx++) {
      if (!mask.blocks[by * mask.bw + bx]) continue;
      const cx = Math.min(gw - 1, Math.floor(((bx + 0.5) * blockCss) / cw));
      const cy = Math.min(gh - 1, Math.floor(((by + 0.5) * blockCss) / ch));
      for (let y = Math.max(cy - 1, 0); y <= Math.min(cy + 1, gh - 1); y++) {
        for (let x = Math.max(cx - 1, 0); x <= Math.min(cx + 1, gw - 1); x++) changed[y * gw + x] = 1;
      }
    }
  }
  el.width = gw;
  el.height = gh;
  const ctx = getContext(el);
  ctx.clearRect(0, 0, gw, gh);
  // NOTE: nothing changed, nothing to focus on.
  if (!changed.includes(1)) return false;
  ctx.fillStyle = FOCUS_DIM;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) if (!changed[y * gw + x]) ctx.fillRect(x, y, 1, 1);
  return true;
};
