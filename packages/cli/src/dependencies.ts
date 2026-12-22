// What the base is built with. Without --base-install it is built with the working tree's
// node_modules, so an upgraded dependency is on both sides and what it changes does not show.

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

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
export function changedLockfiles({ repoRoot, prefix, baseSha }: Place & { baseSha: string }): string[] {
  const git = (...args: string[]): string | null => {
    const r = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const paths = foldersUp(prefix).flatMap((folder) => Object.keys(LOCKFILES).map((name) => folder + name));
  return paths.filter((file) => {
    const isHere = fs.existsSync(path.join(repoRoot, file));
    const atBase = git('rev-parse', '--verify', '--quiet', `${baseSha}:${file}`);
    if (!atBase) return isHere && git('check-ignore', '--quiet', file) === null; // an ignored one is on no commit
    // As git would store it, so that a checkout's line endings are no difference.
    return !isHere || git('hash-object', '--', file) !== atBase;
  });
}

/** What to say about lockfiles that changed since the base commit; null when none did. */
export function dependencyWarning(changed: string[], shortBase: string): string | null {
  if (!changed.length) return null;
  const isOne = changed.length === 1;
  return (
    `${changed.join(', ')} ${isOne ? 'is' : 'are'} not the same at ${shortBase}, but ${shortBase} is built with the dependencies installed ` +
    `in your working tree: what an upgraded dependency changes does not show. To build it with its own, pass ` +
    `--base-install "${LOCKFILES[path.posix.basename(changed[0])]}".`
  );
}

/** A hash that changes with the dependencies installed in the working tree: of the lockfiles, and of what node_modules says it holds. */
export function installedDependencies({ repoRoot, prefix }: Place): string {
  const hash = crypto.createHash('sha256');
  for (const folder of foldersUp(prefix)) {
    for (const name of [...Object.keys(LOCKFILES), ...INSTALLED.map((file) => `node_modules/${file}`)]) {
      const file = path.join(repoRoot, folder, name);
      if (fs.existsSync(file)) hash.update(`${folder}${name}\0`).update(fs.readFileSync(file)).update('\0');
    }
  }
  return hash.digest('hex').slice(0, 16);
}
