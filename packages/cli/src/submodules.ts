// Submodules in the temporary checkout of the base: `git worktree add` leaves their folders empty.

import fs from 'node:fs';
import path from 'node:path';

import { git, runGit, type RunGit } from './git.ts';

/** The submodules that commit `sha`, which is checked out in `tree`, has: their paths and commits. */
function submodulesAt(tree: string, sha: string): { at: string; commit: string }[] {
  if (!fs.existsSync(path.join(tree, '.gitmodules'))) return [];
  const paths = (git(['config', '--file', '.gitmodules', '--null', '--get-regexp', String.raw`^submodule\..*\.path$`], tree) ?? '')
    .split('\0')
    .filter(Boolean)
    .map((entry) => entry.slice(entry.indexOf('\n') + 1));
  // Only a path that is a submodule there: `160000 commit <sha>\t<path>`.
  return paths.flatMap((at) => {
    const commit = /^160000 commit ([0-9a-f]+)\t/.exec(git(['ls-tree', sha, '--', at], tree) ?? '')?.[1];
    return commit ? [{ at, commit }] : [];
  });
}

type Checkout = { repo: string; tree: string; sha: string; run?: RunGit };

/**
 * Fill the submodules of `tree`, a checkout of `sha`, with the commits it names. They come from the
 * repositories that `repo`, the user's checkout, has for them already; one that lacks the commit is
 * fetched. (Clones, not worktrees of those repositories: `git submodule update` in `tree` would
 * write its path into the configuration they share.) A submodule that is empty in the user's
 * checkout stays empty: that one was built without it too. Returns the paths filled; throws when a
 * submodule cannot be had.
 */
export async function checkOutSubmodules({ repo, tree, sha, run = runGit }: Checkout): Promise<string[]> {
  const filled: string[] = [];
  for (const { at, commit } of submodulesAt(tree, sha)) {
    const [here, there] = [path.join(repo, at), path.join(tree, at)];
    const isHere = fs.existsSync(path.join(here, '.git'));
    if (!isHere && git(['ls-files', '--stage', '--', at], repo)?.startsWith('160000 ')) continue;
    const isCopied =
      isHere &&
      (await run(['clone', '--quiet', '--shared', '--no-checkout', '--', here, there], tree)).ok &&
      (await run(['checkout', '--quiet', '--detach', commit], there)).ok;
    if (!isCopied) {
      fs.rmSync(there, { recursive: true, force: true }); // in our own checkout
      fs.mkdirSync(there, { recursive: true });
      const fetched = await run(['submodule', 'update', '--init', '--', at], tree);
      if (!fetched.ok) {
        throw new Error(
          `The submodule ${at} could not be checked out for the base: ${fetched.said}\n` +
            'Run "git submodule update --init" in your checkout, or pass --base-install with the commands that get it.',
        );
      }
    }
    const inner = await checkOutSubmodules({ repo: here, tree: there, sha: commit, run });
    filled.push(at, ...inner.map((one) => path.posix.join(at, one)));
  }
  return filled;
}
