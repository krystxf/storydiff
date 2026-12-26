// Expo Go on the device: the app that runs the project's Storybook bundle. Expo CLI installs it
// when it opens a project itself; storydiff opens the project on a device of its choosing, so it
// installs Expo Go there, from Expo CLI's download cache when that has the right version.

import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import type * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as HttpClient from 'effect/http/HttpClient';
import { isHttpClientError, type HttpClientError } from 'effect/http/HttpClientError';
import type { HttpClientResponse } from 'effect/http/HttpClientResponse';
import type { PlatformError } from 'effect/PlatformError';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';

import { messageOf } from '../errors.ts';
import { lockOut } from '../folder-lock.ts';
import { readVersion } from '../lib.ts';
import { attempt, Failure, output } from '../runtime.ts';
import type { DevicePlatform } from './capture-common.ts';
import { simctl } from './simctl.ts';

const BUNDLE_ID = 'host.exp.Exponent';

/** The Expo SDK of the app in `appDir` (58 for expo 58.1.3); fails when expo is not installed. */
export const expoSdk = Effect.fnUntraced(function* (appDir: string) {
  const app = path.resolve(appDir);
  const file = yield* Effect.try({
    try: () => createRequire(path.join(app, 'package.json')).resolve('expo/package.json'),
    catch: () =>
      new Failure({
        message: `The expo package is not installed in ${app}. Install the project's dependencies first (storydiff runs the stories in Expo Go).`,
      }),
  });
  return Number((yield* readVersion(file)).split('.')[0]);
});

/** The version of the Expo Go on the simulator, or null when there is none. */
export const installedVersion = Effect.fnUntraced(
  function* (udid: string) {
    const app = (yield* simctl('get_app_container', udid, BUNDLE_ID)).trim();
    return (yield* output('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(app, 'Info.plist')])).trim();
  },
  Effect.orElseSucceed(() => null),
);

const ownCache = (): string => path.join(os.homedir(), 'Library/Caches/storydiff/expo-go');

/** The newest Expo Go for the SDK that Expo CLI or storydiff downloaded before, if any. */
export const cachedExpoGo = Effect.fnUntraced(function* (sdk: number) {
  const fs = yield* FileSystem;
  const found: { file: string; version: string }[] = [];
  for (const dir of [path.join(os.homedir(), '.expo/ios-simulator-app-cache'), ownCache()]) {
    for (const name of yield* Effect.orElseSucceed(fs.readDirectory(dir), () => [])) {
      const version = /^Expo-Go-(\d+(?:\.\d+)*)\.tar\.app$/.exec(name)?.[1] ?? '';
      if (Number.parseInt(version, 10) !== sdk) continue;
      const isWhole = yield* Effect.orElseSucceed(fs.exists(path.join(dir, name, 'Info.plist')), () => false);
      if (isWhole) found.push({ file: path.join(dir, name), version });
    }
  }
  found.sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }));
  return found[0]?.file ?? null;
});

/** What `read` makes of the answer of a URL. Fails with a Failure that says why there is none, or with what `read` itself met on the disk. */
const get = <A>(
  what: string,
  url: string,
  limit: Duration.Input & string,
  read: (res: HttpClientResponse) => Effect.Effect<A, HttpClientError | PlatformError>,
) =>
  HttpClient.get(url).pipe(
    Effect.filterOrFail(
      (res) => res.status >= 200 && res.status < 300,
      (res) => new Failure({ message: `${what} answered ${res.status}` }),
    ),
    Effect.flatMap(read),
    Effect.retry({ while: isHttpClientError, times: 2 }), // such as a connection that broke off, but no 404
    Effect.catchTag(
      'HttpClientError',
      (e) => new Failure({ message: 'cause' in e.reason && e.reason.cause ? messageOf(e.reason.cause) : e.message, cause: e }),
    ),
    Effect.timeoutOrElse({ duration: limit, orElse: () => new Failure({ message: `it took over ${limit}` }) }),
    Effect.provide(FetchHttpClient.layer),
  );

const offline =
  (sdk: number, platform: DevicePlatform) =>
  (why: Failure): Failure =>
    new Failure({
      message:
        `Expo Go for SDK ${sdk} is not on this device and could not be downloaded (${why.message}). ` +
        `Connect to the internet and run storydiff again, or install it once with: npx expo start --${platform}`,
      cause: why,
    });

/** The answer of api.expo.dev: old SDKs have no Expo Go to download. */
const versionsSchema = Schema.Struct({
  data: Schema.Struct({
    sdkVersions: Schema.Record(
      Schema.String,
      Schema.Struct({
        iosClientUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
        androidClientUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  }),
});

/** Where Expo has the newest Expo Go for the SDK. */
const expoGoUrl = Effect.fnUntraced(function* (sdk: number, platform: DevicePlatform) {
  const url = yield* get('api.expo.dev', 'https://api.expo.dev/v2/versions/latest', '30 seconds', (res) => res.json).pipe(
    Effect.flatMap((versions) =>
      attempt(() => Schema.decodeUnknownSync(versionsSchema)(versions).data.sdkVersions[`${sdk}.0.0`]?.[`${platform}ClientUrl`]),
    ),
    Effect.catchTag('Failure', offline(sdk, platform)),
  );
  if (!url)
    return yield* new Failure({
      message: `There is no Expo Go for Expo SDK ${sdk}. Expo Go only runs current SDKs: upgrade expo, or capture with a development build in CI.`,
    });
  return url;
});

/** Expo Go is 160 MB for a simulator and 220 MB for Android: a download that takes longer than 10 minutes is stuck. */
const downloadTo = Effect.fnUntraced(function* (file: string, url: string) {
  const fs = yield* FileSystem;
  yield* get('the download', url, '10 minutes', (res) => Stream.run(res.stream, fs.sink(file)));
});

const download = Effect.fnUntraced(function* (sdk: number, log: (message: string) => void) {
  const fs = yield* FileSystem;
  const url = yield* expoGoUrl(sdk, 'ios');
  const { pathname } = yield* attempt(() => new URL(url));
  const name = path.basename(pathname).replace(/\.gz$/, ''); // Expo-Go-58.0.9.tar
  const app = path.join(ownCache(), `${name}.app`);
  log(`Downloading Expo Go for SDK ${sdk} (once): ${url}`);
  const tmp = yield* fs.makeTempDirectoryScoped({ prefix: 'storydiff-expo-go-' });
  const archive = path.join(tmp, 'expo-go.tar.gz');
  yield* Effect.catchTag(downloadTo(archive, url), 'Failure', offline(sdk, 'ios'));
  const unpacked = path.join(tmp, 'app');
  yield* fs.makeDirectory(unpacked);
  yield* output('tar', ['-xzf', archive, '-C', unpacked]);
  yield* fs.makeDirectory(ownCache(), { recursive: true });
  yield* fs.remove(app, { recursive: true, force: true });
  yield* fs.rename(unpacked, app);
  return app;
}, Effect.scoped);

/** Expo Go for the SDK, downloaded if need be. By one run at a time: a download replaces the folder that another may be installing. */
const provideExpoGo = Effect.fnUntraced(function* (sdk: number, log: (message: string) => void) {
  yield* lockOut(ownCache(), 'is downloading Expo Go');
  return (yield* cachedExpoGo(sdk)) ?? (yield* download(sdk, log));
}, Effect.scoped);

/** Make sure the simulator has the Expo Go that runs the app's Expo SDK. */
export const ensureExpoGo = Effect.fnUntraced(function* (udid: string, appDir: string, log: (message: string) => void) {
  const sdk = yield* expoSdk(appDir);
  const have = yield* installedVersion(udid);
  if (have && Number(have.split('.')[0]) === sdk) return;
  const app = yield* provideExpoGo(sdk, log);
  log(
    have ? `Replacing Expo Go ${have} on the simulator with the one for SDK ${sdk}` : `Installing Expo Go for SDK ${sdk} on the simulator`,
  );
  yield* Effect.mapError(
    simctl('install', udid, app),
    (e) =>
      new Failure({
        message: `Installing Expo Go on the simulator failed: ${(e.stderr || e.message).trim().split('\n').at(-1)}`,
        cause: e,
      }),
  );
});

/**
 * The oldest Expo Go for Android known to have the launch parameters (see run.ts) that keep its
 * developer menu, its introduction and its floating button off the stories. SDK 57 has none of them.
 */
const OLDEST_ON_ANDROID = '58.0.7';

/**
 * Make sure the device has the Expo Go that runs the app's Expo SDK: the APK that Expo CLI and the
 * action install too. It stays there, so it is downloaded once for each device. Another version is
 * replaced, with its data, but on a phone. Returns the version.
 */
export const ensureExpoGoOnAndroid = Effect.fnUntraced(function* ({
  adb,
  serial,
  isPhone,
  appDir,
  log,
}: {
  adb: string;
  serial: string;
  isPhone: boolean;
  appDir: string;
  log: (message: string) => void;
}) {
  const run = (...args: string[]) => output(adb, ['-s', serial, ...args]);
  const sdk = yield* expoSdk(appDir);
  const oldestSdk = Number.parseInt(OLDEST_ON_ANDROID, 10);
  if (sdk < oldestSdk) {
    return yield* new Failure({
      message: `This app uses Expo SDK ${sdk}, whose Expo Go for Android shows its developer menu over every story. An Android device needs Expo SDK ${oldestSdk} or newer; an iPhone simulator works.`,
    });
  }
  const installed = Effect.map(run('shell', 'dumpsys', 'package', 'host.exp.exponent'), (said) => /versionName=(\S+)/.exec(said)?.[1]);
  const have = yield* installed;
  if (have && Number.parseInt(have, 10) === sdk && have.localeCompare(OLDEST_ON_ANDROID, 'en', { numeric: true }) >= 0) return have;
  if (have && isPhone)
    return yield* new Failure({
      message: `The phone has Expo Go ${have}, and this app needs one for Expo SDK ${sdk}, ${OLDEST_ON_ANDROID} or newer. storydiff does not replace it, because that deletes its data (a login, the data of projects). Update or uninstall it, and run storydiff again.`,
    });
  const url = yield* expoGoUrl(sdk, 'android');
  log(`${have ? `Replacing Expo Go ${have}` : 'Installing Expo Go'} on the device for SDK ${sdk} (once): ${url}`);
  const apk = path.join(yield* (yield* FileSystem).makeTempDirectoryScoped({ prefix: 'storydiff-expo-go-' }), 'expo-go.apk');
  yield* Effect.catchTag(downloadTo(apk, url), 'Failure', offline(sdk, 'android'));
  if (have) yield* run('uninstall', 'host.exp.exponent'); // Android does not install an older version over a newer one
  // -g: with every permission, so that no dialog covers a story. On a phone its owner decides.
  yield* run('install', ...(isPhone ? [] : ['-g']), apk);
  return yield* installed;
}, Effect.scoped);
