// Expo Go on the device (src/native/expo-go.ts): the version for the Expo SDK of the app, from the
// download caches or downloaded. Without a simulator and without the network.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';

import * as Effect from 'effect/Effect';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';

import { fakeCommands, type Answer } from '../../native-core/__tests__/fake-commands.ts';
import { cachedExpoGo, ensureExpoGo, expoSdk } from '../src/native/expo-go.ts';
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
