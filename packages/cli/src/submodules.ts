// Submodules in the temporary checkout of the base: `git worktree add` leaves their folders empty.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

type Result = { ok: boolean; out: string; err: string };
function git(cwd: string, ...args: string[]): Result {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return { ok: r.status === 0, out: r.stdout ?? '', err: (r.stderr ?? '').trim() };
}

/** The submodules that commit `sha`, which is checked out in `tree`, has: their paths and commits. */
function submodulesAt(tree: string, sha: string): { at: string; commit: string }[] {
  if (!fs.existsSync(path.join(tree, '.gitmodules'))) return [];
  const paths = git(tree, 'config', '--file', '.gitmodules', '--null', '--get-regexp', String.raw`^submodule\..*\.path$`)
    .out.split('\0')
    .filter(Boolean)
    .map((entry) => entry.slice(entry.indexOf('\n') + 1));
  // Only a path that is a submodule there: `160000 commit <sha>\t<path>`.
  return paths.flatMap((at) => {
    const commit = /^160000 commit ([0-9a-f]+)\t/.exec(git(tree, 'ls-tree', sha, '--', at).out)?.[1];
    return commit ? [{ at, commit }] : [];
  });
}

/**
 * Fill the submodules of `tree`, a checkout of `sha`, with the commits it names. They come from the
 * repositories that `repo`, the user's checkout, has for them already; one that lacks the commit is
 * fetched. (Clones, not worktrees of those repositories: `git submodule update` in `tree` would
 * write its path into the configuration they share.) A submodule that is empty in the user's
 * checkout stays empty: that one was built without it too. Returns the paths filled; throws when a
 * submodule cannot be had.
 */
export function checkOutSubmodules({ repo, tree, sha }: { repo: string; tree: string; sha: string }): string[] {
  return submodulesAt(tree, sha).flatMap(({ at, commit }) => {
    const [here, there] = [path.join(repo, at), path.join(tree, at)];
    const isHere = fs.existsSync(path.join(here, '.git'));
    if (!isHere && git(repo, 'ls-files', '--stage', '--', at).out.startsWith('160000 ')) return [];
    const isCopied =
      isHere &&
      git(tree, 'clone', '--quiet', '--shared', '--no-checkout', '--', here, there).ok &&
      git(there, 'checkout', '--quiet', '--detach', commit).ok;
    if (!isCopied) {
      fs.rmSync(there, { recursive: true, force: true }); // in our own checkout
      fs.mkdirSync(there, { recursive: true });
      const fetched = git(tree, 'submodule', 'update', '--init', '--', at);
      if (!fetched.ok) {
        throw new Error(
          `The submodule ${at} could not be checked out for the base: ${fetched.err}\n` +
            'Run "git submodule update --init" in your checkout, or pass --base-install with the commands that get it.',
        );
      }
    }
    return [at, ...checkOutSubmodules({ repo: here, tree: there, sha: commit }).map((inner) => path.posix.join(at, inner))];
  });
}
