/* oxlint-disable typescript/no-unsafe-type-assertion */
// The CLI on the stories of a React Native app and of an Android app, on a fake Android emulator
// or phone (fake-device.ts), and what it does there before a capture: choosing the device and installing Expo Go.

import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { chooseDevice } from '../src/native/device.ts';
import { ensureExpoGoOnAndroid } from '../src/native/expo-go.ts';
import { becomeApp, buildsOf, fake, installExpo, log, png, project, stories, storydiff, type AppResult } from './fake-device.ts';
import type { FakeScenario } from './fixture/fake-expo.ts';
import { descendants, gitIn, isRunning, runEffect, type Result } from './helpers.ts';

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

const WAITS = /Another storydiff run \(pid \d+\) is taking screenshots of this app: waiting for that/;
/** A project, and a second device to run it on, whose screen shows something else. */
async function twoDevices() {
  const [dev, other] = [await androidProject(), await androidProject()];
  for (const { id } of stories) fs.writeFileSync(path.join(other.frames, `${id}__light.png`), png([0, 90, 0]));
  const runOnOther = (): Promise<Result> => storydiff({ ...other, dir: dev.dir, app: dev.app }, ['--device', 'Tablet']);
  return { dev, other, runOnOther };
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

  it('waits for a run on another device in the same folder, and compares only its own screenshots', async () => {
    const { dev, other, runOnOther } = await twoDevices();
    const runs = await Promise.all([storydiff(dev, ['--device', AVD]), runOnOther()]);
    for (const r of runs) {
      assert.equal(r.status, 0, log(r));
      assert.match(r.stdout, /0 changed · 0 added · 0 removed · 2 unchanged/);
    }
    assert.equal(runs.filter((r) => WAITS.test(r.stdout)).length, 1, runs.map(log).join('\n'));
    for (const device of [dev, other]) assert.deepEqual(device.serials(), []);
  });

  it('looks after the wait, not before it, at what the cached screenshots depend on', { timeout: 300_000 }, async () => {
    const dev = await androidProject();
    const installed = path.join(dev.app, 'node_modules', '.package-lock.json');
    fs.writeFileSync(installed, 'one');
    let hasEnded = false;
    const first = storydiff(dev, ['--device', AVD]).finally(() => (hasEnded = true));
    while (!hasEnded && dev.read('selections') === '') await sleep(20);
    const second = await storydiff(dev, ['--device', AVD], {}, (child) => {
      child.stdout?.on('data', (d: Buffer) => WAITS.test(String(d)) && fs.writeFileSync(installed, 'two'));
    });
    assert.equal((await first).status, 0, log(await first));
    assert.match(second.stdout, WAITS);
    assert.doesNotMatch(second.stdout, /Reusing the cached/, 'the packages are others by now');
  });

  // With a limit: it would wait for half an hour.
  it('does not wait for a run in the same folder whose review waits for a person', { timeout: 300_000 }, async (t) => {
    const { dev, runOnOther } = await twoDevices();
    const frame = path.join(dev.frames, `${stories[0]?.id}__light.png`);
    // The base looks different: its install changes what the device shows.
    const install = `cp "${path.join(dev.frames, 'crash.png')}" "${frame}"`;
    const reviewing = await new Promise<ChildProcess>((resolve, reject) => {
      const env = { STORYDIFF_STATE_DIR: path.join(dev.dir, 'approvals') };
      void storydiff(dev, ['--device', AVD, '--review', '--base-install', install], env, (child) => {
        let printed = '';
        child.stdout?.on('data', (d: Buffer) => {
          printed += d;
          if (/http:\/\/127\.0\.0\.1:/.test(printed)) resolve(child);
        });
      }).then((r) => reject(new Error(`the review has ended\n${log(r)}`)));
    });
    t.after(() => reviewing.kill());
    const r = await runOnOther();
    assert.equal(r.status, 0, log(r));
    assert.doesNotMatch(r.stdout, WAITS);
    assert.equal(reviewing.exitCode, null, 'the review still waits');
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
    assert.match(dev.read('adb'), /logcat -d -b crash -T 169999\d{4}\.\d{3}\n/, 'no crash of an earlier day, by the clock of the device');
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
    assert.match(
      r.stderr,
      /If storydiff is killed .*\n {2}\S+\/platform-tools\/adb -s R\w+ shell "am broadcast .*; cmd uimode night \w+"\n/,
    );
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
    assert.equal((await storydiff(dev, ['--no-cache'], { STORYDIFF_KEEP_APP: '1' })).status, 0);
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

  it('ends the capture of a run that was killed, which would go on using the device, of React Native stories too', async (t) => {
    const app = await androidProject({ phone: true, hasEndlessTest: true });
    becomeApp(app, ANDROID_APP);
    for (const [dev, begun, ...args] of [
      [app, "'am' 'instrument'"],
      [await androidProject({ phone: true }), 'am force-stop', '--start-command', 'sleep 60'], // Metro is never ready
    ] as const) {
      const started = await new Promise<number[]>((resolve) => {
        const kill = (child: ChildProcess) => (signal: NodeJS.Signals) => {
          resolve(descendants(child.pid!));
          child.kill(signal);
        };
        void storydiff(dev, ['--device', PHONE, ...args], {}, (child) =>
          signalWhen(() => dev.read('adb').includes(begun), 'SIGKILL')(child, { kill: kill(child) }),
        ).then(() => resolve([]));
      });
      t.after(() => started.filter(isRunning).forEach((pid) => process.kill(pid, 'SIGKILL')));
      assert.ok(started.length > 0, 'it was not killed during the capture');
      for (const pid of started) assert.ok(await ends(pid), begun);
    }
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
