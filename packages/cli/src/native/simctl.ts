// iOS simulator helpers, which the CLI uses to choose and prepare a simulator.

import * as Schema from 'effect/Schema';

import { output } from '../runtime.ts';

export const simctl = (...args: string[]) => output('xcrun', ['simctl', ...args]);

const simDeviceSchema = Schema.Struct({
  udid: Schema.String,
  name: Schema.String,
  state: Schema.String,
  isAvailable: Schema.optionalKey(Schema.Boolean),
  deviceTypeIdentifier: Schema.optionalKey(Schema.String),
});

/** `xcrun simctl list devices available --json`: the devices of each runtime. */
export const simctlDevicesSchema = Schema.Struct({ devices: Schema.Record(Schema.String, Schema.Array(simDeviceSchema)) });
export type SimctlDevices = typeof simctlDevicesSchema.Type;

export type Simulator = {
  /** e.g. com.apple.CoreSimulator.SimRuntime.iOS-18-2 */
  runtime: string;
} & typeof simDeviceSchema.Type;

/** "com.apple.CoreSimulator.SimRuntime.iOS-18-2" -> [18, 2]; "27.2" -> [27, 2]. */
export const version = (s: string): number[] => (s.match(/(\d+(?:[-.]\d+)*)$/)?.[1] ?? '0').split(/[-.]/).map(Number);

export const compareVersions = (va: number[], vb: number[]): number => {
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const d = (va[i] ?? 0) - (vb[i] ?? 0);
    if (d) return d;
  }
  return 0;
};

/** "com.apple.CoreSimulator.SimRuntime.iOS-18-2" -> "iOS 18.2". */
export const runtimeName = (runtime: string): string => runtime.slice(runtime.lastIndexOf('.') + 1).replace(/^iOS-(\d+)-/, 'iOS $1.');

/**
 * The available iOS simulators from `xcrun simctl list devices available -j`'s `devices`,
 * newest runtime first (in simctl's order within a runtime).
 */
export function iosSimulators(devices: SimctlDevices['devices']): Simulator[] {
  return Object.entries(devices)
    .filter(([runtime]) => /SimRuntime\.iOS-/.test(runtime))
    .sort(([a], [b]) => compareVersions(version(b), version(a)))
    .flatMap(([runtime, found]) => found.map((d) => ({ ...d, runtime })))
    .filter((d) => d.isAvailable !== false);
}

/** `xcrun simctl status_bar <udid> override …` arguments: 9:41, full battery and signal. */
export const STATUS_BAR_OVERRIDE = [
  '--time',
  '9:41',
  '--dataNetwork',
  'wifi',
  '--wifiMode',
  'active',
  '--wifiBars',
  '3',
  '--cellularMode',
  'active',
  '--cellularBars',
  '4',
  '--batteryState',
  'charged',
  '--batteryLevel',
  '100',
] as const;
