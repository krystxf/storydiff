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
