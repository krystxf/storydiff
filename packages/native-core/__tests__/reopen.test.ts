// When the React Native capture opens the app again (actions/react-native/scripts/app.ts), against a fake
// device and a fake Metro. No simulator needed, and no real time.

import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import { layerNoop } from 'effect/FileSystem';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Option from 'effect/Option';
import * as Schedule from 'effect/Schedule';
import * as TestClock from 'effect/testing/TestClock';

import { storybookApp } from '../../../actions/react-native/scripts/app.ts';
import type { Driver } from '../../../actions/react-native/scripts/driver.ts';
import type { Metro } from '../../../actions/react-native/scripts/metro.ts';
import { fakeCommands } from './fake-commands.ts';

const OPENING = '› Opening exp://127.0.0.1:1 on iPhone\n';

describe('opening the app again', () => {
  before(() => mock.method(console, 'warn', () => {}));

  /** The seconds at which the capture opened the app. The story renders after that. */
  const reopenedAt = (when: { opened: number; bundled: number | null }, appUrl: string | null = null) =>
    Effect.gen(function* () {
      let second = 0;
      const reopened: number[] = [];
      let heads = 0;
      let finishBundle = (): void => {};
      const bundle = new Promise<Response>((resolve) => (finishBundle = () => resolve(new Response())));
      const fetch: typeof globalThis.fetch = async (_url, init) => {
        if (init?.method === 'POST') return new Response('', { status: second > (reopened[0] ?? 200) + 10 ? 200 : 408 });
        // Metro does not listen yet; later Node's fetch gives up on the first request for the bundle.
        if (second < 3 || (init?.method === 'HEAD' && !heads++)) throw new TypeError('fetch failed');
        if (init?.method === 'HEAD') return bundle;
        return when.bundled === null
          ? new Response('no manifest')
          : Response.json({ launchAsset: { url: 'http://127.0.0.1:1/index.bundle' } });
      };
      const nothing = Effect.succeed('');
      const device: Driver = {
        prepare: nothing,
        resetApp: nothing,
        stopApp: nothing,
        openUrl: () => Effect.sync(() => reopened.push(second)),
        screenshot: Effect.succeed(new Uint8Array()),
        saveCrashLogs: () => Effect.succeed([]),
        getAppearance: nothing,
        setAppearance: () => nothing,
        statusBarHeight: Effect.succeed(0),
      };
      const waitFor: Metro['waitFor'] = (_what, attempt) =>
        attempt.pipe(
          Effect.repeat({ until: Option.isSome, schedule: Schedule.spaced('1 second') }),
          Effect.map(Option.getOrThrow),
          Effect.orDie,
        );
      const app = storybookApp({
        platform: 'ios',
        device,
        metro: { metroPort: 1, server: 'http://127.0.0.1:2', logFile: 'metro.log', waitFor },
        appUrl,
        firstStory: { id: 's', title: 'S', name: 'S' },
        launchTheme: 'light',
      });
      const log = () => Effect.sync(() => OPENING + (second >= when.opened ? 'Waiting on http://localhost:1\n' : ''));
      const launch = yield* app.launch.pipe(
        Effect.provideService(FetchHttpClient.Fetch, fetch),
        Effect.provide(layerNoop({ readFileString: log })),
        Effect.forkChild,
      );
      for (; second < 200; second++) {
        if (second === when.bundled) finishBundle();
        yield* TestClock.adjust('1 second');
      }
      yield* Fiber.interrupt(launch);
      assert.equal(reopened.length, 1);
      return reopened;
    }).pipe(Effect.provide([TestClock.layer(), fakeCommands(() => ({}))]), Effect.runPromise);

  it('opens it at once when the bundle came after the app stopped waiting for it', async () => {
    const [at = 0] = await reopenedAt({ opened: 20, bundled: 100 });
    assert.ok(at >= 100 && at <= 105, `opened again after ${at} s`);
  });

  it('leaves an app alone that still waits for the bundle, also when installing it took long', async () => {
    const [at = 0] = await reopenedAt({ opened: 90, bundled: 100 });
    assert.ok(at >= 180, `opened again after ${at} s`);
  });

  it('opens it after 3 minutes when Metro has no manifest', async () => {
    const [at = 0] = await reopenedAt({ opened: 20, bundled: null });
    assert.ok(at >= 180, `opened again after ${at} s`);
  });

  it('opens an app that the start command does not open once the bundle is there', async () => {
    const [at = 0] = await reopenedAt({ opened: 0, bundled: 100 }, 'exp://127.0.0.1:1');
    assert.ok(at >= 100 && at <= 105, `opened after ${at} s`);
  });
});
