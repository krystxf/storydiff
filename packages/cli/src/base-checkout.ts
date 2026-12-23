// The base commit in a folder of its own, ready to build.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import type { BaseCommit } from './base-commit.ts';
import { copyEnvFiles, linkDependencies, type Place } from './dependencies.ts';
import { git } from './git.ts';
import { fail, step, warn } from './messages.ts';
import { isRunning, runChild, runGit } from './processes.ts';
import type { Settings } from './settings.ts';
import { checkOutSubmodules, isEmptySubmodule, missingSubmoduleWarning } from './submodules.ts';

/**
 * Remove a checkout, and last what git knows of it: until then a later run finds what is left. (Not
 * with `git worktree prune`: that also forgets worktrees of the user's whose disk is not there now.)
 */
const removeTree = Effect.fnUntraced(function* (tree: string) {
  yield* Effect.ignore((yield* FileSystem).remove(tree, { recursive: true, force: true }));
  yield* git(['worktree', 'remove', '--force', '--force', tree]); // twice: a checkout that was stopped is locked
});

/** The checkouts of the runs, in what git lists. The names of older versions have no pid. */
const CHECKOUTS = /^worktree (.*[\\/]storydiff-base-(?:(\d+)-)?[A-Za-z0-9]{6})$/gm;

/**
 * Remove the checkouts of runs that were killed, also when only git still knows of them. One whose
 * pid another program has by now stays until that has ended too.
 */
export const removeLeftTrees = Effect.gen(function* () {
  const temp = yield* (yield* FileSystem).realPath(os.tmpdir()); // as git lists it: on a Mac there is a link in it
  for (const [, tree = '', pid] of ((yield* git(['worktree', 'list', '--porcelain'])) ?? '').matchAll(CHECKOUTS)) {
    if (path.resolve(path.dirname(tree)) !== temp) continue; // a worktree of the user's, whatever its name
    // Without a pid nothing says whether the run has ended, but one that goes on has its folder.
    const isLeft = pid ? Number(pid) === process.pid || !isRunning(Number(pid)) : !fs.existsSync(tree);
    if (isLeft) yield* removeTree(tree);
  }
});

/** An empty folder for a worktree, which git forgets again at the end. */
const baseTree = Effect.gen(function* () {
  const disk = yield* FileSystem;
  return yield* Effect.acquireRelease(disk.makeTempDirectory({ prefix: `storydiff-base-${process.pid}-` }), removeTree);
});

/**
 * Check the base commit out into a throwaway worktree (your files are never touched) and give it
 * dependencies: the folder in it that matches the current one.
 */
export const checkOutBase = Effect.fnUntraced(function* (
  settings: Settings,
  place: Place,
  { baseLabel, baseSha, shortBase }: BaseCommit,
  warnings: string[],
) {
  const { baseInstall } = settings;
  const { repoRoot, prefix } = place;
  const tree = yield* baseTree;
  step(`Checking out ${baseLabel} (${shortBase}) into a temporary worktree`);
  const added = yield* runGit(['worktree', 'add', '--quiet', '--detach', '--force', tree, baseSha], process.cwd());
  if (!added.ok) return yield* fail(`The base could not be checked out: git worktree add failed.\n${added.said}`);
  if (added.said) console.warn(added.said); // of a hook
  const submodules = yield* checkOutSubmodules({ repo: repoRoot, tree, sha: baseSha });
  if (submodules.filled.length) console.log(`Submodules at ${shortBase}: ${submodules.filled.join(', ')}`);
  const treeCwd = path.join(tree, prefix);
  yield* copyEnvFiles(place, tree);
  if (baseInstall) {
    for (const { at, reason } of submodules.missing)
      console.warn(`! The submodule ${at} could not be checked out for ${shortBase}, unless the --base-install command gets it: ${reason}`);
    step(`Installing base dependencies: ${baseInstall}`);
    if (!(yield* runChild(settings, baseInstall, [], { cwd: treeCwd, shell: true })))
      return yield* fail('Installing base dependencies failed.');
  } else {
    // Your installed dependencies, with workspace packages taken from the base checkout.
    const linked = yield* linkDependencies(repoRoot, tree);
    if (linked.workspace.length) console.log(`Workspace packages from ${shortBase}: ${linked.workspace.join(', ')}`);
    for (const { dir, entry } of linked.unbuilt) {
      console.warn(
        `! ${dir} at ${shortBase} has no ${entry} (it is built, not committed). If the base build fails, pass --base-install "<command that installs and builds>".`,
      );
    }
  }
  /** False when the base was built without a submodule: its screenshots are not kept, as the submodule may be there next time. */
  let isWhole = true;
  for (const submodule of submodules.missing) {
    if (!(yield* isEmptySubmodule(tree, submodule.at))) continue; // the command got it
    isWhole = false;
    warn(warnings, missingSubmoduleWarning(submodule, { shortBase, isInstalled: Boolean(baseInstall) }));
  }
  return { treeCwd, isWhole };
});
