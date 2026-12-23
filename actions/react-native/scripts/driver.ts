// The simulator or the emulator that capture.ts takes its screenshots on.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import * as Effect from 'effect/Effect';

import { adbExecutable } from '../../../packages/native-core/scripts/android.ts';
import { nodeServices } from '../../../packages/native-core/scripts/runtime.ts';

const run = promisify(execFile);
const adbPath = await Effect.runPromise(Effect.provide(adbExecutable(), nodeServices));

/** The few device operations capture needs, per platform. */
export type Driver = {
  /** Called before Metro starts. */
  prepare(): Promise<void>;
  /** Stop the app and drop anything that would let it skip loading this pass's bundle. */
  resetApp(): Promise<void>;
  stopApp(): Promise<void>;
  /** Open the app on a URL (the one the start command opened it with). */
  openUrl(url: string): Promise<void>;
  screenshot(): Promise<Buffer>;
  /** Copy the app's crash logs written since `since` (ms) into `dir`; returns the files. */
  saveCrashLogs(dir: string, since: number): Promise<string[]>;
  getAppearance(): Promise<string>;
  setAppearance(theme: string): Promise<void>;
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

export function iosDriver({ deviceId: udid, outDir, opensApp }: DriverOptions): Driver {
  const simctl = (...a: string[]) => run('xcrun', ['simctl', ...a], { encoding: 'utf8' });
  const shotFile = path.join(outDir, '.screen.png');
  // "black" paints the screen's mask (round corners, the Dynamic Island) into every screenshot. Without
  // it the island shows up in one now and then, when the system happens to draw it.
  const screenshotMask = [`--mask=${process.env.STORYDIFF_SCREENSHOT_MASK || 'black'}`];
  return {
    async prepare() {},
    async resetApp() {
      await this.stopApp();
    },
    async stopApp() {
      await simctl('terminate', udid, 'host.exp.Exponent').catch(() => {});
    },
    // `simctl openurl` asks "Open in Expo Go?" on a simulator where nothing approved the exp scheme
    // (Expo CLI approves it when it opens the app). Expo Go's launch argument needs no approval; the
    // other arguments set its preferences for this launch only: no introduction to the developer
    // menu (a newly installed Expo Go shows it over the story) and no floating tools button.
    async openUrl(url) {
      if (opensApp) {
        await simctl(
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
        );
      } else {
        await simctl('openurl', udid, url);
      }
    },
    async screenshot() {
      await simctl('io', udid, 'screenshot', '--type=png', ...screenshotMask, shotFile);
      const buf = fs.readFileSync(shotFile);
      fs.rmSync(shotFile, { force: true });
      return buf;
    },
    // Simulator app crashes are reported on the host, as "Expo Go-<date>.ips".
    async saveCrashLogs(dir, since) {
      const reports = path.join(os.homedir(), 'Library/Logs/DiagnosticReports');
      if (!fs.existsSync(reports)) return [];
      const saved: string[] = [];
      for (const name of fs.readdirSync(reports)) {
        const file = path.join(reports, name);
        if (!/^(Expo ?Go|Exponent)/i.test(name) || fs.statSync(file).mtimeMs < since) continue;
        const to = path.join(dir, `crash-${name.replace(/[^\w.-]+/g, '_')}`);
        fs.copyFileSync(file, to);
        saved.push(to);
      }
      return saved;
    },
    async getAppearance() {
      return (await simctl('ui', udid, 'appearance')).stdout.trim();
    },
    async setAppearance(theme) {
      await simctl('ui', udid, 'appearance', theme);
    },
  };
}

export function androidDriver({ deviceId: serial, wsPort, metroPort, opensApp }: DriverOptions): Driver {
  const adb = (...a: string[]) => run(adbPath, ['-s', serial, ...a], { encoding: 'utf8' });
  return {
    // The app reaches the channel server through the emulator's loopback.
    async prepare() {
      await adb('reverse', `tcp:${wsPort}`, `tcp:${wsPort}`);
    },
    // Expo Go on Android relaunches its cached production bundle instead of fetching the new one,
    // so a base pass would silently re-run the head bundle. Clearing its data forces a download;
    // it also revokes runtime permissions, so grant notifications again to keep dialogs away.
    async resetApp() {
      await adb('shell', 'pm', 'clear', 'host.exp.exponent').catch(() => {});
      await adb('shell', 'pm', 'grant', 'host.exp.exponent', 'android.permission.POST_NOTIFICATIONS').catch(() => {});
    },
    async stopApp() {
      await adb('shell', 'am', 'force-stop', 'host.exp.exponent').catch(() => {});
      if (!opensApp) return;
      // The storydiff CLI: the emulator can be one that goes on running.
      for (const port of [wsPort, metroPort]) await adb('reverse', '--remove', `tcp:${port}`).catch(() => {});
    },
    // adb shell joins its arguments into one device shell command line: quote the URL's "&"s.
    async openUrl(url) {
      if (opensApp) await adb('reverse', `tcp:${metroPort}`, `tcp:${metroPort}`); // Expo CLI does it when it opens the app
      await adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `'${url.replaceAll("'", '')}'`, 'host.exp.exponent');
    },
    async screenshot() {
      const { stdout } = await run(adbPath, ['-s', serial, 'exec-out', 'screencap', '-p'], {
        encoding: 'buffer',
        maxBuffer: 64 * 1024 * 1024,
      });
      return stdout;
    },
    // The crash buffer holds Java crashes since boot (the emulator is fresh for each job).
    async saveCrashLogs(dir) {
      const { stdout } = await adb('logcat', '-d', '-b', 'crash');
      if (!stdout.trim()) return [];
      const to = path.join(dir, 'crash-logcat.txt');
      fs.writeFileSync(to, stdout);
      return [to];
    },
    async getAppearance() {
      const { stdout } = await adb('shell', 'cmd', 'uimode', 'night');
      return stdout.includes('yes') ? 'dark' : 'light';
    },
    async setAppearance(theme) {
      await adb('shell', 'cmd', 'uimode', 'night', theme === 'dark' ? 'yes' : 'no');
    },
  };
}

/** The height of Android's status bar in screenshot pixels: "@17105767 -> 136.0px". 0 when the device does not say. */
export async function statusBarHeight(serial: string): Promise<number> {
  const lookup = ['cmd', 'overlay', 'lookup', 'android', 'android:dimen/status_bar_height'];
  const said = await run(adbPath, ['-s', serial, 'shell', ...lookup], { encoding: 'utf8' }).catch(() => null);
  return Number(/([\d.]+)px/.exec(said?.stdout ?? '')?.[1] ?? 0);
}
