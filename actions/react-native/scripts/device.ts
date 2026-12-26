// Prepare a device for stable screenshots and print its id (simulator UDID / adb serial) on stdout.
//
//   node device.ts --platform ios [--device "iPhone 16"]
//   node device.ts --platform android [--device emulator-5554] [--app-dir apps/native]
//
// iOS: boots the named simulator (default: a booted iPhone, else the first iPhone on the newest
//      runtime), opens Simulator.app so Expo CLI does not wait for it, and lets links open Expo Go
//      without asking.
// Android: uses the named (default: first) running emulator, waits for boot, keeps the screen on,
//      turns animations off and installs the SDK's Expo Go with every runtime permission granted,
//      so no permission dialog covers a story.
// Both pin the status bar (clock 9:41, full battery and signal). Logs go to stderr.

import * as Effect from 'effect/Effect';

import { adbExecutable, pinScreen, readyDevices, waitForBoot } from '../../../packages/native-core/scripts/android.ts';
import { isPlatform, parseJson, scriptArgs } from '../../../packages/native-core/scripts/lib.ts';
import { Failure, output, runMain } from '../../../packages/native-core/scripts/runtime.ts';
import { iosSimulators, simulatorListSchema, STATUS_BAR_OVERRIDE } from '../../../packages/native-core/scripts/simulators.ts';
import { installExpoGo } from './expo-go.ts';

const USAGE = 'Usage: device.ts --platform ios|android [--device <name|serial>] [--app-dir .]';
const log = (msg: string): void => console.error(msg);

const simctl = (...a: string[]) => output('xcrun', ['simctl', ...a], { stderr: 'inherit' });

const bootSimulator = Effect.fnUntraced(function* (wanted: string) {
  const list = yield* simctl('list', 'devices', 'available', '-j');
  const { devices } = yield* parseJson(simulatorListSchema, list, 'The list of simulators');

  // Newest runtime first. Unlike ios/, any runtime will do: Expo Go needs no build for the SDK.
  const candidates = iosSimulators(devices);
  const iphones = candidates.filter((d) => d.name.startsWith('iPhone'));
  const device = wanted ? candidates.find((d) => d.name === wanted) : (iphones.find((d) => d.state === 'Booted') ?? iphones[0]);

  if (!device) {
    const names = [...new Set(candidates.map((d) => d.name))].join(', ');
    return yield* new Failure({
      message: wanted ? `No available simulator named "${wanted}". Available: ${names}` : 'No available iPhone simulator.',
    });
  }
  if (device.state !== 'Booted') {
    log(`Booting ${device.name} (${device.runtime.split('.').pop()}, ${device.udid})…`);
    yield* simctl('boot', device.udid);
  }
  yield* simctl('bootstatus', device.udid, '-b');

  // Expo CLI otherwise opens the simulator window itself and can time out waiting for it on a
  // cold runner. Newer Xcode versions replace Simulator.app with DeviceHub.
  const open = (bundleId: string) => output('open', ['-g', '-b', bundleId, '--args', '-CurrentDeviceUDID', device.udid]);
  yield* open('com.apple.iphonesimulator').pipe(
    Effect.catch(() => open('com.apple.dt.Devices')),
    Effect.catch(() => Effect.sync(() => log('Could not open Simulator.app or DeviceHub; Expo CLI will try again.'))),
  );

  // Else "Open in Expo Go?" can wait for a tap for ever. Expo CLI writes the same into the file of these
  // defaults, which a simulator that has read the file before does not notice.
  const [approvals, caller] = ['com.apple.launchservices.schemeapproval', 'com.apple.CoreSimulator.CoreSimulatorBridge'];
  yield* simctl('spawn', device.udid, 'defaults', 'write', approvals, `${caller}-->exp`, '-string', 'host.exp.Exponent');

  yield* simctl('status_bar', device.udid, 'override', ...STATUS_BAR_OVERRIDE);
  log(`Using ${device.name} (${device.udid})`);
  return device.udid;
});

const prepareEmulator = Effect.fnUntraced(function* (wanted: string, appDir: string) {
  const adbPath = yield* adbExecutable();
  const adb = (...a: string[]) => Effect.map(output(adbPath, a, { stderr: 'inherit' }), (said) => said.trim());
  const serials = readyDevices(yield* adb('devices'));
  const serial = wanted || serials[0];
  if (!serial || !serials.includes(serial)) {
    return yield* new Failure({
      message: wanted ? `No running Android device "${wanted}". Running: ${serials.join(', ') || 'none'}` : 'No running Android emulator.',
    });
  }
  const onDevice = (...a: string[]) => adb('-s', serial, ...a);
  const shell = (command: string) => onDevice('shell', command);

  yield* waitForBoot(shell, serial, 300);
  yield* Effect.timeoutOrElse(pinScreen(shell, log), {
    duration: '5 minutes',
    orElse: () => new Failure({ message: `The status bar of ${serial} did not start within 5 minutes.` }),
  });

  yield* installExpoGo(onDevice, appDir, log);
  const model = yield* shell('getprop ro.product.model');
  log(`Using ${model} (Android ${yield* shell('getprop ro.build.version.release')}, ${serial})`);
  return serial;
});

const prepareDevice = Effect.gen(function* () {
  const args = yield* scriptArgs({ platform: { type: 'string' }, device: { type: 'string' }, 'app-dir': { type: 'string' } }, USAGE);
  if (!isPlatform(args.platform)) return yield* new Failure({ message: USAGE });
  const wanted = args.device?.trim() ?? '';
  // The Expo app's folder: its installed `expo` decides which Expo Go to install.
  const id = args.platform === 'ios' ? yield* bootSimulator(wanted) : yield* prepareEmulator(wanted, args['app-dir'] || '.');
  process.stdout.write(`${id}\n`);
});

runMain(prepareDevice);
