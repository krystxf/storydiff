// Pick the Android device for the capture, wait until it has booted, and print its serial on stdout.
//
//   node device.ts [--timeout 300]
//
// Uses ANDROID_SERIAL if set, else the only connected device (in CI, the emulator that
// reactivecircus/android-emulator-runner started). Waits for sys.boot_completed, then turns off
// animations, so screenshots never catch a transition. Logs go to stderr.

import { execFileSync } from 'node:child_process';

import * as Effect from 'effect/Effect';

import { adbExecutable, readyDevices, ANIMATION_SCALES } from '../../../packages/native-core/scripts/android.ts';
import { scriptArgs } from '../../../packages/native-core/scripts/lib.ts';

const args = Effect.runSync(scriptArgs({ timeout: { type: 'string' } }, 'Usage: device.ts [--timeout <seconds>]'));
const timeout = Number(args.timeout || 300);
const log = (msg: string): void => console.error(msg);

const adbPath = adbExecutable();
const adb = (...a: string[]): string => execFileSync(adbPath, a, { encoding: 'utf8' }).trim();

let serial = process.env.ANDROID_SERIAL?.trim() || '';
if (!serial) {
  const devices = readyDevices(adb('devices'));
  if (devices.length !== 1) {
    log(
      devices.length
        ? `Several Android devices are connected (${devices.join(', ')}): set ANDROID_SERIAL to the one to capture on.`
        : 'No Android device is connected: start an emulator first.',
    );
    process.exit(1);
  }
  serial = devices[0];
}
const shell = (...a: string[]): string => adb('-s', serial, 'shell', ...a);

log(`Waiting for ${serial} to boot…`);
adb('-s', serial, 'wait-for-device');
const deadline = Date.now() + timeout * 1000;
while (shell('getprop', 'sys.boot_completed') !== '1') {
  if (Date.now() > deadline) {
    log(`${serial} didn't finish booting within ${timeout} s.`);
    process.exit(1);
  }
  execFileSync('sleep', ['2']);
}
for (const setting of ANIMATION_SCALES) {
  shell('settings', 'put', 'global', setting, '0');
}
log(
  `Using ${serial} (${shell('getprop', 'ro.product.model')}, Android ${shell('getprop', 'ro.build.version.release')}, API ${shell('getprop', 'ro.build.version.sdk')})`,
);
process.stdout.write(`${serial}\n`);
