// The app that renders the stories: opening it on the device, and opening it again when it stops
// rendering them.

import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schedule from 'effect/Schedule';

import { messageOf } from '../../errors.ts';
import type { Theme } from '../capture-common.ts';
import { selectStory } from './channel.ts';
import type { Driver } from './driver.ts';
import { portInUse, type Metro } from './metro.ts';
import type { ScreenStory } from './same-screen.ts';

/** Reopen the app when no story rendered this long after it was opened. */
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
  /** The story that shows whether the app renders. */
  firstStory: ScreenStory;
  /** The appearance that the app is always launched in. */
  launchTheme: Theme;
};

export type App = ReturnType<typeof storybookApp>;

export const storybookApp = ({ device, metro, firstStory, launchTheme }: AppOptions) => {
  const { metroPort, server, waitFor } = metro;

  /** Stop the app, drop its cached bundle and open it again. */
  const reopenApp = Effect.andThen(device.resetApp, device.openApp);

  const appReady = (timeoutMs: number) =>
    waitFor('the app to connect and render a story', selectStory(server, firstStory.id, 1), timeoutMs);

  // Metro bundles the app at the first launch: allow the full ready timeout. Expo Go
  // sometimes fails to download the bundle Metro is still building ("Failed to download asset
  // bundle") and then sits on its error screen, or it quits on a busy simulator, so reopen it
  // when no story rendered in time.
  let isAppOpened = false;
  let reopenAt = 0;
  let relaunches = 0;
  const openAndSelect = Effect.gen(function* () {
    const rendered = yield* selectStory(server, firstStory.id, 1);
    if (Option.isSome(rendered)) return rendered;
    if (!isAppOpened) {
      if (yield* portInUse(metroPort)) {
        yield* Effect.match(device.openApp, {
          onSuccess: () => {
            isAppOpened = true;
          },
          onFailure: (e) => console.warn(`  ! opening the app failed (${lastLine(e)}); trying again`),
        });
      }
      reopenAt = (yield* Clock.currentTimeMillis) + RELAUNCH_AFTER_MS;
    } else if (relaunches < MAX_RELAUNCHES && (yield* Clock.currentTimeMillis) > reopenAt) {
      relaunches++;
      console.warn(`  ! no story rendered yet; reopening the app (${relaunches}/${MAX_RELAUNCHES})`);
      const retryAfter = yield* Effect.match(reopenApp, {
        onSuccess: () => RELAUNCH_AFTER_MS,
        // e.g. simctl launch: "Operation timed out". Not fatal: try again soon.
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
    if (recoveries >= MAX_RECOVERIES) return false;
    recoveries++;
    console.warn(`  ! ${why}; reopening the app (${recoveries}/${MAX_RECOVERIES})`);
    yield* device.setAppearance(launchTheme); // as at the first launch
    yield* Effect.retry(
      reopenApp,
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
