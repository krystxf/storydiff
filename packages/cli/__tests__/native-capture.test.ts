/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-type-assertion */
// The React Native capture script (actions/react-native/scripts/capture.ts) for one pass, and the
// CLI around it (with a simulator on macOS only, with an Android emulator anywhere), against a fake
// Expo app on a fake device (fixture/fake-expo.ts): stories that look alike, and an app
// that stops rendering stories while the channel server still answers for each. No Xcode
// and no Android SDK needed: shims named xcrun, adb and emulator play the devices.

import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { PNG } from 'pngjs';

import type { Report } from '../src/lib.ts';
import { chooseDevice } from '../src/native/device.ts';
import { ensureExpoGoOnAndroid } from '../src/native/expo-go.ts';
import { captureNative, nativeCaptureFailure, nativeOptions } from '../src/native/run.ts';
import type { FakeScenario } from './fixture/fake-expo.ts';
import { gitIn, isRunning, root, runEffect, tempDir, type Result } from './helpers.ts';

const tmp = tempDir('storydiff-native-capture-');
const capture = path.resolve(import.meta.dirname, '../../../actions/react-native/scripts/capture.ts');
const fakeExpo = path.join(import.meta.dirname, 'fixture', 'fake-expo.ts');
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
/** A program that fake-expo.ts plays. */
const fake = (name: string): string => `#!/bin/sh\nexec "${process.execPath}" "${fakeExpo}" ${name} "$@"\n`;
for (const name of ['xcrun', 'xcodebuild']) fs.writeFileSync(path.join(bin, name), fake(name), { mode: 0o755 });

type Story = FakeScenario['stories'][number];
const story = (title: string, name: string): Story => ({
  id: `${title.toLowerCase()}--${name.toLowerCase()}`,
  title,
  name,
});
const STORIES = [
  story('Avatar', 'Small'),
  story('Avatar', 'Large'),
  story('Button', 'Primary'),
  story('Button', 'Secondary'),
  story('Button', 'Ghost'),
  story('Card', 'Default'),
];

function png(rgb: [number, number, number]): Buffer {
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

/** Run a script with Node without blocking, so that the passes below run side by side. */
function runNode(r: {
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

type Pass = Result & {
  out: string;
  manifest: { id: string; theme: string; file: string | null; storyFile?: string }[] | null;
  launches: number;
  screenshots: number;
  /** The --mask options the screenshots were taken with. */
  masks: string[];
  /** The stories the channel server answered for, in order. */
  selected: string[];
  /** The screen fake-expo.ts gave a story, as frames/<name>.png. */
  frame(name: string): Buffer;
  shot(file: string): Buffer;
};

type Scenario = Omit<FakeScenario, 'stories'> & {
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
async function fakeDevice(scenario: Scenario) {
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
type FakeDevice = Awaited<ReturnType<typeof fakeDevice>>;

const captureArgs = (dev: FakeDevice, themes: string): string[] => [
  capture,
  '--platform',
  'ios',
  '--device-id',
  'FAKE-UDID',
  '--out',
  dev.out,
  '--themes',
  themes,
  '--app-dir',
  dev.app,
];

/** One capture pass on a fake device. */
async function capturePass(scenario: Scenario, themes = 'light', env: NodeJS.ProcessEnv = {}): Promise<Pass> {
  const dev = await fakeDevice(scenario);
  const { state, out, frames } = dev;
  const r = await runNode({ args: captureArgs(dev, themes), cwd: dev.dir, env: { ...dev.env, ...env } });
  const manifestFile = path.join(out, 'manifest.json');
  // Empty when the app never came that far: the test then fails with what the capture said.
  const read = (name: string): string => (fs.existsSync(path.join(state, name)) ? fs.readFileSync(path.join(state, name), 'utf8') : '');
  const lines = (name: string): number => (read(name) ? read(name).trim().split('\n').length : 0);
  const manifest: Pass['manifest'] = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : null;
  return {
    ...r,
    out,
    manifest,
    launches: Number(read('launches')),
    screenshots: lines('screenshots'),
    masks: [
      ...new Set(
        read('screenshots')
          .trim()
          .split('\n')
          .map((l) => l.split(' ')[1] ?? ''),
      ),
    ],
    selected: fs.existsSync(path.join(state, 'selections'))
      ? fs
          .readFileSync(path.join(state, 'selections'), 'utf8')
          .trim()
          .split('\n')
          .map((l) => l.split(' ')[1] ?? '')
      : [],
    frame: (name) => fs.readFileSync(path.join(frames, `${name}.png`)),
    shot: (file) => fs.readFileSync(path.join(out, file)),
  };
}

/** Whether nothing listens on the channel server's port any more. */
const isMetroGone = (dev: FakeDevice): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect(Number(dev.env.STORYDIFF_WS_PORT), '127.0.0.1');
    socket.once('connect', () => (socket.destroy(), resolve(false)));
    socket.once('error', () => resolve(true));
  });

const log = (r: Result): string => `${r.stdout}\n${r.stderr}`;
/** Every story captured once per theme, each showing its own screen. */
function capturedAll(r: Pass, themes: string[], stories = STORIES): void {
  assert.equal(r.status, 0, log(r));
  assert.deepEqual(
    r.manifest!.map((m) => `${m.id}__${m.theme}`),
    themes.flatMap((theme) => stories.map((s) => `${s.id}__${theme}`)),
  );
  for (const m of r.manifest!) assert.ok(r.shot(m.file!).equals(r.frame(`${m.id}__${m.theme}`)), `${m.id} [${m.theme}]`);
  assert.ok(!fs.existsSync(path.join(r.out, 'stuck-screen.png')));
}

// Each pass takes 5-20 s, mostly waiting: run them side by side.
describe('capturing React Native stories', { concurrency: true }, () => {
  it('takes two screenshots per story, and checks only the last one when every story looks different', async () => {
    const r = await capturePass({ crash: 'never' }, 'light,dark');
    capturedAll(r, ['light', 'dark']);
    assert.equal(r.launches, 1);
    assert.equal(r.screenshots, 2 * (STORIES.length + 1) * 2, 'one to see the story, one to see it settled');
    assert.deepEqual(r.masks, ['--mask=black'], 'the Dynamic Island in none of them');
    assert.doesNotMatch(log(r), /look the same|did not reach the app/);
  });

  it('records the file of each story, from the root of the repository', async () => {
    const [known, foreign] = [story('Avatar', 'Small'), story('Avatar', 'Large')];
    const r = await capturePass({
      stories: [
        { ...known, importPath: './components/Avatar.stories.tsx' },
        { ...foreign, importPath: '../../../etc/passwd' },
      ],
      files: ['components/Avatar.stories.tsx'],
      crash: 'never',
    });
    assert.equal(r.status, 0, log(r));
    assert.deepEqual(
      r.manifest!.map((m) => m.storyFile),
      ['app/components/Avatar.stories.tsx', undefined],
    );
    assert.match(r.stderr, /no file is recorded for the stories of "\.\.\/\.\.\/\.\.\/etc\/passwd"/);
  });

  it('knows no file for an app in a submodule: a path from there would be another file here', async () => {
    const importPath = './components/Avatar.stories.tsx';
    const r = await capturePass({
      stories: [{ ...story('Avatar', 'Small'), importPath }],
      files: ['components/Avatar.stories.tsx'],
      isSubmodule: true,
      crash: 'never',
    });
    assert.equal(r.status, 0, log(r));
    assert.deepEqual(
      r.manifest!.map((m) => m.storyFile),
      [undefined],
    );
  });

  it('captures stories whose ids differ only in non-ASCII letters into files of their own', async () => {
    const stories = [story('ボタン', 'Primary'), story('カード', 'Primary'), story('Button', 'Primary')];
    const r = await capturePass({ crash: 'never', stories });
    capturedAll(r, ['light'], stories);
    assert.equal(new Set(r.manifest!.map((m) => m.file)).size, 3);
    assert.equal(r.manifest![2]?.file, 'button--primary__light.png', 'an ASCII id is the file name, as it always was');
  });

  it('tells stories that look alike from an app that stopped rendering, by asking for the one before them', async () => {
    const r = await capturePass({ crash: 'never', alike: [['button--primary', 'button--secondary', 'button--ghost']] });
    capturedAll(r, ['light']);
    assert.equal(r.launches, 1, 'not reopened');
    assert.match(
      r.stderr,
      /3 stories in a row look the same \(Button › Primary, Button › Secondary and Button › Ghost\); does the screen change for avatar--large\?/,
    );
    assert.match(r.stderr, /it does: they look alike/);
  });

  it('lets two stories look alike without asking', async () => {
    const r = await capturePass({ crash: 'never', alike: [['button--primary', 'button--secondary']] });
    capturedAll(r, ['light']);
    assert.doesNotMatch(log(r), /look the same/);
  });

  it('only warns when a storybook of three stories looks the same throughout', async () => {
    const stories = STORIES.slice(2, 5);
    const r = await capturePass({ crash: 'never', stories, alike: [stories.map((s) => s.id)] });
    capturedAll(r, ['light'], stories);
    assert.equal(r.launches, 1);
    assert.match(r.stderr, /all 3 stories look the same in light: too few to tell whether the app rendered them/);
  });

  it('reopens an app that crashed mid-pass and captures the stories since the last good one again', async () => {
    const r = await capturePass({ crash: 'mid-first-launch', crashAt: 'button--primary' });
    capturedAll(r, ['light']);
    assert.equal(r.launches, 2);
    assert.match(r.stderr, /does the screen change for avatar--large\?/);
    assert.match(r.stderr, /it does not: the app stopped rendering stories; reopening the app \(1\/3\)/);
    assert.match(r.stderr, /capturing Button › Primary, Button › Secondary and Button › Ghost again/);
  });

  it('reopens an app that crashed at the last story of the pass, or the one before it', async () => {
    const [ghost, card] = STORIES.slice(-2);
    assert.ok(ghost && card);
    // `after`: what is selected once the app is reopened, down to the story that checks the last one.
    for (const [at, again, after] of [
      [card, /capturing Card › Default again/, [card, ghost]],
      [ghost, /capturing Button › Ghost and Card › Default again/, [ghost, card, ghost]],
    ] as const) {
      const r = await capturePass({ crash: 'mid-first-launch', crashAt: at.id });
      capturedAll(r, ['light']);
      assert.equal(r.launches, 2);
      assert.match(r.stderr, again);
      assert.deepEqual(
        r.selected.slice(-after.length),
        after.map((s) => s.id),
      );
    }
  });

  it('tells an app whose first stories all look alike from one that stopped rendering, by asking for several', async () => {
    const stories = 'ABCDEF'.split('').map((c) => story(`Modal${c}`, 'Closed'));
    // The first four look the same, so the first story asked proves nothing.
    const r = await capturePass({ crash: 'never', stories, alike: [stories.slice(0, 4).map((s) => s.id)] });
    capturedAll(r, ['light'], stories);
    assert.equal(r.launches, 1, 'not reopened');
    assert.match(r.stderr, /it does: they look alike/);
  });

  it('reopens an app that showed its error page from the start (a cold device)', async () => {
    const r = await capturePass({ crash: 'first-launch' }, 'light,dark');
    capturedAll(r, ['light', 'dark']);
    assert.equal(r.launches, 2);
    assert.match(r.stderr, /does the screen change for card--default\?/, 'a story of another component');
  });

  it('fails without a manifest when the app still does not render after reopening it', async () => {
    const r = await capturePass({ crash: 'always' }, 'light,dark');
    assert.equal(r.status, 1, log(r));
    assert.equal(r.launches, 2, 'reopened once');
    assert.equal(r.manifest, null, 'nothing the diff could take for screenshots');
    const stuck = path.join(r.out, 'stuck-screen.png');
    assert.ok(fs.readFileSync(stuck).equals(r.frame('crash')));
    assert.match(
      r.stderr,
      /The app did not render the stories: the ios screen stayed the same for 3 stories in a row \(Avatar › Small, Avatar › Large and Button › Primary; light\) and did not change for another story either, also after reopening the app\./,
    );
    assert.ok(r.stderr.includes(`see ${stuck}`));
    assert.ok(r.stderr.includes(`look for the app's error in ${path.join(r.out, 'metro.log')}`));
    assert.doesNotMatch(r.stdout, /captured \d+\/\d+/);
    // What the CLI then says, instead of comparing.
    assert.match(
      await runEffect(nativeCaptureFailure(r.out, 'your working tree')),
      /^The app did not render the stories of your working tree/,
    );
  });

  it('stops once stories keep not rendering and the app cannot be reopened any more', async () => {
    const stories = 'ABCDEFGH'.split('').map((c) => story(`Component${c}`, 'Default'));
    const [gone, last] = [stories[1], stories.at(-1)];
    assert.ok(gone && last);
    const r = await capturePass({ crash: 'never', stories, goneAt: gone.id });
    assert.equal(r.status, 1, log(r));
    assert.equal(r.launches, 4, 'opened, then reopened 3 times');
    assert.equal(r.manifest, null);
    assert.match(
      r.stderr,
      /2 stories in a row did not render, and the app was reopened 3 times already: stopping instead of trying each of the stories left/,
    );
    assert.ok(!r.selected.includes(last.id) && !r.stderr.includes(last.id), 'the last story was not tried');
  });

  it('cleans up when stopped, also when a second Ctrl+C comes while it does', async () => {
    const dev = await fakeDevice({ crash: 'never' });
    fs.writeFileSync(path.join(dev.state, 'appearance'), 'dark'); // the simulator's own
    const r = await runNode({
      args: captureArgs(dev, 'light'),
      cwd: dev.dir,
      env: dev.env,
      detached: true,
      onSpawn({ pid = 0 }) {
        // A terminal sends Ctrl+C to the commands that the script runs too, also to those that clean up.
        const ctrlC = (): void => {
          if (isRunning(pid)) process.kill(-pid, 'SIGINT');
        };
        const poll = setInterval(() => {
          if (!fs.existsSync(path.join(dev.state, 'selections'))) return; // not capturing yet
          clearInterval(poll);
          ctrlC();
          setTimeout(ctrlC, 100);
        }, 50);
      },
    });
    assert.equal(r.status, 130, log(r));
    assert.equal(fs.readFileSync(path.join(dev.state, 'appearance'), 'utf8'), 'dark', 'the appearance is put back');
    assert.ok(await isMetroGone(dev), 'Metro and its channel server are stopped');
  });

  it('cleans up after a capture that failed, and saves what helps to find out why', async () => {
    const dev = await fakeDevice({ crash: 'always' });
    fs.writeFileSync(path.join(dev.state, 'appearance'), 'dark');
    // A bundler that a polite signal does not stop, next to the app.
    const pidFile = path.join(dev.dir, 'bundler.pid');
    const bundler = `sh -c 'trap "" TERM; echo $$ > "${pidFile}"; echo bundling; while :; do sleep 1; done' &`;
    const r = await runNode({
      args: captureArgs(dev, 'light'),
      cwd: dev.dir,
      env: { ...dev.env, STORYDIFF_START_COMMAND: `${bundler} ${dev.env.STORYDIFF_START_COMMAND}` },
    });
    assert.equal(r.status, 1, log(r));
    assert.equal(fs.readFileSync(path.join(dev.state, 'appearance'), 'utf8'), 'dark', 'the appearance is put back');
    assert.ok(await isMetroGone(dev));
    assert.equal(isRunning(Number(fs.readFileSync(pidFile, 'utf8'))), false, 'the bundler is still running');
    assert.ok(fs.readFileSync(path.join(dev.out, 'failure.png')).equals(fs.readFileSync(path.join(dev.frames, 'crash.png'))));
    const logFile = path.join(dev.out, 'metro.log');
    assert.ok(r.stderr.endsWith(`No Expo Go crash logs.\n--- last lines of ${logFile} ---\nbundling\n\n`), r.stderr);
  });

  it('saves what helps to find out why, also when the story index is not one it knows', async () => {
    const dev = await fakeDevice({ crash: 'never', hasOldIndex: true });
    const r = await runNode({ args: captureArgs(dev, 'light'), cwd: dev.dir, env: dev.env });
    assert.equal(r.status, 1, log(r));
    assert.ok(fs.existsSync(path.join(dev.out, 'failure.png')), log(r));
    assert.match(r.stderr, /--- last lines of .*metro\.log ---/);
  });

  it('says what it waited for when Metro stops, or never gets ready', async () => {
    for (const [command, reason] of [
      ['echo no such bundle; exit 3', 'Metro exited (3) while waiting for the Storybook channel server'],
      ['echo no such bundle; sleep 60', 'Timed out after 2s waiting for the Storybook channel server'],
    ]) {
      const r = await capturePass({ crash: 'never' }, 'light', { STORYDIFF_START_COMMAND: command, STORYDIFF_READY_TIMEOUT: '2' });
      assert.equal(r.status, 1, log(r));
      assert.ok(r.stderr.startsWith(`${reason}\n`), r.stderr);
      assert.ok(r.stderr.endsWith('metro.log ---\nno such bundle\n\n'), r.stderr);
      assert.equal(r.manifest, null);
    }
  });

  it('runs in a process group of its own for the CLI, so that a Ctrl+C in the terminal reaches only storydiff', async () => {
    const dev = await fakeDevice({ crash: 'never', stories: STORIES.slice(0, 2) });
    const logFile = path.join(dev.dir, 'capture.log');
    const output = fs.openSync(logFile, 'w');
    const capturing = runEffect(
      captureNative({
        appDir: dev.app,
        out: dev.out,
        device: { platform: 'ios', udid: 'FAKE-UDID', scale: 3, isPhone: false },
        themes: 'light',
        options: nativeOptions({ 'start-command': dev.env.STORYDIFF_START_COMMAND, 'ws-port': dev.env.STORYDIFF_WS_PORT }),
        env: { ...process.env, ...dev.env },
        stdout: output,
        a11y: false,
      }),
    );
    let hasEnded = false;
    const end = (): void => void (hasEnded = true);
    void capturing.then(end, end);
    while (!hasEnded && !fs.existsSync(path.join(dev.state, 'selections'))) await sleep(20);
    const processes = execFileSync('ps', ['-axo', 'pid=,pgid=,command='], { encoding: 'utf8' }).split('\n');
    const [pid, group] =
      processes
        .find((line) => line.includes(`--out ${dev.out}`))
        ?.trim()
        .split(/ +/) ?? [];
    const hasCaptured = await capturing;
    fs.closeSync(output);
    assert.equal(hasCaptured, true, fs.readFileSync(logFile, 'utf8'));
    assert.ok(pid);
    assert.equal(group, pid, 'the leader of a group of its own');
  });

  it('refuses a ready timeout that is not a number of seconds', async () => {
    const dev = await fakeDevice({ crash: 'never' });
    for (const value of ['10m', 'ten', '0']) {
      const r = await runNode({ args: captureArgs(dev, 'light'), cwd: dev.dir, env: { ...dev.env, STORYDIFF_READY_TIMEOUT: value } });
      assert.equal(r.status, 1, log(r));
      assert.equal(r.stderr, `STORYDIFF_READY_TIMEOUT (the ready-timeout input) must be a number of seconds, like 600, not "${value}".\n`);
    }
    assert.ok(!fs.existsSync(path.join(dev.state, 'launches')), 'nothing was started');
  });

  it('captures whatever is on screen when the check is turned off', async () => {
    const r = await capturePass({ crash: 'always' }, 'light', { STORYDIFF_SAME_SCREEN_CHECK: 'false', STORYDIFF_SCREENSHOT_MASK: 'alpha' });
    assert.equal(r.status, 0, log(r));
    assert.equal(r.launches, 1);
    assert.ok(r.manifest!.every((m) => r.shot(m.file!).equals(r.frame('crash'))));
    assert.deepEqual(r.masks, ['--mask=alpha'], 'STORYDIFF_SCREENSHOT_MASK still chooses the mask');
  });

  it('warns when the appearance switch changed no screenshot', async () => {
    const r = await capturePass({ crash: 'never', sameInDark: true }, 'light,dark');
    assert.equal(r.status, 0, log(r));
    assert.match(r.stderr, /every dark screenshot is identical to its light one: the appearance switch did not reach the app/);
  });
});

/** The stories of the app that the CLI runs on. */
const stories = STORIES.slice(1, 3);

/** The Expo SDK in the app's node_modules, and its Expo Go on the simulator. */
function installExpo(dev: FakeDevice, sdk: number): void {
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
async function project(scenario: Partial<FakeScenario> = {}): Promise<FakeDevice> {
  const dev = await fakeDevice({ crash: 'never', stories, ...scenario });
  const device = { udid: '29B0C565-4251-4E2B-AC29-7354674E3C12', name: 'iPhone 18 Pro Max', state: 'Booted', isAvailable: true };
  fs.writeFileSync(
    path.join(dev.state, 'devices.json'),
    JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [device] } }),
  );
  installExpo(dev, 58);
  fs.writeFileSync(path.join(dev.app, '.gitignore'), 'node_modules\n.storydiff\n');
  fs.writeFileSync(path.join(dev.app, '.rnstorybook', 'main.ts'), '');
  const git = gitIn(dev.app);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return dev;
}

/** `storydiff HEAD` in the app; `args` come last, so they win over the ones here. */
function storydiff(dev: FakeDevice, args: string[], env: NodeJS.ProcessEnv = {}, onSpawn?: (child: ChildProcess) => void): Promise<Result> {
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

// A Mac without Xcode is enough: xcrun is the shim, and plutil comes with macOS.
describe('storydiff on a fake simulator', { concurrency: true, skip: process.platform !== 'darwin' }, () => {
  for (const { title, isStubborn } of [
    { title: 'on a signal', isStubborn: false },
    { title: 'when a second signal comes while the install is still stopping', isStubborn: true },
  ]) {
    it(`stops --base-install and what it started, and removes the base checkout: ${title}`, async () => {
      const dev = await project();
      const pidFile = path.join(dev.dir, 'install.pid');
      const install = path.join(dev.dir, 'install.mjs');
      fs.writeFileSync(
        install,
        `import fs from 'node:fs';
${isStubborn ? "process.on('SIGTERM', () => {});" : ''}
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setInterval(() => {}, 1000);`,
      );
      let isLeft = true;
      // The shell ends on the first signal, also when the install it started does not.
      const r = await storydiff(dev, ['--base-install', `"${process.execPath}" "${install}" && true`], {}, (child) => {
        const poll = setInterval(() => {
          if (!fs.existsSync(pidFile) || !fs.readFileSync(pidFile, 'utf8')) return; // not installing yet
          clearInterval(poll);
          const pid = Number(fs.readFileSync(pidFile, 'utf8'));
          child.once('exit', () => {
            isLeft = isRunning(pid);
            if (isLeft) process.kill(pid, 'SIGKILL'); // it holds the output open: the test would not end
          });
          child.kill('SIGTERM');
          if (isStubborn) setTimeout(() => child.kill('SIGTERM'), 500);
        }, 50);
        child.once('exit', () => clearInterval(poll));
      });
      assert.ok(fs.existsSync(pidFile), log(r));
      assert.equal(isLeft, false, 'the install is still running');
      assert.equal(r.status, 143, log(r));
      assert.equal(gitIn(dev.app)('worktree', 'list').stdout.trim().split('\n').length, 1);
    });
  }

  it("keeps Metro's log of a review whose capture failed: the error names it", async () => {
    const r = await storydiff(await project(), ['--review', '--start-command', 'echo no such bundle; exit 3']);
    assert.equal(r.status, 1, log(r));
    const file = /Metro's output is in (.*metro\.log)/.exec(r.stderr)?.[1];
    assert.ok(file, log(r));
    assert.match(fs.readFileSync(file, 'utf8'), /no such bundle/);
  });

  it('exits 143 on SIGTERM during a capture too', async () => {
    const dev = await project();
    const r = await storydiff(dev, [], {}, (child) => {
      const poll = setInterval(() => {
        if (!fs.existsSync(path.join(dev.state, 'selections'))) return; // not capturing yet
        clearInterval(poll);
        child.kill('SIGTERM');
      }, 50);
      child.once('exit', () => clearInterval(poll));
    });
    assert.equal(r.status, 143, log(r));
  });

  it('takes the base screenshots again when a setting that changes them did', async () => {
    const REUSED = /Reusing the cached screenshots/;
    const first = await project();
    fs.cpSync(path.join(first.app, '.rnstorybook'), path.join(first.app, 'other-storybook'), { recursive: true });
    gitIn(first.app)('add', 'other-storybook');
    gitIn(first.app)('commit', '-q', '-m', 'another Storybook');
    const library = path.join(first.dir, 'library');
    fs.mkdirSync(library);
    gitIn(library)('init', '-q', '-b', 'main');
    gitIn(library)('commit', '-q', '--allow-empty', '-m', 'library');
    gitIn(first.app)('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', library, 'library');
    gitIn(first.app)('commit', '-q', '-m', 'a submodule');
    gitIn(first.app)('submodule', '--quiet', 'deinit', '--force', 'library');
    const r = await storydiff(first, []);
    assert.equal(r.status, 0, log(r));
    assert.match(r.stdout, /0 changed · 0 added · 0 removed · 2 unchanged/);
    assert.doesNotMatch(r.stdout, REUSED);

    /** Another run with that cache at hand, on a device of its own. */
    const again = async (args: string[], env: NodeJS.ProcessEnv = {}, sdk = 58, change?: (app: string) => void): Promise<Result> => {
      const dev = await project();
      fs.rmSync(dev.app, { recursive: true });
      fs.cpSync(first.app, dev.app, { recursive: true });
      installExpo(dev, sdk);
      change?.(dev.app);
      const next = await storydiff(dev, args, env);
      assert.equal(next.status, 0, log(next));
      return next;
    };
    const runs: [string, string[], NodeJS.ProcessEnv?, number?, ((app: string) => void)?][] = [
      ['--no-a11y', ['--no-a11y']],
      ['--config-path', ['--config-path', 'other-storybook']],
      ['--start-command', ['--start-command', `${first.env.STORYDIFF_START_COMMAND} --clear`]],
      ['--ignore-story-names', ['--ignore-story-names', 'Nothing']],
      ['--base-install', ['--base-install', 'true']],
      ['STORYDIFF_SCREENSHOT_MASK', [], { STORYDIFF_SCREENSHOT_MASK: 'alpha' }],
      ['the Expo SDK', [], {}, 59],
      [
        'a submodule that is no longer empty',
        [],
        {},
        58,
        (app) => void gitIn(app)('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init'),
      ],
      ['another dependency', [], {}, 58, (app) => fs.writeFileSync(path.join(app, 'node_modules', '.package-lock.json'), '{}')],
    ];
    const [same, ...others] = await Promise.all([again([]), ...runs.map(([, ...run]) => again(...run))]);
    assert.match(same.stdout, REUSED);
    others.forEach((other, i) => assert.doesNotMatch(other.stdout, REUSED, runs[i]?.[0]));
  });

  it('keeps a screenshot of each unchanged story, unless --no-unchanged-screenshots', async () => {
    for (const [args, images] of [
      [[], stories.map((s) => ({ after: `${s.id}__light.after.webp` }))],
      [['--no-unchanged-screenshots'], stories.map(() => undefined)],
    ] as const) {
      const dev = await project();
      const r = await storydiff(dev, [...args]);
      assert.equal(r.status, 0, log(r));
      const report = JSON.parse(fs.readFileSync(path.join(dev.app, '.storydiff', 'out', 'report.json'), 'utf8')) as Report;
      assert.equal(report.totals.unchanged, stories.length);
      assert.deepEqual(
        report.items.map((i) => i.images),
        images,
      );
    }
  });

  it('keeps the results when the HTML report cannot be written, and names the flag that makes it smaller', async () => {
    for (const [args, isHinted] of [
      [[], true],
      [['--no-unchanged-screenshots'], false],
    ] as const) {
      const dev = await project();
      // What a report too large for one string does: html-report.ts throws.
      const broken = path.join(dev.dir, 'broken.mjs');
      fs.writeFileSync(broken, "if (process.argv[1].endsWith('html-report.ts')) throw new RangeError('Invalid string length');");
      const r = await storydiff(dev, ['--json', ...args], { NODE_OPTIONS: `--import ${broken}` });
      assert.equal(r.status, 1, log(r));
      assert.match(r.stderr, /Writing the HTML report failed/);
      assert.equal(r.stderr.includes('pass --no-unchanged-screenshots'), isHinted, r.stderr);
      const json = JSON.parse(r.stdout) as { report?: string; reportJson: string; totals: Report['totals']; warnings: string[] };
      assert.equal(json.report, undefined);
      assert.equal(json.totals.unchanged, stories.length);
      assert.ok(fs.existsSync(json.reportJson));
      assert.match(json.warnings.join(), /Writing the HTML report failed/);
    }
  });

  it('says that the stories it could not capture are not compared, and lists them', async () => {
    const gone = stories[1]?.id;
    assert.ok(gone);
    const r = await storydiff(await project({ goneAt: gone }), ['--json', '--fail-on-changes']);
    assert.equal(r.status, 1, log(r));
    assert.match(
      r.stderr,
      /Some stories could not be captured \(see above\): they are not compared, and are listed again below the totals\.\n/,
    );
    assert.match(r.stderr, /· 1 not captured\n\n! Not compared: 1 screenshot could not be taken\n {2}✗ Button › Primary \[light\]/);
    const { errors } = JSON.parse(r.stdout) as { errors: { key: string }[] };
    assert.deepEqual(
      errors.map((e) => e.key),
      [`${gone}__light`],
    );
  });
});

const AVD = 'Pixel_9_API_36';
const SERIAL = 'emulator-5556';
/** The emulator's settings before a run: one that storydiff changes and one it adds are in here, one is not. */
const SETTINGS = { window_animation_scale: '1.0', transition_animation_scale: '0.5', animator_duration_scale: '1', other: 'kept' };

const PHONE = 'R58M123';
const MODEL = 'SM-S931B';

/** A project, with an Android SDK of its own that has two virtual devices. `running`: the first one runs already. `phone`: one is connected. */
async function androidProject({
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
function assertPutBack(dev: AndroidProject, serials: string[]): void {
  assert.deepEqual(dev.serials(), serials);
  assert.deepEqual(JSON.parse(dev.read('settings.json')), SETTINGS);
  assert.match(dev.read('adb'), /command exit/, 'the status bar runs again');
  assert.equal(dev.read('demo-mode'), '');
  assert.deepEqual(dev.locks(), []);
}

/** Send `signal` to the CLI once `isTime`; when it never is, the run ends and the test says so. */
const signalWhen =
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
async function ends(pid: number): Promise<boolean> {
  const giveUpAt = Date.now() + 5000;
  while (isRunning(pid) && Date.now() < giveUpAt) await sleep(20);
  return !isRunning(pid);
}

describe('storydiff on a fake Android emulator', { concurrency: true, skip: process.platform === 'win32' }, () => {
  it('boots the virtual device without a window, captures both sides, and stops it', async (t) => {
    const dev = await androidProject({ hasSharedHelper: true });
    fs.writeFileSync(path.join(dev.state, 'appearance'), 'dark');
    const r = await storydiff(dev, ['--device', AVD, '--json', '--themes', 'light,dark']);
    assert.equal(r.status, 0, log(r));
    const json = JSON.parse(r.stdout) as { device: unknown; totals: unknown };
    assert.deepEqual(json.device, { name: AVD, os: 'Android 16', udid: 'emulator-5558', scale: 2.625 });
    assert.deepEqual(json.totals, { changed: 0, added: 0, removed: 0, unchanged: 4 });
    assert.match(dev.read('emulator-args'), /^-no-window .*-no-snapshot .*-avd Pixel_9_API_36$/);
    assert.match(dev.read('adb'), /settings put global window_animation_scale 0\n/);
    assert.equal(dev.read('adb').match(/command clock -e hhmm 0941\n/g)?.length, 2, 'pinned for each side');
    assert.match(dev.read('adb'), /am start .*__expo_disable_onboarding=1/);
    const reversed = [...dev.read('adb').matchAll(/reverse tcp:(\d+) tcp:\1\n/g)].map((m) => m[1]);
    assert.equal(reversed.length, 4, 'the channel and Metro, for each side');
    for (const port of reversed) assert.ok(dev.read('adb').includes(`reverse --remove tcp:${port}\n`), port);
    assert.equal(dev.read('appearance'), 'dark');
    assert.match(dev.read('adb'), /shell cmd uimode night yes\n.* shell sleep 2\n.* emu kill\n/, 'Android has saved its settings by then');
    assertPutBack(dev, []);
    assert.ok(await ends(Number(dev.read('emulator-pid'))));
    const helper = Number(dev.read('helper-pid'));
    t.after(() => isRunning(helper) && process.kill(helper));
    assert.ok(isRunning(helper), 'other emulators can be using it');
  });

  it('uses an emulator that runs, by name or serial, and leaves it running', async () => {
    const dev = await androidProject({ running: true });
    const first = await storydiff(dev, ['--device', SERIAL]);
    assert.equal(first.status, 0, log(first));
    assert.equal(dev.read('emulator-args'), '', 'none is started');
    assertPutBack(dev, [SERIAL]);

    const second = await storydiff(dev, ['--device', AVD]);
    assert.match(second.stdout, /Reusing the cached screenshots of \w+ /);
    fs.writeFileSync(path.join(dev.state, 'density'), '320');
    const other = await storydiff(dev, ['--device', AVD, '--json']);
    assert.doesNotMatch(other.stderr, /Reusing the cached/, 'another density is another screenshot');
    assert.equal((JSON.parse(other.stdout) as { device: { scale: number } }).device.scale, 2);
  });

  it('puts everything back when it is stopped during the boot, and during the capture', async () => {
    const booting = await androidProject({ boot: 'never' });
    const isBooting = (): boolean => booting.read('adb').includes('sys.boot_completed');
    const r = await storydiff(booting, ['--device', AVD], {}, signalWhen(isBooting, 'SIGINT'));
    assert.equal(r.status, 130, log(r));
    assert.deepEqual([booting.serials(), booting.locks()], [[], []]);
    assert.ok(await ends(Number(booting.read('emulator-pid'))));

    const capturing = await androidProject();
    const isCapturing = (): boolean => capturing.read('selections') !== '';
    const s = await storydiff(capturing, ['--device', AVD], {}, signalWhen(isCapturing, 'SIGTERM'));
    assert.equal(s.status, 143, log(s));
    assertPutBack(capturing, []);
  });

  it('puts everything back when a second Ctrl+C reaches the commands that do it', async () => {
    const dev = await androidProject();
    const isCapturing = (): boolean => dev.read('selections') !== '';
    const isPuttingBack = (): boolean => dev.read('adb').includes('command exit');
    const r = await storydiff(dev, ['--device', AVD], {}, (child) => {
      const group = { kill: (signal: NodeJS.Signals) => process.kill(-child.pid!, signal) };
      signalWhen(isCapturing, 'SIGINT')(child, group);
      signalWhen(isPuttingBack, 'SIGINT')(child, group);
    });
    assert.equal(r.status, 130, log(r));
    assertPutBack(dev, []);
  });

  it('stops waiting for the status bar of an emulator that goes on running', async () => {
    const dev = await androidProject({ running: true, hasNoStatusBar: true });
    const isPinning = (): boolean => dev.read('pinning-pid') !== '';
    const r = await storydiff(dev, ['--device', AVD], {}, signalWhen(isPinning, 'SIGTERM'));
    assert.equal(r.status, 143, log(r));
    assert.ok(await ends(Number(dev.read('pinning-pid'))), 'or it turns demo mode on again');
    assertPutBack(dev, [SERIAL]);
  });

  it('keeps the crash log of Expo Go when the capture fails, and of no other app', async () => {
    const dev = await androidProject({ running: true });
    const line = (pid: number, text: string): string => `12-23 22:42:05.088  ${pid}  ${pid} E AndroidRuntime: ${text}\n`;
    const ours = line(41, 'FATAL EXCEPTION: main') + line(41, 'Process: host.exp.exponent, PID: 41');
    fs.writeFileSync(path.join(dev.state, 'crashes'), line(7, 'Process: com.bank.app, PID: 7') + ours);
    const r = await storydiff(dev, ['--device', AVD, '--start-command', 'exit 1']);
    assert.equal(r.status, 1, log(r));
    const [saved] = fs.globSync('.storydiff/**/crash-logcat.txt', { cwd: dev.app });
    assert.equal(`${fs.readFileSync(path.join(dev.app, saved ?? ''), 'utf8')}\n`, ours);
    assert.match(dev.read('adb'), /logcat -d -b crash -T \d{10}\.\d{3}\n/, 'no crash of an earlier day');
  });

  it('does not compare or keep screenshots that lost the pinned status bar', async () => {
    const dev = await androidProject({ losesStatusBar: true });
    const r = await storydiff(dev, ['--device', AVD]);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /Android restarted the status bar of Pixel_9_API_36 during the capture/);
    assert.ok(!fs.existsSync(path.join(dev.app, '.storydiff', 'cache')));
    assertPutBack(dev, []);
  });

  it('refuses an Android that is too old to say whether its status bar is pinned', async () => {
    const dev = await androidProject({ running: true });
    fs.writeFileSync(path.join(dev.state, 'api'), '30');
    const r = await storydiff(dev, ['--device', AVD]);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /Pixel_9_API_36 has Android 11\. storydiff needs Android 12 or newer/);
    assert.deepEqual([JSON.parse(dev.read('settings.json')), dev.locks()], [SETTINGS, []]);
  });

  it("says why the emulator did not start, in the emulator's words", async () => {
    const dev = await androidProject({ boot: 'fails' });
    const r = await storydiff(dev, ['--device', AVD]);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /The emulator Pixel_9_API_36 did not start: FATAL +\| Not enough space to create userdata partition\./);
    assert.deepEqual(dev.locks(), []);
  });

  it('is refused while another run has the emulator', async () => {
    const dev = await androidProject();
    const temp = path.join(dev.dir, 'tmp');
    fs.mkdirSync(temp);
    // This process is the other run.
    fs.writeFileSync(
      path.join(temp, `storydiff-emulator-${AVD}.${process.pid}.lock`),
      JSON.stringify({ started: new Date().toISOString() }),
    );
    const r = await storydiff(dev, ['--device', AVD]);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, new RegExp(`The emulator ${AVD} is in use by another storydiff run \\(pid ${process.pid}, `));
    assert.deepEqual([dev.read('emulator-args'), dev.locks().length], ['', 1]);
  });

  it('lists iPhones and virtual devices for a name that is neither, and says where the SDK should be', async () => {
    const dev = await androidProject();
    const r = await storydiff(dev, ['--device', 'Pixel 1']);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /The Android virtual devices here \(also for --device\):\n {2}Pixel_9_API_36\n {2}Tablet\n/);
    assert.match(r.stderr, process.platform === 'darwin' ? /The iPhones here:\n {2}iPhone 18 Pro Max/ : /needs macOS with Xcode/);

    const os = await storydiff(dev, ['--device', AVD, '--os', '26']);
    assert.match(os.stderr, /--os chooses an iOS version, and Pixel_9_API_36 is an Android device/);

    const none = await storydiff(dev, ['--device', AVD], { ANDROID_HOME: path.join(dev.dir, 'nothing') });
    assert.equal(none.status, 1, log(none));
    assert.match(none.stderr, /There is no Android SDK in .*nothing\. Install Android Studio, or set ANDROID_HOME/);
    fs.rmSync(path.join(dev.sdk, 'emulator'), { recursive: true });
    const half = await storydiff(dev, ['--device', AVD]);
    assert.match(half.stderr, /has no emulator\. Install "Android Emulator"/);
  });
});

describe('storydiff on a fake Android phone', { concurrency: true, skip: process.platform === 'win32' }, () => {
  it('captures both sides, and keeps the data of Expo Go and the settings', async () => {
    const dev = await androidProject({ running: true, phone: true });
    const r = await storydiff(dev, ['--device', PHONE, '--json']);
    assert.equal(r.status, 0, log(r));
    const json = JSON.parse(r.stdout) as { device: unknown; totals: unknown };
    assert.deepEqual(json.device, { name: MODEL, os: 'Android 16', udid: PHONE, scale: 2.625 });
    assert.deepEqual(json.totals, { changed: 0, added: 0, removed: 0, unchanged: stories.length });
    assert.match(r.stderr, /Changing the screen settings of SM-S931B until the end of the run\. Keep it connected, and do not use it\./);
    assert.doesNotMatch(dev.read('adb'), /pm clear|pm grant|uninstall|emu kill/);
    assert.match(dev.read('adb'), /am force-stop host\.exp\.exponent/);
    const manifests = dev
      .read('manifests')
      .trim()
      .split('\n')
      .map((text) => JSON.parse(text) as Record<string, Record<string, string>>);
    for (const names of [manifests.map((m) => m.launchAsset?.key), manifests.map((m) => m.extra?.scopeKey)]) {
      assert.deepEqual(
        [names.length, new Set([...names, 'bundle', '@anonymous/app']).size],
        [2, 4],
        'a bundle and a storage for each side',
      );
    }
    assertPutBack(dev, [PHONE, SERIAL]);
  });

  it('takes the base again when its Expo Go was updated, or its language or wallpaper changed', async () => {
    const dev = await androidProject({ phone: true });
    const isReused = async (): Promise<boolean> => {
      const r = await storydiff(dev, ['--device', PHONE]);
      assert.equal(r.status, 0, log(r));
      return /Reusing the cached/.test(r.stdout);
    };
    assert.deepEqual([await isReused(), await isReused()], [false, true]);
    for (const [name, text] of [
      ['expo-go', '58.0.12'],
      ['settings.json', JSON.stringify({ ...SETTINGS, system_locales: 'cs-CZ' })],
      ['accent', '#ff6076ac'],
    ] as const) {
      fs.writeFileSync(path.join(dev.state, name), text);
      assert.equal(await isReused(), false, name);
    }
  });

  it('is put back when the run is stopped, with the ports it was given', async () => {
    const dev = await androidProject({ phone: true });
    const r = await storydiff(
      dev,
      ['--device', PHONE],
      {},
      signalWhen(() => dev.read('selections') !== '', 'SIGINT'),
    );
    assert.equal(r.status, 130, log(r));
    const ports = [...dev.read('adb').matchAll(/ reverse tcp:(\d+) /g)].map((m) => m[1]);
    assert.equal(ports.length, 3, 'the channel, Metro and the manifest');
    for (const port of ports) assert.ok(dev.read('adb').includes(`reverse --remove tcp:${port}\n`), port);
    assertPutBack(dev, [PHONE]);
  });

  it('is refused when it has not allowed USB debugging, or has no power', async () => {
    const dev = await androidProject();
    fs.writeFileSync(path.join(dev.state, 'unusable'), `${PHONE}\tunauthorized\n`);
    const r = await storydiff(dev, ['--device', PHONE]);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /^storydiff: R58M123 is connected, but adb cannot use it \(unauthorized\)\. Unlock it, allow USB debugging/m);

    const s = await storydiff(await androidProject({ phone: true, hasNoPower: true }), ['--device', PHONE]);
    assert.equal(s.status, 1, log(s));
    assert.match(s.stderr, /SM-S931B has no power, so its screen would turn off/);
  });

  it('is refused when its lock screen would be in the screenshots, or when it has another Expo Go', async () => {
    const locked = await androidProject({ phone: true, isLocked: true });
    const r = await storydiff(locked, ['--device', PHONE]);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /SM-S931B is locked, and its lock screen covers the stories\. Unlock it/);
    assertPutBack(locked, [PHONE]);

    const old = await androidProject({ phone: true });
    fs.writeFileSync(path.join(old.state, 'expo-go'), '57.0.1');
    const s = await storydiff(old, ['--device', PHONE]);
    assert.equal(s.status, 1, log(s));
    assert.match(s.stderr, /The phone has Expo Go 57\.0\.1, .* storydiff does not replace it, because that deletes its data/);
    assert.equal(old.read('expo-go'), '57.0.1');
    assertPutBack(old, [PHONE]);
  });
});

/** Make the project an iOS or an Android app with `files`, whose story is not as in the last commit. */
function becomeApp(dev: FakeDevice, files: Record<string, string>): void {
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
const buildsOf = (dev: FakeDevice): [folder: string, args: string][] =>
  fs
    .readFileSync(path.join(dev.state, 'builds'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => [line.slice(0, line.indexOf(' ')), line.slice(line.indexOf(' ') + 1)]);
type AppResult = { platform: string; device: { name: string }; totals: unknown; accessibility: { checked: boolean; reason: string } };

describe('storydiff on an iOS app', { concurrency: true, skip: process.platform !== 'darwin' }, () => {
  const IOS_APP = { 'App.xcodeproj/project.pbxproj': '', 'App/Stories.swift': 'import Storydiff\n' };

  it('tests the app of each side, in build folders of their own, and keeps the base', async () => {
    const dev = await project();
    becomeApp(dev, IOS_APP);
    const r = await storydiff(dev, ['--json', '--test', 'AppTests/Stories']);
    assert.equal(r.status, 0, log(r));
    const json = JSON.parse(r.stdout) as AppResult;
    assert.deepEqual([json.platform, json.device.name], ['ios', 'iPhone 18 Pro Max']);
    assert.deepEqual(json.totals, { changed: 1, added: 0, removed: 0, unchanged: 0 });
    assert.deepEqual(json.accessibility, { checked: false, reason: 'Accessibility is checked only for web and React Native stories.' });
    const [head, base] = buildsOf(dev);
    assert.equal(head?.[0], fs.realpathSync(dev.app));
    assert.match(base?.[0] ?? '', /storydiff-base-/);
    const products = [head, base].map((build) => {
      assert.match(build?.[1] ?? '', /^test -project App\.xcodeproj -scheme App .*id=29B0C565\S+ -only-testing:AppTests\/Stories /);
      return /-derivedDataPath (\S+)/.exec(build?.[1] ?? '')?.[1];
    });
    assert.equal(products[0], path.join(fs.realpathSync(dev.app), '.storydiff', 'DerivedData'));
    assert.match(products[1] ?? '', /\.storydiff\/run-[^/]+\/DerivedData$/);
    assert.ok(!fs.existsSync(path.join(dev.state, 'launches')), 'Expo Go is not used');

    assert.match((await storydiff(dev, ['--test', 'AppTests/Stories'])).stdout, /Reusing the cached screenshots/);
    const other = await storydiff(dev, ['--test', 'AppTests/Stories', '--scheme', 'App Dev']);
    assert.doesNotMatch(other.stdout, /Reusing the cached/);
    assert.match(buildsOf(dev).at(-1)?.[1] ?? '', /-scheme App Dev /);
  });

  it('says where the logs are when a build fails, and what the base can be missing', async () => {
    const dev = await project();
    becomeApp(dev, IOS_APP);
    gitIn(dev.app)('rm', '-q', '--cached', 'shot.png');
    gitIn(dev.app)('commit', '-q', '-m', 'a file that only this machine has');
    const r = await storydiff(dev, []);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /! \w+ has only the files that are committed\. .*pass --base-install/);
    const logs = /Capturing \w+ on the device failed \(see above\)\. The logs are in (.*)/.exec(r.stderr)?.[1];
    assert.match(fs.readFileSync(path.join(logs ?? '', 'xcodebuild.log'), 'utf8'), /no such file or directory.*shot\.png/);
    const installed = await storydiff(dev, ['--base-install', `cp "${dev.app}/shot.png" .`]);
    assert.equal(installed.status, 0, log(installed));
    assert.match(installed.stdout, /0 changed · 0 added · 0 removed · 1 unchanged/);
  });

  it('says that no story is missing when only another test failed', async () => {
    const dev = await project({ hasFailingTest: true });
    becomeApp(dev, IOS_APP);
    const r = await storydiff(dev, []);
    assert.equal(r.status, 0, log(r));
    assert.match(r.stderr, /All stories were captured, but the test run failed .* with --test\./);
    assert.match(r.stderr, /The capture of \w+ failed in part: its screenshots are used for this run only, not cached/);
    assert.doesNotMatch(r.stderr, /could not be captured/);
  });

  it('says what an app without stories needs', async () => {
    const dev = await project();
    becomeApp(dev, { ...IOS_APP, 'App/Stories.swift': 'import SwiftUI\n' });
    const r = await storydiff(dev, []);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /There are no stories to compare .*tree\/main\/actions\/ios/);
  });
});

describe('storydiff on an Android app', { concurrency: true, skip: process.platform === 'win32' }, () => {
  const ANDROID_APP = { gradlew: fake('gradlew'), 'app/src/Stories.kt': 'import dev.storydiff.Story\n', '.gitignore': 'build\n' };

  it('tests the app of each side on an emulator, over the app that is there', async () => {
    const dev = await androidProject({ running: true });
    becomeApp(dev, ANDROID_APP);
    const r = await storydiff(dev, ['--json']);
    assert.equal(r.status, 0, log(r));
    const json = JSON.parse(r.stdout) as AppResult;
    assert.deepEqual([json.platform, json.device.name], ['android', AVD]);
    assert.deepEqual(json.totals, { changed: 1, added: 0, removed: 0, unchanged: 0 });
    assert.match(r.stderr, /Using the Android emulator Pixel_9_API_36/);
    assert.deepEqual(
      buildsOf(dev).map(([, args]) => args),
      Array.from({ length: 2 }, () => ':app:assembleDebug :app:assembleDebugAndroidTest --console=plain'),
    );
    assert.doesNotMatch(dev.read('adb'), /uninstall|expo/, 'the data of the app stays');
    assertPutBack(dev, [SERIAL]);

    const clean = await storydiff(dev, ['--no-cache'], { STORYDIFF_KEEP_APP: 'false' });
    assert.equal(clean.status, 0, log(clean));
    assert.equal(dev.read('adb').match(/^uninstall com\.app$/gm)?.length, 2, 'before each side, when asked for');
    assert.doesNotMatch(dev.read('adb'), /logcat -c/, 'the log of the other apps');
  });

  it('does not take the screenshots of one side for those of the other, whose app crashed', async () => {
    const dev = await androidProject({ running: true });
    becomeApp(dev, ANDROID_APP);
    const shot = path.join(dev.app, 'shot.png');
    const works = fs.readFileSync(shot);
    fs.writeFileSync(shot, '');
    gitIn(dev.app)('commit', '-q', '-am', 'crashes');
    fs.writeFileSync(shot, works);
    const r = await storydiff(dev, []);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /wrote no manifest\.json[\s\S]*Capturing \w+ on the device failed/);
  });

  it('stops the app when it is stopped during the test, which would go on in the device', async () => {
    const dev = await androidProject({ running: true, hasEndlessTest: true });
    becomeApp(dev, ANDROID_APP);
    const isTesting = (): boolean => dev.read('adb').includes("'am' 'instrument'");
    const r = await storydiff(dev, [], {}, signalWhen(isTesting, 'SIGINT'));
    assert.equal(r.status, 130, log(r));
    assert.match(dev.read('adb'), /^shell am force-stop com\.app$/m);
    assertPutBack(dev, [SERIAL]);
  });

  it('names the virtual devices for one that is not there', async () => {
    const dev = await androidProject();
    becomeApp(dev, ANDROID_APP);
    const r = await storydiff(dev, ['--device', 'iPhone 18 Pro Max']);
    assert.equal(r.status, 1, log(r));
    assert.match(
      r.stderr,
      /No Android virtual device is named "iPhone 18 Pro Max"\.\nThe Android virtual devices here .*\n {2}Pixel_9_API_36\n/,
    );
  });
});

// These change this process's environment: one after another.
describe('the Android side of the choice and of Expo Go', { skip: process.platform === 'win32' }, () => {
  /** Run `use` with the environment of the project's fake SDK. */
  async function inside<T>(dev: AndroidProject, use: () => Promise<T>): Promise<T> {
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

  it('takes an Android emulator by default only where there are no iPhones: the one that runs, else the first', async () => {
    const dev = await androidProject();
    const first = await inside(dev, () => runEffect(chooseDevice({}, 'linux')));
    assert.deepEqual(first.device, { platform: 'android', name: AVD, phone: undefined });
    assert.match(first.warning ?? '', /Using the Android emulator Pixel_9_API_36\. Choose one with --device/);
    fs.mkdirSync(path.join(dev.state, 'running'));
    fs.writeFileSync(path.join(dev.state, 'running', SERIAL), 'Tablet');
    assert.equal((await inside(dev, () => runEffect(chooseDevice({}, 'win32')))).device.name, 'Tablet');
    if (process.platform === 'darwin') assert.equal((await inside(dev, () => runEffect(chooseDevice({})))).device.platform, 'ios');
    fs.rmSync(path.join(dev.state, 'running'), { recursive: true });
    fs.writeFileSync(path.join(dev.state, 'avds'), '');
    await assert.rejects(
      inside(dev, () => runEffect(chooseDevice({}, 'linux'))),
      /No Android virtual device exists/,
    );
  });

  it('takes a phone only when it is named, by its serial', async () => {
    const dev = await androidProject({ phone: true });
    fs.writeFileSync(path.join(dev.state, 'avds'), '');
    await assert.rejects(
      inside(dev, () => runEffect(chooseDevice({}, 'linux'))),
      /No Android virtual device exists.*\nThe Android phones here \(--device takes the serial\):\n {2}R58M123 \(SM-S931B\)$/,
    );
    await assert.rejects(inside(dev, () => runEffect(chooseDevice({ device: MODEL }, 'linux'))));
    fs.rmSync(path.join(dev.sdk, 'emulator'), { recursive: true });
    const { device } = await inside(dev, () => runEffect(chooseDevice({ device: PHONE }, 'linux')));
    assert.deepEqual(device, { platform: 'android', name: MODEL, phone: PHONE });
  });

  it('installs the Expo Go of the Expo SDK over another one, and only then', async (t) => {
    const dev = await androidProject({ running: true });
    const asked: string[] = [];
    const url = 'https://example.com/Expo-Go-59.0.2.apk';
    t.mock.method(globalThis, 'fetch', (from: URL) => {
      asked.push(from.href);
      return Promise.resolve(
        from.href === url ? new Response('59.0.2') : Response.json({ data: { sdkVersions: { '59.0.0': { androidClientUrl: url } } } }),
      );
    });
    const ensure = (): Promise<string | undefined> =>
      inside(dev, () =>
        runEffect(
          ensureExpoGoOnAndroid({
            adb: path.join(dev.sdk, 'platform-tools', 'adb'),
            serial: SERIAL,
            isPhone: false,
            appDir: dev.app,
            log: () => {},
          }),
        ),
      );
    await ensure();
    assert.deepEqual([asked, dev.read('expo-go')], [[], '58.0.7'], 'nothing is downloaded for the same SDK');
    installExpo(dev, 59);
    await ensure();
    assert.deepEqual([asked.at(-1), dev.read('expo-go')], [url, '59.0.2']);
    assert.match(dev.read('adb'), /uninstall host\.exp\.exponent\n.*install -g /);
    installExpo(dev, 60);
    await assert.rejects(ensure(), /There is no Expo Go for Expo SDK 60/);
    t.mock.method(globalThis, 'fetch', () => Promise.reject(new DOMException('No answer', 'TimeoutError')));
    await assert.rejects(ensure(), /could not be downloaded \(No answer\)/, 'the address is waited for for 30 s, not 10 minutes');
  });

  it('does not use an Expo Go whose developer menu would cover the stories', async (t) => {
    const dev = await androidProject({ running: true });
    const url = 'https://example.com/Expo-Go-58.0.10.apk';
    t.mock.method(globalThis, 'fetch', (from: URL) =>
      Promise.resolve(
        from.href === url ? new Response('58.0.10') : Response.json({ data: { sdkVersions: { '58.0.0': { androidClientUrl: url } } } }),
      ),
    );
    const ensure = (): Promise<string | undefined> =>
      inside(dev, () =>
        runEffect(
          ensureExpoGoOnAndroid({
            adb: path.join(dev.sdk, 'platform-tools', 'adb'),
            serial: SERIAL,
            isPhone: false,
            appDir: dev.app,
            log: () => {},
          }),
        ),
      );
    fs.writeFileSync(path.join(dev.state, 'expo-go'), '58.0.2');
    await ensure();
    assert.equal(dev.read('expo-go'), '58.0.10');
    installExpo(dev, 57);
    await assert.rejects(ensure(), /Expo SDK 57, .* developer menu over every story\. An Android device needs Expo SDK 58 or newer/);
  });
});
