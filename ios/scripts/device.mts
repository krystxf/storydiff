// Pick and boot an iOS simulator for the capture, and print its UDID on stdout.
//
//   node device.mts [--device "iPhone 17"]
//
// --device is a simulator name (or UDID). Empty picks the first iPhone on the newest iOS runtime.
// Only runtimes the selected Xcode can build for are considered (version <= its iOS Simulator
// SDK), so DEVELOPER_DIR / xcode-select also decides the iOS version. Waits until the simulator
// has fully booted and pins its status bar (9:41, full battery and signal). Logs go to stderr.
import { execFileSync } from 'node:child_process';
import { parseArgs } from './lib.mts';

const args = parseArgs(process.argv.slice(2));
const wanted = typeof args.device === 'string' ? args.device.trim() : '';
const log = (msg: string): void => console.error(msg);

interface SimDevice { udid: string; name: string; state: string; isAvailable?: boolean }
interface Candidate extends SimDevice { runtime: string }

const xcrun = (...a: string[]): string => execFileSync('xcrun', a, { encoding: 'utf8' });
const simctl = (...a: string[]): string => xcrun('simctl', ...a);

/** "com.apple.CoreSimulator.SimRuntime.iOS-18-2" -> [18, 2]; "27.2" -> [27, 2]. */
const version = (s: string): number[] => (s.match(/(\d+(?:[-.]\d+)*)$/)?.[1] ?? '0').split(/[-.]/).map(Number);
const compare = (va: number[], vb: number[]): number => {
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const d = (va[i] ?? 0) - (vb[i] ?? 0);
    if (d) return d;
  }
  return 0;
};
const runtimeName = (runtime: string): string => runtime.split('.').pop()!.replace(/^iOS-(\d+)-/, 'iOS $1.');

const { devices } = JSON.parse(simctl('list', 'devices', 'available', '-j')) as {
  devices: Record<string, SimDevice[]>;
};
const all: Candidate[] = Object.keys(devices)
  .filter((runtime) => /SimRuntime\.iOS-/.test(runtime))
  .sort((a, b) => compare(version(b), version(a))) // newest runtime first
  .flatMap((runtime) => devices[runtime].map((d) => ({ ...d, runtime })))
  .filter((d) => d.isAvailable !== false);

// A runtime newer than the selected Xcode's SDK is listed, but xcodebuild can't test on it.
const sdk = xcrun('--sdk', 'iphonesimulator', '--show-sdk-version').trim();
const supported = all.filter((d) => compare(version(d.runtime), version(sdk)) <= 0);
const matches = (d: Candidate): boolean => d.name === wanted || d.udid === wanted;
const device = wanted ? supported.find(matches) : supported.find((d) => d.name.startsWith('iPhone'));

if (!device) {
  const unsupported = wanted ? all.find(matches) : undefined;
  const names = [...new Set(supported.map((d) => d.name))].join(', ') || 'none';
  if (unsupported) {
    log(`"${wanted}" is only available on runtimes newer than the selected Xcode's iOS ${sdk} SDK (e.g. ${runtimeName(unsupported.runtime)}). Select a newer Xcode (DEVELOPER_DIR) or another device. Available: ${names}`);
  } else {
    log(wanted
      ? `No available simulator named "${wanted}" for the iOS ${sdk} SDK. Available: ${names}`
      : `No available iPhone simulator for the iOS ${sdk} SDK. Install an iOS simulator runtime in Xcode.`);
  }
  process.exit(1);
}

log(`${device.state === 'Booted' ? 'Using booted' : 'Booting'} ${device.name} (${runtimeName(device.runtime)}, ${device.udid}), Xcode iOS SDK ${sdk}…`);
// -b boots the device if needed, then waits until it has finished booting.
simctl('bootstatus', device.udid, '-b');
simctl(
  'status_bar', device.udid, 'override',
  '--time', '9:41',
  '--dataNetwork', 'wifi', '--wifiMode', 'active', '--wifiBars', '3',
  '--cellularMode', 'active', '--cellularBars', '4',
  '--batteryState', 'charged', '--batteryLevel', '100',
);
log(`Using ${device.name} (${device.udid})`);
process.stdout.write(`${device.udid}\n`);
