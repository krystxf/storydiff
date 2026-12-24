// The simulator or the emulator that capture.ts takes its screenshots on.

import os from 'node:os';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as Option from 'effect/Option';
import type { PlatformError } from 'effect/PlatformError';

import { adbExecutable } from '../../../packages/native-core/scripts/android.ts';
import { THEMES } from '../../../packages/native-core/scripts/capture-common.ts';
import { output, outputBytes, type CommandFailed, type NodeServices } from '../../../packages/native-core/scripts/runtime.ts';

type OnDevice<A> = Effect.Effect<A, CommandFailed | PlatformError, NodeServices>;

/** The few device operations capture needs, per platform. */
export type Driver = {
  /** Before Metro starts. */
  prepare: OnDevice<unknown>;
  /** Stop the app and drop anything that would let it skip loading this pass's bundle. */
  resetApp: OnDevice<unknown>;
  stopApp: Effect.Effect<unknown, never, NodeServices>;
  /** Open the app on a URL (the one the start command opened it with). */
  openUrl(url: string): OnDevice<unknown>;
  screenshot: OnDevice<Uint8Array>;
  /** Copy the app's crash logs written since `since` (ms) into `dir`; returns the files. */
  saveCrashLogs(dir: string, since: number): OnDevice<string[]>;
  getAppearance: OnDevice<string>;
  setAppearance(theme: string): OnDevice<unknown>;
  /** The height of the status bar in screenshot pixels, where the app's coordinates leave it out. */
  statusBarHeight: OnDevice<number>;
};

type DriverOptions = {
  /** The simulator's UDID, or the device's adb serial. */
  deviceId: string;
  outDir: string;
  wsPort: number;
  metroPort: number;
  /** The capture opens the app, not the start command. */
  opensApp: boolean;
};

export const iosDriver = Effect.fnUntraced(function* ({ deviceId: udid, outDir, opensApp }: DriverOptions) {
  const fs = yield* FileSystem;
  const simctl = (...a: string[]) => output('xcrun', ['simctl', ...a]);
  const shotFile = path.join(outDir, '.screen.png');
  // "black" paints the screen's mask (round corners, the Dynamic Island) into every screenshot. Without
  // it the island shows up in one now and then, when the system happens to draw it.
  const screenshotMask = `--mask=${process.env.STORYDIFF_SCREENSHOT_MASK || 'black'}`;
  const stopApp = Effect.ignore(simctl('terminate', udid, 'host.exp.Exponent'));
  const driver: Driver = {
    prepare: Effect.void,
    resetApp: stopApp,
    stopApp,
    // `simctl openurl` asks "Open in Expo Go?" on a simulator where nothing approved the exp scheme
    // (Expo CLI approves it when it opens the app). Expo Go's launch argument needs no approval; the
    // other arguments set its preferences for this launch only: no introduction to the developer
    // menu (a newly installed Expo Go shows it over the story) and no floating tools button.
    openUrl: (url) =>
      opensApp
        ? simctl(
            'launch',
            '--terminate-running-process',
            udid,
            'host.exp.Exponent',
            '-EXDevMenuIsOnboardingFinished',
            'YES',
            '-EXDevMenuShowFloatingActionButton',
            'NO',
            '-EXDevMenuShowsAtLaunch',
            'NO',
            '--initialUrl',
            url,
          )
        : simctl('openurl', udid, url),
    screenshot: Effect.gen(function* () {
      yield* simctl('io', udid, 'screenshot', '--type=png', screenshotMask, shotFile);
      const png = yield* fs.readFile(shotFile);
      yield* fs.remove(shotFile, { force: true });
      return png;
    }),
    // Simulator app crashes are reported on the host, as "Expo Go-<date>.ips".
    saveCrashLogs: Effect.fnUntraced(function* (dir, since) {
      const reports = path.join(os.homedir(), 'Library/Logs/DiagnosticReports');
      if (!(yield* fs.exists(reports))) return [];
      const saved: string[] = [];
      for (const name of yield* fs.readDirectory(reports)) {
        if (!/^(Expo ?Go|Exponent)/i.test(name)) continue;
        const file = path.join(reports, name);
        const { mtime } = yield* fs.stat(file);
        if (Option.isNone(mtime) || mtime.value.getTime() < since) continue;
        const to = path.join(dir, `crash-${name.replace(/[^\w.-]+/g, '_')}`);
        yield* fs.copyFile(file, to);
        saved.push(to);
      }
      return saved;
    }),
    getAppearance: Effect.map(simctl('ui', udid, 'appearance'), (said) => said.trim()),
    setAppearance: (theme) => simctl('ui', udid, 'appearance', theme),
    statusBarHeight: Effect.succeed(0),
  };
  return driver;
});

export const androidDriver = Effect.fnUntraced(function* ({ deviceId: serial, wsPort, metroPort, opensApp }: DriverOptions) {
  const fs = yield* FileSystem;
  const adbPath = yield* adbExecutable();
  const adb = (...a: string[]) => output(adbPath, ['-s', serial, ...a]);
  const forward = (port: number) => adb('reverse', `tcp:${port}`, `tcp:${port}`);
  const driver: Driver = {
    // The app reaches the channel server through the emulator's loopback.
    prepare: forward(wsPort),
    // Expo Go on Android relaunches its cached production bundle instead of fetching the new one,
    // so a base pass would silently re-run the head bundle. Clearing its data forces a download;
    // it also revokes runtime permissions, so grant notifications again to keep dialogs away.
    resetApp: Effect.gen(function* () {
      yield* Effect.ignore(adb('shell', 'pm', 'clear', 'host.exp.exponent'));
      yield* Effect.ignore(adb('shell', 'pm', 'grant', 'host.exp.exponent', 'android.permission.POST_NOTIFICATIONS'));
    }),
    stopApp: Effect.gen(function* () {
      yield* Effect.ignore(adb('shell', 'am', 'force-stop', 'host.exp.exponent'));
      if (!opensApp) return;
      // The storydiff CLI: the emulator can be one that goes on running.
      for (const port of [wsPort, metroPort]) yield* Effect.ignore(adb('reverse', '--remove', `tcp:${port}`));
    }),
    openUrl: Effect.fnUntraced(function* (url) {
      if (opensApp) yield* forward(metroPort); // Expo CLI does it when it opens the app
      // adb shell joins its arguments into one device shell command line: quote the URL's "&"s.
      const quoted = `'${url.replaceAll("'", '')}'`;
      yield* adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', quoted, 'host.exp.exponent');
    }),
    screenshot: outputBytes(adbPath, ['-s', serial, 'exec-out', 'screencap', '-p']),
    // The crash buffer holds Java crashes since boot (the emulator is fresh for each job).
    saveCrashLogs: Effect.fnUntraced(function* (dir) {
      const crashes = yield* adb('logcat', '-d', '-b', 'crash');
      if (!crashes.trim()) return [];
      const to = path.join(dir, 'crash-logcat.txt');
      yield* fs.writeFileString(to, crashes);
      return [to];
    }),
    getAppearance: Effect.map(adb('shell', 'cmd', 'uimode', 'night'), (said) => (said.includes('yes') ? 'dark' : 'light')),
    setAppearance: (theme) => adb('shell', 'cmd', 'uimode', 'night', theme === 'dark' ? 'yes' : 'no'),
    // "@17105767 -> 136.0px". 0 when the device does not say.
    statusBarHeight: adb('shell', 'cmd', 'overlay', 'lookup', 'android', 'android:dimen/status_bar_height').pipe(
      Effect.map((said) => Number(/([\d.]+)px/.exec(said)?.[1] ?? 0)),
      Effect.orElseSucceed(() => 0),
    ),
  };
  return driver;
});

/** Get the device ready for a pass whose first theme is `theme`; the scope puts it back as it was. */
export const setUpDevice = Effect.fnUntraced(function* (device: Driver, theme: string) {
  // What is set up here is undone in the opposite order: Metro stops, then the app, and the
  // appearance is put back last. A second Ctrl+C reaches the command that does it, and a device can
  // stop answering: so it gets another try and a time limit.
  yield* Effect.acquireRelease(
    Effect.orElseSucceed(device.getAppearance, () => ''),
    (appearance) =>
      THEMES.has(appearance)
        ? Effect.ignore(device.setAppearance(appearance).pipe(Effect.retry({ times: 1 }), Effect.timeout('10 seconds')))
        : Effect.void,
    { interruptible: true },
  );
  yield* Effect.addFinalizer(() => Effect.timeoutOption(device.stopApp, '10 seconds'));
  yield* device.prepare;
  yield* device.resetApp;
  // The app takes some styling from the appearance it launches in (iOS and Android paint the
  // system-bar areas in it), so always launch in the first theme: every pass, and every reopen
  // of the app, then starts from the same state.
  yield* device.setAppearance(theme);
});
