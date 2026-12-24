// A fake Expo app on a fake device (fixture/fake-expo.ts), for the tests of the React Native capture
// and of the CLI around it: stories that look alike, and an app that stops rendering stories while the
// channel server still answers for each. It can be an iOS or an Android app instead. No Xcode and no
// Android SDK needed: shims named xcrun, adb, emulator and so on play them.

import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { PNG } from 'pngjs';

import type { FakeScenario } from './fixture/fake-expo.ts';
import { gitIn, isRunning, root, tempDir, type Result } from './helpers.ts';

const tmp = tempDir('storydiff-native-capture-');
const fakeExpo = path.join(import.meta.dirname, 'fixture', 'fake-expo.ts');
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
/** A program that fake-expo.ts plays. */
export const fake = (name: string): string => `#!/bin/sh\nexec "${process.execPath}" "${fakeExpo}" ${name} "$@"\n`;
for (const name of ['xcrun', 'xcodebuild']) fs.writeFileSync(path.join(bin, name), fake(name), { mode: 0o755 });

export type Story = FakeScenario['stories'][number];
export const story = (title: string, name: string): Story => ({
  id: `${title.toLowerCase()}--${name.toLowerCase()}`,
  title,
  name,
});
export const STORIES = [
  story('Avatar', 'Small'),
  story('Avatar', 'Large'),
  story('Button', 'Primary'),
  story('Button', 'Secondary'),
  story('Button', 'Ghost'),
  story('Card', 'Default'),
];

export function png(rgb: [number, number, number]): Buffer {
  const image = new PNG({ width: 4, height: 8 });
  for (let i = 0; i < image.data.length; i += 4) image.data.set([...rgb, 255], i);
  return PNG.sync.write(image);
}

// From a random one on, for two runs of this file at once. Below the ports that the captures pick for
// Metro (free-port.ts), as nothing listens on these yet when they do. Above 10080, which fetch() refuses.
let lastPort = 10_100 + crypto.randomInt(9_000);
/**
 * A free port, below those that systems give to connections and to servers that ask for any: the
 * capture finds out whether it is free, long before the fake app listens on it.
 */
async function freePort(): Promise<number> {
  const port = ++lastPort;
  const isFree = await new Promise<boolean>((resolve) => {
    const srv = net.createServer().once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
  return isFree ? port : freePort();
}

/** Run a script with Node without blocking, so that passes run side by side. */
export function runNode(r: {
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Give the script a process group of its own, as a terminal does. */
  detached?: boolean;
  onSpawn?(child: ChildProcess): void;
}): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, r.args, {
      cwd: r.cwd,
      env: { ...process.env, NODE_OPTIONS: '--disable-warning=ExperimentalWarning', ...r.env },
      detached: r.detached,
    });
    r.onSpawn?.(child);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d));
    child.stderr.on('data', (d: Buffer) => (stderr += d));
    child.once('close', (status) => resolve({ status, stdout, stderr }));
  });
}

export type Scenario = Omit<FakeScenario, 'stories'> & {
  stories?: Story[];
  alike?: string[][];
  sameInDark?: boolean;
  files?: string[];
  isSubmodule?: boolean;
};

let passes = 0;
/**
 * A fake app with `stories` on a fake simulator, in a folder of its own, and the environment the
 * capture script needs to use them. `alike` lists groups of story ids that render the same screen;
 * `sameInDark` gives the dark appearance the light one's screens. `files` (of the app) are committed to a repository,
 * which has the app as a submodule with `isSubmodule`.
 */
export async function fakeDevice(scenario: Scenario) {
  const dir = path.join(tmp, `pass-${++passes}`);
  const state = path.join(dir, 'state');
  const app = path.join(dir, 'app');
  const out = path.join(dir, 'out');
  const stories = scenario.stories ?? STORIES;
  fs.mkdirSync(path.join(state, 'frames'), { recursive: true });
  fs.mkdirSync(path.join(app, '.rnstorybook'), { recursive: true });
  fs.writeFileSync(path.join(state, 'scenario.json'), JSON.stringify({ ...scenario, stories }));
  for (const name of scenario.files ?? []) {
    fs.mkdirSync(path.dirname(path.join(app, name)), { recursive: true });
    fs.writeFileSync(path.join(app, name), '');
  }
  if (scenario.files) {
    // Git adds a folder that is a repository of its own as a submodule.
    for (const [repo, added] of scenario.isSubmodule
      ? ([
          [app, '.'],
          [dir, 'app'],
        ] as const)
      : ([[dir, 'app']] as const)) {
      const git = gitIn(repo);
      git('init', '-q');
      git('add', added);
      git('commit', '-q', '-m', 'app');
    }
  }
  const frames = path.join(state, 'frames');
  fs.writeFileSync(path.join(frames, 'home.png'), png([0, 0, 0]));
  fs.writeFileSync(path.join(frames, 'crash.png'), png([30, 60, 200]));
  stories.forEach((s, i) => {
    const group = scenario.alike?.findIndex((ids) => ids.includes(s.id)) ?? -1;
    const shade = group >= 0 ? 100 + group : 10 + i;
    fs.writeFileSync(path.join(frames, `${s.id}__light.png`), png([shade, 250, 250]));
    fs.writeFileSync(path.join(frames, `${s.id}__dark.png`), png(scenario.sameInDark ? [shade, 250, 250] : [shade, 20, 20]));
  });

  const env = {
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    HOME: dir, // no crash logs of a real Expo Go
    FAKE_EXPO_STATE: state,
    STORYDIFF_START_COMMAND: `"${process.execPath}" "${fakeExpo}" app`,
    STORYDIFF_APP_URL: 'exp://127.0.0.1:{port}',
    STORYDIFF_WS_PORT: String(await freePort()),
    STORYDIFF_A11Y: 'false',
    STORYDIFF_CHANGE_TIMEOUT_MS: '600',
  };
  return { dir, state, app, out, frames, env };
}
export type FakeDevice = Awaited<ReturnType<typeof fakeDevice>>;

export const log = (r: Result): string => `${r.stdout}\n${r.stderr}`;

/** The stories of the app that the CLI runs on. */
export const stories = STORIES.slice(1, 3);

/** The Expo SDK in the app's node_modules, and its Expo Go on the simulator. */
export function installExpo(dev: FakeDevice, sdk: number): void {
  const expo = path.join(dev.app, 'node_modules', 'expo');
  fs.mkdirSync(expo, { recursive: true });
  fs.writeFileSync(path.join(expo, 'package.json'), JSON.stringify({ name: 'expo', version: `${sdk}.1.3` }));
  const expoGo = path.join(dev.state, 'ExpoGo.app');
  fs.mkdirSync(expoGo, { recursive: true });
  fs.writeFileSync(
    path.join(expoGo, 'Info.plist'),
    `<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${sdk}.0.9</string></dict></plist>`,
  );
}

/** A fake device whose app is a git repository with everything committed, ready for the CLI. */
export async function project(scenario: Partial<FakeScenario> = {}): Promise<FakeDevice> {
  const dev = await fakeDevice({ crash: 'never', stories, ...scenario });
  const device = { udid: '29B0C565-4251-4E2B-AC29-7354674E3C12', name: 'iPhone 18 Pro Max', state: 'Booted', isAvailable: true };
  fs.writeFileSync(
    path.join(dev.state, 'devices.json'),
    JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [device] } }),
  );
  installExpo(dev, 58);
  fs.writeFileSync(path.join(dev.app, '.gitignore'), 'node_modules\n.storydiff\n.env\n');
  fs.writeFileSync(path.join(dev.app, '.rnstorybook', 'main.ts'), '');
  const git = gitIn(dev.app);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return dev;
}

/** `storydiff HEAD` in the app; `args` come last, so they win over the ones here. */
export function storydiff(
  dev: FakeDevice,
  args: string[],
  env: NodeJS.ProcessEnv = {},
  onSpawn?: (child: ChildProcess) => void,
): Promise<Result> {
  const temp = path.join(dev.dir, 'tmp'); // of its own: the base checkout goes there, and the simulator's lock
  fs.mkdirSync(temp, { recursive: true });
  const cli = path.join(root, 'src', 'cli.ts');
  const start = fs.existsSync(path.join(dev.app, '.rnstorybook')) ? ['--start-command', dev.env.STORYDIFF_START_COMMAND] : [];
  return runNode({
    args: [cli, 'HEAD', '--no-open', '--themes', 'light', ...start, ...args],
    cwd: dev.app,
    env: { ...dev.env, STORYDIFF_A11Y: undefined, TMPDIR: temp, ...env },
    detached: true, // in a terminal it has a process group of its own too
    onSpawn,
  });
}

/** Make the project an iOS or an Android app with `files`, whose story is not as in the last commit. */
export function becomeApp(dev: FakeDevice, files: Record<string, string>): void {
  fs.rmSync(path.join(dev.app, '.rnstorybook'), { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dev.app, name)), { recursive: true });
    fs.writeFileSync(path.join(dev.app, name), text, { mode: 0o755 });
  }
  const shot = path.join(dev.app, 'shot.png');
  fs.writeFileSync(shot, png([250, 0, 0]));
  gitIn(dev.app)('add', '-A');
  gitIn(dev.app)('commit', '-q', '-m', 'an app');
  fs.writeFileSync(shot, png([0, 0, 250]));
}
/** The builds of an app: their folder and arguments. */
export const buildsOf = (dev: FakeDevice): [folder: string, args: string][] =>
  fs
    .readFileSync(path.join(dev.state, 'builds'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => [line.slice(0, line.indexOf(' ')), line.slice(line.indexOf(' ') + 1)]);
export type AppResult = {
  platform: string;
  device: { name: string };
  totals: unknown;
  accessibility: { checked: boolean; reason: string };
};

export const AVD = 'Pixel_9_API_36';
export const SERIAL = 'emulator-5556';
/** The emulator's settings before a run: one that storydiff changes and one it adds are in here, one is not. */
export const SETTINGS = { window_animation_scale: '1.0', transition_animation_scale: '0.5', animator_duration_scale: '1', other: 'kept' };

export const PHONE = 'R58M123';
export const MODEL = 'SM-S931B';

/** A project, with an Android SDK of its own that has two virtual devices. `running`: the first one runs already. `phone`: one is connected. */
export async function androidProject({
  running = false,
  phone = false,
  ...scenario
}: Partial<FakeScenario> & { running?: boolean; phone?: boolean } = {}) {
  const dev = await project(scenario);
  const sdk = path.join(dev.dir, 'sdk');
  for (const [folder, name] of [
    ['platform-tools', 'adb'],
    ['emulator', 'emulator'],
    ['build-tools/36.0.0', 'aapt2'],
  ] as const) {
    fs.mkdirSync(path.join(sdk, folder), { recursive: true });
    fs.writeFileSync(path.join(sdk, folder, name), fake(name), { mode: 0o755 });
  }
  fs.writeFileSync(path.join(dev.state, 'avds'), `${AVD}\nTablet\n`);
  fs.writeFileSync(path.join(dev.state, 'settings.json'), JSON.stringify(SETTINGS));
  fs.writeFileSync(path.join(dev.state, 'expo-go'), '58.0.7');
  if (running || phone) fs.mkdirSync(path.join(dev.state, 'running'));
  if (running) fs.writeFileSync(path.join(dev.state, 'running', SERIAL), AVD);
  if (phone) fs.writeFileSync(path.join(dev.state, 'running', PHONE), MODEL);
  const read = (name: string): string => {
    const file = path.join(dev.state, name);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  };
  return {
    ...dev,
    env: { ...dev.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: undefined },
    sdk,
    read,
    /** The serials of the devices that are connected. */
    serials: (): string[] => (fs.existsSync(path.join(dev.state, 'running')) ? fs.readdirSync(path.join(dev.state, 'running')) : []),
    locks: (): string[] => fs.readdirSync(path.join(dev.dir, 'tmp')).filter((f) => f.endsWith('.lock')),
  };
}
type AndroidProject = Awaited<ReturnType<typeof androidProject>>;

/** Everything is as before the run, whether or not the emulator ran then. */
export function assertPutBack(dev: AndroidProject, serials: string[]): void {
  assert.deepEqual(dev.serials(), serials);
  assert.deepEqual(JSON.parse(dev.read('settings.json')), SETTINGS);
  assert.match(dev.read('adb'), /command exit/, 'the status bar runs again');
  assert.equal(dev.read('demo-mode'), '');
  assert.deepEqual(dev.locks(), []);
}

/** Send `signal` to the CLI once `isTime`; when it never is, the run ends and the test says so. */
export const signalWhen =
  (isTime: () => boolean, signal: NodeJS.Signals) =>
  (child: ChildProcess, to: { kill(signal: NodeJS.Signals): void } = child) => {
    const poll = setInterval(() => {
      if (!isTime()) return;
      clearInterval(poll);
      to.kill(signal);
    }, 10);
    child.once('exit', () => clearInterval(poll));
  };

/** Whether a process ends: one that was stopped is still there for a moment, until the system has collected it. */
export async function ends(pid: number): Promise<boolean> {
  const giveUpAt = Date.now() + 5000;
  while (isRunning(pid) && Date.now() < giveUpAt) await sleep(20);
  return !isRunning(pid);
}

/** Run `use` with the environment of the project's fake SDK. */
export async function inside<T>(dev: AndroidProject, use: () => Promise<T>): Promise<T> {
  const before = { ...process.env };
  Object.assign(process.env, { ANDROID_HOME: dev.sdk, FAKE_EXPO_STATE: dev.state, PATH: dev.env.PATH });
  try {
    return await use();
  } finally {
    for (const name of ['ANDROID_HOME', 'FAKE_EXPO_STATE', 'PATH']) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  }
}
