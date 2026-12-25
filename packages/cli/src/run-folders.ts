// The folders that a run writes to, all checked before the builds start.

import os from 'node:os';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import { checkCache } from './base-cache.ts';
import type { BaseCommit } from './base-commit.ts';
import type { Place } from './dependencies.ts';
import { fail } from './messages.ts';
import type { Settings } from './settings.ts';
import { checkFolder, makeRunFolder, reviewFolder } from './work-folder.ts';

/** The folders of a run, whose own one is removed when the scope closes. Fails for one that storydiff may not write to. */
export const makeRunFolders = Effect.fnUntraced(function* ({ args, platform, work }: Settings, cacheFolder: string) {
  const disk = yield* FileSystem;
  const lastHead = path.join(work, 'head');
  /** Where a device's screenshots of the base are taken: Metro's log stays there when that fails, as in head/. */
  const nativeBase = path.join(work, 'base');
  // A review waits for a person: its report stays its own, whatever is run meanwhile.
  const outDir = args.review ? reviewFolder(work) : path.join(work, 'out');
  yield* Effect.mapError(disk.access(os.tmpdir(), { writable: true }), () =>
    fail(`The temp folder ${os.tmpdir()} does not exist, or cannot be written to. Set TMPDIR to one that can.`),
  );
  // Now, not after the builds: they are checked again just before anything in them is removed.
  for (const dir of [lastHead, outDir, ...(platform === 'web' ? [] : [nativeBase])]) yield* checkFolder(dir);
  yield* checkCache(cacheFolder);
  if (path.relative(cacheFolder, work).split(path.sep)[0] !== '..' && !path.isAbsolute(path.relative(cacheFolder, work)))
    return yield* fail(
      `--out ${work} is in the cache of base screenshots (${cacheFolder}), whose oldest folders are removed. Pass another folder.`,
    );
  // What this run makes goes to a folder of its own, and takes the place of the last run's when it is
  // complete. (On a device it is taken in head/ and base/, whose files the errors name, by one run at a time.)
  const runDir = yield* makeRunFolder(work);
  const headBuild = path.join(runDir, 'storybook');
  const headDir = path.join(runDir, 'head');
  const baseDir = path.join(runDir, 'base');
  return { cacheFolder, lastHead, nativeBase, outDir, runDir, headBuild, headDir, baseDir };
});

export type RunFolders = Effect.Success<ReturnType<typeof makeRunFolders>>;

/** What the two sides of a run are taken from, and where they go. When the base does not have the stories' folder, its side is empty. */
export type Sides = { place: Place; base: BaseCommit; folders: RunFolders; isBaseMissing: boolean };
