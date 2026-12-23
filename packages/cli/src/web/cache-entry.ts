// The name in the cache of the base screenshots of a web Storybook. (Of a device it is nativeCacheName.)

import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';

import * as Effect from 'effect/Effect';

import type { BaseCommit } from '../base-commit.ts';
import { buildEnvironment, installedDependencies, type Place } from '../dependencies.ts';
import { readJson, safe } from '../lib.ts';
import type { Settings } from '../settings.ts';
import { emptySubmodules } from '../submodules.ts';

/**
 * Everything that decides what the base screenshots look like, and the name in the cache that says
 * so: changing any of them (or updating storydiff or Playwright) takes the screenshots again.
 */
export const webCacheEntry = Effect.fnUntraced(function* (
  { args, baseInstall, buildCommand, env, staticDir, themes }: Settings,
  place: Place,
  { baseSha, shortBase }: BaseCommit,
) {
  const requireHere = createRequire(import.meta.url);
  const version = (file: string) => Effect.map(readJson<{ version: string }>(file), (pkg) => pkg.version);
  const inputs = {
    base: baseSha,
    folder: place.prefix,
    buildCommand,
    staticDir,
    themes,
    ignoreStoryNames: env.STORYDIFF_IGNORE_STORY_NAMES,
    a11y: !args['no-a11y'] && String(process.env.STORYDIFF_A11Y ?? 'true').toLowerCase() !== 'false',
    baseInstall: baseInstall || null,
    dependencies: baseInstall ? null : yield* installedDependencies(place),
    environment: yield* buildEnvironment(place),
    emptySubmodules: yield* emptySubmodules(place.repoRoot),
    storydiff: yield* version(path.join(import.meta.dirname, '../../package.json')),
    playwright: yield* version(requireHere.resolve('playwright/package.json')),
  };
  const key = crypto.createHash('sha256').update(JSON.stringify(inputs)).digest('hex').slice(0, 16);
  return { name: `${shortBase}-${safe(themes)}-${key}`, inputs };
});
