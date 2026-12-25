// The screenshots of one pass: every story in every theme, with its accessibility results, and
// whether the app still renders the stories (see "The app stopped rendering" in capture.ts).

import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as Option from 'effect/Option';

import type { nativeA11yRun } from '../../../packages/cli/src/native-a11y/story.ts';
import { storyFiles } from '../../../packages/cli/src/story-file.ts';
import type { parseThemes } from '../../../packages/native-core/scripts/capture-common.ts';
import {
  decodePng,
  encodePng,
  listStories,
  readPng,
  safeId,
  type ManifestEntry,
  type Platform,
  type Story,
  type StorybookIndex,
} from '../../../packages/native-core/scripts/lib.ts';
import { attempt, Failure } from '../../../packages/native-core/scripts/runtime.ts';
import {
  appearanceUnchanged,
  sameScreenCheck,
  storyList,
  stuckScreenMessage,
  STUCK_SCREEN_FILE,
} from '../../../packages/native-core/scripts/same-screen.ts';
import { MAX_RECOVERIES, storybookApp, type App } from './app.ts';
import { selectStory } from './channel.ts';
import type { Driver } from './driver.ts';
import type { Metro } from './metro.ts';
import { frameKey, isSameFrame, storyScreenshot } from './screen.ts';

/**
 * Stop the pass after this many stories in a row did not render with no reopen left: each would
 * still take about 19 s of retries, and the app is gone.
 */
const MAX_LOST_IN_A_ROW = 2;

const shouldCheckSameScreen = process.env.STORYDIFF_SAME_SCREEN_CHECK !== 'false';

type StoriesOptions = {
  platform: Platform;
  outDir: string;
  /** Device appearances. */
  themes: ReturnType<typeof parseThemes>;
  /** The URL that the capture opens the app on, or null: the start command opens it. */
  appUrl: string | null;
  device: Driver;
  metro: Metro;
  a11y: Effect.Success<ReturnType<typeof nativeA11yRun>>;
};

/** Capture every story in every theme. */
export const captureStories = Effect.fnUntraced(function* (index: StorybookIndex, c: StoriesOptions) {
  const { platform, outDir, themes, appUrl, device, metro, a11y } = c;
  const manifest: ManifestEntry[] = [];
  const stories = yield* attempt(() => listStories(index));
  // From this folder, not appDir: an app in a submodule would give paths from the submodule's root.
  const files = yield* storyFiles(listStories(index, []), '.');
  const total = stories.length * themes.length;
  console.log(`${platform}: ${stories.length} stories × ${themes.length} themes`);
  const [firstStory] = stories;
  if (!firstStory) return { manifest, total };

  const app = storybookApp({ platform, device, metro, appUrl, firstStory, launchTheme: themes[0] });
  yield* app.launch;

  const pass = { platform, outDir, device, metro, a11y, stories, files, app };
  const state = { lostInARow: 0, wasReopenedWhenStuck: false };
  /** Each theme's screenshots (frameKey) by story id, to tell whether switching the appearance changed anything. */
  const framesByTheme = new Map<string, Map<string, string>>();
  for (const theme of themes) {
    const captured = yield* captureTheme(pass, state, theme);
    manifest.push(...captured.manifest);
    framesByTheme.set(theme, captured.themeFrames);
  }

  // An appearance switch that did not apply looks like a theme-independent app: warn, never fail.
  for (const theme of themes.slice(1)) {
    const [first, other] = [framesByTheme.get(themes[0]), framesByTheme.get(theme)];
    if (first && other && appearanceUnchanged(first, other)) {
      console.warn(
        `  ! every ${theme} screenshot is identical to its ${themes[0]} one: the appearance switch did not reach the app, ` +
          `or the app ignores the device appearance (e.g. "userInterfaceStyle": "${themes[0]}" in app.json).`,
      );
    }
  }
  return { manifest, total };
});

type StoryPass = Pick<StoriesOptions, 'platform' | 'outDir' | 'device' | 'metro' | 'a11y'> & {
  stories: Story[];
  /** The file of each story, by its id. */
  files: ReadonlyMap<string, string>;
  app: App;
};

/** What goes on from one theme to the next. */
type PassState = {
  /** Stories in a row that did not render once the app could not be reopened any more. */
  lostInARow: number;
  /** Whether the app was reopened because it stopped rendering: the second time, the capture fails. */
  wasReopenedWhenStuck: boolean;
};

/** Capture every story in one theme. */
const captureTheme = Effect.fnUntraced(function* (pass: StoryPass, state: PassState, theme: string) {
  const { platform, outDir, device, metro, a11y, stories, files, app } = pass;
  const fs = yield* FileSystem;
  yield* app.switchTo(theme);
  const manifest: ManifestEntry[] = [];
  let previous: Uint8Array | null = null; // the first story is already on screen (switchTo)
  /** One frameKey per story of this pass so far (null: the story failed), for sameScreenCheck. */
  const frames: (string | null)[] = [];
  /** Runs of alike stories (by their first story) that were found not to be a stuck app. */
  const alike = new Set<number>();
  const themeFrames = new Map<string, string>();

  /** Take the screenshot of a story, in `file`, and check it: its accessibility results, when there are any. */
  const captureStory = Effect.fnUntraced(function* (story: Story, file: string) {
    let rendered = yield* selectStory(metro.server, story.id, 15);
    if (Option.isNone(rendered)) {
      if (yield* app.recover(`${story.id} did not render`, theme)) {
        previous = null; // the screen now shows the first story, not the previous capture
        rendered = yield* selectStory(metro.server, story.id, 15);
      } else {
        state.lostInARow++;
      }
    }
    if (Option.isNone(rendered)) return yield* new Failure({ message: 'story did not render' });
    state.lostInARow = 0;
    const png = yield* storyScreenshot(device, previous);
    yield* fs.writeFile(path.join(outDir, file), png);
    previous = png;
    const frame = frameKey(png);
    themeFrames.set(story.id, frame);
    const screen = yield* readPng(path.join(outDir, file));
    const nextScreen = Effect.gen(function* () {
      previous = yield* storyScreenshot(device, previous);
      return yield* decodePng(previous);
    });
    // Results in the shape the web capture saves (see A11yResults in packages/cli/src/report.ts).
    const { screenshot, results } = yield* a11y.check({ storyId: story.id, screenshot: screen, nextScreen });
    if (screenshot !== screen) yield* fs.writeFile(path.join(outDir, file), encodePng(screenshot));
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
    if (state.lostInARow >= MAX_LOST_IN_A_ROW) {
      return yield* new Failure({
        message:
          `${state.lostInARow} stories in a row did not render, and the app was reopened ${MAX_RECOVERIES} times already: ` +
          `stopping instead of trying each of the stories left. Look for the app's error in ${metro.logFile}.`,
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
    const probes = check.probes.flatMap((p) => stories[p] ?? []);
    previous = yield* checkRendering({ platform, outDir, device, metro, app }, state, { theme, run, probes, screen: previous });
    if (previous) {
      alike.add(check.start);
      continue;
    }
    // Those stories were not rendered: take them again.
    console.warn(`  ! capturing ${storyList(run)} again`);
    manifest.splice(manifest.length - check.count);
    for (const s of run) themeFrames.delete(s.id);
    frames.length = check.start;
    i = check.start - 1;
  }
  return { manifest, themeFrames };
});

/**
 * Whether the app still renders: select `story` and wait for the screen to move off `frame`.
 * Gives the new screen, or null when it stayed on `frame` (or the story did not render).
 */
const screenMoves = Effect.fnUntraced(function* (device: Driver, server: Metro['server'], story: Story, frame: Uint8Array) {
  if (Option.isNone(yield* selectStory(server, story.id, 15))) return null;
  const png = yield* storyScreenshot(device, frame);
  return isSameFrame(png, frame) ? null : png;
});

type SameScreen = {
  theme: string;
  /** The stories that show the same screen. */
  run: Story[];
  /** The stories to ask the app for. */
  probes: Story[];
  screen: Uint8Array;
};

/**
 * Tell stories that look alike from an app that stopped rendering: ask it for other stories, until
 * the screen moves. Gives the new screen, or null when it did not move and the app was reopened.
 */
const checkRendering = Effect.fnUntraced(function* (
  { platform, outDir, device, metro, app }: Pick<StoryPass, 'platform' | 'outDir' | 'device' | 'metro' | 'app'>,
  state: PassState,
  { theme, run, probes, screen }: SameScreen,
) {
  const isAlike = run.length > 1; // one story: the last of the pass, which every pass checks
  for (const probe of probes) {
    if (isAlike) {
      console.warn(`  ! ${run.length} stories in a row look the same (${storyList(run)}); does the screen change for ${probe.id}?`);
    }
    const moved = yield* screenMoves(device, metro.server, probe, screen);
    if (!moved) continue;
    if (isAlike) console.warn('    it does: they look alike');
    return moved;
  }
  if (!state.wasReopenedWhenStuck && (yield* app.recover('it does not: the app stopped rendering stories', theme))) {
    state.wasReopenedWhenStuck = true;
    return null;
  }
  const screenFile = path.join(outDir, STUCK_SCREEN_FILE);
  yield* (yield* FileSystem).writeFile(screenFile, screen);
  return yield* new Failure({
    message: stuckScreenMessage({
      stories: run,
      platform,
      theme,
      reopened: state.wasReopenedWhenStuck,
      screenFile,
      logFile: metro.logFile,
    }),
  });
});
