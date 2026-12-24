/* oxlint-disable typescript/no-unsafe-type-assertion */
// The code the native flow shares with the native GitHub Actions: their capture scripts
// (actions/*/scripts/capture) and the simulator helpers (packages/native-core/scripts/simulators).
// They are not copied here. From a checkout they are used where they are; the npm package's build
// compiles them into dist/native (tsconfig.native.json), laid out as in the repository.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import * as Effect from 'effect/Effect';
import type { Scope } from 'effect/Scope';

import { messageOf } from '../errors.ts';
import { Failure } from '../runtime.ts';

export type SimDevice = {
  udid: string;
  name: string;
  state: string;
  isAvailable?: boolean;
  deviceTypeIdentifier?: string;
};

export type Simulator = {
  /** e.g. com.apple.CoreSimulator.SimRuntime.iOS-18-2 */
  runtime: string;
} & SimDevice;

/** What packages/native-core/scripts/simulators exports (its types cannot be imported: it is outside this package). */
export type SimulatorsModule = {
  version(s: string): number[];
  compareVersions(a: number[], b: number[]): number;
  runtimeName(runtime: string): string;
  iosSimulators(devices: Record<string, SimDevice[]>): Simulator[];
  STATUS_BAR_OVERRIDE: readonly string[];
};

/** What packages/native-core/scripts/android exports for a device that has booted. */
type AndroidModule = {
  readyDevices: (adbDevicesOutput: string) => string[];
  pinScreen: <E, R>(shell: (command: string) => Effect.Effect<string, E, R>, log: (message: string) => void) => Effect.Effect<void, E, R>;
  keepScreen: <E, R>(
    shell: (command: string) => Effect.Effect<string, E, R>,
    adb: string,
    serial: string,
  ) => Effect.Effect<string, E, R | Scope>;
};

/** The repository root from a checkout (src/native), dist/native in the npm package. */
function sharedRoot(): string {
  const here = import.meta.dirname;
  return path.extname(import.meta.filename) === '.ts' ? path.resolve(here, '../../../..') : here;
}

/** The file of a shared module, e.g. `actions/react-native/scripts/capture`: TypeScript from a checkout, compiled in the npm package. */
export function sharedFile(module: string): string {
  const file = path.join(sharedRoot(), module) + path.extname(import.meta.filename);
  if (!fs.existsSync(file)) throw new Error(`storydiff is incomplete: ${file} is missing. Reinstall storydiff-cli.`);
  return file;
}

const load = <Module>(module: string) =>
  Effect.tryPromise({
    try: async () => (await import(pathToFileURL(sharedFile(module)).href)) as Module,
    catch: (cause) => new Failure({ message: messageOf(cause), cause }),
  });
export const loadSimulators = load<SimulatorsModule>('packages/native-core/scripts/simulators');
export const loadAndroid = load<AndroidModule>('packages/native-core/scripts/android');
