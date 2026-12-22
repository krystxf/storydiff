// The logo of each platform Storydiff runs on, from Simple Icons (CC0; Storybook's is MIT,
// credited in SiteFooter.astro with the trademark note), shown in white (or dark, see
// getGlyphColor) on a shape of its brand color. React Native has no logo of its own and is shown
// with React's; SwiftUI is shown with Swift's; the CLI is an npm package.

import {
  siJetpackcompose as JetpackComposeIcon,
  siNpm as NpmIcon,
  siReact as ReactIcon,
  siStorybook as StorybookIcon,
  siSwift as SwiftIcon,
  type SimpleIcon,
} from 'simple-icons';

export const platformIcons = {
  web: StorybookIcon,
  ios: SwiftIcon,
  android: JetpackComposeIcon,
  'react-native': ReactIcon,
  cli: NpmIcon,
} as const satisfies Record<string, SimpleIcon>;

export type PlatformSlug = keyof typeof platformIcons;

/**
 * Logos drawn as a plate with the mark cut out of it (Swift's bird in its rounded square). On a
 * shape of the brand color the plate is drawn in that color over white, so only the mark is white.
 */
export const cutoutIcons: ReadonlySet<PlatformSlug> = new Set(['ios']);

/** React's own dark, for a logo on a brand color too light for white. */
const DARK_GLYPH = '#20232a';

/** The relative luminance of a "rrggbb" color (WCAG 2.2). */
const getLuminance = (hex: string): number => {
  const [r, g, b] = (hex.match(/../g) ?? []).map((pair) => {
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
export const getGlyphColor = (hex: string): string => ((1 + 0.05) / (getLuminance(hex) + 0.05) >= 3 ? '#fff' : DARK_GLYPH);
