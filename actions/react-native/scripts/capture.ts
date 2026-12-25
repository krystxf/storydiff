// Screenshot every React Native Storybook story (per appearance) on a prepared device.
//
//   node capture.ts --platform ios|android --device-id <udid|serial> --out <dir>
//                    [--themes light,dark] [--app-dir .] [--config-path .rnstorybook]
//
// Env: STORYDIFF_START_COMMAND  starts Metro and opens the app on the device
//                         (default: npx expo start --<platform> --localhost --no-dev --minify)
//      STORYDIFF_WS_PORT        Storybook channel server port (default 7007); Metro gets a free port
//                         through RCT_METRO_PORT
//      STORYDIFF_SCREENSHOT_MASK  iOS: `simctl io screenshot --mask` (ignored, alpha or black; default: black)
//      STORYDIFF_A11Y           false: skip the accessibility checks (see nativeA11yRun)
//      STORYDIFF_SCREEN_SCALE   screenshot pixels per point (default: the screenshot's width over the
//                         app's root view, as the app reports it)
//      STORYDIFF_READY_TIMEOUT  seconds to wait for Metro + the app to come up (default 600)
//      STORYDIFF_APP_URL        open the app on this URL once Metro listens ("{port}" is Metro's port),
//                         for a start command that does not open it (the storydiff CLI: Expo CLI
//                         would pick the simulator itself)
//      STORYDIFF_KEEP_APP       true: leave the data of Expo Go on the Android device alone (with
//                         STORYDIFF_APP_URL; see manifestServer in driver.ts)
//      STORYDIFF_IGNORE_STORY_NAMES
//      STORYDIFF_SAME_SCREEN_CHECK  false: never stop a capture whose stories all look the same
//                         (see "The app stopped rendering" below)
//      STORYDIFF_CHANGE_TIMEOUT_MS  how long to wait for the screen to move off the previous story
//                         (default 6000; the tests shorten it)
//
// The start command runs with STORYBOOK_ENABLED=true (Metro swaps the app entry for Storybook),
// STORYBOOK_DISABLE_UI=true (the story renders alone, without the on-device sidebar) and the
// Storybook channel server on 127.0.0.1:STORYDIFF_WS_PORT. The app connects to that server, which
// lists stories (GET /index.json) and switches them (POST /select-story-sync/:id, answered once
// the story rendered). Each "theme" is the device appearance (light/dark).
//
// The app stopped rendering: the channel server answers for a story once Storybook's preview took
// it, also when the screen shows Expo Go's error page instead. So when several stories in a row get
// the same screenshot, or the pass ends, the app is asked for another story (see native-core's
// same-screen.ts); if the screen does not move for it either, the app is reopened and those stories
// are captured again, and the second time the capture fails, with the screen in
// <out>/stuck-screen.png.
//
// Writes <out>/<safeId(storyId)>__<theme>.png, <out>/manifest.json (with each story's accessibility
// results), <out>/a11y.json (whether the checks ran, and why not), <out>/metro.log (plus
// <out>/failure.png, the device screen, and any Expo Go crash logs as <out>/crash-*, when the
// capture fails). A failed capture writes no manifest.json.

import path from 'node:path';

import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as Schedule from 'effect/Schedule';
import { layerWebSocketConstructorGlobal } from 'effect/socket/Socket';

import { freePort } from '../../../packages/cli/src/free-port.ts';
import { nativeA11yRun } from '../../../packages/cli/src/native-a11y/story.ts';
import { lastLines, parseThemes, stopWithParent } from '../../../packages/native-core/scripts/capture-common.ts';
import { messageOf } from '../../../packages/native-core/scripts/errors.ts';
import { isPlatform, parseJson, scriptArgs, storybookIndexSchema, type Platform } from '../../../packages/native-core/scripts/lib.ts';
import { attempt, Failure, runMain } from '../../../packages/native-core/scripts/runtime.ts';
import { STUCK_SCREEN_FILE } from '../../../packages/native-core/scripts/same-screen.ts';
import { storyIndex } from './channel.ts';
import { androidDriver, iosDriver, setUpDevice } from './driver.ts';
import { MetroExited, portInUse, startMetro } from './metro.ts';
import { captureStories } from './stories.ts';

const USAGE =
  'Usage: capture.ts --platform ios|android --device-id <udid|serial> --out <dir> [--themes light,dark] [--app-dir .] [--config-path .rnstorybook]';

type Pass = {
  platform: Platform;
  deviceId: string;
  outDir: string;
  /** The Expo app's folder: Metro starts there. */
  appDir: string;
  /** Device appearances. */
  themes: ReturnType<typeof parseThemes>;
  wsPort: number;
  readyTimeoutMs: number;
  startCommand: string;
};

/**
 * Expo CLI quits when a slow simulator does not open the app in time ("Operation timed out"): then start
 * it again. Not for an app that the capture opens itself, which tries that again without a new start.
 */
const restartMetro = Schedule.recurs(2).pipe(
  Schedule.while(({ input }) => !process.env.STORYDIFF_APP_URL && input instanceof Failure && input.cause instanceof MetroExited),
  Schedule.tap(({ input }) => Effect.sync(() => console.warn(`${messageOf(input)}\n  ! starting it again`))),
);

/** Start Metro and the app on the device, capture every story in every theme, and put everything back. */
const capturePass = Effect.fnUntraced(function* (pass: Pass) {
  const { platform, deviceId, outDir, appDir, themes, wsPort, readyTimeoutMs, startCommand } = pass;
  const fs = yield* FileSystem;
  const startedAt = yield* Clock.currentTimeMillis;
  // A fresh Metro port per pass, so it never clashes with the previous pass's server shutting down.
  const metroPort = yield* freePort;
  const appUrl = process.env.STORYDIFF_APP_URL?.replaceAll('{port}', String(metroPort)) || null;
  const device = yield* (platform === 'ios' ? iosDriver : androidDriver)({
    deviceId,
    outDir,
    wsPort,
    metroPort,
    opensApp: Boolean(appUrl),
  });
  yield* setUpDevice(device, themes[0]);
  const metro = yield* startMetro({ startCommand, appDir, outDir, metroPort, wsPort, readyTimeoutMs });

  // The app answers over the Storybook channel when it has storydiff's decorator
  // (packages/cli/src/native-a11y/probe.ts); without it a screenshot is the whole screen, and no story
  // gets accessibility results: a11y.json says why.
  const top = yield* device.statusBarHeight;
  const a11y = yield* nativeA11yRun({
    channel: metro.server,
    platform,
    enabled: process.env.STORYDIFF_A11Y?.toLowerCase() !== 'false',
    scale: Number(process.env.STORYDIFF_SCREEN_SCALE) || undefined,
    top,
  });

  const { manifest, total } = yield* metro.waitFor('the Storybook channel server', storyIndex(metro.server)).pipe(
    Effect.flatMap((text) => parseJson(storybookIndexSchema, text, 'The index of the Storybook channel server')),
    Effect.flatMap((index) => captureStories(index, { platform, outDir, themes, appUrl, device, metro, a11y })),
    Effect.catch((cause) =>
      Effect.gen(function* () {
        yield* Effect.ignore(Effect.flatMap(device.screenshot, (png) => fs.writeFile(path.join(outDir, 'failure.png'), png)));
        const crashes = yield* Effect.orElseSucceed(device.saveCrashLogs(outDir, startedAt), () => []);
        const crashLogs = crashes.length
          ? `Expo Go crash logs: ${crashes.map((f) => path.basename(f)).join(', ')}`
          : 'No Expo Go crash logs.';
        return yield* new Failure({ message: [cause.message, crashLogs, yield* lastLines(metro.logFile, 40)].join('\n'), cause });
      }),
    ),
  );
  return { manifest, total, a11yStatus: a11y.status() };
}, Effect.scoped);

const capture = Effect.gen(function* () {
  const args = yield* scriptArgs(
    {
      platform: { type: 'string' },
      'device-id': { type: 'string' },
      out: { type: 'string' },
      themes: { type: 'string' },
      'app-dir': { type: 'string' },
      'config-path': { type: 'string' },
    },
    USAGE,
  );
  const { platform, 'device-id': deviceId, out: outDir } = args;
  const appDir = args['app-dir'] || '.';
  const configPath = args['config-path'] || '.rnstorybook'; // in appDir
  const wsPort = parseInt(process.env.STORYDIFF_WS_PORT || '7007', 10);
  const readyTimeout = process.env.STORYDIFF_READY_TIMEOUT?.trim() || '600';
  const readyTimeoutMs = Number(readyTimeout) * 1000;

  if (!isPlatform(platform) || !deviceId || !outDir) return yield* new Failure({ message: USAGE });
  // parseInt read "10m" as 10 s, and a word as NaN: no timeout at all.
  if (!/^\d+$/.test(readyTimeout) || !readyTimeoutMs) {
    return yield* new Failure({
      message: `STORYDIFF_READY_TIMEOUT (the ready-timeout input) must be a number of seconds, like 600, not "${readyTimeout}".`,
    });
  }
  const themes = yield* attempt(() => parseThemes(args.themes));
  const startCommand = process.env.STORYDIFF_START_COMMAND || `npx expo start --${platform} --localhost --no-dev --minify`;

  const fs = yield* FileSystem;
  yield* fs.makeDirectory(outDir, { recursive: true });
  const manifestPath = path.join(outDir, 'manifest.json');
  // Nothing from an earlier run into this folder may pass for this run's result.
  for (const file of [manifestPath, path.join(outDir, STUCK_SCREEN_FILE)]) yield* fs.remove(file, { force: true });

  // The base commit may predate Storybook: every head story then reports as added.
  if (!(yield* fs.exists(path.join(appDir, configPath)))) {
    console.log(`No ${path.join(appDir, configPath)} in this commit; recording no stories.`);
    return yield* fs.writeFileString(manifestPath, '[]');
  }
  if (yield* portInUse(wsPort)) {
    return yield* new Failure({ message: `Port ${wsPort} is already in use. Stop any running Storybook/Metro or set STORYDIFF_WS_PORT.` });
  }

  const pass = { platform, deviceId, outDir, appDir, themes, wsPort, readyTimeoutMs, startCommand };
  const { manifest, total, a11yStatus } = yield* capturePass(pass).pipe(
    Effect.retry(restartMetro),
    Effect.provide(layerWebSocketConstructorGlobal),
  );
  yield* fs.writeFileString(manifestPath, JSON.stringify(manifest, null, 2));
  yield* fs.writeFileString(path.join(outDir, 'a11y.json'), JSON.stringify(a11yStatus, null, 2));
  if (a11yStatus.checked) {
    console.log(
      `accessibility: checked ${a11yStatus.stories} screenshots (median ${a11yStatus.ms.probe} ms asking the app, ${a11yStatus.ms.check} ms checking)`,
    );
  }
  const ok = manifest.filter((m) => m.file).length;
  console.log(`captured ${ok}/${total} ${platform} screenshots (themes: ${themes.join(', ')}) -> ${outDir}`);
  if (ok < total) process.exitCode = 1;
});

stopWithParent();
runMain(capture);
