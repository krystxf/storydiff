// Which device a run is on: the simulator that is picked from `xcrun simctl list devices available --json`
// (fixture/simctl-devices.json is a recording from Xcode 27.3 with the iOS 26.5 and 27.2 runtimes) and
// the name of the cache folder for its base screenshots, or the emulator or phone of a fake Android SDK
// (fake-device.ts). Runs on Linux.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { fakeCommands } from '../../native-core/__tests__/fake-commands.ts';
import * as realAndroid from '../../native-core/scripts/android.ts';
import * as realSimulators from '../../native-core/scripts/simulators.ts';
import { chooseDevice, chooseDevices } from '../src/native/device.ts';
import {
  isAndroid,
  load,
  loadSimulators,
  simctlDevicesSchema,
  type AndroidModule,
  type SimctlDevices,
  type SimulatorsModule,
} from '../src/native/shared.ts';
import { DEFAULT_DEVICE, nativeCacheName, resolveDevice, simulatorProblem, type CaptureSettings } from '../src/native/simulator.ts';
import { androidProject, AVD, inside, MODEL, PHONE, SERIAL } from './fake-device.ts';
import { runEffect, tempDir } from './helpers.ts';

// The types that src writes again by hand are those of the modules: checked by tsc.
({ realAndroid, realSimulators }) satisfies { realAndroid: AndroidModule; realSimulators: SimulatorsModule };

const recorded = Schema.decodeSync(Schema.fromJsonString(simctlDevicesSchema))(
  fs.readFileSync(path.join(import.meta.dirname, 'fixture', 'simctl-devices.json'), 'utf8'),
);
const IOS_26 = 'com.apple.CoreSimulator.SimRuntime.iOS-26-5';
const IOS_27 = 'com.apple.CoreSimulator.SimRuntime.iOS-27-2';
const PRO_MAX_17 = '29B0C565-4251-4E2B-AC29-7354674E3C12';

/** A copy of the recording with other devices on a runtime. */
function withDevices(
  runtime: string,
  devices: { name: string; type?: string; udid?: string; state?: string }[],
  shouldKeep = true,
): SimctlDevices {
  const inRuntime = [
    ...(shouldKeep ? (recorded.devices[runtime] ?? []) : []),
    ...devices.map((d, i) => ({
      udid: d.udid ?? `00000000-0000-4000-8000-00000000000${i}`,
      name: d.name,
      state: d.state ?? 'Shutdown',
      isAvailable: true,
      deviceTypeIdentifier: `com.apple.CoreSimulator.SimDeviceType.${d.type ?? d.name.replaceAll(' ', '-')}`,
    })),
  ];
  return { devices: { ...recorded.devices, [runtime]: inRuntime } };
}

describe('a shared module', () => {
  it('is refused when one of its functions is not a function', async () => {
    const dir = tempDir('storydiff-shared-');
    fs.writeFileSync(
      path.join(dir, 'android.ts'),
      'export const readyDevices = 1, pinScreen = () => {}, keepScreen = () => {}, DEMO_MODE = "";',
    );
    const name = path.relative(path.resolve(import.meta.dirname, '../../..'), path.join(dir, 'android'));
    await assert.rejects(runEffect(load(name, isAndroid)), /storydiff is incomplete: .* is of another version\. Reinstall storydiff-cli\./);
  });
});

describe('the simulator', () => {
  let sims: SimulatorsModule;
  before(async () => {
    sims = await runEffect(loadSimulators);
  });
  const pick = (list: SimctlDevices, wanted?: string, os?: string) => resolveDevice(list, sims, wanted, os);

  it('is the iPhone 18 Pro Max by default, without a warning', () => {
    const r = pick(withDevices(IOS_27, [{ name: DEFAULT_DEVICE }]));
    assert.deepEqual([r.device.name, r.device.os, r.warning], ['iPhone 18 Pro Max', 'iOS 27.2', undefined]);
  });

  it('falls back to the newest Pro Max with a warning that names it', () => {
    const r = pick(recorded);
    assert.deepEqual([r.device.name, r.device.os, r.device.udid, r.device.booted], ['iPhone 17 Pro Max', 'iOS 26.5', PRO_MAX_17, false]);
    assert.equal(
      r.warning,
      'iPhone 18 Pro Max is not installed: using iPhone 17 Pro Max (iOS 26.5). Choose one with --device "<name>", ' +
        'or create the default: xcrun simctl create "iPhone 18 Pro Max" "iPhone 18 Pro Max"',
    );
    // A newer model wins over an older one on a newer runtime.
    const older = pick(withDevices(IOS_27, [{ name: 'iPhone 16 Pro Max' }]));
    assert.equal(older.device.name, 'iPhone 17 Pro Max');
  });

  it('falls back to the newest iPhone when there is no Pro Max', () => {
    const list = withDevices(
      IOS_26,
      [{ name: 'iPhone 16e' }, { name: 'iPhone 17' }, { name: 'iPhone Air' }, { name: 'iPad (A16)', type: 'iPad-A16' }],
      false,
    );
    const r = pick({ devices: { ...list.devices, [IOS_27]: [] } });
    assert.equal(r.device.name, 'iPhone 17');
    assert.match(r.warning!, /is not installed: using iPhone 17 \(iOS 26\.5\)/);
  });

  it('takes a device by its exact name and never falls back for it', () => {
    assert.equal(pick(recorded, 'iPhone 17').device.udid, '51C7ADF9-9DE0-41F4-BC9D-05EF0C12D2E4');
    assert.equal(pick(recorded, 'iphone air').device.name, 'iPhone Air');
    assert.equal(pick(recorded, 'Storydiff iPhone 17').device.os, 'iOS 27.2');
    assert.throws(
      () => pick(recorded, 'iPhone 18 Pro Max'),
      (e: Error) => {
        assert.match(e.message, /^No iPhone simulator is named "iPhone 18 Pro Max"\. The iPhones here:\n/);
        assert.match(e.message, /\n {2}iPhone 17 Pro Max \(iOS 26\.5\)\n/);
        assert.match(e.message, /\n {2}Storydiff iPhone 17 \(iOS 27\.2\)\n/);
        assert.doesNotMatch(e.message, /iPad|Apple TV|Watch/);
        assert.match(
          e.message,
          /Pass one of them with --device, or create it: xcrun simctl create "iPhone 18 Pro Max" "iPhone 18 Pro Max"$/,
        );
        return true;
      },
    );
    assert.throws(() => pick(recorded, 'iPad (A16)'), /No iPhone simulator is named "iPad \(A16\)"/);
  });

  it('takes a UDID', () => {
    assert.equal(pick(recorded, PRO_MAX_17.toLowerCase()).device.name, 'iPhone 17 Pro Max');
    assert.throws(() => pick(recorded, '11111111-2222-4333-8444-555555555555'), /No available iOS simulator has the UDID 11111111-/);
  });

  it('uses the newest runtime of a device, or the one --os names', () => {
    const list = withDevices(IOS_27, [{ name: 'iPhone 17 Pro Max' }]);
    assert.equal(pick(list, 'iPhone 17 Pro Max').device.os, 'iOS 27.2');
    assert.equal(pick(list, 'iPhone 17 Pro Max', '26.5').device.udid, PRO_MAX_17);
    assert.equal(pick(list, 'iPhone 17 Pro Max', 'iOS 26').device.udid, PRO_MAX_17);
    assert.equal(pick(list, undefined, '26').device.udid, PRO_MAX_17);
    assert.throws(
      () => pick(list, 'iPhone 17 Pro Max', '18.2'),
      /"iPhone 17 Pro Max" is not installed with iOS 18\.2; it has iOS 27\.2, iOS 26\.5\. Change or drop --os\./,
    );
    assert.throws(() => pick(list, undefined, '18'), /No iPhone simulator runs iOS 18\./);
  });

  it('takes the booted one of two same-named simulators on a runtime', () => {
    const twins = (state: [string, string]) =>
      withDevices(IOS_27, [
        { name: 'iPhone 17', udid: '00000000-0000-4000-8000-0000000000a1', state: state[0] },
        { name: 'iPhone 17', udid: '00000000-0000-4000-8000-0000000000a2', state: state[1] },
      ]);
    assert.equal(pick(twins(['Shutdown', 'Booted']), 'iPhone 17').device.udid, '00000000-0000-4000-8000-0000000000a2');
    assert.equal(pick(twins(['Shutdown', 'Shutdown']), 'iPhone 17').device.udid, '00000000-0000-4000-8000-0000000000a1');
    // A newer runtime still wins over a booted one on an older runtime.
    const older = withDevices(IOS_26, [{ name: 'iPhone 17', udid: '00000000-0000-4000-8000-0000000000b1', state: 'Booted' }], false);
    const both = { devices: { ...older.devices, [IOS_27]: twins(['Shutdown', 'Shutdown']).devices[IOS_27] ?? [] } };
    assert.equal(pick(both, 'iPhone 17').device.udid, '00000000-0000-4000-8000-0000000000a1');
  });

  it('says that the default device is on another runtime, rather than not installed, with --os', () => {
    const list = withDevices(IOS_27, [{ name: DEFAULT_DEVICE }]);
    const r = pick(list, undefined, '26.5');
    assert.equal(r.device.os, 'iOS 26.5');
    assert.equal(
      r.warning,
      `iPhone 18 Pro Max is not installed with iOS 26.5 (it has iOS 27.2): using ${r.device.name} (iOS 26.5). ` +
        'Choose one with --device "<name>", or drop --os to use iPhone 18 Pro Max.',
    );
  });

  it('is one that the selected Xcode can build an app for', async () => {
    const list = JSON.stringify(withDevices(IOS_27, [{ name: DEFAULT_DEVICE }, { name: 'iPhone 17' }], false));
    const choose = async (platform: 'ios' | 'react-native', sdk: string, name?: string, os?: string) => {
      const xcrun = fakeCommands((_, ...args) => ({
        stdout: args.includes('--show-sdk-version') ? `${sdk}\n` : args[1] === 'list' ? list : '',
      }));
      const { device, warning } = await runEffect(chooseDevice({ platform, device: name, os }, 'darwin').pipe(Effect.provide(xcrun)));
      return [device.platform === 'ios' && `${device.name}, ${device.os}`, warning];
    };
    assert.deepEqual(await choose('ios', '27.2'), ['iPhone 18 Pro Max, iOS 27.2', undefined]);
    // Never the advice to create one: simctl would take the newest runtime, which Xcode cannot use.
    const leftOut =
      '\nThe selected Xcode builds for iOS 26.5 at most, so it cannot use:\n  iPhone 18 Pro Max (iOS 27.2)\n  iPhone 17 (iOS 27.2)';
    assert.deepEqual(await choose('ios', '26.5'), [
      'iPhone 17 Pro Max, iOS 26.5',
      `iPhone 18 Pro Max cannot be used: using iPhone 17 Pro Max (iOS 26.5). Choose one with --device "<name>".${leftOut}`,
    ]);
    const messageOf = async (...args: Parameters<typeof choose>): Promise<string> =>
      choose(...args).then(
        () => assert.fail('it was chosen'),
        (e: Error) => e.message,
      );
    const named = await messageOf('ios', '26.5', DEFAULT_DEVICE);
    assert.match(named, /^No iPhone simulator that can be used is named "iPhone 18 Pro Max"\. The iPhones here:\n/);
    assert.ok(named.endsWith(`\nPass one of them with --device.${leftOut}`), named);
    assert.equal(
      await messageOf('ios', '26.5', 'iPhone 17', '27.2'),
      `"iPhone 17" cannot be used with iOS 27.2; it has iOS 26.5. Change or drop --os.${leftOut}`,
    );
    assert.match(
      await messageOf('ios', '18.2'),
      /^No iPhone simulator can be used\. Add one in Xcode .*\n.* {2}iPhone 18 Pro Max \(iOS 27\.2\)/s,
    );
    assert.deepEqual(await choose('react-native', '18.2'), ['iPhone 18 Pro Max, iOS 27.2', undefined], 'Expo Go is not built by Xcode');
  });

  it('knows a booted one, which is then left running', () => {
    const list = withDevices(IOS_27, [{ name: DEFAULT_DEVICE, state: 'Booted' }]);
    assert.equal(pick(list).device.booted, true);
  });

  it('says what to install when there is no iPhone', () => {
    const iPads = recorded.devices[IOS_26]?.filter((d) => d.name.startsWith('iPad'));
    assert.ok(iPads?.length);
    const list: SimctlDevices = { devices: { [IOS_26]: iPads } };
    assert.throws(() => pick(list), /No iPhone simulator is installed\. Add one in Xcode .* or run: xcodebuild -downloadPlatform iOS/);
    assert.throws(() => pick({ devices: {} }, 'iPhone 17'), /No iPhone simulator is installed/);
  });

  it('cannot be used off macOS, and says what to use', async () => {
    for (const platform of ['linux', 'win32'] as const)
      assert.equal(await runEffect(simulatorProblem(platform)), 'An iPhone simulator needs macOS with Xcode.');
  });

  it('keys the cached base screenshots by commit, themes, device, OS, settings and version', () => {
    const settings: CaptureSettings = {
      a11y: true,
      configPath: '.rnstorybook',
      startCommand: 'npx expo start',
      ignoreStoryNames: 'All Variants',
      mask: 'black',
      baseInstall: '',
      emptySubmodules: [],
      dependencies: 'a hash',
      environment: 'a hash',
      expoSdk: 58,
      screen: '',
      folder: '',
    };
    const device = { platform: 'ios' as const, name: 'iPhone 17 Pro Max', os: 'iOS 26.5', settings };
    const name = nativeCacheName('001d632', 'light,dark', device);
    assert.match(name, /^001d632-light-dark-ios-iPhone-17-Pro-Max-iOS-26\.5-[0-9a-f]{8}$/);
    const others: CaptureSettings = {
      a11y: false,
      configPath: 'storybook',
      startCommand: 'yarn start',
      ignoreStoryNames: '',
      mask: 'alpha',
      baseInstall: 'pnpm install',
      emptySubmodules: ['library'],
      dependencies: 'another hash',
      environment: 'another hash',
      expoSdk: 59,
      screen: 'Physical density: 420',
      folder: 'apps/native/',
    };
    const names = [
      name,
      nativeCacheName('001d633', 'light,dark', device),
      nativeCacheName('001d632', 'light', device),
      nativeCacheName('001d632', 'light,dark', { ...device, name: 'iPhone 17' }),
      // Alike in the name of the folder.
      nativeCacheName('001d632', 'light,dark', { ...device, name: 'テスト小' }),
      nativeCacheName('001d632', 'light,dark', { ...device, name: 'テスト大' }),
      nativeCacheName('001d632', 'light,dark', { ...device, os: 'iOS 27.2' }),
      nativeCacheName('001d632', 'light,dark', { ...device, platform: 'android' }),
      // Each setting on its own.
      ...Object.entries(others).map(([key, value]) =>
        nativeCacheName('001d632', 'light,dark', { ...device, settings: { ...settings, [key]: value } }),
      ),
    ];
    assert.equal(new Set(names).size, names.length);
    // The same settings in another order are the same cache; the hash also covers storydiff's version.
    const { a11y, ...rest } = settings;
    assert.equal(nativeCacheName('001d632', 'light,dark', { ...device, settings: { ...rest, a11y } }), name);
  });
});

// These change this process's environment: one after another.
describe('the Android side of the choice and of Expo Go', { skip: process.platform === 'win32' }, () => {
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

  it('takes several devices, each once, and refuses two of the same name', async () => {
    const dev = await androidProject({ running: true, phone: true });
    const choose = (...names: string[]) => inside(dev, () => runEffect(chooseDevices(names, { platform: 'android' })));
    const names = (await choose('Tablet', AVD, SERIAL)).map((device) => device.name);
    assert.deepEqual(names, ['Tablet', AVD]);
    fs.writeFileSync(path.join(dev.state, 'avds'), `${MODEL.toLowerCase()}\n`);
    await assert.rejects(choose(PHONE, MODEL.toLowerCase()), /"SM-S931B" \(R58M123\) and "sm-s931b" \(sm-s931b\) are too alike/);
  });
});
