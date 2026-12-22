// The logo of each platform Storydiff runs on, from Simple Icons (CC0), shown in white on a shape
// of its brand color. React Native has no logo of its own and is shown with React's; SwiftUI is
// shown with Swift's; the CLI is an npm package.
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
