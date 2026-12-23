/* oxlint-disable typescript/no-unsafe-type-assertion */
// Choosing and preparing the iPhone simulator that React Native stories are captured on.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Random from 'effect/Random';
import * as Schedule from 'effect/Schedule';

import { takeLock, type Holder } from '../lock.ts';
import { attempt, Failure, output } from '../runtime.ts';
import type { SimDevice, Simulator, SimulatorsModule } from './shared.ts';

export const DEFAULT_DEVICE = 'iPhone 18 Pro Max';

/** `xcrun simctl list devices available --json`. */
export type SimctlDevices = {
  devices: Record<string, SimDevice[]>;
};

export type Device = {
  name: string;
  udid: string;
  /** "iOS 26.5" */
  os: string;
  runtime: string;
  booted: boolean;
};

export type ResolvedDevice = {
  device: Device;
  /** Set when the default device is not installed and another one was picked. */
  warning?: string;
};

const UDID = /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i;
const INSTALL = 'Add one in Xcode (Settings > Components for an iOS runtime, Window > Devices and Simulators for a device)';
const createCommand = (name: string): string => `xcrun simctl create "${name}" "${name}"`;

const isIphone = (d: Simulator): boolean =>
  d.deviceTypeIdentifier ? /SimDeviceType\.iPhone/.test(d.deviceTypeIdentifier) : d.name.startsWith('iPhone');
const isProMax = (d: Simulator): boolean => /Pro[- ]Max/i.test(`${d.deviceTypeIdentifier ?? ''} ${d.name}`);
/** 17 for an iPhone 17 Pro Max; 0 for a model without a number (iPhone Air). */
const model = (d: Simulator): number => Number(/iPhone[- ](\d+)/.exec(`${d.deviceTypeIdentifier ?? ''} ${d.name}`)?.[1] ?? 0);

/**
 * The simulator to capture on.
 *
 * A device that was asked for (by name or UDID, with `os` to choose among runtimes) must exist: the
 * error lists the iPhones there are. Without one, it is the iPhone 18 Pro Max; when that is not
 * installed, the newest Pro Max, else the newest iPhone, with a warning that names it. Of several
 * simulators with the same name, the one on the newest runtime is used, and of two there the booted one.
 */
export function resolveDevice(list: SimctlDevices, sims: SimulatorsModule, wanted?: string, os?: string): ResolvedDevice {
  const all = sims.iosSimulators(list.devices); // newest runtime first
  const iphones = all.filter(isIphone);
  const describe = (d: Simulator): Device => ({
    name: d.name,
    udid: d.udid,
    os: sims.runtimeName(d.runtime),
    runtime: d.runtime,
    booted: d.state === 'Booted',
  });
  const available = (): string => [...new Set(iphones.map((d) => `  ${d.name} (${sims.runtimeName(d.runtime)})`))].join('\n');
  if (!iphones.length) {
    throw new Error(`No iPhone simulator is installed. ${INSTALL}, or run: xcodebuild -downloadPlatform iOS`);
  }

  const osVersion = os?.trim().replace(/^iOS\s*/i, '');
  const onOs = (d: Simulator): boolean => {
    if (!osVersion) return true;
    const have = sims.version(d.runtime);
    return osVersion
      .split('.')
      .map(Number)
      .every((n, i) => have[i] === n);
  };
  const name = wanted?.trim();

  if (name && UDID.test(name)) {
    const found = all.find((d) => d.udid.toLowerCase() === name.toLowerCase());
    if (!found) throw new Error(`No available iOS simulator has the UDID ${name}. The iPhones here:\n${available()}`);
    return { device: describe(found) };
  }

  /** The device of that name (exact, else ignoring case) on the newest runtime; of two there, the booted one. */
  const named = (n: string): Simulator | undefined => {
    const exact = iphones.filter((d) => d.name === n && onOs(d));
    const found = exact.length ? exact : iphones.filter((d) => d.name.toLowerCase() === n.toLowerCase() && onOs(d));
    return found.find((d) => d.runtime === found[0].runtime && d.state === 'Booted') ?? found[0];
  };

  if (name) {
    const found = named(name);
    if (found) return { device: describe(found) };
    const elsewhere = iphones.filter((d) => d.name.toLowerCase() === name.toLowerCase());
    if (elsewhere.length) {
      throw new Error(
        `"${name}" is not installed with iOS ${osVersion}; it has ${elsewhere.map((d) => sims.runtimeName(d.runtime)).join(', ')}. Change or drop --os.`,
      );
    }
    throw new Error(
      `No iPhone simulator is named "${name}"${osVersion ? ` on iOS ${osVersion}` : ''}. The iPhones here:\n${available()}\n` +
        `Pass one of them with --device, or create it: ${createCommand(name)}`,
    );
  }

  const preferred = named(DEFAULT_DEVICE);
  if (preferred) return { device: describe(preferred) };
  const candidates = iphones.filter(onOs);
  if (!candidates.length) throw new Error(`No iPhone simulator runs iOS ${osVersion}. The iPhones here:\n${available()}`);
  // The array is sorted by runtime already and the sort is stable: the newest model wins, then the newest runtime.
  const newest = (ds: Simulator[]): Simulator | undefined => [...ds].sort((a, b) => model(b) - model(a))[0];
  const picked = newest(candidates.filter(isProMax)) ?? newest(candidates)!;
  const device = describe(picked);
  const defaultElsewhere = iphones.filter((d) => d.name === DEFAULT_DEVICE).map((d) => sims.runtimeName(d.runtime));
  return {
    device,
    warning: defaultElsewhere.length
      ? `${DEFAULT_DEVICE} is not installed with iOS ${osVersion} (it has ${defaultElsewhere.join(', ')}): using ${device.name} (${device.os}). ` +
        `Choose one with --device "<name>", or drop --os to use ${DEFAULT_DEVICE}.`
      : `${DEFAULT_DEVICE} is not installed: using ${device.name} (${device.os}). ` +
        `Choose one with --device "<name>", or create the default: ${createCommand(DEFAULT_DEVICE)}`,
  };
}

/** The settings other than commit, themes and device that change what a capture of the base holds. */
export type CaptureSettings = {
  /** Accessibility checks on (a base captured with --no-a11y has no results to compare with). */
  a11y: boolean;
  configPath: string;
  startCommand: string;
  ignoreStoryNames: string;
  /** The screenshot mask (`simctl io screenshot --mask`). */
  mask: string;
  /** --base-install: the base ran with dependencies of its own. */
  baseInstall: string;
  /** The submodules that are empty in the working tree: they are for the base too. */
  emptySubmodules: string[];
  /** The Expo SDK in the app's node_modules: the base runs in its Expo Go, and with those node_modules without --base-install. */
  expoSdk: number;
  /** Android: what else decides the pixels (ReadyEmulator). An iPhone's name and iOS version say it all. */
  screen: string;
  /** What is installed in the working tree, without --base-install: worktrees can have other versions. */
  dependencies: string | null;
  /** NODE_ENV and the STORYBOOK_* variables, as a hash. */
  environment: string;
  /** The app's folder in the repository, whose apps share one cache. */
  folder: string;
};

/** storydiff's own version: a base captured by another one may hold other results. */
function storydiffVersion(): string {
  try {
    const pkg: unknown = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    return typeof pkg === 'object' && pkg !== null && 'version' in pkg && typeof pkg.version === 'string' ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * The folder name of the cached base screenshots, `<sha>-<themes>-<platform>-<device>-<os>-<hash8>`: they
 * are only good for the same commit, themes, device and OS, and the hash covers what else changes
 * them: the settings and storydiff's version.
 */
export function nativeCacheName(
  shortSha: string,
  themes: string,
  device: Pick<Device, 'name' | 'os'> & { platform: 'ios' | 'android'; settings: CaptureSettings },
): string {
  const slug = (s: string): string => s.replace(/[^a-zA-Z0-9._-]+/g, '-');
  const settings = Object.entries({ ...device.settings, storydiff: storydiffVersion() }).sort(([a], [b]) => a.localeCompare(b));
  const hash = createHash('sha256').update(JSON.stringify(settings)).digest('hex').slice(0, 8);
  return `${shortSha}-${slug(themes)}-${device.platform}-${slug(device.name)}-${slug(device.os)}-${hash}`;
}

// ---- the simulator itself (macOS only) ----

const simctl = (...args: string[]) => output('xcrun', ['simctl', ...args]);

/** Why simulators cannot be used on this machine, with what to do about it; null when they can. */
export const simulatorProblem = Effect.fnUntraced(function* (platform: NodeJS.Platform = process.platform) {
  if (platform !== 'darwin') return 'An iPhone simulator needs macOS with Xcode.';
  return yield* Effect.match(simctl('help'), {
    onSuccess: () => null,
    onFailure: () =>
      'Xcode is missing (xcrun simctl does not run). Install Xcode from the App Store, open it once, then run: sudo xcode-select -s /Applications/Xcode.app',
  });
});

export const listDevices = Effect.fnUntraced(function* () {
  const list = yield* simctl('list', 'devices', 'available', '--json');
  return yield* attempt(() => JSON.parse(list) as SimctlDevices);
});

/** Pixels per point of the device's screen (3 on current iPhones), from its device type. */
export const deviceScale = Effect.fnUntraced(
  function* (udid: string) {
    const list = yield* simctl('list', 'devices', '--json');
    const types = yield* simctl('list', 'devicetypes', '--json');
    const bundle = yield* attempt(() => {
      const type = Object.values((JSON.parse(list) as SimctlDevices).devices)
        .flat()
        .find((d) => d.udid === udid)?.deviceTypeIdentifier;
      const { devicetypes } = JSON.parse(types) as { devicetypes: { identifier: string; bundlePath: string }[] };
      return devicetypes.find((t) => t.identifier === type)?.bundlePath;
    });
    const scale = Number(
      yield* output('plutil', [
        '-extract',
        'capabilities.ScreenDimensionsCapability.main-screen-scale',
        'raw',
        `${bundle}/Contents/Resources/capabilities.plist`,
      ]),
    );
    return scale >= 1 && scale <= 4 ? scale : 3;
  },
  Effect.orElseSucceed(() => 3),
);

class LockHeld extends Data.TaggedError('LockHeld')<Holder> {}

/** takeLock() for as long as the scope is open. */
const holdLock = Effect.fnUntraced(function* (name: string) {
  const lock = yield* Effect.acquireRelease(
    attempt(() => takeLock(name)),
    (taken) => Effect.sync(() => typeof taken === 'function' && taken()),
  );
  if (typeof lock !== 'function') return yield* new LockHeld(lock);
});

/**
 * One storydiff run per device, until the scope closes: two would fight (each relaunches Expo Go, and
 * the one that booted it shuts it down under the other).
 */
export const lockDevice = (key: string, label: string) =>
  holdLock(path.join(os.tmpdir(), `storydiff-${key}`)).pipe(
    Effect.retry({
      while: (e) => e._tag === 'LockHeld',
      // Both may have stepped back: try again, not at the same moment.
      schedule: Schedule.recurs(2).pipe(Schedule.addDelay(() => Random.nextBetween(20, 100))),
    }),
    Effect.catchTag('LockHeld', ({ pid, started }) => {
      const since = new Date(started).toLocaleTimeString();
      return new Failure({
        message: `${label} is in use by another storydiff run (pid ${pid}, since ${since}); pass --device to use another one.`,
      });
    }),
  );

/**
 * Lock the simulator to this run (it fails when another storydiff run has it), boot it if it is not
 * running and pin its status bar (9:41, full battery and signal), until the scope closes.
 */
export const prepareDevice = Effect.fnUntraced(function* (
  device: Device,
  sims: Pick<SimulatorsModule, 'STATUS_BAR_OVERRIDE'>,
  log: (message: string) => void,
) {
  yield* lockDevice(`simulator-${device.udid}`, `The simulator ${device.name} (${device.os})`);
  if (!device.booted) {
    log(`Booting ${device.name} (${device.os})`);
    /** Booted meanwhile by someone else. A boot that fails otherwise, or is cut short, may still be under way: ours to stop. */
    let isTheirs = false;
    yield* Effect.addFinalizer(() => (isTheirs ? Effect.void : Effect.ignore(simctl('shutdown', device.udid))));
    yield* Effect.catchIf(
      simctl('boot', device.udid),
      (e) => /current state: Booted/.test(e.stderr),
      () => Effect.sync(() => (isTheirs = true)),
    );
  }
  yield* simctl('bootstatus', device.udid, '-b');
  yield* Effect.addFinalizer(() => Effect.ignore(simctl('status_bar', device.udid, 'clear')));
  yield* simctl('status_bar', device.udid, 'override', ...sims.STATUS_BAR_OVERRIDE);
});
