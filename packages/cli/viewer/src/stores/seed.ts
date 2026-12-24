// The seed color: the hue that the whole page is colored from.

import { setStored } from '../lib/storage.ts';

export const SEEDS = [
  { label: 'Violet', hue: 275 },
  { label: 'Ocean', hue: 235 },
  { label: 'Forest', hue: 150 },
  { label: 'Sunset', hue: 45 },
  { label: 'Rose', hue: 355 },
] as const satisfies readonly { label: string; hue: number }[];

/** Color the page from a seed hue; the browser's own bar follows the accent. */
export const applySeed = (hue: string | number): void => {
  document.documentElement.style.setProperty('--hue', String(hue));
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
    meta.content = meta.media.includes('dark') ? `oklch(30% 0.07 ${hue})` : `oklch(88% 0.05 ${hue})`;
  });
};
export const setSeed = (hue: number): void => {
  applySeed(hue);
  setStored('hue', String(hue));
};
