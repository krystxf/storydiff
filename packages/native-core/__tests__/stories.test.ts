// The stories of a React Native capture pass (actions/react-native/scripts/stories.ts) on a fake
// device, with a fake of the checks, which ask the app where the story on screen is. A whole pass
// with an app that says nothing is in packages/cli/__tests__/native-capture.test.ts.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import * as Effect from 'effect/Effect';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Option from 'effect/Option';
import { WebSocketConstructor } from 'effect/socket/Socket';
import * as TestClock from 'effect/testing/TestClock';
import { PNG } from 'pngjs';

import { captureStories } from '../../../actions/react-native/scripts/stories.ts';
import { png, run, tempDir } from './helpers.ts';

it('saves the screenshot as it was cut to the story', async () => {
  const outDir = tempDir();
  const capture = captureStories(
    { entries: { 'avatar--small': { id: 'avatar--small', title: 'Avatar', name: 'Small', type: 'story' } } },
    {
      platform: 'ios',
      outDir,
      themes: ['light'],
      appUrl: null,
      device: {
        prepare: Effect.void,
        resetApp: Effect.void,
        stopApp: Effect.void,
        openUrl: () => Effect.void,
        screenshot: Effect.succeed(png(4, 8, [10, 20, 30, 255])),
        saveCrashLogs: () => Effect.succeed([]),
        getAppearance: Effect.succeed('light'),
        setAppearance: () => Effect.void,
        statusBarHeight: Effect.succeed(0),
      },
      metro: {
        metroPort: 1,
        server: 'http://127.0.0.1:1',
        logFile: '',
        waitFor: (_what, attempt) => Effect.map(attempt, Option.getOrThrow),
      },
      a11y: {
        check: ({ screenshot: { width, data } }) => Effect.succeed({ screenshot: { width, height: 1, data: data.subarray(0, width * 4) } }),
        status: () => ({ checked: false, stories: 0 }),
      },
    },
  );
  const clock = Effect.forever(
    Effect.andThen(
      TestClock.adjust('1 second'),
      Effect.promise(() => setImmediate()),
    ),
  );
  const { manifest } = await run(
    Effect.raceFirst(capture, clock).pipe(
      Effect.provide(TestClock.layer()),
      Effect.provideService(FetchHttpClient.Fetch, async () => new Response('ok')),
      Effect.provideService(WebSocketConstructor, () => assert.fail('only the checks ask the app')),
    ),
  );
  const { width, height, data } = PNG.sync.read(fs.readFileSync(path.join(outDir, manifest[0]!.file!)));
  assert.deepEqual([width, height, ...data.subarray(0, 4)], [4, 1, 10, 20, 30, 255]);
});
