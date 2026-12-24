// Building a web Storybook: whether the command left a new one, and one with stories.

import fs from 'node:fs';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { setAsideEarlierBuild } from '../earlier-build.ts';
import { listStories } from '../lib.ts';
import { because, fail } from '../messages.ts';
import { runChild } from '../processes.ts';
import type { Settings } from '../settings.ts';

/** Run a Storybook build that must leave a new build in `staticPath`; fails with `failure` when the command fails. */
export const buildStorybook = (settings: Settings, { cwd, staticPath, failure }: { cwd: string; staticPath: string; failure: string }) =>
  Effect.acquireUseRelease(
    setAsideEarlierBuild(staticPath),
    Effect.fnUntraced(function* (earlier) {
      if (!(yield* runChild(settings, settings.buildCommand, [], { cwd, shell: true }))) return yield* fail(failure);
      if (fs.existsSync(path.join(staticPath, 'index.json'))) return;
      const old = earlier.from && ` The Storybook there is an earlier one (${earlier.from.toLocaleString()}), and is not compared.`;
      return yield* fail(
        `The build command left no Storybook build in ${staticPath} (no new index.json).${old ?? ''} ` +
          `--static-dir must name the folder that --build-command (${settings.buildCommand}) writes to.`,
      );
    }),
    (earlier, exit) => (Exit.isSuccess(exit) ? Effect.void : Effect.ignore(earlier.restore)),
  );

/** Fail when the build in `staticPath` has no story to compare: a wrong stories glob must not pass as "nothing changed". */
export const requireStories = Effect.fnUntraced(function* (staticPath: string, ignored: string) {
  const count = (skipped: string) =>
    Effect.map(listStories(staticPath, skipped), (stories) => stories.length).pipe(
      because(`${path.join(staticPath, 'index.json')} cannot be read`),
    );
  if (yield* count(ignored)) return;
  const all = yield* count('');
  if (all) return yield* fail(`No stories to compare: --ignore-story-names (${ignored}) skips all ${all} of them.`);
  return yield* fail('No stories found: the Storybook of your working tree is empty. Check the `stories` globs in .storybook/main.');
});
