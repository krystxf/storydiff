/* oxlint-disable typescript/no-unsafe-type-assertion */
// Android device helpers shared by actions/android and actions/react-native (capture on an emulator).

import fs from 'node:fs';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import type { Scope } from 'effect/Scope';

/** The Android SDK folder (ANDROID_HOME, else ANDROID_SDK_ROOT), or '' when neither is set. */
export function androidSdk(env: NodeJS.ProcessEnv = process.env): string {
  return env.ANDROID_HOME || env.ANDROID_SDK_ROOT || '';
}

/** The SDK's adb when there is one, else adb from PATH. */
export function adbExecutable(env: NodeJS.ProcessEnv = process.env): string {
  const sdk = androidSdk(env);
  const adb = sdk ? path.join(sdk, 'platform-tools', 'adb') : '';
  return adb && fs.existsSync(adb) ? adb : 'adb';
}

/** The serials of the devices `adb devices` lists as ready (state "device", not offline or unauthorized). */
export function readyDevices(adbDevicesOutput: string): string[] {
  return adbDevicesOutput
    .split('\n')
    .slice(1) // "List of devices attached"
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts[1] === 'device')
    .map((parts) => parts[0]);
}

/** Global settings that, set to 0, turn animations off so no screenshot catches a transition. */
export const ANIMATION_SCALES = ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale'] as const;

/** Runs a command line in the device's shell: what it printed, trimmed. */
type DeviceShell<E, R> = (command: string) => Effect.Effect<string, E, R>;

const demo = <E, R>(shell: DeviceShell<E, R>, command: string): Effect.Effect<string, E, R> =>
  shell(`am broadcast -a com.android.systemui.demo -e command ${command}`);

/**
 * Make a booted device's screen the same for every screenshot: awake, no animations, no error
 * dialogs, and a status bar with a fixed clock (9:41), full battery and signal, and no notifications.
 */
export const pinScreen = Effect.fnUntraced(function* <E, R>(shell: DeviceShell<E, R>, log: (message: string) => void) {
  yield* shell('svc power stayon true');
  yield* shell('input keyevent KEYCODE_WAKEUP');
  yield* shell('wm dismiss-keyguard');
  for (const key of ANIMATION_SCALES) yield* shell(`settings put global ${key} 0`);

  // No crash or "isn't responding" dialogs. On a slow CI emulator the launcher can stop
  // responding while Metro bundles, and its dialog then dims every later screenshot. With
  // dialogs hidden, Android kills the stuck app instead. A dialog that is already open closes
  // when its app is stopped.
  yield* shell('settings put global hide_error_dialogs 1');
  const windows = yield* shell('dumpsys window windows');
  for (const [, proc] of windows.matchAll(/Application (?:Not Responding|Error): ([\w.]+)/g)) {
    log(`Closing the error dialog of ${proc}`);
    yield* shell(`am force-stop ${proc}`);
  }

  // System UI demo mode: fixed clock and icons, no notifications.
  yield* shell('settings put global sysui_demo_allowed 1');
  yield* demo(shell, 'enter');
  yield* demo(shell, 'clock -e hhmm 0941');
  yield* demo(shell, 'battery -e level 100 -e plugged false');
  yield* demo(shell, 'network -e wifi show -e level 4');
  yield* demo(shell, 'network -e mobile show -e datatype none -e level 4');
  yield* demo(shell, 'notifications -e visible false');
});

/** Keep what pinScreen changes, and put it back when the scope closes, the appearance too. */
export const keepScreen = <E, R>(shell: DeviceShell<E, R>): Effect.Effect<void, E, R | Scope> => {
  const keys = [...ANIMATION_SCALES, 'hide_error_dialogs', 'sysui_demo_allowed', 'stay_on_while_plugged_in'];
  const read = Effect.all({
    settings: Effect.forEach(keys, (key) => Effect.map(shell(`settings get global ${key}`), (value) => ({ key, value }))),
    night: Effect.map(shell('cmd uimode night'), (said) => /Night mode: (\w+)/.exec(said)?.[1]),
  });
  // Each on its own: one that fails (a second Ctrl+C stops adb too) must not keep the others from being put back.
  const tryShell = (command: string): Effect.Effect<void, never, R> => Effect.ignore(shell(command));
  return Effect.asVoid(
    Effect.acquireRelease(read, ({ settings, night }) =>
      Effect.gen(function* () {
        yield* Effect.ignore(demo(shell, 'exit'));
        for (const { key, value } of settings)
          yield* tryShell(value === 'null' ? `settings delete global ${key}` : `settings put global ${key} ${value}`);
        if (night) yield* tryShell(`cmd uimode night ${night}`);
      }),
    ),
  );
};

/**
 * The APKs Gradle built for a variant ("freeDebug", "freeDebugAndroidTest"), found through the
 * output-metadata.json it writes next to them: with two flavor dimensions the folder's name cannot
 * be told from the variant's (freeProdDebug is in freeProd/debug).
 */
export function variantApks(apkRoot: string, variantName: string): string[] {
  if (!fs.existsSync(apkRoot)) return [];
  return fs
    .readdirSync(apkRoot, { recursive: true, encoding: 'utf8' })
    .filter((file) => path.basename(file) === 'output-metadata.json')
    .flatMap((file) => {
      const metadata = JSON.parse(fs.readFileSync(path.join(apkRoot, file), 'utf8')) as {
        variantName?: string;
        elements?: { outputFile: string }[];
      };
      if (metadata.variantName !== variantName) return [];
      return (metadata.elements ?? []).map((e) => path.join(apkRoot, path.dirname(file), e.outputFile));
    });
}
