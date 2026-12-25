/* oxlint-disable typescript/no-unsafe-assignment */
// The React Native capture script (actions/react-native/scripts/capture.ts) for one pass, against a
// fake Expo app on a fake simulator (fake-device.ts). The CLI around it is in native-ios.test.ts and
// the native-android-*.test.ts files.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { captureNative, nativeCaptureFailure, nativeOptions } from '../src/native/run.ts';
import { fakeDevice, log, runNode, story, STORIES, type FakeDevice, type Scenario } from './fake-device.ts';
import { isRunning, runEffect, type Result } from './helpers.ts';

const capture = path.resolve(import.meta.dirname, '../../../actions/react-native/scripts/capture.ts');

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
      assert.doesNotMatch(r.stderr, /starting it again/, 'the capture opens the app itself here');
      assert.equal(r.manifest, null);
    }
  });

  it('starts a start command again that quit because the device was too slow to open the app', async () => {
    const dev = await fakeDevice({ crash: 'never' });
    const slow = `echo x >> starts; [ $(wc -l < starts) -gt 2 ] || { echo Operation timed out; exit 1; }`;
    const start = `${slow}; xcrun simctl openurl FAKE-UDID exp://app; exec ${dev.env.STORYDIFF_START_COMMAND}`;
    const r = await runNode({
      args: captureArgs(dev, 'light'),
      cwd: dev.dir,
      env: { ...dev.env, STORYDIFF_APP_URL: '', STORYDIFF_START_COMMAND: start },
    });
    assert.equal(r.status, 0, log(r));
    assert.equal(r.stderr.match(/^Operation timed out$/gm)?.length, 2, r.stderr);
    assert.ok(fs.existsSync(path.join(dev.out, 'manifest.json')));

    const broken = { STORYDIFF_APP_URL: '', STORYDIFF_START_COMMAND: 'echo x >> starts; exit 3' };
    fs.rmSync(path.join(dev.app, 'starts'));
    assert.equal((await runNode({ args: captureArgs(dev, 'light'), cwd: dev.dir, env: { ...dev.env, ...broken } })).status, 1);
    assert.equal(fs.readFileSync(path.join(dev.app, 'starts'), 'utf8'), 'x\n'.repeat(3), 'not for ever');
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
