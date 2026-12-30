// Both sides of a web Storybook: each is built, and its stories are captured in Chromium.

import fs from 'node:fs';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import { provideBase } from '../base-cache.ts';
import { checkOutBase } from '../base-checkout.ts';
import { lockOut } from '../folder-lock.ts';
import { readManifest } from '../lib.ts';
import { step, warn } from '../messages.ts';
import type { Sides } from '../run-folders.ts';
import type { Settings } from '../settings.ts';
import { copyFolder, resetFolder } from '../work-folder.ts';
import { buildStorybook, requireStories } from './build.ts';
import { webCacheEntry } from './cache-entry.ts';
import { captureStories, ensureBrowser } from './screenshots.ts';

/** Build the working tree into `headBuild`. */
const buildHead = Effect.fnUntraced(function* (settings: Settings, headBuild: string) {
  const folder = path.resolve(settings.staticDir);
  // Every run in this folder builds to the same place: one at a time, and each takes a copy of its own.
  yield* lockOut(folder, `is building into ${folder}`);
  const isElsewhere = !settings.args['build-command'] && !fs.existsSync('.storybook');
  const hint = ` There is no .storybook folder in ${process.cwd()}: run storydiff where you build Storybook (in the action: \`working-directory\`), or pass --build-command.`;
  yield* buildStorybook(settings, {
    cwd: process.cwd(),
    staticPath: folder,
    failure: `The Storybook build failed.${isElsewhere ? hint : ''}`,
  });
  yield* requireStories(folder, settings.env.STORYDIFF_IGNORE_STORY_NAMES);
  yield* copyFolder(folder, headBuild);
}, Effect.scoped);

/** Build and capture the base into `baseDir`; false when it was built without all of its submodules. */
const captureBase = Effect.fnUntraced(function* (settings: Settings, { place, base, folders: { baseDir } }: Sides, warnings: string[]) {
  const { shortBase } = base;
  const { treeCwd, isWhole, baseSettings } = yield* checkOutBase(settings, place, base, warnings);
  const build = path.resolve(treeCwd, settings.staticDir);
  step(`Building Storybook for ${shortBase}`);
  yield* buildStorybook(baseSettings, {
    cwd: treeCwd,
    staticPath: build,
    failure:
      'The base Storybook build failed. If the base has different dependencies, or workspace packages that must be built first, pass --base-install "<install command>".',
  });
  step(`Taking screenshots of ${shortBase}`);
  yield* captureStories(settings, { staticPath: build, out: baseDir, side: `on ${shortBase}`, checkout: treeCwd, isBase: true }, warnings);
  if (settings.args.review) yield* copyFolder(build, path.join(baseDir, 'storybook'));
  return isWhole;
}, Effect.scoped);

/** Capture the working tree into `headDir`, and the base into `baseDir`. */
export const captureWebSides = Effect.fnUntraced(function* (settings: Settings, sides: Sides, warnings: string[]) {
  const { place, base, folders, isBaseMissing } = sides;
  const { baseDir, headBuild, headDir } = folders;
  const { shortBase } = base;
  const disk = yield* FileSystem;
  const cached = yield* webCacheEntry(settings, place, base); // before the build, which can change what it is made of

  // ---- head: the working tree as it is, uncommitted changes included ----
  step(`Building Storybook for your working tree: ${settings.buildCommand}`);
  yield* buildHead(settings, headBuild);
  yield* ensureBrowser(settings);
  step('Taking screenshots of your working tree');
  yield* captureStories(settings, { staticPath: headBuild, out: headDir, side: 'in your working tree', checkout: process.cwd() }, warnings);

  // ---- base ----
  if (isBaseMissing) {
    yield* resetFolder(baseDir);
    yield* disk.writeFileString(path.join(baseDir, 'manifest.json'), '[]\n');
    return;
  }
  const takeBase = Effect.fnUntraced(function* () {
    const isWhole = yield* captureBase(settings, sides, warnings);
    const isCaptured = (yield* readManifest(baseDir)).every((m) => m.file && !m.error && !m.unsettled);
    if (!isCaptured)
      console.warn(`Some screenshots of ${shortBase} could not be taken, or not of a loaded story: they are not kept for the next run.`);
    // For whoever wonders why a run did not reuse them.
    yield* disk.writeFileString(path.join(baseDir, 'cache.json'), `${JSON.stringify(cached.inputs, null, 2)}\n`);
    return isCaptured && isWhole;
  });
  yield* provideBase(settings, folders, { name: cached.name, shortBase }, takeBase());
  if (!(yield* readManifest(baseDir)).length) warn(warnings, `${shortBase} has no stories: all of yours show as added.`);
});
