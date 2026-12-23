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
//      STORYDIFF_SCREEN_SCALE   screenshot pixels per point, for the accessibility checks (default:
//                         the screenshot's width over the app's root view, as the app reports it)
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

import crypto from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import * as Clock from 'effect/Clock';
import type * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientRequest from 'effect/http/HttpClientRequest';
import * as HttpClientResponse from 'effect/http/HttpClientResponse';
import * as Option from 'effect/Option';
import * as ChildProcess from 'effect/process/ChildProcess';
import * as Schedule from 'effect/Schedule';
import { layerWebSocketConstructorGlobal } from 'effect/socket/Socket';

import { freePort } from '../../../packages/cli/src/free-port.ts';
import { nativeA11yRun } from '../../../packages/cli/src/native-a11y/story.ts';
import { storyFiles } from '../../../packages/cli/src/story-file.ts';
import { lastLines, parseThemes, THEMES } from '../../../packages/native-core/scripts/capture-common.ts';
import { messageOf } from '../../../packages/native-core/scripts/errors.ts';
import {
  isPlatform,
  listStories,
  parseJson,
  readPng,
  safeId,
  scriptArgs,
  type ManifestEntry,
  type Platform,
  type Story,
  type StorybookIndex,
} from '../../../packages/native-core/scripts/lib.ts';
import { attempt, Failure, runMain } from '../../../packages/native-core/scripts/runtime.ts';
import {
  appearanceUnchanged,
  sameScreenCheck,
  storyList,
  stuckScreenMessage,
  STUCK_SCREEN_FILE,
} from '../../../packages/native-core/scripts/same-screen.ts';
import { androidDriver, iosDriver } from './driver.ts';

/** Reopen the app when no story rendered this long after the start command opened it. */
const RELAUNCH_AFTER_MS = 180_000;
const MAX_RELAUNCHES = 3;
/** Reopens per pass after the app stopped answering mid-capture (e.g. Expo Go crashed). */
const MAX_RECOVERIES = 3;
/**
 * Stop the pass after this many stories in a row did not render with no reopen left: each would
 * still take about 19 s of retries, and the app is gone.
 */
const MAX_LOST_IN_A_ROW = 2;
/** A slow simulator can time out opening the app; then try again this soon. */
const REOPEN_RETRY_MS = 30_000;
/** How long to wait for the screen to move off the previous story (two stories may look alike). */
const CHANGE_TIMEOUT_MS = Number(process.env.STORYDIFF_CHANGE_TIMEOUT_MS) || 6000;

const USAGE =
  'Usage: capture.ts --platform ios|android --device-id <udid|serial> --out <dir> [--themes light,dark] [--app-dir .] [--config-path .rnstorybook]';

/** The last line of an error, e.g. "Operation timed out" from a failed simctl command. */
const lastLine = (e: unknown): string => messageOf(e).trim().split('\n').at(-1)?.trim() ?? '';

const isSameFrame = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0;
/** A short key of a screenshot: equal for byte-identical ones. */
const frameKey = (png: Uint8Array): string => crypto.createHash('sha1').update(png).digest('hex');

const portInUse = (port: number): Effect.Effect<boolean> =>
  Effect.callback((resume) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resume(Effect.succeed(true));
    });
    socket.once('error', () => resume(Effect.succeed(false)));
  });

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

/** Start Metro and the app on the device, capture every story in every theme, and put everything back. */
const capturePass = Effect.fnUntraced(function* (pass: Pass) {
  const { platform, deviceId, outDir, themes, wsPort } = pass;
  const fs = yield* FileSystem;
  const startedAt = yield* Clock.currentTimeMillis;
  // A fresh Metro port per pass, so it never clashes with the previous pass's server shutting down.
  const metroPort = yield* freePort;
  const appUrl = process.env.STORYDIFF_APP_URL?.replaceAll('{port}', String(metroPort)) || null;
  let isAppOpened = !appUrl; // otherwise the start command opens the app
  const device = yield* (platform === 'ios' ? iosDriver : androidDriver)({
    deviceId,
    outDir,
    wsPort,
    metroPort,
    opensApp: Boolean(appUrl),
  });

  // What is set up here is undone in the opposite order: Metro stops, then the app, and the
  // appearance is put back last. A second Ctrl+C reaches the command that does it, and a device can
  // stop answering: so it gets another try and a time limit.
  yield* Effect.acquireRelease(
    Effect.orElseSucceed(device.getAppearance, () => ''),
    (appearance) =>
      THEMES.has(appearance)
        ? Effect.ignore(device.setAppearance(appearance).pipe(Effect.retry({ times: 1 }), Effect.timeout('10 seconds')))
        : Effect.void,
    { interruptible: true },
  );
  yield* Effect.addFinalizer(() => Effect.timeoutOption(device.stopApp, '10 seconds'));
  yield* device.prepare;
  yield* device.resetApp;
  // The app takes some styling from the appearance it launches in (iOS and Android paint the
  // system-bar areas in it), so always launch in the first theme: every pass, and every reopen
  // below, then starts from the same state.
  yield* device.setAppearance(themes[0]);

  // The next pass binds the same port.
  yield* Effect.addFinalizer(() =>
    Effect.repeat(portInUse(wsPort), { while: (isInUse) => isInUse, schedule: Schedule.spaced('200 millis'), times: 50 }),
  );
  const logFile = path.join(outDir, 'metro.log');
  // Metro writes to it itself, so it needs the descriptor, which Effect's files do not give.
  const logFd = yield* Effect.acquireRelease(
    attempt(() => openSync(logFile, 'w')),
    (fd) => Effect.sync(() => closeSync(fd)),
  );
  // A process group of its own (Effect's default), so the whole Metro tree is stopped at once.
  const metro = yield* ChildProcess.make('bash', ['-c', pass.startCommand], {
    cwd: pass.appDir,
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

  const server = `http://127.0.0.1:${wsPort}`;
  /** What the Storybook channel server answers: none when it says no, or nothing in time. */
  const ask = (method: 'GET' | 'POST', pathname: string, limit: Duration.Input) =>
    HttpClient.execute(HttpClientRequest.make(method)(server + pathname)).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((res) => res.text),
      Effect.timeout(limit),
      Effect.option,
      Effect.provide(FetchHttpClient.layer),
    );

  /** Try once a second until there is something, for as long as Metro runs. */
  const waitFor = <A, E, R>(what: string, attempt: Effect.Effect<Option.Option<A>, E, R>, timeoutMs = pass.readyTimeoutMs) =>
    attempt.pipe(
      Effect.repeat({ until: Option.isSome, schedule: Schedule.spaced('1 second') }),
      Effect.map(Option.getOrThrow),
      Effect.raceFirst(
        Effect.flatMap(metro.exitStatus, (status) => {
          const how = status._tag === 'Exited' ? status.code : status.signal;
          return new Failure({ message: `Metro exited (${how}) while waiting for ${what}` });
        }),
      ),
      Effect.timeoutOrElse({
        duration: timeoutMs,
        orElse: () => new Failure({ message: `Timed out after ${timeoutMs / 1000}s waiting for ${what}` }),
      }),
    );

  /** Stop the app, drop its cached bundle and open it again on the start command's URL. */
  const reopenApp = (url: string) => Effect.andThen(device.resetApp, device.openUrl(url));

  /** The URL the start command opened the app with (Expo CLI logs "› Opening <url> on <device>"). */
  const openedUrl = Effect.gen(function* () {
    if (appUrl) return isAppOpened ? appUrl : null;
    const log = stripVTControlCharacters(yield* fs.readFileString(logFile));
    return log.match(/\u203A Opening (\S+) on /)?.[1] ?? null;
  });

  /** Select a story; the channel server answers once the app reports it rendered (1 s budget per try). */
  const selectStory = (id: string, tries: number) =>
    ask('POST', `/select-story-sync/${encodeURIComponent(id)}`, '10 seconds').pipe(
      Effect.repeat({ until: Option.isSome, schedule: Schedule.spaced('250 millis'), times: tries - 1 }),
    );

  /**
   * Capture the selected story once it is on screen and settled. The app reports a story rendered
   * before the device has necessarily painted it (a slow CI simulator showed the previous story for
   * two whole frames), so first wait for the screen to differ from the previous story's capture,
   * then until two consecutive frames match, so late images and animations have settled too.
   */
  const storyScreenshot = Effect.fnUntraced(function* (previous: Uint8Array | null) {
    yield* Effect.sleep('200 millis');
    let frame = yield* Effect.repeat(device.screenshot, {
      until: (png) => !previous || !isSameFrame(png, previous),
      schedule: Schedule.spaced('300 millis').pipe(Schedule.upTo({ duration: CHANGE_TIMEOUT_MS })),
    });
    for (let i = 0; i < 10; i++) {
      yield* Effect.sleep('300 millis');
      const next = yield* device.screenshot;
      if (isSameFrame(next, frame)) return next;
      frame = next;
    }
    console.warn('  ! screen never settled; keeping the last frame');
    return frame;
  });

  /**
   * Whether the app still renders: select `story` and wait for the screen to move off `frame`.
   * Gives the new screen, or null when it stayed on `frame` (or the story did not render).
   */
  const screenMoves = Effect.fnUntraced(function* (story: Story, frame: Uint8Array) {
    if (Option.isNone(yield* selectStory(story.id, 15))) return null;
    const png = yield* storyScreenshot(frame);
    return isSameFrame(png, frame) ? null : png;
  });

  // The app answers over the Storybook channel when it has storydiff's decorator
  // (packages/cli/src/native-a11y/probe.ts); without it no story gets results, and a11y.json says why.
  const top = yield* device.statusBarHeight;
  const a11y = yield* nativeA11yRun({
    channel: server,
    platform,
    enabled: process.env.STORYDIFF_A11Y !== 'false',
    scale: Number(process.env.STORYDIFF_SCREEN_SCALE) || undefined,
    top,
  });

  const manifest: ManifestEntry[] = [];

  const captureStories = Effect.fnUntraced(function* (index: StorybookIndex) {
    const stories = yield* attempt(() => listStories(index));
    // From this folder, not appDir: an app in a submodule would give paths from the submodule's root.
    const files = yield* storyFiles(listStories(index, []), '.');
    const total = stories.length * themes.length;
    console.log(`${platform}: ${stories.length} stories × ${themes.length} themes`);
    const [firstStory] = stories;
    if (!firstStory) return total;

    const appReady = (timeoutMs: number) => waitFor('the app to connect and render a story', selectStory(firstStory.id, 1), timeoutMs);

    // The first launch may install Expo Go, then bundle: allow the full ready timeout. Expo Go
    // sometimes fails to download the bundle Metro is still building ("Failed to download asset
    // bundle") and then sits on its error screen, or it quits on a busy simulator, so reopen it
    // when no story rendered in time.
    let reopenAt = 0;
    let relaunches = 0;
    const openAndSelect = Effect.gen(function* () {
      const rendered = yield* selectStory(firstStory.id, 1);
      if (Option.isSome(rendered)) return rendered;
      if (appUrl && !isAppOpened && (yield* portInUse(metroPort))) {
        yield* Effect.match(device.openUrl(appUrl), {
          onSuccess: () => {
            isAppOpened = true;
          },
          onFailure: (e) => console.warn(`  ! opening the app failed (${lastLine(e)}); trying again`),
        });
      }
      const url = yield* openedUrl;
      if (url && !reopenAt) reopenAt = (yield* Clock.currentTimeMillis) + RELAUNCH_AFTER_MS;
      if (url && relaunches < MAX_RELAUNCHES && (yield* Clock.currentTimeMillis) > reopenAt) {
        relaunches++;
        console.warn(`  ! no story rendered yet; reopening the app (${relaunches}/${MAX_RELAUNCHES})`);
        const retryAfter = yield* Effect.match(reopenApp(url), {
          onSuccess: () => RELAUNCH_AFTER_MS,
          // e.g. simctl openurl: "Operation timed out". Not fatal: try again soon.
          onFailure: (e) => {
            console.warn(`  ! reopening failed (${lastLine(e)}); trying again in ${REOPEN_RETRY_MS / 1000}s`);
            return REOPEN_RETRY_MS;
          },
        });
        reopenAt = (yield* Clock.currentTimeMillis) + retryAfter;
      }
      return Option.none<string>();
    });
    yield* waitFor('the app to connect and render a story', openAndSelect);

    // Expo Go can crash mid-capture (seen: SIGSEGV in React Native's Scheduler while stories
    // switch). Then reopen it, wait for a story, and carry on, a few times per pass.
    let recoveries = 0;
    const recover = Effect.fnUntraced(function* (why: string, theme: string) {
      const url = yield* openedUrl;
      if (!url || recoveries >= MAX_RECOVERIES) return false;
      recoveries++;
      console.warn(`  ! ${why}; reopening the app (${recoveries}/${MAX_RECOVERIES})`);
      yield* device.setAppearance(themes[0]); // launch as the start command did
      yield* Effect.retry(
        reopenApp(url),
        Schedule.spaced(REOPEN_RETRY_MS).pipe(
          Schedule.upTo({ times: 2 }),
          Schedule.tap(({ input }) =>
            Effect.sync(() => console.warn(`  ! reopening failed (${lastLine(input)}); trying again in ${REOPEN_RETRY_MS / 1000}s`)),
          ),
        ),
      );
      yield* appReady(RELAUNCH_AFTER_MS);
      if (theme !== themes[0]) {
        yield* device.setAppearance(theme);
        yield* Effect.sleep('1 second');
        yield* appReady(120_000);
      }
      return true;
    });

    const shouldCheckSameScreen = process.env.STORYDIFF_SAME_SCREEN_CHECK !== 'false';
    /** Whether the app was reopened because it stopped rendering: the second time, the capture fails. */
    let wasReopenedWhenStuck = false;
    /** Each theme's screenshots (frameKey) by story id, to tell whether switching the appearance changed anything. */
    const framesByTheme = new Map<string, Map<string, string>>();

    /** Stories in a row that did not render once the app could not be reopened any more. */
    let lostInARow = 0;

    for (const theme of themes) {
      yield* device.setAppearance(theme);
      // Some apps restart their activity on a dark-mode switch; wait until stories render again.
      yield* Effect.sleep('1 second');
      yield* Effect.catch(appReady(120_000), (e) =>
        Effect.flatMap(recover(`no story rendered after switching to ${theme}`, theme), (isBack) =>
          isBack ? Effect.void : Effect.fail(e),
        ),
      );
      let previous: Uint8Array | null = null; // the first story is already on screen (appReady)
      /** One frameKey per story of this pass so far (null: the story failed), for sameScreenCheck. */
      const frames: (string | null)[] = [];
      /** Runs of alike stories (by their first story) that were found not to be a stuck app. */
      const alike = new Set<number>();
      const themeFrames = new Map<string, string>();
      framesByTheme.set(theme, themeFrames);

      /** Take the screenshot of a story, in `file`, and check it: its accessibility results, when there are any. */
      const captureStory = Effect.fnUntraced(function* (story: Story, file: string) {
        let rendered = yield* selectStory(story.id, 15);
        if (Option.isNone(rendered)) {
          if (yield* recover(`${story.id} did not render`, theme)) {
            previous = null; // the screen now shows the first story, not the previous capture
            rendered = yield* selectStory(story.id, 15);
          } else {
            lostInARow++;
          }
        }
        if (Option.isNone(rendered)) return yield* new Failure({ message: 'story did not render' });
        lostInARow = 0;
        const png = yield* storyScreenshot(previous);
        yield* fs.writeFile(path.join(outDir, file), png);
        previous = png;
        const frame = frameKey(png);
        themeFrames.set(story.id, frame);
        const screenshot = yield* readPng(path.join(outDir, file));
        // Results in the shape the web capture saves (see A11yResults in packages/cli/src/lib.ts).
        const results = yield* a11y.check({ storyId: story.id, screenshot });
        return { frame, results };
      });

      for (let i = 0; i < stories.length; i++) {
        const story = stories[i];
        if (!story) break;
        const entry = { id: story.id, title: story.title, name: story.name, platform, theme, storyFile: files.get(story.id) };
        const file = `${safeId(story.id)}__${theme}.png`;
        frames[i] = yield* Effect.match(captureStory(story, file), {
          onSuccess: ({ frame, results }) => {
            manifest.push({ ...entry, file, ...(results && { a11y: results }) });
            return frame;
          },
          onFailure: (e) => {
            console.error(`  ✗ ${story.id} [${platform}, ${theme}]: ${e.message}`);
            manifest.push({ ...entry, file: null, error: e.message });
            return themeFrames.get(story.id) ?? null;
          },
        });
        if (lostInARow >= MAX_LOST_IN_A_ROW) {
          return yield* new Failure({
            message:
              `${lostInARow} stories in a row did not render, and the app was reopened ${MAX_RECOVERIES} times already: ` +
              `stopping instead of trying each of the stories left. Look for the app's error in ${logFile}.`,
          });
        }

        if (!shouldCheckSameScreen || !previous) continue;
        const check = sameScreenCheck(frames, stories, alike);
        if (check.kind === 'ok') continue;
        const run = stories.slice(check.start, check.start + check.count);
        if (check.kind === 'alike') {
          console.warn(
            `  ! all ${check.count} stories look the same in ${theme}: too few to tell whether the app rendered them. Look at ${path.join(outDir, file)}.`,
          );
          alike.add(check.start);
          continue;
        }
        const isAlike = check.count > 1; // one story: the last of the pass, which every pass checks
        let moved: Uint8Array | null = null;
        for (const probe of check.probes.flatMap((p) => stories[p] ?? [])) {
          if (isAlike) {
            console.warn(`  ! ${check.count} stories in a row look the same (${storyList(run)}); does the screen change for ${probe.id}?`);
          }
          moved = yield* screenMoves(probe, previous);
          if (moved) break;
        }
        if (moved) {
          if (isAlike) console.warn('    it does: they look alike');
          previous = moved;
          alike.add(check.start);
          continue;
        }
        if (!wasReopenedWhenStuck && (yield* recover('it does not: the app stopped rendering stories', theme))) {
          wasReopenedWhenStuck = true;
          // Those stories were not rendered: take them again.
          console.warn(`  ! capturing ${storyList(run)} again`);
          manifest.splice(manifest.length - check.count);
          for (const s of run) themeFrames.delete(s.id);
          frames.length = check.start;
          previous = null; // the screen now shows the first story
          i = check.start - 1;
          continue;
        }
        const screenFile = path.join(outDir, STUCK_SCREEN_FILE);
        yield* fs.writeFile(screenFile, previous);
        return yield* new Failure({
          message: stuckScreenMessage({ stories: run, platform, theme, reopened: wasReopenedWhenStuck, screenFile, logFile }),
        });
      }
    }

    // An appearance switch that did not apply looks like a theme-independent app: warn, never fail.
    for (const theme of themes.slice(1)) {
      if (appearanceUnchanged(framesByTheme.get(themes[0])!, framesByTheme.get(theme)!)) {
        console.warn(
          `  ! every ${theme} screenshot is identical to its ${themes[0]} one: the appearance switch did not reach the app, ` +
            `or the app ignores the device appearance (e.g. "userInterfaceStyle": "${themes[0]}" in app.json).`,
        );
      }
    }
    return total;
  });

  const total = yield* waitFor('the Storybook channel server', ask('GET', '/index.json', '5 seconds')).pipe(
    Effect.flatMap((text) => parseJson<StorybookIndex>(text, 'The index of the Storybook channel server')),
    Effect.flatMap(captureStories),
    Effect.catch((cause) =>
      Effect.gen(function* () {
        yield* Effect.ignore(Effect.flatMap(device.screenshot, (png) => fs.writeFile(path.join(outDir, 'failure.png'), png)));
        const crashes = yield* Effect.orElseSucceed(device.saveCrashLogs(outDir, startedAt), () => []);
        const crashLogs = crashes.length
          ? `Expo Go crash logs: ${crashes.map((f) => path.basename(f)).join(', ')}`
          : 'No Expo Go crash logs.';
        return yield* new Failure({ message: [cause.message, crashLogs, yield* lastLines(logFile, 40)].join('\n'), cause });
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
  const { manifest, total, a11yStatus } = yield* Effect.provide(capturePass(pass), layerWebSocketConstructorGlobal);
  yield* fs.writeFileString(manifestPath, JSON.stringify(manifest, null, 2));
  yield* fs.writeFileString(path.join(outDir, 'a11y.json'), JSON.stringify(a11yStatus, null, 2));
  if (a11yStatus.checked) {
    console.log(
      `accessibility: checked ${a11yStatus.stories} screenshots (median ${a11yStatus.ms!.probe} ms asking the app, ${a11yStatus.ms!.check} ms checking)`,
    );
  }
  const ok = manifest.filter((m) => m.file).length;
  console.log(`captured ${ok}/${total} ${platform} screenshots (themes: ${themes.join(', ')}) -> ${outDir}`);
  if (ok < total) process.exitCode = 1;
});

runMain(capture);
