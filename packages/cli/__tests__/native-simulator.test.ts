// Preparing and putting back the iPhone simulator (src/native/simulator.ts), with a fake
// `xcrun simctl`: no simulator needed.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, describe, it, mock, type TestContext } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Scope from 'effect/Scope';
import * as TestClock from 'effect/testing/TestClock';

import { takeLock, type LockHeld } from '../src/lock.ts';
import { iosSimulators, runtimeName, STATUS_BAR_OVERRIDE, version } from '../src/native/simctl.ts';
import { deviceScale, listDevices, prepareDevice, type Device } from '../src/native/simulator.ts';
import type { Failure } from '../src/runtime.ts';
import { fakeCommands } from './fake-commands.ts';
import { tempDir } from './helpers.ts';

/** The tests' own lock files, away from those of real runs. */
const lockDir = tempDir('storydiff-locks-');
const UDID = '29B0C565-4251-4E2B-AC29-7354674E3C12';
const PIN = `status_bar ${UDID} override ${STATUS_BAR_OVERRIDE.join(' ')}`;
const device = (state: 'Booted' | 'Shutdown'): Device => ({
  name: 'iPhone 17',
  udid: UDID,
  os: 'iOS 26.5',
  runtime: 'iOS-26-5',
  booted: state === 'Booted',
});

/** A fake simctl: records each call; the subcommands that `fail` names fail, and print what it has for them. `hangs` never ends. */
function fakeSimctl(fail: Record<string, string> = {}, hangs = '') {
  const calls: string[] = [];
  const commands = fakeCommands((command, simctl, ...args) => {
    assert.deepEqual([command, simctl], ['xcrun', 'simctl']);
    calls.push(args.join(' '));
    if (args[0] === hangs) return Effect.never;
    const stderr = fail[args[0] ?? ''];
    return stderr === undefined ? {} : { stderr, code: 1 };
  });
  return { calls, commands };
}

type FakeSimctl = ReturnType<typeof fakeSimctl>;
/** What `simctl boot` says of a simulator that runs. */
const RUNS = { boot: 'Unable to boot device in current state: Booted' };

/** Prepare the device, run `use` while it is ready, and put it back. */
const prepared = (of: Device, { commands }: FakeSimctl, use = (): void => {}, log: (message: string) => void = () => {}) =>
  prepareDevice(of, log).pipe(Effect.andThen(Effect.sync(use)), Effect.scoped, Effect.provide(commands), Effect.runPromise);

describe('the list of simulators', () => {
  it('has the newest iOS runtime first, and no device that is unavailable', () => {
    const devices = {
      'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [{ udid: 'a', name: 'iPhone 16', state: 'Shutdown' }],
      'com.apple.CoreSimulator.SimRuntime.iOS-27-1': [
        { udid: 'b', name: 'iPhone Duo', state: 'Shutdown' },
        { udid: 'c', name: 'iPhone 17', state: 'Shutdown', isAvailable: false },
      ],
      'com.apple.CoreSimulator.SimRuntime.iOS-18-10': [{ udid: 'd', name: 'iPad', state: 'Booted' }],
      'com.apple.CoreSimulator.SimRuntime.watchOS-11-0': [{ udid: 'e', name: 'Watch', state: 'Shutdown' }],
    };
    assert.deepEqual(
      iosSimulators(devices).map((d) => d.udid),
      ['b', 'd', 'a'],
    );
    assert.deepEqual(version('com.apple.CoreSimulator.SimRuntime.iOS-18-2'), [18, 2]);
    assert.deepEqual(version('27.2'), [27, 2]);
    assert.equal(runtimeName('com.apple.CoreSimulator.SimRuntime.iOS-18-2'), 'iOS 18.2');
  });

  const list = (stdout: string) => listDevices().pipe(Effect.provide(fakeCommands(() => ({ stdout }))), Effect.runPromise);

  it('is what simctl prints, or an error that says what is wrong with it', async () => {
    const devices = { 'iOS-26-5': [{ udid: UDID, name: 'iPhone 17', state: 'Booted', isAvailable: true }] };
    assert.deepEqual(await list(JSON.stringify({ devices })), { devices });
    const wrong = { devices: { 'iOS-26-5': [{ udid: UDID, state: 'Booted' }] } };
    await assert.rejects(
      list(JSON.stringify(wrong)),
      /xcrun simctl list devices: Missing key\n {2}at \["devices"\]\["iOS-26-5"\]\[0\]\["name"\]/,
    );
  });

  it('gives the scale of a screen, and 3 when simctl prints something else', async () => {
    const type = 'iPhone-17';
    const scale = (devicetypes: unknown) => {
      const commands = fakeCommands((command) => ({ stdout: command === 'plutil' ? '2' : JSON.stringify({ devicetypes }) }));
      return deviceScale(type).pipe(Effect.provide(commands), Effect.runPromise);
    };
    assert.equal(await scale([{ identifier: type, bundlePath: '/iPhone 17.simdevicetype' }]), 2);
    assert.equal(await scale([{ identifier: type }]), 3);
  });
});

describe('the simulator, prepared and put back', () => {
  before(() => void mock.method(os, 'tmpdir', () => lockDir));

  it('boots a shut-down simulator, pins the status bar, and shuts it down again once', async () => {
    const simctl = fakeSimctl();
    const logged: string[] = [];
    const isReady = (): void => {
      assert.deepEqual(simctl.calls, [`boot ${UDID}`, `bootstatus ${UDID} -b`, PIN]);
      assert.deepEqual(logged, ['Booting iPhone 17 (iOS 26.5)']);
    };
    await prepared(device('Shutdown'), simctl, isReady, (m) => logged.push(m));
    assert.deepEqual(simctl.calls.slice(3), [`status_bar ${UDID} clear`, `shutdown ${UDID}`]);
  });

  it('leaves a simulator that was running as it was, but for the status bar', async () => {
    const simctl = fakeSimctl(RUNS);
    await prepared(device('Booted'), simctl);
    assert.deepEqual(simctl.calls, [`boot ${UDID}`, `bootstatus ${UDID} -b`, PIN, `status_bar ${UDID} clear`]);
  });

  it('shuts down one that stopped since it was listed, which it had to boot', async () => {
    const simctl = fakeSimctl();
    await prepared(device('Booted'), simctl);
    assert.equal(simctl.calls.at(-1), `shutdown ${UDID}`);
  });

  it('puts back what it can when the simulator is gone already', async () => {
    const fail: Record<string, string> = {};
    const simctl = fakeSimctl(fail);
    const goes = (): void =>
      void Object.assign(fail, { status_bar: 'Invalid device', shutdown: 'Unable to shutdown device in current state: Shutdown' });
    await prepared(device('Shutdown'), simctl, goes);
    assert.deepEqual(simctl.calls.slice(3), [`status_bar ${UDID} clear`, `shutdown ${UDID}`]);
  });

  it('shuts down a simulator it booted when preparing it fails, and only then', async () => {
    for (const step of ['bootstatus', 'status_bar']) {
      const simctl = fakeSimctl({ [step]: 'interrupted' });
      await assert.rejects(prepared(device('Shutdown'), simctl), new RegExp(`simctl ${step} .*\ninterrupted`));
      assert.equal(simctl.calls.at(-1), `shutdown ${UDID}`, step);
    }
    // A boot cut short (Ctrl+C) may still be under way: stopped too.
    const cut = fakeSimctl({ boot: '' });
    await assert.rejects(prepared(device('Shutdown'), cut));
    assert.deepEqual(cut.calls, [`boot ${UDID}`, `shutdown ${UDID}`]);
    // One that was running is left running.
    const running = fakeSimctl({ ...RUNS, bootstatus: 'interrupted' });
    await assert.rejects(prepared(device('Booted'), running));
    assert.ok(!running.calls.some((c) => c.startsWith('shutdown')));
  });

  it('gives up on a simulator that does not finish booting, and shuts it down', async () => {
    const simctl = fakeSimctl({}, 'bootstatus');
    await Effect.gen(function* () {
      const preparing = yield* prepareDevice(device('Shutdown'), () => {}).pipe(Effect.scoped, Effect.flip, Effect.forkChild);
      yield* TestClock.adjust('19 minutes');
      assert.equal(preparing.pollUnsafe(), undefined, 'it still waits');
      yield* TestClock.adjust('1 minute');
      const { message } = yield* Fiber.join(preparing);
      assert.equal(message, 'The simulator iPhone 17 (iOS 26.5) did not boot within 20 minutes.');
    }).pipe(Effect.provide([simctl.commands, TestClock.layer()]), Effect.runPromise);
    assert.deepEqual(simctl.calls, [`boot ${UDID}`, `bootstatus ${UDID} -b`, `shutdown ${UDID}`]);
  });

  it('leaves running a simulator someone else booted in the meantime', async () => {
    const simctl = fakeSimctl(RUNS);
    await prepared(device('Shutdown'), simctl);
    assert.ok(!simctl.calls.some((c) => c.startsWith('shutdown')), simctl.calls.join('\n'));
  });
});

describe('the lock of a simulator', () => {
  // The pids are of no process, so nothing else is known of them.
  const [FIRST, SECOND, THIRD] = [999_999_111, 999_999_222, 999_999_333];
  const lockOf = (pid: number): string => `storydiff-simulator-${UDID}.${pid}.lock`;

  /** A temporary folder of the test's own. `own.pid` is this run's, and `isRunning` says which others there are. */
  function runs(t: TestContext, isRunning: (pid: number) => boolean) {
    const dir = tempDir('storydiff-locks-');
    t.mock.method(os, 'tmpdir', () => dir);
    const own = { pid: 0 };
    const { pid: real } = process;
    Object.defineProperty(process, 'pid', { configurable: true, enumerable: true, get: () => own.pid });
    t.after(() => Object.defineProperty(process, 'pid', { configurable: true, enumerable: true, value: real }));
    t.mock.method(process, 'kill', (pid: number) => {
      if (!isRunning(pid)) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
      return true;
    });
    /** Prepare the simulator as the run with that pid, however often it has to try. */
    const prepareAs = Effect.fnUntraced(function* (pid: number, simctl: FakeSimctl = fakeSimctl()) {
      own.pid = pid;
      const preparing = yield* prepareDevice(device('Booted'), () => {}).pipe(Effect.provide(simctl.commands), Effect.forkChild);
      yield* TestClock.adjust('1 second');
      return yield* Fiber.join(preparing);
    });
    return { dir, own, prepareAs };
  }
  const run = <A, E>(program: Effect.Effect<A, E, Scope.Scope>): Promise<A> =>
    program.pipe(Effect.scoped, Effect.provide(TestClock.layer()), Effect.runPromise);

  it('is had by one storydiff run at a time, and one left by a run that is gone is taken over', async (t) => {
    const running = new Set([FIRST, SECOND]);
    const { dir, prepareAs } = runs(t, (pid) => running.has(pid));
    await run(
      Effect.gen(function* () {
        const first = yield* Scope.make();
        yield* Scope.provide(prepareAs(FIRST), first);
        const refused = yield* Effect.flip(prepareAs(SECOND));
        assert.match(
          refused.message,
          /^The simulator iPhone 17 \(iOS 26\.5\) is in use by another storydiff run \(pid 999999111, since .+\); pass --device to use another one\.$/,
        );
        assert.deepEqual(fs.readdirSync(dir), [lockOf(FIRST)], 'the one refused leaves nothing');
        yield* Scope.close(first, Exit.void);
        assert.deepEqual(fs.readdirSync(dir), [], 'putting it back lets go');
        // A run that was killed, at any moment, leaves its file: the next run takes over at once.
        yield* prepareAs(FIRST);
        running.delete(FIRST);
        yield* prepareAs(SECOND);
        assert.deepEqual(fs.readdirSync(dir), [lockOf(SECOND)]);
      }),
    );
  });

  it('goes to one of two runs that find the same stale one', async (t) => {
    let rival: LockHeld | Failure | undefined;
    let didRace = false;
    const { dir, own, prepareAs } = runs(t, (pid) => {
      // While the second run looks at the stale lock, the third finds it too and tries to take the simulator.
      if (pid === FIRST && !didRace) {
        didRace = true; // first, as the third run looks at the stale lock too
        own.pid = THIRD;
        rival = Effect.runSync(takeLock(path.join(dir, `storydiff-simulator-${UDID}`)).pipe(Effect.scoped, Effect.flip));
        own.pid = SECOND;
      }
      return pid !== FIRST;
    });
    fs.writeFileSync(path.join(dir, lockOf(FIRST)), '{}'); // its run is gone
    await run(
      Effect.gen(function* () {
        yield* prepareAs(SECOND);
        assert.ok(rival?._tag === 'LockHeld' && rival.pid === SECOND, String(rival));
        assert.deepEqual(fs.readdirSync(dir), [lockOf(SECOND)]);
      }),
    );
  });

  it('is let go of when preparing the simulator fails', async (t) => {
    const { dir, prepareAs } = runs(t, () => false);
    await assert.rejects(run(prepareAs(FIRST, fakeSimctl({ bootstatus: 'interrupted' }))), /simctl bootstatus/);
    assert.deepEqual(fs.readdirSync(dir), []);
  });
});
