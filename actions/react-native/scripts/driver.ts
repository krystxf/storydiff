// The simulator or the emulator that capture.ts takes its screenshots on.

import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import * as Clock from 'effect/Clock';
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

const isManifest = (value: unknown): value is { launchAsset: object; extra: object } =>
  value instanceof Object && 'launchAsset' in value && 'extra' in value;

/**
 * A server on a free port that gives Metro's manifest with a bundle key and a scope of its own. Expo CLI
 * gives every bundle the same key, and Expo Go downloads none whose key it has: with the data of an
 * earlier pass it would run that pass's bundle. The scope is where the app's storage is: the other pass
 * and the owner's own project have another. Metro is not asked for a signature, which this would break.
 */
const manifestServer = Effect.fnUntraced(function* (metroPort: number) {
  const server = http.createServer((req, res) => {
    const accept = 'application/expo+json';
    fetch(`http://127.0.0.1:${metroPort}${req.url}`, { headers: { accept, 'expo-platform': 'android' } })
      .then(async (answer) => {
        const manifest: unknown = await answer.json();
        if (!isManifest(manifest)) return res.destroy();
        const id = `storydiff-${crypto.randomUUID()}`;
        res.writeHead(answer.status, { 'content-type': accept, 'expo-protocol-version': '0' });
        const launchAsset = { ...manifest.launchAsset, key: id };
        return res.end(JSON.stringify({ ...manifest, launchAsset, extra: { ...manifest.extra, scopeKey: `@anonymous/${id}` } }));
      })
      .catch(() => res.destroy()); // Expo Go says so, and the capture opens it again
  });
  return yield* Effect.acquireRelease(
    Effect.callback<number>((resume) => {
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        resume(Effect.succeed(typeof address === 'object' && address ? address.port : 0));
      });
    }),
    () => Effect.sync(() => server.close()),
  );
});

export const androidDriver = Effect.fnUntraced(function* ({ deviceId: serial, wsPort, metroPort, opensApp }: DriverOptions) {
  const fs = yield* FileSystem;
  const adbPath = yield* adbExecutable();
  const adb = (...a: string[]) => output(adbPath, ['-s', serial, ...a]);
  const forward = (port: number) => adb('reverse', `tcp:${port}`, `tcp:${port}`);
  // A phone (the storydiff CLI): what Expo Go has on it is its owner's.
  const isDataKept = process.env.STORYDIFF_KEEP_APP === 'true';
  const appPort = isDataKept ? yield* manifestServer(metroPort) : metroPort;
  const appPorts = new Set([metroPort, appPort]);
  const driver: Driver = {
    // The app reaches the channel server through the emulator's loopback.
    prepare: forward(wsPort),
    // Expo Go on Android relaunches its cached production bundle instead of fetching the new one,
    // so a base pass would silently re-run the head bundle. Clearing its data forces a download;
    // it also revokes runtime permissions, so grant notifications again to keep dialogs away.
    resetApp: Effect.gen(function* () {
      if (isDataKept) return yield* Effect.ignore(adb('shell', 'am', 'force-stop', 'host.exp.exponent'));
      yield* Effect.ignore(adb('shell', 'pm', 'clear', 'host.exp.exponent'));
      yield* Effect.ignore(adb('shell', 'pm', 'grant', 'host.exp.exponent', 'android.permission.POST_NOTIFICATIONS'));
    }),
    stopApp: Effect.gen(function* () {
      yield* Effect.ignore(adb('shell', 'am', 'force-stop', 'host.exp.exponent'));
      if (!opensApp) return;
      // The storydiff CLI: the emulator can be one that goes on running.
      for (const port of [wsPort, ...appPorts]) yield* Effect.ignore(adb('reverse', '--remove', `tcp:${port}`));
    }),
    openUrl: Effect.fnUntraced(function* (url) {
      if (opensApp) for (const port of appPorts) yield* forward(port); // Expo CLI does it when it opens the app
      // adb shell joins its arguments into one device shell command line: quote the URL's "&"s.
      const quoted = `'${url.replaceAll("'", '').replace(`:${metroPort}`, `:${appPort}`)}'`;
      yield* adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', quoted, 'host.exp.exponent');
    }),
    // A device with several displays (a foldable) warns about them, which adb would mix into the PNG.
    screenshot: outputBytes(adbPath, ['-s', serial, 'exec-out', 'screencap -p 2>/dev/null']),
    // The crash buffer holds the crashes of all apps, with the id of the process in each line.
    saveCrashLogs: Effect.fnUntraced(function* (dir, since) {
      // The log has the device's time, and its clock can be wrong.
      const start = Number(yield* adb('shell', 'date', '+%s')) - ((yield* Clock.currentTimeMillis) - since) / 1000;
      const lines = (yield* adb('logcat', '-d', '-b', 'crash', '-T', start.toFixed(3))).split('\n');
      const processOf = (line: string) => line.split(/\s+/)[2];
      const ours = new Set(lines.filter((line) => line.includes('host.exp.exponent')).map(processOf));
      const crashes = lines.filter((line) => ours.has(processOf(line))).join('\n');
      if (!crashes) return [];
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
