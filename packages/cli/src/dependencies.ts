// What the base is built with. Without --base-install it is built with the working tree's
// node_modules, so an upgraded dependency is on both sides and what it changes does not show.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as Schema from 'effect/Schema';

import { git } from './git.ts';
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

export type Place = {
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

/** A lockfile that is not the same at the base as in the working tree: its repository path, and whether the base has it at all. */
type ChangedLockfile = { file: string; isAtBase: boolean };

/** The lockfiles that are not the same at `baseSha` as in the working tree. */
export const changedLockfiles = Effect.fnUntraced(function* ({ repoRoot, prefix, baseSha }: Place & { baseSha: string }) {
  const paths = foldersUp(prefix).flatMap((folder) => Object.keys(LOCKFILES).map((name) => folder + name));
  const changed: ChangedLockfile[] = [];
  for (const file of paths) {
    const isHere = fs.existsSync(path.join(repoRoot, file));
    const atBase = yield* git(['rev-parse', '--verify', '--quiet', `${baseSha}:${file}`], repoRoot);
    const isChanged = atBase
      ? // As git would store it, so that a checkout's line endings are no difference.
        !isHere || (yield* git(['hash-object', '--', file], repoRoot)) !== atBase
      : isHere && (yield* git(['check-ignore', '--quiet', file], repoRoot)) === null; // an ignored one is on no commit
    if (isChanged) changed.push({ file, isAtBase: atBase !== null });
  }
  return changed;
});

/** What to say about lockfiles that changed since the base commit; null when none did. */
export function dependencyWarning(changed: ChangedLockfile[], shortBase: string): string | null {
  if (!changed.length) return null;
  const atBase = changed.find(({ isAtBase }) => isAtBase);
  const command = atBase ? LOCKFILES[path.posix.basename(atBase.file)] : '<command that installs them>';
  const isOne = changed.length === 1;
  return (
    `${changed.map(({ file }) => file).join(', ')} ${isOne ? 'is' : 'are'} not the same at ${shortBase}, but ${shortBase} is built with the dependencies installed ` +
    `in your working tree: what an upgraded dependency changes does not show. To build it with its own, pass ` +
    `--base-install "${command}".`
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
  const modules = yield* attempt(() => givenNodeModules({ repoRoot, prefix }));
  const files = [
    ...above.flatMap((folder) => Object.keys(LOCKFILES).map((name) => path.join(folder, name))),
    ...modules.flatMap((folder) => INSTALLED.map((name) => path.join(folder, name))),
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

/** False for what the user may not read either: no build of theirs does. */
function isReadableFile(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.R_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * The .env files that git ignores, in the current folder and those above it, as repository paths. A build
 * reads them, and no commit has them. (Others are a change of the user's, or come with the commit.)
 */
const envFiles = Effect.fnUntraced(function* ({ repoRoot, prefix }: Place) {
  const files = yield* attempt(() =>
    foldersUp(prefix)
      .flatMap((folder) => fs.readdirSync(path.join(repoRoot, folder)).map((name) => folder + name))
      .filter((file) => /(^|\/)\.env(\.[^/]+)?$/.test(file))
      .filter((file) => isReadableFile(path.join(repoRoot, file))) // Python makes folders with that name
      .toSorted(),
  );
  return yield* Effect.filter(files, (file) => Effect.map(git(['check-ignore', '--quiet', file], repoRoot), (ignored) => ignored !== null));
});

/**
 * Give `tree`, the checkout of the base, a copy of those files. Not over a file that the base has itself,
 * and not through a link in it, which can lead anywhere: they can hold secrets, and go away with `tree`.
 */
export const copyEnvFiles = Effect.fnUntraced(function* (place: Place, tree: string) {
  const files = yield* envFiles(place);
  yield* attempt(() => {
    const root = fs.realpathSync(tree);
    for (const file of files) {
      const to = path.join(root, file);
      const folder = path.dirname(to);
      if (fs.realpathSync(folder) !== folder || fs.lstatSync(to, { throwIfNoEntry: false })) continue;
      fs.copyFileSync(path.join(place.repoRoot, file), to);
    }
  });
});

/** A hash of what else decides what a build of Storybook makes, environment variables and .env files: their values can be secret. */
export const buildEnvironment = Effect.fnUntraced(function* (place: Place, env: NodeJS.ProcessEnv = process.env) {
  const disk = yield* FileSystem;
  const names = Object.keys(env).filter((name) => /^(NODE_ENV$|STORYBOOK_)/.test(name));
  const values = names.toSorted().map((name) => [name, env[name]]);
  const hash = crypto.createHash('sha256').update(JSON.stringify(values));
  for (const file of yield* envFiles(place)) hash.update(`\0${file}\0`).update(yield* disk.readFile(path.join(place.repoRoot, file)));
  return hash.digest('hex').slice(0, 16);
});

/** Directories named node_modules in the repo, outside other node_modules, relative to `root`. */
// shortcut: not those of a folder more than four levels down, as every run waits for this search; read the workspace's package list when that is not enough.
function findNodeModules(root: string, rel = '', depth = 0): string[] {
  const found: string[] = [];
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    if (!e.isDirectory() && !e.isSymbolicLink()) continue;
    const p = path.join(rel, e.name);
    if (e.name === 'node_modules') found.push(p);
    else if (e.isDirectory() && !e.name.startsWith('.') && depth < 4) found.push(...findNodeModules(root, p, depth + 1));
  }
  return found;
}

/** The node_modules that the base is given, as repository paths: those of the current folder and above it, however deep, and the others found. */
function givenNodeModules({ repoRoot, prefix }: Place): string[] {
  const above = foldersUp(prefix).map((folder) => path.join(folder, 'node_modules'));
  return [...new Set([...above, ...findNodeModules(repoRoot)])].filter((folder) =>
    fs.statSync(path.join(repoRoot, folder), { throwIfNoEntry: false })?.isDirectory(),
  );
}

/** A link to a folder or a file; on Windows a junction for a folder, and a copy of a file where a file link is not allowed. */
function link(target: string, at: string): void {
  let isDir = false;
  try {
    isDir = fs.statSync(target).isDirectory();
  } catch {
    // a dangling link stays one
  }
  try {
    fs.symlinkSync(target, at, isDir ? 'junction' : 'file');
  } catch (e) {
    if (isDir || process.platform !== 'win32') throw e;
    fs.copyFileSync(target, at);
  }
}

export type LinkedDependencies = {
  /** Workspace packages (repository paths) that the base checkout's node_modules link to in the checkout. */
  workspace: string[];
  /** Workspace packages linked in the working tree that the base commit does not have. */
  missing: string[];
  /** Workspace packages whose entry point (main or module) is in the working tree but not in the
   *  checkout: built files, which the base build will not find. */
  unbuilt: { dir: string; entry: string }[];
};

/**
 * Give `tree` (a checkout of another commit of the repository at `repoRoot`) the dependencies
 * installed in `repoRoot`, without installing anything. Linking each node_modules folder as a whole
 * would also link the workspace packages in it (node_modules/@acme/ui -> ../../packages/ui) to the
 * working tree's sources, and the base would be built from them. So each node_modules folder of
 * the repository becomes a folder of links to the entries of the installed one (scopes and .bin
 * one level down), and an entry whose real path is a workspace package (in the repository, outside
 * every node_modules) links to that package in `tree` instead. Only links to the installed
 * packages are made: thousands of entries take well under a second. Works for npm, yarn
 * (node_modules) and pnpm workspaces, whose node_modules/.pnpm store is linked as it is.
 */
export const linkDependencies = (place: Place, tree: string) => attempt(() => linkInstalled(place, tree));

function linkInstalled(place: Place, tree: string): LinkedDependencies {
  const repoReal = fs.realpathSync(place.repoRoot);
  const result: LinkedDependencies = { workspace: [], missing: [], unbuilt: [] };
  /** The repository path of a workspace package, for the real path of an installed entry; null for anything else. */
  const workspacePackage = (real: string): string | null => {
    const rel = path.relative(repoReal, real);
    if (rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep).includes('node_modules')) return null;
    return rel || '.'; // the package at the repository's root
  };
  const linkEntry = (from: string, to: string, entry: fs.Dirent): void => {
    const source = path.join(from, entry.name);
    const at = path.join(to, entry.name);
    if (entry.isSymbolicLink()) {
      let real: string | null = null;
      try {
        real = fs.realpathSync(source);
      } catch {
        // dangling: linked as it is below
      }
      const pkg = real && workspacePackage(real);
      if (real && pkg) {
        const inTree = path.join(tree, pkg);
        if (fs.existsSync(inTree)) {
          link(inTree, at);
          if (!fs.statSync(real).isDirectory()) return; // a bin of the package (npm links them)
          if (!result.workspace.includes(pkg)) result.workspace.push(pkg);
          for (const field of ['main', 'module']) {
            const entryFile = readPackageField(path.join(real, 'package.json'), field);
            if (
              entryFile &&
              fs.existsSync(path.join(real, entryFile)) &&
              !fs.existsSync(path.join(inTree, entryFile)) &&
              !result.unbuilt.some((u) => u.dir === pkg)
            ) {
              result.unbuilt.push({ dir: pkg, entry: entryFile });
            }
          }
        } else if (fs.statSync(real).isDirectory() && !result.missing.includes(pkg)) result.missing.push(pkg);
        return;
      }
    } else if (path.basename(from) === '.bin' && entry.isFile()) {
      // pnpm's bin scripts find their package relative to where they are: from a copy, a
      // workspace package's bin runs the checkout's (and any other runs the installed one).
      fs.copyFileSync(source, at);
      return;
    }
    link(source, at);
  };
  for (const nm of givenNodeModules(place)) {
    const from = path.join(place.repoRoot, nm);
    const to = path.join(tree, nm);
    // A folder the base commit does not have, or a node_modules it has itself.
    if (!fs.existsSync(path.dirname(to)) || fs.lstatSync(to, { throwIfNoEntry: false })) continue;
    fs.mkdirSync(to);
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (entry.isDirectory() && (entry.name.startsWith('@') || entry.name === '.bin')) {
        fs.mkdirSync(path.join(to, entry.name));
        for (const inner of fs.readdirSync(path.join(from, entry.name), { withFileTypes: true })) {
          linkEntry(path.join(from, entry.name), path.join(to, entry.name), inner);
        }
      } else linkEntry(from, to, entry);
    }
  }
  return result;
}

const packageSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
function readPackageField(file: string, field: string): string | null {
  try {
    const value = Schema.decodeSync(packageSchema)(fs.readFileSync(file, 'utf8'))[field];
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}
