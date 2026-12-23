// The device that React Native stories are captured on: an iPhone simulator or an Android emulator.
// Its name says which, so there is no option for it.

import { listEmulators, findSdk, prepareEmulator, type Emulators, type ReadyEmulator } from './emulator.ts';
import { ensureExpoGo, ensureExpoGoOnAndroid } from './expo-go.ts';
import { loadSimulators } from './shared.ts';
import { deviceScale, listDevices, prepareDevice as prepareSimulator, resolveDevice, simulatorProblem, type Device } from './simulator.ts';

export type ChosenDevice = ({ platform: 'ios' } & Device) | { platform: 'android'; name: string };

/** A device that is ready for the capture. */
export type ReadyDevice = {
  platform: 'ios' | 'android';
  name: string;
} & Omit<ReadyEmulator, 'pin' | 'isPinned'> &
  Partial<Pick<ReadyEmulator, 'pin' | 'isPinned'>>;

type Choice = {
  device: ChosenDevice;
  /** Set when the user should know which device was picked for them. */
  warning?: string;
};

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The device to capture on: the iPhone of that name or UDID (see resolveDevice), else the Android
 * virtual device of that name, or that runs with that adb serial. Without a name it is an iPhone on
 * macOS. Elsewhere it is an Android emulator: the one that runs, else the first one there is. The
 * error for a name that is not there lists both kinds.
 */
export async function chooseDevice(
  { device: wanted, os }: { device?: string; os?: string },
  platform: NodeJS.Platform = process.platform,
): Promise<Choice> {
  let noIphone = simulatorProblem(platform);
  if (!noIphone) {
    try {
      const { device, warning } = resolveDevice(listDevices(), await loadSimulators(), wanted, os);
      return { device: { platform: 'ios', ...device }, warning };
    } catch (e) {
      noIphone = messageOf(e);
    }
  }

  let emulators: Emulators = { names: [], running: new Map() };
  let noEmulator = "No Android virtual device exists. Create one in Android Studio's Device Manager.";
  try {
    emulators = await listEmulators(findSdk());
  } catch (e) {
    noEmulator = messageOf(e);
  }
  const { names, running } = emulators;
  const isDefault = wanted === undefined;
  const name = isDefault
    ? platform === 'darwin'
      ? undefined
      : ([...running.keys()][0] ?? names[0])
    : names.find((n) => n === wanted || running.get(n) === wanted);
  if (!name) {
    const list = names.length
      ? `The Android virtual devices here (also for --device):\n${names.map((n) => `  ${n}`).join('\n')}`
      : noEmulator;
    throw new Error(`${noIphone}\n${list}`);
  }
  if (os) throw new Error(`--os chooses an iOS version, and ${name} is an Android virtual device. Drop --os.`);
  return {
    device: { platform: 'android', name },
    warning: isDefault ? `Using the Android emulator ${name}. Choose one with --device "<name>".` : undefined,
  };
}

/**
 * Get the device ready: locked to this run, booted, and with the Expo Go that runs the app. An
 * iPhone's status bar is pinned too; an emulator's has to be before each capture (`pin`). `undo` gets what puts it back, as soon as there is something to put back.
 */
export async function prepareDevice(
  device: ChosenDevice,
  { appDir, log, undo }: { appDir: string; log: (message: string) => void; undo: (() => void)[] },
): Promise<ReadyDevice> {
  if (device.platform === 'android') {
    const ready = await prepareEmulator(device.name, { log, undo });
    await ensureExpoGoOnAndroid({ adb: findSdk().adb, serial: ready.udid, appDir, log });
    return { platform: 'android', name: device.name, ...ready };
  }
  const { name, udid, os } = device;
  const simulator = prepareSimulator(device, await loadSimulators(), log);
  undo.push(() => simulator.restore());
  await ensureExpoGo(udid, appDir, log);
  return { platform: 'ios', name, udid, os, scale: deviceScale(udid), screen: '' };
}
