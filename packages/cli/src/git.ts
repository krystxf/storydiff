// Git, as storydiff asks it something. What can take long is runGit() of processes.ts.

import * as Effect from 'effect/Effect';
import type { ChildProcessSpawner } from 'effect/process/ChildProcessSpawner';

import { output } from './runtime.ts';

/** What a git command that only reads printed, or null when it failed. */
export const git = (args: string[], cwd = process.cwd()): Effect.Effect<string | null, never, ChildProcessSpawner> =>
  output('git', args, { cwd }).pipe(
    Effect.map((printed) => printed.replace(/\r?\n$/, '')), // a path can begin or end with a space
    Effect.orElseSucceed(() => null),
  );

/**
 * The root of the repository's main checkout, from any of its worktrees (`checkout` is the root of
 * one). `checkout` itself when there is none: a bare repository, or a git folder kept elsewhere
 * (`--separate-git-dir`) that does not say what it belongs to.
 */
export const mainCheckout = Effect.fnUntraced(function* (checkout: string) {
  // Git lists the main one first: for a submodule by its git folder, which knows its checkout.
  const list = ['worktree', 'list', '--porcelain'];
  // Before git 2.36 there is no -z, and a path with a newline in it is cut.
  const printed = (yield* git([...list, '-z'], checkout)) ?? (yield* git(list, checkout))?.replaceAll('\n', '\0');
  const first = /^worktree ([^\0]+)/.exec(printed ?? '')?.[1];
  return (first && (yield* git(['rev-parse', '--show-toplevel'], first))) || checkout;
});
