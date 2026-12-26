// Android device helpers shared by actions/android and actions/react-native (capture on an emulator).

import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as Schedule from 'effect/Schedule';
import * as Schema from 'effect/Schema';
import type { Scope } from 'effect/Scope';

import { parseJson } from './lib.ts';
import { Failure } from './runtime.ts';

/** The Android SDK folder (ANDROID_HOME, else ANDROID_SDK_ROOT), or '' when neither is set. */
export function androidSdk(env: NodeJS.ProcessEnv = process.env): string {
  return env.ANDROID_HOME || env.ANDROID_SDK_ROOT || '';
}

/** The SDK's adb when there is one, else adb from PATH. */
export const adbExecutable = Effect.fnUntraced(function* (env: NodeJS.ProcessEnv = process.env) {
  const sdk = androidSdk(env);
  const adb = sdk ? path.join(sdk, 'platform-tools', 'adb') : '';
  return adb && (yield* (yield* FileSystem).exists(adb)) ? adb : 'adb';
});

/** The serials of the devices `adb devices` lists as ready (state "device", not offline or unauthorized). */
export function readyDevices(adbDevicesOutput: string): string[] {
  return adbDevicesOutput
    .split('\n')
    .slice(1) // "List of devices attached"
    .map((line) => line.trim().split(/\s+/))
    .flatMap(([serial, state]) => (serial && state === 'device' ? [serial] : []));
}

/** Global settings that, set to 0, turn animations off so no screenshot catches a transition. */
export const ANIMATION_SCALES = ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale'] as const;

/** Runs a command line in the device's shell: what it printed, trimmed. */
type DeviceShell<E, R> = (command: string) => Effect.Effect<string, E, R>;

/** Wait until Android has booted, for at most `seconds`: "adb wait-for-device" has no limit, and waits only until the device answers. */
export const waitForBoot = <E, R>(shell: DeviceShell<E, R>, serial: string, seconds: number) =>
  shell('getprop sys.boot_completed').pipe(
    Effect.repeat({ until: (booted) => booted === '1', schedule: Schedule.spaced('1 second') }),
    Effect.timeoutOrElse({
      duration: `${seconds} seconds`,
      orElse: () => new Failure({ message: `${serial} didn't finish booting within ${seconds} s.` }),
    }),
  );

const demo = (command: string): string => `am broadcast -a com.android.systemui.demo -e command ${command}`;
/** Prints something when the status bar is in demo mode, from Android 12 on. */
export const DEMO_MODE = 'dumpsys activity service com.android.systemui/.SystemUIService DemoModeController | grep isInDemoMode=true';

/** Only an emulator loses its gesture bar: a phone whose run was killed would have no home gesture until it restarts. */
const isEmulator = (serial: string): boolean => serial.startsWith('emulator-');
/** Without `home` and `recents` there is no gesture bar. `none` is disabled: it is back. */
const disable = (what: string): string => `cmd statusbar send-disable-flag ${what}`;

/**
 * Make a booted device's screen the same for every screenshot: awake, no animations, no error
 * dialogs, and a status bar with a fixed clock (9:41), full battery and Wi-Fi, no mobile signal and
 * no notifications. On an emulator also without the gesture bar.
 * From Android 12 on it does not end before the status bar runs: the caller sets the limit.
 */
export const pinScreen = Effect.fnUntraced(function* <E, R>(shell: DeviceShell<E, R>, serial: string, log: (message: string) => void) {
  // No crash or "isn't responding" dialogs, which a slow start of the status bar can bring too. On a slow
  // CI emulator the launcher can stop responding while Metro bundles, and its dialog then dims every later
  // screenshot. With dialogs hidden, Android kills the stuck app instead.
  yield* shell('settings put global hide_error_dialogs 1');

  // System UI demo mode: fixed clock and icons, no notifications. Asked for until it is on: on a busy
  // machine the status bar starts long after the boot, and Android may restart it. Allowed with a new value
  // on each try: the status bar of Android 15 and 16 can miss a write while it starts, and Android does not
  // announce one that changes nothing.
  // Before Android 12 (API level 31) it does not say whether it is on: asked for once.
  yield* shell(
    `until settings put global sysui_demo_allowed $((n += 1)); ${DEMO_MODE}; do ${demo('enter')}; [ $(getprop ro.build.version.sdk) -ge 31 ] || break; sleep 1; done`,
  );

  yield* shell('svc power stayon true');
  yield* shell('input keyevent KEYCODE_WAKEUP');
  yield* shell('wm dismiss-keyguard');
  for (const key of ANIMATION_SCALES) yield* shell(`settings put global ${key} 0`);

  // A dialog that is already open closes when its app is stopped.
  const windows = yield* shell('dumpsys window windows');
  for (const [, proc] of windows.matchAll(/Application (?:Not Responding|Error): ([\w.]+)/g)) {
    log(`Closing the error dialog of ${proc}`);
    yield* shell(`am force-stop ${proc}`);
  }

  // No banner over a story.
  yield* shell('settings put global heads_up_notifications_enabled 0');

  yield* shell(demo('clock -e hhmm 0941'));
  yield* shell(demo('battery -e level 100 -e plugged false'));
  // On Android 15 and 16 a mobile icon that is shown goes on following the real signal. Wi-Fi has to stay:
  // without any network icon, one for satellites shows up after 10 seconds.
  yield* shell(demo('network -e wifi show -e level 4'));
  yield* shell(demo('network -e mobile hide'));
  yield* shell(demo('notifications -e visible false'));
  // Its round ends are not the same pixels each time. Where it cannot be hidden, a screenshot with it is better than none.
  if (isEmulator(serial)) yield* Effect.ignore(shell(disable('home recents')));
});

/**
 * Keep what pinScreen changes on the device `serial`, and put it back when the scope closes, the
 * appearance too. Gives the command that does it by hand, for when nothing closes the scope (kill -9).
 */
export const keepScreen = <E, R>(shell: DeviceShell<E, R>, adb: string, serial: string): Effect.Effect<string, E, R | Scope> => {
  const keys = [
    ...ANIMATION_SCALES,
    'hide_error_dialogs',
    'heads_up_notifications_enabled',
    'sysui_demo_allowed',
    'stay_on_while_plugged_in',
  ];
  // Quoted only when it must be, and in a way that cmd knows too.
  const program = adb.includes(' ') ? `"${adb}"` : adb;
  const byHand = (commands: string[]): string => `${program} -s ${serial} shell "${commands.join('; ')}"`;
  const read = Effect.gen(function* () {
    const putBack = [demo('exit')];
    if (isEmulator(serial)) putBack.push(disable('none'));
    for (const key of keys) {
      const value = yield* shell(`settings get global ${key}`);
      putBack.push(value === 'null' ? `settings delete global ${key}` : `settings put global ${key} ${value}`);
    }
    const night = /Night mode: (\w+)/.exec(yield* shell('cmd uimode night'))?.[1];
    return night ? [...putBack, `cmd uimode night ${night}`] : putBack;
  });
  // Each on its own: one that hangs or fails must not keep the others from being put back. Twice, as a second Ctrl+C stops adb while it starts, also in a process group of its own.
  const putBack = Effect.fnUntraced(function* (commands: string[]) {
    const failed: string[] = [];
    for (const command of commands)
      yield* Effect.catch(Effect.timeout(Effect.retry(shell(command), { times: 1 }), '10 seconds'), () =>
        Effect.sync(() => failed.push(command)),
      );
    if (failed.length)
      console.error(`! Not all settings of the device could be put back. When it is connected again, run:\n  ${byHand(failed)}`);
  });
  return Effect.map(Effect.acquireRelease(read, putBack, { interruptible: true }), byHand);
};

/** What Gradle writes next to the APKs it built. */
const outputMetadataSchema = Schema.Struct({
  variantName: Schema.optionalKey(Schema.String),
  elements: Schema.optionalKey(Schema.Array(Schema.Struct({ outputFile: Schema.String }))),
});

/**
 * The APKs Gradle built for a variant ("freeDebug", "freeDebugAndroidTest"), found through the
 * output-metadata.json it writes next to them: with two flavor dimensions the folder's name cannot
 * be told from the variant's (freeProdDebug is in freeProd/debug).
 */
export const variantApks = Effect.fnUntraced(function* (apkRoot: string, variantName: string) {
  const fs = yield* FileSystem;
  if (!(yield* fs.exists(apkRoot))) return [];
  const found = (yield* fs.readDirectory(apkRoot, { recursive: true })).filter((file) => path.basename(file) === 'output-metadata.json');
  const apks = yield* Effect.forEach(found, (name) =>
    Effect.gen(function* () {
      const file = path.join(apkRoot, name);
      const metadata = yield* parseJson(outputMetadataSchema, yield* fs.readFileString(file), file);
      if (metadata.variantName !== variantName) return [];
      return (metadata.elements ?? []).map((e) => path.join(path.dirname(file), e.outputFile));
    }),
  );
  return apks.flat();
});
