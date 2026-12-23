// The device that React Native stories are captured on: an iPhone simulator or an Android emulator.
// Its name says which, so there is no option for it.

import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { messageOf } from '../errors.ts';
import { attempt, Failure } from '../runtime.ts';
import { listEmulators, findSdk, prepareEmulator, type Emulators, type ReadyEmulator } from './emulator.ts';
import { ensureExpoGo, ensureExpoGoOnAndroid } from './expo-go.ts';
import { loadSimulators } from './shared.ts';
import { deviceScale, listDevices, prepareDevice as prepareSimulator, resolveDevice, simulatorProblem, type Device } from './simulator.ts';

export type ChosenDevice = ({ platform: 'ios' } & Device) | { platform: 'android'; name: string };

/** A device that is ready for the capture. */
export type ReadyDevice = { platform: 'ios' | 'android'; name: string } & ReadyEmulator;

type Choice = {
  device: ChosenDevice;
  /** Set when the user should know which device was picked for them. */
  warning?: string;
};

type Wanted = { device?: string; os?: string };

const chooseIphone = Effect.fnUntraced(function* (wanted: Wanted, platform: NodeJS.Platform) {
  const problem = yield* simulatorProblem(platform);
  if (problem) return yield* new Failure({ message: problem });
  const [devices, simulators] = [yield* listDevices(), yield* loadSimulators];
  return yield* attempt(() => resolveDevice(devices, simulators, wanted.device, wanted.os));
});

/**
 * The device to capture on: the iPhone of that name or UDID (see resolveDevice), else the Android
 * virtual device of that name, or that runs with that adb serial. Without a name it is an iPhone on
 * macOS. Elsewhere it is an Android emulator: the one that runs, else the first one there is. The
 * error for a name that is not there lists both kinds.
 */
export const chooseDevice = Effect.fnUntraced(function* (options: Wanted, platform: NodeJS.Platform = process.platform) {
  const { device: wanted, os } = options;
  const iphone = yield* Effect.result(chooseIphone(options, platform));
  if (Result.isSuccess(iphone)) {
    const { device, warning } = iphone.success;
    const choice: Choice = { device: { platform: 'ios', ...device }, warning };
    return choice;
  }

  const emulators = yield* Effect.result(Effect.flatMap(findSdk(), listEmulators));
  const { names, running }: Emulators = Result.isSuccess(emulators) ? emulators.success : { names: [], running: new Map() };
  const isDefault = wanted === undefined;
  const name = isDefault
    ? platform === 'darwin'
      ? undefined
      : ([...running.keys()][0] ?? names[0])
    : names.find((n) => n === wanted || running.get(n) === wanted);
  if (!name) {
    const noEmulator = Result.isSuccess(emulators)
      ? "No Android virtual device exists. Create one in Android Studio's Device Manager."
      : emulators.failure.message;
    const list = names.length
      ? `The Android virtual devices here (also for --device):\n${names.map((n) => `  ${n}`).join('\n')}`
      : noEmulator;
    return yield* new Failure({ message: `${iphone.failure.message}\n${list}` });
  }
  if (os) return yield* new Failure({ message: `--os chooses an iOS version, and ${name} is an Android virtual device. Drop --os.` });
  const choice: Choice = {
    device: { platform: 'android', name },
    warning: isDefault ? `Using the Android emulator ${name}. Choose one with --device "<name>".` : undefined,
  };
  return choice;
});

/** Until Expo Go is an effect too. */
const attemptPromise = (use: () => Promise<void>) =>
  Effect.tryPromise({ try: use, catch: (cause) => new Failure({ message: messageOf(cause), cause }) });

/**
 * Get the device ready: locked to this run, booted, and with the Expo Go that runs the app. An
 * iPhone's status bar is pinned too; an emulator's has to be before each capture (`pin`). All of it
 * is put back when the scope closes.
 */
export const prepareDevice = Effect.fnUntraced(function* (device: ChosenDevice, appDir: string, log: (message: string) => void) {
  if (device.platform === 'android') {
    const emulator = yield* prepareEmulator(device.name, log);
    const { adb } = yield* findSdk();
    yield* attemptPromise(() => ensureExpoGoOnAndroid({ adb, serial: emulator.udid, appDir, log }));
    const ready: ReadyDevice = { platform: 'android', name: device.name, ...emulator };
    return ready;
  }
  const { name, udid, os } = device;
  yield* prepareSimulator(device, yield* loadSimulators, log);
  yield* attemptPromise(() => ensureExpoGo(udid, appDir, log));
  const ready: ReadyDevice = {
    platform: 'ios',
    name,
    udid,
    os,
    scale: yield* deviceScale(udid),
    screen: '',
    pin: Effect.void,
    isPinned: Effect.succeed(true),
  };
  return ready;
});
