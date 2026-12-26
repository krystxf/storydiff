/* oxlint-disable typescript/no-unsafe-type-assertion */
// The CLI on the stories of a React Native app, on a fake Android emulator (fake-device.ts): starting
// it or using the one that runs, taking turns with other runs, and putting back what the run changed.

import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import type { JsonResult } from '../src/run-result.ts';
import { androidProject, assertPutBack, AVD, ends, log, png, SERIAL, SETTINGS, signalWhen, stories, storydiff } from './fake-device.ts';
import { gitIn, isRunning, type Result } from './helpers.ts';

const WAITS = /Another storydiff run \(pid \d+\) is taking screenshots of this app: waiting for that/;
/** Metro writes this file of the user's app in each run. */
const REQUIRES = '.rnstorybook/storybook.requires.ts';
function commitRequires(app: string): void {
  fs.writeFileSync(path.join(app, REQUIRES), '// committed');
  gitIn(app)('add', REQUIRES);
  gitIn(app)('commit', '-q', '-m', 'requires');
}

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
    const json = JSON.parse(r.stdout) as JsonResult;
    assert.deepEqual(json.devices, [{ name: AVD, os: 'Android 16', udid: 'emulator-5558', scale: 2.625 }]);
    assert.deepEqual(json.totals, { changed: 0, added: 0, removed: 0, unchanged: 4 });
    assert.match(dev.read('emulator-args'), /^-no-window .*-no-snapshot .*-avd Pixel_9_API_36$/);
    assert.match(dev.read('adb'), /settings put global window_animation_scale 0\n/);
    assert.equal(dev.read('adb').match(/command clock -e hhmm 0941\n/g)?.length, 2, 'pinned for each side');
    assert.match(dev.read('adb'), /send-disable-flag home recents\n[^]*send-disable-flag none\n/, 'without the gesture bar');
    assert.match(dev.read('adb'), /am start .*__expo_disable_onboarding=1/);
    const reversed = [...dev.read('adb').matchAll(/reverse tcp:(\d+) tcp:\1\n/g)].map((m) => m[1]);
    assert.equal(reversed.length, 4, 'the channel and Metro, for each side');
    for (const port of reversed) assert.ok(dev.read('adb').includes(`reverse --remove tcp:${port}\n`), port);
    assert.equal(dev.read('appearance'), 'dark');
    assert.match(dev.read('adb'), /shell cmd uimode night yes\n.* shell sleep 2\n.* emu kill\n/, 'Android has saved its settings by then');
    assertPutBack(dev, []);
    assert.ok(!fs.existsSync(path.join(dev.app, REQUIRES)), 'there was none before');
    assert.ok(await ends(Number(dev.read('emulator-pid'))));
    const helper = Number(dev.read('helper-pid'));
    t.after(() => isRunning(helper) && process.kill(helper));
    assert.ok(isRunning(helper), 'other emulators can be using it');
  });

  it('uses an emulator that runs, by name or serial, and leaves it running', async () => {
    const dev = await androidProject({ running: true });
    commitRequires(dev.app);
    const first = await storydiff(dev, ['--device', SERIAL]);
    assert.equal(first.status, 0, log(first));
    assert.equal(gitIn(dev.app)('status', '--porcelain').stdout, '');
    assert.equal(dev.read('emulator-args'), '', 'none is started');
    assertPutBack(dev, [SERIAL]);

    const second = await storydiff(dev, ['--device', AVD]);
    assert.match(second.stdout, /Reusing the cached screenshots of \w+ /);
    fs.writeFileSync(path.join(dev.state, 'density'), '320');
    const other = await storydiff(dev, ['--device', AVD, '--json']);
    assert.doesNotMatch(other.stderr, /Reusing the cached/, 'another density is another screenshot');
    assert.equal((JSON.parse(other.stdout) as JsonResult).devices?.[0]?.scale, 2);
  });

  it('captures the stories on several devices, one after the other, from one checkout of the base', async () => {
    const dev = await androidProject();
    const run = () => storydiff(dev, ['--device', `Tablet, ${AVD}`, '--json']);
    const first = await run();
    assert.equal(first.status, 0, log(first));
    assert.equal(first.stderr.match(/▸ Checking out /g)?.length, 1);
    assertPutBack(dev, []);

    fs.copyFileSync(path.join(dev.frames, 'crash.png'), path.join(dev.frames, `${stories[0]?.id}__light.png`));
    const second = await run();
    assert.equal(second.stderr.match(/Reusing the cached screenshots/g)?.length, 2, log(second));
    const { devices, totals, changes } = JSON.parse(second.stdout) as JsonResult;
    assert.deepEqual(
      devices?.map(({ name }) => name),
      ['Tablet', AVD],
    );
    assert.deepEqual(totals, { changed: 2, added: 0, removed: 0, unchanged: 2 });
    assert.deepEqual(
      changes.map(({ key, device }) => [key, device]),
      [AVD, 'Tablet'].map((name) => [`${stories[0]?.id}__${name}__light`, name]),
    );
    assert.ok(changes.every(({ images }) => images.after && fs.existsSync(images.after)));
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
    commitRequires(capturing.app);
    const isCapturing = (): boolean => capturing.read('selections') !== '';
    const s = await storydiff(capturing, ['--device', AVD], {}, signalWhen(isCapturing, 'SIGTERM'));
    assert.equal(s.status, 143, log(s));
    assertPutBack(capturing, []);
    assert.equal(gitIn(capturing.app)('status', '--porcelain').stdout, '');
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

  it('says what adb says when the emulator is gone before its status bar is pinned', async () => {
    const r = await storydiff(await androidProject({ running: true, isGone: true }), ['--device', AVD]);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /adb: device offline/);
    assert.doesNotMatch(r.stderr, /status bar/);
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
