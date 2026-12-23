/* oxlint-disable typescript/no-unsafe-type-assertion */
// Which Storybook a folder has: a web one (built to static files, captured in Chromium) or a
// React Native one (run on a simulator or an emulator).

import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import { attempt, Failure } from '../runtime.ts';

type Platform = 'web' | 'react-native';
const PLATFORMS: readonly Platform[] = ['web', 'react-native'];

export type Detected = {
  platform: Platform;
  web: boolean;
  reactNative: boolean;
  /** Said once before the run, when the choice is not obvious. */
  note?: string;
};

const dependencies = Effect.fnUntraced(
  function* (dir: string) {
    const text = yield* (yield* FileSystem).readFileString(path.join(dir, 'package.json'));
    const pkg = yield* attempt(() => JSON.parse(text) as Record<string, Record<string, string> | undefined>);
    return { ...pkg.dependencies, ...pkg.devDependencies };
  },
  Effect.orElseSucceed((): Record<string, string> => ({})),
);

const isDir = (dir: string) =>
  FileSystem.pipe(
    Effect.flatMap((fs) => fs.stat(dir)),
    Effect.match({ onSuccess: ({ type }) => type === 'Directory', onFailure: () => false }),
  );

/**
 * A React Native Storybook is a `.rnstorybook` folder (or `configPath`) or the @storybook/react-native
 * package; a web one is a `.storybook` folder or any other Storybook framework package. With both,
 * web runs, as it did before React Native was supported.
 */
export const detectPlatform = Effect.fnUntraced(function* (dir: string, configPath: string = '.rnstorybook') {
  const deps = yield* dependencies(dir);
  const hasReactNative = (yield* isDir(path.join(dir, configPath))) || '@storybook/react-native' in deps;
  const hasWeb =
    (yield* isDir(path.join(dir, '.storybook'))) ||
    Object.keys(deps).some(
      (name) => name.startsWith('@storybook/') && !name.includes('react-native') && !name.startsWith('@storybook/addon-'),
    );
  if (hasReactNative && hasWeb) {
    const both: Detected = {
      platform: 'web',
      web: hasWeb,
      reactNative: hasReactNative,
      note: 'This project has a web Storybook and a React Native one: comparing the web one. Pass --platform react-native for the other one.',
    };
    return both;
  }
  const detected: Detected = { platform: hasReactNative ? 'react-native' : 'web', web: hasWeb, reactNative: hasReactNative };
  return detected;
});

/** The platform to run: the one asked for, else the detected one. Fails for an unknown name. */
export const choosePlatform = Effect.fnUntraced(function* (wanted: string | undefined, dir: string, configPath?: string) {
  const detected = yield* detectPlatform(dir, configPath);
  if (wanted === undefined) return detected;
  const name = wanted === 'rn' || wanted === 'native' ? 'react-native' : wanted;
  const platform = PLATFORMS.find((known) => known === name);
  if (!platform) return yield* new Failure({ message: `--platform must be web or react-native, not "${wanted}".` });
  const chosen: Detected = { ...detected, platform, note: undefined };
  return chosen;
});
