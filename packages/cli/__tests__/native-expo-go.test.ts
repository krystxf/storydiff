// Expo Go on the device (src/native/expo-go.ts): the version for the Expo SDK of the app, from the
// download caches or downloaded. With fake commands, a fake Android SDK (fake-device.ts) and no network.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as TestClock from 'effect/testing/TestClock';

import { lockOut } from '../src/folder-lock.ts';
import { cachedExpoGo, ensureExpoGo, ensureExpoGoOnAndroid, expoSdk } from '../src/native/expo-go.ts';
import { fakeCommands, type Answer } from './fake-commands.ts';
import { androidProject, inside, installExpo, SERIAL } from './fake-device.ts';
import { runEffect, tempDir } from './helpers.ts';
import { pkg, project } from './native-project.ts';

const tmp = tempDir('storydiff-native-expo-go-');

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
  function install(t: TestContext, tar: (into: string) => Answer, answer: () => Response, latest = versions): Promise<string> {
    const home = tempDir('storydiff-expo-home-');
    t.mock.method(os, 'homedir', () => home);
    let installed = '';
    const commands = fakeCommands((command, ...args) => {
      if (command === 'tar') return tar(args.at(-1)!);
      if (args[1] === 'install') installed = args[3] ?? '';
      return { code: args[1] === 'install' ? 0 : 1 };
    });
    const fetch = (from: unknown) => Promise.resolve(from instanceof URL && from.href === url ? answer() : latest());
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

  it('is downloaded again when the connection breaks off, twice at most', async (t) => {
    const breaksOff = () =>
      new Response(
        new ReadableStream({
          start: (body) => body.enqueue(new TextEncoder().encode('the first half')),
          pull: (body) => body.error(new TypeError('terminated')),
        }),
      );
    let asked = 0;
    const unpack = (into: string): Answer => {
      assert.equal(fs.readFileSync(path.join(into, '../expo-go.tar.gz'), 'utf8'), 'archive');
      return {};
    };
    await install(t, unpack, () => (++asked < 3 ? breaksOff() : new Response('archive')));
    assert.equal(asked, 3);
    asked = 0;
    await assert.rejects(
      install(t, unpack, () => (asked++, breaksOff())),
      /could not be downloaded \(terminated\)\. Connect to the internet/,
    );
    assert.equal(asked, 3);
  });

  it('is waited for while another run downloads it, and not downloaded again', async (t) => {
    const home = tempDir('storydiff-expo-home-');
    t.mock.method(os, 'homedir', () => home);
    t.mock.method(os, 'tmpdir', () => home);
    const cache = path.join(home, 'Library/Caches/storydiff/expo-go');
    const installed: string[] = [];
    const commands = fakeCommands((_command, ...args) => {
      if (args[1] !== 'install') return { code: 1 };
      installed.push(args[3] ?? '');
      return {};
    });
    await Effect.gen(function* () {
      // The lock file of a run in another process: this process does not keep itself out.
      const names = lockOut(cache, '').pipe(Effect.andThen(Effect.sync(() => fs.readdirSync(home))), Effect.scoped);
      const lock = path.join(home, String(yield* names).replace(`.${process.pid}.`, `.${process.ppid}.`));
      fs.writeFileSync(lock, '');
      const ensuring = yield* Effect.forkChild(ensureExpoGo('UDID', app, () => {}));
      yield* TestClock.adjust('1 minute');
      assert.deepEqual(installed, []);
      const whole = path.join(cache, 'Expo-Go-58.0.9.tar.app');
      fs.mkdirSync(whole, { recursive: true });
      fs.writeFileSync(path.join(whole, 'Info.plist'), '');
      fs.rmSync(lock);
      yield* TestClock.adjust('1 second');
      yield* Fiber.join(ensuring);
      assert.deepEqual(installed, [whole]);
    }).pipe(
      Effect.provide([commands, TestClock.layer()]),
      Effect.provideService(FetchHttpClient.Fetch, () => assert.fail('downloaded')),
      runEffect,
    );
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
    await assert.rejects(
      install(
        t,
        broken,
        () => new Response('archive'),
        () => Response.json({ data: { sdkVersions: { '58.0.0': { iosClientUrl: 58 } } } }),
      ),
      /could not be downloaded \(Expected string.*\n {2}at \["data"\]\["sdkVersions"\]\["58\.0\.0"\]\["iosClientUrl"\]\)/,
    );
  });
});

// These change this process's environment: one after another.
describe('the Android side of the choice and of Expo Go', { skip: process.platform === 'win32' }, () => {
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
