// Pick the Android device for the capture, wait until it has booted, and print its serial on stdout.
//
//   node device.mts [--timeout 300]
//
// Uses ANDROID_SERIAL if set, else the only connected device (in CI, the emulator that
// reactivecircus/android-emulator-runner started). Waits for sys.boot_completed, then turns off
// animations, so screenshots never catch a transition. Logs go to stderr.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from './lib.mts';

const args = parseArgs(process.argv.slice(2));
const timeout = Number(typeof args.timeout === 'string' ? args.timeout : 300);
const log = (msg: string): void => console.error(msg);

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '';
const adbPath = sdk && fs.existsSync(path.join(sdk, 'platform-tools', 'adb')) ? path.join(sdk, 'platform-tools', 'adb') : 'adb';
const adb = (...a: string[]): string => execFileSync(adbPath, a, { encoding: 'utf8' }).trim();

let serial = process.env.ANDROID_SERIAL?.trim() || '';
if (!serial) {
  const devices = adb('devices').split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p[1] === 'device').map((p) => p[0]);
  if (devices.length !== 1) {
    log(devices.length
      ? `Several Android devices are connected (${devices.join(', ')}): set ANDROID_SERIAL to the one to capture on.`
      : 'No Android device is connected: start an emulator first.');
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
for (const setting of ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale']) {
  shell('settings', 'put', 'global', setting, '0');
}
log(`Using ${serial} (${shell('getprop', 'ro.product.model')}, Android ${shell('getprop', 'ro.build.version.release')}, API ${shell('getprop', 'ro.build.version.sdk')})`);
process.stdout.write(`${serial}\n`);
