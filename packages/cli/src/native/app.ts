// The stories of an iOS app (SwiftUI) or an Android one (Jetpack Compose): one pass of the action's
// capture script per side, which builds the app and runs the test in it that takes the screenshots.

import * as Effect from 'effect/Effect';

import { runChild } from '../processes.ts';
import { attempt, output } from '../runtime.ts';
import type { Settings } from '../settings.ts';
import { resetFolder } from '../work-folder.ts';
import type { ReadyDevice } from './device.ts';
import { findSdk } from './emulator.ts';
import type { NativeOptions } from './run.ts';
import { sharedFile } from './shared.ts';

/** Capture every story of the app in `appDir` into `out`: false when the build, the test or a story failed. */
export const captureApp = Effect.fnUntraced(function* (
  settings: Settings,
  { platform, udid }: ReadyDevice,
  { appDir, out, derivedData }: { appDir: string; out: string; derivedData: string },
) {
  const { env, native, themes } = settings;
  const { scheme, project, module, variant, test } = native.app;
  yield* resetFolder(out);
  const script = yield* attempt(() => sharedFile(`actions/${platform}/scripts/capture`));
  const sdk = platform === 'android' && (yield* findSdk());
  const options = sdk
    ? { module, variant }
    : { 'device-id': udid, scheme, [project?.endsWith('.xcworkspace') ? 'workspace' : 'project']: project };
  const args = Object.entries({ out, themes, test, ...options }).flatMap(([name, value]) => (value ? [`--${name}=${value}`] : []));
  return yield* runChild(settings, process.execPath, [script, ...args], {
    cwd: appDir,
    env: {
      ...env,
      STORYDIFF_DERIVED_DATA: derivedData,
      // The app on this device can be the user's own, with their data in it: removed only when they say so.
      ...(sdk && { ANDROID_HOME: sdk.home, ANDROID_SERIAL: udid, STORYDIFF_KEEP_APP: String(process.env.STORYDIFF_KEEP_APP !== 'false') }),
    },
  });
});

/** What decides the screenshots of an app, other than its code. */
export type AppSettings = {
  app: NativeOptions['app'];
  buildArgs: string;
  /** The version of Xcode: the look of the system's controls comes with its SDK. */
  xcode: string;
};

export const appSettings = Effect.fnUntraced(function* ({ native, platform }: Settings) {
  const isIos = platform === 'ios';
  const settings: AppSettings = {
    app: native.app,
    buildArgs: process.env[isIos ? 'STORYDIFF_XCODEBUILD_ARGS' : 'STORYDIFF_GRADLE_ARGS'] ?? '',
    xcode: isIos ? yield* output('xcodebuild', ['-version']) : '',
  };
  return settings;
});
