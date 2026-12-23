// Both sides of a React Native Storybook: captured in Expo Go on an iPhone simulator or an Android emulator.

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
import type { ReadyDevice } from './device.ts';
import { captureNative, completeCapture, nativeA11yNote, nativeCaptureFailure } from './run.ts';
import { nativeCacheName } from './simulator.ts';

/** The stories captured into `out`, and whether every one of them was (only then may a base be cached). */
const captureSide = Effect.fnUntraced(function* (
  { args, env, native, stdout, themes }: Settings,
  picked: ReadyDevice,
  { appDir, out, what }: { appDir: string; out: string; what: string },
) {
  yield* picked.pin;
  const didSucceed = yield* captureNative({
    appDir,
    out,
    device: picked,
    themes,
    options: native,
    env,
    a11y: !args['no-a11y'],
    stdout,
  });
  if (!fs.existsSync(path.join(out, 'manifest.json'))) return yield* fail(yield* nativeCaptureFailure(out, what));
  if (!(yield* picked.isPinned))
    return yield* fail(
      `Android restarted the status bar of ${picked.name} during the capture, so its screenshots cannot be compared. Run storydiff again.`,
    );
  if (!didSucceed)
    console.warn('Some stories could not be captured (see above): they are not compared, and are listed again below the totals.');
  const entries = yield* readManifest(out);
  return { entries, complete: completeCapture({ exitedOk: didSucceed, manifest: entries }) };
});

/** Capture the base into `baseDir`; false when its screenshots are not to be kept. */
const takeBase = Effect.fnUntraced(function* (
  settings: Settings,
  { place, base, folders: { baseDir, nativeBase } }: Sides,
  picked: ReadyDevice,
  warnings: string[],
) {
  const { shortBase } = base;
  const { treeCwd, isWhole } = yield* checkOutBase(settings, place, base, warnings);
  step(`Taking screenshots of ${shortBase} on ${picked.name}`);
  const side = yield* captureSide(settings, picked, { appDir: treeCwd, out: nativeBase, what: shortBase });
  if (!side.entries.length && fs.existsSync(path.join(treeCwd, settings.native.configPath))) {
    console.warn(
      `! ${shortBase} listed no stories: every story will show as added. If its dependencies differ, pass --base-install "<install command>".`,
    );
  }
  yield* replaceFolder(nativeBase, baseDir);
  // A later run would show the missing stories as added: compare with this capture once, then drop it.
  if (!side.complete) console.warn(`! Not all of ${shortBase} was captured: its screenshots are used for this run only, not cached.`);
  return side.complete && isWhole;
}, Effect.scoped);

/** Capture the working tree into `headDir`, and the base into `baseDir`, on one device. */
export const captureNativeSides = Effect.fnUntraced(function* (settings: Settings, sides: Sides, warnings: string[]) {
  const { args, env, native, themes } = settings;
  const { place, base, folders } = sides;
  const { headDir, lastHead } = folders;
  const appDir = process.cwd();
  if (!fs.existsSync(path.join(appDir, native.configPath)))
    return yield* fail(
      `There is no ${native.configPath} folder in ${appDir}. Run storydiff in the Expo app's folder, or pass --config-path <dir>.`,
    );
  if (themes.split(',').some((t) => !['light', 'dark'].includes(t.trim())))
    return yield* fail(`React Native stories are captured in the device's light and dark appearance: --themes ${themes} cannot be used.`);
  // Loaded here: Effect's HTTP client, which gets Expo Go, would slow down the start of every other run.
  const { chooseDevice, prepareDevice } = yield* Effect.promise(() => import('./device.ts'));
  const { expoSdk } = yield* Effect.promise(() => import('./expo-go.ts'));

  const captureBoth = Effect.fnUntraced(function* () {
    // Also on another device: the screenshots are taken in the same folders, and Metro writes to the app's.
    yield* lockOut(appDir, 'is taking screenshots of this app');
    const dependencies = settings.baseInstall ? null : yield* installedDependencies(place);
    const chosen = yield* chooseDevice(native);
    if (chosen.warning) console.warn(`\n! ${chosen.warning}`);
    const sdk = yield* expoSdk(appDir);
    step(`Preparing ${chosen.device.name}${chosen.device.platform === 'ios' ? ` (${chosen.device.os})` : ''}`);
    const picked = yield* prepareDevice(chosen.device, appDir, (m) => console.log(m));
    const deviceSettings = {
      a11y: !args['no-a11y'],
      configPath: native.configPath,
      startCommand: native.startCommand,
      ignoreStoryNames: env.STORYDIFF_IGNORE_STORY_NAMES,
      mask: process.env.STORYDIFF_SCREENSHOT_MASK || 'black', // the capture script's default
      baseInstall: settings.baseInstall,
      emptySubmodules: yield* emptySubmodules(place.repoRoot),
      dependencies,
      environment: yield* buildEnvironment(place),
      expoSdk: sdk,
      screen: picked.screen,
      folder: place.prefix,
    };

    // ---- head: the working tree as it is, uncommitted changes included ----
    step(`Taking screenshots of your working tree on ${picked.name} (Metro bundles the stories first: about a minute)`);
    const head = (yield* captureSide(settings, picked, { appDir, out: lastHead, what: 'your working tree' })).entries;
    if (!head.length)
      return yield* fail(`Storybook listed no stories. Check the stories globs in ${native.configPath}/main.ts and --ignore-story-names.`);
    yield* copyFolder(lastHead, headDir);

    // ---- base ----
    const name = nativeCacheName(base.shortBase, themes, { ...picked, settings: deviceSettings });
    yield* provideBase(settings, folders, { name, shortBase: base.shortBase }, takeBase(settings, sides, picked, warnings));
    return picked;
  }, Effect.scoped);
  const { name, os, udid, scale } = yield* captureBoth();
  // Never "no issues" for a run that checked nothing: the report and --json say why instead.
  const a11yNote = yield* nativeA11yNote(headDir, Boolean(args['no-a11y']));
  if (a11yNote && !args['no-a11y']) console.warn(`\n! Accessibility not checked: ${a11yNote}`);
  return { device: { name, os, udid, scale }, a11yNote };
});
