/* oxlint-disable typescript/no-unsafe-type-assertion */
// Dependency-free, so status.ts can use it before the packages are installed.
//
// A *platform* is the device family a screenshot comes from (ios, android). A *flavor* is one of
// the three native actions: it decides which platforms a report holds and how the action names
// itself on GitHub (commit status, comment marker, work folder). The action sets STORYDIFF_FLAVOR
// for every script it runs.
export type Platform = 'ios' | 'android';
const PLATFORMS: readonly Platform[] = ['ios', 'android'];
export const PLATFORM_LABEL: Record<Platform, string> = { ios: 'iOS', android: 'Android' };
export const isPlatform = (p: unknown): p is Platform => PLATFORMS.includes(p as Platform);

export type FlavorName = 'ios' | 'android' | 'react-native';

export type Flavor = {
  name: FlavorName;
  /**
   * storydiff-ios, storydiff-android or storydiff-rn: the commit status context, the user agent,
   * the comment marker (<!-- storydiff-ios-bot -->) and the work folder (.storydiff-ios).
   */
  id: string;
  /** The platforms this action compares, in the order the comment lists them. */
  platforms: readonly Platform[];
  /** The comment's first heading. */
  heading: string;
  /** Width of each image in a before/after/diff row. */
  rowImageWidth: number;
  /** Width of the lone image of an added or removed story. */
  singleImageWidth: number;
  /** The start of the comment footer; `platformNames` is e.g. "iOS and Android", or empty. */
  footer(platformNames: string): string;
};

export const FLAVORS: Record<FlavorName, Flavor> = {
  ios: {
    name: 'ios',
    id: 'storydiff-ios',
    platforms: ['ios'],
    heading: '## 🍎 Storydiff · SwiftUI',
    // Three captures share a table row; full-screen stories are tall, so keep them narrow.
    rowImageWidth: 240,
    singleImageWidth: 300,
    footer: (names) => `${names || 'iOS'} simulator screenshots of this PR and its base, taken in the same job`,
  },
  android: {
    name: 'android',
    id: 'storydiff-android',
    platforms: ['android'],
    heading: '## 🤖 Storydiff · Jetpack Compose',
    rowImageWidth: 240,
    singleImageWidth: 300,
    footer: (names) => `${names || 'Android'} emulator screenshots of this PR and its base, taken in the same job`,
  },
  'react-native': {
    name: 'react-native',
    id: 'storydiff-rn',
    platforms: ['ios', 'android'],
    heading: '## 📱 Storydiff · React Native',
    // As wide as the device's screen, and without storydiff's decorator as high too: taller than the native actions' story captures.
    rowImageWidth: 200,
    singleImageWidth: 240,
    footer: (names) => `${names || 'iOS and Android'} screenshots, each compared against its own base-branch capture`,
  },
};

const isFlavorName = (s: unknown): s is FlavorName => typeof s === 'string' && Object.hasOwn(FLAVORS, s);

/** The flavor named by STORYDIFF_FLAVOR (ios, android or react-native). */
export function currentFlavor(env: NodeJS.ProcessEnv = process.env): Flavor {
  const name = env.STORYDIFF_FLAVOR;
  if (!isFlavorName(name)) {
    throw new Error(`Set STORYDIFF_FLAVOR to ${Object.keys(FLAVORS).join(', ')} (got ${JSON.stringify(name ?? '')}).`);
  }
  return FLAVORS[name];
}
