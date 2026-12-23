// Pick the Android device for the capture, wait until it has booted, and print its serial on stdout.
//
//   node device.ts [--timeout 300]
//
// Uses ANDROID_SERIAL if set, else the only connected device (in CI, the emulator that
// reactivecircus/android-emulator-runner started). Waits for sys.boot_completed, then turns off
// animations, so screenshots never catch a transition. Logs go to stderr.

import * as Effect from 'effect/Effect';

import { adbExecutable, ANIMATION_SCALES, readyDevices, waitForBoot } from '../../../packages/native-core/scripts/android.ts';
import { scriptArgs } from '../../../packages/native-core/scripts/lib.ts';
import { Failure, output, runMain } from '../../../packages/native-core/scripts/runtime.ts';

const USAGE = 'Usage: device.ts [--timeout <seconds>]';
const log = (msg: string): void => console.error(msg);

const prepareDevice = Effect.gen(function* () {
  const args = yield* scriptArgs({ timeout: { type: 'string' } }, USAGE);
  const timeout = Number(args.timeout || 300);
  if (!(timeout > 0)) return yield* new Failure({ message: USAGE });

  const adbPath = yield* adbExecutable();
  const adb = (...a: string[]) => Effect.map(output(adbPath, a, { stderr: 'inherit' }), (said) => said.trim());

  let serial = process.env.ANDROID_SERIAL?.trim() || '';
  if (!serial) {
    const devices = readyDevices(yield* adb('devices'));
    if (devices.length !== 1) {
      return yield* new Failure({
        message: devices.length
          ? `Several Android devices are connected (${devices.join(', ')}): set ANDROID_SERIAL to the one to capture on.`
          : 'No Android device is connected: start an emulator first.',
      });
    }
    serial = devices[0];
  }
  const shell = (command: string) => adb('-s', serial, 'shell', command);

  log(`Waiting for ${serial} to boot…`);
  yield* adb('-s', serial, 'wait-for-device');
  yield* waitForBoot(shell, serial, timeout);
  for (const setting of ANIMATION_SCALES) yield* shell(`settings put global ${setting} 0`);
  const [model, release, api] = yield* Effect.forEach(['product.model', 'build.version.release', 'build.version.sdk'], (name) =>
    shell(`getprop ro.${name}`),
  );
  log(`Using ${serial} (${model}, Android ${release}, API ${api})`);
  process.stdout.write(`${serial}\n`);
});

runMain(Effect.mapError(prepareDevice, (cause) => new Failure({ message: cause.message, cause })));
