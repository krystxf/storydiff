import { cn } from 'cn';

import type { ShapeName } from '../../shapes.ts';
import { Shape } from '../Shape.tsx';

export type Logo = {
  /** From Simple Icons: a path in a box of 24 by 24, and the brand color as "rrggbb". */
  icon: { path: string; hex: string };
  /** Drawn as a plate with the mark cut out of it (Swift's bird in its rounded square). On a shape of the brand color
   *  the plate is drawn in that color over white, so only the mark is white. */
  isCutout?: boolean;
};

/** React's own dark, for a logo on a brand color too light for white. */
const DARK_GLYPH = '#20232a';

/** The relative luminance of a "rrggbb" color (WCAG 2.2). */
const getLuminance = (hex: string): number => {
  const [r = 0, g = 0, b = 0] = (hex.match(/../g) ?? []).map((pair) => {
    const value = Number.parseInt(pair, 16) / 255;
    return value <= 0.039_28 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/**
 * The color of a logo on a shape of its brand color: white when it stands out at 3:1 or more, the
 * contrast a graphic needs (WCAG 1.4.11), else dark. White is 3.2:1 to 5.1:1 on Storybook's,
 * Swift's, Compose's and npm's colors, and 1.6:1 on React's #61DAFB, where the dark is 9.7:1.
 */
const getGlyphColor = (hex: string): string => ((1 + 0.05) / (getLuminance(hex) + 0.05) >= 3 ? '#fff' : DARK_GLYPH);

type Props = Logo & {
  shape: ShapeName;
  /** Its size and spacing. */
  className?: string;
};

/** A platform's logo in white (or dark, on a light brand color) on a blob of its brand color. */
export const PlatformLogo = ({ icon, isCutout = false, shape, className }: Props) => {
  const brand = `#${icon.hex}`;
  const glyph = getGlyphColor(icon.hex);
  return (
    <Shape
      shape={shape}
      isMorphing
      className={cn('inline-grid flex-none place-items-center *:size-[46%]', className)}
      style={{ backgroundColor: brand }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" fill={isCutout ? brand : glyph}>
        {isCutout && <rect x="1.5" y="1.5" width="21" height="21" rx="4" fill={glyph} />}
        <path d={icon.path} />
      </svg>
    </Shape>
  );
};
