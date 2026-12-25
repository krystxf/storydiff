// Metro, as the start command runs it: it bundles the app, and Storybook's channel server runs in it.

import { closeSync, openSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientResponse from 'effect/http/HttpClientResponse';
import * as Option from 'effect/Option';
import * as ChildProcess from 'effect/process/ChildProcess';
import * as Schedule from 'effect/Schedule';
import * as Schema from 'effect/Schema';

import type { Platform } from '../../../packages/native-core/scripts/lib.ts';
import { attempt, Failure } from '../../../packages/native-core/scripts/runtime.ts';

export const portInUse = (port: number): Effect.Effect<boolean> =>
  Effect.callback((resume) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resume(Effect.succeed(true));
    });
    socket.once('error', () => resume(Effect.succeed(false)));
  });

const manifestSchema = Schema.Struct({ launchAsset: Schema.Struct({ url: Schema.String }) });

/**
 * Let Metro build the bundle that the app will ask for, as soon as Metro answers; it ends when the bundle
 * is there. HEAD builds without a download, and is sent again after 5 minutes, where Node's fetch gives up:
 * it joins the build. It fails for a start command that is not Expo CLI's.
 */
export const buildBundle = (metroPort: number, platform: Platform) =>
  HttpClient.get(`http://127.0.0.1:${metroPort}/`, { headers: { accept: 'application/expo+json', 'expo-platform': platform } }).pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(manifestSchema)),
    Effect.flatMap(({ launchAsset }) => HttpClient.head(launchAsset.url)),
    Effect.retry({
      while: (e) => e._tag === 'HttpClientError' && e.reason._tag === 'TransportError',
      schedule: Schedule.spaced('1 second'),
    }),
    Effect.provide(FetchHttpClient.layer),
  );

/** The start command quit while the capture still needed it. */
export class MetroExited extends Data.TaggedError('MetroExited')<{ readonly message: string }> {}

type MetroOptions = {
  startCommand: string;
  /** The Expo app's folder: Metro starts there. */
  appDir: string;
  outDir: string;
  metroPort: number;
  wsPort: number;
  readyTimeoutMs: number;
};

export type Metro = Effect.Success<ReturnType<typeof startMetro>>;

/** Start Metro. The scope stops it, and closes only when the channel server's port is free again. */
export const startMetro = Effect.fnUntraced(function* (c: MetroOptions) {
  const { metroPort, wsPort } = c;
  // The next pass binds the same port.
  yield* Effect.addFinalizer(() =>
    Effect.repeat(portInUse(wsPort), { while: (isInUse) => isInUse, schedule: Schedule.spaced('200 millis'), times: 50 }),
  );
  const logFile = path.join(c.outDir, 'metro.log');
  // Metro writes to it itself, so it needs the descriptor, which Effect's files do not give.
  const logFd = yield* Effect.acquireRelease(
    attempt(() => openSync(logFile, 'w')),
    (fd) => Effect.sync(() => closeSync(fd)),
  );
  // A process group of its own (Effect's default), so the whole Metro tree is stopped at once.
  const metro = yield* ChildProcess.make('bash', ['-c', c.startCommand], {
    cwd: c.appDir,
    stdin: 'ignore',
    stdout: logFd,
    stderr: logFd,
    forceKillAfter: '10 seconds',
    extendEnv: true,
    env: {
      CI: '1',
      RCT_METRO_PORT: String(metroPort),
      STORYBOOK_ENABLED: 'true',
      STORYBOOK_DISABLE_UI: 'true',
      STORYBOOK_WS_HOST: '127.0.0.1',
      STORYBOOK_WS_PORT: String(wsPort),
      STORYBOOK_DISABLE_TELEMETRY: 'true',
      EXPO_NO_TELEMETRY: '1',
    },
  });

  /** Try once a second until there is something, for as long as Metro runs. */
  const waitFor = <A, E, R>(what: string, attempt: Effect.Effect<Option.Option<A>, E, R>, timeoutMs = c.readyTimeoutMs) =>
    attempt.pipe(
      Effect.repeat({ until: Option.isSome, schedule: Schedule.spaced('1 second') }),
      Effect.map(Option.getOrThrow),
      Effect.raceFirst(
        Effect.flatMap(metro.exitStatus, (status) => {
          const how = status._tag === 'Exited' ? status.code : status.signal;
          return new MetroExited({ message: `Metro exited (${how}) while waiting for ${what}` });
        }),
      ),
      Effect.timeoutOrElse({
        duration: timeoutMs,
        orElse: () => new Failure({ message: `Timed out after ${timeoutMs / 1000}s waiting for ${what}` }),
      }),
    );

  return { metroPort, server: `http://127.0.0.1:${wsPort}`, logFile, waitFor };
});
