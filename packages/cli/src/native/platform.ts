/* oxlint-disable typescript/no-unsafe-type-assertion */
// Which Storybook a folder has: a web one (built to static files, captured in Chromium) or a
// React Native one (run on a simulator or an emulator).

import fs from 'node:fs';
import path from 'node:path';

type Platform = 'web' | 'react-native';
const PLATFORMS: readonly Platform[] = ['web', 'react-native'];

export type Detected = {
  platform: Platform;
  web: boolean;
  reactNative: boolean;
  /** Said once before the run, when the choice is not obvious. */
  note?: string;
};

function dependencies(dir: string): Record<string, string> {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    return { ...pkg.dependencies, ...pkg.devDependencies };
  } catch {
    return {};
  }
}

const isDir = (dir: string): boolean => fs.existsSync(dir) && fs.statSync(dir).isDirectory();

/**
 * A React Native Storybook is a `.rnstorybook` folder (or `configPath`) or the @storybook/react-native
 * package; a web one is a `.storybook` folder or any other Storybook framework package. With both,
 * web runs, as it did before React Native was supported.
 */
export function detectPlatform(dir: string, configPath = '.rnstorybook'): Detected {
  const deps = dependencies(dir);
  const hasReactNative = isDir(path.join(dir, configPath)) || '@storybook/react-native' in deps;
  const hasWeb =
    isDir(path.join(dir, '.storybook')) ||
    Object.keys(deps).some(
      (name) => name.startsWith('@storybook/') && !name.includes('react-native') && !name.startsWith('@storybook/addon-'),
    );
  if (hasReactNative && hasWeb) {
    return {
      platform: 'web',
      web: hasWeb,
      reactNative: hasReactNative,
      note: 'This project has a web Storybook and a React Native one: comparing the web one. Pass --platform react-native for the other one.',
    };
  }
  return { platform: hasReactNative ? 'react-native' : 'web', web: hasWeb, reactNative: hasReactNative };
}

/** The platform to run: the one asked for, else the detected one. Throws for an unknown name. */
export function choosePlatform(wanted: string | undefined, dir: string, configPath?: string): Detected {
  const detected = detectPlatform(dir, configPath);
  if (wanted === undefined) return detected;
  const name = wanted === 'rn' || wanted === 'native' ? 'react-native' : wanted;
  if (!PLATFORMS.includes(name as Platform)) throw new Error(`--platform must be web or react-native, not "${wanted}".`);
  return { ...detected, platform: name as Platform, note: undefined };
}
