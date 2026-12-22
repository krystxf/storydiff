// Preparing and putting back the iPhone simulator (src/native/simulator.ts), with a fake
// `xcrun simctl`: no simulator needed.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { devicePreparer, type Device } from '../src/native/simulator.ts';

const sims = { STATUS_BAR_OVERRIDE: ['--time', '9:41'] };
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
    if (fail[args[0]] !== undefined) throw Object.assign(new Error(`simctl ${args[0]} failed`), { stderr: fail[args[0]] });
    return '';
  };
  return { calls, simctl };
}

describe('the simulator, prepared and put back', () => {
  it('boots a shut-down simulator, pins the status bar, and shuts it down again once', () => {
    const { calls, simctl } = fakeSimctl();
    const logged: string[] = [];
    const prepared = devicePreparer({ simctl })(device('Shutdown'), sims, (m) => logged.push(m));
    assert.deepEqual(calls, [`boot ${UDID}`, `bootstatus ${UDID} -b`, `status_bar ${UDID} override --time 9:41`]);
    assert.deepEqual(logged, ['Booting iPhone 17 (iOS 26.5)']);
    prepared.restore();
    prepared.restore();
    assert.deepEqual(calls.slice(3), [`status_bar ${UDID} clear`, `shutdown ${UDID}`]);
  });

  it('leaves a simulator that was running as it was, but for the status bar', () => {
    const { calls, simctl } = fakeSimctl();
    const prepared = devicePreparer({ simctl })(device('Booted'), sims, () => {});
    prepared.restore();
    assert.deepEqual(calls, [`bootstatus ${UDID} -b`, `status_bar ${UDID} override --time 9:41`, `status_bar ${UDID} clear`]);
  });

  it('puts back what it can when the simulator is gone already', () => {
    const fail: Record<string, string> = {};
    const { calls, simctl } = fakeSimctl(fail);
    const prepared = devicePreparer({ simctl })(device('Shutdown'), sims, () => {});
    Object.assign(fail, { status_bar: 'Invalid device', shutdown: 'Unable to shutdown device in current state: Shutdown' });
    assert.doesNotThrow(() => prepared.restore());
    assert.deepEqual(calls.slice(3), [`status_bar ${UDID} clear`, `shutdown ${UDID}`]);
  });

  it('shuts down a simulator it booted when preparing it fails, and only then', () => {
    for (const step of ['bootstatus', 'status_bar']) {
      const { calls, simctl } = fakeSimctl({ [step]: 'interrupted' });
      assert.throws(() => devicePreparer({ simctl })(device('Shutdown'), sims, () => {}), new RegExp(`simctl ${step} failed`));
      assert.equal(calls.at(-1), `shutdown ${UDID}`, step);
    }
    // A boot cut short (Ctrl+C) may still be under way: stopped too.
    const cut = fakeSimctl({ boot: '' });
    assert.throws(() => devicePreparer({ simctl: cut.simctl })(device('Shutdown'), sims, () => {}));
    assert.deepEqual(cut.calls, [`boot ${UDID}`, `shutdown ${UDID}`]);
    // One that was running is left running.
    const running = fakeSimctl({ bootstatus: 'interrupted' });
    assert.throws(() => devicePreparer({ simctl: running.simctl })(device('Booted'), sims, () => {}));
    assert.ok(!running.calls.some((c) => c.startsWith('shutdown')));
  });

  it('leaves running a simulator someone else booted in the meantime', () => {
    const { calls, simctl } = fakeSimctl({ boot: 'Unable to boot device in current state: Booted' });
    devicePreparer({ simctl })(device('Shutdown'), sims, () => {}).restore();
    assert.ok(!calls.some((c) => c.startsWith('shutdown')), calls.join('\n'));
  });
});
