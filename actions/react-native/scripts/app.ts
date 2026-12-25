// The app that renders the stories: opening it on the device, and opening it again when it stops
// rendering them.

import { stripVTControlCharacters } from 'node:util';

import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as Option from 'effect/Option';
import * as Schedule from 'effect/Schedule';

import type { Theme } from '../../../packages/native-core/scripts/capture-common.ts';
import { messageOf } from '../../../packages/native-core/scripts/errors.ts';
import type { Story } from '../../../packages/native-core/scripts/lib.ts';
import { selectStory } from './channel.ts';
import type { Driver } from './driver.ts';
import { portInUse, type Metro } from './metro.ts';

/** Reopen the app when no story rendered this long after the start command opened it. */
const RELAUNCH_AFTER_MS = 180_000;
const MAX_RELAUNCHES = 3;
/** Reopens per pass after the app stopped answering mid-capture (e.g. Expo Go crashed). */
export const MAX_RECOVERIES = 3;
/** A slow simulator can time out opening the app; then try again this soon. */
const REOPEN_RETRY_MS = 30_000;

/** The last line of an error, e.g. "Operation timed out" from a failed simctl command. */
const lastLine = (e: unknown): string => messageOf(e).trim().split('\n').at(-1)?.trim() ?? '';

type AppOptions = {
  device: Driver;
  metro: Metro;
  /** The URL that the capture opens the app on, or null: the start command opens it. */
  appUrl: string | null;
  /** The story that shows whether the app renders. */
  firstStory: Story;
  /** The appearance that the app is always launched in. */
  launchTheme: Theme;
};

export type App = ReturnType<typeof storybookApp>;

export const storybookApp = ({ device, metro, appUrl, firstStory, launchTheme }: AppOptions) => {
  const { metroPort, server, logFile, waitFor } = metro;
  let isAppOpened = !appUrl; // otherwise the start command opens the app

  /** Stop the app, drop its cached bundle and open it again on the start command's URL. */
  const reopenApp = (url: string) => Effect.andThen(device.resetApp, device.openUrl(url));

  /** The URL the start command opened the app with (Expo CLI logs "› Opening <url> on <device>"). */
  const openedUrl = Effect.gen(function* () {
    if (appUrl) return isAppOpened ? appUrl : null;
    const log = stripVTControlCharacters(yield* (yield* FileSystem).readFileString(logFile));
    return log.match(/\u203A Opening (\S+) on /)?.[1] ?? null;
  });

  const appReady = (timeoutMs: number) =>
    waitFor('the app to connect and render a story', selectStory(server, firstStory.id, 1), timeoutMs);

  // The first launch may install Expo Go, then bundle: allow the full ready timeout. Expo Go
  // sometimes fails to download the bundle Metro is still building ("Failed to download asset
  // bundle") and then sits on its error screen, or it quits on a busy simulator, so reopen it
  // when no story rendered in time.
  let reopenAt = 0;
  let relaunches = 0;
  const openAndSelect = Effect.gen(function* () {
    const rendered = yield* selectStory(server, firstStory.id, 1);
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
  const launch = waitFor('the app to connect and render a story', openAndSelect);

  // Expo Go can crash mid-capture (seen: SIGSEGV in React Native's Scheduler while stories
  // switch). Then reopen it, wait for a story, and carry on, a few times per pass.
  let recoveries = 0;
  /** Reopen the app, in the appearance `theme`. Gives false when it cannot be reopened any more. */
  const recover = Effect.fnUntraced(function* (why: string, theme: Theme) {
    const url = yield* openedUrl;
    if (!url || recoveries >= MAX_RECOVERIES) return false;
    recoveries++;
    console.warn(`  ! ${why}; reopening the app (${recoveries}/${MAX_RECOVERIES})`);
    yield* device.setAppearance(launchTheme); // launch as the start command did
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
    if (theme !== launchTheme) {
      yield* device.setAppearance(theme);
      yield* Effect.sleep('1 second');
      yield* appReady(120_000);
    }
    return true;
  });

  const switchTo = Effect.fnUntraced(function* (theme: Theme) {
    yield* device.setAppearance(theme);
    // Some apps restart their activity on a dark-mode switch; wait until stories render again.
    yield* Effect.sleep('1 second');
    yield* Effect.catch(appReady(120_000), (e) =>
      Effect.flatMap(recover(`no story rendered after switching to ${theme}`, theme), (isBack) => (isBack ? Effect.void : Effect.fail(e))),
    );
  });

  return { launch, switchTo, recover };
};
