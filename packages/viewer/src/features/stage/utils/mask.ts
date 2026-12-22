// The diff overlays, built in the browser from the diff image, which pixelmatch paints red where a
// pixel changed and yellow where it only differs by anti-aliasing: the highlight (the changed pixels
// in one vivid color) and Focus (a coarse map of where, which dims all but the changed areas).
// NOTE: the pixel loops stay imperative for speed: a diff can have millions of pixels.
import type { Item } from '../../../lib/model.ts';
import type { Size } from '../../../lib/zoom.ts';

/** The changed pixels are painted in this color (Chromatic's green) over the new version. */
export const HIGHLIGHT = [92, 240, 79] as const;
/** Flash alternates the highlight between green and this purple. */
export const FLASH = [180, 77, 255] as const;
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

const masks = new Map<string, Promise<Mask | null>>();
/** The diff image reduced to the changed pixels: the highlight color where a pixel changed (fainter where it is
 *  anti-aliased) and transparent elsewhere, and a coarse map of where. */
export const getMask = (item: Item): Promise<Mask | null> => {
  let found = masks.get(item.key);
  if (!found) {
    const shot = item.images!.diff!;
    found = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = shot.w;
        canvas.height = shot.h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0);
        const pixels = ctx.getImageData(0, 0, shot.w, shot.h);
        const d = pixels.data;
        const bw = Math.ceil(shot.w / BLOCK);
        const blocks = new Uint8Array(bw * Math.ceil(shot.h / BLOCK));
        for (let y = 0, at = 0; y < shot.h; y++) {
          for (let x = 0; x < shot.w; x++, at += 4) {
            const [r, g, b] = [d[at], d[at + 1], d[at + 2]];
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
        ctx.putImageData(pixels, 0, 0);
        resolve({ canvas, blocks, bw, bh: Math.ceil(shot.h / BLOCK) });
      };
      img.onerror = () => resolve(null);
      img.src = shot.src;
    });
    masks.set(item.key, found);
  }
  return found;
};

/** Paint the highlight (or, `alt`, the same mask in the flash color) on a canvas at image scale. */
export const paintHighlight = (el: HTMLCanvasElement, { mask, color }: { mask: Mask; color: 'highlight' | 'flash' }): void => {
  const ctx = el.getContext('2d')!;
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
  const ctx = el.getContext('2d')!;
  ctx.clearRect(0, 0, gw, gh);
  // NOTE: nothing changed, nothing to focus on.
  if (!changed.includes(1)) return false;
  ctx.fillStyle = FOCUS_DIM;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) if (!changed[y * gw + x]) ctx.fillRect(x, y, 1, 1);
  return true;
};
