// The logo of each platform Storydiff runs on, from Simple Icons (CC0; Storybook's is MIT,
// credited in SiteFooter.astro with the trademark note), which PlatformLogo shows on a shape of its
// brand color. React Native has no logo of its own and is shown with React's; SwiftUI is shown with
// Swift's; the CLI is an npm package.
import type { Logo } from '@storydiff/ui/react/site';
import {
  siJetpackcompose as JetpackComposeIcon,
  siNpm as NpmIcon,
  siReact as ReactIcon,
  siStorybook as StorybookIcon,
  siSwift as SwiftIcon,
} from 'simple-icons';

export const platformLogos = {
  web: { icon: StorybookIcon },
  ios: { icon: SwiftIcon, isCutout: true },
  android: { icon: JetpackComposeIcon },
  'react-native': { icon: ReactIcon },
  cli: { icon: NpmIcon },
} as const satisfies Record<string, Logo>;

export type PlatformSlug = keyof typeof platformLogos;
