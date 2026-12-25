// Choosing and preparing the iPhone simulator that stories are captured on.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import * as Random from 'effect/Random';
import * as Schedule from 'effect/Schedule';
import * as Schema from 'effect/Schema';

import { decodeJson } from '../lib.ts';
import { takeLock } from '../lock.ts';
import { Failure, output } from '../runtime.ts';
import type { AppSettings } from './app.ts';
import { simctlDevicesSchema, type SimctlDevices, type Simulator, type SimulatorsModule } from './shared.ts';

export const DEFAULT_DEVICE = 'iPhone 18 Pro Max';
/** A cold boot takes up to about 10 minutes, on a slow Intel Mac: one that takes longer than this is stuck. */
const BOOT_MINUTES = 20;

export type Device = {
  name: string;
  udid: string;
  /** "iOS 26.5" */
  os: string;
  runtime: string;
  /** The model, e.g. com.apple.CoreSimulator.SimDeviceType.iPhone-17: a simulator can have any name. */
  deviceTypeIdentifier?: string;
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
 * With `sdk`, the iOS SDK that an app is built with, those on a newer runtime do not count: simctl lists
 * them, but xcodebuild cannot test on them.
 */
export function resolveDevice(list: SimctlDevices, sims: SimulatorsModule, wanted?: string, os?: string, sdk?: string): ResolvedDevice {
  const isTooNew = (d: Simulator): boolean => sdk !== undefined && sims.compareVersions(sims.version(d.runtime), sims.version(sdk)) > 0;
  const listed = sims.iosSimulators(list.devices); // newest runtime first
  const all = listed.filter((d) => !isTooNew(d));
  const iphones = all.filter(isIphone);
  const describe = (d: Simulator): Device => ({
    name: d.name,
    udid: d.udid,
    os: sims.runtimeName(d.runtime),
    runtime: d.runtime,
    deviceTypeIdentifier: d.deviceTypeIdentifier,
    booted: d.state === 'Booted',
  });
  const names = (ds: Simulator[]): string => [...new Set(ds.map((d) => `  ${d.name} (${sims.runtimeName(d.runtime)})`))].join('\n');
  const tooNew = names(listed.filter((d) => isIphone(d) && isTooNew(d)));
  const leftOut = tooNew && `\nThe selected Xcode builds for iOS ${sdk} at most, so it cannot use:\n${tooNew}`;
  const available = (): string => names(iphones) + leftOut;
  const isMissing = leftOut ? 'cannot be used' : 'is not installed';
  // simctl creates it on the newest runtime, which is one that Xcode cannot use when some are left out.
  const orCreate = (what: string, n: string): string => (leftOut ? '.' : `, or create ${what}: ${createCommand(n)}`);
  if (!iphones.length) {
    throw new Error(
      `No iPhone simulator ${leftOut ? 'can be used' : 'is installed'}. ${INSTALL}, or run: xcodebuild -downloadPlatform iOS${leftOut}`,
    );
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
    const [first] = found;
    return found.find((d) => d.runtime === first?.runtime && d.state === 'Booted') ?? first;
  };

  if (name) {
    const found = named(name);
    if (found) return { device: describe(found) };
    const elsewhere = iphones.filter((d) => d.name.toLowerCase() === name.toLowerCase());
    if (elsewhere.length) {
      throw new Error(
        `"${name}" ${isMissing} with iOS ${osVersion}; it has ${elsewhere.map((d) => sims.runtimeName(d.runtime)).join(', ')}. ` +
          `Change or drop --os.${leftOut}`,
      );
    }
    throw new Error(
      `No iPhone simulator ${leftOut ? 'that can be used ' : ''}is named "${name}"${osVersion ? ` on iOS ${osVersion}` : ''}. ` +
        `The iPhones here:\n${names(iphones)}\nPass one of them with --device${orCreate('it', name)}${leftOut}`,
    );
  }

  const preferred = named(DEFAULT_DEVICE);
  if (preferred) return { device: describe(preferred) };
  const candidates = iphones.filter(onOs);
  // The array is sorted by runtime already and the sort is stable: the newest model wins, then the newest runtime.
  const newest = (ds: Simulator[]): Simulator | undefined => [...ds].sort((a, b) => model(b) - model(a))[0];
  const picked = newest(candidates.filter(isProMax)) ?? newest(candidates);
  if (!picked) throw new Error(`No iPhone simulator runs iOS ${osVersion}. The iPhones here:\n${available()}`);
  const device = describe(picked);
  const defaultElsewhere = iphones.filter((d) => d.name === DEFAULT_DEVICE).map((d) => sims.runtimeName(d.runtime));
  return {
    device,
    warning: defaultElsewhere.length
      ? `${DEFAULT_DEVICE} is not installed with iOS ${osVersion} (it has ${defaultElsewhere.join(', ')}): using ${device.name} (${device.os}). ` +
        `Choose one with --device "<name>", or drop --os to use ${DEFAULT_DEVICE}.`
      : `${DEFAULT_DEVICE} ${isMissing}: using ${device.name} (${device.os}). ` +
        `Choose one with --device "<name>"${orCreate('the default', DEFAULT_DEVICE)}${leftOut}`,
  };
}

type ReactNativeSettings = {
  /** Accessibility checks on (a base captured with --no-a11y has no results to compare with). */
  a11y: boolean;
  configPath: string;
  startCommand: string;
  /** The screenshot mask (`simctl io screenshot --mask`). */
  mask: string;
  /** The Expo SDK in the app's node_modules: the base runs in its Expo Go, and with those node_modules without --base-install. */
  expoSdk: number;
};

/** The settings other than commit, themes and device that change what a capture of the base holds. */
export type CaptureSettings = (ReactNativeSettings | AppSettings) & {
  ignoreStoryNames: string;
  /** --base-install: the base ran with dependencies of its own. */
  baseInstall: string;
  /** The submodules that are empty in the working tree: they are for the base too. */
  emptySubmodules: string[];
  /** What else decides the pixels: of an iPhone its model, of an Android device see ReadyEmulator. */
  screen: string;
  /** What is installed in the working tree, without --base-install: worktrees can have other versions. */
  dependencies: string | null;
  /** NODE_ENV, the STORYBOOK_* variables and the .env files, as a hash. */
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
 * them: the settings, storydiff's version, and the whole name of the device, which the folder's name
 * has only the plain characters of.
 */
export function nativeCacheName(
  shortSha: string,
  themes: string,
  device: Pick<Device, 'name' | 'os'> & { platform: 'ios' | 'android'; settings: CaptureSettings },
): string {
  const slug = (s: string): string => s.replace(/[^a-zA-Z0-9._-]+/g, '-');
  const settings = Object.entries({ ...device.settings, device: device.name, storydiff: storydiffVersion() }).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const hash = createHash('sha256').update(JSON.stringify(settings)).digest('hex').slice(0, 8);
  return `${shortSha}-${slug(themes)}-${device.platform}-${slug(device.name)}-${slug(device.os)}-${hash}`;
}

// ---- the simulator itself (macOS only) ----

export const simctl = (...args: string[]) => output('xcrun', ['simctl', ...args]);
/** Put something back: also after a second Ctrl+C in a terminal, which goes to its whole process group, and not for ever. */
const putBack = (...args: string[]) => Effect.ignore(Effect.timeout(output('xcrun', ['simctl', ...args], { detached: true }), '1 minute'));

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
  return yield* decodeJson('xcrun simctl list devices', list, simctlDevicesSchema);
});

/** The newest iOS that the selected Xcode builds for, e.g. "26.5". */
export const simulatorSdk = Effect.map(output('xcrun', ['--sdk', 'iphonesimulator', '--show-sdk-version']), (version) => version.trim());

const deviceTypesSchema = Schema.Struct({
  devicetypes: Schema.Array(Schema.Struct({ identifier: Schema.String, bundlePath: Schema.String })),
});

/** Pixels per point of the device's screen (3 on current iPhones), from its device type. */
export const deviceScale = Effect.fnUntraced(
  function* (udid: string) {
    const list = yield* simctl('list', 'devices', '--json');
    const types = yield* simctl('list', 'devicetypes', '--json');
    const { devices } = yield* decodeJson('xcrun simctl list devices', list, simctlDevicesSchema);
    const { devicetypes } = yield* decodeJson('xcrun simctl list devicetypes', types, deviceTypesSchema);
    const type = Object.values(devices)
      .flat()
      .find((d) => d.udid === udid)?.deviceTypeIdentifier;
    const bundle = devicetypes.find((t) => t.identifier === type)?.bundlePath;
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

/**
 * One storydiff run per device, until the scope closes: two would fight (each relaunches Expo Go, and
 * the one that booted it shuts it down under the other).
 */
export const lockDevice = (key: string, label: string) =>
  takeLock(path.join(os.tmpdir(), `storydiff-${key}`)).pipe(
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
    yield* Effect.addFinalizer(() => (isTheirs ? Effect.void : putBack('shutdown', device.udid)));
    yield* Effect.catchIf(
      simctl('boot', device.udid),
      (e) => /current state: Booted/.test(e.stderr),
      () => Effect.sync(() => (isTheirs = true)),
    );
  }
  yield* Effect.timeoutOrElse(simctl('bootstatus', device.udid, '-b'), {
    duration: `${BOOT_MINUTES} minutes`,
    orElse: () => new Failure({ message: `The simulator ${device.name} (${device.os}) did not boot within ${BOOT_MINUTES} minutes.` }),
  });
  yield* Effect.addFinalizer(() => putBack('status_bar', device.udid, 'clear'));
  yield* simctl('status_bar', device.udid, 'override', ...sims.STATUS_BAR_OVERRIDE);
});
