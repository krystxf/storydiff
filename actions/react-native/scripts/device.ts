// Prepare a device for stable screenshots and print its id (simulator UDID / adb serial) on stdout.
//
//   node device.ts --platform ios [--device "iPhone 16"]
//   node device.ts --platform android [--device emulator-5554] [--app-dir apps/native]
//
// iOS: boots the named simulator (default: a booted iPhone, else the first iPhone on the newest
//      runtime) and opens Simulator.app so Expo CLI does not wait for it.
// Android: uses the named (default: first) running emulator, waits for boot, keeps the screen on,
//      turns animations off and installs the SDK's Expo Go with every runtime permission granted,
//      so no permission dialog covers a story.
// Both pin the status bar (clock 9:41, full battery and signal). Logs go to stderr.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { adbExecutable, readyDevices, ANIMATION_SCALES } from '../../../packages/native-core/scripts/android.ts';
import { scriptArgs, isPlatform } from '../../../packages/native-core/scripts/lib.ts';
import { iosSimulators, STATUS_BAR_OVERRIDE, type SimDevice } from '../../../packages/native-core/scripts/simulators.ts';

const USAGE = 'Usage: device.ts --platform ios|android [--device <name|serial>] [--app-dir .]';
const args = scriptArgs({ platform: { type: 'string' }, device: { type: 'string' }, 'app-dir': { type: 'string' } }, USAGE);
const platform = args.platform;
const wanted = args.device?.trim() ?? '';
/** The Expo app's folder, whose installed `expo` decides which Expo Go to install. */
const appDir = args['app-dir'] || '.';
const log = (msg: string): void => console.error(msg);

if (!isPlatform(platform)) {
  log(USAGE);
  process.exit(1);
}

const id = platform === 'ios' ? bootSimulator() : await prepareEmulator();
process.stdout.write(`${id}\n`);

function bootSimulator(): string {
  const simctl = (...a: string[]): string => execFileSync('xcrun', ['simctl', ...a], { encoding: 'utf8' });
  const { devices } = JSON.parse(simctl('list', 'devices', 'available', '-j')) as {
    devices: Record<string, SimDevice[]>;
  };

  // Newest runtime first. Unlike ios/, any runtime will do: Expo Go needs no build for the SDK.
  const candidates = iosSimulators(devices);
  const iphones = candidates.filter((d) => d.name.startsWith('iPhone'));
  const device = wanted ? candidates.find((d) => d.name === wanted) : (iphones.find((d) => d.state === 'Booted') ?? iphones[0]);

  if (!device) {
    const names = [...new Set(candidates.map((d) => d.name))].join(', ');
    log(wanted ? `No available simulator named "${wanted}". Available: ${names}` : 'No available iPhone simulator.');
    process.exit(1);
  }
  if (device.state !== 'Booted') {
    log(`Booting ${device.name} (${device.runtime.split('.').pop()}, ${device.udid})…`);
    simctl('boot', device.udid);
  }
  simctl('bootstatus', device.udid, '-b');

  // Expo CLI otherwise opens the simulator window itself and can time out waiting for it on a
  // cold runner. Newer Xcode versions replace Simulator.app with DeviceHub.
  const wasOpened = ['com.apple.iphonesimulator', 'com.apple.dt.Devices'].some((bundleId) => {
    try {
      execFileSync('open', ['-g', '-b', bundleId, '--args', '-CurrentDeviceUDID', device.udid], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  });
  if (!wasOpened) log('Could not open Simulator.app or DeviceHub; Expo CLI will try again.');

  simctl('status_bar', device.udid, 'override', ...STATUS_BAR_OVERRIDE);
  log(`Using ${device.name} (${device.udid})`);
  return device.udid;
}

async function prepareEmulator(): Promise<string> {
  const adbPath = adbExecutable();
  const adb = (...a: string[]): string => execFileSync(adbPath, a, { encoding: 'utf8' }).trim();
  const serials = readyDevices(adb('devices'));
  const serial = wanted || serials[0];
  if (!serial || !serials.includes(serial)) {
    log(wanted ? `No running Android device "${wanted}". Running: ${serials.join(', ') || 'none'}` : 'No running Android emulator.');
    process.exit(1);
  }
  const shell = (cmd: string): string => adb('-s', serial, 'shell', cmd);

  for (let i = 0; shell('getprop sys.boot_completed') !== '1'; i++) {
    if (i > 300) throw new Error(`${serial} did not finish booting`);
    await sleep(1000);
  }
  shell('svc power stayon true');
  shell('input keyevent KEYCODE_WAKEUP');
  shell('wm dismiss-keyguard');
  for (const key of ANIMATION_SCALES) {
    shell(`settings put global ${key} 0`);
  }

  // No crash or "isn't responding" dialogs. On a slow CI emulator the launcher can stop
  // responding while Metro bundles, and its dialog then dims every later screenshot. With
  // dialogs hidden, Android kills the stuck app instead. A dialog that is already open closes
  // when its app is stopped.
  shell('settings put global hide_error_dialogs 1');
  const windows = shell('dumpsys window windows');
  for (const [, proc] of windows.matchAll(/Application (?:Not Responding|Error): ([\w.]+)/g)) {
    log(`Closing the error dialog of ${proc}`);
    shell(`am force-stop ${proc}`);
  }

  // System UI demo mode: fixed clock and icons, no notifications.
  shell('settings put global sysui_demo_allowed 1');
  const demo = (extras: string): string => shell(`am broadcast -a com.android.systemui.demo -e command ${extras}`);
  demo('enter');
  demo('clock -e hhmm 0941');
  demo('battery -e level 100 -e plugged false');
  demo('network -e wifi show -e level 4');
  demo('network -e mobile show -e datatype none -e level 4');
  demo('notifications -e visible false');

  await installExpoGo(serial, adb);
  log(`Using ${shell('getprop ro.product.model')} (Android ${shell('getprop ro.build.version.release')}, ${serial})`);
  return serial;
}

/** Install the Expo Go build Expo CLI would pick for this SDK, granting all runtime permissions (-g). */
async function installExpoGo(serial: string, adb: (...a: string[]) => string): Promise<void> {
  const expoVersion = JSON.parse(fs.readFileSync(path.resolve(appDir, 'node_modules/expo/package.json'), 'utf8')).version as string;
  const sdk = `${expoVersion.split('.')[0]}.0.0`;
  const res = await fetch('https://api.expo.dev/v2/versions/latest', { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Cannot read Expo versions: ${res.status}`);
  const { data } = (await res.json()) as {
    data: { sdkVersions: Record<string, { androidClientUrl?: string; androidClientVersion?: string }> };
  };
  const entry = data.sdkVersions[sdk];
  if (!entry?.androidClientUrl) throw new Error(`No Expo Go build for SDK ${sdk}`);

  const installed = adb('-s', serial, 'shell', 'dumpsys package host.exp.exponent').match(/versionName=(\S+)/)?.[1];
  if (installed && installed === entry.androidClientVersion) {
    log(`Expo Go ${installed} already installed`);
    return;
  }
  log(`Installing Expo Go ${entry.androidClientVersion ?? '(unknown version)'} for SDK ${sdk}…`);
  const apk = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'expo-go-')), 'expo-go.apk');
  // About 100 MB: a download that takes longer than 10 minutes is stuck.
  const download = await fetch(entry.androidClientUrl, { signal: AbortSignal.timeout(10 * 60_000) });
  if (!download.ok) throw new Error(`Cannot download Expo Go: ${download.status}`);
  fs.writeFileSync(apk, Buffer.from(await download.arrayBuffer()));
  // -d: the app's SDK can need an older Expo Go than the installed one.
  adb('-s', serial, 'install', '-r', '-d', '-g', apk);
}
