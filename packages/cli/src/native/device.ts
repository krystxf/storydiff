// The device that stories are captured on: an iPhone simulator, an Android emulator or an Android
// phone. For React Native its name says which, so there is no option for it.

import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { safe } from '../lib.ts';
import type { Platform } from '../report.ts';
import { attempt, Failure } from '../runtime.ts';
import { listEmulators, findSdk, prepareEmulator, type Emulators, type ReadyEmulator } from './emulator.ts';
import { ensureExpoGo, ensureExpoGoOnAndroid, installedVersion } from './expo-go.ts';
import { loadSimulators } from './shared.ts';
import {
  deviceScale,
  listDevices,
  prepareDevice as prepareSimulator,
  resolveDevice,
  simulatorProblem,
  simulatorSdk,
  type Device,
} from './simulator.ts';

export type ChosenDevice = ({ platform: 'ios' } & Device) | { platform: 'android'; name: string; /** Its adb serial. */ phone?: string };

const idOf = (device: ChosenDevice): string => (device.platform === 'ios' ? device.udid : (device.phone ?? device.name));

/** A device that is ready for the capture. */
export type ReadyDevice = { platform: 'ios' | 'android'; name: string; isPhone: boolean } & ReadyEmulator;

type Choice = {
  device: ChosenDevice;
  /** Set when the user should know which device was picked for them. */
  warning?: string;
};

type Wanted = {
  device?: string;
  os?: string;
  /** What is captured: an app runs on one kind of device. React Native stories, the default, run on both. */
  platform?: Platform;
};

const chooseIphone = Effect.fnUntraced(function* (wanted: Wanted, platform: NodeJS.Platform) {
  const problem = yield* simulatorProblem(platform);
  if (problem) return yield* new Failure({ message: problem });
  const [devices, simulators] = [yield* listDevices(), yield* loadSimulators];
  const sdk = wanted.platform === 'ios' ? yield* simulatorSdk : undefined; // Expo Go is not built here
  return yield* attempt(() => resolveDevice(devices, simulators, wanted.device, wanted.os, sdk));
});

/**
 * The device to capture on: the iPhone of that name or UDID (see resolveDevice), else the Android
 * virtual device of that name, or that runs with that adb serial. Without a name it is an iPhone on
 * macOS. Elsewhere, and for an Android app, it is an Android emulator: the one that runs, else the
 * first one there is. A phone is the user's own, and is only used when they name it, by its adb
 * serial. The error for a name that is not there lists what there is.
 */
export const chooseDevice = Effect.fnUntraced(function* (options: Wanted, platform: NodeJS.Platform = process.platform) {
  const { device: wanted, os } = options;
  const isAndroidApp = options.platform === 'android';
  const noIphone = wanted === undefined ? 'An Android app needs an Android emulator.' : `No Android virtual device is named "${wanted}".`;
  const iphone = yield* Effect.result(isAndroidApp ? new Failure({ message: noIphone }) : chooseIphone(options, platform));
  if (Result.isSuccess(iphone)) {
    const { device, warning } = iphone.success;
    const choice: Choice = { device: { platform: 'ios', ...device }, warning };
    return choice;
  }
  if (options.platform === 'ios') return yield* iphone.failure;

  const emulators = yield* Effect.result(Effect.flatMap(findSdk(), listEmulators));
  const { names, running, phones, unusable }: Emulators = Result.isSuccess(emulators)
    ? emulators.success
    : { names: [], running: new Map(), phones: new Map(), unusable: new Map() };
  const isDefault = wanted === undefined;
  const state = unusable.get(wanted ?? '');
  if (state)
    return yield* new Failure({
      message: `${wanted} is connected, but adb cannot use it (${state}). Unlock it, allow USB debugging on it, and run storydiff again.`,
    });
  const phone = isDefault || !phones.has(wanted) ? undefined : wanted;
  const name = isDefault
    ? platform === 'darwin' && !isAndroidApp
      ? undefined
      : ([...running.keys()][0] ?? names[0])
    : (phones.get(wanted) ?? names.find((n) => n === wanted || running.get(n) === wanted));
  if (!name) {
    const noEmulator = Result.isSuccess(emulators)
      ? "No Android virtual device exists. Create one in Android Studio's Device Manager."
      : emulators.failure.message;
    const list = names.length
      ? `The Android virtual devices here (also for --device):\n${names.map((n) => `  ${n}`).join('\n')}`
      : noEmulator;
    const connected = [...phones].map(([serial, model]) => `\n  ${serial} (${model})`).join('');
    return yield* new Failure({
      message: `${iphone.failure.message}\n${list}${connected && `\nThe Android phones here (--device takes the serial):${connected}`}`,
    });
  }
  if (os) return yield* new Failure({ message: `--os chooses an iOS version, and ${name} is an Android device. Drop --os.` });
  const choice: Choice = {
    device: { platform: 'android', name, phone },
    warning: isDefault ? `Using the Android emulator ${name}. Choose one with --device "<name>".` : undefined,
  };
  return choice;
});

/** The devices of these names, each once, or the default one. All are chosen before the first of them boots. */
export const chooseDevices = Effect.fnUntraced(function* (names: readonly string[], options: Pick<Wanted, 'os' | 'platform'>) {
  const byName = new Map<string, ChosenDevice>();
  for (const wanted of names.length ? names : [undefined]) {
    const { device, warning } = yield* chooseDevice({ ...options, device: wanted });
    if (warning) console.warn(`\n! ${warning}`);
    // A folder of each name holds the screenshots, and most disks of a Mac take "A" and "a" for one folder.
    const key = safe(device.name).toLowerCase();
    const same = byName.get(key);
    if (same && idOf(same) !== idOf(device))
      return yield* new Failure({
        message: `"${same.name}" (${idOf(same)}) and "${device.name}" (${idOf(device)}) are too alike: the report tells devices apart by name. Rename one, or use one of them.`,
      });
    byName.set(key, device);
  }
  return [...byName.values()];
});

/**
 * Get the device ready: locked to this run, booted, and with the Expo Go that runs the app in `expoDir`. An
 * iPhone's status bar is pinned too; an emulator's has to be before each capture (`pin`). All of it
 * is put back when the scope closes.
 */
export const prepareDevice = Effect.fnUntraced(function* (device: ChosenDevice, expoDir: string | null, log: (message: string) => void) {
  if (device.platform === 'android') {
    const isPhone = device.phone !== undefined;
    const emulator = yield* prepareEmulator(device.name, device.phone, log);
    const { adb } = yield* findSdk();
    const expoGo = expoDir === null ? '' : yield* ensureExpoGoOnAndroid({ adb, serial: emulator.udid, isPhone, appDir: expoDir, log });
    const ready: ReadyDevice = { platform: 'android', name: device.name, isPhone, ...emulator, screen: `${emulator.screen}\n${expoGo}` };
    return ready;
  }
  const { name, udid, os, deviceTypeIdentifier = '' } = device;
  yield* prepareSimulator(device, yield* loadSimulators, log);
  if (expoDir !== null) yield* ensureExpoGo(udid, expoDir, log);
  const ready: ReadyDevice = {
    platform: 'ios',
    name,
    isPhone: false,
    udid,
    os,
    scale: yield* deviceScale(deviceTypeIdentifier),
    screen: expoDir === null ? deviceTypeIdentifier : `${deviceTypeIdentifier}\n${yield* installedVersion(udid)}`,
    pin: Effect.void,
    isPinned: Effect.succeed(true),
  };
  return ready;
});
