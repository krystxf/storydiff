// The commit that the working tree is compared with.

import fs from 'node:fs';

import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';

import { git } from './git.ts';
import { fail } from './messages.ts';
import type { Settings } from './settings.ts';

export type BaseCommit = {
  /** The branch, tag or commit that it was found from. */
  baseLabel: string;
  baseSha: string;
  shortBase: string;
};

const isCommit = (ref: string) => Effect.map(git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]), (sha) => sha !== null);

/** Where the working tree forked off from `wanted`, or without it from the default branch. */
export const findBase = Effect.fnUntraced(function* (wanted: string | undefined) {
  if (!(yield* isCommit('HEAD')))
    return yield* fail('This repository has no commits yet, so there is nothing to compare with. Commit your work first.');
  /** Why a commit is not here, in a clone that has only the newest ones (what CI makes by default). */
  const shallowHint =
    (yield* git(['rev-parse', '--is-shallow-repository'])) === 'true'
      ? '\nThis is a shallow clone, which lacks older commits. Get them with "git fetch --unshallow" (in actions/checkout: fetch-depth: 0).'
      : '';
  const refs = wanted
    ? [wanted, `origin/${wanted}`] // a branch that only exists on the remote works by its short name too
    : [(yield* git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])) ?? '', 'origin/main', 'origin/master', 'main', 'master'];
  const baseLabel = Option.getOrUndefined(yield* Effect.findFirst(refs.filter(Boolean), isCommit));
  if (baseLabel === undefined)
    return yield* fail(
      wanted
        ? `Unknown branch or ref: ${wanted}${shallowHint}`
        : `Cannot find the default branch. Pass it: storydiff <branch>${shallowHint}`,
    );
  // Compare with where this branch forked off, like a pull request does. For a commit that is
  // already an ancestor (a tag, HEAD~3) this is that commit itself.
  const baseSha = yield* git(['merge-base', 'HEAD', baseLabel]);
  if (baseSha === null) return yield* fail(`No common ancestor with ${baseLabel}.${shallowHint}`);
  return { baseLabel, baseSha, shortBase: baseSha.slice(0, 7) };
});

/** Why there is nothing at the base to build (this folder, or its Storybook, is new since then), or null. */
export const missingAtBase = Effect.fnUntraced(function* (
  { baseSha, shortBase }: BaseCommit,
  prefix: string,
  platform: Settings['platform'],
) {
  const unreadable = fail(
    `Git cannot read the files of ${shortBase}. In a partial clone it gets them from the remote: check the connection.`,
  );
  // Of this folder: nothing when it is not there, and "./" when it was a submodule.
  const files = yield* git(['ls-tree', '-r', '--name-only', baseSha]);
  if (files === null) return yield* unreadable;
  if (prefix && (!files || files === './')) return `${prefix} does not exist at ${shortBase}`;
  if (platform !== 'web' || !fs.existsSync('.storybook')) return null;
  // A config folder of another name, or a script of package.json, can be the Storybook of the base.
  if (/storybook/i.test(files)) return null;
  const manifest = /^package\.json$/m.test(files) ? yield* git(['show', `${baseSha}:./package.json`]) : '';
  if (manifest === null) return yield* unreadable;
  return /storybook/i.test(manifest) ? null : `There is no Storybook at ${shortBase}`;
});
