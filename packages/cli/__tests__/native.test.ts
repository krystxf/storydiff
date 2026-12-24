/* oxlint-disable typescript/no-unsafe-type-assertion */
// The React Native flow of the CLI, without a simulator: which platform a project is, which
// simulator is picked from `xcrun simctl list devices available --json` (fixture/simctl-devices.json
// is a recording from Xcode 27.3 with the iOS 26.5 and 27.2 runtimes), the cache folder, the
// options, and what the report and the HTML carry. Runs on Linux.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, describe, it, type TestContext } from 'node:test';

import * as Effect from 'effect/Effect';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import { PNG } from 'pngjs';
import sharp from 'sharp';

import { fakeCommands, type Answer } from '../../native-core/__tests__/fake-commands.ts';
import type { Report } from '../src/lib.ts';
import { cachedExpoGo, ensureExpoGo, expoSdk } from '../src/native/expo-go.ts';
import { choosePlatform, detectPlatform } from '../src/native/platform.ts';
import { completeCapture, DEFAULT_START_COMMAND, nativeCaptureFailure, nativeOptions } from '../src/native/run.ts';
import { loadSimulators, sharedFile, type SimulatorsModule } from '../src/native/shared.ts';
import {
  DEFAULT_DEVICE,
  nativeCacheName,
  resolveDevice,
  simulatorProblem,
  type CaptureSettings,
  type SimctlDevices,
} from '../src/native/simulator.ts';
import { PR_ENV, fixtureRepo, ok, runEffect, script, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-native-');
const recorded = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixture', 'simctl-devices.json'), 'utf8')) as SimctlDevices;
const IOS_26 = 'com.apple.CoreSimulator.SimRuntime.iOS-26-5';
const IOS_27 = 'com.apple.CoreSimulator.SimRuntime.iOS-27-2';
const PRO_MAX_17 = '29B0C565-4251-4E2B-AC29-7354674E3C12';

/** A copy of the recording with other devices on a runtime. */
function withDevices(
  runtime: string,
  devices: { name: string; type?: string; udid?: string; state?: string }[],
  shouldKeep = true,
): SimctlDevices {
  const list = structuredClone(recorded);
  list.devices[runtime] = [
    ...(shouldKeep ? (list.devices[runtime] ?? []) : []),
    ...devices.map((d, i) => ({
      udid: d.udid ?? `00000000-0000-4000-8000-00000000000${i}`,
      name: d.name,
      state: d.state ?? 'Shutdown',
      isAvailable: true,
      deviceTypeIdentifier: `com.apple.CoreSimulator.SimDeviceType.${d.type ?? d.name.replaceAll(' ', '-')}`,
    })),
  ];
  return list;
}
const project = (name: string, files: Record<string, string>): string => {
  const dir = path.join(tmp, name);
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  return dir;
};
const pkg = (deps: Record<string, string>): string => JSON.stringify({ dependencies: deps });

describe('the platform of a project', () => {
  it('is React Native with a .rnstorybook folder or the @storybook/react-native package', async () => {
    assert.equal(
      (await runEffect(detectPlatform(project('rn-folder', { '.rnstorybook/main.ts': '', 'package.json': pkg({ expo: '58' }) })))).platform,
      'react-native',
    );
    const byPackage = await runEffect(
      detectPlatform(project('rn-package', { 'package.json': pkg({ '@storybook/react-native': '11', storybook: '11' }) })),
    );
    assert.deepEqual([byPackage.platform, byPackage.note], ['react-native', undefined]);
    assert.equal(
      (await runEffect(detectPlatform(project('rn-config', { 'sb/main.ts': '', 'package.json': pkg({}) }), 'sb'))).platform,
      'react-native',
    );
  });

  it('is web otherwise, also when nothing says so', async () => {
    assert.equal(
      (
        await runEffect(
          detectPlatform(project('web', { '.storybook/main.ts': '', 'package.json': pkg({ '@storybook/react-vite': '10' }) })),
        )
      ).platform,
      'web',
    );
    assert.equal((await runEffect(detectPlatform(project('none', { 'README.md': '' })))).platform, 'web');
  });

  it('is web in a project with both, and says how to get the other', async () => {
    const both = project('both', {
      '.storybook/main.ts': '',
      '.rnstorybook/main.ts': '',
      'package.json': pkg({ '@storybook/react-native': '11' }),
    });
    const d = await runEffect(detectPlatform(both));
    assert.equal(d.platform, 'web');
    assert.match(d.note!, /comparing the web one\. Pass --platform react-native/);
    const native = await runEffect(choosePlatform('react-native', both));
    assert.deepEqual([native.platform, native.note], ['react-native', undefined]);
    assert.equal((await runEffect(choosePlatform('web', both))).note, undefined);
  });

  it('is that of an Xcode project or a Gradle one where there is no Storybook', async () => {
    const detect = (name: string, files: Record<string, string>) => runEffect(detectPlatform(project(name, files)));
    assert.equal((await detect('ios', { 'App.xcodeproj/project.pbxproj': '' })).platform, 'ios');
    assert.equal((await detect('ios-workspace', { 'App.xcworkspace/contents.xcworkspacedata': '' })).platform, 'ios');
    assert.equal((await detect('android', { gradlew: '' })).platform, 'android');
    const both = await detect('ios-and-android', { 'App.xcodeproj/project.pbxproj': '', gradlew: '' });
    assert.equal(both.platform, 'ios');
    assert.match(both.note!, /comparing the iOS stories\. Pass --platform android for the others/);
    assert.equal((await detect('web-in-ios', { 'App.xcodeproj/project.pbxproj': '', '.storybook/main.ts': '' })).platform, 'web');
    assert.equal((await detect('rn-in-ios', { gradlew: '', '.rnstorybook/main.ts': '' })).platform, 'react-native');
  });

  it('takes --platform over what it finds and refuses an unknown one', async () => {
    const web = project('web-forced', { '.storybook/main.ts': '' });
    assert.equal((await runEffect(choosePlatform('react-native', web))).platform, 'react-native');
    assert.equal((await runEffect(choosePlatform('rn', web))).platform, 'react-native');
    assert.equal((await runEffect(choosePlatform('android', web))).platform, 'android');
    await assert.rejects(runEffect(choosePlatform('watch', web)), /--platform must be web, react-native, ios or android, not "watch"/);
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
    delete list.devices[IOS_27];
    const r = pick(list);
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
    older.devices[IOS_27] = twins(['Shutdown', 'Shutdown']).devices[IOS_27] ?? [];
    assert.equal(pick(older, 'iPhone 17').device.udid, '00000000-0000-4000-8000-0000000000a1');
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

describe('the React Native options', () => {
  it('have defaults', () => {
    assert.deepEqual(nativeOptions({}), {
      device: undefined,
      os: undefined,
      app: { scheme: undefined, project: undefined, module: undefined, variant: undefined, test: undefined },
      configPath: '.rnstorybook',
      startCommand: DEFAULT_START_COMMAND,
      wsPort: 0,
    });
    assert.doesNotMatch(DEFAULT_START_COMMAND, /--ios/); // storydiff opens the app, on the simulator it chose
  });

  it('take a folder in any spelling as the same one', () => {
    for (const given of ['./.rnstorybook', '.rnstorybook/', './/.rnstorybook//']) {
      assert.equal(nativeOptions({ 'config-path': given }).configPath, nativeOptions({}).configPath, given);
    }
    assert.equal(nativeOptions({ 'config-path': './config/storybook/' }).configPath, path.normalize('config/storybook'));
    assert.equal(nativeOptions({ 'config-path': '.' }).configPath, '.');
  });

  it('are read from the command line', () => {
    const { app, ...options } = nativeOptions({
      device: ' iPhone 17 ',
      os: '26.5',
      'config-path': 'sb',
      'start-command': 'pnpm metro',
      'ws-port': '7007',
    });
    assert.deepEqual(options, { device: 'iPhone 17', os: '26.5', configPath: 'sb', startCommand: 'pnpm metro', wsPort: 7007 });
    assert.ok(Object.values(app).every((value) => value === undefined));
    const given = {
      scheme: 'App Dev',
      project: 'ios/App.xcworkspace',
      module: 'feature:ui',
      variant: 'freeDebug',
      test: 'AppTests/Stories',
    };
    assert.deepEqual(nativeOptions({ ...given, project: 'ios/App.xcworkspace/' }).app, given);
  });

  it('refuse what cannot work', () => {
    assert.throws(() => nativeOptions({ device: true }), /--device needs a value/);
    assert.throws(() => nativeOptions({ 'ws-port': 'abc' }), /--ws-port needs a port number/);
    assert.throws(() => nativeOptions({ 'ws-port': '70000' }), /--ws-port needs a port number/);
    assert.throws(() => nativeOptions({ 'config-path': '../other' }), /--config-path must be a folder inside the app/);
    for (const project of ['/tmp/App.xcodeproj', '../App.xcodeproj', 'App'])
      assert.throws(() => nativeOptions({ project }), /--project must be an \.xcodeproj or \.xcworkspace inside this folder/, project);
  });
});

describe('a React Native capture that failed', () => {
  it("points at Metro's output", async () => {
    const out = project('capture-failed', { 'metro.log': '' });
    assert.equal(
      await runEffect(nativeCaptureFailure(out, 'your working tree')),
      `Capturing your working tree on the device failed (see above). Metro's output is in ${path.join(out, 'metro.log')}`,
    );
  });

  it('says when the app did not render the stories, and that this is no visual change', async () => {
    const out = project('capture-stuck', { 'metro.log': '', 'stuck-screen.png': '' });
    assert.equal(
      await runEffect(nativeCaptureFailure(out, '001d632')),
      'The app did not render the stories of 001d632: the device showed the same screen from story to story (see above; ' +
        `the screen is saved as ${path.join(out, 'stuck-screen.png')}). This is not a visual change, so there is no report. ` +
        `Run storydiff again; if it happens again, look for the app's error in ${path.join(out, 'metro.log')}`,
    );
  });
});

describe('the cached base screenshots', () => {
  const captured = { file: 'button--primary__light.png' };
  it('are kept only from a capture that got every story', () => {
    assert.equal(completeCapture({ exitedOk: true, manifest: [captured, captured] }), true);
    assert.equal(completeCapture({ exitedOk: true, manifest: [] }), true, 'a base without stories');
    assert.equal(
      completeCapture({ exitedOk: true, manifest: [captured, { file: null }] }),
      false,
      'a story failed: it would show as added in every later run',
    );
    assert.equal(completeCapture({ exitedOk: false, manifest: [captured] }), false, 'the capture process failed');
  });
});

describe('Expo Go', () => {
  it('is looked for in the download caches, newest of the SDK first', async (t) => {
    t.mock.method(os, 'homedir', () => path.join(tmp, 'home')); // without the cache of Expo CLI
    const cache = path.join(tmp, 'home/Library/Caches/storydiff/expo-go');
    for (const name of ['Expo-Go-58.0.9.tar.app', 'Expo-Go-58.0.10.tar.app', 'Expo-Go-57.0.4.tar.app', 'Expo-Go-59.0.0.tar.app']) {
      fs.mkdirSync(path.join(cache, name), { recursive: true });
      if (!name.includes('59')) fs.writeFileSync(path.join(cache, name, 'Info.plist'), ''); // 59: a download that was cut short
    }
    assert.equal(await runEffect(cachedExpoGo(58)), path.join(cache, 'Expo-Go-58.0.10.tar.app'));
    assert.equal(await runEffect(cachedExpoGo(59)), null);
    assert.equal(await runEffect(cachedExpoGo(56)), null);
  });

  it('is the one for the Expo SDK of the app', async () => {
    const app = project('expo-app', {
      'package.json': pkg({ expo: '~58.1.3' }),
      'node_modules/expo/package.json': JSON.stringify({ name: 'expo', version: '58.1.3' }),
    });
    assert.equal(await runEffect(expoSdk(app)), 58);
    await assert.rejects(
      runEffect(expoSdk(project('no-expo', { 'package.json': pkg({}) }))),
      /The expo package is not installed in .*no-expo\. Install the project's dependencies first/,
    );
  });
});

describe('Expo Go on a simulator that has none', () => {
  const app = project('expo-app-58', {
    'package.json': pkg({ expo: '~58.1.3' }),
    'node_modules/expo/package.json': JSON.stringify({ name: 'expo', version: '58.1.3' }),
  });
  const url = 'https://example.com/Expo-Go-58.0.9.tar.gz';
  const versions = () => Response.json({ data: { sdkVersions: { '58.0.0': { iosClientUrl: url } } } });

  /** Install it, with `tar` and `answer` in place of the real unpacking and download: the folder that was installed. */
  function install(t: TestContext, tar: (into: string) => Answer, answer: () => Response): Promise<string> {
    const home = tempDir('storydiff-expo-home-');
    t.mock.method(os, 'homedir', () => home);
    let installed = '';
    const commands = fakeCommands((command, ...args) => {
      if (command === 'tar') return tar(args.at(-1)!);
      if (args[1] === 'install') installed = args[3] ?? '';
      return { code: args[1] === 'install' ? 0 : 1 };
    });
    const fetch = (from: unknown) => Promise.resolve(from instanceof URL && from.href === url ? answer() : versions());
    return ensureExpoGo('UDID', app, () => {}).pipe(
      Effect.provide(commands),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
      Effect.andThen(Effect.sync(() => path.relative(home, installed))),
      runEffect,
    );
  }

  it('is downloaded and kept for the next one', async (t) => {
    const unpack = (into: string): Answer => {
      assert.equal(fs.readFileSync(path.join(into, '../expo-go.tar.gz'), 'utf8'), 'archive');
      fs.writeFileSync(path.join(into, 'Info.plist'), '');
      return {};
    };
    const installed = await install(t, unpack, () => new Response('archive'));
    assert.equal(installed, 'Library/Caches/storydiff/expo-go/Expo-Go-58.0.9.tar.app');
    assert.ok(fs.existsSync(path.join(os.homedir(), installed, 'Info.plist')));
  });

  it('blames the connection only for what the connection did', async (t) => {
    const broken = (): Answer => ({ code: 1, stderr: 'tar: Truncated input file' });
    await assert.rejects(
      install(t, broken, () => new Response('archive')),
      (e: Error) => e.message.includes('tar: Truncated input file') && !e.message.includes('Connect to the internet'),
    );
    await assert.rejects(
      install(t, broken, () => new Response('', { status: 503 })),
      /Expo Go for SDK 58 is not on this device and could not be downloaded \(the download answered 503\)\. Connect to the internet/,
    );
  });
});

describe('the code shared with the React Native action', () => {
  it('is used where the action has it', () => {
    assert.equal(
      sharedFile('actions/react-native/scripts/capture'),
      path.resolve(import.meta.dirname, '../../../actions/react-native/scripts/capture.ts'),
    );
    assert.throws(() => sharedFile('actions/react-native/scripts/nothing'), /storydiff is incomplete/);
  });
});

describe('storydiff CLI for React Native', () => {
  const repo = path.join(tmp, 'repo');
  const app = path.join(repo, 'apps', 'web');
  const cli = (cwd: string, ...args: string[]) => script('cli.ts', [...args, '--no-open'], cwd);
  before(() => fixtureRepo(repo, app));

  it('lists the options in --help', () => {
    const help = ok(cli(app, '--help')).stdout;
    for (const option of [
      '--platform <name>',
      '--device <name|id>',
      '--os <version>',
      '--config-path <dir>',
      '--start-command <cmd>',
      '--ws-port <n>',
      '--project <path>',
      '--scheme <name>',
      '--module <name>',
      '--variant <name>',
      '--test <name>',
    ]) {
      assert.ok(help.includes(option), option);
    }
    assert.match(help, /Default: iPhone 18 Pro Max/);
  });

  it('refuses an unknown platform', () => {
    const r = cli(app, '--platform', 'watch');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--platform must be web, react-native, ios or android, not "watch"/);
  });

  it('refuses the options of another platform', () => {
    for (const [args, said] of [
      [['--device', 'iPhone 17'], '--device is for --platform react-native, ios or android, and this run is --platform web.'],
      [['--platform', 'ios', '--build-command', 'make'], '--build-command is for --platform web, and this run is --platform ios.'],
      [['--platform', 'ios', '--module', 'app'], '--module is for --platform android, and this run is --platform ios.'],
      [['--platform', 'android', '--os', '26.5'], '--os is for --platform react-native or ios, and this run is --platform android.'],
    ] as const) {
      const r = cli(app, ...args);
      assert.equal(r.status, 1);
      assert.ok(r.stderr.includes(said), r.stderr);
    }
  });

  it('stays with the web when the options build a Storybook, whatever app is in the folder', () => {
    const r = cli(project('web-below-android', { gradlew: '' }), '--static-dir', 'web/storybook-static', '--device', 'x');
    assert.match(r.stderr, /--device is for .* this run is --platform web\./);
  });

  it('says what a React Native run needs before doing anything', () => {
    const r = cli(app, '--platform', 'react-native');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /There is no \.rnstorybook folder in .*Run storydiff in the Expo app's folder, or pass --config-path/);
    assert.doesNotMatch(r.stdout, /Building Storybook/);
  });
});

describe('a React Native report', () => {
  const dir = path.join(tmp, 'report');
  const device = { name: 'iPhone 17 Pro Max', os: 'iOS 26.5', udid: PRO_MAX_17, scale: 3 };
  /** A capture folder as the capture script leaves it: one screenshot per story, and the manifest. */
  function captures(side: string, color: number): string {
    const out = path.join(dir, side);
    fs.mkdirSync(out, { recursive: true });
    const png = new PNG({ width: 30, height: 60 });
    png.data.fill(255);
    for (let i = 0; i < 30 * 20 * 4; i += 4) png.data[i] = color;
    fs.writeFileSync(path.join(out, 'button--primary__light.png'), PNG.sync.write(png));
    fs.writeFileSync(
      path.join(out, 'manifest.json'),
      JSON.stringify([
        { id: 'button--primary', title: 'Button', name: 'Primary', platform: 'ios', theme: 'light', file: 'button--primary__light.png' },
      ]),
    );
    return out;
  }
  let report: Report;
  let html: string;
  before(() => {
    const out = path.join(dir, 'out');
    ok(
      script('diff.ts', ['--base', captures('base', 0), '--head', captures('head', 200), '--out', out], dir, {
        STORYDIFF_CAPTURE: JSON.stringify({ platform: 'react-native', device }),
      }),
    );
    report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')) as Report;
    ok(
      script('html-report.ts', ['--report', path.join(out, 'report.json'), '--out', path.join(out, 'report.html')], dir, {
        STORYDIFF_LABEL: 'working tree (feature) vs main @ 001d632 · iPhone 17 Pro Max, iOS 26.5',
        GITHUB_REPOSITORY: '',
        PR_NUMBER: '',
      }),
    );
    html = fs.readFileSync(path.join(out, 'report.html'), 'utf8');
  });

  it('says what it was captured on', () => {
    assert.equal(report.platform, 'react-native');
    assert.deepEqual(report.device, device);
    assert.deepEqual(report.totals, { changed: 1, added: 0, removed: 0, unchanged: 0 });
  });

  it('has no accessibility results, rather than none found', () => {
    assert.equal(report.a11yTotals, undefined);
    assert.deepEqual(
      report.items.map((i) => i.a11y),
      [undefined],
    );
  });

  it('gives the page the device, its scale and the label', () => {
    assert.match(html, /"label":"working tree \(feature\) vs main @ 001d632 · iPhone 17 Pro Max, iOS 26\.5"/);
    assert.match(
      html,
      /"scale":3,"platform":"react-native","device":\{"name":"iPhone 17 Pro Max","os":"iOS 26\.5"\},"a11yNote":"Accessibility was not checked for these stories\."/,
    );
    assert.doesNotMatch(html, /"snapshots":\{/); // only screenshots: nothing rendered, nothing live
    assert.doesNotMatch(html, new RegExp(PRO_MAX_17)); // the UDID stays out of a file that is shared
  });

  it('keeps the colors of a screenshot with a color profile (a simulator with a wide color display)', async () => {
    const head = captures('p3', 200);
    // With enough in it for the WebP to be the smaller file: otherwise the PNG is kept.
    const pixels = Buffer.from(Array.from({ length: 200 * 200 * 3 }, (_, i) => (i * 7) % 256));
    const png = await sharp(pixels, { raw: { width: 200, height: 200, channels: 3 } })
      .withIccProfile('p3')
      .png()
      .toBuffer();
    fs.writeFileSync(path.join(head, 'button--primary__light.png'), png);
    const out = path.join(dir, 'p3-out');
    ok(script('diff.ts', ['--base', path.join(dir, 'base'), '--head', head, '--out', out], dir));
    ok(script('html-report.ts', ['--report', path.join(out, 'report.json'), '--out', path.join(out, 'report.html')], dir, PR_ENV));
    const page = fs.readFileSync(path.join(out, 'report.html'), 'utf8');
    const [, type, base64 = ''] = page.match(/"after":\{"src":"data:image\/(\w+);base64,([^"]+)"/)!;
    assert.equal(type, 'webp');
    const webp = Buffer.from(base64, 'base64');
    const values = (image: Buffer): Promise<Buffer> => sharp(image, { ignoreIcc: true }).ensureAlpha().raw().toBuffer();
    assert.ok((await values(webp)).equals(await values(png)), 'the same color values');
    assert.deepEqual((await sharp(webp).metadata()).icc, (await sharp(png).metadata()).icc);
  });

  it('leaves a web report as it was', () => {
    const out = path.join(dir, 'web-out');
    ok(script('diff.ts', ['--base', path.join(dir, 'base'), '--head', path.join(dir, 'head'), '--out', out], dir));
    const web = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')) as Report;
    assert.deepEqual(Object.keys(web), ['totals', 'items', 'minPixels', 'threshold']);
    ok(
      script('html-report.ts', ['--report', path.join(out, 'report.json'), '--out', path.join(out, 'report.html')], dir, {
        GITHUB_REPOSITORY: '',
        PR_NUMBER: '',
      }),
    );
    assert.match(fs.readFileSync(path.join(out, 'report.html'), 'utf8'), /"scale":2[,}]/);
  });
});
