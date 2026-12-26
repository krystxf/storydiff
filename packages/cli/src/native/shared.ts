// The files of this folder that the native flow finds by path: the capture scripts, and the helpers
// for simulators and emulators.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type { Scope } from 'effect/Scope';

import { messageOf } from '../errors.ts';
import { Failure } from '../runtime.ts';

const simDeviceSchema = Schema.Struct({
  udid: Schema.String,
  name: Schema.String,
  state: Schema.String,
  isAvailable: Schema.optionalKey(Schema.Boolean),
  deviceTypeIdentifier: Schema.optionalKey(Schema.String),
});
type SimDevice = typeof simDeviceSchema.Type;

/** `xcrun simctl list devices available --json`: the devices of each runtime. */
export const simctlDevicesSchema = Schema.Struct({ devices: Schema.Record(Schema.String, Schema.Array(simDeviceSchema)) });
export type SimctlDevices = typeof simctlDevicesSchema.Type;

export type Simulator = {
  /** e.g. com.apple.CoreSimulator.SimRuntime.iOS-18-2 */
  runtime: string;
} & SimDevice;

/** What simctl.ts exports. */
export type SimulatorsModule = {
  version: (s: string) => number[];
  compareVersions: (a: number[], b: number[]) => number;
  runtimeName: (runtime: string) => string;
  iosSimulators: (devices: SimctlDevices['devices']) => Simulator[];
  STATUS_BAR_OVERRIDE: readonly string[];
};

/** What android/device.ts exports for a device that has booted. */
export type AndroidModule = {
  readyDevices: (adbDevicesOutput: string) => string[];
  pinScreen: <E, R>(shell: (command: string) => Effect.Effect<string, E, R>, log: (message: string) => void) => Effect.Effect<void, E, R>;
  keepScreen: <E, R>(
    shell: (command: string) => Effect.Effect<string, E, R>,
    adb: string,
    serial: string,
  ) => Effect.Effect<string, E, R | Scope>;
  DEMO_MODE: string;
};

/** The file of a shared module, e.g. `react-native/capture`: TypeScript from a checkout, compiled in the npm package. */
export function sharedFile(module: string): string {
  const file = path.join(import.meta.dirname, module) + path.extname(import.meta.filename);
  if (!fs.existsSync(file)) throw new Error(`storydiff is incomplete: ${file} is missing. Reinstall storydiff-cli.`);
  return file;
}

const hasFunctions = (module: unknown, names: string[]): module is object =>
  typeof module === 'object' && module !== null && names.every((name) => typeof Reflect.get(module, name) === 'function');
const isSimulators = (module: unknown): module is SimulatorsModule =>
  hasFunctions(module, ['version', 'compareVersions', 'runtimeName', 'iosSimulators']) && 'STATUS_BAR_OVERRIDE' in module;
export const isAndroid = (module: unknown): module is AndroidModule =>
  hasFunctions(module, ['readyDevices', 'pinScreen', 'keepScreen']) && 'DEMO_MODE' in module;

export const load = <Module>(name: string, isModule: (module: unknown) => module is Module) =>
  Effect.tryPromise({
    try: async () => {
      const module: unknown = await import(pathToFileURL(sharedFile(name)).href);
      if (!isModule(module)) throw new Error(`storydiff is incomplete: ${name} is of another version. Reinstall storydiff-cli.`);
      return module;
    },
    catch: (cause) => new Failure({ message: messageOf(cause), cause }),
  });
export const loadSimulators = load('simctl', isSimulators);
export const loadAndroid = load('android/device', isAndroid);
