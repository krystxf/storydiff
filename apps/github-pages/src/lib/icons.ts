// The logo of each platform Storydiff runs on, from Simple Icons (CC0). React Native has no
// logo of its own and is shown with React's; SwiftUI is shown with Swift's; the CLI is an npm
// package.
import { siJetpackcompose, siNpm, siReact, siStorybook, siSwift, type SimpleIcon } from 'simple-icons';

export const platformIcons: Record<string, SimpleIcon> = {
  web: siStorybook,
  ios: siSwift,
  android: siJetpackcompose,
  'react-native': siReact,
  cli: siNpm,
};

/** Logos shown in white on a shape of their brand color. React's and Compose's keep their own colors on a neutral shape. */
export const filledIcons = new Set(['web', 'ios', 'cli']);

/**
 * Logos drawn as a plate with the mark cut out of it (Swift's bird in its rounded square). On a
 * shape of the brand color the plate is drawn in that color over white, so only the mark is white.
 */
export const cutoutIcons = new Set(['ios']);
