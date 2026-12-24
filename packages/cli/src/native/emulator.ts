// Finding and preparing the Android emulator or phone that stories are captured on. An emulator is
// named by its virtual device (AVD), as its serial changes from start to start.

import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as ChildProcess from 'effect/process/ChildProcess';

import { outputFile } from '../processes.ts';
import { type CommandFailed, Failure, type NodeServices, output, STOP_TIMEOUT } from '../runtime.ts';
import { loadAndroid } from './shared.ts';
import { lockDevice } from './simulator.ts';

/** A cold boot takes from 20 s to a few minutes on a busy machine: one that takes longer than this is stuck. */
const BOOT_MINUTES = 10;
const DISCONNECT_TIMEOUT = '30 seconds';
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
const DEMO_MODE_MINUTES = 5;
/** Android 12, the oldest whose status bar says whether it is in demo mode. */
const OLDEST_API = 31;

export type AndroidSdk = { home: string; adb: string; emulator: string };

const isThere = (file: string) => Effect.flatMap(FileSystem, (fs) => Effect.orElseSucceed(fs.exists(file), () => false));
const missing = (home: string, name: string, file: string) =>
  new Failure({
    message: `The Android SDK in ${home} has no ${path.basename(file)}. Install "Android ${name}" with Android Studio's SDK Manager.`,
  });

/** The Android SDK of ANDROID_HOME or ANDROID_SDK_ROOT, else the one in the default folder. Fails when it has no adb. */
export const findSdk = Effect.fnUntraced(function* () {
  const home = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || defaultSdk();
  const exe = process.platform === 'win32' ? '.exe' : '';
  const sdk: AndroidSdk = {
    home,
    adb: path.join(home, 'platform-tools', `adb${exe}`),
    emulator: path.join(home, 'emulator', `emulator${exe}`),
  };
  if (!(yield* isThere(home)))
    return yield* new Failure({
      message: `There is no Android SDK in ${home}. Install Android Studio, or set ANDROID_HOME to the folder of the SDK.`,
    });
  if (!(yield* isThere(sdk.adb))) return yield* missing(home, 'Platform-Tools', sdk.adb);
  return sdk;
});

export type Emulators = {
  /** The names of all virtual devices. */
  names: string[];
  /** Name to adb serial, of those that run. */
  running: Map<string, string>;
  /** The adb serials and models of the phones that are connected. */
  phones: Map<string, string>;
  /** What adb says of the devices it cannot use, by serial: "unauthorized", "offline". */
  unusable: Map<string, string>;
};

/** The Android virtual devices of this machine, and the phones connected to it. */
export const listEmulators = Effect.fnUntraced(function* ({ home, adb, emulator }: AndroidSdk) {
  const { readyDevices } = yield* loadAndroid;
  const running = new Map<string, string>();
  const phones = new Map<string, string>();
  const connected = yield* output(adb, ['devices']);
  const unusable = new Map([...connected.matchAll(/^(\S+)\t(?!device$)(.+)$/gm)].map(([, serial = '', state = '']) => [serial, state]));
  for (const serial of readyDevices(connected)) {
    if (!serial.startsWith('emulator-')) {
      const model = yield* Effect.orElseSucceed(output(adb, ['-s', serial, 'shell', 'getprop ro.product.model']), () => '');
      phones.set(serial, model.trim() || serial);
      continue;
    }
    const answer = yield* Effect.orElseSucceed(output(adb, ['-s', serial, 'emu', 'avd', 'name']), () => ''); // it stopped just now
    const name = answer.split('\n')[0]?.trim();
    if (name) running.set(name, serial);
  }
  const hasEmulator = yield* isThere(emulator);
  if (!hasEmulator && !phones.size && !unusable.size) return yield* missing(home, 'Emulator', emulator);
  const installed = (hasEmulator ? yield* output(emulator, ['-list-avds']) : '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[\w.-]+$/.test(line)); // it can print log lines too
  const emulators: Emulators = { names: [...new Set([...installed, ...running.keys()])], running, phones, unusable };
  return emulators;
});

export type ReadyEmulator = {
  /** The adb serial, e.g. emulator-5554. */
  udid: string;
  /** "Android 16" */
  os: string;
  /** Screenshot pixels per dp. */
  scale: number;
  /** What else decides its pixels: the system image, the size and density of the screen, what renders it, and what the user chose: the wallpaper's color, text, language, clock, navigation bar. */
  screen: string;
  /** Pin the screen: before each capture, as Android may have restarted the status bar since. */
  pin: Effect.Effect<void, Failure | CommandFailed, NodeServices>;
  /** Whether the status bar stayed pinned. */
  isPinned: Effect.Effect<boolean, CommandFailed, NodeServices>;
};

/**
 * Lock the emulator, or the phone with that adb serial, to this run (it fails when another storydiff
 * run has it), start an emulator without a window if it is not running, and wait until it has booted.
 * All of it is undone when the scope closes.
 */
export const prepareEmulator = Effect.fnUntraced(function* (name: string, phone: string | undefined, log: (message: string) => void) {
  const sdk = yield* findSdk();
  const { pinScreen, keepScreen } = yield* loadAndroid;
  if (phone) yield* lockDevice(`phone-${phone.replace(/[^\w.-]/g, '-')}`, `The phone ${name}`);
  else yield* lockDevice(`emulator-${name}`, `The emulator ${name}`);
  // Once it is locked: another run may have been about to stop it.
  const running = phone ?? (yield* listEmulators(sdk)).running.get(name);
  if (!running) log(`Booting ${name}`);
  const boot = running ? Effect.as(output(sdk.adb, ['-s', running, 'shell', WAIT_FOR_BOOT]), running) : start(name, sdk);
  const serial = yield* Effect.timeoutOrElse(boot, {
    duration: `${BOOT_MINUTES} minutes`,
    orElse: () => new Failure({ message: `The emulator ${name} did not boot within ${BOOT_MINUTES} minutes.` }),
  });

  // In a process group of its own: a second Ctrl+C in a terminal must not stop what puts the device back.
  const shell = (command: string) =>
    Effect.map(output(sdk.adb, ['-s', serial, 'shell', command], { detached: true }), (said) => said.trim());
  const version = yield* shell('getprop ro.build.version.release');
  if (Number(yield* shell('getprop ro.build.version.sdk')) < OLDEST_API)
    return yield* new Failure({ message: `${name} has Android ${version}. storydiff needs Android 12 or newer.` });
  // Android writes its settings to disk a moment after they change: stopped before that, it would keep storydiff's.
  if (!running) yield* Effect.addFinalizer(() => Effect.ignore(Effect.timeout(shell('sleep 2'), '10 seconds')));
  if (phone && !/powered: true/.test(yield* shell('dumpsys battery')))
    return yield* new Failure({
      message: `${name} has no power, so its screen would turn off during the run. Connect it to a charger and run storydiff again.`,
    });
  const putBack = yield* keepScreen(shell, sdk.adb, serial);
  if (phone)
    log(
      `Changing the screen settings of ${name} until the end of the run. Keep it connected, and do not use it.\nIf storydiff is killed before it puts them back, wait a few seconds and run:\n  ${putBack}`,
    );

  const isUnlocked = Effect.flatMap(shell('dumpsys trust'), (said) =>
    /\(current\).*deviceLocked=1/.test(said)
      ? new Failure({ message: `${name} is locked, and its lock screen covers the stories. Unlock it and run storydiff again.` })
      : Effect.void,
  );
  const density = yield* shell('wm density');
  const renderer = /^GLES: .*$/m.exec(yield* shell('dumpsys SurfaceFlinger'))?.[0] ?? '';
  const chosen = yield* shell(
    'cmd overlay lookup android android:color/system_accent1_500; for key in font_scale system_locales time_12_24; do settings get system $key; done; for key in navigation_mode font_weight_adjustment; do settings get secure $key; done',
  );
  const ready: ReadyEmulator = {
    udid: serial,
    os: `Android ${version}`,
    // "Physical density: 420", then "Override density: 320" when someone changed it.
    scale: Number(density.match(/\d+/g)?.at(-1) ?? 160) / 160,
    screen: [yield* shell('getprop ro.build.fingerprint'), yield* shell('wm size'), density, renderer, chosen].join('\n'),
    pin: shell(ENTER_DEMO_MODE).pipe(
      Effect.timeout(phone ? '30 seconds' : `${DEMO_MODE_MINUTES} minutes`),
      Effect.mapError(
        (cause) =>
          new Failure({
            message: phone
              ? `The status bar of ${name} has no demo mode, so its clock would be in the screenshots. Use an emulator, or a phone with an Android closer to Google's.`
              : `The status bar of ${name} did not start within ${DEMO_MODE_MINUTES} minutes. Android stops it when the machine is too busy for the emulator: close other programs and run storydiff again.`,
            cause,
          }),
      ),
      Effect.andThen(pinScreen(shell, log)),
      Effect.andThen(isUnlocked),
    ),
    isPinned: Effect.map(shell(`${DEMO_MODE} || true`), (said) => said !== ''),
  };
  return ready;
});

/** Start a virtual device and wait until it has booted: its adb serial. It is stopped when the scope closes. */
const start = Effect.fnUntraced(function* (name: string, sdk: AndroidSdk) {
  // The emulator connects here to tell the port it took, which its serial is made of.
  const told = yield* Deferred.make<string>();
  const server = net.createServer((socket) => {
    socket.once('data', (port) => Deferred.doneUnsafe(told, Effect.succeed(`emulator-${String(port).trim()}`)));
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));
  const port = yield* Effect.callback<number>((resume) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resume(Effect.succeed(typeof address === 'object' && address ? address.port : 0));
    });
  });

  const said = yield* outputFile;
  // In a process group of its own: the terminal's Ctrl+C must not reach it, it is stopped from here.
  const child = yield* ChildProcess.make(
    sdk.emulator,
    // As in the action: no snapshot, so the boot is the same each time and the user's snapshot stays.
    `-no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader -report-console tcp:${port} -avd ${name}`.split(' '),
    { stdin: 'ignore', stdout: said.fd, stderr: said.fd, detached: true, forceKillAfter: STOP_TIMEOUT },
  );
  let serial = '';
  // Before the scope sends its group a signal: asked to, it stops as a device does. The group then
  // has only what other emulators can be using too (netsimd), which is left alone.
  yield* Effect.addFinalizer(() =>
    serial
      ? output(sdk.adb, ['-s', serial, 'emu', 'kill'], { detached: true }).pipe(
          Effect.andThen(output(sdk.adb, ['-s', serial, 'wait-for-disconnect'], { detached: true })),
          Effect.andThen(child.exitStatus),
          Effect.andThen(child.unref),
          Effect.timeout(DISCONNECT_TIMEOUT),
          Effect.ignore,
        )
      : Effect.void,
  );
  const stopped = Effect.flatMap(Effect.andThen(child.exitStatus, said.text), (text) => {
    const lines = text.split('\n');
    const why = lines.findLast((l) => /ERROR|FATAL|PANIC/.test(l)) ?? lines.at(-1);
    return new Failure({ message: `The emulator ${name} did not start: ${why}` });
  });
  serial = yield* Effect.raceFirst(Deferred.await(told), stopped);
  yield* Effect.raceFirst(output(sdk.adb, ['-s', serial, 'wait-for-device', 'shell', WAIT_FOR_BOOT]), stopped);
  return serial;
});
