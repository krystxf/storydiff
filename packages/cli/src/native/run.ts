// Capturing React Native stories for the CLI: one device and one Expo Go for the whole run, and
// one pass of the action's capture script (Metro, the Storybook channel server, the screenshots)
// per side.

import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as ChildProcess from 'effect/process/ChildProcess';
import * as Schema from 'effect/Schema';

import { freePort } from '../free-port.ts';
import { attempt } from '../runtime.ts';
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
/** The a11y.json of a capture. */
const a11yStatusSchema = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ checked: Schema.Literal(true) }),
    Schema.Struct({ checked: Schema.Literal(false), reason: Schema.String }),
  ]),
);

/** Why the stories of a React Native run have no accessibility results, from the head capture's a11y.json. */
export const nativeA11yNote = Effect.fnUntraced(function* (out: string, isTurnedOff: boolean) {
  if (isTurnedOff) return 'Accessibility checks were turned off (--no-a11y).';
  const text = yield* Effect.orElseSucceed((yield* FileSystem).readFileString(path.join(out, 'a11y.json')), () => '');
  return yield* attempt(() => {
    const status = Schema.decodeSync(a11yStatusSchema)(text);
    return status.checked ? undefined : status.reason;
  }).pipe(Effect.orElseSucceed(() => 'The capture did not say whether the accessibility checks ran.'));
});

/** Where the capture script saves the screen when the app did not render the stories (STUCK_SCREEN_FILE in native-core's same-screen.ts). */
const STUCK_SCREEN_FILE = 'stuck-screen.png';

/** Why a capture into `out` left no manifest.json, in words for the CLI's error. */
export const nativeCaptureFailure = Effect.fnUntraced(function* (out: string, what: string) {
  const log = path.join(out, 'metro.log');
  const stuck = path.join(out, STUCK_SCREEN_FILE);
  if (!(yield* Effect.orElseSucceed((yield* FileSystem).exists(stuck), () => false)))
    return `Capturing ${what} on the device failed (see above). Metro's output is in ${log}`;
  return (
    `The app did not render the stories of ${what}: the device showed the same screen from story to story (see above; ` +
    `the screen is saved as ${stuck}). This is not a visual change, so there is no report. Run storydiff again; if it ` +
    `happens again, look for the app's error in ${log}`
  );
});

/** Whether a capture may be kept as the cached base: the capture process succeeded and no story failed. */
export function completeCapture(capture: { exitedOk: boolean; manifest: readonly { file: string | null }[] }): boolean {
  return capture.exitedOk && capture.manifest.every((m) => m.file);
}

export type NativeOptions = {
  /** The devices to capture on; none: the default one. */
  devices: string[];
  os?: string;
  /** Which app of an iOS or Android project has the stories, and which of its tests takes the screenshots. */
  app: { scheme?: string; project?: string; module?: string; variant?: string; test?: string };
  configPath: string;
  startCommand: string;
  /** 0: a free port. */
  wsPort: number;
};

/** The options for stories on a device, from the parsed command line. Throws for a value that cannot be used. */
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
  // One outside the app would be the working tree's for the base too.
  const isOutside = (file: string): boolean => path.isAbsolute(file) || file.split(/[\\/]/).includes('..');
  const configPath = text('config-path') ?? '.rnstorybook';
  if (isOutside(configPath)) throw new Error('--config-path must be a folder inside the app.');
  const project = text('project')?.replace(/[\\/]+$/, '');
  if (project !== undefined && (isOutside(project) || !/\.xc(odeproj|workspace)$/.test(project)))
    throw new Error('--project must be an .xcodeproj or .xcworkspace inside this folder.');
  return {
    devices: (text('device') ?? '').split(',').flatMap((name) => name.trim() || []),
    os: text('os'),
    app: { scheme: text('scheme'), project, module: text('module'), variant: text('variant'), test: text('test') },
    // One spelling per folder: it is part of the name of the cached base.
    configPath: path.normalize(configPath).replace(/[\\/]+$/, ''),
    startCommand: text('start-command') ?? DEFAULT_START_COMMAND,
    wsPort: port ? Number(port) : 0,
  };
}

export type CaptureRun = {
  /** The folder of the Expo app (in the working tree or in the base checkout). */
  appDir: string;
  out: string;
  /** Its UDID or adb serial, and the screenshot pixels per point. */
  device: { platform: 'ios' | 'android'; udid: string; scale: number; isPhone: boolean };
  themes: string;
  options: NativeOptions;
  env: NodeJS.ProcessEnv;
  /** Where the capture prints. Its errors go to stderr. */
  stdout: 'inherit' | number;
  /** Run the accessibility checks (the app answers when it has storydiff's decorator). */
  a11y: boolean;
};

/** Metro (withStorybook) rewrites this file with the channel port and options of the run: put it back when the scope closes. */
const keepFile = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem;
  const read = Effect.catchReason(fs.readFile(file), 'PlatformError', 'NotFound', () => Effect.succeed(null));
  yield* Effect.acquireRelease(read, (before) =>
    Effect.gen(function* () {
      if (!before) return yield* fs.remove(file, { force: true });
      const now = yield* read;
      if (!now || Buffer.compare(now, before)) yield* fs.writeFile(file, before);
    }).pipe(Effect.orDie),
  );
});

/**
 * Capture every story of the app in `appDir` into `out` (screenshots and manifest.json).
 * False when the capture process failed; some stories may still have been captured.
 */
export const captureNative = Effect.fnUntraced(function* (run: CaptureRun) {
  const { options, device } = run;
  for (const ext of ['ts', 'js']) yield* keepFile(path.join(run.appDir, options.configPath, `storybook.requires.${ext}`));
  const wsPort = options.wsPort || (yield* freePort);
  const sdk = device.platform === 'android' && (yield* findSdk());
  yield* resetFolder(run.out);
  const script = yield* attempt(() => sharedFile('actions/react-native/scripts/capture'));
  const child = yield* ChildProcess.make(
    process.execPath,
    [
      script,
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
      stdin: 'ignore',
      stdout: run.stdout,
      stderr: 'inherit',
      // A process group of its own: the terminal's Ctrl+C reaches only storydiff, which stops the
      // capture, once, and the capture then stops Metro and the app.
      detached: true,
      forceKillAfter: '1 minute',
      env: {
        ...run.env,
        ...(sdk && { ANDROID_HOME: sdk.home }), // where the script finds adb
        ...(device.isPhone && { STORYDIFF_KEEP_APP: 'true' }),
        STORYDIFF_START_COMMAND: options.startCommand,
        STORYDIFF_APP_URL: APP_URL[device.platform],
        STORYDIFF_WS_PORT: String(wsPort),
        STORYDIFF_SCREEN_SCALE: String(device.scale),
        STORYDIFF_A11Y: String(run.a11y),
      },
    },
  );
  const ended = yield* child.exitStatus;
  return ended._tag === 'Exited' && ended.code === 0;
}, Effect.scoped);
