// Expo Go on the Android device that device.ts prepares.

import { createRequire } from 'node:module';
import path from 'node:path';

import type * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as HttpClient from 'effect/http/HttpClient';
import type { HttpClientError } from 'effect/http/HttpClientError';
import type { HttpClientResponse } from 'effect/http/HttpClientResponse';
import * as Schema from 'effect/Schema';

import { parseJson } from '../../../packages/native-core/scripts/lib.ts';
import { attempt, Failure } from '../../../packages/native-core/scripts/runtime.ts';

const expoPackageSchema = Schema.Struct({ version: Schema.String });
/** The Expo Go builds by SDK version. The entries of old SDKs name none. */
const expoVersionsSchema = Schema.Struct({
  data: Schema.Struct({
    sdkVersions: Schema.Record(
      Schema.String,
      Schema.Struct({
        androidClientUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
        androidClientVersion: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  }),
});

/** What `body` reads from the answer of a URL, within `limit`; `failure` starts the message when there is none. */
const download = <A>(
  url: string,
  limit: Duration.Input & string,
  failure: string,
  body: (res: HttpClientResponse) => Effect.Effect<A, HttpClientError>,
) =>
  HttpClient.get(url).pipe(
    Effect.filterOrFail(
      (res) => res.status >= 200 && res.status < 300,
      (res) => new Failure({ message: `${failure}: ${res.status}` }),
    ),
    Effect.flatMap(body),
    Effect.timeoutOrElse({ duration: limit, orElse: () => new Failure({ message: `${failure} within ${limit}` }) }),
    Effect.provide(FetchHttpClient.layer),
  );

/** Install the Expo Go build Expo CLI would pick for the SDK of the app in `appDir`, granting all runtime permissions (-g). */
export const installExpoGo = Effect.fnUntraced(function* <E, R>(
  adb: (...args: string[]) => Effect.Effect<string, E, R>,
  appDir: string,
  log: (message: string) => void,
) {
  const fs = yield* FileSystem;
  // npm and yarn install it in the root of a workspace.
  const expoPackage = yield* attempt(() => createRequire(path.resolve(appDir, 'package.json')).resolve('expo/package.json'));
  const expo = yield* parseJson(expoPackageSchema, yield* fs.readFileString(expoPackage), expoPackage);
  const sdk = `${expo.version.split('.')[0]}.0.0`;
  const versions = yield* download('https://api.expo.dev/v2/versions/latest', '30 seconds', 'Cannot read Expo versions', (res) => res.text);
  const { data } = yield* parseJson(expoVersionsSchema, versions, 'The list of Expo versions');
  const entry = data.sdkVersions[sdk];
  if (!entry?.androidClientUrl) return yield* new Failure({ message: `No Expo Go build for SDK ${sdk}` });

  const installed = (yield* adb('shell', 'dumpsys package host.exp.exponent')).match(/versionName=(\S+)/)?.[1];
  if (installed && installed === entry.androidClientVersion) return log(`Expo Go ${installed} already installed`);
  log(`Installing Expo Go ${entry.androidClientVersion ?? '(unknown version)'} for SDK ${sdk}…`);
  const apk = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'expo-go-' }), 'expo-go.apk');
  // About 100 MB: a download that takes longer than 10 minutes is stuck.
  const bytes = yield* download(entry.androidClientUrl, '10 minutes', 'Cannot download Expo Go', (res) => res.arrayBuffer);
  yield* fs.writeFile(apk, new Uint8Array(bytes));
  // -d: the app's SDK can need an older Expo Go than the installed one.
  yield* adb('install', '-r', '-d', '-g', apk);
}, Effect.scoped);
