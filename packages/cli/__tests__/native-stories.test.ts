// The stories of a React Native capture pass (src/native/react-native/stories.ts) on a fake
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

import { captureStories } from '../src/native/react-native/stories.ts';
import { runEffect, tempDir } from './helpers.ts';

/** A w×h PNG filled with `color`. */
function png(w: number, h: number, color: [number, number, number, number]): Buffer {
  const img = new PNG({ width: w, height: h });
  for (let i = 0; i < img.data.length; i += 4) img.data.set(color, i);
  return PNG.sync.write(img);
}

type A11y = Parameters<typeof captureStories>[1]['a11y'];

/** Capture these stories. The device shows `screens`, one for each screenshot, and the last one from then on. */
async function capture(names: string[], screens: Buffer[], check: A11y['check']) {
  const outDir = tempDir('storydiff-stories-');
  const stories = names.map((name) => ({ id: `avatar--${name.toLowerCase()}`, title: 'Avatar', name, type: 'story' }));
  const pass = captureStories(
    { entries: Object.fromEntries(stories.map((s) => [s.id, s])) },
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
        screenshot: Effect.sync(() => (screens.length > 1 ? screens.shift()! : screens[0]!)),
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
      a11y: { check, status: () => ({ checked: false, reason: '' }) },
    },
  );
  const clock = Effect.forever(
    Effect.andThen(
      TestClock.adjust('1 second'),
      Effect.promise(() => setImmediate()),
    ),
  );
  const { manifest } = await runEffect(
    Effect.raceFirst(pass, clock).pipe(
      Effect.provide(TestClock.layer()),
      Effect.provideService(FetchHttpClient.Fetch, async () => new Response('ok')),
      Effect.provideService(WebSocketConstructor, () => assert.fail('only the checks ask the app')),
    ),
  );
  return manifest.map((m) => PNG.sync.read(fs.readFileSync(path.join(outDir, m.file!))));
}

it('saves the screenshot as it was cut to the story', async () => {
  const [shot] = await capture(['Small'], [png(4, 8, [10, 20, 30, 255])], ({ screenshot: { width, data } }) =>
    Effect.succeed({ screenshot: { width, height: 1, data: data.subarray(0, width * 4) } }),
  );
  assert.deepEqual([shot!.width, shot!.height, ...shot!.data.subarray(0, 4)], [4, 1, 10, 20, 30, 255]);
});

it('waits for the next story to replace what a long screenshot left on the screen', async () => {
  const [small, left, large] = [png(4, 8, [1, 1, 1, 255]), png(4, 8, [2, 2, 2, 255]), png(4, 8, [3, 3, 3, 255])];
  // Each screen until it settled, the one of before for a while, and the first story again: at the end the pass asks for it.
  const screens = [small, small, left, left, left, left, large, large, small];
  const shots = await capture(['Small', 'Large'], screens, ({ storyId, screenshot, nextScreen }) =>
    Effect.as(storyId === 'avatar--small' ? nextScreen : Effect.void, { screenshot }),
  );
  assert.deepEqual(
    shots.map((shot) => shot.data[0]),
    [1, 3],
  );
});
