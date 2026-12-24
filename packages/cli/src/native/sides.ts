// Both sides of stories on a device, an iPhone simulator or an Android emulator: a React Native
// Storybook in Expo Go, or an iOS or an Android app.

import fs from 'node:fs';
import path from 'node:path';

import * as Effect from 'effect/Effect';

import { provideBase } from '../base-cache.ts';
import { checkOutBase } from '../base-checkout.ts';
import { buildEnvironment, installedDependencies } from '../dependencies.ts';
import { lockOut } from '../folder-lock.ts';
import { readManifest } from '../lib.ts';
import { fail, step } from '../messages.ts';
import type { Sides } from '../run-folders.ts';
import type { Settings } from '../settings.ts';
import { emptySubmodules } from '../submodules.ts';
import { copyFolder, replaceFolder } from '../work-folder.ts';
import { appSettings, captureApp } from './app.ts';
import type { ReadyDevice } from './device.ts';
import { captureNative, completeCapture, nativeA11yNote, nativeCaptureFailure } from './run.ts';
import { nativeCacheName } from './simulator.ts';

/** The stories captured into `out`, and whether every one of them was (only then may a base be cached). */
const captureSide = Effect.fnUntraced(function* (
  settings: Settings,
  picked: ReadyDevice,
  { appDir, out, what, derivedData }: { appDir: string; out: string; what: string; derivedData: string },
) {
  const { args, env, native, platform, stdout, themes } = settings;
  const isApp = platform !== 'react-native';
  yield* picked.pin;
  const didSucceed = yield* isApp
    ? captureApp(settings, picked, { appDir, out, derivedData })
    : captureNative({ appDir, out, device: picked, themes, options: native, env, a11y: !args['no-a11y'], stdout });
  if (!fs.existsSync(path.join(out, 'manifest.json')))
    return yield* fail(
      isApp ? `Capturing ${what} on the device failed (see above). The logs are in ${out}` : yield* nativeCaptureFailure(out, what),
    );
  // The screenshots of an app are of its stories alone, without the status bar.
  if (!isApp && !(yield* picked.isPinned))
    return yield* fail(
      `Android restarted the status bar of ${picked.name} during the capture, so its screenshots cannot be compared. Run storydiff again.`,
    );
  const entries = yield* readManifest(out);
  if (!didSucceed)
    console.warn(
      isApp && entries.length && entries.every((entry) => entry.file && fs.existsSync(path.join(out, entry.file)))
        ? 'All stories were captured, but the test run failed (see above). If that was another test, choose the one that takes the screenshots with --test.'
        : 'Some stories could not be captured (see above): they are not compared, and are listed again below the totals.',
    );
  return { entries, complete: completeCapture({ exitedOk: didSucceed, manifest: entries }) };
});

/** Capture the base into `baseDir`; false when its screenshots are not to be kept. */
const takeBase = Effect.fnUntraced(function* (
  settings: Settings,
  { place, base, folders: { baseDir, nativeBase, runDir } }: Sides,
  picked: ReadyDevice,
  warnings: string[],
) {
  const { shortBase } = base;
  const { treeCwd, isWhole } = yield* checkOutBase(settings, place, base, warnings);
  step(`Taking screenshots of ${shortBase} on ${picked.name}`);
  const derivedData = path.join(runDir, 'DerivedData');
  const side = yield* captureSide(settings, picked, { appDir: treeCwd, out: nativeBase, what: shortBase, derivedData }).pipe(
    Effect.tapError(() =>
      Effect.sync(() => {
        if (settings.platform !== 'react-native' && !settings.baseInstall)
          console.error(
            `! ${shortBase} has only the files that are committed. If its build needs others (Pods, a generated project, google-services.json), pass --base-install "<command that makes them>".`,
          );
      }),
    ),
  );
  if (!side.entries.length && fs.existsSync(path.join(treeCwd, settings.native.configPath))) {
    console.warn(
      `! ${shortBase} listed no stories: every story will show as added. If its dependencies differ, pass --base-install "<install command>".`,
    );
  }
  yield* replaceFolder(nativeBase, baseDir);
  // A later run would show the missing stories as added: compare with this capture once, then drop it.
  if (!side.complete) console.warn(`! The capture of ${shortBase} failed in part: its screenshots are used for this run only, not cached.`);
  return side.complete && isWhole;
}, Effect.scoped);

/** Capture the working tree into `headDir`, and the base into `baseDir`, on one device. */
export const captureNativeSides = Effect.fnUntraced(function* (settings: Settings, sides: Sides, warnings: string[]) {
  const { args, env, native, platform, themes } = settings;
  const isApp = platform !== 'react-native';
  const { place, base, folders } = sides;
  const { headDir, lastHead } = folders;
  const appDir = process.cwd();
  if (!isApp && !fs.existsSync(path.join(appDir, native.configPath)))
    return yield* fail(
      `There is no ${native.configPath} folder in ${appDir}. Run storydiff in the Expo app's folder, or pass --config-path <dir>.`,
    );
  if (themes.split(',').some((t) => !['light', 'dark'].includes(t.trim())))
    return yield* fail(`Stories on a device are captured in its light and dark appearance: --themes ${themes} cannot be used.`);
  // Loaded here: Effect's HTTP client, which gets Expo Go, would slow down the start of every other run.
  const { chooseDevice, prepareDevice } = yield* Effect.promise(() => import('./device.ts'));
  const { expoSdk } = yield* Effect.promise(() => import('./expo-go.ts'));

  const captureBoth = Effect.fnUntraced(function* () {
    // Also on another device: the screenshots are taken in the same folders, and Metro writes to the app's.
    yield* lockOut(appDir, 'is taking screenshots of this app');
    const dependencies = settings.baseInstall ? null : yield* installedDependencies(place);
    const chosen = yield* chooseDevice({ ...native, platform });
    if (chosen.warning) console.warn(`\n! ${chosen.warning}`);
    const ownSettings = isApp
      ? yield* appSettings(settings)
      : {
          a11y: !args['no-a11y'],
          configPath: native.configPath,
          startCommand: native.startCommand,
          mask: process.env.STORYDIFF_SCREENSHOT_MASK || 'black', // the capture script's default
          expoSdk: yield* expoSdk(appDir),
        };
    step(`Preparing ${chosen.device.name}${chosen.device.platform === 'ios' ? ` (${chosen.device.os})` : ''}`);
    const picked = yield* prepareDevice(chosen.device, isApp ? null : appDir, (m) => console.log(m));
    const deviceSettings = {
      ...ownSettings,
      ignoreStoryNames: env.STORYDIFF_IGNORE_STORY_NAMES,
      baseInstall: settings.baseInstall,
      emptySubmodules: yield* emptySubmodules(place.repoRoot),
      dependencies,
      environment: yield* buildEnvironment(place),
      screen: picked.screen,
      folder: place.prefix,
    };

    // ---- head: the working tree as it is, uncommitted changes included ----
    const first = isApp ? 'the app is built first: that can take minutes' : 'Metro bundles the stories first: about a minute';
    step(`Taking screenshots of your working tree on ${picked.name} (${first})`);
    // Kept, so that the next run builds only what changed.
    const derivedData = path.join(settings.work, 'DerivedData');
    const head = (yield* captureSide(settings, picked, { appDir, out: lastHead, what: 'your working tree', derivedData })).entries;
    if (!head.length)
      return yield* fail(
        isApp
          ? `There are no stories to compare (see above). They are written with storydiff's library, and a test in the app takes their screenshots: https://github.com/krystxf/storydiff/tree/main/actions/${platform}`
          : `Storybook listed no stories. Check the stories globs in ${native.configPath}/main.ts and --ignore-story-names.`,
      );
    yield* copyFolder(lastHead, headDir);

    // ---- base ----
    const name = nativeCacheName(base.shortBase, themes, { ...picked, settings: deviceSettings });
    yield* provideBase(settings, folders, { name, shortBase: base.shortBase }, takeBase(settings, sides, picked, warnings));
    return picked;
  }, Effect.scoped);
  const { name, os, udid, scale } = yield* captureBoth();
  // Never "no issues" for a run that checked nothing: the report and --json say why instead.
  if (isApp) return { device: { name, os, udid, scale }, a11yNote: 'Accessibility is checked only for web and React Native stories.' };
  const a11yNote = yield* nativeA11yNote(headDir, Boolean(args['no-a11y']));
  if (a11yNote && !args['no-a11y']) console.warn(`\n! Accessibility not checked: ${a11yNote}`);
  return { device: { name, os, udid, scale }, a11yNote };
});
