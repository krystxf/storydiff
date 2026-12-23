// Preparing and putting back the iPhone simulator (src/native/simulator.ts), with a fake
// `xcrun simctl`: no simulator needed.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { devicePreparer, type Device } from '../src/native/simulator.ts';
import { tempDir } from './helpers.ts';

const sims = { STATUS_BAR_OVERRIDE: ['--time', '9:41'] };
/** The tests' own lock files, away from those of real runs. */
const lockDir = tempDir('storydiff-locks-');
const UDID = '29B0C565-4251-4E2B-AC29-7354674E3C12';
const device = (state: 'Booted' | 'Shutdown'): Device => ({
  name: 'iPhone 17',
  udid: UDID,
  os: 'iOS 26.5',
  runtime: 'iOS-26-5',
  booted: state === 'Booted',
});

/** A fake simctl: records each call; `fail` throws for the subcommands it names, as execFileSync does. */
function fakeSimctl(fail: Record<string, string> = {}) {
  const calls: string[] = [];
  const simctl = (...args: string[]): string => {
    calls.push(args.join(' '));
    const [command = ''] = args;
    if (fail[command] !== undefined) throw Object.assign(new Error(`simctl ${command} failed`), { stderr: fail[command] });
    return '';
  };
  return { calls, simctl };
}

describe('the simulator, prepared and put back', () => {
  it('boots a shut-down simulator, pins the status bar, and shuts it down again once', () => {
    const { calls, simctl } = fakeSimctl();
    const logged: string[] = [];
    const prepared = devicePreparer({ simctl, lockDir })(device('Shutdown'), sims, (m) => logged.push(m));
    assert.deepEqual(calls, [`boot ${UDID}`, `bootstatus ${UDID} -b`, `status_bar ${UDID} override --time 9:41`]);
    assert.deepEqual(logged, ['Booting iPhone 17 (iOS 26.5)']);
    prepared.restore();
    prepared.restore();
    assert.deepEqual(calls.slice(3), [`status_bar ${UDID} clear`, `shutdown ${UDID}`]);
  });

  it('leaves a simulator that was running as it was, but for the status bar', () => {
    const { calls, simctl } = fakeSimctl();
    const prepared = devicePreparer({ simctl, lockDir })(device('Booted'), sims, () => {});
    prepared.restore();
    assert.deepEqual(calls, [`bootstatus ${UDID} -b`, `status_bar ${UDID} override --time 9:41`, `status_bar ${UDID} clear`]);
  });

  it('puts back what it can when the simulator is gone already', () => {
    const fail: Record<string, string> = {};
    const { calls, simctl } = fakeSimctl(fail);
    const prepared = devicePreparer({ simctl, lockDir })(device('Shutdown'), sims, () => {});
    Object.assign(fail, { status_bar: 'Invalid device', shutdown: 'Unable to shutdown device in current state: Shutdown' });
    assert.doesNotThrow(() => prepared.restore());
    assert.deepEqual(calls.slice(3), [`status_bar ${UDID} clear`, `shutdown ${UDID}`]);
  });

  it('shuts down a simulator it booted when preparing it fails, and only then', () => {
    for (const step of ['bootstatus', 'status_bar']) {
      const { calls, simctl } = fakeSimctl({ [step]: 'interrupted' });
      assert.throws(() => devicePreparer({ simctl, lockDir })(device('Shutdown'), sims, () => {}), new RegExp(`simctl ${step} failed`));
      assert.equal(calls.at(-1), `shutdown ${UDID}`, step);
    }
    // A boot cut short (Ctrl+C) may still be under way: stopped too.
    const cut = fakeSimctl({ boot: '' });
    assert.throws(() => devicePreparer({ simctl: cut.simctl, lockDir })(device('Shutdown'), sims, () => {}));
    assert.deepEqual(cut.calls, [`boot ${UDID}`, `shutdown ${UDID}`]);
    // One that was running is left running.
    const running = fakeSimctl({ bootstatus: 'interrupted' });
    assert.throws(() => devicePreparer({ simctl: running.simctl, lockDir })(device('Booted'), sims, () => {}));
    assert.ok(!running.calls.some((c) => c.startsWith('shutdown')));
  });

  it('leaves running a simulator someone else booted in the meantime', () => {
    const { calls, simctl } = fakeSimctl({ boot: 'Unable to boot device in current state: Booted' });
    devicePreparer({ simctl, lockDir })(device('Shutdown'), sims, () => {}).restore();
    assert.ok(!calls.some((c) => c.startsWith('shutdown')), calls.join('\n'));
  });

  it('is used by one storydiff run at a time, and a lock left by a run that is gone is taken over', () => {
    const dir = fs.mkdtempSync(path.join(lockDir, 'one-'));
    const running = new Set([111, 222]);
    const run = (pid: number) => devicePreparer({ simctl: fakeSimctl().simctl, lockDir: dir, pid, isRunning: (p) => running.has(p) });
    const first = run(111)(device('Booted'), sims, () => {});
    assert.throws(
      () => run(222)(device('Booted'), sims, () => {}),
      /^Error: The simulator iPhone 17 \(iOS 26\.5\) is in use by another storydiff run \(pid 111, since .+\); pass --device to use another one\.$/,
    );
    assert.deepEqual(fs.readdirSync(dir), [`storydiff-simulator-${UDID}.111.lock`], 'the one refused leaves nothing');
    first.restore();
    assert.deepEqual(fs.readdirSync(dir), [], 'restore lets go');
    // A run that was killed, at any moment, leaves its file: the next run takes over at once.
    run(111)(device('Booted'), sims, () => {});
    running.delete(111);
    const next = run(222)(device('Booted'), sims, () => {});
    assert.deepEqual(fs.readdirSync(dir), [`storydiff-simulator-${UDID}.222.lock`]);
    next.restore();
  });

  it('goes to one of two runs that find the same stale lock', () => {
    const dir = fs.mkdtempSync(path.join(lockDir, 'race-'));
    fs.writeFileSync(path.join(dir, `storydiff-simulator-${UDID}.111.lock`), '{}'); // its run is gone
    const held: number[] = [];
    let didRace = false;
    const take = (pid: number): void => {
      const isRunning = (p: number): boolean => {
        // While 222 looks at the stale lock, 333 finds it too and tries to take the simulator.
        if (p === 111 && !didRace) {
          didRace = true;
          assert.throws(() => take(333), /in use by another storydiff run \(pid 222/);
        }
        return p !== 111;
      };
      devicePreparer({ simctl: fakeSimctl().simctl, lockDir: dir, pid, isRunning })(device('Booted'), sims, () => {});
      held.push(pid);
    };
    take(222);
    assert.ok(didRace);
    assert.deepEqual(held, [222]);
    assert.deepEqual(fs.readdirSync(dir), [`storydiff-simulator-${UDID}.222.lock`]);
  });

  it('lets go of the simulator when preparing it fails', () => {
    const dir = fs.mkdtempSync(path.join(lockDir, 'fail-'));
    const { simctl } = fakeSimctl({ bootstatus: 'interrupted' });
    assert.throws(() => devicePreparer({ simctl, lockDir: dir })(device('Shutdown'), sims, () => {}));
    assert.deepEqual(fs.readdirSync(dir), []);
  });
});
