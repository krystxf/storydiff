// Which stories a folder has: a web Storybook (built to static files, captured in Chromium), a React
// Native one (run on a simulator or an emulator), or those of an iOS or an Android app (SwiftUI and
// Jetpack Compose, captured by a test of the app).

import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';

import { platformSchema, type Platform } from '../report.ts';
import { attempt, Failure } from '../runtime.ts';

type Detected = {
  platform: Platform;
  /** Said once before the run, when the choice is not obvious. */
  note?: string;
};

const recordSchema = Schema.Record(Schema.String, Schema.Unknown);
/** The packages of a field of package.json; none when it is something else. */
const packagesOf = (field: unknown) => Option.getOrElse(Schema.decodeUnknownOption(recordSchema)(field), () => ({}));

const dependencies = Effect.fnUntraced(
  function* (dir: string) {
    const text = yield* (yield* FileSystem).readFileString(path.join(dir, 'package.json'));
    const pkg = yield* attempt(() => Schema.decodeSync(Schema.fromJsonString(recordSchema))(text));
    return { ...packagesOf(pkg.dependencies), ...packagesOf(pkg.devDependencies) };
  },
  Effect.orElseSucceed((): Record<string, unknown> => ({})),
);

const isDir = (dir: string) =>
  FileSystem.pipe(
    Effect.flatMap((fs) => fs.stat(dir)),
    Effect.match({ onSuccess: ({ type }) => type === 'Directory', onFailure: () => false }),
  );

/**
 * A React Native Storybook is a `.rnstorybook` folder (or `configPath`) or the @storybook/react-native
 * package; a web one is a `.storybook` folder or any other Storybook framework package. With both,
 * web runs, as it did before React Native was supported. With neither, an Xcode project or workspace
 * in the folder makes it an iOS app, and Gradle's wrapper an Android one, unless `isWebBuild`: the
 * options say how a web Storybook is built, which can be in a subfolder.
 */
export const detectPlatform = Effect.fnUntraced(function* (dir: string, configPath: string = '.rnstorybook', isWebBuild: boolean = false) {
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
      note: 'This project has a web Storybook and a React Native one: comparing the web one. Pass --platform react-native for the other one.',
    };
    return both;
  }
  const detected: Detected = { platform: hasReactNative ? 'react-native' : 'web' };
  if (hasReactNative || hasWeb || isWebBuild) return detected;
  const files = yield* Effect.orElseSucceed((yield* FileSystem).readDirectory(dir), (): string[] => []);
  const isAndroid = files.includes('gradlew');
  if (files.some((name) => /\.xc(odeproj|workspace)$/.test(name))) {
    detected.platform = 'ios';
    if (isAndroid)
      detected.note =
        'This folder has an Xcode project and a Gradle one: comparing the iOS stories. Pass --platform android for the others.';
  } else if (isAndroid) detected.platform = 'android';
  return detected;
});

/** The platform to run: the one asked for, else the detected one. Fails for an unknown name. */
export const choosePlatform = Effect.fnUntraced(function* (
  wanted: string | undefined,
  dir: string,
  configPath?: string,
  isWebBuild?: boolean,
) {
  if (wanted === undefined) return yield* detectPlatform(dir, configPath, isWebBuild);
  const name = wanted === 'rn' || wanted === 'native' ? 'react-native' : wanted;
  const platform = platformSchema.literals.find((known) => known === name);
  if (!platform) return yield* new Failure({ message: `--platform must be web, react-native, ios or android, not "${wanted}".` });
  const chosen: Detected = { platform };
  return chosen;
});
