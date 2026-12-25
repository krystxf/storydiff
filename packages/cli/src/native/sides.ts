// Both sides of stories on one or several devices, iPhone simulators or Android emulators: a React Native
// Storybook in Expo Go, or an iOS or an Android app.

import fs from 'node:fs';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import * as Scope from 'effect/Scope';

import { provideBase } from '../base-cache.ts';
import { checkOutBase } from '../base-checkout.ts';
import { buildEnvironment, installedDependencies } from '../dependencies.ts';
import { lockOut } from '../folder-lock.ts';
import { readManifest, safe } from '../lib.ts';
import { fail, step, warn } from '../messages.ts';
import type { Sides } from '../run-folders.ts';
import { attempt } from '../runtime.ts';
import type { Settings } from '../settings.ts';
import { emptySubmodules } from '../submodules.ts';
import { copyFolder, replaceFolder, resetFolder } from '../work-folder.ts';
import { appSettings, captureApp } from './app.ts';
import type { ChosenDevice, ReadyDevice } from './device.ts';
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
  { base: { shortBase }, folders: { baseDir, nativeBase, runDir } }: Sides,
  picked: ReadyDevice,
  { treeCwd, isWhole }: Effect.Success<ReturnType<typeof checkOutBase>>,
) {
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
});

/** The folders that a device's screenshots go through: one for each device in those of the run. */
const foldersOf = (folders: Sides['folders'], device: string): Sides['folders'] => {
  const own = (dir: string): string => path.join(dir, safe(device));
  return {
    ...folders,
    lastHead: own(folders.lastHead),
    nativeBase: own(folders.nativeBase),
    headDir: own(folders.headDir),
    baseDir: own(folders.baseDir),
  };
};

/** Write the manifest of `dir`: the captures of all the devices, whose screenshots are in a folder for each. */
const joinManifests = Effect.fnUntraced(function* (dir: string, devices: readonly string[]) {
  const all = yield* Effect.forEach(devices, (device) =>
    Effect.map(readManifest(path.join(dir, safe(device))), (entries) =>
      entries.map((entry) => ({ ...entry, device, file: entry.file && `${safe(device)}/${entry.file}` })),
    ),
  );
  yield* attempt(() => fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(all.flat())));
});

/** Capture the working tree into `headDir`, and the base into `baseDir`, on each of the devices. */
export const captureNativeSides = Effect.fnUntraced(function* (settings: Settings, sides: Sides, warnings: string[]) {
  const { args, env, native, platform, themes } = settings;
  const isApp = platform !== 'react-native';
  const { place, base, folders, isBaseMissing } = sides;
  const appDir = process.cwd();
  if (!isApp && !fs.existsSync(path.join(appDir, native.configPath)))
    return yield* fail(
      `There is no ${native.configPath} folder in ${appDir}. Run storydiff in the Expo app's folder, or pass --config-path <dir>.`,
    );
  if (themes.split(',').some((t) => !['light', 'dark'].includes(t.trim())))
    return yield* fail(`Stories on a device are captured in its light and dark appearance: --themes ${themes} cannot be used.`);
  // Loaded here: Effect's HTTP client, which gets Expo Go, would slow down the start of every other run.
  const { chooseDevices, prepareDevice } = yield* Effect.promise(() => import('./device.ts'));
  const { expoSdk } = yield* Effect.promise(() => import('./expo-go.ts'));

  const captureAll = Effect.fnUntraced(function* () {
    // Also on other devices: the screenshots are taken in the same folders, and Metro writes to the app's.
    yield* lockOut(appDir, 'is taking screenshots of this app');
    const dependencies = settings.baseInstall ? null : yield* installedDependencies(place);
    const chosen = yield* chooseDevices(native.devices, { os: native.os, platform });
    const ownSettings = {
      ...(isApp
        ? yield* appSettings(settings)
        : {
            a11y: !args['no-a11y'],
            configPath: native.configPath,
            startCommand: native.startCommand,
            mask: process.env.STORYDIFF_SCREENSHOT_MASK || 'black', // the capture script's default
            expoSdk: yield* expoSdk(appDir),
          }),
      ignoreStoryNames: env.STORYDIFF_IGNORE_STORY_NAMES,
      baseInstall: settings.baseInstall,
      emptySubmodules: yield* emptySubmodules(place.repoRoot),
      dependencies,
      environment: yield* buildEnvironment(place),
      folder: place.prefix,
    };
    for (const dir of [folders.lastHead, folders.nativeBase]) yield* resetFolder(dir);
    // One checkout for all the devices, made when the cache does not have the screenshots of one.
    const checkOut = yield* Effect.cached(Scope.provide(checkOutBase(settings, place, base, warnings), yield* Effect.scope));

    const captureDevice = Effect.fnUntraced(function* (device: ChosenDevice) {
      const own = foldersOf(folders, device.name);
      step(`Preparing ${device.name}${device.platform === 'ios' ? ` (${device.os})` : ''}`);
      const picked = yield* prepareDevice(device, isApp ? null : appDir, (m) => console.log(m));

      // ---- head: the working tree as it is, uncommitted changes included ----
      const first = isApp ? 'the app is built first: that can take minutes' : 'Metro bundles the stories first: about a minute';
      step(`Taking screenshots of your working tree on ${picked.name} (${first})`);
      // Kept, so that the next run builds only what changed.
      const derivedData = path.join(settings.work, 'DerivedData');
      const head = (yield* captureSide(settings, picked, { appDir, out: own.lastHead, what: 'your working tree', derivedData })).entries;
      if (!head.length)
        return yield* fail(
          isApp
            ? `There are no stories to compare (see above). They are written with storydiff's library, and a test in the app takes their screenshots: https://github.com/krystxf/storydiff/tree/main/actions/${platform}`
            : `Storybook listed no stories. Check the stories globs in ${native.configPath}/main.ts and --ignore-story-names.`,
        );
      yield* copyFolder(own.lastHead, own.headDir);

      // ---- base ----
      const name = nativeCacheName(base.shortBase, themes, { ...picked, settings: { ...ownSettings, screen: picked.screen } });
      const take = Effect.flatMap(checkOut, (tree) => takeBase(settings, { ...sides, folders: own }, picked, tree));
      if (!isBaseMissing) yield* provideBase(settings, own, { name, shortBase: base.shortBase }, take);
      const { os, udid, scale } = picked;
      return { name: picked.name, os, udid, scale };
    }, Effect.scoped);
    // One after the other: Metro and the builds write to the app's folder.
    return yield* Effect.forEach(chosen, captureDevice);
  }, Effect.scoped);
  const devices = yield* captureAll();
  const names = devices.map(({ name }) => name);
  yield* joinManifests(folders.headDir, names);
  if (isBaseMissing) yield* resetFolder(folders.baseDir);
  yield* joinManifests(folders.baseDir, isBaseMissing ? [] : names);

  // Never "no issues" for a run that checked nothing: the report and --json say why instead.
  if (isApp) return { devices, a11yNote: 'Accessibility is checked only for web and React Native stories.' };
  const notes: string[] = [];
  for (const name of names) {
    const note = yield* nativeA11yNote(foldersOf(folders, name).headDir, Boolean(args['no-a11y']));
    if (!note) continue;
    notes.push(note);
    if (!args['no-a11y']) warn(warnings, `Accessibility not checked on ${name}: ${note}`);
  }
  return { devices, a11yNote: notes[0] };
});
