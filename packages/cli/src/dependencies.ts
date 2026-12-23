// What the base is built with. Without --base-install it is built with the working tree's
// node_modules, so an upgraded dependency is on both sides and what it changes does not show.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import { git } from './git.ts';
import { findNodeModules } from './lib.ts';
import { attempt } from './runtime.ts';

/** The lockfiles of the package managers, and the command that installs exactly what they say. */
const LOCKFILES: Record<string, string> = {
  'pnpm-lock.yaml': 'pnpm install --frozen-lockfile',
  'package-lock.json': 'npm ci',
  'npm-shrinkwrap.json': 'npm ci',
  'yarn.lock': 'yarn install --frozen-lockfile',
  'bun.lock': 'bun install --frozen-lockfile',
  'bun.lockb': 'bun install --frozen-lockfile',
};
/** What the package managers write into node_modules about what they installed there. */
const INSTALLED = ['.package-lock.json', '.pnpm/lock.yaml', '.yarn-state.yml', '.yarn-integrity'];

type Place = {
  repoRoot: string;
  /** The current folder in the repository ('' or 'apps/web/'). */
  prefix: string;
};

/** The current folder and those above it, up to the repository's root, as repository paths ('' or 'apps/web/'). */
function foldersUp(prefix: string): string[] {
  const parts = prefix.split('/').filter(Boolean);
  return Array.from({ length: parts.length + 1 }, (_, i) =>
    parts
      .slice(0, parts.length - i)
      .map((part) => `${part}/`)
      .join(''),
  );
}

/** The lockfiles that are not the same at `baseSha` as in the working tree, as repository paths. */
export const changedLockfiles = Effect.fnUntraced(function* ({ repoRoot, prefix, baseSha }: Place & { baseSha: string }) {
  const paths = foldersUp(prefix).flatMap((folder) => Object.keys(LOCKFILES).map((name) => folder + name));
  const isChanged = Effect.fnUntraced(function* (file: string) {
    const isHere = fs.existsSync(path.join(repoRoot, file));
    const atBase = yield* git(['rev-parse', '--verify', '--quiet', `${baseSha}:${file}`], repoRoot);
    if (!atBase) return isHere && (yield* git(['check-ignore', '--quiet', file], repoRoot)) === null; // an ignored one is on no commit
    // As git would store it, so that a checkout's line endings are no difference.
    return !isHere || (yield* git(['hash-object', '--', file], repoRoot)) !== atBase;
  });
  return yield* Effect.filter(paths, isChanged);
});

/** What to say about lockfiles that changed since the base commit; null when none did. */
export function dependencyWarning(changed: string[], shortBase: string): string | null {
  const [first] = changed;
  if (!first) return null;
  const isOne = changed.length === 1;
  return (
    `${changed.join(', ')} ${isOne ? 'is' : 'are'} not the same at ${shortBase}, but ${shortBase} is built with the dependencies installed ` +
    `in your working tree: what an upgraded dependency changes does not show. To build it with its own, pass ` +
    `--base-install "${LOCKFILES[path.posix.basename(first)]}".`
  );
}

/**
 * A hash that changes with the dependencies installed in the working tree: of the lockfiles, and of
 * what each node_modules that the base is given says it holds, those of other packages included.
 */
export const installedDependencies = Effect.fnUntraced(function* ({ repoRoot, prefix }: Place) {
  const disk = yield* FileSystem;
  const hash = crypto.createHash('sha256');
  const above = foldersUp(prefix);
  const modules = new Set([
    ...above.map((folder) => path.join(folder, 'node_modules')),
    ...(yield* attempt(() => findNodeModules(repoRoot))),
  ]);
  const files = [
    ...above.flatMap((folder) => Object.keys(LOCKFILES).map((name) => path.join(folder, name))),
    ...[...modules].flatMap((folder) => INSTALLED.map((name) => path.join(folder, name))),
  ];
  // Sorted: no two disks list a folder in the same order.
  for (const name of files.toSorted()) {
    const file = path.join(repoRoot, name);
    if (fs.existsSync(file))
      hash
        .update(`${name}\0`)
        .update(yield* disk.readFile(file))
        .update('\0');
  }
  return hash.digest('hex').slice(0, 16);
});

/** A hash of the environment variables that decide what a build of Storybook makes: their values can be secret. */
export function buildEnvironment(env = process.env): string {
  const names = Object.keys(env).filter((name) => /^(NODE_ENV$|STORYBOOK_)/.test(name));
  const values = names.toSorted().map((name) => [name, env[name]]);
  return crypto.createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 16);
}
