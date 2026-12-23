// Capturing React Native stories for the CLI: one device and one Expo Go for the whole run, and
// one pass of the action's capture script (Metro, the Storybook channel server, the screenshots)
// per side.

import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { resetFolder } from '../work-folder.ts';
import { findSdk } from './emulator.ts';
import { sharedFile } from './shared.ts';

/** Starts Metro without opening the app: storydiff opens it on the device it chose. */
export const DEFAULT_START_COMMAND = 'npx expo start --localhost --no-dev --minify';
/** Expo Go opens the app on this. On Android the parameters that Expo CLI adds in CI keep the developer menu, its introduction and its floating button off the stories. */
const APP_URL = {
  ios: 'exp://127.0.0.1:{port}', // the capture script passes launch arguments for it
  android: 'exp://127.0.0.1:{port}?__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1',
};
/** Why the stories of a React Native run have no accessibility results, from the head capture's a11y.json. */
export function nativeA11yNote(out: string, isTurnedOff: boolean): string | undefined {
  if (isTurnedOff) return 'Accessibility checks were turned off (--no-a11y).';
  try {
    const status = JSON.parse(fs.readFileSync(path.join(out, 'a11y.json'), 'utf8')) as { checked?: boolean; reason?: string };
    return status.checked ? undefined : status.reason || 'No story could be checked.';
  } catch {
    return 'The capture did not say whether the accessibility checks ran.';
  }
}

/** Where the capture script saves the screen when the app did not render the stories (STUCK_SCREEN_FILE in native-core's same-screen.ts). */
const STUCK_SCREEN_FILE = 'stuck-screen.png';

/** Why a capture into `out` left no manifest.json, in words for the CLI's error. */
export function nativeCaptureFailure(out: string, what: string): string {
  const log = path.join(out, 'metro.log');
  const stuck = path.join(out, STUCK_SCREEN_FILE);
  if (!fs.existsSync(stuck)) return `Capturing ${what} on the device failed (see above). Metro's output is in ${log}`;
  return (
    `The app did not render the stories of ${what}: the device showed the same screen from story to story (see above; ` +
    `the screen is saved as ${stuck}). This is not a visual change, so there is no report. Run storydiff again; if it ` +
    `happens again, look for the app's error in ${log}`
  );
}

/** Whether a capture may be kept as the cached base: the capture process succeeded and no story failed. */
export function completeCapture(capture: { exitedOk: boolean; manifest: readonly { file: string | null }[] }): boolean {
  return capture.exitedOk && capture.manifest.every((m) => m.file);
}

export type NativeOptions = {
  device?: string;
  os?: string;
  configPath: string;
  startCommand: string;
  /** 0: a free port. */
  wsPort: number;
};

/** The React Native options from the parsed command line. Throws for a value that cannot be used. */
export function nativeOptions(args: Record<string, string | boolean>): NativeOptions {
  const text = (name: string): string | undefined => {
    const value = args[name];
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !value.trim()) throw new Error(`--${name} needs a value.`);
    return value.trim();
  };
  const port = text('ws-port');
  if (port !== undefined && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535))
    throw new Error('--ws-port needs a port number.');
  const configPath = text('config-path') ?? '.rnstorybook';
  if (path.isAbsolute(configPath) || configPath.split(/[\\/]/).includes('..'))
    throw new Error('--config-path must be a folder inside the app.');
  return {
    device: text('device'),
    os: text('os'),
    // One spelling per folder: it is part of the name of the cached base.
    configPath: path.normalize(configPath).replace(/[\\/]+$/, ''),
    startCommand: text('start-command') ?? DEFAULT_START_COMMAND,
    wsPort: port ? Number(port) : 0,
  };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

export type CaptureRun = {
  /** The folder of the Expo app (in the working tree or in the base checkout). */
  appDir: string;
  out: string;
  /** Its UDID or adb serial, and the screenshot pixels per point. */
  device: { platform: 'ios' | 'android'; udid: string; scale: number };
  themes: string;
  options: NativeOptions;
  env: NodeJS.ProcessEnv;
  stdio: StdioOptions;
  /** Run the accessibility checks (the app answers when it has storydiff's decorator). */
  a11y: boolean;
  /** Told about the capture process while it runs, so that a signal can stop it. */
  onChild?(child: ChildProcess | null): void;
  /** What the caller undoes when the run ends early; the capture adds its own part while it runs. */
  cleanups?: (() => void)[];
};

/**
 * Capture every story of the app in `appDir` into `out` (screenshots and manifest.json).
 * Resolves to false when the capture process failed; some stories may still have been captured.
 */
export async function captureNative(run: CaptureRun): Promise<boolean> {
  const { options, device } = run;
  // Metro (withStorybook) rewrites this file with the channel port and options of the run: put it back.
  const requires = ['ts', 'js'].map((ext) => path.join(run.appDir, options.configPath, `storybook.requires.${ext}`));
  const before = requires.map((file) => (fs.existsSync(file) ? fs.readFileSync(file) : null));
  let isRestored = false;
  const restore = (): void => {
    if (isRestored) return;
    isRestored = true;
    requires.forEach((file, i) => {
      const was = before[i];
      if (was && (!fs.existsSync(file) || !fs.readFileSync(file).equals(was))) fs.writeFileSync(file, was);
      else if (!was) fs.rmSync(file, { force: true });
    });
  };
  run.cleanups?.push(restore);
  const wsPort = options.wsPort || (await freePort());
  resetFolder(run.out);
  const child = spawn(
    process.execPath,
    [
      sharedFile('actions/react-native/scripts/capture'),
      '--platform',
      device.platform,
      '--device-id',
      device.udid,
      '--out',
      run.out,
      '--themes',
      run.themes,
      '--app-dir',
      '.',
      '--config-path',
      options.configPath,
    ],
    {
      cwd: run.appDir,
      stdio: run.stdio,
      // A process group of its own: the terminal's Ctrl+C reaches only storydiff, which stops the
      // capture (onChild), once, and the capture then stops Metro and the app.
      detached: true,
      env: {
        ...run.env,
        ...(device.platform === 'android' && { ANDROID_HOME: findSdk().home }), // where the script finds adb
        STORYDIFF_START_COMMAND: options.startCommand,
        STORYDIFF_APP_URL: APP_URL[device.platform],
        STORYDIFF_WS_PORT: String(wsPort),
        STORYDIFF_SCREEN_SCALE: String(device.scale),
        STORYDIFF_A11Y: String(run.a11y),
      },
    },
  );
  run.onChild?.(child);
  try {
    const code = await new Promise<number | null>((resolve) => {
      child.once('error', () => resolve(1));
      child.once('exit', resolve);
    });
    return code === 0;
  } finally {
    run.onChild?.(null);
    if (run.cleanups?.includes(restore)) run.cleanups.splice(run.cleanups.indexOf(restore), 1);
    restore();
  }
}
