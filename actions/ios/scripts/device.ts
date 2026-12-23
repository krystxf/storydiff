// Pick and boot an iOS simulator for the capture, and print its UDID on stdout.
//
//   node device.ts [--device "iPhone 17"]
//
// --device is a simulator name (or UDID). Empty picks the first iPhone on the newest iOS runtime.
// Only runtimes the selected Xcode can build for are considered (version <= its iOS Simulator
// SDK), so DEVELOPER_DIR / xcode-select also decides the iOS version. Waits until the simulator
// has fully booted and pins its status bar (9:41, full battery and signal). Logs go to stderr.

import * as Effect from 'effect/Effect';

import { parseJson, scriptArgs } from '../../../packages/native-core/scripts/lib.ts';
import { Failure, output, runMain } from '../../../packages/native-core/scripts/runtime.ts';
import {
  compareVersions as compare,
  iosSimulators,
  runtimeName,
  version,
  STATUS_BAR_OVERRIDE,
  type Simulator as Candidate,
  type SimDevice,
} from '../../../packages/native-core/scripts/simulators.ts';

const log = (msg: string): void => console.error(msg);

const xcrun = (...a: string[]) => output('xcrun', a, { stderr: 'inherit' });
const simctl = (...a: string[]) => xcrun('simctl', ...a);

const prepareDevice = Effect.gen(function* () {
  const args = yield* scriptArgs({ device: { type: 'string' } }, 'Usage: device.ts [--device <name|udid>]');
  const wanted = args.device?.trim() ?? '';

  const list = yield* simctl('list', 'devices', 'available', '-j');
  const { devices } = yield* parseJson<{ devices: Record<string, SimDevice[]> }>(list, 'The list of simulators');
  const all: Candidate[] = iosSimulators(devices); // newest runtime first

  // A runtime newer than the selected Xcode's SDK is listed, but xcodebuild can't test on it.
  const sdk = (yield* xcrun('--sdk', 'iphonesimulator', '--show-sdk-version')).trim();
  const supported = all.filter((d) => compare(version(d.runtime), version(sdk)) <= 0);
  const matches = (d: Candidate): boolean => d.name === wanted || d.udid === wanted;
  const device = wanted ? supported.find(matches) : supported.find((d) => d.name.startsWith('iPhone'));

  if (!device) {
    const unsupported = wanted ? all.find(matches) : undefined;
    const names = [...new Set(supported.map((d) => d.name))].join(', ') || 'none';
    if (unsupported) {
      return yield* new Failure({
        message: `"${wanted}" is only available on runtimes newer than the selected Xcode's iOS ${sdk} SDK (e.g. ${runtimeName(unsupported.runtime)}). Select a newer Xcode (DEVELOPER_DIR) or another device. Available: ${names}`,
      });
    }
    return yield* new Failure({
      message: wanted
        ? `No available simulator named "${wanted}" for the iOS ${sdk} SDK. Available: ${names}`
        : `No available iPhone simulator for the iOS ${sdk} SDK. Install an iOS simulator runtime in Xcode.`,
    });
  }

  log(
    `${device.state === 'Booted' ? 'Using booted' : 'Booting'} ${device.name} (${runtimeName(device.runtime)}, ${device.udid}), Xcode iOS SDK ${sdk}…`,
  );
  // -b boots the device if needed, then waits until it has finished booting.
  yield* simctl('bootstatus', device.udid, '-b');
  yield* simctl('status_bar', device.udid, 'override', ...STATUS_BAR_OVERRIDE);
  log(`Using ${device.name} (${device.udid})`);
  process.stdout.write(`${device.udid}\n`);
});

runMain(Effect.mapError(prepareDevice, (cause) => new Failure({ message: cause.message, cause })));
