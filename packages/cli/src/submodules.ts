// Submodules in the temporary checkout of the base: `git worktree add` leaves their folders empty.

import fs from 'node:fs';
import path from 'node:path';

import { git, runGit, type RunGit } from './git.ts';

/** The submodules that commit `sha`, which is checked out in `tree`, has: their names, paths and commits. */
function submodulesAt(tree: string, sha: string): { name: string; at: string; commit: string }[] {
  if (!fs.existsSync(path.join(tree, '.gitmodules'))) return [];
  const paths = (git(['config', '--file', '.gitmodules', '--null', '--get-regexp', String.raw`^submodule\..*\.path$`], tree) ?? '')
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const [key = '', at = ''] = entry.split('\n');
      return { name: key.slice('submodule.'.length, -'.path'.length), at };
    });
  // Only a path that is a submodule there: `160000 commit <sha>\t<path>`.
  return paths.flatMap(({ name, at }) => {
    const commit = /^160000 commit ([0-9a-f]+)\t/.exec(git(['ls-tree', sha, '--', at], tree) ?? '')?.[1];
    return commit ? [{ name, at, commit }] : [];
  });
}

/**
 * The paths of the submodules that are empty in `repo`, the user's checkout, those inside others
 * included. `checkOutSubmodules` leaves them empty for the base too, so they decide what it looks like.
 */
export function emptySubmodules(repo: string): string[] {
  const entries = (git(['ls-files', '--stage', '-z'], repo) ?? '').split('\0').filter((entry) => entry.startsWith('160000 '));
  return entries.flatMap((entry) => {
    const at = entry.slice(entry.indexOf('\t') + 1);
    const here = path.join(repo, at);
    if (!fs.existsSync(path.join(here, '.git'))) return [at];
    return emptySubmodules(here).map((one) => path.posix.join(at, one));
  });
}

/** Where a submodule of `tree` comes from: a relative address counts from where `tree` itself comes from. */
function addressOf(tree: string, name: string): string {
  const url = git(['config', '--file', '.gitmodules', '--get', `submodule.${name}.url`], tree) ?? '';
  if (!/^\.\.?\//.test(url)) return url;
  let from = (
    git(['config', '--get', 'remote.origin.url'], tree) ?? path.dirname(git(['rev-parse', '--git-common-dir'], tree) ?? tree)
  ).replace(/\/+$/, '');
  let rest = url;
  for (let step = /^\.\.?\//.exec(rest)?.[0]; step; step = /^\.\.?\//.exec(rest)?.[0]) {
    if (step === '../') from = from.replace(/[/:][^/:]*$/, '');
    rest = rest.slice(step.length);
  }
  // "host:repo" without its last part is "host", which a colon follows, not a slash.
  return `${from}${/^[^/]*@[^/:]+$/.test(from) ? ':' : '/'}${rest}`;
}

/** A submodule that could not be had: its path, the commit it should be at, and git's reason. */
export type MissingSubmodule = {
  at: string;
  commit: string;
  /** Whether the user's checkout has the submodule, so that the commit can be fetched there. */
  isHere: boolean;
  /** Whether the repository it comes from could be read, and does not have the commit. */
  isLost: boolean;
  reason: string;
};

/** The paths of the submodules that have their files now, and those that could not be had. */
type Submodules = { filled: string[]; missing: MissingSubmodule[] };

type Checkout = { repo: string; tree: string; sha: string; run?: RunGit };

/**
 * Fill the submodules of `tree`, a checkout of `sha`, with the commits it names. They come from the
 * repositories that `repo`, the user's checkout, has for them already; one that lacks the commit is
 * fetched. (Clones, not worktrees of those repositories: `git submodule update` in `tree` would
 * write its path into the configuration they share.) A submodule that is empty in the user's
 * checkout stays empty: that one was built without it too. One that cannot be had stays empty as well:
 * most Storybooks do not need every submodule.
 */
export async function checkOutSubmodules({ repo, tree, sha, run = runGit }: Checkout): Promise<Submodules> {
  const filled: string[] = [];
  const missing: Submodules['missing'] = [];
  for (const { name, at, commit } of submodulesAt(tree, sha)) {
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
      // As `--init` would set them, but for this command only: it writes them to the user's .git/config.
      const settings = [`url=${addressOf(tree, name)}`, 'active=true', 'update=checkout'];
      const config = settings.flatMap((setting) => ['-c', `submodule.${name}.${setting}`]);
      const fetched = await run([...config, 'submodule', 'update', '--', at], tree);
      if (!fetched.ok) {
        // Git leaves the clone, without files, when only the commit could not be had.
        const isLost = fs.existsSync(path.join(there, '.git')) && git(['cat-file', '-e', `${commit}^{commit}`], there) === null;
        missing.push({ at, commit, isHere, isLost, reason: fetched.said });
        continue;
      }
    }
    const inner = await checkOutSubmodules({ repo: here, tree: there, sha: commit, run });
    filled.push(at, ...inner.filled.map((one) => path.posix.join(at, one)));
    missing.push(...inner.missing.map((one) => ({ ...one, at: path.posix.join(at, one.at) })));
  }
  return { filled, missing };
}

/** Whether the submodule at `at` has no files in `tree`: git leaves a .git there when it could not get the commit. */
export function isEmptySubmodule(tree: string, at: string): boolean {
  const folder = path.join(tree, at);
  return !fs.existsSync(folder) || fs.readdirSync(folder).every((entry) => entry === '.git');
}

/** What a submodule that is empty in the checkout of the base means, and what helps, if anything does. */
export function missingSubmoduleWarning(
  { at, commit, isHere, isLost, reason }: MissingSubmodule,
  { shortBase, isInstalled }: { shortBase: string; isInstalled: boolean },
): string {
  const install = isInstalled
    ? 'make the --base-install command get it: it did not.'
    : 'pass --base-install with a command that gets the submodule and installs the dependencies.';
  const help = isLost
    ? `The repository it comes from does not have the commit that ${shortBase} names, ${commit}.`
    : `If so, ${isHere ? `fetch its commit ${commit} in the submodule of your checkout, or ` : ''}${install}`;
  return (
    `The submodule ${at} is empty at ${shortBase}: stories that use it can show as changed, or the base build can fail. ` +
    `${help}\nGit said: ${reason}`
  );
}
