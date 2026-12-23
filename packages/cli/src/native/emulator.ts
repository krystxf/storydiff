/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-assignment */
// Finding and preparing the Android emulator that React Native stories are captured on. A device is
// named by its virtual device (AVD): the serial of an emulator changes from start to start.

import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Scope from 'effect/Scope';

import { messageOf } from '../errors.ts';
import { Failure } from '../runtime.ts';
import { loadAndroid } from './shared.ts';
import { lockDevice } from './simulator.ts';

const run = promisify(execFile);

/** A cold boot takes from 20 s to a few minutes on a busy machine: one that takes longer than this is stuck. */
const BOOT_TIMEOUT_MS = 10 * 60_000;
const STOP_TIMEOUT_MS = 30_000;
/** Runs on the device, so that nothing here has to ask again and again. */
const WAIT_FOR_BOOT = 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 0.5; done';

/** The folder where Android Studio puts the SDK. */
function defaultSdk(): string {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library/Android/sdk');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData/Local'), 'Android/Sdk');
  return path.join(os.homedir(), 'Android/Sdk');
}

const DEMO_MODE = 'dumpsys activity service com.android.systemui/.SystemUIService DemoModeController | grep isInDemoMode=true';
/**
 * Ask for demo mode until it is on. On a busy machine the status bar starts long after the boot, and
 * Android may restart it.
 */
const ENTER_DEMO_MODE = `settings put global sysui_demo_allowed 1; until ${DEMO_MODE}; do am broadcast -a com.android.systemui.demo -e command enter; sleep 1; done`;
const DEMO_MODE_TIMEOUT_MS = 5 * 60_000;
/** Android 12, the oldest whose status bar says whether it is in demo mode. */
const OLDEST_API = 31;

export type AndroidSdk = { home: string; adb: string; emulator: string };

/** The Android SDK of ANDROID_HOME or ANDROID_SDK_ROOT, else the one in the default folder. Throws when it cannot run an emulator. */
export function findSdk(): AndroidSdk {
  const home = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || defaultSdk();
  const exe = process.platform === 'win32' ? '.exe' : '';
  const sdk = { home, adb: path.join(home, 'platform-tools', `adb${exe}`), emulator: path.join(home, 'emulator', `emulator${exe}`) };
  if (!fs.existsSync(home))
    throw new Error(`There is no Android SDK in ${home}. Install Android Studio, or set ANDROID_HOME to the folder of the SDK.`);
  for (const [name, file] of [
    ['Platform-Tools', sdk.adb],
    ['Emulator', sdk.emulator],
  ]) {
    if (!fs.existsSync(file))
      throw new Error(
        `The Android SDK in ${home} has no ${path.basename(file)}. Install "Android ${name}" with Android Studio's SDK Manager.`,
      );
  }
  return sdk;
}

export type Emulators = {
  /** The names of all virtual devices. */
  names: string[];
  /** Name to adb serial, of those that run. */
  running: Map<string, string>;
};

/** The Android virtual devices of this machine. */
export async function listEmulators({ adb, emulator }: AndroidSdk): Promise<Emulators> {
  const { readyDevices } = await loadAndroid();
  const installed = (await run(emulator, ['-list-avds'])).stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[\w.-]+$/.test(line)); // it can print log lines too
  const running = new Map<string, string>();
  for (const serial of readyDevices((await run(adb, ['devices'])).stdout)) {
    if (!serial.startsWith('emulator-')) continue; // a phone: storydiff would change its settings
    const answer = await run(adb, ['-s', serial, 'emu', 'avd', 'name']).catch(() => null); // null: it stopped just now
    const name = answer?.stdout.split('\n')[0].trim();
    if (name) running.set(name, serial);
  }
  return { names: [...new Set([...installed, ...running.keys()])], running };
}

export type ReadyEmulator = {
  /** The adb serial, e.g. emulator-5554. */
  udid: string;
  /** "Android 16" */
  os: string;
  /** Screenshot pixels per dp. */
  scale: number;
  /** What else decides its pixels: the system image, the size and density of the screen, and what renders it. */
  screen: string;
  /** Pin the screen: before each capture, as Android may have restarted the status bar since. */
  pin: () => Promise<void>;
  /** Whether the status bar stayed pinned. */
  isPinned: () => boolean;
};

type EmulatorDeps = {
  log: (message: string) => void;
  /** What to undo when the run ends, newest last: added to as soon as there is something to undo. */
  undo: (() => void)[];
  /** Where the lock files are. Default: the user's temporary folder. */
  lockDir?: string;
};

/**
 * Lock the emulator to this run (it throws when another storydiff run has it), start it without a
 * window if it is not running, and wait until it has booted.
 */
export async function prepareEmulator(name: string, { log, undo, lockDir }: EmulatorDeps): Promise<ReadyEmulator> {
  const sdk = findSdk();
  const { pinScreen, keepScreen } = await loadAndroid();
  undo.push(lockDevice(`emulator-${name}`, `The emulator ${name}`, { lockDir }));
  // Once it is locked: another run may have been about to stop it.
  const running = (await listEmulators(sdk)).running.get(name);
  if (!running) log(`Booting ${name}`);
  const serial = running ?? (await boot(name, { sdk, undo }));
  if (running) await run(sdk.adb, ['-s', serial, 'shell', WAIT_FOR_BOOT], { timeout: BOOT_TIMEOUT_MS });

  const shell = (command: string): string =>
    execFileSync(sdk.adb, ['-s', serial, 'shell', command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const version = shell('getprop ro.build.version.release');
  if (Number(shell('getprop ro.build.version.sdk')) < OLDEST_API)
    throw new Error(`${name} has Android ${version}. storydiff needs a virtual device with Android 12 or newer.`);
  const runShell = (command: string) =>
    Effect.try({ try: () => shell(command), catch: (cause) => new Failure({ message: messageOf(cause), cause }) });
  const screen = Scope.makeUnsafe();
  Effect.runSync(Scope.provide(screen)(keepScreen(runShell)));
  undo.push(() => {
    Effect.runSync(Scope.close(screen, Exit.void));
    // Android writes its settings to disk a moment after they change: stopped before that, it would keep storydiff's.
    if (!running) shell('sleep 2');
  });
  const stopping = new AbortController();
  undo.push(() => stopping.abort()); // or adb goes on asking for demo mode, also after the screen was put back

  const density = shell('wm density');
  const renderer = /^GLES: .*$/m.exec(shell('dumpsys SurfaceFlinger'))?.[0] ?? '';
  return {
    udid: serial,
    os: `Android ${version}`,
    // "Physical density: 420", then "Override density: 320" when someone changed it.
    scale: Number(density.match(/\d+/g)?.at(-1) ?? 160) / 160,
    screen: [shell('getprop ro.build.fingerprint'), shell('wm size'), density, renderer].join('\n'),
    async pin() {
      await run(sdk.adb, ['-s', serial, 'shell', ENTER_DEMO_MODE], { timeout: DEMO_MODE_TIMEOUT_MS, signal: stopping.signal }).catch(
        (e: unknown) => {
          throw new Error(
            `The status bar of ${name} did not start within ${DEMO_MODE_TIMEOUT_MS / 60_000} minutes. Android stops it when the machine is too busy for the emulator: close other programs and run storydiff again.`,
            { cause: e },
          );
        },
      );
      Effect.runSync(pinScreen(runShell, log));
    },
    isPinned: () => shell(`${DEMO_MODE} || true`) !== '',
  };
}

/** Start a virtual device and wait until it has booted: its adb serial. What is left to undo stops it. */
async function boot(name: string, { sdk, undo }: { sdk: AndroidSdk; undo: (() => void)[] }): Promise<string> {
  // The emulator connects here to tell the port it took, which its serial is made of.
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  let serial = '';
  let said = '';
  const waiting = new AbortController();
  const child = spawn(
    sdk.emulator,
    // As in the action: no snapshot, so the boot is the same each time and the user's snapshot stays.
    `-no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader -report-console tcp:${port} -avd ${name}`.split(' '),
    { detached: true, stdio: ['ignore', 'pipe', 'pipe'] }, // the terminal's Ctrl+C must not reach it: it is stopped from here
  );
  undo.push(() => {
    waiting.abort();
    if (!serial) return void child.kill();
    execFileSync(sdk.adb, ['-s', serial, 'emu', 'kill'], { stdio: 'ignore' });
    execFileSync(sdk.adb, ['-s', serial, 'wait-for-disconnect'], { stdio: 'ignore', timeout: STOP_TIMEOUT_MS });
  });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data: Buffer) => (said = (said + String(data)).slice(-10_000)));

  const stopped = once(child, 'exit').then(() => {
    const lines = said.trim().split('\n');
    throw new Error(`The emulator ${name} did not start: ${lines.findLast((l) => /ERROR|FATAL|PANIC/.test(l)) ?? lines.at(-1)}`);
  });
  try {
    const [socket] = await Promise.race([once(server, 'connection'), stopped]);
    serial = `emulator-${String((await once(socket, 'data'))[0]).trim()}`;
    const signal = AbortSignal.any([waiting.signal, AbortSignal.timeout(BOOT_TIMEOUT_MS)]);
    await Promise.race([run(sdk.adb, ['-s', serial, 'wait-for-device', 'shell', WAIT_FOR_BOOT], { signal }), stopped]);
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError')
      throw new Error(`The emulator ${name} did not boot within ${BOOT_TIMEOUT_MS / 60_000} minutes.`, { cause: e });
    throw e;
  } finally {
    server.close();
  }
  return serial;
}
