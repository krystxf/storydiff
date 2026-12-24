// Installing Expo Go on an Android device: the requests are faked, and so is adb.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import { Fetch } from 'effect/http/FetchHttpClient';
import * as Latch from 'effect/Latch';
import * as TestClock from 'effect/testing/TestClock';

import { installExpoGo } from '../../../actions/react-native/scripts/expo-go.ts';
import { nodeServices } from '../scripts/runtime.ts';
import { tempDir } from './helpers.ts';

const APK = 'https://example.com/expo-go.apk';
const VERSIONS = {
  data: { sdkVersions: { '54.0.0': { androidClientUrl: APK, androidClientVersion: '54.0.6' } } },
};

/**
 * Install it for the app in `app` of a repository on SDK 54, on a device that has version `installed`.
 * `answer` is the web, `expo` the package.json of the expo package.
 */
function install(installed: string, answer: (url: string) => Promise<Response>, app = '.', expo = '{"version":"54.0.13"}') {
  const repo = tempDir();
  fs.mkdirSync(path.join(repo, 'node_modules/expo'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'node_modules/expo/package.json'), expo);
  const said: string[] = [];
  /** The APK that adb got, and what was in it at that time. */
  const apk = { file: '', content: '' };
  const adb = (...args: string[]) =>
    Effect.sync(() => {
      if (args[0] !== 'install') return `versionName=${installed}`;
      apk.file = args.at(-1) ?? '';
      apk.content = fs.readFileSync(apk.file, 'utf8');
      return 'Success';
    });
  const program = installExpoGo(adb, path.join(repo, app), (message) => said.push(message)).pipe(
    Effect.provideService(Fetch, (url) => answer(url instanceof Request ? url.url : String(url))),
    Effect.provide(nodeServices),
  );
  return { program, said, apk };
}
const web = (url: string): Promise<Response> => Promise.resolve(url === APK ? new Response('an app') : Response.json(VERSIONS));

test('expo go: installs the build of the SDK, and leaves no download behind', async () => {
  const { program, said, apk } = install('53.0.1', web);
  await Effect.runPromise(program);
  assert.deepEqual(said, ['Installing Expo Go 54.0.6 for SDK 54.0.0…']);
  assert.equal(apk.content, 'an app');
  assert.ok(!fs.existsSync(path.dirname(apk.file)));
});

test('expo go: finds the SDK of an app whose workspace has expo in the root', async () => {
  const { program, said } = install('53.0.1', web, 'apps/native');
  await Effect.runPromise(program);
  assert.deepEqual(said, ['Installing Expo Go 54.0.6 for SDK 54.0.0…']);
});

test('expo go: an old SDK without a build does not stop the others', async () => {
  const old = { '34.0.0': { androidClientUrl: null, androidClientVersion: null } };
  const versions = { data: { sdkVersions: { ...old, ...VERSIONS.data.sdkVersions } } };
  const { program, said } = install('53.0.1', (url) => (url === APK ? web(url) : Promise.resolve(Response.json(versions))));
  await Effect.runPromise(program);
  assert.deepEqual(said, ['Installing Expo Go 54.0.6 for SDK 54.0.0…']);
});

test('expo go: downloads nothing when the device has it', async () => {
  const { program, said, apk } = install('54.0.6', web);
  await Effect.runPromise(program);
  assert.deepEqual([said, apk.file], [['Expo Go 54.0.6 already installed'], '']);
});

test('expo go: says what could not be downloaded', async () => {
  const failure = async (answer: (url: string) => Promise<Response>) => {
    const { program } = install('53.0.1', answer);
    return (await Effect.runPromise(Effect.flip(program))).message;
  };
  assert.equal(await failure(() => Promise.resolve(new Response('', { status: 503 }))), 'Cannot read Expo versions: 503');
  assert.equal(
    await failure((url) => (url === APK ? Promise.resolve(new Response('', { status: 404 })) : web(url))),
    'Cannot download Expo Go: 404',
  );
  assert.equal(await failure(() => Promise.resolve(Response.json({ data: { sdkVersions: {} } }))), 'No Expo Go build for SDK 54.0.0');
  assert.match(await failure(() => Promise.resolve(Response.json({ errors: [] }))), /^The list of Expo versions cannot be read: /);
});

test('expo go: says that the expo package has no version', async () => {
  const { program } = install('53.0.1', web, '.', '{"name":"expo"}');
  assert.match((await Effect.runPromise(Effect.flip(program))).message, /expo\/package\.json cannot be read: /);
});

test('expo go: gives up on a download that is stuck', async () => {
  const asked = Latch.makeUnsafe();
  const { program } = install('53.0.1', (url) => {
    if (url !== APK) return web(url);
    asked.openUnsafe();
    return new Promise(() => {});
  });
  const error = await Effect.gen(function* () {
    const installing = yield* Effect.forkChild(Effect.flip(program));
    yield* asked.await;
    yield* TestClock.adjust('10 minutes');
    return yield* Fiber.join(installing);
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  assert.equal(error.message, 'Cannot download Expo Go within 10 minutes');
});
