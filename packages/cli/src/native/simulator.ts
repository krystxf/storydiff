// Choosing and preparing the iPhone simulator that React Native stories are captured on.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
 * The folder name of the cached base screenshots, `<sha>-<themes>-ios-<device>-<os>-<hash8>`: they
 * are only good for the same commit, themes, device and OS, and the hash covers what else changes
 * them: the settings and storydiff's version.
 */
export function nativeCacheName(
  shortSha: string,
  themes: string,
  device: Pick<Device, 'name' | 'os'> & { settings?: Partial<CaptureSettings> },
): string {
  const slug = (s: string): string => s.replace(/[^a-zA-Z0-9._-]+/g, '-');
  const settings = Object.entries({ ...device.settings, storydiff: storydiffVersion() }).sort(([a], [b]) => a.localeCompare(b));
  const hash = createHash('sha256').update(JSON.stringify(settings)).digest('hex').slice(0, 8);
  return `${shortSha}-${slug(themes)}-ios-${slug(device.name)}-${slug(device.os)}-${hash}`;
}

// ---- the simulator itself (macOS only) ----

const simctl = (...args: string[]): string =>
  execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** Why simulators cannot be used on this machine, with what to do about it; null when they can. */
export function simulatorProblem(platform: NodeJS.Platform = process.platform): string | null {
  if (platform !== 'darwin') {
    return 'React Native stories are captured on an iOS simulator, which needs macOS with Xcode. Run storydiff on a Mac, or use the React Native GitHub Action (krystxf/storydiff/react-native).';
  }
  try {
    simctl('help');
    return null;
  } catch {
    return 'Xcode is missing (xcrun simctl does not run). Install Xcode from the App Store, open it once, then run: sudo xcode-select -s /Applications/Xcode.app';
  }
}

export function listDevices(): SimctlDevices {
  return JSON.parse(simctl('list', 'devices', 'available', '--json')) as SimctlDevices;
}

/** Pixels per point of the device's screen (3 on current iPhones), from its device type. */
export function deviceScale(udid: string): number {
  try {
    const { devices } = JSON.parse(simctl('list', 'devices', '--json')) as SimctlDevices;
    const type = Object.values(devices)
      .flat()
      .find((d) => d.udid === udid)?.deviceTypeIdentifier;
    const { devicetypes } = JSON.parse(simctl('list', 'devicetypes', '--json')) as {
      devicetypes: { identifier: string; bundlePath: string }[];
    };
    const bundle = devicetypes.find((t) => t.identifier === type)?.bundlePath;
    const scale = Number(
      execFileSync(
        'plutil',
        ['-extract', 'capabilities.ScreenDimensionsCapability.main-screen-scale', 'raw', `${bundle}/Contents/Resources/capabilities.plist`],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      ).trim(),
    );
    return scale >= 1 && scale <= 4 ? scale : 3;
  } catch {
    return 3;
  }
}

export type Prepared = {
  /** Clear the status bar, shut the simulator down if this run booted it, and let other runs use it. */
  restore(): void;
};

/** Runs `xcrun simctl <args>`: its output, or it throws (the error's `stderr` says why). */
type Simctl = (...args: string[]) => string;

type DeviceDeps = {
  /** Default: the real `xcrun simctl`. */
  simctl?: Simctl;
  /** Where the lock files are. Default: the user's temporary folder. */
  lockDir?: string;
  /** This run's process id. */
  pid?: number;
  /** Whether a process is running. Default: `process.kill(pid, 0)`. */
  isRunning?: (pid: number) => boolean;
};

type Lock = { pid: number; started: string };

const errorCode = (e: unknown): unknown => (e instanceof Error && 'code' in e ? e.code : undefined);

function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return errorCode(e) === 'EPERM'; // it runs, as another user
  }
}

/** Create the lock file, with its content from the start (no run reads half of it); false when it exists. */
function createLock(file: string, lock: Lock): boolean {
  const own = `${file}.${lock.pid}`;
  fs.writeFileSync(own, JSON.stringify(lock));
  try {
    fs.linkSync(own, file);
    return true;
  } catch (e) {
    if (errorCode(e) === 'EEXIST') return false;
    throw e;
  } finally {
    fs.rmSync(own, { force: true });
  }
}

/** What a lock file says; nothing when it is unreadable or half written. */
function readLock(file: string): Partial<Lock> {
  try {
    const held: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof held !== 'object' || held === null) return {};
    return {
      pid: 'pid' in held && typeof held.pid === 'number' ? held.pid : undefined,
      started: 'started' in held && typeof held.started === 'string' ? held.started : undefined,
    };
  } catch {
    return {};
  }
}

/** How long removing a stale lock can take at most: a guard older than this was left by a killed run. */
const GUARD_MS = 5000;

/**
 * Remove a lock whose run is gone. Another run may find the same stale lock, remove it and take the
 * simulator between our reading and our removing: so one run at a time removes, and reads it again first.
 */
function removeStaleLock(file: string, isHeld: (lock: Partial<Lock>) => boolean, lock: Lock): void {
  const guard = `${file}.guard`;
  if (createLock(guard, lock)) {
    try {
      if (!isHeld(readLock(file))) fs.rmSync(file, { force: true });
    } finally {
      fs.rmSync(guard, { force: true });
    }
    return;
  }
  const since = fs.statSync(guard, { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
  if (Date.now() - since > GUARD_MS) fs.rmSync(guard, { force: true });
  else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
}

/**
 * One storydiff run per simulator: two would fight (each relaunches Expo Go, and the one that
 * booted it shuts it down under the other). The lock is a file per UDID with the holder's pid and
 * start time; a lock whose process is gone (killed, crashed) is stale and taken over. Returns what
 * releases it.
 */
function lockDevice(device: Device, { lockDir = os.tmpdir(), pid = process.pid, isRunning = processRuns }: DeviceDeps): () => void {
  const file = path.join(lockDir, `storydiff-simulator-${device.udid}.lock`);
  const isHeld = (lock: Partial<Lock>): boolean => lock.pid !== undefined && lock.pid !== pid && isRunning(lock.pid);
  for (let attempt = 0; attempt < 10; attempt++) {
    const lock = { pid, started: new Date().toISOString() };
    if (createLock(file, lock)) {
      const release = (): void => {
        process.removeListener('exit', release);
        if (readLock(file).pid === pid) fs.rmSync(file, { force: true });
      };
      process.on('exit', release); // a run that ends without restoring (a crash) still lets go
      return release;
    }
    const held = readLock(file);
    if (isHeld(held)) {
      const since = held.started ? `, since ${new Date(held.started).toLocaleTimeString()}` : '';
      throw new Error(
        `The simulator ${device.name} (${device.os}) is in use by another storydiff run (pid ${held.pid}${since}); pass --device to use another one.`,
      );
    }
    removeStaleLock(file, isHeld, lock);
  }
  throw new Error(`Could not lock the simulator ${device.name}: ${file} keeps coming back.`);
}

function shutDown(run: Simctl, udid: string): void {
  try {
    run('shutdown', udid);
  } catch {
    // shut down already, or never booted
  }
}

/** `prepareDevice` with what it runs passed in: tests give it a fake simctl. */
export function devicePreparer(deps: DeviceDeps = {}) {
  const run = deps.simctl ?? simctl;
  /** Lock the simulator, boot it if it is not running and pin its status bar (9:41, full battery and signal). */
  return function prepare(device: Device, sims: Pick<SimulatorsModule, 'STATUS_BAR_OVERRIDE'>, log: (message: string) => void): Prepared {
    const unlock = lockDevice(device, deps);
    /** This run booted it, so it shuts it down: never one that was running already. */
    let bootedHere = false;
    try {
      if (!device.booted) {
        log(`Booting ${device.name} (${device.os})`);
        try {
          run('boot', device.udid);
          bootedHere = true;
        } catch (e) {
          // Booted meanwhile by someone else: theirs. Any other failure (Ctrl+C among them) may have
          // left a boot under way, which is ours to stop.
          if (!/current state: Booted/.test(String((e as { stderr?: string }).stderr))) {
            bootedHere = true;
            throw e;
          }
        }
      }
      run('bootstatus', device.udid, '-b');
      run('status_bar', device.udid, 'override', ...sims.STATUS_BAR_OVERRIDE);
    } catch (e) {
      // Nothing is returned to restore: a simulator this run booted must not stay booted, headless.
      if (bootedHere) shutDown(run, device.udid);
      unlock();
      throw e;
    }
    let restored = false;
    return {
      restore() {
        if (restored) return;
        restored = true;
        try {
          run('status_bar', device.udid, 'clear');
        } catch {
          // the simulator is gone already
        }
        if (bootedHere) shutDown(run, device.udid);
        unlock();
      },
    };
  };
}

/**
 * Lock the simulator to this run (it throws when another storydiff run has it), boot it if it is
 * not running and pin its status bar (9:41, full battery and signal).
 */
export const prepareDevice = devicePreparer();
